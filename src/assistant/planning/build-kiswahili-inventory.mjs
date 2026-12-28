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

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const arg = (name, fallback = null) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : fallback; };
const portal = arg('--portal');
const outDir = path.resolve(root, arg('--out', 'docs/ai'));
const PLACEHOLDER = /^\s*\[SW[ _]PENDING[^\]]*\]/i;

// The owner's proposed terms (brief of 27 Dec 2026) beside what the approved glossary says today
// (docs/localization/fitflex-terminology-glossary.md in the parent repository). A proposal, not a decision.
const TERMS = [
  [/\bmembership\b/i, 'Membership: Uanachama (owner proposal; same as the glossary)'],
  [/\bsubscription( package)?\b/i, 'Subscription package: Kifurushi (owner proposal; the glossary has mpango / kujiunga for "subscription" and lists kifurushi as an alternative for "pass": to be decided)'],
  [/\btraining plan\b/i, 'Training plan: Mpango wa mazoezi (owner proposal)'],
  [/\bgym pass\b/i, 'Gym pass: Pasi ya gym (owner proposal)'],
  [/\bpass(es)?\b/i, 'Pass: pasi (glossary); "Pasi ya gym" proposed for a gym pass'],
  [/\bplan\b/i, 'Plan: mpango (glossary)'],
];
const rows = [];
const add = (priority, group, key, en, sw, context) => {
  const draft = sw && !PLACEHOLDER.test(sw) ? sw : '';
  const variables = [...new Set((en.match(/\{[A-Za-z0-9_]+\}/g) ?? []))].join(' ');
  const plural = /\{(n|count|total|used|left|days|visits)\}/i.test(en) || /\(s\)/.test(en) ? 'Check: the wording changes with the number; give the form for 1 and for many' : '';
  rows.push({ key, priority, group, en, draft, terminology: TERMS.filter(([re]) => re.test(en)).map(([, t]) => t).join(' | '), context, variables, plural, decision: '', corrected: '', status: sw ? 'pending_native_review' : 'awaiting_translation' });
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
const drafts = JSON.parse(fs.readFileSync(path.join(root, 'docs/ai/knowledge-drafts/flexi-knowledge-drafts-batch-1.json'), 'utf8')).articles;
for (const a of drafts) for (const field of ['title', 'question', 'answer']) add('P2', 'Customer knowledge article (proposed draft, batch 1)', `article.${a.articleKey}.${field}`, a.en[field], '', `Article ${a.number} for ${a.audience === 'roles' ? a.authorisedRoles.join(', ') : 'everyone'}; English is itself a draft, so translate only after it is approved`);
let portalCount = null;
if (portal) {
  const text = fs.readFileSync(path.join(portal, 'src/lib/i18n-assistant-knowledge.ts'), 'utf8');
  const body = text.slice(text.indexOf('const en = {') + 'const en = '.length, text.indexOf('} as const;') + 1);
  const en = new Function(`return (${body});`)();
  portalCount = Object.keys(en).length;
  for (const [k, v] of Object.entries(en)) add('P3', 'Staff portal (internal)', `portal.${k}`, v, `[SW pending review] ${v}`, 'Seen by FitFlex staff only, in the AI Assistant area of the portal');
}
const HEAD = ['Unique key', 'Priority', 'Group', 'English source', 'Existing Kiswahili draft', 'Proposed terminology', 'Context', 'Variables', 'Singular / plural requirements', 'Reviewer decision', 'Corrected wording', 'Approval status'];
const cell = v => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const csv = [HEAD, ...rows.map(r => [r.key, r.priority, r.group, r.en, r.draft, r.terminology, r.context, r.variables, r.plural, r.decision, r.corrected, r.status])].map(line => line.map(cell).join(',')).join('\n') + '\n';
if (new Set(rows.map(r => r.key)).size !== rows.length) throw new Error('a key appears twice');
fs.writeFileSync(path.join(outDir, 'flexi-kiswahili-review-inventory-2026-12-27.csv'), csv);
const by = f => rows.reduce((m, r) => { const k = f(r); m[k] = (m[k] ?? 0) + 1; return m; }, {});
console.log(JSON.stringify({ total: rows.length, byPriority: by(r => r.priority), byStatus: by(r => r.status), withExistingDraft: rows.filter(r => r.draft).length, portalStrings: portalCount, withTerminologyNote: rows.filter(r => r.terminology).length, pluralChecks: rows.filter(r => r.plural).length }));
