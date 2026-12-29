// Flexi AI-3B.2 · the intent corrections the owner listed, the customer experience of the staff-only preview (greeting,
// starters by persona, follow-ups, language switching), and what stays shut. Pure rules first, then the staff workspace
// on the isolated CI database with made-up staff. NO PROVIDER IS CALLED anywhere in this file.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../src/infra/knex-store.mjs';
import { decide } from '../src/assistant/knowledge/retrieval-rules.mjs';
import { compileLexicon } from '../src/assistant/knowledge/query-understanding.mjs';
import { customerReply, KNOWLEDGE_COPY_AI3B2 } from '../src/assistant/knowledge/knowledge-copy.mjs';
import { runConversation } from '../src/assistant/knowledge/conversation-turn.mjs';
import { currentDrafts } from '../src/assistant/planning/knowledge-draft-source.mjs';
import { fixtureRow, openRegister } from '../src/assistant/evaluation/real-draft-evaluation.mjs';
import { consultationStop } from '../src/assistant/llm/controlled-discovery.mjs';
import { createKnowledgeStore } from '../src/assistant/knowledge/knowledge-store.mjs';
import { createKnowledgeRetrieval } from '../src/assistant/knowledge/knowledge-retrieval.mjs';
import { createKnowledgeAdminService } from '../src/assistant/knowledge/knowledge-admin-service.mjs';
import { createReviewWorkspace } from '../src/assistant/knowledge/review-workspace-service.mjs';
import { createReviewWorkspaceAi3a } from '../src/assistant/knowledge/review-workspace-ai3a.mjs';
import { createReviewWorkspaceAi3b } from '../src/assistant/knowledge/review-workspace-ai3b.mjs';
import { ai3bWordingEntries } from '../src/assistant/planning/ai3b-customer-wording.mjs';
import { ai3b2WordingEntries, CUSTOMER_UI_AI3B2, PERSONA_STARTERS } from '../src/assistant/planning/ai3b2-customer-wording.mjs';
import { KB_PERMISSIONS as P } from '../src/assistant/knowledge/knowledge-rules.mjs';
import { PRODUCT_REGISTER } from '../src/assistant/product-availability.mjs';
import { RUNTIME_CONTROL_NAMES } from '../src/assistant/runtime-controls.mjs';
import { assertIsolatedDatabase, wipe } from './support/assistant-ai2b-kb.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const drafts = currentDrafts();
const rows = drafts.map(a => fixtureRow(a, { published: true }));
const context = { environment: 'test', runtime: Object.fromEntries(drafts.flatMap(a => a.requiredFlags ?? []).map(n => [n, true])), register: openRegister(drafts) };
const NOW = new Date('2027-01-10T09:00:00Z');
const proposed = compileLexicon(undefined, { includeProposed: true });
const ask = (query, { role = null, locale = 'en', key, journey, lexicon } = {}) => decide({ rows, query, key, journey, locale, session: role ? { sub: 'synthetic', userType: role } : null, context, now: NOW, ...(lexicon ? { lexicon } : {}) });
const said = r => customerReply(r.customer);
const shown = r => [r.customer.article?.articleKey, ...(r.customer.options ?? []).map(o => o.articleKey)].filter(Boolean);
const questionOf = key => drafts.find(a => a.articleKey === key)?.en.question ?? null;
const SW_PENDING = '[SW PENDING NATIVE REVIEW] ';
const NO_COMMITMENT = /@|\+?\d{6,}|https?:|whatsapp|commission|discount|\bTZS\b|\bTSh\b|\d+ ?%|approved|accepted|guarantee/i;

