// Steps the phone counted during a run recorded in the app.
//
// Kept apart from Activity.steps on purpose: that column is what daily totals,
// goals, challenges and trainer views add up, and the phone's daily count
// already holds the same steps. Nothing adds runSteps up.

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  if (!(await knex.schema.hasColumn('Activity', 'runSteps'))) {
    await knex.schema.alterTable('Activity', (t) => t.integer('runSteps'));
  }
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  if (await knex.schema.hasColumn('Activity', 'runSteps')) {
    await knex.schema.alterTable('Activity', (t) => t.dropColumn('runSteps'));
  }
};
