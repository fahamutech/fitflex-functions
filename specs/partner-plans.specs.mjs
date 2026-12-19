// Partner plans · P1 foundation (PARTNER_PLANS; docs/partner-plans-api.md; parent repo
// docs/plans/partner-monetisation-assessment-2026-11-29.md, owner authorisation 2026-11-29).
// - Flag off: every route 404s feature_disabled before sign-in; flag on: read-only.
// - Every existing partner resolves to the default (Free) plan of their kind: every feature, no limit.
// - Billing subject: owner / trainer / vendor themselves; gym staff the gym's billing owner; vendor staff
//   their vendor. Under V2_ORG_AUTHZ enforce, active memberships decide a staff member's gyms.
// - Isolation: one partner's subscription or override never shows for another; nobody names a subject.
// - Admin reads need `partner_plans`; partners and members are refused.
// - Plans are data (any key), one default per partner type, one live subscription per account.
// - Nothing is written, charged or refused in any PARTNER_PLANS_ENFORCE mode.
// Routes are mounted the way bfast does, against the real Postgres store (CI database only).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { ensureInit } from '../functions/index.mjs';
import { createPartnerPlanService } from '../src/services/partner-plan-service.mjs';
import { PORTAL_ACL_SCOPES } from '../src/services/portal-user-service.mjs';
import { partnerPlansOn, partnerPlansEnforceMode } from '../src/shared/feature-flags.mjs';
import {
  normaliseEntitlements, mergeEntitlements, hasFeature, limitOf, currentVersionOf, overrideIsLive,
} from '../src/shared/partner-plans.mjs';
import { mountGuards, mountHttpRoutes } from 'bfast-function/src/controllers/index.mjs';

await ensureInit();

// Never against anything but an isolated CI database.
assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'partner plan specs run only with FITFLEX_USE_CI_DB=1');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const express = createRequire(path.join(root, 'package.json'))('express');
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
// What a partner without a commitment has: the default plan of their kind. Since P3 that is an explicit list of
// every capability that exists (no "*"), read here from the database so the spec follows the registry.
const DEFAULTS = {};
const DEFAULT_VERSION = {};
const TYPE_OF = { gym_operator: 'gym', gym_staff: 'gym', trainer: 'trainer', vendor: 'vendor', vendor_staff: 'vendor' };
async function loadDefaults() {
  for (const type of ['gym', 'trainer', 'vendor']) {
    const v = await db('PartnerPlanVersion').where({ planId: `pplan_${type}_free`, status: 'approved' }).whereNull('effectiveTo').first();
    DEFAULTS[type] = normaliseEntitlements(v.entitlements);
    DEFAULT_VERSION[type] = v.version;
  }
}
const ROUTES = ['/partner/plans', '/me/partner-plan', '/admin/partner-plans', '/admin/partner-subscriptions', '/admin/partner-subscriptions/resolve'];
const FLAGS = ['PARTNER_PLANS', 'PARTNER_PLANS_ENFORCE', 'IDENTITY_V2', 'V2_ORG_AUTHZ'];

// ── Fixtures ────────────────────────────────────────────────────────────────

const made = { users: [], gyms: [], persons: [], memberships: [], plans: [], versions: [], accounts: [], subscriptions: [], overrides: [] };
async function user(userType, extra = {}) {
  const id = uid(userType.slice(0, 3));
  await db('User').insert({ id, userType, displayName: `PP ${userType} ${id.slice(-4)}`, accountStatus: 'active', updatedAt: new Date(), ...extra });
  made.users.push(id);
  return id;
}
async function gym(name, extra = {}) {
  const id = uid('gym');
  await db('Gym').insert({ id, name, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date(), ...extra });
  made.gyms.push(id);
  return id;
}
async function plan(partnerType, key, { rank = 10, entitlements = { features: { 'reports.advanced': true }, limits: { 'gyms.locations': 5 } }, versionStatus = 'approved', priceTzs = 0 } = {}) {
  const id = uid('pplan');
  await db('PartnerPlan').insert({ id, key, partnerType, name: `Spec ${key}`, nameSw: `[SW-PENDING] Spec ${key}`, rank, isDefault: false, status: 'active' });
  made.plans.push(id);
  const versionId = `${id}_v1`;
  const approved = versionStatus !== 'draft';
  await db('PartnerPlanVersion').insert({
    id: versionId, planId: id, version: 1, priceTzs, entitlements: JSON.stringify(entitlements), status: versionStatus,
    effectiveFrom: approved ? new Date(Date.now() - 60_000) : null,
    createdBy: 'spec_maker', approvedBy: approved ? 'spec_checker' : null, approvedAt: approved ? new Date() : null,
  });
  made.versions.push(versionId);
  return { id, versionId, key };
}
async function account(subjectType, subjectId) {
  const existing = await db('PartnerBillingAccount').where({ subjectType, subjectId }).first('id');
  if (existing) return existing.id;
  const id = uid('pba');
  await db('PartnerBillingAccount').insert({ id, subjectType, subjectId });
  made.accounts.push(id);
  return id;
}
async function subscribe(billingAccountId, planVersionId, status = 'active') {
  const id = uid('psub');
  await db('PartnerSubscription').insert({ id, billingAccountId, planVersionId, status, source: 'admin', currentPeriodStart: new Date(), createdBy: 'spec_maker' });
  made.subscriptions.push(id);
  return id;
}
async function override(billingAccountId, key, value, extra = {}) {
  const id = uid('pov');
  await db('PartnerEntitlementOverride').insert({
    id, billingAccountId, key, value: JSON.stringify(value), reason: 'spec', requestedBy: 'spec_maker',
    approvedBy: 'spec_checker', approvedAt: new Date(), startsAt: new Date(Date.now() - 60_000), ...extra,
  });
  made.overrides.push(id);
  return id;
}

