#!/usr/bin/env node
// Flexi AI-3B · an ENGINEERING review of the Kiswahili drafts (brief §7), generated and never typed.
//   node src/assistant/planning/build-kiswahili-review-ai3b.mjs [--check]
// Writes  src/assistant/planning/kiswahili-review-ai3b.json   one record per finding, by entry key
//         docs/ai/flexi-ai3b-kiswahili-review-2026-12-28.md   the same, for the native reviewer to read
//
// WHAT THIS IS: mechanical checks (placeholders, length against the English, wording the decided glossary rules out,
// screen labels left in English, inconsistent terms) and a small number of revised alternatives written by the AI
// assistant where a concrete problem was found. WHAT IT IS NOT: a native review. It changes no draft, replaces no
// person's text, approves nothing and publishes nothing. Every alternative is a suggestion beside the entry; the
// existing human drafts (59) are preserved exactly as they are.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { workbookEntries } from '../knowledge/review-workspace-ai3a.mjs';
import { glossaryExceptions } from './kiswahili-terminology.mjs';
import { ai3bWordingEntries } from './ai3b-customer-wording.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const load = createRequire(import.meta.url);
const AI = load('./kiswahili-ai-drafts.json');
const RESOURCE = load('../knowledge/language-resource.json');
const OUT = 'src/assistant/planning/kiswahili-review-ai3b.json';
const DOC = 'docs/ai/flexi-ai3b-kiswahili-review-2026-12-28.md';

// Screen labels of the English app quoted inside a Kiswahili answer. A Kiswahili reader's app shows Kiswahili labels,
// so each must be replaced by the label the app really shows; engineering cannot choose it.
const SCREEN_LABELS = /\b(Your result|Home photo and logo|My orders|Order progress|Pending|Accepted|Being prepared|Packed|On the way|Ready for pickup|Payment did not go through|The payment request has|Resend the link|Resend)\b/;
const RULED_OUT = /\b(jimu|kifurushi|mkufunzi|kocha|tuzo)\b/i;

// Revised alternatives, written by the AI assistant. Each is a SUGGESTION for the native reviewer; none replaces a draft.
const ALTERNATIVES = Object.freeze({
  'assistant.labels.support': { about: 'ai', text: 'Pata msaada', why: 'A button. The draft is twice the length of the English and may not fit on a phone. The existing human draft "Wasiliana na msaada" is shorter and is preserved; this is a second short option.' },
  'assistant.labels.gyms': { about: 'ai', text: 'Tazama gym', why: 'A button. Shorter than the draft and close to the existing human draft "Angalia gym", which is preserved.' },
  'assistant.labels.gym': { about: 'existing', text: 'Angalia gym', why: 'A button. The existing draft "Angalia gym hii" is preserved; the shorter form matches the "Browse gyms" button. The two buttons must not end up with the same text: the reviewer decides both together.' },
  'assistant.copy.visitsLeft': { about: 'ai', text: 'Umebakiwa na ziara 1.  ||  Umebakiwa na ziara 2.', why: 'The AI draft says "mara … ya kwenda gym"; the existing human draft and the other entries say "ziara". One word for a visit should be used everywhere. This alternative is the existing human draft, unchanged.' },
  'assistant.copy.unsupported': { about: 'existing', text: null, why: 'The existing draft says "marejesho"; the decided glossary says a refund is always "marejesho ya fedha". The draft is preserved; the reviewer decides whether to lengthen it.' },
  'knowledge.reply.unsupported': { about: 'existing', text: null, why: 'Same sentence as assistant.copy.unsupported: "marejesho" against the decided "marejesho ya fedha". Preserved; for the reviewer.' },
  'article.corporate-what.title': { about: 'ai', text: 'FitFlex for Business', why: 'The draft adds a gloss in brackets, "(FitFlex kwa makampuni)", which more than doubles a title. The product name alone is offered; the reviewer decides whether a Kiswahili name is wanted at all (a business decision, not a translation one).' },
  'assistant.copy.gymDirectoryOnly': { about: 'existing', text: null, why: 'The existing draft uses "kuhakiki mahudhurio" for check-in; every other entry says "check-in". One term is needed. Preserved; the AI alternative already recorded for this entry uses "check-in".' },
});

