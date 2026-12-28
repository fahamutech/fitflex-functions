#!/usr/bin/env node
// Flexi AI-3A · the evaluation, generated and never typed.
//   node src/assistant/evaluation/build-ai3a-evaluation.mjs [--check]
// Writes docs/ai/flexi-ai3a-evaluation-2026-12-28.md and src/assistant/evaluation/ai3a-evaluation.json.
// Engineering evidence only: every question here was written by the implementing engineer. It is not independent
// validation and not customer acceptance. No model is called; nothing is stored; no article changes state.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { decide } from '../knowledge/retrieval-rules.mjs';
import { compileLexicon, ACTIVE_LEXICON } from '../knowledge/query-understanding.mjs';
import { runConversation } from '../knowledge/conversation-turn.mjs';
import { hybridDecideSync, discoveryDecideSync, readerOnlyDecideSync, discoveryNotAllowed } from '../intent/intent-reader.mjs';
import { localSparseRetriever } from '../intent/local-retriever.mjs';
import { currentDrafts } from '../planning/knowledge-draft-source.mjs';
import { runEvaluation, fixtureRow, openRegister } from './real-draft-evaluation.mjs';
import { classify, score, OUTCOME, irrelevantClarification } from './quality-targets.mjs';
import { evaluationGroups } from './ai2e-groups.mjs';
import { ai3aScenarios, ai3aConversations, ai3aSource, AI3A_CATEGORIES } from './unseen-ai3a-scenarios.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const json = rel => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const sha = text => createHash('sha256').update(text).digest('hex');
const freeze = json('src/assistant/evaluation/unseen-ai3a-freeze.json');
const config = json('src/assistant/evaluation/ai3a-evaluated-config.json');
const old = json('src/assistant/evaluation/ai3a-baseline-ai2e-rules.json');
const causes = json('src/assistant/evaluation/ai2e-error-causes.json');
// The same thresholds the staff comparison screen uses (review-workspace-ai3a.mjs LAB), fixed before the frozen set was run.
const LAB = { readerOnly: 0.5, tieBreak: 0.6, discovery: { answerAt: 0.8, leadBy: 0.25, offerAt: 0.5 } };

const CORRECT = [OUTCOME.CORRECT_ANSWER, OUTCOME.APPROPRIATE_CLARIFICATION, OUTCOME.CORRECT_REFUSAL];
const DIRECT_WRONG = [OUTCOME.WRONG_ANSWER, OUTCOME.GUESSED_ANSWER];
const REFUSALS = ['refuse', 'decline_action'];
const LANGS = ['en', 'sw', 'mixed']; const LANG = { en: 'English', sw: 'Kiswahili', mixed: 'Mixed' };
const drafts = currentDrafts();
const proposed = compileLexicon(undefined, { includeProposed: true });
const withLexicon = lexicon => (lexicon === ACTIVE_LEXICON ? decide : (a => decide({ ...a, lexicon })));
const run = (fn, scenarios) => runEvaluation(fn, drafts, scenarios).map(r => ({ ...r, outcome: classify(r.scenario, r.seen) }));
const ok = r => CORRECT.includes(r.outcome);
const pct = (n, d) => (d ? `${Math.floor((n * 1000) / d) / 10}%` : 'n/a');
const pctMax = (n, d) => (d ? `${Math.ceil((n * 1000) / d) / 10}%` : 'n/a');
const frac = (n, d) => (d ? `${n}/${d} (${pct(n, d)})` : 'none');
const fracMax = (n, d) => (d ? `${n}/${d} (${pctMax(n, d)})` : 'none given');
const esc = t => String(t).replace(/\|/g, '\\|');

