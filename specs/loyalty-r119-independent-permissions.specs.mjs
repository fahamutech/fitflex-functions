// FitFlex Rewards (Loyalty) · D-R119 — campaign management and redemption are independent permissions.
// Owner: both. loyalty_manage only: manage, never redeem. loyalty_redeem only: redeem, never manage. Both: both.
// Neither: neither. Real routes against the isolated CI database, synthetic people only.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { ensureInit } from '../functions/index.mjs';
import { LOYALTY_FLAGS } from '../src/shared/feature-flags.mjs';
import * as R from '../src/shared/loyalty-rules.mjs';
import { createHarness, P } from './support/loyalty-campaign-harness.mjs';

await ensureInit();
const H = createHarness('r119');
const { hit, persona, gym } = H;
const W = {};
const KEYS = `spec1:${randomBytes(32).toString('hex')}`;
const RED = g => `/owner/loyalty/gyms/${g}/redemptions`;
const SET = g => `/owner/loyalty/gyms/${g}/campaign-settings`;

before(async () => {
  W.g = await gym(); W.g2 = await gym();
  for (const kind of ['owner', 'manager', 'redeemer', 'both', 'staff']) W[kind] = await persona(kind, [W.g]);
  W.owner2 = await persona('owner', [W.g2]);
  W.both2 = await persona('both', [W.g2]);
  W.manager2 = await persona('manager', [W.g2]);
  W.redeemer2 = await persona('redeemer', [W.g2]);
  await H.start();
});
beforeEach(() => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  process.env.LOYALTY = 'true'; process.env.LOYALTY_CAMPAIGNS = 'true'; process.env.LOYALTY_REDEEM = 'true';
  process.env.LOYALTY_CODE_HMAC_KEYS = KEYS;
});
after(async () => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  delete process.env.LOYALTY_CODE_HMAC_KEYS;
  await H.cleanup();
});

/** May this person use the campaign area / the redemption counter at this gym, over the real routes? */
async function reach(who, g) {
  const manage = await hit('get', P(g), who);
  const settings = await hit('get', SET(g), who);
  const redeemList = await hit('get', RED(g), who);
  const validate = await hit('post', `${RED(g)}/validate`, who, { code: '000000' });
  return { manage: manage.status, settings, redeemList: redeemList.status, validate: validate.status };
}

test('rules: access and capabilities for the five combinations (D-R119)', () => {
  const staff = acl => ({ userType: 'gym_staff', aclPermissions: acl });
  assert.deepEqual(R.gymLoyaltyAccess({ userType: 'gym_operator' }), { role: 'owner', manage: true, redeem: true });
  assert.deepEqual(R.gymLoyaltyAccess(staff(['loyalty_manage'])), { role: 'manager', manage: true, redeem: false });
  assert.deepEqual(R.gymLoyaltyAccess(staff(['loyalty_redeem'])), { role: 'staff', manage: false, redeem: true });
  assert.deepEqual(R.gymLoyaltyAccess(staff(['loyalty_redeem', 'loyalty_manage'])), { role: 'manager', manage: true, redeem: true });
  assert.deepEqual(R.gymLoyaltyAccess(staff(['members', 'checkins', 'payments', 'trainers', 'gyms', 'shop', 'communications'])), { role: null, manage: false, redeem: false });
  assert.deepEqual(R.gymLoyaltyAccess({ userType: 'member' }), { role: null, manage: false, redeem: false });
  assert.deepEqual(R.gymLoyaltyAccess({ userType: 'admin', aclPermissions: ['loyalty', 'loyalty_manage', 'loyalty_redeem'] }), { role: null, manage: false, redeem: false });

  const caps = acl => R.partnerCapabilities(R.gymLoyaltyAccess(staff(acl)));
  assert.equal(R.can('manager', 'reward.redeem'), false, 'the manager role alone never redeems');
  assert.ok(!caps(['loyalty_manage']).includes('reward.redeem'));
  assert.ok(caps(['loyalty_manage']).includes('campaign.manage'));
  assert.deepEqual(caps(['loyalty_redeem']), ['reward.redeem']);
  assert.ok(caps(['loyalty_manage', 'loyalty_redeem']).includes('reward.redeem'), 'holding both keeps redemption');
  assert.ok(caps(['loyalty_manage', 'loyalty_redeem']).includes('campaign.pause'));
  assert.deepEqual(caps(['members', 'checkins']), []);
  const owner = R.partnerCapabilities(R.gymLoyaltyAccess({ userType: 'gym_operator' }));
  for (const cap of ['campaign.submit', 'campaign.inventory', 'campaign.close_enrolment', 'reward.redeem']) assert.ok(owner.includes(cap), cap);
  for (const list of [owner, caps(['loyalty_manage', 'loyalty_redeem'])]) {
    for (const cap of ['campaign.approve', 'campaign.suspend', 'campaign.terminate', 'stamps.adjust', 'reward.review', 'gym.enable']) assert.ok(!list.includes(cap), cap);
  }
});

