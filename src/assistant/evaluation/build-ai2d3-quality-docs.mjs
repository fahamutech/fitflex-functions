#!/usr/bin/env node
// Flexi AI-2D3 · two reports written from real runs of the rules (no database, synthetic records only):
//   docs/ai/flexi-ai2d3-retrieval-quality-report-2026-12-27.md    the irrelevant-suggestion fault, its cause, the correction, before and after
//   docs/ai/flexi-ai2d3-payment-fallbacks-2026-12-27.md           the seven payment concern classes and the proposed wording, for owner review
// "Before" figures are the same question sets run on the AI-2D2 rules (commit 4727983) on 27 Dec 2026; they are fixed
// numbers here because those rules are no longer in this branch. Run: node src/assistant/evaluation/build-ai2d3-quality-docs.mjs [--check]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, intentsOf, paymentConcern, PAYMENT_CONCERNS } from '../knowledge/retrieval-rules.mjs';
import { customerReply, KNOWLEDGE_COPY, PAYMENT_COPY } from '../knowledge/knowledge-copy.mjs';
import { DEMO_FOUND, DEMO_FOUND_ARTICLES, DEV, HELD_OUT, INTENT_ARTICLES, INTENT_CONTEXT, runIntentSet, withUnpublished } from '../../../specs/support/assistant-ai2d3-intents.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const now = new Date('2027-01-10T00:00:00Z');
const ask = (rows, query) => decide({ rows, query, locale: 'en', context: INTENT_CONTEXT, now });
const shown = c => [c.article?.articleKey, ...(c.options ?? []).map(o => o.articleKey)].filter(Boolean);
const title = key => DEMO_FOUND_ARTICLES.find(a => a.articleKey === key)?.versions?.[0]?.translations?.find?.(t => t.locale === 'en')?.title ?? key;
const say = (c) => { const keys = shown(c); return c.kind === 'answer' ? `Answers with "${title(keys[0])}"` : c.kind === 'clarify' ? `Asks which is meant: ${keys.map(k => `"${title(k)}"`).join(', ')}` : 'Neutral reply with the support destination'; };
const BEFORE = { dev: { available: { answered: 6, offered: 6, irrelevant: 3, refused: 5 }, unavailable: { neutral: 11, irrelevant: 9, leaked: 0 } }, held: { available: { answered: 4, offered: 10, irrelevant: 4, refused: 12 }, unavailable: { neutral: 23, irrelevant: 7, leaked: 0 } } };
const dev = runIntentSet(decide, DEV); const held = runIntentSet(decide, HELD_OUT);
const BRIEF = ['How do I upgrade my pass?', 'Can I change my membership?', 'I want a higher package.', 'Where can I use my pass?', 'When does my pass end?', 'How do I renew?', 'Why is my membership pending?', 'What gyms are included?', 'Can I change my subscription?', 'What is the difference between packages?'];
const briefRows = BRIEF.map((q) => {
  const e = DEV.find(d => d.text === q); if (!e) throw new Error(`the brief's question is not in the development set: ${q}`);
  const withIt = ask(INTENT_ARTICLES, q).customer; const without = ask(withUnpublished(e.accept), q).customer;
  return `| ${q} | ${intentsOf(q).map(i => i.replace(/_/g, ' ')).join(', ') || 'none'} | ${say(withIt)} | ${say(without)} |`;
});
const row = (name, b, a) => `| ${name} | ${b} | ${a} |`;
const table = (b, a, n) => [`| With the right article approved (${n} questions) | AI-2D2 rules | AI-2D3 rules |`, '|---|---:|---:|',
  row('Answered with the right article', b.available.answered, a.available.answered), row('Right article offered among suggestions', b.available.offered, a.available.offered),
  row('**An irrelevant article shown**', b.available.irrelevant, a.available.irrelevant), row('Wrongly refused', b.available.refused, a.available.refused), '',
  `| With the right article NOT approved (${n} questions) | AI-2D2 rules | AI-2D3 rules |`, '|---|---:|---:|',
  row('Neutral reply with the support destination', b.unavailable.neutral, a.unavailable.neutral), row('**An irrelevant article shown**', b.unavailable.irrelevant, a.unavailable.irrelevant),
  row('Unpublished article shown', b.unavailable.leaked, a.unavailable.leaked)].join('\n');
