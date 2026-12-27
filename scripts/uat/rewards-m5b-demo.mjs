// FitFlex Rewards (M5/M5B audiences, welcome credits, transitions) · seeds SYNTHETIC personas for the local browser UAT,
// through the real services. Run after rewards-m6c-demo.mjs (it reuses that run's support account and programme
// activation). Instructions: scripts/uat/README-rewards-demo.md.
//
//   seed:     (same environment as rewards-m6c-demo.mjs, plus LOYALTY_PLATFORM_MEMBERS=true LOYALTY_WELCOME_CREDITS=true)
//             node scripts/uat/rewards-m5b-demo.mjs <m6c-output.json> <output.json>
//   clean up: node scripts/uat/rewards-m5b-demo.mjs --cleanup <output.json>
//
// Same safety as rewards-m6c-demo.mjs (rewards-demo-common.mjs): local isolated fitflex_ci_* / fitflex_uat_* database
// only, never DATABASE_URL, never prints a connection string, output written mode 600. Every person and gym is "Demo".
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { openIsolatedDb, refuse, cleanupFrom } from './rewards-demo-common.mjs';

if (process.argv[2] === '--cleanup') {
  if (!process.argv[3]) refuse('usage: rewards-m5b-demo.mjs --cleanup <output.json>');
  await cleanupFrom(process.argv[3], 'm5b demo');
}
const [base, out] = process.argv.slice(2);
if (!base || !out) refuse('usage: rewards-m5b-demo.mjs <m6c-output.json> <output.json> | --cleanup <output.json>');
const NEEDED = ['LOYALTY', 'LOYALTY_CAMPAIGNS', 'LOYALTY_ENROLMENT', 'LOYALTY_STAMPS', 'LOYALTY_PLATFORM_MEMBERS', 'LOYALTY_WELCOME_CREDITS'];
const { db, name } = await openIsolatedDb({ needed: NEEDED });
const m6c = JSON.parse(fs.readFileSync(base, 'utf8'));
if (m6c.database !== name) { await db.destroy(); refuse(`${base} was seeded in ${m6c.database}, not ${name}`); }
const { sign } = await import('../../src/auth/jwt.mjs');
const { gymGate } = await import('../../src/bootstrap/services.mjs');
const { loyaltyFlags } = await import('../../src/shared/feature-flags.mjs');
const { createLoyaltyCampaignService } = await import('../../src/services/loyalty-campaign-service.mjs');
const { createLoyaltyLifecycleService } = await import('../../src/services/loyalty-lifecycle-service.mjs');
const { createLoyaltyEnrolmentService } = await import('../../src/services/loyalty-enrolment-service.mjs');
const { createLoyaltyStampService } = await import('../../src/services/loyalty-stamp-service.mjs');
const { eatDay, LOYALTY_CONSENT_VERSION } = await import('../../src/shared/loyalty-rules.mjs');

process.env.LOYALTY_LIFECYCLE = 'true';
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
const made = { gyms: [], users: [] };
const progress = () => fs.writeFileSync(out, JSON.stringify({ database: name, partial: true, made }, null, 2), { mode: 0o600 });
const ok = (r, what) => { if (r?.error) throw new Error(`${what}: ${JSON.stringify(r)}`); return r; };
const admin = { id: m6c.sessions.admin.user.id, role: 'admin' };

