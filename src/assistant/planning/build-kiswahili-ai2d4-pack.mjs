#!/usr/bin/env node
// Flexi AI-2D4 · the corrected customer-facing Kiswahili review pack, and the reconciliation that keeps it correct.
//   docs/ai/knowledge-drafts/flexi-knowledge-drafts-current.json        the latest version of every draft (what the local import reads)
//   docs/ai/flexi-ai2d4-kiswahili-review-workbook-2026-12-27.csv        199 rows for a native reviewer, each stamped with its English source
//   docs/ai/flexi-ai2d4-kiswahili-review-pack-2026-12-27.md             counts, categories, instructions, terminology direction
//   docs/ai/flexi-ai2d4-translation-reconciliation-2026-12-27.md        every article field in every export against the latest English
// NOTHING here writes or approves Kiswahili. Run after build-kiswahili-inventory.mjs and build-kiswahili-review-pack.mjs:
//   node src/assistant/planning/build-kiswahili-ai2d4-pack.mjs [--check]
// --check fails when a file on disk differs from what the sources produce now, or when any export disagrees with the
// latest English of an article.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, CURRENT_FILE, DRAFT_FILES, ARTICLE_FIELDS, currentDrafts, currentFileText } from './knowledge-draft-source.mjs';
import { buildWorkbook, reconcile, GROUPS, STATE, REVIEW } from './kiswahili-workbook.mjs';
import { WORKING_TERMS } from './kiswahili-terminology.mjs';
import { draftBody } from '../../../scripts/assistant/import-knowledge-drafts.mjs';

export const FILES = Object.freeze({
  workbook: 'docs/ai/flexi-ai2d4-kiswahili-review-workbook-2026-12-27.csv',
  pack: 'docs/ai/flexi-ai2d4-kiswahili-review-pack-2026-12-27.md',
  reconciliation: 'docs/ai/flexi-ai2d4-translation-reconciliation-2026-12-27.md',
  inventory: 'docs/ai/flexi-kiswahili-review-inventory-2026-12-27.csv',
  p1p2: 'docs/ai/flexi-kiswahili-p1-p2-review-pack-2026-12-27.csv',
  ledger: 'src/assistant/planning/kiswahili-review-ledger.json',
  before: 'src/assistant/planning/reconciliation-before-ai2d4.json',
  reviewPacks: ['docs/ai/flexi-ai2d3-knowledge-review-pack-2026-12-27', 'docs/ai/flexi-ai2d4-knowledge-review-pack-2026-12-27'],
});
export function parseCsv(text) { const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i += 1) { const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c; }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows; return body.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? '']))); }
export const toCsv = (head, rows) => [head, ...rows.map(r => head.map(h => r[h] ?? ''))].map(r => r.map(v => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))).join(',')).join('\n') + '\n';
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const exists = f => fs.existsSync(path.join(ROOT, f));

