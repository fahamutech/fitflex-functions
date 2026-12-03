// Partner monetisation · P4b Modular add-ons (docs/partner-addons-api.md; owner authorisation 2026-12-03).
//
// TEST ONLY AND NON-ENFORCING. An add-on adds to what a partner is entitled to, whatever plan they are on,
// the free default plan included. It never restricts anything, and nothing here charges a real partner:
// every add-on record is a test record (database checks), behind PARTNER_ADDONS (which needs PARTNER_BILLING).
//
// There is no second payment engine. Buying an add-on creates a PartnerCharge (source addon_recurring or
// addon_one_time) on a PartnerInvoice; it is paid through a payment notice, verified by one person and approved
// by another, and takes effect exactly once in that payment's transaction (partner-billing-service.mjs).
// Catalogue changes, prices and grants use the same two-person PartnerFinancialRequest engine.
import {
  ADDON_KINDS, SELLABLE_ADDON_KINDS, ADDON_FAMILIES, ADDON_PRICE_PERIODS, ADDON_TRANSITIONS, LIVE_ADDON_STATES,
  normaliseAddOnVersion, checkEligibility, canMoveAddOn, chargeSourceOf, pricePeriodOf,
} from '../shared/partner-addons.mjs';
import { PARTNER_TYPES, PARTNER_TYPE_OF_SUBJECT_TYPE, LIVE_SUBSCRIPTION_STATUSES } from '../shared/partner-plans.mjs';
import { periodEnd, addDays, eatDayOfMonth, tzs, unusedDays, unusedValue } from '../shared/partner-billing.mjs';
import { partnerAddOnsOn } from '../shared/feature-flags.mjs';

const KEY = /^[a-z0-9_.]{2,80}$/;
const HELD = ['payment_pending', ...LIVE_ADDON_STATES];