test('routes: each combination reaches exactly its own area', async () => {
  const owner = await reach(W.owner, W.g);
  assert.equal(owner.manage, 200); assert.equal(owner.redeemList, 200); assert.notEqual(owner.validate, 403);
  assert.deepEqual(owner.settings.body.settings.you.permissions, { manage: true, redeem: true });
  assert.ok(owner.settings.body.settings.you.capabilities.includes('reward.redeem'));

  const manager = await reach(W.manager, W.g);
  assert.equal(manager.manage, 200);
  assert.equal(manager.redeemList, 403, 'loyalty_manage alone cannot see redemptions');
  assert.equal(manager.validate, 403, 'loyalty_manage alone cannot validate a reward');
  assert.deepEqual(manager.settings.body.settings.you.permissions, { manage: true, redeem: false });
  assert.ok(!manager.settings.body.settings.you.capabilities.includes('reward.redeem'), 'the capability answer agrees with enforcement');

  const redeemer = await reach(W.redeemer, W.g);
  assert.equal(redeemer.manage, 403, 'loyalty_redeem alone cannot open campaigns');
  assert.equal(redeemer.settings.status, 403);
  assert.equal(redeemer.redeemList, 200); assert.notEqual(redeemer.validate, 403);
  assert.equal((await hit('post', P(W.g), W.redeemer, H.draftBody())).status, 403, 'and cannot create one');

  const both = await reach(W.both, W.g);
  assert.equal(both.manage, 200); assert.equal(both.redeemList, 200); assert.notEqual(both.validate, 403);
  assert.equal(both.settings.body.settings.you.role, 'manager');
  assert.deepEqual(both.settings.body.settings.you.permissions, { manage: true, redeem: true });
  assert.ok(both.settings.body.settings.you.capabilities.includes('reward.redeem'), 'both scopes keep redemption');
  assert.ok(!both.settings.body.settings.you.capabilities.includes('campaign.submit'), 'still not an owner');

  const neither = await reach(W.staff, W.g);
  assert.equal(neither.manage, 403); assert.equal(neither.settings.status, 403);
  assert.equal(neither.redeemList, 403); assert.equal(neither.validate, 403);
});

test('cross-gym: permissions at one gym give nothing at another, in either direction', async () => {
  for (const who of [W.owner, W.manager, W.redeemer, W.both]) {
    const there = await reach(who, W.g2);
    assert.notEqual(there.manage, 200); assert.notEqual(there.settings.status, 200);
    assert.equal(there.redeemList, 403); assert.equal(there.validate, 403);
    // A token that claims the other gym does not help: the user row decides.
    const forged = await reach({ ...who, gymIds: [W.g, W.g2] }, W.g2);
    assert.notEqual(forged.manage, 200); assert.equal(forged.redeemList, 403); assert.equal(forged.validate, 403);
  }
  // Different people hold different permissions at the second gym, and each keeps only their own there.
  assert.equal((await reach(W.manager2, W.g2)).manage, 200);
  assert.equal((await reach(W.manager2, W.g2)).redeemList, 403);
  assert.equal((await reach(W.redeemer2, W.g2)).redeemList, 200);
  assert.equal((await reach(W.redeemer2, W.g2)).manage, 403);
  assert.equal((await reach(W.both2, W.g)).redeemList, 403);
});

test('revocation counts at once, each permission on its own, even with an old token', async () => {
  const g = await gym();
  const p = await persona('both', [g]);
  const set = acl => db('User').where({ id: p.sub }).update({ aclPermissions: acl });
  assert.equal((await reach(p, g)).manage, 200);

  await set(['loyalty_manage', 'checkins']); // redeem revoked; the token still claims both
  let r = await reach(p, g);
  assert.equal(r.manage, 200); assert.equal(r.redeemList, 403); assert.equal(r.validate, 403);
  assert.deepEqual(r.settings.body.settings.you.permissions, { manage: true, redeem: false });

  await set(['loyalty_redeem', 'checkins']); // manage revoked instead
  r = await reach(p, g);
  assert.equal(r.manage, 403); assert.equal(r.settings.status, 403); assert.equal(r.redeemList, 200); assert.notEqual(r.validate, 403);

  await set(['checkins', 'members']); // both revoked; unrelated permissions grant nothing
  r = await reach(p, g);
  assert.equal(r.manage, 403); assert.equal(r.redeemList, 403); assert.equal(r.validate, 403);

  await set(['loyalty_manage', 'loyalty_redeem']); // granted again by the owner: both return
  r = await reach(p, g);
  assert.equal(r.manage, 200); assert.equal(r.redeemList, 200);
});

test('former employees: a removed gym, a suspended account and a deleted account lose both', async () => {
  const g = await gym();
  const moved = await persona('both', [g]);
  await db('User').where({ id: moved.sub }).update({ gymIds: [W.g2] });
  let r = await reach(moved, g);
  assert.notEqual(r.manage, 200); assert.equal(r.redeemList, 403); assert.equal(r.validate, 403);

  const suspended = await persona('both', [g]);
  await db('User').where({ id: suspended.sub }).update({ accountStatus: 'suspended' });
  r = await reach(suspended, g);
  assert.notEqual(r.manage, 200); assert.notEqual(r.redeemList, 200); assert.notEqual(r.validate, 200);

  const gone = { sub: 'usr_r119_never_existed', userType: 'gym_staff', gymIds: [g], aclPermissions: ['loyalty_manage', 'loyalty_redeem'] };
  r = await reach(gone, g);
  assert.notEqual(r.manage, 200); assert.notEqual(r.redeemList, 200); assert.notEqual(r.validate, 200);
});

test('members and FitFlex admins get neither partner area', async () => {
  const member = await persona('member');
  const admin = await persona('admin');
  for (const who of [member, admin]) {
    const r = await reach(who, W.g);
    assert.notEqual(r.manage, 200); assert.notEqual(r.redeemList, 200); assert.notEqual(r.validate, 200);
  }
});
