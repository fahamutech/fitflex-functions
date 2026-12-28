#!/usr/bin/env node
// Flexi AI-2D4 · the consolidated 43-article business review pack and the article approval dependency matrix.
//   docs/ai/flexi-ai2d4-knowledge-review-pack-2026-12-27.md    for the business owners: the decisions first, then every article
//   docs/ai/flexi-ai2d4-knowledge-review-pack-2026-12-27.csv   the same articles as rows, with empty reviewer columns
//   docs/ai/flexi-ai2d4-article-dependency-matrix-2026-12-27.csv   what each article needs before it could be served
// Wording comes from currentDrafts() (the latest revision of each draft), never from a first-batch file.
// Run: node src/assistant/planning/build-knowledge-review-pack.mjs [--check]
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, currentDrafts } from './knowledge-draft-source.mjs';
import { ARTICLES, CLASSES, DECISIONS, NO_OPEN, PRODUCT_NAME } from './knowledge-review-decisions.mjs';
import { PRODUCT_REGISTER, confirmationOf } from '../product-availability.mjs';

const BASE = 'docs/ai/flexi-ai2d4-knowledge-review-pack-2026-12-27';
export const MATRIX = 'docs/ai/flexi-ai2d4-article-dependency-matrix-2026-12-27.csv';
const csvCell = v => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const toCsv = (head, rows) => `${[head, ...rows.map(r => head.map(h => r[h] ?? ''))].map(r => r.map(csvCell).join(',')).join('\n')}\n`;

export function build() {
  const drafts = currentDrafts();
  const byKey = new Map(drafts.map(a => [a.articleKey, a]));
  for (const a of drafts) if (!ARTICLES[a.articleKey]) throw new Error(`no review class for ${a.articleKey}`);
  for (const k of Object.keys(ARTICLES)) if (!byKey.has(k)) throw new Error(`${k} is classified but is not a draft`);
  const ids = new Set(DECISIONS.map(d => d.id));
  const info = a => { const [cls, decisions] = ARTICLES[a.articleKey]; for (const d of decisions) if (!ids.has(d)) throw new Error(`${a.articleKey}: unknown decision ${d}`); return { classes: [...cls], main: cls[0], decisions }; };
  // Every article with an open point waits for a decision; the seven without one wait for none.
  for (const a of drafts) { const open = (a.openPoints ?? []).length > 0; const has = info(a).decisions.length > 0; if (open !== has) throw new Error(`${a.articleKey}: open points and decisions disagree`); if (!open && !NO_OPEN[a.articleKey]) throw new Error(`${a.articleKey}: no finding for an article with no open point`); }
  const waiting = d => drafts.filter(a => info(a).decisions.includes(d.id));
  for (const d of DECISIONS) if (!waiting(d).length) throw new Error(`${d.id} covers no article`);
  const enhanced = a => a.sensitivity !== 'public';
  const product = a => PRODUCT_REGISTER[a.productKey];
  const needs = (a) => {
    const i = info(a); const p = product(a); const c = confirmationOf(p);
    return {
      editorial: 'Required', product: i.classes.includes('B') ? 'Required' : '', commercial: i.classes.includes('C') || enhanced(a) ? 'Required' : '', operational: i.classes.includes('D') ? 'Required' : '',
      financeLegal: i.classes.includes('E') ? 'Required' : '', gymUat: i.classes.includes('F') ? 'Required' : '',
      approval: enhanced(a) ? 'Enhanced: verified source, a publisher who is not the author, a named commercial approver' : 'Standard: author and a different reviewer',
      register: enhanced(a) ? `${PRODUCT_NAME[a.productKey]} must be confirmed for Flexi, with a separate commercial confirmation (today: ${c.status})` : (p.classification === 'LIVE' ? 'None beyond the product being live' : `Product is ${p.classification.toLowerCase()} today`),
      switches: [...new Set([...(a.requiredFlags ?? []), ...(p.controls ?? [])])].join(', ') || 'None',
      audience: a.audience === 'roles' ? `Signed in as ${a.authorisedRoles.join(' or ').replace(/_/g, ' ')}` : 'Anyone',
    };
  };
  const count = c => drafts.filter(a => info(a).main === c).length;
  const sevenKeys = drafts.filter(a => !info(a).decisions.length).map(a => a.articleKey);
  const list = keys => keys.map(k => `\`${k}\``).join(', ');
  const block = (a) => {
    const i = info(a); const n = needs(a);
    return `### ${a.number} · ${a.en.question}

${a.en.answer.split('\n').map(l => `> ${l}`).join('\n')}

| | |
|---|---|
| Article key | \`${a.articleKey}\` |
| Product, audience | ${PRODUCT_NAME[a.productKey]} · ${n.audience} |
| Review needed | ${i.classes.map(c => `${c} ${CLASSES[c]}`).join(' · ')} |
| Waits for | ${i.decisions.length ? i.decisions.join(', ') : `No decision. ${NO_OPEN[a.articleKey].needs}`} |
| Approval route | ${n.approval} |
| Wording version | ${a.draftVersion.ref} |
| Reviewer decision | Approve / Amend / Hold: ______ |
`;
  };
  const md = `# Flexi · the 43 proposed articles, consolidated for business review (AI-2D4)

Prepared 2026-12-27 by \`src/assistant/planning/build-knowledge-review-pack.mjs\`. **Every article is a draft. None is approved or published, and none can reach a customer: there is no customer channel.** This pack replaces the AI-2D3 review pack. The wording is the latest revision of each draft, checked against every other export by the translation reconciliation.

## How to use this pack

1. Take the eleven decisions in section 2. Each names its owner, the articles that wait for it, the wording recommended, and exactly what is asked.
2. For the seven articles in section 3, read the finding before treating them as ready.
3. Section 4 holds every article in full, for the reviewer's decision.

Kiswahili: none of these articles has a Kiswahili text. Each needs a human translation and a native review, whatever is decided here.

## 1. The 43 by the main review each needs

| Class | Articles | Which |
|---|---:|---|
${Object.entries(CLASSES).map(([c, name]) => `| ${c} · ${name} | ${count(c)} | ${list(drafts.filter(a => info(a).main === c).map(a => a.articleKey))} |`).join('\n')}
| **Total** | **${drafts.length}** | |

An article can need more than one kind of review; the table counts each once, under its main one. Section 4 and the dependency matrix (\`${path.basename(MATRIX)}\`) show all of them. Further review an article also needs, beyond its main class: ${Object.keys(CLASSES).map(c => `${c} ${drafts.filter(a => info(a).classes.slice(1).includes(c)).length}`).join(', ')}.

## 2. Eleven decisions cover the 36 articles that have an open question

${DECISIONS.map(d => `### ${d.id} · ${d.title}

| | |
|---|---|
| Owner | ${d.owner} |
| Kind | ${d.cls} · ${CLASSES[d.cls]} |
| Articles waiting (${waiting(d).length}) | ${list(waiting(d).map(a => a.articleKey))} |
| **Decision required** | ${d.decision} |
| Recommended | ${d.recommended} |
| If the answer is no | ${d.ifNot} |
| Decision | ______ · by ______ · on ______ |
`).join('\n')}
### Order suggested

RD-03 and RD-04 first: they hold the commercially sensitive articles and take the longest. RD-06 needs a visit to a gym (see the physical gym UAT checklist). RD-01, RD-02, RD-05 and RD-07 are short confirmations that between them release the largest number of general articles.

## 3. The seven articles with no open business question

They were reviewed again for whether their evidence is really enough. **This is a finding for the reviewer, not an approval.** All seven share one limit: their evidence is the app's own English wording at fitflexmobile main 5e3dda5, re-read on 2026-12-27. Nobody has yet verified a source for them in the knowledge base (the verified-source field is empty), and none has been checked on a device for this purpose.

| Article | Evidence enough for editorial review? | Finding | What it still needs |
|---|---|---|---|
${sevenKeys.map(k => `| \`${k}\` | ${NO_OPEN[k].enough ? 'Yes' : '**No**'} | ${NO_OPEN[k].finding} | ${NO_OPEN[k].needs} |`).join('\n')}

