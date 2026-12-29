// Flexi AI-2A · knowledge rules and the product availability policy. Pure: no database, no network.
// Synthetic data only. docs/ai/flexi-ai2a-knowledge-foundation.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KB_CATEGORIES, STATUS, STORED_STATUSES, DISPLAY_STATES, TRANSITIONS, KB_PERMISSIONS as P, planTransition, displayState,
  servableContent, validateArticleControls, validateTranslation, NOT_SERVABLE as N, versionInForce, translationProblem, textHash,
  approvalPolicyFor, SENSITIVE_CATEGORIES,
} from '../src/assistant/knowledge/knowledge-rules.mjs';
import {
  CLASSIFICATIONS, PERMISSIONS, REASONS as R, PRODUCT_REGISTER, evaluateAvailability, availabilityMatrix, productTruthFor,
  confirmationOf, registerSummary, NEEDS_CONFIRMATION,
} from '../src/assistant/product-availability.mjs';
import { RUNTIME_CONTROLS, RUNTIME_CONTROL_NAMES, readRuntimeControls, runtimeEnvironment, resolveEnvironment, wireRuntimeProbes } from '../src/assistant/runtime-controls.mjs';
import { azampaySettings } from '../src/integrations/payments/azampay.mjs';
import { isUatMode } from '../src/infra/uat-database-guard.mjs';
import { evaluateCapability } from '../src/assistant/capability-policy.mjs';
import { isDirectoryOnly, COMMERCIAL } from '../src/shared/gym-state.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = new Date('2027-01-10T09:00:00Z');
const author = { id: 'syn_author', permissions: [P.AUTHOR] };
const reviewer = { id: 'syn_reviewer', permissions: [P.REVIEW] };
const publisher = { id: 'syn_publisher', permissions: [P.PUBLISH] };
const EN_TEXT = { title: 'Synthetic title', question: 'Synthetic question?', answer: 'Synthetic answer.' };
const en = (reviewStatus = 'approved', over = {}) => { const t = { locale: 'en', ...EN_TEXT, reviewStatus, ...over }; return { ...t, sourceHash: textHash(t) }; };
// A Kiswahili row records the English it was written from (by default, the English above).
const sw = (reviewStatus = 'approved', from = EN_TEXT) => ({ locale: 'sw', title: '[SW PENDING] title', question: '[SW PENDING] question?', answer: '[SW PENDING] answer.', reviewStatus, sourceHash: textHash(from) });
const version = (over = {}) => ({
  id: 'v1', articleId: 'a1', version: 1, status: STATUS.DRAFT, audience: 'public', authorisedRoles: [], productKey: 'syn_live',
  requiredFlags: [], sourceRef: 'synthetic source', authorId: author.id, effectiveAt: null, expiresAt: null,
  sensitivity: 'public', capability: 'explain', approvalPolicy: 'standard', revision: 1, ...over,
});
const published = (over = {}) => version({ status: STATUS.PUBLISHED, reviewerId: reviewer.id, reviewedAt: NOW, publishedBy: publisher.id, publishedAt: NOW, ...over });

// A synthetic register, so the tests do not depend on how real products are classified.
const REG = Object.freeze({
  syn_live: { classification: 'LIVE', controls: [], permissions: ['explain', 'recommend', 'show', 'direct', 'retrieve_personal', 'initiate_action'], personalRoles: ['member'], confirmation: { status: 'confirmed' } },
  syn_flagged: { classification: 'LIVE', controls: ['SYN_SWITCH'], permissions: ['explain', 'show', 'direct'], confirmation: { status: 'confirmed' } },
  // The same product as syn_live, but nobody in the business has confirmed it / it is confirmed in part / it is declined.
  syn_unconfirmed: { classification: 'LIVE', controls: [], permissions: ['explain', 'recommend', 'show', 'direct', 'retrieve_personal', 'initiate_action'], personalRoles: ['member'] },
  syn_part_confirmed: { classification: 'LIVE', controls: [], permissions: ['explain', 'recommend', 'show', 'direct'], confirmation: { status: 'confirmed', confirmedFor: ['show'] } },
  syn_declined: { classification: 'LIVE', controls: [], permissions: ['explain', 'show'], confirmation: { status: 'declined' } },
  syn_retired_notice: { classification: 'RETIRED', controls: [], permissions: ['explain', 'recommend', 'direct', 'initiate_action'], personalRoles: ['member'], confirmation: { status: 'confirmed' }, discontinuation: { explain: true, alternatives: ['syn_live'] } },
  syn_pilot: { classification: 'PILOT', controls: [], permissions: ['explain', 'show'], confirmation: { status: 'confirmed' } },
  syn_internal: { classification: 'INTERNAL_TESTING', controls: [], permissions: ['explain'] },
  syn_dev: { classification: 'DEVELOPMENT', controls: [], permissions: ['explain'] },
  syn_disabled: { classification: 'DISABLED', controls: ['SYN_SWITCH'], permissions: ['explain'] },
  syn_planned: { classification: 'PLANNED', controls: [], permissions: ['explain'] },
  syn_retired: { classification: 'RETIRED', controls: [], permissions: ['explain'] },
  syn_unknown: { classification: 'UNKNOWN', controls: [], permissions: ['explain'] },
  syn_typo: { classification: 'LIVE-ISH', controls: [], permissions: ['explain'] },
  syn_gym_offer: { classification: 'LIVE', controls: [], permissions: ['explain', 'show', 'direct', 'retrieve_personal'], personalRoles: ['member'], eligibility: true, commercial: true, confirmation: { status: 'confirmed' } },
});
const member = { sub: 'syn_mem_1', userType: 'member' };
const ask = (productKey, permission, over = {}) => evaluateAvailability({ productKey, permission, register: REG, environment: 'test', runtime: { SYN_SWITCH: true }, ...over });

// ── Lifecycle ────────────────────────────────────────────────────────────────

test('lifecycle: the nine states of the brief exist, plus scheduled; expired is worked out from dates, not stored', () => {
  assert.deepEqual(STORED_STATUSES, ['draft', 'pending_review', 'changes_requested', 'approved', 'scheduled', 'published', 'suspended', 'withdrawn', 'archived']);
  for (const s of ['draft', 'pending_review', 'changes_requested', 'approved', 'published', 'suspended', 'expired', 'withdrawn', 'archived']) assert.ok(DISPLAY_STATES.includes(s), s);
  assert.equal(Object.keys(KB_CATEGORIES).length, 20);
  assert.equal(displayState(published(), NOW), 'published');
  assert.equal(displayState(published({ effectiveAt: '2027-02-01T00:00:00Z' }), NOW), 'scheduled');
  assert.equal(displayState(published({ expiresAt: '2027-01-10T09:00:00Z' }), NOW), 'expired', 'the end instant itself is already expired');
  assert.equal(displayState(version({ status: 'approved', expiresAt: '2020-01-01T00:00:00Z' }), NOW), 'approved');
  // A scheduled version is in force from its start instant, tidied in the database or not.
  assert.equal(displayState(version({ status: 'scheduled', effectiveAt: '2027-01-10T09:00:00.001Z' }), NOW), 'scheduled');
  assert.equal(displayState(version({ status: 'scheduled', effectiveAt: '2027-01-10T09:00:00Z' }), NOW), 'published', 'the start instant itself is in force');
  assert.equal(displayState({ status: 'nonsense' }, NOW), null);
});

test('lifecycle: the full path, with approval and publication as separate steps by separate permissions', () => {
  let v = version();
  const step = (action, actor, extra = {}) => {
    const out = planTransition(v, action, { actor, now: NOW, translations: [en()], ...extra });
    assert.equal(out.ok, true, `${action}: ${out.error}`);
    v = { ...v, ...out.patch };
    return out;
  };
  step('submit', author); assert.equal(v.status, 'pending_review');
  step('request_changes', reviewer, { reason: 'Source is out of date' }); assert.equal(v.status, 'changes_requested');
  step('submit', author);
  step('approve', reviewer); assert.deepEqual([v.status, v.reviewerId], ['approved', reviewer.id]);
  assert.equal(v.publishedAt, undefined, 'approved is not published');
  assert.equal(planTransition(v, 'publish', { actor: reviewer, now: NOW, translations: [en()] }).error, 'permission_denied', 'a reviewer cannot publish');
  step('publish', publisher); assert.deepEqual([v.status, v.publishedBy], ['published', publisher.id]);
  step('suspend', publisher, { reason: 'Price under review' }); assert.equal(v.status, 'suspended');
  step('resume', publisher); assert.equal(v.status, 'published');
  const w = step('withdraw', publisher, { reason: 'Policy changed' });
  assert.deepEqual([v.status, v.withdrawalReason, v.withdrawnBy], ['withdrawn', 'Policy changed', publisher.id]);
  assert.deepEqual([w.event.fromStatus, w.event.toStatus, w.event.reason], ['published', 'withdrawn', 'Policy changed']);
  step('archive', publisher); assert.equal(v.status, 'archived');
});