const P = {};
const claimsOf = (id, userType, extra = {}) => ({ sub: id, userType, ...extra });
const adminClaims = (id, acl) => ({ sub: id, userType: 'admin', portalUser: true, aclPermissions: acl });
let server; let base;

async function hit(url, claims) {
  const res = await fetch(`${base}${url}`, { headers: claims ? { authorization: `Bearer ${sign(claims)}` } : {} });
  const textBody = await res.text();
  let body = textBody;
  try { body = JSON.parse(textBody); } catch { /* not JSON */ }
  return { status: res.status, body };
}
const myPlan = (claims, query = '') => hit(`/me/partner-plan${query}`, claims);

before(async () => {
  await loadDefaults();
  P.gymA = await gym('Plans Arena');
  P.gymA2 = await gym('Plans Arena Two');
  P.gymB = await gym('Plans Other');
  P.ownerA = await user('gym_operator', { gymIds: [P.gymA, P.gymA2] });
  P.ownerB = await user('gym_operator', { gymIds: [P.gymB] });
  P.staffA = await user('gym_staff', { gymIds: [P.gymA], aclPermissions: ['checkins'] });
  P.staffB = await user('gym_staff', { gymIds: [P.gymB], aclPermissions: ['gyms', 'members'] });
  P.trainer1 = await user('trainer');
  P.trainer2 = await user('trainer');
  P.vendor1 = await user('vendor', { approvalStatus: 'approved' });
  P.vendor2 = await user('vendor', { approvalStatus: 'approved' });
  P.vStaff1 = await user('vendor_staff', { vendorId: P.vendor1, vendorRole: 'staff', vendorPermissions: ['products'] });
  P.member = await user('member');
  P.organizer = await user('event_organizer');
  P.plansAdmin = await user('admin', { portalUser: true, aclPermissions: ['partner_plans'] });
  P.otherAdmin = await user('admin', { portalUser: true, aclPermissions: ['payments', 'settings', 'audit'] });
  P.super = await user('admin');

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
});

beforeEach(() => {
  for (const f of FLAGS) delete process.env[f];
  process.env.PARTNER_PLANS = '1';
});

after(async () => {
  for (const f of FLAGS) delete process.env[f];
  if (made.overrides.length) await db('PartnerEntitlementOverride').whereIn('id', made.overrides).del();
  await db('PartnerEntitlementOverride').whereIn('billingAccountId', made.accounts).del();
  await db('PartnerSubscription').whereIn('billingAccountId', made.accounts).del();
  if (await db.schema.hasTable('PartnerTaxJurisdictionAssignment')) await db('PartnerTaxJurisdictionAssignment').whereIn('billingAccountId', made.accounts).del();
  await db('PartnerBillingAccount').whereIn('id', made.accounts).del();
  await db('PartnerPlanVersion').whereIn('planId', made.plans).del();
  await db('PartnerPlan').whereIn('id', made.plans).del();
  if (made.memberships.length) await db('OrgMembership').whereIn('id', made.memberships).del();
  await db('User').whereIn('id', made.users).del();
  if (made.persons.length) await db('Person').whereIn('id', made.persons).del();
  await db('Gym').whereIn('id', made.gyms).del();
  await new Promise(resolve => server.close(resolve));
  await db.destroy();
});

// ── Flag ────────────────────────────────────────────────────────────────────

test('flag off: every route is 404 feature_disabled before sign-in, for everyone', async () => {
  delete process.env.PARTNER_PLANS;
  assert.equal(partnerPlansOn(), false);
  for (const url of ROUTES) {
    for (const claims of [null, claimsOf(P.ownerA, 'gym_operator'), claimsOf(P.member, 'member'), claimsOf(P.super, 'admin')]) {
      const r = await hit(url, claims);
      assert.deepEqual([r.status, r.body], [404, { error: 'feature_disabled' }], `${url} as ${claims?.userType ?? 'nobody'}`);
    }
  }
});

test('the enforcement mode needs the module flag, defaults to off, and only knows shadow and enforce', () => {
  assert.equal(partnerPlansEnforceMode(), 'off');
  for (const [value, mode] of [['shadow', 'shadow'], ['ENFORCE', 'enforce'], ['true', 'off'], ['1', 'off'], ['', 'off']]) {
    process.env.PARTNER_PLANS_ENFORCE = value;
    assert.equal(partnerPlansEnforceMode(), mode, value);
  }
  process.env.PARTNER_PLANS_ENFORCE = 'enforce';
  delete process.env.PARTNER_PLANS;
  assert.equal(partnerPlansEnforceMode(), 'off', 'the module switch is a ceiling');
});

// ── Sign-in and roles ───────────────────────────────────────────────────────

