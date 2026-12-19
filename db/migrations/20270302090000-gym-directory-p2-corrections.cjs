// Gym directory · Phase 2 corrections (owner review, 2026-12-14; docs/gym-directory/22-phase-2-corrections.md).
//
// ADDITIVE.
//   "Gym": socialLinks, internalNotes (never shown outside the directory), infoVerifiedBy (who last checked the details),
//          archivedAt / archivedBy / archiveReason. Only a listing can be archived, and an archived one is never published.
//   GymPublicationPermission: what the owner said about being shown: granted, declined or withdrawn, who said it, how and
//          when. Rows are only ever added; the newest is the answer. It says nothing about photos: each photo keeps its own.
//
// The database also refuses to publish a listing whose owner declined or withdrew, and one published on owner permission
// that is not on record, whichever code asks.
//
// A directory listing that is published with no owner permission on record is unpublished: from now on that permission is
// needed. Partner gyms are not touched. down: removes only what this adds (a listing it unpublished stays unpublished).
const ts = (t, name) => t.timestamp(name, { useTz: true });

// Reads the newest answer after the gym row is locked, so a withdrawal and a publish at the same moment cannot both win.
const PERMISSION_FUNCTION = `CREATE OR REPLACE FUNCTION gym_publication_permission() RETURNS trigger AS $$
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

exports.up = async function up(knex) {
  // Changing "Gym" locks it briefly: fail and retry rather than queue live writes behind it.
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.alterTable('Gym', (t) => {
    t.jsonb('socialLinks');
    t.text('internalNotes');
    t.text('infoVerifiedBy');
    ts(t, 'archivedAt');
    t.text('archivedBy');
    t.text('archiveReason');
  });
  await knex.raw(`ALTER TABLE "Gym" ADD CONSTRAINT gym_archived_listing_ck CHECK (
    "archivedAt" IS NULL OR ("commercialStatus" = 'none' AND "listingVisibility" <> 'published'))`);
  await knex.schema.createTable('GymPublicationPermission', (t) => {
    t.text('id').primary();
    t.text('gymId').notNullable().references('id').inTable('Gym').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('decision').notNullable();
    t.text('saidBy').notNullable();
    t.text('method').notNullable();
    t.text('decidedOn').notNullable();
    t.text('note');
    t.text('recordedBy').notNullable();
    ts(t, 'recordedAt').notNullable().defaultTo(knex.fn.now());
    t.specificType('seq', 'bigserial').notNullable();
    t.index(['gymId', 'seq'], 'gym_publication_permission_gym_idx');
  });
  await knex.raw(`ALTER TABLE "GymPublicationPermission" ADD CONSTRAINT gym_publication_permission_ck CHECK (
    decision IN ('granted', 'declined', 'withdrawn') AND method IN ('visit', 'phone', 'message', 'email', 'letter')
    AND btrim("saidBy") <> '' AND "decidedOn" ~ '^\\d{4}-\\d{2}-\\d{2}$')`);
  await knex.raw(`UPDATE "Gym" SET "listingVisibility" = 'unlisted', "publicationBasis" = 'none' WHERE "commercialStatus" = 'none' AND "listingVisibility" = 'published'`);
  await knex.raw(PERMISSION_FUNCTION);
  // zz_: after gym_state_sync, so it judges the state the row will really have.
  await knex.raw('CREATE TRIGGER zz_gym_publication_permission BEFORE INSERT OR UPDATE ON "Gym" FOR EACH ROW EXECUTE FUNCTION gym_publication_permission()');
};

exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.raw('DROP TRIGGER IF EXISTS zz_gym_publication_permission ON "Gym"');
  await knex.raw('DROP FUNCTION IF EXISTS gym_publication_permission()');
  await knex.schema.dropTableIfExists('GymPublicationPermission');
  await knex.raw('ALTER TABLE "Gym" DROP CONSTRAINT IF EXISTS gym_archived_listing_ck');
  await knex.schema.alterTable('Gym', (t) => { t.dropColumns('socialLinks', 'internalNotes', 'infoVerifiedBy', 'archivedAt', 'archivedBy', 'archiveReason'); });
};
