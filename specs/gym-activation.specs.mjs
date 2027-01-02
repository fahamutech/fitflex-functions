// Gym directory Phase 5 · a claimed listing becomes a partner gym (GYM_ACTIVATION; docs/gym-activation.md). Through the real
// routes, guards, commerce gate and KYC checklist, on the CI database. Synthetic data, removed afterwards.
import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { gyms } from '../src/bootstrap/collections.mjs';
import { gymGate, gymService, ownerGymService, partnerKycService } from '../src/bootstrap/services.mjs';
import { GYM_PURPOSES } from '../src/shared/gym-eligibility.mjs';
import { requiredAgreements } from '../src/shared/partner-agreements.mjs';
import { activatesHere, activationChecks, readTerms } from '../src/services/gym-activation-service.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { adminChangeGymState } from '../functions/gyms.mjs';
import * as directory from '../functions/gym-directory.mjs';
import * as activation from '../functions/gym-activation.mjs';

const uid = p => `${p}_ga_${randomUUID().slice(0, 8)}`;
const made = { gyms: [], users: [], persons: [] };
const staff = (name, ...aclPermissions) => ({ sub: uid(name), userType: 'admin', portalUser: true, aclPermissions });
const PARTNERS = staff('prt', 'gyms'); const SUPERVISOR = staff('sup', 'directory_manage'); const REP = staff('rep', 'directory');
const TERMS = { tier: 'midtier', commissionRate: 12, ratePerDay: 10000, ratePerWeek: 50000, ratePerMonth: 150000, perVisitRate: 8000 };

// The KYC history names who recorded a visit, so that admin has an account.
before(async () => { await db('User').insert({ id: PARTNERS.sub, userType: 'admin', displayName: 'Partner team', accountStatus: 'active', updatedAt: new Date() }); made.users.push(PARTNERS.sub); });
beforeEach(() => { process.env.GYM_DIRECTORY = 'true'; process.env.GYM_ACTIVATION = 'true'; directory.resetGymDirectoryLimits(); });
after(async () => {
  delete process.env.GYM_DIRECTORY; delete process.env.GYM_ACTIVATION;
  const cases = await db('PartnerKycCase').whereIn('userId', made.users).select('id');
  for (const t of ['PartnerKycEvent', 'PartnerCheck', 'PartnerAgreement']) await db(t).whereIn('caseId', cases.map(c => c.id)).del().catch(() => {});
  await db('PartnerKycCase').whereIn('userId', made.users).del().catch(() => {});
  await db('Notification').whereIn('userId', made.users).del().catch(() => {});
  await db('User').whereIn('id', made.users).del().catch(() => {});
  await db('Gym').whereIn('id', made.gyms).where({ commercialStatus: 'none' }).update({ listingVisibility: 'unlisted', publicationBasis: 'none', publicationBasisNote: null });
  await db('Gym').whereIn('id', made.gyms).del();
  await db('Person').whereIn('id', made.persons).del().catch(() => {});
});

const res = () => ({ statusCode: 200, headers: {}, body: null, status(c) { this.statusCode = c; return this; }, set(k, v) { this.headers[k] = v; return this; }, setHeader(k, v) { this.headers[k] = v; }, json(b) { this.body = b; return this; }, end(b) { this.body = b; return this; } });
async function call(route, as, { id, params = { id }, body = {}, query = {} } = {}) {
  const req = { method: route.method.toUpperCase(), headers: as ? { authorization: `Bearer ${sign(as)}` } : {}, params, body, query };
  const out = res();
  for (const g of guardList(route.onGuard)) { let ok = false; await g(req, out, () => { ok = true; }); if (!ok) return out; }
  await route.onRequest(req, out);
  return out;
}
const must = (out, status = 200) => { assert.equal(out.statusCode, status, JSON.stringify(out.body)); return out.body; };
const refused = (out, status, error) => assert.deepEqual([out.statusCode, out.body?.error], [status, error], JSON.stringify(out.body));
const gymRow = id => db('Gym').where({ id }).first();
const may = async (id, purpose = GYM_PURPOSES.CHECKIN) => (await gymGate.check(id, purpose)).code;

