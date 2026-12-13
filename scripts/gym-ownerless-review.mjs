#!/usr/bin/env node
// Gym directory — READ-ONLY facts about the seven active gyms that had no owner in the assessment of 2026-12-13, so
// that the owner can decide each one (docs/gym-directory/18-ownerless-gym-review.md).
//
//   node scripts/gym-ownerless-review.mjs            # readable report
//   node scripts/gym-ownerless-review.mjs --json     # machine-readable
//
// Safety:
//   - One READ ONLY transaction, rolled back: the database itself refuses any write.
//   - Only the seven gyms below. --gyms=<id,id> is accepted on a CI/test database only, for the specs.
//   - Refuses a database that does not look like a test one without --i-have-approval. Running it on production needs
//     the owner's separate approval.
//   - Prints the gym's own business details, counts, dates and yes/no. Never a person's name, account id, phone, email,
//     document, payout detail, or any amount. Free text is never printed except the gym's name and location, and those
//     lose anything that looks like a phone number or an email.
//   - It decides nothing. "Test record" is evidence for a person to weigh.
//
// Works on the schema before and after the gym directory migrations. A part it cannot read says "not available".
import 'dotenv/config';
import knexFactory from 'knex';
import { BENEFIT_TYPES } from '../src/shared/b2b-programs.mjs';

const GYMS = ['gym_1ca47963', 'gym_e7e39bd5', 'gym_098fbf85', 'gym_27fab5ac', 'gym_7826b01f', 'gym_8c3afcba', 'gym_9337ceb8'];

