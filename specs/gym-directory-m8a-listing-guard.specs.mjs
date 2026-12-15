// Gym directory M8a — the database refuses commerce at a directory listing or merged record, whatever the writer
// (db/migrations/20270228090000, docs/gym-directory/17). Raw SQL on purpose: these tests go round the application's
// own gate. CI database, synthetic rows, removed afterwards.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';

const uid = p => `${p}_m8a_${randomUUID().slice(0, 8)}`;
const now = () => new Date().toISOString();
const made = { gyms: [], users: [] };

after(async () => {
  for (const [t, c] of [['Checkin', 'gymId'], ['Subscription', 'homeGymId'], ['Invoice', 'gymId'], ['PaymentRequest', 'gymId']]) await db(t).whereIn(c, made.gyms).del();
  await db('PaymentRequest').whereIn('memberId', made.users).del();
  await db('Gym').whereIn('id', made.gyms).update({ mergedIntoGymId: null });
  await db('Gym').whereIn('id', made.gyms).del();
  await db('User').whereIn('id', made.users).del();
});

const SALE = [
  ['Checkin', 'gymId'], ['Subscription', 'homeGymId'], ['GymPassPlan', 'gymId'], ['GymPassPurchase', 'gymId'],
  ['TrainerBooking', 'gymId'], ['PaymentRequest', 'gymId'], ['ShopOrder', 'pickupGymId'],
  ['B2BBenefitConsumption', 'providerId', { providerType: 'gym' }],
];
const HISTORY = [
  ['SettlementVisit', 'gymId'], ['GymSettlement', 'gymId'], ['GymSettlementLine', 'gymId'],
  ['GymRateCard', 'gymId'], ['GymPayout', 'gymId'], ['Invoice', 'gymId'],
];

async function gym(state = {}) {
  const id = uid('gym');
  const listing = state.commercialStatus === 'none';
  await db('Gym').insert({
    id, name: 'M8A Gym', location: 'Dar es Salaam', venueType: 'physical', accessMode: 'paid_visit', createdAt: now(), updatedAt: now(),
    ...(listing ? { status: 'listed', tier: null, commissionRate: null, perVisitRate: null, ratePerDay: null, ratePerWeek: null, ratePerMonth: null }
      : { status: 'active', tier: 'standard', ratePerDay: 5000, perVisitRate: 5000, ratePerWeek: 25000, ratePerMonth: 80000 }),
    ...state,
  });
  made.gyms.push(id);
  return id;
}
const listing = (extra = {}) => gym({ commercialStatus: 'none', ...extra });
async function merged() {
  const id = await gym({ commercialStatus: 'suspended', status: 'suspended' });
  await db('Gym').where({ id }).update({ mergedIntoGymId: await gym() });
  return id;
}
async function member() {
  const id = uid('usr');
  await db('User').insert({ id, userType: 'member', displayName: 'M8A', createdAt: now(), updatedAt: now() });
  made.users.push(id);
  return id;
}
/**
 * Writes a row holding nothing but its gym. The guard runs before every other rule, so a refused gym answers
 * gym_not_partner; a gym that is let through gets as far as the table's own required columns (23502).
 */
async function attempt(table, column, gymId, extra = {}) {
  try {
    await db.transaction(async (trx) => {
      const row = { [column]: gymId, ...extra };
      // Settlement rows may only be added to a draft run; it goes away with the transaction.
      if (['SettlementVisit', 'GymSettlement', 'GymSettlementLine'].includes(table)) {
        row.runId = uid('run');
        await trx('SettlementRun').insert({ id: row.runId, mode: 'shadow', periodStartDate: '2026-12-01', periodEndDate: '2026-12-08', engineVersion: 'm8a-test' });
      }
      await trx(table).insert(row);
      throw new Error('inserted');
    });
  } catch (err) { return /gym_not_partner/.test(err.message) ? 'refused' : (err.code === '23502' || err.message === 'inserted') ? 'passed' : `other: ${err.message}`; }
  return 'unreachable';
}
const checkin = (memberId, gymId) => ({ id: uid('chk'), memberId, gymId, timestamp: now(), method: 'qr', subscriptionType: 'direct_sub', gymTier: 'standard', visitConsumed: false, status: 'valid' });

test('M8A-1 raw SQL naming a directory listing is refused on every guarded table, with every flag off', async () => {
  assert.ok(!process.env.GYM_DIRECTORY && !process.env.GYM_COMMERCE_GATE, 'flags are off');
  for (const id of [await listing(), await listing({ ownershipStatus: 'claim_pending' }), await listing({ ownershipStatus: 'claimed' }), await listing({ listingVisibility: 'published', publicationBasis: 'public_source' })]) {
    for (const [t, c, extra] of [...SALE, ...HISTORY]) assert.equal(await attempt(t, c, id, extra), 'refused', t);
  }
});

test('M8A-2 a merged record takes no new sale or visit, but what it is owed can still be settled', async () => {
  const id = await merged();
  for (const [t, c, extra] of SALE) assert.equal(await attempt(t, c, id, extra), 'refused', t);
  for (const [t, c, extra] of HISTORY) assert.equal(await attempt(t, c, id, extra), 'passed', t);
});

