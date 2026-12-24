// Flexi (AI-2A) · knowledge base rules: categories, the article lifecycle, who may do what, and when a piece of
// content may be shown. Pure, no I/O. The tables are db/migrations/20270503100000-assistant-knowledge.cjs.
import { KNOWN_ROLES } from '../capability-policy.mjs';

export const KB_LOCALES = Object.freeze(['en', 'sw']);

/** The twenty knowledge areas of the owner's AI-2A brief (§8). */
export const KB_CATEGORIES = Object.freeze({
  'KB-01': 'Company information', 'KB-02': 'Registration and accounts', 'KB-03': 'Memberships and passes',
  'KB-04': 'Gym discovery and eligibility', 'KB-05': 'Check-in', 'KB-06': 'Payments and refunds',
  'KB-07': 'Gym owner operations', 'KB-08': 'Trainers and bookings', 'KB-09': 'Vendors', 'KB-10': 'Marketplace',
  'KB-11': 'Rewards', 'KB-12': 'Activities and challenges', 'KB-13': 'Events', 'KB-14': 'Corporate wellness',
  'KB-15': 'Insurance', 'KB-16': 'Charging and commissions', 'KB-17': 'Troubleshooting', 'KB-18': 'Support',
  'KB-19': 'Privacy', 'KB-20': 'Terms',
});

export const STATUS = Object.freeze({
  DRAFT: 'draft', PENDING_REVIEW: 'pending_review', CHANGES_REQUESTED: 'changes_requested', APPROVED: 'approved',
  PUBLISHED: 'published', SUSPENDED: 'suspended', WITHDRAWN: 'withdrawn', ARCHIVED: 'archived',
});
export const STORED_STATUSES = Object.freeze(Object.values(STATUS));
/** What a person sees. "scheduled" and "expired" follow from the dates of a published version; they are not stored. */
export const DISPLAY_STATES = Object.freeze([...STORED_STATUSES, 'scheduled', 'expired']);
export const OPEN_STATUSES = Object.freeze([STATUS.DRAFT, STATUS.PENDING_REVIEW, STATUS.CHANGES_REQUESTED, STATUS.APPROVED]);
export const EDITABLE_STATUSES = Object.freeze([STATUS.DRAFT, STATUS.CHANGES_REQUESTED]);

export const AUDIENCES = Object.freeze(['public', 'signed_in', 'roles']);
export const TRANSLATION_STATUSES = Object.freeze(['draft', 'pending_native_review', 'approved']);

/**
 * What each role in the knowledge workflow may do. These are proposed portal permissions (AI-2C creates them);
 * nothing in the running backend grants them yet.
 */
export const KB_PERMISSIONS = Object.freeze({
  AUTHOR: 'knowledge_author', REVIEW: 'knowledge_review', PUBLISH: 'knowledge_publish', TRANSLATE: 'knowledge_translate',
  TRANSLATION_REVIEW: 'knowledge_translation_review', VIEW: 'knowledge_view',
});
const P = KB_PERMISSIONS;

/**
 * action → { from, to, permission, reason?, notAuthor? }
 * Approval and publication are two steps held by two permissions. `notAuthor` is the maker-checker rule.
 */
export const TRANSITIONS = Object.freeze({
  submit: { from: [STATUS.DRAFT, STATUS.CHANGES_REQUESTED], to: STATUS.PENDING_REVIEW, permission: P.AUTHOR },
  request_changes: { from: [STATUS.PENDING_REVIEW], to: STATUS.CHANGES_REQUESTED, permission: P.REVIEW, reason: true, notAuthor: true },
  approve: { from: [STATUS.PENDING_REVIEW], to: STATUS.APPROVED, permission: P.REVIEW, notAuthor: true },
  reopen: { from: [STATUS.APPROVED], to: STATUS.DRAFT, permission: P.AUTHOR, reason: true },   // an edit after approval needs a new review
  publish: { from: [STATUS.APPROVED], to: STATUS.PUBLISHED, permission: P.PUBLISH },
  suspend: { from: [STATUS.PUBLISHED], to: STATUS.SUSPENDED, permission: P.PUBLISH, reason: true },
  resume: { from: [STATUS.SUSPENDED], to: STATUS.PUBLISHED, permission: P.PUBLISH },
  withdraw: { from: [STATUS.PUBLISHED, STATUS.SUSPENDED], to: STATUS.WITHDRAWN, permission: P.PUBLISH, reason: true },
  discard: { from: [STATUS.DRAFT, STATUS.CHANGES_REQUESTED, STATUS.PENDING_REVIEW, STATUS.APPROVED], to: STATUS.ARCHIVED, permission: P.AUTHOR, reason: true },
  archive: { from: [STATUS.WITHDRAWN], to: STATUS.ARCHIVED, permission: P.PUBLISH },
  // Only the system does this, when a newer version of the same article is published.
  supersede: { from: [STATUS.PUBLISHED, STATUS.SUSPENDED], to: STATUS.ARCHIVED, permission: null },
});