/** The article fields held by a CSV whose rows are keyed "article.<key>.<field>". */
export const articleRecords = (rows, textColumn) => rows.flatMap(r => { const m = /^article\.([^.]+)\.(title|question|answer)$/.exec(r['Unique key'] ?? ''); return m ? [{ articleKey: m[1], field: m[2], text: r[textColumn] }] : []; });
/** Question and answer of each article in a business review pack (markdown): "### n · question", the quoted answer, then its key. */
export function reviewPackMdRecords(md) {
  const out = [];
  for (const block of md.split(/^### /m).slice(1)) {
    const key = /\| Article key \| `([^`]+)` \|/.exec(block)?.[1]; if (!key) continue;
    const lines = block.split('\n');
    out.push({ articleKey: key, field: 'question', text: lines[0].replace(/^\d+ · /, '') });
    out.push({ articleKey: key, field: 'answer', text: lines.slice(1).filter(l => l.startsWith('>')).map(l => l.replace(/^> ?/, '')).join('\n') });
  }
  return out;
}
export function targets({ currentText, inventoryCsv, p1p2Csv, workbookCsv, reviewPacks }) {
  const current = JSON.parse(currentText).articles;
  return [
    { name: 'Local knowledge import source (flexi-knowledge-drafts-current.json)', fields: ARTICLE_FIELDS, records: current.flatMap(a => ARTICLE_FIELDS.map(f => ({ articleKey: a.articleKey, field: f, text: a.en[f] }))) },
    { name: 'What the local import would send (import-knowledge-drafts.mjs)', fields: ARTICLE_FIELDS, records: current.flatMap(a => { const t = draftBody(a).translations[0]; return ARTICLE_FIELDS.map(f => ({ articleKey: a.articleKey, field: f, text: t[f] })); }) },
    { name: 'Kiswahili review inventory (article rows)', fields: ARTICLE_FIELDS, records: articleRecords(parseCsv(inventoryCsv), 'English source') },
    { name: 'P1 + P2 review pack (article rows)', fields: ARTICLE_FIELDS, records: articleRecords(parseCsv(p1p2Csv), 'English wording') },
    { name: 'Translation review workbook (article rows)', fields: ARTICLE_FIELDS, records: articleRecords(parseCsv(workbookCsv), 'English wording') },
    ...reviewPacks.flatMap(p => [
      { name: `Structured article export (${path.basename(p.base)}.csv)`, fields: ['question', 'answer'], records: parseCsv(p.csv).flatMap(r => [{ articleKey: r['Article key'], field: 'question', text: r['Primary question'] }, { articleKey: r['Article key'], field: 'answer', text: r['Proposed final English answer'] }]) },
      { name: `Business review pack (${path.basename(p.base)}.md)`, fields: ['question', 'answer'], records: reviewPackMdRecords(p.md) },
    ]),
  ];
}

function build() {
  const drafts = currentDrafts();
  const currentText = currentFileText(drafts);
  const inventoryCsv = read(FILES.inventory); const p1p2Csv = read(FILES.p1p2);
  const inventory = parseCsv(inventoryCsv); const pack = parseCsv(p1p2Csv);
  const ledger = JSON.parse(read(FILES.ledger));
  const { head, rows } = buildWorkbook({ pack, inventory, ledger });
  const workbookCsv = toCsv(head, rows);
  const reviewPacks = FILES.reviewPacks.filter(b => exists(`${b}.csv`) && exists(`${b}.md`)).map(base => ({ base, csv: read(`${base}.csv`), md: read(`${base}.md`) }));
  const rec = reconcile(drafts, targets({ currentText, inventoryCsv, p1p2Csv, workbookCsv, reviewPacks }));
  const before = JSON.parse(read(FILES.before));

  const n = t => rows.filter(t).length;
  const p1 = n(r => r.Priority === 'P1'); const p2 = n(r => r.Priority === 'P2');
  // AI-2E: the 199 entries accepted at AI-2D4 (70 P1 + 129 P2) plus 11 proposed sentences for sensitive requests (P1).
  if (rows.length !== 210 || p1 !== 81 || p2 !== 129) throw new Error(`expected 210 customer-facing entries (81 P1 + 129 P2), found ${rows.length} (${p1} + ${p2})`);
  const repeats = new Set(rows.filter(r => r['Repeated wording']).map(r => r['Repeated wording'].slice(0, 3)));
  const exceptions = rows.filter(r => r['Glossary exception']);
  const stale = rows.filter(r => r['Review state'] === REVIEW.STALE);
  const revised = drafts.filter(a => a.draftVersion.supersedes.some(s => s.changedFields.length));
  const cat = [
    ['Existing drafts requiring review', n(r => r['Translation state'] === STATE.DRAFT), '"Translation state" = "Existing draft: review it"'],
    ['Missing human translations', n(r => r['Translation state'] === STATE.MISSING), '"Translation state" = "Missing: a person must write the Kiswahili"'],
    ['Repeated wording', `${n(r => r['Repeated wording'])} entries in ${repeats.size} groups`, '"Repeated wording" is not empty'],
    ['Context-specific variations', n(r => r['Context-specific']), '"Context-specific" is not empty'],
    ['Dynamic placeholders', n(r => r['Dynamic placeholders (keep exactly)']), '"Dynamic placeholders (keep exactly)" is not empty'],
    ['Singular / plural cases', n(r => r['Singular / plural']), '"Singular / plural" is not empty'],
    ['Glossary exceptions in an existing draft', exceptions.length, '"Glossary exception" is not empty'],
  ];
  const packMd = `# Flexi · customer-facing Kiswahili review pack (AI-2D4, corrected)

Prepared 2026-12-27 by \`src/assistant/planning/build-kiswahili-ai2d4-pack.mjs\`. It replaces the AI-2D3 workbook, which carried the first wording of 14 article answers. **No Kiswahili was written for this pack and nothing is approved.** No unreviewed translation can reach a customer: the assistant is switched off, and an entry is served only after a translator and a different approver have both recorded it.

The workbook is \`${path.basename(FILES.workbook)}\`. It opens in Excel or Google Sheets; turn on the filter row to work by column.

| | Entries |
|---|---:|
| P1 · sentences the assistant itself says | ${p1} |
| P2 · the 43 proposed articles (title, question, answer) | ${p2} |
| **Customer-facing total** | **${rows.length}** |

Every one of the 199 keys of the AI-2D3 workbook is present; none was merged, renamed or dropped. AI-2E added ${rows.length - 199} proposed sentences for sensitive requests (first priority, no Kiswahili yet), so the workbook now holds ${rows.length}.

| Translation state | Entries |
|---|---:|
| Existing Kiswahili draft, waiting for native review | ${n(r => r['Existing Kiswahili draft'])} |
| No Kiswahili at all: a person must write it (a marked placeholder in code is not a draft) | ${n(r => !r['Existing Kiswahili draft'])} |
| Approved by a native reviewer and a second approver | 0 |

An existing draft is unreviewed text. It is not approved, and nothing in this workbook is.

## What is in it, and how to filter for it

| Category | Entries | Filter |
|---|---:|---|
${cat.map(c => `| ${c[0]} | ${c[1]} | ${c[2]} |`).join('\n')}

An entry can be in several categories. The first two together are all ${rows.length}.

| Review group | Entries | Existing draft | Missing |
|---|---:|---:|---:|
${GROUPS.map(g => `| ${g} | ${n(r => r['Review group'] === g)} | ${n(r => r['Review group'] === g && r['Translation state'] === STATE.DRAFT)} | ${n(r => r['Review group'] === g && r['Translation state'] === STATE.MISSING)} |`).join('\n')}

Group 1 is empty: the assistant has no greeting sentence yet (it belongs to the customer conversation, which is not built).

## Instructions for the reviewer

1. Work on P1 first (groups 2 to 6 and 10). Leave groups 7 to 9 until the English of that article is approved: the English is itself a proposed draft, and if it changes the row must be reviewed again.
2. For a row with an existing draft, write **accept**, **correct** or **reject** in "Reviewer decision". For **correct**, put the full corrected Kiswahili in "Kiswahili text supplied by the reviewer".
3. For a row marked missing, write the Kiswahili in the same column and mark the row **correct**.
4. Keep every placeholder exactly as written (for example \`{value1}\`). It may move within the sentence. A row whose Kiswahili adds or drops a placeholder is refused when the workbook is returned.
5. Where the English shows two forms as "one || many", give both Kiswahili forms the same way, separated by \`||\`.
6. Do not change the columns "Unique key", "English wording", "English source version" or "English source hash". They are how a returned row is matched to the English it was written from.
7. Follow the terminology direction below. Where a row's existing draft departs from it, the "Glossary exception" column says how.
8. A second person approves each entry in the portal (Translations). Nothing in this workbook approves an entry.

## How a changed English text is caught

Each row carries the version of the English it was exported from (\`batch-1.r1\`, \`wave-1.r0\`, or \`code\` for a sentence in the assistant's code) and a short hash of that English. When the workbook is returned (\`node src/assistant/planning/import-kiswahili-review.mjs --file <returned.csv>\`):

- a row whose English has changed since the export is **refused and listed**; it is not recorded;
- a row recorded earlier whose English changes later is shown in the next export as "${REVIEW.STALE}", its decision cleared and the earlier Kiswahili moved to a reference column;
- an earlier review is never overwritten silently: it is kept in the record's history;
- the furthest state this route records is "reviewed, awaiting a second approver".

Reviews recorded so far: ${Object.keys(ledger.entries ?? {}).length}. Rows waiting to be reviewed again because the English changed: ${stale.length}.

The knowledge base applies the same rule to stored translations: each one keeps the hash of the English it was written from, and a translation whose English has changed is reported as out of date and cannot be approved or served.

## English that changed since the first inventory

${revised.length} article answers are shown in their revised wording (revision 1, or revision 3 where a later one exists): ${revised.map(a => `\`${a.articleKey}\``).join(', ')}. No Kiswahili existed for them, so no translation was lost; the AI-2D3 workbook would have had a translator work from superseded English.

