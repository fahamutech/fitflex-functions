// A gym that sells only its own passes (docs/custom-gym-passes-api.md, "Rate card").
//
// Gym.ownPassesOnly (boolean, default false): true = the gym's daily / weekly / monthly plans are not for sale, only the
// passes it designed itself (GymPassPlan). Its day price stays on the gym: FitFlex Pass visits are valued with it.
// Every gym stored before this keeps false, so nothing it sells changes. Additive and idempotent.

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  if (!(await knex.schema.hasColumn('Gym', 'ownPassesOnly'))) {
    await knex.schema.alterTable('Gym', (t) => t.boolean('ownPassesOnly').notNullable().defaultTo(false));
  }
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  if (await knex.schema.hasColumn('Gym', 'ownPassesOnly')) {
    await knex.schema.alterTable('Gym', (t) => t.dropColumn('ownPassesOnly'));
  }
};
