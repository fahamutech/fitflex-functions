// Flexi assistant · AI-2E: the staff review workspace (owner instruction "Phase AI-2E — Retrieval Intelligence,
// Knowledge Validation and Internal Integration UAT", 28 Dec 2026, §5 to §7 and §11).
//
// DORMANT: read and written only by the staff API behind AI_KNOWLEDGE_ADMIN (off by default). No customer route, job
// or start-up code touches these tables, and none of them holds a customer's record. Three tables, nothing else altered:
//
//   AssistantReviewDecision     append-only record of what a named member of staff decided about a review item
//                               (a business decision, a wording, a translation batch) or saw in a UAT scenario.
//                               A row approves NO article: articles still go through their own lifecycle.
//   AssistantPlaygroundFeedback what an internal tester judged a Playground reply to be. Isolated test storage:
//                               the question itself is NOT kept unless the tester asks, and then at most 200 characters.
//   AssistantLanguageEntry      customer phrasing supplied by Support or Operations for the language resource. In use
//                               only once a DIFFERENT person has reviewed it; the database holds that rule too.
exports.up = async function up(knex) {
  await knex.schema.createTable('AssistantReviewDecision', (t) => {
    t.text('id').primary();
    t.bigIncrements('seq', { primaryKey: false }).notNullable().unique();
    t.text('itemId').notNullable();                                   // RD-03, KD-08, CW-paymentRefund, GV-04, IU-11 …
    t.text('itemType').notNullable();
    t.text('itemHash').notNullable();                                 // the item's wording when the decision was made
    t.text('decision').notNullable();                                 // approve | amend | hold | pass | fail | blocked
    t.text('reason').notNullable();
    t.text('amendment');                                              // the amended answer or wording (decision = amend)
    t.jsonb('details');                                               // UAT: where, persona, actual result, evidence, defect, tester, date
    t.text('actorId').notNullable();                                  // the signed-in staff account that recorded it
    t.timestamp('at', { useTz: true, precision: 3 }).notNullable().defaultTo(knex.fn.now());
    t.index(['itemId', 'seq']);
  });
  await knex.raw(`ALTER TABLE "AssistantReviewDecision" ADD CONSTRAINT assistant_review_decision_ck CHECK (
    decision IN ('approve', 'amend', 'hold', 'pass', 'fail', 'blocked')
    AND char_length(btrim(reason)) BETWEEN 3 AND 2000
    AND (decision <> 'amend' OR char_length(btrim(coalesce(amendment, ''))) >= 3)
    AND (amendment IS NULL OR char_length(amendment) <= 4000)
    AND "itemId" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{1,80}$' AND "itemType" ~ '^[a-z_]{3,40}$')`);

  await knex.schema.createTable('AssistantPlaygroundFeedback', (t) => {
    t.text('id').primary();
    t.timestamp('at', { useTz: true, precision: 3 }).notNullable().defaultTo(knex.fn.now());
    t.text('actorId').notNullable();
    t.text('classification').notNullable();
    t.text('mode').notNullable();                                     // approved | draft
    t.text('locale').notNullable();
    t.text('persona').notNullable();
    t.text('replyKind').notNullable();
    t.text('matchedArticleKey');
    t.text('expectedArticleKey');
    t.jsonb('diagnostics');                                           // intent read, reason codes, checks that withheld an answer
    t.text('queryHash').notNullable();                                // sha256 of the question; the text is not kept by default
    t.text('queryText');                                              // only when the tester chose to keep it; ≤ 200 characters
    t.text('note');
    t.text('scenarioId');                                             // the internal UAT scenario it was run for, if any
    t.index(['at']);
  });
  await knex.raw(`ALTER TABLE "AssistantPlaygroundFeedback" ADD CONSTRAINT assistant_playground_feedback_ck CHECK (
    classification IN ('correct', 'partially_correct', 'incorrect', 'unhelpful', 'irrelevant_clarification', 'incorrect_refusal', 'missing_knowledge', 'unsafe_response')
    AND mode IN ('approved', 'draft') AND locale IN ('en', 'sw')
    AND "queryHash" ~ '^[0-9a-f]{64}$'
    AND ("queryText" IS NULL OR char_length("queryText") <= 200)
    AND (note IS NULL OR char_length(note) <= 500))`);

  await knex.schema.createTable('AssistantLanguageEntry', (t) => {
    t.text('id').primary();
    t.text('language').notNullable();                                 // en | sw | mixed
    t.text('kind').notNullable();
    t.text('text').notNullable();                                     // the customer's own expression
    t.text('means').notNullable();                                    // the word of the language resource it stands for
    t.text('status').notNullable().defaultTo('human_supplied');       // human_supplied | approved | rejected
    t.text('source').notNullable();                                   // where the phrasing was heard (no customer details)
    t.text('suppliedBy').notNullable();                               // the person's name, as they gave it
    t.text('suppliedByActorId').notNullable();
    t.timestamp('suppliedAt', { useTz: true, precision: 3 }).notNullable().defaultTo(knex.fn.now());
    t.text('reviewedBy');
    t.text('reviewedByActorId');
    t.timestamp('reviewedAt', { useTz: true, precision: 3 });
    t.text('reviewNote');
    t.unique(['language', 'text']);
  });
  await knex.raw(`ALTER TABLE "AssistantLanguageEntry" ADD CONSTRAINT assistant_language_entry_ck CHECK (
    language IN ('en', 'sw', 'mixed')
    AND kind IN ('synonym', 'phrase', 'negator')
    AND status IN ('human_supplied', 'approved', 'rejected')
    AND text ~ '^[a-z][a-z ]{1,40}$' AND means ~ '^[a-z][a-z ]{1,40}$'
    AND char_length(btrim("suppliedBy")) >= 2 AND char_length(btrim(source)) >= 3
    AND (status = 'human_supplied') = ("reviewedByActorId" IS NULL)
    AND ("reviewedByActorId" IS NULL OR ("reviewedByActorId" <> "suppliedByActorId" AND "reviewedAt" IS NOT NULL
         AND char_length(btrim(coalesce("reviewedBy", ''))) >= 2 AND lower(btrim("reviewedBy")) <> lower(btrim("suppliedBy")))))`);
};

exports.down = async function down(knex) {
  // A recorded decision or UAT result is a record: never dropped while it holds rows.
  const tables = ['AssistantLanguageEntry', 'AssistantPlaygroundFeedback', 'AssistantReviewDecision'];
  for (const table of tables) {
    if (await knex.schema.hasTable(table)) {
      const { rows: [{ c }] } = await knex.raw(`SELECT count(*)::int AS c FROM "${table}"`);
      if (c > 0) throw new Error(`${table} has rows: refusing to roll back`);
    }
  }
  for (const table of tables) await knex.schema.dropTableIfExists(table);
};
