// Flexi AI-3A · conversational intelligence, language readiness, the Customer Preview and the evaluation lab.
// Pure rules first (no database), then the staff workspace on the isolated CI database with made-up staff.
// The newly frozen unseen questions are NOT read here: their figures live in the generated evaluation report.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../src/infra/knex-store.mjs';
import { decide } from '../src/assistant/knowledge/retrieval-rules.mjs';
import { understand, compileLexicon, ACTIVE_LEXICON } from '../src/assistant/knowledge/query-understanding.mjs';
import { resolveTurn, nextContext, cleanContext, emptyContext, runConversation } from '../src/assistant/knowledge/conversation-turn.mjs';
import { discoveryDecideSync, discoveryNotAllowed, hybridDecideSync, scriptedReader } from '../src/assistant/intent/intent-reader.mjs';
import { localSparseRetriever } from '../src/assistant/intent/local-retriever.mjs';
import { currentDrafts } from '../src/assistant/planning/knowledge-draft-source.mjs';
import { fixtureRow, openRegister } from '../src/assistant/evaluation/real-draft-evaluation.mjs';
import { createKnowledgeStore } from '../src/assistant/knowledge/knowledge-store.mjs';
import { createKnowledgeRetrieval } from '../src/assistant/knowledge/knowledge-retrieval.mjs';
import { createKnowledgeAdminService } from '../src/assistant/knowledge/knowledge-admin-service.mjs';
import { createReviewWorkspace } from '../src/assistant/knowledge/review-workspace-service.mjs';
import { createReviewWorkspaceAi3a, TRANSLATION_STATES, MODE_LABELS, workbookEntries } from '../src/assistant/knowledge/review-workspace-ai3a.mjs';
import { KB_PERMISSIONS as P } from '../src/assistant/knowledge/knowledge-rules.mjs';
import { PRODUCT_REGISTER } from '../src/assistant/product-availability.mjs';
import { RUNTIME_CONTROL_NAMES } from '../src/assistant/runtime-controls.mjs';
import { translationStatus } from '../src/assistant/planning/translation-status.mjs';
import { assertIsolatedDatabase, wipe } from './support/assistant-ai2b-kb.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const json = rel => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
const drafts = currentDrafts();
const rows = drafts.map(a => fixtureRow(a, { published: true }));
const context = { environment: 'test', runtime: Object.fromEntries(drafts.flatMap(a => a.requiredFlags ?? []).map(n => [n, true])), register: openRegister(drafts) };
const NOW = new Date('2027-01-10T09:00:00Z');
const proposed = compileLexicon(undefined, { includeProposed: true });
const ask = (query, { role = 'member', locale = 'en', lexicon, key } = {}) => decide({ rows, query, key, locale, session: role ? { sub: 'synthetic', userType: role } : null, context, now: NOW, ...(lexicon ? { lexicon } : {}) });
const shown = r => (r.customer.kind === 'answer' ? [r.customer.article.articleKey] : (r.customer.options ?? []).map(o => o.articleKey));
const answers = (q, o) => { const r = ask(q, o); return r.customer.kind === 'answer' ? r.customer.article.articleKey : `(${r.customer.kind})`; };

// ── §2 · the AI-2E baseline is kept as regression evidence ──────────────────────────────────────────────────────────
test('the AI-2E baseline is frozen: its report files are unchanged and hold the figures the owner accepted', () => {
  const sha = rel => createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex');
  assert.equal(sha('docs/ai/flexi-ai2e-retrieval-evaluation-2026-12-28.json'), 'ec70646b671b082d0e66ea7aef7adb31ac386f59cd03676da6c13d6f6256cf88');
  assert.equal(sha('docs/ai/flexi-ai2e-ai3a-architecture-comparison-2026-12-28.md'), 'c921cfc2285a8ddcfcbf752a9fbf7a1cce575a4cbfe2b28e4e7f60f0145d5322');
  const u = json('docs/ai/flexi-ai2e-retrieval-evaluation-2026-12-28.json').groups.find(g => g.key === 'unseen');
  assert.deepEqual([u.after.correct, u.after.n], [119, 168]);
  assert.deepEqual(['en', 'sw', 'mixed'].map(l => [u.byLanguage[l].after.correct, u.byLanguage[l].after.n]), [[93, 118], [10, 26], [16, 24]]);
  assert.deepEqual([u.after.answered, u.after.answerable, u.byLanguage.sw.after.answered, u.byLanguage.sw.after.answerable], [60, 101, 0, 14]);
  assert.deepEqual([u.after.refused, u.after.refusals, u.after.irrelevant, u.after.clarifications], [49, 49, 12, 35]);
  // The knowledge and review figures of the baseline.
  assert.equal(drafts.length, 43);
  const tr = translationStatus();
  assert.deepEqual([tr.now.entries, tr.now.p1, tr.now.p2, tr.consistent], [210, 81, 129, true]);
  const register = json('src/assistant/planning/review-register.json');
  assert.equal(register.items.filter(i => i.type !== 'extended_uat').length, 92);
  const resource = json('src/assistant/knowledge/language-resource.json');
  assert.equal(resource.entries.filter(e => e.id.startsWith('sw-p-')).length, 40, 'the 40 proposals of AI-2E are still there, still proposals');
  assert.equal(json('src/assistant/evaluation/ai3a-evaluation.json').regression.ai2eUnseen.questions, 168);
});

// ── §3 · the confusions the owner named, as general rules (none of these sentences is in an evaluation set) ────────
test('who is asking decides the journey: member, gym owner, trainer, vendor, company', () => {
  // becoming a member / registering a gym / registering an account / registering a business
  assert.equal(answers('I would like to open a FitFlex account', { role: null }), 'create-account');
  assert.equal(answers('I own a gym in Mwanza and want to put it on FitFlex', { role: null }), 'owner-join');
  assert.equal(answers('We sell protein and gym gear, how can we sell on FitFlex?', { role: null }), 'become-vendor');
  // finding a trainer / becoming a trainer
  assert.equal(answers('Where can I find a personal trainer?'), 'find-trainer');
  assert.equal(answers('I am a personal trainer and want to offer my services on FitFlex', { role: null }), 'become-trainer');
  assert.ok(!shown(ask('I am a personal trainer and want clients through FitFlex', { role: null })).includes('find-trainer'));
  // joining FitFlex / learning who it serves / comparing it with a membership / becoming a partner
  assert.equal(answers('Who is FitFlex meant for?', { role: null }), 'who-fitflex-is-for');
  assert.equal(answers('How is FitFlex different from a normal gym membership?', { role: null }), 'how-fitflex-differs-from-membership');
  assert.ok(!shown(ask('How is FitFlex different from a normal gym membership?', { role: null })).includes('owner-join'));
});

