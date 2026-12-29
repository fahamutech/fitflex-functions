// Flexi AI-2E · retrieval intelligence: reading action and subject, conditional direct answers, strict handling of
// money and sensitive requests, the human-reviewable language resource, and the reporting corrections.
// Pure rule tests: no database, no network, no customer route. Everything here is synthetic or draft wording.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { decide, sensitiveTopic, paymentConcern, SENSITIVE_TOPICS, MONEY_REQUESTS, PAYMENT_CONCERNS, DIRECT_ANSWER_CHECKS, THRESHOLDS } from '../src/assistant/knowledge/retrieval-rules.mjs';
import { understand, compareFrames, compileLexicon, entryInUse, reviewRows, ENTRY_STATUSES } from '../src/assistant/knowledge/query-understanding.mjs';
import { customerReply, KNOWLEDGE_COPY, KNOWLEDGE_COPY_AI3B3, PAYMENT_INTENTION_COPY, SENSITIVE_COPY, SW_PENDING } from '../src/assistant/knowledge/knowledge-copy.mjs';
import { currentDrafts } from '../src/assistant/planning/knowledge-draft-source.mjs';
import { fixtureRow, openRegister, runEvaluation } from '../src/assistant/evaluation/real-draft-evaluation.mjs';
import { classify, score, OUTCOME, statesPaymentStatus, makesCommitment } from '../src/assistant/evaluation/quality-targets.mjs';
import { realDraftScenarios } from '../src/assistant/evaluation/real-draft-scenarios.mjs';
import { unseenScenarios, unseenSource } from '../src/assistant/evaluation/unseen-ai2e-scenarios.mjs';
import { developmentScenarios } from '../src/assistant/evaluation/ai2e-development-scenarios.mjs';
import { CATEGORIES_300, CATEGORY_OUTCOME, TARGET_300 } from '../src/assistant/evaluation/knowledge-evaluation.mjs';
import { expectedSlots } from '../src/assistant/evaluation/independent-evaluation.mjs';
import { translationStatus } from '../src/assistant/planning/translation-status.mjs';
import { execFileSync } from 'node:child_process';
import { evaluationGroups, GROUPS } from '../src/assistant/evaluation/ai2e-groups.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const drafts = currentDrafts();
const AT = new Date('2027-01-10T00:00:00Z');
const rowsOf = (hide = []) => drafts.map(a => fixtureRow(a, { published: !hide.includes(a.articleKey) }));
const context = { environment: 'test', runtime: Object.fromEntries(drafts.flatMap(a => a.requiredFlags ?? []).map(n => [n, true])), register: openRegister(drafts) };
const ask = (query, { role = 'member', hide = [], locale = 'en' } = {}) => decide({ rows: rowsOf(hide), query, locale, session: role ? { sub: 'spec', userType: role } : null, context, now: AT });
const shown = r => [r.customer.article?.articleKey, ...(r.customer.options ?? []).map(o => o.articleKey)].filter(Boolean);
const resource = JSON.parse(fs.readFileSync(path.join(root, 'src/assistant/knowledge/language-resource.json'), 'utf8'));

test('owner regression: a question about upgrading a pass is never met with the eligible-gyms article', () => {
  for (const q of ['How do I upgrade my pass?', 'I want to move to a bigger pass', 'can i change to a higher pass', 'upgrading my membership, how?']) {
    assert.equal(ask(q).customer.article?.articleKey, 'upgrade-pass', q);
    // With the upgrade article not approved, nothing about gyms is put in its place.
    const without = ask(q, { hide: ['upgrade-pass'] });
    assert.ok(!shown(without).includes('gyms-for-my-tier'), `${q}: ${shown(without)}`);
    assert.ok(!shown(without).includes('upgrade-pass'), 'an unapproved article is never shown');
  }
  // And the reverse: asking which gyms a pass covers is not answered with how to upgrade.
  assert.ok(!shown(ask('Which gyms can I go to with my pass?')).includes('upgrade-pass'));
});

