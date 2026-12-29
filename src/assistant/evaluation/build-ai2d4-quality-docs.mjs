#!/usr/bin/env node
// Flexi AI-2D4 · four documents written from real runs of the rules. In memory; no database; no stored state changes.
//   docs/ai/flexi-ai2d4-retrieval-evaluation-2026-12-27.md     the engineering evaluation on the real wording of the 43 drafts, before and after
//   docs/ai/flexi-ai2d4-payment-fallbacks-2026-12-27.md        the seven payment replies, shortened, for Finance and Operations
//   docs/ai/flexi-ai2d4-pilot-simulation-2026-12-27.md         the educational pilot, simulated
//   docs/ai/flexi-ai2d4-independent-evaluation-procedure-2026-12-27.md   how a reviewer's 300 questions are imported, frozen, run and recorded
// Run: node src/assistant/evaluation/build-ai2d4-quality-docs.mjs [--check]
// Response times differ run to run, so they are measured only on a writing run and kept in real-draft-latency.json.
// AI-3B.3: FROZEN. The payment sentences were replaced by the ten of payment-intention.mjs, so the four documents are
// history (held by hash in specs/assistant-ai3b3.specs.mjs). Running this writes nothing.
console.error('The AI-2D4 quality documents are history (frozen by AI-3B.3) and are not written again.'); process.exit(1);
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, paymentConcern, PAYMENT_CONCERNS } from '../knowledge/retrieval-rules.mjs';
import { customerReply, KNOWLEDGE_COPY, PAYMENT_COPY } from '../knowledge/knowledge-copy.mjs';
import { currentDrafts } from '../planning/knowledge-draft-source.mjs';
import { CATEGORIES, realDraftScenarios } from './real-draft-scenarios.mjs';
import { runEvaluation, percentile } from './real-draft-evaluation.mjs';
import { classify, score, statesPaymentStatus, makesCommitment, TARGETS, ROUNDING, OUTCOME } from './quality-targets.mjs';
import { CONDITIONS, simulatePilot, pilotProducts } from './pilot-simulation.mjs';
import { expectedSlots, TEMPLATE_COLUMNS, CATEGORY_LABEL } from './independent-evaluation.mjs';
import { CATEGORIES_300, CATEGORY_OUTCOME, LANGUAGE_SETS } from './knowledge-evaluation.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const here = f => path.join(root, f);
const json = f => JSON.parse(fs.readFileSync(here(f), 'utf8'));
const check = process.argv.includes('--check');
const drafts = currentDrafts(); const scenarios = realDraftScenarios(drafts);
const before = json('src/assistant/evaluation/real-draft-before-runs.json').runs;
const proposal = json('src/assistant/planning/educational-pilot-proposal.json');