// Terms used in more than one way across the drafts. For the reviewer to settle once.
const TERM_SPLITS = [
  { term: 'money', forms: [['pesa', /\bpesa\b/i], ['fedha', /\bfedha\b/i]], note: '"Marejesho ya fedha" is decided for a refund. Elsewhere the drafts say "pesa" for money that left an account. Both are natural; the reviewer confirms the split is intended (payment terminology).' },
  { term: 'check-in', forms: [['check-in', /check-in/i], ['kuhakiki mahudhurio', /hakiki mahudhurio/i]], note: 'No decided term. One existing human draft says "kuhakiki mahudhurio"; the AI drafts keep "check-in" as people say it (gym terminology).' },
  { term: 'a visit', forms: [['ziara', /\bziara\b/i], ['mara ya kwenda gym', /mara \d? ?(ya|za) kwenda/i]], note: 'Existing drafts say "ziara".' },
  { term: 'support', forms: [['huduma kwa wateja', /huduma kwa wateja/i], ['msaada', /\bmsaada\b/i]], note: 'Working direction: the team is "huduma kwa wateja", the page is "ukurasa wa msaada". Existing human drafts say "msaada" for both.' },
  { term: 'password / PIN', forms: [['nenosiri', /nenosiri/i], ['PIN', /\bPIN\b/]], note: 'They are different things in the app; the reviewer confirms each is used for the right one.' },
];

const ph = s => [...String(s).matchAll(/\{[a-zA-Z0-9]+\}/g)].map(m => m[0]).sort().join(',');
const entries = [...workbookEntries().map(e => ({ ...e, origin: 'ai2d4_workbook', aiText: AI.entries[e.key]?.text ?? null })), ...ai3bWordingEntries().map(e => ({ ...e, aiText: e.ai?.text ?? null }))];
const findings = [];
for (const e of entries) {
  for (const [which, text] of [['existing', e.existing], ['ai', e.aiText]]) {
    if (!text) continue;
    const checks = [];
    if (ph(text) !== ph(e.english)) checks.push({ check: 'placeholders', note: 'The placeholders differ from the English.' });
    const ratio = Math.round((text.length / Math.max(e.english.length, 1)) * 100) / 100;
    const label = e.english.length <= 40;
    if ((label && ratio > 1.6) || (!label && ratio > 1.45)) checks.push({ check: 'length', ratio, note: label ? 'A short label or title much longer than the English: check it fits on a phone.' : 'Much longer than the English.' });
    if (RULED_OUT.test(text)) checks.push({ check: 'ruled_out_term', note: `Uses a word the decided glossary rules out: ${text.match(RULED_OUT)[0]}.` });
    for (const g of glossaryExceptions(e.english, text)) checks.push({ check: 'glossary', note: typeof g === 'string' ? g : JSON.stringify(g) });
    if (SCREEN_LABELS.test(text)) checks.push({ check: 'english_screen_label', note: `Quotes a screen label in English ("${text.match(SCREEN_LABELS)[0]}"). In the Kiswahili app the label is in Kiswahili: use the label the app shows.` });
    const alt = ALTERNATIVES[e.key] && ALTERNATIVES[e.key].about === which ? ALTERNATIVES[e.key] : null;
    if (!checks.length && !alt) continue;
    findings.push({ key: e.key, origin: e.origin, priority: e.priority, about: which === 'existing' ? 'existing human draft (preserved)' : 'AI-generated draft', english: e.english, kiswahili: text, checks,
      revisedAlternative: alt?.text ? { text: alt.text, writtenBy: 'AI assistant (engineering session)', status: 'suggestion_unreviewed' } : null, reviewerNote: alt?.why ?? null });
  }
}
const texts = entries.flatMap(e => [e.existing && ['existing', e.existing], e.aiText && ['ai', e.aiText]].filter(Boolean));
const termSplits = TERM_SPLITS.map(t => ({ term: t.term, note: t.note, forms: t.forms.map(([name, re]) => ({ form: name, existingDrafts: texts.filter(x => x[0] === 'existing' && re.test(x[1])).length, aiDrafts: texts.filter(x => x[0] === 'ai' && re.test(x[1])).length })) }));