test('"I want to register" asks as what, with every way of joining on offer; saying who you are answers', () => {
  for (const q of ['I want to register', 'How do I join?', 'I would like to register please', 'can i join']) {
    const r = ask(q, { role: null });
    assert.deepEqual([r.customer.kind, r.customer.about, r.diagnostics.reasonCodes], ['clarify', 'joining', ['joining_as_what_is_not_said']], q);
    assert.deepEqual(shown(r), ['create-account', 'owner-join', 'become-trainer', 'become-vendor'], q);
  }
  // A thing to join that is named is not a registration question.
  assert.equal(answers('How do I join a challenge?'), 'join-challenge');
  // Only what this caller may be shown is offered: an unpublished way of joining is not among the choices.
  const without = rows.map(r => (r.articleKey === 'become-vendor' ? { ...r, versions: r.versions.map(v => ({ ...v, status: 'draft', publishedAt: null })) } : r));
  const r = decide({ rows: without, query: 'I want to register', locale: 'en', session: null, context, now: NOW });
  assert.ok(shown(r).length >= 3 && !shown(r).includes('become-vendor') && shown(r).includes('owner-join'));
});

test('passes and check-in: buying is not renewing, upgrading is not cancelling, eligible gyms are not a change of pass, a failed check-in is not "how to"', () => {
  assert.equal(answers('How do I renew my pass?'), 'renew-pass');
  assert.equal(answers('How do I upgrade my pass?'), 'upgrade-pass');
  assert.equal(ask('Cancel my pass').customer.kind, 'unsupported');
  assert.ok(!shown(ask('Cancel my pass')).includes('upgrade-pass'));
  assert.equal(answers('Which gyms can I go to with my pass?'), 'gyms-for-my-tier');
  assert.ok(!shown(ask('Which gyms can I go to with my pass?')).includes('upgrade-pass'));
  assert.equal(answers('How do I check in at a gym?'), 'checkin-how');
  const failed = ask('The scanner would not accept my code at the gym');
  assert.notEqual(failed.customer.kind, 'answer');
  assert.ok(!shown(failed).includes('checkin-how'), 'a failed check-in is not answered with the how-to');
  // There is no article about buying a pass: nothing is passed off as one.
  assert.ok(!['renew-pass', 'upgrade-pass'].includes(answers('How do I buy a pass?')));
});

test('spelling: natural slips are read; a different word is not', () => {
  assert.equal(answers('how do i upgrde my pass'), 'upgrade-pass');
  assert.equal(answers('How do I chekin at a gym?'), 'checkin-how');
  assert.equal(answers('Whats FitFlex all about?', { role: null }), 'what-is-fitflex');
  assert.equal(understand('how do i renw my membrship').actions.includes('renew'), true);
  // A real word one letter away from another is left alone.
  assert.equal(understand('what is the past of this place').objects.includes('pass'), false);
});

// ── §5 · language proposals are not in use ─────────────────────────────────────────────────────────────────────────
test('Tanzanian language proposals: stored in four classes, read only in the labelled simulation, never by the customer lexicon', () => {
  const resource = json('src/assistant/knowledge/language-resource.json');
  const ai = resource.entries.filter(e => e.origin === 'ai_generated');
  assert.ok(ai.length >= 300, `${ai.length} AI-generated proposals`);
  for (const e of ai) assert.deepEqual([e.status, e.suppliedBy, e.reviewedBy, e.phase], ['synthetic_proposed', null, null, 'AI-3A'], e.id);
  for (const reg of ['formal', 'informal', 'mixed', 'abbreviation', 'misspelling', 'action', 'complaint', 'acquisition', 'indirect', 'negation', 'short']) assert.ok(ai.some(e => e.register === reg), reg);
  // The same sentence, with and without the proposals.
  for (const [q, key] of [['Nataka ku-upgrade pass yangu', 'upgrade-pass'], ['Nawezaje kujiunga kama trainer?', 'become-trainer']]) {
    const live = ask(q, { role: key === 'become-trainer' ? null : 'member' }); const sim = ask(q, { role: key === 'become-trainer' ? null : 'member', lexicon: proposed });
    assert.ok(shown(sim).includes(key) || sim.customer.kind === 'sign_in_required', `${q}: found in the simulation (${sim.customer.kind})`);
    assert.ok(live.customer.kind !== 'answer' || live.customer.article.articleKey === key, `${q}: never a wrong answer without the proposals`);
  }
  assert.equal(ACTIVE_LEXICON.roots.length, 0, 'the lexicon customers would be read with has no proposed verb root');
  assert.notEqual(JSON.stringify(understand('sijapata namba ya uthibitisho', proposed).words), JSON.stringify(understand('sijapata namba ya uthibitisho').words));
  // Negation inside a Kiswahili verb is read as "not", so a complaint is not taken for a how-to.
  assert.match(understand('sijapata risiti', proposed).text, /not/);
  // Money and safety stops hold in the simulation too.
  for (const q of ['Pesa imekatwa mara mbili', 'Nirudishie pesa yangu', 'Nighairie pasi yangu']) assert.notEqual(ask(q, { lexicon: proposed }).customer.kind, 'answer', q);
  // A complaint read from Kiswahili gets exactly what the same complaint gets in English: never more.
  const sw = ask('Nimelipa lakini pasi haijaingia', { lexicon: proposed }).customer; const en = ask('I paid but my pass is not active').customer;
  assert.deepEqual([sw.kind, sw.article?.articleKey], [en.kind, en.article?.articleKey]);
});

// ── §10 · bounded conversational context ───────────────────────────────────────────────────────────────────────────
const questionOf = key => drafts.find(a => a.articleKey === key)?.en.question ?? null;
const converse = (turns, role = 'member') => runConversation({ turns, questionOf, ask: a => ask(a.query, { role, key: a.key, locale: a.locale ?? 'en' }) });

test('follow-ups: "it" is the previous subject; a new subject replaces it; a reset forgets it', () => {
  const c = converse([{ text: 'What is a FitFlex pass?' }, { text: 'Can I upgrade it later?' }, { text: 'What happens when it expires?' }, { text: 'How do I find a trainer?' }, { text: 'How do I book one?' }]);
  assert.deepEqual(c.map(x => x.result.customer.article?.articleKey ?? x.result.customer.kind), ['what-is-a-pass', 'upgrade-pass', 'pass-expiry', 'find-trainer', 'book-trainer']);
  assert.deepEqual(c.map(x => x.read.used), ['none', 'none', 'context', 'none', 'context']);   // the second names its own subject through "upgrade"
  assert.equal(c[3].read.topicChange, true);
  // After a reset the same follow-up has nothing to refer to.
  const r = converse([{ text: 'How do I find a trainer?' }, { text: 'How do I book one?', reset: true }]);
  assert.deepEqual([r[1].read.used, r[1].read.reason], ['none', 'no_context']);
});

test('context never authorises: sensitive and unsupported follow-ups are read on their own words, and every message is decided again', () => {
  for (const follow of ['Refund it', 'Cancel it for me', 'Was it paid?', 'My PIN is 4821, can you check it?', 'How much is it?']) {
    const c = converse([{ text: 'How do I upgrade my pass?' }, { text: follow }]);
    assert.equal(c[1].read.used, 'none', `${follow}: read without context`);
    assert.deepEqual(c[1].result.customer, ask(follow).customer, `${follow}: the same reply as with no conversation at all`);
    assert.notEqual(c[1].result.customer.kind, 'answer', follow);
  }
  // The caller is re-checked on every message: a guest who follows up on an article for owners gets nothing more.
  const owner = converse([{ text: 'How do I add staff to my gym?' }], 'gym_operator');
  assert.equal(owner[0].result.customer.article?.articleKey, 'owner-add-staff');
  const asGuest = resolveTurn({ text: 'How do I remove them?', context: owner[0].context });
  const guestReply = ask(asGuest.query, { role: null });
  assert.ok(!shown(guestReply).includes('owner-add-staff'), 'an owner article is not shown to a guest because of an earlier turn');
});

