#!/usr/bin/env node
// Flexi AI-2D3 · the customer-facing Kiswahili review workbook, grouped for a native reviewer.
//   docs/ai/flexi-ai2d3-kiswahili-review-workbook-2026-12-27.csv   one row per customer-facing entry (P1 + P2), in review groups
//   docs/ai/flexi-ai2d3-kiswahili-review-pack-2026-12-27.md        counts, groups, the proposed glossary against the approved one, what a human must supply
// NOTHING here writes Kiswahili. Existing drafts are copied from the code as they stand; where there is none the cell
// is empty and the row says a human must supply it. Nothing is approved here and nothing becomes customer-eligible.
// Run: node src/assistant/planning/build-kiswahili-ai2d3-pack.mjs [--check]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const parse = text => { const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i += 1) { const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c; }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows; return body.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? '']))); };
const csv = (head, rows) => [head, ...rows.map(r => head.map(h => r[h] ?? ''))].map(r => r.map(v => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))).join(',')).join('\n') + '\n';
const read = f => parse(fs.readFileSync(path.join(root, f), 'utf8'));
const inventory = read('docs/ai/flexi-kiswahili-review-inventory-2026-12-27.csv');
const pack = read('docs/ai/flexi-kiswahili-p1-p2-review-pack-2026-12-27.csv'); // P1 + P2 with sentences built in code resolved
const since = Object.fromEntries(inventory.map(r => [r['Unique key'], r['Since the first inventory']]));

// The owner's review groups (brief §9). Each entry is in exactly one; the first rule that matches wins.
const GROUPS = ['1 Customer greetings', '2 Membership and gym enquiries', '3 Registration assistance', '4 Payment and support fallbacks', '5 Clarification responses', '6 Restricted capabilities',
  '7 Knowledge article titles', '8 Knowledge article questions', '9 Knowledge article answers', '10 Other assistant wording (labels, notices, buttons)'];