const fail = (error, status = 409, extra = {}) => ({ ok: false, error, status, ...extra });
const text = (v, min, max) => typeof v === 'string' && v.trim().length >= min && v.trim().length <= max;
const idOk = v => typeof v === 'string' && v.length > 0 && v.length <= 200;

/**
 * Checks one lifecycle step and says what to write. It changes nothing itself.
 * @param version  the stored version row
 * @param action   a key of TRANSITIONS
 * @param ctx      { actor: { id, permissions: string[] }, now: Date, reason?, translations?: rows of this version, system?: true }
 * @returns {{ ok: true, patch: object, event: object } | { ok: false, error: string, status: number }}
 */
export function planTransition(version, action, { actor, now, reason = null, translations = [], system = false } = {}) {
  const rule = Object.hasOwn(TRANSITIONS, action) ? TRANSITIONS[action] : null;
  if (!rule) return fail('unknown_action', 400);
  if (!version || !STORED_STATUSES.includes(version.status)) return fail('not_found', 404);
  if (!(now instanceof Date) || Number.isNaN(+now)) return fail('invalid_clock', 500);
  if (rule.permission === null) {
    if (system !== true) return fail('system_only', 403);
  } else {
    if (!actor || !idOk(actor.id)) return fail('actor_required', 401);
    if (!Array.isArray(actor.permissions) || !actor.permissions.includes(rule.permission)) return fail('permission_denied', 403, { needs: rule.permission });
  }
  if (!rule.from.includes(version.status)) return fail('invalid_transition', 409, { from: version.status, action });
  if (rule.notAuthor && actor.id === version.authorId) return fail('author_cannot_review_own_article', 403);
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (rule.reason && why.length < 3) return fail('reason_required', 400);
  if (why.length > 1000) return fail('reason_too_long', 400);

  const patch = { status: rule.to, updatedAt: now };
  if (action === 'submit') {
    // English is the source text; nothing can be reviewed without it.
    if (!translations.some(t => t.locale === 'en')) return fail('english_text_required', 409);
  }
  if (action === 'approve') Object.assign(patch, { reviewerId: actor.id, reviewedAt: now, reviewNote: why || null });
  if (action === 'request_changes') Object.assign(patch, { reviewNote: why });
  if (action === 'reopen') Object.assign(patch, { reviewerId: null, reviewedAt: null, reviewNote: null });
  if (action === 'publish') {
    // Publishing needs at least one language whose words have been approved; the others are simply not served.
    if (!translations.some(t => t.reviewStatus === 'approved')) return fail('no_approved_language', 409);
    if (version.expiresAt && new Date(version.expiresAt) <= now) return fail('already_expired', 409);
    Object.assign(patch, { publishedBy: actor.id, publishedAt: now });
  }
  if (action === 'withdraw') Object.assign(patch, { withdrawnBy: actor.id, withdrawnAt: now, withdrawalReason: why });
  const event = {
    action, fromStatus: version.status, toStatus: rule.to, actorId: system ? 'system' : actor.id, reason: why || null, at: now,
  };
  return { ok: true, patch, event };
}

/** The state to show a person: a published version is "scheduled" before its start and "expired" after its end. */
export function displayState(version, now) {
  if (!version || !STORED_STATUSES.includes(version.status)) return null;
  if (version.status !== STATUS.PUBLISHED) return version.status;
  if (version.effectiveAt && new Date(version.effectiveAt) > now) return 'scheduled';
  if (version.expiresAt && new Date(version.expiresAt) <= now) return 'expired';
  return STATUS.PUBLISHED;
}

export const NOT_SERVABLE = Object.freeze({
  NOT_FOUND: 'article_not_found', NOT_PUBLISHED: 'article_not_published', SCHEDULED: 'article_not_yet_effective',
  EXPIRED: 'article_expired', TRANSLATION_MISSING: 'translation_missing', TRANSLATION_UNAPPROVED: 'translation_not_approved',
  SIGN_IN_REQUIRED: 'sign_in_required', ROLE_NOT_ALLOWED: 'role_not_allowed', LOCALE_UNKNOWN: 'locale_unknown',
});

