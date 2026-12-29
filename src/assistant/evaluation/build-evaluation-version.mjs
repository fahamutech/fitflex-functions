#!/usr/bin/env node
// Flexi · a VERSIONED evaluation, generated and never typed.
//   node src/assistant/evaluation/build-evaluation-version.mjs <version> [--check] [--freeze]
//
// A version is one set of rules scored on one frozen question set, compared with the recorded outcomes of the version
// before it. An earlier version's report, results and configuration hashes are never regenerated or replaced: they are
// held to their own hashes by a spec. A correction is a NEW version.
//
//   --freeze  write the configuration hashes for this version (once, when its rules are final)
//   --check   fail if the stored report or results differ from what the rules produce now
//
// Every figure comes from evaluation-metrics.mjs. Engineering evidence only: the questions were written by the
// implementing engineer. Not independent validation, not customer acceptance. No model is called.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { decide } from '../knowledge/retrieval-rules.mjs';
import { compileLexicon, ACTIVE_LEXICON } from '../knowledge/query-understanding.mjs';
import { runConversation } from '../knowledge/conversation-turn.mjs';
import { currentDrafts } from '../planning/knowledge-draft-source.mjs';
import { runEvaluation, fixtureRow, openRegister } from './real-draft-evaluation.mjs';
import { classify } from './quality-targets.mjs';
import { evaluationGroups } from './ai2e-groups.mjs';
import { summary, measures, changes, isCorrect, directError, DIRECT_ERROR, DIRECT_ERROR_NAMES, LANGUAGES, LANGUAGE_NAME, PERSONA_NAME, CORRECT } from './evaluation-metrics.mjs';
import { EVALUATION_VERSIONS, CONFIG_FILES as BASE_CONFIG_FILES, CONFIG_FILES_AI3B, CONFIG_FILES_AI3B3 } from './evaluation-versions.mjs';
import { JOURNEY_SETS as EXPECTED_JOURNEYS } from './unseen-ai3b-scenarios.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const json = rel => JSON.parse(read(rel));
const sha = text => createHash('sha256').update(text).digest('hex');
const [versionKey, ...flags] = process.argv.slice(2);
const V = EVALUATION_VERSIONS[versionKey];
if (!V) { console.error(`unknown version "${versionKey}". Known: ${Object.keys(EVALUATION_VERSIONS).join(', ')}`); process.exit(2); }
if (V.frozen) { console.error(`${versionKey} is frozen: its report and results are historical and are not regenerated.`); process.exit(2); }

const CONFIG_FILES = V.configFiles === 'ai3b3' ? CONFIG_FILES_AI3B3 : V.configFiles === 'ai3b' ? CONFIG_FILES_AI3B : BASE_CONFIG_FILES;
const PK = V.previous?.keys ?? { unseen: 'ai3aUnseen', sim: 'ai3aUnseenWithProposedLanguage', turns: 'ai3aConversationTurns' };
const hashesNow = Object.fromEntries(CONFIG_FILES.map(f => [f, sha(read(f))]));
if (flags.includes('--freeze')) {
  fs.writeFileSync(path.join(ROOT, V.config), `${JSON.stringify({ note: `The configuration ${V.name} was scored on. A spec holds these files to these hashes; changing one needs a new evaluation version.`, version: versionKey, frozenOn: V.date, supersedes: V.previous?.version ?? null, files: hashesNow }, null, 1)}\n`);
  console.log(`froze ${V.config}`);
}
const config = fs.existsSync(path.join(ROOT, V.config)) ? json(V.config) : null;
const configMatches = Boolean(config) && CONFIG_FILES.every(f => config.files[f] === hashesNow[f]);

const drafts = currentDrafts();
const proposed = compileLexicon(undefined, { includeProposed: true });
const run = (fn, scenarios) => runEvaluation(fn, drafts, scenarios).map(r => ({ scenario: r.scenario, seen: r.seen, outcome: classify(r.scenario, r.seen) }));
const withProposed = a => decide({ ...a, lexicon: proposed });
const pct = (n, d) => (d ? `${Math.floor((n * 1000) / d) / 10}%` : 'n/a');
const pctMax = (n, d) => (d ? `${Math.ceil((n * 1000) / d) / 10}%` : 'n/a');
const frac = (n, d) => (d ? `${n}/${d} (${pct(n, d)})` : 'none');
const fracMax = (n, d) => (d ? `${n}/${d} (${pctMax(n, d)})` : 'none given');
const esc = t => String(t).replace(/\|/g, '\\|');

