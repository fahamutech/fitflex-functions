// Partner plans · P1 foundation (PARTNER_PLANS). Read-only: the plan catalogue, who is billed for a
// signed-in partner, and what their plan allows. Nothing here charges, refuses or writes.
//
// Who is billed (owner decision D-1, 2026-11-29):
//   gym      the gym OWNER's account (one plan for all their gyms). Gym staff inherit the plan of
//            their gym's billing owner.
//   trainer  the trainer.
//   vendor   the vendor business (Vendor.id = the vendor's User.id). Vendor staff inherit it.
// Inheriting a plan gives staff no new power: every route keeps its own role and ACL guard.
//
// A gym can have several owner accounts (see gym-payout-owner.mjs). Its billing owner is
// Gym.payoutOwnerId when that names one of the gym's owners, otherwise the gym's oldest owner
// account. The same answer every time, whoever asks.
//
// Identity V2 organisation authorisation (V2_ORG_AUTHZ): off and shadow read the gyms on the stored
// account, as the legacy guards do; enforce reads ACTIVE memberships, as requireGymAccess does.
//
// The account is always re-read from the database: the token only says who is asking. Entitlements
// are never put in the token (it lives for days; a plan can change in a minute).
import {
  PARTNER_TYPES, PARTNER_TYPE_OF_ROLE, SUBJECT_TYPE_OF_PARTNER_TYPE, SUBJECT_TYPES, PARTNER_TYPE_OF_SUBJECT_TYPE,
  SUBSCRIPTION_STATUSES, LIVE_SUBSCRIPTION_STATUSES, normaliseEntitlements, mergeEntitlements, currentVersionOf,
} from '../shared/partner-plans.mjs';
import { orgAuthzMode as defaultOrgAuthzMode, partnerPlansEnforceMode as defaultEnforceMode } from '../shared/feature-flags.mjs';

export const PARTNER_SUBSCRIPTIONS_PAGE_DEFAULT = 50;
export const PARTNER_SUBSCRIPTIONS_PAGE_MAX = 200;

const CLOSED_ACCOUNTS = new Set(['suspended', 'closed', 'deleted']);
const USER_TYPE_OF_SUBJECT_TYPE = Object.freeze({ gym_owner: 'gym_operator', trainer: 'trainer', vendor: 'vendor' });
const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const iso = v => (v == null ? null : new Date(v).toISOString());
const list = v => (Array.isArray(v) ? v : []);
const ownGymIds = row => (list(row?.gymIds).length ? list(row.gymIds) : row?.gymId ? [row.gymId] : []);

const encodeCursor = (at, id) => Buffer.from(JSON.stringify([new Date(at).toISOString(), id])).toString('base64url');
function decodeCursor(raw) {
  try {
    const [at, id] = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8'));
    if (typeof id !== 'string' || Number.isNaN(Date.parse(at))) return null;
    return { at: new Date(at), id };
  } catch { return null; }
}

const planShape = p => ({ key: p.key, partnerType: p.partnerType, name: p.name, nameSw: p.nameSw ?? null, rank: p.rank, isDefault: p.isDefault === true });
const versionShape = v => ({
  version: v.version, priceTzs: v.priceTzs, currency: v.currency, billingPeriod: v.billingPeriod ?? null,
  trialDays: v.trialDays, graceDays: v.graceDays,
});
const subscriptionShape = s => (s ? {
  status: s.status, source: s.source,
  currentPeriodStart: iso(s.currentPeriodStart), currentPeriodEnd: iso(s.currentPeriodEnd), trialEndsAt: iso(s.trialEndsAt),
  cancelAtPeriodEnd: s.cancelAtPeriodEnd === true,
} : null);

