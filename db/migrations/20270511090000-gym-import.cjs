// Gym directory Phase 8 · many listings from one file (GYM_IMPORT, off by default; docs/gym-import.md).
//   GymImport     one uploaded file: checked, added, or undone
//   GymImportRow  one line of it: what the check said, and the draft it became
// Adds two tables; no existing row or table changes. down: removes them (the gyms stay).
const ts = (t, name) => t.timestamp(name, { useTz: true });

exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.createTable('GymImport', (t) => {
    t.text('id').primary();
    t.text('fileName').notNullable();
    t.text('sha256').notNullable();
    t.text('infoSource').notNullable();
    t.text('status').notNullable().defaultTo('checked');
    t.text('createdBy').notNullable();
    ts(t, 'createdAt').notNullable().defaultTo(knex.fn.now());
    ts(t, 'busyUntil'); // someone is adding rows right now
    ts(t, 'finishedAt');
    t.text('undoneBy');
    ts(t, 'undoneAt');
    t.text('undoReason');
    t.index(['createdAt'], 'gym_import_created_idx');
  });
  await knex.raw(`ALTER TABLE "GymImport" ADD CONSTRAINT gym_import_status_ck CHECK (status IN ('checked', 'adding', 'added', 'undone'))`);
  // The same file is added once, unless it was undone.
  await knex.raw(`CREATE UNIQUE INDEX gym_import_same_file ON "GymImport" (sha256) WHERE status IN ('adding', 'added')`);
  await knex.schema.createTable('GymImportRow', (t) => {
    t.text('importId').notNullable().references('id').inTable('GymImport').onDelete('CASCADE');
    t.integer('rowNo').notNullable(); // as the spreadsheet shows it; the header is row 1
    t.text('name');
    t.jsonb('fields').notNullable().defaultTo('{}');
    t.text('outcome').notNullable();
    t.jsonb('detail');
    t.text('gymId').references('id').inTable('Gym').onUpdate('CASCADE').onDelete('SET NULL');
    ts(t, 'gymVersion'); // the draft's updatedAt when it was made: if it still says that, nobody has touched it
    t.primary(['importId', 'rowNo']);
    t.index(['gymId'], 'gym_import_row_gym_idx');
  });
  await knex.raw(`ALTER TABLE "GymImportRow" ADD CONSTRAINT gym_import_row_outcome_ck CHECK (outcome IN ('ready', 'duplicate', 'error', 'added', 'undone', 'kept'))`);
};

exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.dropTableIfExists('GymImportRow');
  await knex.schema.dropTableIfExists('GymImport');
};
