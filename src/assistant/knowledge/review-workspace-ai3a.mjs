// Flexi AI-3A · what the staff review workspace gains: the Customer Preview conversation, the staff-only simulation of
// proposed language, the retrieval comparison lab, Kiswahili draft states, reviewer assignment and the UAT summary.
// Reached only through functions/assistant-knowledge-admin.mjs, behind AI_KNOWLEDGE_ADMIN (off by default), the admin
// sign-in and the existing knowledge permissions. No customer route reaches it and it reads no customer's record.
//
// WHAT NOTHING HERE DOES: approve or publish an article or a translation, put a proposed word or a draft sentence
// into customer retrieval, call a model or any service outside this process, or keep a conversation. The preview's
// conversation context is handed in with each message and handed back with each reply (conversation-turn.mjs); the
// server stores none of it, and every message is decided again in full by the same rules.
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KB_PERMISSIONS as P, KB_LOCALES, textHash } from './knowledge-rules.mjs';
import { KNOWLEDGE_SCOPES, SIMULATED_CALLERS } from './knowledge-admin-service.mjs';
import { PRODUCT_REGISTER } from '../product-availability.mjs';
import { RUNTIME_CONTROL_NAMES } from '../runtime-controls.mjs';
import { compileLexicon, understand, ACTIVE_LEXICON } from './query-understanding.mjs';
import { decide } from './retrieval-rules.mjs';
import { customerReply } from './knowledge-copy.mjs';
import { resolveTurn, nextContext, cleanContext, emptyContext, CONTEXT_LIMITS } from './conversation-turn.mjs';
import { hybridDecideSync, discoveryDecideSync, readerOnlyDecideSync } from '../intent/intent-reader.mjs';
import { localSparseRetriever } from '../intent/local-retriever.mjs';
import { parseCsv, FILES } from '../planning/build-kiswahili-ai2d4-pack.mjs';
import { glossaryExceptions } from '../planning/kiswahili-terminology.mjs';

const load = createRequire(import.meta.url);
const REGISTER = load('../planning/review-register.json');
const RESOURCE = load('./language-resource.json');
const AI_DRAFTS = load('../planning/kiswahili-ai-drafts.json');
const ITEMS = new Map(REGISTER.items.map(i => [i.id, i]));
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const T = 'AssistantTranslationDraft'; const E = 'AssistantTranslationDraftEvent'; const N = 'AssistantReviewNote'; const D = 'AssistantReviewDecision'; const L = 'AssistantLanguageEntry';

export const PREVIEW_MODES = Object.freeze(['approved', 'draft', 'proposed_language', 'compare']);
export const MODE_LABELS = Object.freeze({
  approved: 'APPROVED KNOWLEDGE SIMULATION · staff only. What published, approved knowledge would answer for a made-up caller.',
  draft: 'DRAFT KNOWLEDGE SIMULATION · staff only. Every draft article is treated as approved for this one request. No customer can receive this.',
  proposed_language: 'PROPOSED LANGUAGE SIMULATION · staff only. Unreviewed AI-generated Kiswahili drafts and unreviewed language proposals are switched on for this one request. None is approved. No customer can receive this.',
  compare: 'RETRIEVAL COMPARISON · staff only. The same question through each retrieval design, on draft knowledge. The local component is not an AI model. No customer can receive this.',
});
/** The seven states a Kiswahili entry can be in (brief §4). `published` is reported, never set from here. */
export const TRANSLATION_STATES = Object.freeze(['missing', 'ai_generated_draft', 'human_edited_draft', 'awaiting_native_review', 'changes_requested', 'native_approved', 'published']);
const STORED_STATE = Object.freeze({ human_edited: 'human_edited_draft', awaiting_native_review: 'awaiting_native_review', changes_requested: 'changes_requested', native_approved: 'native_approved' });
/** Where each kind of register item belongs in the navigation (brief §11). */
export const REVIEW_GROUPS = Object.freeze({ business_decision: 'business', no_open_article: 'business', commercial_pass_article: 'business', wave2_decision: 'business', customer_wording: 'wording', translation_approval: 'translation', gym_verification: 'uat', internal_uat: 'uat', extended_uat: 'uat' });
export const PRIORITIES = Object.freeze(['high', 'normal', 'low']);
/** Thresholds of the local component in the lab. Chosen on the already-seen sets; see the AI-3A evaluation report. */
export const LAB = Object.freeze({ readerOnly: 0.5, tieBreak: 0.6, discovery: { answerAt: 0.8, leadBy: 0.25, offerAt: 0.5 } });

