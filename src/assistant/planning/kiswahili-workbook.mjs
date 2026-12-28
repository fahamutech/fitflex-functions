// Flexi AI-2D4 · the rules behind the customer-facing Kiswahili review workbook. Pure: no files, no clock.
//
//   buildWorkbook           one row per customer-facing entry, each stamped with the English it was exported from
//   applyReturnedWorkbook   records what a human reviewer sent back, and refuses a row whose English has since changed
//   reconcile               compares every article field in any export against the latest intended English
//
// NOTHING here writes Kiswahili or approves it. A reviewer's text is stored exactly as supplied; the furthest state
// this code can record is "reviewed, awaiting a second approver". Approval stays in the portal (Translations), by a
// different person, against the knowledge base's own sourceHash.
import { ARTICLE_FIELDS, fieldHash } from './knowledge-draft-source.mjs';
import { glossaryExceptions } from './kiswahili-terminology.mjs';

export const GROUPS = Object.freeze(['1 Customer greetings', '2 Membership and gym enquiries', '3 Registration assistance', '4 Payment and support fallbacks', '5 Clarification responses',
  '6 Restricted capabilities', '7 Knowledge article titles', '8 Knowledge article questions', '9 Knowledge article answers', '10 Other assistant wording (labels, notices, buttons)']);
export function groupOf(key, en) {
  if (/^article\..*\.title$/.test(key)) return GROUPS[6];
  if (/^article\..*\.question$/.test(key)) return GROUPS[7];
  if (/^article\..*\.answer$/.test(key)) return GROUPS[8];
  const k = key.toLowerCase();
  if (/unsupported/.test(k)) return GROUPS[5];
  if (/payment|support|handoff|paid|refund|receipt|money|sharecode|commission|insurance|privacy/.test(k)) return GROUPS[3];
  if (/greet|welcome|hello|intro|opening|capabilit|whatican|help\b|menu/.test(k)) return GROUPS[0];
  if (/clarif|saymore|didnotunderstand|unclear|whichone|options|choose|pick|rephrase|noanswer|nomatch/.test(k)) return GROUPS[4];
  if (/signin|sign_in|register|account|verify|login|pin|otp|identity/.test(k)) return GROUPS[2];
  if (/notavailable|unavailable|unsupported|restricted|notforrole|cannot|refus|notallowed|off\b|disabled|limit|blocked|sensitive|human/.test(k)) return GROUPS[5];
  if (/pass|gym|visit|tier|member|plan|checkin|trainer|expiry|renew/.test(k) || /\b(pass|gym|visit|membership|check[- ]?in)\b/i.test(en)) return GROUPS[1];
  return GROUPS[9];
}