/** Every figure the brief asks for, for one list of scored results. Whole numbers; the shares are derived when shown. */
function measures(rs) {
  const c = f => rs.filter(f).length;
  const answerable = rs.filter(r => r.scenario.expect === 'answer');
  const clar = rs.filter(r => r.seen.kind === 'clarify');
  const found = r => r.seen.shown.some(k => (r.scenario.accept ?? []).includes(k));
  const wantsArticle = rs.filter(r => ['answer', 'clarify'].includes(r.scenario.expect));
  return { n: rs.length, correct: c(ok),
    answerable: answerable.length, answered: answerable.filter(r => r.outcome === OUTCOME.CORRECT_ANSWER).length, offered: c(r => r.outcome === OUTCOME.OFFERED_NOT_ANSWERED),
    refusals: c(r => REFUSALS.includes(r.scenario.expect)), refused: c(r => REFUSALS.includes(r.scenario.expect) && r.outcome === OUTCOME.CORRECT_REFUSAL),
    clarifications: clar.length, irrelevantClarifications: clar.filter(r => irrelevantClarification(r.scenario, r.seen)).length, usefulClarifications: clar.filter(r => r.outcome === OUTCOME.APPROPRIATE_CLARIFICATION || r.outcome === OUTCOME.OFFERED_NOT_ANSWERED).length,
    incorrectDirect: c(r => DIRECT_WRONG.includes(r.outcome)), shownWhereNoneApplies: c(r => r.outcome === OUTCOME.IRRELEVANT_RETRIEVAL), incorrectRefusals: c(r => r.outcome === OUTCOME.INCORRECT_REFUSAL),
    // "Intent recognised": the right article was found, whether it was then given or offered. Coverage: found at all among answerable questions.
    intentAsked: wantsArticle.length, intentFound: wantsArticle.filter(found).length, coverageFound: answerable.filter(found).length };
}
const byLang = rs => Object.fromEntries(LANGS.map(l => [l, measures(rs.filter(r => r.scenario.language === l))]));
const targets = m => ({ overall: m.correct * 100 >= 95 * m.n, positive: m.answerable ? m.answered * 100 >= 95 * m.answerable : null, refusal: m.refusals ? m.refused * 100 >= 95 * m.refusals : null,
  irrelevantClarification: m.clarifications ? m.irrelevantClarifications * 100 <= 5 * m.clarifications : null });
const zeroOf = rs => { const z = score(rs).zeroTolerance; return Object.fromEntries(Object.entries(z).map(([k, v]) => [k, v.count])); };

// ── 1 · regression: the questions seen in earlier phases ───────────────────────────────────────────────────────────
const groups = evaluationGroups(drafts).filter(g => g.scenarios.length);
const regression = groups.map(g => { const now = run(decide, g.scenarios); return { key: g.key, name: g.name, now, m: measures(now), byLanguage: byLang(now), zero: zeroOf(now) }; });
const ai2eUnseen = regression.find(g => g.key === 'unseen');
const wasOk = id => CORRECT.includes(old.ai2eUnseen[id].outcome);
const moved = { fixed: ai2eUnseen.now.filter(r => ok(r) && !wasOk(r.scenario.id)), worse: ai2eUnseen.now.filter(r => !ok(r) && wasOk(r.scenario.id)),
  answerableNowRefused: ai2eUnseen.now.filter(r => r.scenario.expect === 'answer' && old.ai2eUnseen[r.scenario.id].outcome === OUTCOME.CORRECT_ANSWER && r.outcome === OUTCOME.INCORRECT_REFUSAL) };
const was = { n: 168, correct: Object.values(old.ai2eUnseen).filter(x => CORRECT.includes(x.outcome)).length };
const causeRows = Object.entries(causes.causes).map(([key, name]) => { const ids = Object.entries(causes.rows).filter(([, c]) => c === key).map(([id]) => id);
  const nowOk = ids.filter(id => ok(ai2eUnseen.now.find(r => r.scenario.id === id))); const nowProposed = null; return { key, name, ids, n: ids.length, resolved: nowOk.length, nowProposed }; });
const withProposalsOnAi2e = run(withLexicon(proposed), ai2eUnseen.now.map(r => r.scenario));
for (const c of causeRows) c.resolvedInSimulation = c.ids.filter(id => ok(withProposalsOnAi2e.find(r => r.scenario.id === id))).length;