/**
 * May these words be shown to this caller, in this language, now? Content only; the product itself is decided by
 * product-availability.mjs, which is asked as well and can only take away.
 *
 * There is no fallback to another language and no machine translation: a missing or unapproved translation is a
 * refusal with a reason, so an answer is never invented. The caller decides what to say instead (offer the other
 * language, or a person).
 * @returns {{ servable: true, productKey, requiredFlags, translation } | { servable: false, reasons: string[] }}
 */
export function servableContent({ version, translations = [], locale, session = null, now }) {
  const N = NOT_SERVABLE;
  const no = (...reasons) => ({ servable: false, reasons });
  if (!KB_LOCALES.includes(locale)) return no(N.LOCALE_UNKNOWN);
  if (!version) return no(N.NOT_FOUND);
  const state = displayState(version, now);
  if (state === 'scheduled') return no(N.SCHEDULED);
  if (state === 'expired') return no(N.EXPIRED);
  if (state !== STATUS.PUBLISHED) return no(N.NOT_PUBLISHED);
  // Who it is for is checked before language, so a guest learns nothing about restricted content.
  if (version.audience !== 'public') {
    if (!session) return no(N.SIGN_IN_REQUIRED);
    const roles = Array.isArray(version.authorisedRoles) ? version.authorisedRoles : [];
    if (version.audience === 'roles' && !roles.includes(session.userType)) return no(N.ROLE_NOT_ALLOWED);
    if (version.audience !== 'roles' && version.audience !== 'signed_in') return no(N.ROLE_NOT_ALLOWED);
  }
  const translation = translations.find(t => t.locale === locale);
  if (!translation) return no(N.TRANSLATION_MISSING);
  if (translation.reviewStatus !== 'approved') return no(N.TRANSLATION_UNAPPROVED);
  return {
    servable: true, productKey: version.productKey,
    requiredFlags: Array.isArray(version.requiredFlags) ? version.requiredFlags : [], translation,
  };
}

const KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PRODUCT = /^[a-z][a-z0-9_]{1,60}$/;
const list = (v, max, each) => Array.isArray(v) && v.length <= max && v.every(each);

/** → string[] of problems with a new article's controls (empty = valid). The database repeats the core of these. */
export function validateArticleControls(input, { knownProducts = null, knownControls = null } = {}) {
  const problems = [];
  if (!input || typeof input !== 'object') return ['not_an_object'];
  if (!text(input.articleKey, 3, 80) || !KEY.test(input.articleKey)) problems.push('articleKey');
  if (!Object.hasOwn(KB_CATEGORIES, input.categoryKey ?? '')) problems.push('categoryKey');
  if (!AUDIENCES.includes(input.audience)) problems.push('audience');
  const roles = input.authorisedRoles ?? [];
  if (!list(roles, 20, r => KNOWN_ROLES.includes(r))) problems.push('authorisedRoles');
  else if (input.audience === 'roles' && roles.length === 0) problems.push('authorisedRoles');
  else if (input.audience !== 'roles' && roles.length > 0) problems.push('authorisedRoles');
  if (typeof input.productKey !== 'string' || !PRODUCT.test(input.productKey)) problems.push('productKey');
  else if (knownProducts && !knownProducts.includes(input.productKey)) problems.push('productKey_unknown');
  const flags = input.requiredFlags ?? [];
  if (!list(flags, 20, f => typeof f === 'string' && /^[A-Z][A-Z0-9_]{2,60}$/.test(f))) problems.push('requiredFlags');
  else if (knownControls && flags.some(f => !knownControls.includes(f))) problems.push('requiredFlags_unknown');
  if (!text(input.sourceRef, 3, 500)) problems.push('sourceRef');
  if (input.sourceVersion != null && !text(input.sourceVersion, 1, 120)) problems.push('sourceVersion');
  for (const field of ['sourceVerifiedAt', 'effectiveAt', 'expiresAt']) {
    if (input[field] != null && Number.isNaN(+new Date(input[field]))) problems.push(field);
  }
  if (input.effectiveAt != null && input.expiresAt != null && !(new Date(input.expiresAt) > new Date(input.effectiveAt))) problems.push('expiresAt');
  return problems;
}

/** → string[] of problems with one language's words (empty = valid). */
export function validateTranslation(input) {
  const problems = [];
  if (!input || typeof input !== 'object') return ['not_an_object'];
  if (!KB_LOCALES.includes(input.locale)) problems.push('locale');
  if (!text(input.title, 3, 200)) problems.push('title');
  if (!text(input.question, 3, 400)) problems.push('question');
  if (!text(input.answer, 3, 2000)) problems.push('answer');
  if (!list(input.alternativeQuestions ?? [], 20, q => text(q, 3, 400))) problems.push('alternativeQuestions');
  if (!list(input.keywords ?? [], 40, k => text(k, 2, 60))) problems.push('keywords');
  return problems;
}
