// Flexi AI-3B.2 (§7) · the knowledge tester's routes (src/assistant/knowledge/knowledge-tester-service.mjs).
//
// These are the ONLY routes a knowledge tester can use. Each answers:
//   404 feature_disabled   unless AI_KNOWLEDGE_ADMIN is on
//   401                    without a staff session (the UAT test sign-in gives one, for at most 8 hours)
//   403 acl_forbidden      for portal staff who do not hold `knowledge_test`
//   404 not_found          unless the backend runs as UAT (FITFLEX_ENV=uat, never NODE_ENV=production), whoever asks
//   403 knowledge_tester_required   for anyone who is not a made-up tester account holding ONLY that permission
// A tester holds no knowledge permission, so every route in assistant-knowledge-admin.mjs answers 403 for them.
// Nothing here approves, publishes, translates, configures, reads a customer's record or contacts a model provider.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { assistantKnowledgeTester as tester } from '../src/bootstrap/services.mjs';
import { requireAiKnowledgeAdmin } from '../src/shared/feature-flags.mjs';
import { chain, routeGuard } from '../src/shared/route-guard.mjs';
import { uatSignInAvailable } from '../src/services/uat-sign-in-service.mjs';

const created = new Date().toISOString();
const BASE = '/admin/assistant/knowledge/tester';
const requireUatBackend = (req, res, next) => (uatSignInAvailable() ? next() : res.status(404).json({ error: 'not_found' }));
// One composed function per route (never a literal array).
const guard = method => routeGuard(method, chain(requireAiKnowledgeAdmin, requireAuth('admin'), requireAcl('knowledge_test'), requireUatBackend));
const OFF = 'UAT ONLY: 404 unless AI_KNOWLEDGE_ADMIN is on and the backend runs as UAT. Knowledge tester accounts only.';

async function answer(res, work) {
  try {
    const out = await work();
    if (out?.error) { const { error, status, ...rest } = out; return res.status(status ?? 400).json({ error, ...rest }); }
    return res.json(out);
  } catch (err) {
    console.error('[assistant-knowledge-tester] failed:', err?.message);
    return res.status(503).json({ error: 'knowledge_unavailable' });
  }
}
const route = (method, path, description, call, requestSample) => ({
  created, method, path: `${BASE}${path}`, description: `${description} ${OFF}`, ...(requestSample ? { requestSample } : {}),
  onGuard: guard(method),
  onRequest: (req, res) => { res.set({ 'Cache-Control': 'no-store' }); return answer(res, () => call(req)); },
});

export const knowledgeTesterMe = route('get', '/me',
  'Tester: the test workspace: who is signed in, what a tester may and may not do, the synthetic personas, the preview modes and how many scenarios are assigned.',
  req => tester.me(req.user));
export const knowledgeTesterPreview = route('get', '/preview',
  'Tester: what the customer preview needs (the wording of the chat in both languages, starter questions by persona, the greeting, the avatar).',
  req => tester.preview(req.user));
export const knowledgeTesterMessage = route('post', '/messages',
  'Tester: one message of a preview conversation, as a synthetic persona. Body: { query?, select?, journey?, context?, locale?, as?, mode?: draft | proposed_language | approved, usage?: { session, turn } }. Returns the reply as a customer would see it and the matched article and reason codes. The server stores no conversation; with `usage` the turn is counted in the class "uat_tester" as codes only.',
  req => tester.message(req.user, req.body || {}), { query: 'How do I check in at a gym?', as: 'member', mode: 'draft', locale: 'en' });
export const knowledgeTesterFeedback = route('post', '/feedback',
  'Tester: judge a reply. Body: { classification, mode, locale, as, query, replyKind, matchedArticleKey?, note?, scenarioId? (an assigned scenario), keepQuestion? }. The question is stored as a hash; its text only when keepQuestion is true.',
  req => tester.feedback(req.user, req.body || {}), { classification: 'correct', mode: 'draft', locale: 'en', as: 'member', query: 'Synthetic', replyKind: 'answer' });
export const knowledgeTesterEvent = route('post', '/events',
  'Tester: what the preview reports on its own, counted in the class "uat_tester" (never another). Body: { type: session_opened | reset | escalation_requested | resolution, session, turn?, resetNo?, resolution?: solved | not_solved, locale?, as? }. Codes only: no question, no reply.',
  req => tester.event(req.user, req.body || {}), { type: 'session_opened', session: 'a1b2c3d4e5f6' });
export const knowledgeTesterScenarios = route('get', '/scenarios',
  'Tester: the UAT scenarios assigned to this tester, each with its present result.',
  req => tester.scenarios(req.user));
export const knowledgeTesterScenario = route('get', '/scenarios/:scenarioId',
  'Tester: one assigned scenario (what to ask, as whom, what is expected) and the results this tester recorded for it. 403 for a scenario that is not assigned.',
  req => tester.scenario(req.user, req.params.scenarioId));
export const knowledgeTesterRecord = route('post', '/scenarios/:scenarioId/results',
  'Tester: record the result of an assigned scenario. Body: { result: pass | fail | blocked | retest_required, whatHappened, evidence?, persona?, device?, defectReference? (needed for fail: report the defect first) }. The tester, the environment and the date are taken from the session and the clock. Approves nothing.',
  req => tester.record(req.user, req.params.scenarioId, req.body || {}), { result: 'pass', whatHappened: 'The check-in article was given as the answer.', evidence: 'Screenshot 3' });
export const knowledgeTesterDefect = route('post', '/defects',
  'Tester: report a defect. Body: { summary, severity: blocker | major | minor | wording, scenarioId?, steps?, expected?, actual?, evidence?, locale?, persona?, mode?, replyKind?, matchedArticleKey?, device? }. Returns its reference (FLX-UAT-0001).',
  req => tester.reportDefect(req.user, req.body || {}), { summary: 'The reply was in English after I chose Kiswahili', severity: 'major' });
export const knowledgeTesterMine = route('get', '/mine',
  'Tester: the results and defects this tester has recorded.',
  req => tester.mine(req.user));