export function createPartnerAddOnService({ db, plans, billing, addOnsOn = partnerAddOnsOn, logger = console }) {
  const { audit, notify, run, refuse, fail, uid, iso, n, str, when, pageSize, policyAt, accountFrom, createCharge, draftInvoiceIn, issueIn, accountViews, flags, now, SYSTEM, findAccount } = billing.internals;
  const off = () => fail('feature_disabled', 404);
  const event = (trx, e) => trx('PartnerAddOnEvent').insert({
    id: uid('pae'), at: now(), billingAccountId: e.billingAccountId ?? null, addOnId: e.addOnId ?? null, kind: e.kind, refType: e.refType ?? null,
    refId: e.refId ?? null, actorId: e.actor ?? null, dedupeKey: e.dedupeKey ?? null, data: e.data == null ? null : JSON.stringify(e.data),
  });

  const versionShape = v => ({
    id: v.id, addOnId: v.addOnId, version: v.version, status: v.status, implementationStatus: v.implementationStatus, kind: v.kind, grants: v.grants,
    mergeMethod: v.mergeMethod, billingModel: v.billingModel, billingPeriod: v.billingPeriod ?? null, activationPolicy: v.activationPolicy, expiryPolicy: v.expiryPolicy,
    durationDays: v.durationDays ?? null, renewalPolicy: v.renewalPolicy, minQuantity: v.minQuantity, maxQuantity: v.maxQuantity, taxPolicyRef: v.taxPolicyRef ?? null,
    agreementRef: v.agreementRef ?? null, effectiveFrom: iso(v.effectiveFrom), effectiveTo: iso(v.effectiveTo), reason: v.reason ?? null, createdBy: v.createdBy,
    approvedBy: v.approvedBy ?? null, approvedAt: iso(v.approvedAt), isTest: true,
  });
  const addOnShape = a => ({ id: a.id, key: a.key, name: a.name, nameSw: a.nameSw ?? null, description: a.description ?? null, family: a.family, partnerTypes: a.partnerTypes, status: a.status });
  const instanceShape = i => ({
    id: i.id, billingAccountId: i.billingAccountId, addOnId: i.addOnId, addOnVersionId: i.addOnVersionId, status: i.status, source: i.source, quantity: i.quantity,
    billingPeriod: i.billingPeriod ?? null, currentPeriodStart: iso(i.currentPeriodStart), currentPeriodEnd: iso(i.currentPeriodEnd), graceEndsAt: iso(i.graceEndsAt),
    cancelAtPeriodEnd: i.cancelAtPeriodEnd === true, cancelReason: i.cancelReason ?? null, endReason: i.endReason ?? null, invoiceId: i.invoiceId ?? null,
    requestId: i.requestId ?? null, agreementRef: i.agreementRef ?? null, createdAt: iso(i.createdAt), isTest: true,
  });

  async function versionFull(versionId, q = db) {
    const version = typeof versionId === 'string' ? await q('PartnerAddOnVersion').where({ id: versionId }).first() : null;
    if (!version) return null;
    const [addOn, eligibility, dependencies] = await Promise.all([
      q('PartnerAddOn').where({ id: version.addOnId }).first(),
      q('PartnerAddOnEligibility').where({ addOnVersionId: version.id }),
      q('PartnerAddOnDependency').where({ addOnVersionId: version.id }),
    ]);
    return { version, addOn, eligibility, dependencies };
  }
  const priceOf = async (versionId, period, at = now(), q = db) => (await q('PartnerAddOnPrice').where({ addOnVersionId: versionId, billingPeriod: period })
    .where('effectiveFrom', '<=', at).where(b => b.whereNull('effectiveTo').orWhere('effectiveTo', '>', at)).orderBy('effectiveFrom', 'desc').first()) || null;

  // ── Catalogue (drafts are edited directly; nothing is sellable until a version is approved) ──────────────
  async function catalogue() {
    if (!addOnsOn()) return off();
    const at = now();
    const [addOns, versions, prices, eligibility, dependencies, held] = await Promise.all([
      db('PartnerAddOn').orderBy('key'), db('PartnerAddOnVersion').orderBy([{ column: 'addOnId' }, { column: 'version', order: 'desc' }]),
      db('PartnerAddOnPrice').orderBy('createdAt', 'desc'), db('PartnerAddOnEligibility'), db('PartnerAddOnDependency'),
      db('PartnerAddOnInstance').whereIn('status', LIVE_ADDON_STATES).select('addOnId').count({ c: '*' }).groupBy('addOnId'),
    ]);
    const live = new Map(held.map(h => [h.addOnId, n(h.c)]));
    return {
      status: 200, isTestData: true,
      allowed: { kinds: ADDON_KINDS, sellableKinds: SELLABLE_ADDON_KINDS, families: ADDON_FAMILIES, pricePeriods: ADDON_PRICE_PERIODS, partnerTypes: PARTNER_TYPES, transitions: ADDON_TRANSITIONS },
      addOns: addOns.map(a => ({
        ...addOnShape(a), heldBy: live.get(a.id) || 0,
        versions: versions.filter(v => v.addOnId === a.id).map(v => ({
          ...versionShape(v),
          inForce: v.status === 'approved' && new Date(v.effectiveFrom) <= at && (!v.effectiveTo || new Date(v.effectiveTo) > at),
          eligibility: eligibility.filter(e => e.addOnVersionId === v.id).map(e => ({ kind: e.kind, refId: e.refId ?? null, value: e.value ?? null, effect: e.effect })),
          dependencies: dependencies.filter(d => d.addOnVersionId === v.id).map(d => ({ kind: d.kind, otherAddOnId: d.otherAddOnId })),
          prices: prices.filter(p => p.addOnVersionId === v.id).map(p => ({ id: p.id, billingPeriod: p.billingPeriod, priceTzs: n(p.priceTzs), effectiveFrom: iso(p.effectiveFrom), effectiveTo: iso(p.effectiveTo), inForce: new Date(p.effectiveFrom) <= at && (!p.effectiveTo || new Date(p.effectiveTo) > at) })),
        })),
      })),
    };
  }
  async function createAddOn({ key, name, nameSw, description, family, partnerTypes, actor }) {
    if (!addOnsOn()) return off();
    if (typeof key !== 'string' || !KEY.test(key)) return fail('invalid_field', 400, { field: 'key' });
    const title = str(name, 120);
    if (!title) return fail('invalid_field', 400, { field: 'name' });
    if (!ADDON_FAMILIES.includes(family)) return fail('invalid_field', 400, { field: 'family', allowed: ADDON_FAMILIES });
    if (!Array.isArray(partnerTypes) || !partnerTypes.length || partnerTypes.some(t => !PARTNER_TYPES.includes(t))) return fail('invalid_field', 400, { field: 'partnerTypes', allowed: PARTNER_TYPES });
    return run(async (trx) => {
      const id = uid('pao');
      const rows = await trx('PartnerAddOn').insert({ id, key, name: title, nameSw: str(nameSw, 120), description: str(description, 500), family, partnerTypes: [...new Set(partnerTypes)], createdBy: actor }).onConflict('key').ignore().returning('*');
      if (!rows.length) refuse('addon_key_taken', 409);
      await event(trx, { kind: 'addon_created', addOnId: id, refType: 'addon', refId: id, actor, data: { key } });
      await audit(trx, { actor, action: 'partner_addon_created', target: id, after: { key, family, partnerTypes } });
      return { status: 201, addOn: addOnShape(rows[0]) };
    });
  }
  async function rulesFor(trx, addOn, body) {
    const eligibility = Array.isArray(body.eligibility) ? body.eligibility : [];
    const dependencies = Array.isArray(body.dependencies) ? body.dependencies : [];
    for (const [i, e] of eligibility.entries()) {
      const bad = () => refuse('invalid_addon_version', 400, { field: `eligibility.${i}` });
      if (!['plan', 'min_plan_rank', 'max_plan_rank', 'cohort'].includes(e?.kind) || !['allow', 'deny'].includes(e.effect ?? 'allow')) bad();
      if (e.kind === 'plan') { const p = await trx('PartnerPlan').where({ id: String(e.refId || '') }).first(); if (!p || !addOn.partnerTypes.includes(p.partnerType)) bad(); }
      if (e.kind === 'cohort' && !(await trx('PartnerCohort').where({ id: String(e.refId || '') }).first())) bad();
      if ((e.kind === 'min_plan_rank' || e.kind === 'max_plan_rank') && !(Number.isInteger(e.value) && e.value >= 0 && e.value <= 1000)) bad();
    }
    for (const [i, d] of dependencies.entries()) {
      const other = ['requires', 'incompatible'].includes(d?.kind) ? await trx('PartnerAddOn').where({ id: String(d.otherAddOnId || '') }).first() : null;
      if (!other || other.id === addOn.id) refuse('invalid_addon_version', 400, { field: `dependencies.${i}` });
    }
    return { eligibility, dependencies };
  }
  /** Create a draft version, or replace a draft. An approved version is never edited: a new version is drafted. */
  async function saveDraft({ addOnId, versionId = null, body = {}, actor }) {
    if (!addOnsOn()) return off();
    return run(async (trx) => {
      const addOn = await trx('PartnerAddOn').where({ id: String(addOnId || '') }).forUpdate().first();
      if (!addOn) refuse('addon_not_found', 404);
      const registry = await trx('PartnerFeature').select('*');
      const norm = normaliseAddOnVersion(body, { registry, partnerTypes: addOn.partnerTypes });
      if (norm.error) refuse(norm.error, 400, { field: norm.field, ...(norm.code ? { code: norm.code } : {}), ...(norm.hint ? { hint: norm.hint } : {}), ...(norm.allowed ? { allowed: norm.allowed } : {}) });
      const rules = await rulesFor(trx, addOn, body);
      const at = now();
      let id = versionId;
      if (id) {
        const existing = await trx('PartnerAddOnVersion').where({ id, addOnId: addOn.id }).forUpdate().first();
        if (!existing) refuse('addon_version_not_found', 404);
        if (existing.status !== 'draft') refuse('addon_version_not_draft', 409);
        await trx('PartnerAddOnVersion').where({ id }).update({ ...norm.version, grants: JSON.stringify(norm.version.grants), updatedAt: at });
        await trx('PartnerAddOnEligibility').where({ addOnVersionId: id }).delete();
        await trx('PartnerAddOnDependency').where({ addOnVersionId: id }).delete();
      } else {
        id = uid('pav');
        const last = await trx('PartnerAddOnVersion').where({ addOnId: addOn.id }).max({ v: 'version' }).first();
        await trx('PartnerAddOnVersion').insert({ id, addOnId: addOn.id, version: n(last?.v) + 1, status: 'draft', ...norm.version, grants: JSON.stringify(norm.version.grants), createdBy: actor, isTest: true, createdAt: at, updatedAt: at });
      }
      for (const e of rules.eligibility) await trx('PartnerAddOnEligibility').insert({ id: uid('pael'), addOnVersionId: id, kind: e.kind, refId: e.refId ?? null, value: e.value ?? null, effect: e.effect ?? 'allow' });
      for (const d of rules.dependencies) await trx('PartnerAddOnDependency').insert({ id: uid('pad'), addOnVersionId: id, kind: d.kind, otherAddOnId: d.otherAddOnId });
      await event(trx, { kind: versionId ? 'addon_draft_updated' : 'addon_draft_created', addOnId: addOn.id, refType: 'addon_version', refId: id, actor });
      const saved = await trx('PartnerAddOnVersion').where({ id }).first();
      return { status: versionId ? 200 : 201, version: versionShape(saved), plannedFeatures: norm.planned };
    });
  }

  // ── Approved changes (the P4 two-person request engine) ──────────────────────────────────────────────────
  const HANDLERS = {
    addon_version_publish: {
      async prepare(q, p) {
        const full = await versionFull(p.versionId, q);
        if (!full) refuse('addon_version_not_found', 404);
        const { version: v, addOn } = full;
        if (v.status !== 'draft') refuse('addon_version_not_draft', 409, { versionStatus: v.status });
        if (addOn.status !== 'active') refuse('addon_not_available', 409);
        // A metered add-on cannot be sold: metering, rating and reconciliation are a later phase.
        if (!SELLABLE_ADDON_KINDS.includes(v.kind)) refuse('addon_kind_not_supported', 409, { kind: v.kind });
        // The draft is checked again as it stands today: a feature may have been retired or become planned since.
        const norm = normaliseAddOnVersion(v, { registry: await q('PartnerFeature').select('*'), partnerTypes: addOn.partnerTypes });
        if (norm.error) refuse(norm.error, 409, { field: norm.field });
        if (norm.version.implementationStatus !== 'implemented') refuse('addon_not_implemented', 409, { plannedFeatures: norm.planned });
        const from = when(p.effectiveFrom) ?? now();
        if (from === undefined) refuse('invalid_field', 400, { field: 'effectiveFrom' });
        return { payload: { versionId: v.id, effectiveFrom: iso(from) }, summary: { title: `Publish TEST add-on ${addOn.name} v${v.version}`, addOn: addOn.key, kind: v.kind, billingModel: v.billingModel, grants: v.grants, mergeMethod: v.mergeMethod, effectiveFrom: iso(from) } };
      },
      async apply(trx, r, p, approver) {
        const v = await trx('PartnerAddOnVersion').where({ id: p.versionId }).forUpdate().first();
        // Whoever drafted the version does not approve it either, even when someone else asked for publication.
        if (v.createdBy === approver) refuse('cannot_approve_own_draft', 403);
        await trx('PartnerAddOnVersion').where({ addOnId: v.addOnId, status: 'approved' }).whereNull('effectiveTo').update({ effectiveTo: p.effectiveFrom, updatedAt: now() });
        await trx('PartnerAddOnVersion').where({ id: v.id }).update({ status: 'approved', effectiveFrom: p.effectiveFrom, approvedBy: approver, approvedAt: now(), requestId: r.id, reason: r.reason, updatedAt: now() });
        await event(trx, { kind: 'addon_version_published', addOnId: v.addOnId, refType: 'addon_version', refId: v.id, actor: approver, data: { requestedBy: r.requestedBy, effectiveFrom: p.effectiveFrom } });
        return { refType: 'addon_version', refId: v.id, version: v.version };
      },
    },
    addon_version_retire: {
      async prepare(q, p) {
        const full = await versionFull(p.versionId, q);
        if (!full) refuse('addon_version_not_found', 404);
        if (full.version.status !== 'approved') refuse('addon_version_not_approved', 409);
        const holders = n((await q('PartnerAddOnInstance').where({ addOnVersionId: full.version.id }).whereIn('status', HELD).count({ c: '*' }).first())?.c);
        return { payload: { versionId: full.version.id }, summary: { title: `Retire TEST add-on ${full.addOn.name} v${full.version.version}`, heldBy: holders, effect: 'No new orders or renewals. Partners who hold it keep it until the end of what they paid for.' } };
      },
      async apply(trx, r, p, approver) {
        const [v] = await trx('PartnerAddOnVersion').where({ id: p.versionId, status: 'approved' }).update({ status: 'retired', effectiveTo: now(), updatedAt: now() }).returning('*');
        if (!v) refuse('addon_version_not_approved', 409);
        await event(trx, { kind: 'addon_version_retired', addOnId: v.addOnId, refType: 'addon_version', refId: v.id, actor: approver });
        return { refType: 'addon_version', refId: v.id };
      },
    },
    addon_price_set: {
      async prepare(q, p) {
        const full = await versionFull(p.addOnVersionId, q);
        if (!full) refuse('addon_version_not_found', 404);
        const v = full.version;
        if (v.status !== 'approved') refuse('addon_version_not_approved', 409);
        if (!['recurring', 'one_time'].includes(v.billingModel)) refuse('addon_not_priced', 409, { billingModel: v.billingModel });
        const period = v.billingModel === 'recurring' ? p.billingPeriod : 'one_time';
        if (!['monthly', 'quarterly', 'annual', 'one_time'].includes(period) || (v.billingModel === 'recurring' && period === 'one_time')) refuse('invalid_field', 400, { field: 'billingPeriod' });
        const price = tzs(p.priceTzs);
        if (price == null) refuse('invalid_field', 400, { field: 'priceTzs' });
        const from = when(p.effectiveFrom) ?? now();
        if (from === undefined) refuse('invalid_field', 400, { field: 'effectiveFrom' });
        const current = await priceOf(v.id, period, now(), q);
        return { payload: { addOnVersionId: v.id, billingPeriod: period, priceTzs: price, effectiveFrom: iso(from) }, summary: { title: `TEST price: add-on ${full.addOn.name} v${v.version}, ${period}`, before: current ? { priceTzs: n(current.priceTzs) } : null, after: { priceTzs: price }, effectiveFrom: iso(from) } };
      },
      async apply(trx, r, p, approver) {
        await trx('PartnerAddOnPrice').where({ addOnVersionId: p.addOnVersionId, billingPeriod: p.billingPeriod }).whereNull('effectiveTo').update({ effectiveTo: p.effectiveFrom });
        const id = uid('pap');
        await trx('PartnerAddOnPrice').insert({ id, addOnVersionId: p.addOnVersionId, billingPeriod: p.billingPeriod, priceTzs: p.priceTzs, currency: 'TZS', effectiveFrom: p.effectiveFrom, requestId: r.id, requestedBy: r.requestedBy, approvedBy: approver, isTest: true });
        return { refType: 'addon_price', refId: id };
      },
    },
    // A complimentary or promotional add-on: given, not sold. No charge and no invoice; a supporting reference is kept.
    addon_grant: {
      async prepare(q, p) {
        const full = await versionFull(p.addOnVersionId, q);
        if (!full) refuse('addon_version_not_found', 404);
        if (!['complimentary', 'promotional'].includes(p.source)) refuse('invalid_field', 400, { field: 'source', allowed: ['complimentary', 'promotional'] });
        const quantity = p.quantity ?? 1;
        const account = await findAccount(q, p);
        const ok = await eligibilityFor(q, account, full, quantity);
        if (!ok.ok) refuse(ok.error, 409, Object.fromEntries(Object.entries(ok).filter(([k]) => !['ok', 'error'].includes(k))));
        const ends = p.endsAt ? when(p.endsAt) : full.version.durationDays ? addDays(now(), full.version.durationDays) : null;
        if (ends === undefined || (ends && ends <= now())) refuse('invalid_field', 400, { field: 'endsAt' });
        // A promotion always ends; complimentary access may be open-ended.
        if (p.source === 'promotional' && !ends) refuse('invalid_field', 400, { field: 'endsAt', hint: 'A promotional add-on needs an end date.' });
        return { billingAccountId: account.id, payload: { billingAccountId: account.id, addOnVersionId: full.version.id, source: p.source, quantity, endsAt: ends ? iso(ends) : null, agreementRef: str(p.agreementRef, 200) }, summary: { title: `${p.source === 'promotional' ? 'Promotional' : 'Complimentary'} TEST add-on: ${full.addOn.name}`, addOn: full.addOn.key, quantity, endsAt: ends ? iso(ends) : null, grants: full.version.grants } };
      },
      async apply(trx, r, p, approver) {
        const full = await versionFull(p.addOnVersionId, trx);
        const account = await accountFrom(trx, { billingAccountId: p.billingAccountId }, approver);
        const ok = await eligibilityFor(trx, account, full, p.quantity);
        if (!ok.ok) refuse(ok.error, 409);
        const at = now();
        const id = uid('pai');
        await trx('PartnerAddOnInstance').insert({ id, billingAccountId: account.id, addOnId: full.addOn.id, addOnVersionId: full.version.id, status: 'active', source: p.source, quantity: p.quantity, currentPeriodStart: at, currentPeriodEnd: p.endsAt, requestId: r.id, agreementRef: p.agreementRef, createdBy: r.requestedBy, isTest: true, createdAt: at, updatedAt: at });
        await event(trx, { kind: 'addon_granted', billingAccountId: account.id, addOnId: full.addOn.id, refType: 'addon_instance', refId: id, actor: approver, data: { source: p.source, quantity: p.quantity, endsAt: p.endsAt, requestedBy: r.requestedBy } });
        return { refType: 'addon_instance', refId: id };
      },
    },
    // End an add-on now, by approval. Paid time that is left is put in front of a person; it is never dropped silently.
    addon_end: {
      async prepare(q, p) {
        const i = await q('PartnerAddOnInstance').where({ id: String(p.instanceId || '') }).first();
        if (!i) refuse('addon_instance_not_found', 404);
        if (!LIVE_ADDON_STATES.includes(i.status)) refuse('addon_not_live', 409, { instanceStatus: i.status });
        return { billingAccountId: i.billingAccountId, payload: { instanceId: i.id }, summary: { title: 'End a TEST add-on now', source: i.source, quantity: i.quantity, currentPeriodEnd: iso(i.currentPeriodEnd) } };
      },
      async apply(trx, r, p, approver) {
        const i = await trx('PartnerAddOnInstance').where({ id: p.instanceId }).forUpdate().first();
        if (!LIVE_ADDON_STATES.includes(i.status)) refuse('addon_not_live', 409);
        const at = now();
        await trx('PartnerAddOnInstance').where({ id: i.id }).update({ status: 'cancelled', endReason: 'ended_by_approval', cancelReason: r.reason, updatedAt: at });
        await event(trx, { kind: 'addon_cancelled', billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: i.id, actor: approver, data: { reason: 'ended_by_approval' } });
        if (i.source === 'purchase' && i.currentPeriodEnd && new Date(i.currentPeriodEnd) > at) {
          const paid = await trx('PartnerCharge').where({ addOnInstanceId: i.id }).whereNotNull('appliedAt').orderBy('appliedAt', 'desc').first();
          const days = unusedDays(i.currentPeriodStart, i.currentPeriodEnd, at);
          await billing.internals.event(trx, { kind: 'unused_prepaid_review', billingAccountId: i.billingAccountId, refType: 'addon_instance', refId: i.id, actor: SYSTEM, dedupeKey: `unused_prepaid:${i.id}`,
            data: { daysLeft: days.left, daysInPeriod: days.total, paidTzs: paid ? n(paid.grossTzs) : 0, suggestedCreditTzs: paid ? unusedValue(n(paid.grossTzs), days) : 0, addOn: true } });
        }
        return { refType: 'addon_instance', refId: i.id };
      },
    },
  };
  // With PARTNER_ADDONS off these kinds do not exist: asking for one is refused like any unknown route.
  for (const h of Object.values(HANDLERS)) {
    const prepare = h.prepare;
    h.prepare = (q, p) => { if (!addOnsOn()) refuse('feature_disabled', 404); return prepare(q, p); };
  }
  billing.registerRequestKinds(HANDLERS);

  /** Everything eligibility needs about an account: its resolved plan, its cohorts and the add-ons it holds. */
  async function eligibilityFor(q, account, full, quantity) {
    const resolved = await plans.resolve(account.subjectType, account.subjectId, { at: now() });
    const held = await q('PartnerAddOnInstance').where({ billingAccountId: account.id }).whereIn('status', HELD).select('addOnId', 'quantity');
    return checkEligibility({
      partnerType: PARTNER_TYPE_OF_SUBJECT_TYPE[account.subjectType], addOn: full.addOn, version: full.version, eligibility: full.eligibility, dependencies: full.dependencies,
      plan: resolved?.plan ? { id: resolved.plan.id, rank: n(resolved.plan.rank) } : null, cohortIds: (resolved?.cohorts || []).map(c => c.id), held, quantity, at: now(),
    });
  }

  // ── Orders (a purchase intent; nothing is active until it is paid) ───────────────────────────────────────
  /**
   * Order an add-on for a billing account. The partner needs no paid subscription: an account on the free
   * default plan can buy any add-on it is eligible for. Creates the add-on (payment_pending), its charge and a
   * draft invoice. An exemption that covers add-on charges makes it active with nothing to pay.
   */
  async function order({ subjectType, subjectId, billingAccountId = null, addOnVersionId, quantity = 1, billingPeriod = null, actor, role }) {
    if (!addOnsOn()) return off();
    const out = await run(async (trx) => {
      const account = await accountFrom(trx, { billingAccountId, subjectType, subjectId }, actor);
      const policy = await policyAt(now(), trx);
      if (!policy) refuse('billing_policy_missing', 409);
      const full = await versionFull(addOnVersionId, trx);
      if (!full) refuse('addon_version_not_found', 404);
      const v = full.version;
      if (!['recurring', 'one_time'].includes(v.billingModel)) refuse('addon_not_for_sale', 409, { billingModel: v.billingModel, hint: 'A complimentary or promotional add-on is granted by approval.' });
      const ok = await eligibilityFor(trx, account, full, quantity);
      if (!ok.ok) refuse(ok.error, 409, Object.fromEntries(Object.entries(ok).filter(([k]) => !['ok', 'error'].includes(k))));
      const period = pricePeriodOf(v, billingPeriod);
      const price = await priceOf(v.id, period, now(), trx);
      if (!price) refuse('price_not_set', 409, { addOnVersionId: v.id, billingPeriod: period });
      const at = now();
      const id = uid('pai');
      await trx('PartnerAddOnInstance').insert({ id, billingAccountId: account.id, addOnId: full.addOn.id, addOnVersionId: v.id, status: 'payment_pending', source: 'purchase', quantity, billingPeriod: period, agreementRef: v.agreementRef, createdBy: actor, isTest: true, createdAt: at, updatedAt: at });
      const { charge } = await createCharge(trx, {
        account, sourceType: chargeSourceOf(v), sourceKey: `addon:${id}:activation`, addOnInstanceId: id, billingPeriod: period === 'one_time' ? null : period,
        description: `TEST add-on: ${full.addOn.name}${period === 'one_time' ? '' : `, ${period}`}`, quantity, unitPriceTzs: n(price.priceTzs), actor,
      });
      const orderId = uid('paor');
      await trx('PartnerAddOnOrder').insert({ id: orderId, billingAccountId: account.id, addOnVersionId: v.id, instanceId: id, quantity, billingPeriod: period, unitPriceTzs: n(price.priceTzs), status: 'pending', chargeId: charge.id, orderedBy: actor, orderedRole: role === 'admin' ? 'admin' : 'partner', isTest: true, createdAt: at, updatedAt: at });
      await event(trx, { kind: 'addon_ordered', billingAccountId: account.id, addOnId: full.addOn.id, refType: 'addon_instance', refId: id, actor, data: { orderId, quantity, billingPeriod: period, chargeStatus: charge.status, role } });
      await audit(trx, { actor, action: 'partner_addon_ordered', target: id, after: { addOn: full.addOn.key, quantity, billingPeriod: period, chargeStatus: charge.status } });
      let invoice = null;
      if (charge.status === 'waived') {
        await activate(trx, await trx('PartnerAddOnInstance').where({ id }).first(), v, charge, null, actor);
      } else if (charge.status === 'pending') {
        invoice = await draftInvoiceIn(trx, { account, chargeIds: [charge.id], actor });
        await trx('PartnerAddOnOrder').where({ id: orderId }).update({ invoiceId: invoice.id });
      }
      return {
        status: 201, order: { id: orderId, status: charge.status === 'waived' ? 'fulfilled' : 'pending', quantity, billingPeriod: period, unitPriceTzs: n(price.priceTzs) },
        addOn: instanceShape(await trx('PartnerAddOnInstance').where({ id }).first()), charge: billing.shapes.chargeShape(await trx('PartnerCharge').where({ id: charge.id }).first()),
        invoice: invoice ? billing.shapes.invoiceShape(invoice, at) : null, held: charge.status === 'held',
      };
    });
    plans.invalidate?.();
    return out;
  }
  /** The moment an add-on starts (payment approved, or nothing to pay): its period, exactly once. */
  async function activate(trx, instance, version, charge, invoice, actor) {
    if (!canMoveAddOn(instance.status, 'active')) throw new Error(`add-on ${instance.id} is ${instance.status}; it cannot be activated`);
    const at = now();
    const recurring = version.billingModel === 'recurring';
    const anchorDay = eatDayOfMonth(at);
    const end = recurring ? periodEnd(at, instance.billingPeriod, anchorDay) : version.expiryPolicy === 'after_days' ? addDays(at, version.durationDays) : null;
    await trx('PartnerAddOnInstance').where({ id: instance.id }).update({ status: 'active', currentPeriodStart: at, currentPeriodEnd: end, anchorDay: recurring ? anchorDay : null, invoiceId: invoice?.id ?? null, updatedAt: at });
    await trx('PartnerCharge').where({ id: charge.id }).update({ appliedAt: at, periodStart: at, periodEnd: end, updatedAt: at });
    await trx('PartnerAddOnOrder').where({ instanceId: instance.id, status: 'pending' }).update({ status: 'fulfilled', invoiceId: invoice?.id ?? null, updatedAt: at });
    await event(trx, { kind: 'addon_activated', billingAccountId: instance.billingAccountId, addOnId: instance.addOnId, refType: 'addon_instance', refId: instance.id, actor, data: { invoiceId: invoice?.id ?? null, chargeId: charge.id, periodEnd: iso(end) } });
    await notify(trx, { billingAccountId: instance.billingAccountId, template: 'subscription_changed', key: `addon_activated:${instance.id}`, payload: { addOnInstanceId: instance.id, change: 'addon_activated' } });
  }
  /** Called by the billing engine inside the payment's transaction when an invoice with an add-on charge is settled. */
  async function applyCharge(trx, charge, invoice, actor) {
    const instance = await trx('PartnerAddOnInstance').where({ id: charge.addOnInstanceId }).forUpdate().first();
    if (!instance) throw new Error(`add-on ${charge.addOnInstanceId} of charge ${charge.id} is missing`);
    const version = await trx('PartnerAddOnVersion').where({ id: instance.addOnVersionId }).first();
    if (instance.status === 'payment_pending') return activate(trx, instance, version, charge, invoice, actor);
    if (!LIVE_ADDON_STATES.includes(instance.status)) throw new Error(`add-on ${instance.id} is ${instance.status}; a renewal cannot be applied`);
    // A renewal, early or late: the next period is added to the end of the paid one.
    const at = now();
    await trx('PartnerAddOnInstance').where({ id: instance.id }).update({ status: 'active', currentPeriodEnd: charge.periodEnd, graceEndsAt: null, invoiceId: invoice.id, ...(new Date(charge.periodStart) <= at ? { currentPeriodStart: charge.periodStart } : {}), updatedAt: at });
    await trx('PartnerCharge').where({ id: charge.id }).update({ appliedAt: at, updatedAt: at });
    await event(trx, { kind: 'addon_renewed', billingAccountId: instance.billingAccountId, addOnId: instance.addOnId, refType: 'addon_instance', refId: instance.id, actor, data: { invoiceId: invoice.id, chargeId: charge.id, periodEnd: iso(charge.periodEnd) } });
    return null;
  }
  /** Called by the billing engine when an add-on's unpaid charge is cancelled or its invoice voided. */
  async function onChargeCancelled(trx, charge, reason, actor) {
    const at = now();
    const [i] = await trx('PartnerAddOnInstance').where({ id: charge.addOnInstanceId, status: 'payment_pending' }).update({ status: 'cancelled', endReason: reason, updatedAt: at }).returning('*');
    if (!i) return;
    await trx('PartnerAddOnOrder').where({ instanceId: i.id, status: 'pending' }).update({ status: 'cancelled', updatedAt: at });
    await event(trx, { kind: 'addon_cancelled', billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: i.id, actor, data: { reason } });
  }
  /** Withdraw an unpaid order (its invoice still a draft), or book the end of a recurring add-on for the period end. */
  async function cancel({ id, reason, actor, billingAccountId = null }) {
    if (!addOnsOn()) return off();
    const why = str(reason);
    if (!why || why.length < 5) return fail('reason_required', 400);
    const out = await run(async (trx) => {
      const i = await trx('PartnerAddOnInstance').where({ id }).forUpdate().first();
      if (!i || (billingAccountId && i.billingAccountId !== billingAccountId)) refuse('not_found', 404);
      const at = now();
      if (i.status === 'payment_pending') {
        const charge = await trx('PartnerCharge').where({ addOnInstanceId: i.id }).orderBy('createdAt').first();
        const invoice = charge?.invoiceId ? await trx('PartnerInvoice').where({ id: charge.invoiceId }).forUpdate().first() : null;
        if (invoice && invoice.status !== 'draft') refuse('invoice_open', 409, { invoiceId: invoice.id, hint: 'Void the invoice by request first.' });
        if (invoice) {
          await trx('PartnerInvoiceLine').where({ invoiceId: invoice.id }).delete();
          await trx('PartnerCharge').where({ invoiceId: invoice.id }).update({ invoiceId: null, updatedAt: at });
          await trx('PartnerInvoice').where({ id: invoice.id }).delete();
        }
        if (charge) await trx('PartnerCharge').where({ id: charge.id }).whereIn('status', ['pending', 'held', 'invoiced']).update({ status: 'cancelled', statusReason: 'order_withdrawn', updatedAt: at });
        await trx('PartnerAddOnInstance').where({ id }).update({ status: 'cancelled', endReason: 'order_withdrawn', cancelReason: why, updatedAt: at });
        await trx('PartnerAddOnOrder').where({ instanceId: id, status: 'pending' }).update({ status: 'cancelled', updatedAt: at });
        await event(trx, { kind: 'addon_cancelled', billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: id, actor, data: { reason: 'order_withdrawn' } });
        return { status: 200, addOn: instanceShape(await trx('PartnerAddOnInstance').where({ id }).first()) };
      }
      if (i.status !== 'active' || !i.currentPeriodEnd) refuse('not_cancellable', 409, { instanceStatus: i.status });
      if (i.cancelAtPeriodEnd) refuse('already_scheduled', 409);
      const [u] = await trx('PartnerAddOnInstance').where({ id }).update({ cancelAtPeriodEnd: true, cancelReason: why, updatedAt: at }).returning('*');
      await event(trx, { kind: 'addon_cancellation_scheduled', billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: id, actor, data: { at: iso(i.currentPeriodEnd) } });
      await audit(trx, { actor, action: 'partner_addon_cancellation_scheduled', target: id, reason: why });
      return { status: 200, addOn: instanceShape(u) };
    });
    plans.invalidate?.();
    return out;
  }
  async function resume({ id, actor }) {
    if (!addOnsOn()) return off();
    return run(async (trx) => {
      const i = await trx('PartnerAddOnInstance').where({ id }).forUpdate().first();
      if (!i) refuse('not_found', 404);
      if (i.status !== 'active' || !i.cancelAtPeriodEnd || new Date(i.currentPeriodEnd) <= now()) refuse('nothing_to_resume', 409);
      const [u] = await trx('PartnerAddOnInstance').where({ id }).update({ cancelAtPeriodEnd: false, cancelReason: null, updatedAt: now() }).returning('*');
      await event(trx, { kind: 'addon_cancellation_withdrawn', billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: id, actor });
      return { status: 200, addOn: instanceShape(u) };
    });
  }

  // ── Lifecycle (called by the billing lifecycle run; same switches, same idempotency rules) ───────────────
  async function advance(trx, id, at, counts) {
    for (let step = 0; step < 6; step += 1) {
      const i = await trx('PartnerAddOnInstance').where({ id }).forUpdate().first();
      if (!i) return;
      const rules = (await policyAt(at, trx))?.rules;
      if (!rules) return;
      const version = await trx('PartnerAddOnVersion').where({ id: i.addOnVersionId }).first();
      const end = i.currentPeriodEnd ? new Date(i.currentPeriodEnd) : null;
      const move = async (to, patch, data = {}) => {
        if (!canMoveAddOn(i.status, to)) throw new Error(`add-on ${i.id}: ${i.status} → ${to} is not permitted`);
        await trx('PartnerAddOnInstance').where({ id: i.id, status: i.status }).update({ status: to, updatedAt: at, ...patch });
        await event(trx, { kind: `addon_${to}`, billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: i.id, actor: SYSTEM, data: { from: i.status, ...data } });
      };
      if (i.status === 'payment_pending') {
        const charge = await trx('PartnerCharge').where({ addOnInstanceId: i.id }).first();
        const invoice = charge?.invoiceId ? await trx('PartnerInvoice').where({ id: charge.invoiceId }).whereIn('status', ['issued', 'partially_paid']).forUpdate().first() : null;
        if (!invoice || !invoice.dueAt || addDays(invoice.dueAt, rules.graceDays) > at) return;
        await trx('PartnerInvoice').where({ id: invoice.id }).update({ lapsedAt: at, updatedAt: at });
        await move('expired', { endReason: 'never_paid' }, { invoiceId: invoice.id });
        await trx('PartnerAddOnOrder').where({ instanceId: i.id, status: 'pending' }).update({ status: 'expired', updatedAt: at });
        counts.addOnsExpired += 1;
        return;
      }
      if (i.status === 'active') {
        if (!end) return; // no end date: nothing to do, ever
        const recurring = version.billingModel === 'recurring' && i.source === 'purchase';
        const renewKey = `addon:${i.id}:renewal:${iso(end)}`;
        // A retired version is not renewed: the partner keeps what they paid for until it ends.
        if (recurring && version.renewalPolicy === 'renews' && version.status === 'approved' && !i.cancelAtPeriodEnd && at >= addDays(end, -rules.renewalLeadDays)) {
          const price = await priceOf(version.id, i.billingPeriod, end, trx);
          if (price && n(price.priceTzs) > 0 && !(await trx('PartnerCharge').where({ sourceKey: renewKey }).first())) {
            const account = await trx('PartnerBillingAccount').where({ id: i.billingAccountId }).forUpdate().first();
            const addOn = await trx('PartnerAddOn').where({ id: i.addOnId }).first();
            const next = periodEnd(end, i.billingPeriod, i.anchorDay);
            const { charge, created } = await createCharge(trx, { account, sourceType: 'addon_recurring', sourceKey: renewKey, addOnInstanceId: i.id, billingPeriod: i.billingPeriod, description: `TEST add-on: ${addOn.name}, ${i.billingPeriod} renewal`, periodStart: end, periodEndAt: next, quantity: i.quantity, unitPriceTzs: n(price.priceTzs), actor: SYSTEM });
            if (created) {
              counts.addOnRenewalCharges += 1;
              if (charge.status === 'waived') {
                await trx('PartnerAddOnInstance').where({ id: i.id }).update({ currentPeriodStart: end, currentPeriodEnd: next, updatedAt: at });
                await trx('PartnerCharge').where({ id: charge.id }).update({ appliedAt: at, updatedAt: at });
                await event(trx, { kind: 'addon_renewed', billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: i.id, actor: SYSTEM, data: { without: 'payment', periodEnd: iso(next) } });
                continue;
              }
              if (charge.status === 'pending') {
                let invoice = await draftInvoiceIn(trx, { account, chargeIds: [charge.id], actor: SYSTEM });
                if (flags.invoicing()) invoice = await issueIn(trx, invoice, SYSTEM);
                await notify(trx, { billingAccountId: i.billingAccountId, template: 'renewal_approaching', key: `addon:${i.id}:${iso(end)}`, payload: { addOnInstanceId: i.id, periodEnd: iso(end), invoiceId: invoice.id } });
              }
            }
          }
        }
        if (end > at) return;
        if (i.cancelAtPeriodEnd) { await move('cancelled', { endReason: 'cancelled_at_period_end' }, { at: iso(end) }); counts.addOnsEnded += 1; continue; }
        const renewal = recurring ? await trx('PartnerCharge').where({ sourceKey: renewKey }).first() : null;
        if (renewal && renewal.status !== 'cancelled') { await move('grace', { graceEndsAt: addDays(end, rules.graceDays) }, { graceEndsAt: iso(addDays(end, rules.graceDays)) }); continue; }
        await move('expired', { endReason: recurring ? 'nothing_to_renew' : 'duration_ended' }, { at: iso(end) });
        counts.addOnsExpired += 1;
        continue;
      }
      if (i.status === 'grace') {
        if (new Date(i.graceEndsAt) > at) return;
        const unpaid = await trx('PartnerCharge').where({ addOnInstanceId: i.id }).whereNull('appliedAt').whereNotNull('invoiceId').pluck('invoiceId');
        if (unpaid.length) await trx('PartnerInvoice').whereIn('id', unpaid).whereIn('status', ['issued', 'partially_paid']).whereNull('lapsedAt').update({ lapsedAt: at, updatedAt: at });
        await move('expired', { endReason: 'unpaid' }, { at: iso(i.graceEndsAt) });
        counts.addOnsExpired += 1;
        continue;
      }
      return;
    }
  }
  /** One pass over every add-on that can change. Each in its own transaction under a row lock; safe to repeat or to run twice at once. */
  async function advanceAll({ at = now(), instanceIds = null } = {}) {
    const counts = { addOns: 0, addOnRenewalCharges: 0, addOnsExpired: 0, addOnsEnded: 0, addOnFailures: 0 };
    if (!addOnsOn() || !flags.jobs()) return counts;
    let due = db('PartnerAddOnInstance').whereIn('status', HELD);
    if (Array.isArray(instanceIds)) due = due.whereIn('id', instanceIds);
    for (const id of (await due.select('id')).map(r => r.id)) {
      try {
        await db.transaction(async (trx) => {
          const locked = await trx('PartnerAddOnInstance').where({ id }).forUpdate().skipLocked().first('id');
          if (!locked) return;
          counts.addOns += 1;
          await advance(trx, id, at, counts);
        });
      } catch (err) {
        counts.addOnFailures += 1;
        logger.error?.(`[partner-addons] lifecycle failed add-on=${id}: ${err?.message || err}`);
      }
    }
    plans.invalidate?.();
    return counts;
  }

  // ── Reads ────────────────────────────────────────────────────────────────────────────────────────────────
  async function decorate(rows) {
    const [accounts, versions] = await Promise.all([
      accountViews(rows.map(r => r.billingAccountId)),
      rows.length ? db('PartnerAddOnVersion as v').join('PartnerAddOn as a', 'a.id', 'v.addOnId').whereIn('v.id', [...new Set(rows.map(r => r.addOnVersionId))]).select('v.id', 'v.version', 'v.kind', 'v.billingModel', 'a.key', 'a.name') : [],
    ]);
    const byVersion = new Map(versions.map(v => [v.id, { key: v.key, name: v.name, version: v.version, kind: v.kind, billingModel: v.billingModel }]));
    return rows.map(r => ({ partner: accounts.get(r.billingAccountId) || null, addOn: byVersion.get(r.addOnVersionId) || null }));
  }
  async function instances(f = {}) {
    if (!addOnsOn()) return off();
    let q = db('PartnerAddOnInstance');
    if (f.billingAccountId) q = q.where({ billingAccountId: f.billingAccountId });
    if (f.addOnId) q = q.where({ addOnId: f.addOnId });
    if (f.status) q = q.whereIn('status', String(f.status).split(',').slice(0, 6));
    const rows = await q.orderBy('createdAt', 'desc').limit(pageSize(f.limit));
    const extra = await decorate(rows);
    return { status: 200, isTestData: true, transitions: ADDON_TRANSITIONS, rows: rows.map((r, i) => ({ ...instanceShape(r), ...extra[i] })) };
  }
  async function orders(f = {}) {
    if (!addOnsOn()) return off();
    let q = db('PartnerAddOnOrder');
    if (f.billingAccountId) q = q.where({ billingAccountId: f.billingAccountId });
    if (f.status) q = q.whereIn('status', String(f.status).split(',').slice(0, 5));
    const rows = await q.orderBy('createdAt', 'desc').limit(pageSize(f.limit));
    const extra = await decorate(rows);
    return { status: 200, isTestData: true, rows: rows.map((o, i) => ({ id: o.id, billingAccountId: o.billingAccountId, addOnVersionId: o.addOnVersionId, instanceId: o.instanceId, quantity: o.quantity, billingPeriod: o.billingPeriod, unitPriceTzs: n(o.unitPriceTzs), status: o.status, invoiceId: o.invoiceId ?? null, orderedBy: o.orderedBy, orderedRole: o.orderedRole, createdAt: iso(o.createdAt), ...extra[i] })) };
  }
  async function events(f = {}) {
    if (!addOnsOn()) return off();
    let q = db('PartnerAddOnEvent');
    if (f.billingAccountId) q = q.where({ billingAccountId: f.billingAccountId });
    if (f.addOnId) q = q.where({ addOnId: f.addOnId });
    if (f.kind) q = q.where({ kind: f.kind });
    const rows = await q.orderBy('at', 'desc').limit(pageSize(f.limit));
    return { status: 200, isTestData: true, rows: rows.map(e => ({ id: e.id, at: iso(e.at), billingAccountId: e.billingAccountId ?? null, addOnId: e.addOnId ?? null, kind: e.kind, refType: e.refType ?? null, refId: e.refId ?? null, actorId: e.actorId ?? null, data: e.data ?? null })) };
  }
  /** What one partner could hold now: every published add-on for their type, with its prices and whether they are eligible. */
  async function availableFor({ subjectType, subjectId }) {
    if (!addOnsOn()) return off();
    const partnerType = PARTNER_TYPE_OF_SUBJECT_TYPE[subjectType];
    if (!partnerType) return fail('invalid_subject', 400);
    const at = now();
    const account = await db('PartnerBillingAccount').where({ subjectType, subjectId }).first();
    const versions = await db('PartnerAddOnVersion as v').join('PartnerAddOn as a', 'a.id', 'v.addOnId').where('v.status', 'approved').where('a.status', 'active')
      .where('v.effectiveFrom', '<=', at).where(b => b.whereNull('v.effectiveTo').orWhere('v.effectiveTo', '>', at)).whereRaw('? = ANY(a."partnerTypes")', [partnerType]).select('v.id');
    const resolved = await plans.resolve(subjectType, subjectId, { at });
    const held = account ? await db('PartnerAddOnInstance').where({ billingAccountId: account.id }).whereIn('status', HELD).select('addOnId', 'quantity', 'id', 'status') : [];
    const out = [];
    for (const { id } of versions) {
      const full = await versionFull(id);
      const ok = checkEligibility({ partnerType, addOn: full.addOn, version: full.version, eligibility: full.eligibility, dependencies: full.dependencies, plan: resolved?.plan ? { id: resolved.plan.id, rank: n(resolved.plan.rank) } : null, cohortIds: (resolved?.cohorts || []).map(c => c.id), held, quantity: full.version.minQuantity, at });
      const prices = await db('PartnerAddOnPrice').where({ addOnVersionId: id }).where('effectiveFrom', '<=', at).where(b => b.whereNull('effectiveTo').orWhere('effectiveTo', '>', at));
      out.push({
        addOn: addOnShape(full.addOn), version: versionShape(full.version), prices: prices.map(p => ({ billingPeriod: p.billingPeriod, priceTzs: n(p.priceTzs) })),
        forSale: ['recurring', 'one_time'].includes(full.version.billingModel) && prices.length > 0,
        eligible: ok.ok, reason: ok.ok ? null : ok.error, heldQuantity: held.filter(h => h.addOnId === full.addOn.id).reduce((s, h) => s + h.quantity, 0),
      });
    }
    return {
      status: 200, isTestData: true, onPlan: resolved?.plan ? { key: resolved.plan.key, isDefault: resolved.isDefaultPlan === true } : null,
      hasPaidSubscription: account ? Boolean(await db('PartnerSubscription').where({ billingAccountId: account.id }).whereIn('status', LIVE_SUBSCRIPTION_STATUSES).whereNotNull('billingPeriod').first('id')) : false,
      addOns: out,
    };
  }
  async function overview() {
    if (!addOnsOn()) return off();
    const [products, published, byStatus, pendingOrders] = await Promise.all([
      db('PartnerAddOn').count({ c: '*' }).first(), db('PartnerAddOnVersion').where({ status: 'approved' }).whereNull('effectiveTo').count({ c: '*' }).first(),
      db('PartnerAddOnInstance').select('status', 'source').count({ c: '*' }).groupBy('status', 'source'), db('PartnerAddOnOrder').where({ status: 'pending' }).count({ c: '*' }).first(),
    ]);
    const count = (pred) => byStatus.filter(pred).reduce((s, r) => s + n(r.c), 0);
    return {
      status: 200, isTestData: true, enforcement: false, products: n(products.c), publishedVersions: n(published.c), pendingOrders: n(pendingOrders.c),
      held: { purchased: count(r => LIVE_ADDON_STATES.includes(r.status) && r.source === 'purchase'), complimentary: count(r => LIVE_ADDON_STATES.includes(r.status) && r.source === 'complimentary'), promotional: count(r => LIVE_ADDON_STATES.includes(r.status) && r.source === 'promotional'), awaitingPayment: count(r => r.status === 'payment_pending'), inGrace: count(r => r.status === 'grace') },
    };
  }

  return {
    applyCharge, onChargeCancelled, advanceAll,
    catalogue, createAddOn, saveDraft, order, cancel, resume, instances, orders, events, availableFor, overview,
  };
}