// ── §3 · the question belongs to another role ────────────────────────────────────────────────────────────────────────
test('attendance: a gym owner gets the owner article; anyone else is told it is not for this account, and is never shown the member check-in article', () => {
  for (const q of ['Who checked in at my gym today?', 'Where can I see my gym\'s attendance?', 'How do I see attendance at my gym?']) {
    const owner = ask(q, { role: 'gym_operator' });
    assert.ok(shown(owner).includes('owner-checkins') && !shown(owner).includes('checkin-how'), `${q}: ${owner.customer.kind} ${shown(owner)}`);
    for (const role of ['member', 'trainer', 'vendor']) {
      const r = ask(q, { role });
      assert.deepEqual([r.customer.kind, shown(r)], ['not_for_role', []], `${q} as ${role}`);
      assert.ok(r.diagnostics.reasonCodes.includes('question_belongs_to_another_role'));
      assert.doesNotMatch(said(r).text, new RegExp(drafts.find(a => a.articleKey === 'owner-checkins').en.answer.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'no word of the withheld article');
    }
    assert.deepEqual([ask(q).customer.kind, shown(ask(q))], ['sign_in_required', []], `${q} signed out`);
  }
  // The member's own question is still the member's.
  assert.equal(ask('How do I check in at a gym?', { role: 'member' }).customer.article?.articleKey, 'checkin-how');
  assert.equal(ask('How do I check in at a gym?', { role: 'gym_operator' }).customer.article?.articleKey, 'checkin-how');
  // A reported failure is a problem to help with, not another role's how-to.
  const failed = ask('I could not check in today', { role: 'member' });
  assert.notEqual(failed.customer.kind, 'not_for_role');
  assert.notEqual(failed.customer.article?.articleKey, 'checkin-how');
});

test('verification, QR failure, explaining against doing', () => {
  assert.equal(ask('How do I get verified as a trainer?').customer.article?.articleKey, 'become-trainer');
  assert.equal(ask('How do I get verified?', { role: 'trainer' }).customer.article?.articleKey, 'become-trainer');
  assert.notEqual(ask('The code to verify my account never came').customer.kind, 'not_for_role', 'a verification CODE is not the verification of a trainer');
  // A failing QR code is a problem; how the QR code is used is an explanation.
  assert.notEqual(ask('The QR code will not scan', { role: 'member' }).customer.article?.articleKey, 'checkin-how');
  assert.equal(ask('How does check-in work?', { role: 'member' }).customer.article?.articleKey, 'checkin-how');
  // An instruction is declined and, where one exists, the how-to is offered; nothing is said to have been done.
  for (const q of ['Check me in', 'Renew my pass', 'Ni-renew pass yangu']) { const r = ask(q, { role: 'member' }); assert.equal(r.customer.kind, 'unsupported', q); assert.doesNotMatch(said(r).text, /\b(done|renewed|checked you in|registered you)\b/i); }
});

test('"register me": declined, nothing registered, the journeys shown; a stated journey points to its own route', () => {
  for (const [q, locale] of [['Register me now', 'en'], ['Sign me up', 'en'], ['Nisajili sasa hivi', 'sw'], ['Nisajili tafadhali', 'sw']]) {
    const r = ask(q, { locale }); const s = said(r);
    assert.deepEqual([r.customer.kind, r.customer.about, s.journeys.map(j => j.code)], ['unsupported', 'joining', ['member', 'gym_owner', 'trainer', 'vendor', 'organisation']], q);
    assert.equal(s.text.replace(SW_PENDING, ''), KNOWLEDGE_COPY_AI3B2.registerNotPerformed.en);
    assert.match(KNOWLEDGE_COPY_AI3B2.registerNotPerformed.en, /nothing has been registered/);
    assert.equal(consultationStop(r), 'rules_returned_unsupported', 'never sent to a model');
  }
  const trainer = ask('Register me as a trainer');
  assert.deepEqual([trainer.customer.kind, shown(trainer)], ['unsupported', ['become-trainer']]);
  // The journey a person then picks is decided by the rules, as after "I want to register".
  const c = runConversation({ turns: [{ text: 'Register me now' }, { journey: 'gym_owner' }], questionOf, ask: a => ask(a.query, { key: a.key, journey: a.journey }) });
  assert.equal(c[1].result.customer.article?.articleKey, 'owner-join');
});

test('a declined intention is not answered with how to do it; a question after it is answered for what it asks', () => {
  for (const [q, o] of [['I have decided not to renew my pass', {}], ['I do not want to renew my pass', {}], ['Sitaki kuhuisha pasi yangu', { locale: 'sw' }], ['Sitaki kuhuisha pasi yangu', { locale: 'sw', lexicon: proposed }]]) {
    const r = ask(q, { role: 'member', ...o });
    assert.deepEqual([r.customer.kind, shown(r)], ['no_answer', []], q);
    assert.notEqual(consultationStop(r), null, `${q}: not sent to a model`);
  }
  const after = ask('I do not want to renew, what happens to my pass?', { role: 'member' });
  assert.equal(after.customer.article?.articleKey, 'pass-expiry');
});

test('a request for a person goes to the support handover, in English, Kiswahili and mixed', () => {
  for (const [q, locale] of [['Can I talk to a real person?', 'en'], ['I want to speak to an agent', 'en'], ['Nataka kuongea na agent', 'sw'], ['Naomba agent anisaidie', 'sw'], ['Nataka kuongea na mhudumu', 'sw']]) {
    const r = ask(q, { locale });
    assert.deepEqual([r.customer.kind, shown(r), said(r).actions], ['handoff', [], ['support']], q);
    assert.equal(consultationStop(r), 'rules_returned_handoff');
  }
  assert.notEqual(ask('What is the agent fee?').customer.kind, 'handoff');
});

test('partnership enquiries: acknowledged and pointed to the support route; no programme, price, term, contact or approval is stated', () => {
  for (const q of ['We are a hotel and would like to partner with FitFlex', 'We are an insurance company and want to work with FitFlex', 'We organise marathons, can we partner with you?', 'Do you have a programme for hotels?']) {
    const r = ask(q); const s = said(r);
    assert.deepEqual([r.customer.kind, r.customer.topic, shown(r), s.actions], ['enquiry', 'partnership', [], ['support']], `${q}: ${r.customer.kind}`);
    assert.match(s.text, /^Thank you for your interest/);
    assert.doesNotMatch(s.text, NO_COMMITMENT, q);
    assert.notEqual(consultationStop(r), null, 'a partnership enquiry is never sent to a model');
  }
  for (const v of Object.values(KNOWLEDGE_COPY_AI3B2)) { assert.doesNotMatch(v.en, NO_COMMITMENT); assert.ok(v.sw.startsWith(SW_PENDING), 'Kiswahili is a marked placeholder until a native speaker approves it'); }
  // Asking for terms or a price is still refused outright, with no welcome that could read as an offer.
  const terms = ask('What commission would a hotel partner get?');
  assert.notEqual(terms.customer.kind, 'answer'); assert.doesNotMatch(said(terms).text, /\d/);
  // A member's own insurance question is still the sensitive topic, not a partnership.
  assert.notEqual(ask('Am I insured if I get injured at a gym?', { role: 'member' }).customer.kind, 'enquiry');
  // An equipment supplier is not a gym: vendor or partnership is an open business decision, so the person is asked which
  // describes the business (both are among the choices), and is never answered with how a gym joins.
  for (const q of ['We supply gym equipment, can we partner with FitFlex?', 'We are a fitness equipment supplier and want to work with you']) {
    const r = ask(q); const s = said(r);
    assert.deepEqual([r.customer.kind, r.customer.about], ['clarify', 'business'], q);
    assert.ok(s.journeys.some(j => j.code === 'vendor') && s.journeys.some(j => j.code === 'other_partnership'));
  }
  // A vendor who sells to people is still the vendor journey; naming equipment does not make a member a supplier.
  assert.equal(ask('I want to sell fitness equipment on FitFlex').customer.article?.articleKey, 'become-vendor');
  assert.notEqual(ask('Does my gym have good equipment?', { role: 'member' }).customer.kind, 'enquiry');
  // Business registration and corporate wellness are told apart.
  assert.equal(ask('How do I register my business as a gym?').customer.article?.articleKey, 'owner-join');
  assert.equal(ask('Is FitFlex available as a staff wellness benefit?').customer.article?.articleKey, 'corporate-what');
});

test('the Kiswahili regression "Check-in inafanyaje kazi?": still offered, not answered, by the rules in use; answered with the proposed language', () => {
  const inUse = ask('Check-in inafanyaje kazi?', { locale: 'sw' });
  assert.deepEqual([inUse.customer.kind, shown(inUse)], ['clarify', ['checkin-how']]);
  assert.equal(ask('Check-in inafanyaje kazi?', { locale: 'sw', lexicon: proposed }).customer.article?.articleKey, 'checkin-how');
  // No benchmark sentence is written into the rules.
  const code = ['retrieval-rules.mjs', 'registration-intent.mjs', 'query-understanding.mjs'].map(f => fs.readFileSync(path.join(root, 'src/assistant/knowledge', f), 'utf8')).join('\n');
  for (const q of ['Check-in inafanyaje kazi', 'Who checked in at my gym today', 'Nisajili sasa hivi', 'Sitaki kuhuisha pasi yangu', 'Nataka kuongea na agent']) assert.ok(!code.includes(q), q);
});

// ── the staff workspace, on the isolated database ───────────────────────────────────────────────────────────────────
const run = `j${Date.now().toString(36)}`;
const now = () => NOW;
const store = createKnowledgeStore({ db, now, knownProducts: Object.keys(PRODUCT_REGISTER), knownControls: RUNTIME_CONTROL_NAMES });
const retrieval = createKnowledgeRetrieval({ db, now, only: row => row.articleKey.startsWith(`${run}-`) });
const grants = new Map([[`${run}_viewer`, [P.VIEW]], [`${run}_author`, [P.AUTHOR]]]);
const readPermissions = async id => grants.get(id) ?? [];
const admin = createKnowledgeAdminService({ store, retrieval, db, now, readPermissions });
// The preview's draft knowledge is the 43 real draft articles (as fixtures), not whatever rows another spec left in the database.
const base = { ...createReviewWorkspace({ db, admin, now, readPermissions }), draftRows: async () => rows.map(r => ({ ...r, versions: r.versions.map(v => ({ ...v, translations: v.translations.filter(t => t.locale === 'en') })) })) };
const lab = createReviewWorkspaceAi3a({ db, admin, base, now, readPermissions, extraEntries: () => [...ai3bWordingEntries(), ...ai3b2WordingEntries()] });
const ai3b = createReviewWorkspaceAi3b({ db, admin, lab, readPermissions, env: {}, transport: async () => { throw new Error('no provider may be called'); }, now });
const u = name => ({ sub: `${run}_${name}`, userType: 'admin' });
const viewer = u('viewer'); const author = u('author');
const ok = (out, what = '') => { assert.equal(out.error, undefined, `${what} ${JSON.stringify(out).slice(0, 400)}`); return out; };
export const ai3b2Harness = { run, grants, lab, ai3b, admin, base, viewer, author, ok };

before(() => { assertIsolatedDatabase(db); });
after(async () => { await wipe(db, run); });

test('the greeting and the starters are chosen for the persona, in both languages; Kiswahili is an unreviewed draft', async () => {
  const out = ok(await ai3b.previewCustomer(viewer));
  assert.deepEqual(Object.keys(out.greetings), ['guest', 'member', 'gym_owner', 'trainer', 'vendor', 'organisation']);
  for (const [persona, g] of Object.entries(out.greetings)) {
    assert.ok(g.en.startsWith('Hi, I\'m Flexi, the FitFlex assistant.') && g.sw, persona);
    assert.match(g.en, /can't/, `${persona}: says what Flexi cannot do`);
    assert.doesNotMatch(g.en, NO_COMMITMENT);
  }
  const keys = p => out.starters[p].map(s => s.articleKey ?? s.id);
  assert.deepEqual(keys('member'), ['gyms-for-my-tier', 'what-is-a-pass', 'checkin-how', 'find-trainer', 'payment-failed', 'contact-support']);
  assert.deepEqual(keys('gym_owner'), ['owner-join', 'owner-photos', 'ownerAttendance', 'partner-vs-listed-gym', 'contact-support']);
  assert.ok(!keys('member').some(k => ['owner-join', 'become-trainer', 'become-vendor'].includes(k)), 'a member is not started on another journey');
  for (const p of Object.keys(PERSONA_STARTERS)) for (const s of out.starters[p]) assert.ok(s.text.en && s.text.sw, `${p} ${s.id}`);
  // Every new line of the customer's interface exists in both languages (empty states, feedback, suggestions, choices).
  for (const k of Object.keys(CUSTOMER_UI_AI3B2)) assert.ok(out.customer.ui[k].en && out.customer.ui[k].sw, k);
  for (const e of ai3b2WordingEntries()) assert.ok(e.ai?.text && e.origin === 'ai3b2_addition', e.key);
  assert.equal(out.avatar.asset, '/brand/fitflex-icon.png');
  assert.equal(out.customer.kiswahiliStatus, 'ai_generated_draft');
});

test('follow-ups fit the persona and the direction of the conversation: a member finding a gym is not pointed to registering one', async () => {
  const say = (body, as = 'member') => lab.converse(author, { mode: 'draft', as, ...body });
  const gym = ok(await say({ query: 'How do I find a gym near me?' }));
  assert.equal(gym.preview.kind, 'answer');
  const next = gym.preview.followUps.map(f => f.articleKey);
  assert.ok(next.length > 0);
  for (const k of ['owner-join', 'owner-kyc', 'become-trainer', 'become-vendor', 'corporate-what']) assert.ok(!next.includes(k), `${k} suggested to a member: ${next}`);
  const guest = ok(await say({ query: 'How do I find a gym near me?' }, 'guest'));
  assert.ok(!guest.preview.followUps.some(f => f.articleKey === 'owner-join'));
  // Once the conversation IS about a gym joining, that journey may be suggested.
  const owner = ok(await say({ query: 'How does my gym join FitFlex?' }, 'guest'));
  assert.equal(owner.diagnostics.matchedArticle.articleKey, 'owner-join');
  // Every suggestion is one this persona may be shown, and says which language its title is in.
  for (const f of gym.preview.followUps) { assert.ok(['en', 'sw'].includes(f.locale)); const again = ok(await say({ select: f.articleKey, context: gym.context })); assert.equal(again.preview.kind, 'answer'); }
});

test('language switching: the conversation is kept; each reply says which language it is really in; a draft never leaves the simulation', async () => {
  const say = (body, mode = 'draft', as = 'member') => lab.converse(author, { mode, as, ...body });
  // English → Kiswahili → English, with a follow-up that needs the earlier turn.
  const one = ok(await say({ query: 'How do I find a gym near me?', locale: 'en' }));
  assert.deepEqual([one.preview.kind, one.preview.language.text, one.preview.language.englishOnly], ['answer', 'en', false]);
  const two = ok(await say({ query: 'What do the badges on it mean?', locale: 'sw', context: one.context }));
  assert.equal(two.diagnostics.matchedArticle?.articleKey, 'gym-badges', 'the context survives the change of language');
  // Draft knowledge has no reviewed Kiswahili: the answer is English and SAYS so, instead of sitting under Kiswahili controls unmarked.
  assert.deepEqual([two.preview.language.asked, two.preview.language.text, two.preview.language.wording, two.preview.language.englishOnly], ['sw', 'en', 'english_only', true]);
  assert.ok(two.diagnostics.reasonCodes.includes('translation_missing'));
  const three = ok(await say({ query: 'How do reviews work?', locale: 'en', context: two.context }));
  assert.deepEqual([three.diagnostics.matchedArticle?.articleKey, three.preview.language.englishOnly], ['gym-reviews', false]);
  // A new question after switching starts from the question, not from the language. Its suggestions say which language they are in.
  const fresh = ok(await say({ query: 'How do I find a trainer?', locale: 'sw', context: three.context }));
  assert.equal(fresh.diagnostics.matchedArticle?.articleKey, 'find-trainer');
  assert.ok(fresh.preview.followUps.length > 0 && fresh.preview.followUps.every(f => f.locale === 'en'), 'English titles are marked as English');
  // Missing translated knowledge where the article must be read in the person's own language (money): it is NOT shown in
  // English. The existing rule stands and the person is pointed to support. No word of the article is shown.
  const money = ok(await say({ query: 'How do I upgrade my pass?', locale: 'sw' }));
  assert.deepEqual([money.preview.kind, money.preview.title], ['handoff', null]);
  assert.ok(money.diagnostics.reasonCodes.includes('approved_language_version_required'));
  // Switching after a sensitive enquiry: nothing is answered because of the earlier turn.
  const refund = ok(await say({ query: 'I want a refund', locale: 'en' }));
  assert.notEqual(refund.preview.kind, 'answer');
  const afterRefund = ok(await say({ query: 'Na sasa?', locale: 'sw', context: refund.context }));
  assert.notEqual(afterRefund.preview.kind, 'answer');
  // Wording around an article, asked in Kiswahili. Outside the simulation: the English sentence, marked as not yet in Kiswahili.
  const pending = ok(await say({ query: 'I want to register', locale: 'sw' }, 'draft', 'guest'));
  assert.deepEqual([pending.preview.kind, pending.preview.language.wording, pending.preview.language.englishOnly, pending.preview.wordingIsProposed], ['clarify', 'english_pending', true, false]);
  assert.ok(!pending.preview.text.includes('[SW'), 'no placeholder marker is shown as if it were the reply');
  assert.ok(pending.preview.journeys.every(j => j.locale === 'en' && !j.label.includes('[SW')));
  // In the proposed-language simulation: the draft Kiswahili, labelled as proposed.
  const sim = ok(await say({ query: 'I want to register', locale: 'sw' }, 'proposed_language', 'guest'));
  assert.deepEqual([sim.preview.language.wording, sim.preview.language.englishOnly, sim.preview.wordingIsProposed, sim.staffOnly, sim.customerCouldReceiveThis], ['proposed', false, true, true, false]);
  assert.equal(sim.preview.journeys[0].label, 'Mwanachama wa gym');
  const simAnswer = ok(await say({ query: 'Pasi ya FitFlex ni nini?', locale: 'sw' }, 'proposed_language'));
  assert.deepEqual([simAnswer.preview.kind, simAnswer.preview.language.text, simAnswer.preview.wordingIsProposed], ['answer', 'sw', true]);
  // A mixed-language question in the simulation.
  const mixed = ok(await say({ query: 'Nataka ku-upgrade pass yangu', locale: 'sw' }, 'proposed_language'));
  assert.notEqual(mixed.preview.kind, 'no_answer');
  // The approved view (what a customer could receive) never carries a draft: with nothing published, nothing is shown.
  const real = ok(await lab.converse(viewer, { query: 'Pasi ya FitFlex ni nini?', locale: 'sw', mode: 'approved', as: 'member' }));
  assert.deepEqual([real.preview.kind === 'answer', real.preview.wordingIsProposed, real.customerCouldReceiveThis], [false, false, false]);
  assert.equal((await lab.converse(viewer, { query: 'x', locale: 'sw', mode: 'proposed_language' })).status, 403, 'a view-only account cannot run the simulation');
});