/** A published listing that an owner has been confirmed for (as an approved claim leaves it). */
async function claimed({ link = true } = {}) {
  const { listing } = must(await call(directory.adminDirectoryCreate, REP, { body: { name: `Soon partner ${uid('n')}`, infoSource: 'staff visit', location: 'Plot 4, Chole Road' } }), 201);
  made.gyms.push(listing.id);
  must(await call(directory.adminDirectoryPermission, REP, { id: listing.id, body: { decision: 'granted', saidBy: 'Asha, owner', method: 'visit', decidedOn: '2026-12-01' } }));
  must(await call(directory.adminDirectoryVisibility, SUPERVISOR, { id: listing.id, body: { listingVisibility: 'published', reason: 'ready' } }));
  const person = uid('per'); const sub = uid('own');
  await db('Person').insert({ id: person, status: 'active' }); made.persons.push(person);
  // An account from before the KYC start date: exempt elsewhere, never here.
  await db('User').insert({ id: sub, userType: 'gym_operator', displayName: 'Asha Mushi', personId: person, accountStatus: 'active', approvalStatus: 'approved', createdAt: new Date('2026-01-01'), updatedAt: new Date(), ...(link ? { gymId: listing.id, gymIds: [listing.id] } : {}) }); made.users.push(sub);
  if (link) { await db('Gym').where({ id: listing.id }).update({ ownershipStatus: 'claimed' }); await gyms.refreshByIdAsync(listing.id); }
  return { id: listing.id, owner: sub };
}
const start = (id, body = TERMS, as = PARTNERS) => call(activation.adminGymActivationStart, as, { id, body });
const activate = (id, body = {}, as = PARTNERS) => call(activation.adminGymActivationActivate, as, { id, body });
const view = async id => must(await call(activation.adminGymActivation, PARTNERS, { id })).gym;
const missing = g => g.checks.filter(c => !c.ok).map(c => c.key);

const profile = async id => { await db('Gym').where({ id }).update({ images: ['/storage/x/a.webp'], amenities: ['Showers'], equipment: ['Racks'], coordinates: JSON.stringify({ lat: -6.75, lng: 39.27 }) }); await gyms.refreshByIdAsync(id); };
/** The owner's own side of the checklist, and the visit, through the real KYC service. */
async function verify(id, ownerId, { tier = 'midtier', status = 'approved' } = {}) {
  const partner = await partnerKycService.resolvePartner('gym_owner', ownerId); const actor = { id: ownerId, role: 'partner' };
  const seen = await partnerKycService.recordSiteVisit({ gymId: id, body: { result: 'passed', score: 80, maxScore: 100, tier }, actor: { id: PARTNERS.sub, role: 'admin' } });
  assert.equal(seen.error, undefined, JSON.stringify(seen));
  for (const { agreementType, text } of requiredAgreements('gym_owner')) {
    const done = await partnerKycService.acceptAgreement(partner, { agreementType, version: text.version }, actor);
    assert.equal(done.error, undefined, JSON.stringify(done));
  }
  await db('PartnerKycCase').where({ userId: ownerId, partnerType: 'gym_owner' }).update({ status });
}

test('AC-01 off by default, and only for people who manage partner gyms', async () => {
  const routes = Object.values(activation).filter(r => r?.path);
  assert.equal(routes.length, 4);
  for (const r of routes) {
    assert.equal((await call(r, null, { id: 'x' })).statusCode, 401, r.path);
    for (const no of [SUPERVISOR, REP, { sub: uid('own'), userType: 'gym_operator' }]) assert.equal((await call(r, no, { id: 'x' })).statusCode, 403, r.path);
  }
  for (const key of ['GYM_ACTIVATION', 'GYM_DIRECTORY']) {
    process.env.GYM_ACTIVATION = 'true'; process.env.GYM_DIRECTORY = 'true'; delete process.env[key];
    for (const r of routes) refused(await call(r, PARTNERS, { id: 'x' }), 404, 'feature_disabled');
  }
});

