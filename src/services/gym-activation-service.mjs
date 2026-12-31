// Gym directory Phase 5 · from claimed listing to partner gym (GYM_ACTIVATION, off by default; docs/gym-activation.md).
//
//   none ──start──▶ onboarding ──activate──▶ active        suspended ──activate──▶ active
//
//   - start: an admin sets the terms (tier, FitFlex's commission, the prices). From then on the owner can complete the
//     gym's profile and their verification. Nothing can be sold yet, and the gym leaves the public directory meanwhile.
//   - activate: refused with the list of what is missing until everything is in place. KYC is always asked, also of owners
//     from before the KYC start date (Q-08); a claim or a link alone never makes a gym a partner.
//   - Only gyms that began as listings, and partner gyms suspended because their last owner left, are handled here.
// Stopping a partner gym stays where it is: POST /admin/gyms/:id/state.
import { randomUUID } from 'node:crypto';
import { COMMERCIAL, LISTING, OPERATING, ORIGIN, OWNERSHIP, PUBLICATION_BASIS } from '../shared/gym-state.mjs';
import { mayManagePartners, needsScope } from '../shared/directory-access.mjs';
import { gymProfileGaps, gymRateCardGaps } from '../shared/gym-profile.mjs';
import { GYM_TIERS } from '../shared/constants.mjs';
import { notificationText } from '../shared/notification-texts.mjs';

const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const iso = v => (v ? new Date(v).toISOString() : null);
const PAGE = 25;
/** A partner that is visited cannot be the free online tier. */
export const PARTNER_TIERS = Object.freeze(GYM_TIERS.filter(t => t !== 'online'));
export const STAGES = Object.freeze({ claimed: COMMERCIAL.NONE, setup: COMMERCIAL.ONBOARDING, live: COMMERCIAL.ACTIVE, paused: COMMERCIAL.SUSPENDED });
const RATES = ['ratePerDay', 'ratePerWeek', 'ratePerMonth', 'perVisitRate'];
const OWNER_RATES = ['ratePerDay', 'ratePerWeek', 'ratePerMonth'];
const RATE_MAX = 10_000_000;

const bad = (field, reason = 'invalid', extra = {}) => fail('invalid_field', 400, { field, reason, ...extra });
/** The terms an admin sets to start: nothing is assumed, so what is missing is asked for. → { row } or an error. */
export function readTerms(body = {}) {
  if (!PARTNER_TIERS.includes(body.tier)) return bad('tier', body.tier ? 'invalid' : 'required', { allowed: PARTNER_TIERS });
  const row = { tier: body.tier };
  const given = v => v !== undefined && v !== null && v !== '';
  if (!given(body.commissionRate)) return bad('commissionRate', 'required');
  row.commissionRate = Number(body.commissionRate);
  if (!Number.isFinite(row.commissionRate) || row.commissionRate < 0 || row.commissionRate > 100) return bad('commissionRate');
  for (const k of RATES) {
    if (!given(body[k])) { if (k === 'ratePerDay' || k === 'perVisitRate') return bad(k, 'required'); row[k] = 0; continue; }
    row[k] = Number(body[k]);
    if (!Number.isInteger(row[k]) || row[k] < 0 || row[k] > RATE_MAX) return bad(k);
  }
  if (!row.ratePerDay) return bad('ratePerDay', 'required');
  return { row };
}

/** Is this gym's way to (or back to) partner handled here? */
export const activatesHere = g => Boolean(g) && !g.mergedIntoGymId && !g.archivedAt
  && (g.listingOrigin === ORIGIN.DIRECTORY || (g.commercialStatus === COMMERCIAL.SUSPENDED && g.ownerReviewRequired === true));

/**
 * What stands between a gym and being a partner. `kyc`: the owner's checklist (partner-kyc-service overview, admin view) or
 * null. → [{ key, ok, … }] in the order they are done.
 */
export function activationChecks({ gym, ownerIds, kyc }) {
  const sections = kyc?.checklist?.sections ?? [];
  const items = sections.flatMap(s => s.items);
  const here = key => items.find(i => i.key === key && i.gymId === gym.id);
  const profile = gymProfileGaps(gym);
  const agreements = sections.find(s => s.key === 'agreements')?.items ?? [];
  const visit = here('operational.site_verification'); const tier = here('operational.gym_tier');
  return [
    { key: 'owner', ok: ownerIds.length > 0 && gym.ownershipStatus === OWNERSHIP.CLAIMED },
    { key: 'open', ok: gym.operatingStatus === OPERATING.OPEN },
    { key: 'profile', ok: !profile.length, missing: profile },
    { key: 'prices', ok: Number.isFinite(Number(gym.commissionRate ?? NaN)) && !gymRateCardGaps(gym).length },
    { key: 'site_visit', ok: visit?.status === 'complete', status: visit?.status ?? 'missing' },
    { key: 'tier', ok: tier?.status === 'complete', status: tier?.status ?? 'missing', tier: gym.tier ?? null, vettedTier: tier?.vettedTier ?? null },
    { key: 'agreements', ok: agreements.length > 0 && agreements.every(a => a.status === 'complete'), missing: agreements.filter(a => a.status !== 'complete').map(a => a.agreementType) },
    { key: 'kyc', ok: kyc?.case?.status === 'approved', status: kyc?.case?.status ?? 'none' },
  ];
}

