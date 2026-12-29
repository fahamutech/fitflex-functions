// Gym directory Phase 4 — the papers of an owner's claim, kept in this database (docs/gym-claims.md).
//
// ADDITIVE: one new table. The shared file storage stopped being the place for them: it refused the first paper sent on the
// live system (2026-12-29), and a file there can never be deleted. Here a paper is saved with its record or not at all, and
// goes when the record goes. "GymClaimEvidence"."storageProvider" says 'database'; its storageKey is the record's own id.
//
// down: drops the table (the papers are lost; claims and decisions stay).
exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.createTable('GymClaimEvidenceFile', (t) => {
    t.text('evidenceId').primary().references('id').inTable('GymClaimEvidence').onDelete('CASCADE');
    t.binary('data').notNullable();
  });
};

exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.dropTableIfExists('GymClaimEvidenceFile');
};
