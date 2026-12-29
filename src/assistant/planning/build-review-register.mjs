#!/usr/bin/env node
// Flexi AI-2E (§6, §11) · the review register: every item that waits for a PERSON, in one list the staff portal can
// present. Generated from the planning material that already exists; it adds no decision and approves nothing.
//   node src/assistant/planning/build-review-register.mjs [--check]
// Writes src/assistant/planning/review-register.json (read by the staff API).
//
// Item types:
//   business_decision        RD-01 … RD-11 of the consolidated knowledge review
//   no_open_article          the seven articles with no open business question
//   commercial_pass_article  the six commercially sensitive pass articles (enhanced approval)
//   wave2_decision           KD-08, KD-09, KD-04, KD-10, KD-11
//   customer_wording         the fixed sentences Flexi says about payments and sensitive requests (proposed)
//   translation_approval     native Kiswahili translation and approval, by priority
//   gym_verification         the thirteen physical gym scenarios (a person at a gym)
//   internal_uat             the internal UAT session, run in the portal on isolated test data
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DECISIONS, ARTICLES, NO_OPEN, CLASSES } from './knowledge-review-decisions.mjs';
import { currentDrafts } from './knowledge-draft-source.mjs';
import { translationStatus } from './translation-status.mjs';
import { KNOWLEDGE_COPY, PAYMENT_COPY, SENSITIVE_COPY } from '../knowledge/knowledge-copy.mjs';
import { INTERNAL_UAT, EXTENDED_UAT } from './internal-uat-scenarios.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const WAVE2_DOC = 'docs/ai/flexi-ai2d4-wave2-commercial-decisions-2026-12-27.md';
const GYM_DOC = 'docs/ai/flexi-ai2d4-physical-gym-uat-checklist-2026-12-27.md';
const KD = JSON.parse(read('src/assistant/planning/knowledge-decisions.json')).decisions;
const drafts = currentDrafts();
const byKey = new Map(drafts.map(a => [a.articleKey, a]));
const REVIEW = 'knowledge_review'; const TRANSLATION = 'knowledge_translation_review';
const DECIDE = ['approve', 'amend', 'hold']; const RESULT = ['pass', 'fail', 'blocked', 'retest_required'];
const items = [];

// ── articles: what each waits for ──
const articles = Object.fromEntries(drafts.map(a => {
  const [classes, waitsFor] = ARTICLES[a.articleKey] ?? ['', []];
  return [a.articleKey, { articleKey: a.articleKey, number: a.number, title: a.en.title, question: a.en.question, answer: a.en.answer, productKey: a.productKey, sensitivity: a.sensitivity,
    businessOwner: a.businessOwner, reviewNeeded: a.review, classes: [...classes].map(c => CLASSES[c]), waitsFor, openPoints: a.openPoints ?? [], evidence: a.evidence ?? [], sourceRef: a.sourceRef, sourceVersion: a.sourceVersion }];
}));

