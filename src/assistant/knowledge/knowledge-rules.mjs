// Flexi (AI-2A) · knowledge base rules: categories, the article lifecycle, who may do what, and when a piece of
// content may be shown. Pure, no I/O. The tables are db/migrations/20270503100000-assistant-knowledge.cjs.
import { createHash } from 'node:crypto';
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
  SCHEDULED: 'scheduled', PUBLISHED: 'published', SUSPENDED: 'suspended', WITHDRAWN: 'withdrawn', ARCHIVED: 'archived',
});
export const STORED_STATUSES = Object.freeze(Object.values(STATUS));
/** What a person sees. "expired" follows from the end date of a published version; it is not stored. */
export const DISPLAY_STATES = Object.freeze([...STORED_STATUSES, 'expired']);
/** In preparation or waiting for its start date: at most one such version per article. */
export const OPEN_STATUSES = Object.freeze([STATUS.DRAFT, STATUS.PENDING_REVIEW, STATUS.CHANGES_REQUESTED, STATUS.APPROVED, STATUS.SCHEDULED]);
/** The statuses a customer-facing read ever looks at. */
export const LIVE_STATUSES = Object.freeze([STATUS.PUBLISHED, STATUS.SUSPENDED, STATUS.SCHEDULED]);
export const EDITABLE_STATUSES = Object.freeze([STATUS.DRAFT, STATUS.CHANGES_REQUESTED]);

export const AUDIENCES = Object.freeze(['public', 'signed_in', 'roles']);
/**
 * How commercially sensitive the words are (owner decision 2.6):
 *   public                general information anyone may be told
 *   commercial            prices, payment channels, refund timelines, commercial commitments: only once the business
 *                         has confirmed the product (product-availability.mjs)
 *   partner_confidential  one partner's contractual terms: never served by knowledge retrieval
 *   internal              internal commercial rules and administrative configuration: never served
 */
export const SENSITIVITIES = Object.freeze(['public', 'commercial', 'partner_confidential', 'internal']);
export const NEVER_SERVED = Object.freeze(['partner_confidential', 'internal']);
/** What an answer does. Knowledge never shows live offers, reads a person's records or starts an action. */
export const KB_CAPABILITIES = Object.freeze(['explain', 'recommend', 'direct']);
/** Categories whose content always needs the enhanced approval (owner decision 2.2). */
export const SENSITIVE_CATEGORIES = Object.freeze(['KB-06', 'KB-15', 'KB-16', 'KB-19', 'KB-20']);
/** standard: author + a different reviewer. enhanced: also a publisher who is neither, and a verified source. */
/**
 * Products whose articles are sensitive whatever category they were filed under (owner decision AI-2C 2.2):
 * payments, refunds, commissions and charging, insurance, privacy, terms and contractual commitments.
 */
export const SENSITIVE_PRODUCTS = Object.freeze(['payments', 'refunds', 'insurance', 'privacy', 'terms', 'partner_plans']);
/**
 * Must this article be shown only in an approved version of the reader's own language? True for sensitive
 * knowledge: there, approved English is NOT offered in place of a missing Kiswahili text; the reader is sent to
 * support instead. Low-risk knowledge may be shown in approved English with a notice.
 */
export const needsOwnLanguage = ({ categoryKey, productKey, sensitivity = 'public' } = {}) =>
  SENSITIVE_CATEGORIES.includes(categoryKey) || SENSITIVE_PRODUCTS.includes(productKey) || sensitivity !== 'public';
export const approvalPolicyFor = ({ categoryKey, sensitivity = 'public' } = {}) =>
  (SENSITIVE_CATEGORIES.includes(categoryKey) || sensitivity !== 'public' ? 'enhanced' : 'standard');