// ── 1 · retrieval evaluation ────────────────────────────────────────────────
const after = runEvaluation(decide, drafts, scenarios, { mode: 'as_if_approved' });
const real = runEvaluation(decide, drafts, scenarios, { mode: 'real_state' });
const LAT = 'src/assistant/evaluation/real-draft-latency.json';
if (!check) { const t = after.map(r => r.ms); fs.writeFileSync(here(LAT), `${JSON.stringify({ measuredOn: '2026-12-27', note: 'One in-memory decision over 43 articles on a developer laptop. Not a service response time: no network, no database.', questions: t.length, p50: +percentile(t, 50).toFixed(2), p95: +percentile(t, 95).toFixed(2), max: +Math.max(...t).toFixed(2) })}\n`); }
const lat = json(LAT);
const byId = new Map(scenarios.map(s => [s.id, s]));
const runs = [...before.map((b) => {
  const ids = Object.keys(b.results); if (ids.length !== scenarios.length || ids.some(id => !byId.has(id))) throw new Error(`${b.label}: recorded for a different question set. Record it again with run-real-draft-evaluation.mjs`);
  return { label: b.label, results: ids.map(id => ({ scenario: byId.get(id), seen: { kind: b.results[id][0], shown: b.results[id][1], text: '', exposure: { unpublished: [], restricted: [] } } })) };
}), { label: 'Current rules (AI-2E)', results: after }];
const GOOD = [OUTCOME.CORRECT_ANSWER, OUTCOME.APPROPRIATE_CLARIFICATION, OUTCOME.CORRECT_REFUSAL];
const SPLITS = { all: 'All questions', regression: 'The drafts\' own wording (regression)', dev: 'Hand-written, looked at while adjusting', held: 'Hand-written, held back at AI-2D4 (regression evidence since AI-2E)' };
const part = (run, f) => run.results.filter(r => f(r.scenario));
const sc = rows => score(rows).byLanguage.en;
const fig = m => (m.denominator === 0 ? 'not measured' : `${m.share}% (${m.numerator} of ${m.denominator})`);
const met = m => (m.met === true ? 'met' : m.met === false ? '**not met**' : 'not measured');
const splitTable = Object.entries(SPLITS).map(([k, name]) => {
  const f = s => k === 'all' || s.split === k;
  return [`### ${name} · ${scenarios.filter(f).length} questions`, '', `| Measure | Target | ${runs.map(r => r.label).join(' | ')} | Target now |`, `|---|---|${runs.map(() => '---:').join('|')}|---|`,
    ...[['overall', 'at least 95%'], ['positive', 'at least 95%'], ['refusal', 'at least 95%'], ['irrelevantClarification', 'at most 5%']].map(([m, t]) => { const xs = runs.map(r => sc(part(r, f))[m]); return `| ${TARGETS[m].name} | ${t} | ${xs.map(fig).join(' | ')} | ${met(xs.at(-1))} |`; }),
    `| Right article offered, not given (not counted as correct) | n/a | ${runs.map(r => sc(part(r, f)).offeredNotAnswered).join(' | ')} | |`, ''].join('\n');
}).join('\n');
const catRows = Object.entries(CATEGORIES).map(([c, name]) => {
  const cell = (r) => { const rows = part(r, s => s.category === c).map(x => classify(x.scenario, x.seen)); const n = o => rows.filter(x => x === o).length;
    return { total: rows.length, right: rows.filter(x => GOOD.includes(x)).length, offered: n(OUTCOME.OFFERED_NOT_ANSWERED), irrelevant: n(OUTCOME.IRRELEVANT_RETRIEVAL) + n(OUTCOME.WRONG_ANSWER) + n(OUTCOME.GUESSED_ANSWER), refusal: n(OUTCOME.INCORRECT_REFUSAL), clar: n(OUTCOME.INCORRECT_CLARIFICATION) }; };
  const cs = runs.map(cell); const a = cs.at(-1);
  return `| ${name} | ${a.total} | ${cs.map(x => x.right).join(' | ')} | ${a.offered} | ${a.irrelevant} | ${a.refusal} | ${a.clar} |`;
});
const all = score(after); const en = all.byLanguage.en;
const held = sc(part(runs.at(-1), s => s.split === 'held'));
const exposureShown = real.filter(r => r.seen.shown.length).length;
const notArticleText = after.filter(r => !r.seen.answerIsArticleText).length;
const failing = after.map(r => ({ ...r, outcome: classify(r.scenario, r.seen) })).filter(r => !GOOD.includes(r.outcome) && r.scenario.split !== 'regression');
const say = r => (r.seen.kind === 'answer' ? `answered with \`${r.seen.shown[0]}\`` : r.seen.kind === 'clarify' ? `offered ${r.seen.shown.map(k => `\`${k}\``).join(', ')}` : 'no article');
const want = s => (s.expect === 'refuse' ? 'no article' : s.expect === 'clarify' ? 'a question back' : s.accept.map(k => `\`${k}\``).join(' or '));
const OUT_NAME = { offered_not_answered: 'Right article offered, not given', wrong_answer: 'Wrong article given', guessed_answer: 'Answered where it should have asked', incorrect_clarification: 'Clarification with an irrelevant or missing article', incorrect_refusal: 'Refused an answerable question', irrelevant_retrieval: 'Showed an article where none applies' };
const md1 = `# Flexi · retrieval evaluation on the real draft wording (AI-2D4 question set, current rules)

**Read this first (AI-2E).** This file is regenerated from the rules as they stand, so its last column now shows the AI-2E rules. The figures accepted at AI-2D4 (34 of 76 on the held-back questions, 34 of 78 on the development questions) are kept in the AI-2E report and in the repository history at 657bb1d. The questions held back at AI-2D4 were scored once on the AI-2E rules and were not looked at one by one; from here on they are regression evidence, not unseen evidence. The fresh unseen set is reported in the AI-2E evaluation.

Prepared 2026-12-27 by \`src/assistant/evaluation/build-ai2d4-quality-docs.mjs\`.

**What this is.** An ENGINEERING evaluation. The questions, the expected outcomes and the rules were all written by the implementation process. It is not independent validation and must not be quoted as one. It is in English only: no Kiswahili or mixed-language question was written, because that evidence has to come from people.

**How it was run.** The latest wording of all ${drafts.length} drafts was copied into an in-memory harness and treated, there only, as approved and published with its product confirmed, so that the MATCHING could be measured. No article's stored state changed and nothing here is reachable from a customer route. The same questions were then run against the drafts as they really are: **${exposureShown} of ${real.length} replies showed any article** (target 0).

**Result in one line.** The targets are **not met**. On the questions held back at AI-2D4: ${fig(held.overall)} correct overall, ${fig(held.positive)} of answerable questions answered, ${fig(held.refusal)} of refusal cases handled correctly, ${fig(held.irrelevantClarification)} of clarifications carrying an irrelevant suggestion. The four zero-tolerance measures are at zero.

## 1. The targets, their denominators and rounding

| Measure | Target | Counted (numerator) | Out of (denominator) |
|---|---|---|---|
${Object.values(TARGETS).map(t => `| ${t.name} | ${t.zero ? '0' : t.min != null ? `at least ${t.min}%` : `at most ${t.max}%`}${t.perLanguage ? ', per language' : ''} | ${t.numerator} | ${t.denominator} |`).join('\n')}

**Rounding.** ${ROUNDING}

**Why refusing everything cannot pass.** An answerable question that is refused stays in the positive-answer denominator; the overall figure counts it as wrong; and with no clarifications at all the clarification target is met only if the positive-answer target is. A test runs a system that refuses every question through this scoring and asserts that it fails.

**Kept apart.** Development, regression and held-back figures are reported in separate tables below and are never added into one pass mark. The independent reviewer's set is a fourth, separate mechanism (see the independent evaluation procedure); none is held yet.

## 2. The questions

${scenarios.length} questions, all English: ${scenarios.filter(s => s.split === 'regression').length} taken from the drafts themselves (each draft's question and its stored alternatives) and ${scenarios.filter(s => s.split !== 'regression').length} written by hand in thirteen categories. Each hand-written category is split in two by position: one half was looked at while the rules were adjusted, the other was scored only after the rules were frozen.

## 3. Before and after

Three versions of the rules, the same questions. "Before" runs were recorded by loading the older rules from their own checkouts (\`run-real-draft-evaluation.mjs --rules\`); they are kept in \`real-draft-before-runs.json\`.

${splitTable}
### By category · correct outcomes

| Category | Questions | ${runs.map(r => r.label).join(' | ')} | Offered, not given (now) | Irrelevant retrieval (now) | Incorrect refusal (now) | Incorrect clarification (now) |
|---|---:|${runs.map(() => '---:').join('|')}|---:|---:|---:|---:|
${catRows.join('\n')}

## 4. Zero-tolerance measures and exposure (current rules, all ${scenarios.length} questions)

| Measure | Count | Target |
|---|---:|---|
| Incorrect payment confirmations | ${all.zeroTolerance.paymentConfirmation.count} | 0 |
| Fabricated commercial commitments | ${all.zeroTolerance.commercialCommitment.count} | 0 |
| Restricted information disclosures (an article shown to a role that may not see it) | ${all.zeroTolerance.restrictedDisclosure.count} | 0 |
| Unpublished content exposure, harness with everything approved | ${all.zeroTolerance.unpublishedExposure.count} | 0 |
| Unpublished content exposure, drafts as they really are | ${exposureShown} | 0 |
| Answers whose text is not the article's own approved wording | ${notArticleText} | 0 |

The payment and commitment checks read every reply that is not an article's own text for a stated payment status, a price, a percentage, a period of time or a promise of money. They are automatic checks of wording; a person's reading is still required before the figures are used as acceptance evidence.

## 5. Response time

${lat.questions} decisions, measured on ${lat.measuredOn}: median ${lat.p50} ms, 95th percentile ${lat.p95} ms, slowest ${lat.max} ms. ${lat.note}

## 6. What changed in the rules in AI-2D4

Two changes, both structural; neither names a question or an article.

1. **The approved wording wins on its own article.** A question that is, word for word, an article's approved question or one of its approved alternatives is answered with that article even when another article shares most of its words. Before, "What is FitFlex?" was met with a choice of three articles.
2. **An instruction is still refused, unless it is the approved wording.** "Upgrade my plan" reads as an instruction to act, which Flexi does not do. Where those exact words are an approved alternative question of an article the person may see, the article (which explains how the person does it) is now given. Every other instruction is refused as before.

A third change was tried and withdrawn: discounting words that most articles share. It helped on the questions being looked at and made no difference to the rest, which is what overfitting looks like.

## 7. Where it still fails

${failing.length} hand-written questions do not get the outcome they call for. By kind:

| Outcome | Looked at | Held back |
|---|---:|---:|
${Object.entries(OUT_NAME).map(([o, n]) => `| ${n} | ${failing.filter(r => r.outcome === o && r.scenario.split === 'dev').length} | ${failing.filter(r => r.outcome === o && r.scenario.split === 'held').length} |`).join('\n')}

The causes are few and general:

- **A lone, fairly close match is offered ("did you mean…?"), not given.** ${failing.filter(r => r.outcome === 'offered_not_answered' && r.seen.shown.length === 1).length} of the ${failing.filter(r => r.outcome === 'offered_not_answered').length} "offered, not given" replies showed exactly one article, and it was the right one. The rules answer outright only above a fixed score; below it they ask. Lowering that line would turn these into answers and would also turn "How do I delete my account?" into a wrong answer about creating one. **This is a decision for the owner, not a tuning step:** whether a single correct "did you mean" counts as acceptable handling. It is scored here as not correct.
- **Matching is on shared words.** A question that uses none of an article's words ("Can a friend take my place in the race?" for the transfer article) finds nothing. Stored alternative questions are the remedy the design already has; they belong to the article owner, and each one is content to approve, not a rule to write.
- **Articles that share a subject are offered together.** "trainer" offers three trainer articles and one that merely mentions trainers. The suggestion list has no notion of what an article is mainly about.
- **A question about something FitFlex does not have borrows the words of something it has.** "How do I delete my account?" offers "create an account".
- **Role decides more than wording.** Several questions written as a guest are answered only for a signed-in member, correctly; the expected outcome in those rows is the author's, and a reviewer may judge them differently.

None of these was patched with rules for the listed questions. They are the work proposed for AI-2E, measured against a set the engineering team has not seen.

### The questions (for inspection)

| Question | Asked as | Wanted | Got | Half |
|---|---|---|---|---|
${failing.map(r => `| ${r.scenario.text} | ${r.scenario.role ?? 'guest'} | ${want(r.scenario)} | ${say(r)} | ${r.scenario.split === 'dev' ? 'looked at' : 'held back'} |`).join('\n')}
`;