test('AC-02 starting needs a confirmed owner and every term; it opens nothing', async () => {
  const none = await claimed({ link: false });
  refused(await start(none.id), 409, 'needs_owner');
  const { id, owner } = await claimed();
  for (const [field, value] of [['tier', undefined], ['tier', 'online'], ['tier', 'gold'], ['commissionRate', undefined], ['commissionRate', 101], ['ratePerDay', 0], ['ratePerDay', 10.5], ['perVisitRate', undefined], ['perVisitRate', -1], ['ratePerWeek', 'x']]) {
    const out = await start(id, { ...TERMS, [field]: value });
    assert.deepEqual([out.statusCode, out.body.error, out.body.field], [400, 'invalid_field', field], `${field} ${value}`);
  }
  assert.equal((await gymRow(id)).commercialStatus, 'none');

  const g = must(await start(id)).gym;
  assert.deepEqual([g.stage, g.terms.tier, g.terms.commissionRate, g.terms.ratePerDay, g.terms.perVisitRate], ['setup', 'midtier', 12, 10000, 8000]);
  assert.deepEqual(g.can, { start: false, activate: false });
  const row = await gymRow(id);
  assert.deepEqual([row.commercialStatus, row.status, row.ownershipStatus], ['onboarding', 'pending_verification', 'claimed']);
  assert.equal(await may(id), 'onboarding'); assert.equal(await may(id, GYM_PURPOSES.DIRECT_PLAN), 'onboarding');
  assert.equal((await gymService.listActiveAsync()).some(x => x.id === id), false);
  // The owner can complete the profile now, and cannot open the gym or change its class.
  const edit = await ownerGymService.updateGym({ owner: { id: owner, gymIds: [id] }, gymId: id, body: { amenities: ['Showers'], tier: 'premium', status: 'active' } });
  assert.equal(edit.error, undefined, JSON.stringify(edit));
  const after2 = await gymRow(id);
  assert.deepEqual([after2.amenities, after2.tier, after2.commercialStatus, after2.status], [['Showers'], 'midtier', 'onboarding', 'pending_verification']);
  refused(await start(id), 409, 'already_started');
});

// What the owner app's gym form sends: the whole form, whatever was changed.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWOQr7ICAAGPANREi4XaAAAAAElFTkSuQmCC';
const form = (row, over = {}) => ({
  name: row.name, location: row.location, tier: 'standard', ratePerDay: 0, ratePerWeek: 0, ratePerMonth: 0, perVisitRate: 0, venueType: 'physical', accessMode: 'paid_visit',
  images: [], thumbnails: [], classes: [], trainerPass: { enabled: false, options: { daily: 0, weekly: 0, monthly: 0 } }, ...over,
});

test('AC-02b once the claim is approved the owner adds photos and prices, before staff start; the listing stays as it is', async () => {
  const { id, owner } = await claimed(); const as = { id: owner, gymIds: [id] };
  const before = await gymRow(id); const { listing: listed } = must(await call(directory.adminDirectoryGet, SUPERVISOR, { id }));
  const saved = await ownerGymService.updateGym({ owner: as, gymId: id, body: form(before, { images: [PNG], thumbnails: [PNG], equipment: ['Racks'], ownPassesOnly: true, ratePerDay: 10000, ratePerMonth: 150000, perVisitRate: 10000, tier: 'premium', commissionRate: 1, status: 'active' }) });
  assert.equal(saved.error, undefined, JSON.stringify(saved)); assert.deepEqual(saved.notSaved, []);
  const row = await gymRow(id);
  assert.equal(row.ownPassesOnly, true); // what it will sell (docs/custom-gym-passes-api.md, "Rate card")
  assert.deepEqual([row.images, row.equipment, Number(row.ratePerDay), row.ratePerWeek, Number(row.ratePerMonth)], [[PNG], ['Racks'], 10000, null, 150000]);
  for (const k of ['commercialStatus', 'status', 'ownershipStatus', 'listingVisibility', 'tier', 'commissionRate', 'perVisitRate', 'name', 'location', 'amenities', 'operatingHours']) assert.deepEqual(row[k], before[k], k);
  assert.equal(await may(id), 'directory_only'); assert.equal(await may(id, GYM_PURPOSES.DIRECT_PLAN), 'directory_only');
  // The owner's photos are not put on the public listing.
  assert.deepEqual(must(await call(directory.adminDirectoryGet, SUPERVISOR, { id })).listing.photos, listed.photos);
  // A changed public detail is named, not saved, and does not lose the photo sent with it.
  const kept = await ownerGymService.updateGym({ owner: as, gymId: id, body: form(before, { name: 'Another name', images: [PNG, PNG], thumbnails: [PNG, PNG], ratePerDay: 10000, coordinates: { lat: -6.1, lng: 39.2 } }) });
  assert.deepEqual(kept.notSaved, ['name', 'coordinates']);
  const after2 = await gymRow(id);
  assert.deepEqual([after2.name, after2.images.length, after2.ratePerMonth], [before.name, 2, null]);
  for (const bad of [-1, 10.5, 'x', 10_000_001]) assert.deepEqual(await ownerGymService.updateGym({ owner: as, gymId: id, body: { ratePerDay: bad } }), { error: 'invalid_field', status: 400, field: 'ratePerDay' });
  assert.equal((await ownerGymService.updateGym({ owner: as, gymId: id, body: { images: ['https://elsewhere.example/a.png'] } })).error, 'invalid_media_src');
  // Staff see the owner's prices, and the terms they set are what counts.
  assert.deepEqual((await view(id)).ownerPrices, { ratePerDay: 10000, ratePerWeek: null, ratePerMonth: null }); assert.equal((await view(id)).terms, null);
  const g = must(await start(id, { ...TERMS, ratePerDay: 12000 })).gym;
  assert.deepEqual([g.terms.ratePerDay, g.terms.perVisitRate, g.ownerPrices], [12000, 8000, null]);
  assert.equal((await gymRow(id)).images.length, 2);
});