/** The fingerprint of one language's words. A translation records the English fingerprint it was written from. */
export function textHash(t) {
  const clean = v => String(v ?? '').trim();
  return createHash('sha256').update(JSON.stringify([clean(t?.title), clean(t?.question), clean(t?.answer)])).digest('hex');
}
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
  // → `scheduled` instead when the version starts in the future (planTransition decides).
  publish: { from: [STATUS.APPROVED], to: STATUS.PUBLISHED, permission: P.PUBLISH },
  unschedule: { from: [STATUS.SCHEDULED], to: STATUS.APPROVED, permission: P.PUBLISH, reason: true },
  suspend: { from: [STATUS.PUBLISHED], to: STATUS.SUSPENDED, permission: P.PUBLISH, reason: true },
  resume: { from: [STATUS.SUSPENDED], to: STATUS.PUBLISHED, permission: P.PUBLISH },
  withdraw: { from: [STATUS.PUBLISHED, STATUS.SUSPENDED, STATUS.SCHEDULED], to: STATUS.WITHDRAWN, permission: P.PUBLISH, reason: true },
  discard: { from: [STATUS.DRAFT, STATUS.CHANGES_REQUESTED, STATUS.PENDING_REVIEW, STATUS.APPROVED], to: STATUS.ARCHIVED, permission: P.AUTHOR, reason: true },
  archive: { from: [STATUS.WITHDRAWN], to: STATUS.ARCHIVED, permission: P.PUBLISH },
  // Only the system does these two: when a scheduled version's start date arrives it takes over, and the version
  // it replaces is archived in the same step.
  activate: { from: [STATUS.SCHEDULED], to: STATUS.PUBLISHED, permission: null },
  supersede: { from: [STATUS.PUBLISHED, STATUS.SUSPENDED], to: STATUS.ARCHIVED, permission: null },
});

const fail = (error, status = 409, extra = {}) => ({ ok: false, error, status, ...extra });
const text = (v, min, max) => typeof v === 'string' && v.trim().length >= min && v.trim().length <= max;
const idOk = v => typeof v === 'string' && v.length > 0 && v.length <= 200;

/**
 * Checks one lifecycle step and says what to write. It changes nothing itself.
 * @param version  the stored version row
 * @param action   a key of TRANSITIONS
 * @param ctx      { actor: { id, permissions: string[] }, now: Date, reason?, translations?: rows of this version, system?: true,
 *                   current?: the version in force now (for scheduling), acknowledgeGap?: true }
 * @returns {{ ok: true, patch: object, event: object } | { ok: false, error: string, status: number }}
 */
export function planTransition(version, action, { actor, now, reason = null, translations = [], system = false, current = null, acknowledgeGap = false } = {}) {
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
  const enhanced = version.approvalPolicy === 'enhanced';
  if (action === 'approve') {
    // Sensitive content is approved against a source someone has checked, not against the author's word.
    if (enhanced && !version.sourceVerifiedAt) return fail('source_verification_required', 409);
    Object.assign(patch, { reviewerId: actor.id, reviewedAt: now, reviewNote: why || null });
  }
  if (action === 'request_changes') Object.assign(patch, { reviewNote: why });
  if (action === 'reopen') Object.assign(patch, { reviewerId: null, reviewedAt: null, reviewNote: null });
  if (action === 'publish') {
    // Publishing needs at least one language whose words have been approved; the others are simply not served.
    if (!translations.some(t => t.reviewStatus === 'approved')) return fail('no_approved_language', 409);
    if (version.expiresAt && new Date(version.expiresAt) <= now) return fail('already_expired', 409);
    // Sensitive content: the publisher is a third person (owner decision 2.2). Standard content: a reviewer who
    // also holds the publish permission may publish what they approved.
    if (enhanced && (actor.id === version.authorId || actor.id === version.reviewerId)) return fail('independent_publisher_required', 403);
    Object.assign(patch, { publishedBy: actor.id, publishedAt: now });
    if (version.effectiveAt && new Date(version.effectiveAt) > now) {
      // A future start: it waits, and the version in force stays in force. If that version ends before this one
      // starts there would be days with no answer; that has to be a decision, not an accident.
      const ends = current?.expiresAt ? new Date(current.expiresAt) : null;
      if (current && ends && ends < new Date(version.effectiveAt) && acknowledgeGap !== true) {
        return fail('schedule_leaves_gap', 409, { currentExpiresAt: ends.toISOString(), effectiveAt: new Date(version.effectiveAt).toISOString() });
      }
      patch.status = STATUS.SCHEDULED;
    }
  }
  if (action === 'unschedule') Object.assign(patch, { publishedBy: null, publishedAt: null });
  if (action === 'withdraw') Object.assign(patch, { withdrawnBy: actor.id, withdrawnAt: now, withdrawalReason: why });
  const event = {
    action, fromStatus: version.status, toStatus: patch.status, actorId: system ? 'system' : actor.id, reason: why || null, at: now,
  };
  return { ok: true, patch, event };
}

