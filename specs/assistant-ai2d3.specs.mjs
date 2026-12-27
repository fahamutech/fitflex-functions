// Flexi AI-2D3 · retrieval quality (a shared product noun is not a reason to suggest an article), payment concern
// classes with their conservative wording, and the decisions that hold planned questions. Pure rules: no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { decide, intentsOf, paymentConcern, PAYMENT_CONCERNS, INTENT_NAMES, INTENT_POINTS, THRESHOLDS, contentTokens } from '../src/assistant/knowledge/retrieval-rules.mjs';
import { customerReply, KNOWLEDGE_COPY, PAYMENT_COPY, SW_PENDING } from '../src/assistant/knowledge/knowledge-copy.mjs';
import { COPY } from '../src/assistant/copy.mjs';
import { DEV, HELD_OUT, INTENTS, INTENT_ARTICLES, INTENT_CONTEXT, runIntentSet, withUnpublished } from './support/assistant-ai2d3-intents.mjs';

const require = createRequire(import.meta.url);
const ask = (rows, query) => decide({ rows, query, locale: 'en', context: INTENT_CONTEXT, now: new Date('2027-01-10T00:00:00Z') });
const shown = c => [c.article?.articleKey, ...(c.options ?? []).map(o => o.articleKey)].filter(Boolean);

test('intents are read from words: eight intents, a product noun alone carries none', () => {
  assert.deepEqual(INTENT_NAMES, INTENTS);
  const cases = { 'How do I upgrade my pass?': ['membership_upgrade'], 'Can I change my subscription?': ['membership_upgrade'], 'How do I renew?': ['membership_renewal'], 'When does my pass end?': ['membership_expiry'],
    'How much is a pass?': ['membership_pricing'], 'Am I eligible for a pass?': ['membership_eligibility'], 'Why is my membership pending?': ['membership_pending'],
    'How do I find a gym near me?': ['gym_discovery'], 'Which gyms can I use with my pass?': ['gym_access'], 'Where can I use my pass?': ['gym_access'],
    'What is a FitFlex pass?': [], 'pass': [], 'gym': [], 'How do I change my password?': [], 'How do I change the app language?': [], 'How do I check in at a gym?': [] };
  for (const [text, want] of Object.entries(cases)) assert.deepEqual(intentsOf(text), want, text);
  // "membership", "package" and "subscription" are read as the application's word, "pass"; a training plan is not.
  assert.deepEqual(contentTokens('my membership package subscription'), ['pass']);
  assert.deepEqual(intentsOf('How do I change my training plan?'), []);
  assert.ok(INTENT_POINTS.offer >= THRESHOLDS.plausible && INTENT_POINTS.offer + INTENT_POINTS.agree < THRESHOLDS.answer, 'an agreeing intent can offer an article, never answer with it on its own');
});

test('the reported fault: "How do I upgrade my pass?" no longer suggests the gyms article when no upgrade article is approved', () => {
  const rows = withUnpublished(['syn-pass-upgrade']);
  const out = ask(rows, 'How do I upgrade my pass?');
  assert.equal(out.customer.kind, 'no_answer');
  assert.deepEqual(shown(out.customer), []);
  // Staff can see what was held back and why; the customer reply carries none of it.
  assert.ok(out.diagnostics.notOffered.some(d => d.articleKey === 'syn-gym-access' && ['shared_product_noun_only', 'different_intent'].includes(d.reason)), JSON.stringify(out.diagnostics.notOffered));
  assert.doesNotMatch(JSON.stringify(customerReply(out.customer)), /syn-|gym|upgrade/i);
  // The unpublished upgrade article is stored, and is never shown.
  assert.ok(rows.some(r => r.articleKey === 'syn-pass-upgrade' && r.versions[0].status === 'draft'));
  // With the article approved, the same question is answered by it.
  assert.equal(ask(INTENT_ARTICLES, 'How do I upgrade my pass?').customer.article.articleKey, 'syn-pass-upgrade');
  // It is a rule, not a special case: other wordings of other intents behave the same way.
  for (const [q, hide] of [['Can I move to a larger membership?', 'syn-pass-upgrade'], ['How do I renew my subscription?', 'syn-pass-renew'], ['Is my package still valid?', 'syn-pass-expiry'], ['Which gyms take my membership?', 'syn-gym-access']]) {
    assert.deepEqual(shown(ask(withUnpublished([hide]), q).customer), [], q);
  }
});

