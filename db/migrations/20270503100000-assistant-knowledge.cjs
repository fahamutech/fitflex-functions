// Flexi assistant · AI-2A: the knowledge base tables (docs/ai/flexi-ai2a-knowledge-foundation.md).
// Owner instruction "AI-1 Conditional Acceptance, Closure and AI-2A Authorisation" (24 Dec 2026).
//
// DORMANT: no route, job or service built at start-up reads or writes these tables. They hold nothing until an
// admin tool exists (AI-2B/2C). Four tables, and nothing else is altered:
//
//   AssistantArticle             one row per question FitFlex answers; a stable key and a category (KB-01 … KB-20)
//   AssistantArticleVersion      the versioned content controls: who may see it, which product and runtime switches
//                                it depends on, its source, who wrote / reviewed / published it, when it applies
//   AssistantArticleTranslation  the words, per version and language (en, sw), each with its own review status
//   AssistantArticleEvent        append-only history of every lifecycle step (approval and publication history)
//
// Rules the database itself holds, whatever code runs against it:
//   - an article key is unique; a version number is unique per article;
//   - at most ONE version of an article is being served (published or suspended) and at most ONE is in preparation
//     or waiting for its start date (scheduled);
//   - nobody reviews their own version, and nobody approves their own translation (maker-checker);
//   - a version cannot be approved without a reviewer, published or scheduled without a publisher, or withdrawn
//     without a reason;
//   - sensitive content (approvalPolicy = enhanced) is published by someone who neither wrote nor reviewed it, and
//     only once its source has been verified.
// AI-2A hardening (owner instruction "AI-1 Final Closure, AI-2A Conditional Acceptance and AI-2B Implementation
// Authorisation"; this migration had not been merged anywhere, so it was amended in place):
//   - `scheduled`: a version published with a future start date waits in this state, and the version in force stays
//     in force until then. Which version applies is worked out from the dates when it is read, so no job has to run;
//   - `revision`: counts every change to a version or its words, so two people editing at once cannot overwrite
//     each other without noticing;
//   - `sourceHash` on a translation: the English text it was written from. When the English changes, the other
//     languages no longer match and are not served until they are redone and approved.
// "Expired" is not stored: it follows from expiresAt at read time.
const STATUSES = ['draft', 'pending_review', 'changes_requested', 'approved', 'scheduled', 'published', 'suspended', 'withdrawn', 'archived'];
const list = values => values.map(v => `'${v}'`).join(',');

