// Flexi assistant · AI-3B.3 (owner instruction "Phase AI-3B.3 — Final Trial Readiness, Usage Reconciliation, Physical
// Device UAT and Controlled AI Evaluation", 29 Dec 2026, §2, §3, §4 and §9). Additive.
//
// DORMANT, like the tables it extends: nothing writes here unless AI_KNOWLEDGE_ADMIN is on (events) or the model
// connector is open (usage). No customer route exists and no request has been sent to any provider.
//
//   AssistantModelUsage   + trialRef: SHA-256 of (approved manifest, configuration, scenario). UNIQUE, so one approved
//                           question can be sent once and only once, also after a crash, a restart or from two processes.
//                         + what happened to each attempt: succeeded, failed, timed out. The three add up to `attempts`.
//                         + unresolvedAttempts: attempts whose real cost the provider never told us. They are counted at
//                           the most one attempt can cost.
//   AssistantUsageEvent   + questionLanguage: the language a question was WRITTEN in (en, sw, mixed, unclassified), kept
//                           apart from `locale`, the language of the screen. Only the label is stored, never the question.
//                         + resolution and the event type "resolution": the person's own answer to "Did this solve it?".
//                         + the class "provider_evaluation", so a model trial is never mixed with automated tests.
const HEX = "~ '^[0-9a-f]{64}$'";
const CODE = "~ '^[a-z0-9_]{1,80}$'";
const eventCheck = ({ classes, types, extra }) => `ALTER TABLE "AssistantUsageEvent" ADD CONSTRAINT assistant_usage_event_ck CHECK (
    "trafficClass" IN (${classes.map(c => `'${c}'`).join(', ')})
    AND environment IN ('test', 'uat', 'development', 'production')
    AND type IN (${types.map(t => `'${t}'`).join(', ')})
    AND "eventKey" ${HEX} AND "sessionRef" ${HEX} AND ("turnRef" IS NULL OR "turnRef" ${HEX}) AND ("userRef" IS NULL OR "userRef" ${HEX})
    AND "visitorKind" IN ('identified', 'anonymous') AND (("visitorKind" = 'identified') = ("userRef" IS NOT NULL))
    AND (type NOT IN ('question', 'response') OR ("conversationNo" IS NOT NULL AND "turnRef" IS NOT NULL))
    AND ("conversationNo" IS NULL OR "conversationNo" >= 1)
    AND (locale IS NULL OR locale IN ('en', 'sw'))
    AND (persona IS NULL OR persona ${CODE}) AND ("replyKind" IS NULL OR "replyKind" ${CODE})
    AND ("reasonCode" IS NULL OR "reasonCode" ${CODE}) AND (topic IS NULL OR topic ${CODE}) AND (signal IS NULL OR signal ${CODE})
    AND ("articleKey" IS NULL OR "articleKey" ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
    AND (feedback IS NULL OR feedback IN ('helpful', 'unhelpful', 'incorrect'))
    AND ((type = 'feedback') = (feedback IS NOT NULL)) AND ((type = 'commercial_signal') = (signal IS NOT NULL))${extra})`;
const CLASSES = ['customer', 'staff_simulation', 'uat_tester', 'automated_test', 'independent_evaluation', 'synthetic_fixture'];
const TYPES = ['session_opened', 'question', 'response', 'reset', 'feedback', 'escalation_requested', 'commercial_signal'];

exports.up = async function up(knex) {
  await knex.schema.alterTable('AssistantModelUsage', (t) => {
    t.text('trialRef').unique();
    t.integer('succeededAttempts');
    t.integer('failedAttempts');
    t.integer('timedOutAttempts');
    t.integer('unresolvedAttempts');
  });
  await knex.raw(`ALTER TABLE "AssistantModelUsage" ADD CONSTRAINT assistant_model_usage_outcomes_ck CHECK (
    ("trialRef" IS NULL OR "trialRef" ${HEX})
    AND (("succeededAttempts" IS NULL AND "failedAttempts" IS NULL AND "timedOutAttempts" IS NULL AND "unresolvedAttempts" IS NULL)
      OR ("succeededAttempts" >= 0 AND "failedAttempts" >= 0 AND "timedOutAttempts" >= 0 AND "unresolvedAttempts" >= 0
        AND "succeededAttempts" + "failedAttempts" + "timedOutAttempts" = attempts AND "unresolvedAttempts" <= attempts)))`);
  await knex.schema.alterTable('AssistantUsageEvent', (t) => { t.text('questionLanguage'); t.text('resolution'); });
  await knex.raw('ALTER TABLE "AssistantUsageEvent" DROP CONSTRAINT assistant_usage_event_ck');
  await knex.raw(eventCheck({ classes: [...CLASSES, 'provider_evaluation'], types: [...TYPES, 'resolution'],
    extra: `
    AND ("questionLanguage" IS NULL OR (type = 'question' AND "questionLanguage" IN ('en', 'sw', 'mixed', 'unclassified')))
    AND ((type = 'resolution') = (resolution IS NOT NULL)) AND (resolution IS NULL OR resolution IN ('solved', 'not_solved'))` }));
};

// Refuses to drop what a person or a trial recorded.
exports.down = async function down(knex) {
  const [{ n }] = await knex('AssistantUsageEvent').where(q => q.where({ type: 'resolution' }).orWhere({ trafficClass: 'provider_evaluation' }).orWhereNotNull('questionLanguage')).count({ n: '*' });
  const [{ m }] = await knex('AssistantModelUsage').where(q => q.whereNotNull('trialRef').orWhereNotNull('succeededAttempts')).count({ m: '*' });
  if (Number(n) > 0 || Number(m) > 0) throw new Error('AI-3B.3 usage records exist; they are not dropped. Export and clear them deliberately first.');
  await knex.raw('ALTER TABLE "AssistantUsageEvent" DROP CONSTRAINT assistant_usage_event_ck');
  await knex.schema.alterTable('AssistantUsageEvent', (t) => { t.dropColumn('questionLanguage'); t.dropColumn('resolution'); });
  await knex.raw(eventCheck({ classes: CLASSES, types: TYPES, extra: '' }));
  await knex.raw('ALTER TABLE "AssistantModelUsage" DROP CONSTRAINT assistant_model_usage_outcomes_ck');
  await knex.schema.alterTable('AssistantModelUsage', (t) => { for (const c of ['trialRef', 'succeededAttempts', 'failedAttempts', 'timedOutAttempts', 'unresolvedAttempts']) t.dropColumn(c); });
};