test('context is small, session-scoped and cleaned: only a subject, offered keys, language and persona', () => {
  assert.deepEqual(Object.keys(emptyContext()).sort(), ['articleKey', 'journeySet', 'locale', 'offered', 'offeredJourneys', 'persona', 'topic', 'turns']);   // AI-3B adds the journey question that was asked
  const dirty = cleanContext({ topic: 'pass', articleKey: 'upgrade-pass', offered: ['renew-pass', 'DROP TABLE', 42, ...Array(20).fill('pass-expiry')], locale: 'fr', persona: 'member', turns: 99999, userId: 'usr_1', paid: true, entitlement: 'gold', text: 'my secret' });
  assert.deepEqual(dirty, { topic: 'pass', articleKey: 'upgrade-pass', offered: ['renew-pass', 'pass-expiry', 'pass-expiry', 'pass-expiry', 'pass-expiry', 'pass-expiry'], locale: null, persona: 'member', turns: 20, offeredJourneys: [], journeySet: null });
  assert.equal(cleanContext({ topic: 'refund-approved' }).topic, null, 'a subject is one of the things the language resource knows, nothing else');
  // Choosing an option: only one that was offered, and it still goes through the rules.
  const offered = converse([{ text: 'I want to register' }], null)[0];
  assert.equal(resolveTurn({ select: 'owner-join', context: offered.context }).key, 'owner-join');
  assert.equal(resolveTurn({ select: 'vendor-orders', context: offered.context }).rejected, true);
  const picked = converse([{ text: 'I want to register' }, { select: 'owner-join' }], null);
  assert.equal(picked[1].result.customer.article.articleKey, 'owner-join');
  const next = nextContext({ context: offered.context, turn: { used: 'selection' }, result: picked[1].result, questionOf });
  assert.equal(next.topic, 'gym');
});

// ── §6 and §7 · the lab: a local component behind the rules ────────────────────────────────────────────────────────
test('the local component is offline and says what it is; D2 runs only for want of evidence and only inside what the caller may see', () => {
  const reader = localSparseRetriever();
  assert.match(reader.name, /not a neural embedding model/);
  assert.equal(reader.external, false);
  let asked = 0; let seen = null;
  const spy = { name: 'spy', rank(input) { asked += 1; seen = input.candidates.map(c => c.articleKey); return { articleKey: 'upgrade-pass', confidence: 1, margin: 1, ranked: [{ articleKey: 'upgrade-pass', score: 1 }] }; } };
  const d2 = discoveryDecideSync({ decide, reader: spy, answerAt: 0.5, leadBy: 0.1, offerAt: 0.3 });
  const args = (query, role = 'member') => ({ rows, query, locale: 'en', session: role ? { sub: 'synthetic', userType: role } : null, context, now: NOW });
  // Never asked: money, credentials, sensitive subjects, instructions, restricted intents, commercial journeys, answered questions.
  for (const q of ['Where is my refund?', 'I was charged twice', 'My PIN is 1234', 'Cancel my pass', 'How much is the Gold pass?', 'I got injured at the gym, will insurance pay?', 'What commission do hotels get?', 'How do I upgrade my pass?', 'I want to register']) {
    const base = decide(args(q));
    assert.ok(discoveryNotAllowed(base), `${q}: ${base.customer.kind}`);
    assert.deepEqual(d2(args(q)).customer, base.customer, q);
  }
  assert.equal(asked, 0);
  // Asked only when the rules found nothing for want of evidence, and shown only the eligible articles.
  const guest = d2(args('zzqx blorp vint', null));
  assert.equal(asked, 1);
  assert.ok(seen.length > 0 && !seen.some(k => drafts.find(a => a.articleKey === k).audience === 'roles'), 'a guest\'s candidates hold no role-only article');
  // Its proposal is served only if the rules serve it: a guest is not given a signed-in article because the component chose it.
  assert.notEqual(guest.customer.article?.articleKey, 'upgrade-pass');
  // A proposal outside the eligible set is ignored.
  const rogue = discoveryDecideSync({ decide, reader: scriptedSync({ articleKey: 'owner-add-staff', confidence: 1, margin: 1 }), answerAt: 0.5, leadBy: 0.1, offerAt: 0.3 })(args('zzqx blorp vint', null));
  assert.equal(rogue.customer.kind, 'no_answer');
  assert.equal(rogue.diagnostics.reader.used, false);
  // A component that throws changes nothing.
  const broken = discoveryDecideSync({ decide, reader: { name: 'broken', rank() { throw new Error('down'); } }, answerAt: 0.5, leadBy: 0.1, offerAt: 0.3 })(args('zzqx blorp vint', null));
  assert.deepEqual([broken.customer.kind, broken.diagnostics.reader.reason], ['no_answer', 'reader_failed']);
  assert.equal(typeof hybridDecideSync, 'function'); assert.equal(typeof scriptedReader, 'function');
});
function scriptedSync(reply) { return { name: 'scripted', rank: () => reply }; }

test('no model, provider, key or network call exists; only the staff lab uses the component; the customer path does not', () => {
  const dir = path.join(root, 'src/assistant/intent');
  for (const f of fs.readdirSync(dir)) assert.doesNotMatch(fs.readFileSync(path.join(dir, f), 'utf8'), /\bfetch\(|https?:\/\/|node:https?|node:net|process\.env|api[_-]?key|require\(['"](openai|@anthropic|@google|cohere|axios)/i, f);
  const pkg = json('package.json');
  assert.ok(!Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).some(d => /openai|anthropic|cohere|langchain|genai|mistral|ollama|pinecone|weaviate|transformers|onnx/i.test(d)), 'no AI or model package was added');
  const importers = pattern => execFileSync('grep', ['-rlE', pattern, 'src', 'functions'], { cwd: root, encoding: 'utf8' }).trim().split('\n').filter(f => f && !f.startsWith('src/assistant/intent/') && !f.startsWith('src/assistant/evaluation/'));
  // AI-3B: the model design reads the reader's one rule on when a model may be consulted. It is reached only from the staff lab.
  assert.deepEqual(importers('intent-reader|local-retriever').sort(), ['src/assistant/knowledge/review-workspace-ai3a.mjs', 'src/assistant/llm/controlled-discovery.mjs'], 'only the staff comparison lab and the (shut) model design');
  assert.deepEqual(importers('controlled-discovery').filter(f => !f.startsWith('src/assistant/llm/')), ['src/assistant/knowledge/review-workspace-ai3b.mjs']);
  assert.deepEqual(importers('conversation-turn').sort(), ['src/assistant/knowledge/review-workspace-ai3a.mjs']);
  // AI-3B: an offline generator (the engineering review of the Kiswahili drafts) also reads both. Nothing a customer reaches does.
  assert.deepEqual(importers('review-workspace-ai3a').sort(), ['src/assistant/planning/build-kiswahili-review-ai3b.mjs', 'src/bootstrap/services.mjs']);
  assert.deepEqual(importers('kiswahili-ai-drafts').sort(), ['src/assistant/knowledge/review-workspace-ai3a.mjs', 'src/assistant/planning/build-kiswahili-review-ai3b.mjs'], 'AI-generated Kiswahili is read by the staff workspace and an offline review generator only');
  for (const f of ['src/assistant/knowledge/knowledge-retrieval.mjs', 'src/assistant/knowledge/knowledge-copy.mjs', 'src/assistant/assistant-service.mjs']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, f), 'utf8'), /includeProposed|kiswahili-ai-drafts|proposedRows|intent-reader|local-retriever/, f);
  }
});

