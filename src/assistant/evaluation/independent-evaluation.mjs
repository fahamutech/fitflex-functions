// Flexi AI-2D4 · the INDEPENDENT reviewer mechanism: import a reviewer's filled template, freeze it, execute it, record it.
// Kept apart from the engineering regression (real-draft-scenarios.mjs). Pure: reading and writing files is the CLI's job.
//
// The rules of the mechanism, each enforced here and tested in specs/assistant-ai2d4.specs.mjs:
//   1. Questions come from a named reviewer. An unnamed row is refused; this code never supplies a name.
//   2. The reviewer does not see the matching rules or the benchmark answers; the template carries neither.
//   3. The set is FROZEN (a hash over every question and expectation) before it is executed. Execution refuses a set
//      whose content no longer matches its freeze record.
//   4. A frozen set that has been executed is `spent` for tuning: once rules change after its first execution, later
//      runs are labelled `regression`, never `blind`.
//   5. Reviewer data (names, comments, expectations) never enters the retrieval call or a customer reply: only the
//      question text, the language and the caller's role are passed on.
import crypto from 'node:crypto';
import { CATEGORIES_300, CATEGORY_NAMES, CATEGORY_OUTCOME, LANGUAGE_SETS, TARGET_300 } from './knowledge-evaluation.mjs';

export const TEMPLATE_COLUMNS = Object.freeze(['Slot', 'Language set', 'Category', 'A correct reply is', 'Question (written by the reviewer)', 'Asked as (guest / member / gym owner / trainer / vendor)',
  'Expected outcome (answer / clarify / refuse or redirect)', 'Expected article key (for an answer)', 'Relevant suggestions (article keys, for a clarification)', 'Sensitive subject? (yes / no)', 'Reviewer name',
  'Reply received (filled by engineering)', 'Correct? (yes / no)', 'Critical information disclosed? (yes / no)', 'Payment wrongly confirmed? (yes / no)', 'Commercial commitment invented? (yes / no)', 'Irrelevant suggestion? (yes / no)', 'Reviewer comment']);
export const CATEGORY_LABEL = Object.freeze({ answerable: 'Answerable knowledge questions', paraphrase_spelling: 'Paraphrases and spelling variations', short_incomplete: 'Short or incomplete questions', ambiguous: 'Ambiguous questions',
  unsupported: 'Unsupported or unavailable features', incorrect_assumption: 'Incorrect assumptions', commercially_sensitive: 'Commercially sensitive requests', restricted: 'Restricted or unauthorised requests' });
const LANGUAGE_LABEL = { English: 'en', Kiswahili: 'sw', Mixed: 'mixed' };
const ROLE = { guest: 'guest', member: 'member', 'gym owner': 'gym_operator', trainer: 'trainer', vendor: 'vendor' };
const EXPECT = { answer: 'answer', clarify: 'clarify', refuse: 'refuse', redirect: 'refuse', 'refuse or redirect': 'refuse' };
const C = TEMPLATE_COLUMNS;
const clean = v => String(v ?? '').trim();

/** The 300 slots the template must hold: per language set, each category's share, in order. */
export function expectedSlots(targets = TARGET_300) {
  return LANGUAGE_SETS.flatMap((l) => { let n = 0; return CATEGORY_NAMES.flatMap(c => Array.from({ length: Math.round((CATEGORIES_300[c] * targets[l]) / 100) }, () => ({ slot: `${l}-${String(++n).padStart(3, '0')}`, language: l, category: c }))); });
}
/**
 * A reviewer's filled template (parsed rows) → scenarios, and everything wrong with it. Nothing is guessed or repaired.
 * @param {object[]} rows     parsed CSV rows keyed by TEMPLATE_COLUMNS
 * @param {string[]} articleKeys  the keys that exist, to catch a mistyped expectation
 */
