#!/usr/bin/env node
// Flexi AI-2D4 · runs the engineering questions against the real draft wording with ONE revision of the rules and
// writes the result as JSON. Used to record a "before" (older rules, from another checkout) beside the "after".
//   node src/assistant/evaluation/run-real-draft-evaluation.mjs --label "AI-2D3 rules" --out <file.json> [--rules <path to retrieval-rules.mjs>]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { currentDrafts } from '../planning/knowledge-draft-source.mjs';
import { realDraftScenarios } from './real-draft-scenarios.mjs';
import { runEvaluation, percentile } from './real-draft-evaluation.mjs';
import { classify } from './quality-targets.mjs';

const arg = n => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : null; };
const rules = arg('--rules') ? pathToFileURL(path.resolve(arg('--rules'))).href : new URL('../knowledge/retrieval-rules.mjs', import.meta.url).href;
const { decide } = await import(rules);
const drafts = currentDrafts(); const scenarios = realDraftScenarios(drafts);
const run = mode => runEvaluation(decide, drafts, scenarios, { mode });
const open = run('as_if_approved'); const real = run('real_state');
const times = open.map(r => r.ms);
const out = { label: arg('--label') ?? 'current rules', scenarios: scenarios.length,
  results: open.map(r => ({ id: r.scenario.id, kind: r.seen.kind, shown: r.seen.shown, concern: r.seen.concern, outcome: classify(r.scenario, r.seen), unpublished: r.seen.exposure.unpublished.length, restricted: r.seen.exposure.restricted.length })),
  realState: { shownAnything: real.filter(r => r.seen.shown.length).map(r => r.scenario.id) },
  latencyMs: { p50: +percentile(times, 50).toFixed(3), p95: +percentile(times, 95).toFixed(3), max: +Math.max(...times).toFixed(3) } };
if (arg('--out')) fs.writeFileSync(path.resolve(arg('--out')), `${JSON.stringify(out, null, 1)}\n`);
const by = {}; for (const r of out.results) by[r.outcome] = (by[r.outcome] ?? 0) + 1;
console.log(JSON.stringify({ label: out.label, scenarios: out.scenarios, outcomes: by, realStateShown: out.realState.shownAnything.length, latencyMs: out.latencyMs }));