const due = (version, now) => !version.effectiveAt || new Date(version.effectiveAt) <= now;

/**
 * The state to show a person. Stored statuses, except: a scheduled version whose start has arrived is `published`
 * (it is in force from that moment, whether or not the stored row has been tidied yet), and a published version past
 * its end is `expired`. A period runs from effectiveAt (included) to expiresAt (excluded).
 */
export function displayState(version, now) {
  if (!version || !STORED_STATUSES.includes(version.status)) return null;
  if (version.status === STATUS.SCHEDULED) return due(version, now) ? (version.expiresAt && new Date(version.expiresAt) <= now ? 'expired' : STATUS.PUBLISHED) : STATUS.SCHEDULED;
  if (version.status !== STATUS.PUBLISHED) return version.status;
  if (!due(version, now)) return STATUS.SCHEDULED;
  if (version.expiresAt && new Date(version.expiresAt) <= now) return 'expired';
  return STATUS.PUBLISHED;
}

/**
 * Which version of ONE article is in force at `now`, from its published / suspended / scheduled rows.
 * A scheduled version takes over at its start date and not before: until then the version in force stays in force,
 * so a future-dated replacement never leaves a gap and two versions are never in force together.
 * @returns {{ version: object | null, replaced: object[] }} `replaced` = rows the version in force has taken over from
 */
export function versionInForce(versions, now) {
  const live = (versions ?? []).filter(v => LIVE_STATUSES.includes(v.status));
  const arrived = live.filter(v => v.status === STATUS.SCHEDULED && due(v, now)).sort((a, b) => b.version - a.version)[0] ?? null;
  const serving = live.filter(v => v.status !== STATUS.SCHEDULED);
  if (arrived) return { version: arrived, replaced: serving };
  return { version: serving.sort((a, b) => b.version - a.version)[0] ?? null, replaced: [] };
}

export const NOT_SERVABLE = Object.freeze({
  NOT_FOUND: 'article_not_found', NOT_PUBLISHED: 'article_not_published', SCHEDULED: 'article_not_yet_effective',
  EXPIRED: 'article_expired', SUSPENDED: 'article_suspended', TRANSLATION_MISSING: 'translation_missing',
  TRANSLATION_UNAPPROVED: 'translation_not_approved', TRANSLATION_OUTDATED: 'translation_out_of_date',
  OWN_LANGUAGE_REQUIRED: 'approved_language_version_required',
  SIGN_IN_REQUIRED: 'sign_in_required', ROLE_NOT_ALLOWED: 'role_not_allowed', LOCALE_UNKNOWN: 'locale_unknown',
  CONFIDENTIAL: 'confidential_content',
});

/**
 * Is one language's text of a version fit to show? English must be approved. Any other language must be approved,
 * must have been written from the English text this version has now, and that English must itself be approved: a
 * newer English text makes an older translation out of date, whatever its own approval says.
 * @returns {null | string} null when fit, otherwise a NOT_SERVABLE reason
 */
export function translationProblem(translations, locale) {
  const N = NOT_SERVABLE;
  const words = (translations ?? []).find(t => t.locale === locale);
  if (!words) return N.TRANSLATION_MISSING;
  if (words.reviewStatus !== 'approved') return N.TRANSLATION_UNAPPROVED;
  if (locale === 'en') return null;
  const english = (translations ?? []).find(t => t.locale === 'en');
  if (!english || english.reviewStatus !== 'approved') return N.TRANSLATION_UNAPPROVED;
  if (words.sourceHash !== textHash(english)) return N.TRANSLATION_OUTDATED;
  return null;
}

