// The read-only review of the seven ownerless gyms (scripts/gym-ownerless-review.mjs): right numbers, no personal
// details or amounts, no writes. CI database, synthetic data, removed afterwards.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { db } from '../src/infra/knex-store.mjs';

const uid = p => `${p}_rev_${randomUUID().slice(0, 8)}`;
const at = days => new Date(Date.now() + days * 864e5);
const gym = uid('gym'); const bare = uid('gym'); const org = uid('org'); const program = uid('prg');
const members = [uid('usr'), uid('usr'), uid('usr')];
const run = (args, env = {}) => spawnSync(process.execPath, ['scripts/gym-ownerless-review.mjs', ...args], { env: { ...process.env, FITFLEX_USE_CI_DB: '1', ...env }, encoding: 'utf8' });

after(async () => {
  await db('B2BBenefit').where({ programId: program }).del();
  await db('B2BWellnessProgram').where({ id: program }).del();
  await db('B2BOrganization').where({ id: org }).del();
  for (const [t, c] of [['PaymentRequest', 'gymId'], ['Checkin', 'gymId'], ['Invoice', 'gymId'], ['Subscription', 'homeGymId']]) await db(t).where(c, gym).del();
  await db('PaymentRequest').whereIn('memberId', members).del();
  await db('User').whereIn('id', members).del();
  await db('Gym').whereIn('id', [gym, bare]).del();
});

