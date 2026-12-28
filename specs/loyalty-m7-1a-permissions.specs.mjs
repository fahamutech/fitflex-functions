// FitFlex Rewards (Loyalty) · M7-1A — partner campaign permissions (D-R81 owner-only commercial actions, D-R92 withdrawal,
// D-R93 draft discard, D-R94 structured pause reasons). Real routes against the isolated CI database, synthetic people only.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/infra/knex-store.mjs';
import { ensureInit } from '../functions/index.mjs';
import { LOYALTY_FLAGS } from '../src/shared/feature-flags.mjs';
import * as R from '../src/shared/loyalty-rules.mjs';
import { createHarness, P, A, DAY } from './support/loyalty-campaign-harness.mjs';

await ensureInit();
const H = createHarness('m71a');
const { hit, create, submitted, approved, persona, gym, row } = H;
const W = {};

before(async () => {
  W.g = await gym(); W.g2 = await gym();
  W.owner = await persona('owner', [W.g]);
  W.manager = await persona('manager', [W.g]);
  W.manager2 = await persona('manager', [W.g]);
  W.both = await persona('both', [W.g]);
  W.redeemer = await persona('redeemer', [W.g]);
  W.staff = await persona('staff', [W.g]);
  W.otherOwner = await persona('owner', [W.g2]);
  W.otherManager = await persona('manager', [W.g2]);
  W.member = await persona('member');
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
/** A fresh gym with its own people: one live campaign per gym, so tests that submit get their own. */
async function world() {
  const g = await gym();
  return { g, owner: await persona('owner', [g]), manager: await persona('manager', [g]), manager2: await persona('manager', [g]), both: await persona('both', [g]) };
}
const PAUSE = { reasonCategory: 'reward_unavailable', reason: 'Towels out of stock this week' };
const events = (campaignId, action) => db('AuditLog').where({ target: campaignId, action });

// ── Rules ────────────────────────────────────────────────────────────────────

test('rules: owner-only capabilities (D-R81, D-R92); managers keep draft work, pause and resume', () => {
  for (const cap of ['campaign.submit', 'campaign.withdraw', 'campaign.inventory', 'campaign.cancel']) {
    assert.equal(R.can('owner', cap), true, cap);
    assert.equal(R.can('manager', cap), false, cap);
    assert.equal(R.can('staff', cap), false, cap);
  }
  for (const cap of ['campaign.manage', 'campaign.pause', 'campaign.resume', 'campaign.discard']) {
    assert.equal(R.can('manager', cap), true, cap);
    assert.equal(R.can('staff', cap), false, cap);
  }
  assert.equal(R.checkCampaignMove({ from: 'draft', to: 'pending_approval', role: 'manager' }).error, 'role_not_allowed');
  assert.equal(R.checkCampaignMove({ from: 'pending_approval', to: 'draft', role: 'manager' }).error, 'role_not_allowed');
  assert.deepEqual(R.checkCampaignMove({ from: 'pending_approval', to: 'draft', role: 'owner' }), { ok: true });
});

test('rules: pause reason needs a known category and a 3–500 character explanation (D-R94)', () => {
  assert.deepEqual(R.PAUSE_REASON_CATEGORIES, ['reward_unavailable', 'equipment_failure', 'staffing_issue', 'temporary_closure', 'configuration_issue', 'suspected_misuse', 'other']);
  assert.deepEqual(R.checkPauseReason({}).fields.map(f => `${f.path}:${f.code}`), ['reasonCategory:required', 'reason:required']);
  assert.deepEqual(R.checkPauseReason({ reasonCategory: 'holiday', reason: 'ok!' }).fields.map(f => f.path), ['reasonCategory']);
  assert.deepEqual(R.checkPauseReason({ reasonCategory: 'other', reason: 'no' }).fields, [{ path: 'reason', code: 'length' }]);
  assert.deepEqual(R.checkPauseReason({ reasonCategory: 'other', reason: 'x'.repeat(501) }).fields, [{ path: 'reason', code: 'length' }]);
  assert.deepEqual(R.checkPauseReason({ reasonCategory: 'other', reason: '  Leak  ' }).value, { category: 'other', explanation: 'Leak' });
});

test('rules: discard — owners any draft; managers only their own original draft that never reached FitFlex (D-R93)', () => {
  const c = { createdBy: 'm1' };
  assert.deepEqual(R.checkDiscard({ role: 'owner', actorId: 'o', campaign: c, isRevision: true, everSubmitted: true }), { ok: true });
  assert.deepEqual(R.checkDiscard({ role: 'manager', actorId: 'm1', campaign: c, isRevision: false, everSubmitted: false }), { ok: true });
  assert.equal(R.checkDiscard({ role: 'manager', actorId: 'm2', campaign: c, isRevision: false, everSubmitted: false }).rule, 'not_creator');
  assert.equal(R.checkDiscard({ role: 'manager', actorId: 'm1', campaign: c, isRevision: false, everSubmitted: true }).rule, 'submission_history');
  assert.equal(R.checkDiscard({ role: 'manager', actorId: 'm1', campaign: c, isRevision: true, everSubmitted: false }).rule, 'revision');
  assert.equal(R.checkDiscard({ role: 'staff', actorId: 'm1', campaign: c, isRevision: false, everSubmitted: false }).error, 'role_not_allowed');
});

// ── Permission matrix over every route ──────────────────────────────────────

test('matrix: redeem-only staff, ordinary staff, members and admins cannot use partner campaign routes', async () => {
  const c = (await create(W.owner, W.g)).body.campaign;
  for (const who of [W.redeemer, W.staff]) {
    for (const [m, u, b] of [['GET', P(W.g)], ['POST', P(W.g), H.draftBody()], ['GET', U(c)], ['POST', U(c, '/submit'), { version: c.version }],
      ['POST', U(c, '/discard'), { version: c.version }], ['POST', U(c, '/pause'), { version: c.version, ...PAUSE }]]) {
      const r = await hit(m, u, who, b);
      assert.deepEqual([r.status, r.body.error], [403, 'acl_forbidden'], `${m} ${u}`);
    }
  }
  assert.equal((await hit('GET', P(W.g), W.member)).status, 403);
  assert.equal((await hit('POST', U(c, '/submit'), W.admin, { version: c.version })).status, 403);
  assert.equal((await row(c.id)).status, 'draft');
});

test('matrix: another gym\'s owner or manager gets 403 on the list and 404 on every campaign route (no probing)', async () => {
  const c = (await create(W.owner, W.g)).body.campaign;
  for (const who of [W.otherOwner, W.otherManager]) {
    assert.deepEqual([(await hit('GET', P(W.g), who)).status], [403]);
    for (const [m, s, b] of [['GET', ''], ['GET', '/history'], ['POST', '/submit', { version: c.version }], ['POST', '/withdraw', { version: c.version }],
      ['POST', '/discard', { version: c.version }], ['POST', '/pause', { version: c.version, ...PAUSE }], ['POST', '/inventory', { version: c.version, inventoryTotal: 99 }]]) {
      assert.equal((await hit(m, U(c, s), who, b)).status, 404, `${s}`);
    }
  }
});

test('matrix: managers (and staff holding both scopes) do draft work but every owner-only action is refused', async () => {
  const w = await world();
  for (const mgr of [w.manager, w.both]) {
    const made = await create(mgr, w.g);
    assert.equal(made.status, 201);
    let c = made.body.campaign;
    const e = await hit('PUT', U(c, '/draft'), mgr, { version: c.version, stampsRequired: 8 });
    assert.equal(e.status, 200);
    c = e.body.campaign;
    assert.deepEqual((await hit('POST', U(c, '/validate'), mgr)).body, { valid: true, fields: [] });
    const s = await hit('POST', U(c, '/submit'), mgr, { version: c.version });
    assert.deepEqual([s.status, s.body.error], [403, 'owner_required']);
    const x = await hit('POST', U(c, '/cancel'), mgr, { version: c.version, reason: 'not mine to cancel' });
    assert.deepEqual([x.status, x.body.error], [403, 'role_not_allowed']);
    assert.equal((await row(c.id)).status, 'draft');
    // The owner submits it; the manager cannot withdraw the owner's submission (D-R92).
    const os = await hit('POST', U(c, '/submit'), w.owner, { version: c.version });
    assert.equal(os.status, 200);
    const mw = await hit('POST', U(c, '/withdraw'), mgr, { version: os.body.campaign.version });
    assert.deepEqual([mw.status, mw.body.error], [403, 'owner_required']);
    assert.equal((await row(c.id)).status, 'pending_approval');
    const ow = await hit('POST', U(c, '/withdraw'), w.owner, { version: os.body.campaign.version });
    assert.equal(ow.body.campaign.status, 'draft');
  }
});

test('matrix: revisions — a manager prepares one; only the owner submits or withdraws it; inventory is owner-only', async () => {
  const w = await world();
  let c = await approved(w.owner, W.admin, w.g);
  const rv = await hit('POST', U(c, '/revisions'), w.manager, { version: c.version, stampsRequired: 9 });
  assert.equal(rv.status, 201, JSON.stringify(rv.body));
  c = rv.body.campaign;
  const ms = await hit('POST', U(c, '/submit'), w.manager, { version: c.version });
  assert.deepEqual([ms.status, ms.body.error], [403, 'owner_required']);
  assert.equal((await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'pending_approval' }).first()), undefined);
  const os = await hit('POST', U(c, '/submit'), w.owner, { version: c.version });
  assert.equal(os.status, 200);
  c = os.body.campaign;
  const mw = await hit('POST', U(c, '/withdraw'), w.manager, { version: c.version });
  assert.deepEqual([mw.status, mw.body.error], [403, 'owner_required']);
  assert.ok(await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'pending_approval' }).first());
  const mi = await hit('POST', U(c, '/inventory'), w.manager, { version: c.version, inventoryTotal: 40 });
  assert.deepEqual([mi.status, mi.body.error], [403, 'owner_required']);
  assert.equal((await row(c.id)).inventoryTotal, 20);
  const oi = await hit('POST', U(c, '/inventory'), w.owner, { version: c.version, inventoryTotal: 40 });
  assert.equal(oi.body.campaign.inventoryTotal, 40);
  assert.equal((await events(c.id, 'loyalty.campaign_inventory_increased')).length, 1);
});