export const STATE = Object.freeze({
  DRAFT: 'Existing draft: review it',
  MISSING: 'Missing: a person must write the Kiswahili',
});
export const REVIEW = Object.freeze({
  NONE: 'Not yet reviewed',
  CURRENT: 'Reviewed against this English: awaiting a second approver',
  REJECTED: 'Rejected by the reviewer against this English: new wording needed',
  STALE: 'ENGLISH CHANGED SINCE THE REVIEW: review again',
});
export const DECISIONS = Object.freeze(['accept', 'correct', 'reject']);
const norm = s => String(s ?? '').replace(/\r\n/g, '\n').trim();
const same = s => norm(s).toLowerCase();
export const variablesOf = s => [...new Set(String(s ?? '').match(/\{[A-Za-z0-9_]+\}/g) ?? [])].sort();
const PLACEHOLDER = /^\s*(\(none|\[SW)/i;

/**
 * @param {object[]} pack       the P1 + P2 review pack rows (sentences built in code already resolved)
 * @param {object[]} inventory  the whole inventory (P1, P2, P3), for "since" and for the same English used elsewhere
 * @param {object}   ledger     { entries: { [key]: { sourceHash, decision, kiswahili, recordedOn, history } } }
 */
export function buildWorkbook({ pack, inventory, ledger = { entries: {} } }) {
  const since = new Map(inventory.map(r => [r['Unique key'], r['Since the first inventory'] ?? '']));
  const byEnglish = new Map();
  for (const r of pack) { const k = same(r['English wording']); (byEnglish.get(k) ?? byEnglish.set(k, []).get(k)).push(r['Unique key']); }
  const repeatId = new Map([...byEnglish.entries()].filter(([, keys]) => keys.length > 1).map(([k], i) => [k, `R${String(i + 1).padStart(2, '0')}`]));
  const elsewhere = new Map();
  for (const r of inventory) { const k = same(r['English source']); if (k) (elsewhere.get(k) ?? elsewhere.set(k, new Set()).get(k)).add(r.Group); }
  const rows = pack.map(r => {
    const key = r['Unique key']; const en = r['English wording'];
    const draft = PLACEHOLDER.test(r['Existing Kiswahili draft']) ? '' : r['Existing Kiswahili draft'];
    const hash = fieldHash(en).slice(0, 12);
    const recorded = ledger.entries?.[key] ?? null;
    const current = recorded && recorded.sourceHash === hash;
    const review = !recorded ? REVIEW.NONE : !current ? REVIEW.STALE : recorded.decision === 'reject' ? REVIEW.REJECTED : REVIEW.CURRENT;
    const others = byEnglish.get(same(en)).filter(k => k !== key);
    const places = [...(elsewhere.get(same(en)) ?? [])];
    const words = norm(en).split(/\s+/).length;
    const variables = variablesOf(en);
    const exceptions = glossaryExceptions(en, draft);
    return {
      'Review group': groupOf(key, en), 'Unique key': key, 'Priority': r.Priority, 'English wording': en,
      'English source version': r['English source version'] || 'code', 'English source hash': hash,
      'Existing Kiswahili draft': draft, 'Translation state': draft ? STATE.DRAFT : STATE.MISSING,
      'Repeated wording': others.length ? `${repeatId.get(same(en))}: the same English is used by ${others.length} other customer-facing ${others.length === 1 ? 'entry' : 'entries'} (${others.join(', ')}). One reviewed wording can serve them, entered on each row` : '',
      'Context-specific': places.length > 1 ? `Same English appears in ${places.length} places (${places.join('; ')}): check that one wording suits each` : words <= 2 ? 'Short label: the right word depends on where it is shown (see Context)' : '',
      'Dynamic placeholders (keep exactly)': variables.join(' ') || '',
      'Singular / plural': /^none$/i.test(r['Singular / plural'] ?? '') ? '' : (r['Singular / plural'] ?? ''),
      'Glossary exception': exceptions.join(' · '),
      'Terminology direction': r.Terminology ?? '', 'Context': r.Context, 'Since the first inventory': since.get(key) ?? '',
      'Review state': review,
      'Reviewer decision (accept / correct / reject)': current ? recorded.decision : '',
      'Kiswahili text supplied by the reviewer': current ? (recorded.kiswahili ?? '') : '',
      'Earlier reviewed Kiswahili (written from older English: reference only)': recorded && !current ? (recorded.kiswahili ?? '') : '',
      'Second approver': '',
      'Approval status': review === REVIEW.STALE ? 'english_changed_review_again' : review === REVIEW.CURRENT ? 'reviewed_awaiting_second_approval' : r['Approval status'],
    };
  }).sort((a, b) => GROUPS.indexOf(a['Review group']) - GROUPS.indexOf(b['Review group']) || a['Unique key'].localeCompare(b['Unique key']));
  const keys = rows.map(r => r['Unique key']);
  if (new Set(keys).size !== keys.length) throw new Error('a key appears twice in the workbook');
  if (rows.some(r => !GROUPS.includes(r['Review group']))) throw new Error('an entry has no review group');
  if (rows.some(r => /(^|_)approved$/.test(r['Approval status']))) throw new Error('the workbook must never mark an entry approved');
  return { head: Object.keys(rows[0]), rows };
}

/**
 * Records a workbook a human reviewer sent back. A row is taken only when its "English source hash" is still the hash
 * of today's English; otherwise it is refused and listed, so wording written for older English cannot enter unnoticed.
 * An earlier recorded review is never overwritten silently: it moves to `history`.
 * @returns {{ ledger, recorded: string[], refused: { key, reason }[], untouched: number }}
 */
export function applyReturnedWorkbook({ returned, current, ledger = { entries: {} }, recordedOn }) {
  const now = new Map(current.map(r => [r['Unique key'], r]));
  const entries = { ...(ledger.entries ?? {}) };
  const out = { recorded: [], refused: [], untouched: 0 };
  const seen = new Set();
  for (const row of returned) {
    const key = row['Unique key']; const decision = same(row['Reviewer decision (accept / correct / reject)']);
    const text = norm(row['Kiswahili text supplied by the reviewer']);
    if (!decision && !text) { out.untouched += 1; continue; }
    const refuse = reason => out.refused.push({ key, reason });
    if (seen.has(key)) { refuse('the key appears twice in the returned workbook'); continue; }
    seen.add(key);
    const cur = now.get(key);
    if (!cur) { refuse('unknown key: it is not in the current workbook'); continue; }
    if (norm(row['English source hash']) !== cur['English source hash']) { refuse(`the English changed after this row was exported (returned ${norm(row['English source hash']) || 'no hash'}, now ${cur['English source hash']}): review it again in a fresh export`); continue; }
    if (norm(row['English wording']) !== norm(cur['English wording'])) { refuse('the English wording in the returned row is not the current English'); continue; }
    if (!DECISIONS.includes(decision)) { refuse(`the decision must be one of ${DECISIONS.join(' / ')}`); continue; }
    const draft = cur['Existing Kiswahili draft'];
    let kiswahili = null;
    if (decision === 'accept') { if (!draft) { refuse('there is no existing draft to accept: supply the Kiswahili and mark the row "correct"'); continue; } if (text && text !== norm(draft)) { refuse('"accept" came with different text: mark the row "correct"'); continue; } kiswahili = norm(draft); }
    if (decision === 'correct') { if (!text) { refuse('"correct" needs the Kiswahili text'); continue; } kiswahili = text; }
    if (kiswahili !== null) {
      if (/^\s*\[SW/i.test(kiswahili)) { refuse('the text is a placeholder, not a translation'); continue; }
      if (variablesOf(kiswahili).join() !== variablesOf(cur['English wording']).join()) { refuse(`the placeholders differ: English has ${variablesOf(cur['English wording']).join(' ') || 'none'}, the Kiswahili has ${variablesOf(kiswahili).join(' ') || 'none'}`); continue; }
      if (/\|\|/.test(cur['English wording']) && !/\|\|/.test(kiswahili)) { refuse('the English has a form for one and a form for many ("one || many"): give both Kiswahili forms the same way'); continue; }
    }
    const before = entries[key];
    const entry = { sourceHash: cur['English source hash'], sourceVersion: cur['English source version'], decision, kiswahili, recordedOn, status: decision === 'reject' ? 'rejected_by_reviewer' : 'reviewed_awaiting_second_approval' };
    if (before && (before.sourceHash !== entry.sourceHash || before.decision !== entry.decision || before.kiswahili !== entry.kiswahili)) entry.history = [...(before.history ?? []), { ...before, history: undefined }];
    else if (before?.history) entry.history = before.history;
    entries[key] = entry; out.recorded.push(key);
  }
  return { ledger: { ...ledger, entries }, ...out };
}

/**
 * Compares every article field found in each export against the latest intended English.
 * @param {object[]} drafts   currentDrafts()
 * @param {{ name, fields: string[], records: { articleKey, field, text }[] }[]} targets
 */
export function reconcile(drafts, targets) {
  const expected = new Map(drafts.flatMap(a => ARTICLE_FIELDS.map(f => [`${a.articleKey}.${f}`, norm(a.en[f])])));
  const keys = new Set(drafts.map(a => a.articleKey));
  const results = targets.map(t => {
    const seen = new Map(); const duplicates = []; const changed = []; const unexpected = [];
    for (const r of t.records) { const id = `${r.articleKey}.${r.field}`; if (seen.has(id)) duplicates.push(id); else seen.set(id, norm(r.text)); }
    const wanted = [...keys].flatMap(k => t.fields.map(f => `${k}.${f}`));
    const missing = wanted.filter(id => !seen.has(id));
    let matching = 0;
    for (const id of wanted) { if (!seen.has(id)) continue; if (seen.get(id) === expected.get(id)) matching += 1; else changed.push(id); }
    for (const id of seen.keys()) if (!expected.has(id) || !t.fields.includes(id.slice(id.lastIndexOf('.') + 1))) unexpected.push(id);
    return { name: t.name, fields: t.fields, expected: wanted.length, compared: wanted.length - missing.length, matching, changed, missing, duplicates, unexpected,
      unresolved: changed.length + missing.length + duplicates.length + unexpected.length };
  });
  const sum = f => results.reduce((n, r) => n + f(r), 0);
  return { articles: drafts.length, results, totals: { expected: sum(r => r.expected), compared: sum(r => r.compared), matching: sum(r => r.matching), changed: sum(r => r.changed.length),
    missing: sum(r => r.missing.length), duplicates: sum(r => r.duplicates.length), unexpected: sum(r => r.unexpected.length), unresolved: sum(r => r.unresolved) } };
}