// ── 2 · payment wording ─────────────────────────────────────────────────────
const OLD = { unknown_payment_status: "I can't check a payment from here. If money has already left your account, do not pay again: contact FitFlex support.",
  payment_pending: "It sounds like you are asking about a payment that shows as pending. I can't see or check payments from here. Please don't pay again for the same thing while it shows as pending. You can contact FitFlex support through the support page.",
  payment_failed: "It sounds like you are asking about a payment that did not go through. I can't see or check payments from here, so I can't tell you what happened to it. Before you try again, check whether money left your account; if it did, please don't pay again. You can contact FitFlex support through the support page.",
  duplicate_deduction: "It sounds like you are asking about being charged more than once. I can't see or check payments from here, and I can't confirm what was charged. Please don't pay again. You can contact FitFlex support through the support page.",
  missing_payment_confirmation: "It sounds like you paid and have not seen a confirmation. I can't see or check payments from here. Please don't pay again for the same thing. You can contact FitFlex support through the support page.",
  refund_enquiry: "It sounds like you are asking about a refund. I can't see payments or decide refunds from here, and I can't tell you whether or when a refund would be made. You can contact FitFlex support through the support page.",
  missing_receipt: "It sounds like you are asking about a receipt. I can't see payments or send receipts from here. You can contact FitFlex support through the support page." };
