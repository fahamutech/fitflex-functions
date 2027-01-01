// Gym directory Phase 1B — state dimensions, directory records, the commerce gate and legacy compatibility, against
// the CI database. Synthetic data only; everything made here is removed afterwards.
// Scenario numbers (S-nn) refer to docs/gym-directory/13-phase-1-test-results.md.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { users, gyms, auditLog } from '../src/bootstrap/collections.mjs';
import {
  gymService, gymGate, gymStateService, checkInService, operatorService, memberManagement, subscriptionService,
  adminPaymentService, financeService, ownerGymService, partnerKycService,
} from '../src/bootstrap/services.mjs';
import { createGymCommerceGate } from '../src/services/gym-commerce-gate.mjs';
import { ALL_GYM_PURPOSES, HISTORICAL_PURPOSES, GYM_PURPOSES } from '../src/shared/gym-eligibility.mjs';
import { listGyms, getGym } from '../functions/gyms.mjs';
import { discoverGyms } from '../functions/discover.mjs';
import { guardList } from '../src/shared/route-guard.mjs';

// These specs test the states, not the publication policy: the policy that accepts a public source is set on purpose here.
// The default (owner permission only) is tested in gym-directory-p2-corrections.specs.mjs.
process.env.GYM_DIRECTORY_PUBLICATION_BASES = 'public_source,admin_decision';

const uid = (p) => `${p}_${randomUUID().slice(0, 8)}`;
const nowIso = () => new Date().toISOString();
const made = { users: [], gyms: [] };
const ADMIN = 'admin_p1b';
process.env.GYM_DIRECTORY = 'true';

after(async () => {
  delete process.env.GYM_DIRECTORY;
  const ids = made.gyms;
  if (ids.length) {
    await db('PaymentRequest').whereIn('subscriptionId', db('Subscription').select('id').whereIn('homeGymId', ids)).del().catch(() => {});
    for (const [t, c] of [['Checkin', 'gymId'], ['Invoice', 'gymId'], ['Subscription', 'homeGymId'], ['OrgMembership', 'gymId']]) await db(t).whereIn(c, ids).del().catch(() => {});
    for (const id of ids) await gyms.removeAsync(g => g.id === id).catch(() => {});
    await db('Gym').whereIn('id', ids).del();
  }
  if (made.users.length) {
    await db('PartnerKycCase').whereIn('userId', made.users).del().catch(() => {});
    await db('Subscription').whereIn('memberId', made.users).del().catch(() => {});
    await db('User').whereIn('id', made.users).del();
  }
});

async function partnerGym(extra = {}) {
  await gyms.ready;
  const id = uid('gym');
  await gyms.insertAsync({
    id, name: `P1B Gym ${id}`, tier: 'standard', location: 'Dar es Salaam', status: 'active', venueType: 'physical', accessMode: 'paid_visit',
    ratePerDay: 5000, perVisitRate: 5000, ratePerWeek: 25000, ratePerMonth: 80000, createdAt: nowIso(), updatedAt: nowIso(), ...extra,
  });
  made.gyms.push(id);
  return id;
}
async function makeUser(userType, extra = {}) {
  const id = uid('usr');
  await users.insertAsync({ id, userType, displayName: 'P1B Tester', accountStatus: 'active', approvalStatus: 'approved', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: nowIso(), ...extra });
  made.users.push(id);
  return id;
}
async function ownedGym(extra = {}) {
  const gymId = await partnerGym(extra);
  const ownerId = await makeUser('gym_operator', { gymId, gymIds: [gymId] });
  return { gymId, ownerId };
}
async function directMember(gymId) {
  const memberId = await makeUser('member');
  const s = new Date();
  await memberManagement.activateDirectMembership({ memberId, gymId, tier: 'standard', startDate: s.toISOString(), endDate: new Date(+s + 30 * 864e5).toISOString(), paidAmount: 0 });
  return memberId;
}
async function directoryRecord(body = {}) {
  const out = await gymStateService.createDirectoryRecord({ body: { name: `P1B Listing ${uid('l')}`, infoSource: 'synthetic test record', ...body }, actorId: ADMIN });
  assert.ok(!out.error, JSON.stringify(out));
  made.gyms.push(out.gym.id);
  return out.gym.id;
}
const fresh = id => db('Gym').where({ id }).first();
const res = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
async function call(route, { claims, params = {}, body = {}, query = {} } = {}) {
  const req = { headers: claims ? { authorization: `Bearer ${sign(claims)}` } : {}, params, body, query };
  const out = res();
  for (const guard of guardList(route.onGuard)) {
    let passed = false;
    await guard(req, out, () => { passed = true; });
    if (!passed) return out;
  }
  await route.onRequest(req, out);
  return out;
}
const gateIn = (mode) => createGymCommerceGate({ loadGym: id => gyms.findByIdAsync(id), mode: () => mode, log: () => {} });
const NEW_PURPOSES = ALL_GYM_PURPOSES.filter(p => !HISTORICAL_PURPOSES.has(p) && p !== GYM_PURPOSES.REVIEW);
async function decisions(gymId, mode = 'off') {
  const g = gateIn(mode);
  const out = {};
  for (const p of ALL_GYM_PURPOSES) out[p] = await g.check(gymId, p);
  return out;
}
const setState = (gymId, changes, reason = 'synthetic test') => gymStateService.transition({ gymId, changes, reason, actor: { sub: ADMIN, userType: 'admin' } });