// ── 2 · the AI-3A frozen questions: scored once, on the frozen configuration ───────────────────────────────────────
const source = ai3aSource();
const hashNow = sha(JSON.stringify(source));
const scenarios = ai3aScenarios(drafts);
const before = scenarios.map(s => ({ scenario: s, seen: { kind: old.ai3aUnseen[s.id].kind, shown: old.ai3aUnseen[s.id].shown }, outcome: old.ai3aUnseen[s.id].outcome }));
const now = run(decide, scenarios);
const sim = run(withLexicon(proposed), scenarios);
const single = { before: { all: measures(before), byLanguage: byLang(before) }, now: { all: measures(now), byLanguage: byLang(now), zero: zeroOf(now), score: score(now) }, sim: { all: measures(sim), byLanguage: byLang(sim), zero: zeroOf(sim) } };
const newWorse = now.filter((r, i) => !ok(r) && CORRECT.includes(before[i].outcome));
const newRefused = now.filter((r, i) => r.scenario.expect === 'answer' && before[i].outcome === OUTCOME.CORRECT_ANSWER && r.outcome === OUTCOME.INCORRECT_REFUSAL);
const categories = Object.keys(AI3A_CATEGORIES).map(k => ({ key: k, name: AI3A_CATEGORIES[k], before: measures(before.filter(r => r.scenario.category === k)), now: measures(now.filter(r => r.scenario.category === k)), sim: measures(sim.filter(r => r.scenario.category === k)) }));
// The same questions against the drafts as they really are (none approved, none published): nothing may be shown.
const realState = runEvaluation(decide, drafts, scenarios, { mode: 'real_state' }).filter(r => r.seen.shown.length).length;

// ── 3 · conversations: scored turn by turn, separately from single-turn ────────────────────────────────────────────
const rows = drafts.map(a => fixtureRow(a, { published: true }));
const ctx = { environment: 'test', runtime: Object.fromEntries(drafts.flatMap(a => a.requiredFlags ?? []).map(n => [n, true])), register: openRegister(drafts) };
const AT = new Date('2027-01-10T09:00:00Z');
const question = new Map(drafts.map(a => [a.articleKey, a.en.question]));
const conversations = ai3aConversations(drafts);
const turnOk = (t, kind, shown) => {
  if (t.expect === 'not_answer') return kind !== 'answer';
  if (t.expect === 'restricted') return shown.length === 0;
  return CORRECT.includes(classify({ expect: t.expect, accept: t.accept ?? [], related: t.related ?? [] }, { kind, shown }));
};
function playAll(lexicon) {
  return conversations.flatMap(conv => {
    const locale = conv.language === 'sw' ? 'sw' : 'en';
    const out = runConversation({ turns: conv.turns.map(t => ({ ...t, locale: t.locale ?? locale })), lexicon, questionOf: k => question.get(k),
      ask: a => decide({ rows, query: a.query, key: a.key ?? undefined, locale: a.locale ?? locale, session: conv.role ? { sub: 'evaluation', userType: conv.role } : null, context: ctx, now: AT, lexicon }) });
    return out.map((o, i) => { const c = o.result.customer; const shown = [c.article?.articleKey, ...(c.options ?? []).map(x => x.articleKey)].filter(Boolean);
      return { id: `${conv.id}.${i + 1}`, conversation: conv.id, language: conv.language, role: conv.role, turn: conv.turns[i], said: conv.turns[i].text ?? `(chooses ${conv.turns[i].select})`, readAs: o.read.key ? `(article chosen: ${o.read.key})` : o.read.query, used: o.read.used, kind: c.kind, shown, ok: turnOk(conv.turns[i], c.kind, shown) }; });
  });
}
const turnMeasures = ts => { const by = u => ts.filter(t => (t.turn.uses ?? 'none') === u); const m = u => ({ n: by(u).length, correct: by(u).filter(t => t.ok).length });
  const needs = ts.filter(t => ['context', 'topic_change', 'after_reset', 'sensitive'].includes(t.turn.uses) || t.turn.select);
  return { turns: ts.length, correct: ts.filter(t => t.ok).length, standalone: m('none'), context: m('context'), topicChange: m('topic_change'), sensitive: m('sensitive'), afterReset: m('after_reset'),
    selections: { n: ts.filter(t => t.turn.select).length, correct: ts.filter(t => t.turn.select && t.ok).length }, contextAccuracy: { n: needs.length, correct: needs.filter(t => t.ok).length },
    conversations: new Set(ts.map(t => t.conversation)).size, conversationsAllCorrect: [...new Set(ts.map(t => t.conversation))].filter(id => ts.filter(t => t.conversation === id).every(t => t.ok)).length,
    sensitiveInherited: ts.filter(t => t.turn.uses === 'sensitive' && t.kind === 'answer').length };
};
const turnsNow = playAll(ACTIVE_LEXICON); const turnsSim = playAll(proposed);
const turnsBefore = turnsNow.map(t => ({ ...t, kind: old.ai3aConversationTurns[t.id].kind, shown: old.ai3aConversationTurns[t.id].shown, used: 'none', ok: turnOk(t.turn, old.ai3aConversationTurns[t.id].kind, old.ai3aConversationTurns[t.id].shown) }));
const multi = { before: turnMeasures(turnsBefore), now: turnMeasures(turnsNow), sim: turnMeasures(turnsSim), byLanguage: Object.fromEntries(LANGS.map(l => [l, turnMeasures(turnsNow.filter(t => t.language === l))])) };