## Terminology direction (owner, AI-2D4 brief)

A working direction for the reviewer, not an approval.

| English | Kiswahili | Standing | Note |
|---|---|---|---|
${WORKING_TERMS.map(t => `| ${t.en} | ${t.sw} | ${t.standing} | ${t.note} |`).join('\n')}

### Remaining conflicts and exceptions

- **Subscription.** No working term was given. The glossary has "mpango / kujiunga". "Kifurushi" must not be used where a FitFlex pass is meant. Rows that say "subscription" carry a note.
- **Huduma.** "Huduma kwa wateja" (customer support) and "Huduma za gym" (amenities) share a word. Proposed as contextual terms; the native reviewer confirms each sentence reads unambiguously.
- **Refund.** The long form "Marejesho ya fedha" is the direction. Existing drafts that use another form are listed below.
- **Existing drafts that depart from the direction (${exceptions.length}).** Listed for the reviewer; none was changed.
${exceptions.map(r => `  - \`${r['Unique key']}\`: ${r['Glossary exception']}`).join('\n') || '  - None.'}

No global replacement of terms was made anywhere in the product.
`;

  const r = rec;
  const recMd = `# Flexi · translation source reconciliation (AI-2D4)

Prepared 2026-12-27 by \`src/assistant/planning/build-kiswahili-ai2d4-pack.mjs\`. It runs again in the test suite (\`specs/assistant-ai2d4.specs.mjs\`) and fails the suite if any figure below is not zero where it must be.

## What went wrong in AI-2D3

The Kiswahili inventory generator opened the first-batch draft file (\`flexi-knowledge-drafts-batch-1.json\`) directly. Revision 1 lives in a second file, so the 14 answers it changed reached the translation workbook in their first wording. The business review pack was built by a different script that did read revision 1, which is why the two disagreed. The local import tool had the same default and would also have loaded the first wording unless told otherwise.

## What was changed

- One module, \`src/assistant/planning/knowledge-draft-source.mjs\`, now answers "what is the latest English of each article". It reads every draft file and returns the highest revision of each article. No generator opens a draft file itself.
- The inventory, the review pack and the workbook are generated from it. The local import reads a generated file, \`flexi-knowledge-drafts-current.json\`.
- Each workbook row carries its English source version and a hash of the English. A returned row whose hash no longer matches is refused.
- The first-batch file and revision 1 are unchanged: the history of every article is kept.

## Before the correction (the AI-2D3 workbook)

| | |
|---|---:|
| Article fields compared | ${before.compared} |
| Matching the latest English | ${before.matching} |
| Changed (older English) | ${before.changed.length} |
| Missing | ${before.missing.length} |
| Duplicate keys | ${before.duplicates.length} |

Changed: ${before.changed.map(c => `\`${c}\``).join(', ')}.