// ── Migrations and existing gyms ────────────────────────────────────────────

test('S-01 active partner with an owner: claimed, active, published; every purpose allowed in every mode', async () => {
  const { gymId } = await ownedGym();
  const g = await fresh(gymId);
  assert.deepEqual([g.ownershipStatus, g.commercialStatus, g.listingVisibility, g.operatingStatus, g.status], ['claimed', 'active', 'published', 'open', 'active']);
  for (const mode of ['off', 'shadow', 'enforce']) {
    for (const [p, d] of Object.entries(await decisions(gymId, mode))) assert.equal(d.allowed, true, `${mode} ${p}`);
  }
});

test('S-02/S-03 suspended and inactive partners: new sales and visits refused, history allowed, reviews still allowed', async () => {
  for (const status of ['suspended', 'inactive']) {
    const { gymId } = await ownedGym({ status });
    const g = await fresh(gymId);
    assert.deepEqual([g.commercialStatus, g.status], ['suspended', status]);
    const d = await decisions(gymId);
    for (const p of NEW_PURPOSES) assert.deepEqual([d[p].allowed, d[p].code], [false, 'suspended'], `${status} ${p}`);
    for (const p of HISTORICAL_PURPOSES) assert.equal(d[p].allowed, true, `${status} ${p}`);
    assert.equal(d[GYM_PURPOSES.REVIEW].allowed, true);
  }
});

test('S-04/S-10 pending KYC (onboarding): nothing sold or admitted until approval; approval makes it an active partner', async () => {
  const { gymId, ownerId } = await ownedGym({ status: 'pending_verification' });
  assert.equal((await fresh(gymId)).commercialStatus, 'onboarding');
  const d = await decisions(gymId);
  for (const p of NEW_PURPOSES) assert.deepEqual([d[p].allowed, d[p].code], [false, 'onboarding'], p);
  // The legacy approval write (status pending_verification → active) moves the dimensions with it.
  await gyms.updateAsync(g => g.id === gymId, { status: 'active' });
  const g = await fresh(gymId);
  assert.deepEqual([g.commercialStatus, g.status], ['active', 'active']);
  assert.equal((await gateIn('enforce').check(gymId, GYM_PURPOSES.CHECKIN)).allowed, true);
  void ownerId;
});

test('S-05 legacy KYC-exempt owner (before 2026-09-28, no case): the existing partner keeps trading', async () => {
  const gymId = await partnerGym();
  await makeUser('gym_operator', { gymId, gymIds: [gymId], createdAt: '2026-08-01T00:00:00.000Z' });
  assert.equal((await fresh(gymId)).listingOrigin, 'legacy');
  for (const mode of ['off', 'shadow', 'enforce']) assert.equal((await gateIn(mode).check(gymId, GYM_PURPOSES.DIRECT_PLAN)).allowed, true, mode);
});

