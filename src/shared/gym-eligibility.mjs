// What a gym may be used for, and how a refusal is worded (gym directory Phase 1).
//
// Every money or visit path asks one question — may this gym be used for this
// purpose now? — through a gate with `check(gymOrId, purpose)`. The full gate
// is src/services/gym-commerce-gate.mjs; LEGACY_GYM_GATE below is the plain
// rule older code applied (a gym is usable when its status is 'active'), used
// where no gate is wired (unit specs, scripts).

/** The purposes the gate decides. New transactions and visits; never history. */
export const GYM_PURPOSES = Object.freeze({
  CHECKIN: 'checkin',                       // T1/T3/T4: member scan, staff scan, browser check-in, scanner preview
  MANUAL_VISIT: 'manual_visit',             // owner records a direct member's visit by hand
  ENTRANCE_QR: 'entrance_qr',               // T2: printing the static entrance QR (owner or admin)
  DIRECT_PLAN: 'direct_plan',               // T5: a gym's own plan, bought in the app
  DESK_SALE: 'desk_sale',                   // a gym's own plan sold or renewed at the desk
  GYM_PASS: 'gym_pass',                     // T6: a gym custom pass
  TRAINER_APPLICATION: 'trainer_application', // T7
  TRAINER_PASS: 'trainer_pass',             // T8: trainer pass or trainer buying the member plan
  TRAINER_BOOKING: 'trainer_booking',       // a paid trainer session held at the gym
  CORPORATE_ACCESS: 'corporate_access',     // T9: a company or insurer names the gym in a benefit
  SHOP_PICKUP: 'shop_pickup',               // T14: a new shop order is collected at the gym
  PASS_COVERAGE: 'pass_coverage',           // T10: listed as a gym a FitFlex Pass opens
  PAYMENT_INITIATION: 'payment_initiation', // a payment is opened for the gym
  PAYMENT_FULFILMENT: 'payment_fulfilment', // a payment that arrived turns into a plan or pass
  REVIEW: 'review',                         // T11: a member reviews the gym
  PROMOTION: 'promotion',                   // T12: paid or editorial placement
  // History: never refused, whatever state the gym is in (T13 and obligations already owed).
  SETTLEMENT: 'settlement',                 // visits already recorded are settled and paid
  REFUND: 'refund',
  RECONCILIATION: 'reconciliation',
  ADMIN_CORRECTION: 'admin_correction',
});

/** Purposes about money or records already owed: always allowed (Q-11). */
export const HISTORICAL_PURPOSES = Object.freeze(new Set([
  GYM_PURPOSES.SETTLEMENT, GYM_PURPOSES.REFUND, GYM_PURPOSES.RECONCILIATION, GYM_PURPOSES.ADMIN_CORRECTION,
]));

/** Every purpose the gate knows. */
export const ALL_GYM_PURPOSES = Object.freeze(Object.values(GYM_PURPOSES));

/**
 * The words a refused member or partner sees. Swahili is a draft for native review (project rule 11): the
 * suggested text from the Phase 1 authorisation, not a new translation.
 */
export const GYM_REFUSAL_COPY = Object.freeze({
  directory_only: {
    en: 'This gym is listed for discovery only. FitFlex memberships and check-ins are not yet available.',
    sw: 'Gym hii imeorodheshwa kwa ajili ya upatikanaji wa taarifa pekee. Huduma za kujiunga na kuhakiki mahudhurio kupitia FitFlex bado hazijaanza.',
  },
  unavailable: {
    en: 'This gym is not taking new FitFlex memberships or visits right now.',
    // [SW-DRAFT pending native review] placeholder: the app already shows its own translation of gym_not_available.
    sw: '[SW-DRAFT] Gym hii haipokei wanachama wapya au mahudhurio kupitia FitFlex kwa sasa.',
  },
});
/** Which copy a refusal code uses. */
const COPY_FOR = { directory_only: 'directory_only', onboarding: 'directory_only' };

/**
 * The response body for a refused purpose. `error` is gym_not_available, a code every app build already
 * translates; the detail rides beside it under keys older apps do not read as a reason (they read `reason`,
 * `failure`, `message` before `error`, so none of those are used here).
 */
export function gymRefusal(decision, { asCheckin = false } = {}) {
  const code = decision?.code || 'unavailable';
  const copy = GYM_REFUSAL_COPY[COPY_FOR[code] || 'unavailable'];
  const detail = {
    gymEligibility: { code, purpose: decision?.purpose ?? null },
    copy: { en: copy.en, sw: copy.sw, swReview: 'pending_native_review' },
  };
  return asCheckin
    ? { ok: false, failure: 'gym_not_available', ...detail }
    : { error: 'gym_not_available', status: 409, ...detail };
}

/**
 * The rule older code applied: a gym is usable when its status is 'active' (a row with no status at all, as some
 * in-memory stand-ins have, counts as active, exactly as subscribeDirect always read it). History is always allowed.
 */
export const LEGACY_GYM_GATE = Object.freeze({
  async check(gymOrId, purpose) {
    if (HISTORICAL_PURPOSES.has(purpose)) return { allowed: true, code: 'ok', purpose };
    // Given only an id, this fallback cannot read the gym: it allows, as the code did before it asked at all.
    if (gymOrId && typeof gymOrId !== 'object') return { allowed: true, code: 'unchecked', purpose };
    const gym = gymOrId;
    if (!gym) return { allowed: false, code: 'gym_not_found', purpose };
    return !gym.status || gym.status === 'active'
      ? { allowed: true, code: 'ok', purpose }
      : { allowed: false, code: gym.status === 'suspended' ? 'suspended' : 'unavailable', purpose };
  },
});
