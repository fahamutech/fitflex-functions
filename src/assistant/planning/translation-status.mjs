// Flexi AI-2E (§2B) · ONE count of the customer-facing Kiswahili work, read from the exports themselves.
//
// Every report, the staff portal and the tests take their translation figures from here, so two places cannot
// disagree. Four states are kept apart and never merged:
//   existing draft   real Kiswahili text exists; nobody has reviewed it; it is NOT approved
//   placeholder      a marked "[SW PENDING …]" string in code; counted as MISSING, never as a draft
//   missing          no Kiswahili at all; a person must write it
//   approved         a native reviewer's decision AND a second approver are recorded in the workbook ledger
// Nothing here writes or approves anything.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv, FILES } from './build-kiswahili-ai2d4-pack.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PLACEHOLDER = /^\s*(\[SW[ _]PENDING[^\]]*\]|\(none\b)/i;
/** What the owner accepted at AI-2D4, before AI-2E added its proposed sentences. Fixed: a record, not a calculation. */
export const ACCEPTED_AT_AI2D4 = Object.freeze({ entries: 199, p1: 70, p2: 129, existingDraft: 59, missing: 140, approved: 0 });
const AI2D4_KEYS_FILE = 'docs/ai/flexi-kiswahili-review-inventory-baseline-ai2d4-keys.json';

const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const table = (rel) => { const raw = parseCsv(read(rel)); return Array.isArray(raw[0]) ? raw.slice(1).map(r => Object.fromEntries(raw[0].map((h, i) => [h, r[i]]))) : raw; };
const draftOf = r => { const d = String(r['Existing Kiswahili draft'] ?? '').trim(); return d && !PLACEHOLDER.test(d) ? d : ''; };
const approvedIn = r => /^approved$/i.test(String(r['Approval status'] ?? '').trim());

function summarise(name, rows) {
  const mine = rows.filter(r => r.Priority === 'P1' || r.Priority === 'P2');
  const n = f => mine.filter(f).length;
  return { name, entries: mine.length, p1: n(r => r.Priority === 'P1'), p2: n(r => r.Priority === 'P2'), existingDraft: n(r => draftOf(r)), missing: n(r => !draftOf(r)), approved: n(approvedIn),
    statusWithoutText: mine.filter(r => /pending_native_review/.test(r['Approval status'] ?? '') && !draftOf(r)).map(r => r['Unique key']),
    keys: mine.map(r => r['Unique key']).sort() };
}

/** → the reconciled translation status. `consistent` is false when any export disagrees with the workbook. */
export function translationStatus() {
  const workbook = table(FILES.workbook);
  const exports_ = [summarise('Translation review workbook', workbook), summarise('P1 + P2 review pack', table(FILES.p1p2)), summarise('Kiswahili review inventory (P1 and P2 rows)', table(FILES.inventory))];
  const [w] = exports_;
  const figures = e => ({ entries: e.entries, p1: e.p1, p2: e.p2, existingDraft: e.existingDraft, missing: e.missing, approved: e.approved });
  const same = exports_.every(e => JSON.stringify(figures(e)) === JSON.stringify(figures(w)) && JSON.stringify(e.keys) === JSON.stringify(w.keys));
  const accepted = fs.existsSync(path.join(ROOT, AI2D4_KEYS_FILE)) ? new Set(JSON.parse(read(AI2D4_KEYS_FILE)).keys) : null;
  const added = accepted ? w.keys.filter(k => !accepted.has(k)) : [];
  const p1 = workbook.filter(r => r.Priority === 'P1');
  return {
    acceptedAtAi2d4: { ...ACCEPTED_AT_AI2D4 },
    now: figures(w),
    addedInAi2e: added,
    p1: { entries: p1.length, existingDraft: p1.filter(r => draftOf(r)).length, missing: p1.filter(r => !draftOf(r)).length, approved: p1.filter(approvedIn).length },
    p2: { entries: w.p2, existingDraft: workbook.filter(r => r.Priority === 'P2' && draftOf(r)).length, missing: workbook.filter(r => r.Priority === 'P2' && !draftOf(r)).length, approved: workbook.filter(r => r.Priority === 'P2' && approvedIn(r)).length },
    exports: exports_.map(e => ({ name: e.name, ...figures(e) })),
    statusWithoutText: exports_.flatMap(e => e.statusWithoutText.map(k => `${e.name}: ${k}`)),
    placeholdersCountedAsDrafts: workbook.filter(r => PLACEHOLDER.test(String(r['Existing Kiswahili draft'] ?? '')) && /Existing draft/.test(r['Translation state'] ?? '')).length,
    consistent: same,
    note: 'An existing draft is unreviewed text. Nothing is approved until a native reviewer and a second approver are recorded.',
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify(translationStatus(), null, 1));