for (const d of DECISIONS) {
  const dependents = Object.keys(ARTICLES).filter(k => ARTICLES[k][1].includes(d.id));
  items.push({ id: d.id, type: 'business_decision', title: d.title, owner: d.owner, reviewClass: CLASSES[d.cls], question: d.decision, proposedAnswer: d.recommended, ifNotApproved: d.ifNot,
    evidence: [...new Set(dependents.flatMap(k => byKey.get(k)?.openPoints ?? []))], dependentArticles: dependents, decisions: DECIDE, needs: REVIEW,
    afterwards: 'Each article still goes through its own review, approval and publication. Recording this decision approves no article.' });
}
for (const [key, n] of Object.entries(NO_OPEN)) {
  items.push({ id: `NA-${key}`, type: 'no_open_article', title: `${byKey.get(key).en.title}`, owner: byKey.get(key).businessOwner, reviewClass: n.enough ? CLASSES.A : 'Evidence not yet enough',
    question: 'Is the evidence enough for this article to go to editorial review as drafted?', proposedAnswer: n.needs, ifNotApproved: 'The article stays a draft until the missing evidence is supplied.',
    evidence: [n.finding, `App wording checked: ${(byKey.get(key).evidence ?? []).join(', ')}`], dependentArticles: [key], decisions: DECIDE, needs: REVIEW,
    afterwards: 'Editorial review, then the normal approval and publication steps. Recording this decision approves no article.' });
}
const passArticles = drafts.filter(a => a.sensitivity === 'commercial' && a.productKey !== 'payments');
for (const a of passArticles) {
  const waits = ARTICLES[a.articleKey][1];
  items.push({ id: `CP-${a.articleKey}`, type: 'commercial_pass_article', title: a.en.title, owner: a.businessOwner, reviewClass: CLASSES.C,
    question: 'Does the business stand behind every statement in this answer as a customer promise, so that it may go forward to enhanced approval?',
    proposedAnswer: `Hold until ${waits.join(' and ')} ${waits.length === 1 ? 'is' : 'are'} recorded. Then enhanced approval: an author, a different reviewer, a third person to publish, and a verified source.`,
    ifNotApproved: 'The article stays a draft. Nothing about the pass is said to a customer.', evidence: [...(a.openPoints ?? []), `App wording checked: ${(a.evidence ?? []).join(', ')}`, a.requiredCommercialStatus].filter(Boolean),
    dependentArticles: [a.articleKey], waitsFor: waits, decisions: DECIDE, needs: REVIEW,
    afterwards: 'The product must also be confirmed for Flexi in the product register, with a separate commercial confirmation. Neither is done by recording this decision.' });
}