Result: ${sevenKeys.filter(k => NO_OPEN[k].enough).length} of the seven can go to standard editorial review as they are; ${sevenKeys.filter(k => !NO_OPEN[k].enough).length} cannot (${list(sevenKeys.filter(k => !NO_OPEN[k].enough))}).

## 4. Every article

${drafts.map(block).join('\n')}`;
  const HEAD = ['FAQ ID', 'Article key', 'Product', 'Audience', 'Primary question', 'Proposed final English answer', 'Wording version', 'Main review class', 'All review classes', 'Decisions it waits for', 'Approval route', 'Reviewer decision', 'Reviewer comment'];
  const csv = toCsv(HEAD, drafts.map((a) => { const i = info(a); const n = needs(a); return { 'FAQ ID': a.number, 'Article key': a.articleKey, Product: PRODUCT_NAME[a.productKey], Audience: n.audience, 'Primary question': a.en.question, 'Proposed final English answer': a.en.answer,
    'Wording version': a.draftVersion.ref, 'Main review class': `${i.main} ${CLASSES[i.main]}`, 'All review classes': i.classes.join(' '), 'Decisions it waits for': i.decisions.join(' ') || 'None', 'Approval route': n.approval }; }));
  const MHEAD = ['FAQ ID', 'Article key', 'Product', 'A Editorial review', 'B Product confirmation', 'C Commercial confirmation', 'D Operational verification', 'E Finance or legal review', 'F Physical gym UAT', 'Decisions it waits for', 'Article approval', 'Product register', 'Switches that must be on', 'Who may see it', 'Native Kiswahili', 'Status today'];
  const matrix = toCsv(MHEAD, drafts.map((a) => { const i = info(a); const n = needs(a); return { 'FAQ ID': a.number, 'Article key': a.articleKey, Product: PRODUCT_NAME[a.productKey], 'A Editorial review': n.editorial, 'B Product confirmation': n.product, 'C Commercial confirmation': n.commercial,
    'D Operational verification': n.operational, 'E Finance or legal review': n.financeLegal, 'F Physical gym UAT': n.gymUat, 'Decisions it waits for': i.decisions.join(' ') || 'None', 'Article approval': n.approval, 'Product register': n.register, 'Switches that must be on': n.switches,
    'Who may see it': n.audience, 'Native Kiswahili': 'Required: none supplied', 'Status today': 'Draft. Not approved. Not published.' }; }));
  return { out: { [`${BASE}.md`]: md, [`${BASE}.csv`]: csv, [MATRIX]: matrix }, counts: Object.fromEntries(Object.keys(CLASSES).map(c => [c, count(c)])), seven: sevenKeys, decisions: DECISIONS.length, waiting: drafts.filter(a => info(a).decisions.length).length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(ROOT, 'src/assistant/planning/build-knowledge-review-pack.mjs')) {
  const check = process.argv.includes('--check'); const { out, ...summary } = build(); let bad = 0;
  for (const [f, text] of Object.entries(out)) {
    const file = path.join(ROOT, f);
    if (check) { if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) { bad += 1; console.error(`stale: ${f}`); } } else fs.writeFileSync(file, text);
  }
  if (!check) console.log(JSON.stringify(summary));
  process.exit(bad ? 1 : 0);
}