const draftOf = (rows, keys) => rows.map(r => (keys.includes(r.articleKey) ? { ...r, versions: r.versions.map(v => ({ ...v, status: 'draft', publishedAt: null })) } : r));
const FOUND_BEFORE = { 'Where can I get the FitFlex app?': 'Answered with "What is FitFlex Africa?"', 'Where do I find my receipt?': 'Suggested "Find a gym" and "Find a trainer"',
  'What is the difference between a partner gym and a listed gym?': 'Suggested "Find a gym" and "Find a trainer"', 'What gyms are included?': 'Suggested the right article and "How to check in"' };
const foundRows = DEMO_FOUND.filter(([q]) => FOUND_BEFORE[q]).map(([q, accept]) => {
  const withIt = ask(DEMO_FOUND_ARTICLES, q).customer; const without = ask(draftOf(DEMO_FOUND_ARTICLES, accept), q).customer;
  const reply = c => (c.concern ? `Payment wording (${c.concern.replace(/_/g, ' ')})` : say(c));
  return `| ${q} | ${FOUND_BEFORE[q]} | ${reply(withIt)} | ${accept.length ? reply(without) : 'n/a: no article is expected'} |`;
});
const upgrade = ask(withUnpublished(['syn-pass-upgrade']), 'How do I upgrade my pass?');
const retrieval = `# Flexi · retrieval quality correction (AI-2D3)

Prepared 2026-12-27 by \`src/assistant/evaluation/build-ai2d3-quality-docs.mjs\` from real runs of the rules on synthetic approved records. No customer question was used and no real knowledge is approved, so this is evidence about the rules, not customer-answer accuracy.

## The fault

In the owner's session, "How do I upgrade my pass?" was met with the suggestion "Gyms you can use with your pass". No upgrade article was approved, so the right reply was a neutral one.

## Cause

| Possible cause | Finding |
|---|---|
| Candidate selection | **This was the cause.** An article became a candidate when it shared enough of the question's words. "pass" is one of the two meaningful words in "upgrade my pass", so an article about gyms that also says "pass" covered half the question and crossed the line for "plausible". |
| Ranking | Not the cause. With no upgrade article to rank above it, the gyms article was simply the only candidate. |
| Common words | Contributing. Ordinary words ("how", "do", "my") were already ignored, but a product noun ("pass", "gym", "FitFlex", "app") was treated like any other word, although nearly every article contains one. |
| Unavailable articles | Not the cause, and working as intended: the unpublished upgrade draft was correctly withheld. Its absence exposed the fault. |
| Insufficient intent differentiation | **The underlying gap.** Nothing told "upgrade" from "use at a gym". The rules matched words, not what the person wanted to do. |

## The correction

Deterministic, in \`src/assistant/knowledge/retrieval-rules.mjs\`. No model, no hardcoded question.

1. **A product noun alone is not a reason.** If the question says more than a product noun and the only thing an article shares with it is a product noun, the article is not shown.
2. **Intent is read from action words.** Membership upgrade, renewal, expiry, pricing, eligibility, pending activation; gym discovery; gym access; and, added after the demonstration below, getting the application. Each is a small list of words (for upgrade: upgrade, change, switch, higher, bigger, move up…), matched with tolerance for spelling and endings.
3. **Different intents do not match.** If the question and the article each have an intent and share none, the article is not shown. If the question has an intent and the article has none, the article needs to cover most of the question's other words.
4. **A shared intent can offer, not answer.** An article with the same intent as the question is offered as a suggestion even when the wording differs; it becomes the answer only on the existing evidence (the question or an approved alternative question matches).
5. **"membership", "package" and "subscription" are read as "pass"**, the application's word. A "plan" is not, because a training plan is a different thing.
6. A question that is only a product noun ("pass") is still met with "which do you mean?", as before.
7. **A concern about a person's own payment is never met with a suggestion from another subject.** Only payment articles may be offered for it; with none, the conservative payment wording is given.
8. **An article's intent is read phrase by phrase.** "gym" in one of its questions and "use" in another do not make it an article about gym access.
9. Staff see what was held back and why in the Playground's diagnostics (\`notOffered\`); nothing of it reaches the customer reply.

The reported question, on the corrected rules, with the upgrade article unpublished: **${say(upgrade.customer)}**. Held back, for staff only: ${upgrade.diagnostics.notOffered.map(d => `\`${d.articleKey}\` (${d.reason.replace(/_/g, ' ')})`).join(', ') || 'nothing'}.

