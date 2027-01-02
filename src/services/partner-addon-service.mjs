// Partner monetisation · P4b + P4b.1 Modular add-ons (docs/partner-addons-api.md; owner instructions 2026-12-03).
//
// TEST ONLY AND NON-ENFORCING. An add-on adds to what a partner is entitled to, whatever plan they are on,
// the free default plan included. It never restricts anything, never grants a role, an ACL scope, KYC standing
// or any operational permission, and nothing here charges a real partner: every add-on record is a test record
// (database checks), behind PARTNER_ADDONS (which needs PARTNER_BILLING).
//
// There is no second payment engine. Buying an add-on creates a PartnerCharge (source addon_recurring or
// addon_one_time) on a PartnerInvoice; it is paid through a payment notice, verified by one person and approved
// by another, and takes effect exactly once in that payment's transaction (partner-billing-service.mjs).
// Catalogue changes, prices, grants, extensions and early endings use the same two-person request engine.
//
// A purchase is refused when it could not deliver what it promises: a capability that is not built or is
// switched off, a benefit the partner already has, a limit that is already unlimited, or a quantity the system
// itself cannot hold (operational cap). Caps are never raised here.
import {
  ADDON_KINDS, SELLABLE_ADDON_KINDS, ADDON_PRICE_PERIODS, ADDON_TRANSITIONS, LIVE_ADDON_STATES, FULFILMENT_STATES, ELIGIBILITY_KINDS,
  normaliseAddOnVersion, checkEligibility, checkBenefit, isRedundant, canMoveAddOn, chargeSourceOf, pricePeriodOf,
} from '../shared/partner-addons.mjs';
import { PARTNER_TYPES, PARTNER_TYPE_OF_SUBJECT_TYPE, SUBJECT_TYPES, LIVE_SUBSCRIPTION_STATUSES, UNLIMITED } from '../shared/partner-plans.mjs';
import { periodEnd, addDays, eatDayOfMonth, tzs, unusedDays, unusedValue, priceCharge, invoiceTotals, decideCharge, PERIOD_MONTHS, BILLING_PERIODS, activationError } from '../shared/partner-billing.mjs';
import { partnerAddOnsOn, partnerAddOnsSelfServiceOn } from '../shared/feature-flags.mjs';
import { dateFilterError, parseDateFilter } from '../shared/date-filters.mjs';

const KEY = /^[a-z0-9_.]{2,80}$/;
const FAMILY_KEY = /^[a-z0-9_]{2,40}$/;
/** Held, or on its way to being held: counted for quantity limits and overlap. */
const HELD = ['scheduled', 'payment_pending', ...LIVE_ADDON_STATES];
const WAITING = ['scheduled', 'payment_pending'];
const PAID_SUB = ['active', 'past_due', 'grace'];
const rest = o => Object.fromEntries(Object.entries(o).filter(([k]) => !['ok', 'error'].includes(k)));