test('matrix: a manager cannot reach owner-only actions indirectly (draft inventory is only the owner\'s once submitted; revisions refuse inventory)', async () => {
  const w = await world();
  let c = await approved(w.owner, W.admin, w.g, {});
  const rv = await hit('POST', U(c, '/revisions'), w.manager, { version: c.version, inventoryTotal: 500 });
  assert.deepEqual([rv.status, rv.body.fields?.[0]], [422, { path: 'inventoryTotal', code: 'use_inventory_operation' }]);
  c = (await hit('POST', U(c, '/revisions'), w.manager, { version: c.version, endsAt: new Date(Date.now() + 90 * DAY).toISOString() })).body.campaign;
  const e = await hit('PUT', U(c, '/draft'), w.manager, { version: c.version, inventoryTotal: 500 });
  assert.equal(e.status, 200);
  assert.equal((await row(c.id)).inventoryTotal, 20, 'a revision draft never changes inventory');
});

// ── Former staff and revoked permissions ─────────────────────────────────────

test('former staff: a token that still claims the gym is refused once the gym or scope is gone from the user record', async () => {
  const c = (await create(W.owner, W.g)).body.campaign;
  const gone = await persona('manager', [W.g]);
  await db('User').where({ id: gone.sub }).update({ gymIds: [W.g2] });
  assert.equal((await hit('GET', P(W.g), gone)).status, 403);
  assert.equal((await hit('GET', U(c), gone)).status, 404);
  const revoked = await persona('manager', [W.g]);
  await db('User').where({ id: revoked.sub }).update({ aclPermissions: ['loyalty_redeem'] });
  const r = await hit('PUT', U(c, '/draft'), revoked, { version: c.version, stampsRequired: 7 });
  assert.deepEqual([r.status, r.body.error], [403, 'acl_forbidden']);
  const suspended = await persona('owner', [W.g]);
  await db('User').where({ id: suspended.sub }).update({ accountStatus: 'suspended' });
  assert.equal((await hit('PUT', U(c, '/draft'), suspended, { version: c.version, stampsRequired: 7 })).status, 403);
  // An owner who no longer holds the gym is refused too (authoritative gym relationship).
  const exOwner = await persona('owner', [W.g]);
  await db('User').where({ id: exOwner.sub }).update({ gymIds: [] });
  assert.equal((await hit('POST', U(c, '/submit'), exOwner, { version: c.version })).status, 404);
  assert.equal((await row(c.id)).version, c.version);
});

