// Partner relationships P1 · where a gym stands, read live from the records that own each fact (docs/partner-relationships.md).
// Reads only. Every milestone answers four separate questions:
//   applies    does it mean anything for this gym? (a gym that registered itself was never a directory draft)
//   now        is it true at this moment?
//   reached    was it ever true? A later suspension does not undo it
//   reachedAt  when, only where a record says so; null = the date was not recorded
// plus `note`, a code for the reason, and `basis`, the record it was read from. Decides nothing: whether a gym may sell or admit
// is asked of the existing gates (gym-commerce-gate, partner-gate).
import { COMMERCIAL, LISTING, OPERATING, ORIGIN, OWNERSHIP } from '../shared/gym-state.mjs';
import { GYM_PURPOSES } from '../shared/gym-eligibility.mjs';
import { whereMemberPayment } from '../shared/payment-product.mjs';
import { ENGAGED_RESPONSES } from '../shared/partner-relationship-rules.mjs';
import { activationChecks } from './gym-activation-service.mjs';

export const MILESTONES = Object.freeze(['directory_draft', 'permission_to_publish', 'listing_published', 'owner_engaged', 'claim_submitted', 'ownership_verified',
  'onboarding_completed', 'commercial_approval', 'partner_activated', 'bookable', 'first_visit', 'first_transaction']);
/** Outside the directory's own checklist, what onboarding means today: who owns it, what members see, what it costs, who they are. */
const ONBOARDING_KEYS = ['owner', 'profile', 'prices', 'kyc'];
const COLUMNS = ['id', 'name', 'location', 'listingOrigin', 'commercialStatus', 'ownershipStatus', 'listingVisibility', 'operatingStatus', 'ownerReviewRequired', 'mergedIntoGymId', 'archivedAt', 'createdAt', 'status',
  'commercialStatusReason', 'stateChangedAt', 'tier', 'commissionRate', 'ratePerDay', 'ratePerWeek', 'ratePerMonth', 'perVisitRate', 'coordinates', 'images', 'amenities', 'equipment', 'venueType', 'accessMode', 'adminRegionId', 'adminDistrictId'];
const iso = v => (v ? new Date(v).toISOString() : null);
const earliest = (...dates) => iso(dates.filter(Boolean).map(d => +new Date(d)).sort((a, b) => a - b)[0]);
const latest = (...dates) => iso(dates.filter(Boolean).map(d => +new Date(d)).sort((a, b) => b - a)[0]);
const json = v => (typeof v === 'string' ? JSON.parse(v) : v);

/** SQL (alias g = "Gym"): active, owned, and an owner whose KYC is approved. The founder's definition of an activated partner (D4). */
export const ACTIVATED_SQL = `(g."commercialStatus" = 'active' AND g."ownershipStatus" = 'claimed' AND g."mergedIntoGymId" IS NULL AND EXISTS (
  SELECT 1 FROM "User" o JOIN "PartnerKycCase" k ON k."userId" = o.id AND k."partnerType" = 'gym_owner' AND k.status = 'approved'
  WHERE o."userType" = 'gym_operator' AND COALESCE(o."accountStatus", 'active') NOT IN ('suspended', 'deleted') AND (o."gymId" = g.id OR g.id = ANY(COALESCE(o."gymIds", ARRAY[]::text[])))))`;
/** SQL: a branch that still counts towards conversion (not closed for good, not merged into another record). */
export const COUNTS_SQL = `(g."operatingStatus" <> 'permanently_closed' AND g."mergedIntoGymId" IS NULL)`;

