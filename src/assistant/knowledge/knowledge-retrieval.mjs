// Flexi (AI-2B) · retrieval over the knowledge base in Postgres. DORMANT for customers: no customer route reaches
// it. It is reached by the admin simulator (behind AI_KNOWLEDGE_ADMIN) and, in specs, by the AI-1 FAQ tool.
//
// One read per question, in ONE statement, so the answer is taken from a single moment of the database: an article
// withdrawn while a question is being answered is either wholly in the answer or wholly out of it. Nothing is cached,
// so a withdrawal, suspension or switched-off product takes effect on the very next question.
// Rules and scoring: retrieval-rules.mjs. Customer wording: knowledge-copy.mjs.
import { LIVE_STATUSES } from './knowledge-rules.mjs';
import { decide, OUTCOMES } from './retrieval-rules.mjs';
import { customerReply } from './knowledge-copy.mjs';
import { PRODUCT_REGISTER } from '../product-availability.mjs';
import { readRuntimeControls, resolveEnvironment } from '../runtime-controls.mjs';

const SQL = `
  select a."articleKey", a."categoryKey",
    json_agg(json_build_object(
      'id', v.id, 'version', v.version, 'status', v.status, 'audience', v.audience, 'authorisedRoles', v."authorisedRoles",
      'productKey', v."productKey", 'requiredFlags', v."requiredFlags", 'sensitivity', v.sensitivity, 'capability', v.capability,
      'sourceRef', v."sourceRef", 'effectiveAt', v."effectiveAt", 'expiresAt', v."expiresAt", 'publishedAt', v."publishedAt",
      'translations', (select coalesce(json_agg(json_build_object(
          'locale', t.locale, 'title', t.title, 'question', t.question, 'answer', t.answer,
          'alternativeQuestions', t."alternativeQuestions", 'keywords', t.keywords, 'sourceHash', t."sourceHash", 'reviewStatus', t."reviewStatus")), '[]'::json)
        from "AssistantArticleTranslation" t where t."versionId" = v.id)
    ) order by v.version) as versions
  from "AssistantArticle" a join "AssistantArticleVersion" v on v."articleId" = a.id
  where v.status = any(?)
  group by a.id`;

/**
 * @param {object} deps
 *   db                 Knex
 *   now                () => Date
 *   register           the product register (default: the real one)
 *   readRuntime        () => { CONTROL: boolean } (default: the real switches, read on every question)
 *   environment        () => 'production' | 'uat' | 'test' | 'development' | null (default: resolved from existing settings)
 *   missingTranslation 'english_with_notice' | 'refuse'
 *   only               (row) => boolean, for specs that share a database: which articles exist as far as this instance knows
 */
export function createKnowledgeRetrieval({
  db, now = () => new Date(), register = PRODUCT_REGISTER, readRuntime = readRuntimeControls,
  environment = () => resolveEnvironment().environment, missingTranslation = 'english_with_notice', only = null,
}) {
  /** Every article with a version that is published, suspended or scheduled. `only` (specs) narrows it to their own rows. */
  async function load() {
    const { rows } = await db.raw(SQL, [LIVE_STATUSES]);
    return typeof only === 'function' ? rows.filter(only) : rows;
  }

  /**
   * The full result, with diagnostics. For staff tools and logs; never hand `diagnostics` to a customer.
   * `session` is the VERIFIED session ({ sub, userType }) or null; it is never taken from a model or a request body.
   * `assume` (simulation only) replaces the environment, the switches, the register, pilot membership and business
   * answers for this one call. It changes nothing outside it.
   */
  async function retrieve({ query = '', key = null, journey = null, filters = {}, locale = 'en', session = null, pilot = null, eligibility = null, commercial = null, assume = null, rows = null, lexicon = undefined } = {}) {
    const started = Date.now();
    let loaded;
    try { loaded = rows ?? await load(); } catch {
      return { outcome: OUTCOMES.UNAVAILABLE, customer: Object.freeze({ kind: 'unavailable_now', locale }), diagnostics: { reasonCodes: ['knowledge_store_unavailable'], candidates: [], blocked: [], latencyMs: Date.now() - started } };
    }
    const context = {
      environment: assume?.environment !== undefined ? assume.environment : environment(),
      runtime: assume?.runtime ?? readRuntime(),
      register: assume?.register ?? register,
      pilot, eligibility, commercial,
    };
    // `lexicon` (staff Playground only): the language resource with entries a second person has approved.
    // `journey` (AI-3B): the code of a registration journey the person picked from the ones just offered. The rules decide what it leads to.
    const result = decide({ rows: loaded, query, key, journey, filters, locale, session, context, now: now(), missingTranslation, ...(lexicon ? { lexicon } : {}) });
    result.diagnostics.latencyMs = Date.now() - started;
    result.diagnostics.environment = context.environment;
    return result;
  }

  /** What a customer may be given, and nothing else. */
  async function answer(args) {
    const { customer } = await retrieve(args);
    return customerReply(customer);
  }

  return { retrieve, answer, load };
}

/**
 * The AI-1 FAQ tool backed by the knowledge base, to pass to createAssistantService in place of the mock one. Same
 * name and capability, so the orchestration, the capability policy and the response contract are unchanged. The
 * caller's identity comes from the session the service verified; the tool's parameters carry only what was asked.
 * The reply is prepared in both languages because the service, not the tool, knows which one it will answer in.
 */
export function createKnowledgeFaqTool({ retrieval }) {
  return {
    name: 'getFaqArticle', capability: 'faq.read', params: { topic: 'string', query: 'string' },
    description: 'An approved help article for a question, from the FitFlex knowledge base.',
    run: async ({ params, session }) => {
      // `session` is what the service verified and handed to the tool registry; anything else is a guest.
      const verified = session && typeof session.sub === 'string' && typeof session.userType === 'string' ? { sub: session.sub, userType: session.userType } : null;
      // The service redacts a message before a provider sees it and leaves markers such as "[secret]"; they are not
      // part of the question.
      const query = String(params.query ?? params.topic ?? '').replace(/\[[a-z_]{2,20}\]/g, ' ');
      const ask = locale => retrieval.answer({ query, key: params.query ? null : (params.topic ?? null), locale, session: verified });
      return { knowledge: true, byLocale: { en: await ask('en'), sw: await ask('sw') } };
    },
  };
}