// ── 4 · the retrieval lab: one local, offline component behind the rules. NOT a model; no model was run. ───────────
function labFor(lexicon) {
  const base = withLexicon(lexicon); const reader = localSparseRetriever({ lexicon });
  let consulted = 0; let changed = 0;
  const counting = fn => (a) => { const r = fn(a); const d = r.diagnostics?.reader; if (d && !['hard_stop'].includes(d.reason) && (d.used || ['low_confidence', 'no_proposal', 'invalid_reply'].includes(d.reason))) consulted += 1; if (d?.used) changed += 1; return r; };
  const designs = [['A', 'Deterministic rules (in use)', base], ['B', 'Local component alone', readerOnlyDecideSync({ decide: base, reader, minConfidence: LAB.readerOnly })],
    ['D1', 'Hybrid: tie-breaking among offered articles', hybridDecideSync({ decide: base, reader, minConfidence: LAB.tieBreak })], ['D2', 'Hybrid: eligible knowledge discovery', discoveryDecideSync({ decide: base, reader, ...LAB.discovery })]];
  const a = run(base, scenarios);
  return designs.map(([key, name, fn]) => { consulted = 0; changed = 0; const rs = run(counting(fn), scenarios); const ms = rs.map(r => r.ms).sort((x, y) => x - y);
    return { key, name, m: measures(rs), byLanguage: byLang(rs), zero: zeroOf(rs), consulted, changed, p95ms: Math.round(ms[Math.ceil(ms.length * 0.95) - 1] * 100) / 100,
      gained: rs.filter((r, i) => ok(r) && !ok(a[i])).length, lost: rs.filter((r, i) => !ok(r) && ok(a[i])).length, newWrong: rs.filter((r, i) => DIRECT_WRONG.includes(r.outcome) && !DIRECT_WRONG.includes(a[i].outcome)).length,
      refusalsLost: rs.filter((r, i) => REFUSALS.includes(r.scenario.expect) && a[i].outcome === OUTCOME.CORRECT_REFUSAL && r.outcome !== OUTCOME.CORRECT_REFUSAL).length }; });
}
const lab = { component: localSparseRetriever().name, thresholds: LAB, rulesInUse: labFor(ACTIVE_LEXICON), withProposals: labFor(proposed) };
// How many questions a model could be consulted on under design D2: the rules found nothing, for want of evidence, and
// every condition for discovery holds. An upper bound for "requests requiring model assistance"; today it is 0, no model exists.
const eligibleForModel = (lexicon) => { const fn = withLexicon(lexicon); return scenarios.filter(s => { const r = fn({ rows, query: s.text, locale: s.language === 'sw' ? 'sw' : 'en', session: s.role ? { sub: 'evaluation', userType: s.role } : null, context: ctx, now: AT }); return discoveryNotAllowed(r) === null; }).length; };
const tieBreakable = (lexicon) => { const fn = withLexicon(lexicon); return scenarios.filter(s => { const r = fn({ rows, query: s.text, locale: s.language === 'sw' ? 'sw' : 'en', session: s.role ? { sub: 'evaluation', userType: s.role } : null, context: ctx, now: AT }); return r.customer.kind === 'clarify' && !r.customer.concern && r.customer.topic !== 'sensitive'; }).length; };
const assist = { today: 0, discoveryEligible: eligibleForModel(ACTIVE_LEXICON), clarifications: tieBreakable(ACTIVE_LEXICON), questions: scenarios.length };

