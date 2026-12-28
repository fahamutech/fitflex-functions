#!/usr/bin/env node
// Flexi AI-2D2 · validates the 850-entry Kiswahili review inventory and writes the simplified P1 + P2 review pack.
//   docs/ai/flexi-kiswahili-p1-p2-review-pack-2026-12-27.csv     156 customer-facing entries, one row each, for a native reviewer
//   docs/ai/flexi-kiswahili-reusable-text-2026-12-27.csv         identical English used under more than one key (keys are NOT merged)
//   docs/ai/flexi-kiswahili-inventory-analysis-2026-12-27.md     counts, variables, singular/plural, terminology and context findings
// NOTHING here writes Kiswahili. "Existing Kiswahili draft" is copied from the code as it stands; a missing draft stays
// missing. No entry is approved by this script and none becomes customer-eligible.
// Run: node src/assistant/planning/build-kiswahili-review-pack.mjs [--check]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COPY } from '../copy.mjs';
import { fieldHash } from './knowledge-draft-source.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const INVENTORY = 'docs/ai/flexi-kiswahili-review-inventory-2026-12-27.csv';
const parse = text => { // RFC 4180
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows; return body.filter(r => r.length === head.length).map(r => Object.fromEntries(head.map((h, i) => [h, r[i]])));
};
const csv = (head, rows) => [head, ...rows.map(r => head.map(h => r[h] ?? ''))].map(r => r.map(v => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))).join(',')).join('\n') + '\n';
const all = parse(fs.readFileSync(path.join(root, INVENTORY), 'utf8'));

// ── validation: the inventory is preserved exactly ──
const count = p => all.filter(r => r.Priority === p).length;
const problems = [];
// AI-2D3: the first inventory's 850 keys are all still present (12 retired portal labels stay listed); 100 are new:
// 7 payment sentences (P1), the 36 fields of the 12 Wave 1 drafts (P2) and 62 portal labels (P3).
const baselineKeys = parse(fs.readFileSync(path.join(root, 'docs/ai/flexi-kiswahili-review-inventory-baseline-850.csv'), 'utf8')).map(r => r['Unique key']);
const have = new Set(all.map(r => r['Unique key']));
const lost = baselineKeys.filter(k => !have.has(k));
if (baselineKeys.length !== 850 || lost.length) problems.push(`the 850 first-inventory keys must all be present; missing ${lost.length}`);
// AI-2E: 11 proposed sentences for sensitive requests were added (P1), so 955 became 966 and P1 70 became 81.
if (all.length !== 966) problems.push(`expected 966 entries, found ${all.length}`);
if (count('P1') !== 81 || count('P2') !== 129 || count('P3') !== 756) problems.push(`expected P1 81 / P2 129 / P3 756, found ${count('P1')} / ${count('P2')} / ${count('P3')}`);
if (new Set(all.map(r => r['Unique key'])).size !== all.length) problems.push('unique keys are not unique');
if (all.some(r => /approved$/.test(r['Approval status']) && !/pending|awaiting/.test(r['Approval status']))) problems.push('an entry is marked approved');
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }

// ── sentences built in code: read both languages from the code, with named placeholders ──
const at = key => key.replace(/^assistant\.copy\./, '').split('.').reduce((o, k) => (o == null ? o : o[k]), COPY);
const builtInCode = key => {
  const fn = at(key); if (typeof fn !== 'function') return null;
  const call = (...a) => { try { const v = fn(...a); return v && typeof v.en === 'string' ? v : null; } catch { return null; } };
  const named = call('{value1}', '{value2}'); if (!named) return null;
  const one = call(1, '{value2}'); const two = call(2, '{value2}');
  const strip = s => s.replace(/\b[12]\b/g, '#');
  const plural = Boolean(one && two && strip(one.en) !== strip(two.en));
  return { en: plural ? `${one.en.trim()}  ||  ${two.en.trim()}` : named.en.trim(), sw: plural ? `${one.sw.trim()}  ||  ${two.sw.trim()}` : named.sw.trim(),
    plural, swHasPlural: Boolean(one && two && strip(one.sw) !== strip(two.sw)) };
};
const vars = s => [...new Set((s.match(/\{[A-Za-z0-9_]+\}/g) ?? []))].sort();
const REVISED = (() => { try { return new Set(JSON.parse(fs.readFileSync(path.join(root, 'docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1-revision-1.json'), 'utf8')).articles.filter(a => a.revision.changed).map(a => a.articleKey)); } catch { return new Set(); } })();

