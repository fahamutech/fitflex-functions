#!/usr/bin/env node
// Gym directory Phase 1 (Q-09) — READ-ONLY assessment of the existing gym records, before any gym is reclassified.
// docs/gym-directory/11-existing-gym-data-assessment.md explains every category and what to decide about it.
//
//   FITFLEX_USE_CI_DB=1 node scripts/gym-directory-assessment.mjs            # aggregated counts only (default)
//   FITFLEX_USE_CI_DB=1 node scripts/gym-directory-assessment.mjs --ids      # plus the gym ids of records to review
//   node scripts/gym-directory-assessment.mjs --json                         # machine-readable
//
// Safety:
//   - Every query runs in a READ ONLY transaction that is rolled back: the script cannot write, by construction.
//   - It refuses a database whose name does not look like a CI / local test database unless --i-have-approval is
//     given. DO NOT run it against production without the owner's explicit approval in chat (Phase 1 instruction).
//   - Output is counts by category. No names, phone numbers, emails, amounts or payment details are read or printed.
//     --ids adds gym ids only (business record ids, no personal data), for the records that need a human decision.
//
// Works before and after the Phase 1B migrations (it reports the new state columns when they exist).
import 'dotenv/config';
import knexFactory from 'knex';

const args = new Set(process.argv.slice(2));
const wantIds = args.has('--ids');
const asJson = args.has('--json');
const url = process.env.FITFLEX_USE_CI_DB === '1' ? process.env.DATABASE_URL_CI : process.env.DATABASE_URL;
if (!url) {
  console.error('No database URL (DATABASE_URL, or DATABASE_URL_CI with FITFLEX_USE_CI_DB=1).');
  process.exit(2);
}
const dbName = (() => { try { return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')); } catch { return ''; } })();
const looksLikeTest = /(^|_)(ci|test|local|dev|uat)(_|$)|_ci_/i.test(dbName);
if (!looksLikeTest && !args.has('--i-have-approval')) {
  console.error(`Refusing to run against "${dbName}": it does not look like a CI or test database.`);
  console.error('This script is read-only, but the Phase 1 instruction is not to run it against production without the');
  console.error("owner's explicit approval. With that approval, re-run with --i-have-approval.");
  process.exit(3);
}

const knex = knexFactory({ client: 'pg', connection: url, pool: { min: 0, max: 1 } });
const ENFORCEMENT_START = '2026-09-28T06:00:00.000Z'; // src/services/partner-gate.mjs (KYC exemption cut-off)

async function main() {
  const trx = await knex.transaction();
  try {
    await trx.raw('SET TRANSACTION READ ONLY');
    const has = async (table, column) => Boolean((await trx.raw(
      'SELECT 1 FROM information_schema.columns WHERE table_name = ? AND (?::text IS NULL OR column_name = ?::text) LIMIT 1', [table, column ?? null, column ?? null],
    )).rows.length);
    const phase1b = await has('Gym', 'commercialStatus');
    const q = async (sql, b = []) => (await trx.raw(sql, b)).rows;
    const count = async (sql, b = []) => Number((await q(sql, b))[0]?.n ?? 0);

    // Owners per gym, from the owner accounts (User.gymId / User.gymIds).
    const ownerLink = `(SELECT DISTINCT g.id AS gym_id, u.id AS user_id, u."accountStatus" AS account_status, u."createdAt" AS created_at
      FROM "Gym" g JOIN "User" u ON u."userType" = 'gym_operator' AND (u."gymId" = g.id OR g.id = ANY(COALESCE(u."gymIds", ARRAY[]::text[]))))`;
    const kycTable = await has('PartnerKycCase');
    const kycOf = kycTable
      ? `(SELECT "userId", MAX(CASE status WHEN 'approved' THEN 3 WHEN 'suspended' THEN 2 WHEN 'submitted' THEN 1 WHEN 'in_review' THEN 1 ELSE 0 END) AS rank,
           BOOL_OR(status = 'rejected') AS rejected FROM "PartnerKycCase" WHERE "partnerType" = 'gym_owner' GROUP BY "userId")`
      : `(SELECT NULL::text AS "userId", 0 AS rank, false AS rejected WHERE false)`;

    const perGym = `
      SELECT g.id, g.status, COALESCE(g."homepageVisible", true) AS visible,
        (SELECT COUNT(*) FROM ${ownerLink} o WHERE o.gym_id = g.id) AS owners,
        (SELECT COUNT(*) FROM ${ownerLink} o WHERE o.gym_id = g.id AND COALESCE(o.account_status, 'active') <> 'suspended') AS active_owners,
        (SELECT BOOL_OR(k.rank = 3) FROM ${ownerLink} o JOIN ${kycOf} k ON k."userId" = o.user_id WHERE o.gym_id = g.id) AS kyc_approved,
        (SELECT BOOL_OR(k.rank = 1) FROM ${ownerLink} o JOIN ${kycOf} k ON k."userId" = o.user_id WHERE o.gym_id = g.id) AS kyc_pending,
        (SELECT BOOL_OR(k.rejected) FROM ${ownerLink} o JOIN ${kycOf} k ON k."userId" = o.user_id WHERE o.gym_id = g.id) AS kyc_rejected,
        (SELECT BOOL_OR(o.created_at < ?::timestamptz) FROM ${ownerLink} o LEFT JOIN ${kycOf} k ON k."userId" = o.user_id
           WHERE o.gym_id = g.id AND COALESCE(k.rank, 0) < 3) AS kyc_exempt_owner,
        EXISTS (SELECT 1 FROM "Subscription" s WHERE s."homeGymId" = g.id AND s.status IN ('active', 'payment_pending', 'scheduled')) AS open_plans,
        EXISTS (SELECT 1 FROM "Checkin" c WHERE c."gymId" = g.id) AS visits,
        EXISTS (SELECT 1 FROM "Invoice" i WHERE i."gymId" = g.id) AS invoices,
        EXISTS (SELECT 1 FROM "GymPayout" p WHERE p."gymId" = g.id) AS payouts
        ${phase1b ? `, g."commercialStatus", g."ownershipStatus", g."listingVisibility", g."operatingStatus", g."listingOrigin", g."ownerReviewRequired"` : ''}
      FROM "Gym" g`;
    const rows = await q(perGym, [ENFORCEMENT_START]);

    const cat = new Map();
    const add = (key, id) => { if (!cat.has(key)) cat.set(key, []); cat.get(key).push(id); };
    const KNOWN = new Set(['active', 'inactive', 'suspended', 'pending_verification', 'listed']);
    for (const r of rows) {
      const owners = Number(r.owners);
      if (r.status === 'active' && owners > 0) add('active_with_owner', r.id);
      if (r.status === 'active' && owners === 0) add('active_without_owner [REVIEW]', r.id);
      if (r.status === 'active' && owners > 0 && Number(r.active_owners) === 0) add('active_all_owner_accounts_suspended [REVIEW]', r.id);
      if (r.status === 'active' && !r.visible) add('active_hidden_from_homepage', r.id);
      if (r.status === 'suspended') add('suspended', r.id);
      if (r.status === 'inactive') add('inactive', r.id);
      if (r.status === 'pending_verification') add('pending_verification', r.id);
      if (r.status === 'listed') add('directory_listing', r.id);
      if (!KNOWN.has(r.status)) add(`unknown_status:${String(r.status).slice(0, 40)} [REVIEW]`, r.id);
      if (r.kyc_pending && !r.kyc_approved) add('owner_kyc_pending', r.id);
      if (r.kyc_rejected && !r.kyc_approved) add('owner_kyc_rejected [REVIEW]', r.id);
      if (r.kyc_exempt_owner && !r.kyc_approved) add('owner_kyc_exempt_legacy (pre-2026-09-28, no approved case)', r.id);
      if (owners > 1) add('several_owner_accounts (check for conflicting ownership) [REVIEW]', r.id);
      if (r.open_plans && owners === 0) add('open_member_plans_but_no_owner [REVIEW]', r.id);
      if (r.visits || r.invoices || r.payouts) add('historical_financial_or_visit_records', r.id);
      if (r.status !== 'active' && r.open_plans) add('not_active_but_open_member_plans [REVIEW]', r.id);
      if (phase1b) {
        add(`state:${r.commercialStatus}/${r.ownershipStatus}/${r.listingVisibility}/${r.operatingStatus}`, r.id);
        if (r.ownerReviewRequired) add('flagged_owner_review_required [REVIEW]', r.id);
        if (r.commercialStatus === 'none' && (r.open_plans || r.visits || r.invoices || r.payouts)) add('directory_listing_with_partner_history [REVIEW]', r.id);
        if ((r.ownershipStatus === 'claimed') !== (owners > 0) && !['claim_pending', 'disputed'].includes(r.ownershipStatus)) add('ownership_status_drift [REVIEW]', r.id);
      }
    }
    // Owner accounts pointing at gyms that do not exist, and gymId outside gymIds (inconsistent links).
    const danglingOwners = await count(`SELECT COUNT(*) AS n FROM "User" u WHERE u."userType" = 'gym_operator' AND (
        (u."gymId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Gym" g WHERE g.id = u."gymId"))
        OR EXISTS (SELECT 1 FROM unnest(COALESCE(u."gymIds", ARRAY[]::text[])) x WHERE NOT EXISTS (SELECT 1 FROM "Gym" g WHERE g.id = x)))`);
    const splitLinks = await count(`SELECT COUNT(*) AS n FROM "User" u WHERE u."userType" = 'gym_operator' AND u."gymId" IS NOT NULL
        AND COALESCE(array_length(u."gymIds", 1), 0) > 0 AND NOT (u."gymId" = ANY(u."gymIds"))`);
    const ownersWithoutGym = await count(`SELECT COUNT(*) AS n FROM "User" u WHERE u."userType" = 'gym_operator' AND u."gymId" IS NULL
        AND COALESCE(array_length(u."gymIds", 1), 0) = 0`);

    const report = {
      database: dbName,
      phase1bColumns: phase1b,
      gyms: rows.length,
      categories: Object.fromEntries([...cat.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, ids]) => [k, wantIds && k.includes('[REVIEW]') ? { count: ids.length, gymIds: ids.sort() } : ids.length])),
      ownerAccounts: {
        'linked_to_missing_gym [REVIEW]': danglingOwners,
        'gymId_not_in_gymIds [REVIEW]': splitLinks,
        owner_accounts_without_gym: ownersWithoutGym,
      },
      note: 'Read-only, rolled back. Counts only; [REVIEW] marks records needing a human decision — nothing is reclassified by this script.',
    };
    if (asJson) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(`Gym directory assessment — database "${dbName}" — ${rows.length} gyms — Phase 1B columns: ${phase1b ? 'yes' : 'no'}`);
      for (const [k, v] of Object.entries(report.categories)) console.log(`  ${typeof v === 'number' ? String(v).padStart(5) : String(v.count).padStart(5)}  ${k}${typeof v === 'object' ? `  ${v.gymIds.join(' ')}` : ''}`);
      console.log('  Owner accounts:');
      for (const [k, v] of Object.entries(report.ownerAccounts)) console.log(`  ${String(v).padStart(5)}  ${k}`);
      console.log(`\n${report.note}`);
    }
  } finally {
    await trx.rollback().catch(() => {});
  }
}

try { await main(); } finally { await knex.destroy(); }
