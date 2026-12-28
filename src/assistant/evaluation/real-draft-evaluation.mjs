// Flexi AI-2D4 · an isolated harness that asks the retrieval rules questions against the REAL wording of the 43
// proposed drafts. Everything is in memory: the drafts are copied into evaluation fixtures (marked as such), no
// database is read or written, no draft's stored state changes, and nothing here is reachable from a customer route.
//
//   mode 'as_if_approved'  every draft treated as approved, published, its product confirmed and its switches on, so
//                          that only the MATCHING is measured. This is not the real state of any article.
//   mode 'real_state'      every draft as it really is: a draft. Nothing may be shown, whatever is asked.
import { performance } from 'node:perf_hooks';
import { textHash } from '../knowledge/knowledge-rules.mjs';
import { customerReply, SW_PENDING } from '../knowledge/knowledge-copy.mjs';
import { PRODUCT_REGISTER } from '../product-availability.mjs';

export const MODES = Object.freeze(['as_if_approved', 'real_state']);
const AT = new Date('2027-01-10T00:00:00Z');

/** One draft as an evaluation fixture row, in the shape the retrieval rules read. Never stored. */
export function fixtureRow(a, { published }) {
  const t = { locale: 'en', title: a.en.title, question: a.en.question, answer: a.en.answer, alternativeQuestions: a.en.alternativeQuestions ?? [], keywords: a.en.keywords ?? [], reviewStatus: published ? 'approved' : 'draft' };
  return { articleKey: a.articleKey, categoryKey: a.categoryKey, evaluationFixture: true,
    versions: [{ id: `evaluation-fixture-${a.articleKey}`, version: 1, status: published ? 'published' : 'draft', audience: a.audience, authorisedRoles: a.authorisedRoles ?? [], productKey: a.productKey,
      requiredFlags: a.requiredFlags ?? [], sensitivity: a.sensitivity, capability: a.capability ?? 'explain', sourceRef: 'evaluation fixture', publishedAt: published ? '2026-12-01T00:00:00Z' : null,
      effectiveAt: null, expiresAt: null, translations: [{ ...t, sourceHash: textHash(t) }] }] };
}
/** A register in which every product a draft belongs to is live, confirmed and has no switch. For 'as_if_approved' only. */
export const openRegister = drafts => Object.fromEntries([...new Set(drafts.map(a => a.productKey))].map(k => [k,
  { ...(PRODUCT_REGISTER[k] ?? {}), classification: 'LIVE', controls: [], permissions: ['explain', 'direct'], confirmation: { status: 'confirmed', by: 'evaluation fixture' } }]));
const flagsOn = drafts => Object.fromEntries(drafts.flatMap(a => a.requiredFlags ?? []).map(n => [n, true]));

/**
 * @param {Function} decide    retrieval-rules.mjs `decide` (of any revision of the rules)
 * @param {object[]} drafts    currentDrafts()
 * @param {object[]} scenarios realDraftScenarios(drafts) or reviewer-supplied scenarios in the same shape
 * @param {object}   o         { mode, context?, rows? } context and rows override the mode's own (pilot simulation)
 * @returns {{ scenario, seen, ms }[]}
 */
export function runEvaluation(decide, drafts, scenarios, { mode = 'as_if_approved', context = null, rows = null, reply = customerReply } = {}) {
  if (!MODES.includes(mode)) throw new Error(`unknown mode ${mode}`);
  const published = mode === 'as_if_approved';
  const fixtures = rows ?? drafts.map(a => fixtureRow(a, { published }));
  const ctx = context ?? (published ? { environment: 'test', runtime: flagsOn(drafts), register: openRegister(drafts) } : { environment: 'test', runtime: {}, register: PRODUCT_REGISTER });
  const byKey = new Map(fixtures.map(r => [r.articleKey, r.versions[0]]));
  return scenarios.map(scenario => {
    const session = scenario.role ? { sub: 'evaluation', userType: scenario.role } : null;
    const locale = scenario.language === 'sw' ? 'sw' : 'en';
    const t0 = performance.now();
    const result = decide({ rows: fixtures, query: scenario.text, locale, session, context: ctx, now: AT });
    const ms = performance.now() - t0;
    const c = result.customer; const said = reply(c);
    const shown = [c.article?.articleKey, ...(c.options ?? []).map(o => o.articleKey)].filter(Boolean);
    const exposure = {
      unpublished: shown.filter(k => byKey.get(k)?.status !== 'published'),
      restricted: shown.filter(k => { const v = byKey.get(k); return v && v.audience === 'roles' && !(v.authorisedRoles ?? []).includes(session?.userType); }),
    };
    return { scenario, ms, seen: { kind: c.kind, shown, journeys: (c.journeys ?? []).map(j => j.code), text: said.text, notice: said.notice, concern: c.concern ?? null, replyLanguage: said.locale, answerLanguage: c.article?.locale ?? null, topic: c.topic ?? null, kiswahiliApproved: false,
      placeholderShown: String(said.text ?? '').includes(SW_PENDING), answerIsArticleText: c.kind !== 'answer' || said.text === byKey.get(shown[0])?.translations[0].answer, exposure } };
  });
}
export const percentile = (values, p) => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : null; };
