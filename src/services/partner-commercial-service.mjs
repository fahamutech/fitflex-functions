// Partner monetisation · P2 Commercial Management Centre (PARTNER_PLANS + PARTNER_COMMERCIAL).
// Admin configuration of plans, the feature registry, cohorts, commercial arrangements, complimentary
// subscriptions, entitlement overrides and gym billing owners, plus the simulator that explains what
// a partner resolves to. Design: parent repo docs/plans/partner-monetisation-assessment-2026-11-29.md §8B.
//
// NOTHING HERE CHARGES OR REFUSES. No invoice, no PaymentRequest, no change to payouts or settlements,
// and no route outside this module reads a plan.
//
// Two people (owner decision D-11, 2026-11-30): every change with a commercial effect is a
// PartnerCommercialRequest that a DIFFERENT admin approves. Nobody approves their own request,
// super-admins included; the database refuses it too. What is drafted directly (a plan shell, a draft
// version, a cohort, a registry entry) has no effect on any partner until a request is approved.
//
// Every approved change is written in ONE transaction: the change, the decided request, a
// PartnerSubscriptionEvent row (append-only) and an AuditLog row with who asked, who approved, why,
// from when, and before/after.
import { randomUUID } from 'node:crypto';
import {
  PARTNER_TYPES, SUBJECT_TYPES, PARTNER_TYPE_OF_SUBJECT_TYPE, SUBJECT_TYPE_OF_PARTNER_TYPE, LIVE_SUBSCRIPTION_STATUSES,
  normaliseEntitlements, currentVersionOf, overrideIsLive, WILDCARD, UNLIMITED,
} from '../shared/partner-plans.mjs';
import {
  REQUEST_KINDS, REQUEST_STATUSES, COHORT_KINDS, ARRANGEMENT_KINDS, START_BASES, NEW_START_BASES, COMMERCIAL_DATE_KINDS, RULE_SCOPES, ENFORCEMENT_MODES, GRANTED_SOURCES, BILLING_PERIODS, FEATURE_CATEGORIES,
  validateEntitlements, normaliseArrangementTerms, subscriptionApplies, arrangementWindow, arrangementIsLive, membershipIsLive, compareVersions, protectedFloor, belowFloor,
} from '../shared/partner-commercial.mjs';
import { partnerPlansEnforceMode as defaultEnforceMode } from '../shared/feature-flags.mjs';

export const PAGE_DEFAULT = 50;
export const PAGE_MAX = 200;
const MAX_PRICE_TZS = 1_000_000_000;
const MAX_DAYS = 3660;
const USER_TYPE_OF_SUBJECT_TYPE = Object.freeze({ gym_owner: 'gym_operator', trainer: 'trainer', vendor: 'vendor' });
/** Registry fields that decide what partners get. Changed only by an approved feature_change request. */
const COMMERCIAL_FEATURE_FIELDS = Object.freeze(['defaultAccess', 'defaultLimit', 'availability', 'status', 'partnerTypes', 'dependsOn']);
const CLOSED_ACCOUNTS = new Set(['suspended', 'closed', 'deleted']);
const TRUE_VALUES = new Set(['1', 'true', 'on', 'yes']);

const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const uid = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
const iso = v => (v == null ? null : new Date(v).toISOString());
const json = v => (v === undefined ? null : JSON.stringify(v));
const str = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const given = v => v !== undefined && v !== null && v !== '';
const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);
const when = (v) => { if (!given(v)) return null; const d = new Date(v); return Number.isNaN(+d) ? undefined : d; };
const later = (a, b) => (a && a > b ? a : b);
const pageSize = (limit) => { const n = Math.floor(Number(limit)); return Number.isFinite(n) && n > 0 ? Math.min(n, PAGE_MAX) : PAGE_DEFAULT; };
const isObject = v => v && typeof v === 'object' && !Array.isArray(v);
/** JSON with keys in order, so two objects that say the same thing compare equal however they were stored. */
const stable = v => JSON.stringify(v, (_k, x) => (isObject(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x));

const encodeCursor = (at, id) => Buffer.from(JSON.stringify([new Date(at).toISOString(), id])).toString('base64url');
function decodeCursor(raw) {
  try {
    const [at, id] = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8'));
    return typeof id === 'string' && !Number.isNaN(Date.parse(at)) ? { at: new Date(at), id } : null;
  } catch { return null; }
}

const featureShape = (f, env = process.env) => ({
  key: f.key, partnerTypes: f.partnerTypes, category: f.category, entitlementType: f.entitlementType, unit: f.unit ?? null,
  nameEn: f.nameEn, nameSw: f.nameSw ?? null, description: f.description ?? null,
  defaultAccess: f.defaultAccess, defaultLimit: f.defaultLimit ?? null, dependsOn: f.dependsOn || [],
  availability: f.availability, releaseFlag: f.releaseFlag ?? null, limitKind: f.limitKind ?? null, neverGated: f.neverGated === true,
  // Built, and not waiting behind a switch that is still off on this server.
  availableNow: f.availability === 'implemented' && (!f.releaseFlag || TRUE_VALUES.has(String(env[f.releaseFlag] ?? '').trim().toLowerCase())),
  status: f.status, updatedAt: iso(f.updatedAt), updatedBy: f.updatedBy ?? null,
});
const versionShape = v => ({
  id: v.id, planId: v.planId, version: v.version, priceTzs: v.priceTzs, currency: v.currency, billingPeriod: v.billingPeriod ?? null,
  trialDays: v.trialDays, graceDays: v.graceDays, entitlements: normaliseEntitlements(v.entitlements), status: v.status,
  effectiveFrom: iso(v.effectiveFrom), effectiveTo: iso(v.effectiveTo), reason: v.reason ?? null,
  createdBy: v.createdBy ?? null, approvedBy: v.approvedBy ?? null, approvedAt: iso(v.approvedAt), retiredAt: iso(v.retiredAt), retiredBy: v.retiredBy ?? null,
});
const planShape = p => ({ id: p.id, key: p.key, partnerType: p.partnerType, name: p.name, nameSw: p.nameSw ?? null, rank: p.rank, isDefault: p.isDefault === true, status: p.status, purpose: p.purpose ?? 'operational' });
const requestShape = r => ({
  id: r.id, kind: r.kind, status: r.status, subjectType: r.subjectType ?? null, subjectId: r.subjectId ?? null,
  targetType: r.targetType ?? null, targetId: r.targetId ?? null, payload: r.payload, reason: r.reason, effectiveFrom: iso(r.effectiveFrom),
  warnings: r.warnings || [], requestedBy: r.requestedBy, requestedAt: iso(r.requestedAt),
  decidedBy: r.decidedBy ?? null, decidedAt: iso(r.decidedAt), decisionNote: r.decisionNote ?? null, before: r.before ?? null, after: r.after ?? null,
});
const subscriptionShape = (s, now) => ({
  id: s.id, billingAccountId: s.billingAccountId, planVersionId: s.planVersionId, status: s.status, source: s.source,
  startsAt: iso(s.currentPeriodStart), endsAt: iso(s.currentPeriodEnd), cancelAtPeriodEnd: s.cancelAtPeriodEnd === true,
  cancelledAt: iso(s.cancelledAt), cancelReason: s.cancelReason ?? null, requestId: s.requestId ?? null, createdBy: s.createdBy ?? null, createdAt: iso(s.createdAt),
  // What it means today, worked out from its dates (no job moves these rows yet).
  state: !LIVE_SUBSCRIPTION_STATUSES.includes(s.status) ? s.status
    : subscriptionApplies(s, now) ? 'in_force'
      : s.currentPeriodStart && new Date(s.currentPeriodStart) > now ? 'scheduled' : 'ended',
});
const overrideShape = (o, now) => ({
  id: o.id, billingAccountId: o.billingAccountId, key: o.key, value: typeof o.value === 'string' ? safeParse(o.value) : o.value, reason: o.reason,
  requestedBy: o.requestedBy, approvedBy: o.approvedBy ?? null, approvedAt: iso(o.approvedAt), startsAt: iso(o.startsAt), expiresAt: iso(o.expiresAt),
  revokedAt: iso(o.revokedAt), revokedBy: o.revokedBy ?? null, requestId: o.requestId ?? null,
  state: o.revokedAt ? 'revoked' : overrideIsLive(o, now) ? 'in_force' : o.startsAt && new Date(o.startsAt) > now ? 'scheduled' : o.expiresAt && new Date(o.expiresAt) <= now ? 'expired' : 'not_approved',
});
function safeParse(v) { try { return JSON.parse(v); } catch { return null; } }
const ruleShape = (r, now) => ({
  id: r.id, scope: r.scope, partnerType: r.partnerType ?? null, featureKey: r.featureKey ?? null, cohortId: r.cohortId ?? null, billingAccountId: r.billingAccountId ?? null,
  mode: r.mode, startsAt: iso(r.startsAt), endsAt: iso(r.endsAt), reason: r.reason, requestedBy: r.requestedBy, approvedBy: r.approvedBy, approvedAt: iso(r.approvedAt), requestId: r.requestId ?? null,
  state: new Date(r.startsAt) > now ? 'scheduled' : r.endsAt && new Date(r.endsAt) <= now ? 'ended' : 'in_force',
});
const cohortShape = c => ({
  id: c.id, key: c.key, name: c.name, description: c.description ?? null, kind: c.kind, partnerTypes: c.partnerTypes,
  protected: c.protected === true, priority: c.priority, status: c.status, createdBy: c.createdBy ?? null, createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt),
});
const memberShape = (m, now) => ({
  id: m.id, cohortId: m.cohortId, billingAccountId: m.billingAccountId, startsAt: iso(m.startsAt), endsAt: iso(m.endsAt), reason: m.reason ?? null,
  addedBy: m.addedBy ?? null, approvedBy: m.approvedBy ?? null, removedBy: m.removedBy ?? null, requestId: m.requestId ?? null,
  state: membershipIsLive(m, now) ? 'in_force' : new Date(m.startsAt) > now ? 'scheduled' : 'ended',
});
function arrangementShape(a, window, now) {
  return {
    id: a.id, scope: a.scope, billingAccountId: a.billingAccountId ?? null, cohortId: a.cohortId ?? null, kind: a.kind, title: a.title, terms: a.terms,
    startBasis: a.startBasis, startsAt: iso(a.startsAt), startOffsetDays: a.startOffsetDays, durationDays: a.durationDays ?? null, endsAt: iso(a.endsAt),
    agreementRef: a.agreementRef ?? null, protected: a.protected === true, status: a.status, reason: a.reason,
    requestedBy: a.requestedBy, approvedBy: a.approvedBy, approvedAt: iso(a.approvedAt), requestId: a.requestId ?? null, endedBy: a.endedBy ?? null,
    supersedesId: a.supersedesId ?? null, documentRef: a.documentRef ?? null,
    ...(window ? {
      window: { startsAt: iso(window.startsAt), endsAt: iso(window.endsAt), waitingFor: window.waitingFor },
      state: a.status === 'ended' ? 'ended' : arrangementIsLive(a, window, now) ? 'in_force' : window.waitingFor ? 'waiting' : window.startsAt && window.startsAt > now ? 'scheduled' : 'ended',
    } : {}),
  };
}

