// Partner monetisation · P5b finance-only billing-account lookup (BL-50; P5A-Q3; owner decision P5B-D4).
//
// Holders of `partner_billing_lookup` (and nobody else, apart from super-admins) can find a billing account and see
// ONLY: account id, business name, partner type, account status, currency, tax jurisdiction and the billing contact
// email. No phone, address, KYC, member, payment or usage detail. The email is personal data: it is never written to an
// audit payload or an export; the audit row records only who looked up which account. Switch: PARTNER_BILLING_LOOKUP (off).
import { createHash } from 'node:crypto';
import { partnerBillingLookupOn } from '../shared/feature-flags.mjs';
import { PARTNER_TYPE_OF_SUBJECT_TYPE } from '../shared/partner-plans.mjs';

export const LOOKUP_FIELDS = Object.freeze(['billingAccountId', 'businessName', 'partnerType', 'status', 'currency', 'taxJurisdiction', 'billingEmail']);

export function createPartnerLookupService({ db, billing, lookupOn = partnerBillingLookupOn }) {
  const { audit, fail } = billing.internals;
  const off = () => ({ error: 'feature_disabled', status: 404 });
  const shape = (a, u) => ({ billingAccountId: a.id, businessName: u?.displayName ?? null, partnerType: PARTNER_TYPE_OF_SUBJECT_TYPE[a.subjectType] ?? null, status: a.status, currency: 'TZS', taxJurisdiction: a.taxJurisdiction ?? null, billingEmail: u?.email ?? null });
  const base = () => db('PartnerBillingAccount as a').leftJoin('User as u', 'u.id', 'a.subjectId')
    .select('a.id', 'a.subjectType', 'a.status', 'a.taxJurisdiction', 'u.displayName', 'u.email');
  const row = r => shape({ id: r.id, subjectType: r.subjectType, status: r.status, taxJurisdiction: r.taxJurisdiction }, { displayName: r.displayName, email: r.email });

  /** Search by business name or account id (at least 3 characters). At most 20 results. */
  async function search({ q, actor }) {
    if (!lookupOn()) return off();
    const term = String(q ?? '').trim();
    if (term.length < 3 || term.length > 80) return fail('invalid_field', 400, { field: 'q', min: 3, max: 80 });
    const like = `%${term.replace(/[\\%_]/g, c => `\\${c}`)}%`;
    const rows = await base().where(b => b.where('a.id', term).orWhereILike('u.displayName', like)).orderBy('u.displayName').limit(20);
    // P5b.1 (review R-08): which accounts were shown, and a hash of the term (not the term itself).
    await audit(db, { actor, action: 'partner_billing_lookup_search', target: 'billing_accounts',
      after: { results: rows.length, accountIds: rows.map(r => r.id), termSha256: createHash('sha256').update(term.toLowerCase()).digest('hex') } });
    return { status: 200, fields: LOOKUP_FIELDS, rows: rows.map(row) };
  }
  async function byId({ id, actor }) {
    if (!lookupOn()) return off();
    const r = await base().where('a.id', String(id || '')).first();
    if (!r) return fail('not_found', 404);
    await audit(db, { actor, action: 'partner_billing_lookup_view', target: r.id });
    return { status: 200, fields: LOOKUP_FIELDS, account: row(r) };
  }
  return { search, byId };
}