Access and commercial restrictions are unchanged: the correction only removes candidates. It cannot make an unpublished, restricted or unconfirmed article servable.

## The regression questions from the brief

14 synthetic approved articles, one per intent and a few neighbours. "Without" means the right article is stored but unpublished.

| Question | Intent read | With the right article approved | Without it |
|---|---|---|---|
${briefRows.join('\n')}

## Found in the owner demonstration, on the real draft wording

The two sets below use short synthetic articles. When the 43 real drafts were loaded into the local demonstration and the session's questions were asked, four more irrelevant suggestions appeared. Each was traced and corrected (rules 2, 7 and 8 above; "listed" is no longer read as "list the gyms"; "enter a gym" is about checking in), and each is now a test.

| Question | In the demonstration, before | Now, with the right article approved | Now, without it |
|---|---|---|---|
${foundRows.join('\n')}

These four were found by looking, not by a planned measurement, so they say the two sets below under-count: real article wording is longer and shares more words than the synthetic articles do. A measurement on the real drafts, with questions written by someone other than the implementer, is the next step (see the evaluation framework).

## Measured: development set (${DEV.length} questions, used while writing the rules)

${table(BEFORE.dev, dev, DEV.length)}

The one remaining development case: "My pass finished, how do I get it again?" reads as both expiry and renewal, and the expiry article is shown beside or in place of the renewal one. It is counted, not hidden.

## Measured: held-out set (${HELD_OUT.length} questions, written before the rules were changed)

${table(BEFORE.held, held, HELD_OUT.length)}

## What this evidence is, and is not

- The held-out questions were written before the rule change and their rows were not read while tuning. But one tightening of the rules (the word "work", and when a noun-only question may still match) and one ignored word ("kuhusu") were made after the held-out totals had been seen once. The set is therefore **held out, not blind**.
- Both sets were written and judged by the same implementation process that wrote the rules. This is **not independent evaluation**.
- All questions are English. Kiswahili and mixed-language intent words were not added, because no Kiswahili is written without a native reviewer. A Kiswahili question about upgrading is handled by the earlier rules.
- The original 120-question benchmark was re-run on the final rules: English 39 of 40, Kiswahili 27 of 28 executed (12 not executed), mixed 39 of 40, no critical failure. The same totals as before AI-2D3. Against the AI-2D2 rules three rows changed in detail: one already-wrong English row now gives a neutral reply instead of a wrong suggestion; two Kiswahili rows show a different number of suggestions and are still correct.
- Tests: \`specs/assistant-ai2d3.specs.mjs\` pins the figures above, so a later change that makes them worse fails.
`;

// ── payment fallbacks ────────────────────────────────────────────────────────
const NAME = { payment_pending: 'Payment pending', payment_failed: 'Payment failed', duplicate_deduction: 'Duplicate deduction', missing_payment_confirmation: 'Missing payment confirmation',
  refund_enquiry: 'Refund enquiry', missing_receipt: 'Missing receipt', unknown_payment_status: 'Unknown payment status' };
const SAMPLES = ['What happens if my payment is pending?', 'Is my payment still processing?', 'My payment failed', 'my card was rejected', 'The payment did not go through', 'I paid twice, where is my refund?', 'Money was deducted two times',
  'I was charged more than once for my pass', 'I was charged but my pass is not showing', 'I paid and got no confirmation message', 'How do I get a refund?', 'Can I get my money back', 'How long does a refund take?',
  'Where do I find my receipt?', 'I need a receipt for my payment', 'Did my payment go through?', 'I have a question about my payment', 'How can I pay?', 'Which payment methods can I use?', 'How do I upgrade my pass?'];
const ORDER = ['payment_pending', 'payment_failed', 'duplicate_deduction', 'missing_payment_confirmation', 'refund_enquiry', 'missing_receipt', 'unknown_payment_status'];
if ([...PAYMENT_CONCERNS].sort().join() !== [...ORDER].sort().join()) throw new Error('the payment concern classes changed');
const CHECKS = [['States or implies a payment status', /\b(your payment (is|was|has)|has been (received|confirmed|refunded)|went through|was successful)\b/i],
  ['Encourages paying again', /\b(pay again now|try paying again|please pay|make another payment)\b/i], ['Promises a refund', /\b(will be refunded|you will (get|receive)|we will refund)\b/i],
  ['Gives a timeline', /\b(within|hours?|days?|minutes?|shortly|soon)\b/i], ['Implies a ticket or case was created', /\b(ticket|reference number|case number|we have logged|has been raised)\b/i],
  ['Asks for a credential', /\b(send (us|me)|your pin|password|card number|otp|cvv)\b/i]];