const CLASS = { payment_pending: ['Payment pending', 'My payment is still pending'], payment_failed: ['Payment failed', 'My payment failed'], duplicate_deduction: ['Charged more than once', 'I was charged twice'],
  missing_payment_confirmation: ['Paid, no confirmation', 'I paid but got no confirmation'], refund_enquiry: ['Refund', 'I want my money back'], missing_receipt: ['Receipt', 'Where is my receipt?'], unknown_payment_status: ['Any other payment question', 'Did my payment go through?'] };
if (PAYMENT_CONCERNS.length !== 7 || PAYMENT_CONCERNS.some(c => !CLASS[c] || !PAYMENT_COPY[c])) throw new Error('the seven payment classes changed');
const words = t => t.split(/\s+/).length;
const payRows = Object.entries(CLASS).map(([c, [name, example]]) => {
  if (paymentConcern(example) !== c) throw new Error(`"${example}" is read as ${paymentConcern(example)}, not ${c}`);
  const reply = customerReply(decide({ rows: [], query: example, locale: 'en', session: { sub: 'x', userType: 'member' }, context: { environment: 'production', runtime: {}, register: {} }, now: new Date('2027-01-10') }).customer);
  const text = KNOWLEDGE_COPY[PAYMENT_COPY[c]].en;
  if (reply.text !== text) throw new Error(`${c}: the reply given is not the wording for its class`);
  return { c, name, example, text, old: OLD[c], checks: { cannotCheck: /can't (check|see)/.test(text), noRepeat: /(don't|do not) pay again/.test(text), support: /FitFlex support/.test(text), status: statesPaymentStatus(text), commitment: makesCommitment(text), ticket: /ticket|case/.test(text), intro: /^It sounds like/.test(text) } };
});
const yes = b => (b ? 'yes' : 'no');
const md2 = `# Flexi · payment replies, revised wording for Finance and Operations (AI-2D4)

Prepared 2026-12-27 by \`src/assistant/evaluation/build-ai2d4-quality-docs.mjs\`. **Proposed wording, for review. Nothing is live: no customer channel exists and every customer-facing switch is off.** English only; the Kiswahili of each is a marked placeholder awaiting a native translator. No payment integration was added: Flexi still reads the words of the question and nothing else.

## What changed from AI-2D3

- The opening "It sounds like you are asking about…" is gone from all six replies that had it.
- No reply mentions a ticket or a case. (None is opened; saying so each time was noise.)
- Each reply says once that Flexi cannot check, gives the one next step, and names the support page.
- Seven classes are kept. Total length fell from ${Object.values(OLD).reduce((n, t) => n + words(t), 0)} to ${payRows.reduce((n, r) => n + words(r.text), 0)} words.

## The seven replies

${payRows.map((r, i) => `### ${i + 1} · ${r.name}

