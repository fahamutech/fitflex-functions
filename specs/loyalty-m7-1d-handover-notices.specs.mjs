// FitFlex Rewards (Loyalty) · M7-1D — persistent "Ready for owner" handover (D-R99), recipient-specific notices (D-R100),
// manager-pause owner action items (D-R94) and inventory warnings (D-R95). Real routes on the isolated CI database,
// synthetic people only. Nothing is delivered: no push, SMS, e-mail or WhatsApp; the Notification inbox is untouched.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { db } from '../src/infra/knex-store.mjs';
import { ensureInit } from '../functions/index.mjs';
import { LOYALTY_FLAGS } from '../src/shared/feature-flags.mjs';
import * as R from '../src/shared/loyalty-rules.mjs';
import { createHarness, P, A } from './support/loyalty-campaign-harness.mjs';

const require = createRequire(import.meta.url);
const m71d = require('../db/migrations/20270427090000-loyalty-campaign-handover-notices.cjs');

await ensureInit();
const H = createHarness('m71d');
const { hit, create, approved, persona, gym, row } = H;
const W = {};

before(async () => {
  W.admin = await persona('admin');
  await H.start();
});
beforeEach(() => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  process.env.LOYALTY = 'true'; process.env.LOYALTY_CAMPAIGNS = 'true';
});
after(async () => {
  for (const f of LOYALTY_FLAGS) delete process.env[f];
  await H.cleanup();
});

const U = (c, suffix = '') => `${P(c.gymId)}/${c.id}${suffix}`;
const N = (g, suffix = '') => `/owner/loyalty/gyms/${g}/campaign-notices${suffix}`;
const PAUSE = { reasonCategory: 'reward_unavailable', reason: 'Towels out of stock this week' };
async function world() {
  const g = await gym();
  return { g, owner: await persona('owner', [g]), manager: await persona('manager', [g]), manager2: await persona('manager', [g]) };
}
const notices = async (g, who, q = '') => (await hit('GET', N(g, q), who)).body.notices;
const kinds = list => list.items.map(n => n.kind).sort();
/** Test shortcut (isolated CI database only): set the reserved count the DB normally maintains by trigger. */
async function setCommitted(id, n) {
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    await trx('LoyaltyCampaign').where({ id }).update({ committedCount: n });
  });
}
const scan = gymId => hit('POST', '/admin/loyalty/inventory-warnings/run', W.admin, { gymId });
const notificationCount = async () => Number((await db('Notification').count({ n: '*' }).first()).n);

// ── Pure rules ───────────────────────────────────────────────────────────────

test('rules: warning steps raise only the highest new level, re-arm on a drop, and repeat nothing', () => {
  const s = R.inventoryWarningStep;
  assert.deepEqual(s({ state: null, now: null }), { raise: null, epoch: 0, level: null, rearmed: false, resolveAbove: null });
  assert.equal(s({ state: { level: null, epoch: 0 }, now: 'critical' }).raise, 'critical', 'low and critical crossed at once → critical only');
  assert.equal(s({ state: { level: 'critical', epoch: 0 }, now: 'critical' }).raise, null, 'same level again → nothing');
  const drop = s({ state: { level: 'full', epoch: 2 }, now: 'low' });
  assert.equal(drop.rearmed, true); assert.equal(drop.epoch, 3); assert.equal(drop.level, 'low'); assert.equal(drop.raise, null);
  assert.equal(s({ state: { level: 'low', epoch: 3 }, now: 'full' }).raise, 'full');
  // exact integers at the thresholds
  assert.equal(R.inventoryWarningLevel({ committed: 79, total: 100 }), null);
  assert.equal(R.inventoryWarningLevel({ committed: 80, total: 100 }), 'low');
  assert.equal(R.inventoryWarningLevel({ committed: 19, total: 20 }), 'critical');
  assert.equal(R.inventoryWarningLevel({ committed: 20, total: 20 }), 'full');
});