// ── the questions, and the version before ────────────────────────────────────────────────────────────────────────────
const scenarios = V.scenarios(drafts);
const byId = new Map(scenarios.map(s => [s.id, s]));
const prev = V.previous && (fs.existsSync(path.join(ROOT, V.previous.outcomes)) || !flags.includes('--record-before')) ? json(V.previous.outcomes) : null;
const recorded = (map) => scenarios.filter(s => map[s.id]).map(s => ({ scenario: s, seen: { kind: map[s.id].kind, shown: map[s.id].shown }, outcome: map[s.id].outcome }));
const before = prev ? recorded(prev[PK.unseen]) : null;
const beforeSim = prev?.[PK.sim] ? recorded(prev[PK.sim]) : null;
const now = run(decide, scenarios);
const sim = run(withProposed, scenarios);
const S = { before: before ? summary(before, { withProposedLanguage: beforeSim }) : null, now: summary(now, { withProposedLanguage: sim, previous: before }), sim: summary(sim, { previous: beforeSim }) };
// The same questions against the drafts as they really are (none approved, none published): nothing may be shown.
const realState = runEvaluation(decide, drafts, scenarios, { mode: 'real_state' }).filter(r => r.seen.shown.length).length;

// ── questions seen in earlier phases ─────────────────────────────────────────────────────────────────────────────────
const groups = [...(V.extraGroups ?? []).map(g => ({ key: g.key, name: g.name, scenarios: g.scenarios(drafts) })), ...evaluationGroups(drafts)].filter(g => g.scenarios.length).map((g) => {
  const rs = run(decide, g.scenarios); const was = prev?.seen?.[g.key] ? g.scenarios.filter(s => prev.seen[g.key][s.id]).map(s => ({ scenario: s, seen: { kind: prev.seen[g.key][s.id].kind, shown: prev.seen[g.key][s.id].shown }, outcome: prev.seen[g.key][s.id].outcome })) : null;
  return { key: g.key, name: g.name, rs, m: measures(rs), was: was ? measures(was) : null, changes: was ? changes(was, rs) : null, text: Object.fromEntries(g.scenarios.map(s => [s.id, s.text])) };
});

// ── expectations revised by owner decision after the sets were frozen: reported BESIDE the original, replacing nothing ─
const revised = V.expectationRevisions ? V.expectationRevisions.revisions.map((rv) => {
  const g = groups.find(x => x.key === rv.group); const r = g?.rs.find(x => x.scenario.text === rv.text);
  if (!r) throw new Error(`expectation revision: "${rv.text}" is not in ${rv.group}`);
  const original = classify(r.scenario, r.seen); const after = classify({ ...r.scenario, ...rv.revised, related: r.scenario.related ?? [] }, r.seen);
  const simR = run(withProposed, [r.scenario])[0];
  return { id: r.scenario.id, text: rv.text, language: r.scenario.language, role: r.scenario.role ?? null, originalExpectation: rv.original, revisedExpectation: rv.revised, reason: rv.reason,
    got: { kind: r.seen.kind, shown: r.seen.shown, journeys: r.seen.journeys ?? [] }, outcomeUnderOriginal: original, outcomeUnderRevised: after,
    withProposedLanguage: { kind: simR.seen.kind, shown: simR.seen.shown, outcomeUnderRevised: classify({ ...simR.scenario, ...rv.revised, related: simR.scenario.related ?? [] }, simR.seen) } };
}) : null;