test('a question that only names a product is still asked "which do you mean"; exact questions are untouched', () => {
  const pass = ask(INTENT_ARTICLES, 'pass').customer;
  assert.equal(pass.kind, 'clarify');
  assert.ok(pass.options.length >= 2);
  assert.equal(ask(INTENT_ARTICLES, 'Which gyms can I use with my pass?').customer.article.articleKey, 'syn-gym-access');
  assert.equal(ask(INTENT_ARTICLES, 'Can I use any gym?').customer.article.articleKey, 'syn-gym-access');
});

test('membership intent regression: measured on a development set and a held-out set, with and without the right article approved', () => {
  const dev = runIntentSet(decide, DEV); const held = runIntentSet(decide, HELD_OUT);
  assert.deepEqual([DEV.length, HELD_OUT.length], [20, 30]);
  for (const i of INTENTS) assert.ok(DEV.some(e => e.intent === i) && HELD_OUT.some(e => e.intent === i), i);
  // An unpublished article is never shown, in either set.
  assert.deepEqual([dev.unavailable.leaked, held.unavailable.leaked], [0, 0]);
  // Held-out set (not used for tuning): nothing irrelevant is suggested, with or without the right article, and nothing
  // that has an approved article is refused.
  assert.deepEqual(held.available, { answered: 10, offered: 20, irrelevant: 0, refused: 0 });
  assert.deepEqual(held.unavailable, { neutral: 30, irrelevant: 0, leaked: 0 });
  // Development set: one known imperfect case is counted, not hidden ("My pass finished, how do I get it again?" is
  // offered the expiry article beside the renewal one).
  assert.deepEqual(dev.available, { answered: 10, offered: 9, irrelevant: 1, refused: 0 });
  assert.deepEqual(dev.unavailable, { neutral: 19, irrelevant: 1, leaked: 0 });
  assert.deepEqual(dev.rows.filter(r => r.available === 'irrelevant' || r.unavailable === 'irrelevant').map(r => r.id), ['dev.14']);
  if (process.env.FLEXI_INTENT_OUT) require('node:fs').writeFileSync(process.env.FLEXI_INTENT_OUT, JSON.stringify({ dev, held }, null, 1));
});

test('payment concerns: seven classes read from the words of the enquiry, never from a transaction', () => {
  assert.deepEqual([...PAYMENT_CONCERNS].sort(), ['duplicate_deduction', 'missing_payment_confirmation', 'missing_receipt', 'payment_failed', 'payment_pending', 'refund_enquiry', 'unknown_payment_status']);
  assert.deepEqual(Object.keys(PAYMENT_COPY).sort(), [...PAYMENT_CONCERNS].sort());
  const cases = {
    payment_pending: ['What happens if my payment is pending?', 'Is my payment still processing?', 'my payment is on hold'],
    payment_failed: ['My payment failed', 'payment declined, should I try again', 'my card was rejected', 'The payment did not go through'],
    duplicate_deduction: ['I paid twice, where is my refund?', 'Money was deducted two times', 'I was charged more than once for my pass'],
    missing_payment_confirmation: ['I was charged but my pass is not showing', 'I paid and got no confirmation message', 'Money was deducted but nothing happened'],
    refund_enquiry: ['How do I get a refund?', 'Can I get my money back', 'How long does a refund take?', 'Naomba marejesho'],
    missing_receipt: ['Where do I find my receipt?', 'I need a receipt for my payment', 'Sijapata risiti'],
    unknown_payment_status: ['Did my payment go through?', 'payment status', 'I have a question about my payment', 'Nimelipa lakini sijapata pasi'],
  };
  for (const [want, texts] of Object.entries(cases)) for (const t of texts) assert.equal(paymentConcern(t), want, t);
  // A general question about paying is not a concern about a payment; other subjects are not payment questions.
  for (const t of ['How can I pay?', 'Which payment methods can I use?', 'How do I check in?', 'How do I upgrade my pass?']) assert.equal(paymentConcern(t), null, t);
});

