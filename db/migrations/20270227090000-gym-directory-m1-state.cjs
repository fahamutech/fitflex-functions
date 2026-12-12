// Gym directory Phase 1B · M1 — the four state dimensions of a gym (docs/gym-directory/10-phase-1b-backend-foundation.md).
// ADDITIVE. Existing gyms keep exactly the behaviour they have (Q-09): nothing is activated or deactivated.
//
// New columns on "Gym"
//   ownershipStatus   unclaimed | claim_pending | claimed | disputed
//   commercialStatus  none | onboarding | active | suspended
//   listingVisibility draft | published | unlisted
//   operatingStatus   open | temporarily_closed | permanently_closed
//   listingOrigin     legacy | partner_signup | admin_partner | directory
//   ownerReviewRequired, commercialStatusReason, stateChangedAt
//
// Source of truth: the four dimensions. "Gym".status stays for older code and app builds and is derived from them
// by the trigger gym_state_sync (see src/shared/gym-state.mjs for the table). CHECK constraints refuse any row whose
// status disagrees with its dimensions, or an active gym left without an owner unless an admin review is flagged.
// "Gym".status loses its 'active' default: a row written without any state is a directory record ('listed').
//
// Backfill (existing rows, from their status and whether a gym owner account links them):
//   active               → commercial active, published; claimed when an owner links it, otherwise unclaimed and
//                          ownerReviewRequired (kept trading, flagged for review — never deactivated)
//   pending_verification → onboarding, draft
//   inactive / suspended → suspended, unlisted (status kept as it was)
//   listed               → none, draft, origin directory (a directory record kept through a rollback, see down)
//   anything else        → suspended, unlisted, status 'inactive', ownerReviewRequired, the old value kept in
//                          commercialStatusReason (such a gym was already refused by every status check)
//
// down: removes only what this migration added. Directory records keep status 'listed', which every older check
// (status === 'active') already refuses, so a rollback never makes a listing eligible; running up again recognises
// 'listed' and restores them as directory records.

const enumCheck = (name, column, values) =>
  `ALTER TABLE "Gym" ADD CONSTRAINT ${name} CHECK ("${column}" IN (${values.map(v => `'${v}'`).join(', ')}))`;