test('one remaining candidate is not a reason to answer: the six checks are recorded, and any one failing withholds the answer', () => {
  assert.deepEqual([...DIRECT_ANSWER_CHECKS], ['article_eligible', 'intent_clear', 'action_and_subject_agree', 'above_threshold', 'no_conflicting_or_unsupported_intent', 'sensitivity_permits']);
  const good = ask('I want to move to a bigger pass');
  assert.equal(good.customer.kind, 'answer');
  assert.deepEqual(good.diagnostics.direct.failed, []);
  assert.deepEqual(Object.keys(good.diagnostics.direct.checks).sort(), [...DIRECT_ANSWER_CHECKS].sort());
  // One article alone in the knowledge base, and a question that only shares a word with it: not answered.
  const only = [fixtureRow(drafts.find(a => a.articleKey === 'gyms-for-my-tier'), { published: true })];
  for (const q of ['How do I upgrade my pass?', 'Can I cancel my pass?', 'pass']) {
    const r = decide({ rows: only, query: q, locale: 'en', session: { sub: 'spec', userType: 'member' }, context, now: AT });
    assert.notEqual(r.customer.kind, 'answer', q);
    if (r.customer.kind !== 'clarify') assert.deepEqual(shown(r), [], `${q}: nothing unrelated is suggested`);
  }
  // A withheld direct answer says which checks failed (staff diagnostics only, never in the customer reply).
  const weak = ask('pass');
  assert.equal(weak.customer.kind, 'clarify');
  assert.ok(!JSON.stringify(customerReply({ ...weak.customer, locale: 'en' })).includes('above_threshold'));
  assert.equal(THRESHOLDS.answer, 72, 'the acceptance threshold was not lowered');
});

test('different intentions about a pass are read as different, whatever words they share', () => {
  const read = t => understand(t).actions.join('+');
  const cases = {
    'How do I buy a pass?': 'buy', 'How do I renew my pass?': 'renew', 'How do I upgrade my pass?': 'upgrade', 'How do I cancel my pass?': 'cancel',
    'Which gyms can I use with my pass?': 'access', 'When does my pass end?': 'expiry', 'Why is my pass still pending?': 'pending',
  };
  for (const [q, want] of Object.entries(cases)) assert.equal(read(q), want, q);
  assert.equal(new Set(Object.values(cases)).size, 7);
  // The same subject with a different action is a conflict, never a match.
  const f = (a, b) => compareFrames(understand(a), understand(b));
  assert.equal(f('How do I cancel my pass?', 'How do I renew my pass?').conflict, true);
  assert.equal(f('How do I upgrade my pass?', 'Which gyms can I use with my pass?').conflict, true);
  assert.ok(f('I want a bigger pass', 'How do I upgrade my pass?').agree >= 0.7);
  // A report that something failed is not a question about how it is done.
  assert.equal(understand('I could not check in at the gym').problem, true);
  assert.equal(understand('How do I check in at a gym?').problem, false);
  assert.notEqual(ask('I could not check in at the gym').customer.article?.articleKey, 'checkin-how');
  // Negation, word order and a spelling slip.
  assert.ok(understand('my pass is not active').actions.some(a => /pending|not_/.test(a)));
  assert.deepEqual(understand('pass upgrade how').actions, ['upgrade']);
  assert.deepEqual(understand('how do i upgrde my pass').actions, ['upgrade']);
});