test('lifecycle: every transition that is not in the table is refused', () => {
  const actor = { id: 'syn_all', permissions: Object.values(P) };
  let checked = 0;
  for (const from of STORED_STATUSES) {
    for (const [action, rule] of Object.entries(TRANSITIONS)) {
      if (rule.permission === null) continue;
      const out = planTransition(version({ status: from, authorId: 'someone_else', reviewerId: 'r', reviewedAt: NOW }), action, { actor, now: NOW, reason: 'a reason', translations: [en()] });
      assert.equal(out.ok, rule.from.includes(from), `${from} --${action}-->`);
      if (!out.ok) assert.equal(out.error, 'invalid_transition');
      checked += 1;
    }
  }
  assert.equal(checked, 99);
  // The shortcuts that matter most, by name.
  const bad = (from, action) => planTransition(version({ status: from, authorId: 'x' }), action, { actor, now: NOW, reason: 'because', translations: [en()] }).error;
  assert.equal(bad('draft', 'publish'), 'invalid_transition');
  assert.equal(bad('draft', 'approve'), 'invalid_transition');
  assert.equal(bad('pending_review', 'publish'), 'invalid_transition');
  assert.equal(bad('withdrawn', 'publish'), 'invalid_transition');
  assert.equal(bad('withdrawn', 'resume'), 'invalid_transition');
  assert.equal(bad('archived', 'publish'), 'invalid_transition');
  assert.equal(bad('archived', 'submit'), 'invalid_transition');
  assert.equal(planTransition(version(), 'teleport', { actor, now: NOW }).error, 'unknown_action');
  assert.equal(planTransition(version(), '__proto__', { actor, now: NOW }).error, 'unknown_action');
  assert.equal(planTransition(published(), 'supersede', { actor, now: NOW }).error, 'system_only');
  assert.equal(planTransition(published(), 'supersede', { now: NOW, system: true }).patch.status, 'archived');
});

test('maker-checker: an author cannot approve, or send back, their own article, whatever permissions they hold', () => {
  const both = { id: author.id, permissions: [P.AUTHOR, P.REVIEW, P.PUBLISH] };
  const pending = version({ status: 'pending_review' });
  assert.deepEqual(planTransition(pending, 'approve', { actor: both, now: NOW }), { ok: false, error: 'author_cannot_review_own_article', status: 403 });
  assert.equal(planTransition(pending, 'request_changes', { actor: both, now: NOW, reason: 'looks fine to me' }).error, 'author_cannot_review_own_article');
  assert.equal(planTransition(pending, 'approve', { actor: reviewer, now: NOW }).ok, true);
  // No permission, no actor, no reason.
  assert.equal(planTransition(pending, 'approve', { actor: author, now: NOW }).error, 'permission_denied');
  assert.equal(planTransition(pending, 'approve', { actor: null, now: NOW }).error, 'actor_required');
  assert.equal(planTransition(pending, 'approve', { actor: { id: 'x', permissions: 'knowledge_review' }, now: NOW }).error, 'permission_denied');
  assert.equal(planTransition(pending, 'request_changes', { actor: reviewer, now: NOW, reason: ' ' }).error, 'reason_required');
  assert.equal(planTransition(published(), 'withdraw', { actor: publisher, now: NOW }).error, 'reason_required');
  assert.equal(planTransition(published(), 'suspend', { actor: publisher, now: NOW, reason: 'x'.repeat(1001) }).error, 'reason_too_long');
});

test('lifecycle: nothing is submitted without English, published without an approved language, or published already expired', () => {
  assert.equal(planTransition(version(), 'submit', { actor: author, now: NOW, translations: [] }).error, 'english_text_required');
  assert.equal(planTransition(version(), 'submit', { actor: author, now: NOW, translations: [sw('draft')] }).error, 'english_text_required');
  const approved = version({ status: 'approved', reviewerId: reviewer.id, reviewedAt: NOW });
  assert.equal(planTransition(approved, 'publish', { actor: publisher, now: NOW, translations: [en('draft'), sw('pending_native_review')] }).error, 'no_approved_language');
  assert.equal(planTransition(approved, 'publish', { actor: publisher, now: NOW, translations: [en(), sw('pending_native_review')] }).ok, true);
  assert.equal(planTransition({ ...approved, expiresAt: '2027-01-01T00:00:00Z' }, 'publish', { actor: publisher, now: NOW, translations: [en()] }).error, 'already_expired');
  // Editing after approval clears the approval.
  const reopened = planTransition(approved, 'reopen', { actor: author, now: NOW, reason: 'Fix a typo' });
  assert.deepEqual([reopened.patch.status, reopened.patch.reviewerId, reopened.patch.reviewedAt], ['draft', null, null]);
});

// ── When content may be shown ────────────────────────────────────────────────

test('content: only a published, in-date version with approved words in the asked language is servable', () => {
  const ok = servableContent({ version: published(), translations: [en(), sw()], locale: 'en', now: NOW });
  assert.equal(ok.servable, true);
  assert.equal(ok.translation.answer, 'Synthetic answer.');
  const why = (v, extra = {}) => servableContent({ version: v, translations: [en(), sw()], locale: 'en', now: NOW, ...extra });
  for (const status of ['draft', 'pending_review', 'changes_requested', 'approved', 'withdrawn', 'archived']) {
    assert.deepEqual(why(version({ status })), { servable: false, reasons: [N.NOT_PUBLISHED] }, status);
  }
  assert.deepEqual(why(version({ status: 'suspended' })).reasons, [N.SUSPENDED]);
  assert.deepEqual(why(version({ status: 'scheduled', effectiveAt: '2027-03-01T00:00:00Z' })).reasons, [N.SCHEDULED]);
  assert.deepEqual(why(published({ expiresAt: '2027-01-09T00:00:00Z' })).reasons, [N.EXPIRED]);
  assert.deepEqual(why(published({ effectiveAt: '2027-03-01T00:00:00Z' })).reasons, [N.SCHEDULED]);
  assert.equal(why(published({ effectiveAt: '2027-01-01T00:00:00Z', expiresAt: '2027-02-01T00:00:00Z' })).servable, true);
  assert.deepEqual(why(null).reasons, [N.NOT_FOUND]);
  assert.deepEqual(why(published(), { locale: 'fr' }).reasons, [N.LOCALE_UNKNOWN]);
});

test('content: a missing or unapproved translation is a refusal with a reason, never another language or an invented answer', () => {
  const only = (translations, locale) => servableContent({ version: published(), translations, locale, now: NOW });
  assert.deepEqual(only([en()], 'sw'), { servable: false, reasons: [N.TRANSLATION_MISSING] });
  assert.deepEqual(only([en(), sw('pending_native_review')], 'sw'), { servable: false, reasons: [N.TRANSLATION_UNAPPROVED] });
  assert.deepEqual(only([en(), sw('draft')], 'sw'), { servable: false, reasons: [N.TRANSLATION_UNAPPROVED] });
  assert.deepEqual(only([en('draft'), sw()], 'en').reasons, [N.TRANSLATION_UNAPPROVED]);
  const out = only([en(), sw('pending_native_review')], 'sw');
  assert.ok(!('translation' in out) && !JSON.stringify(out).includes('Synthetic answer'), 'no English leaks into a Kiswahili refusal');
  assert.equal(only([en(), sw()], 'sw').translation.locale, 'sw');
});

