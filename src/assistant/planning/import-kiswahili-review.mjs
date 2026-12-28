#!/usr/bin/env node
// Flexi AI-2D4 · records a Kiswahili review workbook that a human reviewer sent back.
//
//   node src/assistant/planning/import-kiswahili-review.mjs --file <returned workbook.csv> [--dry-run]
//
// What it does: for every row the reviewer filled in, checks that the row was written against TODAY's English (its
// "English source hash"), that the placeholders are intact, and records the decision and the text in
// src/assistant/planning/kiswahili-review-ledger.json. Rows that fail are listed and not recorded.
// What it never does: it approves nothing, publishes nothing, changes no sentence in the product, writes no Kiswahili
// of its own and touches no database. An earlier recorded review is kept in the record's history, never overwritten.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './knowledge-draft-source.mjs';
import { applyReturnedWorkbook } from './kiswahili-workbook.mjs';
import { FILES, parseCsv } from './build-kiswahili-ai2d4-pack.mjs';

const arg = name => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : null; };
const file = arg('--file');
if (!file) { console.error('usage: node src/assistant/planning/import-kiswahili-review.mjs --file <returned workbook.csv> [--dry-run]'); process.exit(2); }
const ledgerPath = path.join(ROOT, FILES.ledger);
const result = applyReturnedWorkbook({
  returned: parseCsv(fs.readFileSync(path.resolve(file), 'utf8')),
  current: parseCsv(fs.readFileSync(path.join(ROOT, FILES.workbook), 'utf8')),
  ledger: JSON.parse(fs.readFileSync(ledgerPath, 'utf8')),
  recordedOn: new Date().toISOString().slice(0, 10),
});
console.log(`Recorded: ${result.recorded.length}. Refused: ${result.refused.length}. Left blank by the reviewer: ${result.untouched}.`);
for (const r of result.refused) console.log(`  refused ${r.key}: ${r.reason}`);
if (process.argv.includes('--dry-run')) console.log('Dry run: nothing was written.');
else if (result.recorded.length) { fs.writeFileSync(ledgerPath, `${JSON.stringify(result.ledger, null, 1)}\n`); console.log('Now run: node src/assistant/planning/build-kiswahili-ai2d4-pack.mjs'); }
process.exit(result.refused.length ? 1 : 0);