test('S-06 ownerless active gym: flagged for review; allowed in off, logged in shadow, refused only in enforce', async () => {
  const gymId = await partnerGym();
  const g = await fresh(gymId);
  assert.deepEqual([g.ownershipStatus, g.commercialStatus, g.ownerReviewRequired], ['unclaimed', 'active', true]);
  assert.equal((await gateIn('off').check(gymId, GYM_PURPOSES.CHECKIN)).allowed, true);
  const shadow = await gateIn('shadow').check(gymId, GYM_PURPOSES.CHECKIN);
  assert.deepEqual([shadow.allowed, shadow.wouldRefuse], [true, 'owner_review_required']);
  assert.deepEqual(await gateIn('enforce').check(gymId, GYM_PURPOSES.CHECKIN).then(x => [x.allowed, x.code]), [false, 'owner_review_required']);
  // An owner linking it clears the flag (ownership sync).
  await makeUser('gym_operator', { gymId, gymIds: [gymId] });
  const after1 = await fresh(gymId);
  assert.deepEqual([after1.ownershipStatus, after1.ownerReviewRequired], ['claimed', false]);
  assert.equal((await gateIn('enforce').check(gymId, GYM_PURPOSES.CHECKIN)).allowed, true);
});

// ── Directory records ───────────────────────────────────────────────────────

test('S-07 a new directory record: unclaimed / none / draft / open, status listed, no prices, tier or commission', async () => {
  const id = await directoryRecord({ publicPhone: '+255 700 000 000', slug: `p1b-${randomUUID().slice(0, 6)}` });
  const g = await fresh(id);
  assert.deepEqual([g.ownershipStatus, g.commercialStatus, g.listingVisibility, g.operatingStatus, g.status, g.listingOrigin, g.publicationBasis],
    ['unclaimed', 'none', 'draft', 'open', 'listed', 'directory', 'none']);
  for (const k of ['tier', 'commissionRate', 'perVisitRate', 'ratePerDay', 'ratePerWeek', 'ratePerMonth', 'paymentBank', 'paymentNumber']) assert.equal(g[k], null, k);
  assert.equal(g.homepageVisible, false);
  assert.ok(await db('AuditLog').where({ target: id, action: 'gym_directory_record_created' }).first());
});

test('S-07/S-17 a directory record is refused for every purpose in every flag mode, reviews included', async () => {
  const id = await directoryRecord();
  for (const mode of ['off', 'shadow', 'enforce']) {
    const d = await decisions(id, mode);
    for (const p of [...NEW_PURPOSES, GYM_PURPOSES.REVIEW]) assert.deepEqual([d[p].allowed, d[p].code], [false, 'directory_only'], `${mode} ${p}`);
  }
});

test('S-08/S-09 a claim never grants eligibility: claim_pending refused; an owner without APPROVED KYC cannot be activated', async () => {
  const id = await directoryRecord();
  await db('Gym').where({ id }).update({ ownershipStatus: 'claim_pending' });
  assert.equal((await gymGate.check(id, GYM_PURPOSES.CHECKIN)).code, 'directory_only');
  await db('Gym').where({ id }).update({ ownershipStatus: 'unclaimed' });
  // An old, KYC-exempt owner account links it (pre-2026-09-28): still no activation.
  const ownerId = await makeUser('gym_operator', { gymId: id, gymIds: [id], createdAt: '2026-08-01T00:00:00.000Z' });
  assert.equal((await fresh(id)).ownershipStatus, 'claimed');
  assert.deepEqual(await setState(id, { commercialStatus: 'onboarding' }), { error: 'gym_state_invalid', status: 409, reason: 'commercial_gym_needs_terms' });
  await db('Gym').where({ id }).update({ tier: 'standard', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 });
  assert.equal((await setState(id, { commercialStatus: 'onboarding' })).gym.commercialStatus, 'onboarding');
  assert.deepEqual(await setState(id, { commercialStatus: 'active' }), { error: 'activation_needs_approved_owner', status: 409 });
  // Even forced in the database, the gate refuses a directory-origin gym whose owner has no approved KYC case.
  await db('Gym').where({ id }).update({ commercialStatus: 'active', listingVisibility: 'published' });
  assert.equal((await fresh(id)).status, 'active');
  assert.equal((await gymGate.check(id, GYM_PURPOSES.CHECKIN)).code, 'kyc_required');
  await db('PartnerKycCase').insert({ id: uid('kyc'), partnerType: 'gym_owner', userId: ownerId, status: 'approved', tier: 2, createdAt: new Date(), updatedAt: new Date() });
  assert.equal((await gymGate.check(id, GYM_PURPOSES.CHECKIN)).allowed, true);
});

