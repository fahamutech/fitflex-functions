// FitFlex Rewards (M6c member redemption, M6d partner redemption) · seeds a SYNTHETIC demo for local UAT, through the
// real services (nothing is faked in the ledger). Instructions: scripts/uat/README-rewards-demo.md.
//
//   seed:     FITFLEX_USE_CI_DB=1 DATABASE_URL_CI=<local fitflex_ci_* / fitflex_uat_* DB> LOYALTY=true LOYALTY_ISSUANCE=true \
//             LOYALTY_REDEEM=true LOYALTY_REDEMPTION_CORRECTIONS=true LOYALTY_CODE_HMAC_KEYS=<local test key> \
//             node scripts/uat/rewards-m6c-demo.mjs <output.json>
//   clean up: (same environment) node scripts/uat/rewards-m6c-demo.mjs --cleanup <output.json>
//
// Safety: refuses unless FITFLEX_USE_CI_DB=1, the database server is on this machine, the database is named
// fitflex_ci_* or fitflex_uat_*, and NODE_ENV is not production. It never reads DATABASE_URL (the live one), never
// prints a connection string, and writes the output (local test sessions signed with this machine's JWT_SECRET) with
// mode 600 — keep it out of git. Every person, gym, campaign and visit is synthetic ("Demo …"). Permissions such as
// the case decision-maker scope exist only in this throw-away database; no live permission is touched.
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const cleanup = process.argv[2] === '--cleanup';
const out = cleanup ? process.argv[3] : process.argv[2];
const refuse = why => { console.error(`refused: ${why}`); process.exit(1); };
if (!out) refuse('usage: rewards-m6c-demo.mjs <output.json> | --cleanup <output.json>');
if (process.env.NODE_ENV === 'production') refuse('NODE_ENV is production');
if (process.env.FITFLEX_USE_CI_DB !== '1' || !process.env.DATABASE_URL_CI) refuse('set FITFLEX_USE_CI_DB=1 and DATABASE_URL_CI to an isolated local database');
let host = '';
try { host = new URL(process.env.DATABASE_URL_CI).hostname; } catch { refuse('DATABASE_URL_CI is not a URL'); }
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) refuse('the database server must be on this machine (localhost)');
const NEEDED = ['LOYALTY', 'LOYALTY_CAMPAIGNS', 'LOYALTY_ENROLMENT', 'LOYALTY_STAMPS', 'LOYALTY_ISSUANCE', 'LOYALTY_REDEEM', 'LOYALTY_REDEMPTION_CORRECTIONS'];
const missing = NEEDED.filter(f => process.env[f] !== 'true');
if (!cleanup && missing.length) refuse(`turn on ${missing.join(', ')} (local only)`);
if (!cleanup && !process.env.LOYALTY_CODE_HMAC_KEYS) refuse('set LOYALTY_CODE_HMAC_KEYS to a throw-away local key (keyId:secret)');
const { db } = await import('../../src/infra/knex-store.mjs');
const name = (await db.raw('select current_database() as n')).rows[0].n;
if (!/^fitflex_(ci|uat)_/.test(name)) { await db.destroy(); refuse(`database ${name} is not an isolated fitflex_ci_* / fitflex_uat_* one`); }
if (cleanup) {
  const seeded = JSON.parse(fs.readFileSync(out, 'utf8'));
  if (seeded.database !== name) { await db.destroy(); refuse(`the output file was seeded in ${seeded.database}, not ${name}`); }
  await removeDemo(seeded.made);
  console.log(`m6c demo removed from ${name}: ${seeded.made.gyms.length} gyms, ${seeded.made.users.length} people.`);
  await db.destroy();
  process.exit(0);
}
const { sign } = await import('../../src/auth/jwt.mjs');
const { gymGate } = await import('../../src/bootstrap/services.mjs');
const { loyaltyFlags } = await import('../../src/shared/feature-flags.mjs');
const { createLoyaltyCampaignService } = await import('../../src/services/loyalty-campaign-service.mjs');
const { createLoyaltyLifecycleService } = await import('../../src/services/loyalty-lifecycle-service.mjs');
const { createLoyaltyEnrolmentService } = await import('../../src/services/loyalty-enrolment-service.mjs');
const { createLoyaltyStampService } = await import('../../src/services/loyalty-stamp-service.mjs');
const { createLoyaltyRedemptionService } = await import('../../src/services/loyalty-redemption-service.mjs');
const { eatDay, LOYALTY_CONSENT_VERSION } = await import('../../src/shared/loyalty-rules.mjs');

