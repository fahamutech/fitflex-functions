#!/usr/bin/env node
// Flexi AI-2D1 · the Kiswahili review inventory, as a sheet a native reviewer can fill in.
//   node src/assistant/planning/build-kiswahili-inventory.mjs --portal <path to fitflex-portal checkout> [--out docs/ai]
// Reads the strings where they live (nothing is copied by hand) and writes one CSV row per string. It writes NO
// Kiswahili: an existing draft is copied as it stands, a missing one stays empty, and every row keeps the status it
// had (pending_native_review), or awaiting_translation where no Kiswahili exists at all.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as assistantCopy from '../copy.mjs';
import { KNOWLEDGE_COPY } from '../knowledge/knowledge-copy.mjs';
import { TERM_NOTES } from './kiswahili-terminology.mjs';
import { currentDrafts, fieldHash, ARTICLE_FIELDS } from './knowledge-draft-source.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const arg = (name, fallback = null) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : fallback; };
const portal = arg('--portal');
const outDir = path.resolve(root, arg('--out', 'docs/ai'));
const PLACEHOLDER = /^\s*\[SW[ _]PENDING[^\]]*\]/i;

// The owner's working review direction for terminology (AI-2D4 brief §5), kept in kiswahili-terminology.mjs. A
// direction for the native reviewer, not an approval: this file writes no Kiswahili.
const TERMS = TERM_NOTES;
const rows = [];
const add = (priority, group, key, en, sw, context, version = 'code') => {
  const draft = sw && !PLACEHOLDER.test(sw) ? sw : '';
  const variables = [...new Set((en.match(/\{[A-Za-z0-9_]+\}/g) ?? []))].join(' ');
  const plural = /\{(n|count|total|used|left|days|visits)\}/i.test(en) || /\(s\)/.test(en) ? 'Check: the wording changes with the number; give the form for 1 and for many' : '';
  rows.push({ key, priority, group, en, draft, terminology: TERMS.filter(([re]) => re.test(en)).map(([, t]) => t).join(' | '), context, variables, plural, decision: '', corrected: '', // AI-2E (§2B): a marked placeholder is not a draft. Only an entry with real Kiswahili text waits for native review;
    // everything else waits for a person to write it. The status must never suggest text exists where it does not.
    status: draft ? 'pending_native_review' : 'awaiting_translation', version });
};
/** Every { en, sw } leaf under an object, with its dotted path. */
function leaves(node, at, out = []) {
  if (node && typeof node === 'object' && typeof node.en === 'string') out.push([at, node.en, typeof node.sw === 'string' ? node.sw : '']);
  else if (typeof node === 'function') {
    // A sentence with values in it: called with named stand-ins so the reviewer sees where each value goes.
    const stand = new Proxy({}, { get: (_, prop) => (typeof prop === 'string' ? `{${prop}}` : undefined) });
    let made = null;
    try { made = node(...Array.from({ length: Math.max(node.length, 1) }, (_, i) => (node.length > 1 ? `{value${i + 1}}` : stand))); } catch { made = null; }
    if (made && typeof made.en === 'string') out.push([at, made.en.replace(/\bundefined\b/g, '{value}'), typeof made.sw === 'string' ? made.sw.replace(/\bundefined\b/g, '{value}') : '']);
    else out.push([at, `(sentence built in code: see ${at} in the source file)`, '(see source)']);
  } else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) leaves(v, at ? `${at}.${k}` : k, out);
  return out;
}
for (const name of ['COPY', 'LABELS', 'NOTICES']) for (const [k, en, sw] of leaves(assistantCopy[name], '')) add('P1', 'Customer assistant reply (AI-1)', `assistant.${name.toLowerCase()}.${k}`, en, sw, 'Said to a customer by the assistant (switched off today)');
for (const [k, en, sw] of leaves(KNOWLEDGE_COPY, '')) add('P1', 'Customer knowledge reply (AI-2B)', `knowledge.reply.${k}`, en, sw, 'Said to a customer around a knowledge answer (switched off today)');
// AI-2D4: the article wording comes from knowledge-draft-source.mjs, which returns the LATEST intended version of every
// draft (a revision replaces the first wording). This generator used to open the first-batch file itself, so the 14
// answers changed by revision 1 reached the translation workbook in their old wording.
for (const a of currentDrafts()) for (const field of ARTICLE_FIELDS) {
  const batch1 = a.draftVersion.set === 'batch-1';
  add('P2', `Customer knowledge article (proposed draft, ${batch1 ? 'batch 1' : 'Wave 1'})`, `article.${a.articleKey}.${field}`, a.en[field], '',
    `Article ${a.number} for ${batch1 && a.audience === 'roles' ? a.authorisedRoles.join(', ') : 'everyone'}; English is itself a draft, so translate only after it is approved`, a.draftVersion.ref);
}
let portalCount = null;
if (portal) {
  const text = fs.readFileSync(path.join(portal, 'src/lib/i18n-assistant-knowledge.ts'), 'utf8');
  const body = text.slice(text.indexOf('const en = {') + 'const en = '.length, text.indexOf('} as const;') + 1);
  const en = new Function(`return (${body});`)();
  portalCount = Object.keys(en).length;
  for (const [k, v] of Object.entries(en)) add('P3', 'Staff portal (internal)', `portal.${k}`, v, `[SW pending review] ${v}`, 'Seen by FitFlex staff only, in the AI Assistant area of the portal');
}
// AI-2D3: the 850 entries of the first inventory are all kept. A key whose text has since been removed from the portal
// stays in the list, marked retired; a key whose English changed is marked for a fresh look; new keys are marked new.
const baselineFile = path.join(root, 'docs/ai/flexi-kiswahili-review-inventory-baseline-850.csv');
const parseCsv = text => { const out = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i += 1) { const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); out.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c; }
  if (cell || row.length) { row.push(cell); out.push(row); } return out.slice(1); };