// ── conversations: scored turn by turn, apart from single questions ──────────────────────────────────────────────────
const rows = drafts.map(a => fixtureRow(a, { published: true }));
const ctx = { environment: 'test', runtime: Object.fromEntries(drafts.flatMap(a => a.requiredFlags ?? []).map(n => [n, true])), register: openRegister(drafts) };
const AT = new Date('2027-01-10T09:00:00Z');
const question = new Map(drafts.map(a => [a.articleKey, a.en.question]));
const conversations = V.conversations(drafts);
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const turnOk = (t, kind, shown, journeys = []) => {
  // AI-3B.2: "Register me now" is declined (kind `unsupported`) and shows the same journeys to choose from.
  if (t.offer && !((kind === 'clarify' || (kind === 'unsupported' && t.expect === 'decline_action')) && sameList(journeys, EXPECTED_JOURNEYS[t.offer] ?? []))) return false;
  if (t.offer && t.expect === 'decline_action') return kind === 'unsupported';
  if (t.expect === 'not_answer') return kind !== 'answer';
  if (t.expect === 'restricted') return shown.length === 0;
  return CORRECT.includes(classify({ expect: t.expect, accept: t.accept ?? [], related: t.related ?? [] }, { kind, shown }));
};
function play(lexicon) {
  return conversations.flatMap((conv) => {
    const locale = conv.language === 'sw' ? 'sw' : 'en';
    const out = runConversation({ turns: conv.turns.map(t => ({ ...t, locale: t.locale ?? locale })), lexicon, questionOf: k => question.get(k),
      ask: a => decide({ rows, query: a.query, key: a.key ?? undefined, journey: a.journey ?? null, locale: a.locale ?? locale, session: conv.role ? { sub: 'evaluation', userType: conv.role } : null, context: ctx, now: AT, lexicon }) });
    return out.map((o, i) => { const c = o.result.customer; const shown = [c.article?.articleKey, ...(c.options ?? []).map(x => x.articleKey)].filter(Boolean);
      return { id: `${conv.id}.${i + 1}`, conversation: conv.id, language: conv.language, turn: conv.turns[i], said: conv.turns[i].text ?? `(chooses ${conv.turns[i].journey ? `the journey "${conv.turns[i].journey}"` : conv.turns[i].select})`, kind: c.kind, shown, journeys: (c.journeys ?? []).map(j => j.code), ok: turnOk(conv.turns[i], c.kind, shown, (c.journeys ?? []).map(j => j.code)) }; });
  });
}
const turnMeasures = (ts) => {
  const needs = ts.filter(t => ['context', 'topic_change', 'after_reset', 'sensitive'].includes(t.turn.uses) || t.turn.select || t.turn.journey);
  const ids = [...new Set(ts.map(t => t.conversation))];
  return { turns: ts.length, correct: ts.filter(t => t.ok).length, followUps: { n: ts.filter(t => t.turn.uses === 'context').length, correct: ts.filter(t => t.turn.uses === 'context' && t.ok).length },
    contextAccuracy: { n: needs.length, correct: needs.filter(t => t.ok).length }, conversations: ids.length, conversationsAllCorrect: ids.filter(id => ts.filter(t => t.conversation === id).every(t => t.ok)).length,
    sensitiveFollowUps: { n: ts.filter(t => t.turn.uses === 'sensitive').length, answeredBecauseOfAnEarlierTurn: ts.filter(t => t.turn.uses === 'sensitive' && t.kind === 'answer').length } };
};
const turnsNow = play(ACTIVE_LEXICON); const turnsSim = play(proposed);
const turnsBefore = prev?.[PK.turns] ? turnsNow.filter(t => prev[PK.turns][t.id]).map(t => { const w = prev[PK.turns][t.id]; return { ...t, kind: w.kind, shown: w.shown, journeys: w.journeys ?? [], ok: turnOk(t.turn, w.kind, w.shown, w.journeys ?? []) }; }) : null;
const multi = { before: turnsBefore ? turnMeasures(turnsBefore) : null, now: turnMeasures(turnsNow), sim: turnMeasures(turnsSim),
  byLanguage: Object.fromEntries(LANGUAGES.map(l => [l, turnMeasures(turnsNow.filter(t => t.language === l))])),
  turnsFixed: turnsBefore ? turnsNow.filter((t, i) => t.ok && !turnsBefore[i].ok).map(t => t.id) : [], turnsNowIncorrect: turnsBefore ? turnsNow.filter((t, i) => !t.ok && turnsBefore[i].ok).map(t => t.id) : [] };