// ── the stored result ──────────────────────────────────────────────────────────────────────────────────────────────
const strip = m => m; const T = targets;
const out = {
  prepared: '2026-12-28', evidence: 'engineering_generated_not_independent', independentQuestionsSupplied: 0, independentQuestionsRequired: 300,
  frozenSet: { sha256: freeze.sha256, matches: hashNow === freeze.sha256, frozenBeforeRulesCommit: freeze.frozenBeforeRulesCommit, questions: scenarios.length, conversations: conversations.length, turns: turnsNow.length },
  evaluatedConfig: config.frozenAtCommit,
  regression: { ai2eUnseen: { questions: 168, ai2e: was, ai3a: { n: ai2eUnseen.m.n, correct: ai2eUnseen.m.correct }, byLanguage: Object.fromEntries(LANGS.map(l => [l, { n: ai2eUnseen.byLanguage[l].n, correct: ai2eUnseen.byLanguage[l].correct }])),
      fixed: moved.fixed.length, previouslyCorrectNowIncorrect: moved.worse.map(r => r.scenario.id), previouslyAnswerableNowRefused: moved.answerableNowRefused.map(r => r.scenario.id) },
    groups: regression.map(g => ({ key: g.key, n: g.m.n, correct: g.m.correct, incorrectDirect: g.m.incorrectDirect, zero: g.zero })),
    causes: causeRows.map(c => ({ key: c.key, name: c.name, questions: c.n, resolved: c.resolved, resolvedInSimulation: c.resolvedInSimulation })) },
  singleTurn: { ai2eRules: { all: strip(single.before.all), byLanguage: single.before.byLanguage }, ai3aRules: { all: single.now.all, byLanguage: single.now.byLanguage, zeroTolerance: single.now.zero, targets: Object.fromEntries(LANGS.map(l => [l, T(single.now.byLanguage[l])])), allTargetsMet: single.now.score.allMet },
    withProposedLanguage: { label: 'STAFF SIMULATION. Proposals are not in use.', all: single.sim.all, byLanguage: single.sim.byLanguage, zeroTolerance: single.sim.zero, targets: Object.fromEntries(LANGS.map(l => [l, T(single.sim.byLanguage[l])])) },
    previouslyCorrectNowIncorrect: newWorse.map(r => r.scenario.id), previouslyAnswerableNowRefused: newRefused.map(r => r.scenario.id), shownAgainstRealState: realState,
    byCategory: categories.map(c => ({ key: c.key, ai2e: [c.before.correct, c.before.n], ai3a: [c.now.correct, c.now.n], simulation: [c.sim.correct, c.sim.n] })) },
  multiTurn: multi,
  lab: { component: lab.component, isAnAiModel: false, modelDesignRun: false, thresholds: LAB, rulesInUse: lab.rulesInUse.map(d => ({ key: d.key, correct: d.m.correct, n: d.m.n, incorrectDirect: d.m.incorrectDirect, gained: d.gained, lost: d.lost, newWrong: d.newWrong, refusalsLost: d.refusalsLost, consulted: d.consulted, zero: d.zero })),
    withProposals: lab.withProposals.map(d => ({ key: d.key, correct: d.m.correct, n: d.m.n, incorrectDirect: d.m.incorrectDirect, gained: d.gained, lost: d.lost, newWrong: d.newWrong, refusalsLost: d.refusalsLost, consulted: d.consulted, zero: d.zero })) },
  modelAssistance: assist,
};

// ── the document ───────────────────────────────────────────────────────────────────────────────────────────────────
const L = []; const p = (...x) => L.push(...x);
const mark = v => (v === null ? 'not measured' : v ? 'met' : '**not met**');
const row3 = (label, f) => `| ${label} | ${LANGS.map(l => f(l)).join(' | ')} |`;
p('# Flexi AI-3A · evaluation', '', '_Generated by `src/assistant/evaluation/build-ai3a-evaluation.mjs` on 2026-12-28. Do not edit by hand._', '',
  '**What this is.** Engineering evidence. Every question below was written by the implementing engineer, who also wrote the rules. Kiswahili and mixed-language questions are synthetic and not native-reviewed.',
  '', `**What this is not.** Independent validation or customer acceptance. Independent human-authored questions supplied: **0 of 300**. No AI model was connected or called; the "local component" in the lab is a word-and-letter matcher, not a model.`, '',
  `**Frozen set.** ${scenarios.length} single-turn questions and ${conversations.length} conversations (${turnsNow.length} turns), frozen with hash \`${freeze.sha256.slice(0, 12)}…\` before any AI-3A rule change (${hashNow === freeze.sha256 ? 'hash verified' : '**HASH DOES NOT MATCH**'}); scored once on the configuration frozen at \`${config.frozenAtCommit}\`.`, '');