export function createGymActivationService({ db, gyms, enabled = () => false, kycOf = async () => null, notify = async () => {}, onOpened = async () => {}, now = () => new Date(), logger = console }) {
  const guard = actor => (!enabled() ? fail('feature_disabled', 404) : mayManagePartners(actor) ? null : needsScope('gyms'));
  const ownersOf = (q, id) => q('User').where({ userType: 'gym_operator' }).whereRaw('("gymId" = ? OR ? = ANY(COALESCE("gymIds", ARRAY[]::text[])))', [id, id])
    .where(b => b.whereNull('accountStatus').orWhereNotIn('accountStatus', ['suspended', 'deleted'])).orderBy('createdAt').orderBy('id').select('id', 'displayName', 'phone', 'email');
  const audit = (q, actor, action, gym, before, after, reason) => q('AuditLog').insert({ id: randomUUID(), at: now(), actor: actor?.sub ?? 'system', action, target: gym.id, reason, before: JSON.stringify(before), after: JSON.stringify(after) });
  const stateOf = g => ({ commercialStatus: g.commercialStatus, listingVisibility: g.listingVisibility, tier: g.tier, commissionRate: g.commissionRate, ...Object.fromEntries(RATES.map(k => [k, g[k]])) });
  const stageOf = g => Object.keys(STAGES).find(k => STAGES[k] === g.commercialStatus);
  async function tell(owners, gym, key) {
    for (const o of owners) {
      try { await notify(o.id, { id: `ntf_${key}_${gym.id}_${now().getTime()}`, type: key, data: { gymId: gym.id }, ...notificationText(key, { gym: gym.name ?? null }) }); } catch (err) { logger.warn?.(`[gym-activation] ${key} not sent: ${err?.message}`); }
    }
  }

  /** The owner whose verification counts: one with an approved case first, otherwise the first one. */
  async function verified(owners) {
    const seen = [];
    for (const o of owners) seen.push({ owner: o, kyc: await kycOf(o.id) });
    return seen.find(s => s.kyc?.case?.status === 'approved') ?? seen[0] ?? { owner: null, kyc: null };
  }
  async function checksFor(gym, q = db) {
    const owners = await ownersOf(q, gym.id);
    const { owner, kyc } = await verified(owners);
    return { owners, checks: activationChecks({ gym, ownerIds: owners.map(o => o.id), kyc }), kycOwnerId: owner?.id ?? null, kycCaseId: kyc?.case?.id ?? null };
  }
  /** Keys still missing, for the older state route (gym-state-service), or null when this gym is not handled here. */
  async function problemsOf(gym) {
    if (!enabled() || !activatesHere(gym)) return null;
    return (await checksFor(gym)).checks.filter(c => !c.ok).map(c => c.key);
  }

  const eligible = q => q('Gym as g').whereNull('g.mergedIntoGymId').whereNull('g.archivedAt').where(b => b
    .where(d => d.where('g.listingOrigin', ORIGIN.DIRECTORY).where(o => o.where('g.ownershipStatus', OWNERSHIP.CLAIMED).orWhereNot('g.commercialStatus', COMMERCIAL.NONE)))
    .orWhere(s => s.where('g.commercialStatus', COMMERCIAL.SUSPENDED).where('g.ownerReviewRequired', true)));
  async function list({ query = {}, actor }) {
    const no = guard(actor);
    if (no) return no;
    const stage = query.stage ? String(query.stage) : 'claimed';
    if (!(stage in STAGES)) return fail('invalid_filter', 400, { field: 'stage', allowed: Object.keys(STAGES) });
    const page = Math.max(Number.parseInt(query.page, 10) || 1, 1);
    const [rows, counts] = await Promise.all([
      eligible(db).where('g.commercialStatus', STAGES[stage]).leftJoin('AdminArea as r', 'r.id', 'g.adminRegionId').leftJoin('AdminArea as d', 'd.id', 'g.adminDistrictId')
        .orderBy('g.stateChangedAt').orderBy('g.id').limit(PAGE).offset((page - 1) * PAGE).select('g.id', 'g.name', 'g.location', 'g.tier', 'g.stateChangedAt', 'r.name as region', 'd.name as district'),
      eligible(db).groupBy('g.commercialStatus').select('g.commercialStatus').count({ n: '*' }),
    ]);
    const n = Object.fromEntries(Object.entries(STAGES).map(([k, s]) => [k, Number(counts.find(c => c.commercialStatus === s)?.n ?? 0)]));
    return { gyms: rows.map(g => ({ id: g.id, name: g.name, address: g.location || null, area: { region: g.region ?? null, district: g.district ?? null }, tier: g.tier ?? null, since: iso(g.stateChangedAt) })), total: n[stage], page, limit: PAGE, counts: n };
  }

  async function detail(gym, q = db) {
    const { owners, checks, kycOwnerId, kycCaseId } = await checksFor(gym, q);
    const ready = checks.every(c => c.ok);
    return {
      gym: {
        id: gym.id, name: gym.name, address: gym.location || null, stage: stageOf(gym), operatingStatus: gym.operatingStatus, listingVisibility: gym.listingVisibility, reason: gym.commercialStatusReason ?? null, since: iso(gym.stateChangedAt),
        terms: gym.commercialStatus === COMMERCIAL.NONE ? null : { tier: gym.tier, commissionRate: Number(gym.commissionRate), ...Object.fromEntries(RATES.map(k => [k, Number(gym[k])])) },
        // What the owner asks before the terms are set: a starting point for staff, never the terms themselves.
        ownerPrices: gym.commercialStatus === COMMERCIAL.NONE && OWNER_RATES.some(k => Number(gym[k]) > 0) ? Object.fromEntries(OWNER_RATES.map(k => [k, Number(gym[k]) || null])) : null,
        owners: owners.map(o => ({ id: o.id, name: o.displayName ?? null, phone: o.phone ?? null, email: o.email ?? null, verified: o.id === kycOwnerId && checks.find(c => c.key === 'kyc').ok })), kycCaseId,
        checks, tiers: PARTNER_TIERS,
        can: { start: gym.commercialStatus === COMMERCIAL.NONE && checks[0].ok && gym.operatingStatus === OPERATING.OPEN, activate: [COMMERCIAL.ONBOARDING, COMMERCIAL.SUSPENDED].includes(gym.commercialStatus) && ready },
      },
    };
  }
  async function get({ id, actor }) {
    const no = guard(actor);
    if (no) return no;
    const gym = await db('Gym').where({ id: String(id) }).first();
    return activatesHere(gym) ? detail(gym) : fail('gym_not_found', 404);
  }

  /** Lock the gym, let `fn(q, gym)` answer { patch, action, reason } or an error, save it, and tell the owners. */
  async function change({ id, actor, key }, fn) {
    const no = guard(actor);
    if (no) return no;
    let told = null;
    const out = await db.transaction(async (q) => {
      const gym = await q('Gym').where({ id: String(id) }).forUpdate().first();
      if (!activatesHere(gym)) return fail('gym_not_found', 404);
      const r = await fn(q, gym);
      if (r.error) return r;
      const [saved] = await q('Gym').where({ id: gym.id }).update({ ...r.patch, updatedAt: now() }).returning('*');
      await audit(q, actor, r.action, gym, stateOf(gym), stateOf(saved), r.reason ?? null);
      told = saved;
      return { ok: true };
    }).catch((err) => {
      if (['P0001', '23514'].includes(err?.code)) return fail('gym_state_conflict', 409);
      throw err;
    });
    if (out.error) return out;
    await gyms.refreshByIdAsync?.(told.id);
    const answer = await detail(told);
    await tell(answer.gym.owners, told, key);
    // Members who asked to know (Phase 6). Never undoes the opening.
    if (key === 'gym_now_partner') try { await onOpened(told); } catch (err) { logger.warn?.('[gym-activation] members not told:', err?.message); }
    return answer;
  }

  const start = ({ id, body = {}, actor }) => change({ id, actor, key: 'gym_setup_started' }, async (q, gym) => {
    if (gym.commercialStatus !== COMMERCIAL.NONE) return fail('already_started', 409, { stage: stageOf(gym) });
    if (gym.ownershipStatus !== OWNERSHIP.CLAIMED || !(await ownersOf(q, gym.id)).length) return fail('needs_owner', 409);
    if (gym.operatingStatus !== OPERATING.OPEN) return fail('gym_closed', 409);
    const terms = readTerms(body);
    if (terms.error) return terms;
    return { action: 'gym_setup_started', patch: { ...terms.row, commercialStatus: COMMERCIAL.ONBOARDING, status: 'pending_verification', commercialStatusReason: 'setup_started' } };
  });

  const activate = ({ id, body = {}, actor }) => change({ id, actor, key: 'gym_now_partner' }, async (q, gym) => {
    if (![COMMERCIAL.ONBOARDING, COMMERCIAL.SUSPENDED].includes(gym.commercialStatus)) return fail(gym.commercialStatus === COMMERCIAL.ACTIVE ? 'already_active' : 'not_started', 409);
    const reason = String(body.note ?? '').trim().slice(0, 300) || null;
    // A partner that was stopped starts again only with a word on why.
    if (gym.commercialStatus === COMMERCIAL.SUSPENDED && !reason) return bad('note', 'required');
    const missing = (await checksFor(gym, q)).checks.filter(c => !c.ok);
    if (missing.length) return fail('not_ready', 409, { missing: missing.map(c => c.key), checks: missing });
    return {
      action: 'gym_activated', reason,
      patch: { commercialStatus: COMMERCIAL.ACTIVE, status: 'active', listingVisibility: LISTING.PUBLISHED, homepageVisible: true, ownerReviewRequired: false, publicationBasis: PUBLICATION_BASIS.PARTNER_AGREEMENT, commercialStatusReason: reason ?? 'activated' },
    };
  });

  return { list, get, start, activate, problemsOf };
}