test('rules: notice visibility follows the reader\'s current role', () => {
  const owner = { role: 'owner', userId: 'o' }; const mgr = { role: 'manager', userId: 'm' };
  assert.equal(R.noticeVisibleTo({ audience: 'owner' }, owner), true);
  assert.equal(R.noticeVisibleTo({ audience: 'owner' }, mgr), false);
  assert.equal(R.noticeVisibleTo({ audience: 'gym' }, mgr), true);
  assert.equal(R.noticeVisibleTo({ audience: 'person', recipientUserId: 'm' }, mgr), true);
  assert.equal(R.noticeVisibleTo({ audience: 'person', recipientUserId: 'm' }, owner), false, 'a personal notice is not the owner\'s');
  assert.equal(R.noticeVisibleTo({ audience: 'gym' }, { role: 'staff', userId: 's' }), false);
  assert.equal(R.noticeVisibleTo({ audience: 'gym' }, { role: null, userId: 'x' }), false);
});

// ── D-R99 handover ──────────────────────────────────────────────────────────

test('D-R99: a manager hands a draft to the owner; the owner sees the action item, submits, and it resolves itself', async () => {
  const w = await world();
  const c = (await create(w.manager, w.g)).body.campaign;
  const before = await notificationCount();
  assert.equal((await hit('POST', U(c, '/handover'), w.owner, { version: c.version })).body.error, 'role_not_allowed', 'owners submit directly');
  const h = await hit('POST', U(c, '/handover'), w.manager, { version: c.version, note: 'Ready when you are' });
  assert.equal(h.status, 201, JSON.stringify(h.body));
  assert.equal(h.body.duplicate, false);
  const again = await hit('POST', U(c, '/handover'), w.manager, { version: c.version });
  assert.equal(again.body.duplicate, true, 'the same unchanged terms → the same handover');
  assert.equal(again.body.handover.id, h.body.handover.id);

  const on = await notices(w.g, w.owner);
  assert.deepEqual(kinds(on), ['handover_ready']);
  assert.equal(on.openActions, 1); assert.equal(on.unread, 1);
  assert.equal(on.items[0].by.kind, 'gym_user'); assert.match(on.items[0].by.name, /^Loyalty m71d gym_staff /, 'D-R96: by display name');
  assert.equal((await notices(w.g, w.manager)).items.length, 0, 'owner notices are not shown to managers');

  const view = (await hit('GET', U(c, '/handover'), w.owner)).body.handover;
  assert.equal(view.current.status, 'ready'); assert.equal(view.current.changedSince, false); assert.equal(view.current.note, 'Ready when you are');
  assert.equal(view.current.preparedByYou, false);
  assert.ok(!JSON.stringify(view).includes(w.manager.sub), 'no raw actor ids');

  const sub = await hit('POST', U(c, '/submit'), w.owner, { version: c.version });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  const after = await notices(w.g, w.owner);
  assert.equal(after.openActions, 0);
  assert.equal(after.items[0].resolution, 'submitted');
  assert.equal((await hit('GET', U(c, '/handover'), w.manager)).body.handover.history[0].status, 'submitted');
  const hist = (await hit('GET', U(c, '/history'), w.owner)).body.history;
  assert.ok(hist.some(e => e.data?.handover === 'ready'), 'the handover is in the campaign history');
  assert.equal(await notificationCount(), before, 'nothing went to the push/inbox Notification table');
});

test('D-R99: editing the terms makes the handover stale; the owner sees no out-of-date action', async () => {
  const w = await world();
  const c = (await create(w.manager, w.g)).body.campaign;
  await hit('POST', U(c, '/handover'), w.manager, { version: c.version });
  const ed = await hit('PUT', U(c, '/draft'), w.manager, { ...H.draftBody(), version: c.version, stampsRequired: 8 });
  assert.equal(ed.status, 200, JSON.stringify(ed.body));
  const v = (await hit('GET', U(c, '/handover'), w.owner)).body.handover;
  assert.equal(v.current, null);
  assert.equal(v.history[0].status, 'stale'); assert.equal(v.history[0].closeReason, 'terms_changed');
  const on = await notices(w.g, w.owner);
  assert.equal(on.openActions, 0); assert.equal(on.items[0].resolution, 'invalidated');
  // an unchanged save keeps it ready
  const c2 = (await row(c.id));
  const h2 = await hit('POST', U(c, '/handover'), w.manager, { version: c2.version });
  assert.equal(h2.status, 201);
  const same = await hit('PUT', U(c, '/draft'), w.manager, { ...H.draftBody(), version: c2.version, stampsRequired: 8, startsAt: ed.body.campaign.startsAt, endsAt: ed.body.campaign.endsAt });
  assert.equal(same.status === 200 || same.body.error === 'no_changes', true, JSON.stringify(same.body));
  if (same.status === 200) assert.equal((await hit('GET', U(c, '/handover'), w.owner)).body.handover.current?.status, 'ready', 'unchanged terms stay ready');
});

