// Flexi assistant · AI-3B.2 (owner instruction "Phase AI-3B.2 — Controlled AI Evaluation, Multilingual Intelligence,
// Usage Analytics and Internal User Acceptance Testing", 28 Dec 2026, §7, §8 and §12).
//
// DORMANT. Every route that reads or writes these tables answers 404 unless AI_KNOWLEDGE_ADMIN is on; the tester
// routes additionally only exist on a UAT backend (FITFLEX_ENV=uat). There is still no customer-facing assistant
// route, so the class "customer" holds no rows.
//
//   AssistantUsageEvent    what happened in a chat, as CODES ONLY: a session was opened, a question was asked, a reply
//                          was given, the chat was reset, feedback was left, support was asked for. One row per event,
//                          with a unique key so a retry, a duplicate or a refresh is counted once.
//                          It never holds a question, a reply, a name, a phone number, an email address, an account id
//                          or a device id: there is no column for them. A session and a signed-in user are held as a
//                          SHA-256 that cannot be turned back into either.
//   AssistantUsageRate     the USD → TZS rate used to show cost in shillings, with the date it applies from and who set
//                          it. No rate is seeded: until a person sets one, shilling figures are not shown.
//   AssistantUatDefect     a defect reported by a UAT tester or by staff while running a UAT scenario.
//   AssistantModelControl  the emergency stop for the model connector, in the database so that it takes effect at once
//                          in every process and survives a restart. One row.
//   AssistantModelUsage    + reservedAttempts: every attempt a consultation MAY make (the first try and each retry) is
//                          counted against the trial request limit and the per-minute limit before anything is sent.
const HEX = "~ '^[0-9a-f]{64}$'";
const CODE = "~ '^[a-z0-9_]{1,80}$'";