const DAY = 86_400_000;
const REAL = new Date();
const daysAgo = (n, hour = 9) => new Date(Date.parse(`${eatDay(new Date(+REAL - n * DAY))}T00:00:00Z`) + (hour - 3) * 3_600_000);
let clock = daysAgo(70);
const now = () => clock;
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const deps = { db, gymGate, flags: loyaltyFlags, now };
const campaigns = createLoyaltyCampaignService(deps);
const lifecycle = createLoyaltyLifecycleService(deps);
const enrolments = createLoyaltyEnrolmentService(deps);
const stamps = createLoyaltyStampService(deps);
const redemption = createLoyaltyRedemptionService(deps);
const made = { gyms: [], users: [] };
// Written as the run goes, so even a run that stops half-way can be removed with --cleanup.
const progress = () => fs.writeFileSync(out, JSON.stringify({ database: name, partial: true, made }, null, 2), { mode: 0o600 });
const ok = (r, what) => { if (r?.error) throw new Error(`${what}: ${JSON.stringify(r)}`); return r; };

async function user(userType, displayName, extra = {}) {
  const id = uid(`usr_${userType.slice(0, 3)}`);
  await db('User').insert({ id, userType, displayName, accountStatus: 'active', onboardingCompleted: true, updatedAt: REAL, ...extra });
  made.users.push(id);
  progress();
  return { id, userType, displayName, ...extra };
}
async function gym(label) {
  const id = uid('gym_demo');
  await db('Gym').insert({ id, name: label, tier: 'standard', location: 'Zanzibar (demo)', updatedAt: REAL });
  made.gyms.push(id);
  progress();
  await db('Gym').where({ id }).update({ commercialStatus: 'active', ownershipStatus: 'claimed', listingOrigin: 'admin_partner', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 });
  await db('LoyaltyGymEnablement').insert({ gymId: id, enabled: true, stampsEnabled: true, allowedCategories: ['direct'], version: 1, updatedBy: 'demo', reason: 'demo (synthetic)' });
  await db('LoyaltyEvent').insert({ id: uid('lev'), entityType: 'enablement', entityId: id, gymId: id, toState: 'enabled', actorId: 'demo', actorRole: 'admin', data: JSON.stringify({ stampsEnabled: true, allowedCategories: ['direct'] }), at: daysAgo(80) });
  return id;
}
const membership = (memberId, gymId, from, to) => db('Subscription').insert({ id: uid('sub'), memberId, type: 'direct_sub', tier: 'standard', status: 'active', startedAt: from, cycleStartedAt: from, renewsAt: to, expiresAt: to, homeGymId: gymId, createdAt: from });
async function visit(memberId, gymId, at) {
  const id = uid('chk');
  await db('Checkin').insert({ id, memberId, gymId, timestamp: at, method: 'gym_scanned', subscriptionType: 'direct_sub', gymTier: 'standard', creditsDeductedTzs: 0, visitConsumed: true, status: 'valid', source: 'member_qr_by_staff', businessDate: eatDay(at) });
  return id;
}