const argv = process.argv.slice(2);
const args = new Set(argv);
const url = process.env.FITFLEX_USE_CI_DB === '1' ? process.env.DATABASE_URL_CI : process.env.DATABASE_URL;
if (!url) { console.error('No database URL (DATABASE_URL, or DATABASE_URL_CI with FITFLEX_USE_CI_DB=1).'); process.exit(2); }
const dbName = (() => { try { return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')); } catch { return ''; } })();
const looksLikeTest = /(^|_)(ci|test|local|dev|uat)(_|$)/i.test(dbName);
if (!looksLikeTest && !args.has('--i-have-approval')) {
  console.error(`Refusing to run against "${dbName}": it does not look like a CI or test database.`);
  console.error("This script is read-only, but production needs the owner's separate approval. With it, add --i-have-approval.");
  process.exit(3);
}
const override = argv.find(a => a.startsWith('--gyms='));
if (override && !looksLikeTest) { console.error('--gyms is for test databases only: elsewhere this script reads the seven agreed gyms.'); process.exit(3); }
const ids = override ? override.slice(7).split(',').filter(Boolean) : GYMS;

const knex = knexFactory({ client: 'pg', connection: url, pool: { min: 0, max: 1 } });
const GYM_BENEFITS = Object.entries(BENEFIT_TYPES).filter(([, t]) => t.providerKeys?.includes('gymIds')).map(([k]) => k);
const NA = 'not available';
const day = v => (v ? new Date(v).toISOString().slice(0, 10) : null);
const num = v => Number(v ?? 0);
const scrub = s => (s == null ? null : String(s).replace(/[^\s@]+@[^\s@]+/g, '[removed]').replace(/\+?\d[\d\s().-]{7,}\d/g, '[removed]').slice(0, 160));
// Words that mark a record made for testing. Counted inside the database for member accounts: no name or email leaves it.
const TEST_WORDS = '(^|[^a-z])(test|testing|tester|demo|dummy|sample|example|fake|uat|qa|seed|asdf|lorem)([^a-z]|$)';

async function main() {
  const trx = await knex.transaction();
  try {
    await trx.raw('SET TRANSACTION READ ONLY');
    /** A part that cannot be read (an older schema) never spoils the rest. */
    const part = async (fn) => {
      await trx.raw('SAVEPOINT part');
      try { const v = await fn(); await trx.raw('RELEASE SAVEPOINT part'); return v; } catch (err) {
        await trx.raw('ROLLBACK TO SAVEPOINT part');
        return `${NA} (${/^[0-9A-Z]{5}$/.test(err?.code || '') ? err.code : 'error'})`;
      }
    };
    const rows = async (sql, b = {}) => (await trx.raw(sql, b)).rows;
    const one = async (sql, b = {}) => (await rows(sql, b))[0] ?? {};
    const byStatus = list => Object.fromEntries(list.map(r => [r.k ?? 'none', num(r.n)]));

    const gymColumns = (await rows(`SELECT c.table_name AS t, c.column_name AS c FROM information_schema.columns c
      JOIN information_schema.tables b USING (table_schema, table_name)
      WHERE c.table_schema = 'public' AND b.table_type = 'BASE TABLE' AND c.data_type = 'text' AND c.column_name ~* 'gymid$' ORDER BY 1`));

    async function review(id) {
      const b = { id };
      const gym = await one('SELECT to_jsonb(g) AS g FROM "Gym" g WHERE g.id = :id', b).then(r => r.g);
      if (!gym) return { gymId: id, found: false };
      const out = { gymId: id, found: true };
      out.businessName = scrub(gym.name);
      out.region = await part(async () => {
        const g = await one(`SELECT (SELECT name FROM "GeoArea" WHERE id = :r) AS region, (SELECT name FROM "GeoArea" WHERE id = :c) AS city`, { r: gym.regionId ?? null, c: gym.cityId ?? null });
        return { region: g.region ?? 'not set', city: g.city ?? 'not set' };
      });
      out.location = scrub(gym.location) || 'not set';
      out.createdOn = day(gym.createdAt) ?? 'not recorded';
      out.lastEditedOn = day(gym.updatedAt);

      // Where it came from. Before Phase 1 nothing recorded this, so it is worked out from what was kept.
      out.creationSource = await part(async () => {
        const hits = byStatus(await rows('SELECT action AS k, COUNT(*) AS n FROM "AuditLog" WHERE target = :id GROUP BY 1 ORDER BY 1', b));
        const near = await one(`SELECT COUNT(*) AS n FROM "Gym" WHERE id <> :id AND abs(extract(epoch FROM ("createdAt" - (SELECT "createdAt" FROM "Gym" WHERE id = :id)))) <= 120`, b);
        const hex = id.replace(/^gym_/, '');
        const maker = /^[0-9a-f]{6}$/.test(hex) ? 'id form used by the old fallback create' : /^[0-9a-f]{8}$/.test(hex)
          ? 'id form used by the admin form, owner sign-up and owner "add gym" alike: it does not say which' : 'id not made by FitFlex code (imported or typed)';
        return { recorded: gym.listingOrigin && gym.listingOrigin !== 'legacy' ? gym.listingOrigin : 'not recorded', idForm: maker, auditActionsOnThisGym: hits, otherGymsCreatedWithinTwoMinutes: num(near.n) };
      });
      out.operationalStatus = {
        status: gym.status, shownOnHomepage: gym.homepageVisible !== false, verifiedBadge: gym.verified === true,
        ...(gym.commercialStatus ? { commercial: gym.commercialStatus, ownership: gym.ownershipStatus, listing: gym.listingVisibility, operating: gym.operatingStatus } : {}),
      };
      out.tier = gym.tier ?? 'not set';

      out.memberships = await part(async () => {
        const m = await one(`SELECT
            COUNT(*) FILTER (WHERE status = 'active' AND ("expiresAt" IS NULL OR "expiresAt" > now())) AS active,
            COUNT(*) FILTER (WHERE status = 'expired' OR (status = 'active' AND "expiresAt" <= now())) AS expired,
            COUNT(*) FILTER (WHERE status NOT IN ('active', 'expired')) AS other,
            MAX("expiresAt") FILTER (WHERE status = 'active' AND "expiresAt" > now()) AS last_end
          FROM "Subscription" WHERE "homeGymId" = :id`, b);
        const kinds = byStatus(await rows(`SELECT type AS k, COUNT(*) AS n FROM "Subscription" WHERE "homeGymId" = :id AND status = 'active' AND ("expiresAt" IS NULL OR "expiresAt" > now()) GROUP BY 1`, b));
        return { active: num(m.active), expired: num(m.expired), otherStatuses: num(m.other), activeByType: kinds, lastActivePlanEndsOn: day(m.last_end) };
      });
      out.checkins = await part(async () => {
        const c = await one(`SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE status = 'valid') AS valid, MAX("timestamp") AS last, COUNT(DISTINCT "memberId") AS people FROM "Checkin" WHERE "gymId" = :id`, b);
        return { total: num(c.n), valid: num(c.valid), mostRecentOn: day(c.last), differentMembers: num(c.people),
          bySource: byStatus(await rows('SELECT COALESCE(source, \'not recorded\') AS k, COUNT(*) AS n FROM "Checkin" WHERE "gymId" = :id GROUP BY 1', b)) };
      });
      // Payments for this gym: named on the payment, or through the plan or custom pass it paid for.
      const payments = `FROM "PaymentRequest" p WHERE p."gymId" = :id
        OR p."subscriptionId" IN (SELECT s.id FROM "Subscription" s WHERE s."homeGymId" = :id)
        OR p."passPurchaseId" IN (SELECT g.id FROM "GymPassPurchase" g WHERE g."gymId" = :id)`;
      out.payments = await part(async () => {
        const s = byStatus(await rows(`SELECT p.status AS k, COUNT(*) AS n ${payments} GROUP BY 1`, b));
        return { completed: s.approved ?? 0, byStatus: s };
      });

      const count = (sql) => part(async () => num((await one(sql, b)).n));
      const duties = {
        activeMemberPlans: typeof out.memberships === 'object' ? out.memberships.active : NA,
        paymentsWaiting: await count(`SELECT COUNT(*) AS n FROM (SELECT p.id, p.status ${payments}) x WHERE status = 'pending'`),
        unpaidGymInvoices: await count(`SELECT COUNT(*) AS n FROM "Invoice" WHERE "gymId" = :id AND status NOT IN ('paid', 'void', 'voided', 'cancelled')`),
        payoutsNotPaid: await count(`SELECT COUNT(*) AS n FROM "GymPayout" WHERE "gymId" = :id AND status NOT IN ('paid', 'void', 'voided', 'cancelled')`),
        settlementStatementsOpen: await count(`SELECT COUNT(*) AS n FROM "GymSettlement" WHERE "gymId" = :id AND mode = 'live' AND status NOT IN ('paid', 'voided')`),
        visitsNotYetSettled: await count(`SELECT COUNT(*) AS n FROM "Checkin" c WHERE c."gymId" = :id AND c.status = 'valid' AND c."subscriptionType" = 'platform_pass'
          AND NOT EXISTS (SELECT 1 FROM "SettlementVisit" v WHERE v."checkinId" = c.id AND v.mode = 'live')`),
        refundsOpen: await count(`SELECT COUNT(*) AS n FROM "Refund" r WHERE r.status IN ('requested', 'approved') AND (
          r."subscriptionId" IN (SELECT id FROM "Subscription" WHERE "homeGymId" = :id) OR r."bookingId" IN (SELECT id FROM "TrainerBooking" WHERE "gymId" = :id)
          OR r."paymentRequestId" IN (SELECT p.id ${payments}))`),
        trainerSessionsAhead: await count(`SELECT COUNT(*) AS n FROM "TrainerBooking" WHERE "gymId" = :id AND status IN ('pending', 'payment_pending', 'scheduled', 'confirmed') AND date >= to_char(now() AT TIME ZONE 'Africa/Dar_es_Salaam', 'YYYY-MM-DD')`),
        customPassesRunning: await count(`SELECT COUNT(*) AS n FROM "GymPassPurchase" WHERE "gymId" = :id AND (status = 'pending_payment' OR (status = 'active' AND ("expiresAt" IS NULL OR "expiresAt" > now())))`),
        shopOrdersToCollect: await count(`SELECT COUNT(*) AS n FROM "ShopOrder" WHERE "pickupGymId" = :id AND status NOT IN ('delivered', 'completed', 'cancelled', 'refunded', 'collected')`),
        sponsorVisitsNotReversed: await count(`SELECT COUNT(*) AS n FROM "B2BBenefitConsumption" WHERE "providerType" = 'gym' AND "providerId" = :id AND status NOT IN ('rejected', 'reversed')`),
      };
      const unread = Object.entries(duties).filter(([, v]) => typeof v !== 'number').map(([k]) => k);
      const open = Object.entries(duties).filter(([k, v]) => k !== 'sponsorVisitsNotReversed' && typeof v === 'number' && v > 0).map(([k]) => k);
      out.outstandingObligations = { exist: open.length ? 'yes' : unread.length ? 'unknown' : 'no', because: open, notReadable: unread, counts: duties };

      out.corporateAndInsurance = await part(async () => {
        const named = await rows(`SELECT o."organizationType" AS k, COUNT(DISTINCT o.id) AS n FROM "B2BBenefit" f JOIN "B2BWellnessProgram" p ON p.id = f."programId" JOIN "B2BOrganization" o ON o.id = p."organizationId"
          WHERE f."providerRules"->'gymIds' @> to_jsonb(CAST(:id AS text)) AND f.status <> 'inactive' AND p.status IN ('draft', 'pending', 'active', 'paused') GROUP BY 1`, b);
        // The same rule as providerMatches (src/shared/b2b-programs.mjs), for the benefits that pay for gym visits.
        const wide = await one(`SELECT COUNT(DISTINCT p."organizationId") AS n FROM "B2BBenefit" f JOIN "B2BWellnessProgram" p ON p.id = f."programId"
          WHERE f.status = 'active' AND p.status = 'active' AND f."benefitType" = ANY(:types)
            AND (COALESCE(f."providerRules"->>'scope', 'all') <> 'selected' OR f."providerRules"->'gymTiers' @> to_jsonb(CAST(:tier AS text)))`, { tier: gym.tier ?? '', types: GYM_BENEFITS });
        const used = await rows(`SELECT o."organizationType" AS k, COUNT(*) AS n FROM "B2BBenefitConsumption" c JOIN "B2BOrganization" o ON o.id = c."organizationId" WHERE c."providerType" = 'gym' AND c."providerId" = :id GROUP BY 1`, b);
        const legacy = await one(`SELECT COUNT(*) AS n FROM "Checkin" c JOIN "User" u ON u.id = c."memberId" WHERE c."gymId" = :id AND u."corporateId" IS NOT NULL`, b);
        return { organisationsNamingThisGym: byStatus(named), organisationsCoveringItByTierOrAllGyms: num(wide.n), sponsoredVisitsByOrganisationType: byStatus(used), visitsByCompanyEmployees: num(legacy.n) };
      });
      out.staff = await part(async () => {
        const s = await one(`SELECT
            (SELECT COUNT(*) FROM "User" u WHERE u."userType" = 'gym_staff' AND (u."gymId" = :id OR :id = ANY(COALESCE(u."gymIds", ARRAY[]::text[])))) AS staff,
            (SELECT COUNT(*) FROM "OrgMembership" m WHERE m."gymId" = :id AND m.role = 'staff' AND m.status = 'active') AS staff_memberships,
            (SELECT COUNT(*) FROM "TrainerProfileGym" t WHERE t."gymId" = :id) AS trainers,
            (SELECT COUNT(*) FROM "TrainerProfile" t WHERE :id = ANY(COALESCE(t."pendingGymIds", ARRAY[]::text[]))) AS trainer_requests`, b);
        return { staffAccounts: num(s.staff), activeStaffMemberships: num(s.staff_memberships), linkedTrainers: num(s.trainers), trainerRequestsWaiting: num(s.trainer_requests) };
      });
      out.previousOwnership = await part(async () => {
        const m = await one(`SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE status = 'active') AS active, MIN("startedAt") AS first, MAX("endedAt") AS ended FROM "OrgMembership" WHERE "gymId" = :id AND role = 'owner'`, b);
        const inv = await one(`SELECT COUNT(DISTINCT "ownerId") AS n, COUNT(DISTINCT i."ownerId") FILTER (WHERE u.id IS NOT NULL) AS still FROM "Invoice" i LEFT JOIN "User" u ON u.id = i."ownerId" WHERE i."gymId" = :id AND i."ownerId" IS NOT NULL`, b);
        const audit = byStatus(await rows(`SELECT action AS k, COUNT(*) AS n FROM "AuditLog" WHERE action ~* 'owner|operator' AND (before->'gymIds' @> to_jsonb(CAST(:id AS text)) OR after->'gymIds' @> to_jsonb(CAST(:id AS text)) OR before->>'gymId' = :id OR after->>'gymId' = :id) GROUP BY 1`, b));
        const current = await one(`SELECT COUNT(*) AS n FROM "User" u WHERE u."userType" = 'gym_operator' AND (u."gymId" = :id OR :id = ANY(COALESCE(u."gymIds", ARRAY[]::text[])))`, b);
        const any = num(m.n) + num(inv.n) + Object.keys(audit).length > 0;
        return { ownerLinkedNow: num(current.n) > 0, evidenceOfAnEarlierOwner: any ? 'yes' : 'none found', ownerMembershipsRecorded: num(m.n), stillMarkedActive: num(m.active), firstStartedOn: day(m.first), lastEndedOn: day(m.ended),
          earlierOwnersOnInvoices: num(inv.n), ofThoseAccountsStillPresent: num(inv.still), auditEntriesAboutOwners: audit };
      });
      out.payoutOwner = await part(async () => {
        const acct = gym.payoutOwnerId ? await one('SELECT COUNT(*) AS n FROM "User" WHERE id = :o', { o: gym.payoutOwnerId }) : { n: 0 };
        const bill = await one('SELECT COUNT(*) AS n FROM "PartnerGymBillingOwner" WHERE "gymId" = :id AND ("endsAt" IS NULL OR "endsAt" > now())', b);
        return { set: Boolean(gym.payoutOwnerId), accountStillPresent: num(acct.n) > 0, billingOwnerSet: num(bill.n) > 0, payoutDetailsStoredOnGym: Boolean(gym.paymentBank || gym.paymentNumber) };
      });
      const deps = {};
      for (const { t, c } of gymColumns) {
        if (t === 'Gym') continue;
        const n = await part(async () => num((await one('SELECT COUNT(*) AS n FROM ?? WHERE ?? = ?'.replace('??', `"${t}"`).replace('??', `"${c}"`).replace('?', ':id'), b)).n));
        if (n !== 0) deps[t] = n;
      }
      out.otherDependencies = deps;

      out.testRecord = await part(async () => {
        const people = await one(`WITH m AS (SELECT DISTINCT "memberId" AS id FROM "Subscription" WHERE "homeGymId" = :id UNION SELECT DISTINCT "memberId" FROM "Checkin" WHERE "gymId" = :id)
          SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE lower(COALESCE(u."displayName", '') || ' ' || COALESCE(u.email, '')) ~ :w) AS test FROM m JOIN "User" u ON u.id = m.id`, { ...b, w: TEST_WORDS });
        const twins = await one('SELECT COUNT(*) AS n FROM "Gym" WHERE id <> :id AND lower(btrim(name)) = (SELECT lower(btrim(name)) FROM "Gym" WHERE id = :id)', b);
        const strong = []; const weak = []; const against = [];
        if (new RegExp(TEST_WORDS).test(`${gym.name} ${gym.location ?? ''}`.toLowerCase())) strong.push('the name or location contains a test word');
        if (/^gym_dev_/.test(id)) strong.push('the id is the developer demo gym');
        if (num(people.test) > 0) (num(people.test) === num(people.n) ? strong : weak).push(`${num(people.test)} of its ${num(people.n)} member accounts look like test accounts`);
        if (num(twins.n) > 0) weak.push(`${num(twins.n)} other gym(s) have the same name`);
        if (typeof out.creationSource === 'object' && out.creationSource.otherGymsCreatedWithinTwoMinutes > 0) weak.push('created within two minutes of other gyms');
        if (!gym.images?.length) weak.push('no photos');
        if (!gym.coordinates) weak.push('no map position');
        if (!num(gym.ratePerDay) && !num(gym.ratePerWeek) && !num(gym.ratePerMonth)) weak.push('no prices set');
        if (out.payments?.completed > 0) against.push('has completed payments');
        if (out.checkins?.differentMembers > 2) against.push('visited by more than two members');
        if (out.previousOwnership?.evidenceOfAnEarlierOwner === 'yes') against.push('had an owner before');
        return { appears: strong.length ? 'likely a test record' : weak.length >= 3 && !against.length ? 'possibly a test record' : 'not clear from the data', strongSigns: strong, weakSigns: weak, signsAgainst: against };
      });
      return out;
    }

    const report = { database: dbName, generatedAt: new Date().toISOString(), gyms: [] };
    for (const id of ids) report.gyms.push(await review(id));
    report.note = 'Read-only, rolled back. Counts, dates and yes/no only: no personal details and no amounts. Nothing was changed; each gym needs a decision by a person.';
    if (args.has('--json')) { console.log(JSON.stringify(report, null, 2)); return; }
    console.log(`Gyms without an owner — database "${dbName}" — ${report.gyms.length} gyms`);
    const label = k => k.replace(/([A-Z])/g, ' $1').toLowerCase();
    const show = v => (v === null || v === undefined || v === '' ? '-' : v === true ? 'yes' : v === false ? 'no' : Array.isArray(v) ? (v.length ? v.join('; ') : 'none')
      : typeof v === 'object' ? (Object.keys(v).length ? Object.entries(v).map(([k, x]) => `${label(k)} ${show(x)}`).join(', ') : 'none') : String(v));
    for (const g of report.gyms) {
      console.log(`\n━━ ${g.gymId}${g.found ? `  ${g.businessName}` : '  NOT FOUND'}`);
      for (const [k, v] of Object.entries(g)) {
        if (['gymId', 'found', 'businessName'].includes(k)) continue;
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          console.log(`  ${label(k)}`);
          for (const [k2, v2] of Object.entries(v)) console.log(`    ${label(k2)}: ${show(v2)}`);
        } else console.log(`  ${label(k)}: ${show(v)}`);
      }
    }
    console.log(`\n${report.note}`);
  } finally {
    await trx.rollback().catch(() => {});
  }
}

try { await main(); } catch (err) {
  // The message is not printed: it could hold data or the database address.
  console.error(`Could not finish (${err?.code || err?.name || 'error'}). Nothing was changed.`);
  process.exitCode = 1;
} finally { await knex.destroy(); }