test('counts, dates and yes/no are right for a gym with history; nothing personal or financial is printed; nothing is written', async () => {
  const row = id => ({ id, tier: 'premium', status: 'active', location: 'Masaki, call +255 712 345 678', updatedAt: new Date(), createdAt: at(-100) });
  await db('Gym').insert({ ...row(gym), name: 'Baobab Strength', paymentBank: 'SECRETBANK', paymentNumber: '0150987654321', coordinates: { lat: 1, lng: 2 }, images: ['x'], ratePerDay: 7777 });
  await db('Gym').insert({ ...row(bare), name: 'Demo Gym', createdAt: at(-400) });
  for (const id of members) await db('User').insert({ id, userType: 'member', displayName: 'Neema Personname', email: `${id}@private-mail.invalid`, phone: `+2557${Math.floor(1e7 + Math.random() * 8e7)}`, updatedAt: new Date() });
  const sub = (memberId, status, end) => ({ id: uid('sub'), memberId, type: 'direct_sub', tier: 'premium', status, startedAt: at(-60), cycleStartedAt: at(-60), renewsAt: at(end), expiresAt: at(end), homeGymId: gym });
  const plans = [sub(members[0], 'active', 10), sub(members[1], 'active', -5), sub(members[2], 'expired', -30), sub(members[2], 'cancelled', -40)];
  await db('Subscription').insert(plans);
  const visit = (memberId, d, extra = {}) => ({ id: uid('chk'), memberId, gymId: gym, timestamp: at(d), method: 'qr', subscriptionType: 'platform_pass', gymTier: 'premium', visitConsumed: true, status: 'valid', ...extra });
  await db('Checkin').insert([visit(members[0], -3), visit(members[1], -9), visit(members[2], -20), visit(members[0], -30, { status: 'voided', statusReason: 'x', voidReason: 'x', voidedAt: new Date() })]);
  await db('PaymentRequest').insert([
    { id: uid('pay'), memberId: members[0], subscriptionId: plans[0].id, amountTzs: 98765, status: 'approved', provider: 'azampay', payerPhone: '+255700111222' },
    { id: uid('pay'), memberId: members[1], gymId: gym, amountTzs: 98765, status: 'pending', provider: 'azampay' }]);
  await db('Invoice').insert({ id: uid('inv'), gymId: gym, gymName: 'Baobab Strength', ownerId: uid('gone'), ownerName: 'Juma Ownername', amount: 54321, status: 'unpaid', createdBy: 'spec' });
  await db('B2BOrganization').insert({ id: org, organizationType: 'insurer', legalName: 'Confidential Insurer Ltd', status: 'active', createdBy: 'spec' });
  await db('B2BWellnessProgram').insert({ id: program, organizationId: org, name: 'P', eligibility: { scope: 'all' }, programType: 'wellness', status: 'active', startDate: '2026-01-01', activatedAt: new Date(), activatedBy: 'spec', createdBy: 'spec' });
  const benefit = providerRules => ({ id: uid('ben'), programId: program, name: 'B', eligibility: { scope: 'all' }, benefitType: 'gym_access', status: 'active', fundingType: 'none', usagePeriod: 'month', providerRules, createdBy: 'spec' });
  await db('B2BBenefit').insert([benefit({ scope: 'selected', gymIds: [gym] }), benefit({ scope: 'selected', gymTiers: ['premium'] })]);

  const before = await db.raw('SELECT md5(string_agg(g::text, \'|\' ORDER BY id)) AS h FROM "Gym" g').then(r => r.rows[0].h);
  const out = run([`--gyms=${gym},${bare},gym_missing`, '--json']);
  assert.equal(out.status, 0, out.stderr);
  const [g, b, m] = JSON.parse(out.stdout.slice(out.stdout.indexOf('{'))).gyms;
  assert.ok(!out.stdout.includes('not available'), 'every part could be read');
  assert.deepEqual([g.businessName, g.tier, g.operationalStatus.status, g.createdOn], ['Baobab Strength', 'premium', 'active', at(-100).toISOString().slice(0, 10)]);
  assert.deepEqual([g.memberships.active, g.memberships.expired, g.memberships.otherStatuses], [1, 2, 1]);
  assert.deepEqual([g.checkins.total, g.checkins.valid, g.checkins.mostRecentOn], [4, 3, at(-3).toISOString().slice(0, 10)]);
  assert.equal(g.payments.completed, 1);
  assert.equal(g.outstandingObligations.exist, 'yes');
  const c = g.outstandingObligations.counts;
  assert.deepEqual([c.activeMemberPlans, c.paymentsWaiting, c.unpaidGymInvoices, c.visitsNotYetSettled, c.refundsOpen], [1, 1, 1, 3, 0]);
  assert.deepEqual([g.corporateAndInsurance.organisationsNamingThisGym, g.corporateAndInsurance.organisationsCoveringItByTierOrAllGyms >= 1], [{ insurer: 1 }, true]);
  assert.deepEqual([g.previousOwnership.evidenceOfAnEarlierOwner, g.previousOwnership.earlierOwnersOnInvoices, g.previousOwnership.ofThoseAccountsStillPresent, g.previousOwnership.ownerLinkedNow], ['yes', 1, 0, false]);
  assert.deepEqual([g.payoutOwner.set, g.payoutOwner.payoutDetailsStoredOnGym], [false, true]);
  assert.equal(g.testRecord.appears, 'not clear from the data');
  assert.deepEqual([b.testRecord.appears, b.outstandingObligations.exist], ['likely a test record', 'no']);
  assert.deepEqual(m, { gymId: 'gym_missing', found: false });

  const text = run([`--gyms=${gym},${bare}`]);
  for (const s of ['Personname', 'Ownername', 'private-mail.invalid', '+255', '712 345', 'SECRETBANK', '0150987654321', '98765', '54321', '7777', 'Confidential Insurer', ...members]) {
    assert.ok(!out.stdout.includes(s) && !text.stdout.includes(s), `must not print ${s}`);
  }
  assert.equal(await db.raw('SELECT md5(string_agg(g::text, \'|\' ORDER BY id)) AS h FROM "Gym" g').then(r => r.rows[0].h), before);
});

test('it reads exactly the seven agreed gyms, refuses a database that is not a test one without approval, and never takes other gyms there', () => {
  const seven = JSON.parse(run(['--json']).stdout.replace(/^[^{]*/, '')).gyms.map(x => x.gymId);
  assert.deepEqual(seven, ['gym_1ca47963', 'gym_e7e39bd5', 'gym_098fbf85', 'gym_27fab5ac', 'gym_7826b01f', 'gym_8c3afcba', 'gym_9337ceb8']);
  const live = { FITFLEX_USE_CI_DB: '0', DATABASE_URL: 'postgresql://x:hunter2@nohost.invalid/fitflex' };
  assert.equal(run([], live).status, 3);
  assert.equal(run(['--i-have-approval', '--gyms=gym_other'], live).status, 3);
  const failed = run(['--i-have-approval'], live);
  assert.equal(failed.status, 1);
  assert.ok(!`${failed.stdout}${failed.stderr}`.includes('hunter2') && !failed.stderr.includes('nohost'));
});