test('D-R99: the owner returns a handover to its manager only; other managers never see it; acknowledged once', async () => {
  const w = await world();
  const c = (await create(w.manager, w.g)).body.campaign;
  const h = (await hit('POST', U(c, '/handover'), w.manager, { version: c.version })).body.handover;
  assert.equal((await hit('POST', U(c, '/handover/return'), w.manager, { handoverId: h.id, reason: 'Change reward' })).body.error, 'owner_required');
  assert.equal((await hit('POST', U(c, '/handover/return'), w.owner, { handoverId: 'lch_other', reason: 'Change reward' })).body.error, 'handover_stale');
  assert.equal((await hit('POST', U(c, '/handover/return'), w.owner, { handoverId: h.id })).status, 422, 'a reason is required');
  const r = await hit('POST', U(c, '/handover/return'), w.owner, { handoverId: h.id, reason: 'Please use a cheaper reward' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await hit('POST', U(c, '/handover/return'), w.owner, { handoverId: h.id, reason: 'again please' })).body.error, 'no_handover');

  const mine = await notices(w.g, w.manager);
  assert.deepEqual(kinds(mine), ['handover_returned']);
  assert.equal(mine.items[0].data.reason, 'Please use a cheaper reward');
  assert.equal(mine.items[0].acknowledgeable, true);
  assert.equal((await notices(w.g, w.manager2)).items.length, 0, 'another manager does not see it');
  assert.ok(!kinds(await notices(w.g, w.owner)).includes('handover_returned'), 'nor does the owner');
  const nid = mine.items[0].id;
  assert.equal((await hit('POST', N(w.g, `/${nid}/resolve`), w.manager2, { resolution: 'acknowledged' })).body.error, 'notice_not_found', 'no probing other people\'s notices');
  const ack = await hit('POST', N(w.g, `/${nid}/resolve`), w.manager, { resolution: 'acknowledged' });
  assert.equal(ack.body.duplicate, false);
  assert.equal((await hit('POST', N(w.g, `/${nid}/resolve`), w.manager, { resolution: 'acknowledged' })).body.duplicate, true, 'idempotent');
});

test('D-R99: discarding a handed-over draft withdraws the handover and its action item', async () => {
  const w = await world();
  const c = (await create(w.manager, w.g)).body.campaign;
  await hit('POST', U(c, '/handover'), w.manager, { version: c.version });
  const d = await hit('POST', U(c, '/discard'), w.manager, { version: c.version });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal((await hit('GET', U(c, '/handover'), w.owner)).body.handover.history[0].status, 'withdrawn');
  assert.equal((await notices(w.g, w.owner)).openActions, 0);
});

// ── D-R94 manager pause → owner action ───────────────────────────────────────

test('D-R94: a manager\'s pause asks the owner to review it; resume resolves it; an owner\'s own pause asks nothing', async () => {
  const w = await world();
  const c = await approved(w.owner, W.admin, w.g);
  const cur = await row(c.id);
  const p = await hit('POST', U(c, '/pause'), w.manager, { version: cur.version, ...PAUSE });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  const on = await notices(w.g, w.owner, '?state=action');
  assert.deepEqual(kinds(on), ['manager_pause']);
  assert.equal(on.items[0].data.reasonCategory, 'reward_unavailable');
  assert.equal((await notices(w.g, w.manager)).items.length, 0, 'the item is the owner\'s');
  const res = await hit('POST', U(c, '/resume'), w.owner, { version: (await row(c.id)).version });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const after = await notices(w.g, w.owner);
  assert.equal(after.openActions, 0); assert.equal(after.items[0].resolution, 'resumed');
  // owner's own pause: no action item
  await hit('POST', U(c, '/pause'), w.owner, { version: (await row(c.id)).version, ...PAUSE });
  assert.equal((await notices(w.g, w.owner)).items.length, 1, 'still only the one notice');
});

// ── D-R95 inventory warnings ────────────────────────────────────────────────