test('flag on: signed-out is 401; members and organizers are refused; partners cannot read admin routes', async () => {
  for (const url of ROUTES) assert.equal((await hit(url, null)).status, 401, url);
  for (const url of ['/partner/plans', '/me/partner-plan']) {
    assert.equal((await hit(url, claimsOf(P.member, 'member'))).status, 403, url);
    assert.equal((await hit(url, claimsOf(P.organizer, 'event_organizer'))).status, 403, url);
    assert.equal((await hit(url, claimsOf(P.super, 'admin'))).status, 403, `${url} is a partner route`);
  }
  for (const url of ROUTES.slice(2)) {
    for (const [id, type] of [[P.ownerA, 'gym_operator'], [P.staffA, 'gym_staff'], [P.trainer1, 'trainer'], [P.vendor1, 'vendor'], [P.vStaff1, 'vendor_staff'], [P.member, 'member']]) {
      assert.equal((await hit(url, claimsOf(id, type))).status, 403, `${url} as ${type}`);
    }
  }
});

test('admin reads need the partner_plans scope; super-admins pass; the scope can be granted', async () => {
  assert.ok(PORTAL_ACL_SCOPES.includes('partner_plans'));
  for (const url of ['/admin/partner-plans', '/admin/partner-subscriptions']) {
    const refused = await hit(url, adminClaims(P.otherAdmin, ['payments', 'settings', 'audit']));
    assert.deepEqual([refused.status, refused.body], [403, { error: 'acl_forbidden', requiredScope: 'partner_plans' }], url);
    assert.equal((await hit(url, adminClaims(P.plansAdmin, ['partner_plans']))).status, 200, url);
    assert.equal((await hit(url, claimsOf(P.super, 'admin'))).status, 200, url);
  }
});

// ── Everyone is on the default plan ─────────────────────────────────────────

test('every kind of existing partner resolves to the default Free plan: every feature, no limit, nothing restricted', async () => {
  const cases = [
    [P.ownerA, 'gym_operator', 'gym', 'gym_owner', true],
    [P.staffA, 'gym_staff', 'gym', 'gym_owner', false],
    [P.trainer1, 'trainer', 'trainer', 'trainer', true],
    [P.vendor1, 'vendor', 'vendor', 'vendor', true],
    [P.vStaff1, 'vendor_staff', 'vendor', 'vendor', false],
  ];
  for (const [id, userType, partnerType, subjectType, self] of cases) {
    const r = await myPlan(claimsOf(id, userType));
    assert.equal(r.status, 200, userType);
    assert.equal(r.body.partnerType, partnerType);
    assert.deepEqual({ type: r.body.billingSubject.type, self: r.body.billingSubject.self }, { type: subjectType, self });
    assert.deepEqual(r.body.plan, { key: 'free', partnerType, name: 'Free', nameSw: '[SW-PENDING] Free', rank: 0, isDefault: true });
    assert.deepEqual(r.body.version, { version: DEFAULT_VERSION[partnerType], priceTzs: 0, currency: 'TZS', billingPeriod: null, trialDays: 0, graceDays: 0 });
    assert.equal(r.body.isDefaultPlan, true);
    assert.equal(r.body.subscription, null);
    assert.deepEqual(r.body.entitlements, DEFAULTS[partnerType]);
    assert.ok(!('*' in r.body.entitlements.features) && !('*' in r.body.entitlements.limits), 'an explicit list, not "everything"');
    assert.ok(Object.keys(r.body.entitlements.features).length >= 5 && Object.values(r.body.entitlements.features).every(v => v === true));
    assert.ok(Object.values(r.body.entitlements.limits).every(v => v === -1), 'no limit on anything they have today');
    assert.equal(r.body.restrictionsApplied, false);
    assert.equal(hasFeature(r.body.entitlements, Object.keys(DEFAULTS[partnerType].features)[0]), true);
    assert.equal(limitOf(r.body.entitlements, Object.keys(DEFAULTS[partnerType].limits)[0]), Infinity);
    assert.equal(hasFeature(r.body.entitlements, 'anything.registered.later'), false, 'a feature nobody listed is not inherited');
    // The answer never names an account.
    assert.ok(!JSON.stringify(r.body).includes(P.ownerA) && !JSON.stringify(r.body).includes(P.vendor1));
    assert.ok(!('subjectId' in r.body.billingSubject) && !('billingAccountId' in r.body));
  }
});

test('the catalogue lists only the plans of my kind of partner, approved versions only, lowest first', async () => {
  const studio = await plan('gym', `studio_plus_${uid('k').slice(-6)}`, { rank: 20, priceTzs: 0 });
  await plan('gym', `draft_only_${uid('k').slice(-6)}`, { rank: 30, versionStatus: 'draft' });
  await plan('vendor', `vendor_pro_${uid('k').slice(-6)}`, { rank: 20 });
  const asOwner = await hit('/partner/plans', claimsOf(P.ownerA, 'gym_operator'));
  assert.equal(asOwner.status, 200);
  assert.equal(asOwner.body.partnerType, 'gym');
  const keys = asOwner.body.plans.map(p => p.key);
  assert.equal(keys[0], 'free');
  assert.ok(keys.includes(studio.key), 'a plan with any key an admin invents is offered once approved');
  assert.ok(!keys.some(k => k.startsWith('draft_only_')), 'a plan with no approved version is not offered');
  assert.ok(!keys.some(k => k.startsWith('vendor_pro_')), 'another kind of partner\'s plans are not shown');
  assert.ok(asOwner.body.plans.every(p => p.partnerType === 'gym'));
  const asStaff = await hit('/partner/plans', claimsOf(P.staffA, 'gym_staff'));
  assert.deepEqual(asStaff.body.plans.map(p => p.key), keys, 'staff see their organisation\'s catalogue');
  const asTrainer = await hit('/partner/plans', claimsOf(P.trainer1, 'trainer'));
  assert.deepEqual(asTrainer.body.plans.map(p => p.key), ['free']);
});