test('payment fallbacks: each class has its own conservative wording, with the support destination and no promise', () => {
  const texts = {};
  for (const concern of PAYMENT_CONCERNS) {
    for (const kind of ['no_answer', 'not_available', 'unavailable_now']) {
      const r = customerReply({ kind, locale: 'en', topic: 'payment', concern });
      assert.equal(r.text, KNOWLEDGE_COPY[PAYMENT_COPY[concern]].en);
      assert.deepEqual([r.actions, r.article, r.options], [['support'], null, []]);
    }
    const en = KNOWLEDGE_COPY[PAYMENT_COPY[concern]].en; texts[concern] = en;
    // No status, no refund promise, no time, no case, no request for a credential, no instruction to pay.
    assert.doesNotMatch(en, /\b(your payment (is|was|has)|has been (received|confirmed|refunded)|will be refunded|you will (get|receive)|within|hours?|days?|minutes?|ticket|reference number|send (us|me)|your pin|password|card number|otp)\b/i, concern);
    assert.doesNotMatch(en, /\b(pay again now|try paying again|please pay|make another payment)\b/i, concern);
    assert.match(en, /can't (see|check)/i, concern);
    assert.ok(KNOWLEDGE_COPY[PAYMENT_COPY[concern]].sw.startsWith(SW_PENDING), `${concern}: no Kiswahili is written here`);
  }
  // The six specific classes acknowledge the kind of concern, name the approved support destination, and say that no case was opened.
  for (const concern of PAYMENT_CONCERNS.filter(c => c !== 'unknown_payment_status')) {
    assert.match(texts[concern], /^It sounds like /, concern);
    assert.ok(texts[concern].endsWith(COPY.support.en), concern);
    assert.match(texts[concern], /I have not opened a case for you/, concern);
  }
  // Where money may already have moved, the person is told not to pay again; never the reverse.
  for (const concern of ['payment_pending', 'payment_failed', 'duplicate_deduction', 'missing_payment_confirmation', 'unknown_payment_status']) assert.match(texts[concern], /(don't|do not) pay again/i, concern);
  assert.equal(new Set(Object.values(texts)).size, PAYMENT_CONCERNS.length, 'seven different wordings');
  // Pending and a duplicate deduction no longer share one sentence.
  const reply = q => customerReply(ask(INTENT_ARTICLES, q).customer).text;
  assert.notEqual(reply('What happens if my payment is pending?'), reply('I paid twice, where is my refund?'));
  // A general payment question, and a reply about who is asking, keep their ordinary wording.
  assert.equal(reply('How can I pay?'), KNOWLEDGE_COPY.noAnswer.en);
  assert.equal(customerReply({ kind: 'sign_in_required', locale: 'en', topic: 'payment', concern: 'refund_enquiry' }).text, KNOWLEDGE_COPY.signIn.en);
  // An approved payment article, where one exists and may be shown, is still the answer: the class is only a fallback.
  assert.equal(customerReply({ kind: 'answer', locale: 'en', topic: 'payment', concern: 'payment_pending', article: { articleKey: 'k', version: 1, locale: 'en', title: 't', question: 'q', answer: 'Approved words.' } }).text, 'Approved words.');
});

test('decisions: nineteen decisions hold the sixty-nine first-blocked questions, each question under exactly one', () => {
  const { decisions } = require('../src/assistant/planning/knowledge-decisions.json');
  const { items } = require('../src/assistant/planning/faq-inventory.json');
  assert.equal(decisions.length, 19);
  const all = decisions.flatMap(d => d.questions);
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual([1, 2, 3].map(w => decisions.filter(d => d.wave === w).reduce((n, d) => n + d.questions.length, 0)), [24, 20, 25]);
  for (const i of items) assert.equal(Boolean(i.decisionId), all.includes(i.number), `#${i.number}`);
  // Kept in step with the decision sheets the owner reviewed.
  const sheets = require('node:fs').readFileSync(new URL('../docs/ai/flexi-ai2d2-decision-sheets-2026-12-27.md', import.meta.url), 'utf8');
  for (const d of decisions) for (const n of d.questions) assert.ok(sheets.includes(`\`${items.find(i => i.number === n).articleKey}\``), `${d.id} #${n}`);
});