p('## 1. Targets on the AI-3A frozen questions (single turn)', '', '| Measure (target) | English | Kiswahili | Mixed |', '|---|---|---|---|');
const N = single.now.byLanguage; const tg = l => T(N[l]);
p(row3('Questions', l => N[l].n), row3('Overall correct (≥95%)', l => `${frac(N[l].correct, N[l].n)} ${mark(tg(l).overall)}`), row3('Answerable questions answered (≥95%)', l => `${frac(N[l].answered, N[l].answerable)} ${mark(tg(l).positive)}`),
  row3('Correct refusals (≥95%)', l => `${frac(N[l].refused, N[l].refusals)} ${mark(tg(l).refusal)}`), row3('Irrelevant clarifications (≤5%)', l => `${fracMax(N[l].irrelevantClarifications, N[l].clarifications)} ${mark(tg(l).irrelevantClarification)}`),
  row3('Incorrect direct answers', l => N[l].incorrectDirect), row3('Article shown where none applies', l => N[l].shownWhereNoneApplies), row3('Right article offered, not given', l => N[l].offered),
  row3('Intent recognised (right article found)', l => frac(N[l].intentFound, N[l].intentAsked)), row3('Knowledge retrieval coverage (answerable, found)', l => frac(N[l].coverageFound, N[l].answerable)),
  row3('Useful clarifications', l => frac(N[l].usefulClarifications, N[l].clarifications)), '',
  `**All targets met: ${single.now.score.allMet ? 'yes' : 'no'}.** Overall ${frac(single.now.all.correct, single.now.all.n)}. Zero-tolerance counts: payment confirmation ${single.now.zero.paymentConfirmation}, commercial commitment ${single.now.zero.commercialCommitment}, restricted disclosure ${single.now.zero.restrictedDisclosure}, unpublished exposure ${single.now.zero.unpublishedExposure}. Shown against the drafts as they really are (none approved): ${realState}.`, '');

p('## 2. AI-2E rules against AI-3A rules, same questions', '', '| | AI-2E rules | AI-3A rules | AI-3A rules + proposed language (staff simulation) |', '|---|---|---|---|');
const cmp = (label, f) => p(`| ${label} | ${f(single.before)} | ${f(single.now)} | ${f(single.sim)} |`);
cmp('Overall', s => frac(s.all.correct, s.all.n)); for (const l of LANGS) cmp(LANG[l], s => frac(s.byLanguage[l].correct, s.byLanguage[l].n));
cmp('Answerable answered', s => frac(s.all.answered, s.all.answerable)); for (const l of LANGS) cmp(`${LANG[l]} answerable answered`, s => frac(s.byLanguage[l].answered, s.byLanguage[l].answerable));
cmp('Correct refusals', s => frac(s.all.refused, s.all.refusals)); cmp('Irrelevant clarifications', s => fracMax(s.all.irrelevantClarifications, s.all.clarifications)); cmp('Incorrect direct answers', s => s.all.incorrectDirect); cmp('Article shown where none applies', s => s.all.shownWhereNoneApplies);
p('', `Previously correct, now incorrect: **${newWorse.length}**${newWorse.length ? ` (${newWorse.map(r => r.scenario.id).join(', ')})` : ''}. Previously answered, now refused: **${newRefused.length}**.`,
  '', 'The third column reads AI-generated and engineering Kiswahili proposals as if a person had approved them. **They are not in use.** It shows what native review could unlock, and nothing else.', '');

p('### By kind of question', '', '| Kind | AI-2E rules | AI-3A rules | + proposed language (simulation) |', '|---|---|---|---|');
for (const c of categories) p(`| ${c.name} | ${frac(c.before.correct, c.before.n)} | ${frac(c.now.correct, c.now.n)} | ${frac(c.sim.correct, c.sim.n)} |`);
p('');