// ── Billing subject and inheritance ─────────────────────────────────────────

test('a subscription on the owner\'s account is inherited by that owner\'s staff and by nobody else', async () => {
  const pro = await plan('gym', `owner_a_plan_${uid('k').slice(-6)}`, { entitlements: { features: { 'reports.advanced': true }, limits: { 'gyms.locations': 5 } } });
  const acc = await account('gym_owner', P.ownerA);
  await subscribe(acc, pro.versionId);
  const before = sign(claimsOf(P.ownerA, 'gym_operator'));

  const owner = await myPlan(claimsOf(P.ownerA, 'gym_operator'));
  assert.equal(owner.body.plan.key, pro.key);
  assert.equal(owner.body.isDefaultPlan, false);
  assert.equal(owner.body.subscription.status, 'active');
  assert.deepEqual(owner.body.entitlements, { features: { 'reports.advanced': true }, limits: { 'gyms.locations': 5 } });
  assert.equal(hasFeature(owner.body.entitlements, 'reports.advanced'), true);
  assert.equal(hasFeature(owner.body.entitlements, 'not.in.the.plan'), false, 'a plan without "*" grants only what it lists');
  assert.equal(limitOf(owner.body.entitlements, 'gyms.locations'), 5);
  assert.equal(limitOf(owner.body.entitlements, 'unknown.limit'), 0);
  assert.equal(owner.body.restrictionsApplied, false, 'still nothing is refused in P1');

  const staff = await myPlan(claimsOf(P.staffA, 'gym_staff'));
  assert.equal(staff.body.plan.key, pro.key, 'gym staff inherit the owner\'s plan');
  assert.deepEqual(staff.body.billingSubject, { type: 'gym_owner', self: false, gymId: P.gymA });
  assert.ok(!JSON.stringify(staff.body).includes(P.ownerA), 'staff never learn the owner\'s account id');

  for (const [id, type] of [[P.ownerB, 'gym_operator'], [P.staffB, 'gym_staff'], [P.trainer1, 'trainer'], [P.vendor1, 'vendor']]) {
    const other = await myPlan(claimsOf(id, type));
    assert.equal(other.body.plan.key, 'free', `${type} of another organisation is untouched`);
    assert.deepEqual(other.body.entitlements, DEFAULTS[TYPE_OF[type]]);
  }

  // The plan is read from the database on every request, never from the token.
  await db('PartnerSubscription').where({ billingAccountId: acc }).update({ status: 'expired' });
  const res = await fetch(`${base}/me/partner-plan`, { headers: { authorization: `Bearer ${before}` } });
  assert.equal((await res.json()).plan.key, 'free', 'the same token sees the change at once');
  await db('PartnerSubscription').where({ billingAccountId: acc }).del();
});

test('vendor staff inherit their vendor\'s plan; another vendor is untouched', async () => {
  const pro = await plan('vendor', `vendor_one_plan_${uid('k').slice(-6)}`);
  const acc = await account('vendor', P.vendor1);
  await subscribe(acc, pro.versionId, 'grace');
  assert.equal((await myPlan(claimsOf(P.vendor1, 'vendor'))).body.plan.key, pro.key, 'a plan in its grace period still applies');
  const staff = await myPlan(claimsOf(P.vStaff1, 'vendor_staff', { vendorId: P.vendor1 }));
  assert.equal(staff.body.plan.key, pro.key);
  assert.deepEqual(staff.body.billingSubject, { type: 'vendor', self: false });
  assert.equal((await myPlan(claimsOf(P.vendor2, 'vendor'))).body.plan.key, 'free');
  await db('PartnerSubscription').where({ billingAccountId: acc }).del();
});

test('nobody can name a subject: subject parameters are ignored, and a staff member cannot ask about a gym that is not theirs', async () => {
  const pro = await plan('gym', `owner_b_plan_${uid('k').slice(-6)}`);
  const acc = await account('gym_owner', P.ownerB);
  await subscribe(acc, pro.versionId);
  for (const q of [`?subjectId=${P.ownerB}`, `?subjectType=gym_owner&subjectId=${P.ownerB}`, `?ownerId=${P.ownerB}`, `?billingAccountId=${acc}`]) {
    const r = await myPlan(claimsOf(P.ownerA, 'gym_operator'), q);
    assert.equal(r.body.plan.key, 'free', q);
  }
  const nosy = await myPlan(claimsOf(P.staffA, 'gym_staff'), `?gymId=${P.gymB}`);
  assert.deepEqual([nosy.status, nosy.body], [404, { error: 'not_found' }]);
  const unknown = await myPlan(claimsOf(P.staffA, 'gym_staff'), '?gymId=gym_does_not_exist');
  assert.deepEqual([unknown.status, unknown.body], [404, { error: 'not_found' }], 'a gym that is not theirs and one that does not exist read the same');
  const own = await myPlan(claimsOf(P.staffA, 'gym_staff'), `?gymId=${P.gymA}`);
  assert.equal(own.status, 200);
  // An owner asking with ?gymId= is still themselves.
  assert.equal((await myPlan(claimsOf(P.ownerA, 'gym_operator'), `?gymId=${P.gymB}`)).body.plan.key, 'free');
  assert.equal((await myPlan(claimsOf(P.staffB, 'gym_staff'))).body.plan.key, pro.key);
  await db('PartnerSubscription').where({ billingAccountId: acc }).del();
});