export function createPartnerLifecycleService({ db, gymGate, partnerGate, kycOf }) {
  const group = (rows, key) => rows.reduce((m, r) => m.set(r[key], [...(m.get(r[key]) ?? []), r]), new Map());

  /** Everything the milestones are read from, for all the gyms at once. */
  async function load(ids) {
    const gyms = await db('Gym').whereIn('id', ids).select(COLUMNS);
    const [permissions, claims, audits, owners, visits, payments, settlements] = await Promise.all([
      db('GymPublicationPermission').whereIn('gymId', ids).where('decision', 'granted').groupBy('gymId').select('gymId').min({ at: 'recordedAt' }),
      db('GymClaim').whereIn('gymId', ids).orderBy('createdAt').select('gymId', 'claimantUserId', 'status', 'createdAt', 'decidedAt'),
      db('AuditLog').whereIn('target', ids).whereIn('action', ['gym_directory_published', 'gym_activated', 'gym_state_changed']).orderBy('at').select('target', 'action', 'at', 'before', 'after'),
      db('User as u').join('Gym as g', j => j.on(db.raw('(u."gymId" = g.id OR g.id = ANY(COALESCE(u."gymIds", ARRAY[]::text[])))'))).whereIn('g.id', ids).where('u.userType', 'gym_operator')
        .where(b => b.whereNull('u.accountStatus').orWhereNotIn('u.accountStatus', ['suspended', 'deleted'])).orderBy('u.createdAt').orderBy('u.id').select('g.id as gymId', 'u.id', 'u.createdAt'),
      db('Checkin').whereIn('gymId', ids).where('status', 'valid').groupBy('gymId').select('gymId').min({ at: 'timestamp' }),
      // A member's confirmed payment for the gym itself: its own plan or pass. Not shop orders collected there, trainers' sessions, events or partner bills.
      whereMemberPayment(db('PaymentRequest as p')).leftJoin('GymPassPurchase as x', 'x.id', 'p.passPurchaseId').where('p.status', 'approved').where('p.amountTzs', '>', 0)
        .whereNull('p.orderId').whereNull('p.bookingGroupId').whereNull('p.eventOrderId').whereRaw('COALESCE(p."gymId", x."gymId") = ANY(?)', [ids])
        .select('p.passPurchaseId', db.raw('COALESCE(p."gymId", x."gymId") as "gymId"'), db.raw('COALESCE(p."verifiedAt", p."decidedAt") as at'),
          db.raw(`p."amountTzs" > COALESCE((SELECT sum(r."amountTzs") FROM "Refund" r WHERE r."paymentRequestId" = p.id AND r.status = 'paid'), 0) as kept`)),
      db('GymSettlement').whereIn('gymId', ids).where('mode', 'live').whereIn('status', ['approved', 'payable', 'paid']).where('preliminaryTzs', '>', 0).groupBy('gymId').select('gymId').min({ at: 'approvedAt' }),
    ]);
    const ownerIds = [...new Set(owners.map(o => o.id))];
    const kycHistory = ownerIds.length ? await db('PartnerKycEvent as e').join('PartnerKycCase as c', 'c.id', 'e.caseId').where('c.partnerType', 'gym_owner').whereIn('c.userId', ownerIds)
      .where({ 'e.eventType': 'status_changed', 'e.toStatus': 'approved' }).groupBy('c.userId').select('c.userId').min({ at: 'e.at' }) : [];
    const kyc = new Map();
    for (const id of ownerIds) kyc.set(id, await kycOf(id));
    const effective = new Map((ids.length ? await db.select(db.raw('id, gym_effective_permission(id) as said')).from('Gym').whereIn('id', ids) : []).map(r => [r.id, r.said]));
    const at = rows => new Map(rows.map(r => [r.gymId, r.at]));
    return { gyms, permitted: at(permissions), claims: group(claims, 'gymId'), audits: group(audits, 'target'), owners: group(owners, 'gymId'), visits: at(visits), payments: group(payments, 'gymId'),
      settled: at(settlements), approvedKyc: new Map(kycHistory.map(r => [r.userId, r.at])), kyc, effective };
  }

  /** `heard`: { at, response } what this business last and first answered, from the relationship's own history. */
  async function milestonesOf(gym, d, heard) {
    const directory = gym.listingOrigin === ORIGIN.DIRECTORY;
    const live = !gym.mergedIntoGymId && !gym.archivedAt;
    const claims = d.claims.get(gym.id) ?? []; const audits = d.audits.get(gym.id) ?? []; const owners = d.owners.get(gym.id) ?? [];
    const active = gym.commercialStatus === COMMERCIAL.ACTIVE;
    const seen = owners.map(o => ({ ...o, case: d.kyc.get(o.id)?.case ?? null, approvedAt: d.approvedKyc.get(o.id) ?? null }));
    const verifiedOwner = seen.find(o => o.case?.status === 'approved') ?? null;
    const everVerified = seen.filter(o => o.approvedAt || o.case?.status === 'approved');
    const kycAt = earliest(...everVerified.map(o => o.approvedAt));
    const approvedClaim = claims.find(c => c.status === 'approved') ?? null;
    const was = (a, when) => a.action !== 'gym_directory_published' && json(a[when])?.commercialStatus === COMMERCIAL.ACTIVE;
    const openedByStaff = audits.filter(a => was(a, 'after') && !was(a, 'before')); // the step to active, not a later edit while active
    const m = {};
    const put = (key, applies, now, reached, reachedAt = null, note = null, basis = null) => {
      m[key] = applies ? { key, applies: true, now: Boolean(now), reached: Boolean(now || reached), reachedAt: now || reached ? iso(reachedAt) : null, note, basis } : { key, applies: false, now: false, reached: false, reachedAt: null, note: 'not_a_directory_gym', basis: null };
    };

    put('directory_draft', directory, live && gym.commercialStatus === COMMERCIAL.NONE && gym.listingVisibility === LISTING.DRAFT, true, gym.createdAt, gym.archivedAt ? 'archived' : null, 'gym');
    const said = d.effective.get(gym.id) ?? null;
    put('permission_to_publish', directory, said === 'granted', d.permitted.has(gym.id), d.permitted.get(gym.id), said ? `owner_${said}` : 'owner_not_asked', 'permission');
    const published = audits.find(a => a.action === 'gym_directory_published');
    put('listing_published', directory, live && gym.listingVisibility === LISTING.PUBLISHED, published, published?.at, live && gym.listingVisibility === LISTING.UNLISTED ? 'unlisted' : null, 'gym');

    const first = claims[0] ?? null; const lastClaim = claims.at(-1) ?? null;
    // The owner of a directory gym may have had an account for years; there, only the claim is about this gym.
    const engagedAt = earliest(heard?.engagedAt, first?.createdAt, directory ? null : owners[0]?.createdAt);
    put('owner_engaged', true, engagedAt && heard?.last !== 'refused', engagedAt, engagedAt, heard?.last === 'refused' ? 'refused' : null, !engagedAt ? null : engagedAt === iso(heard?.engagedAt) ? 'activity' : engagedAt === iso(first?.createdAt) ? 'claim' : 'owner_account');
    put('claim_submitted', directory, claims.some(c => ['submitted', 'info_requested', 'approved'].includes(c.status)), first, first?.createdAt, lastClaim ? `claim_${lastClaim.status}` : null, 'claim');

    const claimed = gym.ownershipStatus === OWNERSHIP.CLAIMED && owners.length > 0;
    const claimHolds = Boolean(approvedClaim) && owners.some(o => o.id === approvedClaim.claimantUserId);
    put('ownership_verified', true, claimed && (claimHolds || verifiedOwner), approvedClaim || everVerified.length, earliest(approvedClaim?.decidedAt, kycAt),
      gym.ownershipStatus === OWNERSHIP.DISPUTED ? 'disputed' : !owners.length ? 'no_owner' : claimed && !claimHolds && !verifiedOwner ? 'claimed_not_verified' : null, approvedClaim ? 'claim' : 'kyc');

    const owner = verifiedOwner ?? seen[0] ?? null;
    const checks = activationChecks({ gym, ownerIds: owners.map(o => o.id), kyc: owner ? d.kyc.get(owner.id) : null }).filter(c => directory || ONBOARDING_KEYS.includes(c.key));
    const missing = checks.filter(c => !c.ok).map(c => c.key);
    const throughChecks = audits.find(a => a.action === 'gym_activated');
    put('onboarding_completed', true, !missing.length, throughChecks, throughChecks?.at, missing.length ? 'missing' : null, 'checklist');
    m.onboarding_completed.missing = missing;

    const byStaff = openedByStaff[0]?.at ?? (gym.listingOrigin === ORIGIN.ADMIN_PARTNER ? gym.createdAt : null);
    put('commercial_approval', true, byStaff && active, byStaff, byStaff, byStaff ? (gym.commercialStatus === COMMERCIAL.SUSPENDED ? 'suspended' : null)
      : gym.listingOrigin === ORIGIN.PARTNER_SIGNUP ? 'opened_by_registration' : gym.commercialStatus === COMMERCIAL.NONE || gym.commercialStatus === COMMERCIAL.ONBOARDING ? null : 'not_recorded', byStaff ? 'staff_decision' : null);

    // Was it ever open for business? Only what a record shows: open now, opened or stopped by staff, or open from registration.
    const wasOpen = active || openedByStaff.length || audits.some(a => was(a, 'before')) || gym.listingOrigin === ORIGIN.PARTNER_SIGNUP;
    const openFrom = openedByStaff[0]?.at ?? (gym.listingOrigin === ORIGIN.PARTNER_SIGNUP ? gym.createdAt : null);
    put('partner_activated', true, active && live && claimed && verifiedOwner, wasOpen && everVerified.length, kycAt && openFrom ? latest(kycAt, openFrom) : null,
      gym.commercialStatus === COMMERCIAL.SUSPENDED ? 'suspended' : active && !verifiedOwner ? 'active_not_verified' : active && !claimed ? 'active_without_owner' : null, 'gym_and_kyc');

    const [plans, passes, owned] = await Promise.all([gymGate.check(gym.id, GYM_PURPOSES.DIRECT_PLAN), gymGate.check(gym.id, GYM_PURPOSES.CHECKIN), partnerGate.isGymOperational(gym.id)]);
    const visit = d.visits.get(gym.id) ?? null;
    put('bookable', true, plans.allowed || (passes.allowed && owned), visit, null, plans.allowed ? (passes.allowed && owned ? null : 'own_plans_only') : plans.code, 'platform_gates');
    m.bookable.ownPlans = plans.allowed; m.bookable.passVisits = passes.allowed && owned;
    put('first_visit', true, visit, visit, visit, null, 'checkin');

    // The first qualifying commercial transaction. Neither kind is FitFlex revenue: one is what a member paid for the gym, the other
    // what FitFlex owes the gym. `evidence` says separately what the records do and do not show; nothing is calculated.
    const paid = (d.payments.get(gym.id) ?? []).filter(p => p.at).sort((a, b) => new Date(a.at) - new Date(b.at)); const kept = paid.filter(p => p.kept); const settled = d.settled.get(gym.id) ?? null;
    const firstPaid = paid[0] ?? null; const firstAt = earliest(firstPaid?.at, settled); const bySettlement = settled && iso(settled) === firstAt && firstAt !== iso(firstPaid?.at);
    const typeOf = p => (p.passPurchaseId ? 'gym_pass' : 'gym_plan');
    put('first_transaction', true, kept.length || settled, firstPaid, firstAt, firstPaid && !kept.length && !settled ? 'refunded' : null, !firstAt ? null : bySettlement ? 'partner_settlement' : 'member_payment');
    m.first_transaction.transactionType = !firstAt ? null : bySettlement ? 'pass_visits' : typeOf(firstPaid);
    m.first_transaction.evidence = [
      { kind: 'successful_payment', state: firstPaid ? 'recorded' : 'none', type: firstPaid ? typeOf(firstPaid) : null, source: 'PaymentRequest', at: iso(firstPaid?.at), refunded: Boolean(firstPaid) && !firstPaid.kept },
      { kind: 'monetized_transaction', state: 'not_recorded', type: null, source: null, at: null }, // no gym payment records what FitFlex earned on it
      { kind: 'approved_settlement', state: settled ? 'recorded' : 'none', type: settled ? 'pass_visits' : null, source: 'GymSettlement', at: iso(settled) },
      { kind: 'recognized_revenue', state: 'not_recorded', type: null, source: null, at: null }, // FitFlex keeps no revenue recognition record
    ];
    return MILESTONES.map(k => m[k]);
  }

  /** → Map gymId → { status, milestones, activated, counts }. `heard` is shared by every branch: it is what the business said. */
  async function forGyms(gymIds, heard = null) {
    const ids = [...new Set(gymIds)];
    if (!ids.length) return new Map();
    const d = await load(ids); const out = new Map();
    for (const gym of d.gyms) {
      const milestones = await milestonesOf(gym, d, heard);
      out.set(gym.id, {
        status: { origin: gym.listingOrigin, commercial: gym.commercialStatus, ownership: gym.ownershipStatus, listing: gym.listingVisibility, operating: gym.operatingStatus, reason: gym.commercialStatusReason ?? null, since: iso(gym.stateChangedAt),
          mergedIntoGymId: gym.mergedIntoGymId ?? null, archived: Boolean(gym.archivedAt) },
        milestones, activated: milestones.find(x => x.key === 'partner_activated').now, counts: gym.operatingStatus !== OPERATING.PERMANENTLY_CLOSED && !gym.mergedIntoGymId,
      });
    }
    return out;
  }
  /** What the business answered: when it first engaged, and the last answer. */
  const heardFrom = (activities) => {
    const answers = activities.filter(a => a.responseStatus).sort((a, b) => new Date(a.at) - new Date(b.at));
    return { engagedAt: answers.find(a => ENGAGED_RESPONSES.includes(a.responseStatus))?.at ?? null, last: answers.at(-1)?.responseStatus ?? null };
  };
  return { forGyms, heardFrom };
}
