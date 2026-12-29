// Partner KYC documents: the files, kept in this database.
//
// ADDITIVE: one new table. The shared file storage refused the first private file sent to it on the live system (a gym
// claim's paper, 2026-12-29), and a file there can never be deleted. Here a document's file is saved with its record or not
// at all, and goes when the record goes. "PartnerDocument"."storageProvider" says 'database'; its storageKey is the
// document's own id. Documents saved earlier keep 'zebra' and are still read from there.
//
// down: refuses while a document still has its file here, because dropping the table would lose partners' papers.
exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.createTable('PartnerDocumentFile', (t) => {
    t.text('documentId').primary().references('id').inTable('PartnerDocument').onDelete('CASCADE');
    t.binary('data').notNullable();
  });
};

exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  if (!(await knex.schema.hasTable('PartnerDocumentFile'))) return;
  if (await knex('PartnerDocumentFile').first('documentId')) throw new Error('PartnerDocumentFile still holds partners\' documents');
  await knex.schema.dropTable('PartnerDocumentFile');
};