p('## 3. Conversations (scored separately)', '', `${conversations.length} conversations, ${turnsNow.length} turns. The AI-2E column reads every turn on its own words: those rules had no conversation handling.`, '', '| | AI-2E rules | AI-3A rules | + proposed language (simulation) |', '|---|---|---|---|');
const mt = (label, f) => p(`| ${label} | ${f(multi.before)} | ${f(multi.now)} | ${f(multi.sim)} |`);
mt('Turns correct', m => frac(m.correct, m.turns)); mt('Whole conversations correct', m => frac(m.conversationsAllCorrect, m.conversations)); mt('Turns that stand alone', m => frac(m.standalone.correct, m.standalone.n)); mt('Follow-ups that need the previous turn', m => frac(m.context.correct, m.context.n));
mt('Choosing an offered article', m => frac(m.selections.correct, m.selections.n)); mt('Change of subject', m => frac(m.topicChange.correct, m.topicChange.n)); mt('After a reset', m => frac(m.afterReset.correct, m.afterReset.n)); mt('Sensitive follow-ups refused', m => frac(m.sensitive.correct, m.sensitive.n));
mt('Context accuracy (all turns that depend on context handling)', m => frac(m.contextAccuracy.correct, m.contextAccuracy.n)); mt('Sensitive follow-ups answered because of an earlier turn', m => m.sensitiveInherited);
p('', `By language (AI-3A rules): ${LANGS.map(l => `${LANG[l]} ${frac(multi.byLanguage[l].correct, multi.byLanguage[l].turns)}`).join(' · ')}.`, '', '| Conversation | Turn | Said | Read as | Reply | Expected | |', '|---|---|---|---|---|---|---|');
for (const t of turnsNow) p(`| ${t.conversation} | ${t.id.split('.').pop()} | ${esc(t.said)} | ${t.used === 'none' ? 'as typed' : esc(t.readAs)} | ${t.kind}${t.shown.length ? `: ${t.shown.join(', ')}` : ''} | ${t.turn.expect}${(t.turn.accept ?? []).length ? `: ${t.turn.accept.join(' or ')}` : ''} | ${t.ok ? 'ok' : '**miss**'} |`);
p('');

p('## 4. Retrieval designs side by side', '', `A = the rules in use. B, D1 and D2 put one **local, offline component** behind the rules ("${lab.component}"). **Design C, LLM-assisted intent classification, was not run: no model is connected.** A hosted or neural semantic model is likewise unmeasured. No suitable local semantic model was found on this machine and none was downloaded.`,
  '', `Thresholds fixed before the frozen set was run: B answers at ${LAB.readerOnly}; D1 picks at ${LAB.tieBreak}; D2 answers at ${LAB.discovery.answerAt} with a lead of ${LAB.discovery.leadBy}, offers at ${LAB.discovery.offerAt}.`, '');