const pack = []; const findings = { plural: [], variableMismatch: [], unresolved: [], noDraft: 0, underRevision: 0 };
for (const r of all.filter(x => x.Priority !== 'P3')) {
  let en = r['English source']; let sw = r['Existing Kiswahili draft']; let pluralNote = r['Singular / plural requirements'];
  if (/built in code/.test(en) || (r.Priority === 'P1' && typeof at(r['Unique key']) === 'function')) {
    const b = builtInCode(r['Unique key']);
    if (b) { en = b.en; sw = b.sw; if (b.plural) { pluralNote = `English has a singular and a plural form (shown as "one || many"). ${b.swHasPlural ? 'The Kiswahili draft also has two forms.' : 'The Kiswahili draft uses ONE form for both: reviewer to confirm that it reads correctly for 1 and for many.'}`; findings.plural.push(r['Unique key']); } }
    else findings.unresolved.push(r['Unique key']);
  }
  const ve = vars(en); const vs = vars(sw);
  if (sw && !/^\(see source\)$/.test(sw) && ve.join() !== vs.join()) findings.variableMismatch.push(`${r['Unique key']}: English ${ve.join(' ') || 'none'} / Kiswahili ${vs.join(' ') || 'none'}`);
  const article = r['Unique key'].match(/^article\.([^.]+)\.(answer|title|question)$/);
  const underRevision = Boolean(article && article[2] === 'answer' && REVISED.has(article[1]));
  if (underRevision) findings.underRevision += 1;
  if (!sw) findings.noDraft += 1;
  pack.push({
    'Unique key': r['Unique key'], Priority: r.Priority, 'English wording': en, 'Existing Kiswahili draft': sw || '(none: to be supplied by a human translator)',
    Context: r.Context + (underRevision ? ' · This English is the revision 1 wording (it replaced the first draft). It is proposed, not approved: translate only after the English is approved' : ''),
    Variables: ve.join(' ') || 'none', 'Singular / plural': pluralNote || 'none', Terminology: r['Proposed terminology'] || '',
    'Reviewer decision (accept / correct / reject)': '', 'Corrected text': '', 'Approval status': r['Approval status'],
    // AI-2D4: which English this row was exported from. For a sentence built in code the hash is of the sentence as shown here.
    'English source version': r['English source version'] ?? '', 'English source hash': fieldHash(en).slice(0, 12),
  });
}
// ── repeated English across the whole inventory (keys stay separate) ──
const groups = new Map();
for (const r of all) { const k = r['English source'].trim().toLowerCase(); if (!k || /built in code/.test(k)) continue; (groups.get(k) ?? groups.set(k, []).get(k)).push(r); }
const reuse = [...groups.values()].filter(g => g.length > 1).sort((a, b) => b.length - a.length);
const reuseRows = reuse.flatMap((g, i) => {
  const drafts = new Set(g.map(r => r['Existing Kiswahili draft']).filter(Boolean)); const contexts = new Set(g.map(r => r.Group));
  return g.map(r => ({ 'Reuse group': `R${String(i + 1).padStart(3, '0')}`, 'Keys in group': g.length, 'Unique key': r['Unique key'], Priority: r.Priority, 'English source': r['English source'],
    'Existing Kiswahili draft': r['Existing Kiswahili draft'], Context: r.Context,
    Finding: drafts.size > 1 ? 'CONFLICT: the same English has different Kiswahili drafts' : contexts.size > 1 ? 'Same English in different places: check that one translation suits both' : 'Reusable: one reviewed translation can serve every key in the group' }));
});
const conflicts = reuse.filter(g => new Set(g.map(r => r['Existing Kiswahili draft']).filter(Boolean)).size > 1);
const crossContext = reuse.filter(g => new Set(g.map(r => r.Group)).size > 1);
const shortLabels = all.filter(r => r['English source'].trim().split(/\s+/).length <= 2 && !/built in code/.test(r['English source'])).length;
const terms = {};
for (const r of all) for (const t of (r['Proposed terminology'] || '').split(' | ').filter(Boolean)) terms[t] = (terms[t] ?? 0) + 1;
const packVars = pack.filter(p => p.Variables !== 'none');

const md = `# Flexi · Kiswahili inventory: validation and review guide

Prepared 2026-12-27 from \`${INVENTORY}\` by \`src/assistant/planning/build-kiswahili-review-pack.mjs\`.

**No Kiswahili was written, corrected or approved in this work.** Project rule 11 keeps translation with people: every draft shown is copied from the code as it stands, and an entry with no draft is left empty for a human translator. Nothing unreviewed can reach a customer: the customer assistant is off, and a Kiswahili text is served only after a second person approves it.

## 1. The inventory is intact

| | Entries |
|---|---:|
| Total | ${all.length} |
| P1 · sentences the assistant itself says | ${count('P1')} |
| P2 · the 43 proposed articles: 31 from batch 1 and 12 from Wave 1 (title, question, answer) | ${count('P2')} |
| P3 · staff portal labels (internal) | ${count('P3')} |
| Unique keys | ${new Set(all.map(r => r['Unique key'])).size} |
| Marked approved | 0 |

## 2. Review pack for P1 and P2 (${pack.length} entries)

\`docs/ai/flexi-kiswahili-p1-p2-review-pack-2026-12-27.csv\` opens in Excel or Google Sheets. One row per entry: unique key, English wording, existing Kiswahili draft, context, variables, singular/plural, terminology, then three columns for the reviewer (decision, corrected text, approval status).

| | Entries |
|---|---:|
| With an existing Kiswahili draft to check (P1) | ${pack.length - findings.noDraft} |
| With no draft: to be supplied by a human translator (P2) | ${findings.noDraft} |
| P2 answers shown in their revision 1 wording (the first wording is superseded; translate only after the English is approved) | ${findings.underRevision} |
| With variables | ${packVars.length} |
| With a singular and a plural form in English | ${findings.plural.length} |

Order of work suggested: P1 first (short, already drafted, reused in every reply), then P2 once the English of each article is approved.

## 3. Variables

A variable such as \`{value1}\` is replaced by a name, a number or a date when the sentence is shown. It must appear in the Kiswahili exactly as written, and may move within the sentence.

${packVars.map(p => `- \`${p['Unique key']}\`: ${p.Variables}`).join('\n') || 'None.'}