process.env.LOYALTY_LIFECYCLE = 'true';
const admin = await user('admin', 'Demo Support', { portalUser: true, aclPermissions: ['loyalty'] });
// D-R59: at least two independent decision-makers; a third lets an appeal be decided by someone new (A5).
const deciders = [];
for (const n of ['Demo Decider A', 'Demo Decider B', 'Demo Decider C']) {
  deciders.push(await user('admin', n, { portalUser: true, aclPermissions: ['loyalty', 'loyalty_redemption_admin'] }));
}
// Safe to run again on the same database (each run adds its own gym, campaign and people); activation is recorded once.
const act = await enrolments.recordActivation({ actor: { id: admin.id, role: 'admin' }, body: { activatedAt: daysAgo(75), reason: 'Demo start (synthetic)' } });
if (act?.error && !/already/.test(act.error)) ok(act, 'activation');
const main = await gym('Zanzibar Fitness Centre');
// M6d (D-R64): a second gym owned by the same person, so the gym picker, wrong-gym and gym-change cases can be run.
const second = await gym('Stone Town Strength (demo)');
const owner = await user('gym_operator', 'Demo Owner', { gymIds: [main, second] });
let c = ok(await campaigns.createDraft({ actor: { id: owner.id, role: 'owner', gymIds: [main] }, gymId: main, body: {
  startsAt: eatDay(daysAgo(65)), endsAt: eatDay(daysAgo(-40)), rewardValidityDays: 60, estimatedCostTzs: 1000,
  name: { en: 'Visit 3 times', sw: 'Tembelea mara 3' }, description: { en: 'One stamp for each day you train with us.', sw: 'Muhuri mmoja kwa kila siku unayofanya mazoezi nasi.' },
  rewardName: { en: 'Complimentary smoothie', sw: 'Smoothie ya bure' }, rewardDescription: { en: 'One smoothie of your choice at the gym bar.', sw: 'Smoothie moja unayochagua kwenye baa ya gym.' },
  terms: { en: 'One reward per card. Not transferable. No cash value. Demo terms.', sw: 'Zawadi moja kwa kila kadi. Haihamishiki. Haibadilishwi kwa pesa. Masharti ya mfano.' },
  stampsRequired: 3, inventoryTotal: 20 } }), 'draft').campaign;
c = ok(await campaigns.submit({ actor: { id: owner.id, role: 'owner', gymIds: [main] }, gymId: main, campaignId: c.id, body: { version: c.version } }), 'submit').campaign;
c = ok(await campaigns.approve({ actor: { id: admin.id, role: 'admin' }, campaignId: c.id, body: { version: c.version } }), 'approve').campaign;
clock = daysAgo(65);
ok(await lifecycle.run(), 'lifecycle');
const terms = await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'approved' }).first('id');

/** Joins, collects three stamps starting `fromDay` days ago, and gets the reward issued. */
async function earn(member, fromDay) {
  clock = daysAgo(fromDay + 1);
  ok(await enrolments.enrol({ actor: { id: member.id, role: 'member' }, campaignId: c.id, body: { termsId: terms.id, acceptTerms: true, consentVersion: LOYALTY_CONSENT_VERSION, idempotencyKey: uid('demo') } }), 'join');
  for (const n of [fromDay, fromDay - 1, fromDay - 2]) {
    const id = await visit(member.id, main, daysAgo(n));
    clock = new Date(+daysAgo(n) + 60_000);
    ok(await stamps.syncCheckin(id), 'stamp');
  }
  clock = new Date(+daysAgo(fromDay - 2) + 3_600_000);
  ok(await redemption.issuePending({ actor: { id: admin.id, role: 'admin' } }), 'issue');
  const r = await db('LoyaltyReward').where({ userId: member.id }).whereNotNull('issuedAt').orderBy('issuedAt', 'desc').first('id');
  if (!r) throw new Error(`no reward issued for ${member.displayName}: ${JSON.stringify(await db('LoyaltyReward').where({ userId: member.id }).select('status', 'gymId'))}`);
  return r.id;
}

