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
// A gym can have several owner accounts (see gym-payout-owner.mjs). Who is BILLED for it is its own
// question, separate from who is PAID (P2, owner instruction 2026-11-30):
//   1. the billing owner an admin designated and a second admin approved (PartnerGymBillingOwner),
//      while that person is still an open owner account of the gym;
//   2. otherwise, as a temporary fallback for the dormant module, Gym.payoutOwnerId when it names one
//      of the gym's owners, otherwise the gym's oldest owner account.
// The same answer every time, whoever asks. A change of payout owner never moves a subscription:
// subscriptions belong to an owner's billing account, not to the gym.
//
// Gym staff whose gyms are billed to DIFFERENT owners must say which gym they mean (?gymId=);
// without it the answer is 409 gym_context_required. No gym is ever picked for them.
//
// Identity V2 organisation authorisation (V2_ORG_AUTHZ): off and shadow read the gyms on the stored
// account, as the legacy guards do; enforce reads ACTIVE memberships, as requireGymAccess does.
//
// The account is always re-read from the database: the token only says who is asking. Entitlements
// are never put in the token (it lives for days; a plan can change in a minute).
import {
  PARTNER_TYPES, PARTNER_TYPE_OF_ROLE, SUBJECT_TYPE_OF_PARTNER_TYPE, SUBJECT_TYPES, PARTNER_TYPE_OF_SUBJECT_TYPE,
  SUBSCRIPTION_STATUSES, LIVE_SUBSCRIPTION_STATUSES, normaliseEntitlements, currentVersionOf,
} from '../shared/partner-plans.mjs';
import { resolveCommercial, arrangementWindow, membershipIsLive } from '../shared/partner-commercial.mjs';
import { orgAuthzMode as defaultOrgAuthzMode, partnerPlansEnforceMode as defaultEnforceMode } from '../shared/feature-flags.mjs';
import { partnerAddOnsOn as defaultAddOnsOn } from '../shared/feature-flags.mjs';
import { LIVE_ADDON_STATES } from '../shared/partner-addons.mjs';