test('content: audience and role restrictions come before language, and identity is only the verified session', () => {
  const forMembers = published({ audience: 'signed_in' });
  const forOwners = published({ audience: 'roles', authorisedRoles: ['gym_operator', 'gym_staff'] });
  const see = (v, session) => servableContent({ version: v, translations: [en()], locale: 'en', session, now: NOW });
  assert.deepEqual(see(forMembers, null).reasons, [N.SIGN_IN_REQUIRED]);
  assert.equal(see(forMembers, member).servable, true);
  assert.deepEqual(see(forOwners, null).reasons, [N.SIGN_IN_REQUIRED]);
  assert.deepEqual(see(forOwners, member).reasons, [N.ROLE_NOT_ALLOWED]);
  assert.equal(see(forOwners, { sub: 'syn_owner', userType: 'gym_operator' }).servable, true);
  // A guest asking for a restricted article in a language it lacks learns only that sign-in is needed.
  assert.deepEqual(servableContent({ version: forOwners, translations: [en()], locale: 'sw', session: null, now: NOW }).reasons, [N.SIGN_IN_REQUIRED]);
  assert.deepEqual(see(published({ audience: 'everyone' }), member).reasons, [N.ROLE_NOT_ALLOWED], 'an audience nobody defined is closed');
  assert.deepEqual(see(published({ audience: 'roles', authorisedRoles: null }), member).reasons, [N.ROLE_NOT_ALLOWED]);
});

test('validation: required fields and shapes of an article and of a translation', () => {
  const good = { articleKey: 'syn-check-in-basics', categoryKey: 'KB-05', audience: 'public', productKey: 'syn_live', sourceRef: 'synthetic source v1' };
  assert.deepEqual(validateArticleControls(good), []);
  assert.deepEqual(validateArticleControls({}), ['articleKey', 'categoryKey', 'audience', 'productKey', 'sourceRef']);
  assert.deepEqual(validateArticleControls(null), ['not_an_object']);
  const bad = over => validateArticleControls({ ...good, ...over });
  assert.deepEqual(bad({ articleKey: 'Has Spaces' }), ['articleKey']);
  assert.deepEqual(bad({ categoryKey: 'KB-21' }), ['categoryKey']);
  assert.deepEqual(bad({ categoryKey: 'constructor' }), ['categoryKey']);
  assert.deepEqual(bad({ audience: 'roles' }), ['authorisedRoles'], 'a role audience needs roles');
  assert.deepEqual(bad({ audience: 'roles', authorisedRoles: ['superuser'] }), ['authorisedRoles']);
  assert.deepEqual(bad({ authorisedRoles: ['member'] }), ['authorisedRoles'], 'roles without a role audience would be ignored, so they are refused');
  assert.deepEqual(bad({ requiredFlags: ['lowercase'] }), ['requiredFlags']);
  assert.deepEqual(bad({ effectiveAt: '2027-02-01', expiresAt: '2027-01-01' }), ['expiresAt']);
  assert.deepEqual(bad({ expiresAt: 'soon' }), ['expiresAt']);
  assert.deepEqual(validateArticleControls({ ...good, productKey: 'syn_nowhere', requiredFlags: ['SYN_MISSING'] }, { knownProducts: ['syn_live'], knownControls: ['SYN_SWITCH'] }), ['productKey_unknown', 'requiredFlags_unknown']);
  assert.deepEqual(validateTranslation(en()), []);
  assert.deepEqual(validateTranslation({ locale: 'fr', title: '', question: 'Q', answer: null }), ['locale', 'title', 'question', 'answer']);
  assert.deepEqual(validateTranslation({ ...en(), answer: 'x'.repeat(2001) }), ['answer']);
  assert.deepEqual(validateTranslation({ ...en(), keywords: ['ok', 7] }), ['keywords']);
});

// ── Product availability ─────────────────────────────────────────────────────

test('availability: the eight classifications; only LIVE, PILOT and INTERNAL_TESTING can ever allow anything', () => {
  assert.deepEqual(CLASSIFICATIONS, ['LIVE', 'PILOT', 'INTERNAL_TESTING', 'DEVELOPMENT', 'DISABLED', 'PLANNED', 'RETIRED', 'UNKNOWN']);
  assert.deepEqual(PERMISSIONS, ['explain', 'recommend', 'show', 'direct', 'retrieve_personal', 'initiate_action']);
  assert.deepEqual(ask('syn_live', 'explain'), { allowed: true, classification: 'LIVE', reasons: [] });
  const admin = { sub: 'syn_admin', userType: 'admin' };
  const best = { session: admin, pilot: { member: true }, actionsOn: true, eligibility: { allowed: true }, commercial: { available: true } };
  assert.deepEqual(ask('syn_dev', 'explain', best).reasons, [R.PRODUCT_NOT_LIVE]);
  assert.deepEqual(ask('syn_disabled', 'explain', best).reasons, [R.PRODUCT_NOT_LIVE]);
  assert.deepEqual(ask('syn_planned', 'explain', best).reasons, [R.PRODUCT_NOT_LIVE]);
  assert.deepEqual(ask('syn_retired', 'explain', best).reasons, [R.PRODUCT_RETIRED]);
  for (const key of ['syn_dev', 'syn_disabled', 'syn_planned', 'syn_retired', 'syn_unknown', 'syn_typo']) {
    for (const permission of PERMISSIONS) assert.equal(ask(key, permission, best).allowed, false, `${key} ${permission}`);
  }
});

test('availability: unknown fails closed, with a reason code', () => {
  assert.deepEqual(ask('syn_unknown', 'explain'), { allowed: false, classification: 'UNKNOWN', reasons: [R.CLASSIFICATION_UNKNOWN] });
  assert.deepEqual(ask('syn_typo', 'explain').reasons, [R.CLASSIFICATION_UNKNOWN], 'a classification nobody defined');
  assert.deepEqual(ask('syn_never_heard_of_it', 'explain'), { allowed: false, classification: 'UNKNOWN', reasons: [R.PRODUCT_UNKNOWN] });
  for (const key of ['constructor', '__proto__', 'toString', '', null, undefined, 7, {}]) assert.deepEqual(ask(key, 'explain').reasons, [R.PRODUCT_UNKNOWN]);
  assert.deepEqual(ask('syn_live', 'delete_everything').reasons, [R.PERMISSION_UNKNOWN]);
  assert.deepEqual(ask('syn_live', 'explain', { environment: 'staging-ish' }).reasons, [R.ENVIRONMENT_NOT_ALLOWED]);
  assert.deepEqual(ask('syn_live', 'explain', { environment: null }).reasons, [R.ENVIRONMENT_NOT_ALLOWED]);
  assert.deepEqual(evaluateAvailability().reasons, [R.PERMISSION_UNKNOWN]);
  assert.deepEqual(evaluateAvailability({ productKey: 'syn_live', permission: 'explain', register: null, environment: 'test' }).reasons, [R.PRODUCT_UNKNOWN]);
});

test('availability: a runtime control that is off or unknown wins over a LIVE classification', () => {
  assert.equal(ask('syn_flagged', 'explain').allowed, true);
  assert.deepEqual(ask('syn_flagged', 'explain', { runtime: { SYN_SWITCH: false } }).reasons, [R.RUNTIME_CONTROL_OFF]);
  assert.deepEqual(ask('syn_flagged', 'explain', { runtime: {} }).reasons, [R.RUNTIME_CONTROL_UNKNOWN]);
  assert.deepEqual(ask('syn_flagged', 'explain', { runtime: null }).reasons, [R.RUNTIME_CONTROL_UNKNOWN]);
  for (const truthy of ['true', 1, 'on', {}]) assert.deepEqual(ask('syn_flagged', 'explain', { runtime: { SYN_SWITCH: truthy } }).reasons, [R.RUNTIME_CONTROL_UNKNOWN], 'only a real boolean counts');
  // Refused before sign-in is mentioned: nobody is told to sign in for something that is not on offer.
  assert.deepEqual(ask('syn_disabled', 'retrieve_personal', { session: null }).reasons, [R.PRODUCT_NOT_LIVE]);
});