const ready = await user('member', 'Demo Esther');        // a reward ready now: the 18-step journey
const lapsed = await user('member', 'Demo Faraji');       // earned a reward, then the membership ended (D-R46)
const older = await user('member', 'Demo Grace');         // used a reward 35 days ago: the late-report pathway
const other = await user('member', 'Demo Hamisi');        // another member: cross-member isolation
const spare = await user('member', 'Demo Imani');         // a reward left alone: Home and an expired code
const staff = await user('gym_staff', 'Demo Reception', { gymIds: [main], aclPermissions: ['checkins', 'members', 'loyalty_redeem'] });
// M6d permission matrix (M6D.1): a second receptionist (two staff confirming at once), a manager with loyalty_manage
// only (refused), ordinary staff (refused), and staff of the second gym only (refused at the main gym).
const staff2 = await user('gym_staff', 'Demo Reception Two', { gymIds: [main], aclPermissions: ['checkins', 'loyalty_redeem'] });
const manager = await user('gym_staff', 'Demo Manager', { gymIds: [main], aclPermissions: ['members', 'loyalty_manage'] });
const ordinary = await user('gym_staff', 'Demo Trainer Desk', { gymIds: [main], aclPermissions: ['checkins', 'members'] });
const secondStaff = await user('gym_staff', 'Demo Stone Town Desk', { gymIds: [second], aclPermissions: ['checkins', 'loyalty_redeem'] });
// M6d: members with a reward ready, one per partner scenario (confirm, unavailable, cancel, expiry, regenerate, …).
const extra = {};
for (const [key, n] of [['juma', 'Demo Juma'], ['khadija', 'Demo Khadija'], ['latifa', 'Demo Latifa'], ['mussa', 'Demo Mussa'], ['neema', 'Demo Neema'], ['omari', 'Demo Omari'], ['pendo', 'Demo Pendo'], ['rehema', 'Demo Rehema']]) {
  extra[key] = await user('member', n);
  await membership(extra[key].id, main, daysAgo(64), daysAgo(-30));
}
await membership(ready.id, main, daysAgo(64), daysAgo(-30));
await membership(lapsed.id, main, daysAgo(64), daysAgo(5));
await membership(older.id, main, daysAgo(64), daysAgo(-30));
await membership(other.id, main, daysAgo(64), daysAgo(-30));
await membership(spare.id, main, daysAgo(64), daysAgo(-30));
const rewards = {
  ready: await earn(ready, 10),
  lapsed: await earn(lapsed, 20),
  older: await earn(older, 45),
  spare: await earn(spare, 8),
};
await earn(other, 12);
for (const [key, m] of Object.entries(extra)) rewards[key] = await earn(m, 6);
// The membership ran out after the reward was earned: the reward stays usable (D-R46).
await db('Subscription').where({ memberId: lapsed.id }).update({ status: 'expired' });

// Demo Grace used hers 35 days ago, through the real partner flow.
clock = daysAgo(35, 10);
const cred = ok(await redemption.createCredential({ actor: { id: older.id, role: 'member' }, rewardId: rewards.older }), 'code').credential;
const partner = { id: staff.id, role: 'gym_staff', gymIds: [main], aclPermissions: staff.aclPermissions };
const v = ok(await redemption.validate({ actor: partner, gymId: main, body: { code: cred.code } }), 'validate').validation;
clock = new Date(+clock + 30_000);
const olderRef = ok(await redemption.confirm({ actor: partner, gymId: main, body: { validationId: v.id, idempotencyKey: uid('demo') } }), 'confirm').redemption.reference;

const session = u => ({ user: { id: u.id, userType: u.userType, displayName: u.displayName }, token: sign({ sub: u.id, userType: u.userType, ...(u.gymIds ? { gymIds: u.gymIds } : {}), ...(u.aclPermissions ? { aclPermissions: u.aclPermissions } : {}), ...(u.portalUser ? { portalUser: true } : {}) }) });
const sessions = { ready: session(ready), lapsed: session(lapsed), older: session(older), other: session(other), spare: session(spare), staff: session(staff), admin: session(admin),
  deciderA: session(deciders[0]), deciderB: session(deciders[1]), deciderC: session(deciders[2]),
  owner: session(owner), staff2: session(staff2), manager: session(manager), ordinary: session(ordinary), secondStaff: session(secondStaff) };
