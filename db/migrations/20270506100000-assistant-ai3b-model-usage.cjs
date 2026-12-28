// Flexi assistant · AI-3B.1: the ledger and audit record of consultations of an external language model (owner
// instruction "Phase AI-3B — Controlled LLM Integration, Conversational Quality, Multilingual Validation and Customer
// Experience Refinement", 28 Dec 2026, §9 and §10).
//
// DORMANT. Nothing writes here unless the model connector is switched on, which takes eleven separate settings that
// are all off or unset by default (src/assistant/llm/model-connector.mjs), in an approved NON-production trial
// environment. No customer route, job or start-up code touches this table. AI-3B.1 sends no request to any provider.
//
//   AssistantModelUsage   one row per consultation that was allowed to start. It is BOTH the combined spending ledger
//                         (money is reserved here before a request is sent and settled after it, under a lock, so the
//                         cap holds across processes and restarts) and the audit record.
// What a row holds: when, which provider and model, how many tokens, what it cost, how long it took, the decision the
// model returned (a decision name and article keys) and a SHA-256 of the question.
// What a row never holds: the question, any candidate text, the model's reply text, a credential, a person, a
// session, an account, a phone number, an email address or a payment reference. There is no column for them.
exports.up = async function up(knex) {
  await knex.schema.createTable('AssistantModelUsage', (t) => {
    t.text('id').primary();
    t.bigIncrements('seq', { primaryKey: false }).notNullable().unique();
    t.timestamp('at', { useTz: true, precision: 3 }).notNullable().defaultTo(knex.fn.now());
    t.text('state').notNullable();                                    // reserved | settled
    t.text('purpose').notNullable();                                  // lab | evaluation | spec
    t.text('environment').notNullable();                              // test | uat | development (never production)
    t.text('provider').notNullable();                                 // openai | anthropic
    t.text('model').notNullable();
    t.text('contract').notNullable();                                 // the selection contract version
    t.text('questionSha256').notNullable();
    t.integer('questionChars').notNullable();
    t.text('locale').notNullable();
    t.integer('candidateCount').notNullable();
    t.decimal('reservedUsd', 12, 6).notNullable();                    // the worst case held before sending
    t.decimal('actualUsd', 12, 6);                                    // what the usage really cost (null until settled)
    t.integer('inputTokens');
    t.integer('cachedInputTokens');
    t.integer('outputTokens');
    t.integer('attempts');
    t.integer('latencyMs');
    t.text('outcome');                                                // select_article | clarify | no_match | a failure reason code
    t.text('articleKey');
    t.jsonb('offeredKeys');
    t.text('requestId');                                              // the provider's own request id, for a support query
    t.index(['at']);
  });
  await knex.raw(`ALTER TABLE "AssistantModelUsage" ADD CONSTRAINT assistant_model_usage_ck CHECK (
    state IN ('reserved', 'settled')
    AND provider IN ('openai', 'anthropic')
    AND environment IN ('test', 'uat', 'development')
    AND "questionSha256" ~ '^[0-9a-f]{64}$'
    AND "questionChars" BETWEEN 1 AND 400 AND "candidateCount" BETWEEN 1 AND 60
    AND "reservedUsd" >= 0 AND ("actualUsd" IS NULL OR "actualUsd" >= 0)
    AND (state <> 'settled' OR "actualUsd" IS NOT NULL)
    AND (outcome IS NULL OR outcome ~ '^[a-z0-9_]{1,80}$')
    AND ("articleKey" IS NULL OR "articleKey" ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
    AND purpose ~ '^[a-z0-9_]{1,40}$' AND locale IN ('en', 'sw')
    AND char_length(model) BETWEEN 1 AND 80 AND model ~ '^[A-Za-z0-9._:-]+$')`);
};

// Refuses to drop a ledger that holds rows: what was spent must stay on record.
exports.down = async function down(knex) {
  const [{ n }] = await knex('AssistantModelUsage').count({ n: '*' });
  if (Number(n) > 0) throw new Error('AssistantModelUsage holds usage records; it is not dropped. Export and clear it deliberately first.');
  await knex.schema.dropTable('AssistantModelUsage');
};
