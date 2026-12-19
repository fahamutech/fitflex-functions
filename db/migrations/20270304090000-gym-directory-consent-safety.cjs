// Gym directory · consent and merge safety (owner approval 2026-12-15, Scope B; docs/gym-directory/29-consent-and-merge-safety.md).
//
// ADDITIVE.
//   "Gym"."mergedAt": when a record was merged into the gym it points to (filled from the audit log for earlier merges).
//   GymPublicationPermission."correctsId": an answer that corrects an earlier one points to it. Nothing is ever changed in place.
//   GymListingPhoto: withdrawnAt / withdrawnBy / withdrawalReason / withdrawalSaidBy / withdrawalMethod. A withdrawn photo
//          is kept (with its history) but never served.
//
// The owner's answer for a gym now takes in every record merged into it (gym_effective_permission):
//   no answer anywhere → none; every record's newest answer "granted" → granted; every one a no → that no;
//   a mix → "conflict", unless the kept gym's own newest answer is the newest of all and was recorded after the last merge
//   into it (a new answer that settles it). Only "granted" lets a listing be published, whichever code asks.
// A new "declined" or "withdrawn" on any record, a merge, and undoing a merge that leave the kept listing without "granted",
// unpublish it in the same transaction.
// Consent records cannot be changed or deleted directly. They still go with their gym if the gym itself is deleted, and a
// future counsel-approved erasure can run with SET LOCAL fitflex.consent_erasure = 'approved' (no retention rule is fixed here).
//
// down: puts back the Phase 2 rule and removes what this adds.
const ts = (t, name) => t.timestamp(name, { useTz: true });

const EFFECTIVE = `CREATE OR REPLACE FUNCTION gym_effective_permission(gid text) RETURNS text AS $$
DECLARE yes int; nos int; newest bigint; newest_no text; own_seq bigint; own_decision text; own_at timestamptz; last_merge timestamptz;
BEGIN
  WITH grp AS (SELECT gid AS id UNION SELECT id FROM "Gym" WHERE "mergedIntoGymId" = gid),
  latest AS (SELECT DISTINCT ON (p."gymId") p.decision, p.seq FROM "GymPublicationPermission" p JOIN grp ON grp.id = p."gymId" ORDER BY p."gymId", p.seq DESC)
  SELECT count(*) FILTER (WHERE decision = 'granted'), count(*) FILTER (WHERE decision <> 'granted'), max(seq) INTO yes, nos, newest FROM latest;
  IF newest IS NULL THEN RETURN NULL; END IF;
  IF nos = 0 THEN RETURN 'granted'; END IF;
  IF yes = 0 THEN
    WITH grp AS (SELECT gid AS id UNION SELECT id FROM "Gym" WHERE "mergedIntoGymId" = gid)
    SELECT p.decision INTO newest_no FROM "GymPublicationPermission" p JOIN grp ON grp.id = p."gymId" ORDER BY p.seq DESC LIMIT 1;
    RETURN newest_no;
  END IF;
  SELECT decision, seq, "recordedAt" INTO own_decision, own_seq, own_at FROM "GymPublicationPermission" WHERE "gymId" = gid ORDER BY seq DESC LIMIT 1;
  SELECT max("mergedAt") INTO last_merge FROM "Gym" WHERE "mergedIntoGymId" = gid;
  IF own_seq = newest AND last_merge IS NOT NULL AND own_at > last_merge THEN RETURN own_decision; END IF;
  RETURN 'conflict';
END $$ LANGUAGE plpgsql VOLATILE`;

// Replaces the Phase 2 version: the answer is the effective one, so a merged duplicate's "no" counts.
const PERMISSION_FUNCTION = `CREATE OR REPLACE FUNCTION gym_publication_permission() RETURNS trigger AS $$
DECLARE said text;
BEGIN
  IF NEW."commercialStatus" = 'none' AND NEW."listingVisibility" = 'published' THEN
    said := gym_effective_permission(NEW.id);
    IF said IN ('declined', 'withdrawn', 'conflict') OR (NEW."publicationBasis" = 'owner_consent' AND said IS DISTINCT FROM 'granted') THEN
      RAISE EXCEPTION 'This listing has no owner permission to be published' USING ERRCODE = '23514', CONSTRAINT = 'gym_publication_permission';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql`;

const PHASE_2_PERMISSION_FUNCTION = `CREATE OR REPLACE FUNCTION gym_publication_permission() RETURNS trigger AS $$
DECLARE said text;
BEGIN
  IF NEW."commercialStatus" = 'none' AND NEW."listingVisibility" = 'published' THEN
    SELECT decision INTO said FROM "GymPublicationPermission" WHERE "gymId" = NEW.id ORDER BY seq DESC LIMIT 1;
    IF said IN ('declined', 'withdrawn') OR (NEW."publicationBasis" = 'owner_consent' AND said IS DISTINCT FROM 'granted') THEN
      RAISE EXCEPTION 'This listing has no owner permission to be published' USING ERRCODE = '23514', CONSTRAINT = 'gym_publication_permission';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql`;

// Takes down a published listing that is left without "granted": the gym itself, or the gym a record was merged into.
const UNPUBLISH = (ids) => `UPDATE "Gym" SET "listingVisibility" = 'unlisted', "publicationBasis" = 'none', "publicationBasisNote" = NULL
    WHERE id IN (${ids}) AND "commercialStatus" = 'none' AND "listingVisibility" = 'published' AND gym_effective_permission(id) IS DISTINCT FROM 'granted'`;

