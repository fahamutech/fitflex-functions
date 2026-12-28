// Gym directory Phase 4 · owner claims (GYM_CLAIMS, off by default; docs/gym-claims.md).
//
// ADDITIVE: two new tables, one trigger. Nothing existing is changed.
//   GymClaim           a gym owner says "this listing is my gym". Pointing at the gym, never a copy of it.
//   GymClaimEvidence   the papers sent with it. The file stays in private storage; only its key is here.
//
// "Gym"."ownershipStatus" follows the open claims while nobody runs the gym: none → unclaimed, one → claim_pending, two or
// more → disputed. A gym that is already 'claimed' is never touched here. The trigger does it, so an account deletion or a
// direct write cannot leave a gym waiting for a claim that is gone.
//
// An account that is deleted lets go of its claims: an open one is withdrawn, and the contact details and words are cleared.
//
// down: drops all of it. Gyms left waiting for a claim go back to unclaimed.
const ts = (t, name) => t.timestamp(name, { useTz: true });
const OPEN = `('submitted', 'info_requested')`;

const SYNC = `CREATE OR REPLACE FUNCTION gym_claim_sync_ownership() RETURNS trigger AS $$
DECLARE gid text := COALESCE(NEW."gymId", OLD."gymId"); waiting int;
BEGIN
  SELECT count(*) INTO waiting FROM "GymClaim" WHERE "gymId" = gid AND status IN ${OPEN};
  UPDATE "Gym" SET "ownershipStatus" = CASE WHEN waiting = 0 THEN 'unclaimed' WHEN waiting = 1 THEN 'claim_pending' ELSE 'disputed' END
    WHERE id = gid AND "commercialStatus" = 'none' AND "ownershipStatus" <> 'claimed'
      AND "ownershipStatus" IS DISTINCT FROM CASE WHEN waiting = 0 THEN 'unclaimed' WHEN waiting = 1 THEN 'claim_pending' ELSE 'disputed' END;
  RETURN NULL;
END $$ LANGUAGE plpgsql`;

const LET_GO = `CREATE OR REPLACE FUNCTION gym_claim_claimant_gone() RETURNS trigger AS $$
BEGIN
  IF OLD."claimantUserId" IS NOT NULL AND NEW."claimantUserId" IS NULL THEN
    IF NEW.status IN ${OPEN} THEN NEW.status := 'withdrawn'; END IF;
    NEW."contactPhone" := NULL; NEW."contactEmail" := NULL; NEW.message := NULL; NEW."claimantNote" := NULL;
    NEW."updatedAt" := now();
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql`;

exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.createTable('GymClaim', (t) => {
    t.text('id').primary();
    t.text('gymId').notNullable().references('id').inTable('Gym').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('claimantUserId').references('id').inTable('User').onUpdate('CASCADE').onDelete('SET NULL');
    t.text('role').notNullable();
    t.text('contactPhone');
    t.text('contactEmail');
    t.text('message');            // the claimant's own words
    t.text('status').notNullable().defaultTo('submitted');
    t.text('reasonCode');         // why it was not approved, or what is still needed
    t.text('claimantNote');       // the reviewer's words, shown to the claimant
    t.text('internalNote');       // the reviewer's words, staff only
    t.specificType('checks', 'text[]').notNullable().defaultTo(knex.raw(`ARRAY[]::text[]`)); // how the owner was confirmed
    t.text('decidedBy');
    ts(t, 'decidedAt');
    ts(t, 'createdAt').notNullable().defaultTo(knex.fn.now());
    ts(t, 'updatedAt').notNullable().defaultTo(knex.fn.now());
    t.index(['status', 'createdAt'], 'gym_claim_status_idx');
    t.index(['claimantUserId'], 'gym_claim_claimant_idx');
    t.index(['gymId'], 'gym_claim_gym_idx');
  });
  await knex.raw(`ALTER TABLE "GymClaim" ADD CONSTRAINT gym_claim_values_ck CHECK (
    role IN ('owner', 'authorised') AND status IN ('submitted', 'info_requested', 'approved', 'rejected', 'withdrawn'))`);
  // An approval says who decided and how the owner was confirmed; a refusal or a question says why.
  await knex.raw(`ALTER TABLE "GymClaim" ADD CONSTRAINT gym_claim_decision_ck CHECK (
    (status <> 'approved' OR ("decidedBy" IS NOT NULL AND "decidedAt" IS NOT NULL AND cardinality(checks) > 0))
    AND (status NOT IN ('rejected', 'info_requested') OR "reasonCode" IS NOT NULL))`);
  await knex.raw(`CREATE UNIQUE INDEX gym_claim_one_open_each ON "GymClaim" ("gymId", "claimantUserId") WHERE status IN ${OPEN}`);
  await knex.schema.createTable('GymClaimEvidence', (t) => {
    t.text('id').primary();
    t.text('claimId').notNullable().references('id').inTable('GymClaim').onDelete('CASCADE');
    t.text('kind').notNullable();
    t.text('fileName').notNullable();
    t.text('mimeType').notNullable();
    t.integer('sizeBytes').notNullable();
    t.text('sha256').notNullable();
    t.text('storageProvider').notNullable();
    t.text('storageKey').notNullable();
    t.text('status').notNullable().defaultTo('pending');
    t.text('reviewNote');
    t.text('reviewedBy');
    ts(t, 'reviewedAt');
    ts(t, 'createdAt').notNullable().defaultTo(knex.fn.now());
    t.index(['claimId'], 'gym_claim_evidence_claim_idx');
  });
  await knex.raw(`ALTER TABLE "GymClaimEvidence" ADD CONSTRAINT gym_claim_evidence_values_ck CHECK (
    kind IN ('business_licence', 'tax_certificate', 'lease_or_bill', 'letter_of_authority', 'other') AND status IN ('pending', 'accepted', 'rejected'))`);
  await knex.raw(SYNC);
  await knex.raw(LET_GO);
  await knex.raw('CREATE TRIGGER gym_claim_claimant_gone BEFORE UPDATE OF "claimantUserId" ON "GymClaim" FOR EACH ROW EXECUTE FUNCTION gym_claim_claimant_gone()');
  await knex.raw('CREATE TRIGGER gym_claim_sync_ownership AFTER INSERT OR UPDATE OR DELETE ON "GymClaim" FOR EACH ROW EXECUTE FUNCTION gym_claim_sync_ownership()');
};

exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.raw(`UPDATE "Gym" SET "ownershipStatus" = 'unclaimed' WHERE "commercialStatus" = 'none' AND "ownershipStatus" IN ('claim_pending', 'disputed')
    AND id IN (SELECT "gymId" FROM "GymClaim" WHERE status IN ${OPEN})`);
  await knex.schema.dropTableIfExists('GymClaimEvidence');
  await knex.schema.dropTableIfExists('GymClaim');
  await knex.raw('DROP FUNCTION IF EXISTS gym_claim_sync_ownership()');
  await knex.raw('DROP FUNCTION IF EXISTS gym_claim_claimant_gone()');
};