test('availability: a pilot is only for people the pilot mechanism names; internal testing is staff only and never production', () => {
  assert.deepEqual(ask('syn_pilot', 'explain').reasons, [R.PILOT_NOT_ELIGIBLE]);
  assert.deepEqual(ask('syn_pilot', 'explain', { session: member }).reasons, [R.PILOT_NOT_ELIGIBLE], 'being signed in is not being in the pilot');
  assert.deepEqual(ask('syn_pilot', 'explain', { pilot: { member: 'yes' } }).reasons, [R.PILOT_NOT_ELIGIBLE]);
  assert.equal(ask('syn_pilot', 'explain', { session: member, pilot: { member: true } }).allowed, true);
  assert.deepEqual(ask('syn_pilot', 'direct', { pilot: { member: true } }).reasons, [R.PERMISSION_NOT_OFFERED]);
  const admin = { sub: 'syn_admin', userType: 'admin' };
  assert.equal(ask('syn_internal', 'explain', { session: admin }).allowed, true);
  assert.deepEqual(ask('syn_internal', 'explain', { session: member }).reasons, [R.INTERNAL_ONLY]);
  assert.deepEqual(ask('syn_internal', 'explain').reasons, [R.INTERNAL_ONLY]);
  assert.deepEqual(ask('syn_internal', 'explain', { session: admin, environment: 'production' }).reasons, [R.ENVIRONMENT_NOT_ALLOWED]);
});

test('availability: what Flexi may do is graded; personal data needs the right session, actions need AI_ACTIONS', () => {
  assert.deepEqual(ask('syn_flagged', 'recommend').reasons, [R.PERMISSION_NOT_OFFERED]);
  assert.deepEqual(ask('syn_live', 'retrieve_personal').reasons, [R.SIGN_IN_REQUIRED]);
  assert.deepEqual(ask('syn_live', 'retrieve_personal', { session: { sub: 'syn_v', userType: 'vendor' } }).reasons, [R.ROLE_NOT_ALLOWED]);
  assert.equal(ask('syn_live', 'retrieve_personal', { session: member }).allowed, true);
  assert.deepEqual(ask('syn_live', 'initiate_action', { session: member }).reasons, [R.ACTIONS_DISABLED]);
  assert.deepEqual(ask('syn_live', 'initiate_action', { session: member, actionsOn: 'true' }).reasons, [R.ACTIONS_DISABLED]);
  assert.equal(ask('syn_live', 'initiate_action', { session: member, actionsOn: true }).allowed, true);
  // (syn_live is business-confirmed in this synthetic register; the unconfirmed case has its own test.)
  const matrix = availabilityMatrix({ productKey: 'syn_live', register: REG, environment: 'test', runtime: {}, session: null });
  assert.deepEqual(Object.entries(matrix).map(([k, v]) => [k, v.allowed]), [['explain', true], ['recommend', true], ['show', true], ['direct', true], ['retrieve_personal', false], ['initiate_action', false]]);
});

test('availability: eligibility and commercial availability are the business service\'s answer; a directory-only gym is not a partner gym', () => {
  // Explaining how gym access works in general needs no subject.
  assert.equal(ask('syn_gym_offer', 'explain').allowed, true);
  // The authoritative answer about one gym comes from the existing gym state rules, not from this policy.
  const directoryGym = { commercialStatus: COMMERCIAL.NONE };
  const partnerGym = { commercialStatus: COMMERCIAL.ACTIVE };
  const commercial = gym => ({ available: !isDirectoryOnly(gym) && gym.commercialStatus === COMMERCIAL.ACTIVE });
  assert.deepEqual(ask('syn_gym_offer', 'show', { commercial: commercial(directoryGym) }).reasons, [R.COMMERCIALLY_UNAVAILABLE]);
  assert.equal(ask('syn_gym_offer', 'show', { commercial: commercial(partnerGym) }).allowed, true);
  assert.deepEqual(ask('syn_gym_offer', 'show', { commercial: commercial({ commercialStatus: COMMERCIAL.SUSPENDED }) }).reasons, [R.COMMERCIALLY_UNAVAILABLE]);
  // "Can I go there with my pass?" is personal: without the service's answer it is not confirmed, and a refusal stands.
  const mine = over => ask('syn_gym_offer', 'retrieve_personal', { session: member, commercial: commercial(partnerGym), ...over });
  assert.deepEqual(mine().reasons, [R.ELIGIBILITY_NOT_CONFIRMED]);
  assert.deepEqual(mine({ eligibility: { allowed: 'probably' } }).reasons, [R.ELIGIBILITY_NOT_CONFIRMED]);
  assert.deepEqual(mine({ eligibility: { allowed: false, reason: 'tier_too_low' } }).reasons, [R.ELIGIBILITY_REFUSED]);
  assert.equal(mine({ eligibility: { allowed: true } }).allowed, true);
  assert.deepEqual(mine({ eligibility: { allowed: true }, commercial: commercial(directoryGym) }).reasons, [R.COMMERCIALLY_UNAVAILABLE]);
  assert.deepEqual(mine({ eligibility: { allowed: true }, commercial: null }).reasons, [R.COMMERCIALLY_UNAVAILABLE], 'not known is not available');
});

test('knowledge cannot switch a capability on: a published, approved article never beats a disabled product, a flag or an entitlement', () => {
  const article = (productKey, over = {}) => {
    const c = servableContent({ version: published({ productKey, ...over }), translations: [en()], locale: 'en', session: member, now: NOW });
    assert.equal(c.servable, true, 'the article itself is perfectly publishable');
    return { servable: true, productKey: c.productKey, requiredFlags: c.requiredFlags, sensitivity: c.sensitivity, capability: over.asks ?? c.capability };
  };
  // Disabled, planned, unknown and unregistered products.
  assert.deepEqual(ask('syn_disabled', 'explain', { knowledge: article('syn_disabled') }).reasons, [R.PRODUCT_NOT_LIVE]);
  assert.deepEqual(ask('syn_planned', 'explain', { knowledge: article('syn_planned') }).reasons, [R.PRODUCT_NOT_LIVE]);
  assert.deepEqual(ask('syn_unknown', 'explain', { knowledge: article('syn_unknown') }).reasons, [R.CLASSIFICATION_UNKNOWN]);
  assert.deepEqual(ask('syn_made_up', 'explain', { knowledge: article('syn_made_up') }).reasons, [R.PRODUCT_UNKNOWN]);
  // Published content against a runtime flag that is off.
  assert.deepEqual(ask('syn_flagged', 'explain', { runtime: { SYN_SWITCH: false }, knowledge: article('syn_flagged') }).reasons, [R.RUNTIME_CONTROL_OFF]);
  // The article's own dependency is off or unknown.
  assert.deepEqual(ask('syn_live', 'explain', { runtime: { SYN_EXTRA: false }, knowledge: article('syn_live', { requiredFlags: ['SYN_EXTRA'] }) }).reasons, [R.RUNTIME_CONTROL_OFF]);
  assert.deepEqual(ask('syn_live', 'explain', { knowledge: article('syn_live', { requiredFlags: ['SYN_NOBODY_WIRED_THIS'] }) }).reasons, [R.RUNTIME_CONTROL_UNKNOWN]);
  assert.equal(ask('syn_live', 'explain', { runtime: { SYN_EXTRA: true }, knowledge: article('syn_live', { requiredFlags: ['SYN_EXTRA'] }) }).allowed, true);
  // An article written about a live product cannot be used to talk about another one.
  assert.deepEqual(ask('syn_live', 'explain', { knowledge: article('syn_flagged') }).reasons, [R.KNOWLEDGE_PRODUCT_MISMATCH]);
  // Entitlement, role, pilot and actions are untouched by content.
  assert.deepEqual(ask('syn_live', 'retrieve_personal', { knowledge: article('syn_live') }).reasons, [R.SIGN_IN_REQUIRED]);
  assert.deepEqual(ask('syn_live', 'initiate_action', { session: member, knowledge: article('syn_live') }).reasons, [R.ACTIONS_DISABLED]);
  // An article only ever explains, recommends or directs: it cannot be the basis for reading records or acting.
  assert.deepEqual(ask('syn_live', 'initiate_action', { session: member, actionsOn: true, knowledge: article('syn_live') }).reasons, [R.PERMISSION_NOT_OFFERED]);
  assert.deepEqual(ask('syn_live', 'retrieve_personal', { session: member, knowledge: article('syn_live') }).reasons, [R.PERMISSION_NOT_OFFERED]);
  assert.deepEqual(ask('syn_pilot', 'explain', { knowledge: article('syn_pilot') }).reasons, [R.PILOT_NOT_ELIGIBLE]);
  assert.deepEqual(ask('syn_gym_offer', 'retrieve_personal', { session: member, commercial: { available: true }, eligibility: { allowed: false }, knowledge: article('syn_gym_offer') }).reasons, [R.ELIGIBILITY_REFUSED, R.PERMISSION_NOT_OFFERED]);
  // And content that is not servable takes away even from a live product.
  assert.deepEqual(ask('syn_live', 'explain', { knowledge: { servable: false, reasons: [N.EXPIRED] } }).reasons, [R.KNOWLEDGE_NOT_SERVABLE]);
  assert.deepEqual(ask('syn_live', 'explain', { knowledge: null }).reasons, [R.KNOWLEDGE_NOT_SERVABLE]);
  // No input makes an answer MORE permissive: with everything favourable, each product allows at most what it allowed bare.
  for (const key of Object.keys(REG)) {
    for (const permission of PERMISSIONS) {
      const bare = ask(key, permission, { session: { sub: 'syn_admin', userType: 'admin' }, pilot: { member: true }, actionsOn: true, eligibility: { allowed: true }, commercial: { available: true } });
      const withArticle = ask(key, permission, { session: { sub: 'syn_admin', userType: 'admin' }, pilot: { member: true }, actionsOn: true, eligibility: { allowed: true }, commercial: { available: true }, knowledge: { servable: true, productKey: key, requiredFlags: [] } });
      assert.ok(!withArticle.allowed || bare.allowed, `${key} ${permission}`);
    }
  }
});