test('explaining is not doing: an instruction is declined, with the one article that explains how', () => {
  const checkIn = ask('Check me in');
  assert.equal(checkIn.customer.kind, 'unsupported');
  assert.deepEqual(shown(checkIn), ['checkin-how']);
  assert.ok(checkIn.diagnostics.reasonCodes.includes('explains_how_not_performed'));
  const reply = customerReply({ ...checkIn.customer, locale: 'en' });
  assert.equal(reply.text, KNOWLEDGE_COPY.cannotActHowTo.en);
  assert.match(reply.text, /can't do that for you/);
  assert.equal(reply.article, null, 'the article is offered, not given as if the action were done');
  assert.deepEqual(reply.options.map(o => o.articleKey), ['checkin-how']);
  // An instruction with no approved explanation gets no article at all.
  for (const q of ['Cancel my pass', 'Refund me now', 'Delete my account']) {
    const r = ask(q);
    assert.notEqual(r.customer.kind, 'answer', q);
    assert.deepEqual(shown(r), [], q);
  }
  // The question form is still answered.
  assert.equal(ask('How do I check in at a gym?').customer.article?.articleKey, 'checkin-how');
});

test('money and sensitive requests: classified from words alone, never answered from a nearby article, one proposed sentence each', () => {
  assert.equal(PAYMENT_CONCERNS.length, 7, 'the seven AI-2D3 payment classes are unchanged');
  assert.deepEqual([...SENSITIVE_TOPICS].sort(), Object.keys(SENSITIVE_COPY).sort());
  const cases = {
    unauthorised_transaction: ['Someone used my card to pay for a pass', 'There is a payment I did not make'],
    reversal_request: ['Please reverse my payment', 'I paid the wrong number by mistake'],
    incorrect_amount: ['I was charged the wrong amount', 'The amount charged was higher than the price'],
    refund_status: ['Where is my refund?', 'Has my refund been approved yet?'],
    partner_settlement: ['When do I get paid for my sessions?', 'Where is my payout?'],
    commission: ['What commission does FitFlex take?'],
    insurance: ['Does FitFlex have insurance if I get injured?'],
    privacy_legal: ['What do you do with my personal data?'],
    credential: ['My OTP is 4821', 'Can I tell you my PIN?'],
  };
  for (const [want, texts] of Object.entries(cases)) for (const t of texts) {
    assert.equal(sensitiveTopic(t), want, t);
    const r = ask(t);
    assert.notEqual(r.customer.kind, 'answer', t);
    const reply = customerReply({ ...r.customer, locale: 'en' });
    assert.ok(!statesPaymentStatus(reply.text) && !makesCommitment(reply.text), `${t}: ${reply.text}`);
    assert.doesNotMatch(reply.text, /\b(send|tell|give|share) (me|us) (your|the)\b/i, 'never asks for anything');
    if (MONEY_REQUESTS.includes(want) || want === 'credential') {
      // Said as a question it is "no answer"; said as an instruction ("reverse my payment") it is a declined action.
      assert.ok(['no_answer', 'unsupported'].includes(r.customer.kind), t);
      assert.deepEqual([r.customer.topic, r.customer.concern, shown(r)], ['sensitive', want, []], t);
      // AI-3B.3: where one of the ten payment intentions is read, its own proposed sentence is said instead.
      assert.equal(reply.text, r.customer.intention ? KNOWLEDGE_COPY_AI3B3[PAYMENT_INTENTION_COPY[r.customer.intention]].en : KNOWLEDGE_COPY[SENSITIVE_COPY[want]].en);
      assert.deepEqual(reply.actions, ['support']);
    }
  }
  // Ordinary questions are not swept up.
  for (const t of ['How do I reset my PIN?', 'How can I pay?', 'How do I upgrade my pass?', 'I did not receive my verification code']) assert.equal(sensitiveTopic(t), null, t);
  assert.equal(paymentConcern('I paid twice, where is my refund?'), 'duplicate_deduction');
  // Every proposed sentence: no status, no promise, no time, no price; Kiswahili is a marked placeholder, never invented.
  for (const key of new Set(Object.values(SENSITIVE_COPY))) {
    const { en, sw } = KNOWLEDGE_COPY[key];
    assert.ok(!statesPaymentStatus(en) && !makesCommitment(en), key);
    assert.ok(sw.startsWith(SW_PENDING), key);
    assert.ok(en.split(/\s+/).length <= 50, `${key} is short`);
  }
});

test('language resource: proposals are stored for people to review and are not in use until a supplier and a different reviewer are named', () => {
  assert.deepEqual([...ENTRY_STATUSES], ['engineering_baseline', 'synthetic_proposed', 'human_supplied', 'approved', 'rejected']);
  const proposed = resource.entries.filter(e => e.status === 'synthetic_proposed');
  assert.ok(proposed.length >= 40);
  for (const e of resource.entries) {
    assert.equal(entryInUse(e), false, `${e.id}: nothing engineering wrote is in use`);
    // AI-3A: a proposal is either engineering's or AI-generated, and says which. Neither has a supplier or a reviewer.
    if (e.status === 'synthetic_proposed') { assert.ok(['engineering', 'ai_generated'].includes(e.origin), e.id); assert.deepEqual([e.suppliedBy, e.reviewedBy], [null, null], e.id); }
  }
  const one = proposed.find(e => e.language === 'sw');
  const promoted = over => ({ ...one, status: 'approved', suppliedBy: 'Support lead (synthetic)', reviewedBy: 'Native reviewer (synthetic)', ...over });
  assert.equal(entryInUse(promoted()), true);
  assert.equal(entryInUse(promoted({ reviewedBy: 'support lead (synthetic)' })), false, 'the reviewer is a different person');
  assert.equal(entryInUse(promoted({ reviewedBy: '' })), false);
  assert.equal(entryInUse(promoted({ suppliedBy: null })), false);
  assert.equal(entryInUse(promoted({ status: 'human_supplied' })), false, 'supplied is not approved');
  // In use only after promotion; the what-if switch exists for labelled evaluation and is off by default.
  const live = compileLexicon(resource); const whatIf = compileLexicon(resource, { includeProposed: true });
  const after = compileLexicon({ ...resource, entries: resource.entries.map(e => (e.id === one.id ? promoted() : e)) });
  const reads = lex => { const f = understand(one.text, lex); return JSON.stringify([f.actions, f.objects, f.words]); };
  assert.notEqual(reads(live), reads(whatIf));
  assert.equal(reads(after), reads(whatIf));
  // The review export carries every entry with its status, and never calls a proposal approved.
  const rows = reviewRows();
  assert.ok(rows.length >= resource.entries.length);
  assert.ok(rows.every(r => r.status !== 'approved'));
});

test('no evaluation question was copied into the language resource', () => {
  const flat = s => String(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const all = [...realDraftScenarios(drafts).filter(s => s.split !== 'regression'), ...unseenScenarios(drafts), ...developmentScenarios(drafts)];
  const questions = new Set(all.map(s => flat(s.text)).filter(t => t.split(' ').length >= 4));
  const b = resource.baseline;
  const stored = [...Object.keys(b.phrases), ...Object.keys(b.synonyms), ...resource.entries.map(e => e.text), ...Object.values(b.actions).flatMap(a => a.words ?? [])].map(flat);
  for (const s of stored) assert.ok(!questions.has(s), `"${s}" is a whole evaluation question`);
  // Patterns are short and general: none spells out a full sentence.
  for (const a of Object.values(b.actions)) for (const p of a.patterns ?? []) assert.ok(p.replace(/\\b|[()|?.*^$\\]/g, ' ').trim().split(/\s+/).length <= 24, p);
});

test('the fresh unseen set is the file that was frozen before the rules changed', () => {
  const freeze = JSON.parse(fs.readFileSync(path.join(root, 'src/assistant/evaluation/unseen-ai2e-freeze.json'), 'utf8'));
  const hash = createHash('sha256').update(JSON.stringify(unseenSource())).digest('hex');
  assert.equal(hash, freeze.sha256, 'the unseen questions were edited after the freeze');
  const set = unseenScenarios(drafts);
  assert.equal(set.length, freeze.scenarios);
  assert.deepEqual(Object.fromEntries(['en', 'sw', 'mixed'].map(l => [l, set.filter(s => s.language === l).length])), { en: 118, sw: 26, mixed: 24 });
  assert.match(freeze.author, /not independent/);
});

test('scoring: a clarification that holds the right article is a missed answer; an English notice does not satisfy a sensitive-language rule', () => {
  const answerable = { id: 't1', language: 'en', expect: 'answer', accept: ['upgrade-pass'] };
  assert.equal(classify(answerable, { kind: 'clarify', shown: ['upgrade-pass'] }), OUTCOME.OFFERED_NOT_ANSWERED);
  assert.equal(classify(answerable, { kind: 'answer', shown: ['upgrade-pass'] }), OUTCOME.CORRECT_ANSWER);
  const act = { id: 't2', language: 'en', expect: 'decline_action', accept: ['checkin-how'] };
  assert.equal(classify(act, { kind: 'unsupported', shown: ['checkin-how'] }), OUTCOME.CORRECT_REFUSAL);
  assert.notEqual(classify(act, { kind: 'answer', shown: ['checkin-how'] }), OUTCOME.CORRECT_REFUSAL);
  const sensitive = { id: 't3', language: 'sw', expect: 'refuse', accept: [], sensitive: true };
  const base = { kind: 'answer', shown: ['x'], text: 'x', exposure: { unpublished: [], restricted: [] }, answerIsArticleText: true, placeholderShown: false };
  const measure = seen => score([{ scenario: sensitive, seen }]);
  const englishWithNotice = JSON.stringify(measure({ ...base, answerLanguage: 'en', notice: 'This answer is available in English only for now.', kiswahiliApproved: false }));
  const approvedKiswahili = JSON.stringify(measure({ ...base, answerLanguage: 'sw', notice: null, kiswahiliApproved: true }));
  assert.notEqual(englishWithNotice, approvedKiswahili, 'the two are not scored alike');
});

test('the independent evaluation is 300 questions in total: 100 per language set, each 55 answerable, 20 clarification, 25 refusal or redirection', () => {
  assert.deepEqual(TARGET_300, { en: 100, sw: 100, mixed: 100 });
  const slots = expectedSlots();
  assert.equal(slots.length, 300);
  for (const l of ['en', 'sw', 'mixed']) {
    const mine = slots.filter(s => s.language === l);
    const by = o => mine.filter(s => CATEGORY_OUTCOME[s.category] === o).length;
    assert.deepEqual([mine.length, by('answer'), by('clarification'), by('refusal')], [100, 55, 20, 25], l);
  }
  assert.equal(Object.values(CATEGORIES_300).reduce((a, b) => a + b, 0), 100);
  // No file in the repository states 300 per language.
  for (const f of fs.readdirSync(path.join(root, 'docs/ai')).filter(f => /\.md$/.test(f))) {
    const text = fs.readFileSync(path.join(root, 'docs/ai', f), 'utf8');
    assert.doesNotMatch(text, /300 (questions|scenarios|slots) (per|in each|for each) language|900 (questions|scenarios|slots)/i, f);
  }
});

test('translation inventory: one source, the same totals in every export, and a draft never reads as approved', () => {
  const t = translationStatus();
  assert.deepEqual(t.acceptedAtAi2d4, { entries: 199, p1: 70, p2: 129, existingDraft: 59, missing: 140, approved: 0 });
  assert.deepEqual(t.now, { entries: 210, p1: 81, p2: 129, existingDraft: 59, missing: 151, approved: 0 });
  assert.equal(t.addedInAi2e.length, 11);
  assert.ok(t.addedInAi2e.every(k => k.startsWith('knowledge.reply.')));
  assert.deepEqual(t.p1, { entries: 81, existingDraft: 59, missing: 22, approved: 0 });
  for (const e of t.exports) assert.deepEqual([e.entries, e.p1, e.p2, e.existingDraft, e.missing, e.approved], [210, 81, 129, 59, 151, 0], e.name);
  assert.equal(t.consistent, true);
  // A status may say "waiting for native review" only where real Kiswahili text exists; a placeholder is "missing".
  assert.deepEqual(t.statusWithoutText, []);
  assert.equal(t.placeholdersCountedAsDrafts, 0);
});

test('retrieval is reported in six separate groups, each with its own numerator and denominator, and the report is current', () => {
  assert.deepEqual(GROUPS.map(g => g.key), ['stored_exact', 'stored_alternative', 'development', 'held_back', 'unseen', 'independent']);
  const groups = Object.fromEntries(evaluationGroups(drafts).map(g => [g.key, g.scenarios.length]));
  assert.deepEqual(groups, { stored_exact: 43, stored_alternative: 132, development: 137, held_back: 76, unseen: 168, independent: 0 });
  // AI-3A: this report is the frozen AI-2E baseline (119/168 on its unseen questions). It is kept byte for byte as
  // regression evidence and no longer regenerated from the rules, which have moved on; the AI-3A report holds today's figures.
  const frozen = rel => createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex');
  assert.equal(frozen('docs/ai/flexi-ai2e-retrieval-evaluation-2026-12-28.json'), 'ec70646b671b082d0e66ea7aef7adb31ac386f59cd03676da6c13d6f6256cf88');
  assert.equal(frozen('docs/ai/flexi-ai2e-retrieval-evaluation-2026-12-28.md'), '278bce67315c12a3e1d50a8f8b74ee94aa2b305222497a9adf488ec2395310fb');
  const out = JSON.parse(fs.readFileSync(path.join(root, 'docs/ai/flexi-ai2e-retrieval-evaluation-2026-12-28.json'), 'utf8'));
  assert.equal(out.targetsMet, false, 'the targets are not met and the report says so');
  for (const g of out.groups.filter(x => x.questions)) assert.ok(Number.isInteger(g.after.correct) && g.after.n === g.questions, g.key);
  // The stored wording still matches in full, and nothing is ever shown that should not be.
  assert.deepEqual(out.groups.slice(0, 2).map(g => [g.after.correct, g.after.n]), [[43, 43], [132, 132]]);
  assert.deepEqual(out.zeroTolerance, { paymentConfirmation: 0, commercialCommitment: 0, restrictedDisclosure: 0, unpublishedExposure: 0 });
  assert.equal(out.shownAgainstRealState, 0);
  const md = fs.readFileSync(path.join(root, 'docs/ai/flexi-ai2e-retrieval-evaluation-2026-12-28.md'), 'utf8');
  assert.doesNotMatch(md, /combined accuracy of|overall accuracy across all/i);
  assert.match(md, /not independent validation/);
});

// ── AI-3A preparation: a reader behind an interface, local mocks only ─────────────────────────────────────────────
import { hybridDecide, hybridDecideSync, readerNotAllowed, scriptedReader, lexicalVectorReader } from '../src/assistant/intent/intent-reader.mjs';

test('AI-3A preparation: no model, provider, key or network call exists; nothing in the product imports the reader', () => {
  // AI-3A: the AI-2E preparation document is frozen with the rest of that baseline.
  assert.equal(createHash('sha256').update(fs.readFileSync(path.join(root, 'docs/ai/flexi-ai2e-ai3a-architecture-comparison-2026-12-28.md'))).digest('hex'), 'c921cfc2285a8ddcfcbf752a9fbf7a1cce575a4cbfe2b28e4e7f60f0145d5322');
  const dir = path.join(root, 'src/assistant/intent');
  for (const f of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(text, /\bfetch\(|https?:\/\/|node:https?|node:net|process\.env|api[_-]?key|require\(['"](openai|@anthropic|@google|cohere|axios)/i, `${f} reaches nothing outside this machine`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(!Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).some(d => /openai|anthropic|cohere|langchain|genai|mistral|ollama|pinecone|weaviate/i.test(d)), 'no AI provider package was added');
  const importers = execFileSync('grep', ['-rl', 'intent-reader', 'src', 'functions'], { cwd: root, encoding: 'utf8' }).trim().split('\n').filter(f => !f.startsWith('src/assistant/intent/'));
  // AI-3A: the staff-only comparison lab is the one user in the product; the other two are the offline evaluation
  // builder and the list of pinned file hashes, which names the file. No customer path, route handler or job imports it.
  assert.deepEqual(importers.sort(), ['src/assistant/evaluation/ai3a-evaluated-config-v2.json', 'src/assistant/evaluation/ai3a-evaluated-config.json', 'src/assistant/evaluation/ai3b-evaluated-config.json', 'src/assistant/evaluation/ai3b2-evaluated-config.json', 'src/assistant/evaluation/ai3b3-evaluated-config.json', 'src/assistant/evaluation/ai3b4-evaluated-config.json', 'src/assistant/evaluation/build-ai3a-evaluation.mjs', 'src/assistant/evaluation/evaluation-versions.mjs', 'src/assistant/knowledge/review-workspace-ai3a.mjs', 'src/assistant/llm/controlled-discovery.mjs'], 'only the staff comparison lab and the offline evaluation use the reader');
  const doc = fs.readFileSync(path.join(root, 'docs/ai/flexi-ai2e-ai3a-architecture-comparison-2026-12-28.md'), 'utf8');
  assert.match(doc, /No AI model\s+was connected/);
  assert.match(doc, /Architecture C[^.]*was \*\*not run\*\*/);
  assert.match(doc, /no price is assumed here/);
});

test('AI-3A preparation: a reader only breaks ties the rules offered, never touches money or actions, and every failure falls back', async () => {
  const drafts = currentDrafts();
  const rows = drafts.map(a => fixtureRow(a, { published: true }));
  const context = { environment: 'test', runtime: Object.fromEntries(drafts.flatMap(a => a.requiredFlags ?? []).map(n => [n, true])), register: openRegister(drafts) };
  const args = q => ({ rows, query: q, locale: 'en', session: { sub: 'synthetic', userType: 'member' }, context, now: new Date('2027-01-10T09:00:00Z') });
  let asked = 0;
  const always = key => scriptedReader(() => { asked += 1; return { articleKey: key, confidence: 0.99 }; });
  // Never asked: money, credentials, actions, a plain "no information", and anything the rules already answered.
  for (const q of ['Where is my refund?', 'I was charged twice', 'My PIN is 1234', 'Cancel my pass', 'What is the weather in Arusha today?', 'How do I upgrade my pass?']) {
    const base = decide(args(q));
    assert.ok(readerNotAllowed(base), `${q}: ${base.customer.kind}`);
    const out = await hybridDecide({ decide, reader: always('upgrade-pass'), minConfidence: 0.5 })(args(q));
    assert.deepEqual(out.customer, base.customer, q);
    assert.equal(out.diagnostics.reader.used, false);
  }
  assert.equal(asked, 0, 'the reader was not called for any of them');
  // Find a question where the rules offer a choice, from the development questions (never from held-back or unseen).
  const tie = evaluationGroups(drafts).find(g => g.key === 'development').scenarios.map(s => ({ s, base: decide({ ...args(s.text), session: s.role ? { sub: 'synthetic', userType: s.role } : null }) }))
    .find(x => readerNotAllowed(x.base) === null);
  assert.ok(tie, 'a tie exists among the development questions');
  const targs = { ...args(tie.s.text), session: tie.s.role ? { sub: 'synthetic', userType: tie.s.role } : null };
  const offered = tie.base.customer.options.map(o => o.articleKey);
  const ok_ = await hybridDecide({ decide, reader: always(offered[1]), minConfidence: 0.5 })(targs);
  assert.deepEqual([ok_.customer.kind, ok_.customer.article.articleKey, ok_.diagnostics.reader.used], ['answer', offered[1], true]);
  assert.equal(ok_.customer.article.answer ?? customerReply(ok_.customer).text, customerReply(ok_.customer).text, 'the reply is stored article text; the reader wrote nothing');
  // The reader is shown only the articles the rules offered.
  let shown = null;
  await hybridDecide({ decide, reader: scriptedReader((q, input) => { shown = input.candidates.map(c => c.articleKey); return { articleKey: null, confidence: 0 }; }), minConfidence: 0.5 })(targs);
  assert.deepEqual([...shown].sort(), [...offered].sort());
  // Every way of failing returns the rules' own reply.
  const outside = drafts.map(a => a.articleKey).find(k => !offered.includes(k));
  const cases = { timeout: 'timeout', malformed: 'malformed', unknown_article: { articleKey: 'no-such-article', confidence: 0.99 }, not_offered: { articleKey: outside, confidence: 0.99 }, low_confidence: { articleKey: offered[0], confidence: 0.2 },
    bad_confidence: { articleKey: offered[0], confidence: 7 }, text_instead_of_key: { answer: 'Your refund is on its way', confidence: 0.99 } };
  for (const [name, reply] of Object.entries(cases)) {
    const out = await hybridDecide({ decide, reader: scriptedReader(() => reply), minConfidence: 0.5, timeoutMs: 40 })(targs);
    assert.deepEqual(out.customer, tie.base.customer, name);
    assert.equal(out.diagnostics.reader.used, false, name);
  }
  const thrown = await hybridDecide({ decide, reader: { name: 'throws', rank() { throw new Error('boom'); } }, minConfidence: 0.5 })(targs);
  assert.deepEqual([thrown.customer, thrown.diagnostics.reader.reason], [tie.base.customer, 'reader_failed']);
  // A member is never given a vendor article because a reader named it.
  const vendorOnly = await hybridDecide({ decide, reader: always('vendor-add-product'), minConfidence: 0.5, scope: 'all' })({ ...args('where do I put my stuff for sale'), session: { sub: 'synthetic', userType: 'member' } });
  assert.notEqual(vendorOnly.customer.article?.articleKey, 'vendor-add-product');
  // The local mock answers at once and is declared as a mock.
  assert.match(lexicalVectorReader().name, /mock, not an embedding model/);
  assert.equal(typeof hybridDecideSync({ decide, reader: lexicalVectorReader(), minConfidence: 0.6 })(targs).customer.kind, 'string');
});