for (const [key, m] of Object.entries(extra)) sessions[key] = session(m);
fs.writeFileSync(out, JSON.stringify({ database: name, gyms: { main, second }, campaigns: { smoothie: c.id }, rewards, references: { older: olderRef }, sessions, made }, null, 2), { mode: 0o600 });
console.log(`m6c/m6d demo ready in ${name}: 2 gyms, 1 campaign, ${5 + Object.keys(extra).length} members with rewards, owner, 5 staff, support and 3 decision-makers. Sessions written to the output file.`);
process.exit(0);

/**
 * Removes everything one seed run made (its gyms and people, and every Rewards row that hangs off them). Local
 * isolated database only (checked above): the append-only guards are bypassed inside this one transaction, exactly as
 * the specs' teardown does. The programme activation and platform rows are left: other runs may rely on them.
 */
async function removeDemo({ gyms, users }) {
  const has = t => db.schema.hasTable(t);
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    const c = trx('LoyaltyCampaign').whereIn('gymId', gyms).select('id');
    const rw = trx('LoyaltyReward').whereIn('gymId', gyms).select('id');
    const ks = trx('LoyaltyRedemptionCase').whereIn('rewardId', rw).select('id');
    for (const t of ['LoyaltyRedemptionCaseAction', 'LoyaltyRedemptionCaseNote', 'LoyaltyRedemptionCaseSubmission']) await trx(t).whereIn('caseId', ks).del();
    await trx('LoyaltyRedemptionCorrection').whereIn('rewardId', rw).del();
    await trx('LoyaltyRedemptionCase').whereIn('rewardId', rw).del();
    await trx('LoyaltyRedemption').whereIn('rewardId', rw).del();
    if (await has('LoyaltyFulfilmentException')) await trx('LoyaltyFulfilmentException').whereIn('rewardId', rw).del(); // M6d
    for (const t of ['LoyaltyRedemptionValidation', 'LoyaltyRedemptionCredential', 'LoyaltyRewardExpiryAdjustment', 'LoyaltyRewardReview']) await trx(t).whereIn('rewardId', rw).del();
    await trx('LoyaltyRedemptionAttempt').whereIn('gymId', gyms).del();
    await trx('LoyaltyRedemptionInterruption').whereIn('gymId', gyms).orWhereIn('campaignId', c).orWhereIn('rewardId', rw).del();
    await trx('LoyaltyReconcileItem').whereIn('gymId', gyms).orWhereIn('userId', users).del();
    for (const t of ['LoyaltyCompletion', 'LoyaltyStampDayClaim', 'LoyaltyStampEntry', 'LoyaltyReward']) await trx(t).whereIn('gymId', gyms).del();
    for (const t of ['LoyaltyEnrolmentAttempt', 'LoyaltyEnrolment', 'LoyaltyCampaignTerms']) await trx(t).whereIn('campaignId', c).del();
    await trx('LoyaltyEvent').whereIn('gymId', gyms).del();
    const ids = (await c).map(r => r.id);
    await trx('LoyaltyCampaign').whereIn('id', ids).update({ finaliseRunId: null, finalisedAt: null });
    await trx('LoyaltyReconcileRun').whereIn('campaignId', ids).orWhereIn('gymId', gyms).del();
    await trx('LoyaltyCampaign').whereIn('id', ids).del();
    await trx('LoyaltyGymEnablement').whereIn('gymId', gyms).del();
    await trx('Checkin').whereIn('gymId', gyms).orWhereIn('memberId', users).del();
    await trx('Subscription').whereIn('memberId', users).del();
    await trx('AuditLog').where('action', 'like', 'loyalty.%').whereIn('actor', users).del();
    await trx('User').whereIn('id', users).del();
    await trx('Gym').whereIn('id', gyms).del();
  });
}