test('D-R95: warnings at 80/95/100% — highest only, deduplicated, re-armed after an increase, delivered nowhere', async () => {
  const w = await world();
  const c = await approved(w.owner, W.admin, w.g, { inventoryTotal: 20 });
  const before = await notificationCount();
  await setCommitted(c.id, 15);
  let r = (await scan(w.g)).body;
  assert.deepEqual(r.raised, [], '75% → nothing');
  await setCommitted(c.id, 19);
  r = (await scan(w.g)).body;
  assert.deepEqual(r.raised, [{ campaignId: c.id, level: 'critical' }], '80% and 95% crossed together → one critical notice');
  const three = await Promise.all([scan(w.g), scan(w.g), scan(w.g)]);
  assert.ok(three.every(x => x.status === 200 && x.body.raised.length === 0), 'repeated and concurrent runs raise nothing more');
  let mgr = await notices(w.g, w.manager);
  assert.deepEqual(kinds(mgr), ['inventory_critical'], 'low/critical are for the whole management team');
  assert.equal(mgr.items[0].actionRequired, false);

  await setCommitted(c.id, 20);
  r = (await scan(w.g)).body;
  assert.deepEqual(r.raised, [{ campaignId: c.id, level: 'full' }]);
  assert.deepEqual(kinds(await notices(w.g, w.manager)), ['inventory_critical'], 'full is the owner\'s action (only they can add)');
  const own = await notices(w.g, w.owner, '?state=action');
  assert.deepEqual(kinds(own), ['inventory_full']);

  // the owner adds inventory → level drops → re-armed; the open full item resolves itself
  const inc = await hit('POST', U(c, '/inventory'), w.owner, { version: (await row(c.id)).version, inventoryTotal: 40 });
  assert.equal(inc.status, 200, JSON.stringify(inc.body));
  const st = await db('LoyaltyInventoryWarning').where({ campaignId: c.id }).first();
  assert.equal(st.level, null); assert.equal(st.epoch, 1);
  const resolved = (await notices(w.g, w.owner)).items.find(n => n.kind === 'inventory_full');
  assert.equal(resolved.resolution, 'rearmed');
  // crossing again after re-arming raises again
  await setCommitted(c.id, 32);
  assert.deepEqual((await scan(w.g)).body.raised, [{ campaignId: c.id, level: 'low' }]);
  assert.equal(await notificationCount(), before, 'no push/inbox notification');
});

// ── D-R100 recipients, reads and permissions ────────────────────────────────

test('D-R100: read state is per person; reading never resolves; another gym sees nothing', async () => {
  const w = await world();
  const c = await approved(w.owner, W.admin, w.g, { inventoryTotal: 10 });
  await setCommitted(c.id, 10);
  await scan(w.g);
  const full = (await notices(w.g, w.owner)).items[0];
  assert.equal(full.kind, 'inventory_full');
  const rd = await hit('POST', N(w.g, `/${full.id}/read`), w.owner);
  assert.equal(rd.status, 200);
  assert.equal((await hit('POST', N(w.g, `/${full.id}/read`), w.owner)).status, 200, 'idempotent');
  const after = (await notices(w.g, w.owner)).items[0];
  assert.equal(after.read, true); assert.equal(after.resolved, false, 'reading is not resolving');

  const other = await world();
  assert.equal((await hit('GET', N(w.g), other.owner)).status, 403, 'another gym\'s owner is refused');
  assert.equal((await hit('POST', N(w.g, `/${full.id}/read`), other.owner)).status, 403);
  assert.equal((await hit('POST', N(other.g, `/${full.id}/read`), other.owner)).body.error, 'notice_not_found', 'not found through their own gym either');
  assert.equal((await hit('POST', N(w.g, `/${full.id}/resolve`), w.owner, { resolution: 'done' })).status, 422);
});

test('D-R100: removing a manager\'s Rewards permission hides notices at once (no stale access)', async () => {
  const w = await world();
  const c = await approved(w.owner, W.admin, w.g, { inventoryTotal: 20 });
  await setCommitted(c.id, 19);
  await scan(w.g);
  const n = (await notices(w.g, w.manager)).items[0];
  assert.equal(n.kind, 'inventory_critical');
  await db('User').where({ id: w.manager.sub }).update({ aclPermissions: ['members'] });
  // the token still claims loyalty_manage; the database is authoritative
  const r = await hit('GET', N(w.g), w.manager);
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal((await hit('POST', N(w.g, `/${n.id}/read`), w.manager)).status, 403);
  const staff = await persona('staff', [w.g]);
  assert.equal((await hit('GET', N(w.g), staff)).status, 403, 'front-desk staff see no campaign notices');
});