const groupOf = (key, en) => {
  if (/^article\..*\.title$/.test(key)) return GROUPS[6];
  if (/^article\..*\.question$/.test(key)) return GROUPS[7];
  if (/^article\..*\.answer$/.test(key)) return GROUPS[8];
  const k = key.toLowerCase();
  if (/unsupported/.test(k)) return GROUPS[5];
  if (/payment|support|handoff|paid|refund|receipt/.test(k)) return GROUPS[3];
  if (/greet|welcome|hello|intro|opening|capabilit|whatican|help\b|menu/.test(k)) return GROUPS[0];
  if (/clarif|saymore|didnotunderstand|unclear|whichone|options|choose|pick|rephrase|noanswer|nomatch/.test(k)) return GROUPS[4];
  if (/signin|sign_in|register|account|verify|login|pin|otp|identity/.test(k)) return GROUPS[2];
  if (/notavailable|unavailable|unsupported|restricted|notforrole|cannot|refus|notallowed|off\b|disabled|limit|blocked|sensitive|human/.test(k)) return GROUPS[5];
  if (/pass|gym|visit|tier|member|plan|checkin|trainer|expiry|renew/.test(k) || /\b(pass|gym|visit|membership|check[- ]?in)\b/i.test(en)) return GROUPS[1];
  return GROUPS[9];
};
const NEEDS = 'NEW TEXT NEEDED: no Kiswahili exists; a person must write it';
const rows = pack.map(r => {
  const key = r['Unique key']; const draft = /^\s*(\(none|\[SW)/i.test(r['Existing Kiswahili draft']) ? '' : r['Existing Kiswahili draft'];
  return { 'Review group': groupOf(key, r['English wording']), 'Unique key': key, 'Priority': r.Priority, 'English wording': r['English wording'], 'Existing Kiswahili draft': draft,
    'What the reviewer does': draft ? 'Check the existing draft: accept, correct or reject' : NEEDS, 'Context': r.Context, 'Variables (keep exactly)': r.Variables, 'Singular / plural': r['Singular / plural'],
    'Terminology': r.Terminology, 'Since the first inventory': since[key] ?? '', 'Reviewer decision (accept / correct / reject)': '', 'Kiswahili text supplied by the reviewer': '', 'Second approver': '', 'Approval status': r['Approval status'] };
}).sort((a, b) => GROUPS.indexOf(a['Review group']) - GROUPS.indexOf(b['Review group']) || a['Unique key'].localeCompare(b['Unique key']));
const HEAD = Object.keys(rows[0]);
if (new Set(rows.map(r => r['Unique key'])).size !== rows.length) throw new Error('a key appears twice');
if (rows.some(r => !GROUPS.includes(r['Review group']))) throw new Error('an entry has no group');

// The owner's proposed glossary (brief §9) beside the approved glossary (parent repository,
// docs/localization/fitflex-terminology-glossary.md, read 27 Dec 2026). Proposals, not decisions.
const GLOSSARY = [
  ['Membership', 'Uanachama', 'uanachama (Recommended)', 'Agrees', 'None.'],
  ['Membership package', 'Kifurushi cha uanachama', 'The product is "pasi" (Pass, Recommended); "kifurushi" is listed there as a word NOT to use for a pass', 'CONFLICT', 'Owner to decide: is a "membership package" the FitFlex pass (then "pasi"), or a new term beside it? If "kifurushi" is adopted, the glossary entry for Pass must change too.'],
  ['Training plan', 'Mpango wa mazoezi', 'Plan: mpango / mipango (Recommended)', 'Agrees', 'None: it extends "mpango".'],
  ['Gym pass', 'Pasi ya gym', 'Pass: pasi; Gym: gym (Decided; "jimu" must not appear)', 'Agrees', 'None.'],
  ['Customer support', 'Huduma kwa wateja', 'No entry for "support". "huduma" is the approved word for Amenities', 'NEEDS A DECISION', 'Native reviewer to confirm that "Huduma kwa wateja" cannot be misread beside "huduma" (amenities), then add it to the glossary.'],
  ['Personal trainer', 'Mkufunzi binafsi', 'Decided by the owner (Oct 2026): "Trainer Binafsi"; "kocha" and "mkufunzi" must not appear', 'CONFLICT', 'Owner to decide whether this reverses the October decision. If it does, every existing "Trainer" string in the app and portal changes with it.'],
  ['Gym owner', 'Mmiliki wa gym', 'mmiliki wa gym (Recommended)', 'Agrees', 'None.'],
  ['Refund', 'Marejesho ya fedha', 'marejesho (Recommended; must never label a deduction)', 'Close', 'Native reviewer to choose the short or the long form and use one everywhere.'],
  ['Rewards', 'Zawadi', 'Reward: zawadi (Recommended; avoid "tuzo")', 'Agrees', 'None. Rewards stays restricted for Flexi.'],
];
const n = t => rows.filter(t).length;
const needs = rows.filter(r => r['What the reviewer does'] === NEEDS);
const count = p => inventory.filter(r => r.Priority === p).length;
const sinceCount = s => inventory.filter(r => (r['Since the first inventory'] || '').startsWith(s)).length;
const newP1 = rows.filter(r => r.Priority === 'P1' && (r['Since the first inventory'] || '').startsWith('New'));
const md = `# Flexi · customer-facing Kiswahili review pack (AI-2D3)

Prepared 2026-12-27 by \`src/assistant/planning/build-kiswahili-ai2d3-pack.mjs\`. **No Kiswahili was written for this pack and nothing is approved.** No unreviewed translation can reach a customer: the assistant is switched off, and an entry is served only after a translator and a different approver have both recorded it.

The workbook is \`flexi-ai2d3-kiswahili-review-workbook-2026-12-27.csv\` (opens in Excel or Google Sheets): ${rows.length} rows, one per customer-facing entry.

## The inventory, reconciled

| | Entries |
|---|---:|
| First inventory (AI-2D1) | 850 |
| Of those, still in the product | ${850 - sinceCount('Retired')} |
| Of those, kept but retired (staff portal labels whose text was later removed; no translation needed) | ${sinceCount('Retired')} |
| Of those, English changed since: review again | ${sinceCount('English changed')} |
| New since the first inventory | ${sinceCount('New')} |
| **Inventory now** | **${inventory.length}** |

All 850 original keys are present; none was merged or renamed. The ${sinceCount('New')} new entries are 7 payment sentences (P1), the 36 fields of the 12 Wave 1 drafts (P2) and 62 staff portal labels (P3).

| Priority | First inventory | Now |
|---|---:|---:|
| P1 · sentences the assistant itself says | 63 | ${count('P1')} |
| P2 · proposed articles (title, question, answer) | 93 | ${count('P2')} |
| P3 · staff portal labels (internal, not in this pack) | 694 | ${count('P3')} |
| Customer-facing (P1 + P2) | 156 | ${count('P1') + count('P2')} |

## Review groups

| Group | Entries | Have a draft to check | Need new human-written Kiswahili |
|---|---:|---:|---:|
${GROUPS.map(g => `| ${g} | ${n(r => r['Review group'] === g)} | ${n(r => r['Review group'] === g && r['Existing Kiswahili draft'])} | ${n(r => r['Review group'] === g && !r['Existing Kiswahili draft'])} |`).join('\n')}
| **Total** | **${rows.length}** | **${n(r => r['Existing Kiswahili draft'])}** | **${needs.length}** |

Group 1 is empty: the assistant has no greeting sentence yet. A greeting belongs to the customer conversation, which is not built (AI-3); it will need human-written Kiswahili when it is.

Suggested order: groups 2 to 6 and 10 first (the assistant's own sentences: ${n(r => r.Priority === 'P1')} entries). Groups 7 to 9 only after the English article is approved, because the English is itself a draft.

## Entries that need new human-supplied Kiswahili (${needs.length})

- **${needs.filter(r => r.Priority === 'P1').length} assistant sentences** with no Kiswahili at all:
${needs.filter(r => r.Priority === 'P1').map(r => `  - \`${r['Unique key']}\`: "${r['English wording'].replace(/\s+/g, ' ').slice(0, 150)}${r['English wording'].length > 150 ? '…' : ''}"`).join('\n')}
- **${needs.filter(r => r.Priority === 'P2').length} article fields** (title, question and answer of the 43 drafts). They are listed row by row in the workbook, filter "What the reviewer does" = "${NEEDS}". Do not translate one until its English is approved.

