// Slice R8-A (UGC_REPORTS.md): a product review can be hidden by a moderator, as gym and trainer reviews can.
//
//   ProductReview gains
//     status       'published' (default; every existing row) | 'hidden'
//     moderatedBy  the admin who last hid or restored it
//     moderatedAt  when
//
// Additive: no existing value changes, and every read that lists or counts reviews keeps what it had until a
// moderator hides one. Down drops the three columns (a hidden review would count again).
const COLUMNS = ['status', 'moderatedBy', 'moderatedAt'];

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  if (!(await knex.schema.hasTable('ProductReview'))) return;
  const has = name => knex.schema.hasColumn('ProductReview', name);
  if (!(await has('status'))) await knex.schema.alterTable('ProductReview', t => t.text('status').notNullable().defaultTo('published'));
  if (!(await has('moderatedBy'))) await knex.schema.alterTable('ProductReview', t => t.text('moderatedBy'));
  if (!(await has('moderatedAt'))) await knex.schema.alterTable('ProductReview', t => t.timestamp('moderatedAt', { precision: 3 }));
  await knex.raw(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'product_review_status_ck') THEN
      ALTER TABLE "ProductReview" ADD CONSTRAINT product_review_status_ck CHECK (status IN ('published', 'hidden'));
    END IF;
  END $$`);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  if (!(await knex.schema.hasTable('ProductReview'))) return;
  await knex.raw('ALTER TABLE "ProductReview" DROP CONSTRAINT IF EXISTS product_review_status_ck');
  for (const name of COLUMNS) {
    if (await knex.schema.hasColumn('ProductReview', name)) await knex.schema.alterTable('ProductReview', t => t.dropColumn(name));
  }
};
