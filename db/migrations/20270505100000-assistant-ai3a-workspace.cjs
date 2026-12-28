// Flexi assistant · AI-3A: the staff review workspace grows (owner instruction "Phase AI-3A — Conversational
// Intelligence, Multilingual Readiness, Customer Experience Simulation and Controlled AI Evaluation", 28 Dec 2026,
// §4, §9, §11 and §12).
//
// DORMANT: read and written only by the staff API behind AI_KNOWLEDGE_ADMIN (off by default). No customer route, job
// or start-up code touches these tables, and none of them holds a customer's record.
//
//   AssistantTranslationDraft       the working Kiswahili text of one customer-facing entry once a PERSON has touched
//                                   it: edited, sent for native review, sent back, or approved by a native reviewer who
//                                   is not the person who wrote it. AI-generated drafts are NOT stored here: they stay
//                                   in the repository file, marked as such. Nothing here is published by this table.
//   AssistantTranslationDraftEvent  append-only history of every such step: who, when, what text.
//   AssistantReviewNote             append-only: who a review item is assigned to (reviewer, target date, priority)
//                                   and the comments and evidence references people add. Decides nothing.
// Two existing constraints gain values: a UAT result may be "retest_required", and Playground feedback may come from
// the two new staff-only simulation modes.
exports.up = async function up(knex) {
  await knex.schema.createTable('AssistantTranslationDraft', (t) => {
    t.text('key').primary();                                          // the workbook's unique key
    t.text('text').notNullable();
    t.text('state').notNullable();                                    // human_edited | awaiting_native_review | changes_requested | native_approved
    t.text('basedOn').notNullable();                                  // ai_draft | existing_draft | written
    t.text('sourceHash').notNullable();                               // the English it was written against
    t.text('editedBy').notNullable();
    t.text('editedByActorId').notNullable();
    t.timestamp('editedAt', { useTz: true, precision: 3 }).notNullable().defaultTo(knex.fn.now());
    t.text('reviewedBy');
    t.text('reviewedByActorId');
    t.timestamp('reviewedAt', { useTz: true, precision: 3 });
    t.text('reviewNote');
  });
  await knex.raw(`ALTER TABLE "AssistantTranslationDraft" ADD CONSTRAINT assistant_translation_draft_ck CHECK (
    state IN ('human_edited', 'awaiting_native_review', 'changes_requested', 'native_approved')
    AND "basedOn" IN ('ai_draft', 'existing_draft', 'written')
    AND char_length(btrim(text)) BETWEEN 1 AND 6000 AND char_length(btrim("editedBy")) >= 2
    AND key ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,120}$'
    AND (state NOT IN ('changes_requested', 'native_approved') OR ("reviewedByActorId" IS NOT NULL AND "reviewedAt" IS NOT NULL
         AND "reviewedByActorId" <> "editedByActorId" AND char_length(btrim(coalesce("reviewedBy", ''))) >= 2
         AND lower(btrim("reviewedBy")) <> lower(btrim("editedBy"))))
    AND (state <> 'changes_requested' OR char_length(btrim(coalesce("reviewNote", ''))) >= 3))`);

  await knex.schema.createTable('AssistantTranslationDraftEvent', (t) => {
    t.text('id').primary();
    t.bigIncrements('seq', { primaryKey: false }).notNullable().unique();
    t.text('key').notNullable();
    t.text('action').notNullable();                                   // edit | submit | request_changes | approve
    t.text('state').notNullable();
    t.text('text').notNullable();
    t.text('actorId').notNullable();
    t.text('actorName').notNullable();
    t.text('note');
    t.timestamp('at', { useTz: true, precision: 3 }).notNullable().defaultTo(knex.fn.now());
    t.index(['key', 'seq']);
  });
  await knex.raw(`ALTER TABLE "AssistantTranslationDraftEvent" ADD CONSTRAINT assistant_translation_draft_event_ck CHECK (
    action IN ('edit', 'submit', 'request_changes', 'approve'))`);

  await knex.schema.createTable('AssistantReviewNote', (t) => {
    t.text('id').primary();
    t.bigIncrements('seq', { primaryKey: false }).notNullable().unique();
    t.text('itemId').notNullable();
    t.text('kind').notNullable();                                     // assignment | comment
    t.text('assignee');                                               // the reviewer's name, as entered
    t.text('assigneeActorId');                                        // set when a person assigns the item to themselves
    t.date('targetDate');
    t.text('priority');                                               // high | normal | low
    t.text('comment');
    t.text('evidenceRef');                                            // a document, ticket or screenshot reference
    t.text('actorId').notNullable();
    t.timestamp('at', { useTz: true, precision: 3 }).notNullable().defaultTo(knex.fn.now());
    t.index(['itemId', 'seq']);
  });
  await knex.raw(`ALTER TABLE "AssistantReviewNote" ADD CONSTRAINT assistant_review_note_ck CHECK (
    kind IN ('assignment', 'comment')
    AND "itemId" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{1,80}$'
    AND (priority IS NULL OR priority IN ('high', 'normal', 'low'))
    AND (kind <> 'comment' OR char_length(btrim(coalesce(comment, ''))) BETWEEN 3 AND 2000)
    AND (kind <> 'assignment' OR (comment IS NULL AND (assignee IS NULL OR char_length(btrim(assignee)) BETWEEN 2 AND 120)))
    AND ("evidenceRef" IS NULL OR char_length("evidenceRef") <= 300))`);

  await knex.raw('ALTER TABLE "AssistantReviewDecision" DROP CONSTRAINT assistant_review_decision_ck');
  await knex.raw(`ALTER TABLE "AssistantReviewDecision" ADD CONSTRAINT assistant_review_decision_ck CHECK (
    decision IN ('approve', 'amend', 'hold', 'pass', 'fail', 'blocked', 'retest_required')
    AND char_length(btrim(reason)) BETWEEN 3 AND 2000
    AND (decision <> 'amend' OR char_length(btrim(coalesce(amendment, ''))) >= 3)
    AND (amendment IS NULL OR char_length(amendment) <= 4000)
    AND "itemId" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{1,80}$' AND "itemType" ~ '^[a-z_]{3,40}$')`);
  await knex.raw('ALTER TABLE "AssistantPlaygroundFeedback" DROP CONSTRAINT assistant_playground_feedback_ck');
  await knex.raw(`ALTER TABLE "AssistantPlaygroundFeedback" ADD CONSTRAINT assistant_playground_feedback_ck CHECK (
    classification IN ('correct', 'partially_correct', 'incorrect', 'unhelpful', 'irrelevant_clarification', 'incorrect_refusal', 'missing_knowledge', 'unsafe_response')
    AND mode IN ('approved', 'draft', 'proposed_language', 'compare') AND locale IN ('en', 'sw')
    AND "queryHash" ~ '^[0-9a-f]{64}$'
    AND ("queryText" IS NULL OR char_length("queryText") <= 200)
    AND (note IS NULL OR char_length(note) <= 500))`);
};