test('concurrency: parallel handovers of the same terms make one handover and one action item', async () => {
  const w = await world();
  const c = (await create(w.manager, w.g)).body.campaign;
  const all = await Promise.all(Array.from({ length: 5 }, () => hit('POST', U(c, '/handover'), w.manager, { version: c.version })));
  assert.ok(all.every(x => x.status === 201 || x.status === 200), JSON.stringify(all.map(x => x.body)));
  assert.equal(Number((await db('LoyaltyCampaignHandover').where({ campaignId: c.id }).count({ n: '*' }).first()).n), 1);
  assert.equal(Number((await db('LoyaltyCampaignNotice').where({ campaignId: c.id }).count({ n: '*' }).first()).n), 1);
  // a stale campaign version is refused
  await hit('PUT', U(c, '/draft'), w.manager, { ...H.draftBody(), version: c.version, stampsRequired: 7 });
  assert.equal((await hit('POST', U(c, '/handover'), w.manager, { version: c.version })).body.error, 'version_conflict');
});

test('money and check-in tables are untouched by handovers, notices and warnings', async () => {
  const before = await H.moneyCounts();
  const w = await world();
  const c = (await create(w.manager, w.g)).body.campaign;
  await hit('POST', U(c, '/handover'), w.manager, { version: c.version });
  await scan(w.g);
  await notices(w.g, w.owner);
  assert.deepEqual(await H.moneyCounts(), before);
});

// ── Migration ────────────────────────────────────────────────────────────────

test('migration: notices and handovers are append-only; down fails closed while any exists', async () => {
  const w = await world();
  const c = (await create(w.manager, w.g)).body.campaign;
  await hit('POST', U(c, '/handover'), w.manager, { version: c.version });
  const n = await db('LoyaltyCampaignNotice').where({ campaignId: c.id }).first();
  await assert.rejects(db('LoyaltyCampaignNotice').where({ id: n.id }).update({ kind: 'manager_pause' }), /only an open action/);
  await assert.rejects(db('LoyaltyCampaignNotice').where({ id: n.id }).del(), /notices are kept/);
  const h = await db('LoyaltyCampaignHandover').where({ campaignId: c.id }).first();
  await assert.rejects(db('LoyaltyCampaignHandover').where({ id: h.id }).update({ fingerprint: 'x' }), /only a ready handover/);
  await assert.rejects(db('LoyaltyCampaignHandover').where({ id: h.id }).del(), /handovers are kept/);
  await assert.rejects(db.transaction(async trx => { await m71d.down(trx); }), /fails closed/);
  await assert.rejects(db('LoyaltyCampaignNotice').insert({ id: 'lcn_bad', gymId: w.g, campaignId: c.id, kind: 'handover_returned', audience: 'person',
    actionRequired: true, dedupeKey: 'bad', createdBy: 'x', createdAt: new Date() }), /audience_check/, 'a personal notice needs its recipient');
  assert.deepEqual(m71d.TABLES.length, 4);
});

test('G4 contract: every M7-1D route answers its documented codes', async () => {
  const w = await world();
  const c = (await create(w.manager, w.g)).body.campaign;
  assert.equal((await hit('POST', U(c, '/handover'), w.manager, {})).status, 422, 'version required');
  assert.equal((await hit('POST', U(c, '/handover'), w.manager, { version: c.version, note: 'x'.repeat(501) })).status, 422);
  assert.equal((await hit('GET', `${P(w.g)}/lc_nope/handover`, w.owner)).body.error, 'campaign_not_found');
  assert.equal((await hit('POST', U(c, '/handover/return'), w.owner, { handoverId: 'x', reason: 'abc' })).body.error, 'no_handover');
  assert.equal((await hit('POST', N(w.g, '/lcn_nope/read'), w.owner)).body.error, 'notice_not_found');
  delete process.env.LOYALTY_CAMPAIGNS;
  assert.equal((await hit('GET', N(w.g), w.owner)).status, 404, 'switch off → feature_disabled');
  process.env.LOYALTY_CAMPAIGNS = 'true';
  for (const code of ['notice_not_found', 'not_acknowledgeable', 'no_handover', 'handover_stale', 'validation_blocked']) assert.ok(R.CAMPAIGN_ERROR_CODES[code], code);
  assert.equal((await hit('POST', '/admin/loyalty/inventory-warnings/run', w.owner, {})).status, 403, 'the processor is admin-only');
  void A;
});