test('a gym with several owners has one billing owner: its payout owner when named, otherwise its oldest owner account', async () => {
  const shared = await gym('Plans Shared Gym');
  const older = await user('gym_operator', { gymIds: [shared], createdAt: new Date('2026-01-01T00:00:00Z') });
  const newer = await user('gym_operator', { gymIds: [shared], createdAt: new Date('2026-06-01T00:00:00Z') });
  const staff = await user('gym_staff', { gymIds: [shared], aclPermissions: ['checkins'] });
  const planOld = await plan('gym', `older_owner_${uid('k').slice(-6)}`);
  const planNew = await plan('gym', `newer_owner_${uid('k').slice(-6)}`);
  await subscribe(await account('gym_owner', older), planOld.versionId);
  await subscribe(await account('gym_owner', newer), planNew.versionId);
  assert.equal((await myPlan(claimsOf(staff, 'gym_staff'))).body.plan.key, planOld.key, 'oldest owner account');
  await db('Gym').where({ id: shared }).update({ payoutOwnerId: newer });
  assert.equal((await myPlan(claimsOf(staff, 'gym_staff'))).body.plan.key, planNew.key, 'the named payout owner');
  await db('Gym').where({ id: shared }).update({ payoutOwnerId: P.ownerB });
  assert.equal((await myPlan(claimsOf(staff, 'gym_staff'))).body.plan.key, planOld.key, 'a payout owner who does not own the gym is ignored');
  await db('User').where({ id: older }).update({ accountStatus: 'closed' });
  assert.equal((await myPlan(claimsOf(staff, 'gym_staff'))).body.plan.key, planNew.key, 'a closed owner account is not billed');
  // Each owner is their own subject whatever the gym says.
  assert.equal((await myPlan(claimsOf(newer, 'gym_operator'))).body.plan.key, planNew.key);
});

test('staff without a gym, or whose gym has no owner account, get a clear answer and no plan', async () => {
  const loose = await user('gym_staff', { gymIds: [], aclPermissions: ['checkins'] });
  const r1 = await myPlan(claimsOf(loose, 'gym_staff'));
  assert.deepEqual([r1.status, r1.body], [409, { error: 'no_gym' }]);
  const orphanGym = await gym('Plans Ownerless Gym');
  const orphan = await user('gym_staff', { gymIds: [orphanGym], aclPermissions: ['checkins'] });
  const r2 = await myPlan(claimsOf(orphan, 'gym_staff'));
  assert.deepEqual([r2.status, r2.body], [409, { error: 'billing_owner_not_found' }]);
});

test('the stored account decides, not the token: wrong role, detached staff, closed vendor, suspended account', async () => {
  const wasVendor = await user('member');
  const r1 = await myPlan(claimsOf(wasVendor, 'vendor'));
  assert.deepEqual([r1.status, r1.body], [403, { error: 'acl_forbidden' }], 'a token for a role the account does not hold');
  const detached = await user('vendor_staff', { vendorId: null, vendorRole: 'staff' });
  assert.equal((await myPlan(claimsOf(detached, 'vendor_staff', { vendorId: P.vendor1 }))).status, 403, 'staff removed from the vendor');
  const closedVendor = await user('vendor', { accountStatus: 'closed' });
  const itsStaff = await user('vendor_staff', { vendorId: closedVendor, vendorRole: 'staff' });
  const r3 = await myPlan(claimsOf(itsStaff, 'vendor_staff', { vendorId: closedVendor }));
  assert.deepEqual([r3.status, r3.body], [404, { error: 'subject_not_found' }]);
  const suspended = await user('trainer', { accountStatus: 'suspended' });
  const r4 = await myPlan(claimsOf(suspended, 'trainer'));
  assert.deepEqual([r4.status, r4.body], [403, { error: 'account_suspended' }], 'the sign-in guard refuses first, as on every route');
  const gone = await myPlan(claimsOf('usr_never_existed', 'trainer'));
  assert.equal(gone.status, 403);
});

test('V2_ORG_AUTHZ: off and shadow read the stored gym list; enforce reads active memberships', async () => {
  const gLegacy = await gym('Plans Legacy Gym');
  const gMember = await gym('Plans Membership Gym');
  const ownerLegacy = await user('gym_operator', { gymIds: [gLegacy] });
  const ownerMember = await user('gym_operator', { gymIds: [gMember] });
  const planLegacy = await plan('gym', `legacy_side_${uid('k').slice(-6)}`);
  const planMember = await plan('gym', `membership_side_${uid('k').slice(-6)}`);
  await subscribe(await account('gym_owner', ownerLegacy), planLegacy.versionId);
  await subscribe(await account('gym_owner', ownerMember), planMember.versionId);
  const person = uid('per');
  await db('Person').insert({ id: person });
  made.persons.push(person);
  // The stored row says the legacy gym; the only ACTIVE membership says the other one.
  const staff = await user('gym_staff', { gymIds: [gLegacy], aclPermissions: ['checkins'], personId: person });
  for (const [gymId, status] of [[gMember, 'active'], [gLegacy, 'removed']]) {
    const om = uid('om');
    await db('OrgMembership').insert({ id: om, personId: person, personaId: staff, orgType: 'gym', gymId, role: 'staff', status, aclPermissions: ['checkins'], source: 'sync' });
    made.memberships.push(om);
  }
  const claims = claimsOf(staff, 'gym_staff', { aclPermissions: ['checkins'] });

  assert.equal((await myPlan(claims)).body.plan.key, planLegacy.key, 'off');
  process.env.IDENTITY_V2 = '1';
  process.env.V2_ORG_AUTHZ = 'shadow';
  assert.equal((await myPlan(claims)).body.plan.key, planLegacy.key, 'shadow: legacy still decides');
  process.env.V2_ORG_AUTHZ = 'true';
  const enforced = await myPlan(claims);
  assert.equal(enforced.body.plan.key, planMember.key, 'enforce: the active membership decides');
  assert.equal(enforced.body.billingSubject.gymId, gMember);
  assert.equal((await myPlan(claims, `?gymId=${gLegacy}`)).status, 404, 'enforce: a removed membership gives nothing');
  // Owners are their own subject in every mode.
  assert.equal((await myPlan(claimsOf(ownerLegacy, 'gym_operator'))).body.plan.key, planLegacy.key);
});

