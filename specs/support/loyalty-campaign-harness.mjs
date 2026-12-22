// Shared harness for the M7-1 Rewards campaign specs: synthetic gyms and people on the isolated CI database, every
// function mounted the way bfast mounts it, and a teardown that removes only what the spec made.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { db } from '../../src/infra/knex-store.mjs';
import { sign } from '../../src/auth/jwt.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

const root = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const express = createRequire(path.join(root, 'package.json'))('express');
export const DAY = 86_400_000;
export const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
export const bi = en => ({ en, sw: `[SW-PENDING] ${en}` });
export const P = gymId => `/owner/loyalty/gyms/${gymId}/campaigns`;
export const A = '/admin/loyalty/campaigns';

export function createHarness(tag) {
  assert.equal(process.env.FITFLEX_USE_CI_DB, '1', `${tag} specs run only with FITFLEX_USE_CI_DB=1`);
  const made = { users: [], gyms: [], persons: [] };
  let server; let base;

  async function gym({ enabled = true, allowedCategories = ['direct'] } = {}) {
    const id = uid(`gym_${tag}`);
    await db('Gym').insert({ id, name: `Loyalty ${tag} Spec ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
    made.gyms.push(id);
    await db('Gym').where({ id }).update({ commercialStatus: 'active', ownershipStatus: 'claimed', listingOrigin: 'admin_partner', tier: 'standard', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 });
    if (enabled) await db('LoyaltyGymEnablement').insert({ gymId: id, enabled: true, stampsEnabled: true, allowedCategories, version: 1, updatedBy: 'spec_admin', reason: 'spec gym (synthetic)' });
    return id;
  }
  async function userRow(userType, extra = {}) {
    const id = uid(`usr_${userType.slice(0, 3)}`);
    await db('User').insert({ id, userType, displayName: `Loyalty ${tag} ${userType} ${id.slice(-4)}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
    made.users.push(id);
    return id;
  }
  /** A signed-in persona: the DB row and matching token claims. */
  async function persona(kind, gymIds = [], extra = {}) {
    if (kind === 'owner') return { sub: await userRow('gym_operator', { gymIds, ...extra }), userType: 'gym_operator', gymIds };
    if (kind === 'admin') {
      const acl = extra.aclPermissions ?? ['loyalty'];
      return { sub: await userRow('admin', { portalUser: true, ...extra, aclPermissions: acl }), userType: 'admin', portalUser: true, aclPermissions: acl };
    }
    if (kind === 'member') return { sub: await userRow('member', extra), userType: 'member' };
    const acl = { manager: ['loyalty_manage'], redeemer: ['loyalty_redeem'], both: ['loyalty_manage', 'loyalty_redeem'], staff: ['members', 'checkins'] }[kind];
    return { sub: await userRow('gym_staff', { gymIds, aclPermissions: acl, ...extra }), userType: 'gym_staff', gymIds, aclPermissions: acl };
  }
  async function hit(method, url, claims, body, headers = {}) {
    const h = { 'content-type': 'application/json', ...headers, ...(claims ? { authorization: `Bearer ${sign(claims)}` } : {}) };
    const res = await fetch(`${base}${url}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let parsed = text;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: parsed };
  }
  const draftBody = (extra = {}) => ({
    name: bi('Visit 10 times'), description: bi('Collect a stamp per visit'), rewardName: bi('Gym towel'), rewardDescription: bi('One FitFlex towel'),
    terms: bi('One reward per member. Not transferable. No cash value.'), startsAt: new Date(Date.now() + DAY).toISOString(),
    endsAt: new Date(Date.now() + 60 * DAY).toISOString(), stampsRequired: 10, rewardValidityDays: 30, inventoryTotal: 20, estimatedCostTzs: 15000, ...extra,
  });
  const create = async (claims, gymId, extra) => hit('POST', P(gymId), claims, draftBody(extra));
  async function submitted(owner, gymId, extra) {
    const c = (await create(owner, gymId, extra)).body.campaign;
    const r = await hit('POST', `${P(gymId)}/${c.id}/submit`, owner, { version: c.version });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.campaign;
  }
  async function approved(owner, admin, gymId, extra) {
    const c = await submitted(owner, gymId, extra);
    const r = await hit('POST', `${A}/${c.id}/approve`, admin, { version: c.version, reason: 'Pilot rules checked' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.campaign;
  }
  const row = id => db('LoyaltyCampaign').where({ id }).first();

  async function start() {
    const functionsDir = path.join(root, 'functions');
    const functions = {};
    for (const file of fs.readdirSync(functionsDir).filter(f => f.endsWith('.mjs') && f !== 'index.mjs').sort()) {
      const mod = await import(path.join(functionsDir, file));
      for (const [name, d] of Object.entries(mod)) if (d && typeof d === 'object' && (d.onRequest || d.onGuard)) functions[name] = d;
    }
    const app = express();
    app.use(express.json());
    mountGuards(Object.keys(functions).filter(k => functions[k].onGuard), functions, app);
    mountHttpRoutes(Object.keys(functions).filter(k => functions[k].onRequest), functions, app);
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  }

  /** Test teardown only: append-only guards bypassed with session_replication_role (isolated CI database). */
  async function cleanup(extraTables = []) {
    await db.transaction(async (trx) => {
      await trx.raw('SET LOCAL session_replication_role = replica');
      const c = trx('LoyaltyCampaign').whereIn('gymId', made.gyms).select('id');
      for (const [t, col] of extraTables) await trx(t).whereIn(col, col === 'gymId' ? made.gyms : c).del();
      // M7-1D tables (present once its migration has run).
      const has = async t => (await trx.raw('SELECT to_regclass(?) AS r', [`"${t}"`])).rows[0].r !== null;
      if (await has('LoyaltyCampaignNotice')) {
        await trx('LoyaltyCampaignNoticeReceipt').whereIn('noticeId', trx('LoyaltyCampaignNotice').whereIn('gymId', made.gyms).select('id')).del();
        await trx('LoyaltyCampaignNotice').whereIn('gymId', made.gyms).del();
        await trx('LoyaltyCampaignHandover').whereIn('campaignId', c).del();
        await trx('LoyaltyInventoryWarning').whereIn('campaignId', c).del();
      }
      await trx('LoyaltyRewardExpiryAdjustment').whereIn('rewardId', trx('LoyaltyReward').whereIn('gymId', made.gyms).select('id')).del();
      await trx('LoyaltyRedemptionInterruption').whereIn('gymId', made.gyms).del();
      await trx('LoyaltyEnrolmentAttempt').whereIn('campaignId', c).del();
      await trx('LoyaltyStampDayClaim').whereIn('gymId', made.gyms).del();
      await trx('LoyaltyStampEntry').whereIn('gymId', made.gyms).del();
      await trx('LoyaltyReward').whereIn('gymId', made.gyms).del();
      await trx('LoyaltyEnrolment').whereIn('campaignId', c).del();
      await trx('LoyaltyCampaignTerms').whereIn('campaignId', c).del();
      await trx('LoyaltyEvent').whereIn('gymId', made.gyms).del();
      const ids = (await c).map(r => r.id);
      await trx('LoyaltyCampaign').whereIn('id', ids).del();
      await trx('LoyaltyReconcileRun').whereIn('campaignId', ids).del();
      await trx('LoyaltyGymEnablement').whereIn('gymId', made.gyms).del();
    });
    await db('AuditLog').where('action', 'like', 'loyalty.%').whereIn('actor', made.users).del();
    await db('User').whereIn('id', made.users).del();
    await db('Person').whereIn('id', made.persons).del();
    await db('Gym').whereIn('id', made.gyms).del();
    if (server) await new Promise(resolve => server.close(resolve));
  }

  /** Row counts of every money / check-in table: Rewards must leave them untouched. */
  async function moneyCounts() {
    const { rows } = await db.raw(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
      AND table_name ~* '(checkin|subscription|payment|payout|settlement|invoice|benefitconsumption|passpurchase|wallet)' ORDER BY 1`);
    const out = {};
    for (const { table_name: t } of rows) out[t] = Number((await db(t).count({ n: '*' }).first()).n);
    return out;
  }

  return { made, gym, userRow, persona, hit, draftBody, create, submitted, approved, row, start, cleanup, moneyCounts };
}