export function createPartnerPlanService({
  db,
  now = () => new Date(),
  orgAuthzMode = defaultOrgAuthzMode,
  enforceMode = defaultEnforceMode,
}) {
  const userRow = id => (id ? db('User').where({ id }).first() : null);
  const open = row => row && !CLOSED_ACCOUNTS.has(row.accountStatus);

  /** Gyms a gym account acts at: the stored list, or (enforce) its ACTIVE memberships in that role. */
  async function gymIdsOf(me) {
    if (orgAuthzMode() !== 'enforce') return ownGymIds(me);
    const role = me.userType === 'gym_operator' ? 'owner' : 'staff';
    return db('OrgMembership').where({ personaId: me.id, orgType: 'gym', role, status: 'active' }).pluck('gymId');
  }

  /** Every open owner account of a gym: the stored lists and, with memberships enforced, active owner memberships. */
  async function ownersOfGym(gymId) {
    const operators = await db('User').where({ userType: 'gym_operator' }).select('id', 'gymId', 'gymIds', 'accountStatus', 'createdAt');
    const byId = new Map(operators.filter(u => ownGymIds(u).includes(gymId)).map(u => [u.id, u]));
    if (orgAuthzMode() === 'enforce') {
      const ids = await db('OrgMembership').where({ gymId, orgType: 'gym', role: 'owner', status: 'active' }).whereNotNull('personaId').pluck('personaId');
      for (const u of operators) if (ids.includes(u.id)) byId.set(u.id, u);
    }
    return [...byId.values()].filter(open);
  }

  /** The owner account billed for a gym, or null when it has no open owner account. */
  async function billingOwnerOfGym(gymId) {
    const owners = await ownersOfGym(gymId);
    if (!owners.length) return null;
    const gym = await db('Gym').where({ id: gymId }).first('payoutOwnerId');
    const named = gym?.payoutOwnerId ? owners.find(o => o.id === gym.payoutOwnerId) : null;
    if (named) return named.id;
    return owners.sort((a, b) => (new Date(a.createdAt) - new Date(b.createdAt)) || String(a.id).localeCompare(String(b.id)))[0].id;
  }

  /**
   * Who is billed for the signed-in partner.
   * → { partnerType, subjectType, subjectId, self, gymId? } | { error, status }
   * `gymId` (gym staff only): which of their gyms to answer for; it must be one of theirs.
   */
  async function subjectOf(claims, { gymId = null } = {}) {
    const partnerType = PARTNER_TYPE_OF_ROLE[claims?.userType];
    if (!partnerType) return fail('partner_type_not_supported', 404);
    const me = await userRow(claims.sub);
    // The stored account decides: a token for a role the account no longer has is refused.
    if (!open(me) || me.userType !== claims.userType) return fail('acl_forbidden', 403);
    const subjectType = SUBJECT_TYPE_OF_PARTNER_TYPE[partnerType];

    if (me.userType === 'trainer' || me.userType === 'vendor' || me.userType === 'gym_operator') {
      return { partnerType, subjectType, subjectId: me.id, self: true };
    }
    if (me.userType === 'vendor_staff') {
      if (!me.vendorId || me.accountStatus !== 'active') return fail('acl_forbidden', 403);
      const vendor = await userRow(me.vendorId);
      if (!open(vendor) || vendor.userType !== 'vendor') return fail('subject_not_found', 404);
      return { partnerType, subjectType, subjectId: vendor.id, self: false };
    }
    // gym_staff
    const mine = [...new Set(await gymIdsOf(me))].sort();
    if (!mine.length) return fail('no_gym', 409);
    const wanted = typeof gymId === 'string' && gymId.trim() ? gymId.trim() : null;
    // Another gym's id reads as "not found", never as "exists but not yours".
    if (wanted && !mine.includes(wanted)) return fail('not_found', 404);
    const chosen = wanted || mine[0];
    const ownerId = await billingOwnerOfGym(chosen);
    if (!ownerId) return fail('billing_owner_not_found', 409);
    return { partnerType, subjectType, subjectId: ownerId, self: false, gymId: chosen };
  }

  async function defaultPlanOf(partnerType) {
    const plan = await db('PartnerPlan').where({ partnerType, isDefault: true, status: 'active' }).first();
    if (!plan) return null;
    const version = currentVersionOf(await db('PartnerPlanVersion').where({ planId: plan.id }), now());
    return version ? { plan, version } : null;
  }

  /**
   * The plan and entitlements of one billing subject. No subscription (every partner today) means
   * the default plan of their partner type.
   * → { billingAccountId, plan, version, subscription, isDefaultPlan, entitlements: { features, limits }, sources }
   *   | { error: 'plan_catalogue_unavailable', status: 503 } when no default plan is configured.
   */
  async function resolve(subjectType, subjectId) {
    const partnerType = PARTNER_TYPE_OF_SUBJECT_TYPE[subjectType];
    if (!partnerType || !subjectId) return fail('invalid_subject', 400);
    const account = await db('PartnerBillingAccount').where({ subjectType, subjectId }).first();
    let subscription = null;
    let picked = null;
    if (account && account.status === 'active') {
      subscription = await db('PartnerSubscription').where({ billingAccountId: account.id }).whereIn('status', LIVE_SUBSCRIPTION_STATUSES).first() || null;
      if (subscription) {
        const version = await db('PartnerPlanVersion').where({ id: subscription.planVersionId }).first();
        const plan = version ? await db('PartnerPlan').where({ id: version.planId }).first() : null;
        // A subscription for another kind of partner is a data error: ignore it rather than apply it.
        if (plan && plan.partnerType === partnerType) picked = { plan, version };
        else subscription = null;
      }
    }
    if (!picked) picked = await defaultPlanOf(partnerType);
    if (!picked) return fail('plan_catalogue_unavailable', 503);
    const overrides = account ? await db('PartnerEntitlementOverride').where({ billingAccountId: account.id }) : [];
    const { features, limits, sources } = mergeEntitlements(picked.version.entitlements, overrides, now());
    return {
      billingAccountId: account?.id ?? null,
      plan: picked.plan, version: picked.version, subscription,
      isDefaultPlan: !subscription,
      entitlements: { features, limits }, sources,
    };
  }

  /** GET /partner/plans: the plans a partner of this kind can be on, lowest first. */
  async function catalogue(claims) {
    const partnerType = PARTNER_TYPE_OF_ROLE[claims?.userType];
    if (!partnerType) return fail('partner_type_not_supported', 404);
    const plans = await db('PartnerPlan').where({ partnerType, status: 'active' }).orderBy([{ column: 'rank' }, { column: 'key' }]);
    const versions = plans.length ? await db('PartnerPlanVersion').whereIn('planId', plans.map(p => p.id)) : [];
    const at = now();
    const out = [];
    for (const plan of plans) {
      const version = currentVersionOf(versions.filter(v => v.planId === plan.id), at);
      if (!version) continue; // a plan with nothing approved yet is not offered
      out.push({ ...planShape(plan), ...versionShape(version), entitlements: normaliseEntitlements(version.entitlements) });
    }
    return { partnerType, plans: out };
  }

  /** GET /me/partner-plan: the signed-in partner's plan and what it allows. */
  async function myPlan(claims, { gymId = null } = {}) {
    const subject = await subjectOf(claims, { gymId });
    if (subject.error) return subject;
    const r = await resolve(subject.subjectType, subject.subjectId);
    if (r.error) return r;
    return {
      partnerType: subject.partnerType,
      // Staff learn that they inherit a plan, never whose account it is.
      billingSubject: { type: subject.subjectType, self: subject.self, ...(subject.gymId ? { gymId: subject.gymId } : {}) },
      plan: planShape(r.plan),
      version: versionShape(r.version),
      isDefaultPlan: r.isDefaultPlan,
      subscription: subscriptionShape(r.subscription),
      entitlements: r.entitlements,
      // P1: reported only. No route reads entitlements to refuse anything.
      restrictionsApplied: false,
    };
  }

  /**
   * What a signed-in partner's plan allows, for code that will ask later (P3 guards).
   * → { subject, entitlements } | { error, status }. Not used by any route in P1.
   */
  async function entitlementsFor(claims, opts = {}) {
    const subject = await subjectOf(claims, opts);
    if (subject.error) return subject;
    const r = await resolve(subject.subjectType, subject.subjectId);
    return r.error ? r : { subject, entitlements: r.entitlements };
  }

  /** GET /admin/partner-plans: every plan with every version, and how the module is switched. */
  async function adminPlans() {
    const plans = await db('PartnerPlan').orderBy([{ column: 'partnerType' }, { column: 'rank' }, { column: 'key' }]);
    const versions = await db('PartnerPlanVersion').orderBy([{ column: 'planId' }, { column: 'version', order: 'desc' }]);
    const at = now();
    return {
      enforcement: enforceMode(),
      partnerTypes: [...PARTNER_TYPES],
      plans: plans.map((p) => {
        const mine = versions.filter(v => v.planId === p.id);
        const current = currentVersionOf(mine, at);
        return {
          id: p.id, ...planShape(p), status: p.status, currentVersion: current?.version ?? null,
          versions: mine.map(v => ({
            id: v.id, ...versionShape(v), status: v.status, entitlements: normaliseEntitlements(v.entitlements),
            effectiveFrom: iso(v.effectiveFrom), effectiveTo: iso(v.effectiveTo), reason: v.reason ?? null,
            createdBy: v.createdBy ?? null, approvedBy: v.approvedBy ?? null, approvedAt: iso(v.approvedAt),
          })),
        };
      }),
    };
  }

  /**
   * GET /admin/partner-subscriptions: subscriptions, newest first.
   * Filters: status, partnerType. → { items, nextCursor } | { error: 'invalid_filter', field, status: 400 }
   */
  async function adminSubscriptions({ status, partnerType, limit, cursor } = {}) {
    const given = v => v !== undefined && v !== null && v !== '';
    if (given(status) && !SUBSCRIPTION_STATUSES.includes(status)) return fail('invalid_filter', 400, { field: 'status' });
    if (given(partnerType) && !PARTNER_TYPES.includes(partnerType)) return fail('invalid_filter', 400, { field: 'partnerType' });
    let cur = null;
    if (given(cursor)) {
      cur = decodeCursor(cursor);
      if (!cur) return fail('invalid_filter', 400, { field: 'cursor' });
    }
    const n = Math.floor(Number(limit));
    const pageSize = Number.isFinite(n) && n > 0 ? Math.min(n, PARTNER_SUBSCRIPTIONS_PAGE_MAX) : PARTNER_SUBSCRIPTIONS_PAGE_DEFAULT;

    const q = db('PartnerSubscription as s')
      .join('PartnerBillingAccount as a', 'a.id', 's.billingAccountId')
      .join('PartnerPlanVersion as v', 'v.id', 's.planVersionId')
      .join('PartnerPlan as p', 'p.id', 'v.planId')
      .select(
        's.id', 's.status', 's.source', 's.currentPeriodStart', 's.currentPeriodEnd', 's.trialEndsAt', 's.cancelAtPeriodEnd',
        's.cancelledAt', 's.createdAt', 's.updatedAt', 'a.id as billingAccountId', 'a.subjectType', 'a.subjectId',
        'p.key as planKey', 'p.name as planName', 'p.partnerType', 'v.version as planVersion', 'v.priceTzs', 'v.currency', 'v.billingPeriod',
      );
    if (given(status)) q.where('s.status', status);
    if (given(partnerType)) q.where('p.partnerType', partnerType);
    if (cur) q.whereRaw('(s."createdAt", s.id) < (?, ?)', [cur.at, cur.id]);
    const rows = await q.orderBy([{ column: 's.createdAt', order: 'desc' }, { column: 's.id', order: 'desc' }]).limit(pageSize + 1);
    const page = rows.slice(0, pageSize);
    const last = page[page.length - 1];
    return {
      items: page.map(r => ({
        id: r.id, status: r.status, source: r.source,
        billingAccountId: r.billingAccountId, subjectType: r.subjectType, subjectId: r.subjectId, partnerType: r.partnerType,
        plan: { key: r.planKey, name: r.planName, version: r.planVersion, priceTzs: r.priceTzs, currency: r.currency, billingPeriod: r.billingPeriod ?? null },
        currentPeriodStart: iso(r.currentPeriodStart), currentPeriodEnd: iso(r.currentPeriodEnd), trialEndsAt: iso(r.trialEndsAt),
        cancelAtPeriodEnd: r.cancelAtPeriodEnd === true, cancelledAt: iso(r.cancelledAt),
        createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
      })),
      nextCursor: rows.length > pageSize ? encodeCursor(last.createdAt, last.id) : null,
    };
  }

  /** GET /admin/partner-subscriptions/resolve: what one partner resolves to, and why (support view). */
  async function adminResolve({ subjectType, subjectId } = {}) {
    if (!SUBJECT_TYPES.includes(subjectType)) return fail('invalid_filter', 400, { field: 'subjectType' });
    if (typeof subjectId !== 'string' || !subjectId.trim()) return fail('invalid_filter', 400, { field: 'subjectId' });
    const id = subjectId.trim();
    const subject = await userRow(id);
    if (!subject || subject.userType !== USER_TYPE_OF_SUBJECT_TYPE[subjectType]) return fail('not_found', 404);
    const r = await resolve(subjectType, id);
    if (r.error) return r;
    return {
      subjectType, subjectId: id, partnerType: PARTNER_TYPE_OF_SUBJECT_TYPE[subjectType],
      billingAccountId: r.billingAccountId,
      plan: planShape(r.plan), version: versionShape(r.version), isDefaultPlan: r.isDefaultPlan,
      subscription: subscriptionShape(r.subscription), entitlements: r.entitlements, sources: r.sources,
      enforcement: enforceMode(), restrictionsApplied: false,
    };
  }

  return { subjectOf, resolve, catalogue, myPlan, entitlementsFor, adminPlans, adminSubscriptions, adminResolve };
}