// ── The real register and the existing switches ──────────────────────────────

test('register: every product is well formed, and every control it names is either wired to an existing switch or knowingly unwired', () => {
  const unwired = [];
  for (const [key, product] of Object.entries(PRODUCT_REGISTER)) {
    assert.match(key, /^[a-z][a-z0-9_]{1,60}$/);
    assert.ok(CLASSIFICATIONS.includes(product.classification), key);
    assert.ok(product.permissions.every(p => PERMISSIONS.includes(p)), key);
    if (product.permissions.some(p => p === 'retrieve_personal' || p === 'initiate_action')) assert.ok(product.personalRoles?.length, `${key} needs personalRoles`);
    assert.ok(!product.permissions.includes('initiate_action'), `${key}: no action is authorised in AI-2A`);
    for (const c of product.controls) if (!RUNTIME_CONTROL_NAMES.includes(c)) unwired.push(`${key}:${c}`);
  }
  assert.deepEqual(unwired, [], 'every control a product names is answered; REWARDS_PROGRAMME is the injected read-only probe (owner approval 2026-12-24)');
  assert.equal(PRODUCT_REGISTER.insurance.classification, 'PLANNED', 'owner decision 2.5: planned and commercially unconfirmed');
  assert.deepEqual(PRODUCT_REGISTER.insurance.permissions, [], 'nothing may be said about insurance');
  assert.equal(Object.keys(PRODUCT_REGISTER).length, 25);
  for (const fn of Object.values(RUNTIME_CONTROLS)) assert.equal(typeof fn(), 'boolean');
});

test('register: with the switches as they are by default, switched-off products are refused and stay refused with an article', () => {
  const saved = {};
  const names = ['GYM_DIRECTORY', 'EVENTS_MODULE', 'PARTNER_PLANS', 'PROGRAMMES_CATALOGUE', 'AZAMPAY_PAYMENTS', 'GYM_CUSTOM_PASSES'];
  for (const n of [...names, 'AZAMPAY_ENV']) { saved[n] = process.env[n]; delete process.env[n]; }
  try {
    const runtime = readRuntimeControls();
    assert.ok(names.every(n => runtime[n] === false));
    const q = (productKey, over = {}) => evaluateAvailability({ productKey, permission: 'explain', environment: 'test', runtime, ...over });
    assert.equal(q('company_info').allowed, true);
    assert.equal(q('support').allowed, true);
    assert.deepEqual(q('events').reasons, [R.RUNTIME_CONTROL_OFF], 'LIVE by classification, but its switch is off here');
    assert.deepEqual(q('rewards').reasons, [R.PRODUCT_NOT_LIVE]);
    assert.deepEqual(q('gym_directory', { knowledge: { servable: true, productKey: 'gym_directory', requiredFlags: [] } }).reasons, [R.PRODUCT_NOT_LIVE]);
    assert.deepEqual(q('insurance').reasons, [R.PRODUCT_NOT_LIVE]);
    assert.deepEqual(q('partner_insights').reasons, [R.PRODUCT_NOT_LIVE]);
    // The switch decides, in both directions, and only for products classified LIVE.
    process.env.EVENTS_MODULE = 'true'; process.env.GYM_DIRECTORY = 'true';
    const on = readRuntimeControls();
    assert.equal(q('events', { runtime: on }).allowed, true);
    assert.deepEqual(q('gym_directory', { runtime: on }).reasons, [R.PRODUCT_NOT_LIVE], 'a switch alone does not make a product LIVE: Product must classify it');
    // One truth for AI-1 too.
    const truth = productTruthFor({ runtime });
    // Built and switched on is still not `live` for AI-1 until the business confirms it; only `support` is confirmed.
    assert.deepEqual([truth.platform_pass, truth.events, truth.rewards, truth.partner_insights, truth.insurance, truth.support], ['unconfirmed', 'disabled', 'disabled', 'planned', 'planned', 'live']);
    assert.equal(productTruthFor({ runtime: on }).events, 'unconfirmed');
    const confirmed = { ...PRODUCT_REGISTER, events: { ...PRODUCT_REGISTER.events, confirmation: { status: 'confirmed' } } };
    assert.equal(productTruthFor({ register: confirmed, runtime: on }).events, 'live');
    assert.equal(productTruthFor({ register: confirmed, runtime }).events, 'disabled', 'confirmed by the business, but its switch is off: off');
    const flags = { AI_ASSISTANT: true, AI_PUBLIC_ASSISTANT: true, AI_MEMBER_ASSISTANT: true };
    assert.deepEqual(evaluateCapability('me.rewards', { flags, session: member, productTruth: truth }), { allowed: false, reason: 'feature_unavailable' });
    assert.deepEqual(evaluateCapability('passes.read', { flags, session: null, productTruth: truth }), { allowed: false, reason: 'feature_unavailable' }, 'the pass catalogue is an offer: not shown until the business confirms the product');
    assert.deepEqual(evaluateCapability('support.contact', { flags, session: null, productTruth: truth }), { allowed: true });
  } finally {
    for (const n of [...names, 'AZAMPAY_ENV']) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; }
  }
});