if (portal && fs.existsSync(baselineFile)) {
  const base = new Map(parseCsv(fs.readFileSync(baselineFile, 'utf8')).map(r => [r[0], r]));
  if (base.size !== 850) throw new Error(`the baseline must hold 850 entries, found ${base.size}`);
  const now = new Set(rows.map(r => r.key));
  for (const r of rows) r.since = !base.has(r.key) ? 'New since the 850-entry inventory' : base.get(r.key)[3] !== r.en ? 'English changed since the 850-entry inventory: review again' : 'Unchanged';
  for (const [key, b] of base) if (!now.has(key)) rows.push({ key, priority: b[1], group: b[2], en: b[3], draft: b[4], terminology: b[5], context: b[6], variables: b[7], plural: b[8], decision: '', corrected: '', status: 'retired_text_no_longer_in_product', since: 'Retired: this text was removed from the portal; no translation is needed' });
}
const HEAD = ['Unique key', 'Priority', 'Group', 'English source', 'Existing Kiswahili draft', 'Proposed terminology', 'Context', 'Variables', 'Singular / plural requirements', 'Reviewer decision', 'Corrected wording', 'Approval status', 'Since the first inventory', 'English source version', 'English source hash'];
const cell = v => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const csv = [HEAD, ...rows.map(r => [r.key, r.priority, r.group, r.en, r.draft, r.terminology, r.context, r.variables, r.plural, r.decision, r.corrected, r.status, r.since ?? '', r.version ?? 'retired', fieldHash(r.en).slice(0, 12)])].map(line => line.map(cell).join(',')).join('\n') + '\n';
if (new Set(rows.map(r => r.key)).size !== rows.length) throw new Error('a key appears twice');
fs.writeFileSync(path.join(outDir, 'flexi-kiswahili-review-inventory-2026-12-27.csv'), csv);
const by = f => rows.reduce((m, r) => { const k = f(r); m[k] = (m[k] ?? 0) + 1; return m; }, {});
console.log(JSON.stringify({ total: rows.length, byPriority: by(r => r.priority), byStatus: by(r => r.status), withExistingDraft: rows.filter(r => r.draft).length, portalStrings: portalCount, withTerminologyNote: rows.filter(r => r.terminology).length, pluralChecks: rows.filter(r => r.plural).length }));
