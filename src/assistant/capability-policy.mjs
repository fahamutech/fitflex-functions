// Flexi (AI-1) · what the assistant may do for whom. One table of capabilities and one function that decides. The
// same decision is taken twice for every tool: once when choosing what to offer a provider, and again when a tool is
// about to run. Pure, no I/O. Everything unknown is refused.
import { FALLBACK_REASONS as R } from './contracts.mjs';

/** Session roles the backend issues (JWT `userType`). Anything else is not a session the assistant serves. */
export const KNOWN_ROLES = Object.freeze(['member', 'trainer', 'gym_operator', 'gym_staff', 'vendor', 'vendor_staff',
  'event_organizer', 'organizer_staff', 'admin']);

export const PRODUCT_STATUSES = Object.freeze(['live', 'pilot', 'internal_testing', 'under_development', 'disabled', 'planned', 'retired']);
/** Only a live product is offered. Pilot audiences are a later decision (they need an eligibility source). */
const OFFERED = new Set(['live']);

/**
 * key → { audience, roles?, flag, product, access, risk, phase }
 *   audience  'public' (no session needed) | 'signed_in' (any role) | 'role' (one of `roles`)
 *   flag      the assistant switch that must be on (besides AI_ASSISTANT)
 *   product   the product area whose status must be `live` (product truth)
 *   access    'read' | 'write'. A write also needs AI_ACTIONS; no write capability exists in AI-1.
 */
export const CAPABILITIES = Object.freeze({
  'faq.read': { audience: 'public', flag: 'AI_PUBLIC_ASSISTANT', product: 'assistant_faq', access: 'read', risk: 'low', phase: 'AI-1' },
  'support.contact': { audience: 'public', flag: 'AI_PUBLIC_ASSISTANT', product: 'support', access: 'read', risk: 'low', phase: 'AI-1' },
  'gyms.search': { audience: 'public', flag: 'AI_PUBLIC_ASSISTANT', product: 'gym_discovery', access: 'read', risk: 'low', phase: 'AI-1' },
  'gyms.access': { audience: 'public', flag: 'AI_PUBLIC_ASSISTANT', product: 'gym_discovery', access: 'read', risk: 'medium', phase: 'AI-1' },
  'passes.read': { audience: 'public', flag: 'AI_PUBLIC_ASSISTANT', product: 'platform_pass', access: 'read', risk: 'medium', phase: 'AI-1' },
  // GET /shop/products is requireAuth() (any signed-in user), so browsing the shop needs a session here too.
  'shop.browse': { audience: 'signed_in', flag: 'AI_MEMBER_ASSISTANT', product: 'marketplace', access: 'read', risk: 'low', phase: 'AI-1' },
  'me.subscription': { audience: 'role', roles: ['member'], flag: 'AI_MEMBER_ASSISTANT', product: 'platform_pass', access: 'read', risk: 'medium', phase: 'AI-1' },
  'me.payments': { audience: 'role', roles: ['member'], flag: 'AI_MEMBER_ASSISTANT', product: 'platform_pass', access: 'read', risk: 'high', phase: 'AI-1' },
  'me.orders': { audience: 'signed_in', flag: 'AI_MEMBER_ASSISTANT', product: 'marketplace', access: 'read', risk: 'medium', phase: 'AI-1' },
  'me.rewards': { audience: 'role', roles: ['member'], flag: 'AI_MEMBER_ASSISTANT', product: 'rewards', access: 'read', risk: 'medium', phase: 'AI-1' },
  // Named so the refusal is a decision, not an accident. No tool is registered for it.
  'partner.insights': { audience: 'role', roles: ['gym_operator', 'gym_staff', 'trainer', 'vendor', 'vendor_staff'], flag: 'AI_PARTNER_ASSISTANT', product: 'partner_insights', access: 'read', risk: 'high', phase: 'AI-7' },
});

/**
 * Turns what a session verifier returned into the only identity the assistant uses, or null. The claims must come
 * from the backend's own verification (src/auth/jwt.mjs in a later phase); nothing here reads a request body.
 */
export function trustedSession(claims, nowMs) {
  if (!claims || typeof claims !== 'object') return null;
  if (typeof claims.sub !== 'string' || !claims.sub) return null;
  if (!KNOWN_ROLES.includes(claims.userType)) return null;
  if (claims.purpose) return null;                       // a single-step token is never a session
  if (claims.pwc === true) return null;                  // must change a start password first
  if (!Number.isFinite(claims.exp) || claims.exp * 1000 <= nowMs) return null;   // no expiry = not a session
  return Object.freeze({ sub: claims.sub, userType: claims.userType });
}

/**
 * → { allowed: true } | { allowed: false, reason }.
 * Order matters: a switched-off or unavailable product is refused before sign-in is mentioned, so the assistant
 * never tells someone to sign in for a feature that is not on offer.
 */
export function evaluateCapability(key, { flags, session, productTruth } = {}) {
  const cap = Object.hasOwn(CAPABILITIES, key) ? CAPABILITIES[key] : null;
  if (!cap) return { allowed: false, reason: R.FEATURE_UNAVAILABLE };
  if (flags?.AI_ASSISTANT !== true) return { allowed: false, reason: R.FEATURE_UNAVAILABLE };
  if (flags[cap.flag] !== true) return { allowed: false, reason: R.AUDIENCE_DISABLED };
  if (cap.access !== 'read' && flags.AI_ACTIONS !== true) return { allowed: false, reason: R.UNSUPPORTED_ACTION };
  const status = productTruth && Object.hasOwn(productTruth, cap.product) ? productTruth[cap.product] : 'disabled';
  if (!OFFERED.has(status)) return { allowed: false, reason: R.FEATURE_UNAVAILABLE };
  if (cap.audience === 'public') return { allowed: true };
  if (!session) return { allowed: false, reason: R.SIGN_IN_REQUIRED };
  if (cap.audience === 'role' && !cap.roles.includes(session.userType)) return { allowed: false, reason: R.NOT_AVAILABLE_FOR_ROLE };
  return { allowed: true };
}