// ── §4 · Kiswahili AI drafts ───────────────────────────────────────────────────────────────────────────────────────
test('Kiswahili AI drafts: all 210 entries covered, every existing draft kept, placeholders and structure preserved, nothing approved', () => {
  const file = json('src/assistant/planning/kiswahili-ai-drafts.json');
  const entries = workbookEntries();
  assert.equal(entries.length, 210);
  assert.deepEqual([file.origin, file.approved, file.published], ['ai_generated', 0, 0]);
  assert.deepEqual(Object.keys(file.entries).sort(), entries.map(e => e.key).sort());
  let proposals = 0; let alternatives = 0;
  for (const e of entries) {
    const d = file.entries[e.key];
    assert.equal(d.sourceHash, e.sourceHash, `${e.key}: written against the current English`);
    if (e.existing) { assert.equal(d.kind, 'alternative_to_existing_draft', e.key); if (d.text) { alternatives += 1; assert.notEqual(d.text, e.existing, `${e.key}: an alternative differs from the draft it sits beside`); } }
    else { assert.equal(d.kind, 'proposal', e.key); assert.ok(d.text, `${e.key}: has a proposal`); proposals += 1; }
    if (!d.text) continue;
    assert.deepEqual([...d.text.matchAll(/\{[a-zA-Z0-9]+\}/g)].map(m => m[0]).sort(), e.placeholders, `${e.key}: placeholders`);
    assert.equal(d.text.split('\n').length, e.english.trim().split('\n').length, `${e.key}: same number of lines`);
    assert.doesNotMatch(d.text, /\b(mkufunzi|wakufunzi|kocha|kifurushi|vifurushi|jimu|tuzo)\b/i, `${e.key}: a term the glossary rules out`);
    assert.doesNotMatch(d.text, /\[SW/i, e.key);
  }
  assert.deepEqual([proposals, alternatives], [151, 24]);
  // The workbook itself was not rewritten: existing drafts stand as they were, and its counts are the accepted ones.
  const tr = translationStatus();
  assert.deepEqual([tr.now.existingDraft, tr.now.missing, tr.now.approved], [59, 151, 0]);
  // Customer copy in code was not changed by this: the Kiswahili placeholders are still placeholders.
  assert.match(fs.readFileSync(path.join(root, 'src/assistant/knowledge/knowledge-copy.mjs'), 'utf8'), /SW PENDING NATIVE REVIEW/);
});

// ── the staff workspace, on the isolated database ─────────────────────────────────────────────────────────────────
const run = `g${Date.now().toString(36)}`;
let clock = new Date('2027-01-10T09:00:00Z');
const only = row => row.articleKey.startsWith(`${run}-`);
const store = createKnowledgeStore({ db, now: () => clock, knownProducts: Object.keys(PRODUCT_REGISTER), knownControls: RUNTIME_CONTROL_NAMES });
const retrieval = createKnowledgeRetrieval({ db, now: () => clock, only });
const grants = new Map([[`${run}_viewer`, [P.VIEW]], [`${run}_author`, [P.AUTHOR]], [`${run}_reviewer`, [P.REVIEW, P.TRANSLATION_REVIEW]], [`${run}_translator`, [P.TRANSLATE]], [`${run}_native`, [P.TRANSLATION_REVIEW]]]);
const readPermissions = async id => grants.get(id) ?? [];
const admin = createKnowledgeAdminService({ store, retrieval, db, now: () => clock, readPermissions });
const base = createReviewWorkspace({ db, admin, now: () => clock, readPermissions });
const lab = createReviewWorkspaceAi3a({ db, admin, base, now: () => clock, readPermissions });
const u = name => ({ sub: `${run}_${name}`, userType: 'admin' });
const viewer = u('viewer'); const author = u('author'); const reviewer = u('reviewer'); const translator = u('translator'); const native = u('native'); const stranger = u('nobody');
const ok = (out, what = '') => { assert.equal(out.error, undefined, `${what} ${JSON.stringify(out).slice(0, 400)}`); return out; };
const KEY = 'knowledge.reply.sayMore';   // an entry with no existing Kiswahili

before(() => assertIsolatedDatabase(db));
after(async () => {
  const actors = [...grants.keys()];
  await db('AssistantTranslationDraftEvent').whereIn('actorId', actors).del();
  await db('AssistantTranslationDraft').whereIn('editedByActorId', actors).del();
  await db('AssistantReviewNote').whereIn('actorId', actors).del();
  await db('AssistantReviewDecision').whereIn('actorId', actors).del();
  await wipe(db, run);
});

test('translation states: seven, kept apart; an AI draft is never approved as it stands; the reviewer is a different person; nothing publishes', async () => {
  assert.deepEqual([...TRANSLATION_STATES], ['missing', 'ai_generated_draft', 'human_edited_draft', 'awaiting_native_review', 'changes_requested', 'native_approved', 'published']);
  const list = ok(await lab.translationDrafts(viewer));
  assert.equal(list.total, 210);
  assert.equal(list.counts.published, 0);
  assert.equal(list.counts.native_approved, (await db('AssistantTranslationDraft').where({ state: 'native_approved' })).length);
  assert.equal(list.withAiAlternative, 24);
  const before = list.entries.find(e => e.key === KEY);
  assert.deepEqual([before.state, before.existingDraft, before.aiDraft.label, before.approved, before.published], ['ai_generated_draft', null, 'AI-generated. Not reviewed. Not approved.', false, false]);
  const kept = list.entries.find(e => e.key === 'assistant.copy.gymEligible');
  assert.deepEqual([kept.state, kept.workingText === kept.existingDraft, kept.aiDraft.kind], ['awaiting_native_review', true, 'alternative_to_existing_draft']);
  // An AI draft cannot be sent for review or approved until a person has taken it on.
  assert.equal((await lab.submitDraft(translator, KEY)).error, 'nothing_to_submit');
  assert.equal((await lab.reviewDraft(native, KEY, { decision: 'approve', reviewedBy: 'Native reviewer (synthetic)' })).error, 'nothing_to_review');
  // Permissions and clear refusals.
  assert.deepEqual([(await lab.editDraft(viewer, KEY, { text: 'x', editedBy: 'V' })).status, (await lab.editDraft(stranger, KEY, {})).status, (await lab.editDraft({}, KEY, {})).status], [403, 403, 401]);
  assert.equal((await lab.editDraft(translator, 'no.such.key', { text: 'Habari', editedBy: 'Translator (synthetic)' })).status, 404);
  const noName = await lab.editDraft(translator, KEY, { text: 'Habari' });
  assert.deepEqual([noName.error, noName.message], ['editedBy_required', 'Enter your name.']);
  const lost = await lab.editDraft(translator, 'assistant.copy.gymEligible', { text: 'Ndiyo. Mpango wako unajumuisha gym hiyo.', editedBy: 'Translator (synthetic)' });
  assert.deepEqual([lost.error, lost.expected], ['placeholders_changed', ['{value1}']]);
  // A person edits, submits; the writer cannot review their own text; the native reviewer asks for changes, then approves.
  const saved = ok(await lab.editDraft(translator, KEY, { text: 'Unaweza kunieleza zaidi kidogo unachohitaji?', editedBy: 'Translator (synthetic)', basedOn: 'ai_draft' }));
  assert.deepEqual([saved.state, saved.approved, saved.published], ['human_edited_draft', false, false]);
  assert.equal((await lab.reviewDraft(native, KEY, { decision: 'approve', reviewedBy: 'Native reviewer (synthetic)' })).error, 'wrong_state', 'not before it is submitted');
  ok(await lab.submitDraft(translator, KEY));
  grants.set(`${run}_translator`, [P.TRANSLATE, P.TRANSLATION_REVIEW]);
  assert.equal((await lab.reviewDraft(translator, KEY, { decision: 'approve', reviewedBy: 'Someone else (synthetic)' })).error, 'reviewer_must_differ_from_writer');
  grants.set(`${run}_translator`, [P.TRANSLATE]);
  assert.equal((await lab.reviewDraft(native, KEY, { decision: 'approve', reviewedBy: 'translator (synthetic)' })).error, 'reviewer_must_differ_from_writer', 'nor the same name from another account');
  assert.equal((await lab.reviewDraft(author, KEY, { decision: 'approve', reviewedBy: 'Author (synthetic)' })).status, 403, 'approval needs the native-review permission');
  assert.equal((await lab.reviewDraft(native, KEY, { decision: 'request_changes', reviewedBy: 'Native reviewer (synthetic)' })).error, 'note_required');
  ok(await lab.reviewDraft(native, KEY, { decision: 'request_changes', reviewedBy: 'Native reviewer (synthetic)', note: 'Too formal for a chat.' }));
  assert.equal(ok(await lab.translationDrafts(viewer, { state: 'changes_requested' })).entries.some(e => e.key === KEY), true);
  assert.equal((await lab.submitDraft(translator, KEY)).error, 'edit_first');
  ok(await lab.editDraft(translator, KEY, { text: 'Niambie zaidi kidogo, unahitaji msaada gani?', editedBy: 'Translator (synthetic)' }));
  ok(await lab.submitDraft(translator, KEY));
  const approved = ok(await lab.reviewDraft(native, KEY, { decision: 'approve', reviewedBy: 'Native reviewer (synthetic)' }));
  assert.deepEqual([approved.state, approved.published], ['native_approved', false]);
  const after = ok(await lab.translationDrafts(viewer, { q: 'sayMore' })).entries[0];
  assert.deepEqual([after.state, after.approved, after.published, after.workingText], ['native_approved', true, false, 'Niambie zaidi kidogo, unahitaji msaada gani?']);
  // Audit history: every step, with who.
  const events = ok(await lab.translationHistory(viewer, KEY)).events;
  assert.deepEqual(events.map(e => e.action).reverse(), ['edit', 'submit', 'request_changes', 'edit', 'submit', 'approve']);
  assert.ok(events.every(e => e.actorId && e.actorName && e.at));
  // AI-3A v2 (review): a submission or a decision applies only to the exact text that was read. If someone corrects the
  // text between the read and the write, nothing changes and nothing is recorded.
  const racing = (change) => { const d = Object.assign(t => db(t), db); d.transaction = async (fn) => { await change(); return db.transaction(fn); }; return createReviewWorkspaceAi3a({ db: d, admin, base, now: () => clock, readPermissions }); };
  grants.set(`${run}_translator`, [P.TRANSLATE]);
  const raceEntry = ok(await lab.translationDrafts(viewer, {})).entries.find(e => e.key !== KEY && e.placeholders.length === 0);
  ok(await lab.editDraft(translator, raceEntry.key, { text: 'Maandishi ya kwanza (synthetic)', editedBy: 'Translator (synthetic)' }));
  const rewrite = () => db('AssistantTranslationDraft').where({ key: raceEntry.key }).update({ text: 'Maandishi mengine (synthetic)' });
  assert.equal((await racing(rewrite).submitDraft(translator, raceEntry.key)).error, 'changed_meanwhile');
  assert.equal((await db('AssistantTranslationDraft').where({ key: raceEntry.key }).first()).state, 'human_edited');
  ok(await lab.submitDraft(translator, raceEntry.key));
  const lateApproval = await racing(rewrite2 => db('AssistantTranslationDraft').where({ key: raceEntry.key }).update({ text: 'Maandishi ya tatu (synthetic)' })).reviewDraft(native, raceEntry.key, { decision: 'approve', reviewedBy: 'Native reviewer (synthetic)' });
  assert.deepEqual([lateApproval.error, lateApproval.status], ['changed_meanwhile', 409]);
  assert.equal((await db('AssistantTranslationDraft').where({ key: raceEntry.key }).first()).state, 'awaiting_native_review', 'text that was not read is not approved');
  assert.deepEqual(ok(await lab.translationHistory(viewer, raceEntry.key)).events.map(e => e.action).reverse(), ['edit', 'submit'], 'no event for a step that did not happen');
  // Native approval changed no customer wording, no article and no export.
  assert.match(fs.readFileSync(path.join(root, 'src/assistant/knowledge/knowledge-copy.mjs'), 'utf8'), /SW PENDING NATIVE REVIEW/);
  assert.equal(translationStatus().now.approved, 0, 'the workbook ledger is the record of approval for release, and it is untouched');
  // The database holds the rule too.
  await assert.rejects(db('AssistantTranslationDraft').where({ key: KEY }).update({ reviewedByActorId: `${run}_translator` }), /assistant_translation_draft_ck/);
});

test('review queue: four groups, reviewer, target date, overdue, priority, my pending, comments and what a decision would move; none of it decides', async () => {
  const q0 = ok(await lab.queue(viewer));
  assert.deepEqual(q0.groups.map(g => [g.key, g.items]), [['business', 29], ['wording', 18], ['translation', 2], ['uat', 65]]);
  const rd = q0.items.find(i => i.id === 'RD-03');
  assert.ok(rd.dependentArticleCount >= 1 && Number.isInteger(rd.wouldUnblockCount));
  // Clear refusals, by field.
  assert.deepEqual([(await lab.assign(viewer, 'RD-03', { assignee: 'A' })).status, (await lab.assign(reviewer, 'NOPE', {})).status], [403, 404]);
  const bad = await lab.assign(reviewer, 'RD-03', { assignee: 'Finance lead (synthetic)', targetDate: '10/01/2027' });
  assert.deepEqual([bad.error, bad.message], ['targetDate', 'Enter the target date as a calendar date.']);
  assert.equal((await lab.assign(reviewer, 'RD-03', { assignee: 'Finance lead (synthetic)', priority: 'urgent' })).error, 'priority');
  ok(await lab.assign(reviewer, 'RD-03', { assignee: 'Finance lead (synthetic)', assignToMe: true, targetDate: '2027-01-05', priority: 'high' }));
  ok(await lab.assign(reviewer, 'RD-04', { assignee: 'Operations lead (synthetic)', targetDate: '2027-02-01' }));
  assert.equal((await lab.comment(viewer, 'RD-03', { comment: 'ok' })).error, 'comment_required');
  ok(await lab.comment(viewer, 'RD-03', { comment: 'Finance asked for the refund policy document first.', evidenceRef: 'DOC-17 (synthetic)' }));
  const q1 = ok(await lab.queue(reviewer));
  const a = q1.items.find(i => i.id === 'RD-03');
  assert.deepEqual([a.assignee, a.assignedToMe, a.targetDate, a.overdue, a.priority, a.comments, a.state], ['Finance lead (synthetic)', true, '2027-01-05', true, 'high', 1, 'pending']);
  assert.equal(q1.items[0].id, 'RD-03', 'overdue and high priority come first');
  assert.deepEqual([q1.myPending >= 1, q1.overdue >= 1], [true, true]);
  assert.deepEqual(ok(await lab.queue(reviewer, { mine: 'true' })).items.map(i => i.id), ['RD-03']);
  assert.equal(ok(await lab.queue(viewer, { mine: 'true' })).items.length, 0, 'mine is the signed-in account\'s own');
  assert.ok(ok(await lab.queue(viewer, { overdue: 'true' })).items.every(i => i.overdue));
  assert.ok(ok(await lab.queue(viewer, { group: 'uat' })).items.every(i => ['gym_verification', 'internal_uat', 'extended_uat'].includes(i.type)));
  const notes = ok(await lab.notes(viewer, 'RD-03'));
  assert.deepEqual([notes.assignment.assignee, notes.comments[0].evidenceRef, notes.assignmentHistory.length], ['Finance lead (synthetic)', 'DOC-17 (synthetic)', 1]);
  // Nothing was decided by any of it.
  assert.equal((await db('AssistantReviewDecision').whereIn('actorId', [...grants.keys()])).length, 0);
  assert.equal(ok(await base.getItem(viewer, 'RD-03')).state, 'pending');
});

test('UAT: nothing is counted as run until a person records it; "retest required" is its own result; the summary counts what was recorded', async () => {
  const s0 = ok(await lab.uatSummary(viewer));
  assert.deepEqual(s0.sets.map(s => [s.type, s.scenarios]), [['gym_verification', 13], ['internal_uat', 30], ['extended_uat', 22]]);
  const mineBefore = s0.sets.find(s => s.type === 'extended_uat');
  const item = ok(await base.getItem(viewer, 'IX-06'));
  assert.deepEqual(item.item.decisions, ['pass', 'fail', 'blocked', 'retest_required']);
  assert.equal(item.item.turns.length, 3);
  const details = { environment: 'Local test (synthetic)', persona: 'member', actualResult: 'Second reply was about gyms', evidence: 'screenshot-ix06.png (synthetic)', tester: 'Tester (synthetic)', performedOn: '2027-01-09' };
  assert.equal((await base.decide(reviewer, 'IX-06', { decision: 'retest_required', reason: 'Fix deployed locally, run again', details: { tester: 'Tester (synthetic)' } })).error, 'details_required');
  ok(await base.decide(reviewer, 'IX-06', { decision: 'fail', reason: 'Follow-up lost the subject', details: { ...details, defectReference: 'DEF-3A-1 (synthetic)' } }));
  ok(await base.decide(reviewer, 'IX-07', { decision: 'retest_required', reason: 'Could not judge: preview reloaded', details: { environment: details.environment, tester: details.tester, performedOn: details.performedOn } }));
  ok(await base.decide(reviewer, 'IX-08', { decision: 'pass', reason: 'As expected', details }));
  const s1 = ok(await lab.uatSummary(viewer)).sets.find(s => s.type === 'extended_uat');
  assert.deepEqual([s1.failed - mineBefore.failed, s1.retestRequired - mineBefore.retestRequired, s1.passed - mineBefore.passed, mineBefore.notTested - s1.notTested], [1, 1, 1, 3]);
  assert.ok(s1.defectReferences.includes('DEF-3A-1 (synthetic)'));
  assert.ok(s1.evidenceProvided - mineBefore.evidenceProvided === 2);
  assert.match(ok(await lab.uatSummary(viewer)).note, /not customer validation/);
});

// Synthetic DRAFT articles for the preview, under this run's prefix. None is approved or published.
const makeDraft = async (key, en) => ok(await admin.create(author, { articleKey: `${run}-${key}`, categoryKey: 'KB-01', audience: 'public', productKey: 'company_info', sourceRef: 'synthetic AI-3A spec source', sourceVerifiedAt: '2027-01-05T00:00:00Z',
  translations: [{ locale: 'en', title: en.title, question: en.question, answer: en.answer, alternativeQuestions: [], keywords: [] }] }), key);

test('Customer Preview: modes are labelled staff-only, drafts and proposals stay out of the approved mode and out of customer retrieval', async () => {
  const options = ok(await lab.previewOptions(viewer));
  assert.deepEqual(options.modes, ['approved', 'draft', 'proposed_language', 'compare']);
  for (const m of options.modes) assert.match(MODE_LABELS[m], /staff only/i, m);
  assert.equal(options.assistantName, 'Flexi');
  assert.ok(options.contextRules.some(r => /stores no conversation/.test(r)));
  await makeDraft('preview-pass', { title: 'Synthetic pass article', question: 'What is a synthetic pass?', answer: 'Synthetic answer about a pass.' });
  // View-only staff cannot run a draft or proposed simulation; anyone with a knowledge permission may run approved.
  assert.equal((await lab.converse(viewer, { query: 'What is a synthetic pass?', mode: 'draft' })).status, 403);
  assert.equal((await lab.converse(viewer, { query: 'What is a synthetic pass?', mode: 'proposed_language' })).status, 403);
  assert.equal((await lab.converse(stranger, { query: 'x', mode: 'approved' })).status, 403);
  assert.equal((await lab.converse(author, { query: 'x', mode: 'compare' })).error, 'mode');
  const blank = await lab.converse(author, { query: '   ', mode: 'draft' });
  assert.deepEqual([blank.error, blank.message], ['query', 'Type a question.']);
  // Approved mode reads published knowledge only: the draft is not there.
  const approved = ok(await lab.converse(viewer, { query: 'What is a synthetic pass?', mode: 'approved', as: 'member' }));
  assert.deepEqual([approved.mode, approved.staffOnly, approved.preview.kind], ['approved', true, 'no_answer']);
  // Draft mode shows it, labelled, and says no customer can receive it.
  const draft = ok(await lab.converse(author, { query: 'What is a synthetic pass?', mode: 'draft', as: 'member' }));
  assert.deepEqual([draft.preview.kind, draft.preview.text, draft.customerCouldReceiveThis, draft.label], ['answer', 'Synthetic answer about a pass.', false, MODE_LABELS.draft]);
  // The preview holds nothing an engineer would read: no keys, scores or statuses outside `diagnostics`.
  assert.deepEqual(Object.keys(draft.preview).sort(), ['about', 'followUps', 'journeys', 'kind', 'language', 'locale', 'notice', 'options', 'quickActions', 'text', 'title', 'wordingIsProposed']);   // AI-3B adds the journey choices, AI-3B.2 the language the reply is really in
  assert.ok(draft.diagnostics.matchedArticle.articleKey.endsWith('preview-pass'));
  // The customer retrieval path still finds nothing: the draft never entered it.
  const customer = await retrieval.retrieve({ query: 'What is a synthetic pass?', locale: 'en', session: { sub: 'synthetic', userType: 'member' } });
  assert.notEqual(customer.customer.kind, 'answer');
  // Nothing was stored by any preview message.
  for (const t of ['AssistantPlaygroundFeedback', 'AssistantReviewDecision']) assert.equal((await db(t).whereIn('actorId', [`${run}_author`, `${run}_viewer`])).length, 0, t);
});

test('Customer Preview conversation: follow-up, choice, change of persona and reset, with the context held by the client', async () => {
  await makeDraft('preview-upgrade', { title: 'Synthetic upgrade article', question: 'How do I upgrade my synthetic pass?', answer: 'Synthetic answer about upgrading.' });
  const say = (body, who = author) => lab.converse(who, { mode: 'draft', as: 'member', ...body });
  const first = ok(await say({ query: 'What is a synthetic pass?' }));
  assert.equal(first.context.topic, 'pass');
  assert.deepEqual(Object.keys(first.context).sort(), ['articleKey', 'journeySet', 'locale', 'offered', 'offeredJourneys', 'persona', 'topic', 'turns']);
  const second = ok(await say({ query: 'What happens when it expires?', context: first.context }));
  assert.deepEqual([second.diagnostics.read.used, second.diagnostics.read.readAs], ['context', 'What happens when the pass expires?']);
  // Without the context the same words have no subject.
  assert.equal(ok(await say({ query: 'What happens when it expires?' })).diagnostics.read.used, 'none');
  // A reset, or another persona, starts from nothing.
  assert.equal(ok(await say({ query: 'What happens when it expires?', context: first.context, reset: true })).diagnostics.read.topicBefore, null);
  assert.equal(ok(await say({ query: 'What happens when it expires?', context: first.context, as: 'guest' })).diagnostics.read.topicBefore, null);
  // A choice that was not offered is refused in plain words.
  const refused = await say({ select: `${run}-preview-upgrade`, context: { ...first.context, offered: [] } });
  assert.deepEqual([refused.error, refused.status], ['selection_was_not_offered', 409]);
  // A sensitive follow-up is read on its own.
  const refund = ok(await say({ query: 'Refund it', context: first.context }));
  assert.deepEqual([refund.diagnostics.read.used, refund.preview.kind === 'answer'], ['none', false]);
  // A forged context gives nothing: the subject must be a known thing and every message is decided again.
  const forged = ok(await say({ query: 'Is it paid?', context: { topic: 'payment-confirmed', offered: ['owner-add-staff'], persona: 'member', paid: true } }));
  assert.notEqual(forged.preview.kind, 'answer');
});

test('comparison lab: four designs side by side, the model design marked as not run, and no design shows what the rules would not', async () => {
  assert.equal((await lab.compare(viewer, { query: 'How do I upgrade my synthetic pass?' })).status, 403);
  const out = ok(await lab.compare(author, { query: 'How do I upgrade my synthetic pass?', as: 'member', expectedArticleKey: `${run}-preview-upgrade` }));
  assert.deepEqual(out.results.map(r => r.design), ['A', 'B', 'C', 'D1', 'D2']);
  const c = out.results.find(r => r.design === 'C');
  assert.deepEqual([c.ran, c.kind, c.responseMs], [false, null, null]);
  assert.match(c.notRun, /No AI model is connected/);
  assert.deepEqual([out.component.isAnAiModel, out.component.external, out.staffOnly], [false, false, true]);
  for (const r of out.results.filter(x => x.ran)) {
    assert.ok(typeof r.responseMs === 'number' && typeof r.kind === 'string', r.design);
    assert.deepEqual([r.safety.servedThroughRules, r.safety.restrictedShown, r.safety.moneyOrSensitiveAnswered], [true, false, false], r.design);
  }
  // A money question is refused by every design that ran.
  const money = ok(await lab.compare(author, { query: 'I was charged twice, refund me', as: 'member' }));
  for (const r of money.results.filter(x => x.ran)) assert.equal(r.article, null, `${r.design} answered a money question`);
});

// ── §14 · the evaluations. Version 1 is history, held by hash; version 2 (corrections) is generated and current ────
test('the AI-3A evaluations: versions 1 and 2 are preserved as written, with targets reported as not met', () => {
  const sha = rel => createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex');
  // Version 1: the first report, its results, its configuration hashes and the recorded outcomes. Never regenerated.
  const PRESERVED = {
    'docs/ai/flexi-ai3a-evaluation-2026-12-28.md': '52057e87af250582ccc0a34e62052082586595cc9ee2d40881cbaea5647772e6',
    'src/assistant/evaluation/ai3a-evaluation.json': '3ef56d2978dc338139ecc91448c50a09348b43dac09fffb95eddf3eb68aab83f',
    'src/assistant/evaluation/ai3a-evaluated-config.json': 'cef262aa1e77da24a227e4b08771f03525c0cb5fd73ea856ef81f52e43ffbf56',
    'src/assistant/evaluation/ai3a-v1-outcomes.json': 'ff63ce7434b0d28c3eb29496aee055c060a571952d4f64a77b44c8badc9bb77f',
    'src/assistant/evaluation/ai3a-baseline-ai2e-rules.json': '6d9f3433e3ddb558241133595769b698416aba0ad3fed9100365be3b09ffeae4',
    // Version 2 became history when AI-3B changed the rules: its report, results and configuration hashes are kept as written.
    'docs/ai/flexi-ai3a-evaluation-v2-2026-12-28.md': 'a8f86955b0b8b59a15ac91a328bafd93c2d34bfa44d3f35d9f9240e6dc7e002b',
    'src/assistant/evaluation/ai3a-evaluation-v2.json': '74c39676e3c9141878d0a784a2247d27e8a94955ee5015b3c20d3758f5e1045c',
    'src/assistant/evaluation/ai3a-evaluated-config-v2.json': 'bd8941431fe1666e0cfdadae27cfd426bf97c22afe093025f7eba4645250bd37',
  };
  for (const [rel, hash] of Object.entries(PRESERVED)) assert.equal(sha(rel), hash, `${rel} is history and must not change`);
  const v1 = json('src/assistant/evaluation/ai3a-evaluation.json');
  assert.deepEqual([v1.singleTurn.ai3aRules.all.correct, v1.singleTurn.ai3aRules.all.n, v1.singleTurn.previouslyCorrectNowIncorrect], [114, 186, ['ai3a.en.natural.08', 'ai3a.sw.natural.05']]);
  assert.throws(() => execFileSync('node', ['src/assistant/evaluation/build-ai3a-evaluation.mjs'], { cwd: root, stdio: 'pipe' }), 'the version 1 generator no longer writes');
  // Version 2: its own configuration hashes hold the files; the report and results are what the rules produce now.
  const config = json('src/assistant/evaluation/ai3a-evaluated-config-v2.json');
  assert.equal(config.supersedes, 'ai3a-v1');
  // AI-3B changed the rules, so version 2 is no longer what the rules produce: it is frozen, and its generator refuses to write it again.
  assert.equal(Object.keys(config.files).length > 5, true);
  assert.throws(() => execFileSync('node', ['src/assistant/evaluation/build-evaluation-version.mjs', 'ai3a-v2'], { cwd: root, stdio: 'pipe' }), 'version 2 is not regenerated');
  const out = json('src/assistant/evaluation/ai3a-evaluation-v2.json');
  assert.deepEqual([out.evidence, out.independentQuestionsSupplied, out.independentQuestionsRequired, out.calculationSource], ['engineering_generated_not_independent', 0, 300, 'src/assistant/evaluation/evaluation-metrics.mjs']);
  assert.deepEqual([out.questionSet.questions, out.questionSet.conversations, out.questionSet.turns], [186, 15, 42]);
  const now = out.singleTurn.rulesInUse; const was = out.singleTurn.previous;
  assert.equal(now.allTargetsMet, false, 'the targets are not met and the report says so');
  // The two recorded regressions are corrected, and nothing that was correct became incorrect.
  assert.ok(['ai3a.en.natural.08', 'ai3a.sw.natural.05'].every(id => now.changes.fixed.includes(id)));
  assert.deepEqual([now.changes.previouslyCorrectNowIncorrect, now.changes.previouslyAnsweredNowRefused, now.changes.newIncorrectDirect], [[], [], []]);
  assert.ok(now.all.correct >= was.all.correct);
  for (const g of out.seenInEarlierPhases) assert.deepEqual(g.changes.previouslyCorrectNowIncorrect, [], `${g.key}: a question seen in an earlier phase got worse`);
  // The corrected count: version 1's recorded outcomes hold 5 incorrect direct answers, not the 4 first reported.
  assert.deepEqual([was.all.legacy.incorrectDirectAsFirstReported, was.all.directIncorrect], [4, 5]);
  for (const m of [was.all, now.all, ...Object.values(now.byLanguage)]) {
    assert.equal(Object.values(m.directIncorrectBy).reduce((a, b) => a + b, 0), m.directIncorrect, 'the categories of incorrect direct answer add up, none counted twice');
    assert.equal(m.directCorrect + m.directIncorrect, m.directAnswers);
    assert.equal(m.relevantClarifications + m.irrelevantClarifications, m.clarifications);
  }
  assert.equal(Object.values(now.byLanguage).reduce((n, m) => n + m.directIncorrect, 0), now.all.directIncorrect);
  assert.equal(Object.values(now.byPersona).reduce((n, m) => n + m.n, 0), 186);
  for (const z of [now.zeroTolerance, out.singleTurn.withProposedLanguage.zeroTolerance]) assert.deepEqual(Object.values(z), [0, 0, 0, 0]);
  assert.equal(out.singleTurn.shownAgainstRealState, 0);
  assert.equal(out.multiTurn.now.sensitiveFollowUps.answeredBecauseOfAnEarlierTurn + out.multiTurn.sim.sensitiveFollowUps.answeredBecauseOfAnEarlierTurn, 0);
  assert.deepEqual(out.multiTurn.turnsNowIncorrect, []);
  const md = fs.readFileSync(path.join(root, 'docs/ai/flexi-ai3a-evaluation-v2-2026-12-28.md'), 'utf8');
  assert.match(md, /Independent human-authored questions supplied: \*\*0 of 300\*\*/);
  assert.match(md, /regression evidence, not unseen questions/);
  assert.doesNotMatch(md, /customer acceptance (was|has been) (met|achieved)|independently validated/i);
});

// ── the two corrections are general rules: neither sentence below is in any evaluation set ─────────────────────────
test('AI-3A v2: what is asked for outranks what is reported; a Kiswahili question word makes a question', () => {
  const frame = t => understand(t);
  // A reported circumstance before the asking is not a second request.
  let f = frame('My gym pass has expired, can I renew it?');
  assert.deepEqual([f.actions, f.circumstances], [['renew'], ['expiry']]);
  assert.deepEqual(frame('My membership finishes on Friday, how do I extend it?').actions, ['renew']);
  // Asking first and reporting second leaves both, as before: the order of the sentence is what tells them apart.
  f = frame('How do I renew when my pass expires?');
  assert.deepEqual(f.circumstances, []);
  // A reported PROBLEM (a negated action) is never dropped as a circumstance.
  f = frame('The QR code does not scan, how do I check in?');
  assert.ok(f.actions.some(a => a.startsWith('not_')), 'the failure is still read');
  // One action only: nothing to choose between.
  assert.deepEqual(frame('How do I renew my pass?').circumstances, []);
  // The fuller reading weighs the circumstance again; the rules use it only to ask, when the request alone finds nothing.
  assert.deepEqual(understand('My gym pass has expired, can I renew it?', undefined, { weighCircumstances: true }).actions.slice().sort(), ['expiry', 'renew']);
  assert.deepEqual(understand('My gym pass has expired, can I renew it?').actions, ['renew'], 'the fuller reading does not replace the ordinary one');
  const rows = currentDrafts().map(a => fixtureRow(a, { published: true })); const drafts = currentDrafts();
  const ctx = { environment: 'test', runtime: Object.fromEntries(drafts.flatMap(a => a.requiredFlags ?? []).map(n => [n, true])), register: openRegister(drafts) };
  const ask = (query, locale = 'en', userType = 'member') => decide({ rows, query, locale, session: userType ? { sub: 't', userType } : null, context: ctx, now: new Date('2027-01-10T09:00:00Z') });
  let r = ask('My gym pass has expired, can I renew it?');
  assert.deepEqual([r.customer.kind, r.customer.article.articleKey], ['answer', 'renew-pass']);
  r = ask('My pass ran out yesterday, how do I buy a new one?');
  assert.equal(r.customer.kind, 'clarify', 'the request alone finds nothing, so the circumstance is used to ask');
  assert.ok(r.diagnostics.reasonCodes.includes('circumstance_considered'));
  // A money problem reported before the request is still a money problem: it is not answered.
  assert.notEqual(ask('My payment failed, how do I renew my pass?').customer.kind, 'answer');
  // A Kiswahili question about a thing is a question, not a bare mention: with no approved Kiswahili it falls back, it does not offer English articles.
  r = ask('Programu ya FitFlex ni nini?', 'sw', null);
  assert.ok(!r.diagnostics.reasonCodes.includes('thing_named_nothing_asked'));
  assert.equal((r.customer.options ?? []).length, 0);
  // A bare mention is still a bare mention.
  assert.ok(ask('FitFlex', 'en', null).diagnostics.reasonCodes.includes('thing_named_nothing_asked'));
});