Sentences built in code were read from the code with their placeholders so the reviewer sees the full sentence${findings.unresolved.length ? `. Not resolved automatically (see the source file): ${findings.unresolved.map(k => `\`${k}\``).join(', ')}` : ''}.

${findings.variableMismatch.length ? `**Variables that differ between English and the Kiswahili draft (to check):**\n\n${findings.variableMismatch.map(v => `- ${v}`).join('\n')}` : 'No entry has a variable in one language and not in the other.'}

## 4. Singular and plural

${findings.plural.map(k => `- \`${k}\``).join('\n') || 'None found.'}

For each of these the pack shows the English for one and for many, and says whether the Kiswahili draft has one form or two. The reviewer decides whether one Kiswahili form is right for both.

## 5. Repeated text (keys are kept, nothing is merged)

${reuse.length} English wordings are used under more than one key (${reuse.reduce((n, g) => n + g.length, 0)} keys in all). They are listed in \`docs/ai/flexi-kiswahili-reusable-text-2026-12-27.csv\` so one reviewed translation can be reused. Every key stays in the inventory.

| Finding | Groups |
|---|---:|
| Same English with different Kiswahili drafts (a conflict to settle) | ${conflicts.length} |
| Same English in different places (customer reply and staff screen, for example) | ${crossContext.length} |
| Straightforward reuse | ${reuse.length - new Set([...conflicts, ...crossContext]).size} |

${conflicts.length ? `Conflicts:\n\n${conflicts.map(g => `- "${g[0]['English source']}": ${[...new Set(g.map(r => r['Existing Kiswahili draft']).filter(Boolean))].map(d => `"${d}"`).join(' / ')} (${g.map(r => `\`${r['Unique key']}\``).join(', ')})`).join('\n')}` : ''}

## 6. Terminology

Terms already decided in the glossary are noted on the entries that use them:

${Object.entries(terms).map(([t, n]) => `- ${t}: ${n} entries`).join('\n')}

Open terminology points for the reviewer (no wording is proposed here):

- "Gym" is kept as "gym" in the existing drafts. Confirm.
- A FitFlex pass and a gym's own pass need to stay distinguishable in Kiswahili; "Pasi ya gym" is a proposal on the entries concerned, not a decision.
- "Plan" and "pass" are both used in English for a member's entitlement. Confirm that the Kiswahili keeps them apart in the same way.

## 7. Context differences

${shortLabels} entries are one or two words long (labels and buttons). A short label can need a different Kiswahili word from the same English inside a sentence, so the Context column says where each one is shown. P3 (staff portal) is internal and can follow after P1 and P2.

## 8. What a reviewer returns

For each row: accept, correct or reject; the corrected text where needed. A second person then approves it in the portal. Until both steps are recorded the entry stays "pending native review" and is not served.
`;
const out = {
  'docs/ai/flexi-kiswahili-p1-p2-review-pack-2026-12-27.csv': csv(Object.keys(pack[0]), pack),
  'docs/ai/flexi-kiswahili-reusable-text-2026-12-27.csv': csv(Object.keys(reuseRows[0]), reuseRows),
  'docs/ai/flexi-kiswahili-inventory-analysis-2026-12-27.md': md,
};
let stale = 0;
for (const [rel, text] of Object.entries(out)) {
  const p = path.join(root, rel);
  if (process.argv.includes('--check')) { if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== text) { stale += 1; console.error(`stale: ${rel}`); } }
  else { fs.writeFileSync(p, text); console.log(rel); }
}
if (!process.argv.includes('--check')) console.log(JSON.stringify({ pack: pack.length, noDraft: findings.noDraft, underRevision: findings.underRevision, plural: findings.plural, unresolved: findings.unresolved, mismatch: findings.variableMismatch, reuse: reuse.length, conflicts: conflicts.length, crossContext: crossContext.length }));
process.exit(stale ? 1 : 0);