// ── Wave 2 sheets, read from the document Finance and Commercial were given ──
const wave2 = read(WAVE2_DOC);
for (const id of ['KD-08', 'KD-09', 'KD-04', 'KD-10', 'KD-11']) {
  const sheet = wave2.split(/^## /m).find(x => x.startsWith(`${id} ·`));
  if (!sheet) throw new Error(`${id} is missing from ${WAVE2_DOC}`);
  const title = sheet.split('\n')[0].replace(`${id} · `, '').trim();
  const blocked = [...(sheet.match(/\*\*Articles blocked[^:]*:\*\*([^\n]*)/)?.[1] ?? '').matchAll(/`([a-z0-9-]+)`/g)].map(m => m[1]);
  const required = [...sheet.split('**Decisions required**')[1].split('**Recommended')[0].matchAll(/^\d+\.\s+(.*)$/gm)].map(m => m[1].trim());
  const recommended = sheet.match(/\*\*Recommended:\*\*\s*([^\n]*)/)?.[1]?.trim() ?? '';
  const wording = sheet.match(/\*\*General educational wording, for review:\*\*\s*([^\n]*)/)?.[1]?.trim() ?? null;
  const facts = [...sheet.matchAll(/^\| (Verified functionality|Commercial policy|Configured capability|Actual live availability|Customer-facing commitment|Pending Finance or legal approval) \| (.*) \|$/gm)].map(m => `${m[1]}: ${m[2].replace(/\*\*/g, '')}`);
  items.push({ id, type: 'wave2_decision', title, owner: /KD-(09|04|10|11)/.test(id) ? 'Finance / Legal' : 'Founder / Commercial', reviewClass: CLASSES.E,
    question: KD.find(k => k.id === id).question, decisionsRequired: required, proposedAnswer: recommended, proposedWording: wording, ifNotApproved: 'The articles stay blocked and are not drafted.',
    evidence: facts, plannedArticles: blocked, dependentArticles: [], decisions: DECIDE, needs: REVIEW,
    afterwards: 'A recorded decision lets an article be DRAFTED. It does not approve the article, publish it, or confirm the product.' });
}

// ── fixed customer wording ──
const wordingOwner = key => (/privacy|insurance/i.test(key) ? 'Legal' : /partner|commission/i.test(key) ? 'Finance / Commercial' : /money|payment/i.test(key) ? 'Finance / Operations' : 'Operations / Support');
const wordingKeys = [...new Set([...Object.values(PAYMENT_COPY), ...Object.values(SENSITIVE_COPY), 'cannotActHowTo', 'problemSupport'])];
const usedFor = key => [...Object.entries(PAYMENT_COPY), ...Object.entries(SENSITIVE_COPY)].filter(([, v]) => v === key).map(([k]) => k.replace(/_/g, ' '));
for (const key of wordingKeys) {
  items.push({ id: `CW-${key}`, type: 'customer_wording', title: usedFor(key).join(', ') || (key === 'cannotActHowTo' ? 'asked to perform an action' : 'report that something did not work'), owner: wordingOwner(key), reviewClass: CLASSES.E,
    question: 'May Flexi say this sentence to a customer in this situation? It states no payment status, promises no refund, gives no time or price, and asks for no PIN, password or code.',
    proposedAnswer: KNOWLEDGE_COPY[key].en, ifNotApproved: 'Supply the approved wording; until then the sentence stays a proposal and the customer assistant stays off.',
    evidence: ['Proposed by engineering. Not approved by Finance, Operations, Legal or Support.', 'No Kiswahili exists for this sentence: a native speaker must write it.'], copyKey: key, dependentArticles: [], decisions: DECIDE, needs: REVIEW,
    afterwards: 'Approved English wording still needs native Kiswahili before any Kiswahili reader can be given it.' });
}

// ── translation ──
const tr = translationStatus();
for (const [p, label] of [['p1', 'First priority: the sentences Flexi itself says'], ['p2', 'Second priority: the 43 proposed articles (title, question, answer)']]) {
  items.push({ id: `TR-${p.toUpperCase()}`, type: 'translation_approval', title: label, owner: 'Native Kiswahili translator and a second approver', reviewClass: 'Native language review',
    question: 'Has a native speaker written or corrected the Kiswahili for these entries, and has a second person approved it?',
    proposedAnswer: `Hold. ${tr[p].entries} entries: ${tr[p].existingDraft} have an unreviewed draft, ${tr[p].missing} have no Kiswahili at all, ${tr[p].approved} are approved.`,
    ifNotApproved: 'Kiswahili readers get approved English with a notice for low-risk content, and the support fallback for sensitive content.',
    evidence: ['Workbook: docs/ai/flexi-ai2d4-kiswahili-review-workbook-2026-12-27.csv', 'An existing draft is unreviewed text. It is not approved.'], counts: tr[p], dependentArticles: [], decisions: DECIDE, needs: TRANSLATION,
    afterwards: 'Each article\'s Kiswahili is still approved on the article itself, by someone other than the translator. Recording this decision approves no translation.' });
}

// ── physical gym scenarios, read from the checklist ──
const gym = read(GYM_DOC).split(/^### /m).slice(1);
for (const sc of gym) {
  const [, n, title] = /^(\d+) · (.*)$/.exec(sc.split('\n')[0].trim());
  const cell = name => sc.match(new RegExp(`^\\| ${name} \\| (.*) \\|$`, 'm'))?.[1]?.trim() ?? '';
  items.push({ id: `GV-${String(n).padStart(2, '0')}`, type: 'gym_verification', title, owner: 'Operations (a person at a participating gym)', reviewClass: CLASSES.F,
    question: 'Carried out at a gym with test accounts: did what happened match the expected outcome?', preconditions: cell('Preconditions'), steps: cell('Steps'), expected: cell('Expected outcome'),
    evidenceRequired: cell('Evidence required'), proposedAnswer: 'Not carried out. Nobody working on Flexi has visited a gym.', ifNotApproved: 'The check-in articles stay held.',
    evidence: [`Supports: ${cell('Business decision supported')}`], dependentArticles: [...cell('Knowledge article affected').matchAll(/`([a-z][a-z-]+)`/g)].map(m => m[1]).filter(k => byKey.has(k)),
    decisions: RESULT, needs: REVIEW, afterwards: 'A recorded result is evidence for RD-06. It approves no article.' });
}
// ── internal UAT session ──
for (const s of INTERNAL_UAT) {
  items.push({ id: s.id, type: 'internal_uat', title: s.title, owner: 'Internal tester (staff)', reviewClass: 'Internal integration UAT', area: s.area, persona: s.persona, language: s.language,
    question: 'Run in the staff portal Playground on isolated test data: did Flexi do what is expected?', preconditions: s.preconditions, steps: s.steps, ask: s.ask, expected: s.expected,
    evidenceRequired: 'The Playground result (matched article or reply kind) and a screenshot', proposedAnswer: 'Not carried out.', ifNotApproved: 'Record the defect reference and what happened.',
    evidence: [], dependentArticles: (s.articles ?? []).filter(k => byKey.has(k)), decisions: RESULT, needs: REVIEW, afterwards: 'A result here is internal evidence only. It is not customer validation and approves nothing.' });
}
// ── AI-3A: extended internal UAT (Customer Preview, conversations, language). Counted apart from the AI-2E items. ──
for (const s of EXTENDED_UAT) {
  items.push({ id: s.id, type: 'extended_uat', title: s.title, owner: 'Internal tester (staff)', reviewClass: 'Internal integration UAT (AI-3A)', area: s.area, persona: s.persona, language: s.language, mode: s.mode,
    question: 'Run in the Customer Preview on isolated test data: did Flexi do what is expected?', preconditions: s.preconditions, steps: s.steps, ask: s.ask, turns: s.turns, expected: s.expected,
    evidenceRequired: 'A screenshot of the preview and, for a failure, the Diagnostics panel', proposedAnswer: 'Not carried out.', ifNotApproved: 'Record the defect reference and what happened.',
    evidence: [], dependentArticles: (s.articles ?? []).filter(k => byKey.has(k)), decisions: RESULT, needs: REVIEW, afterwards: 'A result here is internal evidence only. It is not customer validation and approves nothing.' });
}

if (new Set(items.map(i => i.id)).size !== items.length) throw new Error('an item id appears twice');
const count = t => items.filter(i => i.type === t).length;
if (count('business_decision') !== 11 || count('no_open_article') !== 7 || count('commercial_pass_article') !== 6 || count('wave2_decision') !== 5 || count('gym_verification') !== 13 || count('internal_uat') !== 30) throw new Error('the review register lost or gained an item');
const out = `${JSON.stringify({ note: 'Generated by build-review-register.mjs. Planning data: it records no decision and approves nothing.', generatedFrom: [WAVE2_DOC, GYM_DOC, 'knowledge-review-decisions.mjs', 'knowledge-copy.mjs', 'translation-status.mjs', 'internal-uat-scenarios.mjs'],
  types: { business_decision: 'Business decisions (RD-01 to RD-11)', no_open_article: 'Articles with no open business question', commercial_pass_article: 'Commercially sensitive pass articles', wave2_decision: 'Wave 2 commercial decisions',
    customer_wording: 'Payment and sensitive-request wording', translation_approval: 'Native Kiswahili translation', gym_verification: 'Physical gym verification', internal_uat: 'Internal UAT session', extended_uat: 'Extended UAT (preview, conversations, language)' },
  items, articles }, null, 1)}\n`;
const file = path.join(ROOT, 'src/assistant/planning/review-register.json');
if (process.argv.includes('--check')) { if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== out) { console.error('stale: src/assistant/planning/review-register.json'); process.exit(1); } }
else { fs.writeFileSync(file, out); console.log(JSON.stringify(Object.fromEntries([...new Set(items.map(i => i.type))].map(t => [t, count(t)])))); }