async function user(userType, displayName, extra = {}) {
  const id = uid(`usr_${userType.slice(0, 3)}`);
  await db('User').insert({ id, userType, displayName, accountStatus: 'active', onboardingCompleted: true, updatedAt: REAL, ...extra });
  made.users.push(id);
  progress();
  return { id, userType, displayName, ...extra };
}
async function gym(label, categories) {
  const id = uid('gym_demo');
  await db('Gym').insert({ id, name: label, tier: 'standard', location: 'Zanzibar (demo)', updatedAt: REAL });
  made.gyms.push(id);
  progress();
  await db('Gym').where({ id }).update({ commercialStatus: 'active', ownershipStatus: 'claimed', listingOrigin: 'admin_partner', commissionRate: 12, perVisitRate: 5000, ratePerDay: 5000, ratePerWeek: 25000, ratePerMonth: 80000 });
  await db('LoyaltyGymEnablement').insert({ gymId: id, enabled: true, stampsEnabled: true, allowedCategories: categories, version: 1, updatedBy: 'demo', reason: 'demo (synthetic)' });
  await db('LoyaltyEvent').insert({ id: uid('lev'), entityType: 'enablement', entityId: id, gymId: id, toState: 'enabled', actorId: 'demo', actorRole: 'admin', data: JSON.stringify({ stampsEnabled: true, allowedCategories: categories }), at: daysAgo(80) });
  return id;
}
/** An approved, running campaign at `gymId` for `categories` (3 stamps). */
async function campaign(gymId, owner, categories, reward, extra = {}) {
  const actor = { id: owner.id, role: 'owner', gymIds: [gymId] };
  clock = daysAgo(65);
  let c = ok(await campaigns.createDraft({ actor, gymId, body: {
    name: { en: 'Visit 3 times', sw: 'Tembelea mara 3' }, description: { en: 'One stamp for each day you train with us.', sw: 'Muhuri mmoja kwa kila siku unayofanya mazoezi nasi.' },
    rewardName: reward, rewardDescription: { en: 'Collect it at reception.', sw: 'Ichukue mapokezi.' },
    terms: { en: 'One reward per member. Not transferable. No cash value. Demo terms.', sw: 'Zawadi moja kwa mwanachama. Haihamishiki. Haibadilishwi kwa pesa. Masharti ya mfano.' },
    stampsRequired: 3, inventoryTotal: 25, rewardValidityDays: 30, estimatedCostTzs: 1000, startsAt: eatDay(daysAgo(60)), endsAt: eatDay(daysAgo(-40)),
    eligibleCategories: categories, ...extra } }), 'draft').campaign;
  c = ok(await campaigns.submit({ actor, gymId, campaignId: c.id, body: { version: c.version } }), 'submit').campaign;
  // M7-1B (D-R101): terms that reach FitFlex Pass visitors need the reviewer's exposure acknowledgement.
  c = ok(await campaigns.approve({ actor: admin, campaignId: c.id, body: { version: c.version, passExposureAcknowledged: true, passExposureNote: 'Demo review (synthetic)' } }), 'approve').campaign;
  clock = daysAgo(60);
  ok(await lifecycle.run(), 'lifecycle');
  return { id: c.id, terms: (await db('LoyaltyCampaignTerms').where({ campaignId: c.id, status: 'approved' }).first('id')).id, gymId };
}
const sub = (memberId, type, from, to, homeGymId = null) => db('Subscription').insert({ id: uid('sub'), memberId, type, tier: type === 'platform_pass' ? 'pro' : 'standard',
  status: +to > +REAL ? 'active' : 'expired', startedAt: from, cycleStartedAt: from, renewsAt: to, expiresAt: to, ...(homeGymId ? { homeGymId } : {}), createdAt: from });
async function visit(memberId, gymId, at, type = 'platform_pass') {
  const id = uid('chk');
  await db('Checkin').insert({ id, memberId, gymId, timestamp: at, method: 'gym_scanned', subscriptionType: type, gymTier: 'standard', creditsDeductedTzs: 0, visitConsumed: true, status: 'valid', source: 'member_qr_by_staff', businessDate: eatDay(at) });
  return id;
}
const join = async (u, c, at) => { clock = at; return ok(await enrolments.enrol({ actor: { id: u.id, role: 'member' }, campaignId: c.id, body: { termsId: c.terms, acceptTerms: true, consentVersion: LOYALTY_CONSENT_VERSION, idempotencyKey: uid('demo') } }), 'join').enrolment; };
const stamp = async (id, at) => { clock = new Date(+at + 60_000); ok(await stamps.syncCheckin(id), 'stamp'); };

const mix = await gym('Mji Mkongwe Fitness (demo)', ['direct', 'platform_pass']);
const direct = await gym('Ngome Kongwe Gym (demo)', ['direct']);
const passGym = await gym('Forodhani Pass Studio (demo)', ['direct', 'platform_pass']);
const visitsGym = await gym('Nungwi Beach Gym (demo)', ['direct', 'platform_pass']);
const owner = await user('gym_operator', 'Demo Owner Three', { gymIds: [mix, direct, passGym, visitsGym] });
const combined = await campaign(mix, owner, ['direct', 'platform_pass'], { en: 'Free protein bar', sw: 'Baa ya protini ya bure' }, { welcomeCredits: 2 });
const directOnly = await campaign(direct, owner, ['direct'], { en: 'Free towel hire', sw: 'Taulo ya bure' });
const passOnly = await campaign(passGym, owner, ['platform_pass'], { en: 'Free stretching class', sw: 'Darasa la kunyoosha mwili la bure' });
const threeVisits = await campaign(visitsGym, owner, ['platform_pass'], { en: 'Free coconut water', sw: 'Maji ya dafu ya bure' }, { passVisitsRequired: 3 });

