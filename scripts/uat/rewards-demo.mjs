// FitFlex Rewards (M5) · seeds a SYNTHETIC demo for local UAT: two gyms, running campaigns and four members, through the
// real services (nothing is faked in the ledger). docs/loyalty-m5-member-support.md.
//
//   FITFLEX_USE_CI_DB=1 DATABASE_URL_CI=… LOYALTY=on … node scripts/uat/rewards-demo.mjs <output.json>
//
// The output file (mode 600) holds local test sessions signed with this machine's JWT_SECRET; keep it out of git.
// Refuses to run unless the database is an isolated CI or UAT one.
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { db } from '../../src/infra/knex-store.mjs';

const out = process.argv[2];
const name = (await db.raw('select current_database() as n')).rows[0].n;
if (process.env.NODE_ENV === 'production' || !/^fitflex_(ci|uat)_/.test(name) || !out) {
  console.error(`refused: needs an output file and an isolated fitflex_ci_* / fitflex_uat_* database (got ${name})`);
  process.exit(1);
}
const { sign } = await import('../../src/auth/jwt.mjs');
const { gymGate } = await import('../../src/bootstrap/services.mjs');
const { loyaltyFlags } = await import('../../src/shared/feature-flags.mjs');
const { createLoyaltyCampaignService } = await import('../../src/services/loyalty-campaign-service.mjs');
const { createLoyaltyLifecycleService } = await import('../../src/services/loyalty-lifecycle-service.mjs');
const { createLoyaltyEnrolmentService } = await import('../../src/services/loyalty-enrolment-service.mjs');
const { createLoyaltyStampService } = await import('../../src/services/loyalty-stamp-service.mjs');
const { eatDay, LOYALTY_CONSENT_VERSION } = await import('../../src/shared/loyalty-rules.mjs');

const DAY = 86_400_000;
const REAL = new Date();
const daysAgo = (n, hour = 9) => new Date(Date.parse(`${eatDay(new Date(+REAL - n * DAY))}T00:00:00Z`) + (hour - 3) * 3_600_000);
let clock = daysAgo(20);
const now = () => clock;
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const deps = { db, gymGate, flags: loyaltyFlags, now };
const campaigns = createLoyaltyCampaignService(deps);
const lifecycle = createLoyaltyLifecycleService(deps);
const enrolments = createLoyaltyEnrolmentService(deps);
const stamps = createLoyaltyStampService(deps);

async function user(userType, displayName, extra = {}) {
  const id = uid(`usr_${userType.slice(0, 3)}`);
  await db('User').insert({ id, userType, displayName, accountStatus: 'active', onboardingCompleted: true, updatedAt: REAL, ...extra });
  return { id, userType, displayName, ...extra };
}
async function gym(label) {
  const id = uid('gym_demo');
  await db('Gym').insert({ id, name: label, tier: 'standard', location: 'Zanzibar (demo)', updatedAt: REAL });
  await db('Gym').where({ id }).update({ commercialStatus: 'active', ownershipStatus: 'claimed', listingOrigin: 'admin_partner', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 });
  await db('LoyaltyGymEnablement').insert({ gymId: id, enabled: true, stampsEnabled: true, allowedCategories: ['direct'], version: 1, updatedBy: 'demo', reason: 'demo (synthetic)' });
  await db('LoyaltyEvent').insert({ id: uid('lev'), entityType: 'enablement', entityId: id, gymId: id, toState: 'enabled', actorId: 'demo', actorRole: 'admin', data: JSON.stringify({ stampsEnabled: true, allowedCategories: ['direct'] }), at: daysAgo(60) });
  return id;
}
const membership = (memberId, gymId, from, to) => db('Subscription').insert({ id: uid('sub'), memberId, type: 'direct_sub', tier: 'standard', status: 'active', startedAt: from, cycleStartedAt: from, renewsAt: to, expiresAt: to, homeGymId: gymId, createdAt: from });
const ok = (r, what) => { if (r?.error) throw new Error(`${what}: ${JSON.stringify(r)}`); return r; };
async function campaign(gymId, admin, body) {
  const owner = { id: (await user('gym_operator', 'Demo Owner', { gymIds: [gymId] })).id, role: 'owner', gymIds: [gymId] };
  let c = ok(await campaigns.createDraft({ actor: owner, gymId, body: { startsAt: eatDay(daysAgo(19)), endsAt: eatDay(daysAgo(-40)), rewardValidityDays: 30, estimatedCostTzs: 1000, ...body } }), 'draft').campaign;
  c = ok(await campaigns.submit({ actor: owner, gymId, campaignId: c.id, body: { version: c.version } }), 'submit').campaign;
  return ok(await campaigns.approve({ actor: { id: admin.id, role: 'admin' }, campaignId: c.id, body: { version: c.version } }), 'approve').campaign;
}
async function join(userId, c) {
  const terms = await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'approved' }).first('id');
  return ok(await enrolments.enrol({ actor: { id: userId, role: 'member' }, campaignId: c.id, body: { termsId: terms.id, acceptTerms: true, consentVersion: LOYALTY_CONSENT_VERSION, idempotencyKey: uid('demo') } }), 'join').enrolment;
}
async function visit(memberId, gymId, at) {
  const id = uid('chk');
  await db('Checkin').insert({ id, memberId, gymId, timestamp: at, method: 'gym_scanned', subscriptionType: 'direct_sub', gymTier: 'standard', creditsDeductedTzs: 0, visitConsumed: true, status: 'valid', source: 'member_qr_by_staff', businessDate: eatDay(at) });
  return id;
}

