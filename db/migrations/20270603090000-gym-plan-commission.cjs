// FitFlex's commission on a gym's own plans and passes sold in the app (GYM_PLAN_SALES, off by default; docs/gym-plan-sales.md).
//   GymPlanCommission  one row per rate and the moment it starts. gymId empty: every gym. gymId set: the rate agreed with
//                      that gym, which wins over the general one.
// A sale takes the rate in force when it was paid, so a later change never touches a sale already made. The database keeps
// that true: a rate cannot start in the past, and a saved rate cannot be edited (a new row replaces it).
// Starts with 17% for every gym (owner's decision, 30 December 2026). "Gym"."commissionRate" is not read: most gyms carry the
// 12 it was filled with by default, which nobody agreed.
// Adds one table; no existing row or table changes. down: refuses once another rate was added.

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.createTable('GymPlanCommission', (t) => {
    t.text('id').primary();
    t.text('gymId').references('id').inTable('Gym').onUpdate('CASCADE').onDelete('CASCADE');
    t.decimal('pct', 5, 2).notNullable();
    t.timestamp('effectiveFrom', { useTz: true }).notNullable();
    t.text('setBy').notNullable();
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
  await knex.raw('ALTER TABLE "GymPlanCommission" ADD CONSTRAINT gym_plan_commission_pct_chk CHECK ("pct" >= 0 AND "pct" <= 100)');
  await knex.raw(`CREATE UNIQUE INDEX gym_plan_commission_start_unique ON "GymPlanCommission" (COALESCE("gymId", ''), "effectiveFrom")`);
  await knex('GymPlanCommission').insert({ id: 'gpc_all_gyms', gymId: null, pct: 17, effectiveFrom: '2020-01-01T00:00:00+03:00', setBy: 'migration' });
  await knex.raw(`CREATE FUNCTION gym_plan_commission_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'UPDATE' AND (NEW."pct", NEW."effectiveFrom") IS DISTINCT FROM (OLD."pct", OLD."effectiveFrom") THEN
        RAISE EXCEPTION 'gym_plan_commission_is_fixed' USING ERRCODE = 'check_violation';
      END IF;
      IF TG_OP = 'INSERT' AND NEW."effectiveFrom" < now() THEN
        RAISE EXCEPTION 'gym_plan_commission_starts_in_the_past' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await knex.raw('CREATE TRIGGER gym_plan_commission_guard BEFORE INSERT OR UPDATE ON "GymPlanCommission" FOR EACH ROW EXECUTE FUNCTION gym_plan_commission_guard()');
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  const [{ n }] = await knex('GymPlanCommission').whereNot({ id: 'gpc_all_gyms' }).count({ n: '*' });
  if (Number(n) > 0) throw new Error(`gym-plan-commission: ${n} rates were added; not rolled back`);
  await knex.schema.dropTable('GymPlanCommission');
  await knex.raw('DROP FUNCTION IF EXISTS gym_plan_commission_guard()');
};