const SYNC_FUNCTION = `
CREATE OR REPLACE FUNCTION gym_state_sync() RETURNS trigger AS $$
DECLARE
  target text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."commercialStatus" IS NULL THEN
      -- An older writer: the legacy status alone says what it meant. No status at all = a directory record.
      NEW.status := COALESCE(NEW.status, 'listed');
      NEW."commercialStatus" := CASE NEW.status WHEN 'active' THEN 'active' WHEN 'pending_verification' THEN 'onboarding'
        WHEN 'inactive' THEN 'suspended' WHEN 'suspended' THEN 'suspended' WHEN 'listed' THEN 'none' END;
      IF NEW."commercialStatus" IS NULL THEN
        RAISE EXCEPTION 'Unknown gym status %', NEW.status USING ERRCODE = '23514';
      END IF;
    END IF;
    NEW."ownershipStatus" := COALESCE(NEW."ownershipStatus", 'unclaimed');
    NEW."operatingStatus" := COALESCE(NEW."operatingStatus", 'open');
    NEW."listingVisibility" := COALESCE(NEW."listingVisibility", CASE NEW."commercialStatus"
      WHEN 'active' THEN 'published' WHEN 'suspended' THEN 'unlisted' ELSE 'draft' END);
    NEW."listingOrigin" := COALESCE(NEW."listingOrigin", CASE WHEN NEW."commercialStatus" = 'none' THEN 'directory' ELSE 'legacy' END);
    NEW."ownerReviewRequired" := COALESCE(NEW."ownerReviewRequired", false);
    NEW."stateChangedAt" := COALESCE(NEW."stateChangedAt", now());
  ELSIF NEW."commercialStatus" IS NOT DISTINCT FROM OLD."commercialStatus"
        AND NEW."operatingStatus" IS NOT DISTINCT FROM OLD."operatingStatus"
        AND NEW.status IS DISTINCT FROM OLD.status THEN
    -- An older writer changed the legacy status only: map it onto the commercial dimension.
    target := CASE NEW.status WHEN 'active' THEN 'active' WHEN 'pending_verification' THEN 'onboarding'
      WHEN 'inactive' THEN 'suspended' WHEN 'suspended' THEN 'suspended' WHEN 'listed' THEN 'none' END;
    IF target IS NULL THEN
      RAISE EXCEPTION 'Unknown gym status %', NEW.status USING ERRCODE = '23514';
    END IF;
    IF OLD."commercialStatus" = 'none' AND target <> 'none' THEN
      RAISE EXCEPTION 'A directory listing cannot become commercial through its legacy status' USING ERRCODE = 'P0001';
    END IF;
    IF target = 'none' AND OLD."commercialStatus" <> 'none' THEN
      RAISE EXCEPTION 'A partner gym cannot be turned back into a directory listing' USING ERRCODE = 'P0001';
    END IF;
    IF target = 'active' AND OLD."operatingStatus" = 'permanently_closed' THEN
      RAISE EXCEPTION 'A permanently closed gym cannot be reactivated through its legacy status' USING ERRCODE = 'P0001';
    END IF;
    IF target = 'active' AND OLD."operatingStatus" = 'temporarily_closed' THEN
      NEW."operatingStatus" := 'open';
    END IF;
    NEW."commercialStatus" := target;
    NEW."stateChangedAt" := now();
  ELSIF NEW."commercialStatus" IS DISTINCT FROM OLD."commercialStatus"
        OR NEW."operatingStatus" IS DISTINCT FROM OLD."operatingStatus" THEN
    NEW."stateChangedAt" := now();
  END IF;

  -- The dimensions decide the legacy status.
  NEW.status := CASE NEW."commercialStatus"
    WHEN 'none' THEN 'listed'
    WHEN 'onboarding' THEN 'pending_verification'
    WHEN 'active' THEN CASE WHEN NEW."operatingStatus" = 'open' THEN 'active' ELSE 'inactive' END
    WHEN 'suspended' THEN CASE WHEN NEW.status = 'inactive' THEN 'inactive' ELSE 'suspended' END
  END;
  -- A trading gym with nobody to run it is flagged for an admin (R-03), never left silently ownerless.
  IF NEW."commercialStatus" = 'active' AND NEW."ownershipStatus" = 'unclaimed' THEN
    NEW."ownerReviewRequired" := true;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql`;