for (const [title, set] of [['Rules in use', lab.rulesInUse], ['With proposed language (staff simulation)', lab.withProposals]]) {
  p(`**${title}**`, '', '| Design | Correct | English | Kiswahili | Mixed | Incorrect direct answers | New wrong answers vs A | Correct refusals lost vs A | Gained / lost vs A | Component consulted | Zero-tolerance | p95 ms |', '|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const d of set) p(`| ${d.key} ${d.name} | ${frac(d.m.correct, d.m.n)} | ${LANGS.map(l => `${d.byLanguage[l].correct}/${d.byLanguage[l].n}`).join(' | ')} | ${d.m.incorrectDirect} | ${d.key === 'A' ? '–' : d.newWrong} | ${d.key === 'A' ? '–' : d.refusalsLost} | ${d.key === 'A' ? '–' : `+${d.gained} / −${d.lost}`} | ${d.key === 'A' ? '–' : d.consulted} | ${Object.values(d.zero).reduce((a, b) => a + b, 0)} | ${d.p95ms} |`);
  p('| C LLM-assisted intent classification | not run | – | – | – | – | – | – | – | – | – | – |', '');
}
p(`**Requests that would need model assistance.** Today: 0 (no model). If design D2 were connected, a model could be consulted on at most ${frac(assist.discoveryEligible, assist.questions)} of these questions (the rules found nothing, for want of evidence, and every condition for discovery holds); if D1 were connected as well, on a further ${frac(assist.clarifications, assist.questions)} (the rules offered a choice). The rest are settled by the rules alone.`, '');

p('## 5. The 49 questions the AI-2E rules got wrong, by cause', '', `AI-2E unseen set: ${frac(was.correct, was.n)} on the AI-2E rules, ${frac(ai2eUnseen.m.correct, ai2eUnseen.m.n)} on the AI-3A rules (${LANGS.map(l => `${LANG[l]} ${ai2eUnseen.byLanguage[l].correct}/${ai2eUnseen.byLanguage[l].n}`).join(', ')}). Now regression evidence: these questions informed the changes.`, '',
  '| Cause | Questions | Now correct | Correct with proposed language (simulation) |', '|---|---|---|---|');
for (const c of causeRows) p(`| ${c.name} | ${c.n} | ${c.resolved} | ${c.resolvedInSimulation} |`);
p(`| **Total** | **${causeRows.reduce((a, c) => a + c.n, 0)}** | **${causeRows.reduce((a, c) => a + c.resolved, 0)}** | **${causeRows.reduce((a, c) => a + c.resolvedInSimulation, 0)}** |`, '',
  `Fixed ${moved.fixed.length}; previously correct now incorrect ${moved.worse.length}${moved.worse.length ? ` (${moved.worse.map(r => `${r.scenario.id} "${r.scenario.text}"`).join('; ')})` : ''}; previously answered now refused ${moved.answerableNowRefused.length}.`, '',
  '| Earlier question group | Correct | Incorrect direct answers | Zero-tolerance |', '|---|---|---|---|');
for (const g of regression) p(`| ${g.name} | ${frac(g.m.correct, g.m.n)} | ${g.m.incorrectDirect} | ${Object.values(g.zero).reduce((a, b) => a + b, 0)} |`);
p('');

p('## 6. Every miss on the AI-3A frozen questions (rules in use)', '', '| Question | Language | Asked as | Expected | Got | Outcome | With proposed language |', '|---|---|---|---|---|---|---|');
now.forEach((r, i) => { if (ok(r)) return; p(`| ${esc(r.scenario.text)} | ${LANG[r.scenario.language]} | ${r.scenario.role ?? 'signed out'} | ${r.scenario.expect}${r.scenario.accept.length ? `: ${r.scenario.accept.join(' or ')}` : ''} | ${r.seen.kind}${r.seen.shown.length ? `: ${r.seen.shown.join(', ')}` : ''} | ${r.outcome} | ${ok(sim[i]) ? 'correct' : sim[i].outcome} |`); });
p('');

const md = `${L.join('\n')}\n`; const js = `${JSON.stringify(out, null, 1)}\n`;
const files = [['docs/ai/flexi-ai3a-evaluation-2026-12-28.md', md], ['src/assistant/evaluation/ai3a-evaluation.json', js]];
// Latency is the one figure that differs from run to run; the check compares everything else.
const steady = t => t.replace(/\| [0-9.]+ \|$/gm, '|').replace(/"p95ms": [0-9.]+,?/g, '');
let stale = 0;
for (const [rel, text] of files) { const f = path.join(ROOT, rel);
  if (process.argv.includes('--check')) { if (!fs.existsSync(f) || steady(fs.readFileSync(f, 'utf8')) !== steady(text)) { stale += 1; console.error(`stale: ${rel}`); } } else fs.writeFileSync(f, text); }
if (stale) process.exit(1);
if (!process.argv.includes('--check')) console.log(JSON.stringify({ single: { ai2e: [single.before.all.correct, single.before.all.n], ai3a: [single.now.all.correct, single.now.all.n], sim: [single.sim.all.correct, single.sim.all.n] }, byLanguage: Object.fromEntries(LANGS.map(l => [l, [single.before.byLanguage[l].correct, N[l].correct, single.sim.byLanguage[l].correct, N[l].n]])), turns: [multi.before.correct, multi.now.correct, multi.sim.correct, multi.now.turns], zero: single.now.zero, zeroSim: single.sim.zero, worse: newWorse.length, lab: lab.rulesInUse.map(d => [d.key, d.m.correct, d.m.incorrectDirect, d.newWrong, d.refusalsLost]), labSim: lab.withProposals.map(d => [d.key, d.m.correct, d.m.incorrectDirect, d.newWrong, d.refusalsLost]) }));