// ── Overrides ───────────────────────────────────────────────────────────────

test('an approved, live override replaces one key for one account only; pending, expired and revoked ones do nothing', async () => {
  const acc = await account('trainer', P.trainer1);
  await override(acc, 'feature:clients.export', false);
  await override(acc, 'limit:clients.active', 3);
  await override(acc, 'feature:ignored.pending', false, { approvedBy: null, approvedAt: null });
  await override(acc, 'feature:ignored.expired', false, { expiresAt: new Date(Date.now() - 1000) });
  await override(acc, 'feature:ignored.revoked', false, { revokedAt: new Date(), revokedBy: 'spec_checker' });
  await override(acc, 'feature:ignored.future', false, { startsAt: new Date(Date.now() + 3_600_000) });

  const t1 = await myPlan(claimsOf(P.trainer1, 'trainer'));
  assert.equal(t1.body.plan.key, 'free', 'an override does not need a subscription');
  assert.deepEqual(t1.body.entitlements, { features: { ...DEFAULTS.trainer.features, 'clients.export': false }, limits: { ...DEFAULTS.trainer.limits, 'clients.active': 3 } });
  assert.equal(hasFeature(t1.body.entitlements, 'clients.export'), false);
  assert.ok(!('ignored.pending' in t1.body.entitlements.features), 'an override nobody approved changes nothing');
  assert.equal(limitOf(t1.body.entitlements, 'clients.active'), 3);
  assert.ok(!('sources' in t1.body), 'partners are not shown override ids');
  assert.deepEqual((await myPlan(claimsOf(P.trainer2, 'trainer'))).body.entitlements, DEFAULTS.trainer, 'another trainer is untouched');

  const seen = await hit(`/admin/partner-subscriptions/resolve?subjectType=trainer&subjectId=${P.trainer1}`, adminClaims(P.plansAdmin, ['partner_plans']));
  assert.equal(seen.status, 200);
  assert.equal(seen.body.billingAccountId, acc);
  assert.deepEqual(Object.keys(seen.body.sources).sort(), ['feature:clients.export', 'limit:clients.active']);
  assert.equal(seen.body.sources['feature:clients.export'].source, 'override');
  await db('PartnerEntitlementOverride').where({ billingAccountId: acc }).del();
});

// ── Admin reads ─────────────────────────────────────────────────────────────

test('admin catalogue: every plan with its versions, the three seeded defaults, and the enforcement mode as set', async () => {
  const admin = adminClaims(P.plansAdmin, ['partner_plans']);
  const r = await hit('/admin/partner-plans', admin);
  assert.equal(r.status, 200);
  assert.equal(r.body.enforcement, 'off');
  assert.deepEqual(r.body.partnerTypes, ['gym', 'trainer', 'vendor']);
  const defaults = r.body.plans.filter(p => p.isDefault);
  assert.deepEqual(defaults.map(p => `${p.partnerType}:${p.key}:${p.currentVersion}`).sort(), ['gym', 'trainer', 'vendor'].map(t => `${t}:free:${DEFAULT_VERSION[t]}`));
  for (const d of defaults) {
    assert.deepEqual(d.versions[0].entitlements, DEFAULTS[d.partnerType]);
    assert.equal(d.versions[0].priceTzs, 0);
    assert.equal(d.versions[0].status, 'approved');
  }
  process.env.PARTNER_PLANS_ENFORCE = 'shadow';
  assert.equal((await hit('/admin/partner-plans', admin)).body.enforcement, 'shadow');
});