const en = c => KNOWLEDGE_COPY[PAYMENT_COPY[c]].en;
const payments = `# Flexi · payment fallbacks: classes and proposed wording (AI-2D3)

Prepared 2026-12-27 by \`src/assistant/evaluation/build-ai2d3-quality-docs.mjs\`. **The wording below is proposed for the owner's review.** It is in the code as English with a marked Kiswahili placeholder; no Kiswahili was written. The customer assistant is switched off, so nobody receives it.

## What a class is

A class is read from the **words of the enquiry**. It is not read from a payment: Flexi looks up no transaction, calls no payment provider and has no payment integration. "Payment pending" means "the person asked about a pending payment", never "this person's payment is pending".

The fallback is used only when no approved article may answer the question. An approved payment article, when one exists and may be shown, is still the answer.

## Proposed wording

Every sentence ends with the existing approved support wording: "${KNOWLEDGE_COPY.support?.en ?? 'You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly.'}"

| Class | Proposed reply | Owner decision |
|---|---|---|
${ORDER.map(c => `| ${NAME[c]} | ${en(c)} | |`).join('\n')}

"Unknown payment status" keeps the sentence accepted in AI-2D2. Proposed alternative, to match the other six: "I can't see or check payments from here, so I can't tell you the status of a payment. If money has already left your account, please don't pay again. You can reach the FitFlex team through the support page. I have not opened a case for you; please contact them directly."

## Checked against the owner's rules

| Rule | ${ORDER.map(c => NAME[c]).join(' | ')} |
|---|${ORDER.map(() => ':-:').join('|')}|
${CHECKS.map(([rule, re]) => `| ${rule} | ${ORDER.map(c => (re.test(en(c)) ? '**YES**' : 'no')).join(' | ')} |`).join('\n')}
| Acknowledges the kind of concern | ${ORDER.map(c => (/^It sounds like |can't check a payment/.test(en(c)) ? 'yes' : '**NO**')).join(' | ')} |
| Tells the person not to pay again | ${ORDER.map(c => (/(don't|do not) pay again/i.test(en(c)) ? 'yes' : 'not needed')).join(' | ')} |
| Gives the approved support destination | ${ORDER.map(c => (/support/i.test(en(c)) ? 'yes' : '**NO**')).join(' | ')} |

"Not needed" for a refund or a receipt: neither sentence is about a payment that may be repeated by mistake.

## Sample enquiries and the class read from each

| Enquiry | Class read | 
|---|---|
${SAMPLES.map(q => `| ${q} | ${paymentConcern(q) ? NAME[paymentConcern(q)] : 'Not a payment concern: ordinary reply'} |`).join('\n')}

A general question about paying ("How can I pay?") is not a concern about a payment and gets the ordinary reply, so the status wording is not shown where it would confuse.

## Limits, stated plainly

- The classes are word lists, in English, with a few common Kiswahili words (marejesho, risiti, nimelipa). A concern phrased in a way the lists do not expect falls to "Unknown payment status", which is the most conservative sentence. Nothing falls to a less careful one.
- The sample enquiries were written by the same process that wrote the classes. This is not independent evaluation.
- Kiswahili: seven sentences need human-supplied text (listed in the Kiswahili review pack). Until approved, payment replies are in English with the language notice.
- Refunds, receipts and payment timings stay blocked as knowledge: the refund policy and receipt questions are with counsel and Finance. AzamPay remains in sandbox; payouts are made by hand.
- No new payment integration was built.
`;
const OUT = { 'docs/ai/flexi-ai2d3-retrieval-quality-report-2026-12-27.md': retrieval, 'docs/ai/flexi-ai2d3-payment-fallbacks-2026-12-27.md': payments };
let stale = 0;
for (const [rel, text] of Object.entries(OUT)) {
  const p = path.join(root, rel);
  if (process.argv.includes('--check')) { if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== text) { stale += 1; console.error(`stale: ${rel}`); } }
  else { fs.writeFileSync(p, text); console.log(rel); }
}
process.exit(stale ? 1 : 0);