test('M8A-3 partners in every state pass: suspended, onboarding and closed gyms are not decided here (M8b)', async () => {
  const states = [
    {}, { commercialStatus: 'suspended', status: 'suspended' }, { commercialStatus: 'onboarding', status: 'pending_verification' },
    { commercialStatus: 'active', status: 'inactive', operatingStatus: 'temporarily_closed' },
    { commercialStatus: 'active', status: 'inactive', operatingStatus: 'permanently_closed', listingVisibility: 'unlisted' },
    { ownershipStatus: 'disputed' },
  ];
  for (const s of states) {
    const id = await gym(s);
    for (const [t, c, extra] of [...SALE, ...HISTORY]) assert.equal(await attempt(t, c, id, extra), 'passed', `${t} ${JSON.stringify(s)}`);
  }
});

test('M8A-4 a row with no gym, an unknown gym id, or a benefit used at a trainer is left to the existing rules', async () => {
  const id = await listing();
  assert.equal(await attempt('Subscription', 'homeGymId', null), 'passed');
  assert.equal(await attempt('PaymentRequest', 'gymId', null), 'passed');
  for (const [t, c, extra] of [...SALE, ...HISTORY]) assert.equal(await attempt(t, c, uid('gym_unknown'), extra), 'passed', t);
  assert.equal(await attempt('B2BBenefitConsumption', 'providerId', id, { providerType: 'trainer' }), 'passed');
});

test('M8A-5 an existing row cannot be moved to a listing; saving it whole, or changing its other columns, still works after a merge', async () => {
  const memberId = await member();
  const from = await gym();
  const row = checkin(memberId, from);
  await db('Checkin').insert(row);
  await assert.rejects(db('Checkin').where({ id: row.id }).update({ gymId: await listing() }), /gym_not_partner/);
  const pay = { id: uid('pay'), memberId, gymId: from, amountTzs: 5000, status: 'pending', provider: 'azampay' };
  await db('PaymentRequest').insert(pay);
  await db('Gym').where({ id: from }).update({ commercialStatus: 'suspended' });
  await db('Gym').where({ id: from }).update({ mergedIntoGymId: await gym() });
  // A late payment, a void: the row is written back whole, gym included and unchanged.
  await db('PaymentRequest').where({ id: pay.id }).update({ ...pay, status: 'approved' });
  await db('Checkin').where({ id: row.id }).update({ gymId: from, status: 'voided', statusReason: 'synthetic test', voidReason: 'synthetic test', voidedAt: now() });
  assert.equal((await db('PaymentRequest').where({ id: pay.id }).first()).status, 'approved');
  // History can be moved to the gym it was merged into.
  const target = (await db('Gym').where({ id: from }).first()).mergedIntoGymId;
  await db('PaymentRequest').where({ id: pay.id }).update({ gymId: target });
  assert.equal((await db('PaymentRequest').where({ id: pay.id }).first()).gymId, target);
});

test('M8A-6 a gym that is or was commercial never becomes a listing again, by its status or its commercial state', async () => {
  for (const s of [{}, { commercialStatus: 'suspended', status: 'suspended' }, { commercialStatus: 'onboarding', status: 'pending_verification' }]) {
    const id = await gym(s);
    await assert.rejects(db('Gym').where({ id }).update({ commercialStatus: 'none' }), /turned back into a directory listing/);
    await assert.rejects(db('Gym').where({ id }).update({ status: 'listed' }), /turned back into a directory listing/);
    await assert.rejects(db('Gym').where({ id }).update({ commercialStatus: 'none', status: 'listed', listingVisibility: 'draft' }), /turned back into a directory listing/);
  }
});

test('M8A-7 a listing that becomes a partner through its state takes sales and visits from then on', async () => {
  const id = await listing();
  const memberId = await member();
  await assert.rejects(db('Checkin').insert(checkin(memberId, id)), /gym_not_partner/);
  await db('Gym').where({ id }).update({ commercialStatus: 'active', ownershipStatus: 'claimed', tier: 'standard', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 });
  await db('Checkin').insert(checkin(memberId, id));
  assert.equal(Number((await db('Checkin').where({ gymId: id }).count({ n: '*' }))[0].n), 1);
});

test('M8A-8 every table with a visit, sale or settlement column for a gym is guarded: a new one must be decided here', async () => {
  const guarded = new Set([...SALE, ...HISTORY].map(([t]) => t));
  // Tables that name a gym and sell, admit or pay nothing.
  const NOT_COMMERCE = new Set([
    'Activity', 'AutomationRun', 'ChallengeTeam', 'CommunicationAutomation', 'CommunicationCampaign', 'CommunicationMessage', 'CommunicationTemplate',
    'Gym', 'GymListingPhoto', 'GymMemberSharing', 'GymPublicationPermission', 'GymReview', 'Invitation', 'Notification', 'OrgMembership', 'PartnerDocument', 'PartnerGymBillingOwner',
    'PartnerShadowObservation', 'SecurityEvent', 'TrainerEngagement', 'TrainerProfile', 'TrainerProfileGym', 'TrainerSession',
    'TrainerSettlementLine', 'User', 'Workout',
  ]);
  const { rows } = await db.raw(`SELECT DISTINCT c.table_name AS t FROM information_schema.columns c JOIN information_schema.tables b USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND b.table_type = 'BASE TABLE' AND c.column_name ~* 'gymids?$'`);
  assert.deepEqual(rows.map(r => r.t).filter(t => !guarded.has(t) && !NOT_COMMERCE.has(t)), [], 'decide whether the new table needs the M8a guard');
  const { rows: triggers } = await db.raw(`SELECT tgrelid::regclass::text AS t FROM pg_trigger WHERE tgname LIKE 'zz_%_gym_must_be_commercial' AND tgenabled = 'O'`);
  assert.deepEqual(new Set(triggers.map(r => r.t.replace(/"/g, ''))), guarded);
});