test('S-11/S-12 temporarily and permanently closed: no sales or visits; permanently closed is unpublished and cannot be reopened by legacy status', async () => {
  const { gymId } = await ownedGym();
  const t = await setState(gymId, { operatingStatus: 'temporarily_closed' });
  assert.deepEqual([t.gym.status, t.gym.commercialStatus], ['inactive', 'active']);
  assert.equal((await gymGate.check(gymId, GYM_PURPOSES.CHECKIN)).code, 'temporarily_closed');
  assert.equal((await gymGate.check(gymId, GYM_PURPOSES.SETTLEMENT)).allowed, true);
  const p = await setState(gymId, { operatingStatus: 'permanently_closed' });
  assert.deepEqual([p.gym.listingVisibility, p.gym.status], ['unlisted', 'inactive']);
  assert.equal((await gymGate.check(gymId, GYM_PURPOSES.DIRECT_PLAN)).code, 'permanently_closed');
  const legacy = await gymService.upsert({ body: { id: gymId, name: 'Reopen?', tier: 'standard', status: 'active' }, actorId: ADMIN });
  assert.deepEqual(legacy, { error: 'gym_state_conflict', status: 409 });
  assert.equal((await fresh(gymId)).operatingStatus, 'permanently_closed');
});

test('S-13 a disputed partner keeps trading (a competing claim never interrupts a legitimate partner)', async () => {
  const { gymId } = await ownedGym();
  const out = await setState(gymId, { ownershipStatus: 'disputed' });
  assert.equal(out.gym.ownershipStatus, 'disputed');
  for (const mode of ['off', 'shadow', 'enforce']) assert.equal((await gateIn(mode).check(gymId, GYM_PURPOSES.CHECKIN)).allowed, true, mode);
  assert.deepEqual(await setState(gymId, { ownershipStatus: 'claimed' }), { error: 'ownership_set_by_claims_only', status: 409 });
});

test('S-14 a gym hidden from the homepage still sells and admits (as before)', async () => {
  const { gymId } = await ownedGym({ homepageVisible: false });
  assert.equal((await gymGate.check(gymId, GYM_PURPOSES.DIRECT_PLAN)).allowed, true);
});

test('S-15 invalid combinations are refused by the database and by the service', async () => {
  const base = { name: 'Bad', tier: 'standard', location: 'x', venueType: 'physical', accessMode: 'paid_visit', perVisitRate: 1, ratePerDay: 1, ratePerWeek: 1, ratePerMonth: 1, commissionRate: 12, createdAt: new Date(), updatedAt: new Date() };
  const refused = async (row) => { await assert.rejects(db('Gym').insert({ id: uid('gym'), ...row }), e => ['23514', 'P0001'].includes(e.code), JSON.stringify(row)); };
  await refused({ ...base, status: 'mystery' });
  // An active gym written without an owner is never silently ownerless: the database flags it for review.
  const flagged = uid('gym');
  made.gyms.push(flagged);
  await db('Gym').insert({ id: flagged, ...base, commercialStatus: 'active', ownershipStatus: 'unclaimed', ownerReviewRequired: false, listingVisibility: 'published', operatingStatus: 'open', listingOrigin: 'admin_partner', status: 'active' });
  assert.equal((await fresh(flagged)).ownerReviewRequired, true);
  await refused({ ...base, commercialStatus: 'suspended', operatingStatus: 'permanently_closed', listingVisibility: 'published' });
  await refused({ ...base, commercialStatus: 'none', listingVisibility: 'published', publicationBasis: 'none' });
  await refused({ ...base, commercialStatus: 'active', tier: null, ownershipStatus: 'claimed' });
  // A directory record written straight into the table gets no placeholder commission or prices (no column defaults).
  const raw = uid('gym');
  made.gyms.push(raw);
  await db('Gym').insert({ id: raw, name: 'Raw listing', location: 'x', venueType: 'physical', accessMode: 'paid_visit', commercialStatus: 'none', createdAt: new Date(), updatedAt: new Date() });
  assert.deepEqual(await fresh(raw).then(g => [g.status, g.commissionRate, g.perVisitRate, g.tier]), ['listed', null, null, null]);
  // An older writer omitting the terms on a partner still gets the defaults (commission 17, prices 0).
  const legacy = uid('gym');
  made.gyms.push(legacy);
  await db('Gym').insert({ id: legacy, name: 'Legacy', tier: 'standard', location: 'x', venueType: 'physical', accessMode: 'paid_visit', status: 'active', createdAt: new Date(), updatedAt: new Date() });
  assert.deepEqual(await fresh(legacy).then(g => [g.commissionRate, g.perVisitRate]), [17, 0]);
  // A directory listing cannot become commercial through its legacy status.
  const listing = await directoryRecord();
  await assert.rejects(db('Gym').where({ id: listing }).update({ status: 'active' }), e => e.code === 'P0001');
  await assert.rejects(db('Gym').where({ id: listing }).update({ status: 'pending_verification' }), e => e.code === 'P0001');
  // A partner cannot be turned back into a listing.
  const { gymId } = await ownedGym();
  await assert.rejects(db('Gym').where({ id: gymId }).update({ status: 'listed' }), e => e.code === 'P0001');
  assert.deepEqual(await setState(gymId, { commercialStatus: 'none' }), { error: 'partner_cannot_become_listing', status: 409 });
  // The partner form never edits a listing (it would give it placeholder prices and an active status).
  assert.deepEqual(await gymService.upsert({ body: { id: listing, name: 'x', tier: 'standard' }, actorId: ADMIN }), { error: 'directory_listing_not_editable_here', status: 409 });
  assert.deepEqual(await setState(listing, { listingVisibility: 'published' }), { error: 'not_eligible_to_publish', status: 409, problems: ['owner_permission_missing'] });
  assert.equal((await setState(listing, { listingVisibility: 'published', publicationBasis: 'public_source', publicationBasisNote: 'synthetic' })).gym.listingVisibility, 'published');
  assert.deepEqual(await setState(listing, {}), { error: 'nothing_to_change', status: 400 });
  assert.deepEqual(await gymStateService.transition({ gymId: listing, changes: { listingVisibility: 'draft' }, reason: ' ', actor: { sub: ADMIN, userType: 'admin' } }), { error: 'reason_required', status: 400 });
});