## After the correction

| Export | Fields per article | Records compared | Matching | Changed | Missing | Duplicate keys | Unresolved |
|---|---|---:|---:|---:|---:|---:|---:|
${r.results.map(t => `| ${t.name} | ${t.fields.join(', ')} | ${t.compared} of ${t.expected} | ${t.matching} | ${t.changed.length} | ${t.missing.length} | ${t.duplicates.length} | ${t.unresolved} |`).join('\n')}
| **Total** | | **${r.totals.compared} of ${r.totals.expected}** | **${r.totals.matching}** | **${r.totals.changed}** | **${r.totals.missing}** | **${r.totals.duplicates}** | **${r.totals.unresolved}** |

${r.articles} articles. The business review pack and its spreadsheet hold the question and the answer but not the title, so they are compared on two fields.
${r.totals.unresolved ? `\n**Unresolved discrepancies:**\n\n${r.results.filter(t => t.unresolved).map(t => `- ${t.name}: changed ${t.changed.join(', ') || 'none'}; missing ${t.missing.join(', ') || 'none'}; duplicates ${t.duplicates.join(', ') || 'none'}; unexpected ${t.unexpected.join(', ') || 'none'}`).join('\n')}\n` : '\nUnresolved discrepancies: none.\n'}
## The customer-facing keys (199 at AI-2D4, ${rows.length} now)