test('environment: worked out only from the settings FitFlex already uses; not stated or contradictory means refused', () => {
  const env = e => [resolveEnvironment(e).environment, resolveEnvironment(e).problem];
  assert.deepEqual(env({ NODE_ENV: 'production' }), ['production', null]);
  assert.deepEqual(env({ FITFLEX_ENV: 'uat', NODE_ENV: 'development' }), ['uat', null]);
  assert.deepEqual(env({ FITFLEX_ENV: 'uat' }), ['uat', null]);
  assert.deepEqual(env({ FITFLEX_USE_CI_DB: '1' }), ['test', null]);
  assert.deepEqual(env({ FITFLEX_USE_CI_DB: '1', NODE_ENV: 'test' }), ['test', null]);
  assert.deepEqual(env({ NODE_ENV: 'development' }), ['development', null]);
  // Production is never inferred from what is missing.
  assert.deepEqual(env({}), [null, 'environment_not_stated']);
  assert.deepEqual(env({ NODE_ENV: '' }), [null, 'environment_not_stated']);
  assert.deepEqual(env({ NODE_ENV: 'prod' }), [null, 'node_env_not_recognised']);
  assert.deepEqual(env({ NODE_ENV: 'staging' }), [null, 'node_env_not_recognised']);
  // Settings that contradict each other: the same combinations the UAT database guard refuses.
  assert.deepEqual(env({ FITFLEX_ENV: 'uat', NODE_ENV: 'production' }), [null, 'uat_with_production_node_env']);
  assert.deepEqual(env({ FITFLEX_ENV: 'uat', FITFLEX_USE_CI_DB: '1' }), [null, 'uat_with_ci_database']);
  assert.deepEqual(env({ FITFLEX_USE_CI_DB: '1', NODE_ENV: 'production' }), [null, 'ci_database_with_production_node_env']);
  assert.deepEqual(env({ FITFLEX_ENV: 'production', NODE_ENV: 'production' }), [null, 'fitflex_env_not_recognised'], 'FITFLEX_ENV means UAT and nothing else today');
  assert.deepEqual(env({ FITFLEX_ENV: 'UAT' }), [null, 'fitflex_env_not_recognised']);
  assert.equal(runtimeEnvironment({ FITFLEX_ENV: 'uat', NODE_ENV: 'production' }), null);
  for (const e of [{}, { NODE_ENV: 'prod' }, { FITFLEX_ENV: 'uat', NODE_ENV: 'production' }]) {
    assert.deepEqual(evaluateAvailability({ productKey: 'support', permission: 'explain', environment: runtimeEnvironment(e), runtime: {} }).reasons, [R.ENVIRONMENT_NOT_ALLOWED]);
  }
  // UAT means here exactly what it means to the UAT database guard.
  for (const e of [{}, { FITFLEX_ENV: 'uat' }, { FITFLEX_ENV: 'UAT' }, { FITFLEX_ENV: 'uat ' }, { FITFLEX_ENV: 'production' }]) {
    assert.equal(resolveEnvironment(e).environment === 'uat', isUatMode(e), JSON.stringify(e));
  }
  // No competing setting was introduced: the resolver reads these three names and no others.
  const src = fs.readFileSync(path.join(root, 'src/assistant/runtime-controls.mjs'), 'utf8');
  assert.deepEqual([...new Set([...src.matchAll(/env\.([A-Z][A-Z0-9_]+)/g)].map(m => m[1]))].sort(), ['FITFLEX_ENV', 'FITFLEX_USE_CI_DB', 'NODE_ENV']);
});

// ── AI-2A hardening (owner's AI-2B authorisation §2, §3) ─────────────────────

test('scheduled publication: a future-dated replacement waits, and the version in force stays in force until then', () => {
  const v1 = published({ id: 'v1', version: 1 });
  const v2 = version({ id: 'v2', version: 2, status: 'approved', reviewerId: reviewer.id, reviewedAt: NOW, effectiveAt: '2027-02-01T00:00:00Z' });
  const plan = planTransition(v2, 'publish', { actor: publisher, now: NOW, translations: [en()], current: v1 });
  assert.deepEqual([plan.ok, plan.patch.status, plan.event.toStatus], [true, 'scheduled', 'scheduled']);
  assert.equal(planTransition(version({ status: 'approved', reviewerId: reviewer.id, reviewedAt: NOW, effectiveAt: '2027-01-10T09:00:00Z' }), 'publish', { actor: publisher, now: NOW, translations: [en()] }).patch.status, 'published', 'a start that has arrived publishes at once');
  const scheduled = { ...v2, status: 'scheduled', publishedBy: publisher.id, publishedAt: NOW };
  const at = iso => versionInForce([v1, scheduled], new Date(iso));
  // Before the start: version 1, and nothing has been replaced.
  assert.deepEqual([at('2027-01-10T09:00:00Z').version.id, at('2027-01-10T09:00:00Z').replaced.length], ['v1', 0]);
  assert.equal(at('2027-01-31T23:59:59.999Z').version.id, 'v1');
  // From the start instant: version 2 only. Never both, never neither.
  assert.deepEqual([at('2027-02-01T00:00:00Z').version.id, at('2027-02-01T00:00:00Z').replaced.map(v => v.id)], ['v2', ['v1']]);
  for (const iso of ['2027-01-10T09:00:00Z', '2027-01-31T23:59:59.999Z', '2027-02-01T00:00:00Z', '2027-06-01T00:00:00Z']) {
    const now = new Date(iso);
    const inForce = versionInForce([v1, scheduled], now).version;
    const served = [v1, scheduled].filter(v => v.id === inForce.id && servableContent({ version: v, translations: [en()], locale: 'en', now }).servable);
    assert.equal(served.length, 1, `exactly one version answers at ${iso}`);
  }
  // A suspended version is replaced by a scheduled one in the same way; a scheduled one alone is nothing yet.
  assert.equal(versionInForce([{ ...v1, status: 'suspended' }, scheduled], new Date('2027-02-01T00:00:00Z')).version.id, 'v2');
  assert.equal(versionInForce([scheduled], NOW).version, null);
  assert.equal(versionInForce([], NOW).version, null);
  // Withdrawing or unscheduling is how a scheduled version is stopped.
  assert.equal(planTransition(scheduled, 'unschedule', { actor: publisher, now: NOW, reason: 'date moved' }).patch.status, 'approved');
  assert.equal(planTransition(scheduled, 'unschedule', { actor: publisher, now: NOW }).error, 'reason_required');
  assert.equal(planTransition(scheduled, 'withdraw', { actor: publisher, now: NOW, reason: 'wrong text' }).patch.status, 'withdrawn');
  assert.equal(planTransition(scheduled, 'activate', { actor: publisher, now: NOW }).error, 'system_only');
});

test('scheduled publication: a replacement that would leave days with no answer is refused unless that is acknowledged', () => {
  const v1 = published({ id: 'v1', version: 1, expiresAt: '2027-01-20T00:00:00Z' });
  const next = over => version({ id: 'v2', version: 2, status: 'approved', reviewerId: reviewer.id, reviewedAt: NOW, ...over });
  const go = (v, extra = {}) => planTransition(v, 'publish', { actor: publisher, now: NOW, translations: [en()], current: v1, ...extra });
  const gap = go(next({ effectiveAt: '2027-02-01T00:00:00Z' }));
  assert.deepEqual([gap.ok, gap.error, gap.currentExpiresAt, gap.effectiveAt], [false, 'schedule_leaves_gap', '2027-01-20T00:00:00.000Z', '2027-02-01T00:00:00.000Z']);
  assert.equal(go(next({ effectiveAt: '2027-02-01T00:00:00Z' }), { acknowledgeGap: true }).patch.status, 'scheduled');
  assert.equal(go(next({ effectiveAt: '2027-02-01T00:00:00Z' }), { acknowledgeGap: 'yes' }).error, 'schedule_leaves_gap', 'only an explicit true');
  // Starting exactly when the old one ends, or before, leaves no gap.
  assert.equal(go(next({ effectiveAt: '2027-01-20T00:00:00Z' })).patch.status, 'scheduled');
  assert.equal(go(next({ effectiveAt: '2027-01-15T00:00:00Z' })).patch.status, 'scheduled');
  // Expiry boundaries: a period runs from its start (included) to its end (excluded).
  const window = published({ effectiveAt: '2027-01-10T09:00:00Z', expiresAt: '2027-01-10T10:00:00Z' });
  const state = iso => displayState(window, new Date(iso));
  assert.deepEqual(['2027-01-10T08:59:59.999Z', '2027-01-10T09:00:00Z', '2027-01-10T09:59:59.999Z', '2027-01-10T10:00:00Z'].map(state), ['scheduled', 'published', 'published', 'expired']);
});

test('translation versioning: a newer English text makes an older Kiswahili translation out of date, whatever its approval says', () => {
  const oldEnglish = EN_TEXT;
  const newEnglish = { ...EN_TEXT, answer: 'Synthetic answer, changed: the price is different now.' };
  assert.notEqual(textHash(oldEnglish), textHash(newEnglish));
  assert.equal(textHash({ ...oldEnglish, title: `  ${oldEnglish.title} ` }), textHash(oldEnglish), 'surrounding spaces do not count as a change');
  const v2 = [en('approved', newEnglish), sw('approved', oldEnglish)];
  assert.equal(translationProblem(v2, 'en'), null);
  assert.equal(translationProblem(v2, 'sw'), N.TRANSLATION_OUTDATED);
  assert.deepEqual(servableContent({ version: published(), translations: v2, locale: 'sw', now: NOW }), { servable: false, reasons: [N.TRANSLATION_OUTDATED] });
  // Redone from the new English and approved again: fit.
  assert.equal(translationProblem([en('approved', newEnglish), sw('approved', newEnglish)], 'sw'), null);
  // A translation of English that is not itself approved is not shown either.
  assert.equal(translationProblem([en('draft'), sw('approved')], 'sw'), N.TRANSLATION_UNAPPROVED);
  assert.equal(translationProblem([sw('approved')], 'sw'), N.TRANSLATION_UNAPPROVED, 'no English at all');
  assert.equal(translationProblem([en()], 'sw'), N.TRANSLATION_MISSING);
  assert.equal(translationProblem([en(), sw('pending_native_review')], 'sw'), N.TRANSLATION_UNAPPROVED);
  // Nothing is generated: the refusal carries no words in any language.
  const out = servableContent({ version: published(), translations: v2, locale: 'sw', now: NOW });
  assert.ok(!('translation' in out) && !/Synthetic|SW PENDING/.test(JSON.stringify(out)));
});