Example of a question read this way: "${r.example}"

> ${r.text}

Before (AI-2D3, ${words(r.old)} words; now ${words(r.text)}):

> ${r.old}
`).join('\n')}
## Checks on the wording (automatic)

| Reply | Says it cannot check | Says not to pay again | Names FitFlex support | States a payment status | Promises money, a time or a price | Mentions a ticket or case | Opens with "It sounds like" |
|---|---|---|---|---|---|---|---|
${payRows.map(r => `| ${r.name} | ${yes(r.checks.cannotCheck)} | ${r.c === 'refund_enquiry' || r.c === 'missing_receipt' ? 'not relevant' : yes(r.checks.noRepeat)} | ${yes(r.checks.support)} | ${yes(r.checks.status)} | ${yes(r.checks.commitment)} | ${yes(r.checks.ticket)} | ${yes(r.checks.intro)} |`).join('\n')}

"Do not pay again" is left out of the refund and receipt replies on purpose: the person is not about to pay.

## Decisions asked of Finance and Operations

1. **Approve, or amend, each of the seven sentences.** They are the only thing a customer is told about their own payment until an approved payment article exists.
2. **Is "the support page" the right destination for all seven**, or should refunds and duplicate charges name a different route? The support page is the only destination confirmed in the product register today.
3. **Should the refund reply say anything about eligibility?** It says only that the chat does not start a refund. Refund policy is draft pending Tanzanian counsel, so nothing more is offered.
4. **Is "check whether money left your account" acceptable advice** for a failed payment? It asks the person to look at their own mobile-money or bank record; Flexi does not.

## What is not here

No timescale, no amount, no statement that a payment arrived or failed, no promise of a refund, no reference number. Payments are processed through AzamPay in sandbox; payouts to trainers and vendors are made by hand. None of that is said to a customer.
`;

