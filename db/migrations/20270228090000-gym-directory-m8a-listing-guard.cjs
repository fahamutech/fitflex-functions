// Gym directory · M8a — the database itself refuses commerce at a directory listing
// (docs/gym-directory/17-m8-database-enforcement-plan.md; owner decision 6, 2026-12-13).
//
// The application already refuses these through the commerce gate in every mode. This is the second lock: it also
// stops a path, script or future feature that forgets to ask. ADDITIVE: functions and triggers only, no data changes.
//
// gym_must_be_commercial(column, scope) — BEFORE INSERT, and BEFORE UPDATE when the gym on the row really changes:
//   scope 'sale'     new sales, visits and payments: refused at a directory listing (commercialStatus 'none') and at
//                    a record merged into another gym
//   scope 'history'  settlement, invoices and payouts: refused at a directory listing only. A merged record may have
//                    been a partner once, and what it is owed must still be settled.
// Raises 'gym_not_partner' (P0001). No exception and no bypass setting: a listing has no history to correct.
//
// Not decided here: suspended, closed or onboarding gyms (M8b, a later release) and the ownerless rule (flag-based).
// A gym id with no gym behind it passes, as before: that is for the foreign keys and the application.
//
// gym_never_back_to_listing — a gym that is or was commercial can never become a listing again, by any writer. With
// it, no row can be written for a partner that turns into a listing a moment later.
//
// down: drops the triggers and both functions; nothing else. Turn GYM_DIRECTORY off first if listings exist.

const GUARDED = [
  // [table, gym column, scope, extra condition]
  ['Checkin', 'gymId', 'sale'],
  ['Subscription', 'homeGymId', 'sale'],
  ['GymPassPlan', 'gymId', 'sale'],
  ['GymPassPurchase', 'gymId', 'sale'],
  ['TrainerBooking', 'gymId', 'sale'],
  ['PaymentRequest', 'gymId', 'sale'],
  ['ShopOrder', 'pickupGymId', 'sale'],
  ['B2BBenefitConsumption', 'providerId', 'sale', `NEW."providerType" = 'gym'`],
  ['SettlementVisit', 'gymId', 'history'],
  ['GymSettlement', 'gymId', 'history'],
  ['GymSettlementLine', 'gymId', 'history'],
  ['GymRateCard', 'gymId', 'history'],
  ['GymPayout', 'gymId', 'history'],
  ['Invoice', 'gymId', 'history'],
];
const triggerName = table => `zz_${table.toLowerCase()}_gym_must_be_commercial`;

const GUARD_FUNCTION = `
CREATE OR REPLACE FUNCTION gym_must_be_commercial() RETURNS trigger AS $$
DECLARE
  gym_id text := to_jsonb(NEW) ->> TG_ARGV[0];
  gym record;
BEGIN
  IF gym_id IS NULL THEN RETURN NEW; END IF;
  -- Writers that save the whole row name the column without changing it: an existing row is never re-judged.
  IF TG_OP = 'UPDATE' AND gym_id IS NOT DISTINCT FROM (to_jsonb(OLD) ->> TG_ARGV[0]) THEN RETURN NEW; END IF;
  SELECT "commercialStatus", "mergedIntoGymId" INTO gym FROM "Gym" WHERE id = gym_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF gym."commercialStatus" = 'none' OR (TG_ARGV[1] = 'sale' AND gym."mergedIntoGymId" IS NOT NULL) THEN
    RAISE EXCEPTION 'gym_not_partner' USING ERRCODE = 'P0001',
      DETAIL = format('%s cannot name gym %s: it is a directory listing or a merged record', TG_TABLE_NAME, gym_id);
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql`;

const FINAL_FUNCTION = `
CREATE OR REPLACE FUNCTION gym_never_back_to_listing() RETURNS trigger AS $$
BEGIN
  IF OLD."commercialStatus" <> 'none' AND NEW."commercialStatus" = 'none' THEN
    RAISE EXCEPTION 'A partner gym cannot be turned back into a directory listing' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql`;

exports.up = async function up(knex) {
  // Creating a trigger locks its table briefly: fail and retry rather than queue live writes behind it.
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.raw(GUARD_FUNCTION);
  await knex.raw(FINAL_FUNCTION);
  // zz_: runs after gym_state_sync, so it judges the state the row will really have.
  await knex.raw('CREATE TRIGGER zz_gym_never_back_to_listing BEFORE UPDATE ON "Gym" FOR EACH ROW EXECUTE FUNCTION gym_never_back_to_listing()');
  for (const [table, column, scope, when] of GUARDED) {
    await knex.raw(`CREATE TRIGGER ${triggerName(table)} BEFORE INSERT OR UPDATE OF "${column}" ON "${table}"
      FOR EACH ROW WHEN (NEW."${column}" IS NOT NULL${when ? ` AND ${when}` : ''})
      EXECUTE FUNCTION gym_must_be_commercial('${column}', '${scope}')`);
  }
};

exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  for (const [table] of GUARDED) await knex.raw(`DROP TRIGGER IF EXISTS ${triggerName(table)} ON "${table}"`);
  await knex.raw('DROP TRIGGER IF EXISTS zz_gym_never_back_to_listing ON "Gym"');
  await knex.raw('DROP FUNCTION IF EXISTS gym_must_be_commercial()');
  await knex.raw('DROP FUNCTION IF EXISTS gym_never_back_to_listing()');
};