test('revoked mid-operation: a scope removed while the request waits on the user row is honoured; nothing changes', async () => {
  const w = await world();
  const c = await approved(w.owner, W.admin, w.g);
  const m = await persona('manager', [w.g]);
  const trx = await db.transaction();
  await trx('User').where({ id: m.sub }).forUpdate().first('id');
  await trx('User').where({ id: m.sub }).update({ aclPermissions: [] });
  const pending = hit('POST', U(c, '/pause'), m, { version: c.version, ...PAUSE });
  await new Promise(r => setTimeout(r, 250));
  await trx.commit();
  const r = await pending;
  assert.deepEqual([r.status, r.body.error], [403, 'acl_forbidden']);
  assert.equal((await row(c.id)).status, 'scheduled');
  assert.equal((await events(c.id, 'loyalty.campaign_paused')).length, 0);
});

// ── D-R93 discard ────────────────────────────────────────────────────────────

test('discard: a manager discards only their own never-submitted original draft; it is audited with a snapshot', async () => {
  const w = await world();
  const c = (await create(w.manager, w.g)).body.campaign;
  const d = await hit('POST', U(c, '/discard'), w.manager, { version: c.version });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  const saved = await row(c.id);
  assert.deepEqual([saved.status, saved.endReason], ['cancelled', 'discarded']);
  assert.equal((await db('LoyaltyCampaignTerms').where({ campaignId: c.id }).first()).status, 'withdrawn');
  const [a] = await events(c.id, 'loyalty.campaign_draft_discarded');
  assert.equal(a.actor, w.manager.sub);
  assert.equal(a.before.terms.name.en, 'Visit 10 times');
  assert.equal(a.after.gymId, w.g);
  const ev = await db('LoyaltyEvent').where({ campaignId: c.id, toState: 'cancelled' }).first();
  assert.equal(ev.data.actorRole, 'manager');
});