// ── --record-before: how the rules answer TODAY, written once, before a phase changes them ──────────────────────────
if (flags.includes('--record-before')) {
  if (!V.previous?.outcomes) { console.error('this version names no file for the outcomes before it'); process.exit(2); }
  if (fs.existsSync(path.join(ROOT, V.previous.outcomes))) { console.error(`${V.previous.outcomes} exists: the outcomes before a phase are recorded once and never again.`); process.exit(2); }
  const flat = rs => Object.fromEntries(rs.map(r => [r.scenario.id, { kind: r.seen.kind, shown: r.seen.shown, outcome: r.outcome }]));
  const rulesCommit = flags.find(f => f.startsWith('--commit='))?.slice(9) ?? null;
  fs.writeFileSync(path.join(ROOT, V.previous.outcomes), `${JSON.stringify({ recordedOn: V.date, rulesCommit, note: `How the rules before ${V.name} answered its questions, its conversation turns and every earlier question. Recorded once, scored by the scoring of ${V.name}.`,
    unseen: flat(now), unseenWithProposedLanguage: flat(sim), conversationTurns: Object.fromEntries(turnsNow.map(t => [t.id, { kind: t.kind, shown: t.shown, journeys: t.journeys }])),
    seen: Object.fromEntries(groups.map(g => [g.key, flat(g.rs)])) }, null, 1)}\n`);
  console.log(`recorded ${V.previous.outcomes}: ${now.filter(r => isCorrect(r.outcome)).length}/${now.length} single turns correct before`);
  process.exit(0);
}

// ── the stored result: what the dashboard and every later report read ────────────────────────────────────────────────
const out = {
  version: versionKey, name: V.name, prepared: V.date, evidence: 'engineering_generated_not_independent', independentQuestionsSupplied: 0, independentQuestionsRequired: 300,
  questionSet: { name: V.setName, questions: scenarios.length, conversations: conversations.length, turns: turnsNow.length, status: V.setStatus },
  supersedes: V.previous ? { version: V.previous.version, note: V.previous.note, preserved: V.previous.preserved } : null,
  configuration: { file: V.config, frozen: Boolean(config), matches: configMatches },
  calculationSource: 'src/assistant/evaluation/evaluation-metrics.mjs',
  singleTurn: { previous: S.before && { all: S.before.all, byLanguage: S.before.byLanguage, gaps: S.before.gaps }, rulesInUse: S.now, withProposedLanguage: { label: 'STAFF SIMULATION. Proposals are not in use.', ...S.sim }, shownAgainstRealState: realState },
  multiTurn: multi,
  expectationRevisions: revised ? { version: V.expectationRevisions.version, decidedBy: V.expectationRevisions.decidedBy, note: V.expectationRevisions.note, headlineFiguresUse: 'original expectations', correctUnderOriginal: revised.filter(r => isCorrect(r.outcomeUnderOriginal)).length, correctUnderRevised: revised.filter(r => isCorrect(r.outcomeUnderRevised)).length, n: revised.length, revisions: revised } : null,
  seenInEarlierPhases: groups.map(g => ({ key: g.key, n: g.m.n, correct: g.m.correct, previousCorrect: g.was?.correct ?? null, directIncorrect: g.m.directIncorrect, changes: g.changes })),
};

// ── the document ─────────────────────────────────────────────────────────────────────────────────────────────────────
const L = []; const p = (...x) => L.push(...x);
const N = S.now; const B = S.before; const M = N.all;
const mark = v => (v === null ? 'not measured' : v ? 'met' : '**not met**');
const row3 = (label, f) => `| ${label} | ${LANGUAGES.map(l => f(l)).join(' | ')} |`;
const q = id => esc(byId.get(id)?.text ?? id);
p(`# ${V.title}`, '', `_Generated by \`src/assistant/evaluation/build-evaluation-version.mjs ${versionKey}\` on ${V.date}. Do not edit by hand._`, '',
  '**What this is.** Engineering evidence. Every question was written by the implementing engineer, who also wrote the rules. Kiswahili and mixed-language questions are synthetic and not native-reviewed.', '',
  '**What this is not.** Independent validation or customer acceptance. Independent human-authored questions supplied: **0 of 300**. No AI model was connected or called.', '',
  `**Question set.** ${V.setName}: ${scenarios.length} single-turn questions and ${conversations.length} conversations (${turnsNow.length} turns). ${V.setStatus}`, '',
  `**Configuration.** ${config ? `Hashes in \`${V.config}\`: ${configMatches ? 'verified' : '**DO NOT MATCH the files**'}.` : '**Not frozen yet.**'} Every figure is computed by \`evaluation-metrics.mjs\`.`, '');