test('AC-02c only a confirmed owner: not another owner, and not while the claim is still open', async () => {
  const { id, owner } = await claimed();
  assert.deepEqual(await ownerGymService.updateGym({ owner: { id: uid('own'), gymIds: [] }, gymId: id, body: { ratePerDay: 5000 } }), { error: 'not_your_gym', status: 403 });
  await db('Gym').where({ id }).update({ ownershipStatus: 'claim_pending' }); await gyms.refreshByIdAsync(id);
  assert.deepEqual(await ownerGymService.updateGym({ owner: { id: owner, gymIds: [id] }, gymId: id, body: { ratePerDay: 5000 } }), { error: 'gym_not_active_yet', status: 409 });
});

test('AC-03 activating is refused with the list of what is missing, from here and from the older state route', async () => {
  const { id, owner } = await claimed();
  refused(await activate(id), 409, 'not_started');
  must(await start(id));
  const out = await activate(id);
  refused(out, 409, 'not_ready');
  assert.deepEqual(out.body.missing, ['profile', 'site_visit', 'tier', 'agreements', 'kyc']);
  await profile(id); await verify(id, owner, { status: 'in_review' });
  assert.deepEqual(missing(await view(id)), ['kyc']); // an old account is not excused
  await db('PartnerKycCase').where({ userId: owner }).update({ status: 'approved' });
  await db('Gym').where({ id }).update({ tier: 'premium' }); // not what the visit found
  assert.deepEqual(missing(await view(id)), ['tier']);
  const old = await call(adminChangeGymState, PARTNERS, { id, body: { commercialStatus: 'active', reason: 'by hand' } });
  refused(old, 409, 'not_ready'); assert.deepEqual(old.body.missing, ['tier']);
  assert.equal((await gymRow(id)).commercialStatus, 'onboarding');
});

test('AC-04 with everything in place the same gym becomes a partner: listed, and open for visits and sales', async () => {
  const { id, owner } = await claimed(); must(await start(id)); await profile(id); await verify(id, owner);
  const ready = await view(id);
  assert.deepEqual([missing(ready), ready.can.activate, ready.owners.map(o => [o.id, o.verified])], [[], true, [[owner, true]]]);
  assert.equal(ready.kycCaseId, (await db('PartnerKycCase').where({ userId: owner }).first('id')).id);
  const g = must(await activate(id)).gym;
  assert.equal(g.stage, 'live');
  const row = await gymRow(id);
  assert.deepEqual([row.id, row.commercialStatus, row.status, row.listingVisibility, row.homepageVisible, row.publicationBasis, row.ownershipStatus], [id, 'active', 'active', 'published', true, 'partner_agreement', 'claimed']);
  for (const p of [GYM_PURPOSES.CHECKIN, GYM_PURPOSES.DIRECT_PLAN, GYM_PURPOSES.PASS_COVERAGE]) assert.equal(await may(id, p), 'ok', p);
  assert.ok((await gymService.listActiveAsync()).some(x => x.id === id));
  refused(await activate(id), 409, 'already_active');
  const trail = await db('AuditLog').where({ target: id }).whereIn('action', ['gym_setup_started', 'gym_activated']).orderBy('at');
  assert.deepEqual(trail.map(t => [t.action, t.actor]), [['gym_setup_started', PARTNERS.sub], ['gym_activated', PARTNERS.sub]]);
  assert.deepEqual((await db('Notification').where({ userId: owner })).map(n => n.type).sort(), ['gym_now_partner', 'gym_setup_started']);
});

