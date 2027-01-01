// A gym owner's own book of money in and out (GYM_CASH_BOOK, off by default; docs/gym-cash-book.md).
//   GymCashEntry        one row per amount the owner wrote down: income taken outside FitFlex, or an expense. `pass` is the
//                       pass that was sold, as it was on the rate card that day. Removing an entry keeps the row.
//   GymCashEntryChange  what an entry was before and after each change. Kept apart from AuditLog, which FitFlex staff read.
//   GymCashNoneDay      a day the owner says there was no income to write down.
// Adds three tables; no existing row or table changes. down: refuses while a gym has entries, otherwise removes them.

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.createTable('GymCashEntry', (t) => {
    t.text('id').primary();
    t.text('gymId').notNullable().references('id').inTable('Gym').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('direction').notNullable();
    t.text('category').notNullable();
    t.integer('amountTzs').notNullable();
    t.date('onDate').notNullable(); // EAT calendar day
    t.text('method').notNullable();
    t.text('note');
    t.jsonb('pass');
    t.text('clientRef').notNullable();
    t.text('createdBy').notNullable();
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('deletedAt', { useTz: true });
    t.unique(['gymId', 'clientRef'], { indexName: 'gym_cash_entry_client_ref' });
    t.index(['gymId', 'onDate'], 'gym_cash_entry_gym_day_idx');
  });
  await knex.raw(`ALTER TABLE "GymCashEntry"
    ADD CONSTRAINT gym_cash_entry_direction_chk CHECK ("direction" IN ('in', 'out')),
    ADD CONSTRAINT gym_cash_entry_amount_chk CHECK ("amountTzs" > 0),
    ADD CONSTRAINT gym_cash_entry_pass_chk CHECK (("category" = 'pass') = ("pass" IS NOT NULL))`);
  await knex.schema.createTable('GymCashEntryChange', (t) => {
    t.text('id').primary();
    t.text('entryId').notNullable().references('id').inTable('GymCashEntry').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('action').notNullable();
    t.text('by').notNullable();
    t.timestamp('at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.jsonb('before');
    t.jsonb('after');
    t.index(['entryId', 'at'], 'gym_cash_entry_change_entry_idx');
  });
  await knex.schema.createTable('GymCashNoneDay', (t) => {
    t.text('gymId').notNullable().references('id').inTable('Gym').onUpdate('CASCADE').onDelete('CASCADE');
    t.date('onDate').notNullable();
    t.text('by').notNullable();
    t.timestamp('at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.primary(['gymId', 'onDate']);
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  if (await knex.schema.hasTable('GymCashEntry')) {
    const [{ n }] = await knex('GymCashEntry').count({ n: '*' });
    if (Number(n) > 0) throw new Error(`gym-cash-book: ${n} entries written by gym owners would be lost; not rolled back`);
  }
  await knex.schema.dropTableIfExists('GymCashNoneDay');
  await knex.schema.dropTableIfExists('GymCashEntryChange');
  await knex.schema.dropTableIfExists('GymCashEntry');
};