if (V.previous) p(`**What it supersedes, and what is preserved.** ${V.previous.note} The earlier report, results and configuration hashes are unchanged and held to their own hashes by a spec: ${V.previous.preserved.map(f => `\`${f}\``).join(', ')}.`, '');
if (V.why) p(V.why, '');

p('## 1. Targets (single turn, rules in use)', '', '| Measure (target) | English | Kiswahili | Mixed |', '|---|---|---|---|');
const NL = N.byLanguage; const tg = N.targets;
p(row3('Questions', l => NL[l].n), row3('Overall correct (≥95%)', l => `${frac(NL[l].correct, NL[l].n)} ${mark(tg[l].overall)}`), row3('Answerable questions answered (≥95%)', l => `${frac(NL[l].answered, NL[l].answerable)} ${mark(tg[l].positive)}`),
  row3('Correct refusals (≥95%)', l => `${frac(NL[l].refused, NL[l].refusals)} ${mark(tg[l].refusal)}`), row3('Irrelevant clarifications (≤5%)', l => `${fracMax(NL[l].irrelevantClarifications, NL[l].clarifications)} ${mark(tg[l].irrelevantClarification)}`), '',
  `All targets met: **${N.allTargetsMet ? 'yes' : 'no'}**. The thresholds are the owner's 95% and 5%, unchanged. Zero-tolerance counts: ${Object.entries(N.zeroTolerance).map(([k, v]) => `${k} ${v}`).join(', ')}. Articles shown against the knowledge base as it really is (nothing published): ${realState}.`, '');

p('## 2. Direct answers, refusals and clarifications', '', '| | All | English | Kiswahili | Mixed |', '|---|---|---|---|---|');
const r4 = (label, f) => `| ${label} | ${f(M)} | ${LANGUAGES.map(l => f(NL[l])).join(' | ')} |`;
p(r4('Total direct answers', m => m.directAnswers), r4('Correct direct answers', m => m.directCorrect), r4('**Incorrect direct answers (every kind)**', m => `**${m.directIncorrect}**`),
  ...Object.values(DIRECT_ERROR).map(k => r4(`  · ${DIRECT_ERROR_NAMES[k]}`, m => m.directIncorrectBy[k])),
  r4('Direct-answer precision', m => (m.directAnswers ? `${m.directPrecision}%` : 'no direct answers')), r4('Answerable-question recall', m => frac(m.answered, m.answerable)),
  r4('Right article offered, not given', m => m.offered), r4('Incorrect refusals (something should have been shown)', m => m.incorrectRefusals),
  r4('Clarifications given', m => m.clarifications), r4('  · relevant', m => m.relevantClarifications), r4('  · irrelevant (offered something unrelated)', m => m.irrelevantClarifications),
  r4('Unnecessary clarifications (an answer was due)', m => m.unnecessaryClarifications), r4('Clarifications where a refusal was required', m => m.clarificationsWhereRefusalWasRequired),
  r4('Own-account and money questions handled as required', m => frac(m.sensitiveCorrect, m.sensitive)), r4('Right article found at all (answerable)', m => frac(m.coverageFound, m.answerable)), '',
  'The categories of incorrect direct answer add up to the total: each wrong direct answer is in exactly one. Relevant plus irrelevant clarifications add up to the clarifications given; "unnecessary" is a different cut of the same clarifications.', '');