test('approval: standard content needs two people; sensitive content needs a verified source and a third, independent publisher', () => {
  assert.deepEqual(SENSITIVE_CATEGORIES, ['KB-06', 'KB-15', 'KB-16', 'KB-19', 'KB-20'], 'payments and refunds, insurance, commissions and settlements, privacy, terms');
  assert.equal(approvalPolicyFor({ categoryKey: 'KB-05', sensitivity: 'public' }), 'standard');
  for (const categoryKey of SENSITIVE_CATEGORIES) assert.equal(approvalPolicyFor({ categoryKey, sensitivity: 'public' }), 'enhanced', categoryKey);
  for (const sensitivity of ['commercial', 'partner_confidential', 'internal']) assert.equal(approvalPolicyFor({ categoryKey: 'KB-05', sensitivity }), 'enhanced', sensitivity);
  const both = { id: 'syn_reviewer', permissions: [P.REVIEW, P.PUBLISH] };
  const authorWithAll = { id: author.id, permissions: Object.values(P) };
  const approved = over => version({ status: 'approved', reviewerId: reviewer.id, reviewedAt: NOW, sourceVerifiedAt: NOW, ...over });
  const publish = (v, actor) => planTransition(v, 'publish', { actor, now: NOW, translations: [en()] });
  // Standard: a reviewer who was explicitly given both permissions may publish what they approved.
  assert.equal(publish(approved(), both).ok, true);
  assert.equal(publish(approved(), reviewer).error, 'permission_denied', 'review alone does not publish');
  // ... and the author still cannot approve their own, with every permission there is.
  assert.equal(planTransition(version({ status: 'pending_review' }), 'approve', { actor: authorWithAll, now: NOW }).error, 'author_cannot_review_own_article');
  // Sensitive: the publisher wrote nothing and reviewed nothing.
  const sensitive = approved({ approvalPolicy: 'enhanced' });
  assert.equal(publish(sensitive, both).error, 'independent_publisher_required');
  assert.equal(publish(sensitive, authorWithAll).error, 'independent_publisher_required');
  assert.equal(publish(sensitive, publisher).ok, true);
  // Sensitive: not approved until someone has verified the source.
  const pending = version({ status: 'pending_review', approvalPolicy: 'enhanced', sourceVerifiedAt: null });
  assert.equal(planTransition(pending, 'approve', { actor: reviewer, now: NOW }).error, 'source_verification_required');
  assert.equal(planTransition({ ...pending, sourceVerifiedAt: NOW }, 'approve', { actor: reviewer, now: NOW }).ok, true);
  assert.equal(planTransition({ ...pending, approvalPolicy: 'standard' }, 'approve', { actor: reviewer, now: NOW }).ok, true);
  assert.deepEqual(validateArticleControls({ articleKey: 'syn-a', categoryKey: 'KB-16', audience: 'public', productKey: 'syn_live', sourceRef: 'synthetic', sensitivity: 'secret', capability: 'initiate_action' }), ['sensitivity', 'capability']);
});

test('business confirmation: built and switched on is not commercially ready; an unconfirmed product is not recommended, offered or transacted', () => {
  assert.deepEqual(NEEDS_CONFIRMATION, ['recommend', 'show', 'initiate_action']);
  const all = { session: member, actionsOn: true };
  const allowed = key => Object.fromEntries(PERMISSIONS.map(p => [p, ask(key, p, all).allowed]));
  assert.deepEqual(allowed('syn_live'), { explain: true, recommend: true, show: true, direct: true, retrieve_personal: true, initiate_action: true });
  assert.deepEqual(allowed('syn_unconfirmed'), { explain: true, recommend: false, show: false, direct: true, retrieve_personal: true, initiate_action: false });
  for (const p of NEEDS_CONFIRMATION) assert.deepEqual(ask('syn_unconfirmed', p, all).reasons, [R.BUSINESS_UNCONFIRMED], p);
  // Confirmed for one thing is confirmed for that thing only.
  assert.equal(ask('syn_part_confirmed', 'show').allowed, true);
  assert.deepEqual(ask('syn_part_confirmed', 'recommend').reasons, [R.BUSINESS_UNCONFIRMED]);
  // Declined: nothing at all.
  for (const p of PERMISSIONS) assert.deepEqual(ask('syn_declined', p, all).reasons, [R.BUSINESS_DECLINED], p);
  // Confirmation can only take away: it never beats a switch, a classification or an entitlement.
  assert.deepEqual(ask('syn_flagged', 'show', { runtime: { SYN_SWITCH: false } }).reasons, [R.RUNTIME_CONTROL_OFF]);
  const confirmedButOff = { ...REG, syn_disabled: { ...REG.syn_disabled, confirmation: { status: 'confirmed' } } };
  assert.deepEqual(ask('syn_disabled', 'explain', { register: confirmedButOff }).reasons, [R.PRODUCT_NOT_LIVE]);
  assert.deepEqual(ask('syn_gym_offer', 'show', { commercial: { available: false } }).reasons, [R.COMMERCIALLY_UNAVAILABLE]);
  // An unreadable confirmation is unconfirmed.
  for (const confirmation of [undefined, null, 'confirmed', { status: 'yes' }, { status: 'CONFIRMED' }, {}]) assert.equal(confirmationOf({ confirmation }).status, 'unconfirmed', JSON.stringify(confirmation));
  // The real register: nothing is declared commercially ready by Engineering. Only the support destination, which the owner approved.
  const real = registerSummary();
  assert.equal(real.length, 25);
  assert.deepEqual(real.filter(p => p.confirmation !== 'unconfirmed').map(p => [p.productKey, p.confirmation]), [['support', 'confirmed']]);
  assert.ok(real.find(p => p.productKey === 'support').evidence);
});

test('commercial and confidential content: commercial words wait for the business; a partner\'s terms and internal rules are never served', () => {
  const article = (productKey, sensitivity, capability = 'explain') => ({ servable: true, productKey, requiredFlags: [], sensitivity, capability });
  // General information about an unconfirmed product may be explained; its commercial terms may not.
  assert.equal(ask('syn_unconfirmed', 'explain', { knowledge: article('syn_unconfirmed', 'public') }).allowed, true);
  assert.deepEqual(ask('syn_unconfirmed', 'explain', { knowledge: article('syn_unconfirmed', 'commercial') }).reasons, [R.BUSINESS_UNCONFIRMED]);
  assert.equal(ask('syn_live', 'explain', { knowledge: article('syn_live', 'commercial') }).allowed, true);
  // Never, for anyone, however confirmed the product: one partner's terms and internal commercial rules.
  for (const sensitivity of ['partner_confidential', 'internal', 'made_up']) {
    for (const session of [null, member, { sub: 'syn_admin', userType: 'admin' }]) {
      assert.deepEqual(ask('syn_live', 'explain', { session, knowledge: article('syn_live', sensitivity) }).reasons, [R.CONFIDENTIAL_CONTENT], `${sensitivity} ${session?.userType}`);
    }
    assert.deepEqual(servableContent({ version: published({ sensitivity }), translations: [en()], locale: 'en', session: member, now: NOW }).reasons, [N.CONFIDENTIAL]);
  }
  // An article that recommends is held to the recommendation rule, even when only an explanation was asked for.
  assert.deepEqual(ask('syn_unconfirmed', 'explain', { knowledge: article('syn_unconfirmed', 'public', 'recommend') }).reasons, [R.PERMISSION_NOT_OFFERED]);
  assert.deepEqual(ask('syn_unconfirmed', 'recommend', { knowledge: article('syn_unconfirmed', 'public', 'recommend') }).reasons, [R.BUSINESS_UNCONFIRMED]);
  assert.equal(ask('syn_live', 'recommend', { knowledge: article('syn_live', 'public', 'recommend') }).allowed, true);
  assert.deepEqual(ask('syn_live', 'explain', { knowledge: article('syn_live', 'public', 'teleport') }).reasons, [R.CAPABILITY_UNKNOWN]);
});

