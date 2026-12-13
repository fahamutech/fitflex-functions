// Gym directory Phase 1B · M2 — directory details on "Gym" (docs/gym-directory/10-phase-1b-backend-foundation.md).
// ADDITIVE. All new columns are private: no public serializer shows them (src/services/gym-service.mjs
// PUBLIC_GYM_FIELDS is an allow-list), and no public directory endpoint exists in Phase 1.
//
// New columns: publicPhone, publicEmail, publicWebsite, districtId (GeoArea, level district), neighbourhood (text),
// description, slug (unique when set), infoSource, infoVerifiedAt, createdBy, mergedIntoGymId (another Gym).
//
// Terms: tier, commissionRate and the four price columns may now be empty — but ONLY on a gym that has never been
// commercial (a directory record). Such a record gets no placeholder tier, price or commission, so it can never be
// counted into a pass tier by a default. A gym that is or was commercial must still carry all of them (CHECK).
// The column defaults (commission 12, prices 0) move from the columns into the trigger gym_terms_defaults, which
// applies them only to a commercial row written without them — so older writers behave as before and a directory
// record written straight into the table still gets no commission or prices.
//
// down: restores the defaults and NOT NULL on the terms. A directory record without terms gets the old defaults
// (status untouched: it stays 'listed', which older code never sells or admits at), so a rollback never makes it eligible.

exports.up = async function up(knex) {
  await knex.schema.alterTable('Gym', (t) => {
    t.text('publicPhone');
    t.text('publicEmail');
    t.text('publicWebsite');
    t.text('districtId').references('id').inTable('GeoArea').onDelete('SET NULL');
    t.text('neighbourhood');
    t.text('description');
    t.text('slug');
    t.text('infoSource');
    t.timestamp('infoVerifiedAt', { useTz: true });
    t.text('createdBy');
    t.text('mergedIntoGymId').references('id').inTable('Gym').onDelete('SET NULL');
  });
  await knex.raw('CREATE UNIQUE INDEX gym_slug_unique ON "Gym" (slug) WHERE slug IS NOT NULL');
  await knex.raw(`ALTER TABLE "Gym" ADD CONSTRAINT gym_slug_format_ck CHECK (slug IS NULL OR slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')`);
  await knex.raw(`ALTER TABLE "Gym" ADD CONSTRAINT gym_merge_ck CHECK (
    "mergedIntoGymId" IS NULL OR ("mergedIntoGymId" <> id AND "commercialStatus" IN ('none', 'suspended')))`);
  for (const c of ['tier', 'commissionRate', 'perVisitRate', 'ratePerDay', 'ratePerWeek', 'ratePerMonth']) {
    await knex.raw(`ALTER TABLE "Gym" ALTER COLUMN "${c}" DROP NOT NULL`);
  }
  await knex.raw(`CREATE OR REPLACE FUNCTION gym_terms_defaults() RETURNS trigger AS $$
    BEGIN
      IF NEW."commercialStatus" <> 'none' THEN
        NEW."commissionRate" := COALESCE(NEW."commissionRate", 12);
        NEW."perVisitRate" := COALESCE(NEW."perVisitRate", 0);
        NEW."ratePerDay" := COALESCE(NEW."ratePerDay", 0);
        NEW."ratePerWeek" := COALESCE(NEW."ratePerWeek", 0);
        NEW."ratePerMonth" := COALESCE(NEW."ratePerMonth", 0);
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  for (const c of ['commissionRate', 'perVisitRate', 'ratePerDay', 'ratePerWeek', 'ratePerMonth']) {
    await knex.raw(`ALTER TABLE "Gym" ALTER COLUMN "${c}" DROP DEFAULT`);
  }
  // A directory record brought back through a rollback (which had to give it the old defaults) loses them again.
  await knex.raw(`UPDATE "Gym" SET tier = NULL, "commissionRate" = NULL, "perVisitRate" = NULL, "ratePerDay" = NULL, "ratePerWeek" = NULL,
    "ratePerMonth" = NULL WHERE "commercialStatus" = 'none'`);
  // Runs after gym_state_sync (triggers fire in name order), so the commercial state is already decided.
  await knex.raw('CREATE TRIGGER gym_terms_defaults BEFORE INSERT ON "Gym" FOR EACH ROW EXECUTE FUNCTION gym_terms_defaults()');
  await knex.raw(`ALTER TABLE "Gym" ADD CONSTRAINT gym_commercial_terms_ck CHECK (
    "commercialStatus" = 'none' OR (tier IS NOT NULL AND "commissionRate" IS NOT NULL AND "perVisitRate" IS NOT NULL
      AND "ratePerDay" IS NOT NULL AND "ratePerWeek" IS NOT NULL AND "ratePerMonth" IS NOT NULL))`);
};

exports.down = async function down(knex) {
  await knex.raw('ALTER TABLE "Gym" DROP CONSTRAINT IF EXISTS gym_commercial_terms_ck');
  await knex.raw('DROP TRIGGER IF EXISTS gym_terms_defaults ON "Gym"');
  await knex.raw('DROP FUNCTION IF EXISTS gym_terms_defaults()');
  // Terms only: the status of a directory record is not touched here or by M1's down: it stays 'listed'.
  await knex.raw(`UPDATE "Gym" SET tier = COALESCE(tier, 'standard'), "commissionRate" = COALESCE("commissionRate", 12),
    "perVisitRate" = COALESCE("perVisitRate", 0), "ratePerDay" = COALESCE("ratePerDay", 0), "ratePerWeek" = COALESCE("ratePerWeek", 0),
    "ratePerMonth" = COALESCE("ratePerMonth", 0)
    WHERE tier IS NULL OR "commissionRate" IS NULL OR "perVisitRate" IS NULL OR "ratePerDay" IS NULL OR "ratePerWeek" IS NULL OR "ratePerMonth" IS NULL`);
  for (const c of ['tier', 'commissionRate', 'perVisitRate', 'ratePerDay', 'ratePerWeek', 'ratePerMonth']) {
    await knex.raw(`ALTER TABLE "Gym" ALTER COLUMN "${c}" SET NOT NULL`);
  }
  await knex.raw('ALTER TABLE "Gym" ALTER COLUMN "commissionRate" SET DEFAULT 12');
  for (const c of ['perVisitRate', 'ratePerDay', 'ratePerWeek', 'ratePerMonth']) await knex.raw(`ALTER TABLE "Gym" ALTER COLUMN "${c}" SET DEFAULT 0`);
  await knex.raw('ALTER TABLE "Gym" DROP CONSTRAINT IF EXISTS gym_merge_ck');
  await knex.raw('ALTER TABLE "Gym" DROP CONSTRAINT IF EXISTS gym_slug_format_ck');
  await knex.raw('DROP INDEX IF EXISTS gym_slug_unique');
  await knex.schema.alterTable('Gym', (t) => {
    t.dropForeign('districtId');
    t.dropForeign('mergedIntoGymId');
  });
  await knex.schema.alterTable('Gym', (t) => {
    t.dropColumns('publicPhone', 'publicEmail', 'publicWebsite', 'districtId', 'neighbourhood', 'description', 'slug', 'infoSource',
      'infoVerifiedAt', 'createdBy', 'mergedIntoGymId');
  });
};