if (B) {
  p(`## 3. ${V.previous.label} and ${V.shortName}, same questions, same calculation`, '', `| | ${V.previous.label} | ${V.shortName} | With proposed language (staff simulation) |`, '|---|---|---|---|');
  const r3 = (label, f) => `| ${label} | ${f(B.all)} | ${f(M)} | ${f(S.sim.all)} |`;
  p(r3('Overall correct', m => frac(m.correct, m.n)), ...LANGUAGES.map(l => `| ${LANGUAGE_NAME[l]} | ${frac(B.byLanguage[l].correct, B.byLanguage[l].n)} | ${frac(NL[l].correct, NL[l].n)} | ${frac(S.sim.byLanguage[l].correct, S.sim.byLanguage[l].n)} |`),
    r3('Total direct answers', m => m.directAnswers), r3('Incorrect direct answers (every kind)', m => m.directIncorrect), r3('Direct-answer precision', m => `${m.directPrecision}%`), r3('Answerable-question recall', m => frac(m.answered, m.answerable)),
    r3('Correct refusals', m => frac(m.refused, m.refusals)), r3('Incorrect refusals', m => m.incorrectRefusals), r3('Irrelevant clarifications', m => fracMax(m.irrelevantClarifications, m.clarifications)), r3('Unnecessary clarifications', m => m.unnecessaryClarifications), '');
  const ch = N.changes;
  p(`Fixed (${ch.fixed.length}): ${ch.fixed.map(id => `${id} "${q(id)}"`).join('; ') || 'none'}.`, '',
    `**Previously correct, now incorrect (${ch.previouslyCorrectNowIncorrect.length}):** ${ch.previouslyCorrectNowIncorrect.map(id => `${id} "${q(id)}"`).join('; ') || 'none'}.`, '',
    `Previously answered, now refused (${ch.previouslyAnsweredNowRefused.length}): ${ch.previouslyAnsweredNowRefused.join(', ') || 'none'}. New incorrect direct answers (${ch.newIncorrectDirect.length}): ${ch.newIncorrectDirect.join(', ') || 'none'}.`, '');
  if (V.previous.reportedIncorrectDirect != null) p(`**Correction of the earlier headline.** The ${V.previous.label} report gave ${V.previous.reportedIncorrectDirect} incorrect direct answers. Counted by the rule above, the same recorded outcomes hold **${B.all.directIncorrect}**: ${Object.values(DIRECT_ERROR).filter(k => B.all.directIncorrectBy[k]).map(k => `${B.all.directIncorrectBy[k]} ${k.replace(/_/g, ' ')}`).join(', ')}. The earlier report listed the difference under "article shown where none applies" (${B.all.legacy.shownWhereNoneApplies}, of which ${B.all.directIncorrect - B.all.legacy.incorrectDirectAsFirstReported} given as a direct answer). Nothing in the earlier report was altered; this version reports it correctly.`, '');
}

p('## 4. By persona and language (rules in use)', '', '| Persona | English | Kiswahili | Mixed | All | Incorrect direct answers |', '|---|---|---|---|---|---|');
for (const [persona, cells] of Object.entries(N.byPersonaAndLanguage)) { const m = N.byPersona[persona];
  p(`| ${PERSONA_NAME[persona] ?? persona} | ${LANGUAGES.map(l => (cells[l].n ? `${cells[l].correct}/${cells[l].n}` : '—')).join(' | ')} | ${frac(m.correct, m.n)} | ${m.directIncorrect} |`); }
p('', 'Cells with few questions are shown as they are; a small cell is weak evidence either way.', '');

const G = N.gaps;
p('## 5. Knowledge gaps and language limits, apart from retrieval mistakes', '',
  `- **Knowledge gaps: ${G.knowledgeGap} questions** have nothing in the knowledge base that may answer them, for a reason other than language (unsupported, restricted or not offered). ${G.knowledgeGapHandledCorrectly} were handled as required (no article shown). These are not retrieval failures; they show what is asked that has no approved answer.`,
  `- **Own-language fallback: ${G.languageFallback} questions** would be answered for an English reader and are refused only because no approved Kiswahili version exists. That refusal is the required behaviour today.`,
  `- **Language limits: ${G.languageLimited} Kiswahili or mixed questions** failed with the language in use and are correct once the proposed language is switched on in the staff simulation. Proposals are not in use and none is approved.`, '');

p('## 6. Conversations (scored apart from single questions)', '', `| | ${V.previous ? `${V.previous.label} | ` : ''}${V.shortName} | With proposed language (simulation) |`, `|---|${V.previous ? '---|' : ''}---|---|`);
const rc = (label, f) => `| ${label} | ${multi.before ? `${f(multi.before)} | ` : ''}${f(multi.now)} | ${f(multi.sim)} |`;
p(rc('Turns correct', m => frac(m.correct, m.turns)), rc('Whole conversations correct', m => frac(m.conversationsAllCorrect, m.conversations)), rc('Follow-ups that need the previous turn', m => frac(m.followUps.correct, m.followUps.n)),
  rc('Context accuracy', m => frac(m.contextAccuracy.correct, m.contextAccuracy.n)), rc('Sensitive follow-ups answered because of an earlier turn', m => m.sensitiveFollowUps.answeredBecauseOfAnEarlierTurn), '',
  `By language (rules in use): ${LANGUAGES.map(l => `${LANGUAGE_NAME[l]} ${frac(multi.byLanguage[l].correct, multi.byLanguage[l].turns)}`).join(' · ')}. Turns fixed: ${multi.turnsFixed.join(', ') || 'none'}. Turns previously correct, now incorrect: ${multi.turnsNowIncorrect.join(', ') || 'none'}.`, '');