process.env.LOYALTY_LIFECYCLE = 'true';
const admin = await user('admin', 'Demo Admin', { portalUser: true, aclPermissions: ['loyalty', 'payments'] });
ok(await enrolments.recordActivation({ actor: { id: admin.id, role: 'admin' }, body: { activatedAt: daysAgo(30), reason: 'Demo start (synthetic)' } }), 'activation');
const main = await gym('Zanzibar Fitness Centre');
const second = await gym('Stone Town Gym');
const smoothie = await campaign(main, admin, {
  name: { en: 'Visit 3 times', sw: 'Tembelea mara 3' }, description: { en: 'One stamp for each day you train with us.', sw: 'Muhuri mmoja kwa kila siku unayofanya mazoezi nasi.' },
  rewardName: { en: 'Complimentary smoothie', sw: 'Smoothie ya bure' }, rewardDescription: { en: 'One smoothie of your choice at the gym bar.', sw: 'Smoothie moja unayochagua kwenye baa ya gym.' },
  terms: { en: 'One reward per member. Not transferable. No cash value. Demo terms.', sw: 'Zawadi moja kwa mwanachama. Haihamishiki. Haibadilishwi kwa pesa. Masharti ya mfano.' },
  stampsRequired: 3, inventoryTotal: 25 });
const towel = await campaign(second, admin, {
  name: { en: 'Visit 10 times', sw: 'Tembelea mara 10' }, description: { en: 'A stamp for each visit.', sw: 'Muhuri kwa kila ziara.' },
  rewardName: { en: 'Gym towel', sw: 'Taulo ya gym' }, rewardDescription: { en: 'One gym towel.', sw: 'Taulo moja ya gym.' },
  terms: { en: 'One reward per member. Demo terms.', sw: 'Zawadi moja kwa mwanachama. Masharti ya mfano.' }, stampsRequired: 10, inventoryTotal: 1 });
clock = daysAgo(19);
ok(await lifecycle.run(), 'lifecycle');

const fresh = await user('member', 'Demo Amina');       // nothing joined yet; the journey starts here
const almost = await user('member', 'Demo Baraka');     // two of three stamps: today's scan completes the card
const lapsed = await user('member', 'Demo Chiku');      // one stamp, membership expired
const holder = await user('member', 'Demo Daudi');      // holds the only towel place, so that campaign is full
await membership(fresh.id, main, daysAgo(20), daysAgo(-30));
await membership(fresh.id, second, daysAgo(20), daysAgo(-30));
await membership(almost.id, main, daysAgo(20), daysAgo(-30));
await membership(lapsed.id, main, daysAgo(20), daysAgo(3));
await membership(holder.id, second, daysAgo(20), daysAgo(-30));
clock = daysAgo(18);
await join(almost.id, smoothie); await join(lapsed.id, smoothie); await join(holder.id, towel);
for (const [who, n] of [[almost, 10], [almost, 6], [lapsed, 9]]) {
  const id = await visit(who.id, main, daysAgo(n));
  clock = new Date(+daysAgo(n) + 60_000);
  ok(await stamps.syncCheckin(id), 'stamp');
}
// A visit yesterday whose stamp was never processed: the missing-stamp journey.
clock = REAL;
const missed = await visit(lapsed.id, main, daysAgo(4));
const staff = await user('gym_staff', 'Demo Reception', { gymIds: [main], aclPermissions: ['checkins', 'members'] });

const session = u => ({ user: { id: u.id, userType: u.userType, displayName: u.displayName }, token: sign({ sub: u.id, userType: u.userType, ...(u.gymIds ? { gymIds: u.gymIds } : {}), ...(u.aclPermissions ? { aclPermissions: u.aclPermissions } : {}), ...(u.portalUser ? { portalUser: true } : {}) }) });
fs.writeFileSync(out, JSON.stringify({ database: name, gyms: { main, second }, campaigns: { smoothie: smoothie.id, towel: towel.id }, missedCheckin: missed,
  sessions: { fresh: session(fresh), almost: session(almost), lapsed: session(lapsed), staff: session(staff), admin: session(admin) } }, null, 2), { mode: 0o600 });
console.log(`demo ready in ${name}: 2 gyms, 2 campaigns, 4 members. Sessions written to the output file.`);
process.exit(0);