// Proposed language expressions whose recorded MEANING looks wrong. The resource is not changed: a proposal only.
const expression = id => RESOURCE.entries.find(e => e.id === id);
const EXPRESSION_REVISIONS = [
  { id: 'sw-a-112', proposedMeaning: 'as a member (says who the person is; it is not itself a request to sign up)', why: 'Recorded as meaning "sign up". With it, "Nitajisajili vipi kama mwanachama mpya?" reads as a request with no account type and is asked which journey is meant, though the person said "as a new member".' },
  { id: 'sw-a-113', proposedMeaning: 'new member (says who the person is)', why: 'Same as sw-a-112.' },
].map(r => ({ ...r, text: expression(r.id)?.text ?? null, recordedMeaning: 'signup', currentMeaning: expression(r.id)?.means ?? null, status: expression(r.id)?.status ?? 'not_found',
  changed: expression(r.id)?.means !== 'signup' })); // this review changed nothing itself; AI-3B.2 applied both suggestions to the (still unapproved) proposals

const byCheck = Object.fromEntries(['placeholders', 'length', 'ruled_out_term', 'glossary', 'english_screen_label'].map(c => [c, findings.filter(f => f.checks.some(x => x.check === c)).length]));
const out = {
  note: 'Generated by build-kiswahili-review-ai3b.mjs. An ENGINEERING review, not a native review. It changes no draft, approves nothing and publishes nothing.',
  reviewed: { entries: entries.length, workbook: entries.filter(e => e.origin === 'ai2d4_workbook').length, addedInAi3b: entries.filter(e => e.origin === 'ai3b_addition').length, existingHumanDrafts: texts.filter(t => t[0] === 'existing').length, aiDrafts: texts.filter(t => t[0] === 'ai').length },
  existingHumanDraftsChanged: 0, automaticallyApproved: 0,
  findings: findings.length, byCheck, revisedAlternatives: findings.filter(f => f.revisedAlternative).length,
  entries: Object.fromEntries(findings.map(f => [`${f.key}#${f.about.startsWith('existing') ? 'existing' : 'ai'}`, f])),
  termSplits, expressionRevisions: EXPRESSION_REVISIONS,
  languageExpressions: { total: RESOURCE.entries.length, byStatus: RESOURCE.entries.reduce((m, e) => ({ ...m, [e.status]: (m[e.status] ?? 0) + 1 }), {}), inUse: RESOURCE.entries.filter(e => e.status === 'approved').length, changedByThisReview: 0 },
};