test('discard: managers may not discard owner drafts, another manager\'s draft, rejected or withdrawn campaigns, or revisions', async () => {
  const w = await world();
  const refuse = async (c, rule) => {
    const r = await hit('POST', U(c, '/discard'), w.manager, { version: c.version });
    assert.deepEqual([r.status, r.body.error, r.body.rule], [403, 'owner_required', rule]);
    assert.notEqual((await row(c.id)).status, 'cancelled');
  };
  await refuse((await create(w.owner, w.g)).body.campaign, 'not_creator');
  await refuse((await create(w.manager2, w.g)).body.campaign, 'not_creator');
  // Rejected: the manager wrote it, the owner submitted, FitFlex rejected it → status draft again, but with history.
  const rj = (await create(w.manager, w.g)).body.campaign;
  const s = (await hit('POST', U(rj, '/submit'), w.owner, { version: rj.version })).body.campaign;
  const back = (await hit('POST', `${A}/${rj.id}/reject`, W.admin, { version: s.version, reason: 'Reward text unclear', reasonCategory: 'reward_details', requiredChanges: [{ message: 'Describe the reward clearly' }] })).body.campaign;
  assert.equal(back.status, 'draft');
  await refuse(back, 'submission_history');
  // Withdrawn by the owner → draft again, with history.
  const wd = (await create(w.manager, w.g)).body.campaign;
  const s2 = (await hit('POST', U(wd, '/submit'), w.owner, { version: wd.version })).body.campaign;
  const wdn = (await hit('POST', U(wd, '/withdraw'), w.owner, { version: s2.version })).body.campaign;
  await refuse(wdn, 'submission_history');
  // A revision draft of a running campaign.
  const run = await approved(w.owner, W.admin, w.g);
  const rv = (await hit('POST', U(run, '/revisions'), w.manager, { version: run.version, stampsRequired: 9 })).body.campaign;
  await refuse(rv, 'revision');
  // The owner keeps draft management: discards the rejected draft and the revision (the running campaign is untouched).
  assert.equal((await hit('POST', U(back, '/discard'), w.owner, { version: back.version })).body.campaign.status, 'cancelled');
  const od = await hit('POST', U(rv, '/discard'), w.owner, { version: rv.version });
  assert.equal(od.body.campaign.status, 'scheduled');
  assert.equal(od.body.campaign.openTerms, null);
  assert.equal((await db('LoyaltyCampaignTerms').where({ campaignId: rv.id, status: 'approved' }).first()).stampsRequired, 10);
});

test('discard: stale version and retries — the second identical request changes nothing', async () => {
  const w = await world();
  const c = (await create(w.manager, w.g)).body.campaign;
  const [a, b] = await Promise.all([1, 2].map(() => hit('POST', U(c, '/discard'), w.manager, { version: c.version })));
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal((await events(c.id, 'loyalty.campaign_draft_discarded')).length, 1);
  const cur = await row(c.id);
  const again = await hit('POST', U(c, '/discard'), w.manager, { version: cur.version });
  assert.deepEqual([again.status, again.body.error, again.body.campaignStatus], [409, 'invalid_transition', 'cancelled'], 'a discarded campaign is no longer a draft');
});