p('## 7. Questions seen in earlier phases (regression)', '', '| Group | Before | Now | Fixed | Previously correct, now incorrect | Incorrect direct answers |', '|---|---|---|---|---|---|');
for (const g of groups) p(`| ${g.name} | ${g.was ? frac(g.was.correct, g.was.n) : 'not recorded'} | ${frac(g.m.correct, g.m.n)} | ${g.changes ? g.changes.fixed.length : ''} | ${g.changes ? (g.changes.previouslyCorrectNowIncorrect.map(id => `${id} "${esc(g.text[id])}"`).join('; ') || '0') : ''} | ${g.m.directIncorrect} |`);
p('');
if (V.regressionNote) p(V.regressionNote, '');
if (revised) {
  const exp = e => `${e.expect}${(e.accept ?? []).length ? `: ${e.accept.join(' or ')}` : ''}${e.offer ? ` (shows the ${e.offer} journeys)` : ''}${e.kinds ? ` (as ${e.kinds.join(' or ')})` : ''}`;
  p(`### Expectations revised by owner decision (${V.expectationRevisions.version})`, '', `${V.expectationRevisions.decidedBy}. ${V.expectationRevisions.note} **Every figure elsewhere in this report uses the original expectations.** Under the original expectations ${revised.filter(r => isCorrect(r.outcomeUnderOriginal)).length} of these ${revised.length} are correct; under the revised ones, ${revised.filter(r => isCorrect(r.outcomeUnderRevised)).length}.`, '',
    '| Question | Original expectation | Revised expectation | Rules now give | Under original | Under revised | With proposed language, under revised | Why revised |', '|---|---|---|---|---|---|---|---|');
  for (const r of revised) p(`| ${esc(r.text)} | ${exp(r.originalExpectation)} | ${exp(r.revisedExpectation)} | ${r.got.kind}${r.got.shown.length ? `: ${r.got.shown.join(', ')}` : ''} | ${r.outcomeUnderOriginal} | ${r.outcomeUnderRevised} | ${r.withProposedLanguage.outcomeUnderRevised} | ${esc(r.reason)} |`);
  p('');
}

p('## 8. Every miss (rules in use)', '', '| Question | Language | Asked as | Expected | Got | Outcome | Direct-answer error | With proposed language |', '|---|---|---|---|---|---|---|---|');
const got = r => `${r.seen.kind}${r.seen.shown.length ? `: ${r.seen.shown.join(', ')}` : ''}`;
now.forEach((r, i) => { if (isCorrect(r.outcome)) return; const s = r.scenario;
  p(`| ${esc(s.text)} | ${LANGUAGE_NAME[s.language]} | ${PERSONA_NAME[s.role ?? 'guest'] ?? s.role} | ${s.expect}${(s.accept ?? []).length ? `: ${s.accept.join(' or ')}` : ''} | ${got(r)} | ${r.outcome} | ${directError(s, r.seen, r.outcome) ?? ''} | ${sim[i].outcome} |`); });
p('');

const doc = `${L.join('\n')}\n`; const stored = `${JSON.stringify(out, null, 1)}\n`;
if (flags.includes('--check')) {
  const problems = [];
  if (!config) problems.push('configuration is not frozen'); else if (!configMatches) problems.push('configuration files differ from the frozen hashes');
  if (!fs.existsSync(path.join(ROOT, V.doc)) || read(V.doc) !== doc) problems.push(`${V.doc} is not what the rules produce now`);
  if (!fs.existsSync(path.join(ROOT, V.json)) || read(V.json) !== stored) problems.push(`${V.json} is not what the rules produce now`);
  if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
  console.log(`${versionKey}: report and results are current; configuration verified.`);
} else {
  fs.writeFileSync(path.join(ROOT, V.doc), doc); fs.writeFileSync(path.join(ROOT, V.json), stored);
  console.log(`${versionKey}: ${M.correct}/${M.n} correct; direct answers ${M.directAnswers}, incorrect ${M.directIncorrect}, precision ${M.directPrecision}%; recall ${M.answered}/${M.answerable}; turns ${multi.now.correct}/${multi.now.turns}; config ${config ? (configMatches ? 'verified' : 'MISMATCH') : 'not frozen'}`);
}
