#!/usr/bin/env node
// Partner monetisation P6.1 §3 — READ-ONLY impact assessment for explicit gym billing ownership.
//
// From P6.1 on, a gym owner may buy plans or add-ons only when FitFlex has explicitly designated them as the gym's billing
// owner (PartnerGymBillingOwner, two-person request `billing_owner_set`). The payout owner and the oldest owner are no
// longer authority. This script counts who that would affect on a database, so the owner can decide what to designate
// before any production enablement. It changes nothing and decides nothing.
//
//   node scripts/partner-billing-ownership-impact.mjs           # readable report
//   node scripts/partner-billing-ownership-impact.mjs --json    # machine-readable
//
// Safety:
//   - One READ ONLY transaction, rolled back: the database itself refuses any write.
//   - Refuses a database that does not look like a CI/test one without --i-have-approval. Running it on production needs
//     the owner's separate approval; it was NOT run on production in P6.1.
//   - Prints counts and gym ids only. Never a person's name, phone, email, account id, payout detail or amount.
//   - Gym owners are read the same way the plan service reads them (gymId / gymIds on gym_operator users, open accounts).
//     OrgMembership owners (ORG_AUTHZ enforce) are counted separately when that table exists.
import 'dotenv/config';
import knexFactory from 'knex';

const args = new Set(process.argv.slice(2));
const url = process.env.FITFLEX_USE_CI_DB === '1' ? process.env.DATABASE_URL_CI : process.env.DATABASE_URL;
if (!url) { console.error('No database URL (DATABASE_URL, or DATABASE_URL_CI with FITFLEX_USE_CI_DB=1).'); process.exit(2); }
const dbName = (() => { try { return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')); } catch { return ''; } })();
const looksLikeTest = /(^|_)(ci|test|local|dev|uat|e2e)(_|$)/i.test(dbName);
if (!looksLikeTest && !args.has('--i-have-approval')) {
  console.error(`Refusing to run against "${dbName}": it does not look like a CI or test database.`);
  console.error("This script is read-only, but production needs the owner's separate approval. With it, add --i-have-approval.");
  process.exit(3);
}

const knex = knexFactory({ client: 'pg', connection: url, pool: { min: 0, max: 1 } });
const LIVE = ['trialing', 'active', 'past_due', 'payment_pending'];
const OPEN = u => (u.accountStatus ?? 'active') === 'active';
const gymsOf = u => [...new Set([...(Array.isArray(u.gymIds) ? u.gymIds : []), ...(u.gymId ? [u.gymId] : [])])];

async function assess(trx) {
  const has = async t => (await trx.raw('SELECT to_regclass(?) AS t', [`"${t}"`])).rows[0].t != null;
  const operators = (await trx('User').where({ userType: 'gym_operator' }).select('id', 'gymId', 'gymIds', 'accountStatus')).filter(OPEN);
  const ownersByGym = new Map();
  for (const u of operators) for (const g of gymsOf(u)) ownersByGym.set(g, [...(ownersByGym.get(g) ?? []), u.id]);
  const gyms = await trx('Gym').select('id', 'payoutOwnerId');
  const now = new Date();
  const designations = (await has('PartnerGymBillingOwner'))
    ? await trx('PartnerGymBillingOwner').where('startsAt', '<=', now).where(b => b.whereNull('endsAt').orWhere('endsAt', '>', now))
    : [];
  const designatedOf = new Map(designations.map(d => [d.gymId, d.ownerUserId]));
  const out = {
    database: dbName, at: now.toISOString(),
    gyms: { total: gyms.length, withOwnerAccount: 0, withoutOwnerAccount: 0, multiOwner: 0 },
    designation: { designated: 0, designatedToNonOwner: 0, notDesignated: 0, notDesignatedMultiOwner: 0, payoutOwnerDiffersFromDesignated: 0 },
    ownerAccounts: { total: 0, authorisedAfterP61: 0, loseSelfServicePurchase: 0 },
    commitmentsOfOwnersWithoutAuthority: { liveSubscriptions: 0, openInvoices: 0, positiveCredit: 0, activeAddOns: 0, pendingRequests: 0 },
    gymIdsNeedingDecision: [],
    orgMembershipOwners: null,
    note: 'Existing subscriptions, invoices, credits, add-ons and history stay with the account that holds them. Nothing moves. Operational access is unchanged.',
  };
  const authorised = new Set();
  for (const g of gyms) {
    const owners = ownersByGym.get(g.id) ?? [];
    if (!owners.length) { out.gyms.withoutOwnerAccount += 1; continue; }
    out.gyms.withOwnerAccount += 1;
    if (owners.length > 1) out.gyms.multiOwner += 1;
    const d = designatedOf.get(g.id);
    if (d && owners.includes(d)) {
      out.designation.designated += 1;
      authorised.add(d);
      if (g.payoutOwnerId && g.payoutOwnerId !== d) out.designation.payoutOwnerDiffersFromDesignated += 1;
    } else {
      if (d) out.designation.designatedToNonOwner += 1;
      out.designation.notDesignated += 1;
      if (owners.length > 1) out.designation.notDesignatedMultiOwner += 1;
      out.gymIdsNeedingDecision.push(g.id);
    }
  }
  const ownerIds = [...new Set(operators.filter(u => gymsOf(u).length).map(u => u.id))];
  out.ownerAccounts.total = ownerIds.length;
  out.ownerAccounts.authorisedAfterP61 = ownerIds.filter(id => authorised.has(id)).length;
  out.ownerAccounts.loseSelfServicePurchase = ownerIds.length - out.ownerAccounts.authorisedAfterP61;
  const without = ownerIds.filter(id => !authorised.has(id));
  if (without.length && await has('PartnerBillingAccount')) {
    const accounts = await trx('PartnerBillingAccount').where({ subjectType: 'gym_owner' }).whereIn('subjectId', without).pluck('id');
    if (accounts.length) {
      const c = async (q) => Number((await q.count({ c: '*' }).first()).c);
      out.commitmentsOfOwnersWithoutAuthority.liveSubscriptions = await c(trx('PartnerSubscription').whereIn('billingAccountId', accounts).whereIn('status', LIVE));
      if (await has('PartnerInvoice')) out.commitmentsOfOwnersWithoutAuthority.openInvoices = await c(trx('PartnerInvoice').whereIn('billingAccountId', accounts).whereIn('status', ['issued', 'partially_paid']));
      if (await has('PartnerCreditEntry')) {
        const rows = await trx('PartnerCreditEntry').whereIn('billingAccountId', accounts).groupBy('billingAccountId').select('billingAccountId').sum({ s: 'amountTzs' });
        out.commitmentsOfOwnersWithoutAuthority.positiveCredit = rows.filter(r => Number(r.s) > 0).length;
      }
      if (await has('PartnerAddOnInstance')) out.commitmentsOfOwnersWithoutAuthority.activeAddOns = await c(trx('PartnerAddOnInstance').whereIn('billingAccountId', accounts).whereIn('status', ['active', 'payment_pending', 'grace']));
      if (await has('PartnerFinancialRequest')) out.commitmentsOfOwnersWithoutAuthority.pendingRequests = await c(trx('PartnerFinancialRequest').whereIn('billingAccountId', accounts).where({ status: 'pending' }));
    }
  }
  if (await has('OrgMembership')) {
    out.orgMembershipOwners = Number((await trx('OrgMembership').where({ orgType: 'gym', role: 'owner', status: 'active' }).count({ c: '*' }).first()).c);
  }
  out.gymIdsNeedingDecision.sort();
  return out;
}

let report;
try {
  await knex.transaction(async (trx) => {
    await trx.raw('SET TRANSACTION READ ONLY');
    report = await assess(trx);
    await trx.rollback();
  }).catch(e => { if (e?.message !== 'Transaction rejected with non-error: undefined' && e != null) throw e; });
} finally {
  await knex.destroy();
}
if (args.has('--json')) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }
const r = report;
console.log(`Partner billing ownership — impact assessment (READ ONLY) on ${r.database} at ${r.at}`);
console.log(`Gyms: ${r.gyms.total} (with an owner account ${r.gyms.withOwnerAccount}, without ${r.gyms.withoutOwnerAccount}, more than one owner ${r.gyms.multiOwner})`);
console.log(`Designated billing owner: ${r.designation.designated}; not designated: ${r.designation.notDesignated} (of which multi-owner ${r.designation.notDesignatedMultiOwner}); designation to a non-owner: ${r.designation.designatedToNonOwner}; payout owner differs: ${r.designation.payoutOwnerDiffersFromDesignated}`);
console.log(`Gym owner accounts: ${r.ownerAccounts.total}; may buy after P6.1: ${r.ownerAccounts.authorisedAfterP61}; would need a designation to buy: ${r.ownerAccounts.loseSelfServicePurchase}`);
const k = r.commitmentsOfOwnersWithoutAuthority;
console.log(`Held by owners without authority (kept as they are): live subscriptions ${k.liveSubscriptions}, open invoices ${k.openInvoices}, accounts with credit ${k.positiveCredit}, add-ons ${k.activeAddOns}, pending requests ${k.pendingRequests}`);
if (r.orgMembershipOwners != null) console.log(`OrgMembership gym owners (counted separately): ${r.orgMembershipOwners}`);
console.log(`Gyms needing a billing-owner decision: ${r.gymIdsNeedingDecision.length}${r.gymIdsNeedingDecision.length ? ` — ${r.gymIdsNeedingDecision.slice(0, 50).join(', ')}${r.gymIdsNeedingDecision.length > 50 ? ' …' : ''}` : ''}`);
console.log(r.note);