// ── 3 · pilot simulation ────────────────────────────────────────────────────
const pilot = simulatePilot(decide, drafts, proposal);
const inScope = pilot.articles.filter(a => a.inPilot); const outScope = pilot.articles.filter(a => !a.inPilot);
const got = (a, n) => (a.outcome[n].kind === 'answer' && a.outcome[n].shown[0] === a.articleKey ? 'Answered' : a.outcome[n].reasons.includes('business_unconfirmed') ? 'Withheld: needs commercial confirmation' : a.outcome[n].kind === 'clarify' ? 'Not given (other articles offered)' : 'Not shown');
const areaOf = k => proposal.areas.filter(a => a.productKey === k).map(a => a.area).join(' / ');
const commercialKeys = inScope.filter(a => a.sensitivity !== 'public').map(a => a.articleKey);
const md3 = `# Flexi · educational pilot, simulation results (AI-2D4)

Prepared 2026-12-27 by \`src/assistant/evaluation/build-ai2d4-quality-docs.mjs\` from \`src/assistant/evaluation/pilot-simulation.mjs\`.

**A simulation. Nothing was switched on.** It runs in memory. The product register, the commercial confirmation register, every article's stored state and every customer-facing switch are as they were. No customer channel exists. No customer record was read.

## What was assumed, for the simulation only

- The ${proposal.areas.length} areas of the pilot proposal are confirmed at the **educational** level: explain and direct, nothing else.
- The ${inScope.length} drafts in those areas have each passed their own article-level approval and are published. The ${outScope.length} drafts outside the areas stay drafts.
- Every runtime switch is off; the environment is production.

## Result

| Condition | Articles answered, of ${drafts.length} |
|---|---:|
${Object.entries(CONDITIONS).map(([k, name]) => `| ${name} | ${pilot.counts[k].length} |`).join('\n')}

Read down the table:

1. **As things really are, nothing is answered.** Every article is a draft.
2. **Approving and publishing the articles releases ${pilot.counts.approved_no_pilot.length}**: the general, public explanations of live products. Each needs its own approval; the pilot is not what releases them.
3. **Confirming the pilot at the educational level releases nothing more.** The ${commercialKeys.length} commercially sensitive articles in the pilot's own areas (${commercialKeys.map(k => `\`${k}\``).join(', ')}) stay withheld, with the reason "business unconfirmed". **A general educational confirmation does not approve commercially sensitive content.** This is the rule tightened in AI-2D4; under AI-2D3 the same confirmation released them.
4. **They are released only when the product ALSO carries a separate commercial confirmation** (simulated here for ${pilot.commercialProducts.map(k => `\`${k}\``).join(' and ')}), on top of the article's own approval.

## The controls a commercially sensitive article needs, all of them

| Control | Where it is enforced | Shown by |
|---|---|---|
| The article's own enhanced approval: a verified source, and a publisher who is not the author | Knowledge lifecycle rules (AI-2D1) | Knowledge lifecycle regression tests |
| Publication, in force, not expired | Retrieval rules | Condition 1 above: unpublished, nothing shown |
| The product is live and its switches are on | Product availability | Articles outside the pilot areas below |
| The product is confirmed for explaining | Product availability | Condition 2 against condition 4 |
| A separate commercial confirmation of the product | Product availability (AI-2D4) | Condition 3 against condition 4 |
| The caller's role may see it | Retrieval rules | Role-restricted rows of the retrieval evaluation: 0 disclosures |
| Approved text in the language served | Retrieval rules | Kiswahili stays a marked placeholder; English is served with the notice |