exports.up = async function up(knex) {
  await knex.schema.alterTable('Gym', (t) => {
    t.text('ownershipStatus');
    t.text('commercialStatus');
    t.text('listingVisibility');
    t.text('operatingStatus');
    t.text('listingOrigin');
    t.boolean('ownerReviewRequired');
    t.text('commercialStatusReason');
    t.timestamp('stateChangedAt', { useTz: true });
  });

  // ── Backfill: existing gyms keep their behaviour; ownerless trading gyms are flagged, not changed ────────────
  await knex.raw(`
    WITH owned AS (
      SELECT g.id, EXISTS (
        SELECT 1 FROM "User" u WHERE u."userType" = 'gym_operator' AND (u."gymId" = g.id OR g.id = ANY(COALESCE(u."gymIds", ARRAY[]::text[])))
      ) AS has_owner
      FROM "Gym" g
    )
    UPDATE "Gym" g SET
      "ownershipStatus" = CASE WHEN o.has_owner THEN 'claimed' ELSE 'unclaimed' END,
      "commercialStatus" = CASE g.status WHEN 'active' THEN 'active' WHEN 'pending_verification' THEN 'onboarding' WHEN 'listed' THEN 'none' ELSE 'suspended' END,
      "listingVisibility" = CASE g.status WHEN 'active' THEN 'published' WHEN 'pending_verification' THEN 'draft' WHEN 'listed' THEN 'draft' ELSE 'unlisted' END,
      "operatingStatus" = 'open',
      "listingOrigin" = CASE WHEN g.status = 'listed' THEN 'directory' ELSE 'legacy' END,
      "ownerReviewRequired" = CASE
        WHEN g.status = 'active' AND NOT o.has_owner THEN true
        WHEN g.status NOT IN ('active', 'pending_verification', 'inactive', 'suspended', 'listed') THEN true
        ELSE false END,
      "commercialStatusReason" = CASE
        WHEN g.status IN ('inactive', 'suspended') THEN 'legacy_status_' || g.status
        WHEN g.status NOT IN ('active', 'pending_verification', 'listed') THEN 'legacy_status_unknown:' || g.status
        END,
      status = CASE WHEN g.status IN ('active', 'pending_verification', 'inactive', 'suspended', 'listed') THEN g.status ELSE 'inactive' END,
      "stateChangedAt" = now()
    FROM owned o WHERE o.id = g.id`);

  await knex.raw('ALTER TABLE "Gym" ALTER COLUMN status DROP DEFAULT');
  for (const c of ['ownershipStatus', 'commercialStatus', 'listingVisibility', 'operatingStatus', 'listingOrigin', 'ownerReviewRequired', 'stateChangedAt']) {
    await knex.raw(`ALTER TABLE "Gym" ALTER COLUMN "${c}" SET NOT NULL`);
  }
  await knex.raw(enumCheck('gym_ownership_status_ck', 'ownershipStatus', ['unclaimed', 'claim_pending', 'claimed', 'disputed']));
  await knex.raw(enumCheck('gym_commercial_status_ck', 'commercialStatus', ['none', 'onboarding', 'active', 'suspended']));
  await knex.raw(enumCheck('gym_listing_visibility_ck', 'listingVisibility', ['draft', 'published', 'unlisted']));
  await knex.raw(enumCheck('gym_operating_status_ck', 'operatingStatus', ['open', 'temporarily_closed', 'permanently_closed']));
  await knex.raw(enumCheck('gym_listing_origin_ck', 'listingOrigin', ['legacy', 'partner_signup', 'admin_partner', 'directory']));
  await knex.raw(`ALTER TABLE "Gym" ADD CONSTRAINT gym_legacy_status_ck CHECK (
       ("commercialStatus" = 'none' AND status = 'listed')
    OR ("commercialStatus" = 'onboarding' AND status = 'pending_verification')
    OR ("commercialStatus" = 'active' AND "operatingStatus" = 'open' AND status = 'active')
    OR ("commercialStatus" = 'active' AND "operatingStatus" <> 'open' AND status = 'inactive')
    OR ("commercialStatus" = 'suspended' AND status IN ('suspended', 'inactive')))`);
  await knex.raw(`ALTER TABLE "Gym" ADD CONSTRAINT gym_active_owner_ck CHECK (
    NOT ("commercialStatus" = 'active' AND "ownershipStatus" = 'unclaimed' AND NOT "ownerReviewRequired"))`);
  await knex.raw(`ALTER TABLE "Gym" ADD CONSTRAINT gym_closed_unpublished_ck CHECK (
    NOT ("operatingStatus" = 'permanently_closed' AND "listingVisibility" = 'published'))`);

  await knex.raw(SYNC_FUNCTION);
  await knex.raw('CREATE TRIGGER gym_state_sync BEFORE INSERT OR UPDATE ON "Gym" FOR EACH ROW EXECUTE FUNCTION gym_state_sync()');
  await knex.raw('CREATE INDEX gym_commercial_status_idx ON "Gym" ("commercialStatus")');
  await knex.raw('CREATE INDEX gym_owner_review_idx ON "Gym" ("ownerReviewRequired") WHERE "ownerReviewRequired"');
};

exports.down = async function down(knex) {
  await knex.raw('DROP TRIGGER IF EXISTS gym_state_sync ON "Gym"');
  await knex.raw('DROP FUNCTION IF EXISTS gym_state_sync()');
  // Directory records keep status 'listed': never 'active', so older code never sells or admits there.
  for (const c of ['gym_ownership_status_ck', 'gym_commercial_status_ck', 'gym_listing_visibility_ck', 'gym_operating_status_ck',
    'gym_listing_origin_ck', 'gym_legacy_status_ck', 'gym_active_owner_ck', 'gym_closed_unpublished_ck']) {
    await knex.raw(`ALTER TABLE "Gym" DROP CONSTRAINT IF EXISTS ${c}`);
  }
  await knex.raw('DROP INDEX IF EXISTS gym_commercial_status_idx');
  await knex.raw('DROP INDEX IF EXISTS gym_owner_review_idx');
  await knex.schema.alterTable('Gym', (t) => {
    t.dropColumns('ownershipStatus', 'commercialStatus', 'listingVisibility', 'operatingStatus', 'listingOrigin', 'ownerReviewRequired',
      'commercialStatusReason', 'stateChangedAt');
  });
  await knex.raw(`ALTER TABLE "Gym" ALTER COLUMN status SET DEFAULT 'active'`);
};