test('retired products: only an approved "this has ended, use that instead"; never a recommendation or an action', () => {
  const all = { session: member, actionsOn: true };
  // Without the business's approval to say so: nothing.
  for (const p of PERMISSIONS) assert.deepEqual(ask('syn_retired', p, all).reasons, [R.PRODUCT_RETIRED], p);
  // With it: explain and direct, and nothing else, whatever the entry lists.
  assert.equal(ask('syn_retired_notice', 'explain').allowed, true);
  assert.equal(ask('syn_retired_notice', 'direct').allowed, true);
  for (const p of ['recommend', 'show', 'retrieve_personal', 'initiate_action']) assert.deepEqual(ask('syn_retired_notice', p, all).reasons, [R.PRODUCT_RETIRED], p);
  assert.deepEqual(registerSummary(REG).find(p => p.productKey === 'syn_retired_notice').discontinuation, { explain: true, alternatives: ['syn_live'] });
  assert.equal(productTruthFor({ register: REG, runtime: { SYN_SWITCH: true } }).syn_retired_notice, 'retired', 'AI-1 never offers a retired product');
});

test('payments: the aggregator being integrated is not money being collected; the sandbox never counts as live', () => {
  assert.deepEqual(PRODUCT_REGISTER.payments.controls, ['AZAMPAY_PAYMENTS', 'AZAMPAY_LIVE_COLLECTION']);
  const names = ['AZAMPAY_PAYMENTS', 'AZAMPAY_ENV', 'AZAMPAY_APP_NAME', 'AZAMPAY_CLIENT_ID', 'AZAMPAY_CLIENT_SECRET', 'AZAMPAY_AUTH_URL', 'AZAMPAY_CHECKOUT_URL', 'AZAMPAY_CALLBACK_USER', 'AZAMPAY_CALLBACK_PASSWORD'];
  const saved = Object.fromEntries(names.map(n => [n, process.env[n]]));
  const set = values => { for (const n of names) delete process.env[n]; Object.assign(process.env, values); };
  const pay = () => evaluateAvailability({ productKey: 'payments', permission: 'explain', environment: 'test', runtime: readRuntimeControls() });
  // Nobody has told the assistant: no.
  assert.equal(readRuntimeControls().AZAMPAY_LIVE_COLLECTION, false);
  // The fact comes from the payment integration's own settings reader, handed in the way start-up code will hand it in.
  wireRuntimeProbes({ liveCollection: () => azampaySettings()?.environment === 'live' });
  const synthetic = { AZAMPAY_APP_NAME: 'syn-app', AZAMPAY_CLIENT_ID: 'syn-client', AZAMPAY_CLIENT_SECRET: 'syn-not-a-secret' };
  try {
    set({});
    assert.deepEqual(pay().reasons, [R.RUNTIME_CONTROL_OFF]);
    // The switch on and the sandbox answering: still not a live payment service.
    set({ AZAMPAY_PAYMENTS: 'true', ...synthetic });
    assert.deepEqual([readRuntimeControls().AZAMPAY_PAYMENTS, readRuntimeControls().AZAMPAY_LIVE_COLLECTION], [true, false]);
    assert.deepEqual(pay().reasons, [R.RUNTIME_CONTROL_OFF]);
    set({ AZAMPAY_PAYMENTS: 'true', AZAMPAY_ENV: 'sandbox', ...synthetic });
    assert.equal(pay().allowed, false);
    // "live" without the live hosts is the existing closed, misconfigured state: also no.
    set({ AZAMPAY_PAYMENTS: 'true', AZAMPAY_ENV: 'live', ...synthetic });
    assert.equal(readRuntimeControls().AZAMPAY_LIVE_COLLECTION, false);
    // Only complete live settings count (synthetic values; nothing is contacted).
    set({ AZAMPAY_PAYMENTS: 'true', AZAMPAY_ENV: 'live', ...synthetic, AZAMPAY_AUTH_URL: 'https://auth.synthetic.invalid', AZAMPAY_CHECKOUT_URL: 'https://checkout.synthetic.invalid', AZAMPAY_CALLBACK_USER: 'syn-user', AZAMPAY_CALLBACK_PASSWORD: 'syn-not-a-password' });
    assert.equal(readRuntimeControls().AZAMPAY_LIVE_COLLECTION, true);
    assert.equal(pay().allowed, true, 'a general explanation; offers and transactions still wait for business confirmation');
    assert.deepEqual(evaluateAvailability({ productKey: 'payments', permission: 'explain', environment: 'test', runtime: readRuntimeControls(), knowledge: { servable: true, productKey: 'payments', sensitivity: 'commercial', capability: 'explain' } }).reasons, [R.BUSINESS_UNCONFIRMED], 'payment channels and timelines are commercial content');
    // A probe that throws or answers anything but true is "no".
    wireRuntimeProbes({ liveCollection: () => { throw new Error('synthetic'); } });
    assert.equal(readRuntimeControls().AZAMPAY_LIVE_COLLECTION, false);
    wireRuntimeProbes({ liveCollection: () => 'yes' });
    assert.equal(readRuntimeControls().AZAMPAY_LIVE_COLLECTION, false);
  } finally {
    wireRuntimeProbes({ liveCollection: () => false });
    for (const n of names) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; }
  }
});

// ── Dormancy ─────────────────────────────────────────────────────────────────

test('dormant: no route, job or start-up code reaches the AI-2A modules; they call no network and write no existing table', () => {
  const mine = ['src/assistant/product-availability.mjs', 'src/assistant/runtime-controls.mjs', 'src/assistant/knowledge/knowledge-rules.mjs', 'src/assistant/knowledge/knowledge-store.mjs'];
  const users = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) walk(rel);
      else if (rel.endsWith('.mjs') && !rel.startsWith(path.join('src', 'assistant')) && /assistant\/(knowledge|product-availability|runtime-controls)/.test(fs.readFileSync(path.join(root, rel), 'utf8'))) users.push(rel);
    }
  };
  walk('src'); walk('functions');
  // AI-2B adds the staff knowledge API (default off) and its start-up wiring; nothing else reaches these modules.
  assert.deepEqual(users.sort(), ['functions/assistant-knowledge-admin.mjs', 'functions/assistant-knowledge-tester.mjs', 'src/bootstrap/services.mjs']);
  assert.ok(!fs.existsSync(path.join(root, 'functions', 'assistant.mjs')), 'no customer endpoint file');
  assert.deepEqual(fs.readdirSync(path.join(root, 'functions')).filter(f => /assistant|flexi|knowledge/i.test(f)), ['assistant-knowledge-admin.mjs', 'assistant-knowledge-tester.mjs']);
  for (const f of mine) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.doesNotMatch(src, /\bfetch\(|https?:\/\/|node:(http|https|net|child_process)|process\.env\.[A-Z_]*(KEY|SECRET|TOKEN)/, f);
    for (const m of src.matchAll(/(?:db|trx)\(\s*['"](\w+)['"]\s*\)/g)) assert.match(m[1], /^AssistantArticle(Version|Translation|Event)?$/, `${f} touches ${m[1]}`);
    // Tables named through a constant: every such constant is one of the four knowledge tables.
    for (const m of src.matchAll(/const ([A-Z]) = '(\w+)';/g)) assert.match(m[2], /^AssistantArticle(Version|Translation)?$/, `${f} names ${m[2]}`);
    for (const m of src.matchAll(/(?:db|trx)\(\s*([A-Za-z_]\w*)\s*\)/g)) assert.match(m[1], /^[VTA]$/, `${f} reads a table through ${m[1]}`);
  }
  // The policy and the rules are pure: no database, no clock of their own, no environment.
  for (const f of [mine[0], mine[2]]) assert.doesNotMatch(fs.readFileSync(path.join(root, f), 'utf8'), /process\.env|Date\.now\(|new Date\(\)|knex|from '\.\.\/\.\.\/infra|from '\.\.\/infra/, f);
});