// ── D-R94 pause ──────────────────────────────────────────────────────────────

test('pause: structured reason required; actor, time, gym, campaign and reason kept; a manager\'s pause flags the owner', async () => {
  const w = await world();
  let c = await approved(w.owner, W.admin, w.g);
  for (const body of [{}, { reasonCategory: 'holiday', reason: 'Closed' }, { reasonCategory: 'other', reason: 'x' }]) {
    const r = await hit('POST', U(c, '/pause'), w.manager, { version: c.version, ...body });
    assert.equal(r.status, 422, JSON.stringify(body));
  }
  const r = await hit('POST', U(c, '/pause'), w.manager, { version: c.version, ...PAUSE });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  c = r.body.campaign;
  assert.deepEqual([c.status, c.holdKind, c.holdReasonCategory, c.holdReason], ['paused', 'voluntary', 'reward_unavailable', PAUSE.reason]);
  const ev = await db('LoyaltyEvent').where({ campaignId: c.id, toState: 'paused' }).first();
  assert.deepEqual([ev.actorId, ev.gymId, ev.reason, ev.data.reasonCategory, ev.data.ownerReviewRequired, ev.data.actorRole],
    [w.manager.sub, w.g, PAUSE.reason, 'reward_unavailable', true, 'manager']);
  assert.ok(ev.at);
  const [au] = await events(c.id, 'loyalty.campaign_paused');
  assert.deepEqual([au.actor, au.after.reasonCategory, au.after.ownerReviewRequired, au.after.gymId], [w.manager.sub, 'reward_unavailable', true, w.g]);
  // Resume clears the category; an owner's own pause does not flag the owner.
  c = (await hit('POST', U(c, '/resume'), w.manager, { version: c.version })).body.campaign;
  assert.deepEqual([c.status, c.holdReasonCategory], ['active', null]);
  c = (await hit('POST', U(c, '/pause'), w.owner, { version: c.version, reasonCategory: 'staffing_issue', reason: 'Trainer away' })).body.campaign;
  const ownerEv = await db('LoyaltyEvent').where({ campaignId: c.id, toState: 'paused' }).orderBy('at', 'desc').first();
  assert.equal(ownerEv.data.ownerReviewRequired, false);
});

test('pause and resume never override a FitFlex suspension, expiry or the campaign window', async () => {
  const w = await world();
  let c = await approved(w.owner, W.admin, w.g);
  c = (await hit('POST', U(c, '/pause'), w.owner, { version: c.version, ...PAUSE })).body.campaign;
  // FitFlex suspends on top of the partner's pause: the partner's category is cleared and the hold is FitFlex's.
  c = (await hit('POST', `${A}/${c.id}/suspend`, W.admin, { version: c.version, reason: 'Checking visits', holdKind: 'suspected_fraud' })).body.campaign;
  assert.deepEqual([c.holdBy, c.holdKind, c.holdReasonCategory], ['admin', 'suspected_fraud', null]);
  for (const who of [w.owner, w.manager]) {
    const r = await hit('POST', U(c, '/resume'), who, { version: c.version });
    assert.deepEqual([r.status, r.body.error], [403, 'admin_hold']);
    const p = await hit('POST', U(c, '/pause'), who, { version: c.version, ...PAUSE });
    assert.equal(p.status, 409);
  }
  assert.equal((await row(c.id)).holdBy, 'admin');
  // A database writer that sets a category on a campaign the partner has not paused gets it cleared.
  await db('LoyaltyCampaign').where({ id: c.id }).update({ holdReasonCategory: 'other' });
  assert.equal((await row(c.id)).holdReasonCategory, null);
  // An ended window cannot be resumed.
  const w2 = await world();
  const e = await approved(w2.owner, W.admin, w2.g);
  let p = (await hit('POST', U(e, '/pause'), w2.owner, { version: e.version, ...PAUSE })).body.campaign;
  await db.raw('ALTER TABLE "LoyaltyCampaign" DISABLE TRIGGER loyaltycampaign_guard');
  try { await db('LoyaltyCampaign').where({ id: e.id }).update({ startsAt: new Date(Date.now() - 2 * DAY), endsAt: new Date(Date.now() - 1000) }); } finally { await db.raw('ALTER TABLE "LoyaltyCampaign" ENABLE TRIGGER loyaltycampaign_guard'); }
  p = await row(e.id);
  const r = await hit('POST', U(e, '/resume'), w2.manager, { version: p.version });
  assert.deepEqual([r.status, r.body.error], [409, 'campaign_ended']);
});