New this phase among the assistant sentences: ${newP1.map(r => `\`${r['Unique key'].replace('knowledge.reply.', '')}\``).join(', ')} (the payment fallbacks; their English is itself proposed wording awaiting the owner).

## Proposed glossary against the approved glossary

The approved glossary is \`docs/localization/fitflex-terminology-glossary.md\` in the parent repository. The proposals below are from the owner's brief; this pack applies none of them.

| English | Proposed | Approved glossary today | Result | What is needed |
|---|---|---|---|---|
${GLOSSARY.map(g => `| ${g.join(' | ')} |`).join('\n')}

Two proposals conflict with terms already decided (**Personal trainer**, **Membership package**). Until the owner decides, reviewers should follow the approved glossary, and flag rows where the proposed term would change the wording.

## Rules for the reviewer

- Keep every variable exactly as written (for example \`{value1}\`, \`{n}\`); the workbook's "Variables" column lists them. An entry whose Kiswahili drops or adds a variable is refused by the portal.
- Where "Singular / plural" is filled in, give the wording for one and for many.
- For each row: accept, correct or reject. A second person then approves it in the portal (Translations). Until both are recorded the entry stays pending and is not served.
- Sensitive subjects (payments, refunds, account access) are answered in English with a notice until their Kiswahili is approved; that restriction is unchanged.
`;
const OUT = { 'docs/ai/flexi-ai2d3-kiswahili-review-workbook-2026-12-27.csv': csv(HEAD, rows), 'docs/ai/flexi-ai2d3-kiswahili-review-pack-2026-12-27.md': md };
let stale = 0;
for (const [f, text] of Object.entries(OUT)) {
  const target = path.join(root, f);
  if (process.argv.includes('--check')) { if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== text) { stale += 1; console.error(`stale: ${f}`); } }
  else { fs.writeFileSync(target, text); console.log(f); }
}
if (!process.argv.includes('--check')) console.log(JSON.stringify({ rows: rows.length, needs: needs.length, groups: Object.fromEntries(GROUPS.map(g => [g.slice(0, 2).trim(), n(r => r['Review group'] === g)])) }));
process.exit(stale ? 1 : 0);