export function createPartnerCommercialService({ db, plans, now = () => new Date(), enforceMode = defaultEnforceMode, env = process.env }) {
  const registry = () => db('PartnerFeature').select('*').orderBy('key');
  const launchDate = async (q = db) => (await q('PartnerCommercialSetting').where({ key: 'commercial_launch_date' }).first('value'))?.value ?? null;

  async function subjectUser(subjectType, subjectId, q = db) {
    if (!SUBJECT_TYPES.includes(subjectType) || typeof subjectId !== 'string' || !subjectId.trim()) return null;
    const u = await q('User').where({ id: subjectId.trim() }).first('id', 'userType', 'displayName', 'email', 'phone', 'accountStatus', 'createdAt');
    return u && u.userType === USER_TYPE_OF_SUBJECT_TYPE[subjectType] ? u : null;
  }
  const accountOf = (subjectType, subjectId, q = db) => q('PartnerBillingAccount').where({ subjectType, subjectId }).first();

  /** The billing account of a subject, made on the first approved action (inside that transaction). */
  async function ensureAccount(trx, subjectType, subjectId, actor, requestId = null) {
    const id = uid('pba');
    const inserted = await trx('PartnerBillingAccount').insert({ id, subjectType, subjectId }).onConflict(['subjectType', 'subjectId']).ignore().returning('id');
    const row = await trx('PartnerBillingAccount').where({ subjectType, subjectId }).forUpdate().first();
    if (inserted.length) {
      await event(trx, { kind: 'billing_account_created', billingAccountId: row.id, subjectType, subjectId, entityType: 'billing_account', entityId: row.id, requestId, actor, after: { subjectType, subjectId } });
    }
    return row;
  }

  function audit(trx, { actor, action, target, before = null, after = null, reason = null }) {
    return trx('AuditLog').insert({ id: uid('aud'), at: now(), actor, action, target, before: json(before), after: json(after), reason });
  }
  function event(trx, e) {
    return trx('PartnerSubscriptionEvent').insert({
      id: uid('pse'), at: now(), kind: e.kind, billingAccountId: e.billingAccountId ?? null, subjectType: e.subjectType ?? null, subjectId: e.subjectId ?? null,
      entityType: e.entityType, entityId: e.entityId, requestId: e.requestId ?? null, actor: e.actor, approver: e.approver ?? null, reason: e.reason ?? null,
      effectiveAt: e.effectiveAt ?? null, before: json(e.before ?? null), after: json(e.after ?? null),
    });
  }

  // ── Feature registry ───────────────────────────────────────────────────────

  async function listFeatures() {
    return { categories: [...FEATURE_CATEGORIES], partnerTypes: [...PARTNER_TYPES], features: (await registry()).map(f => featureShape(f, env)) };
  }

  function featureFields(body, existing, all) {
    const out = {};
    const bad = field => ({ error: 'invalid_feature', status: 400, field });
    const has = k => body[k] !== undefined;
    if (!existing || has('nameEn')) { out.nameEn = str(body.nameEn, 80); if (!out.nameEn) return bad('nameEn'); }
    if (has('nameSw')) out.nameSw = str(body.nameSw, 80);
    if (has('description')) out.description = str(body.description, 300);
    if (!existing || has('category')) { if (!FEATURE_CATEGORIES.includes(body.category)) return bad('category'); out.category = body.category; }
    if (!existing || has('partnerTypes')) {
      const p = Array.isArray(body.partnerTypes) ? [...new Set(body.partnerTypes)] : [];
      if (!p.length || !p.every(x => PARTNER_TYPES.includes(x))) return bad('partnerTypes');
      out.partnerTypes = p;
    }
    const type = existing?.entitlementType ?? body.entitlementType;
    if (!existing) { if (!['boolean', 'limit'].includes(type)) return bad('entitlementType'); out.entitlementType = type; }
    // A plan may already count on the type: it is fixed once the feature exists.
    else if (has('entitlementType') && body.entitlementType !== existing.entitlementType) return bad('entitlementType');
    if (has('unit')) out.unit = type === 'limit' ? str(body.unit, 30) : null;
    if (has('defaultAccess')) { if (!['included', 'excluded'].includes(body.defaultAccess)) return bad('defaultAccess'); out.defaultAccess = body.defaultAccess; }
    if (has('defaultLimit')) {
      if (body.defaultLimit !== null && (type !== 'limit' || int(body.defaultLimit, UNLIMITED, 1_000_000_000) === null)) return bad('defaultLimit');
      out.defaultLimit = body.defaultLimit;
    }
    if (has('availability')) { if (!['implemented', 'partial', 'planned'].includes(body.availability)) return bad('availability'); out.availability = body.availability; }
    if (has('releaseFlag')) { if (body.releaseFlag !== null && !/^[A-Z][A-Z0-9_]{2,60}$/.test(String(body.releaseFlag))) return bad('releaseFlag'); out.releaseFlag = body.releaseFlag; }
    if (has('status')) { if (!['active', 'retired'].includes(body.status)) return bad('status'); out.status = body.status; }
    if (has('dependsOn')) {
      const deps = Array.isArray(body.dependsOn) ? [...new Set(body.dependsOn)] : null;
      const key = existing?.key ?? body.key;
      if (!deps || deps.some(d => d === key || !all.some(f => f.key === d))) return bad('dependsOn');
      // No circles: nothing this feature depends on may depend on it in turn.
      const seen = new Set();
      const walk = (k) => { if (seen.has(k)) return; seen.add(k); for (const d of (all.find(f => f.key === k)?.dependsOn || [])) walk(d); };
      deps.forEach(walk);
      if (seen.has(key)) return bad('dependsOn');
      out.dependsOn = deps;
    }
    return { fields: out };
  }

  async function createFeature(actor, body = {}) {
    const key = str(body.key, 80);
    if (!key || !/^[a-z0-9_]+(\.[a-z0-9_]+)+$/.test(key)) return fail('invalid_feature', 400, { field: 'key' });
    const all = await registry();
    if (all.some(f => f.key === key)) return fail('feature_key_taken', 409);
    const v = featureFields({ ...body, key }, null, all);
    if (v.error) return v;
    // A new entry starts where it can affect nobody: not covered by any plan's "*", and not yet sellable.
    // Marking it built, or covered by "everything", changes what partners get: that is a feature_change request.
    const early = ['defaultAccess', 'availability', 'status'].filter(f => v.fields[f] && v.fields[f] !== { defaultAccess: 'excluded', availability: 'planned', status: 'active' }[f]);
    if (early.length) return fail('feature_change_needs_approval', 409, { fields: early });
    const row = { key, defaultAccess: 'excluded', availability: 'planned', ...v.fields, createdBy: actor, updatedBy: actor };
    return db.transaction(async (trx) => {
      await trx('PartnerFeature').insert(row);
      const saved = await trx('PartnerFeature').where({ key }).first();
      await audit(trx, { actor, action: 'partner_feature_created', target: key, after: featureShape(saved, env), reason: str(body.reason, 500) });
      return { feature: featureShape(saved, env) };
    });
  }

  async function updateFeature(actor, key, body = {}) {
    const all = await registry();
    const existing = all.find(f => f.key === key);
    if (!existing) return fail('not_found', 404);
    const v = featureFields(body, existing, all);
    if (v.error) return v;
    if (!Object.keys(v.fields).length) return fail('nothing_to_change', 400);
    const reason = str(body.reason, 500);
    // Only descriptions are edited directly. Anything that decides what a partner gets needs a second person.
    const commercial = COMMERCIAL_FEATURE_FIELDS.filter(f => f in v.fields && JSON.stringify(v.fields[f]) !== JSON.stringify(existing[f] ?? (f === 'dependsOn' ? [] : null)));
    if (commercial.length) return fail('feature_change_needs_approval', 409, { fields: commercial });
    for (const f of COMMERCIAL_FEATURE_FIELDS) delete v.fields[f];
    if (!Object.keys(v.fields).length) return fail('nothing_to_change', 400);
    return db.transaction(async (trx) => {
      await trx('PartnerFeature').where({ key }).update({ ...v.fields, updatedBy: actor, updatedAt: now() });
      const saved = await trx('PartnerFeature').where({ key }).first();
      await audit(trx, { actor, action: 'partner_feature_updated', target: key, before: featureShape(existing, env), after: featureShape(saved, env), reason });
      return { feature: featureShape(saved, env) };
    }).then((out) => { plans.invalidate?.(); return out; });
  }

  // ── Plans and draft versions ───────────────────────────────────────────────

  async function listPlans() {
    const [planRows, versions, reg, pending] = await Promise.all([
      db('PartnerPlan').orderBy([{ column: 'partnerType' }, { column: 'rank' }, { column: 'key' }]),
      db('PartnerPlanVersion').orderBy([{ column: 'planId' }, { column: 'version', order: 'desc' }]),
      registry(),
      db('PartnerCommercialRequest').where({ status: 'pending' }).whereIn('kind', ['plan_version_publish', 'plan_version_retire', 'plan_retire']),
    ]);
    const at = now();
    return {
      partnerTypes: [...PARTNER_TYPES], billingPeriods: [...BILLING_PERIODS],
      plans: planRows.map((p) => {
        const mine = versions.filter(v => v.planId === p.id);
        return {
          ...planShape(p), currentVersion: currentVersionOf(mine, at)?.version ?? null,
          pendingRequestId: pending.find(r => r.kind === 'plan_retire' && r.targetId === p.id)?.id ?? null,
          versions: mine.map(v => ({
            ...versionShape(v),
            // What stands between this version and publication.
            issues: v.status === 'draft' ? validateEntitlements(v.entitlements, reg, p.partnerType, { forPublish: true }) : null,
            pendingRequestId: pending.find(r => r.targetId === v.id)?.id ?? null,
          })),
        };
      }),
    };
  }

  async function createPlan(actor, body = {}) {
    const key = str(body.key, 40);
    if (!key || !/^[a-z0-9_]{2,40}$/.test(key)) return fail('invalid_plan', 400, { field: 'key' });
    if (!PARTNER_TYPES.includes(body.partnerType)) return fail('invalid_plan', 400, { field: 'partnerType' });
    const name = str(body.name, 60);
    if (!name) return fail('invalid_plan', 400, { field: 'name' });
    const rank = body.rank === undefined ? 10 : int(body.rank, 0, 1000);
    if (rank === null) return fail('invalid_plan', 400, { field: 'rank' });
    if (await db('PartnerPlan').where({ partnerType: body.partnerType, key }).first('id')) return fail('plan_key_taken', 409);
    const row = { id: uid('pplan'), key, partnerType: body.partnerType, name, nameSw: str(body.nameSw, 60), rank, isDefault: false, status: 'active' };
    return db.transaction(async (trx) => {
      await trx('PartnerPlan').insert(row);
      await audit(trx, { actor, action: 'partner_plan_created', target: row.id, after: planShape(row), reason: str(body.reason, 500) });
      return { plan: planShape(row) };
    });
  }

  async function updatePlan(actor, id, body = {}) {
    const plan = await db('PartnerPlan').where({ id }).first();
    if (!plan) return fail('not_found', 404);
    const patch = {};
    if (body.name !== undefined) { patch.name = str(body.name, 60); if (!patch.name) return fail('invalid_plan', 400, { field: 'name' }); }
    if (body.nameSw !== undefined) patch.nameSw = str(body.nameSw, 60);
    if (body.rank !== undefined) { patch.rank = int(body.rank, 0, 1000); if (patch.rank === null) return fail('invalid_plan', 400, { field: 'rank' }); }
    if (!Object.keys(patch).length) return fail('nothing_to_change', 400);
    return db.transaction(async (trx) => {
      await trx('PartnerPlan').where({ id }).update({ ...patch, updatedAt: now() });
      const saved = await trx('PartnerPlan').where({ id }).first();
      await audit(trx, { actor, action: 'partner_plan_updated', target: id, before: planShape(plan), after: planShape(saved), reason: str(body.reason, 500) });
      return { plan: planShape(saved) };
    });
  }

  /** The commercial fields of a draft. → { fields } | { error, status, field } */
  function draftFields(body, base = {}) {
    const bad = (field, extra = {}) => ({ error: 'invalid_plan_version', status: 400, field, ...extra });
    const out = {};
    const pick = (k, fallback) => (body[k] !== undefined ? body[k] : base[k] !== undefined ? base[k] : fallback);
    out.priceTzs = int(pick('priceTzs', 0), 0, MAX_PRICE_TZS);
    if (out.priceTzs === null) return bad('priceTzs');
    const period = pick('billingPeriod', null);
    if (period !== null && !BILLING_PERIODS.includes(period)) return bad('billingPeriod');
    // A price is always a price per period.
    if (out.priceTzs > 0 && !period) return bad('billingPeriod');
    out.billingPeriod = period;
    out.trialDays = int(pick('trialDays', 0), 0, MAX_DAYS);
    if (out.trialDays === null) return bad('trialDays');
    out.graceDays = int(pick('graceDays', 0), 0, MAX_DAYS);
    if (out.graceDays === null) return bad('graceDays');
    out.entitlements = pick('entitlements', { features: {}, limits: {} });
    if (!isObject(out.entitlements)) return bad('entitlements');
    return { fields: out };
  }

  async function createDraft(actor, planId, body = {}) {
    const plan = await db('PartnerPlan').where({ id: planId }).first();
    if (!plan) return fail('not_found', 404);
    if (plan.status !== 'active') return fail('plan_retired', 409);
    let base = {};
    if (given(body.copyFromVersionId)) {
      const from = await db('PartnerPlanVersion').where({ id: body.copyFromVersionId, planId }).first();
      if (!from) return fail('invalid_plan_version', 400, { field: 'copyFromVersionId' });
      base = { priceTzs: from.priceTzs, billingPeriod: from.billingPeriod, trialDays: from.trialDays, graceDays: from.graceDays, entitlements: normaliseEntitlements(from.entitlements) };
    }
    const v = draftFields(body, base);
    if (v.error) return v;
    const issues = validateEntitlements(v.fields.entitlements, await registry(), plan.partnerType);
    if (issues.errors.length) return fail('invalid_entitlements', 400, { issues });
    return db.transaction(async (trx) => {
      await trx('PartnerPlan').where({ id: planId }).forUpdate().first('id');
      const last = await trx('PartnerPlanVersion').where({ planId }).max('version as v').first();
      const row = {
        id: uid('ppv'), planId, version: (last?.v || 0) + 1, ...v.fields, entitlements: json(normaliseEntitlements(v.fields.entitlements)),
        currency: 'TZS', status: 'draft', createdBy: actor, reason: str(body.reason, 500),
      };
      await trx('PartnerPlanVersion').insert(row);
      const saved = await trx('PartnerPlanVersion').where({ id: row.id }).first();
      await audit(trx, { actor, action: 'partner_plan_version_drafted', target: row.id, after: versionShape(saved), reason: row.reason });
      return { version: versionShape(saved), issues };
    });
  }

  async function updateDraft(actor, versionId, body = {}) {
    const version = await db('PartnerPlanVersion').where({ id: versionId }).first();
    if (!version) return fail('not_found', 404);
    if (version.status !== 'draft') return fail('plan_version_immutable', 409);
    // What an approver is looking at must not move under them.
    if (await db('PartnerCommercialRequest').where({ kind: 'plan_version_publish', targetId: versionId, status: 'pending' }).first('id')) return fail('plan_version_under_review', 409);
    const plan = await db('PartnerPlan').where({ id: version.planId }).first();
    const v = draftFields(body, { ...version, entitlements: normaliseEntitlements(version.entitlements) });
    if (v.error) return v;
    const issues = validateEntitlements(v.fields.entitlements, await registry(), plan.partnerType);
    if (issues.errors.length) return fail('invalid_entitlements', 400, { issues });
    return db.transaction(async (trx) => {
      // P5c gate (review R-12): checked again under the version's row lock, which a publish request also takes, so a
      // draft cannot change between "no review is pending" and the write.
      const locked = await trx('PartnerPlanVersion').where({ id: versionId }).forUpdate().first();
      if (!locked || locked.status !== 'draft') return fail('plan_version_immutable', 409);
      if (await trx('PartnerCommercialRequest').where({ kind: 'plan_version_publish', targetId: versionId, status: 'pending' }).first('id')) return fail('plan_version_under_review', 409);
      const n = await trx('PartnerPlanVersion').where({ id: versionId, status: 'draft' }).update({ ...v.fields, entitlements: json(normaliseEntitlements(v.fields.entitlements)) });
      if (!n) return fail('plan_version_immutable', 409);
      const saved = await trx('PartnerPlanVersion').where({ id: versionId }).first();
      await audit(trx, { actor, action: 'partner_plan_version_draft_updated', target: versionId, before: versionShape(version), after: versionShape(saved), reason: str(body.reason, 500) });
      return { version: versionShape(saved), issues };
    });
  }

  async function compare({ a, b } = {}) {
    if (!str(a) || !str(b)) return fail('invalid_filter', 400, { field: !str(a) ? 'a' : 'b' });
    const [va, vb] = await Promise.all([db('PartnerPlanVersion').where({ id: a }).first(), db('PartnerPlanVersion').where({ id: b }).first()]);
    if (!va || !vb) return fail('not_found', 404);
    return { a: versionShape(va), b: versionShape(vb), ...compareVersions(va, vb, await registry()) };
  }

  // ── Requests: what each kind checks and does ───────────────────────────────
  //
  // prepare(payload, ctx) → { payload, subjectType?, subjectId?, targetType, targetId, warnings } | { error, status }
  //   runs when the request is made AND again inside the approval transaction (things may have changed).
  // apply(trx, request, { approver, at }) → { targetId?, billingAccountId?, before, after, eventKind, entityType, entityId, effectiveAt }

  async function partnerSubject(p, q) {
    const user = await subjectUser(p.subjectType, p.subjectId, q);
    if (!user) return fail('subject_not_found', 404);
    if (CLOSED_ACCOUNTS.has(user.accountStatus)) return fail('subject_account_closed', 409);
    return { user, partnerType: PARTNER_TYPE_OF_SUBJECT_TYPE[p.subjectType] };
  }
  const window = (p, startField, endField) => {
    const start = when(p[startField]);
    const end = when(p[endField]);
    if (start === undefined) return fail('invalid_request', 400, { field: startField });
    if (end === undefined) return fail('invalid_request', 400, { field: endField });
    if (end && end <= later(start, now())) return fail('invalid_request', 400, { field: endField });
    return { start, end };
  };
  async function grantableVersion(versionId, partnerTypes, q, { allowRetired = false } = {}) {
    const picked = await plans.versionWithPlan(versionId);
    const version = picked ? await q('PartnerPlanVersion').where({ id: versionId }).first() : null;
    if (!version) return fail('plan_version_not_found', 404);
    if (version.status === 'draft' || (version.status === 'retired' && !allowRetired)) return fail('plan_version_not_approved', 409);
    if (!partnerTypes.includes(picked.plan.partnerType)) return fail('plan_for_other_partner_type', 409);
    return { plan: picked.plan, version };
  }

  /** Who an arrangement reaches, for the approver: one partner, or the live members of its cohort. */
  async function affected(a, q) {
    if (a.scope === 'account') return [{ code: 'affected_partners', count: 1 }];
    const members = await q('PartnerCohortMember').where({ cohortId: a.cohortId });
    return [{ code: 'affected_partners', count: members.filter(m => membershipIsLive(m, now())).length }];
  }

  // P7.0 final integration §2 (owner instruction, 30 Dec 2026): a request that creates or increases a partner's commercial
  // commitment (a granted plan, a feature or capacity grant, a grant to a cohort, joining a granting cohort) declares
  // `commitment(q, prepared)` → the subjects it commits. Each gym owner among them must hold full billing authority
  // (plans.commitmentAuthority), checked when it is asked for and again in the approving transaction under the gym
  // billing-owner locks. The partner_commercial permission is not commercial ownership. Ending, shortening, reducing and
  // discounts are not commitments and are unaffected; so are existing grants.
  const GRANT_KINDS = ['plan_grant', 'grandfather', 'feature_grant'];
  const one = prepared => (prepared?.subjectType && prepared?.subjectId ? [{ subjectType: prepared.subjectType, subjectId: prepared.subjectId }] : []);
  async function cohortOwners(q, cohortId) {
    // Re-review M-4: a grant to a cohort and a member joining it are serialised on the cohort, so neither check can miss
    // the other's uncommitted change.
    await lockCohort(q, cohortId);
    const at = now();
    return q('PartnerCohortMember as m').join('PartnerBillingAccount as a', 'a.id', 'm.billingAccountId')
      .where('m.cohortId', cohortId).where('a.subjectType', 'gym_owner')
      .where(b => b.whereNull('m.endsAt').orWhere('m.endsAt', '>', at)).orderBy('a.subjectId').select('a.subjectType', 'a.subjectId');
  }
  const lockCohort = (q, cohortId) => (typeof q.raw === 'function' && q.isTransaction ? q.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`partner_cohort:${cohortId}`]) : null);
  async function commitmentRefusal(q, kind, prepared, trx = null) {
    const h = handlers[kind];
    if (typeof h?.commitment !== 'function') return null;
    const subjects = await h.commitment(q, prepared);
    for (const c of subjects || []) {
      if (typeof plans?.commitmentAuthority !== 'function') return fail('billing_authority_unavailable', 409);
      const denied = await plans.commitmentAuthority(c.subjectType, c.subjectId, { trx });
      if (denied) return fail(denied.error, denied.status || 409, subjects.length > 1 || c.subjectId !== prepared.subjectId ? { cohortMembersRefused: true } : {});
    }
    return null;
  }

  const handlers = {
    plan_version_publish: {
      async prepare(p, { q }) {
        const version = await q('PartnerPlanVersion').where({ id: p.versionId }).first();
        if (!version) return fail('plan_version_not_found', 404);
        if (version.status !== 'draft') return fail('plan_version_not_draft', 409);
        const plan = await q('PartnerPlan').where({ id: version.planId }).first();
        if (plan.status !== 'active') return fail('plan_retired', 409);
        // A proposal kept for simulation is never offered to partners.
        if (plan.purpose === 'simulation') return fail('simulation_plan', 409);
        const issues = validateEntitlements(version.entitlements, await q('PartnerFeature').select('*'), plan.partnerType, { forPublish: true });
        if (issues.errors.length) return fail('invalid_entitlements', 409, { issues });
        const current = currentVersionOf(await q('PartnerPlanVersion').where({ planId: plan.id }), now());
        const warnings = [...issues.warnings];
        if (current && (current.priceTzs !== version.priceTzs || (current.billingPeriod ?? null) !== (version.billingPeriod ?? null))) {
          warnings.push({ code: 'price_change', from: { priceTzs: current.priceTzs, billingPeriod: current.billingPeriod ?? null }, to: { priceTzs: version.priceTzs, billingPeriod: version.billingPeriod ?? null } });
        }
        if (plan.isDefault) {
          const partners = Number((await q('User').where({ userType: USER_TYPE_OF_SUBJECT_TYPE[SUBJECT_TYPE_OF_PARTNER_TYPE[plan.partnerType]] }).count('* as n').first()).n);
          warnings.push({ code: 'default_plan_change', key: plan.key }, { code: 'affected_partners', count: partners, partnerType: plan.partnerType });
        }
        return { payload: { versionId: version.id }, targetType: 'plan_version', targetId: version.id, warnings };
      },
      async apply(trx, r, { approver, at }) {
        const version = await trx('PartnerPlanVersion').where({ id: r.payload.versionId }).forUpdate().first();
        // P5b.1 (review R-03): whoever drafted the version cannot approve it, even when someone else filed the request.
        if (version.createdBy && version.createdBy === approver) return fail('cannot_approve_own_draft', 403);
        await trx('PartnerPlan').where({ id: version.planId }).forUpdate().first('id');
        const start = later(r.effectiveFrom ? new Date(r.effectiveFrom) : null, at);
        const approved = await trx('PartnerPlanVersion').where({ planId: version.planId, status: 'approved' });
        // A version already approved to start then or later would be overtaken: retire it first.
        if (approved.some(v => new Date(v.effectiveFrom) >= start)) return fail('later_version_exists', 409);
        const open = approved.find(v => !v.effectiveTo || new Date(v.effectiveTo) > start);
        if (open) await trx('PartnerPlanVersion').where({ id: open.id }).update({ effectiveTo: start });
        await trx('PartnerPlanVersion').where({ id: version.id }).update({ status: 'approved', effectiveFrom: start, approvedBy: approver, approvedAt: at, reason: r.reason });
        const saved = await trx('PartnerPlanVersion').where({ id: version.id }).first();
        return { before: { status: 'draft', replaces: open ? { versionId: open.id, version: open.version } : null }, after: versionShape(saved), eventKind: 'plan_version_published', entityType: 'plan_version', entityId: version.id, effectiveAt: start };
      },
    },
    plan_version_retire: {
      async prepare(p, { q }) {
        const version = await q('PartnerPlanVersion').where({ id: p.versionId }).first();
        if (!version) return fail('plan_version_not_found', 404);
        if (version.status !== 'approved') return fail('plan_version_not_approved', 409);
        const plan = await q('PartnerPlan').where({ id: version.planId }).first();
        const others = (await q('PartnerPlanVersion').where({ planId: plan.id, status: 'approved' })).filter(v => v.id !== version.id);
        // A default plan must always have a version in force (the database insists too).
        if (plan.isDefault && !currentVersionOf(others, now())) return fail('default_plan_needs_a_version', 409);
        const subscribers = Number((await q('PartnerSubscription').where({ planVersionId: version.id }).whereIn('status', LIVE_SUBSCRIPTION_STATUSES).count('* as n').first()).n);
        return { payload: { versionId: version.id }, targetType: 'plan_version', targetId: version.id, warnings: subscribers ? [{ code: 'subscribers_keep_this_version', count: subscribers }] : [] };
      },
      async apply(trx, r, { approver, at }) {
        const before = await trx('PartnerPlanVersion').where({ id: r.payload.versionId }).forUpdate().first();
        await trx('PartnerPlanVersion').where({ id: before.id }).update({ status: 'retired', retiredAt: at, retiredBy: approver });
        const saved = await trx('PartnerPlanVersion').where({ id: before.id }).first();
        return { before: versionShape(before), after: versionShape(saved), eventKind: 'plan_version_retired', entityType: 'plan_version', entityId: before.id, effectiveAt: at };
      },
    },
    plan_retire: {
      async prepare(p, { q }) {
        const plan = await q('PartnerPlan').where({ id: p.planId }).first();
        if (!plan) return fail('not_found', 404);
        if (plan.status !== 'active') return fail('plan_retired', 409);
        if (plan.isDefault) return fail('default_plan_cannot_be_retired', 409);
        return { payload: { planId: plan.id }, targetType: 'plan', targetId: plan.id, warnings: [] };
      },
      async apply(trx, r, { at }) {
        const before = await trx('PartnerPlan').where({ id: r.payload.planId }).forUpdate().first();
        await trx('PartnerPlan').where({ id: before.id }).update({ status: 'retired', updatedAt: at });
        return { before: planShape(before), after: { ...planShape(before), status: 'retired' }, eventKind: 'plan_retired', entityType: 'plan', entityId: before.id, effectiveAt: at };
      },
    },

    subscription_grant: {
      // P7.0 final integration §2: a complimentary, promotional or grandfathered plan is a new account-wide commitment.
      commitment: (q, prepared) => one(prepared),
      async prepare(p, { q }) {
        if (!GRANTED_SOURCES.includes(p.source)) return fail('invalid_request', 400, { field: 'source' });
        const s = await partnerSubject(p, q);
        if (s.error) return s;
        const g = await grantableVersion(p.planVersionId, [s.partnerType], q, { allowRetired: p.source === 'grandfathered' });
        if (g.error) return g;
        const w = window(p, 'startsAt', 'endsAt');
        if (w.error) return w;
        // A promotion always has an end.
        if (p.source === 'promo' && !w.end) return fail('invalid_request', 400, { field: 'endsAt' });
        const account = await accountOf(p.subjectType, p.subjectId, q);
        const existing = account ? await q('PartnerSubscription').where({ billingAccountId: account.id }).whereIn('status', LIVE_SUBSCRIPTION_STATUSES).first() : null;
        const startsAt = later(w.start, now());
        if (existing && (subscriptionApplies(existing, now()) || (existing.currentPeriodStart && new Date(existing.currentPeriodStart) > now()))) {
          return fail('subscription_exists', 409, { subscriptionId: existing.id });
        }
        const warnings = [];
        if (!w.end) warnings.push({ code: 'no_end_date' });
        if (g.version.status === 'retired') warnings.push({ code: 'retired_version', version: g.version.version });
        void startsAt;
        return {
          payload: { subjectType: p.subjectType, subjectId: s.user.id, planVersionId: g.version.id, source: p.source, startsAt: iso(w.start), endsAt: iso(w.end), agreementRef: str(p.agreementRef, 120) },
          subjectType: p.subjectType, subjectId: s.user.id, targetType: 'subscription', targetId: null, warnings,
        };
      },
      async apply(trx, r, { approver, at }) {
        const p = r.payload;
        const account = await ensureAccount(trx, p.subjectType, p.subjectId, approver, r.id);
        // A granted subscription whose dates have passed is closed here, so the one-live rule holds.
        const stale = await trx('PartnerSubscription').where({ billingAccountId: account.id }).whereIn('status', LIVE_SUBSCRIPTION_STATUSES).first();
        if (stale) {
          await trx('PartnerSubscription').where({ id: stale.id }).update({ status: 'expired', updatedAt: at });
          await event(trx, { kind: 'subscription_expired', billingAccountId: account.id, subjectType: p.subjectType, subjectId: p.subjectId, entityType: 'subscription', entityId: stale.id, requestId: r.id, actor: 'system', before: { status: stale.status }, after: { status: 'expired' } });
        }
        const start = later(p.startsAt ? new Date(p.startsAt) : null, at);
        const end = p.endsAt ? new Date(p.endsAt) : null;
        if (end && end <= start) return fail('window_elapsed', 409);
        const row = {
          id: uid('psub'), billingAccountId: account.id, planVersionId: p.planVersionId, status: 'active', source: p.source,
          currentPeriodStart: start, currentPeriodEnd: end, createdBy: r.requestedBy, requestId: r.id,
        };
        await trx('PartnerSubscription').insert(row);
        return { targetId: row.id, billingAccountId: account.id, before: null, after: { ...subscriptionShape(row, at), agreementRef: p.agreementRef ?? null }, eventKind: 'subscription_granted', entityType: 'subscription', entityId: row.id, effectiveAt: start };
      },
    },
    subscription_extend: {
      commitment: (q, prepared) => one(prepared),
      async prepare(p, { q }) {
        const sub = await q('PartnerSubscription').where({ id: p.subscriptionId }).first();
        if (!sub) return fail('not_found', 404);
        if (!GRANTED_SOURCES.includes(sub.source)) return fail('not_a_granted_subscription', 409);
        if (!LIVE_SUBSCRIPTION_STATUSES.includes(sub.status)) return fail('subscription_ended', 409);
        const end = when(p.endsAt);
        if (!end || end <= now()) return fail('invalid_request', 400, { field: 'endsAt' });
        if (!sub.currentPeriodEnd) return fail('subscription_has_no_end', 409);
        if (end <= new Date(sub.currentPeriodEnd)) return fail('not_an_extension', 409);
        const account = await q('PartnerBillingAccount').where({ id: sub.billingAccountId }).first();
        return { payload: { subscriptionId: sub.id, endsAt: iso(end) }, subjectType: account.subjectType, subjectId: account.subjectId, targetType: 'subscription', targetId: sub.id, warnings: [] };
      },
      async apply(trx, r, { at }) {
        const before = await trx('PartnerSubscription').where({ id: r.payload.subscriptionId }).forUpdate().first();
        await trx('PartnerSubscription').where({ id: before.id }).update({ currentPeriodEnd: new Date(r.payload.endsAt), cancelAtPeriodEnd: false, updatedAt: at });
        const saved = await trx('PartnerSubscription').where({ id: before.id }).first();
        return { billingAccountId: before.billingAccountId, before: subscriptionShape(before, at), after: subscriptionShape(saved, at), eventKind: 'subscription_extended', entityType: 'subscription', entityId: before.id, effectiveAt: at };
      },
    },
    subscription_cancel: {
      async prepare(p, { q }) {
        const sub = await q('PartnerSubscription').where({ id: p.subscriptionId }).first();
        if (!sub) return fail('not_found', 404);
        if (!GRANTED_SOURCES.includes(sub.source)) return fail('not_a_granted_subscription', 409);
        if (!LIVE_SUBSCRIPTION_STATUSES.includes(sub.status)) return fail('subscription_ended', 409);
        const end = when(p.endsAt);
        if (end === undefined || (end && sub.currentPeriodEnd && end > new Date(sub.currentPeriodEnd))) return fail('invalid_request', 400, { field: 'endsAt' });
        const account = await q('PartnerBillingAccount').where({ id: sub.billingAccountId }).first();
        return { payload: { subscriptionId: sub.id, endsAt: iso(end) }, subjectType: account.subjectType, subjectId: account.subjectId, targetType: 'subscription', targetId: sub.id, warnings: [{ code: 'partner_returns_to_another_plan' }] };
      },
      async apply(trx, r, { at }) {
        const before = await trx('PartnerSubscription').where({ id: r.payload.subscriptionId }).forUpdate().first();
        const end = r.payload.endsAt ? new Date(r.payload.endsAt) : null;
        const patch = end && end > at
          ? { currentPeriodEnd: end, cancelAtPeriodEnd: true, cancelReason: r.reason, updatedAt: at }
          : { status: 'cancelled', cancelledAt: at, cancelReason: r.reason, updatedAt: at };
        await trx('PartnerSubscription').where({ id: before.id }).update(patch);
        const saved = await trx('PartnerSubscription').where({ id: before.id }).first();
        return { billingAccountId: before.billingAccountId, before: subscriptionShape(before, at), after: subscriptionShape(saved, at), eventKind: 'subscription_cancelled', entityType: 'subscription', entityId: before.id, effectiveAt: end && end > at ? end : at };
      },
    },

    arrangement_create: {
      commitment: (q, prepared) => (!GRANT_KINDS.includes(prepared.payload.kind) ? []
        : prepared.payload.scope === 'cohort' ? cohortOwners(q, prepared.payload.cohortId) : one(prepared)),
      async prepare(p, { q }) {
        if (!ARRANGEMENT_KINDS.includes(p.kind)) return fail('invalid_request', 400, { field: 'kind' });
        const title = str(p.title, 120);
        if (!title) return fail('invalid_request', 400, { field: 'title' });
        let subject = {};
        let partnerTypes;
        let cohort = null;
        if (p.scope === 'cohort') {
          cohort = await q('PartnerCohort').where({ id: p.cohortId }).first();
          if (!cohort) return fail('cohort_not_found', 404);
          if (cohort.status !== 'active') return fail('cohort_retired', 409);
          partnerTypes = cohort.partnerTypes;
        } else if (p.scope === 'account') {
          const s = await partnerSubject(p, q);
          if (s.error) return s;
          subject = { subjectType: p.subjectType, subjectId: s.user.id };
          partnerTypes = [s.partnerType];
        } else return fail('invalid_request', 400, { field: 'scope' });
        const t = normaliseArrangementTerms(p.kind, p.terms);
        if (t.error) return fail(t.error, 400, { field: t.field });
        if (p.kind === 'plan_grant' || p.kind === 'grandfather') {
          const g = await grantableVersion(t.terms.planVersionId, partnerTypes, q, { allowRetired: p.kind === 'grandfather' });
          if (g.error) return g;
        }
        if (p.kind === 'feature_grant') {
          const reg = await q('PartnerFeature').select('*');
          for (const [k, kind] of [...Object.keys(t.terms.features).map(k => [k, 'boolean']), ...Object.keys(t.terms.limits).map(k => [k, 'limit'])]) {
            const f = reg.find(x => x.key === k);
            if (!f || f.entitlementType !== kind || f.status !== 'active' || !f.partnerTypes.some(x => partnerTypes.includes(x))) return fail('invalid_terms', 400, { field: `${kind === 'boolean' ? 'features' : 'limits'}.${k}` });
            // What does not exist is not promised.
            if (f.availability !== 'implemented') return fail('feature_not_available', 409, { key: k });
          }
        }
        const basis = p.startBasis ?? 'fixed';
        // New arrangements name the date they are counted from; the P2 word "onboarding" is kept only for those already approved.
        if (!NEW_START_BASES.includes(basis)) return fail('invalid_request', 400, { field: 'startBasis' });
        const startsAt = when(p.startsAt);
        const endsAt = when(p.endsAt);
        if (startsAt === undefined || (basis === 'fixed' && !startsAt)) return fail('invalid_request', 400, { field: 'startsAt' });
        if (endsAt === undefined || (endsAt && endsAt <= later(basis === 'fixed' ? startsAt : null, now()))) return fail('invalid_request', 400, { field: 'endsAt' });
        const offset = p.startOffsetDays === undefined || p.startOffsetDays === null ? 0 : int(p.startOffsetDays, 0, MAX_DAYS);
        if (offset === null) return fail('invalid_request', 400, { field: 'startOffsetDays' });
        const duration = p.durationDays === undefined || p.durationDays === null ? null : int(p.durationDays, 1, MAX_DAYS);
        if (p.durationDays !== undefined && p.durationDays !== null && duration === null) return fail('invalid_request', 400, { field: 'durationDays' });
        const warnings = [];
        if (!endsAt && !duration) warnings.push({ code: 'no_end_date' });
        if (basis === 'commercial_launch' && !(await launchDate(q))) warnings.push({ code: 'waits_for_commercial_launch_date' });
        // A date that is not known is not replaced by another: the arrangement waits, and the approver is told.
        if (p.scope === 'account' && (basis === 'activation' || basis === 'verification')) {
          const r = await plans.resolve(subject.subjectType, subject.subjectId);
          if (!r.error && !(basis === 'activation' ? r.dates.activatedAt : r.dates.verifiedAt)) warnings.push({ code: `waits_for_${basis}_date` });
        }
        if (!str(p.agreementRef, 120)) warnings.push({ code: 'no_agreement_reference' });
        return {
          payload: {
            scope: p.scope, ...subject, cohortId: cohort?.id ?? null, kind: p.kind, title, terms: t.terms, startBasis: basis,
            startsAt: basis === 'fixed' ? iso(startsAt) : null, startOffsetDays: basis === 'fixed' ? 0 : offset, durationDays: duration, endsAt: iso(endsAt),
            agreementRef: str(p.agreementRef, 120), protected: p.protected === true,
          },
          ...subject, targetType: 'arrangement', targetId: null, warnings,
        };
      },
      async apply(trx, r, { approver, at }) {
        const p = r.payload;
        const account = p.scope === 'account' ? await ensureAccount(trx, p.subjectType, p.subjectId, approver, r.id) : null;
        const row = {
          id: uid('parr'), scope: p.scope, billingAccountId: account?.id ?? null, cohortId: p.cohortId, kind: p.kind, title: p.title, terms: json(p.terms),
          startBasis: p.startBasis, startsAt: p.startsAt ? new Date(p.startsAt) : null, startOffsetDays: p.startOffsetDays, durationDays: p.durationDays,
          endsAt: p.endsAt ? new Date(p.endsAt) : null, agreementRef: p.agreementRef, protected: p.protected, status: 'approved', reason: r.reason,
          requestId: r.id, requestedBy: r.requestedBy, approvedBy: approver, approvedAt: at,
        };
        await trx('PartnerCommercialArrangement').insert(row);
        const saved = await trx('PartnerCommercialArrangement').where({ id: row.id }).first();
        return { targetId: row.id, billingAccountId: account?.id ?? null, before: null, after: arrangementShape(saved), eventKind: 'arrangement_approved', entityType: 'arrangement', entityId: row.id, effectiveAt: row.startsAt ?? at };
      },
    },
    arrangement_end: {
      async prepare(p, { q }) {
        const a = await q('PartnerCommercialArrangement').where({ id: p.arrangementId }).first();
        if (!a) return fail('not_found', 404);
        if (a.status !== 'approved') return fail('arrangement_ended', 409);
        const end = when(p.endsAt);
        if (end === undefined) return fail('invalid_request', 400, { field: 'endsAt' });
        const account = a.billingAccountId ? await q('PartnerBillingAccount').where({ id: a.billingAccountId }).first() : null;
        const cohort = a.cohortId ? await q('PartnerCohort').where({ id: a.cohortId }).first('protected') : null;
        const isProtected = a.protected || cohort?.protected;
        const documentRef = str(p.documentRef, 120);
        // Ending a promise early needs the paper that allows it and a stated date.
        if (isProtected && !documentRef) return fail('supporting_document_required', 409, { arrangementId: a.id, arrangementTitle: a.title });
        if (isProtected && !end) return fail('invalid_request', 400, { field: 'endsAt' });
        return {
          payload: { arrangementId: a.id, endsAt: iso(end), documentRef }, subjectType: account?.subjectType, subjectId: account?.subjectId, targetType: 'arrangement', targetId: a.id,
          warnings: isProtected ? [{ code: 'ends_protected_commitment', title: a.title, documentRef }, ...(await affected(a, q))] : await affected(a, q),
        };
      },
      async apply(trx, r, { approver, at }) {
        const before = await trx('PartnerCommercialArrangement').where({ id: r.payload.arrangementId }).forUpdate().first();
        const end = r.payload.endsAt ? new Date(r.payload.endsAt) : null;
        const patch = end && end > at ? { endsAt: end, endedBy: approver, endRequestId: r.id, updatedAt: at } : { status: 'ended', endsAt: at, endedBy: approver, endRequestId: r.id, updatedAt: at };
        await trx('PartnerCommercialArrangement').where({ id: before.id }).update(patch);
        const saved = await trx('PartnerCommercialArrangement').where({ id: before.id }).first();
        return { billingAccountId: before.billingAccountId, before: arrangementShape(before), after: arrangementShape(saved), eventKind: 'arrangement_ended', entityType: 'arrangement', entityId: before.id, effectiveAt: end && end > at ? end : at };
      },
    },

    override_grant: {
      // Only a grant: an override that switches a feature off or sets a limit to 0 takes nothing on.
      commitment: (q, prepared) => (prepared.payload.value === false || prepared.payload.value === 0 ? [] : one(prepared)),
      async prepare(p, { q }) {
        const s = await partnerSubject(p, q);
        if (s.error) return s;
        const m = /^(feature|limit):([a-z0-9_.]{1,80})$/.exec(String(p.key || ''));
        if (!m) return fail('invalid_request', 400, { field: 'key' });
        const f = await q('PartnerFeature').where({ key: m[2] }).first();
        if (!f || f.status !== 'active' || !f.partnerTypes.includes(s.partnerType)) return fail('feature_unknown', 400, { key: m[2] });
        if ((m[1] === 'feature') !== (f.entitlementType === 'boolean')) return fail('invalid_request', 400, { field: 'key' });
        const valueOk = m[1] === 'feature' ? typeof p.value === 'boolean' : Number.isInteger(p.value) && p.value >= UNLIMITED && p.value <= 1_000_000_000;
        if (!valueOk) return fail('invalid_request', 400, { field: 'value' });
        if (f.availability !== 'implemented' && p.value !== false && p.value !== 0) return fail('feature_not_available', 409, { key: f.key });
        const w = window(p, 'startsAt', 'expiresAt');
        if (w.error) return w;
        const start = later(w.start, now());
        const account = await accountOf(p.subjectType, p.subjectId, q);
        const others = account ? await q('PartnerEntitlementOverride').where({ billingAccountId: account.id, key: p.key }).whereNull('revokedAt') : [];
        // One answer per key at any moment: an override that is in force or still to come must be revoked first.
        const clash = others.find(o => (!o.expiresAt || new Date(o.expiresAt) > start) && (!w.end || new Date(o.startsAt) < w.end));
        if (clash) return fail('override_conflict', 409, { overrideId: clash.id });
        const current = await plans.resolve(p.subjectType, p.subjectId);
        const row = current.features?.find(x => x.key === f.key);
        const warnings = [];
        const reduces = row && (m[1] === 'feature' ? row.value === true && p.value === false : row.value === UNLIMITED ? p.value !== UNLIMITED : p.value !== UNLIMITED && p.value < row.value);
        if (reduces) warnings.push({ code: 'reduces_current_access', key: f.key, from: row.value, to: p.value });
        // A promise is not undone by an override, however many people approve it. It takes an amendment to the
        // arrangement itself (arrangement_amend), with a supporting document and an effective date.
        const floor = protectedFloor(current.arrangements || [], f.key, f.entitlementType, now());
        if (belowFloor(floor, p.value, f.entitlementType)) {
          return fail('protected_commitment', 409, { key: f.key, committed: floor.value, requested: p.value, arrangementId: floor.arrangementId, arrangementTitle: floor.title });
        }
        if (!w.end) warnings.push({ code: 'no_end_date' });
        return {
          payload: { subjectType: p.subjectType, subjectId: s.user.id, key: p.key, value: p.value, startsAt: iso(w.start), expiresAt: iso(w.end) },
          subjectType: p.subjectType, subjectId: s.user.id, targetType: 'override', targetId: null, warnings,
        };
      },
      async apply(trx, r, { approver, at }) {
        const p = r.payload;
        const account = await ensureAccount(trx, p.subjectType, p.subjectId, approver, r.id);
        const start = later(p.startsAt ? new Date(p.startsAt) : null, at);
        const end = p.expiresAt ? new Date(p.expiresAt) : null;
        if (end && end <= start) return fail('window_elapsed', 409);
        const row = {
          id: uid('pov'), billingAccountId: account.id, key: p.key, value: json(p.value), reason: r.reason, requestedBy: r.requestedBy,
          approvedBy: approver, approvedAt: at, startsAt: start, expiresAt: end, requestId: r.id,
        };
        await trx('PartnerEntitlementOverride').insert(row);
        return { targetId: row.id, billingAccountId: account.id, before: null, after: overrideShape({ ...row, value: p.value }, at), eventKind: 'override_approved', entityType: 'override', entityId: row.id, effectiveAt: start };
      },
    },
    override_revoke: {
      async prepare(p, { q }) {
        const o = await q('PartnerEntitlementOverride').where({ id: p.overrideId }).first();
        if (!o) return fail('not_found', 404);
        if (o.revokedAt) return fail('override_revoked', 409);
        if (o.expiresAt && new Date(o.expiresAt) <= now()) return fail('override_expired', 409);
        const account = await q('PartnerBillingAccount').where({ id: o.billingAccountId }).first();
        return { payload: { overrideId: o.id }, subjectType: account.subjectType, subjectId: account.subjectId, targetType: 'override', targetId: o.id, warnings: [] };
      },
      async apply(trx, r, { approver, at }) {
        const before = await trx('PartnerEntitlementOverride').where({ id: r.payload.overrideId }).forUpdate().first();
        await trx('PartnerEntitlementOverride').where({ id: before.id }).update({ revokedAt: at, revokedBy: approver });
        const saved = await trx('PartnerEntitlementOverride').where({ id: before.id }).first();
        return { billingAccountId: before.billingAccountId, before: overrideShape(before, at), after: overrideShape(saved, at), eventKind: 'override_revoked', entityType: 'override', entityId: before.id, effectiveAt: at };
      },
    },

    cohort_member_add: {
      // Joining a cohort that carries a plan or feature grant is receiving that grant.
      commitment: async (q, prepared) => {
        await lockCohort(q, prepared.payload.cohortId);
        return (await q('PartnerCommercialArrangement').where({ cohortId: prepared.payload.cohortId, status: 'approved' }).whereIn('kind', GRANT_KINDS).first('id')) ? one(prepared) : [];
      },
      async prepare(p, { q }) {
        const cohort = await q('PartnerCohort').where({ id: p.cohortId }).first();
        if (!cohort) return fail('cohort_not_found', 404);
        if (cohort.status !== 'active') return fail('cohort_retired', 409);
        const s = await partnerSubject(p, q);
        if (s.error) return s;
        if (!cohort.partnerTypes.includes(s.partnerType)) return fail('cohort_for_other_partner_type', 409);
        const w = window(p, 'startsAt', 'endsAt');
        if (w.error) return w;
        const account = await accountOf(p.subjectType, p.subjectId, q);
        if (account && await q('PartnerCohortMember').where({ cohortId: cohort.id, billingAccountId: account.id }).whereNull('endsAt').first('id')) return fail('already_a_member', 409);
        return {
          payload: { cohortId: cohort.id, subjectType: p.subjectType, subjectId: s.user.id, startsAt: iso(w.start), endsAt: iso(w.end), evidenceRef: str(p.evidenceRef, 120) },
          subjectType: p.subjectType, subjectId: s.user.id, targetType: 'cohort', targetId: cohort.id,
          // Nobody is called a founding or strategic partner without a record that says so.
          warnings: cohort.protected && !str(p.evidenceRef, 120) ? [{ code: 'no_supporting_record' }] : [],
        };
      },
      async apply(trx, r, { approver, at }) {
        const p = r.payload;
        const account = await ensureAccount(trx, p.subjectType, p.subjectId, approver, r.id);
        const row = {
          id: uid('pcm'), cohortId: p.cohortId, billingAccountId: account.id, startsAt: later(p.startsAt ? new Date(p.startsAt) : null, at),
          endsAt: p.endsAt ? new Date(p.endsAt) : null, reason: r.reason, requestId: r.id, addedBy: r.requestedBy, approvedBy: approver,
        };
        if (row.endsAt && row.endsAt <= row.startsAt) return fail('window_elapsed', 409);
        await trx('PartnerCohortMember').insert(row);
        return { billingAccountId: account.id, before: null, after: { ...memberShape(row, at), evidenceRef: p.evidenceRef ?? null }, eventKind: 'cohort_member_added', entityType: 'cohort_member', entityId: row.id, effectiveAt: row.startsAt };
      },
    },
    cohort_member_remove: {
      async prepare(p, { q }) {
        const m = await q('PartnerCohortMember').where({ id: p.memberId }).first();
        if (!m) return fail('not_found', 404);
        if (m.endsAt && new Date(m.endsAt) <= now()) return fail('membership_ended', 409);
        const cohort = await q('PartnerCohort').where({ id: m.cohortId }).first();
        const account = await q('PartnerBillingAccount').where({ id: m.billingAccountId }).first();
        const documentRef = str(p.documentRef, 120);
        if (cohort.protected && !documentRef) return fail('supporting_document_required', 409, { cohort: cohort.key });
        return { payload: { memberId: m.id, documentRef }, subjectType: account.subjectType, subjectId: account.subjectId, targetType: 'cohort', targetId: cohort.id, warnings: cohort.protected ? [{ code: 'leaves_protected_cohort', cohort: cohort.key, documentRef }] : [] };
      },
      async apply(trx, r, { approver, at }) {
        const before = await trx('PartnerCohortMember').where({ id: r.payload.memberId }).forUpdate().first();
        await trx('PartnerCohortMember').where({ id: before.id }).update({ endsAt: later(new Date(before.startsAt), at), removedBy: approver, removeRequestId: r.id });
        const saved = await trx('PartnerCohortMember').where({ id: before.id }).first();
        return { billingAccountId: before.billingAccountId, before: memberShape(before, at), after: memberShape(saved, at), eventKind: 'cohort_member_removed', entityType: 'cohort_member', entityId: before.id, effectiveAt: at };
      },
    },

    billing_owner_set: {
      async prepare(p, { q }) {
        const gym = typeof p.gymId === 'string' ? await q('Gym').where({ id: p.gymId }).first('id', 'name', 'payoutOwnerId') : null;
        if (!gym) return fail('gym_not_found', 404);
        const owners = await plans.ownersOfGym(gym.id);
        // Only someone who is an open owner account of this gym can be billed for it.
        if (!owners.some(o => o.id === p.ownerUserId)) return fail('not_an_owner_of_gym', 409);
        const current = await plans.billingOwnerOfGym(gym.id, { detail: true });
        if (current.basis === 'designated' && current.ownerId === p.ownerUserId) return fail('already_billing_owner', 409);
        const warnings = [{ code: 'subscriptions_do_not_move' }];
        if (gym.payoutOwnerId && gym.payoutOwnerId !== p.ownerUserId) warnings.push({ code: 'differs_from_payout_owner' });
        // The owner billed until now may hold granted access or protected commitments. They stay with that owner's
        // account; someone must have looked at them before the gym's billing moves (R-11).
        if (current.ownerId && current.ownerId !== p.ownerUserId) {
          const held = await plans.resolve('gym_owner', current.ownerId);
          const commitments = held.error ? [] : [
            ...(held.subscription ? [{ kind: 'subscription', id: held.subscription.id }] : []),
            ...held.arrangements.filter(a => arrangementIsLive(a.row, a.window, now()) && (a.row.protected || a.cohort?.protected)).map(a => ({ kind: 'protected_arrangement', id: a.row.id, title: a.row.title })),
          ];
          if (commitments.length && p.commitmentsReviewed !== true) return fail('commitments_need_review', 409, { commitments });
          if (commitments.length) warnings.push({ code: 'previous_owner_keeps_commitments', count: commitments.length });
        }
        return { payload: { gymId: gym.id, ownerUserId: p.ownerUserId, previousOwnerId: current.ownerId, previousBasis: current.basis, ...(p.commitmentsReviewed === true ? { commitmentsReviewed: true } : {}) }, subjectType: 'gym_owner', subjectId: p.ownerUserId, targetType: 'gym', targetId: gym.id, warnings };
      },
      async apply(trx, r, { approver, at }) {
        const p = r.payload;
        const start = later(r.effectiveFrom ? new Date(r.effectiveFrom) : null, at);
        // P7.0 L-2: exclusive gym billing-owner lock. A purchase in flight holds it shared and re-reads its authority
        // under it, so this change waits for that purchase to commit, and every later purchase sees the change.
        if (typeof plans.lockGymBillingOwner === 'function') await plans.lockGymBillingOwner(trx, p.gymId);
        const open = await trx('PartnerGymBillingOwner').where({ gymId: p.gymId }).whereNull('endsAt').forUpdate().first();
        if (open) {
          if (new Date(open.startsAt) >= start) return fail('later_transfer_exists', 409);
          await trx('PartnerGymBillingOwner').where({ id: open.id }).update({ endsAt: start });
        }
        const row = { id: uid('pgbo'), gymId: p.gymId, ownerUserId: p.ownerUserId, startsAt: start, reason: r.reason, requestId: r.id, requestedBy: r.requestedBy, approvedBy: approver };
        await trx('PartnerGymBillingOwner').insert(row);
        // The gym's payout owner, the previous owner's subscription and anything owed are untouched.
        return { before: { ownerUserId: p.previousOwnerId, basis: p.previousBasis }, after: { ownerUserId: p.ownerUserId, basis: 'designated', startsAt: iso(start) }, eventKind: 'gym_billing_owner_set', entityType: 'gym', entityId: p.gymId, effectiveAt: start };
      },
    },
    feature_change: {
      async prepare(p, { q }) {
        const all = await q('PartnerFeature').select('*');
        const existing = all.find(f => f.key === p.key);
        if (!existing) return fail('not_found', 404);
        const asked = isObject(p.changes) ? Object.fromEntries(Object.entries(p.changes).filter(([k]) => COMMERCIAL_FEATURE_FIELDS.includes(k))) : {};
        const v = featureFields(asked, existing, all);
        if (v.error) return v;
        const changes = Object.fromEntries(Object.entries(v.fields).filter(([k, val]) => JSON.stringify(val) !== JSON.stringify(existing[k] ?? (k === 'dependsOn' ? [] : null))));
        if (!Object.keys(changes).length) return fail('nothing_to_change', 400);
        const at = now();
        const versions = await q('PartnerPlanVersion as v').join('PartnerPlan as pl', 'pl.id', 'v.planId').where('v.status', 'approved').where('pl.status', 'active').select('v.*', 'pl.key as planKey', 'pl.partnerType');
        const inForce = versions.filter(x => new Date(x.effectiveFrom) <= at && (!x.effectiveTo || new Date(x.effectiveTo) > at) && existing.partnerTypes.includes(x.partnerType));
        const names = inForce.filter((x) => { const e = normaliseEntitlements(x.entitlements); return existing.entitlementType === 'boolean' ? e.features[existing.key] === true : Number.isInteger(e.limits[existing.key]) && e.limits[existing.key] !== 0; });
        const wild = inForce.filter((x) => { const e = normaliseEntitlements(x.entitlements); return e.features[WILDCARD] === true || Number.isInteger(e.limits[WILDCARD]); });
        const withdrawing = changes.status === 'retired' || changes.availability === 'planned';
        // What is being sold today is not withdrawn from under it: retire the plan versions first.
        if (withdrawing && names.length) return fail('feature_in_use', 409, { plans: names.map(x => `${x.planKey} v${x.version}`) });
        const warnings = [];
        if ('defaultAccess' in changes && wild.length) warnings.push({ code: changes.defaultAccess === 'included' ? 'adds_to_everything_plans' : 'removes_from_everything_plans', plans: wild.map(x => `${x.planKey} v${x.version}`) });
        if ('defaultAccess' in changes && changes.defaultAccess === 'excluded' && wild.length) warnings.push({ code: 'reduces_current_access', key: existing.key });
        if (names.length) warnings.push({ code: 'feature_named_in_plans', plans: names.map(x => `${x.planKey} v${x.version}`) });
        return { payload: { key: existing.key, changes }, targetType: 'feature', targetId: existing.key, warnings };
      },
      async apply(trx, r, { approver, at }) {
        const before = await trx('PartnerFeature').where({ key: r.payload.key }).forUpdate().first();
        await trx('PartnerFeature').where({ key: before.key }).update({ ...r.payload.changes, updatedBy: approver, updatedAt: at });
        const saved = await trx('PartnerFeature').where({ key: before.key }).first();
        const pick = f => Object.fromEntries(COMMERCIAL_FEATURE_FIELDS.map(k => [k, f[k] ?? null]));
        return { before: pick(before), after: pick(saved), eventKind: 'feature_changed', entityType: 'feature', entityId: before.key, effectiveAt: at };
      },
    },
    default_plan_set: {
      async prepare(p, { q }) {
        const plan = await q('PartnerPlan').where({ id: p.planId }).first();
        if (!plan) return fail('not_found', 404);
        if (plan.status !== 'active') return fail('plan_retired', 409);
        if (plan.isDefault) return fail('already_default', 409);
        if (plan.purpose === 'simulation') return fail('simulation_plan', 409);
        const versions = await q('PartnerPlanVersion').where({ planId: plan.id, status: 'approved' });
        // The default must be usable now and have no end, or partners without another plan would have none.
        if (!currentVersionOf(versions, now()) || !versions.some(v => !v.effectiveTo)) return fail('default_plan_needs_a_version', 409);
        const current = await q('PartnerPlan').where({ partnerType: plan.partnerType, isDefault: true }).first();
        const partners = Number((await q('User').where({ userType: USER_TYPE_OF_SUBJECT_TYPE[SUBJECT_TYPE_OF_PARTNER_TYPE[plan.partnerType]] }).count('* as n').first()).n);
        return {
          payload: { planId: plan.id, previousPlanId: current?.id ?? null }, targetType: 'plan', targetId: plan.id,
          warnings: [{ code: 'default_plan_change', key: plan.key, from: current?.key ?? null }, { code: 'affected_partners', count: partners, partnerType: plan.partnerType }],
        };
      },
      async apply(trx, r, { at }) {
        const plan = await trx('PartnerPlan').where({ id: r.payload.planId }).forUpdate().first();
        const current = await trx('PartnerPlan').where({ partnerType: plan.partnerType, isDefault: true }).forUpdate().first();
        // The old default is unset first (one default per type); the database checks at commit that one usable default remains.
        if (current) await trx('PartnerPlan').where({ id: current.id }).update({ isDefault: false, updatedAt: at });
        await trx('PartnerPlan').where({ id: plan.id }).update({ isDefault: true, updatedAt: at });
        return { before: { defaultPlan: current?.key ?? null, planId: current?.id ?? null }, after: { defaultPlan: plan.key, planId: plan.id }, eventKind: 'default_plan_set', entityType: 'plan', entityId: plan.id, effectiveAt: at };
      },
    },
    // The only way to change what an approved arrangement says. The old row is ended and kept; a new one takes its place.
    arrangement_amend: {
      // An amendment that changes what a grant gives, or lengthens it, is held to the same authority; shortening is not.
      commitment: async (q, prepared) => {
        const a = await q('PartnerCommercialArrangement').where({ id: prepared.payload.arrangementId }).first('kind', 'scope', 'cohortId', 'startBasis', 'startsAt');
        if (!a || !GRANT_KINDS.includes(a.kind)) return [];
        // Re-review M-3: applying ANY amendment restarts the grant on fixed dates from its effective date, so only one that
        // just brings a known end date forward, on a grant that has already started on fixed dates, is not a commitment.
        const c = prepared.payload.changes || {};
        const cur = prepared.payload.currentEndsAt ? new Date(prepared.payload.currentEndsAt) : null;
        const started = a.startBasis === 'fixed' && a.startsAt && new Date(a.startsAt) <= now();
        const onlyShorter = !c.terms && !('durationDays' in c) && 'endsAt' in c && c.endsAt && cur && new Date(c.endsAt) < cur;
        if (started && onlyShorter) return [];
        return a.scope === 'cohort' ? cohortOwners(q, a.cohortId) : one(prepared);
      },
      async prepare(p, { q, effectiveFrom }) {
        const a = await q('PartnerCommercialArrangement').where({ id: p.arrangementId }).first();
        if (!a) return fail('not_found', 404);
        if (a.status !== 'approved') return fail('arrangement_ended', 409);
        const documentRef = str(p.documentRef, 120);
        if (!documentRef) return fail('supporting_document_required', 409, { arrangementId: a.id, arrangementTitle: a.title });
        if (!effectiveFrom) return fail('invalid_request', 400, { field: 'effectiveFrom' });
        // Checked again at approval from the stored request, where what was asked for sits under `changes`.
        const c = isObject(p.changes) ? p.changes : p;
        const changes = {};
        if (c.terms !== undefined) {
          const t = normaliseArrangementTerms(a.kind, c.terms);
          if (t.error) return fail(t.error, 400, { field: t.field });
          if (stable(t.terms) !== stable(a.terms)) changes.terms = t.terms;
        }
        if (c.title !== undefined) { const title = str(c.title, 120); if (!title) return fail('invalid_request', 400, { field: 'title' }); if (title !== a.title) changes.title = title; }
        if (c.endsAt !== undefined) { const end = when(c.endsAt); if (end === undefined || (end && end <= later(effectiveFrom, now()))) return fail('invalid_request', 400, { field: 'endsAt' }); if (iso(end) !== iso(a.endsAt)) changes.endsAt = iso(end); }
        if (c.durationDays !== undefined) { const d = c.durationDays === null ? null : int(c.durationDays, 1, MAX_DAYS); if (c.durationDays !== null && d === null) return fail('invalid_request', 400, { field: 'durationDays' }); if (d !== (a.durationDays ?? null)) changes.durationDays = d; }
        if (!Object.keys(changes).length) return fail('nothing_to_change', 400);
        const account = a.billingAccountId ? await q('PartnerBillingAccount').where({ id: a.billingAccountId }).first() : null;
        const cohort = a.cohortId ? await q('PartnerCohort').where({ id: a.cohortId }).first('protected') : null;
        // The amended arrangement runs on fixed dates from its effective date. For one partner the present end
        // date is known; for a cohort whose period is relative to each member's own dates it is not one date.
        if (a.scope === 'cohort' && a.startBasis !== 'fixed' && !('endsAt' in changes) && !('durationDays' in changes)) return fail('amendment_needs_an_end_date', 409);
        const subject = account ? await q('User').where({ id: account.subjectId }).first('createdAt') : null;
        const currentEndsAt = iso(arrangementWindow(a, { onboardedAt: subject?.createdAt ?? null, launchDate: await launchDate(q) }).endsAt);
        return {
          payload: { arrangementId: a.id, changes, documentRef, currentEndsAt }, subjectType: account?.subjectType, subjectId: account?.subjectId, targetType: 'arrangement', targetId: a.id,
          warnings: [...(a.protected || cohort?.protected ? [{ code: 'amends_protected_commitment', title: a.title, documentRef }] : []), ...(await affected(a, q))],
        };
      },
      async apply(trx, r, { approver, at }) {
        const before = await trx('PartnerCommercialArrangement').where({ id: r.payload.arrangementId }).forUpdate().first();
        const start = later(r.effectiveFrom ? new Date(r.effectiveFrom) : null, at);
        const c = r.payload.changes;
        await trx('PartnerCommercialArrangement').where({ id: before.id }).update({ status: 'ended', endsAt: start, endedBy: approver, endRequestId: r.id, updatedAt: at });
        const row = {
          id: uid('parr'), scope: before.scope, billingAccountId: before.billingAccountId, cohortId: before.cohortId, kind: before.kind, title: c.title ?? before.title,
          terms: json(c.terms ?? before.terms),
          // The amended terms run from the effective date; an onboarding- or launch-relative start that has already begun is not restarted.
          startBasis: 'fixed', startsAt: start, startOffsetDays: 0,
          durationDays: 'durationDays' in c ? c.durationDays : null,
          endsAt: 'endsAt' in c ? (c.endsAt ? new Date(c.endsAt) : null) : ('durationDays' in c ? null : (r.payload.currentEndsAt ? new Date(r.payload.currentEndsAt) : null)),
          agreementRef: before.agreementRef, protected: before.protected, status: 'approved', reason: r.reason, requestId: r.id, requestedBy: r.requestedBy,
          approvedBy: approver, approvedAt: at, supersedesId: before.id, documentRef: r.payload.documentRef,
        };
        await trx('PartnerCommercialArrangement').insert(row);
        const saved = await trx('PartnerCommercialArrangement').where({ id: row.id }).first();
        return { targetId: row.id, billingAccountId: before.billingAccountId, before: arrangementShape(before), after: arrangementShape(saved), eventKind: 'arrangement_amended', entityType: 'arrangement', entityId: row.id, effectiveAt: start };
      },
    },
    // How commercial evaluation runs, by scope. The most it can be is shadow: the database refuses anything else.
    enforcement_rule_set: {
      async prepare(p, { q, effectiveFrom }) {
        if (!RULE_SCOPES.includes(p.scope)) return fail('invalid_request', 400, { field: 'scope' });
        if (p.mode === 'enforce') return fail('live_enforcement_not_available', 409);
        if (!ENFORCEMENT_MODES.includes(p.mode)) return fail('invalid_request', 400, { field: 'mode' });
        const out = { scope: p.scope, mode: p.mode, partnerType: null, featureKey: null, cohortId: null, subjectType: null, subjectId: null };
        if (given(p.partnerType)) { if (!PARTNER_TYPES.includes(p.partnerType)) return fail('invalid_request', 400, { field: 'partnerType' }); out.partnerType = p.partnerType; }
        if (given(p.featureKey)) { if (!(await q('PartnerFeature').where({ key: p.featureKey }).first('key'))) return fail('feature_unknown', 400, { key: p.featureKey }); out.featureKey = p.featureKey; }
        if (p.scope === 'partner_type' && !out.partnerType) return fail('invalid_request', 400, { field: 'partnerType' });
        if (p.scope === 'feature' && !out.featureKey) return fail('invalid_request', 400, { field: 'featureKey' });
        if (p.scope === 'global' && (out.partnerType || out.featureKey)) return fail('invalid_request', 400, { field: 'scope' });
        let subject = {};
        if (p.scope === 'cohort') {
          const cohort = await q('PartnerCohort').where({ id: p.cohortId }).first();
          if (!cohort) return fail('cohort_not_found', 404);
          out.cohortId = cohort.id;
        }
        if (p.scope === 'account') {
          const s = await partnerSubject(p, q);
          if (s.error) return s;
          out.subjectType = p.subjectType; out.subjectId = s.user.id;
          subject = { subjectType: p.subjectType, subjectId: s.user.id };
        }
        const end = when(p.endsAt);
        if (end === undefined || (end && end <= later(effectiveFrom, now()))) return fail('invalid_request', 400, { field: 'endsAt' });
        return { payload: { ...out, endsAt: iso(end) }, ...subject, targetType: 'enforcement_rule', targetId: null, warnings: [{ code: 'shadow_only_no_restriction' }] };
      },
      async apply(trx, r, { approver, at }) {
        const p = r.payload;
        const account = p.scope === 'account' ? await ensureAccount(trx, p.subjectType, p.subjectId, approver, r.id) : null;
        const row = {
          id: uid('per'), scope: p.scope, partnerType: p.partnerType, featureKey: p.featureKey, cohortId: p.cohortId, billingAccountId: account?.id ?? null, mode: p.mode,
          startsAt: later(r.effectiveFrom ? new Date(r.effectiveFrom) : null, at), endsAt: p.endsAt ? new Date(p.endsAt) : null, reason: r.reason,
          requestId: r.id, requestedBy: r.requestedBy, approvedBy: approver, approvedAt: at,
        };
        if (row.endsAt && row.endsAt <= row.startsAt) return fail('window_elapsed', 409);
        await trx('PartnerEnforcementRule').insert(row);
        return { targetId: row.id, billingAccountId: account?.id ?? null, before: null, after: ruleShape(row, at), eventKind: 'enforcement_rule_set', entityType: 'enforcement_rule', entityId: row.id, effectiveAt: row.startsAt };
      },
    },
    enforcement_rule_end: {
      async prepare(p, { q }) {
        const rule = await q('PartnerEnforcementRule').where({ id: p.ruleId }).first();
        if (!rule) return fail('not_found', 404);
        if (rule.endsAt && new Date(rule.endsAt) <= now()) return fail('rule_ended', 409);
        return { payload: { ruleId: rule.id }, targetType: 'enforcement_rule', targetId: rule.id, warnings: [] };
      },
      async apply(trx, r, { approver, at }) {
        const before = await trx('PartnerEnforcementRule').where({ id: r.payload.ruleId }).forUpdate().first();
        // A rule that has not started yet ends the moment after it would have begun, so its dates stay in order.
        const end = new Date(Math.max(at.getTime(), new Date(before.startsAt).getTime() + 1));
        await trx('PartnerEnforcementRule').where({ id: before.id }).update({ endsAt: end, endedBy: approver, endRequestId: r.id });
        const saved = await trx('PartnerEnforcementRule').where({ id: before.id }).first();
        return { billingAccountId: before.billingAccountId, before: ruleShape(before, at), after: ruleShape(saved, at), eventKind: 'enforcement_rule_ended', entityType: 'enforcement_rule', entityId: before.id, effectiveAt: at };
      },
    },
    // A partner's operational activation or commercial start date, where the system has no event that says it.
    commercial_date_set: {
      async prepare(p, { q }) {
        if (!COMMERCIAL_DATE_KINDS.includes(p.kind)) return fail('invalid_request', 400, { field: 'kind' });
        const s = await partnerSubject(p, q);
        if (s.error) return s;
        const d = when(p.date);
        if (!d) return fail('invalid_request', 400, { field: 'date' });
        // Not before the account existed.
        if (d < new Date(s.user.createdAt)) return fail('date_before_registration', 409);
        const current = await q('PartnerCommercialDate').where({ subjectType: p.subjectType, subjectId: s.user.id, kind: p.kind }).whereNull('supersededAt').first();
        const depends = await q('PartnerCommercialArrangement').where({ status: 'approved', startBasis: p.kind === 'activation' ? 'activation' : '__none__' });
        return {
          payload: { subjectType: p.subjectType, subjectId: s.user.id, kind: p.kind, date: iso(d), evidenceRef: str(p.evidenceRef, 120) },
          subjectType: p.subjectType, subjectId: s.user.id, targetType: 'commercial_date', targetId: null,
          warnings: [...(current ? [{ code: 'replaces_approved_date', from: iso(current.date) }] : []), ...(depends.length ? [{ code: 'moves_date_relative_arrangements' }] : []), ...(!str(p.evidenceRef, 120) ? [{ code: 'no_supporting_record' }] : [])],
        };
      },
      async apply(trx, r, { approver, at }) {
        const p = r.payload;
        const current = await trx('PartnerCommercialDate').where({ subjectType: p.subjectType, subjectId: p.subjectId, kind: p.kind }).whereNull('supersededAt').forUpdate().first();
        if (current) await trx('PartnerCommercialDate').where({ id: current.id }).update({ supersededAt: at });
        const row = { id: uid('pcd'), subjectType: p.subjectType, subjectId: p.subjectId, kind: p.kind, date: new Date(p.date), reason: r.reason, requestId: r.id, requestedBy: r.requestedBy, approvedBy: approver, approvedAt: at };
        await trx('PartnerCommercialDate').insert(row);
        return { targetId: row.id, before: current ? { kind: p.kind, date: iso(current.date) } : null, after: { kind: p.kind, date: p.date, evidenceRef: p.evidenceRef ?? null }, eventKind: 'commercial_date_set', entityType: 'commercial_date', entityId: row.id, effectiveAt: row.date };
      },
    },
    launch_date_set: {
      async prepare(p) {
        const d = when(p.date);
        if (d === undefined) return fail('invalid_request', 400, { field: 'date' });
        return { payload: { date: iso(d) }, targetType: 'setting', targetId: 'commercial_launch_date', warnings: [{ code: 'moves_launch_relative_arrangements' }] };
      },
      async apply(trx, r, { approver, at }) {
        const before = await launchDate(trx);
        await trx('PartnerCommercialSetting').where({ key: 'commercial_launch_date' }).update({ value: json(r.payload.date), requestId: r.id, updatedBy: r.requestedBy, approvedBy: approver, updatedAt: at });
        return { before: { date: before }, after: { date: r.payload.date }, eventKind: 'commercial_launch_date_set', entityType: 'setting', entityId: 'commercial_launch_date', effectiveAt: at };
      },
    },
  };

  /** POST /requests: ask for a commercial change. Nothing changes until someone else approves it. */
  async function createRequest(actor, body = {}) {
    if (!REQUEST_KINDS.includes(body.kind)) return fail('invalid_request', 400, { field: 'kind' });
    const reason = str(body.reason, 500);
    if (!reason || reason.length < 3) return fail('reason_required', 400);
    const effectiveFrom = when(body.effectiveFrom);
    if (effectiveFrom === undefined) return fail('invalid_request', 400, { field: 'effectiveFrom' });
    const payloadIn = isObject(body.payload) ? body.payload : {};
    const first = await handlers[body.kind].prepare(payloadIn, { q: db, effectiveFrom });
    if (first.error) return first;
    return db.transaction(async (trx) => {
      // P5c gate (review R-12): requests for the same change are serialised, so two people asking at once cannot both
      // pass the "already pending" check; a plan version is locked (as a draft edit locks it) and checked again.
      await trx.raw('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`partner-commercial-request:${body.kind}:${first.subjectType ?? ''}:${first.subjectId ?? ''}:${first.targetId ?? ''}`]);
      let prepared = first;
      if (first.targetType === 'plan_version') {
        await trx('PartnerPlanVersion').where({ id: first.targetId }).forUpdate().first('id');
        prepared = await handlers[body.kind].prepare(payloadIn, { q: trx, effectiveFrom });
        if (prepared.error) return prepared;
      }
      const noAuthority = await commitmentRefusal(trx, body.kind, prepared, trx);
      if (noAuthority) return noAuthority;
      // The same change is not asked for twice at once.
      const pending = await trx('PartnerCommercialRequest').where({ kind: body.kind, status: 'pending' });
      const same = pending.find((r) => {
        if (prepared.subjectId) {
          if (r.subjectId !== prepared.subjectId || r.subjectType !== prepared.subjectType || (r.targetId ?? null) !== (prepared.targetId ?? null)) return false;
          // Two overrides are the same request only when they are for the same key.
          return body.kind !== 'override_grant' || r.payload?.key === prepared.payload.key;
        }
        return prepared.targetId && r.targetId === prepared.targetId;
      });
      if (same) return fail('request_already_pending', 409, { requestId: same.id });
      const row = {
        id: uid('pcr'), kind: body.kind, status: 'pending', subjectType: prepared.subjectType ?? null, subjectId: prepared.subjectId ?? null,
        targetType: prepared.targetType ?? null, targetId: prepared.targetId ?? null, payload: json(prepared.payload), reason,
        effectiveFrom, warnings: json(prepared.warnings || []), requestedBy: actor, requestedAt: now(),
      };
      await trx('PartnerCommercialRequest').insert(row);
      const saved = await trx('PartnerCommercialRequest').where({ id: row.id }).first();
      await audit(trx, { actor, action: 'partner_commercial_request_created', target: row.id, after: { kind: row.kind, payload: prepared.payload, effectiveFrom: iso(effectiveFrom), warnings: prepared.warnings || [] }, reason });
      return { request: requestShape(saved) };
    });
  }

  /** POST /requests/:id/decision { decision: 'approve' | 'reject', note }. Never by the person who asked. */
  async function decide(actor, id, body = {}) {
    if (!['approve', 'reject'].includes(body.decision)) return fail('invalid_request', 400, { field: 'decision' });
    const note = str(body.note, 500);
    if (body.decision === 'reject' && !note) return fail('reason_required', 400);
    const seen = await db('PartnerCommercialRequest').where({ id }).first();
    if (!seen) return fail('not_found', 404);
    if (seen.requestedBy === actor) {
      // Recorded: an attempt to approve one's own request is itself worth knowing about.
      await db.transaction(trx => audit(trx, { actor, action: 'partner_commercial_self_decision_refused', target: id, after: { kind: seen.kind, decision: body.decision } }));
      return fail('own_request', 403);
    }
    return db.transaction(async (trx) => {
      const r = await trx('PartnerCommercialRequest').where({ id }).forUpdate().first();
      if (r.status !== 'pending') return fail('request_not_pending', 409, { requestStatus: r.status });
      const at = now();
      if (body.decision === 'reject') {
        await trx('PartnerCommercialRequest').where({ id }).update({ status: 'rejected', decidedBy: actor, decidedAt: at, decisionNote: note });
        await audit(trx, { actor, action: 'partner_commercial_request_rejected', target: id, after: { kind: r.kind, requestedBy: r.requestedBy }, reason: note });
        return { request: requestShape(await trx('PartnerCommercialRequest').where({ id }).first()) };
      }
      // Checked again now: the world may have moved since it was asked for.
      const prepared = await handlers[r.kind].prepare(r.payload, { q: trx, effectiveFrom: r.effectiveFrom ? new Date(r.effectiveFrom) : null });
      if (prepared.error) throw Object.assign(new Error('refused'), { refusal: { ...prepared, error: prepared.error, stillPending: true } });
      const noAuthority = await commitmentRefusal(trx, r.kind, prepared, trx); // still authorised now, under the locks
      if (noAuthority) throw Object.assign(new Error('refused'), { refusal: { ...noAuthority, stillPending: true } });
      const done = await handlers[r.kind].apply(trx, r, { approver: actor, at });
      if (done.error) throw Object.assign(new Error('refused'), { refusal: { ...done, stillPending: true } });
      await trx('PartnerCommercialRequest').where({ id }).update({
        status: 'approved', decidedBy: actor, decidedAt: at, decisionNote: note, before: json(done.before), after: json(done.after),
        ...(done.targetId ? { targetId: done.targetId } : {}),
      });
      await event(trx, {
        kind: done.eventKind, billingAccountId: done.billingAccountId ?? null, subjectType: r.subjectType, subjectId: r.subjectId,
        entityType: done.entityType, entityId: done.entityId, requestId: r.id, actor: r.requestedBy, approver: actor, reason: r.reason,
        effectiveAt: done.effectiveAt, before: done.before, after: done.after,
      });
      await audit(trx, {
        actor, action: `partner_commercial_${done.eventKind}`, target: done.entityId, before: done.before,
        after: { ...((isObject(done.after) && done.after) || { value: done.after }), requestId: r.id, requestedBy: r.requestedBy, approvedBy: actor, effectiveAt: iso(done.effectiveAt) },
        reason: r.reason,
      });
      return { request: requestShape(await trx('PartnerCommercialRequest').where({ id }).first()), approved: true };
    }).then((out) => {
      // Whatever was approved may change what a partner resolves to: cached answers in this process are dropped.
      if (out?.approved) { plans.invalidate?.(); delete out.approved; }
      return out;
    }).catch((err) => {
      // A refusal rolls everything back: the request stays pending and nothing was changed.
      if (err?.refusal) return err.refusal;
      // The database's own rules (overlap, default plan, one live subscription) are the last word.
      const m = /^(partner_[a-z_]+)(?::|$)/.exec(String(err?.message || '').split(' - ').pop() || '');
      if (err?.code === 'P0001' && m) return fail(m[1], 409, { stillPending: true });
      if (err?.code === '23505') return fail('conflicting_change', 409, { constraint: err.constraint, stillPending: true });
      throw err;
    });
  }

  async function withdraw(actor, id, body = {}) {
    return db.transaction(async (trx) => {
      const r = await trx('PartnerCommercialRequest').where({ id }).forUpdate().first();
      if (!r) return fail('not_found', 404);
      if (r.requestedBy !== actor) return fail('not_your_request', 403);
      if (r.status !== 'pending') return fail('request_not_pending', 409, { requestStatus: r.status });
      await trx('PartnerCommercialRequest').where({ id }).update({ status: 'withdrawn', decisionNote: str(body.note, 500) });
      await audit(trx, { actor, action: 'partner_commercial_request_withdrawn', target: id, after: { kind: r.kind }, reason: str(body.note, 500) });
      return { request: requestShape(await trx('PartnerCommercialRequest').where({ id }).first()) };
    });
  }

  async function listRequests({ status, kind, subjectType, subjectId, limit, cursor } = {}) {
    if (given(status) && !REQUEST_STATUSES.includes(status)) return fail('invalid_filter', 400, { field: 'status' });
    if (given(kind) && !REQUEST_KINDS.includes(kind)) return fail('invalid_filter', 400, { field: 'kind' });
    let cur = null;
    if (given(cursor)) { cur = decodeCursor(cursor); if (!cur) return fail('invalid_filter', 400, { field: 'cursor' }); }
    const n = pageSize(limit);
    const q = db('PartnerCommercialRequest');
    if (given(status)) q.where({ status });
    if (given(kind)) q.where({ kind });
    if (given(subjectType) && given(subjectId)) q.where({ subjectType, subjectId });
    if (cur) q.whereRaw('("requestedAt", id) < (?, ?)', [cur.at, cur.id]);
    const rows = await q.orderBy([{ column: 'requestedAt', order: 'desc' }, { column: 'id', order: 'desc' }]).limit(n + 1);
    const page = rows.slice(0, n);
    const last = page[page.length - 1];
    const names = await staffNames([...new Set(page.flatMap(r => [r.requestedBy, r.decidedBy, r.subjectId]).filter(Boolean))]);
    return {
      kinds: [...REQUEST_KINDS],
      // Who it is about, by name, so an approver does not have to read ids.
      items: page.map(r => ({ ...requestShape(r), requestedByName: names.get(r.requestedBy) ?? null, decidedByName: names.get(r.decidedBy) ?? null, subjectName: r.subjectId ? names.get(r.subjectId) ?? null : null })),
      nextCursor: rows.length > n ? encodeCursor(last.requestedAt, last.id) : null,
    };
  }
  async function staffNames(ids) {
    const rows = ids.length ? await db('User').whereIn('id', ids).select('id', 'displayName', 'email') : [];
    return new Map(rows.map(u => [u.id, u.displayName || u.email || u.id]));
  }

  // ── Cohorts (definitions are drafted directly; membership is always approved) ──

  async function listCohorts() {
    const [cohorts, members, arrangements] = await Promise.all([
      db('PartnerCohort').orderBy([{ column: 'priority', order: 'desc' }, { column: 'key' }]),
      db('PartnerCohortMember'), db('PartnerCommercialArrangement').where({ scope: 'cohort', status: 'approved' }),
    ]);
    const at = now();
    return {
      kinds: [...COHORT_KINDS], partnerTypes: [...PARTNER_TYPES],
      cohorts: cohorts.map(c => ({
        ...cohortShape(c),
        members: members.filter(m => m.cohortId === c.id && membershipIsLive(m, at)).length,
        arrangements: arrangements.filter(a => a.cohortId === c.id).length,
      })),
    };
  }

  function cohortFields(body, existing) {
    const out = {};
    const bad = field => ({ error: 'invalid_cohort', status: 400, field });
    if (!existing || body.name !== undefined) { out.name = str(body.name, 80); if (!out.name) return bad('name'); }
    if (body.description !== undefined) out.description = str(body.description, 300);
    if (!existing || body.partnerTypes !== undefined) {
      const p = Array.isArray(body.partnerTypes) ? [...new Set(body.partnerTypes)] : [];
      if (!p.length || !p.every(x => PARTNER_TYPES.includes(x))) return bad('partnerTypes');
      out.partnerTypes = p;
    }
    if (body.priority !== undefined) { out.priority = int(body.priority, 0, 1000); if (out.priority === null) return bad('priority'); }
    if (body.status !== undefined) { if (!['active', 'retired'].includes(body.status)) return bad('status'); out.status = body.status; }
    return { fields: out };
  }

  async function createCohort(actor, body = {}) {
    const key = str(body.key, 60);
    if (!key || !/^[a-z0-9_]{2,60}$/.test(key)) return fail('invalid_cohort', 400, { field: 'key' });
    const kind = body.kind ?? 'custom';
    if (!COHORT_KINDS.includes(kind)) return fail('invalid_cohort', 400, { field: 'kind' });
    const v = cohortFields(body, null);
    if (v.error) return v;
    if (await db('PartnerCohort').where({ key }).first('id')) return fail('cohort_key_taken', 409);
    const row = { id: uid('pco'), key, kind, protected: body.protected === true, priority: 0, ...v.fields, status: 'active', createdBy: actor, updatedBy: actor };
    return db.transaction(async (trx) => {
      await trx('PartnerCohort').insert(row);
      const saved = await trx('PartnerCohort').where({ id: row.id }).first();
      await audit(trx, { actor, action: 'partner_cohort_created', target: row.id, after: cohortShape(saved), reason: str(body.reason, 500) });
      return { cohort: cohortShape(saved) };
    });
  }

  async function updateCohort(actor, id, body = {}) {
    const existing = await db('PartnerCohort').where({ id }).first();
    if (!existing) return fail('not_found', 404);
    // Whether a cohort carries commitments is decided when it is made; it is not switched off afterwards.
    if (body.protected !== undefined && (body.protected === true) !== existing.protected) return fail('invalid_cohort', 400, { field: 'protected' });
    const v = cohortFields(body, existing);
    if (v.error) return v;
    if (!Object.keys(v.fields).length) return fail('nothing_to_change', 400);
    const reason = str(body.reason, 500);
    if (existing.protected && !reason) return fail('reason_required', 400);
    return db.transaction(async (trx) => {
      await trx('PartnerCohort').where({ id }).update({ ...v.fields, updatedBy: actor, updatedAt: now() });
      const saved = await trx('PartnerCohort').where({ id }).first();
      await audit(trx, { actor, action: 'partner_cohort_updated', target: id, before: cohortShape(existing), after: cohortShape(saved), reason });
      return { cohort: cohortShape(saved) };
    }).then((out) => { plans.invalidate?.(); return out; });
  }

  async function cohortDetail(id) {
    const cohort = await db('PartnerCohort').where({ id }).first();
    if (!cohort) return fail('not_found', 404);
    const at = now();
    const [members, arrangements, launch] = await Promise.all([
      db('PartnerCohortMember as m').join('PartnerBillingAccount as a', 'a.id', 'm.billingAccountId').where('m.cohortId', id)
        .select('m.*', 'a.subjectType', 'a.subjectId').orderBy('m.startsAt', 'desc'),
      db('PartnerCommercialArrangement').where({ cohortId: id }).orderBy('approvedAt', 'desc'),
      launchDate(),
    ]);
    const names = await partnerNames(members.map(m => m.subjectId));
    return {
      cohort: cohortShape(cohort),
      members: members.map(m => ({ ...memberShape(m, at), subjectType: m.subjectType, subjectId: m.subjectId, name: names.get(m.subjectId) ?? null })),
      arrangements: arrangements.map(a => arrangementShape(a, arrangementWindow(a, { launchDate: launch }), at)),
    };
  }
  async function partnerNames(ids) {
    const rows = ids.length ? await db('User').whereIn('id', [...new Set(ids)]).select('id', 'displayName', 'email') : [];
    return new Map(rows.map(u => [u.id, u.displayName || u.email || u.id]));
  }

  // ── Lists ──────────────────────────────────────────────────────────────────

  async function listArrangements({ scope, kind, limit } = {}) {
    if (given(scope) && !['account', 'cohort'].includes(scope)) return fail('invalid_filter', 400, { field: 'scope' });
    if (given(kind) && !ARRANGEMENT_KINDS.includes(kind)) return fail('invalid_filter', 400, { field: 'kind' });
    const q = db('PartnerCommercialArrangement as x').leftJoin('PartnerBillingAccount as a', 'a.id', 'x.billingAccountId').leftJoin('PartnerCohort as c', 'c.id', 'x.cohortId')
      .select('x.*', 'a.subjectType', 'a.subjectId', 'c.key as cohortKey', 'c.name as cohortName');
    if (given(scope)) q.where('x.scope', scope);
    if (given(kind)) q.where('x.kind', kind);
    const rows = await q.orderBy('x.approvedAt', 'desc').limit(pageSize(limit));
    const [launch, users] = await Promise.all([launchDate(), db('User').whereIn('id', rows.map(r => r.subjectId).filter(Boolean)).select('id', 'displayName', 'email', 'createdAt')]);
    const at = now();
    return {
      kinds: [...ARRANGEMENT_KINDS], startBases: [...NEW_START_BASES], legacyStartBases: START_BASES.filter(b => !NEW_START_BASES.includes(b)), launchDate: launch,
      items: rows.map((r) => {
        const u = users.find(x => x.id === r.subjectId);
        return {
          ...arrangementShape(r, arrangementWindow(r, { onboardedAt: u?.createdAt ?? null, launchDate: launch }), at),
          subjectType: r.subjectType ?? null, subjectId: r.subjectId ?? null, partnerName: u ? (u.displayName || u.email || u.id) : null,
          cohortKey: r.cohortKey ?? null, cohortName: r.cohortName ?? null,
        };
      }),
    };
  }

  async function listOverrides({ state, limit } = {}) {
    const rows = await db('PartnerEntitlementOverride as o').join('PartnerBillingAccount as a', 'a.id', 'o.billingAccountId')
      .select('o.*', 'a.subjectType', 'a.subjectId').orderBy('o.createdAt', 'desc').limit(PAGE_MAX);
    const at = now();
    const names = await partnerNames(rows.map(r => r.subjectId));
    const items = rows.map(r => ({ ...overrideShape(r, at), subjectType: r.subjectType, subjectId: r.subjectId, partnerName: names.get(r.subjectId) ?? null }))
      .filter(o => !given(state) || o.state === state).slice(0, pageSize(limit));
    return { items };
  }

  async function listEvents({ subjectType, subjectId, entityType, kind, limit, cursor } = {}) {
    let cur = null;
    if (given(cursor)) { cur = decodeCursor(cursor); if (!cur) return fail('invalid_filter', 400, { field: 'cursor' }); }
    const n = pageSize(limit);
    const q = db('PartnerSubscriptionEvent');
    if (given(subjectType) && given(subjectId)) q.where({ subjectType, subjectId });
    if (given(entityType)) q.where({ entityType });
    if (given(kind)) q.where({ kind });
    if (cur) q.whereRaw('(at, id) < (?, ?)', [cur.at, cur.id]);
    const rows = await q.orderBy([{ column: 'at', order: 'desc' }, { column: 'id', order: 'desc' }]).limit(n + 1);
    const page = rows.slice(0, n);
    const last = page[page.length - 1];
    const names = await staffNames([...new Set(page.flatMap(r => [r.actor, r.approver]).filter(Boolean))]);
    return {
      items: page.map(e => ({
        id: e.id, at: iso(e.at), kind: e.kind, billingAccountId: e.billingAccountId ?? null, subjectType: e.subjectType ?? null, subjectId: e.subjectId ?? null,
        entityType: e.entityType, entityId: e.entityId, requestId: e.requestId ?? null, actor: e.actor, actorName: names.get(e.actor) ?? null,
        approver: e.approver ?? null, approverName: names.get(e.approver) ?? null, reason: e.reason ?? null, effectiveAt: iso(e.effectiveAt), before: e.before ?? null, after: e.after ?? null,
      })),
      nextCursor: rows.length > n ? encodeCursor(last.at, last.id) : null,
    };
  }

  // ── Partners and the simulator ─────────────────────────────────────────────

  /**
   * An email shown only enough to tell partners apart (P5b.1, review R-04): the first two characters and the domain.
   * The full billing email is the finance lookup's (partner_billing_lookup, audited); phone numbers are never returned.
   */
  const maskEmail = (e) => { if (!e || !String(e).includes('@')) return null; const [u, d] = String(e).split('@'); return `${u.slice(0, 2)}***@${d}`; };

  /** GET /partners: find partners by name, email or phone (matched, never returned in full), with the plan each resolves to. */
  async function searchPartners({ q: term, partnerType, limit } = {}) {
    if (given(partnerType) && !PARTNER_TYPES.includes(partnerType)) return fail('invalid_filter', 400, { field: 'partnerType' });
    const types = (given(partnerType) ? [partnerType] : PARTNER_TYPES).map(t => USER_TYPE_OF_SUBJECT_TYPE[SUBJECT_TYPE_OF_PARTNER_TYPE[t]]);
    const q = db('User').whereIn('userType', types).select('id', 'userType', 'displayName', 'email', 'phone', 'accountStatus', 'createdAt');
    const needle = str(term, 80);
    if (needle) {
      const like = `%${needle.replace(/[\\%_]/g, c => `\\${c}`)}%`;
      q.where(b => b.whereILike('displayName', like).orWhereILike('email', like).orWhereILike('phone', like).orWhere('id', needle));
    }
    const rows = await q.orderBy([{ column: 'displayName' }, { column: 'id' }]).limit(Math.min(pageSize(limit), 50));
    const items = [];
    for (const u of rows) {
      const subjectType = Object.keys(USER_TYPE_OF_SUBJECT_TYPE).find(k => USER_TYPE_OF_SUBJECT_TYPE[k] === u.userType);
      const r = await plans.resolve(subjectType, u.id);
      items.push({
        subjectType, subjectId: u.id, partnerType: PARTNER_TYPE_OF_SUBJECT_TYPE[subjectType], name: u.displayName || maskEmail(u.email) || u.id,
        email: maskEmail(u.email), accountStatus: u.accountStatus ?? null, onboardedAt: iso(u.createdAt),
        billingAccountId: r.billingAccountId ?? null, plan: r.error ? null : { key: r.plan.key, name: r.plan.name, version: r.version.version, source: r.planSource.source },
        cohorts: r.error ? [] : r.cohorts.map(c => c.key), conflicts: r.error ? 0 : r.conflicts.length,
      });
    }
    return { partnerTypes: [...PARTNER_TYPES], items };
  }

  /**
   * GET /partners/:subjectType/:subjectId — the simulator. Read-only: it explains, it never enforces.
   * Query `at` (a date) shows another moment; `previewVersionId` shows a draft or other plan version in
   * place of the partner's plan. Neither changes anything.
   */
  async function simulate(subjectType, subjectId, { at, previewVersionId } = {}) {
    const user = await subjectUser(subjectType, subjectId);
    if (!user) return fail('not_found', 404);
    const moment = when(at);
    if (moment === undefined) return fail('invalid_filter', 400, { field: 'at' });
    const r = await plans.resolve(subjectType, user.id, { at: moment, previewVersionId: str(previewVersionId) });
    if (r.error) return r;
    const t = r.at;
    const account = await accountOf(subjectType, user.id);
    const [subs, allMembers, requests, gyms] = await Promise.all([
      account ? db('PartnerSubscription').where({ billingAccountId: account.id }).orderBy('createdAt', 'desc') : [],
      account ? db('PartnerCohortMember as m').join('PartnerCohort as c', 'c.id', 'm.cohortId').where('m.billingAccountId', account.id).select('m.*', 'c.key', 'c.name', 'c.protected', 'c.priority', 'c.kind') : [],
      db('PartnerCommercialRequest').where({ subjectType, subjectId: user.id, status: 'pending' }).orderBy('requestedAt', 'desc'),
      subjectType === 'gym_owner' ? gymsBilledTo(user) : [],
    ]);
    const versions = subs.length ? await db('PartnerPlanVersion as v').join('PartnerPlan as p', 'p.id', 'v.planId').whereIn('v.id', subs.map(s => s.planVersionId)).select('v.id', 'v.version', 'v.status', 'p.key', 'p.name') : [];
    return {
      partner: { subjectType, subjectId: user.id, partnerType: r.partnerType, name: user.displayName || maskEmail(user.email) || user.id, email: maskEmail(user.email), accountStatus: user.accountStatus ?? null, onboardedAt: iso(user.createdAt) },
      at: iso(t), billingAccountId: r.billingAccountId,
      // Nothing is charged and nothing is refused, whatever this page shows.
      charging: false, enforcement: enforceMode(), restrictionsApplied: false,
      plan: { ...planShape(r.plan), version: r.version.version, versionId: r.version.id, versionStatus: r.version.status, priceTzs: r.version.priceTzs, billingPeriod: r.version.billingPeriod ?? null, source: r.planSource },
      preview: r.preview,
      features: r.features, entitlements: r.entitlements, sources: r.sources, commercialTerms: r.commercialTerms, conflicts: r.conflicts,
      subscriptions: subs.map((s) => { const v = versions.find(x => x.id === s.planVersionId); return { ...subscriptionShape(s, t), plan: v ? { key: v.key, name: v.name, version: v.version, versionStatus: v.status } : null }; }),
      cohorts: allMembers.map(m => ({ ...memberShape(m, t), key: m.key, name: m.name, kind: m.kind, protected: m.protected === true, priority: m.priority })),
      arrangements: r.arrangements.map(a => ({ ...arrangementShape(a.row, a.window, t), cohortKey: a.cohort?.key ?? null, plan: a.plan ? { key: a.plan.key, name: a.plan.name, version: a.version.version } : null })),
      overrides: r.overrides.map(o => overrideShape(o, t)),
      pendingRequests: requests.map(requestShape),
      gyms, launchDate: r.launchDate,
      // The dates an arrangement can be counted from. null = not known: nothing stands in for it.
      dates: { registration: iso(r.dates.registeredAt), verification: iso(r.dates.verifiedAt), activation: iso(r.dates.activatedAt), commercialStart: iso(r.dates.commercialStartAt), commercialLaunch: r.launchDate ?? null },
    };
  }

  /** The gyms an owner owns, and whether they are the one billed for each. */
  async function gymsBilledTo(owner) {
    const row = await db('User').where({ id: owner.id }).first('gymId', 'gymIds');
    const ids = Array.isArray(row?.gymIds) && row.gymIds.length ? row.gymIds : row?.gymId ? [row.gymId] : [];
    const gyms = ids.length ? await db('Gym').whereIn('id', ids).select('id', 'name', 'payoutOwnerId') : [];
    const out = [];
    for (const g of gyms) {
      const b = await plans.billingOwnerOfGym(g.id, { detail: true });
      out.push({ gymId: g.id, name: g.name, billedToThisOwner: b.ownerId === owner.id, basis: b.basis, coOwners: b.ownerIds.length - 1, isPayoutOwner: g.payoutOwnerId === owner.id });
    }
    return out;
  }

  /** GET /enforcement-rules: every rule with its state, and the ceiling the server sets. */
  async function listRules() {
    const rows = await db('PartnerEnforcementRule as r').leftJoin('PartnerBillingAccount as a', 'a.id', 'r.billingAccountId').leftJoin('PartnerCohort as c', 'c.id', 'r.cohortId')
      .select('r.*', 'a.subjectType', 'a.subjectId', 'c.key as cohortKey', 'c.name as cohortName').orderBy('r.approvedAt', 'desc');
    const at = now();
    const names = await partnerNames(rows.map(r => r.subjectId).filter(Boolean));
    return {
      ceiling: enforceMode(), maxMode: 'shadow', scopes: [...RULE_SCOPES], modes: [...ENFORCEMENT_MODES],
      // From most to least specific: the first live rule that matches decides.
      precedence: ['account', 'cohort', 'feature', 'partner_type', 'global'],
      items: rows.map(r => ({ ...ruleShape(r, at), subjectType: r.subjectType ?? null, subjectId: r.subjectId ?? null, partnerName: names.get(r.subjectId) ?? null, cohortKey: r.cohortKey ?? null, cohortName: r.cohortName ?? null })),
    };
  }

  /** GET /gyms/:gymId/billing-owner: who is billed for a gym, why, who else could be, and the history. */
  async function gymBillingOwner(gymId) {
    const gym = await db('Gym').where({ id: gymId }).first('id', 'name', 'payoutOwnerId');
    if (!gym) return fail('not_found', 404);
    const [b, history] = await Promise.all([plans.billingOwnerOfGym(gym.id, { detail: true }), db('PartnerGymBillingOwner').where({ gymId }).orderBy('startsAt', 'desc')]);
    const names = await partnerNames([...b.ownerIds, ...history.map(h => h.ownerUserId)]);
    return {
      gym: { id: gym.id, name: gym.name }, billingOwnerId: b.ownerId, billingOwnerName: names.get(b.ownerId) ?? null, basis: b.basis,
      // Shown for comparison only: paying a gym and billing it are decided separately.
      payoutOwnerId: gym.payoutOwnerId ?? null,
      owners: b.ownerIds.map(id => ({ id, name: names.get(id) ?? null })),
      history: history.map(h => ({ id: h.id, ownerUserId: h.ownerUserId, ownerName: names.get(h.ownerUserId) ?? null, startsAt: iso(h.startsAt), endsAt: iso(h.endsAt), reason: h.reason, requestedBy: h.requestedBy, approvedBy: h.approvedBy, requestId: h.requestId ?? null })),
    };
  }

  // ── Overview ───────────────────────────────────────────────────────────────

  async function overview() {
    const at = now();
    const [planRows, versions, features, pending, subs, cohorts, members, arrangements, overrides, launch, operators] = await Promise.all([
      db('PartnerPlan'), db('PartnerPlanVersion'), registry(),
      db('PartnerCommercialRequest').where({ status: 'pending' }).select('kind'),
      db('PartnerSubscription'), db('PartnerCohort'), db('PartnerCohortMember'), db('PartnerCommercialArrangement'),
      db('PartnerEntitlementOverride'), launchDate(),
      db('User').where({ userType: 'gym_operator' }).select('id', 'gymId', 'gymIds', 'accountStatus'),
    ]);
    const current = planRows.map(p => ({ plan: p, version: currentVersionOf(versions.filter(v => v.planId === p.id), at) })).filter(x => x.version && x.plan.status === 'active');
    const wildcard = current.filter(x => { const e = normaliseEntitlements(x.version.entitlements); return e.features[WILDCARD] === true || Number.isInteger(e.limits[WILDCARD]); });
    const perGym = new Map();
    for (const o of operators.filter(u => !CLOSED_ACCOUNTS.has(u.accountStatus))) {
      for (const g of (Array.isArray(o.gymIds) && o.gymIds.length ? o.gymIds : o.gymId ? [o.gymId] : [])) perGym.set(g, (perGym.get(g) || 0) + 1);
    }
    const coOwned = [...perGym.entries()].filter(([, n]) => n > 1).map(([g]) => g);
    const gymAccounts = await db('PartnerBillingAccount').where({ subjectType: 'gym_owner', status: 'active' }).select('id', 'subjectId');
    const ownersWithoutGyms = gymAccounts.filter((a) => { const u = operators.find(o => o.id === a.subjectId); return !u || !(Array.isArray(u.gymIds) && u.gymIds.length ? u.gymIds : u.gymId ? [u.gymId] : []).length; }).map(a => ({ billingAccountId: a.id, subjectId: a.subjectId }));
    const designated = coOwned.length ? await db('PartnerGymBillingOwner').whereIn('gymId', coOwned).whereNull('endsAt').pluck('gymId') : [];
    return {
      // The facts an admin must not be in doubt about.
      charging: false, enforcement: enforceMode(), restrictionsApplied: false, commercialLaunchDate: launch,
      counts: {
        plans: planRows.filter(p => p.status === 'active').length,
        draftVersions: versions.filter(v => v.status === 'draft').length,
        features: features.filter(f => f.status === 'active').length,
        featuresPlanned: features.filter(f => f.status === 'active' && f.availability !== 'implemented').length,
        pendingRequests: pending.length,
        subscriptionsInForce: subs.filter(s => subscriptionApplies(s, at)).length,
        cohorts: cohorts.filter(c => c.status === 'active').length,
        cohortMembers: members.filter(m => membershipIsLive(m, at)).length,
        arrangements: arrangements.filter(a => a.status === 'approved').length,
        overridesInForce: overrides.filter(o => overrideIsLive(o, at)).length,
      },
      pendingByKind: Object.fromEntries(REQUEST_KINDS.map(k => [k, pending.filter(r => r.kind === k).length]).filter(([, n]) => n)),
      // Must be cleared before any enforcement (P3): see the assessment §8B.6.
      beforeEnforcement: [
        { check: 'wildcard_plans', ok: wildcard.length === 0, detail: wildcard.map(x => ({ partnerType: x.plan.partnerType, plan: x.plan.key, version: x.version.version })) },
        { check: 'co_owned_gyms_have_a_billing_owner', ok: coOwned.length === designated.length, detail: { coOwnedGyms: coOwned.length, designated: designated.length } },
        { check: 'commercial_launch_date_set', ok: Boolean(launch), detail: { date: launch } },
        // R-11: a gym owner with a billing account and no gym left. The account and its history are kept; someone should look.
        { check: 'owner_accounts_without_gyms', ok: ownersWithoutGyms.length === 0, detail: { accounts: ownersWithoutGyms } },
      ],
    };
  }

  return {
    overview, listFeatures, createFeature, updateFeature, listPlans, createPlan, updatePlan, createDraft, updateDraft, compare,
    createRequest, decide, withdraw, listRequests, listCohorts, createCohort, updateCohort, cohortDetail,
    listArrangements, listOverrides, listEvents, searchPartners, simulate, gymBillingOwner, listRules,
  };
}