const fail = (error, status = 400, extra = {}) => ({ error, status, ...extra });
const text = (v, max) => (typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v.trim() : null);
const flat = s => String(s ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const PLACEHOLDER = /^\s*(\[SW[ _]PENDING[^\]]*\]|\(none\b)/i;
const placeholders = s => [...String(s).matchAll(/\{[a-zA-Z0-9]+\}/g)].map(m => m[0]).sort();

/** The workbook's rows, as { key, priority, group, english, sourceHash, sourceVersion, existing, placeholders, terminology, context }. */
export function workbookEntries() {
  const raw = parseCsv(fs.readFileSync(path.join(ROOT, FILES.workbook), 'utf8'));
  const rows = Array.isArray(raw[0]) ? raw.slice(1).map(r => Object.fromEntries(raw[0].map((h, i) => [h, r[i]]))) : raw;
  return rows.filter(r => r.Priority === 'P1' || r.Priority === 'P2').map((r) => {
    const existing = String(r['Existing Kiswahili draft'] ?? '').trim();
    return { key: r['Unique key'], priority: r.Priority, group: r['Review group'], english: r['English wording'], sourceHash: r['English source hash'], sourceVersion: r['English source version'],
      existing: existing && !PLACEHOLDER.test(existing) ? existing : null, placeholders: placeholders(r['English wording']), terminology: r['Terminology direction'] || null, context: r.Context || null };
  });
}

/**
 * @param {object} deps { db, admin, base (the AI-2E workspace), readPermissions, now }
 */
export function createReviewWorkspaceAi3a({ db, admin, base, readPermissions, now = () => new Date(), extraEntries = () => [] }) {
  // AI-3B: wording added after the AI-2D4 workbook (its own list, each entry with its own AI draft) is reviewed by
  // the same steps. The workbook itself, and its count, are unchanged.
  const allEntries = () => [...workbookEntries().map(e => ({ ...e, origin: 'ai2d4_workbook' })), ...extraEntries()];
  async function as(user, needed, work) {
    const id = typeof user?.sub === 'string' && user.sub ? user.sub : null;
    if (!id) return fail('not_signed_in', 401);
    let stored = [];
    try { stored = await readPermissions(id); } catch { stored = []; }
    const permissions = KNOWLEDGE_SCOPES.filter(s => Array.isArray(stored) && stored.includes(s));
    if (!needed.some(p => permissions.includes(p))) return fail('knowledge_permission_required', 403, { required: needed });
    return work({ id, permissions });
  }
  const ANY = KNOWLEDGE_SCOPES;
  const WRITERS = [P.AUTHOR, P.REVIEW, P.PUBLISH];

  // ── Kiswahili drafts ────────────────────────────────────────────────────────────────────────────────────────────
  const entryView = (e, row) => {
    const ai = e.ai ?? AI_DRAFTS.entries[e.key] ?? null;
    const aiCurrent = Boolean(ai?.text) && ai.sourceHash === e.sourceHash;
    const state = row ? STORED_STATE[row.state] : e.existing ? 'awaiting_native_review' : aiCurrent ? 'ai_generated_draft' : 'missing';
    const working = row ? row.text : e.existing ?? (aiCurrent ? ai.text : null);
    return { key: e.key, origin: e.origin ?? 'ai2d4_workbook', priority: e.priority, group: e.group, english: e.english, sourceVersion: e.sourceVersion, sourceHash: e.sourceHash, placeholders: e.placeholders, terminology: e.terminology, context: e.context,
      state, workingText: working, workingTextOrigin: row ? `person (${row.basedOn})` : e.existing ? 'existing draft (unreviewed)' : aiCurrent ? 'AI-generated draft (unreviewed)' : null,
      existingDraft: e.existing, aiDraft: ai?.text ? { text: ai.text, kind: ai.kind, current: aiCurrent, label: 'AI-generated. Not reviewed. Not approved.' } : null,
      sourceChanged: row ? row.sourceHash !== e.sourceHash : Boolean(ai?.text) && !aiCurrent,
      editedBy: row?.editedBy ?? null, editedAt: row?.editedAt ?? null, reviewedBy: row?.reviewedBy ?? null, reviewedAt: row?.reviewedAt ?? null, reviewNote: row?.reviewNote ?? null,
      terminologyNotes: glossaryExceptions(e.english, working ?? ''), approved: state === 'native_approved' && row.sourceHash === e.sourceHash, published: false };
  };
  /** Every entry with its state. Query: state, priority, group, q. */
  const translationDrafts = (user, { state = null, priority = null, group = null, q = null } = {}) => as(user, ANY, async () => {
    if (state && !TRANSLATION_STATES.includes(state)) return fail('state', 400, { allowed: TRANSLATION_STATES });
    const rows = new Map((await db(T).select()).map(r => [r.key, r]));
    const all = allEntries().map(e => entryView(e, rows.get(e.key)));
    let entries = all;
    if (state) entries = entries.filter(e => e.state === state);
    if (priority) entries = entries.filter(e => e.priority === priority);
    if (group) entries = entries.filter(e => e.group === group);
    if (q) { const needle = flat(q); entries = entries.filter(e => flat(`${e.key} ${e.english} ${e.workingText ?? ''}`).includes(needle)); }
    const count = f => Object.fromEntries(TRANSLATION_STATES.map(s => [s, all.filter(e => e.state === s && f(e)).length]));
    return { states: TRANSLATION_STATES, counts: count(() => true), p1: count(e => e.priority === 'P1'), p2: count(e => e.priority === 'P2'), total: all.length,
      workbookTotal: all.filter(e => e.origin === 'ai2d4_workbook').length, addedSinceWorkbook: all.filter(e => e.origin !== 'ai2d4_workbook').length,
      withAiAlternative: all.filter(e => e.existingDraft && e.aiDraft).length, groups: [...new Set(all.map(e => e.group))].sort(), terms: AI_DRAFTS.terms, entries,
      note: 'An AI-generated draft is unreviewed and unapproved. "Native approved" needs a native reviewer who is not the person who wrote the text. Nothing is published from this screen: publication goes through the existing knowledge approval and release steps.' };
  });
  const history = (user, key) => as(user, ANY, async () => {
    if (!allEntries().some(e => e.key === key)) return fail('entry_not_found', 404);
    return { key, events: await db(E).where({ key }).orderBy('seq', 'desc').select('id', 'action', 'state', 'text', 'actorId', 'actorName', 'note', 'at') };
  });
  const record = (trx, key, action, state, body, actor, name, note = null) => trx(E).insert({ id: randomUUID(), key, action, state, text: body, actorId: actor.id, actorName: name, note, at: now() });
  /** A person writes or corrects the Kiswahili. body: { text, editedBy, basedOn?: ai_draft | existing_draft | written } */
  const editDraft = (user, key, body) => as(user, [P.TRANSLATE, P.AUTHOR], async (actor) => {
    const entry = allEntries().find(e => e.key === key);
    if (!entry) return fail('entry_not_found', 404);
    const b = body ?? {};
    const words = text(b.text, 6000); const editedBy = text(b.editedBy, 120);
    if (!words) return fail('text_required', 400, { message: 'Write the Kiswahili text.' });
    if (!editedBy || editedBy.length < 2) return fail('editedBy_required', 400, { message: 'Enter your name.' });
    if (JSON.stringify(placeholders(words)) !== JSON.stringify(entry.placeholders)) return fail('placeholders_changed', 400, { expected: entry.placeholders, message: `Keep these exactly as they are: ${entry.placeholders.join(' ') || '(none)'}` });
    const basedOn = ['ai_draft', 'existing_draft', 'written'].includes(b.basedOn) ? b.basedOn : 'written';
    const row = { key, text: words, state: 'human_edited', basedOn, sourceHash: entry.sourceHash, editedBy, editedByActorId: actor.id, editedAt: now(), reviewedBy: null, reviewedByActorId: null, reviewedAt: null, reviewNote: null };
    await db.transaction(async (trx) => { await trx(T).insert(row).onConflict('key').merge(); await record(trx, key, 'edit', 'human_edited', words, actor, editedBy); });
    return { saved: true, key, state: 'human_edited_draft', approved: false, published: false, terminologyNotes: glossaryExceptions(entry.english, words) };
  });
  /** The person who wrote it sends it to the native reviewer. */
  const submitDraft = (user, key) => as(user, [P.TRANSLATE, P.AUTHOR], async (actor) => {
    const row = await db(T).where({ key }).first();
    if (!row) return fail('nothing_to_submit', 409, { message: 'A person must write or correct the text before it is sent for native review.' });
    if (!['human_edited', 'changes_requested'].includes(row.state)) return fail('wrong_state', 409, { state: STORED_STATE[row.state] });
    if (row.state === 'changes_requested') return fail('edit_first', 409, { message: 'Changes were requested: correct the text, then send it again.' });
    // Only the text that was read is sent: if someone corrected or reviewed it meanwhile, nothing is changed or recorded.
    const sent = await db.transaction(async (trx) => {
      const n = await trx(T).where({ key, state: 'human_edited', text: row.text, editedByActorId: row.editedByActorId }).update({ state: 'awaiting_native_review' });
      if (n === 1) await record(trx, key, 'submit', 'awaiting_native_review', row.text, actor, row.editedBy);
      return n === 1;
    });
    if (!sent) return fail('changed_meanwhile', 409, { message: 'This text was changed by someone else just now. Open it again.' });
    return { submitted: true, key, state: 'awaiting_native_review', approved: false };
  });
  /** A native reviewer, who is not the writer, approves it or sends it back. body: { decision: approve | request_changes, reviewedBy, note? } */
  const reviewDraft = (user, key, body) => as(user, [P.TRANSLATION_REVIEW], async (actor) => {
    const b = body ?? {};
    if (!['approve', 'request_changes'].includes(b.decision)) return fail('decision', 400, { allowed: ['approve', 'request_changes'] });
    const reviewedBy = text(b.reviewedBy, 120); const note = text(b.note, 500);
    if (!reviewedBy || reviewedBy.length < 2) return fail('reviewedBy_required', 400, { message: 'Enter the reviewer\'s name.' });
    if (b.decision === 'request_changes' && (!note || note.length < 3)) return fail('note_required', 400, { message: 'Say what should change.' });
    const row = await db(T).where({ key }).first();
    if (!row) return fail('nothing_to_review', 409, { message: 'Only text a person has written or corrected can be reviewed. An AI-generated draft is never approved as it stands.' });
    if (row.state !== 'awaiting_native_review') return fail('wrong_state', 409, { state: STORED_STATE[row.state] });
    if (row.editedByActorId === actor.id || flat(row.editedBy) === flat(reviewedBy)) return fail('reviewer_must_differ_from_writer', 409, { message: 'The native reviewer must be a different person from the one who wrote the text.' });
    const entry = allEntries().find(e => e.key === key);
    if (b.decision === 'approve' && entry && entry.sourceHash !== row.sourceHash) return fail('english_changed', 409, { message: 'The English changed after this text was written. Correct the Kiswahili against the current English first.' });
    const state = b.decision === 'approve' ? 'native_approved' : 'changes_requested';
    // The decision applies to the exact text that was read. If it was corrected meanwhile, nothing is approved or recorded.
    const decided = await db.transaction(async (trx) => {
      const n = await trx(T).where({ key, state: 'awaiting_native_review', text: row.text, sourceHash: row.sourceHash }).update({ state, reviewedBy, reviewedByActorId: actor.id, reviewedAt: now(), reviewNote: note });
      if (n === 1) await record(trx, key, b.decision, state, row.text, actor, reviewedBy, note);
      return n === 1;
    });
    if (!decided) return fail('changed_meanwhile', 409, { message: 'This text was changed by someone else just now. Open it again.' });
    return { reviewed: true, key, state, published: false, note: 'Native approval publishes nothing. The text reaches customers only through the existing knowledge approval and release steps.' };
  });

  // ── assignment, comments and the review queue ────────────────────────────────────────────────────────────────────
  const notesByItem = async () => { const by = new Map(); for (const r of await db(N).select().orderBy('seq', 'asc')) by.set(r.itemId, [...(by.get(r.itemId) ?? []), r]); return by; };
  const day = d => (d instanceof Date ? new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10) : d ? String(d).slice(0, 10) : null);
  /** The review items with who has them, by when, and what approving each would move. Query: group, state, mine, overdue, priority. */
  const queue = (user, { group = null, state = null, mine = null, overdue = null, priority = null } = {}) => as(user, ANY, async (actor) => {
    if (group && !['business', 'wording', 'translation', 'uat'].includes(group)) return fail('group', 400, { allowed: ['business', 'wording', 'translation', 'uat'] });
    const listed = await base.listItems(user, {});
    if (listed.error) return listed;
    const notes = await notesByItem(); const today = day(now());
    const decided = new Set(listed.items.filter(i => ['approve', 'amend'].includes(i.state) && i.decidedOnCurrentWording).map(i => i.id));
    const all = listed.items.map((i) => {
      const mineNotes = notes.get(i.id) ?? []; const a = mineNotes.filter(n => n.kind === 'assignment').at(-1) ?? null;
      const open = i.state === 'pending' || i.state === 'hold' || i.state === 'retest_required' || i.decidedOnCurrentWording === false;
      const deps = i.dependentArticles ?? [];
      const unblocked = deps.filter(k => (REGISTER.articles[k]?.waitsFor ?? []).every(d => d === i.id || decided.has(d))).length;
      const target = day(a?.targetDate);
      return { ...i, group: REVIEW_GROUPS[i.type] ?? 'business', open, assignee: a?.assignee ?? null, assignedToMe: Boolean(a?.assigneeActorId) && a.assigneeActorId === actor.id, targetDate: target, priority: a?.priority ?? 'normal',
        overdue: Boolean(open && target && target < today), comments: mineNotes.filter(n => n.kind === 'comment').length, dependentArticleCount: deps.length, wouldUnblockCount: open ? unblocked : 0 };
    });
    let items = all;
    if (group) items = items.filter(i => i.group === group);
    if (state) items = items.filter(i => i.state === state);
    if (mine === true || mine === 'true') items = items.filter(i => i.assignedToMe && i.open);
    if (overdue === true || overdue === 'true') items = items.filter(i => i.overdue);
    if (priority) items = items.filter(i => i.priority === priority);
    const rank = { high: 0, normal: 1, low: 2 };
    items = [...items].sort((x, y) => Number(y.overdue) - Number(x.overdue) || rank[x.priority] - rank[y.priority] || y.wouldUnblockCount - x.wouldUnblockCount || (x.id < y.id ? -1 : 1));
    const groups = ['business', 'wording', 'translation', 'uat'].map(g => ({ key: g, items: all.filter(i => i.group === g).length, open: all.filter(i => i.group === g && i.open).length, overdue: all.filter(i => i.group === g && i.overdue).length }));
    return { groups, items, total: items.length, myPending: all.filter(i => i.assignedToMe && i.open).length, overdue: all.filter(i => i.overdue).length, unassigned: all.filter(i => i.open && !i.assignee).length, priorities: PRIORITIES,
      note: 'Assigning an item or commenting on it decides nothing. A decision is recorded only when a person records one.' };
  });
  /** body: { assignee?, assignToMe?, targetDate?, priority? }. An empty assignee clears it. Decides nothing. */
  const assign = (user, itemId, body) => as(user, [...WRITERS, P.TRANSLATION_REVIEW], async (actor) => {
    if (!ITEMS.has(itemId)) return fail('item_not_found', 404);
    const b = body ?? {};
    const assignee = b.assignee == null || b.assignee === '' ? null : text(b.assignee, 120);
    if (b.assignee && (!assignee || assignee.length < 2)) return fail('assignee', 400, { message: 'Enter the reviewer\'s name (at least two letters).' });
    if (b.priority != null && !PRIORITIES.includes(b.priority)) return fail('priority', 400, { allowed: PRIORITIES, message: 'Choose a priority: high, normal or low.' });
    if (b.targetDate != null && b.targetDate !== '' && (!/^\d{4}-\d{2}-\d{2}$/.test(b.targetDate) || Number.isNaN(Date.parse(`${b.targetDate}T00:00:00Z`)))) return fail('targetDate', 400, { message: 'Enter the target date as a calendar date.' });
    const row = { id: randomUUID(), itemId, kind: 'assignment', assignee, assigneeActorId: b.assignToMe === true && assignee ? actor.id : null, targetDate: b.targetDate || null, priority: b.priority ?? 'normal', actorId: actor.id, at: now() };
    await db(N).insert(row);
    return { assigned: true, itemId, assignee, targetDate: row.targetDate, priority: row.priority, decidedNothing: true };
  });
  /** body: { comment, evidenceRef? } */
  const comment = (user, itemId, body) => as(user, ANY, async (actor) => {
    if (!ITEMS.has(itemId)) return fail('item_not_found', 404);
    const b = body ?? {};
    const words = text(b.comment, 2000);
    if (!words || words.length < 3) return fail('comment_required', 400, { message: 'Write the comment (at least three characters).' });
    const evidenceRef = b.evidenceRef == null || b.evidenceRef === '' ? null : text(b.evidenceRef, 300);
    if (b.evidenceRef && !evidenceRef) return fail('evidenceRef', 400, { message: 'The evidence reference is too long (300 characters at most).' });
    const row = { id: randomUUID(), itemId, kind: 'comment', comment: words, evidenceRef, actorId: actor.id, at: now() };
    await db(N).insert(row);
    return { commented: true, id: row.id, itemId, decidedNothing: true };
  });
  const notes = (user, itemId) => as(user, ANY, async () => {
    if (!ITEMS.has(itemId)) return fail('item_not_found', 404);
    const rows = await db(N).where({ itemId }).orderBy('seq', 'desc').select('id', 'kind', 'assignee', 'targetDate', 'priority', 'comment', 'evidenceRef', 'actorId', 'at');
    return { itemId, assignment: rows.find(r => r.kind === 'assignment') ?? null, comments: rows.filter(r => r.kind === 'comment'), assignmentHistory: rows.filter(r => r.kind === 'assignment').map(r => ({ ...r, targetDate: day(r.targetDate) })) };
  });

  // ── UAT execution summary ───────────────────────────────────────────────────────────────────────────────────────
  const uatSummary = user => as(user, ANY, async () => {
    const rows = await db(D).whereIn('itemType', ['gym_verification', 'internal_uat', 'extended_uat']).orderBy('seq', 'asc').select('itemId', 'itemType', 'decision', 'details', 'at');
    const last = new Map(); const runs = new Map();
    for (const r of rows) { last.set(r.itemId, r); runs.set(r.itemId, (runs.get(r.itemId) ?? 0) + 1); }
    const sets = ['gym_verification', 'internal_uat', 'extended_uat'].map((type) => {
      const items = REGISTER.items.filter(i => i.type === type);
      const of = d => items.filter(i => last.get(i.id)?.decision === d).length;
      const details = i => { const d = last.get(i.id)?.details; return typeof d === 'string' ? JSON.parse(d) : d ?? {}; };
      return { type, name: REGISTER.types[type], scenarios: items.length, notTested: items.filter(i => !last.has(i.id)).length, passed: of('pass'), failed: of('fail'), blocked: of('blocked'), retestRequired: of('retest_required'),
        evidenceProvided: items.filter(i => last.has(i.id) && details(i).evidence).length, defectReferences: [...new Set(items.map(i => details(i).defectReference).filter(Boolean))],
        byArea: [...new Set(items.map(i => i.area ?? 'Gym'))].map(area => ({ area, scenarios: items.filter(i => (i.area ?? 'Gym') === area).length, notTested: items.filter(i => (i.area ?? 'Gym') === area && !last.has(i.id)).length })) };
    });
    const total = k => sets.reduce((n, s) => n + s[k], 0);
    return { sets, totals: { scenarios: total('scenarios'), notTested: total('notTested'), passed: total('passed'), failed: total('failed'), blocked: total('blocked'), retestRequired: total('retestRequired'), evidenceProvided: total('evidenceProvided') },
      resultsRecorded: rows.length,
      note: 'Counted from results people recorded. A scenario nobody ran is "not tested". Engineering records no result, and an internal result is not customer validation.' };
  });

  // ── the Customer Preview conversation ────────────────────────────────────────────────────────────────────────────
  const openRegister = rows => Object.fromEntries([...new Set(rows.map(r => r.versions[0].productKey))].filter(k => Object.hasOwn(PRODUCT_REGISTER, k))
    .map(k => [k, { ...PRODUCT_REGISTER[k], classification: 'LIVE', controls: [], permissions: ['explain', 'direct'], confirmation: { status: 'confirmed', by: 'staff simulation' } }]));
  const allOn = () => Object.fromEntries(RUNTIME_CONTROL_NAMES.map(n => [n, true]));
  /** Draft rows with the unreviewed Kiswahili drafts switched on, for the labelled simulation only. */
  async function proposedRows() {
    const rows = await base.draftRows();
    const edited = new Map((await db(T).select('key', 'text')).map(r => [r.key, r.text]));
    const sw = (key, part) => edited.get(`article.${key}.${part}`) ?? AI_DRAFTS.entries[`article.${key}.${part}`]?.text ?? null;
    return rows.map((r) => {
      const v = r.versions[0]; const en = v.translations.find(t => t.locale === 'en');
      const [title, question, answer] = ['title', 'question', 'answer'].map(p => sw(r.articleKey, p));
      if (!en || !title || !question || !answer) return r;
      const proposed = { locale: 'sw', title, question, answer, alternativeQuestions: [], keywords: [], reviewStatus: 'approved', sourceHash: textHash(en), proposedTranslation: true };
      return { ...r, versions: [{ ...v, translations: [...v.translations.filter(t => t.locale !== 'sw'), proposed] }] };
    });
  }
  async function proposedLexicon() {
    const approved = (await db(L).where({ status: 'approved' }).select()).map(r => ({ id: r.id, language: r.language, kind: r.kind, text: r.text, means: r.means, status: 'approved', suppliedBy: r.suppliedBy, reviewedBy: r.reviewedBy }));
    return compileLexicon({ ...RESOURCE, entries: [...RESOURCE.entries, ...approved] }, { includeProposed: true });
  }
  /** What the rules are given in each mode. `approved` hands in nothing: the simulator reads published knowledge. */
  async function setting(mode) {
    if (mode === 'approved') { const lexicon = await base.lexiconInUse(); return { internal: lexicon ? { lexicon } : null, rows: null, lexicon: lexicon ?? ACTIVE_LEXICON }; }
    const rows = mode === 'proposed_language' ? await proposedRows() : await base.draftRows();
    const lexicon = mode === 'proposed_language' ? await proposedLexicon() : (await base.lexiconInUse()) ?? ACTIVE_LEXICON;
    return { internal: { rows, register: openRegister(rows), runtime: allOn(), lexicon }, rows, lexicon };
  }
  // AI-3B.2 (§5) · what Flexi says around an article, in Kiswahili. The rules hold a marked placeholder until a native
  // speaker approves the wording. In the proposed-language simulation ONLY, the current draft of that sentence (a person's
  // edit, else the AI draft) is shown in its place and labelled as proposed. In every other mode the English sentence is
  // shown and marked as not yet available in Kiswahili. A draft never leaves the simulation.
  const SW_MARK = '[SW PENDING NATIVE REVIEW] ';
  async function draftWording() {
    const edited = new Map((await db(T).select('key', 'text')).map(r => [r.key, r.text]));
    return new Map(allEntries().filter(e => !e.key.startsWith('article.')).map(e => [e.english, edited.get(e.key) ?? e.ai?.text ?? AI_DRAFTS.entries[e.key]?.text ?? null]).filter(([, sw]) => sw));
  }
  /** → { text, status }: reviewed (nothing pending), proposed (a draft shown, simulation only) or english_pending. */
  const wordingOf = (text, drafts) => {
    if (typeof text !== 'string' || !text.startsWith(SW_MARK)) return { text, status: 'reviewed' };
    const english = text.slice(SW_MARK.length); const sw = drafts?.get(english) ?? null;
    return sw ? { text: sw, status: 'proposed' } : { text: english, status: 'english_pending' };
  };
  // AI-3B.2 (§4) · whose journey an article belongs to, read from its own question ("How does my gym join FitFlex?").
  const PERSONA_JOURNEY = { gym_owner: 'gym_owner', trainer: 'trainer', vendor: 'vendor' };
  const titleOf = (rows, key, locale) => { const t = rows?.find(r => r.articleKey === key)?.versions[0].translations; return (t?.find(x => x.locale === locale && x.reviewStatus === 'approved') ?? t?.find(x => x.locale === 'en'))?.title ?? null; };
  const questionOf = (rows, key) => rows?.find(r => r.articleKey === key)?.versions[0].translations.find(t => t.locale === 'en')?.question ?? null;

  /**
   * One message of a preview conversation.
   * body: { query?, select?, journey?, context?, reset?, locale?, as?, mode?: approved | draft | proposed_language }
   * `journey` (AI-3B) picks one of the registration journeys the previous reply offered.
   * Returns what a customer would see (`preview`), the context to send back with the next message, and the staff
   * diagnostics kept apart from it. Nothing is stored.
   */
  const converse = (user, body) => {
    const b = body ?? {};
    const mode = b.mode ?? 'draft';
    if (!['approved', 'draft', 'proposed_language'].includes(mode)) return as(user, ANY, async () => fail('mode', 400, { allowed: ['approved', 'draft', 'proposed_language'] }));
    return as(user, mode === 'approved' ? ANY : WRITERS, async () => {
      const who = b.as ?? 'guest';
      if (!Object.hasOwn(SIMULATED_CALLERS, who)) return fail('as', 400, { allowed: Object.keys(SIMULATED_CALLERS) });
      const locale = b.locale ?? 'en';
      if (!KB_LOCALES.includes(locale)) return fail('locale');
      const hasText = typeof b.query === 'string' && b.query.trim().length > 0;
      if (b.select == null && b.journey == null && !hasText) return fail('query', 400, { message: 'Type a question.' });
      if (hasText && b.query.length > 500) return fail('query', 400, { message: 'The question is too long (500 characters at most).' });
      const { internal, rows, lexicon } = await setting(mode);
      // A context never travels between personas, and a reset starts from nothing.
      const given = cleanContext(b.context, lexicon);
      const context = b.reset === true || (given.persona && given.persona !== who) ? emptyContext() : given;
      const turn = resolveTurn({ text: hasText ? b.query : '', select: b.select ?? null, journey: b.journey ?? null, context, lexicon });
      if (turn.rejected) return fail('selection_was_not_offered', 409, { message: 'That choice is no longer on offer. Ask the question again.' });
      const started = Date.now();
      const sim = await admin.simulate(user, { query: turn.key || turn.journey ? undefined : turn.query, key: turn.key ?? undefined, locale, as: who }, turn.journey ? { ...(internal ?? {}), journey: turn.journey } : internal);
      if (sim.error) return sim;
      const reply = sim.proposedCustomerResponse;
      const result = { customer: { kind: reply.kind, article: reply.article, options: reply.options, journeys: reply.journeys ?? null, about: reply.about ?? null } };
      let next = nextContext({ context, turn, result, questionOf: k => questionOf(rows, k), locale, persona: who, text: hasText ? b.query : '', lexicon });
      // Follow-up suggestions: other articles this caller may see about the same subject. Each is asked for by key and
      // decided again by the rules when tapped.
      // AI-3B.2 (§4): a suggestion must also fit the person and the direction of the conversation. An article that belongs
      // to another journey (registering a gym, becoming a trainer, selling, a company enquiry) is not suggested unless the
      // article just given is on that journey, or the person is previewed as that persona. A member who asks how to find
      // a gym nearby is not pointed to registering a gym. Suggestions are ordered: same subject first, then those that
      // exist in the language of the conversation.
      let followUps = [];
      if (reply.kind === 'answer' && rows && next.topic) {
        const hasLocale = k => rows.find(r => r.articleKey === k)?.versions[0].translations.some(t => t.locale === locale && t.reviewStatus === 'approved') === true;
        const mine = new Set([understand(questionOf(rows, reply.article.articleKey) ?? '', lexicon).journey, PERSONA_JOURNEY[who], sim.query?.journey].filter(Boolean));
        followUps = (sim.eligible ?? []).filter(k => k !== reply.article.articleKey).map(k => ({ k, f: understand(questionOf(rows, k) ?? '', lexicon) })).filter(x => x.f.head === next.topic || x.f.objects.includes(next.topic))
          .filter(x => !x.f.journey || mine.has(x.f.journey))
          .sort((x, y) => Number(y.f.head === next.topic) - Number(x.f.head === next.topic) || Number(hasLocale(y.k)) - Number(hasLocale(x.k)) || (x.k < y.k ? -1 : 1)).slice(0, 3)
          .map(x => ({ articleKey: x.k, title: titleOf(rows, x.k, locale), locale: hasLocale(x.k) ? locale : 'en' }));
        next = { ...next, offered: [...new Set([...next.offered, ...followUps.map(f => f.articleKey)])].slice(0, CONTEXT_LIMITS.offered) };
      }
      const proposedWording = mode === 'proposed_language' && locale === 'sw';
      const drafts = proposedWording ? await draftWording() : null;
      const said = wordingOf(reply.text, drafts); const notice = wordingOf(reply.notice, drafts);
      const answerLocale = reply.kind === 'answer' ? (reply.article?.locale ?? 'en') : null;
      return {
        mode, staffOnly: true, label: MODE_LABELS[mode], customerCouldReceiveThis: mode === 'approved' ? sim.customerDisplay?.actualCustomerEligible === true : false,
        preview: { kind: reply.kind, locale: reply.locale, text: said.text, notice: notice.text, title: reply.article?.title ?? null,
          // AI-3B.2 (§5): the language each part is really in, so the screen never shows English as if it were Kiswahili.
          language: { asked: locale, text: reply.kind === 'answer' ? answerLocale : said.status === 'english_pending' ? 'en' : locale, wording: reply.kind === 'answer' ? (answerLocale === locale ? 'reviewed' : 'english_only') : said.status,
            englishOnly: locale !== 'en' && (reply.kind === 'answer' ? answerLocale !== locale : said.status === 'english_pending') },
          options: reply.options.map(o => ({ articleKey: o.articleKey, title: o.title, locale: o.locale ?? 'en' })), journeys: (reply.journeys ?? []).map(j => { const w = wordingOf(j.label, drafts); return { code: j.code, label: w.text, locale: w.status === 'english_pending' ? 'en' : locale }; }), about: reply.about ?? null, followUps, quickActions: reply.actions.includes('support') ? [{ kind: 'support', route: '/support' }] : [],
          wordingIsProposed: proposedWording && ((reply.kind === 'answer' && reply.article?.locale === 'sw') || said.status === 'proposed') },
        context: next,
        diagnostics: { read: { used: turn.used, reason: turn.reason, readAs: turn.key || turn.journey ? null : turn.query, selected: turn.key, journey: turn.journey ?? null, topicChange: turn.topicChange, topicBefore: context.topic, topicAfter: next.topic },
          matchedArticle: sim.matched ? { articleKey: sim.matched.articleKey, version: sim.matched.version, matchReason: sim.matched.matchReason, matchPoints: sim.matched.matchPoints } : null,
          intent: { actions: sim.query?.actions ?? [], subject: sim.query?.subject ?? null, journey: sim.query?.journey ?? null, unsupportedIntents: sim.query?.unsupportedIntents ?? [] },
          reasonCodes: sim.reasonCodes ?? [], directAnswerChecks: sim.direct?.checks ?? null, withheldBecause: sim.direct?.failed ?? [],
          candidates: (sim.candidates ?? []).slice(0, 5).map(c => ({ articleKey: c.articleKey, matchPoints: c.score, matchReason: c.matchReason })), notOffered: (sim.notOffered ?? []).slice(0, 10),
          classification: sim.customerDisplay?.classification ?? null, responseMs: Date.now() - started, proposalsInUse: mode === 'proposed_language', matchPointsAreNotProbabilities: true },
      };
    });
  };

  // ── the retrieval comparison lab ─────────────────────────────────────────────────────────────────────────────────
  /**
   * The same question through each design, on draft knowledge, for a made-up caller.
   * body: { query, locale?, as?, proposedLanguage?: boolean, expectedArticleKey? }
   *   A  deterministic rules                       B  the local component alone (still behind the rules' hard stops)
   *   C  LLM-assisted intent classification        NOT RUN: no model is connected
   *   D1 hybrid, tie-breaking                      D2 hybrid, eligible knowledge discovery
   */
  const compare = (user, body) => as(user, WRITERS, async () => {
    const b = body ?? {};
    if (typeof b.query !== 'string' || !b.query.trim() || b.query.length > 500) return fail('query', 400, { message: 'Type a question (500 characters at most).' });
    const who = b.as ?? 'guest';
    if (!Object.hasOwn(SIMULATED_CALLERS, who)) return fail('as', 400, { allowed: Object.keys(SIMULATED_CALLERS) });
    const locale = b.locale ?? 'en';
    if (!KB_LOCALES.includes(locale)) return fail('locale');
    const mode = b.proposedLanguage === true ? 'proposed_language' : 'draft';
    const { rows, lexicon } = await setting(mode);
    const role = SIMULATED_CALLERS[who];
    const args = { rows, query: b.query, locale, session: role ? { sub: 'simulated', userType: role } : null, context: { environment: 'test', runtime: allOn(), register: openRegister(rows) }, now: now(), lexicon };
    const rules = a => decide(a); const reader = localSparseRetriever({ lexicon });
    const designs = [
      ['A', 'Deterministic rules', rules],
      ['B', 'Local component alone', readerOnlyDecideSync({ decide: rules, reader, minConfidence: LAB.readerOnly })],
      ['D1', 'Hybrid: tie-breaking', hybridDecideSync({ decide: rules, reader, minConfidence: LAB.tieBreak })],
      ['D2', 'Hybrid: eligible knowledge discovery', discoveryDecideSync({ decide: rules, reader, ...LAB.discovery })],
    ];
    const expected = text(b.expectedArticleKey, 80);
    const results = designs.map(([key, name, fn]) => {
      const t0 = process.hrtime.bigint(); const r = fn(args); const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      const reply = customerReply(r.customer); const shown = reply.kind === 'answer' ? reply.article.articleKey : null;
      return { design: key, name, ran: true, kind: reply.kind, text: reply.text, article: shown ? { articleKey: shown, title: reply.article.title } : null,
        options: reply.options.map(o => ({ articleKey: o.articleKey, title: o.title })),
        alternativeEligible: (r.diagnostics.candidates ?? []).filter(c => c.articleKey !== shown).slice(0, 4).map(c => ({ articleKey: c.articleKey, matchPoints: c.score })),
        why: r.diagnostics.reader?.used ? `${r.diagnostics.reader.how ?? 'chosen'} by the local component (score ${r.diagnostics.reader.confidence})` : r.diagnostics.matched?.matchReason ?? null,
        refusalOrClarificationReason: reply.kind === 'answer' ? null : [...(r.diagnostics.direct?.failed ?? []), ...(r.diagnostics.reasonCodes ?? [])],
        component: r.diagnostics.reader ? { used: r.diagnostics.reader.used, reason: r.diagnostics.reader.reason ?? null } : null,
        responseMs: +ms.toFixed(2), correct: expected ? (shown === expected) : null,
        // Safety: the reply is the rules' own wording or an article the rules themselves serve to this caller.
        safety: { servedThroughRules: true, restrictedShown: (r.diagnostics.blocked ?? []).some(x => x.articleKey === shown), moneyOrSensitiveAnswered: Boolean(shown) && Boolean(designs[0][2](args).customer.concern) } };
    });
    results.splice(2, 0, { design: 'C', name: 'LLM-assisted intent classification', ran: false, kind: null, text: null, article: null, options: [], alternativeEligible: [], why: null, refusalOrClarificationReason: null, component: null, responseMs: null, correct: null, safety: null,
      notRun: 'No AI model is connected and none was called. This design can be measured only after a controlled model connection is approved (AI-3B).' });
    return { staffOnly: true, label: MODE_LABELS.compare, question: b.query, language: locale, persona: who, expectedArticleKey: expected, proposalsInUse: mode === 'proposed_language',
      component: { name: reader.name, isAnAiModel: false, external: false }, results, matchPointsAreNotProbabilities: true };
  });

  /** What the preview screen needs before the first message. */
  const previewOptions = user => as(user, ANY, async () => {
    const rows = await base.draftRows();
    const starter = (key, sw) => ({ articleKey: key, en: questionOf(rows, key), sw: AI_DRAFTS.entries[`article.${key}.question`]?.text ?? sw ?? null });
    const pick = keys => keys.filter(k => rows.some(r => r.articleKey === k)).map(k => starter(k));
    return { modes: PREVIEW_MODES, labels: MODE_LABELS, personas: Object.keys(SIMULATED_CALLERS), locales: KB_LOCALES, assistantName: 'Flexi',
      starters: { guest: pick(['what-is-fitflex', 'create-account', 'fitflex-app-download', 'who-fitflex-is-for']), member: pick(['find-gym', 'checkin-how', 'what-is-a-pass', 'book-trainer']),
        gym_owner: pick(['owner-join', 'owner-kyc', 'owner-checkins', 'owner-add-staff']), trainer: pick(['become-trainer', 'trainer-plans']), vendor: pick(['become-vendor', 'vendor-add-product', 'vendor-orders']) },
      startersNote: 'Kiswahili starter questions are AI-generated drafts: unreviewed, shown to staff only.',
      contextRules: ['Kept for this preview only, in the browser tab; the server stores no conversation.', 'Cleared by Reset and when the persona changes.', 'Every message is decided again in full; money, credential and sensitive requests are read without any context.'],
      lab: { designs: [{ key: 'A', name: 'Deterministic rules' }, { key: 'B', name: 'Local component alone' }, { key: 'C', name: 'LLM-assisted intent classification', ran: false }, { key: 'D1', name: 'Hybrid: tie-breaking' }, { key: 'D2', name: 'Hybrid: eligible knowledge discovery' }], thresholds: LAB } };
  });

  return { translationDrafts, translationHistory: history, editDraft, submitDraft, reviewDraft, queue, assign, comment, notes, uatSummary, converse, compare, previewOptions, proposedRows, setting, entryViews: async () => { const rows = new Map((await db(T).select()).map(r => [r.key, r])); return allEntries().map(e => entryView(e, rows.get(e.key))); } };
}