export const PARTNER_SUBSCRIPTIONS_PAGE_DEFAULT = 50;
export const PARTNER_SUBSCRIPTIONS_PAGE_MAX = 200;
/** How long a resolved answer may be reused in one process: the maximum stale window across processes. */
export const RESOLVE_CACHE_MS = 30_000;
const RESOLVE_CACHE_MAX = 5_000;
/** The earliest of the given dates that is still ahead of `at`, or null. */
function nextChange(dates, at) {
  const ahead = dates.filter(Boolean).map(d => new Date(d).getTime()).filter(t => t > at.getTime());
  return ahead.length ? new Date(Math.min(...ahead)) : null;
}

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
  // P4b: do add-ons count in the resolved entitlements? (PARTNER_ADDONS; off = exactly as before)
  addOnsOn = defaultAddOnsOn,
  orgAuthzMode = defaultOrgAuthzMode,
  enforceMode = defaultEnforceMode,
}) {
  // `q` (P7.0 L-2): the caller's transaction, so authority can be read again inside a purchase. Default: the pool.
  const userRow = (id, q = db) => (id ? q('User').where({ id }).first() : null);
  const open = row => row && !CLOSED_ACCOUNTS.has(row.accountStatus);

  /** Gyms a gym account acts at: the stored list, or (enforce) its ACTIVE memberships in that role. */
  async function gymIdsOf(me, q = db) {
    if (orgAuthzMode() !== 'enforce') return ownGymIds(me);
    const role = me.userType === 'gym_operator' ? 'owner' : 'staff';
    return q('OrgMembership').where({ personaId: me.id, orgType: 'gym', role, status: 'active' }).pluck('gymId');
  }

  /** Every open owner account of a gym: the stored lists and, with memberships enforced, active owner memberships. */
  async function ownersOfGym(gymId, q = db) {
    const operators = await q('User').where({ userType: 'gym_operator' }).select('id', 'gymId', 'gymIds', 'accountStatus', 'createdAt');
    const byId = new Map(operators.filter(u => ownGymIds(u).includes(gymId)).map(u => [u.id, u]));
    if (orgAuthzMode() === 'enforce') {
      const ids = await q('OrgMembership').where({ gymId, orgType: 'gym', role: 'owner', status: 'active' }).whereNotNull('personaId').pluck('personaId');
      for (const u of operators) if (ids.includes(u.id)) byId.set(u.id, u);
    }
    return [...byId.values()].filter(open);
  }

  /**
   * The owner account billed for a gym, or null when it has no open owner account.
   * `detail` also says how it was decided: designated | payout_owner | oldest_owner.
   */
  async function billingOwnerOfGym(gymId, { detail = false } = {}) {
    const owners = await ownersOfGym(gymId);
    const out = (ownerId, basis) => (detail ? { ownerId, basis, ownerIds: owners.map(o => o.id) } : ownerId);
    if (!owners.length) return out(null, 'no_owner_account');
    const at = now();
    const designated = await db('PartnerGymBillingOwner').where({ gymId }).where('startsAt', '<=', at)
      .where(b => b.whereNull('endsAt').orWhere('endsAt', '>', at)).orderBy('startsAt', 'desc').first();
    // A designated owner who has since left the gym or closed their account no longer counts.
    if (designated && owners.some(o => o.id === designated.ownerUserId)) return out(designated.ownerUserId, 'designated');
    const gym = await db('Gym').where({ id: gymId }).first('payoutOwnerId');
    const named = gym?.payoutOwnerId ? owners.find(o => o.id === gym.payoutOwnerId) : null;
    if (named) return out(named.id, 'payout_owner');
    return out(owners.sort((a, b) => (new Date(a.createdAt) - new Date(b.createdAt)) || String(a.id).localeCompare(String(b.id)))[0].id, 'oldest_owner');
  }

  /**
   * P6.1 §3 (owner decision, 23 Dec 2026): billing AUTHORITY is explicit. Only a current designation in
   * PartnerGymBillingOwner (set through the approved `billing_owner_set` request) lets a gym owner buy or change
   * anything commercial. Being the payout owner, the oldest owner, an operational owner or a co-owner grants nothing.
   * `billingOwnerOfGym` (with its payout-owner and oldest-owner fallbacks) still decides whose EXISTING plan a gym's staff
   * read, so operational access, existing subscriptions and protected benefits are kept; it is attribution, not authority.
   * → { authorised: true, basis } | { authorised: false, reason: billing_owner_not_designated | billed_to_another_owner | staff, gymIds? }
   */
  async function commercialAuthorityOf(subject, { trx = null } = {}) {
    if (!subject || subject.error) return { authorised: false, reason: 'no_subject' };
    if (!subject.self) return { authorised: false, reason: 'staff' };
    // Trainers and vendors are their own billing account.
    if (subject.subjectType !== 'gym_owner') return { authorised: true, basis: 'own_account' };
    const q = trx || db;
    const me = await userRow(subject.subjectId, q);
    if (!me) return { authorised: false, reason: 'billing_owner_not_designated', gymIds: [] };
    const gyms = [...new Set(await gymIdsOf(me, q))].sort();
    if (!gyms.length) return { authorised: false, reason: 'billing_owner_not_designated', gymIds: [] };
    // P7.0 L-2: inside a purchase, hold every one of the owner's gyms' billing-owner locks (shared, in gym order) for the
    // rest of the transaction. A designation change takes the same lock exclusively (billing_owner_set apply), so it
    // either commits before this read (and is seen) or waits until the purchase has committed.
    if (trx) for (const gymId of gyms) await lockGymBillingOwner(trx, gymId, { shared: true });
    const at = now();
    const rows = await q('PartnerGymBillingOwner').whereIn('gymId', gyms).where('startsAt', '<=', at)
      .where(b => b.whereNull('endsAt').orWhere('endsAt', '>', at)).orderBy('startsAt', 'desc');
    const current = new Map();
    for (const r of rows) if (!current.has(r.gymId)) current.set(r.gymId, r);
    const designatedToMe = [];
    const excluded = []; // P7.0 closure §3: which gyms a usage-only purchase does NOT cover, and why
    let elsewhere = false;
    let undecided = false;
    for (const gymId of gyms) {
      const row = current.get(gymId);
      if (!row) { undecided = true; excluded.push({ gymId, reason: 'billing_owner_not_designated' }); continue; }
      // A designation only counts while that person is still an open owner of the gym.
      const owners = await ownersOfGym(gymId, q);
      if (!owners.some(o => o.id === row.ownerUserId)) { undecided = true; excluded.push({ gymId, reason: 'billing_owner_not_designated' }); continue; }
      if (row.ownerUserId === subject.subjectId) designatedToMe.push(gymId); else { elsewhere = true; excluded.push({ gymId, reason: 'billed_to_another_owner' }); }
    }
    if (designatedToMe.length && !undecided) return { authorised: true, basis: 'designated', gymIds: designatedToMe };
    // OD-1 (owner decision, 24 Dec 2026): authority at the affected scope. Plans and entitlement add-ons belong to the
    // whole owner account (one PartnerBillingAccount, no location scope), and the owner acts at every one of their gyms
    // with that account, so while any of their gyms is undecided they stay refused (conservative, as in M-3). Usage is
    // different: a gym's usage is funded only when that gym is designated to the funding account (usage-service
    // `allocate`), so prepaid usage packs and postpaid overage cover bought now can only ever be used at the gyms in
    // `scope.gymIds`. `scope` names that narrower authority; it never makes `authorised` true.
    if (designatedToMe.length) return { authorised: false, reason: 'billing_owner_not_designated', gymIds: gyms, scope: { usageOnly: true, gymIds: designatedToMe, excluded } };
    return { authorised: false, reason: elsewhere ? 'billed_to_another_owner' : 'billing_owner_not_designated', gymIds: gyms };
  }

  /** P7.0 L-2: the per-gym billing-owner lock (transaction-scoped advisory lock; shared for purchases, exclusive for changes). */
  async function lockGymBillingOwner(trx, gymId, { shared = false } = {}) {
    await trx.raw(`SELECT ${shared ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock'}(hashtextextended(?, 0))`, [`partner_gym_billing_owner:${gymId}`]);
  }

  /**
   * P7.0 L-2: a guard a purchase runs INSIDE its own transaction, after its account lock: authority is read again under
   * the gym billing-owner locks, never only before the transaction. `usageOnly`: usage-scoped authority (OD-1) is enough.
   * → null (allowed) | { error, status }
   */
  function authorityGuard(subject, { usageOnly = false } = {}) {
    return async (trx) => {
      const a = await commercialAuthorityOf(subject, { trx });
      if (a.authorised || (usageOnly && a.scope?.usageOnly)) return null;
      return { error: a.reason || 'billing_owner_not_designated', status: 409 };
    };
  }

  /**
   * P7.0 final integration §2 (owner instruction, 30 Dec 2026): the same billing-authority rule for an ADMIN action that
   * creates or increases a partner's commercial commitment (a paid or complimentary plan, a trial, a feature or capacity
   * grant, an add-on, a one-time charge). Holding the partner_billing or partner_commercial permission is not commercial
   * ownership: a gym owner must hold the authority the partner would need to do it themselves. Account-wide commitments
   * need every gym designated to them; usage-only products (`usageOnly`) are enough with the usage-scoped authority (OD-1).
   * Trainers and vendors are their own account. With `trx`, read under the shared gym billing-owner locks (L-2).
   * → null (allowed) | { error, status }
   */
  async function commitmentAuthority(subjectType, subjectId, { usageOnly = false, trx = null } = {}) {
    if (!SUBJECT_TYPES.includes(subjectType) || !subjectId) return { error: 'subject_not_found', status: 404 };
    if (subjectType !== 'gym_owner') return null;
    const a = await commercialAuthorityOf({ self: true, subjectType, subjectId }, { trx });
    if (a.authorised || (usageOnly && a.scope?.usageOnly)) return null;
    return { error: a.reason || 'billing_owner_not_designated', status: 409 };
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
    if (wanted) {
      const ownerId = await billingOwnerOfGym(wanted);
      if (!ownerId) return fail('billing_owner_not_found', 409);
      return { partnerType, subjectType, subjectId: ownerId, self: false, gymId: wanted };
    }
    // No gym named: answer only when every one of their gyms is billed to the same owner.
    const owners = new Map();
    for (const id of mine) owners.set(id, await billingOwnerOfGym(id));
    const distinct = [...new Set([...owners.values()].filter(Boolean))];
    if (!distinct.length) return fail('billing_owner_not_found', 409);
    if (distinct.length > 1 || [...owners.values()].some(o => !o)) return fail('gym_context_required', 409, { gymIds: mine });
    return { partnerType, subjectType, subjectId: distinct[0], self: false, ...(mine.length === 1 ? { gymId: mine[0] } : {}) };
  }

  async function defaultPlanOf(partnerType, at = now(), q = db) {
    const plan = await q('PartnerPlan').where({ partnerType, isDefault: true, status: 'active' }).first();
    if (!plan) return null;
    const version = currentVersionOf(await q('PartnerPlanVersion').where({ planId: plan.id }), at);
    return version ? { plan, version } : null;
  }

  async function versionWithPlan(versionId, q = db) {
    const version = versionId ? await q('PartnerPlanVersion').where({ id: versionId }).first() : null;
    const plan = version ? await q('PartnerPlan').where({ id: version.planId }).first() : null;
    return plan ? { plan, version } : null;
  }

  /**
   * The plan and entitlements of one billing subject at `at` (default: now). No subscription and no
   * arrangement (every partner today) means the default plan of their partner type. The rules and
   * their order are in src/shared/partner-commercial.mjs (resolveCommercial).
   * `previewVersionId`: show what a DRAFT or other version would give instead; changes nothing.
   * → { billingAccountId, plan, version, subscription, isDefaultPlan, entitlements, sources, features,
   *     commercialTerms, conflicts, cohorts, arrangements, overrides, ... }
   *   | { error: 'plan_catalogue_unavailable', status: 503 } when no default plan is configured.
   */
  // `withoutAddOns`: the plan and arrangements alone (is an add-on redundant?). `extraAddOns`: hypothetical add-ons
  // merged in for a simulation. Neither writes anything.
  async function resolve(subjectType, subjectId, { at = null, previewVersionId = null, withoutAddOns = false, extraAddOns = [], q = db } = {}) {
    // `q`: a caller's open transaction (P5a BL-41: one connection per usage transaction, not two).
    const partnerType = PARTNER_TYPE_OF_SUBJECT_TYPE[subjectType];
    if (!partnerType || !subjectId) return fail('invalid_subject', 400);
    const when = at || now();
    const found = await q('PartnerBillingAccount').where({ subjectType, subjectId }).first();
    const account = found && found.status === 'active' ? found : null;
    const [registry, defaultPlan, launch, subject, kyc, approvedDates] = await Promise.all([
      q('PartnerFeature').select('*'),
      defaultPlanOf(partnerType, when, q),
      q('PartnerCommercialSetting').where({ key: 'commercial_launch_date' }).first('value'),
      q('User').where({ id: subjectId }).first('createdAt'),
      // Verification: the day the partner's KYC case was approved (suspended cases were approved first).
      q('PartnerKycCase').where({ userId: subjectId }).whereIn('status', ['approved', 'suspended']).whereNotNull('decidedAt').orderBy('decidedAt').first('decidedAt'),
      q('PartnerCommercialDate').where({ subjectType, subjectId }).whereNull('supersededAt').select('kind', 'date'),
    ]);
    let subscription = null;
    let memberships = [];
    let cohorts = [];
    let arrangementRows = [];
    let overrides = [];
    let addOns = [];
    if (account) {
      const row = await q('PartnerSubscription').where({ billingAccountId: account.id }).whereIn('status', LIVE_SUBSCRIPTION_STATUSES).first();
      const picked = row ? await versionWithPlan(row.planVersionId, q) : null;
      if (picked) subscription = { row, ...picked };
      memberships = await q('PartnerCohortMember').where({ billingAccountId: account.id });
      const liveCohortIds = memberships.filter(m => membershipIsLive(m, when)).map(m => m.cohortId);
      cohorts = liveCohortIds.length
        ? (await q('PartnerCohort').whereIn('id', liveCohortIds).where({ status: 'active' })).filter(c => c.partnerTypes.includes(partnerType))
        : [];
      arrangementRows = await q('PartnerCommercialArrangement')
        .where(b => { b.where({ billingAccountId: account.id }); if (cohorts.length) b.orWhereIn('cohortId', cohorts.map(c => c.id)); });
      overrides = await q('PartnerEntitlementOverride').where({ billingAccountId: account.id });
      // P4b: add-ons the account holds and whose period includes `when`. Ignored unless PARTNER_ADDONS is on.
      if (addOnsOn() && !withoutAddOns) {
        const rows = await q('PartnerAddOnInstance as i').join('PartnerAddOnVersion as v', 'v.id', 'i.addOnVersionId').join('PartnerAddOn as a', 'a.id', 'i.addOnId')
          .where('i.billingAccountId', account.id).whereIn('i.status', LIVE_ADDON_STATES)
          .select('i.id', 'i.addOnId', 'i.quantity', 'i.status', 'i.currentPeriodStart', 'i.currentPeriodEnd', 'i.graceEndsAt', 'v.grants', 'v.mergeMethod', 'a.key as addOnKey');
        addOns = rows.filter(i => (!i.currentPeriodStart || new Date(i.currentPeriodStart) <= when)
          && (i.status === 'grace' ? (!i.graceEndsAt || new Date(i.graceEndsAt) > when) : (!i.currentPeriodEnd || new Date(i.currentPeriodEnd) > when)));
      }
    }
    // The dates an arrangement can be counted from. One that is not known stays null: it is never replaced by another.
    const context = {
      registeredAt: subject?.createdAt ?? null,
      verifiedAt: kyc?.decidedAt ?? null,
      // Operational activation has no authoritative field in the system: it is an approved record or it is unknown.
      activatedAt: approvedDates.find(d => d.kind === 'activation')?.date ?? null,
      commercialStartAt: approvedDates.find(d => d.kind === 'commercial_start')?.date ?? null,
      launchDate: launch?.value ?? null,
    };
    const arrangements = [];
    for (const row of arrangementRows) {
      const grant = row.kind === 'plan_grant' || row.kind === 'grandfather' ? await versionWithPlan(row.terms?.planVersionId, q) : null;
      arrangements.push({ row, window: arrangementWindow(row, context), cohort: cohorts.find(c => c.id === row.cohortId) || null, plan: grant?.plan ?? null, version: grant?.version ?? null });
    }
    const previewVersion = previewVersionId ? await versionWithPlan(previewVersionId, q) : null;
    if (previewVersionId && (!previewVersion || previewVersion.plan.partnerType !== partnerType)) return fail('preview_version_not_found', 404);
    if (extraAddOns.length && addOnsOn()) addOns = [...addOns, ...extraAddOns];
    const r = resolveCommercial({ partnerType, defaultPlan, subscription, arrangements, overrides, registry, now: when, previewVersion, addOns });
    if (r.error) return fail(r.error, 503);
    return {
      billingAccountId: account?.id ?? null, partnerType, at: when,
      ...r,
      cohorts: cohorts.map(c => ({ ...c, membership: memberships.find(m => m.cohortId === c.id && membershipIsLive(m, when)) })),
      arrangements, overrides, launchDate: context.launchDate, onboardedAt: context.registeredAt, dates: context,
      // The next moment a date in this answer changes it (something starts or ends). A cached copy is not kept past it.
      nextChangeAt: nextChange([
        subscription?.row.currentPeriodStart, subscription?.row.currentPeriodEnd,
        ...arrangements.flatMap(a => [a.window.startsAt, a.window.endsAt]),
        ...overrides.flatMap(o => [o.startsAt, o.expiresAt]),
        ...memberships.flatMap(m => [m.startsAt, m.endsAt]),
        ...addOns.flatMap(i => [i.currentPeriodEnd, i.graceEndsAt]),
      ], when),
    };
  }

  // ── Short-lived cache (P3) ─────────────────────────────────────────────────
  // The shadow guard resolves a partner on every observed request. Answers are kept for at most
  // RESOLVE_CACHE_MS in THIS process, never past the next start or end date inside them, and are all dropped
  // when anything commercial is approved here (invalidate()). Other server processes learn of a change when
  // their own copy runs out: the longest any process can serve a stale answer is RESOLVE_CACHE_MS.
  const cache = new Map();
  const cacheStats = { hits: 0, misses: 0, invalidations: 0 };
  function invalidate() { cache.clear(); cacheStats.invalidations += 1; }
  async function resolveCached(subjectType, subjectId, { previewVersionId = null } = {}) {
    const key = `${subjectType}:${subjectId}:${previewVersionId ?? ''}`;
    const at = now();
    const hit = cache.get(key);
    if (hit && hit.until > at.getTime()) { cacheStats.hits += 1; return hit.value; }
    cacheStats.misses += 1;
    const value = await resolve(subjectType, subjectId, { previewVersionId });
    if (!value.error) {
      const boundary = value.nextChangeAt ? new Date(value.nextChangeAt).getTime() : Infinity;
      if (cache.size >= RESOLVE_CACHE_MAX) cache.delete(cache.keys().next().value);
      cache.set(key, { value, until: Math.min(at.getTime() + RESOLVE_CACHE_MS, boundary) });
    }
    return value;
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

  return { subjectOf, gymIdsOf, commercialAuthorityOf, authorityGuard, commitmentAuthority, lockGymBillingOwner, resolve, resolveCached, invalidate, cacheStats: () => ({ ...cacheStats, size: cache.size, ttlMs: RESOLVE_CACHE_MS }), billingOwnerOfGym, ownersOfGym, versionWithPlan, catalogue, myPlan, entitlementsFor, adminPlans, adminSubscriptions, adminResolve };
}