test('AC-05 a paused gym starts again only with a reason and the whole checklist', async () => {
  const { id, owner } = await claimed(); must(await start(id)); await profile(id); await verify(id, owner); must(await activate(id));
  must(await call(adminChangeGymState, PARTNERS, { id, body: { commercialStatus: 'suspended', reason: 'complaint' } }));
  assert.equal(await may(id), 'suspended');
  const out = await activate(id); assert.deepEqual([out.statusCode, out.body.field], [400, 'note']);
  await db('PartnerKycCase').where({ userId: owner }).update({ status: 'suspended', reasonCode: 'other' });
  refused(await activate(id, { note: 'Settled' }), 409, 'not_ready');
  await db('PartnerKycCase').where({ userId: owner }).update({ status: 'approved' });
  assert.equal(must(await activate(id, { note: 'Settled' })).gym.stage, 'live');
});

test('AC-06 the list: by stage, counted; draft listings and ordinary partners are not in it', async () => {
  const a = await claimed(); const b = await claimed({ link: false }); const c = await claimed(); must(await start(c.id));
  const at = async stage => must(await call(activation.adminGymActivations, PARTNERS, { query: stage ? { stage } : {} }));
  const waiting = await at(); assert.ok(waiting.counts.claimed >= 1 && waiting.counts.setup >= 1);
  const ids = [...waiting.gyms, ...(await at('setup')).gyms].map(g => g.id);
  if (waiting.total <= 25) assert.ok(ids.includes(a.id));
  assert.equal(ids.includes(b.id), false);
  refused(await call(activation.adminGymActivations, PARTNERS, { query: { stage: 'lost' } }), 400, 'invalid_filter');
  refused(await call(activation.adminGymActivation, PARTNERS, { id: 'gym_nope' }), 404, 'gym_not_found');
});

test('AC-08 Rewards opens with the partnership, not before (LOYALTY_AUTO_ENABLE), and no campaign with it', async () => {
  process.env.LOYALTY = 'true'; process.env.LOYALTY_AUTO_ENABLE = 'true';
  const rewards = id => db('LoyaltyGymEnablement').where({ gymId: id }).first();
  try {
    const { id, owner } = await claimed();
    assert.equal(await rewards(id), undefined, 'claimed');
    must(await start(id)); await profile(id); await verify(id, owner);
    assert.equal(await rewards(id), undefined, 'being set up');
    must(await activate(id));
    const row = await rewards(id);
    assert.deepEqual([row?.enabled, row?.updatedBy], [true, 'system:loyalty-auto-enable']);
    assert.equal(Number((await db('LoyaltyCampaign').where({ gymId: id }).count({ n: '*' }).first()).n), 0);
  } finally {
    delete process.env.LOYALTY; delete process.env.LOYALTY_AUTO_ENABLE;
    // LoyaltyEvent is append-only; bypassed for teardown in this isolated CI database.
    await db.transaction(async (trx) => {
      await trx.raw('SET LOCAL session_replication_role = replica');
      await trx('LoyaltyEvent').whereIn('gymId', made.gyms).del(); await trx('LoyaltyGymEnablement').whereIn('gymId', made.gyms).del();
    });
  }
});

test('AC-07 the rules by themselves', () => {
  assert.deepEqual(readTerms({ tier: 'standard', commissionRate: '0', ratePerDay: '5000', perVisitRate: 0 }).row, { tier: 'standard', commissionRate: 0, ratePerDay: 5000, ratePerWeek: 0, ratePerMonth: 0, perVisitRate: 0 });
  assert.equal(activatesHere({ listingOrigin: 'legacy', commercialStatus: 'suspended', ownerReviewRequired: false }), false);
  assert.equal(activatesHere({ listingOrigin: 'legacy', commercialStatus: 'suspended', ownerReviewRequired: true }), true);
  assert.equal(activatesHere({ listingOrigin: 'directory', commercialStatus: 'none', mergedIntoGymId: 'x' }), false);
  // Nothing known about the owner: nothing passes by accident.
  assert.deepEqual(activationChecks({ gym: { id: 'g' }, ownerIds: [], kyc: null }).filter(c => c.ok), []);
});