/**
 * May these words be shown to this caller, in this language, now? Content only; the product itself is decided by
 * product-availability.mjs, which is asked as well and can only take away.
 *
 * There is no silent fallback to another language and no machine translation: a missing, unapproved or out-of-date
 * translation is a refusal with a reason, so an answer is never invented. The caller decides what to say instead
 * (the approved English with a notice, or a person): knowledge-retrieval.mjs.
 * `version` is the version in force (versionInForce), or null.
 * @returns {{ servable: true, productKey, requiredFlags, sensitivity, capability, translation } | { servable: false, reasons: string[] }}
 */
export function servableContent({ version, translations = [], locale, session = null, now }) {
  const N = NOT_SERVABLE;
  const no = (...reasons) => ({ servable: false, reasons });
  if (!KB_LOCALES.includes(locale)) return no(N.LOCALE_UNKNOWN);
  if (!version) return no(N.NOT_FOUND);
  const state = displayState(version, now);
  if (state === STATUS.SCHEDULED) return no(N.SCHEDULED);
  if (state === 'expired') return no(N.EXPIRED);
  if (state === STATUS.SUSPENDED) return no(N.SUSPENDED);
  if (state !== STATUS.PUBLISHED) return no(N.NOT_PUBLISHED);
  // Confidential and internal content is never served, to anyone, by a customer-facing read.
  if (NEVER_SERVED.includes(version.sensitivity) || !SENSITIVITIES.includes(version.sensitivity ?? 'public')) return no(N.CONFIDENTIAL);
  // Who it is for is checked before language, so a guest learns nothing about restricted content.
  if (version.audience !== 'public') {
    if (!session) return no(N.SIGN_IN_REQUIRED);
    const roles = Array.isArray(version.authorisedRoles) ? version.authorisedRoles : [];
    if (version.audience === 'roles' && !roles.includes(session.userType)) return no(N.ROLE_NOT_ALLOWED);
    if (version.audience !== 'roles' && version.audience !== 'signed_in') return no(N.ROLE_NOT_ALLOWED);
  }
  const problem = translationProblem(translations, locale);
  if (problem) return no(problem);
  return {
    servable: true, productKey: version.productKey,
    requiredFlags: Array.isArray(version.requiredFlags) ? version.requiredFlags : [],
    sensitivity: version.sensitivity ?? 'public', capability: version.capability ?? 'explain',
    translation: translations.find(t => t.locale === locale),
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
  if (!SENSITIVITIES.includes(input.sensitivity ?? 'public')) problems.push('sensitivity');
  if (!KB_CAPABILITIES.includes(input.capability ?? 'explain')) problems.push('capability');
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

/**
 * The customer assistant channel (AI-2D2 §4.1). There is none: no customer route, screen or job exists. Until a later,
 * separately authorised phase builds one and changes this on purpose, NOTHING is customer-eligible, whatever an
 * article's own state. A simulation can therefore never report "customer eligible" today.
 */
export const CUSTOMER_CHANNEL = Object.freeze({ available: false, reason: 'no_customer_channel' });

/** How a simulated or previewed reply is classified for staff. Exactly one applies. */
export const ELIGIBILITY_CLASSES = Object.freeze(['not_an_answer', 'simulation_only', 'draft_preview_only', 'approved_but_restricted', 'eligible_under_simulated_conditions', 'customer_eligible']);

/**
 * @param {{ answered: boolean, hasSubject: boolean, synthetic: boolean, assumed: boolean, channelAvailable: boolean }} f
 * `answered` means retrieval served the article: approved, language approved, published, inside its dates, runtime
 * controls on, product confirmed at the needed level, audience and resource eligibility satisfied, FOR THIS REQUEST.
 */
export function classifyEligibility(f) {
  const checks = Object.freeze({
    servedByKnowledgeRules: f.answered === true, actualRecord: f.synthetic !== true, realConditions: f.assumed !== true, customerChannel: f.channelAvailable === true,
  });
  let classification;
  if (!f.hasSubject && !f.answered) classification = 'not_an_answer';
  else if (f.synthetic) classification = 'simulation_only';
  else if (!f.answered) classification = 'approved_but_restricted';
  else if (f.assumed) classification = 'eligible_under_simulated_conditions';
  else if (!f.channelAvailable) classification = 'approved_but_restricted';
  else classification = 'customer_eligible';
  return { classification, checks, actualCustomerEligible: classification === 'customer_eligible' };
}