exports.up = async function up(knex) {
  await knex.schema.createTable('AssistantUsageEvent', (t) => {
    t.text('id').primary();
    t.bigIncrements('seq', { primaryKey: false }).notNullable().unique();
    t.text('eventKey').notNullable().unique();                        // SHA-256 of (class, session, turn, type): the de-duplication key
    t.timestamp('at', { useTz: true, precision: 3 }).notNullable().defaultTo(knex.fn.now());
    t.text('trafficClass').notNullable();
    t.text('environment').notNullable();
    t.text('type').notNullable();
    t.text('sessionRef').notNullable();
    t.integer('conversationNo');                                      // set on a question and on what belongs to it; null on an opening or a reset
    t.text('turnRef');                                                // ties a reply, feedback and a support request to their question
    t.text('visitorKind').notNullable();                              // identified | anonymous
    t.text('userRef');                                                // only when identified
    t.text('locale');
    t.text('persona');
    t.text('replyKind');
    t.boolean('modelConsulted').notNullable().defaultTo(false);
    t.text('articleKey');
    t.text('reasonCode');
    t.text('topic');
    t.text('feedback');
    t.text('signal');
    t.index(['at']);
    t.index(['trafficClass', 'at']);
    t.index(['sessionRef', 'seq']);
    t.index(['turnRef']);
  });
  await knex.raw(`ALTER TABLE "AssistantUsageEvent" ADD CONSTRAINT assistant_usage_event_ck CHECK (
    "trafficClass" IN ('customer', 'staff_simulation', 'uat_tester', 'automated_test', 'independent_evaluation', 'synthetic_fixture')
    AND environment IN ('test', 'uat', 'development', 'production')
    AND type IN ('session_opened', 'question', 'response', 'reset', 'feedback', 'escalation_requested', 'commercial_signal')
    AND "eventKey" ${HEX} AND "sessionRef" ${HEX} AND ("turnRef" IS NULL OR "turnRef" ${HEX}) AND ("userRef" IS NULL OR "userRef" ${HEX})
    AND "visitorKind" IN ('identified', 'anonymous') AND (("visitorKind" = 'identified') = ("userRef" IS NOT NULL))
    AND (type NOT IN ('question', 'response') OR ("conversationNo" IS NOT NULL AND "turnRef" IS NOT NULL))
    AND ("conversationNo" IS NULL OR "conversationNo" >= 1)
    AND (locale IS NULL OR locale IN ('en', 'sw'))
    AND (persona IS NULL OR persona ${CODE}) AND ("replyKind" IS NULL OR "replyKind" ${CODE})
    AND ("reasonCode" IS NULL OR "reasonCode" ${CODE}) AND (topic IS NULL OR topic ${CODE}) AND (signal IS NULL OR signal ${CODE})
    AND ("articleKey" IS NULL OR "articleKey" ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
    AND (feedback IS NULL OR feedback IN ('helpful', 'unhelpful', 'incorrect'))
    AND ((type = 'feedback') = (feedback IS NOT NULL)) AND ((type = 'commercial_signal') = (signal IS NOT NULL)))`);

  await knex.schema.createTable('AssistantUsageRate', (t) => {
    t.text('id').primary();
    t.bigIncrements('seq', { primaryKey: false }).notNullable().unique();
    t.date('effectiveFrom').notNullable();
    t.decimal('tzsPerUsd', 12, 4).notNullable();
    t.text('source').notNullable();                                   // where the figure was taken from, in the setter's words
    t.text('setBy').notNullable();
    t.timestamp('at', { useTz: true, precision: 3 }).notNullable().defaultTo(knex.fn.now());
    t.index(['effectiveFrom']);
  });
  await knex.raw('ALTER TABLE "AssistantUsageRate" ADD CONSTRAINT assistant_usage_rate_ck CHECK ("tzsPerUsd" > 0 AND "tzsPerUsd" < 1000000 AND char_length(source) BETWEEN 3 AND 200)');

  await knex.schema.createTable('AssistantUatDefect', (t) => {
    t.text('id').primary();
    t.bigIncrements('seq', { primaryKey: false }).notNullable().unique();
    t.text('reference').notNullable().unique();                       // FLX-UAT-0001 …
    t.timestamp('at', { useTz: true, precision: 3 }).notNullable().defaultTo(knex.fn.now());
    t.text('reportedBy').notNullable();
    t.text('reporterKind').notNullable();                             // tester | staff
    t.text('scenarioId');
    t.text('severity').notNullable();
    t.text('summary').notNullable();
    t.text('steps');
    t.text('expected');
    t.text('actual');
    t.text('evidence');
    t.text('locale');
    t.text('persona');
    t.text('mode');
    t.text('replyKind');
    t.text('matchedArticleKey');
    t.text('device');
    t.text('status').notNullable().defaultTo('open');
    t.index(['scenarioId']);
    t.index(['reportedBy']);
  });
  await knex.raw(`ALTER TABLE "AssistantUatDefect" ADD CONSTRAINT assistant_uat_defect_ck CHECK (
    "reporterKind" IN ('tester', 'staff') AND severity IN ('blocker', 'major', 'minor', 'wording')
    AND status IN ('open', 'acknowledged', 'fixed', 'not_a_defect')
    AND char_length(summary) BETWEEN 5 AND 300 AND reference ~ '^FLX-UAT-[0-9]{4,}$'
    AND (locale IS NULL OR locale IN ('en', 'sw')))`);

  await knex.schema.createTable('AssistantModelControl', (t) => {
    t.text('id').primary();                                           // always "connector"
    t.boolean('stopped').notNullable().defaultTo(false);
    t.text('reason');
    t.text('changedBy');
    t.timestamp('at', { useTz: true, precision: 3 }).notNullable().defaultTo(knex.fn.now());
  });
  await knex.raw('ALTER TABLE "AssistantModelControl" ADD CONSTRAINT assistant_model_control_ck CHECK (id = \'connector\')');
  await knex('AssistantModelControl').insert({ id: 'connector', stopped: false });

  await knex.schema.alterTable('AssistantModelUsage', (t) => { t.integer('reservedAttempts').notNullable().defaultTo(1); });
  await knex.raw('ALTER TABLE "AssistantModelUsage" ADD CONSTRAINT assistant_model_usage_attempts_ck CHECK ("reservedAttempts" BETWEEN 1 AND 3)');
};

// Refuses to drop records of what happened. Empty tables are dropped.
exports.down = async function down(knex) {
  for (const table of ['AssistantUsageEvent', 'AssistantUsageRate', 'AssistantUatDefect']) {
    const [{ n }] = await knex(table).count({ n: '*' });
    if (Number(n) > 0) throw new Error(`${table} holds records; it is not dropped. Export and clear it deliberately first.`);
  }
  await knex.raw('ALTER TABLE "AssistantModelUsage" DROP CONSTRAINT IF EXISTS assistant_model_usage_attempts_ck');
  await knex.schema.alterTable('AssistantModelUsage', (t) => { t.dropColumn('reservedAttempts'); });
  for (const table of ['AssistantModelControl', 'AssistantUatDefect', 'AssistantUsageRate', 'AssistantUsageEvent']) await knex.schema.dropTable(table);
};
