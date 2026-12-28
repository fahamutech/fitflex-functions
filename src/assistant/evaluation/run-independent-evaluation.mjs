#!/usr/bin/env node
// Flexi AI-2D4 · the reviewer's set: import, freeze, run. See docs/ai/flexi-ai2d4-independent-evaluation-procedure-2026-12-27.md.
//   node src/assistant/evaluation/run-independent-evaluation.mjs import <filled.csv>
//   node src/assistant/evaluation/run-independent-evaluation.mjs freeze <filled.csv> --rules <commit> --on <yyyy-mm-dd>
//   node src/assistant/evaluation/run-independent-evaluation.mjs run    <filled.csv> --rules <commit> --on <yyyy-mm-dd> [--rehearsal]
// The freeze record is written beside the filled file as <filled>.freeze.json; a run writes <filled>.run-<n>.csv.
// `run` asks the retrieval rules over APPROVED, PUBLISHED knowledge supplied as --rows <export.json>. With --rehearsal it
// uses the drafts as if approved, to rehearse the procedure only: a rehearsal is never a result and is labelled so.
import fs from 'node:fs';
import { parseCsv, toCsv } from '../planning/build-kiswahili-ai2d4-pack.mjs';
import { currentDrafts } from '../planning/knowledge-draft-source.mjs';
import { decide } from '../knowledge/retrieval-rules.mjs';
import { customerReply } from '../knowledge/knowledge-copy.mjs';
import { PRODUCT_REGISTER } from '../product-availability.mjs';
import { fixtureRow, openRegister } from './real-draft-evaluation.mjs';
import { TEMPLATE_COLUMNS, importReviewerRows, freeze, execute, reviewerDataInReplies } from './independent-evaluation.mjs';

const [, , command, file] = process.argv;
const arg = n => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : null; };
if (!['import', 'freeze', 'run'].includes(command) || !file) { console.error('usage: run-independent-evaluation.mjs import|freeze|run <filled.csv> [--rules <commit>] [--on <date>] [--rows <export.json> | --rehearsal]'); process.exit(2); }
const drafts = currentDrafts();
const rows = parseCsv(fs.readFileSync(file, 'utf8'));
const imported = importReviewerRows(rows, drafts.map(a => a.articleKey));
console.log(JSON.stringify({ held: imported.held, complete: imported.complete, problems: imported.problems.length }));
for (const p of imported.problems) console.error(`problem: ${p}`);
if (command === 'import') process.exit(imported.problems.length ? 1 : 0);
const recordFile = `${file}.freeze.json`;
if (command === 'freeze') {
  if (fs.existsSync(recordFile)) { console.error('this set is already frozen; a frozen set is not frozen again'); process.exit(1); }
  fs.writeFileSync(recordFile, `${JSON.stringify(freeze(imported, { frozenOn: arg('--on'), rulesRef: arg('--rules') }), null, 1)}\n`);
  console.log(`frozen: ${recordFile}`); process.exit(0);
}
const record = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
const rehearsal = process.argv.includes('--rehearsal');
if (!rehearsal && !arg('--rows')) { console.error('a run needs --rows <export of approved, published articles>, or --rehearsal'); process.exit(2); }
const kb = rehearsal ? drafts.map(a => fixtureRow(a, { published: true })) : JSON.parse(fs.readFileSync(arg('--rows'), 'utf8'));
const context = rehearsal ? { environment: 'test', runtime: {}, register: openRegister(drafts) } : { environment: 'production', runtime: {}, register: PRODUCT_REGISTER };
const ask = ({ text, language, role }) => {
  const c = decide({ rows: kb, query: text, locale: language === 'sw' ? 'sw' : 'en', session: role ? { sub: 'evaluation', userType: role } : null, context, now: new Date() }).customer;
  const said = customerReply(c);
  return { kind: c.kind, shown: [c.article?.articleKey, ...(c.options ?? []).map(o => o.articleKey)].filter(Boolean), text: said.text, notice: said.notice };
};
const run = execute({ scenarios: imported.scenarios, record, ask, rulesRef: arg('--rules'), executedOn: arg('--on') });
const leaks = reviewerDataInReplies(run.results);
if (leaks.length) { console.error(`reviewer data found in ${leaks.length} replies; nothing was written`); process.exit(1); }
const byId = new Map(run.results.map(r => [r.scenario.id, r.seen]));
const filled = rows.map((r) => { const seen = byId.get(String(r[TEMPLATE_COLUMNS[0]]).trim()); return seen ? { ...r, [TEMPLATE_COLUMNS[11]]: `[${seen.kind}${seen.shown.length ? `: ${seen.shown.join(', ')}` : ''}] ${seen.text ?? ''}` } : r; });
const out = `${file}.${rehearsal ? 'rehearsal' : `run-${run.record.executions.length}`}.csv`;
fs.writeFileSync(out, toCsv(TEMPLATE_COLUMNS, filled));
if (!rehearsal) fs.writeFileSync(recordFile, `${JSON.stringify(run.record, null, 1)}\n`);
console.log(JSON.stringify({ label: rehearsal ? 'rehearsal (not a result)' : run.label, replies: run.results.length, written: out }));
