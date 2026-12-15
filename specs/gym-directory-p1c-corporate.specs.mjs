// Gym directory Phase 1 closure (B) — company and insurer benefits against every gym state, on the CI database.
// A directory listing, a claim-pending or claimed-but-never-commercial record, a suspended or closed partner must
// never produce a covered visit, a benefit consumption (utilisation) or anything settlement reads (Checkin rows and
// B2BBenefitConsumption rows). Synthetic data only; everything made here is removed afterwards.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ensureInit } from '../functions/index.mjs';
import { db } from '../src/infra/knex-store.mjs';
import { withLedgerDelete } from './fixtures/ledger-cleanup.mjs';
import {
  gyms, users, b2bService, b2bProgramService, b2bConsumptionService as usage, checkInService, corporateService, gymStateService,
} from '../src/bootstrap/services.mjs';

await ensureInit();
process.env.GYM_DIRECTORY = 'true';

const uid = p => `${p}_${randomUUID().slice(0, 8)}`;
const made = { users: [], orgs: [], gyms: [], corporates: [] };
const ADMIN = { userType: 'admin' };

async function user(userType = 'member', extra = {}) {
  const id = uid('usr');
  const row = { id, userType, displayName: `P1C ${userType} ${id.slice(-4)}`, updatedAt: new Date(), ...extra };
  // Owner accounts go through the collection, as the app does, so the gym's ownership follows them.
  if (userType === 'gym_operator') await users.insertAsync({ ...row, accountStatus: 'active', approvalStatus: 'approved', updatedAt: row.updatedAt.toISOString() });
  else await db('User').insert(row);
  made.users.push(id);
  return id;
}
ADMIN.userId = await user('admin');