test('admin subscription list: filters, paging, bad filters; resolve refuses unknown and mismatched subjects', async () => {
  const admin = adminClaims(P.plansAdmin, ['partner_plans']);
  const pro = await plan('trainer', `list_plan_${uid('k').slice(-6)}`);
  const a1 = await account('trainer', P.trainer1);
  const a2 = await account('trainer', P.trainer2);
  const s1 = await subscribe(a1, pro.versionId, 'active');
  const s2 = await subscribe(a2, pro.versionId, 'trialing');
  await db('PartnerSubscription').where({ id: s1 }).update({ createdAt: new Date(Date.now() + 60_000) });
  await db('PartnerSubscription').where({ id: s2 }).update({ createdAt: new Date(Date.now() + 120_000) });

  const all = await hit('/admin/partner-subscriptions?partnerType=trainer', admin);
  assert.equal(all.status, 200);
  const mine = all.body.items.filter(i => [s1, s2].includes(i.id));
  assert.deepEqual(mine.map(i => i.id), [s2, s1], 'newest first');
  assert.deepEqual(
    { subjectType: mine[1].subjectType, subjectId: mine[1].subjectId, partnerType: mine[1].partnerType, plan: mine[1].plan.key, status: mine[1].status },
    { subjectType: 'trainer', subjectId: P.trainer1, partnerType: 'trainer', plan: pro.key, status: 'active' },
  );
  const trialing = await hit('/admin/partner-subscriptions?status=trialing&partnerType=trainer', admin);
  assert.ok(trialing.body.items.some(i => i.id === s2) && !trialing.body.items.some(i => i.id === s1));
  assert.ok(!(await hit('/admin/partner-subscriptions?partnerType=vendor', admin)).body.items.some(i => [s1, s2].includes(i.id)));

  const page1 = await hit('/admin/partner-subscriptions?limit=1', admin);
  assert.equal(page1.body.items.length, 1);
  assert.equal(page1.body.items[0].id, s2);
  assert.ok(page1.body.nextCursor);
  const page2 = await hit(`/admin/partner-subscriptions?limit=1&cursor=${page1.body.nextCursor}`, admin);
  assert.equal(page2.body.items[0].id, s1);

  for (const [q, field] of [['status=paid', 'status'], ['partnerType=organizer', 'partnerType'], ['cursor=not-a-cursor', 'cursor']]) {
    const bad = await hit(`/admin/partner-subscriptions?${q}`, admin);
    assert.deepEqual([bad.status, bad.body], [400, { error: 'invalid_filter', field }], q);
  }
  const resolve = q => hit(`/admin/partner-subscriptions/resolve?${q}`, admin);
  assert.deepEqual((await resolve(`subjectType=organizer&subjectId=${P.organizer}`)).body, { error: 'invalid_filter', field: 'subjectType' });
  assert.deepEqual((await resolve('subjectType=trainer')).body, { error: 'invalid_filter', field: 'subjectId' });
  assert.equal((await resolve('subjectType=trainer&subjectId=usr_never_existed')).status, 404);
  assert.equal((await resolve(`subjectType=vendor&subjectId=${P.trainer1}`)).status, 404, 'a trainer is not a vendor subject');
  const ok = await resolve(`subjectType=gym_owner&subjectId=${P.ownerB}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.plan.key, 'free');
  assert.equal(ok.body.restrictionsApplied, false);
  await db('PartnerSubscription').whereIn('id', [s1, s2]).del();
});

// ── Nothing is written or refused ───────────────────────────────────────────

test('reads write nothing, and no enforcement mode changes any answer', async () => {
  const count = async () => Object.fromEntries(await Promise.all(
    ['PartnerPlan', 'PartnerPlanVersion', 'PartnerBillingAccount', 'PartnerSubscription', 'PartnerEntitlementOverride', 'AuditLog', 'PaymentRequest']
      .map(async t => [t, Number((await db(t).count('* as n').first()).n)]),
  ));
  const before = await count();
  const answers = {};
  for (const mode of ['', 'shadow', 'enforce']) {
    process.env.PARTNER_PLANS_ENFORCE = mode;
    answers[mode] = [];
    for (const [id, type] of [[P.ownerB, 'gym_operator'], [P.staffB, 'gym_staff'], [P.trainer2, 'trainer'], [P.vendor2, 'vendor'], [P.vStaff1, 'vendor_staff']]) {
      const plans = await hit('/partner/plans', claimsOf(id, type));
      const mine = await myPlan(claimsOf(id, type));
      assert.equal(plans.status, 200);
      assert.equal(mine.status, 200);
      assert.equal(mine.body.restrictionsApplied, false);
      answers[mode].push(mine.body);
    }
    await hit('/admin/partner-plans', claimsOf(P.super, 'admin'));
    await hit('/admin/partner-subscriptions', claimsOf(P.super, 'admin'));
    await hit(`/admin/partner-subscriptions/resolve?subjectType=vendor&subjectId=${P.vendor2}`, claimsOf(P.super, 'admin'));
  }
  assert.deepEqual(answers.shadow, answers['']);
  assert.deepEqual(answers.enforce, answers['']);
  assert.deepEqual(await count(), before, 'no billing account, subscription, audit row or payment request was created');
});

test('the service refuses to guess: unknown subject kinds and a missing default plan', async () => {
  const svc = createPartnerPlanService({ db });
  assert.deepEqual(await svc.resolve('organizer', 'x'), { error: 'invalid_subject', status: 400 });
  assert.deepEqual(await svc.subjectOf({ sub: P.member, userType: 'member' }), { error: 'partner_type_not_supported', status: 404 });
  // No approved version in force at that moment: nothing to fall back to, so no answer.
  const early = createPartnerPlanService({ db, now: () => new Date('2020-01-01T00:00:00Z') });
  assert.deepEqual(await early.resolve('trainer', P.trainer2), { error: 'plan_catalogue_unavailable', status: 503 });
  const mine = await svc.entitlementsFor({ sub: P.vendor2, userType: 'vendor' });
  assert.deepEqual(mine.subject, { partnerType: 'vendor', subjectType: 'vendor', subjectId: P.vendor2, self: true });
  assert.deepEqual(mine.entitlements, DEFAULTS.vendor);
});

// ── Database rules ──────────────────────────────────────────────────────────

test('database rules: one default per partner type, one live subscription per account, two people on an override, known types only', async () => {
  const refused = async (work, constraint) => assert.rejects(work, err => String(err.constraint || err.message).includes(constraint), constraint);
  await refused(() => db('PartnerPlan').insert({ id: uid('pplan'), key: uid('second_default'), partnerType: 'gym', name: 'X', isDefault: true }), 'partner_plan_default_uq');
  await refused(() => db('PartnerPlan').insert({ id: uid('pplan'), key: 'free', partnerType: 'gym', name: 'X' }), 'partner_plan_type_key_uq');
  await refused(() => db('PartnerPlan').insert({ id: uid('pplan'), key: uid('k'), partnerType: 'organizer', name: 'X' }), 'partner_plan_type_ck');
  await refused(() => db('PartnerPlan').where({ id: 'pplan_gym_free' }).update({ status: 'retired' }), 'partner_plan_default_active_ck');
  await refused(() => db('PartnerPlanVersion').insert({ id: uid('ppv'), planId: 'pplan_gym_free', version: 99, entitlements: '{}', status: 'approved' }), 'partner_plan_version_approved_ck');
  await refused(() => db('PartnerPlanVersion').insert({ id: uid('ppv'), planId: 'pplan_gym_free', version: 99, entitlements: '{}', priceTzs: -1 }), 'partner_plan_version_price_ck');
  await refused(() => db('PartnerBillingAccount').insert({ id: uid('pba'), subjectType: 'member', subjectId: P.member }), 'partner_billing_account_subject_ck');

  const pro = await plan('vendor', `rules_plan_${uid('k').slice(-6)}`);
  const acc = await account('vendor', P.vendor2);
  await refused(() => db('PartnerBillingAccount').insert({ id: uid('pba'), subjectType: 'vendor', subjectId: P.vendor2 }), 'partner_billing_account_subject_uq');
  await subscribe(acc, pro.versionId, 'active');
  await refused(() => db('PartnerSubscription').insert({ id: uid('psub'), billingAccountId: acc, planVersionId: pro.versionId, status: 'trialing' }), 'partner_subscription_live_uq');
  await subscribe(acc, pro.versionId, 'expired'); // history is kept alongside the live one
  await refused(() => db('PartnerSubscription').insert({ id: uid('psub'), billingAccountId: acc, planVersionId: pro.versionId, status: 'paid' }), 'partner_subscription_status_ck');
  await refused(() => override(acc, 'feature:x', true, { requestedBy: 'same_person', approvedBy: 'same_person' }), 'partner_entitlement_override_two_people_ck');
  await refused(() => override(acc, 'Feature X', true), 'partner_entitlement_override_key_ck');
  await refused(() => db('PartnerPlanVersion').where({ id: pro.versionId }).del(), 'partnersubscription_planversionid_foreign');
  await db('PartnerSubscription').where({ billingAccountId: acc }).del();
});

// ── Pure rules ──────────────────────────────────────────────────────────────

test('entitlement rules fail closed: unreadable data grants nothing; "*" covers what is not listed', () => {
  for (const bad of [null, undefined, 'not json', '[]', 42, { features: 'all', limits: [] }]) {
    assert.deepEqual(normaliseEntitlements(bad), { features: {}, limits: {} });
  }
  assert.deepEqual(
    normaliseEntitlements({ features: { ok: true, 'Bad Key': true, notBool: 'yes' }, limits: { ok: 3, frac: 1.5, low: -2, unl: -1 } }),
    { features: { ok: true }, limits: { ok: 3, unl: -1 } },
  );
  assert.equal(hasFeature({ features: {} }, 'x'), false);
  assert.equal(hasFeature({ features: { '*': true, x: false } }, 'x'), false);
  assert.equal(hasFeature({ features: { '*': true } }, 'x'), true);
  assert.equal(hasFeature(null, 'x'), false);
  assert.equal(limitOf({ limits: {} }, 'x'), 0);
  assert.equal(limitOf({ limits: { '*': -1, x: 2 } }, 'x'), 2);
  assert.equal(limitOf({ limits: { '*': -1 } }, 'x'), Infinity);

  const now = new Date('2026-12-01T00:00:00Z');
  const live = { id: 'o1', key: 'limit:x', value: 7, approvedBy: 'b', approvedAt: now, startsAt: new Date('2026-11-01T00:00:00Z') };
  assert.equal(overrideIsLive(live, now), true);
  assert.equal(overrideIsLive({ ...live, expiresAt: now }, now), false, 'expiry is exclusive');
  const merged = mergeEntitlements({ features: { '*': true }, limits: { x: 1 } }, [live, { ...live, id: 'o2', key: 'limit:y', value: 'many' }, { ...live, id: 'o3', key: 'nonsense' }], now);
  assert.deepEqual(merged, { features: { '*': true }, limits: { x: 7 }, sources: { 'limit:x': { source: 'override', overrideId: 'o1' } } });

  const versions = [
    { version: 1, status: 'approved', effectiveFrom: '2026-01-01T00:00:00Z', effectiveTo: '2026-06-01T00:00:00Z' },
    { version: 2, status: 'approved', effectiveFrom: '2026-06-01T00:00:00Z' },
    { version: 3, status: 'approved', effectiveFrom: '2027-01-01T00:00:00Z' },
    { version: 4, status: 'draft', effectiveFrom: '2026-01-01T00:00:00Z' },
  ];
  assert.equal(currentVersionOf(versions, now).version, 2);
  assert.equal(currentVersionOf(versions, new Date('2026-03-01T00:00:00Z')).version, 1);
  assert.equal(currentVersionOf(versions, new Date('2027-02-01T00:00:00Z')).version, 3);
  assert.equal(currentVersionOf(versions, new Date('2025-01-01T00:00:00Z')), null);
});