exports.up = async function up(knex) {
  await knex.schema.createTable('AssistantArticle', (t) => {
    t.text('id').primary();
    t.text('articleKey').notNullable().unique();   // stable, human-readable: 'checkin-qr-not-scanning'
    t.text('categoryKey').notNullable();           // KB-01 … KB-20 (src/assistant/knowledge/knowledge-rules.mjs)
    t.text('createdBy').notNullable();
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['categoryKey']);
  });
  await knex.raw(`ALTER TABLE "AssistantArticle" ADD CONSTRAINT assistant_article_ck CHECK (
    "articleKey" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("articleKey") BETWEEN 3 AND 80 AND "categoryKey" ~ '^KB-[0-9]{2}$')`);

  await knex.schema.createTable('AssistantArticleVersion', (t) => {
    t.text('id').primary();
    t.text('articleId').notNullable().references('id').inTable('AssistantArticle').onDelete('RESTRICT');
    t.integer('version').notNullable();
    t.text('status').notNullable().defaultTo('draft');
    t.text('audience').notNullable();                              // public | signed_in | roles
    t.jsonb('authorisedRoles').notNullable().defaultTo('[]');      // session roles, when audience = roles
    t.text('productKey').notNullable();                            // the product area it talks about (product truth)
    t.jsonb('requiredFlags').notNullable().defaultTo('[]');        // runtime controls that must be on, by name
    t.text('sourceRef').notNullable();                             // where the answer comes from (file, document, decision)
    t.text('sourceVersion');
    t.timestamp('sourceVerifiedAt', { useTz: true });
    t.text('authorId').notNullable();
    t.text('reviewerId');
    t.timestamp('reviewedAt', { useTz: true });
    t.text('reviewNote');
    t.text('publishedBy');
    t.timestamp('publishedAt', { useTz: true });
    t.timestamp('effectiveAt', { useTz: true });                   // served from (null = from publication)
    t.timestamp('expiresAt', { useTz: true });                     // served until (null = no end)
    t.text('withdrawnBy');
    t.timestamp('withdrawnAt', { useTz: true });
    t.text('withdrawalReason');
    t.text('supersededByVersionId');
    t.integer('revision').notNullable().defaultTo(1);              // optimistic lock: every change adds one
    t.text('sensitivity').notNullable().defaultTo('public');       // public | commercial | partner_confidential | internal
    t.text('capability').notNullable().defaultTo('explain');       // what the answer does: explain | recommend | direct
    t.text('approvalPolicy').notNullable().defaultTo('standard');  // standard | enhanced (sensitive content)
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.unique(['articleId', 'version']);
    t.index(['status']);
  });
  await knex.raw(`ALTER TABLE "AssistantArticleVersion" ADD CONSTRAINT assistant_article_version_ck CHECK (
    version >= 1 AND status IN (${list(STATUSES)}) AND audience IN ('public','signed_in','roles')
    AND jsonb_typeof("authorisedRoles") = 'array' AND jsonb_typeof("requiredFlags") = 'array'
    AND (audience <> 'roles' OR jsonb_array_length("authorisedRoles") > 0)
    AND "productKey" ~ '^[a-z][a-z0-9_]{1,60}$' AND char_length("sourceRef") BETWEEN 3 AND 500
    -- Maker-checker: the reviewer is never the author.
    AND ("reviewerId" IS NULL OR "reviewerId" <> "authorId")
    AND (status NOT IN ('approved','scheduled','published','suspended') OR ("reviewerId" IS NOT NULL AND "reviewedAt" IS NOT NULL))
    AND (status NOT IN ('scheduled','published','suspended') OR ("publishedBy" IS NOT NULL AND "publishedAt" IS NOT NULL))
    AND (status <> 'scheduled' OR "effectiveAt" IS NOT NULL)
    AND revision >= 1 AND sensitivity IN ('public','commercial','partner_confidential','internal')
    AND capability IN ('explain','recommend','direct') AND "approvalPolicy" IN ('standard','enhanced')
    -- Sensitive content: an independent publisher, and a verified source before it can be approved.
    AND ("approvalPolicy" <> 'enhanced' OR "publishedBy" IS NULL OR ("publishedBy" <> "authorId" AND "publishedBy" <> "reviewerId"))
    AND ("approvalPolicy" <> 'enhanced' OR status NOT IN ('approved','scheduled','published','suspended') OR "sourceVerifiedAt" IS NOT NULL)
    AND (status <> 'withdrawn' OR ("withdrawnBy" IS NOT NULL AND "withdrawnAt" IS NOT NULL AND char_length(btrim(coalesce("withdrawalReason", ''))) >= 3))
    AND ("expiresAt" IS NULL OR "effectiveAt" IS NULL OR "expiresAt" > "effectiveAt"))`);
  // One version served, one in preparation: an approved text is never silently overwritten, it is superseded.
  await knex.raw(`CREATE UNIQUE INDEX assistant_article_version_one_served ON "AssistantArticleVersion" ("articleId") WHERE status IN ('published','suspended')`);
  await knex.raw(`CREATE UNIQUE INDEX assistant_article_version_one_open ON "AssistantArticleVersion" ("articleId") WHERE status IN ('draft','pending_review','changes_requested','approved','scheduled')`);

  await knex.schema.createTable('AssistantArticleTranslation', (t) => {
    t.text('id').primary();
    t.text('versionId').notNullable().references('id').inTable('AssistantArticleVersion').onDelete('RESTRICT');
    t.text('locale').notNullable();                                // en | sw
    t.text('title').notNullable();
    t.text('question').notNullable();
    t.text('answer').notNullable();
    t.jsonb('alternativeQuestions').notNullable().defaultTo('[]');
    t.jsonb('keywords').notNullable().defaultTo('[]');
    t.text('sourceHash').notNullable();                            // the English text these words were written from
    t.text('reviewStatus').notNullable().defaultTo('draft');       // draft | pending_native_review | approved
    t.text('translatedBy').notNullable();
    t.text('reviewedBy');
    t.timestamp('reviewedAt', { useTz: true });
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.unique(['versionId', 'locale']);
  });
  await knex.raw(`ALTER TABLE "AssistantArticleTranslation" ADD CONSTRAINT assistant_article_translation_ck CHECK (
    locale IN ('en','sw') AND "reviewStatus" IN ('draft','pending_native_review','approved')
    AND char_length(btrim(title)) BETWEEN 3 AND 200 AND char_length(btrim(question)) BETWEEN 3 AND 400 AND char_length(btrim(answer)) BETWEEN 3 AND 2000
    AND jsonb_typeof("alternativeQuestions") = 'array' AND jsonb_typeof(keywords) = 'array' AND "sourceHash" ~ '^[0-9a-f]{64}$'
    -- A translation is approved by someone other than the person who wrote it.
    AND ("reviewedBy" IS NULL OR "reviewedBy" <> "translatedBy")
    AND (("reviewStatus" = 'approved') = ("reviewedBy" IS NOT NULL AND "reviewedAt" IS NOT NULL)))`);

  await knex.schema.createTable('AssistantArticleEvent', (t) => {
    t.text('id').primary();
    t.specificType('seq', 'bigserial').notNullable();           // the order things happened in, even within one instant
    t.text('articleId').notNullable().references('id').inTable('AssistantArticle').onDelete('RESTRICT');
    t.text('versionId').references('id').inTable('AssistantArticleVersion').onDelete('RESTRICT');
    t.timestamp('at', { useTz: true, precision: 3 }).notNullable().defaultTo(knex.fn.now());
    t.text('actorId').notNullable();
    t.text('action').notNullable();                                // created | version_created | submit | approve | publish | …
    t.text('fromStatus');
    t.text('toStatus');
    t.text('locale');                                              // for translation events
    t.text('reason');
    t.index(['articleId', 'seq']);
    t.index(['versionId', 'seq']);
  });
  await knex.raw(`ALTER TABLE "AssistantArticleEvent" ADD CONSTRAINT assistant_article_event_ck CHECK (
    action ~ '^[a-z_]{3,40}$' AND (reason IS NULL OR char_length(reason) <= 1000))`);
};

exports.down = async function down(knex) {
  // Never drop knowledge that exists: an approval and publication history is a record.
  for (const table of ['AssistantArticleEvent', 'AssistantArticleTranslation', 'AssistantArticleVersion', 'AssistantArticle']) {
    if (await knex.schema.hasTable(table)) {
      const { rows: [{ c }] } = await knex.raw(`SELECT count(*)::int AS c FROM "${table}"`);
      if (c > 0) throw new Error(`${table} has rows: refusing to roll back`);
    }
  }
  for (const table of ['AssistantArticleEvent', 'AssistantArticleTranslation', 'AssistantArticleVersion', 'AssistantArticle']) {
    await knex.schema.dropTableIfExists(table);
  }
};
