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

/**
 * Owner 2026-12-16 (§7, R-08): per-administrator limits on the finance lookup only. Initial TEST settings, subject to
 * workload validation; configurable by PARTNER_LOOKUP_PER_MINUTE / PARTNER_LOOKUP_PER_HOUR (whole numbers ≥ 1).
 * Results per request: at most 25 by the owner's rule; this lookup returns at most 20. There is no bulk export here:
 * any future bulk export needs its own permission.
 */
export const LOOKUP_LIMIT_DEFAULTS = Object.freeze({ perMinute: 20, perHour: 200, maxResults: 20 });
const LOOKUP_ACTIONS = ['partner_billing_lookup_search', 'partner_billing_lookup_view'];
const envInt = (v, d) => { const n = Number(v); return Number.isInteger(n) && n >= 1 ? n : d; };
export const lookupLimitsFromEnv = (env = process.env) => ({
  perMinute: envInt(env.PARTNER_LOOKUP_PER_MINUTE, LOOKUP_LIMIT_DEFAULTS.perMinute),
  perHour: envInt(env.PARTNER_LOOKUP_PER_HOUR, LOOKUP_LIMIT_DEFAULTS.perHour),
});

export function createPartnerLookupService({ db, billing, lookupOn = partnerBillingLookupOn, limits = () => lookupLimitsFromEnv(), now = () => new Date() }) {
  const { audit, fail } = billing.internals;
  /**
   * Counts this person's lookups in the last minute and hour (audit rows, index actor+at) under a per-person lock, so
   * parallel requests cannot pass together. Over a limit: 429 and an audit row (that row does not count as a lookup).
   */
  async function limited(actor, fn) {
    return db.transaction(async (trx) => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`partner-lookup-rate:${actor}`]);
      const t = now(); const lim = typeof limits === 'function' ? limits() : limits;
      const counts = await trx('AuditLog').where({ actor: String(actor) }).whereIn('action', LOOKUP_ACTIONS)
        .where('at', '>', new Date(+t - 3600_000))
        .select(trx.raw('count(*) FILTER (WHERE at > ?) AS minute', [new Date(+t - 60_000)]), trx.raw('count(*) AS hour')).first();
      const over = Number(counts.minute) >= lim.perMinute ? { window: 'minute', limit: lim.perMinute, retryAfterSeconds: 60 }
        : Number(counts.hour) >= lim.perHour ? { window: 'hour', limit: lim.perHour, retryAfterSeconds: 3600 } : null;
      if (over) {
        await audit(trx, { actor, action: 'partner_billing_lookup_rate_limited', target: 'billing_accounts', after: { window: over.window, limit: over.limit } });
        return { error: 'rate_limited', status: 429, ...over };
      }
      return fn(trx);
    });
  }
  const off = () => ({ error: 'feature_disabled', status: 404 });
  const shape = (a, u) => ({ billingAccountId: a.id, businessName: u?.displayName ?? null, partnerType: PARTNER_TYPE_OF_SUBJECT_TYPE[a.subjectType] ?? null, status: a.status, currency: 'TZS', taxJurisdiction: a.taxJurisdiction ?? null, billingEmail: u?.email ?? null });
  const base = (q = db) => q('PartnerBillingAccount as a').leftJoin('User as u', 'u.id', 'a.subjectId')
    .select('a.id', 'a.subjectType', 'a.status', 'a.taxJurisdiction', 'u.displayName', 'u.email');
  const row = r => shape({ id: r.id, subjectType: r.subjectType, status: r.status, taxJurisdiction: r.taxJurisdiction }, { displayName: r.displayName, email: r.email });

  /** Search by business name or account id (at least 3 characters). At most 20 results. */
  async function search({ q, actor }) {
    if (!lookupOn()) return off();
    const term = String(q ?? '').trim();
    if (term.length < 3 || term.length > 80) return fail('invalid_field', 400, { field: 'q', min: 3, max: 80 });
    const like = `%${term.replace(/[\\%_]/g, c => `\\${c}`)}%`;
    return limited(actor, async (trx) => {
      const rows = await base(trx).where(b => b.where('a.id', term).orWhereILike('u.displayName', like)).orderBy('u.displayName').limit(LOOKUP_LIMIT_DEFAULTS.maxResults);
      // P5b.1 (review R-08): which accounts were shown, and a hash of the term (not the term itself).
      await audit(trx, { actor, action: 'partner_billing_lookup_search', target: 'billing_accounts',
        after: { results: rows.length, accountIds: rows.map(r => r.id), termSha256: createHash('sha256').update(term.toLowerCase()).digest('hex') } });
      return { status: 200, fields: LOOKUP_FIELDS, rows: rows.map(row) };
    });
  }
  async function byId({ id, actor }) {
    if (!lookupOn()) return off();
    return limited(actor, async (trx) => {
      const r = await base(trx).where('a.id', String(id || '')).first();
      if (!r) return fail('not_found', 404);
      await audit(trx, { actor, action: 'partner_billing_lookup_view', target: r.id });
      return { status: 200, fields: LOOKUP_FIELDS, account: row(r) };
    });
  }
  return { search, byId };
}