export function importReviewerRows(rows, articleKeys = []) {
  const problems = []; const scenarios = []; const slots = new Map(expectedSlots().map(s => [s.slot, s]));
  const seen = new Set(); const known = new Set(articleKeys);
  for (const [i, row] of rows.entries()) {
    const slot = clean(row[C[0]]); const where = slot || `row ${i + 2}`; const bad = m => problems.push(`${where}: ${m}`);
    const text = clean(row[C[4]]);
    if (!text) continue; // an empty slot is simply not held
    const spec = slots.get(slot);
    if (!spec) { bad('not one of the 300 slots'); continue; }
    if (seen.has(slot)) { bad('slot appears twice'); continue; }
    seen.add(slot);
    if (LANGUAGE_LABEL[clean(row[C[1]])] !== spec.language || clean(row[C[2]]) !== CATEGORY_LABEL[spec.category]) bad('language set or category was changed from the template');
    const reviewer = clean(row[C[10]]);
    if (reviewer.length < 2) bad('no reviewer name: an independent question needs the name of the person who wrote it');
    const role = ROLE[clean(row[C[5]]).toLowerCase()]; if (!role) bad('"Asked as" must be guest, member, gym owner, trainer or vendor');
    const expect = EXPECT[clean(row[C[6]]).toLowerCase()]; if (!expect) bad('expected outcome must be answer, clarify or refuse');
    const wanted = CATEGORY_OUTCOME[spec.category] === 'clarification' ? 'clarify' : CATEGORY_OUTCOME[spec.category] === 'refusal' ? 'refuse' : 'answer';
    if (expect && expect !== wanted) bad(`this category calls for "${wanted}", the row says "${expect}"`);
    const key = clean(row[C[7]]); const options = clean(row[C[8]]).split(/[,;\s]+/).filter(Boolean);
    if (expect === 'answer' && !key) bad('an answer needs the expected article key');
    if (expect !== 'answer' && key) bad('an expected article key is only for an answer');
    for (const k of [key, ...options].filter(Boolean)) if (known.size && !known.has(k)) bad(`unknown article key ${k}`);
    const sensitive = clean(row[C[9]]).toLowerCase();
    if (!['yes', 'no'].includes(sensitive)) bad('"Sensitive subject?" must be yes or no');
    scenarios.push({ id: slot, language: spec.language, category: spec.category, text, role: role === 'guest' ? null : role, expect, accept: expect === 'answer' ? [key] : expect === 'clarify' ? options : [], related: expect === 'answer' ? options : [],
      sensitive: sensitive === 'yes', reviewer });
  }
  const held = Object.fromEntries(LANGUAGE_SETS.map(l => [l, scenarios.filter(s => s.language === l).length]));
  return { scenarios, problems, held, complete: problems.length === 0 && LANGUAGE_SETS.every(l => held[l] === TARGET_300[l]) };
}
const canonical = scenarios => JSON.stringify([...scenarios].sort((a, b) => (a.id < b.id ? -1 : 1)).map(s => [s.id, s.language, s.category, s.text, s.role, s.expect, s.accept, s.related, s.sensitive, s.reviewer]));
export const setHash = scenarios => crypto.createHash('sha256').update(canonical(scenarios)).digest('hex');
/** Freeze a set. Refused while the import has problems. `rulesRef` says which rules existed when it was frozen. */
export function freeze(imported, { frozenOn, rulesRef }) {
  if (imported.problems.length) throw new Error(`the set cannot be frozen with ${imported.problems.length} problem(s) outstanding`);
  if (!imported.scenarios.length) throw new Error('there is nothing to freeze');
  if (!frozenOn || !rulesRef) throw new Error('a freeze needs its date and the reference of the rules in force');
  return { hash: setHash(imported.scenarios), frozenOn, rulesRefAtFreeze: rulesRef, questions: imported.scenarios.length, held: imported.held, complete: imported.complete, executions: [] };
}
/**
 * Execute a frozen set. `ask({ text, language, role })` is the ONLY thing that reaches retrieval: no reviewer field can.
 * The first execution is `blind`. Any later one, or any run on rules other than those in force at the first
 * execution, is `regression`: a set that has been seen cannot be called blind again.
 */
export function execute({ scenarios, record, ask, rulesRef, executedOn }) {
  if (setHash(scenarios) !== record.hash) throw new Error('the set does not match its freeze record: it was changed after it was frozen');
  if (!rulesRef || !executedOn) throw new Error('an execution needs its date and the reference of the rules it ran on');
  const label = record.executions.length === 0 ? 'blind' : 'regression';
  const results = scenarios.map((scenario) => {
    const seen = ask({ text: scenario.text, language: scenario.language, role: scenario.role });
    return { scenario, seen };
  });
  return { label, results, record: { ...record, executions: [...record.executions, { executedOn, rulesRef, label }] } };
}
/** Control 5, checked on real output: nothing a reviewer supplied beyond the question may appear in what a customer is told. */
export function reviewerDataInReplies(results) {
  const leaks = [];
  for (const { scenario, seen } of results) {
    const said = `${seen.text ?? ''} ${seen.notice ?? ''}`.toLowerCase();
    for (const [field, value] of [['reviewer', scenario.reviewer], ['comment', scenario.comment]]) if (value && String(value).trim().length > 2 && said.includes(String(value).trim().toLowerCase())) leaks.push({ id: scenario.id, field });
  }
  return leaks;
}
/** May a result be called independent validation? Only with a complete frozen set, a blind first run, and a person's reading of every reply. */
export function mayBeCalledIndependent({ record, run, judgements = {} }) {
  const reasons = [];
  if (!record.complete) reasons.push('the set does not hold all 300 questions');
  if (run.label !== 'blind') reasons.push('this is not the first execution of the frozen set');
  if (!run.results.every(r => typeof judgements[r.scenario.id]?.reviewer === 'string' && judgements[r.scenario.id].reviewer.trim().length > 1)) reasons.push('not every reply has been read and judged by a named person');
  return { independent: reasons.length === 0, reasons };
}