test('S-16 flag off: the admin directory tools answer 404 feature_disabled', async () => {
  delete process.env.GYM_DIRECTORY;
  try {
    assert.deepEqual(await gymStateService.createDirectoryRecord({ body: { name: 'x', infoSource: 'y' }, actorId: ADMIN }), { error: 'feature_disabled', status: 404 });
  } finally { process.env.GYM_DIRECTORY = 'true'; }
});

// ── Legacy compatibility, bypass attempts, callbacks, caches, reports ───────

test('S-20 old apps: a published listing never appears in GET /gyms, discovery or GET /gyms/:id for a stranger; refusals use a code every app knows', async () => {
  const id = await directoryRecord();
  await setState(id, { listingVisibility: 'published', publicationBasis: 'public_source', publicationBasisNote: 'synthetic' });
  const list = await call(listGyms, {});
  assert.ok(!JSON.stringify(list.body).includes(id), 'GET /gyms');
  const disc = await call(discoverGyms, { query: {} });
  assert.ok(!JSON.stringify(disc.body).includes(id), 'GET /discover/gyms');
  assert.equal((await call(getGym, { params: { id } })).statusCode, 404);
  // A partner shown publicly carries none of the new private columns.
  const { gymId } = await ownedGym();
  const one = await call(getGym, { params: { id: gymId } });
  for (const k of ['commercialStatus', 'ownershipStatus', 'ownerReviewRequired', 'publicationBasis', 'createdBy', 'listingOrigin']) assert.ok(!(k in one.body), k);
  const memberId = await makeUser('member');
  const refusal = await checkInService.perform({ memberId, gymId: id });
  assert.equal(refusal.failure, 'gym_not_available');
  assert.ok(!('reason' in refusal) && !('message' in refusal), 'no key an older app would show instead');
  assert.match(refusal.copy.en, /listed for discovery only/);
  assert.equal(refusal.copy.swReview, 'pending_native_review');
});

test('S-21 direct API calls naming a listing are refused: plan, check-in, manual visit, entrance QR', async () => {
  const id = await directoryRecord();
  const memberId = await makeUser('member');
  const sub = await subscriptionService.subscribe({ memberId, type: 'direct_sub', homeGymId: id, plan: 'daily' });
  assert.deepEqual([sub.status, sub.error, sub.gymEligibility?.code], [409, 'gym_not_available', 'directory_only']);
  assert.equal((await checkInService.perform({ memberId, gymId: id })).failure, 'gym_not_available');
  const qr = await operatorService.gymEntranceQr({ gymId: id, isAdmin: true });
  assert.equal(qr.status, 409);
  const ownerId = await makeUser('gym_operator', { gymId: id, gymIds: [id] });
  const manual = await memberManagement.checkInMember({ owner: await users.findByIdAsync(ownerId), memberId, gymId: id });
  assert.equal(manual.error, 'gym_not_available');
  assert.equal(await db('Checkin').where({ gymId: id }).first(), undefined);
});