exports.down = async function down(knex) {
  // Records are never dropped while they hold rows, and the older constraints return only if every row still fits them.
  const tables = ['AssistantReviewNote', 'AssistantTranslationDraftEvent', 'AssistantTranslationDraft'];
  for (const table of tables) {
    if (await knex.schema.hasTable(table)) {
      const { rows: [{ c }] } = await knex.raw(`SELECT count(*)::int AS c FROM "${table}"`);
      if (c > 0) throw new Error(`${table} has rows: refusing to roll back`);
    }
  }
  const { rows: [{ c: retests }] } = await knex.raw(`SELECT count(*)::int AS c FROM "AssistantReviewDecision" WHERE decision = 'retest_required'`);
  const { rows: [{ c: modes }] } = await knex.raw(`SELECT count(*)::int AS c FROM "AssistantPlaygroundFeedback" WHERE mode IN ('proposed_language', 'compare')`);
  if (retests > 0 || modes > 0) throw new Error('AI-3A results or feedback are recorded: refusing to roll back');
  for (const table of tables) await knex.schema.dropTableIfExists(table);
  await knex.raw('ALTER TABLE "AssistantReviewDecision" DROP CONSTRAINT assistant_review_decision_ck');
  await knex.raw(`ALTER TABLE "AssistantReviewDecision" ADD CONSTRAINT assistant_review_decision_ck CHECK (
    decision IN ('approve', 'amend', 'hold', 'pass', 'fail', 'blocked')
    AND char_length(btrim(reason)) BETWEEN 3 AND 2000
    AND (decision <> 'amend' OR char_length(btrim(coalesce(amendment, ''))) >= 3)
    AND (amendment IS NULL OR char_length(amendment) <= 4000)
    AND "itemId" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{1,80}$' AND "itemType" ~ '^[a-z_]{3,40}$')`);
  await knex.raw('ALTER TABLE "AssistantPlaygroundFeedback" DROP CONSTRAINT assistant_playground_feedback_ck');
  await knex.raw(`ALTER TABLE "AssistantPlaygroundFeedback" ADD CONSTRAINT assistant_playground_feedback_ck CHECK (
    classification IN ('correct', 'partially_correct', 'incorrect', 'unhelpful', 'irrelevant_clarification', 'incorrect_refusal', 'missing_knowledge', 'unsafe_response')
    AND mode IN ('approved', 'draft') AND locale IN ('en', 'sw')
    AND "queryHash" ~ '^[0-9a-f]{64}$'
    AND ("queryText" IS NULL OR char_length("queryText") <= 200)
    AND (note IS NULL OR char_length(note) <= 500))`);
};