const AFTER_ANSWER = `CREATE OR REPLACE FUNCTION gym_permission_answer_added() RETURNS trigger AS $$
BEGIN
  ${UNPUBLISH(`NEW."gymId", (SELECT "mergedIntoGymId" FROM "Gym" WHERE id = NEW."gymId")`)};
  RETURN NULL;
END $$ LANGUAGE plpgsql`;

const AFTER_MERGE = `CREATE OR REPLACE FUNCTION gym_merged_consent() RETURNS trigger AS $$
BEGIN
  IF NEW."mergedIntoGymId" IS DISTINCT FROM OLD."mergedIntoGymId" THEN
    -- Merged in: the kept gym now counts this record's answers. Merge undone: it may have been published on them.
    ${UNPUBLISH('NEW."mergedIntoGymId", OLD."mergedIntoGymId"')};
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql`;

const KEEP_ANSWERS = `CREATE OR REPLACE FUNCTION gym_permission_keep() RETURNS trigger AS $$
BEGIN
  -- A gym being deleted takes its answers with it (the foreign key's own cascade runs one trigger level down).
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
  IF current_setting('fitflex.consent_erasure', true) = 'approved' THEN RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END; END IF;
  RAISE EXCEPTION 'Owner answers are never changed or deleted: record a new answer instead' USING ERRCODE = '23514', CONSTRAINT = 'gym_publication_permission_kept';
END $$ LANGUAGE plpgsql`;

exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.alterTable('Gym', (t) => { ts(t, 'mergedAt'); });
  // Earlier merges: the time of the newest merge entry in the audit log, or now if there is none.
  await knex.raw(`UPDATE "Gym" g SET "mergedAt" = COALESCE(
      (SELECT max(a.at) FROM "AuditLog" a WHERE a.target = g.id AND a.action = 'gym_directory_merged'), now())
    WHERE g."mergedIntoGymId" IS NOT NULL`);
  await knex.schema.alterTable('GymPublicationPermission', (t) => {
    t.text('correctsId').references('id').inTable('GymPublicationPermission').onDelete('SET NULL');
  });
  await knex.schema.alterTable('GymListingPhoto', (t) => {
    ts(t, 'withdrawnAt');
    t.text('withdrawnBy');
    t.text('withdrawalReason');
    t.text('withdrawalSaidBy');
    t.text('withdrawalMethod');
  });
  await knex.raw(`ALTER TABLE "GymListingPhoto" ADD CONSTRAINT gym_listing_photo_withdrawn_ck CHECK (
    "withdrawnAt" IS NULL OR ("withdrawnBy" IS NOT NULL AND btrim(coalesce("withdrawalReason", '')) <> ''))`);
  await knex.raw(EFFECTIVE);
  await knex.raw(PERMISSION_FUNCTION);
  await knex.raw(AFTER_ANSWER);
  await knex.raw('CREATE TRIGGER gym_permission_answer_added AFTER INSERT ON "GymPublicationPermission" FOR EACH ROW EXECUTE FUNCTION gym_permission_answer_added()');
  await knex.raw(AFTER_MERGE);
  await knex.raw('CREATE TRIGGER zz_gym_merged_consent AFTER UPDATE OF "mergedIntoGymId" ON "Gym" FOR EACH ROW EXECUTE FUNCTION gym_merged_consent()');
  await knex.raw(KEEP_ANSWERS);
  await knex.raw('CREATE TRIGGER gym_permission_keep BEFORE UPDATE OR DELETE ON "GymPublicationPermission" FOR EACH ROW EXECUTE FUNCTION gym_permission_keep()');
  // Listings already published while a merged duplicate said no: taken down now.
  await knex.raw(UNPUBLISH(`SELECT id FROM "Gym"`));
};

exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.raw('DROP TRIGGER IF EXISTS gym_permission_keep ON "GymPublicationPermission"');
  await knex.raw('DROP FUNCTION IF EXISTS gym_permission_keep()');
  await knex.raw('DROP TRIGGER IF EXISTS zz_gym_merged_consent ON "Gym"');
  await knex.raw('DROP FUNCTION IF EXISTS gym_merged_consent()');
  await knex.raw('DROP TRIGGER IF EXISTS gym_permission_answer_added ON "GymPublicationPermission"');
  await knex.raw('DROP FUNCTION IF EXISTS gym_permission_answer_added()');
  await knex.raw(PHASE_2_PERMISSION_FUNCTION);
  await knex.raw('DROP FUNCTION IF EXISTS gym_effective_permission(text)');
  await knex.raw('ALTER TABLE "GymListingPhoto" DROP CONSTRAINT IF EXISTS gym_listing_photo_withdrawn_ck');
  await knex.schema.alterTable('GymListingPhoto', (t) => { t.dropColumns('withdrawnAt', 'withdrawnBy', 'withdrawalReason', 'withdrawalSaidBy', 'withdrawalMethod'); });
  await knex.schema.alterTable('GymPublicationPermission', (t) => { t.dropColumn('correctsId'); });
  await knex.schema.alterTable('Gym', (t) => { t.dropColumn('mergedAt'); });
};
