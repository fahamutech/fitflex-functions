// Which commercial product a payment request or subscription is for.
// Derived from the references the row already carries (no stored column), so
// existing records keep their meaning:
//   FITFLEX_PASS      a platform pass tier (Basic / Pro / Premium / Executive)
//   GYM_SUBSCRIPTION  one gym's own daily / weekly / monthly plan, or a custom gym pass (passPurchaseId)
//   TRAINER_SERVICE   trainer session booking (bookingGroupId)
//   TRAINER_GYM_PASS  a trainer's pass to train at a gym
//   SHOP_ORDER        marketplace order (orderId)
//   EVENT_ORDER       tickets for a marathon / running event (eventOrderId; Marathon & Events S4)
//   PARTNER_BILLING   a partner's payment notice against a partner invoice (partnerNoticeId; Partner monetisation P4).
//                     Decided only through the partner billing module; never a member product, never payable by AzamPay.

export const PRODUCT_TYPES = Object.freeze({
  FITFLEX_PASS: 'FITFLEX_PASS',
  GYM_SUBSCRIPTION: 'GYM_SUBSCRIPTION',
  TRAINER_SERVICE: 'TRAINER_SERVICE',
  TRAINER_GYM_PASS: 'TRAINER_GYM_PASS',
  SHOP_ORDER: 'SHOP_ORDER',
  EVENT_ORDER: 'EVENT_ORDER',
  PARTNER_BILLING: 'PARTNER_BILLING',
});

const BY_SUBSCRIPTION_TYPE = Object.freeze({
  platform_pass: PRODUCT_TYPES.FITFLEX_PASS,
  direct_sub: PRODUCT_TYPES.GYM_SUBSCRIPTION,
  trainer_pass: PRODUCT_TYPES.TRAINER_GYM_PASS,
});

export const productTypeOfSubscription = (sub) => BY_SUBSCRIPTION_TYPE[sub?.type] || null;

/** @param request a PaymentRequest row; @param sub its subscription, when it has one */
export function productTypeOfPayment(request, sub = null) {
  if (!request) return null;
  // P4: a partner billing request is checked before everything else, so it can never be read as a member product.
  if (request.partnerNoticeId) return PRODUCT_TYPES.PARTNER_BILLING;
  // S4: an event order is checked first, so it can never fall through to a subscription / shop reading.
  if (request.eventOrderId) return PRODUCT_TYPES.EVENT_ORDER;
  if (request.bookingGroupId) return PRODUCT_TYPES.TRAINER_SERVICE;
  if (request.orderId) return PRODUCT_TYPES.SHOP_ORDER;
  // A custom gym pass has no subscription of its own while it is unpaid (and never a payment of its own for the
  // people it covers): it is still a gym subscription, never a FitFlex Pass.
  if (request.passPurchaseId) return PRODUCT_TYPES.GYM_SUBSCRIPTION;
  const fromSub = productTypeOfSubscription(sub);
  if (fromSub) return fromSub;
  // Subscription row missing: fall back to what the request itself says.
  if (request.note === 'trainer_pass') return PRODUCT_TYPES.TRAINER_GYM_PASS;
  if (request.gymId && request.plan) return PRODUCT_TYPES.GYM_SUBSCRIPTION;
  if (request.tier) return PRODUCT_TYPES.FITFLEX_PASS;
  return null;
}

/** The products that give a member gym access — the ones that compete for the one "pending payment" slot. */
export const MEMBER_ACCESS_PRODUCTS = Object.freeze([PRODUCT_TYPES.FITFLEX_PASS, PRODUCT_TYPES.GYM_SUBSCRIPTION]);

// ── One place that says which payment requests belong to members ─────────────
// PaymentRequest is shared by every product. A row with `partnerNoticeId` is a PARTNER's payment for a partner
// invoice (Partner monetisation P4): it carries the partner's user id in `memberId` only because that column is
// mandatory. Every reader that lists, counts, sums or acts on payments BY MEMBER, or on ALL payments, must go
// through these helpers, so partner billing never shows as a member's payment, pending payment or income, and a
// member flow (refund, held payment, provider callback) never acts on it. specs/payment-reader-isolation.specs.mjs
// fails when a new reader of PaymentRequest is added without being classified.

/** Is this request a partner's payment for a partner invoice? */
export const isPartnerBillingPayment = request => Boolean(request?.partnerNoticeId);
/** Is this request one of the member-side products (pass, gym plan, trainer session, shop order, event order)? */
export const isMemberPayment = request => Boolean(request) && !request.partnerNoticeId;
/** Only the member-side requests of a list. */
export const memberPaymentsOnly = rows => (rows || []).filter(isMemberPayment);
/** The same filter for a knex query on "PaymentRequest". */
export const whereMemberPayment = query => query.whereNull('partnerNoticeId');
