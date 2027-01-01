// FitFlex Pass opens every gym level (PASS_ALL_GYMS; docs/pass-all-gyms.md).
//
// Checkin.passVisit (jsonb, nullable): { level, budget, maxVisits }. The gym level the visit counted as and the limits
// it was accepted under, frozen when the check-in is made. Written only for a FitFlex Pass visit while PASS_ALL_GYMS is
// on and the pass's Settings row has `allGyms`; every other check-in, past ones included, keeps NULL.
// Additive and idempotent. Down refuses while any row carries it: gyms are settled on it.

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  if (!(await knex.schema.hasColumn('Checkin', 'passVisit'))) {
    await knex.schema.alterTable('Checkin', (t) => t.jsonb('passVisit'));
  }
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  if (!(await knex.schema.hasColumn('Checkin', 'passVisit'))) return;
  const { rows } = await knex.raw('SELECT count(*)::int AS n FROM "Checkin" WHERE "passVisit" IS NOT NULL');
  if (rows[0].n > 0) throw new Error(`Cannot roll back: ${rows[0].n} check-in(s) carry passVisit, which settlement reads.`);
  await knex.schema.alterTable('Checkin', (t) => t.dropColumn('passVisit'));
};