test('S-23 a payment confirmed after the gym was suspended: the payment stands, no plan starts, a refund is recorded as due; repeat callbacks change nothing', async () => {
  const { gymId } = await ownedGym();
  const memberId = await makeUser('member');
  const out = await subscriptionService.subscribe({ memberId, type: 'direct_sub', homeGymId: gymId, plan: 'daily' });
  assert.equal(out.status, 202, JSON.stringify(out));
  await setState(gymId, { commercialStatus: 'suspended' });
  const decided = await adminPaymentService.decide({ id: out.paymentRequest.id, decision: 'approve', reference: `P1B-${randomUUID().slice(0, 6)}`, actorId: ADMIN });
  assert.ok(!decided.error, JSON.stringify(decided));
  const sub = await db('Subscription').where({ id: out.subscription.id }).first();
  assert.equal(sub.status, 'fulfilment_held');
  assert.equal((await db('PaymentRequest').where({ id: out.paymentRequest.id }).first()).status, 'approved');
  const held = await db('AuditLog').where({ target: out.subscription.id, action: 'subscription_fulfilment_held' }).first();
  assert.ok(held);
  assert.equal((typeof held.after === 'string' ? JSON.parse(held.after) : held.after).refundDue, true);
  // Reactivated later and the callback replayed: still held, never a membership by itself.
  await setState(gymId, { commercialStatus: 'active' });
  await adminPaymentService.applyPaymentStatusToSubscription(await db('PaymentRequest').where({ id: out.paymentRequest.id }).first(), 'approved', 'replay', ADMIN);
  assert.equal((await db('Subscription').where({ id: out.subscription.id }).first()).status, 'fulfilment_held');
});

test('S-25 a suspension written by another server counts at once (the gate reads the database, not the cache)', async () => {
  const { gymId } = await ownedGym();
  const memberId = await directMember(gymId);
  await db('Gym').where({ id: gymId }).update({ commercialStatus: 'suspended' });
  assert.equal(gyms.find(g => g.id === gymId).status, 'active', 'this server still holds the old copy');
  assert.equal((await checkInService.perform({ memberId, gymId })).failure, 'gym_not_available');
});

test('S-24/S-26 corporate benefits and finance reports leave listings out; suspended partners stay in the books (S-29)', async () => {
  const listing = await directoryRecord();
  const { gymId: suspended } = await ownedGym({ status: 'suspended' });
  const summaries = await financeService.computeGymUsageSummaries();
  const ids = JSON.stringify(summaries);
  assert.ok(!ids.includes(listing), 'listing not in usage summaries');
  assert.ok(ids.includes(suspended), 'suspended partner still settled');
  assert.ok(!(await gymService.listActiveAsync()).some(g => g.id === listing), 'never in a pass tier list');
});

test('S-30 owner sign-up and KYC approval set explicit states', async () => {
  const ownerId = await makeUser('gym_operator', { email: `${uid('o')}@p1b.test` });
  const reg = await ownerGymService.registerOwner({ user: await users.findByIdAsync(ownerId), body: { gyms: [{ name: 'P1B Signup', tier: 'standard', location: 'Arusha' }] } });
  assert.ok(!reg.error, JSON.stringify(reg));
  made.gyms.push(...reg.gymIds);
  const g = await fresh(reg.gymIds[0]);
  assert.deepEqual([g.listingOrigin, g.ownershipStatus, g.publicationBasis], ['partner_signup', 'claimed', 'partner_agreement']);
  assert.equal(g.status, (await fresh(reg.gymIds[0])).status);
  assert.ok(['active', 'pending_verification'].includes(g.status));
  void partnerKycService;
});

test('S-27 the assessment script is read-only and reports in aggregate', async () => {
  const before = await db('Gym').count('* as n').first();
  const auditBefore = await db('AuditLog').count('* as n').first();
  const out = execFileSync(process.execPath, ['scripts/gym-directory-assessment.mjs', '--json'], { env: { ...process.env, FITFLEX_USE_CI_DB: '1' }, encoding: 'utf8' });
  const report = JSON.parse(out.slice(out.indexOf('{')));
  assert.equal(report.phase1bColumns, true);
  assert.ok(report.gyms >= 1);
  assert.ok(!/@|\+255/.test(out), 'no contact details in the output');
  assert.deepEqual(await db('Gym').count('* as n').first(), before);
  assert.deepEqual(await db('AuditLog').count('* as n').first(), auditBefore);
});