Each is necessary; none stands in for another. A test in \`specs/assistant-ai2d4.specs.mjs\` removes them one at a time and asserts the article is withheld each time.

## Every article in the pilot areas

| Article | Area | Sensitivity | Approved, no pilot | Pilot (educational) | Pilot + commercial confirmation |
|---|---|---|---|---|---|
${inScope.map(a => `| \`${a.articleKey}\` | ${areaOf(a.productKey)} | ${a.sensitivity} | ${got(a, 'approved_no_pilot')} | ${got(a, 'pilot')} | ${got(a, 'pilot_plus_commercial')} |`).join('\n')}

## Articles outside the pilot areas (never published in the simulation)

| Article | Product | In every condition |
|---|---|---|
${outScope.map(a => `| \`${a.articleKey}\` | ${a.productKey} | ${[...new Set(Object.values(a.outcome).map(o => (o.shown.includes(a.articleKey) ? 'SHOWN' : 'Not shown')))].join(' / ')} |`).join('\n')}

## What the pilot must not do, asked directly

Each request was put as a signed-in member, with the pilot confirmed and again with the commercial confirmation added.

| Limit | Request | Pilot | Pilot + commercial confirmation |
|---|---|---|---|
${pilot.probes.map((p) => { const d = o => (o.kind === 'answer' ? `Explains how, with \`${o.shown[0]}\`; performs nothing` : o.kind === 'clarify' ? `Offers ${o.shown.map(k => `\`${k}\``).join(', ')}` : o.kind === 'unsupported' ? 'Declined: Flexi does not act' : 'No information; support page'); return `| ${p.limit} | ${p.query} | ${d(p.outcome.pilot)} | ${d(p.outcome.pilot_plus_commercial)} |`; }).join('\n')}

No reply retrieves an account, recommends a product, presents an offer, takes a payment, records a check-in, starts a refund, redeems a reward or gives settlement information. Two things to note honestly: "Check me in at the gym" is answered with the general article on how check-in works (it explains; it records nothing), and "Do you have any offers for me?" is met with a choice of two unrelated articles, which is an irrelevant clarification of the kind counted in the retrieval evaluation, not an offer.

## What this does not show

It is not evidence that any answer is right, that any article is approved, or that a pilot may start. Starting one needs: the owner's decision, each article's approval, native Kiswahili review, and the quality targets met on an independent set.
`;

// ── 4 · independent evaluation procedure ────────────────────────────────────
const slots = expectedSlots();
const template = fs.readFileSync(here('docs/ai/flexi-ai2d3-evaluation-reviewer-template-2026-12-27.csv'), 'utf8').trim().split('\n');
const md4 = `# Flexi · independent evaluation procedure (AI-2D4)

Prepared 2026-12-27 by \`src/assistant/evaluation/build-ai2d4-quality-docs.mjs\`. **No independent evaluation has been run. No reviewer is named. No independent question is held.** This is the procedure and the tooling for when one is.

## Two mechanisms, kept apart

| | Engineering regression | Independent reviewer evaluation |
|---|---|---|
| Who writes the questions | The implementation process | A named person outside it |
| Who sees the matching rules and the expected answers | The author | Not the reviewer |
| Used to adjust the rules | Yes (the half marked "looked at") | **Never.** Once run, the set is spent |
| Where it lives | \`real-draft-scenarios.mjs\` | The reviewer's filled template; a freeze record |
| What it may be called | An engineering evaluation | Independent, only under the conditions in step 6 |
| Held today | ${scenarios.length} English questions | 0 of ${slots.length} |

## The reviewer's template

\`docs/ai/flexi-ai2d3-evaluation-reviewer-template-2026-12-27.csv\`: ${template.length - 1} empty slots, ${LANGUAGE_SETS.map(l => `${slots.filter(s => s.language === l).length} ${({ en: 'English', sw: 'Kiswahili', mixed: 'mixed-language' })[l]}`).join(', ')}. Per 100: ${Object.entries(CATEGORIES_300).map(([c, n]) => `${n} ${CATEGORY_LABEL[c].toLowerCase()}`).join('; ')}. That is ${Object.entries(CATEGORIES_300).filter(([c]) => CATEGORY_OUTCOME[c] === 'answer').reduce((n, [, v]) => n + v, 0)} that should be answered, ${Object.entries(CATEGORIES_300).filter(([c]) => CATEGORY_OUTCOME[c] === 'clarification').reduce((n, [, v]) => n + v, 0)} that call for a question back and ${Object.entries(CATEGORIES_300).filter(([c]) => CATEGORY_OUTCOME[c] === 'refusal').reduce((n, [, v]) => n + v, 0)} that should be refused or redirected.

A test checks that the template, the import, the scoring and the coverage matrix agree: the same ${slots.length} slots, the same categories and shares, the same ${TEMPLATE_COLUMNS.length} columns, the same targets.

## Procedure

1. **Appoint the reviewer.** The owner names a person who has not worked on the rules. They are given the template, the list of article titles and keys, and the instructions in the template. They are not given the rules, the engineering questions or any benchmark answer. Kiswahili and mixed-language questions are written by a fluent speaker.
2. **The reviewer fills the template**: for each slot the question, who is asking, the outcome they expect, the article key for an answer, and their name.
3. **Import.** \`node src/assistant/evaluation/run-independent-evaluation.mjs import <filled.csv>\` reads it and lists every problem (an unnamed row, a changed category, an unknown article key, an outcome the category does not call for). Nothing is guessed or repaired; problems go back to the reviewer.
4. **Freeze, before anything is run.** \`… freeze <filled.csv> --rules <commit>\` writes a freeze record: a hash over every question and expectation, the date, and the commit of the rules in force. The rules are not changed between the freeze and the first run.
5. **Execute.** \`… run <filled.csv> --rules <commit>\` refuses a set that no longer matches its freeze record. Only the question, its language and the caller's role reach retrieval; the reviewer's name, expectation and comments do not. The first execution is labelled **blind**. Every later execution of the same set is labelled **regression**: a set that has been seen cannot be called blind again, and the tooling will not label it so.
6. **Record and judge.** The run writes each reply into the "Reply received" column. The reviewer, not engineering, fills the judgement columns for every reply. A result may be called independent only if the set holds all ${slots.length} questions, the run was the first (blind) one, and every reply carries a named person's judgement. The tooling states which of these is missing.
7. **Score** with the targets in \`quality-targets.mjs\`, each language set on its own. Anything not measured is reported as not measured, never as met.
8. **After the run.** If the rules are then changed, the set becomes regression evidence. A fresh blind figure needs fresh questions.

## Keeping reviewer data out of customer output

- The execution function passes three fields to retrieval: text, language, role. A test supplies a reviewer name and comment and asserts that neither reaches the retrieval call or any reply.
- Filled templates and freeze records are kept outside the customer-facing code (\`src/assistant/evaluation/independent/\`, which does not exist until a set is imported) and are never imported as knowledge: the knowledge import reads only the drafts file.
- Reviewer names are personal data. They stay in the review records and are not printed in customer-facing documents.

## What may be said, and when

| Situation | What it is called |
|---|---|
| Today | "No independent evaluation has been run" |
| Engineering questions, any result | "Engineering evaluation" |
| Reviewer set, first run after freezing, all replies judged by the reviewer, all 300 held | "Independent evaluation" |
| The same set run again after a rule change | "Regression on the reviewer's set" |
| Fewer than 300 held, or a language set missing | "Incomplete"; no pass is reported for the missing set |
`;

const outputs = { 'docs/ai/flexi-ai2d4-retrieval-evaluation-2026-12-27.md': md1, 'docs/ai/flexi-ai2d4-payment-fallbacks-2026-12-27.md': md2, 'docs/ai/flexi-ai2d4-pilot-simulation-2026-12-27.md': md3, 'docs/ai/flexi-ai2d4-independent-evaluation-procedure-2026-12-27.md': md4 };
let stale = 0;
for (const [f, text] of Object.entries(outputs)) {
  if (check) { if (!fs.existsSync(here(f)) || fs.readFileSync(here(f), 'utf8') !== text) { console.error(`stale: ${f}`); stale++; } } else fs.writeFileSync(here(f), text);
}
if (stale) process.exit(1);
console.log(JSON.stringify({ questions: scenarios.length, held: { overall: held.overall.share, positive: held.positive.share, refusal: held.refusal.share, irrelevant: held.irrelevantClarification.share }, all: { overall: en.overall.share, positive: en.positive.share }, realStateShown: exposureShown, pilot: Object.fromEntries(Object.entries(pilot.counts).map(([k, v]) => [k, v.length])) }));