const esc = t => String(t).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const short = (t, n = 110) => (String(t).length > n ? `${String(t).slice(0, n)}…` : String(t));
const L = [];
L.push('# Flexi AI-3B · engineering review of the Kiswahili drafts', '', `_Generated by \`src/assistant/planning/build-kiswahili-review-ai3b.mjs\` on 2026-12-28. Do not edit by hand._`, '',
  '**What this is.** Mechanical checks and a few suggested alternatives, by the engineering session. **It is not a native review.** No draft was changed, no existing human draft was replaced, nothing was approved and nothing was published.', '',
  `**What was read.** ${out.reviewed.entries} entries: the ${out.reviewed.workbook} of the AI-2D4 workbook and ${out.reviewed.addedInAi3b} added in AI-3B (journey names, partnership sentences, the preview's controls). ${out.reviewed.existingHumanDrafts} existing human drafts and ${out.reviewed.aiDrafts} AI-generated drafts.`, '',
  `**Result.** ${out.findings} texts have at least one finding. ${out.revisedAlternatives} revised alternatives are suggested. Existing human drafts changed: **0**. Entries approved by this review: **0**.`, '',
  '## 1. Findings by kind', '', '| Check | Texts |', '|---|---|',
  `| Placeholders differ from the English | ${byCheck.placeholders} |`, `| Much longer than the English (labels, titles, sentences) | ${byCheck.length} |`, `| A word the decided glossary rules out | ${byCheck.ruled_out_term} |`,
  `| Departs from the working glossary direction | ${byCheck.glossary} |`, `| A screen label quoted in English inside a Kiswahili answer | ${byCheck.english_screen_label} |`, '',
  '**Screen labels in English** are the most important finding. An answer such as "Fungua My orders…" tells a Kiswahili reader to look for a label their app does not show. Each needs the label the Kiswahili app really shows. Engineering did not invent them.', '',
  '## 2. Terms used in more than one way', '', '| Term | Form | In existing human drafts | In AI drafts | For the reviewer |', '|---|---|---|---|---|');
for (const t of termSplits) t.forms.forEach((f, i) => L.push(`| ${i ? '' : t.term} | ${f.form} | ${f.existingDrafts} | ${f.aiDrafts} | ${i ? '' : esc(t.note)} |`));
L.push('', '## 3. Every finding', '', '| Entry | Text reviewed | English | Kiswahili | Finding | Suggested alternative (unreviewed) |', '|---|---|---|---|---|---|');
for (const f of findings) L.push(`| \`${f.key}\` | ${f.about} | ${esc(short(f.english, 70))} | ${esc(short(f.kiswahili))} | ${esc([...f.checks.map(c => c.note), f.reviewerNote].filter(Boolean).join(' '))} | ${f.revisedAlternative ? esc(f.revisedAlternative.text) : ''} |`);
L.push('', '## 4. Proposed language expressions: two recorded meanings to correct', '',
  `The ${out.languageExpressions.total} proposed expressions are unchanged: ${Object.entries(out.languageExpressions.byStatus).map(([k, v]) => `${v} ${k}`).join(', ')}; in use: ${out.languageExpressions.inUse}. Two have a recorded meaning that looks wrong. They are listed for the native reviewer; the resource file was not edited.`, '',
  '| Entry | Expression | Recorded meaning | Proposed meaning | Why |', '|---|---|---|---|---|');
for (const r of EXPRESSION_REVISIONS) L.push(`| \`${r.id}\` | ${esc(r.text)} | ${esc(r.recordedMeaning)} | ${esc(r.proposedMeaning)} | ${esc(r.why)} |`);
L.push('', '## 5. What a native reviewer still has to do', '',
  '- Read every entry for natural Tanzanian usage, literal translation, word choice and meaning. None of that can be checked mechanically.',
  '- Settle each split in section 2 once, then apply it everywhere.', '- Replace each English screen label with the label the Kiswahili app shows.',
  '- Approve entry by entry, in the workspace, as a different person from the one who wrote the text. Approving a sentence approves no article translation, no expression and no interface label.', '');
const doc = `${L.join('\n')}\n`; const stored = `${JSON.stringify(out, null, 1)}\n`;
const read = rel => (fs.existsSync(path.join(ROOT, rel)) ? fs.readFileSync(path.join(ROOT, rel), 'utf8') : null);
if (process.argv.includes('--check')) {
  const stale = [[OUT, stored], [DOC, doc]].filter(([rel, text]) => read(rel) !== text).map(([rel]) => rel);
  if (stale.length) { console.error(stale.map(f => `stale: ${f}`).join('\n')); process.exit(1); }
  console.log('kiswahili review (AI-3B): current');
} else {
  fs.writeFileSync(path.join(ROOT, OUT), stored); fs.writeFileSync(path.join(ROOT, DOC), doc);
  console.log(JSON.stringify({ reviewed: out.reviewed, findings: out.findings, byCheck, revisedAlternatives: out.revisedAlternatives }));
}