// 1 · Pass visitor with a recent visit (not joined): discovers the combined and Pass-only campaigns, never the direct-only one.
const passNew = await user('member', 'Demo Eli Mwinyi');
await sub(passNew.id, 'platform_pass', daysAgo(20), daysAgo(-10));
await visit(passNew.id, mix, daysAgo(2)); await visit(passNew.id, direct, daysAgo(3)); await visit(passNew.id, passGym, daysAgo(4));
// 2 · Pass ended 2 days ago, visited 5 days ago: still offered inside the window.
const passExpired = await user('member', 'Demo Fatma Said');
await sub(passExpired.id, 'platform_pass', daysAgo(32), daysAgo(2)); await visit(passExpired.id, mix, daysAgo(5));
// 3/4 · A direct member at the direct-only gym (sees it) who also visits the Pass-only studio on a direct membership (not offered).
const directM = await user('member', 'Demo Zuberi Haji');
await sub(directM.id, 'direct_sub', daysAgo(30), daysAgo(-30), direct); await visit(directM.id, direct, daysAgo(1), 'direct_sub');
await sub(directM.id, 'direct_sub', daysAgo(30), daysAgo(-30), passGym); await visit(directM.id, passGym, daysAgo(2), 'direct_sub');
// 6 · welcome credits OFF (the backend runs with LOYALTY_WELCOME_CREDITS off for this step): two qualifying visits, joins in the browser → 0.
const creditsOff = await user('member', 'Demo Saida Omar');
await sub(creditsOff.id, 'platform_pass', daysAgo(20), daysAgo(-10)); await visit(creditsOff.id, mix, daysAgo(6)); await visit(creditsOff.id, mix, daysAgo(4));
// 7/8 · welcome credits ON, first enrolment in the browser: two qualifying visits → 2 of 3 (never completes a card).
const credits = await user('member', 'Demo Gift Massawe');
await sub(credits.id, 'platform_pass', daysAgo(20), daysAgo(-10)); await visit(credits.id, mix, daysAgo(6)); await visit(credits.id, mix, daysAgo(4));
// 9 · joined earlier with 2 welcome credits; leaves and rejoins in the browser → starts at 0.
const rejoin = await user('member', 'Demo Mwanaisha Ally');
await sub(rejoin.id, 'platform_pass', daysAgo(20), daysAgo(-10)); await visit(rejoin.id, mix, daysAgo(9)); await visit(rejoin.id, mix, daysAgo(8));
await join(rejoin, combined, daysAgo(7, 11));
// 10 · joined on a Pass visit, then took a direct membership: progress kept.
const moved = await user('member', 'Demo Hamisi Juma');
await sub(moved.id, 'platform_pass', daysAgo(19), daysAgo(9)); await visit(moved.id, mix, daysAgo(12));
await join(moved, combined, daysAgo(12, 11));
await sub(moved.id, 'direct_sub', daysAgo(8), daysAgo(-22), mix); await stamp(await visit(moved.id, mix, daysAgo(3), 'direct_sub'), daysAgo(3));
// 11 · one visit inside the 30-day look-back (3 days ago) makes them eligible; the visits 35–45 days ago are outside it,
//      so joining credits only the recent one (1 of 3).
const outside = await user('member', 'Demo Baraka Mussa');
await sub(outside.id, 'platform_pass', daysAgo(50), daysAgo(-10)); await visit(outside.id, mix, daysAgo(45)); await visit(outside.id, mix, daysAgo(40)); await visit(outside.id, mix, daysAgo(35)); await visit(outside.id, mix, daysAgo(3));
// 12 · one Pass visit where the campaign asks for three: sees the campaign and why it cannot be joined yet (U-13).
const fewVisits = await user('member', 'Demo Rukia Said');
await sub(fewVisits.id, 'platform_pass', daysAgo(20), daysAgo(-10)); await visit(fewVisits.id, visitsGym, daysAgo(2));

const session = u => ({ user: { id: u.id, userType: u.userType, displayName: u.displayName }, token: sign({ sub: u.id, userType: u.userType, ...(u.gymIds ? { gymIds: u.gymIds } : {}) }) });
const people = { passNew, passExpired, directM, creditsOff, credits, rejoin, moved, outside, fewVisits, owner3: owner };
const sessions = Object.fromEntries(Object.entries(people).map(([k, u]) => [k, session(u)]));
fs.writeFileSync(out, JSON.stringify({ database: name, gyms: { mix, direct, passGym, visitsGym }, campaigns: { combined: combined.id, directOnly: directOnly.id, passOnly: passOnly.id, threeVisits: threeVisits.id }, sessions, made }, null, 2), { mode: 0o600 });
console.log(`m5b demo ready in ${name}: 4 gyms (combined, direct-only, Pass-only and three-visits campaigns), ${Object.keys(people).length - 1} members. Sessions written to the output file.`);
process.exit(0);