/** An active partner gym with an owner account (claimed, active, published, open). */
async function partner(extra = {}) {
  const id = uid('gym');
  await gyms.insertAsync({ id, name: `P1C Gym ${id.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', status: 'active', ratePerDay: 5000, perVisitRate: 5000, ...extra });
  made.gyms.push(id);
  await user('gym_operator', { gymId: id, gymIds: [id] });
  return id;
}
/** A directory listing, optionally moved to claim_pending or claimed (it stays commercial 'none'). */
async function listing(ownership = 'unclaimed') {
  const out = await gymStateService.createDirectoryRecord({ body: { name: `P1C Listing ${uid('l')}`, infoSource: 'synthetic test record', tier: 'standard' }, actorId: ADMIN.userId });
  assert.ok(out.gym, JSON.stringify(out));
  const id = out.gym.id;
  made.gyms.push(id);
  if (ownership === 'claim_pending') await db('Gym').where({ id }).update({ ownershipStatus: 'claim_pending' });
  if (ownership === 'claimed') await user('gym_operator', { gymId: id, gymIds: [id] });
  const row = await db('Gym').where({ id }).first();
  assert.deepEqual([row.commercialStatus, row.ownershipStatus, row.status], ['none', ownership, 'listed']);
  return id;
}
const setState = (gymId, changes) => gymStateService.transition({ gymId, changes, reason: 'synthetic test', actor: { sub: ADMIN.userId, userType: 'admin' } });
async function inState(state) {
  if (state === 'directory_only') return listing();
  if (state === 'claim_pending') return listing('claim_pending');
  if (state === 'claimed_not_commercial') return listing('claimed');
  const id = await partner();
  if (state === 'suspended') assert.ok((await setState(id, { commercialStatus: 'suspended' })).gym);
  if (state === 'temporarily_closed') assert.ok((await setState(id, { operatingStatus: 'temporarily_closed' })).gym);
  return id;
}
const NOT_ELIGIBLE = ['directory_only', 'claim_pending', 'claimed_not_commercial', 'suspended', 'temporarily_closed'];

const access = (organizationId) => b2bService.resolveAccess({ organizationId, ...ADMIN });
async function sponsor(organizationType) {
  const { organization } = await b2bService.createOrganization({ body: { organizationType, legalName: `P1C ${organizationType} ${uid('o')}` }, actorId: ADMIN.userId });
  made.orgs.push(organization.id);
  await b2bService.setOrganizationStatus({ organizationId: organization.id, status: 'active', actorId: ADMIN.userId });
  return organization.id;
}
const gymBenefit = (providerRules) => ({ name: '8 gym visits a month', benefitType: 'gym_access', fundingType: 'full', usageLimit: 8, usagePeriod: 'month', ...(providerRules ? { providerRules } : {}) });
async function programme(orgId, benefitBody, programBody = {}) {
  const a = await access(orgId);
  const { program } = await b2bProgramService.createProgram({ access: a, body: { name: 'P1C programme', startDate: '2026-01-01', ...programBody }, actorId: ADMIN.userId });
  const created = await b2bProgramService.createBenefit({ access: a, programId: program.id, body: benefitBody, actorId: ADMIN.userId });
  if (!created.benefit) return created;
  await b2bProgramService.setBenefitStatus({ access: a, programId: program.id, benefitId: created.benefit.id, status: 'active', actorId: ADMIN.userId });
  await b2bProgramService.setProgramStatus({ access: a, programId: program.id, status: 'pending', actorId: ADMIN.userId });
  await b2bProgramService.setProgramStatus({ access: a, programId: program.id, status: 'active', actorId: ADMIN.userId });
  return { programId: program.id, benefitId: created.benefit.id };
}
/** An insurer or employer beneficiary holding one gym benefit with these provider rules. */
async function beneficiary(organizationType, providerRules) {
  const orgId = await sponsor(organizationType);
  const memberId = await user('member');
  const r = await b2bService.enrollBeneficiary({ access: await access(orgId), body: { userId: memberId, status: 'active' }, actorId: ADMIN.userId });
  assert.ok(r.beneficiary, JSON.stringify(r));
  const p = await programme(orgId, gymBenefit(providerRules));
  assert.ok(p.benefitId, JSON.stringify(p));
  return { orgId, memberId, ...p };
}

/** Everything settlement and utilisation read for a gym: visits and benefit ledger rows (any status). */
async function footprint(gymId) {
  const [{ n: checkins }] = await db('Checkin').where({ gymId }).count({ n: '*' });
  const [{ n: ledger }] = await db('B2BBenefitConsumption').where({ providerType: 'gym', providerId: gymId }).count({ n: '*' });
  return { checkins: Number(checkins), ledger: Number(ledger) };
}
/** A refused visit: no check-in, no covered decision, no ledger row, the gym's refusal code. */
async function assertRefused(memberId, gymId, label) {
  const r = await checkInService.perform({ memberId, gymId, method: 'member_scanned' });
  assert.equal(r.ok, false, `${label}: ${JSON.stringify(r)}`);
  assert.equal(r.failure, 'gym_not_available', label);
  assert.equal(await usage.wouldCoverGymVisit({ memberId, gym: await db('Gym').where({ id: gymId }).first() }), false, label);
  const direct = await usage.consume({ userId: memberId, sourceType: 'gym_checkin', sourceId: uid('chk'), provider: { type: 'gym', id: gymId, tier: 'standard' }, grossTzs: 5000 });
  assert.deepEqual([direct.consumed, direct.reason], [false, 'gym_not_available'], label);
  assert.deepEqual(await footprint(gymId), { checkins: 0, ledger: 0 }, label);
}

after(async () => {
  delete process.env.GYM_DIRECTORY;
  if (made.orgs.length) {
    const ids = await db('B2BBenefitConsumption').whereIn('organizationId', made.orgs).pluck('id');
    await db('AuditLog').whereIn('target', ids).del();
    await withLedgerDelete(db, trx => trx('B2BBenefitConsumption').whereIn('organizationId', made.orgs).del());
    await db('B2BOrganization').whereIn('id', made.orgs).del();
  }
  if (made.corporates.length) {
    await withLedgerDelete(db, trx => trx('B2BBenefitConsumption').whereIn('organizationId', trx('B2BOrganization').whereIn('legacyCorporateId', made.corporates).select('id')).del());
    await db('B2BOrganization').whereIn('legacyCorporateId', made.corporates).del();
    await db('CorporateEmployee').whereIn('corporateId', made.corporates).del();
    await db('CorporateAccount').whereIn('id', made.corporates).del();
  }
  await db('Checkin').whereIn('memberId', made.users).del();
  await db('Subscription').whereIn('memberId', made.users).del();
  for (const id of made.gyms) await gyms.removeAsync(g => g.id === id).catch(() => {});
  await db('Gym').whereIn('id', made.gyms).del().catch(() => {});
  await db('AuditLog').whereIn('actor', made.users).del();
  await db('User').whereIn('id', made.users).del();
});

// ── Explicitly assigned gym lists ───────────────────────────────────────────

test('C-01 explicit gym list: an active partner is covered; directory, claim-pending and claimed-not-commercial records cannot be named', async () => {
  const ok = await partner();
  const b = await beneficiary('insurer', { scope: 'selected', gymIds: [ok] });
  const visit = await checkInService.perform({ memberId: b.memberId, gymId: ok, method: 'member_scanned' });
  assert.deepEqual([visit.ok, visit.b2b?.sponsorTzs], [true, 5000], JSON.stringify(visit));
  assert.deepEqual(await footprint(ok), { checkins: 1, ledger: 1 });

  for (const state of ['directory_only', 'claim_pending', 'claimed_not_commercial']) {
    const id = await inState(state);
    const orgId = await sponsor('employer');
    const refused = await programme(orgId, gymBenefit({ scope: 'selected', gymIds: [ok, id] }));
    assert.deepEqual([refused.error, refused.status, refused.gymIds], ['gym_not_partner', 400, [id]], state);
  }
});

test('C-02 explicit gym list naming suspended or temporarily closed partners: accepted as partners, but no visit is covered there', async () => {
  for (const state of ['suspended', 'temporarily_closed']) {
    const id = await inState(state);
    const b = await beneficiary('insurer', { scope: 'selected', gymIds: [id] });
    await assertRefused(b.memberId, id, state);
  }
});

// ── Tier-based eligibility ──────────────────────────────────────────────────

test('C-03 tier-based benefit: covers an active partner of the tier; never a gym in any ineligible state, even one carrying the tier', async () => {
  const b = await beneficiary('insurer', { scope: 'selected', gymTiers: ['standard'] });
  const ok = await partner();
  assert.equal((await checkInService.perform({ memberId: b.memberId, gymId: ok, method: 'member_scanned' })).ok, true);
  for (const state of NOT_ELIGIBLE) await assertRefused(b.memberId, await inState(state), `tier ${state}`);
});

test('C-04 a benefit open to all gyms ("all" scope) still never reaches an ineligible gym', async () => {
  const b = await beneficiary('employer');
  for (const state of NOT_ELIGIBLE) await assertRefused(b.memberId, await inState(state), `all ${state}`);
});

// ── Corporate and insurer memberships ───────────────────────────────────────

test('C-05 company employee (legacy Corporate account linked to a programme) and insurer member: same rules', async () => {
  const settings = { companyName: `P1C Corp ${uid('c')}`, industrySector: 'banking', workforceBracket: '50-100', subsidyModel: 'copay_70_30', passTier: 'pro', seatLimit: 5 };
  const { account } = await corporateService.onboard({ body: settings, actorId: ADMIN.userId });
  made.corporates.push(account.id);
  await corporateService.setStatus({ corporateId: account.id, status: 'active', actorId: ADMIN.userId });
  const { employee } = await corporateService.provisionStaff({ corporateId: account.id, body: { displayName: 'P1C Employee', department: 'Finance' }, actorId: ADMIN.userId });
  await corporateService.setEmployeeStatus({ corporateId: account.id, employeeId: employee.id, status: 'active', actorId: ADMIN.userId });
  const orgId = (await b2bService.organizationForCorporate({ corporateId: account.id })).organization.id;
  await programme(orgId, gymBenefit());
  const memberId = await user('member');
  await corporateService.linkEmployeeUser({ corporateId: account.id, employeeId: employee.id, userId: memberId, actorId: ADMIN.userId, actorType: 'admin' });

  const ok = await partner();
  const visit = await checkInService.perform({ memberId, gymId: ok, method: 'member_scanned' });
  assert.deepEqual([visit.ok, visit.b2b?.sponsorTzs], [true, 5000], JSON.stringify(visit));
  for (const state of NOT_ELIGIBLE) await assertRefused(memberId, await inState(state), `employee ${state}`);

  const insured = await beneficiary('insurer');
  for (const state of NOT_ELIGIBLE) await assertRefused(insured.memberId, await inState(state), `insurer ${state}`);
});

// ── Changes after assignment ─────────────────────────────────────────────────

test('C-06 an active partner suspended after the benefit was assigned: earlier visits and ledger kept; new visits refused; reactivation restores', async () => {
  const id = await partner();
  const b = await beneficiary('employer', { scope: 'selected', gymIds: [id] });
  const first = await checkInService.perform({ memberId: b.memberId, gymId: id, method: 'member_scanned' });
  assert.equal(first.ok, true);
  assert.equal((await setState(id, { commercialStatus: 'suspended' })).gym.status, 'suspended');

  const again = await checkInService.perform({ memberId: b.memberId, gymId: id, method: 'member_scanned' });
  assert.deepEqual([again.ok, again.failure], [false, 'gym_not_available']);
  const direct = await usage.consume({ userId: b.memberId, sourceType: 'gym_checkin', sourceId: uid('chk'), provider: { type: 'gym', id, tier: 'standard' }, grossTzs: 5000 });
  assert.deepEqual([direct.consumed, direct.reason], [false, 'gym_not_available']);
  // History stays exactly as it was: the earlier visit and its approved ledger row.
  assert.deepEqual(await footprint(id), { checkins: 1, ledger: 1 });
  const [row] = await db('B2BBenefitConsumption').where({ providerId: id });
  assert.equal(row.status, 'approved');
  assert.equal((await db('Checkin').where({ id: first.checkin.id }).first()).status, 'valid');
  // The benefit itself is not touched by the gym's suspension.
  assert.equal((await db('B2BBenefit').where({ id: b.benefitId }).first()).status, 'active');

  assert.equal((await setState(id, { commercialStatus: 'active' })).gym.status, 'active');
  const direct2 = await usage.consume({ userId: b.memberId, sourceType: 'gym_checkin', sourceId: uid('chk'), provider: { type: 'gym', id, tier: 'standard' }, grossTzs: 5000 });
  assert.equal(direct2.consumed, true);
});

test('C-07 a directory gym wrongly written into a package (bypassing the service): no visit, no utilisation, nothing to settle', async () => {
  const ok = await partner();
  const b = await beneficiary('insurer', { scope: 'selected', gymIds: [ok] });
  const id = await listing();
  // Simulates a bad import or a manual database edit: the listing is named in the benefit's provider rules.
  await db('B2BBenefit').where({ id: b.benefitId }).update({ providerRules: JSON.stringify({ scope: 'selected', gymIds: [ok, id] }) });
  await assertRefused(b.memberId, id, 'wrongly assigned listing');
  // The member's benefit still works at the real partner.
  assert.equal((await checkInService.perform({ memberId: b.memberId, gymId: ok, method: 'member_scanned' })).ok, true);
});