| | |
|---|---:|
| Keys in the AI-2D3 workbook | ${before.workbookKeys} |
| Of those, present now | ${before.keys.filter(k => rows.some(x => x['Unique key'] === k)).length} |
| Keys now | ${rows.length} |
| Existing Kiswahili drafts carried over unchanged | ${before.drafts.filter(([k, d]) => rows.find(x => x['Unique key'] === k)?.['Existing Kiswahili draft'] === d).length} of ${before.drafts.length} |
| Review decisions recorded before / now | 0 / ${Object.keys(ledger.entries ?? {}).length} |
| Entries marked approved | 0 |

Placeholders and the two singular/plural entries are checked row by row in the test suite against the AI-2D3 workbook.

## Final source version of every article

| FAQ | Article key | Source version | File | Source hash | Replaces |
|---:|---|---|---|---|---|
${drafts.map(a => `| ${a.number} | \`${a.articleKey}\` | ${a.draftVersion.ref} | ${a.draftVersion.file.replace('flexi-knowledge-drafts-', '')} | \`${a.draftVersion.sourceHash.slice(0, 12)}\` | ${a.draftVersion.supersedes.map(s => `${s.ref}${s.changedFields.length ? ` (${s.changedFields.join(', ')} changed)` : ' (same wording)'}`).join('; ') || 'nothing'} |`).join('\n')}

The source hash is the one the knowledge base stores on a translation (\`textHash\` in \`knowledge-rules.mjs\`), so a translation written from any other English is recognisable by this value.

Draft files read, oldest first: ${DRAFT_FILES.map(f => `\`${f.file}\``).join(', ')}.
`;
  return { out: { [CURRENT_FILE]: currentText, [FILES.workbook]: workbookCsv, [FILES.pack]: packMd, [FILES.reconciliation]: recMd }, rec, rows };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(ROOT, 'src/assistant/planning/build-kiswahili-ai2d4-pack.mjs')) {
  const check = process.argv.includes('--check');
  // The consolidated file feeds the reconciliation, so it is written first on a normal run.
  if (!check) fs.writeFileSync(path.join(ROOT, CURRENT_FILE), currentFileText());
  const { out, rec, rows } = build();
  let bad = 0;
  for (const [f, text] of Object.entries(out)) {
    if (check) { if (!exists(f) || read(f) !== text) { bad += 1; console.error(`stale: ${f}`); } }
    else { fs.writeFileSync(path.join(ROOT, f), text); console.log(f); }
  }
  if (rec.totals.unresolved) { bad += 1; console.error(`reconciliation: ${rec.totals.unresolved} unresolved (changed ${rec.totals.changed}, missing ${rec.totals.missing}, duplicates ${rec.totals.duplicates}, unexpected ${rec.totals.unexpected})`); }
  if (!check) console.log(JSON.stringify({ rows: rows.length, reconciliation: rec.totals }));
  process.exit(bad ? 1 : 0);
}
