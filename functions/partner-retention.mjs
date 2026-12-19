// Partner monetisation · P5b retention (BL-52) and finance-only billing-account lookup (BL-50).
//
// Retention routes answer 404 feature_disabled unless PARTNER_USAGE_RETENTION is on; NOTHING here deletes or moves a
// record. Policies, legal holds and archival manifests are two-person requests on the P4 request engine
// (POST /admin/partner-billing/requests, kinds retention_policy_set, legal_hold_place, legal_hold_release,
// retention_archive_approve).
// The lookup answers 404 unless PARTNER_BILLING_LOOKUP is on and needs `partner_billing_lookup` (super-admins hold every scope).
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { partnerRetentionService as retention, partnerLookupService as lookup } from '../src/bootstrap/services.mjs';
import { partnerRetentionOn, partnerBillingLookupOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
const gate = on => (_req, res, next) => (on() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const read = method => routeGuard(method, [gate(partnerRetentionOn), requireAuth('admin'), requireAcl('partner_finance_view', 'partner_billing', 'partner_finance_adjust', 'partner_finance_approve', 'audit')]);
const finder = method => routeGuard(method, [gate(partnerBillingLookupOn), requireAuth('admin'), requireAcl('partner_billing_lookup')]);

async function answer(res, work) {
  try {
    const out = await work();
    const { status, error, ...rest } = out || {};
    if (error) return res.status(status || 400).json({ error, ...rest });
    return res.status(status || 200).json(rest);
  } catch (err) {
    if (err?.out?.error) { const { error, status, ...rest } = err.out; return res.status(status || 409).json({ error, ...rest }); }
    console.error('[partner-retention] failed:', err?.name || 'error');
    return res.status(503).json({ error: 'partner_retention_unavailable' });
  }
}
const route = (path, description, guard, work) => ({ created, method: 'get', path, description, onGuard: guard('get'), onRequest: (req, res) => answer(res, () => work(req)) });

export const partnerRetentionOverview = route('/admin/partner-retention', 'PARTNER_USAGE_RETENTION. Record categories with their current and past retention policies, legal holds and approved archival manifests. TEST.', read, () => retention.overview());
export const partnerRetentionPreview = route('/admin/partner-retention/preview', 'PARTNER_USAGE_RETENTION. Query { basis: retain | archive }: read-only preview per category of rows older than the cut-off, under a legal hold, and eligible. Deletes nothing; financial categories are preserved.', read, req => retention.preview({ basis: req.query?.basis || 'retain' }));
export const partnerBillingLookupSearch = route('/admin/partner-billing-lookup', 'PARTNER_BILLING_LOOKUP. Scope partner_billing_lookup. Query { q (3–80 characters: business name or account id) }: at most 20 accounts with id, business name, partner type, status, currency, tax jurisdiction and billing email only.', finder, req => lookup.search({ q: req.query?.q, actor: req.user.sub }));
export const partnerBillingLookupById = route('/admin/partner-billing-lookup/:id', 'PARTNER_BILLING_LOOKUP. Scope partner_billing_lookup. One account, the same fields. 404 not_found.', finder, req => lookup.byId({ id: req.params.id, actor: req.user.sub }));