// ── Concurrency, stale versions, retries ─────────────────────────────────────

test('concurrency: parallel owner submits and parallel pauses — exactly one wins; stale retries are refused and write nothing', async () => {
  const w = await world();
  const c = (await create(w.owner, w.g)).body.campaign;
  const subs = await Promise.all([1, 2].map(() => hit('POST', U(c, '/submit'), w.owner, { version: c.version })));
  assert.deepEqual(subs.map(r => r.status).sort(), [200, 409]);
  assert.equal((await events(c.id, 'loyalty.campaign_submitted')).length, 1);
  const retry = await hit('POST', U(c, '/submit'), w.owner, { version: c.version });
  assert.deepEqual([retry.status, retry.body.error], [409, 'version_conflict']);
  const w2 = await world();
  const a = await approved(w2.owner, W.admin, w2.g);
  const ps = await Promise.all([[w2.owner, 'staffing_issue'], [w2.manager, 'equipment_failure']].map(([who, cat]) =>
    hit('POST', U(a, '/pause'), who, { version: a.version, reasonCategory: cat, reason: 'Parallel pause' })));
  assert.deepEqual(ps.map(r => r.status).sort(), [200, 409]);
  assert.equal((await events(a.id, 'loyalty.campaign_paused')).length, 1);
  const inv = await hit('POST', U(a, '/inventory'), w2.owner, { version: a.version, inventoryTotal: 30 });
  assert.equal(inv.status, 409, 'stale version after the pause');
  assert.equal((await row(a.id)).inventoryTotal, 20);
});

test('refusals that name the campaign status answer 409 with campaignStatus (M7-1A fix: they used to answer 503)', async () => {
  const w = await world();
  const c = (await create(w.owner, w.g)).body.campaign;
  await hit('POST', U(c, '/discard'), w.owner, { version: c.version });
  const cur = await row(c.id);
  const r = await hit('POST', U(c, '/revisions'), w.owner, { version: cur.version, stampsRequired: 9 });
  assert.deepEqual([r.status, r.body.error, r.body.campaignStatus], [409, 'invalid_transition', 'cancelled']);
  const s = await hit('POST', U(c, '/withdraw'), w.owner, { version: cur.version });
  assert.deepEqual([s.status, s.body.error, s.body.campaignStatus], [409, 'nothing_pending', 'cancelled']);
});

// ── Admin API and financial isolation ────────────────────────────────────────

test('FitFlex admins act through the admin API only; partner owner-only rules do not affect it', async () => {
  const w = await world();
  const c = await submitted(w.owner, w.g);
  const ok = await hit('POST', `${A}/${c.id}/approve`, W.admin, { version: c.version, reason: 'Checked against the pilot rules' });
  assert.equal(ok.status, 200);
  const x = await hit('POST', `${A}/${c.id}/cancel`, W.admin, { version: ok.body.campaign.version, reason: 'Pilot closed' });
  assert.equal(x.status, 200, JSON.stringify(x.body));
  assert.equal((await hit('POST', `${A}/${c.id}/approve`, w.owner, { version: 1 })).status, 403);
});

test('financial isolation: M7-1A operations leave every check-in, subscription, payment, payout, settlement and invoice table unchanged', async () => {
  const w = await world();
  const before = await H.moneyCounts();
  assert.ok(Object.keys(before).length >= 5);
  let c = (await create(w.manager, w.g)).body.campaign;
  await hit('POST', U(c, '/discard'), w.manager, { version: c.version });
  c = await approved(w.owner, W.admin, w.g);
  c = (await hit('POST', U(c, '/pause'), w.manager, { version: c.version, ...PAUSE })).body.campaign;
  c = (await hit('POST', U(c, '/resume'), w.owner, { version: c.version })).body.campaign;
  c = (await hit('POST', U(c, '/inventory'), w.owner, { version: c.version, inventoryTotal: 25 })).body.campaign;
  await hit('POST', U(c, '/cancel'), w.owner, { version: c.version, reason: 'Spec cancel' });
  assert.deepEqual(await H.moneyCounts(), before);
});