export function createPartnerAddOnService({ db, plans, billing, addOnsOn = partnerAddOnsOn, selfServiceOn = partnerAddOnsSelfServiceOn, env = process.env, logger = console, usage = () => null }) {
  // P4c: the usage service (created after this one) turns a started consumption pack into a pack balance, once.
  const packStarted = async (trx, instanceId) => {
    const u = usage();
    if (!u) return;
    const i = await trx('PartnerAddOnInstance').where({ id: instanceId }).first();
    const v = await trx('PartnerAddOnVersion').where({ id: i.addOnVersionId }).first();
    if (v.kind === 'consumption_pack') await u.onPackActivated(trx, i, v);
  };
  const meterRegistry = async (q) => {
    const has = await q.schema.hasTable('PartnerUsageMeter');
    if (!has) return [];
    const rows = await q('PartnerUsageMeter as m').select('m.key', 'm.partnerTypes', q.raw(`(SELECT v."implementationStatus" FROM "PartnerUsageMeterVersion" v WHERE v."meterId" = m.id AND v.status = 'approved' AND v."effectiveFrom" <= now() AND (v."effectiveTo" IS NULL OR v."effectiveTo" > now()) ORDER BY v.version DESC LIMIT 1) AS "implementationStatus"`));
    return rows;
  };
  const { audit, notify, run, refuse, fail, uid, iso, n, str, when, pageSize, policyAt, accountFrom, createCharge, draftOrJoin, issueIn, accountViews, flags, now, SYSTEM, findAccount, taxPolicyFor } = billing.internals;
  const off = () => fail('feature_disabled', 404);
  const event = (trx, e) => trx('PartnerAddOnEvent').insert({
    id: uid('pae'), at: now(), billingAccountId: e.billingAccountId ?? null, addOnId: e.addOnId ?? null, kind: e.kind, refType: e.refType ?? null,
    refId: e.refId ?? null, actorId: e.actor ?? null, dedupeKey: e.dedupeKey ?? null, data: e.data == null ? null : JSON.stringify(e.data),
  });

  const versionShape = v => ({
    id: v.id, addOnId: v.addOnId, version: v.version, status: v.status, implementationStatus: v.implementationStatus, kind: v.kind, grants: v.grants,
    mergeMethod: v.mergeMethod, billingModel: v.billingModel, billingPeriod: v.billingPeriod ?? null, billingAlignment: v.billingAlignment ?? 'independent',
    firstPeriodPolicy: v.firstPeriodPolicy ?? 'full_period', activationPolicy: v.activationPolicy, expiryPolicy: v.expiryPolicy,
    durationDays: v.durationDays ?? null, renewalPolicy: v.renewalPolicy, minQuantity: v.minQuantity, maxQuantity: v.maxQuantity, taxPolicyRef: v.taxPolicyRef ?? null,
    agreementRef: v.agreementRef ?? null, decisionRef: v.decisionRef ?? null, effectiveFrom: iso(v.effectiveFrom), effectiveTo: iso(v.effectiveTo), reason: v.reason ?? null,
    createdBy: v.createdBy, approvedBy: v.approvedBy ?? null, approvedAt: iso(v.approvedAt), isTest: true,
  });
  const addOnShape = a => ({ id: a.id, key: a.key, name: a.name, nameSw: a.nameSw ?? null, description: a.description ?? null, family: a.family, familyKey: a.familyKey ?? null, partnerTypes: a.partnerTypes, status: a.status });
  const instanceShape = i => ({
    id: i.id, billingAccountId: i.billingAccountId, addOnId: i.addOnId, addOnVersionId: i.addOnVersionId, status: i.status, source: i.source, quantity: i.quantity,
    pendingQuantity: i.pendingQuantity ?? null, billingPeriod: i.billingPeriod ?? null, alignedSubscriptionId: i.alignedSubscriptionId ?? null, aligned: Boolean(i.alignedSubscriptionId),
    startsAt: iso(i.startsAt), currentPeriodStart: iso(i.currentPeriodStart), currentPeriodEnd: iso(i.currentPeriodEnd), graceEndsAt: iso(i.graceEndsAt),
    cancelAtPeriodEnd: i.cancelAtPeriodEnd === true, cancelReason: i.cancelReason ?? null, endReason: i.endReason ?? null, invoiceId: i.invoiceId ?? null,
    requestId: i.requestId ?? null, agreementRef: i.agreementRef ?? null, createdAt: iso(i.createdAt),
    // A service is paid for and then delivered: two different facts.
    fulfilmentStatus: i.fulfilmentStatus ?? 'not_required', fulfilledAt: iso(i.fulfilledAt), fulfilledBy: i.fulfilledBy ?? null, fulfilmentNote: i.fulfilmentNote ?? null,
    redundantSince: iso(i.redundantSince), renewalStopped: i.renewalStopped === true, renewalStopReason: i.renewalStopReason ?? null, isTest: true,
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
  const instancesWithGrants = (q, accountId, statuses) => q('PartnerAddOnInstance as i').join('PartnerAddOnVersion as v', 'v.id', 'i.addOnVersionId')
    .where('i.billingAccountId', accountId).whereIn('i.status', statuses).select('i.*', 'v.grants', 'v.mergeMethod', 'v.billingModel', 'v.renewalPolicy', 'v.kind');
  /** The current value of every registered limit, and which features are on, from a resolved answer. */
  function viewOf(resolved) {
    const rows = resolved?.features || [];
    const byKey = new Map(rows.map(r => [r.key, r]));
    return {
      features: Object.fromEntries(rows.filter(r => r.type === 'boolean' && r.value === true).map(r => [r.key, true])),
      valueOf: k => (byKey.has(k) ? byKey.get(k).value : 0),
      sourcesOf: key => { const [, k] = key.split(':'); return byKey.get(k)?.source ?? null; },
    };
  }

  // ── Families (classifications, not products) ─────────────────────────────────────────────────────────────
  async function saveFamily({ key, name, nameSw, description, sortOrder, status, actor }) {
    if (!addOnsOn()) return off();
    if (typeof key !== 'string' || !FAMILY_KEY.test(key)) return fail('invalid_field', 400, { field: 'key' });
    const title = str(name, 80);
    if (!title) return fail('invalid_field', 400, { field: 'name' });
    if (status != null && !['active', 'retired'].includes(status)) return fail('invalid_field', 400, { field: 'status' });
    return run(async (trx) => {
      const before = await trx('PartnerAddOnFamily').where({ key }).forUpdate().first();
      const row = { name: title, nameSw: str(nameSw, 80), description: str(description, 300), sortOrder: Number.isInteger(sortOrder) ? sortOrder : (before?.sortOrder ?? 0), status: status ?? before?.status ?? 'active', updatedAt: now() };
      if (before) await trx('PartnerAddOnFamily').where({ key }).update(row);
      else await trx('PartnerAddOnFamily').insert({ key, ...row, createdBy: actor });
      await event(trx, { kind: before ? 'addon_family_updated' : 'addon_family_created', refType: 'addon_family', refId: key, actor, data: { name: title, status: row.status } });
      await audit(trx, { actor, action: before ? 'partner_addon_family_updated' : 'partner_addon_family_created', target: key, before: before ? { name: before.name, status: before.status } : null, after: { name: title, status: row.status } });
      return { status: before ? 200 : 201, family: { key, ...row, updatedAt: iso(row.updatedAt) } };
    });
  }

  // ── Catalogue (drafts are edited directly; nothing is sellable until a version is approved) ──────────────
  async function catalogue() {
    if (!addOnsOn()) return off();
    const at = now();
    const [families, addOns, versions, prices, eligibility, dependencies, held, registry] = await Promise.all([
      db('PartnerAddOnFamily').orderBy([{ column: 'sortOrder' }, { column: 'name' }]),
      db('PartnerAddOn').orderBy('key'), db('PartnerAddOnVersion').orderBy([{ column: 'addOnId' }, { column: 'version', order: 'desc' }]),
      db('PartnerAddOnPrice').orderBy('createdAt', 'desc'), db('PartnerAddOnEligibility'), db('PartnerAddOnDependency'),
      db('PartnerAddOnInstance').whereIn('status', LIVE_ADDON_STATES).select('addOnId').count({ c: '*' }).groupBy('addOnId'),
      db('PartnerFeature').select('*'),
    ]);
    const live = new Map(held.map(h => [h.addOnId, n(h.c)]));
    const byKey = new Map(registry.map(f => [f.key, f]));
    /** Why a version could not be delivered today, whoever asked: independent of any one partner. */
    const deliverable = (v) => {
      const keys = [...Object.keys(v.grants?.features || {}), ...Object.keys(v.grants?.limits || {})];
      const problems = keys.map((k) => {
        const f = byKey.get(k);
        if (!f || f.availability === 'planned') return { key: k, why: 'feature_not_built' };
        if (f.availability === 'partial') return { key: k, why: 'feature_partly_built' };
        if (f.releaseFlag && !['1', 'true', 'on', 'yes'].includes(String(env[f.releaseFlag] ?? '').trim().toLowerCase())) return { key: k, why: 'feature_switched_off', releaseFlag: f.releaseFlag };
        return null;
      }).filter(Boolean);
      return { deliverableNow: problems.length === 0, problems, caps: keys.filter(k => byKey.get(k)?.operationalCap != null).map(k => ({ key: k, cap: byKey.get(k).operationalCap })) };
    };
    return {
      status: 200, isTestData: true,
      allowed: { kinds: ADDON_KINDS, sellableKinds: SELLABLE_ADDON_KINDS, pricePeriods: [...ADDON_PRICE_PERIODS, 'initial_period'], partnerTypes: PARTNER_TYPES, eligibilityKinds: ELIGIBILITY_KINDS, fulfilmentStates: FULFILMENT_STATES, transitions: ADDON_TRANSITIONS, billingPeriods: BILLING_PERIODS },
      families: families.map(f => ({ key: f.key, name: f.name, nameSw: f.nameSw ?? null, description: f.description ?? null, sortOrder: f.sortOrder, status: f.status })),
      addOns: addOns.map(a => ({
        ...addOnShape(a), heldBy: live.get(a.id) || 0,
        versions: versions.filter(v => v.addOnId === a.id).map(v => ({
          ...versionShape(v), ...deliverable(v),
          inForce: v.status === 'approved' && new Date(v.effectiveFrom) <= at && (!v.effectiveTo || new Date(v.effectiveTo) > at),
          eligibility: eligibility.filter(e => e.addOnVersionId === v.id).map(e => ({ kind: e.kind, refId: e.refId ?? null, value: e.value ?? null, effect: e.effect })),
          dependencies: dependencies.filter(d => d.addOnVersionId === v.id).map(d => ({ kind: d.kind, otherAddOnId: d.otherAddOnId })),
          prices: prices.filter(p => p.addOnVersionId === v.id).map(p => ({ id: p.id, billingPeriod: p.billingPeriod, priceTzs: n(p.priceTzs), effectiveFrom: iso(p.effectiveFrom), effectiveTo: iso(p.effectiveTo), inForce: new Date(p.effectiveFrom) <= at && (!p.effectiveTo || new Date(p.effectiveTo) > at) })),
        })),
      })),
    };
  }
  async function familyFor(trx, familyKey) {
    if (familyKey == null || familyKey === '') return null;
    const f = await trx('PartnerAddOnFamily').where({ key: String(familyKey) }).first();
    if (!f || f.status !== 'active') refuse('invalid_field', 400, { field: 'familyKey' });
    return f.key;
  }
  async function createAddOn({ key, name, nameSw, description, family, familyKey, partnerTypes, actor }) {
    if (!addOnsOn()) return off();
    if (typeof key !== 'string' || !KEY.test(key)) return fail('invalid_field', 400, { field: 'key' });
    const title = str(name, 120);
    if (!title) return fail('invalid_field', 400, { field: 'name' });
    if (!Array.isArray(partnerTypes) || !partnerTypes.length || partnerTypes.some(t => !PARTNER_TYPES.includes(t))) return fail('invalid_field', 400, { field: 'partnerTypes', allowed: PARTNER_TYPES });
    return run(async (trx) => {
      const fam = await familyFor(trx, familyKey);
      const id = uid('pao');
      const rows = await trx('PartnerAddOn').insert({ id, key, name: title, nameSw: str(nameSw, 120), description: str(description, 500), family: str(family, 40) || 'other', familyKey: fam, partnerTypes: [...new Set(partnerTypes)], createdBy: actor }).onConflict('key').ignore().returning('*');
      if (!rows.length) refuse('addon_key_taken', 409);
      await event(trx, { kind: 'addon_created', addOnId: id, refType: 'addon', refId: id, actor, data: { key } });
      await audit(trx, { actor, action: 'partner_addon_created', target: id, after: { key, familyKey: fam, partnerTypes } });
      return { status: 201, addOn: addOnShape(rows[0]) };
    });
  }
  /** Name, description, family and whether the product is still offered. The key and the partner types never change. */
  async function updateAddOn({ id, name, nameSw, description, familyKey, status, actor }) {
    if (!addOnsOn()) return off();
    if (status != null && !['active', 'retired'].includes(status)) return fail('invalid_field', 400, { field: 'status' });
    return run(async (trx) => {
      const before = await trx('PartnerAddOn').where({ id }).forUpdate().first();
      if (!before) refuse('addon_not_found', 404);
      const patch = { updatedAt: now() };
      if (name !== undefined) { const t = str(name, 120); if (!t) refuse('invalid_field', 400, { field: 'name' }); patch.name = t; }
      if (nameSw !== undefined) patch.nameSw = str(nameSw, 120);
      if (description !== undefined) patch.description = str(description, 500);
      if (familyKey !== undefined) patch.familyKey = await familyFor(trx, familyKey);
      if (status != null) patch.status = status;
      const [row] = await trx('PartnerAddOn').where({ id }).update(patch).returning('*');
      await event(trx, { kind: 'addon_updated', addOnId: id, refType: 'addon', refId: id, actor, data: { fields: Object.keys(patch).filter(k => k !== 'updatedAt') } });
      await audit(trx, { actor, action: 'partner_addon_updated', target: id, before: addOnShape(before), after: addOnShape(row) });
      return { status: 200, addOn: addOnShape(row) };
    });
  }
  async function rulesFor(trx, addOn, body, actor) {
    const eligibility = (Array.isArray(body.eligibility) ? body.eligibility : []).map(e => (e && typeof e === 'object' ? { ...e } : e));
    const dependencies = Array.isArray(body.dependencies) ? body.dependencies : [];
    for (const [i, e] of eligibility.entries()) {
      const bad = () => refuse('invalid_addon_version', 400, { field: `eligibility.${i}` });
      if (!ELIGIBILITY_KINDS.includes(e?.kind) || !['allow', 'deny'].includes(e.effect ?? 'allow')) bad();
      if (e.kind === 'plan') { const p = await trx('PartnerPlan').where({ id: String(e.refId || '') }).first(); if (!p || !addOn.partnerTypes.includes(p.partnerType)) bad(); }
      if (e.kind === 'cohort' && !(await trx('PartnerCohort').where({ id: String(e.refId || '') }).first())) bad();
      if (e.kind === 'account') {
        // One partner, named by their billing account or as "subjectType:subjectId" (the account is opened if they have none).
        const [st, sid] = String(e.refId || '').includes(':') ? String(e.refId).split(':') : [];
        if (st && sid && SUBJECT_TYPES.includes(st)) e.refId = (await accountFrom(trx, { subjectType: st, subjectId: sid }, actor)).id;
        const a = await trx('PartnerBillingAccount').where({ id: String(e.refId || '') }).first();
        if (!a || !addOn.partnerTypes.includes(PARTNER_TYPE_OF_SUBJECT_TYPE[a.subjectType])) bad();
      }
      if (e.kind === 'requires_feature') {
        const f = await trx('PartnerFeature').where({ key: String(e.refId || '') }).first();
        if (!f || f.entitlementType !== 'boolean' || f.status !== 'active' || (e.effect ?? 'allow') !== 'allow' || addOn.partnerTypes.some(t => !f.partnerTypes.includes(t))) bad();
      }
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
      const norm = normaliseAddOnVersion(body, { registry, partnerTypes: addOn.partnerTypes, meters: await meterRegistry(trx) });
      if (norm.error) refuse(norm.error, 400, { field: norm.field, ...(norm.code ? { code: norm.code } : {}), ...(norm.hint ? { hint: norm.hint } : {}), ...(norm.allowed ? { allowed: norm.allowed } : {}) });
      // A limit sold above what the system can hold can never be delivered, whatever plan the buyer is on.
      const byKey = new Map(registry.map(f => [f.key, f]));
      for (const [k, amount] of Object.entries(norm.version.grants.limits)) {
        const cap = byKey.get(k).operationalCap;
        if (cap != null && amount > cap) refuse('addon_exceeds_operational_cap', 400, { key: k, cap, amount });
      }
      const rules = await rulesFor(trx, addOn, body, actor);
      const at = now();
      let id = versionId;
      if (id) {
        const existing = await trx('PartnerAddOnVersion').where({ id, addOnId: addOn.id }).forUpdate().first();
        if (!existing) refuse('addon_version_not_found', 404);
        if (existing.status !== 'draft') refuse('addon_version_not_draft', 409);
        // P5c gate (review R-12): what an approver is looking at must not move under them (the publish request locks this row too).
        if (await trx('PartnerFinancialRequest').where({ kind: 'addon_version_publish', status: 'pending' }).whereRaw(`payload->>'versionId' = ?`, [id]).first('id')) refuse('addon_version_under_review', 409);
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
      return { status: versionId ? 200 : 201, version: versionShape(saved), plannedFeatures: norm.planned, partialFeatures: norm.partial };
    });
  }

  // ── Can this account hold it, and would it get anything? ─────────────────────────────────────────────────
  /**
   * Eligibility (who may hold it) and benefit (would it deliver something new, within what the system can hold).
   * `excludeInstanceId`: when an order is being activated, its own pending row is not counted against it.
   */
  async function check(q, account, full, quantity, { excludeInstanceId = null, resolved = null } = {}) {
    const answer = resolved || await plans.resolve(account.subjectType, account.subjectId, { at: now() });
    const all = await instancesWithGrants(q, account.id, HELD);
    const others = all.filter(i => i.id !== excludeInstanceId);
    const view = viewOf(answer);
    const eligible = checkEligibility({
      partnerType: PARTNER_TYPE_OF_SUBJECT_TYPE[account.subjectType], addOn: full.addOn, version: full.version, eligibility: full.eligibility, dependencies: full.dependencies,
      plan: answer?.plan ? { id: answer.plan.id, rank: n(answer.plan.rank) } : null, cohortIds: (answer?.cohorts || []).map(c => c.id),
      held: others.map(i => ({ addOnId: i.addOnId, quantity: i.quantity })), quantity, at: now(), billingAccountId: account.id, features: view.features,
    });
    if (!eligible.ok) return eligible;
    const slim = i => ({ id: i.id, grants: i.grants, mergeMethod: i.mergeMethod, quantity: i.quantity });
    const hasLimits = Object.keys(full.version.grants?.limits || {}).length > 0;
    const baseView = hasLimits ? viewOf(await plans.resolve(account.subjectType, account.subjectId, { at: now(), withoutAddOns: true })) : null;
    return checkBenefit({
      version: full.version, quantity, registry: await q('PartnerFeature').select('*'), current: { features: view.features, limits: {} }, valueOf: view.valueOf,
      pending: others.filter(i => WAITING.includes(i.status)).map(slim), held: others.filter(i => LIVE_ADDON_STATES.includes(i.status)).map(slim),
      baseValueOf: baseView ? baseView.valueOf : null, sourcesOf: view.sourcesOf, env,
    });
  }

  // ── Approved changes (the P4 two-person request engine) ──────────────────────────────────────────────────
  const HANDLERS = {
    addon_version_publish: {
      async prepare(q, p) {
        // P5c gate (review R-12): the draft is locked while the request is filed or approved, as a draft edit locks it.
        await q('PartnerAddOnVersion').where({ id: String(p.versionId || '') }).forUpdate().first('id');
        const full = await versionFull(p.versionId, q);
        if (!full) refuse('addon_version_not_found', 404);
        const { version: v, addOn } = full;
        if (v.status !== 'draft') refuse('addon_version_not_draft', 409, { versionStatus: v.status });
        if (addOn.status !== 'active') refuse('addon_not_available', 409);
        // A metered add-on cannot be sold: metering, rating and reconciliation are a later phase.
        if (!SELLABLE_ADDON_KINDS.includes(v.kind)) refuse('addon_kind_not_supported', 409, { kind: v.kind });
        // The draft is checked again as it stands today: a feature may have been retired or become planned since.
        const norm = normaliseAddOnVersion(v, { registry: await q('PartnerFeature').select('*'), partnerTypes: addOn.partnerTypes, meters: await meterRegistry(q) });
        if (norm.error) refuse(norm.error, 409, { field: norm.field });
        if (norm.version.implementationStatus !== 'implemented') refuse('addon_not_implemented', 409, { plannedFeatures: norm.planned.filter(k => !norm.partial.includes(k)), partialFeatures: norm.partial });
        const from = when(p.effectiveFrom) ?? now();
        if (from === undefined) refuse('invalid_field', 400, { field: 'effectiveFrom' });
        return { payload: { versionId: v.id, effectiveFrom: iso(from), decisionRef: str(p.decisionRef, 300) }, summary: { title: `Publish TEST add-on ${addOn.name} v${v.version}`, addOn: addOn.key, kind: v.kind, billingModel: v.billingModel, billingAlignment: v.billingAlignment, grants: v.grants, mergeMethod: v.mergeMethod, effectiveFrom: iso(from) } };
      },
      async apply(trx, r, p, approver) {
        const v = await trx('PartnerAddOnVersion').where({ id: p.versionId }).forUpdate().first();
        // Whoever drafted the version does not approve it either, even when someone else asked for publication.
        if (v.createdBy === approver) refuse('cannot_approve_own_draft', 403);
        await trx('PartnerAddOnVersion').where({ addOnId: v.addOnId, status: 'approved' }).whereNull('effectiveTo').update({ effectiveTo: p.effectiveFrom, updatedAt: now() });
        await trx('PartnerAddOnVersion').where({ id: v.id }).update({ status: 'approved', effectiveFrom: p.effectiveFrom, approvedBy: approver, approvedAt: now(), requestId: r.id, reason: r.reason, decisionRef: p.decisionRef ?? v.decisionRef ?? null, updatedAt: now() });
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
        // "initial_period": the approved price of the first, shorter period of an add-on that follows the subscription.
        const allowed = v.billingModel === 'recurring' ? [...BILLING_PERIODS, ...(v.firstPeriodPolicy === 'initial_price' ? ['initial_period'] : [])] : ['one_time'];
        if (!allowed.includes(period)) refuse('invalid_field', 400, { field: 'billingPeriod', allowed });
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
      // P7.0 final integration §2: a complimentary or promotional add-on is a new commitment to the account.
      commitment: (q, prepared) => commitmentOf(q, prepared.payload),
      async prepare(q, p) {
        const full = await versionFull(p.addOnVersionId, q);
        if (!full) refuse('addon_version_not_found', 404);
        if (!['complimentary', 'promotional'].includes(p.source)) refuse('invalid_field', 400, { field: 'source', allowed: ['complimentary', 'promotional'] });
        const quantity = p.quantity ?? 1;
        const account = await findAccount(q, p);
        const ok = await check(q, account, full, quantity);
        if (!ok.ok) refuse(ok.error, 409, rest(ok));
        const starts = p.startsAt ? when(p.startsAt) : null;
        if (starts === undefined || (starts && starts > addDays(now(), 366))) refuse('invalid_field', 400, { field: 'startsAt' });
        const from = starts && starts > now() ? starts : now();
        const ends = p.endsAt ? when(p.endsAt) : full.version.durationDays ? addDays(from, full.version.durationDays) : null;
        if (ends === undefined || (ends && ends <= from)) refuse('invalid_field', 400, { field: 'endsAt' });
        // A promotion always ends; complimentary access may be open-ended.
        if (p.source === 'promotional' && !ends) refuse('invalid_field', 400, { field: 'endsAt', hint: 'A promotional add-on needs an end date.' });
        return { billingAccountId: account.id, payload: { billingAccountId: account.id, addOnVersionId: full.version.id, source: p.source, quantity, startsAt: iso(from), endsAt: ends ? iso(ends) : null, agreementRef: str(p.agreementRef, 200) }, summary: { title: `${p.source === 'promotional' ? 'Promotional' : 'Complimentary'} TEST add-on: ${full.addOn.name}`, addOn: full.addOn.key, quantity, startsAt: iso(from), endsAt: ends ? iso(ends) : null, grants: full.version.grants } };
      },
      async apply(trx, r, p, approver) {
        const full = await versionFull(p.addOnVersionId, trx);
        const account = await accountFrom(trx, { billingAccountId: p.billingAccountId }, approver);
        const ok = await check(trx, account, full, p.quantity);
        if (!ok.ok) refuse(ok.error, 409, rest(ok));
        const at = now();
        const start = p.startsAt && new Date(p.startsAt) > at ? new Date(p.startsAt) : at;
        const id = uid('pai');
        await trx('PartnerAddOnInstance').insert({
          id, billingAccountId: account.id, addOnId: full.addOn.id, addOnVersionId: full.version.id, status: 'active', source: p.source, quantity: p.quantity, startsAt: start,
          currentPeriodStart: start, currentPeriodEnd: p.endsAt, requestId: r.id, agreementRef: p.agreementRef, createdBy: r.requestedBy, isTest: true, createdAt: at, updatedAt: at,
          fulfilmentStatus: full.version.kind === 'professional_service' ? 'pending' : 'not_required',
        });
        await packStarted(trx, id);
        await event(trx, { kind: 'addon_granted', billingAccountId: account.id, addOnId: full.addOn.id, refType: 'addon_instance', refId: id, actor: approver, data: { source: p.source, quantity: p.quantity, startsAt: iso(start), endsAt: p.endsAt, requestedBy: r.requestedBy } });
        return { refType: 'addon_instance', refId: id };
      },
    },
    // More time on an add-on that has an end date, by approval (a promotion extended, a pack kept longer).
    addon_extend: {
      commitment: async (q, prepared) => {
        const inst = await q('PartnerAddOnInstance').where({ id: prepared.payload.instanceId }).first('billingAccountId', 'addOnVersionId');
        return inst ? commitmentOf(q, inst) : null;
      },
      async prepare(q, p) {
        const i = await q('PartnerAddOnInstance').where({ id: String(p.instanceId || '') }).first();
        if (!i) refuse('addon_instance_not_found', 404);
        if (!LIVE_ADDON_STATES.includes(i.status) || !i.currentPeriodEnd) refuse('addon_not_extendable', 409, { instanceStatus: i.status });
        if (!Number.isInteger(p.days) || p.days < 1 || p.days > 366) refuse('invalid_field', 400, { field: 'days' });
        const v = await q('PartnerAddOnVersion').where({ id: i.addOnVersionId }).first();
        // A recurring purchase is extended by renewing it, never by moving its date.
        if (i.source === 'purchase' && v.billingModel === 'recurring') refuse('addon_not_extendable', 409, { hint: 'A recurring add-on is renewed, not extended.' });
        return { billingAccountId: i.billingAccountId, payload: { instanceId: i.id, days: p.days }, summary: { title: 'Extend a TEST add-on', days: p.days, currentPeriodEnd: iso(i.currentPeriodEnd), newPeriodEnd: iso(addDays(i.currentPeriodEnd, p.days)) } };
      },
      async apply(trx, r, p, approver) {
        const i = await trx('PartnerAddOnInstance').where({ id: p.instanceId }).forUpdate().first();
        if (!LIVE_ADDON_STATES.includes(i.status) || !i.currentPeriodEnd) refuse('addon_not_extendable', 409);
        const end = addDays(i.currentPeriodEnd, p.days);
        await trx('PartnerAddOnInstance').where({ id: i.id }).update({ currentPeriodEnd: end, updatedAt: now() });
        if (usage()) await trx('PartnerUsagePack').where({ addOnInstanceId: i.id }).whereIn('status', ['active', 'exhausted']).update({ expiresAt: end, updatedAt: now() });
        await event(trx, { kind: 'addon_extended', billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: i.id, actor: approver, data: { days: p.days, from: iso(i.currentPeriodEnd), to: iso(end), requestedBy: r.requestedBy } });
        return { refType: 'addon_instance', refId: i.id, currentPeriodEnd: iso(end) };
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
        await unusedReview(trx, i, at, 'ended_by_approval');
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

  /** Paid time left on a bought add-on is never dropped: a person reviews a credit. One review per add-on and reason. */
  async function unusedReview(trx, i, at, reason) {
    if (i.source !== 'purchase' || !i.currentPeriodEnd || new Date(i.currentPeriodEnd) <= at) return false;
    const paid = await trx('PartnerCharge').where({ addOnInstanceId: i.id }).whereNotNull('appliedAt').orderBy('appliedAt', 'desc').first();
    const days = unusedDays(i.currentPeriodStart, i.currentPeriodEnd, at);
    const rows = await trx('PartnerBillingEvent').insert({
      id: uid('pbe'), at, billingAccountId: i.billingAccountId, kind: 'unused_prepaid_review', refType: 'addon_instance', refId: i.id, actorId: SYSTEM, dedupeKey: `unused_prepaid:${i.id}:${reason}`,
      data: JSON.stringify({ daysLeft: days.left, daysInPeriod: days.total, paidTzs: paid ? n(paid.grossTzs) : 0, suggestedCreditTzs: paid ? unusedValue(n(paid.grossTzs), days) : 0, addOn: true, reason }),
    }).onConflict('dedupeKey').ignore().returning('id');
    return rows.length > 0;
  }

  // ── Orders (a purchase intent; nothing is active until it is paid) ───────────────────────────────────────
  /**
   * Order an add-on for a billing account. No paid subscription is needed for an add-on with its own billing dates.
   * An add-on that follows the subscription needs one: it starts at the next renewal on the same invoice
   * (future_activation), or now for an approved first-period price (initial_price). No period is ever shortened silently.
   */
  // P7.0 L-2: a partner's own commercial action re-reads billing authority inside the transaction (after the lock); admin
  // actions pass no guard and are unchanged.
  async function authorisedIn(trx, authorize) {
    const denied = typeof authorize === 'function' ? await authorize(trx) : null;
    if (denied) refuse(denied.error, denied.status || 409);
  }
  // P7.0 final integration §2 (30 Dec 2026): an admin who orders or early-renews an add-on for a gym owner is held to the
  // owner's billing authority (plans.commitmentAuthority, under the account lock and the gym billing-owner locks). A
  // usage-only pack accepts usage-scoped authority (OD-1); anything that grants an entitlement needs full authority.
  const commitmentGuard = (account, versionRow) => trx => (typeof plans?.commitmentAuthority === 'function'
    ? plans.commitmentAuthority(account.subjectType, account.subjectId, { usageOnly: usageOnlyVersionRow(versionRow), trx })
    : { error: 'billing_authority_unavailable', status: 409 });
  async function commitmentOf(q, { billingAccountId, addOnVersionId }) {
    const account = await q('PartnerBillingAccount').where({ id: billingAccountId }).first('subjectType', 'subjectId');
    const version = await q('PartnerAddOnVersion').where({ id: addOnVersionId }).first('kind', 'grants');
    if (!account || !version) return null;
    return { subjectType: account.subjectType, subjectId: account.subjectId, usageOnly: usageOnlyVersionRow(version) };
  }
  async function order({ subjectType, subjectId, billingAccountId = null, addOnVersionId, quantity = 1, billingPeriod = null, startsAt = null, actor, role, authorize = null }) {
    if (!addOnsOn()) return off();
    if (role !== 'admin' && !selfServiceOn()) return fail('self_service_disabled', 409);
    const out = await run(async (trx) => {
      const account = await accountFrom(trx, { billingAccountId, subjectType, subjectId }, actor);
      await authorisedIn(trx, typeof authorize === 'function' ? authorize : commitmentGuard(account, await trx('PartnerAddOnVersion').where({ id: addOnVersionId }).first('kind', 'grants')));
      const policy = await policyAt(now(), trx);
      if (!policy) refuse('billing_policy_missing', 409);
      const full = await versionFull(addOnVersionId, trx);
      if (!full) refuse('addon_version_not_found', 404);
      const v = full.version;
      if (!['recurring', 'one_time'].includes(v.billingModel)) refuse('addon_not_for_sale', 409, { billingModel: v.billingModel, hint: 'A complimentary or promotional add-on is granted by approval.' });
      const ok = await check(trx, account, full, quantity);
      if (!ok.ok) refuse(ok.error, 409, rest(ok));
      const at = now();
      const aligned = v.billingAlignment === 'subscription';
      const sub = aligned ? await trx('PartnerSubscription').where({ billingAccountId: account.id }).whereIn('status', PAID_SUB).whereNotNull('billingPeriod').forUpdate().first() : null;
      if (aligned && (!sub || sub.cancelAtPeriodEnd)) refuse('subscription_required', 409, { hint: 'This add-on renews with a paid subscription. A partner without one can hold add-ons that have their own billing dates.' });
      const start = startsAt ? when(startsAt) : null;
      if (start === undefined || (start && (start <= at || start > addDays(at, 366))) || (aligned && start)) refuse('invalid_field', 400, { field: 'startsAt' });
      const period = aligned ? sub.billingPeriod : pricePeriodOf(v, billingPeriod);
      const price = await priceOf(v.id, period, at, trx);
      if (!price) refuse('price_not_set', 409, { addOnVersionId: v.id, billingPeriod: period });
      const id = uid('pai');
      const orderId = uid('paor');
      const base = { id, billingAccountId: account.id, addOnId: full.addOn.id, addOnVersionId: v.id, source: 'purchase', quantity, billingPeriod: period, agreementRef: v.agreementRef, createdBy: actor, isTest: true, createdAt: at, updatedAt: at, alignedSubscriptionId: sub?.id ?? null, fulfilmentStatus: v.kind === 'professional_service' ? 'pending' : 'not_required' };
      const orderRow = { id: orderId, billingAccountId: account.id, addOnVersionId: v.id, instanceId: id, quantity, billingPeriod: period, unitPriceTzs: n(price.priceTzs), status: 'pending', orderedBy: actor, orderedRole: role === 'admin' ? 'admin' : 'partner', isTest: true, createdAt: at, updatedAt: at };

      if (aligned && v.firstPeriodPolicy === 'future_activation') {
        // Nothing is charged today: the add-on is raised with the subscription's next renewal, on that invoice.
        await trx('PartnerAddOnInstance').insert({ ...base, status: 'scheduled', startsAt: sub.currentPeriodEnd });
        await trx('PartnerAddOnOrder').insert(orderRow);
        await event(trx, { kind: 'addon_ordered', billingAccountId: account.id, addOnId: full.addOn.id, refType: 'addon_instance', refId: id, actor, data: { orderId, quantity, billingPeriod: period, aligned: true, startsAt: iso(sub.currentPeriodEnd), role } });
        await audit(trx, { actor, action: 'partner_addon_ordered', target: id, after: { addOn: full.addOn.key, quantity, aligned: true, startsAt: iso(sub.currentPeriodEnd) } });
        return { status: 201, order: { id: orderId, status: 'pending', quantity, billingPeriod: period, unitPriceTzs: n(price.priceTzs) }, addOn: instanceShape(await trx('PartnerAddOnInstance').where({ id }).first()), charge: null, invoice: null, held: false, startsAt: iso(sub.currentPeriodEnd), firstPeriod: 'starts_at_next_renewal' };
      }
      // An approved first-period price for the time left in the subscription's period, or a full independent period.
      const first = aligned ? await priceOf(v.id, 'initial_period', at, trx) : price;
      if (!first) refuse('price_not_set', 409, { addOnVersionId: v.id, billingPeriod: 'initial_period' });
      await trx('PartnerAddOnInstance').insert({ ...base, status: 'payment_pending', startsAt: start });
      const { charge } = await createCharge(trx, {
        account, sourceType: chargeSourceOf(v), sourceKey: `addon:${id}:activation`, addOnInstanceId: id, billingPeriod: period === 'one_time' ? null : period,
        description: `TEST add-on: ${full.addOn.name}${period === 'one_time' ? '' : aligned ? ', first period' : `, ${period}`}`, quantity, unitPriceTzs: n(first.priceTzs), actor,
        ...(aligned ? { periodStart: at, periodEndAt: sub.currentPeriodEnd } : {}),
      });
      await trx('PartnerAddOnOrder').insert({ ...orderRow, unitPriceTzs: n(first.priceTzs), chargeId: charge.id });
      await event(trx, { kind: 'addon_ordered', billingAccountId: account.id, addOnId: full.addOn.id, refType: 'addon_instance', refId: id, actor, data: { orderId, quantity, billingPeriod: period, chargeStatus: charge.status, role, aligned } });
      await audit(trx, { actor, action: 'partner_addon_ordered', target: id, after: { addOn: full.addOn.key, quantity, billingPeriod: period, chargeStatus: charge.status } });
      let invoice = null; let joined = false; let autoIssue = null;
      if (charge.status === 'waived') {
        await activate(trx, await trx('PartnerAddOnInstance').where({ id }).first(), v, charge, null, actor);
      } else if (charge.status === 'pending') {
        ({ invoice, joined } = await draftOrJoin(trx, { account, chargeIds: [charge.id], actor }));
        await trx('PartnerAddOnOrder').where({ id: orderId }).update({ invoiceId: invoice.id });
        // P6.1 §5: a partner's own standard order (published add-on, approved price, nothing discretionary) is issued at
        // once when PARTNER_BILLING_STANDARD_AUTO_ISSUE is on (off). Packs and services take the same path.
        if (role === 'partner' && typeof billing.internals.issueIfStandard === 'function') ({ invoice, ...autoIssue } = await billing.internals.issueIfStandard(trx, invoice, { actor, joined }));
      }
      return {
        status: 201, order: { id: orderId, status: charge.status === 'waived' ? 'fulfilled' : 'pending', quantity, billingPeriod: period, unitPriceTzs: n(first.priceTzs) },
        addOn: instanceShape(await trx('PartnerAddOnInstance').where({ id }).first()), charge: billing.shapes.chargeShape(await trx('PartnerCharge').where({ id: charge.id }).first()),
        invoice: invoice ? billing.shapes.invoiceShape(invoice, at) : null, joinedExistingDraft: joined, held: charge.status === 'held', ...(autoIssue ? { autoIssue } : {}),
      };
    });
    plans.invalidate?.();
    return out;
  }
  /** The moment an add-on starts (payment approved, or nothing to pay): its period, exactly once. */
  async function activate(trx, instance, version, charge, invoice, actor) {
    if (!canMoveAddOn(instance.status, 'active')) throw activationError('addon_not_awaiting_payment', `add-on ${instance.id} is ${instance.status}; it cannot be activated`);
    const at = now();
    // What was true when it was ordered may not be true now: the promise is checked again before it starts.
    const account = await trx('PartnerBillingAccount').where({ id: instance.billingAccountId }).first();
    const full = await versionFull(version.id, trx);
    const still = await check(trx, account, full, instance.quantity, { excludeInstanceId: instance.id });
    if (!still.ok && !['addon_not_available'].includes(still.error)) throw activationError(still.error, `add-on ${instance.id} can no longer deliver its benefit: ${still.error}`);
    const recurring = version.billingModel === 'recurring';
    const aligned = Boolean(instance.alignedSubscriptionId);
    const asked = instance.startsAt ? new Date(instance.startsAt) : null;
    let start; let end; let anchorDay = null;
    if (aligned) {
      // The subscription's dates: the first paid period (initial price) or the renewal period it was raised with.
      start = charge.periodStart && new Date(charge.periodStart) > at ? new Date(charge.periodStart) : at;
      end = charge.periodEnd;
    } else {
      start = asked && asked > at ? asked : at;
      anchorDay = recurring ? eatDayOfMonth(start) : null;
      end = recurring ? periodEnd(start, instance.billingPeriod, anchorDay) : version.expiryPolicy === 'after_days' ? addDays(start, version.durationDays) : null;
    }
    await trx('PartnerAddOnInstance').where({ id: instance.id }).update({
      status: 'active', currentPeriodStart: start, currentPeriodEnd: end, anchorDay, invoiceId: invoice?.id ?? null, updatedAt: at,
      fulfilmentStatus: version.kind === 'professional_service' ? 'pending' : 'not_required',
    });
    await trx('PartnerCharge').where({ id: charge.id }).update({ appliedAt: at, periodStart: start, periodEnd: end, updatedAt: at });
    await trx('PartnerAddOnOrder').where({ instanceId: instance.id, status: 'pending' }).update({ status: 'fulfilled', invoiceId: invoice?.id ?? null, updatedAt: at });
    await packStarted(trx, instance.id);
    await event(trx, { kind: 'addon_activated', billingAccountId: instance.billingAccountId, addOnId: instance.addOnId, refType: 'addon_instance', refId: instance.id, actor, data: { invoiceId: invoice?.id ?? null, chargeId: charge.id, periodStart: iso(start), periodEnd: iso(end) } });
    await notify(trx, { billingAccountId: instance.billingAccountId, template: 'subscription_changed', key: `addon_activated:${instance.id}`, payload: { addOnInstanceId: instance.id, change: 'addon_activated' } });
  }
  /** Called by the billing engine inside the payment's transaction when an invoice with an add-on charge is settled. */
  async function applyCharge(trx, charge, invoice, actor) {
    const instance = await trx('PartnerAddOnInstance').where({ id: charge.addOnInstanceId }).forUpdate().first();
    if (!instance) throw activationError('addon_missing', `add-on ${charge.addOnInstanceId} of charge ${charge.id} is missing`);
    const version = await trx('PartnerAddOnVersion').where({ id: instance.addOnVersionId }).first();
    if (instance.status === 'payment_pending') return activate(trx, instance, version, charge, invoice, actor);
    if (!LIVE_ADDON_STATES.includes(instance.status)) throw activationError('addon_not_live', `add-on ${instance.id} is ${instance.status}; a renewal cannot be applied`);
    // A renewal, early or late: the next period is added to the end of the paid one. A booked lower quantity takes effect with it.
    const at = now();
    const patch = { status: 'active', currentPeriodEnd: charge.periodEnd, graceEndsAt: null, invoiceId: invoice.id, ...(new Date(charge.periodStart) <= at ? { currentPeriodStart: charge.periodStart } : {}), updatedAt: at };
    // A booked lower quantity takes effect when the period it was charged for begins, never before (see advance()).
    if (instance.pendingQuantity && charge.quantity === instance.pendingQuantity && new Date(charge.periodStart) <= at) Object.assign(patch, { quantity: instance.pendingQuantity, pendingQuantity: null });
    await trx('PartnerAddOnInstance').where({ id: instance.id }).update(patch);
    await trx('PartnerCharge').where({ id: charge.id }).update({ appliedAt: at, updatedAt: at });
    await event(trx, { kind: 'addon_renewed', billingAccountId: instance.billingAccountId, addOnId: instance.addOnId, refType: 'addon_instance', refId: instance.id, actor, data: { invoiceId: invoice.id, chargeId: charge.id, periodEnd: iso(charge.periodEnd), quantity: patch.quantity ?? instance.quantity } });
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
  /**
   * Called by the billing lifecycle while it raises a subscription's renewal: the charges of the add-ons that follow
   * that subscription, for the same period, so they go on the same invoice. Returns the ids of charges still to pay.
   */
  async function raiseAlignedCharges(trx, { subscription, account, periodStart, periodEndAt, actor }) {
    if (!addOnsOn()) return [];
    const rows = await instancesWithGrants(trx, account.id, ['scheduled', 'active']).where('i.alignedSubscriptionId', subscription.id).forUpdate();
    const toInvoice = [];
    const at = now();
    for (const i of rows) {
      const scheduled = i.status === 'scheduled';
      if (!scheduled && (i.cancelAtPeriodEnd || i.renewalStopped)) continue;
      const version = await trx('PartnerAddOnVersion').where({ id: i.addOnVersionId }).first();
      // A retired version is not renewed; a scheduled one that was retired before it started is withdrawn.
      if (version.status !== 'approved') {
        if (scheduled) { await trx('PartnerAddOnInstance').where({ id: i.id }).update({ status: 'cancelled', endReason: 'version_retired', updatedAt: at }); await trx('PartnerAddOnOrder').where({ instanceId: i.id, status: 'pending' }).update({ status: 'cancelled', updatedAt: at }); }
        continue;
      }
      const price = await priceOf(version.id, subscription.billingPeriod, periodStart, trx);
      if (!price) continue;
      const addOn = await trx('PartnerAddOn').where({ id: i.addOnId }).first();
      const quantity = i.pendingQuantity || i.quantity;
      const key = scheduled ? `addon:${i.id}:activation` : `addon:${i.id}:renewal:${iso(periodStart)}`;
      const { charge, created } = await createCharge(trx, { account, sourceType: 'addon_recurring', sourceKey: key, addOnInstanceId: i.id, billingPeriod: subscription.billingPeriod, description: `TEST add-on: ${addOn.name}, ${subscription.billingPeriod}${scheduled ? '' : ' renewal'}`, periodStart, periodEndAt, quantity, unitPriceTzs: n(price.priceTzs), actor });
      if (!created) continue;
      if (scheduled) {
        await trx('PartnerAddOnInstance').where({ id: i.id }).update({ status: 'payment_pending', updatedAt: at });
        await trx('PartnerAddOnOrder').where({ instanceId: i.id, status: 'pending' }).update({ chargeId: charge.id, updatedAt: at });
      }
      if (charge.status === 'waived') {
        if (scheduled) await activate(trx, await trx('PartnerAddOnInstance').where({ id: i.id }).first(), version, { ...charge, periodStart, periodEnd: periodEndAt }, null, actor);
        else { await trx('PartnerAddOnInstance').where({ id: i.id }).update({ currentPeriodEnd: periodEndAt, updatedAt: at }); await trx('PartnerCharge').where({ id: charge.id }).update({ appliedAt: at, updatedAt: at }); }
      } else if (charge.status === 'pending') toInvoice.push(charge.id);
    }
    return toInvoice;
  }
  /** Withdraw an order that has not been paid (its invoice still a draft), or book the end of a recurring add-on for the period end. */
  async function cancel({ id, reason, actor, billingAccountId = null, authorize = null }) {
    if (!addOnsOn()) return off();
    const why = str(reason);
    if (!why || why.length < 5) return fail('reason_required', 400);
    const out = await run(async (trx) => {
      const i = await trx('PartnerAddOnInstance').where({ id }).forUpdate().first();
      if (!i || (billingAccountId && i.billingAccountId !== billingAccountId)) refuse('not_found', 404);
      await authorisedIn(trx, authorize);
      const at = now();
      if (i.status === 'scheduled') {
        await trx('PartnerAddOnInstance').where({ id }).update({ status: 'cancelled', endReason: 'order_withdrawn', cancelReason: why, updatedAt: at });
        await trx('PartnerAddOnOrder').where({ instanceId: id, status: 'pending' }).update({ status: 'cancelled', updatedAt: at });
        await event(trx, { kind: 'addon_cancelled', billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: id, actor, data: { reason: 'order_withdrawn' } });
        return { status: 200, addOn: instanceShape(await trx('PartnerAddOnInstance').where({ id }).first()) };
      }
      if (i.status === 'payment_pending') {
        const charge = await trx('PartnerCharge').where({ addOnInstanceId: i.id }).orderBy('createdAt').first();
        const invoice = charge?.invoiceId ? await trx('PartnerInvoice').where({ id: charge.invoiceId }).forUpdate().first() : null;
        if (invoice && invoice.status !== 'draft') refuse('invoice_open', 409, { invoiceId: invoice.id, hint: 'Void the invoice by request first.' });
        if (invoice) {
          // Only this add-on's line leaves the draft; anything else on a consolidated draft stays, and its totals are redone.
          await trx('PartnerInvoiceLine').where({ invoiceId: invoice.id, chargeId: charge.id }).delete();
          const left = await trx('PartnerInvoiceLine').where({ invoiceId: invoice.id });
          await trx('PartnerCharge').where({ id: charge.id }).update({ status: 'cancelled', statusReason: 'order_withdrawn', invoiceId: null, updatedAt: at });
          if (!left.length) await trx('PartnerInvoice').where({ id: invoice.id }).delete();
          else {
            const sum = k => left.reduce((s, l) => s + n(l[k]), 0);
            await trx('PartnerInvoice').where({ id: invoice.id }).update({ subtotalTzs: left.reduce((s, l) => s + l.quantity * n(l.unitPriceTzs), 0), discountTzs: sum('discountTzs'), netTzs: sum('netTzs'), taxTzs: sum('taxTzs'), totalTzs: sum('grossTzs'), updatedAt: at });
          }
        }
        if (charge) await trx('PartnerCharge').where({ id: charge.id }).whereIn('status', ['pending', 'held', 'invoiced']).update({ status: 'cancelled', statusReason: 'order_withdrawn', invoiceId: null, updatedAt: at });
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
  async function resume({ id, actor, billingAccountId = null, authorize = null }) {
    if (!addOnsOn()) return off();
    return run(async (trx) => {
      const i = await trx('PartnerAddOnInstance').where({ id }).forUpdate().first();
      if (!i || (billingAccountId && i.billingAccountId !== billingAccountId)) refuse('not_found', 404);
      // Withdrawing a booked end renews a commitment (re-review M-2): the same authority as the partner's own (H-1: only a
      // function from FitFlex code replaces the check).
      await authorisedIn(trx, typeof authorize === 'function' ? authorize : commitmentGuard(await trx('PartnerBillingAccount').where({ id: i.billingAccountId }).first('subjectType', 'subjectId'), await trx('PartnerAddOnVersion').where({ id: i.addOnVersionId }).first('kind', 'grants')));
      if (i.status !== 'active' || !i.cancelAtPeriodEnd || new Date(i.currentPeriodEnd) <= now()) refuse('nothing_to_resume', 409);
      const [u] = await trx('PartnerAddOnInstance').where({ id }).update({ cancelAtPeriodEnd: false, cancelReason: null, updatedAt: now() }).returning('*');
      await event(trx, { kind: 'addon_cancellation_withdrawn', billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: id, actor });
      return { status: 200, addOn: instanceShape(u) };
    });
  }
  /**
   * A lower quantity from the next renewal on (null clears it). What was paid for stays until then; nothing is
   * shortened or refunded. More capacity is a new order, which is checked against eligibility, caps and price.
   */
  async function changeQuantity({ id, quantity, actor, billingAccountId = null, authorize = null }) {
    if (!addOnsOn()) return off();
    return run(async (trx) => {
      const i = await trx('PartnerAddOnInstance').where({ id }).forUpdate().first();
      if (!i || (billingAccountId && i.billingAccountId !== billingAccountId)) refuse('not_found', 404);
      await authorisedIn(trx, authorize);
      const v = await trx('PartnerAddOnVersion').where({ id: i.addOnVersionId }).first();
      if (i.status !== 'active' || i.source !== 'purchase' || v.billingModel !== 'recurring') refuse('quantity_not_changeable', 409, { instanceStatus: i.status });
      if (quantity == null) {
        const [u] = await trx('PartnerAddOnInstance').where({ id }).update({ pendingQuantity: null, updatedAt: now() }).returning('*');
        await event(trx, { kind: 'addon_quantity_change_cleared', billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: id, actor });
        return { status: 200, addOn: instanceShape(u) };
      }
      if (!Number.isInteger(quantity) || quantity < 1) refuse('invalid_quantity', 400, { min: v.minQuantity, max: v.maxQuantity });
      if (quantity > i.quantity) refuse('use_order_for_increase', 409, { hint: 'More capacity is a new order.' });
      if (quantity === i.quantity) refuse('no_change', 400);
      if (quantity < v.minQuantity) refuse('invalid_quantity', 409, { min: v.minQuantity, max: v.maxQuantity });
      const [u] = await trx('PartnerAddOnInstance').where({ id }).update({ pendingQuantity: quantity, updatedAt: now() }).returning('*');
      await event(trx, { kind: 'addon_quantity_reduction_scheduled', billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: id, actor, data: { from: i.quantity, to: quantity, at: iso(i.currentPeriodEnd) } });
      await audit(trx, { actor, action: 'partner_addon_quantity_change_scheduled', target: id, before: { quantity: i.quantity }, after: { pendingQuantity: quantity, effectiveAt: iso(i.currentPeriodEnd) } });
      return { status: 200, addOn: instanceShape(u), effectiveAt: iso(i.currentPeriodEnd) };
    });
  }
  /** A professional service: whether it has been DELIVERED, which is not whether it has been paid for. */
  async function setFulfilment({ id, status, note, actor }) {
    if (!addOnsOn()) return off();
    if (!['in_progress', 'delivered', 'cancelled', 'pending'].includes(status)) return fail('invalid_field', 400, { field: 'status', allowed: ['pending', 'in_progress', 'delivered', 'cancelled'] });
    const text = str(note, 500);
    if ((status === 'delivered' || status === 'cancelled') && (!text || text.length < 5)) return fail('reason_required', 400);
    return run(async (trx) => {
      const i = await trx('PartnerAddOnInstance').where({ id }).forUpdate().first();
      if (!i) refuse('not_found', 404);
      if (i.fulfilmentStatus === 'not_required') refuse('fulfilment_not_applicable', 409);
      // Nothing is delivered for an order that has not been paid.
      if (!LIVE_ADDON_STATES.includes(i.status) && status !== 'cancelled') refuse('addon_not_live', 409, { instanceStatus: i.status });
      if (i.fulfilmentStatus === 'delivered') refuse('already_delivered', 409);
      const at = now();
      const [u] = await trx('PartnerAddOnInstance').where({ id }).update({ fulfilmentStatus: status, fulfilmentNote: text, ...(status === 'delivered' ? { fulfilledAt: at, fulfilledBy: actor } : {}), updatedAt: at }).returning('*');
      await event(trx, { kind: `addon_fulfilment_${status}`, billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: id, actor, data: { from: i.fulfilmentStatus, note: text } });
      await audit(trx, { actor, action: 'partner_addon_fulfilment_updated', target: id, before: { fulfilmentStatus: i.fulfilmentStatus }, after: { fulfilmentStatus: status }, reason: text });
      return { status: 200, addOn: instanceShape(u) };
    });
  }
  /** Pay for the next period now (early renewal): the same renewal charge the run would raise later, never a second one. */
  async function renewNow({ id, actor, billingAccountId = null, authorize = null }) {
    if (!addOnsOn()) return off();
    const out = await run(async (trx) => {
      const i = await trx('PartnerAddOnInstance').where({ id }).forUpdate().first();
      if (!i || (billingAccountId && i.billingAccountId !== billingAccountId)) refuse('not_found', 404);
      await authorisedIn(trx, typeof authorize === 'function' ? authorize : commitmentGuard(await trx('PartnerBillingAccount').where({ id: i.billingAccountId }).first('subjectType', 'subjectId'), await trx('PartnerAddOnVersion').where({ id: i.addOnVersionId }).first('kind', 'grants')));
      const v = await trx('PartnerAddOnVersion').where({ id: i.addOnVersionId }).first();
      if (i.status !== 'active' || i.source !== 'purchase' || v.billingModel !== 'recurring' || i.cancelAtPeriodEnd || i.renewalStopped) refuse('not_renewable', 409, { instanceStatus: i.status });
      if (i.alignedSubscriptionId) refuse('renews_with_subscription', 409);
      if (v.status !== 'approved') refuse('addon_not_available', 409);
      const made = await raiseRenewal(trx, i, v, actor);
      if (!made.charge) refuse('price_not_set', 409);
      return { status: made.created ? 201 : 200, alreadyRaised: !made.created, addOn: instanceShape(await trx('PartnerAddOnInstance').where({ id }).first()), charge: billing.shapes.chargeShape(await trx('PartnerCharge').where({ id: made.charge.id }).first()), invoice: made.invoice ? billing.shapes.invoiceShape(made.invoice, now()) : null };
    });
    plans.invalidate?.();
    return out;
  }
  /** The one renewal charge of an independent recurring add-on for the period after `currentPeriodEnd`. */
  async function raiseRenewal(trx, i, version, actor, counts = null) {
    const end = new Date(i.currentPeriodEnd);
    const renewKey = `addon:${i.id}:renewal:${iso(end)}`;
    const existing = await trx('PartnerCharge').where({ sourceKey: renewKey }).first();
    if (existing) return { charge: existing, created: false, invoice: existing.invoiceId ? await trx('PartnerInvoice').where({ id: existing.invoiceId }).first() : null };
    const price = await priceOf(version.id, i.billingPeriod, end, trx);
    if (!price || n(price.priceTzs) <= 0) return { charge: null, created: false, invoice: null };
    const account = await trx('PartnerBillingAccount').where({ id: i.billingAccountId }).forUpdate().first();
    const addOn = await trx('PartnerAddOn').where({ id: i.addOnId }).first();
    const next = periodEnd(end, i.billingPeriod, i.anchorDay);
    const { charge, created } = await createCharge(trx, { account, sourceType: 'addon_recurring', sourceKey: renewKey, addOnInstanceId: i.id, billingPeriod: i.billingPeriod, description: `TEST add-on: ${addOn.name}, ${i.billingPeriod} renewal`, periodStart: end, periodEndAt: next, quantity: i.pendingQuantity || i.quantity, unitPriceTzs: n(price.priceTzs), actor });
    let invoice = null;
    if (created) {
      if (counts) counts.addOnRenewalCharges += 1;
      if (charge.status === 'waived') {
        // Only the end moves: a start date in the future would hide the add-on until then.
        await trx('PartnerAddOnInstance').where({ id: i.id }).update({ currentPeriodEnd: next, updatedAt: now() });
        await trx('PartnerCharge').where({ id: charge.id }).update({ appliedAt: now(), updatedAt: now() });
        await event(trx, { kind: 'addon_renewed', billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: i.id, actor: SYSTEM, data: { without: 'payment', periodEnd: iso(next) } });
      } else if (charge.status === 'pending') {
        ({ invoice } = await draftOrJoin(trx, { account, chargeIds: [charge.id], actor }));
        if (flags.invoicing() && actor === SYSTEM) invoice = await issueIn(trx, invoice, SYSTEM);
        await notify(trx, { billingAccountId: i.billingAccountId, template: 'renewal_approaching', key: `addon:${i.id}:${iso(end)}`, payload: { addOnInstanceId: i.id, periodEnd: iso(end), invoiceId: invoice.id } });
      }
    }
    return { charge, created, invoice, waived: charge.status === 'waived' };
  }

  /**
   * After an upgrade the partner has a NEW subscription. Add-ons that follow the subscription move to it: a scheduled one
   * starts at its next renewal; a paid one keeps running to the new period end and renews with it from then on. Nothing
   * is shortened and nothing is charged here; the move is recorded. (Charging the difference needs proration: not built.)
   */
  async function realign(trx, accountId, at, actor) {
    const rows = await trx('PartnerAddOnInstance').where({ billingAccountId: accountId }).whereNotNull('alignedSubscriptionId').whereIn('status', ['scheduled', ...LIVE_ADDON_STATES]).forUpdate();
    if (!rows.length) return 0;
    const live = await trx('PartnerSubscription').where({ billingAccountId: accountId }).whereIn('status', PAID_SUB).whereNotNull('billingPeriod').first();
    if (!live) return 0;
    let moved = 0;
    for (const i of rows) {
      if (i.alignedSubscriptionId === live.id) continue;
      const old = await trx('PartnerSubscription').where({ id: i.alignedSubscriptionId }).first();
      if (old && LIVE_SUBSCRIPTION_STATUSES.includes(old.status)) continue;
      const patch = { alignedSubscriptionId: live.id, billingPeriod: live.billingPeriod, updatedAt: at };
      if (i.status === 'scheduled') patch.startsAt = live.currentPeriodEnd;
      else if (i.currentPeriodEnd && new Date(live.currentPeriodEnd) > new Date(i.currentPeriodEnd)) patch.currentPeriodEnd = live.currentPeriodEnd;
      await trx('PartnerAddOnInstance').where({ id: i.id }).update(patch);
      await event(trx, { kind: 'addon_realigned', billingAccountId: accountId, addOnId: i.addOnId, refType: 'addon_instance', refId: i.id, actor, data: { fromSubscriptionId: i.alignedSubscriptionId, toSubscriptionId: live.id, periodEndBefore: iso(i.currentPeriodEnd), periodEndAfter: iso(patch.currentPeriodEnd ?? i.currentPeriodEnd), startsAt: iso(patch.startsAt ?? i.startsAt) } });
      moved += 1;
    }
    return moved;
  }

  // ── Redundancy after a plan change ───────────────────────────────────────────────────────────────────────
  /**
   * After a plan starts or changes: which bought add-ons does the base plan now cover entirely? They are identified
   * and explained; under the approved policy their NEXT renewal is stopped; what was paid is kept to the end of the
   * period and a credit review is raised. Nothing is cancelled, and complimentary, promotional and protected benefits
   * are never touched.
   */
  async function reviewRedundancy({ billingAccountId, actor = SYSTEM }) {
    if (!addOnsOn()) return { status: 200, redundant: [] };
    const account = await db('PartnerBillingAccount').where({ id: billingAccountId }).first();
    if (!account) return fail('billing_account_not_found', 404);
    const at = now();
    const base = await plans.resolve(account.subjectType, account.subjectId, { at, withoutAddOns: true });
    const view = viewOf(base);
    const policy = await policyAt(at);
    const stop = (policy?.rules?.redundantAddOnRenewal ?? 'stop_at_period_end') === 'stop_at_period_end';
    const out = await run(async (trx) => {
      await realign(trx, account.id, at, actor);
      const rows = await instancesWithGrants(trx, account.id, LIVE_ADDON_STATES).forUpdate();
      const found = [];
      for (const i of rows) {
        const redundant = isRedundant(i, { features: view.features }, view.valueOf);
        if (!redundant) {
          if (i.redundantSince) await trx('PartnerAddOnInstance').where({ id: i.id }).update({ redundantSince: null, ...(i.renewalStopReason === 'redundant_after_plan_change' ? { renewalStopped: false, renewalStopReason: null } : {}), updatedAt: at });
          continue;
        }
        const bought = i.source === 'purchase';
        const stopping = bought && stop && i.billingModel === 'recurring';
        if (!i.redundantSince) {
          await trx('PartnerAddOnInstance').where({ id: i.id }).update({ redundantSince: at, ...(stopping ? { renewalStopped: true, renewalStopReason: 'redundant_after_plan_change' } : {}), updatedAt: at });
          await event(trx, { kind: 'addon_redundant', billingAccountId: account.id, addOnId: i.addOnId, refType: 'addon_instance', refId: i.id, actor, data: { coveredByPlan: base.plan?.key ?? null, source: i.source, renewalStopped: stopping, keptUntil: iso(i.currentPeriodEnd) } });
          if (bought) await unusedReview(trx, i, at, 'redundant_after_plan_change');
        }
        found.push({ instanceId: i.id, addOnId: i.addOnId, source: i.source, coveredByPlan: base.plan?.key ?? null, keptUntil: iso(i.currentPeriodEnd), renewalStopped: stopping || i.renewalStopped === true, cancelled: false });
      }
      return { status: 200, redundant: found, policy: stop ? 'stop_at_period_end' : 'keep' };
    });
    plans.invalidate?.();
    return out;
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
      const sub = i.alignedSubscriptionId ? await trx('PartnerSubscription').where({ id: i.alignedSubscriptionId }).first() : null;
      const move = async (to, patch, data = {}) => {
        if (!canMoveAddOn(i.status, to)) throw new Error(`add-on ${i.id}: ${i.status} → ${to} is not permitted`);
        await trx('PartnerAddOnInstance').where({ id: i.id, status: i.status }).update({ status: to, updatedAt: at, ...patch });
        await event(trx, { kind: `addon_${to}`, billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: i.id, actor: SYSTEM, data: { from: i.status, ...data } });
      };
      if (i.status === 'scheduled') {
        // Waiting for the subscription's renewal. If that subscription is gone, there is nothing to start with.
        if (sub && LIVE_SUBSCRIPTION_STATUSES.includes(sub.status) && !sub.cancelAtPeriodEnd) return;
        await move('cancelled', { endReason: 'subscription_ended' });
        await trx('PartnerAddOnOrder').where({ instanceId: i.id, status: 'pending' }).update({ status: 'cancelled', updatedAt: at });
        counts.addOnsEnded += 1;
        return;
      }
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
        if (i.pendingQuantity) {
          // The renewal charged at the lower quantity has been settled and its period has begun: the reduction takes effect.
          const settled = await trx('PartnerCharge').where({ addOnInstanceId: i.id, quantity: i.pendingQuantity }).where('sourceKey', 'like', '%:renewal:%').whereNotNull('appliedAt').where('periodStart', '<=', at).first('id', 'periodStart');
          if (settled) {
            await trx('PartnerAddOnInstance').where({ id: i.id }).update({ quantity: i.pendingQuantity, pendingQuantity: null, currentPeriodStart: settled.periodStart, updatedAt: at });
            await event(trx, { kind: 'addon_quantity_reduced', billingAccountId: i.billingAccountId, addOnId: i.addOnId, refType: 'addon_instance', refId: i.id, actor: SYSTEM, dedupeKey: `addon_quantity:${i.id}:${iso(settled.periodStart)}`, data: { from: i.quantity, to: i.pendingQuantity, at: iso(settled.periodStart) } });
            continue;
          }
        }
        if (!end) return; // no end date: nothing to do, ever
        const recurring = version.billingModel === 'recurring' && i.source === 'purchase';
        const renewKey = `addon:${i.id}:renewal:${iso(end)}`;
        const ending = i.cancelAtPeriodEnd || i.renewalStopped;
        // Independent dates: its own renewal. An add-on that follows the subscription is raised with the subscription's renewal.
        // A retired version is not renewed: the partner keeps what they paid for until it ends.
        if (recurring && !sub && !i.alignedSubscriptionId && version.renewalPolicy === 'renews' && version.status === 'approved' && !ending && at >= addDays(end, -rules.renewalLeadDays)) {
          const made = await raiseRenewal(trx, i, version, SYSTEM, counts);
          if (made.created && made.waived) continue;
        }
        if (end > at) return;
        if (i.cancelAtPeriodEnd) { await move('cancelled', { endReason: 'cancelled_at_period_end' }, { at: iso(end) }); counts.addOnsEnded += 1; continue; }
        if (i.renewalStopped) { await move('cancelled', { endReason: i.renewalStopReason || 'renewal_stopped' }, { at: iso(end) }); counts.addOnsEnded += 1; continue; }
        if (i.alignedSubscriptionId && (!sub || !LIVE_SUBSCRIPTION_STATUSES.includes(sub.status))) { await move('expired', { endReason: 'subscription_ended' }, { at: iso(end) }); counts.addOnsExpired += 1; continue; }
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

  // ── Simulator: entitlements and price of a proposed basket. Writes nothing. ──────────────────────────────
  /**
   * @param input { subjectType, subjectId, planVersionId? (a current or proposed base plan), items: [{ addOnVersionId, quantity?, billingPeriod? }],
   *                at? (activation date), billingPeriod? (of the base plan) }
   * No row is inserted or changed: no account, charge, invoice, order or event. `createsObligation` is always false.
   */
  /**
   * P4c instruction 1 §3: is this basket of add-ons dearer than simply moving to the next plan tier that already gives
   * the same? Compares the base plan's price plus the recurring add-ons with the next higher-ranked published plan of
   * the same partner type (same billing period), and checks that the next tier covers every gain of the basket. An
   * uneconomic basket is flagged for staff, never refused, and nothing is shown to partners as an upgrade prompt.
   */
  async function compareWithNextTier({ partnerType, subjectType, subjectId, date, billingPeriod, base, recurringAddOnNetTzs, gains }) {
    if (!gains.length && !recurringAddOnNetTzs) return null;
    const priceAt = async versionId => (versionId ? db('PartnerPlanPrice').where({ planVersionId: versionId, billingPeriod }).where('effectiveFrom', '<=', date).where(b => b.whereNull('effectiveTo').orWhere('effectiveTo', '>', date)).orderBy('effectiveFrom', 'desc').first() : null);
    // The rank of the plan being compared (the previewed plan when one is given, else the partner's own).
    const baseRow = base.versionId ? await db('PartnerPlanVersion as v').join('PartnerPlan as p', 'p.id', 'v.planId').where('v.id', base.versionId).first('p.rank') : null;
    const rank = n(baseRow?.rank ?? base.plan?.rank);
    // The next tier is the lowest-ranked higher plan that can be bought for this billing period (has a price in force).
    const higher = await db('PartnerPlan as p').join('PartnerPlanVersion as v', 'v.planId', 'p.id').where({ 'p.partnerType': partnerType, 'v.status': 'approved' })
      .where('p.rank', '>', rank).where('v.effectiveFrom', '<=', date).where(b => b.whereNull('v.effectiveTo').orWhere('v.effectiveTo', '>', date))
      .orderBy([{ column: 'p.rank' }, { column: 'v.version', order: 'desc' }]).select('p.id as planId', 'p.key', 'p.name', 'p.rank', 'v.id as versionId');
    if (!higher.length) return { available: false, reason: 'no_higher_tier' };
    let next = null; let nextPrice = null;
    for (const h of higher) { const pp = await priceAt(h.versionId); if (pp) { next = h; nextPrice = pp; break; } }
    if (!next) return { available: false, reason: 'next_tier_price_not_set' };
    const basePrice = await priceAt(base.versionId);
    const tier = await plans.resolve(subjectType, subjectId, { at: date, previewVersionId: next.versionId, withoutAddOns: true });
    const byKey = new Map((tier.features || []).map(f => [f.key, f.value]));
    const covers = v => (typeof v === 'boolean' ? v : v === UNLIMITED);
    const uncovered = gains.filter((g) => {
      const t = byKey.get(g.key);
      if (g.type === 'boolean') return g.after === true && t !== true;
      if (t === UNLIMITED) return false;
      return !(Number.isInteger(t) && (g.after === UNLIMITED ? covers(t) : t >= g.after));
    }).map(g => g.key);
    const withAddOns = n(basePrice?.priceTzs) + recurringAddOnNetTzs;
    const nextTzs = n(nextPrice.priceTzs);
    return {
      available: true, plan: { key: next.key, name: next.name, rank: n(next.rank) }, billingPeriod,
      basePlanTzs: n(basePrice?.priceTzs), recurringAddOnsTzs: recurringAddOnNetTzs, withAddOnsTzs: withAddOns, nextTierTzs: nextTzs,
      coversBasket: uncovered.length === 0, notCovered: uncovered,
      uneconomic: uncovered.length === 0 && withAddOns >= nextTzs,
      note: 'Net amounts before tax, TEST prices. Flagged for staff review only; nothing is refused or shown to partners as an upgrade prompt.',
    };
  }
  async function simulate({ subjectType, subjectId, planVersionId = null, items = [], at = null, billingPeriod = 'monthly', asPartner = false }) {
    if (!addOnsOn()) return off();
    const partnerType = PARTNER_TYPE_OF_SUBJECT_TYPE[subjectType];
    if (!partnerType || typeof subjectId !== 'string') return fail('invalid_subject', 400);
    if (!Array.isArray(items) || items.length > 30) return fail('invalid_field', 400, { field: 'items' });
    const date = at ? when(at) : now();
    if (!date) return fail('invalid_field', 400, { field: 'at' });
    if (!BILLING_PERIODS.includes(billingPeriod)) return fail('invalid_field', 400, { field: 'billingPeriod' });
    const account = await db('PartnerBillingAccount').where({ subjectType, subjectId }).first();
    const current = await plans.resolve(subjectType, subjectId, { at: date });
    if (current?.error) return current;
    const before = planVersionId ? await plans.resolve(subjectType, subjectId, { at: date, previewVersionId: planVersionId }) : current;
    if (before?.error) return fail(before.error, before.status || 404);
    const registry = await db('PartnerFeature').select('*');
    const tax = account ? await taxPolicyFor(account, date) : null;
    const noTax = { treatment: 'not_registered', rateBps: 0, pricesIncludeTax: false, level: 'line', rounding: 'half_up' };
    const heldRows = account ? await instancesWithGrants(db, account.id, HELD) : [];
    const view = viewOf(before);
    // The base plan alone (no add-ons): what a raise is judged against, and what would make a held add-on unnecessary.
    const baseOnly = await plans.resolve(subjectType, subjectId, { at: date, previewVersionId: planVersionId || null, withoutAddOns: true });
    const baseView = viewOf(baseOnly);
    const simPlan = planVersionId ? await db('PartnerPlanVersion as v').join('PartnerPlan as p', 'p.id', 'v.planId').where('v.id', planVersionId).first('p.key', 'p.name', 'p.isDefault') : null;
    const accepted = []; const lines = []; const results = [];
    for (const [index, item] of items.entries()) {
      const full = await versionFull(item?.addOnVersionId);
      if (!full) { results.push({ index, addOnVersionId: item?.addOnVersionId ?? null, ok: false, error: 'addon_version_not_found' }); continue; }
      const quantity = item.quantity ?? full.version.minQuantity;
      const pending = [...heldRows.filter(i => WAITING.includes(i.status)), ...accepted].map(i => ({ id: i.id, grants: i.grants, mergeMethod: i.mergeMethod, quantity: i.quantity }));
      const held = [...heldRows, ...accepted].map(i => ({ addOnId: i.addOnId, quantity: i.quantity }));
      let verdict = checkEligibility({ partnerType, addOn: full.addOn, version: full.version, eligibility: full.eligibility, dependencies: full.dependencies, plan: before.plan ? { id: before.plan.id, rank: n(before.plan.rank) } : null, cohortIds: (before.cohorts || []).map(c => c.id), held, quantity, at: date, billingAccountId: account?.id ?? null, features: view.features });
      if (verdict.ok) verdict = checkBenefit({ version: full.version, quantity, registry, current: { features: view.features, limits: {} }, valueOf: view.valueOf, pending, held: heldRows.filter(i => LIVE_ADDON_STATES.includes(i.status)).map(i => ({ id: i.id, grants: i.grants, mergeMethod: i.mergeMethod, quantity: i.quantity })), baseValueOf: baseView.valueOf, sourcesOf: view.sourcesOf, env });
      const sold = ['recurring', 'one_time'].includes(full.version.billingModel);
      const aligned = full.version.billingAlignment === 'subscription';
      const period = aligned ? billingPeriod : pricePeriodOf(full.version, item.billingPeriod);
      const price = sold ? await priceOf(full.version.id, period, date) : null;
      const decision = decideCharge({ chargeKind: 'addon', terms: before.commercialTerms || [], conflicts: before.conflicts || [] });
      const priced = price ? priceCharge({ quantity, unitPriceTzs: n(price.priceTzs), discountPercent: decision.outcome === 'waived' ? 100 : decision.discountPercent, policy: tax || noTax }) : null;
      const kindOfFailure = !verdict.ok ? (['addon_already_included', 'addon_already_unlimited', 'addon_overlaps_pending'].includes(verdict.error) ? 'redundant' : ['addon_dependency_missing', 'addon_incompatible', 'addon_feature_required'].includes(verdict.error) ? 'dependency' : verdict.error === 'addon_exceeds_operational_cap' ? 'operational_cap' : verdict.error === 'addon_not_deliverable' ? 'not_deliverable' : 'eligibility') : null;
      results.push({
        index, addOn: { id: full.addOn.id, key: full.addOn.key, name: full.addOn.name }, version: full.version.version, quantity, billingPeriod: period, aligned,
        ok: verdict.ok, ...(verdict.ok ? { partlyIncluded: verdict.partlyIncluded } : { error: verdict.error, problem: kindOfFailure, detail: rest(verdict) }),
        pricing: !sold ? { model: full.version.billingModel, charged: false } : !price ? { error: 'price_not_set' } : { unitPriceTzs: n(price.priceTzs), ...priced, recurring: full.version.billingModel === 'recurring', outcome: decision.outcome, reason: decision.reason, decidedBy: decision.decidedBy },
      });
      if (!verdict.ok) continue;
      accepted.push({ id: `sim_${index}`, addOnId: full.addOn.id, addOnKey: full.addOn.key, quantity, grants: full.version.grants, mergeMethod: full.version.mergeMethod });
      if (sold && price) lines.push({ description: full.addOn.name, recurring: full.version.billingModel === 'recurring', quantity, unitPriceTzs: n(price.priceTzs), discountTzs: priced.discountTzs, netTzs: priced.netTzs, taxTzs: priced.taxTzs, grossTzs: priced.grossTzs });
    }
    // The base plan's own price, when a plan is being simulated.
    let planLine = null;
    if (planVersionId) {
      const pp = await db('PartnerPlanPrice').where({ planVersionId, billingPeriod }).where('effectiveFrom', '<=', date).where(b => b.whereNull('effectiveTo').orWhere('effectiveTo', '>', date)).orderBy('effectiveFrom', 'desc').first();
      if (pp) {
        const decision = decideCharge({ chargeKind: 'plan', terms: before.commercialTerms || [], conflicts: before.conflicts || [] });
        const priced = priceCharge({ quantity: 1, unitPriceTzs: n(pp.priceTzs), discountPercent: decision.outcome === 'waived' ? 100 : decision.discountPercent, policy: tax || noTax });
        planLine = { description: `${before.plan?.name ?? 'Plan'} (${billingPeriod})`, recurring: true, quantity: 1, unitPriceTzs: n(pp.priceTzs), discountTzs: priced.discountTzs, netTzs: priced.netTzs, taxTzs: priced.taxTzs, grossTzs: priced.grossTzs, outcome: decision.outcome };
      }
    }
    const after = accepted.length ? await plans.resolve(subjectType, subjectId, { at: date, previewVersionId: planVersionId || null, extraAddOns: accepted }) : before;
    const rowsOf = r => new Map((r.features || []).map(f => [f.key, f]));
    const b = rowsOf(before); const a = rowsOf(after); const c = rowsOf(current);
    const entitlements = [...a.values()].map(f => ({
      key: f.key, name: f.nameEn, type: f.type, unit: f.unit ?? null,
      current: c.get(f.key)?.value ?? null, before: b.get(f.key)?.value ?? null, after: f.value, unlimited: f.unlimited === true,
      changed: (b.get(f.key)?.value ?? null) !== f.value, added: f.type === 'limit' && Number.isInteger(f.value) && Number.isInteger(b.get(f.key)?.value) && f.value !== UNLIMITED && b.get(f.key).value !== UNLIMITED ? f.value - b.get(f.key).value : null,
      sourceBefore: b.get(f.key)?.source ?? null, sourceAfter: f.source, steps: after.addOnSteps?.[`${f.type === 'boolean' ? 'feature' : 'limit'}:${f.key}`] ?? [],
      operationalCap: registry.find(x => x.key === f.key)?.operationalCap ?? null,
    }));
    // Add-ons already held that the simulated base plan would make unnecessary.
    const redundantHeld = heldRows.filter(i => LIVE_ADDON_STATES.includes(i.status) && isRedundant(i, { features: baseView.features }, baseView.valueOf)).map(i => ({ instanceId: i.id, addOnId: i.addOnId, source: i.source, keptUntil: iso(i.currentPeriodEnd) }));
    const all = [...(planLine ? [planLine] : []), ...lines];
    const totals = all.length ? invoiceTotals(all.map(l => ({ quantity: l.quantity, unitPriceTzs: l.unitPriceTzs, discountTzs: l.discountTzs, netTzs: l.netTzs, taxTzs: l.taxTzs, grossTzs: l.grossTzs })), tax || noTax) : { subtotalTzs: 0, discountTzs: 0, netTzs: 0, taxTzs: 0, totalTzs: 0 };
    const sumOf = pred => all.filter(pred).reduce((s, l) => s + l.netTzs, 0);
    // Everything this partner has been promised: protected price terms, a protected plan, protected capabilities and limits.
    const promised = new Map();
    for (const t of (before.commercialTerms || []).filter(x => x.protected)) promised.set(t.arrangementId, { arrangementId: t.arrangementId, kind: t.kind });
    if (before.planSource?.source === 'arrangement' && before.planSource.id && (await db('PartnerCommercialArrangement').where({ id: before.planSource.id }).first('protected'))?.protected === true) promised.set(before.planSource.id, { arrangementId: before.planSource.id, kind: 'plan_grant' });
    for (const f of (before.features || [])) if (f.source?.source === 'arrangement' && f.source.protected && !promised.has(f.source.id)) promised.set(f.source.id, { arrangementId: f.source.id, kind: 'feature_grant' });
    const protectedOnes = [...promised.values()];
    const nextTier = asPartner ? undefined : await compareWithNextTier({ partnerType, subjectType, subjectId, date, billingPeriod, base: planVersionId ? { versionId: planVersionId, plan: before.plan } : { versionId: current.version?.id ?? null, plan: current.plan },
      recurringAddOnNetTzs: lines.filter(l => l.recurring).reduce((x, l) => x + l.netTzs, 0), gains: entitlements.filter(e => e.changed) });
    return {
      status: 200, isTestData: true, createsObligation: false, simulated: true, at: iso(date), nextTier,
      partner: { subjectType, subjectId, partnerType, hasBillingAccount: Boolean(account) },
      plan: { current: current.plan ? { key: current.plan.key, name: current.plan.name, isDefault: current.isDefaultPlan === true } : null, simulated: simPlan ? { key: simPlan.key, name: simPlan.name, isDefault: simPlan.isDefault === true, source: 'simulated' } : before.plan ? { key: before.plan.key, name: before.plan.name, isDefault: before.isDefaultPlan === true, source: before.planSource?.source ?? null } : null },
      items: results, entitlements: asPartner ? entitlements.filter(e => e.changed) : entitlements,
      redundantHeld, protectedCommitments: protectedOnes, commercialTerms: (before.commercialTerms || []).map(t => ({ arrangementId: t.arrangementId, kind: t.kind, percent: t.terms?.percent ?? null, charges: t.terms?.charges ?? [], protected: t.protected === true })),
      pricing: {
        tax: tax ? { jurisdiction: tax.jurisdiction, treatment: tax.treatment, rateBps: tax.rateBps, pricesIncludeTax: tax.pricesIncludeTax, testConfiguration: true } : null,
        taxNote: tax ? null : 'No test tax configuration applies to this partner: amounts are shown without tax, and nothing could be charged.',
        recurringNetTzs: sumOf(l => l.recurring), oneTimeNetTzs: sumOf(l => !l.recurring),
        // Each line keeps its description; its amounts are the ones the totals were worked out with.
        estimatedInvoice: { ...totals, lines: all.map((l, i) => ({ ...l, ...(totals.lines?.[i] ? { netTzs: totals.lines[i].netTzs, taxTzs: totals.lines[i].taxTzs, grossTzs: totals.lines[i].grossTzs } : {}) })), note: 'An estimate. Nothing has been charged, invoiced or reserved.' },
      },
    };
  }

  // ── Reads ────────────────────────────────────────────────────────────────────────────────────────────────
  async function accountIds(f) {
    if (f.billingAccountId) return [f.billingAccountId];
    if (!f.partnerType && !f.subjectType && !f.subjectId && !f.cohortId) return null;
    let q = db('PartnerBillingAccount as a').select('a.id');
    const st = f.subjectType || (f.partnerType ? SUBJECT_TYPES.find(s => PARTNER_TYPE_OF_SUBJECT_TYPE[s] === f.partnerType) : null);
    if (st) q = q.where('a.subjectType', st);
    if (f.subjectId) q = q.where('a.subjectId', f.subjectId);
    if (f.cohortId) q = q.whereIn('a.id', db('PartnerCohortMember').where({ cohortId: f.cohortId }).select('billingAccountId'));
    return (await q).map(r => r.id);
  }
  const scoped = (q, ids, col = 'billingAccountId') => (ids ? q.whereIn(col, ids.length ? ids : ['-']) : q);
  async function decorate(rows) {
    const [accounts, versions] = await Promise.all([
      accountViews(rows.map(r => r.billingAccountId)),
      rows.length ? db('PartnerAddOnVersion as v').join('PartnerAddOn as a', 'a.id', 'v.addOnId').whereIn('v.id', [...new Set(rows.map(r => r.addOnVersionId))]).select('v.id', 'v.version', 'v.kind', 'v.billingModel', 'v.billingAlignment', 'a.key', 'a.name', 'a.familyKey') : [],
    ]);
    const byVersion = new Map(versions.map(v => [v.id, { key: v.key, name: v.name, version: v.version, kind: v.kind, billingModel: v.billingModel, billingAlignment: v.billingAlignment, familyKey: v.familyKey ?? null }]));
    return rows.map(r => ({ partner: accounts.get(r.billingAccountId) || null, addOn: byVersion.get(r.addOnVersionId) || null }));
  }
  async function instances(f = {}) {
    if (!addOnsOn()) return off();
    const badDate = dateFilterError(f);
    if (badDate) return badDate;
    let q = scoped(db('PartnerAddOnInstance'), await accountIds(f));
    if (f.addOnId) q = q.where({ addOnId: f.addOnId });
    if (f.addOnVersionId) q = q.where({ addOnVersionId: f.addOnVersionId });
    if (f.billingPeriod) q = q.where({ billingPeriod: f.billingPeriod });
    if (f.source) q = q.where({ source: f.source });
    if (f.status) q = q.whereIn('status', String(f.status).split(',').slice(0, 6));
    if (f.from) q = q.where('createdAt', '>=', parseDateFilter(f.from));
    if (f.to) q = q.where('createdAt', '<', parseDateFilter(f.to));
    const rows = await q.orderBy('createdAt', 'desc').limit(pageSize(f.limit));
    const extra = await decorate(rows);
    return { status: 200, isTestData: true, transitions: ADDON_TRANSITIONS, rows: rows.map((r, i) => ({ ...instanceShape(r), ...extra[i] })) };
  }
  async function orders(f = {}) {
    if (!addOnsOn()) return off();
    let q = scoped(db('PartnerAddOnOrder'), await accountIds(f));
    if (f.addOnVersionId) q = q.where({ addOnVersionId: f.addOnVersionId });
    if (f.status) q = q.whereIn('status', String(f.status).split(',').slice(0, 5));
    const rows = await q.orderBy('createdAt', 'desc').limit(pageSize(f.limit));
    const extra = await decorate(rows);
    return { status: 200, isTestData: true, rows: rows.map((o, i) => ({ id: o.id, billingAccountId: o.billingAccountId, addOnVersionId: o.addOnVersionId, instanceId: o.instanceId, quantity: o.quantity, billingPeriod: o.billingPeriod, unitPriceTzs: n(o.unitPriceTzs), status: o.status, invoiceId: o.invoiceId ?? null, orderedBy: o.orderedBy, orderedRole: o.orderedRole, createdAt: iso(o.createdAt), ...extra[i] })) };
  }
  async function events(f = {}) {
    if (!addOnsOn()) return off();
    const badDate = dateFilterError(f);
    if (badDate) return badDate;
    let q = scoped(db('PartnerAddOnEvent'), await accountIds(f));
    if (f.addOnId) q = q.where({ addOnId: f.addOnId });
    if (f.kind) q = q.where({ kind: f.kind });
    if (f.from) q = q.where('at', '>=', parseDateFilter(f.from));
    if (f.to) q = q.where('at', '<', parseDateFilter(f.to));
    const rows = await q.orderBy('at', 'desc').limit(pageSize(f.limit));
    const names = new Map((await db('PartnerAddOn').whereIn('id', [...new Set(rows.map(r => r.addOnId).filter(Boolean))].concat('-')).select('id', 'name')).map(a => [a.id, a.name]));
    return { status: 200, isTestData: true, rows: rows.map(e => ({ id: e.id, at: iso(e.at), billingAccountId: e.billingAccountId ?? null, addOnId: e.addOnId ?? null, addOnName: names.get(e.addOnId) ?? null, kind: e.kind, refType: e.refType ?? null, refId: e.refId ?? null, actorId: e.actorId ?? null, data: e.data ?? null })) };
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
    const stand = account || { id: null, subjectType, subjectId };
    const out = [];
    for (const { id } of versions) {
      const full = await versionFull(id);
      const ok = account ? await check(db, account, full, full.version.minQuantity, { resolved }) : await (async () => {
        const view = viewOf(resolved);
        const e = checkEligibility({ partnerType, addOn: full.addOn, version: full.version, eligibility: full.eligibility, dependencies: full.dependencies, plan: resolved?.plan ? { id: resolved.plan.id, rank: n(resolved.plan.rank) } : null, cohortIds: [], held: [], quantity: full.version.minQuantity, at, billingAccountId: stand.id, features: view.features });
        return e.ok ? checkBenefit({ version: full.version, quantity: full.version.minQuantity, registry: await db('PartnerFeature').select('*'), current: { features: view.features, limits: {} }, valueOf: view.valueOf, pending: [], baseValueOf: view.valueOf, sourcesOf: view.sourcesOf, env }) : e;
      })();
      const prices = await db('PartnerAddOnPrice').where({ addOnVersionId: id }).where('effectiveFrom', '<=', at).where(b => b.whereNull('effectiveTo').orWhere('effectiveTo', '>', at));
      out.push({
        addOn: addOnShape(full.addOn), version: versionShape(full.version), prices: prices.map(p => ({ billingPeriod: p.billingPeriod, priceTzs: n(p.priceTzs) })),
        forSale: ['recurring', 'one_time'].includes(full.version.billingModel) && prices.length > 0,
        eligible: ok.ok, reason: ok.ok ? null : ok.error, detail: ok.ok ? null : rest(ok), heldQuantity: held.filter(h => h.addOnId === full.addOn.id).reduce((s, h) => s + h.quantity, 0),
        // P7.0 closure §3: a prepaid usage pack that grants nothing account-wide (OD-1 usage-only purchase).
        usageOnly: usageOnlyFull(full),
      });
    }
    return {
      status: 200, isTestData: true, selfServiceOrdering: selfServiceOn(), onPlan: resolved?.plan ? { key: resolved.plan.key, isDefault: resolved.isDefaultPlan === true } : null,
      hasPaidSubscription: account ? Boolean(await db('PartnerSubscription').where({ billingAccountId: account.id }).whereIn('status', LIVE_SUBSCRIPTION_STATUSES).whereNotNull('billingPeriod').first('id')) : false,
      addOns: out,
    };
  }
  /** The partner's own add-ons with their status (their account only). */
  async function mine({ subjectType, subjectId }) {
    if (!addOnsOn()) return off();
    const account = await db('PartnerBillingAccount').where({ subjectType, subjectId }).first();
    if (!account) return { status: 200, isTestData: true, addOns: [] };
    const rows = await db('PartnerAddOnInstance').where({ billingAccountId: account.id }).orderBy('createdAt', 'desc').limit(100);
    const extra = await decorate(rows);
    return { status: 200, isTestData: true, addOns: rows.map((r, i) => ({ ...instanceShape(r), addOn: extra[i].addOn })) };
  }
  const ownAccountId = async ({ subjectType, subjectId }) => (await db('PartnerBillingAccount').where({ subjectType, subjectId }).first('id'))?.id ?? null;

  async function overview() {
    if (!addOnsOn()) return off();
    const [products, published, byStatus, pendingOrders, toDeliver, redundant] = await Promise.all([
      db('PartnerAddOn').count({ c: '*' }).first(), db('PartnerAddOnVersion').where({ status: 'approved' }).whereNull('effectiveTo').count({ c: '*' }).first(),
      db('PartnerAddOnInstance').select('status', 'source').count({ c: '*' }).groupBy('status', 'source'), db('PartnerAddOnOrder').where({ status: 'pending' }).count({ c: '*' }).first(),
      db('PartnerAddOnInstance').whereIn('fulfilmentStatus', ['pending', 'in_progress']).whereIn('status', LIVE_ADDON_STATES).count({ c: '*' }).first(),
      db('PartnerAddOnInstance').whereNotNull('redundantSince').whereIn('status', LIVE_ADDON_STATES).count({ c: '*' }).first(),
    ]);
    const count = (pred) => byStatus.filter(pred).reduce((s, r) => s + n(r.c), 0);
    return {
      status: 200, isTestData: true, enforcement: false, selfServiceOrdering: selfServiceOn(), products: n(products.c), publishedVersions: n(published.c), pendingOrders: n(pendingOrders.c),
      servicesToDeliver: n(toDeliver.c), redundantAddOns: n(redundant.c),
      held: { purchased: count(r => LIVE_ADDON_STATES.includes(r.status) && r.source === 'purchase'), complimentary: count(r => LIVE_ADDON_STATES.includes(r.status) && r.source === 'complimentary'), promotional: count(r => LIVE_ADDON_STATES.includes(r.status) && r.source === 'promotional'), awaitingPayment: count(r => r.status === 'payment_pending'), scheduled: count(r => r.status === 'scheduled'), inGrace: count(r => r.status === 'grace') },
    };
  }

  /**
   * Revenue and adoption. TEST figures. Invoiced and collected are different things and are never added together;
   * nothing here comes from shadow observations or from simulations. Definitions: docs/partner-addons-api.md §11.
   */
  async function report(f = {}) {
    if (!addOnsOn()) return off();
    const badDate = dateFilterError(f);
    if (badDate) return badDate;
    const ids = await accountIds(f);
    const at = now();
    const lineBase = () => {
      let q = db('PartnerInvoiceLine as l').join('PartnerCharge as c', 'c.id', 'l.chargeId').join('PartnerInvoice as i', 'i.id', 'l.invoiceId').whereNotIn('i.status', ['draft', 'void']);
      q = scoped(q, ids, 'i.billingAccountId');
      if (f.planVersionId) q = q.where('c.planVersionId', f.planVersionId);
      if (f.billingPeriod) q = q.where('c.billingPeriod', f.billingPeriod);
      if (f.arrangementId) q = q.whereRaw(`c."commercialSource"->>'decidedBy' = ?`, [f.arrangementId]);
      if (f.addOnVersionId) q = q.whereIn('c.addOnInstanceId', db('PartnerAddOnInstance').where({ addOnVersionId: f.addOnVersionId }).select('id'));
      if (f.status) q = q.whereIn('i.status', String(f.status).split(',').slice(0, 5));
      if (f.from) q = q.where('i.issuedAt', '>=', parseDateFilter(f.from));
      if (f.to) q = q.where('i.issuedAt', '<', parseDateFilter(f.to));
      return q;
    };
    const bySource = await lineBase().select('c.sourceType').sum({ net: 'l.netTzs', tax: 'l.taxTzs', gross: 'l.grossTzs', discount: 'l.discountTzs' }).count({ lines: '*' }).groupBy('c.sourceType');
    // Collected is known per invoice, not per line. Lines of invoices settled in full are collected in full; what was paid
    // against an invoice that is still part paid is reported on its own line, never guessed across products.
    const collectedBySource = await lineBase().where('i.status', 'paid').select('c.sourceType').sum({ gross: 'l.grossTzs' }).groupBy('c.sourceType');
    const partPaid = await scoped(db('PartnerInvoice').where({ status: 'partially_paid' }), ids).sum({ paid: 'paidTzs' }).first();
    const group = { subscription: ['subscription_activation', 'subscription_renewal'], recurringAddOn: ['addon_recurring'], oneTimeAddOn: ['addon_one_time'], other: ['one_time', 'adjustment'] };
    const pick = (rows, kinds, k) => rows.filter(r => kinds.includes(r.sourceType)).reduce((s, r) => s + n(r[k]), 0);
    const revenue = Object.fromEntries(Object.entries(group).map(([name, kinds]) => [name, {
      invoicedNetTzs: pick(bySource, kinds, 'net'), invoicedTaxTzs: pick(bySource, kinds, 'tax'), invoicedGrossTzs: pick(bySource, kinds, 'gross'), discountTzs: pick(bySource, kinds, 'discount'),
      lines: pick(bySource, kinds, 'lines'), collectedGrossTzs: pick(collectedBySource, kinds, 'gross'),
    }]));
    const instQ = () => { let q = scoped(db('PartnerAddOnInstance as i').join('PartnerAddOnVersion as v', 'v.id', 'i.addOnVersionId'), ids, 'i.billingAccountId'); if (f.addOnVersionId) q = q.where('i.addOnVersionId', f.addOnVersionId); if (f.billingPeriod) q = q.where('i.billingPeriod', f.billingPeriod); return q; };
    const live = await instQ().whereIn('i.status', LIVE_ADDON_STATES).select('i.id', 'i.addOnId', 'i.billingAccountId', 'i.source', 'i.quantity', 'i.billingPeriod', 'v.billingModel');
    // Monthly recurring revenue of add-ons: each live bought recurring add-on's latest paid net ÷ months in its period.
    const paidNet = await db('PartnerCharge').whereIn('addOnInstanceId', live.filter(i => i.source === 'purchase' && i.billingModel === 'recurring').map(i => i.id).concat('-')).whereNotNull('appliedAt').select('addOnInstanceId', 'netTzs', 'appliedAt', 'billingPeriod').orderBy('appliedAt', 'desc');
    const seen = new Set(); let addOnMrr = 0;
    for (const c of paidNet) { if (seen.has(c.addOnInstanceId)) continue; seen.add(c.addOnInstanceId); addOnMrr += Number(BigInt(n(c.netTzs)) / BigInt(PERIOD_MONTHS[c.billingPeriod] || 1)); }
    const range = (q, col) => { if (f.from) q.where(col, '>=', parseDateFilter(f.from)); if (f.to) q.where(col, '<', parseDateFilter(f.to)); return q; };
    const [discounted, renewed, ended, subsPaying, activePartners, addOns, receivables, credits] = await Promise.all([
      scoped(range(db('PartnerCharge').whereIn('sourceType', ['addon_recurring', 'addon_one_time']).where('discountTzs', '>', 0).whereNotIn('status', ['cancelled']), 'createdAt'), ids).count({ c: '*' }).sum({ t: 'discountTzs' }).first(),
      scoped(range(db('PartnerCharge').whereNotNull('appliedAt').where('sourceKey', 'like', '%:renewal:%'), 'appliedAt'), ids).select('sourceType').count({ c: '*' }).groupBy('sourceType'),
      instQ().where('i.status', 'cancelled').modify(q => range(q, 'i.updatedAt')).count({ c: '*' }).first(),
      scoped(db('PartnerSubscription').whereIn('status', PAID_SUB).whereNotNull('billingPeriod'), ids).select('billingAccountId'),
      db('User').whereIn('userType', ['gym_operator', 'trainer', 'vendor']).where({ accountStatus: 'active' }).select('userType').count({ c: '*' }).groupBy('userType'),
      db('PartnerAddOn').select('id', 'key', 'name', 'partnerTypes', 'familyKey'),
      scoped(db('PartnerInvoice').whereIn('status', ['issued', 'partially_paid']).whereNull('lapsedAt'), ids).select(db.raw('COALESCE(SUM("totalTzs" - "paidTzs" - "creditedTzs"),0) AS t')).first(),
      scoped(db('PartnerCreditEntry'), ids).select(db.raw('COALESCE(SUM("amountTzs"),0) AS t')).first(),
    ]);
    const typeCount = t => n(activePartners.find(r => r.userType === ({ gym: 'gym_operator', trainer: 'trainer', vendor: 'vendor' })[t])?.c);
    const paying = new Set(subsPaying.map(s => s.billingAccountId));
    const holders = new Set(live.filter(i => i.source === 'purchase').map(i => i.billingAccountId));
    const adoption = addOns.map((a) => {
      const mine = live.filter(i => i.addOnId === a.id);
      const accounts = new Set(mine.map(i => i.billingAccountId)).size;
      const denominator = a.partnerTypes.reduce((s, t) => s + typeCount(t), 0);
      return { addOnId: a.id, key: a.key, name: a.name, familyKey: a.familyKey ?? null, partnerTypes: a.partnerTypes, activeAddOns: mine.length, units: mine.reduce((s, i) => s + i.quantity, 0), partnersHolding: accounts, activePartnersOfType: denominator, adoptionPct: denominator ? Math.round((accounts * 1000) / denominator) / 10 : null, bySource: { purchase: mine.filter(i => i.source === 'purchase').length, complimentary: mine.filter(i => i.source === 'complimentary').length, promotional: mine.filter(i => i.source === 'promotional').length } };
    }).filter(a => !f.addOnVersionId || a.activeAddOns > 0);
    const withSub = [...holders].filter(id => paying.has(id)).length;
    return {
      status: 200, isTestData: true, asAt: iso(at), actualRevenueTzs: 0, filters: f,
      note: 'Test figures. Invoiced is what test invoices say; collected is what approved test payments settled. Shadow observations and simulations are in Insights and are neither.',
      revenue, partPaidCollectedTzs: n(partPaid?.paid), outstandingReceivablesTzs: n(receivables?.t), accountCreditTzs: n(credits?.t),
      recurring: { addOnMonthlyRecurringTzs: addOnMrr, addOnAnnualisedTzs: addOnMrr * 12 },
      addOns: {
        active: live.length, purchased: live.filter(i => i.source === 'purchase').length, complimentary: live.filter(i => i.source === 'complimentary').length, promotional: live.filter(i => i.source === 'promotional').length,
        discountedCharges: n(discounted?.c), discountTzs: n(discounted?.t), renewals: n(renewed.find(r => r.sourceType === 'addon_recurring')?.c), subscriptionRenewals: n(renewed.find(r => r.sourceType === 'subscription_renewal')?.c), cancellations: n(ended?.c),
      },
      attachment: {
        accountsWithPaidSubscription: paying.size, ofThoseHoldingABoughtAddOn: withSub, attachmentRatePct: paying.size ? Math.round((withSub * 1000) / paying.size) / 10 : null,
        freePlanAccountsHoldingABoughtAddOn: holders.size - withSub,
      },
      adoption,
      definitions: {
        invoiced: 'Lines of issued, non-void test invoices, by the source of their charge.', collected: 'Lines of test invoices settled in full. Money against a part-paid invoice is shown separately and not split by product.',
        addOnMonthlyRecurring: 'For each live bought recurring add-on: its latest paid net ÷ months in its period.', adoption: 'Billing accounts holding at least one live add-on of the product ÷ active partner accounts of its partner types.',
        attachmentRate: 'Accounts with a live paid subscription that also hold a live bought add-on ÷ accounts with a live paid subscription.',
      },
    };
  }

  /** OD-1: true only for a prepaid usage pack whose version grants no feature and no limit (usage-scoped by design). */
  function usageOnlyVersionRow(v) {
    if (!v || v.kind !== 'consumption_pack') return false;
    const g = (typeof v.grants === 'string' ? JSON.parse(v.grants) : v.grants) || {};
    return !Object.keys(g.features || {}).length && !Object.keys(g.limits || {}).length;
  }
  const usageOnlyFull = full => usageOnlyVersionRow(full?.version);
  async function isUsageOnlyVersion(addOnVersionId) {
    const v = typeof addOnVersionId === 'string' ? await db('PartnerAddOnVersion').where({ id: addOnVersionId }).first('kind', 'grants') : null;
    return usageOnlyVersionRow(v);
  }

  return {
    isUsageOnlyVersion,
    applyCharge, onChargeCancelled, advanceAll, raiseAlignedCharges, reviewRedundancy,
    catalogue, saveFamily, createAddOn, updateAddOn, saveDraft, order, cancel, resume, changeQuantity, setFulfilment, renewNow,
    simulate, instances, orders, events, availableFor, mine, ownAccountId, overview, report,
  };
}
