// Partner monetisation · P5b retention (BL-52; owner instruction P5b 2 of 4 §2; decision P5B-D2).
//
// Retention periods by record category, legal holds, a read-only deletion preview and approved archival MANIFESTS.
// NOTHING IS DELETED OR MOVED: no retention period is approved and no automated deletion is authorised. Financial
// categories (usage events, provider cost records, disputes) are preserved: the database refuses a period for them.
// Every change is a two-person request on the P4 request engine (maker partner_finance_adjust, checker
// partner_finance_approve). Switch: PARTNER_USAGE_RETENTION (off).
import { createHash } from 'node:crypto';
import { partnerRetentionOn } from '../shared/feature-flags.mjs';

const DAY = 86_400_000;
export const HOLD_REASONS = Object.freeze(['litigation', 'regulator', 'audit', 'dispute', 'other']);

export function createPartnerRetentionService({ db, billing, retentionOn = partnerRetentionOn, now: clock = null, registerKinds = true }) {
  const now = () => (clock ? clock() : new Date());
  const { audit, run, refuse, fail, uid, iso, n, str } = billing.internals;
  const off = () => ({ error: 'feature_disabled', status: 404 });

  // Where each category lives. `account` is the column that ties a row to a billing account (legal holds by account);
  // `done` narrows to rows that are finished (an open outbox row or an open exception is never eligible).
  const SOURCES = {
    observation_records: [{ table: 'PartnerObservationRecord', date: 'observedAt', account: null }],
    usage_events: [{ table: 'PartnerUsageEvent', date: 'recordedAt', account: 'billingAccountId' }],
    outbox_records: [{ table: 'PartnerUsageOutbox', date: 'capturedAt', account: null, done: q => q.whereNotNull('doneAt') }],
    reconciliation_exceptions: [
      { table: 'PartnerUsageException', date: 'detectedAt', account: 'billingAccountId', done: q => q.whereNot({ status: 'open' }) },
      { table: 'PartnerCostReconciliationItem', date: 'createdAt', account: null, done: q => q.whereNot({ status: 'open' }) },
    ],
    provider_cost_records: [{ table: 'PartnerCostEvent', date: 'createdAt', account: 'billingAccountId' }],
    disputes: [{ table: 'PartnerUsageDispute', date: 'createdAt', account: 'billingAccountId' }],
    aggregate_statistics: [{ table: 'PartnerObservationAggregate', date: 'createdAt', account: null }],
  };

  const categories = () => db('PartnerRetentionCategory').orderBy('key');
  const policyOf = (q, category) => q('PartnerRetentionPolicy').where({ category }).whereNull('effectiveTo').orderBy('version', 'desc').first();
  const activeHolds = q => q('PartnerLegalHold').whereNull('releasedAt');
  const policyShape = p => (p ? { id: p.id, category: p.category, version: p.version, retainDays: p.retainDays ?? null, archiveAfterDays: p.archiveAfterDays ?? null, legalBasisRef: p.legalBasisRef ?? null, approvedBy: p.approvedBy, effectiveFrom: iso(p.effectiveFrom) } : null);
  const holdShape = h => ({ id: h.id, category: h.category ?? null, billingAccountId: h.billingAccountId ?? null, reasonCode: h.reasonCode, reference: h.reference ?? null, placedBy: h.placedBy, placedAt: iso(h.placedAt), releasedAt: iso(h.releasedAt), releasedBy: h.releasedBy ?? null });

  /**
   * For one category and cut-off: rows older than the cut-off, those under a legal hold, and those that would be eligible.
   * With `ids: true` it also returns the eligible ids (for a manifest checksum). Read-only.
   */
  async function measure(q, category, cutoff, { ids = false } = {}) {
    const holds = await activeHolds(q).where(b => b.whereNull('category').orWhere({ category }));
    const everything = holds.some(h => !h.billingAccountId);
    const heldAccounts = holds.filter(h => h.billingAccountId).map(h => h.billingAccountId);
    let older = 0; let held = 0; let eligible = 0; const list = [];
    for (const s of SOURCES[category]) {
      if (!(await q.schema.hasTable(s.table))) continue;
      const base = () => { let b = q(s.table).where(s.date, '<', cutoff); if (s.done) b = s.done(b); return b; };
      older += n((await base().count({ c: '*' }).first()).c);
      if (everything) { held += n((await base().count({ c: '*' }).first()).c); continue; }
      if (s.account && heldAccounts.length) held += n((await base().whereIn(s.account, heldAccounts).count({ c: '*' }).first()).c);
      let e = base();
      if (s.account && heldAccounts.length) e = e.where(b => b.whereNull(s.account).orWhereNotIn(s.account, heldAccounts));
      if (ids) list.push(...(await e.clone().pluck('id')).map(x => `${s.table}:${x}`));
      eligible += n((await e.count({ c: '*' }).first()).c);
    }
    return { older, held, eligible, ids: list };
  }

  /** The read-only deletion (or archival) preview for every category. Deletes nothing. */
  async function preview({ basis = 'retain' } = {}) {
    if (!retentionOn()) return off();
    if (!['retain', 'archive'].includes(basis)) return fail('invalid_field', 400, { field: 'basis', allowed: ['retain', 'archive'] });
    const at = now();
    const rows = [];
    for (const c of await categories()) {
      const p = await policyOf(db, c.key);
      const days = basis === 'archive' ? p?.archiveAfterDays : p?.retainDays;
      const base = { category: c.key, label: c.label, financial: c.financial, policy: policyShape(p) };
      if (c.financial && basis === 'retain') { rows.push({ ...base, cutoff: null, olderThanCutoff: null, underLegalHold: null, eligible: 0, reason: 'financial_preserved' }); continue; }
      if (days == null) { rows.push({ ...base, cutoff: null, olderThanCutoff: null, underLegalHold: null, eligible: 0, reason: 'no_period_approved' }); continue; }
      const cutoff = new Date(at.getTime() - days * DAY);
      const m = await measure(db, c.key, cutoff);
      rows.push({ ...base, cutoff: iso(cutoff), olderThanCutoff: m.older, underLegalHold: m.held, eligible: m.eligible, reason: null });
    }
    const holds = await activeHolds(db).orderBy('placedAt', 'desc');
    return { status: 200, isTestData: true, basis, deletes: false, automatedDeletion: false, generatedAt: iso(at), categories: rows, legalHolds: holds.map(holdShape),
      note: 'Preview only. No retention period is approved and nothing is deleted or moved by FitFlex.' };
  }
  async function overview() {
    if (!retentionOn()) return off();
    const [cats, policies, holds, manifests] = await Promise.all([
      categories(), db('PartnerRetentionPolicy').orderBy([{ column: 'category' }, { column: 'version', order: 'desc' }]),
      db('PartnerLegalHold').orderBy('placedAt', 'desc').limit(200), db('PartnerRetentionManifest').orderBy('createdAt', 'desc').limit(100),
    ]);
    return {
      status: 200, isTestData: true,
      categories: cats.map(c => ({ key: c.key, label: c.label, financial: c.financial, current: policyShape(policies.find(p => p.category === c.key && !p.effectiveTo)), history: policies.filter(p => p.category === c.key).map(policyShape) })),
      legalHolds: holds.map(holdShape),
      manifests: manifests.map(m => ({ id: m.id, category: m.category, policyId: m.policyId, cutoff: iso(m.cutoff), eligibleCount: m.eligibleCount, heldCount: m.heldCount, checksum: m.checksum, requestedBy: m.requestedBy, approvedBy: m.approvedBy, createdAt: iso(m.createdAt) })),
    };
  }

  const days = (v, field) => {
    if (v == null || v === '') return null;
    const d = Number(v);
    if (!Number.isInteger(d) || d < 30 || d > 3650) refuse('invalid_field', 400, { field, min: 30, max: 3650 });
    return d;
  };
  const HANDLERS = {
    retention_policy_set: {
      async prepare(q, p) {
        if (!retentionOn()) refuse('feature_disabled', 404);
        const c = await q('PartnerRetentionCategory').where({ key: String(p.category || '') }).first();
        if (!c) refuse('invalid_field', 400, { field: 'category' });
        const retainDays = days(p.retainDays, 'retainDays'); const archiveAfterDays = days(p.archiveAfterDays, 'archiveAfterDays');
        if (c.financial && retainDays != null) refuse('financial_records_preserved', 409, { category: c.key });
        if (retainDays != null && archiveAfterDays != null && archiveAfterDays > retainDays) refuse('invalid_field', 400, { field: 'archiveAfterDays' });
        const legalBasisRef = str(p.legalBasisRef, 200);
        if (retainDays != null && !legalBasisRef) refuse('invalid_field', 400, { field: 'legalBasisRef', reason: 'A period needs the reference of its approval.' });
        const current = await policyOf(q, c.key);
        return { billingAccountId: null, payload: { category: c.key, retainDays, archiveAfterDays, legalBasisRef }, summary: { title: `Retention for ${c.label} (TEST)`, before: policyShape(current), retainDays, archiveAfterDays, financial: c.financial, deletes: false } };
      },
      async apply(trx, r, p, approver) {
        const current = await trx('PartnerRetentionPolicy').where({ category: p.category }).whereNull('effectiveTo').forUpdate().first();
        const at = now();
        if (current) await trx('PartnerRetentionPolicy').where({ id: current.id }).update({ effectiveTo: at });
        const id = uid('prp');
        const top = await trx('PartnerRetentionPolicy').where({ category: p.category }).max({ v: 'version' }).first();
        await trx('PartnerRetentionPolicy').insert({ id, category: p.category, version: n(top?.v) + 1, retainDays: p.retainDays, archiveAfterDays: p.archiveAfterDays, legalBasisRef: p.legalBasisRef, requestId: r.id, approvedBy: approver, effectiveFrom: at });
        await audit(trx, { actor: approver, action: 'partner_retention_policy_set', target: id, before: policyShape(current), after: { category: p.category, retainDays: p.retainDays, archiveAfterDays: p.archiveAfterDays } });
        return { refType: 'retention_policy', refId: id };
      },
    },
    legal_hold_place: {
      async prepare(q, p) {
        if (!retentionOn()) refuse('feature_disabled', 404);
        const category = p.category ? String(p.category) : null;
        if (category && !(await q('PartnerRetentionCategory').where({ key: category }).first())) refuse('invalid_field', 400, { field: 'category' });
        const billingAccountId = p.billingAccountId ? String(p.billingAccountId) : null;
        if (billingAccountId && !(await q('PartnerBillingAccount').where({ id: billingAccountId }).first())) refuse('invalid_field', 400, { field: 'billingAccountId' });
        if (!HOLD_REASONS.includes(p.reasonCode)) refuse('invalid_field', 400, { field: 'reasonCode', allowed: HOLD_REASONS });
        return { billingAccountId, payload: { category, billingAccountId, reasonCode: p.reasonCode, reference: str(p.reference, 120) }, summary: { title: 'Place a legal hold (TEST)', category: category ?? 'every category', billingAccountId: billingAccountId ?? 'every account', reasonCode: p.reasonCode } };
      },
      async apply(trx, r, p, approver) {
        const id = uid('plh');
        await trx('PartnerLegalHold').insert({ id, category: p.category, billingAccountId: p.billingAccountId, reasonCode: p.reasonCode, reference: p.reference, requestId: r.id, placedBy: approver });
        await audit(trx, { actor: approver, action: 'partner_legal_hold_placed', target: id, after: { category: p.category, billingAccountId: p.billingAccountId, reasonCode: p.reasonCode } });
        return { refType: 'legal_hold', refId: id };
      },
    },
    legal_hold_release: {
      async prepare(q, p) {
        if (!retentionOn()) refuse('feature_disabled', 404);
        const h = await q('PartnerLegalHold').where({ id: String(p.holdId || '') }).first();
        if (!h) refuse('not_found', 404);
        if (h.releasedAt) refuse('hold_released', 409);
        return { billingAccountId: h.billingAccountId ?? null, payload: { holdId: h.id }, summary: { title: 'Release a legal hold (TEST)', hold: holdShape(h) } };
      },
      async apply(trx, r, p, approver) {
        const done = await trx('PartnerLegalHold').where({ id: p.holdId }).whereNull('releasedAt').update({ releasedAt: now(), releasedBy: approver, releaseRequestId: r.id });
        if (!done) refuse('hold_released', 409);
        await audit(trx, { actor: approver, action: 'partner_legal_hold_released', target: p.holdId });
        return { refType: 'legal_hold', refId: p.holdId };
      },
    },
    // P5B-D2: an approved archival MANIFEST. Nothing is moved or deleted; the counts and checksum are worked out again
    // at approval, so the record says exactly what was eligible when the second person approved it.
    retention_archive_approve: {
      async prepare(q, p) {
        if (!retentionOn()) refuse('feature_disabled', 404);
        const c = await q('PartnerRetentionCategory').where({ key: String(p.category || '') }).first();
        if (!c) refuse('invalid_field', 400, { field: 'category' });
        const pol = await policyOf(q, c.key);
        if (pol?.archiveAfterDays == null) refuse('no_archive_period', 409, { category: c.key });
        const cutoff = new Date(now().getTime() - pol.archiveAfterDays * DAY);
        const m = await measure(q, c.key, cutoff);
        return { billingAccountId: null, payload: { category: c.key }, summary: { title: `Archival manifest for ${c.label} (TEST, nothing moved)`, cutoff: iso(cutoff), eligible: m.eligible, underLegalHold: m.held } };
      },
      async apply(trx, r, p, approver) {
        const pol = await policyOf(trx, p.category);
        if (pol?.archiveAfterDays == null) refuse('no_archive_period', 409);
        const cutoff = new Date(now().getTime() - pol.archiveAfterDays * DAY);
        const m = await measure(trx, p.category, cutoff, { ids: true });
        const checksum = createHash('sha256').update(m.ids.sort().join('\n')).digest('hex');
        const id = uid('prm');
        await trx('PartnerRetentionManifest').insert({ id, category: p.category, policyId: pol.id, cutoff, eligibleCount: m.eligible, heldCount: m.held, checksum, requestId: r.id, requestedBy: r.requestedBy, approvedBy: approver });
        await audit(trx, { actor: approver, action: 'partner_retention_manifest_approved', target: id, after: { category: p.category, eligible: m.eligible, held: m.held } });
        return { refType: 'retention_manifest', refId: id };
      },
    },
  };
  if (registerKinds) billing.registerRequestKinds(HANDLERS);

  return { preview, overview, internals: { measure, SOURCES, HANDLERS }, run };
}
