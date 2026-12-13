// Gym directory Phase 1B · M3 — the publication basis of a gym (docs/gym-directory/10-phase-1b-backend-foundation.md).
// ADDITIVE. Why FitFlex may show a gym, recorded on its own and independent of the four state dimensions: a basis
// never makes a gym commercial, and a commercial gym does not need one to keep trading.
//
//   publicationBasis           none | partner_agreement | owner_consent | public_source | admin_decision
//   publicationBasisNote       what the basis is (a source, a reference) — free text, never personal data
//   publicationBasisRecordedAt / publicationBasisRecordedBy   when and by whom it was recorded
//
// Existing gyms get 'partner_agreement' when they are or were commercial (they signed up as partners), else 'none'.
// A directory record cannot be published without a basis (CHECK). Every change is also written to the audit log by
// the service that makes it.
//
// The same rule holds for a row written later by an older writer (or an import) that says nothing about the basis:
// the trigger zz_gym_publication_basis_default gives a commercial row 'partner_agreement' and a directory record 'none'.
// A basis given explicitly is never changed.
//
// down: removes only these columns and the trigger.

exports.up = async function up(knex) {
  await knex.schema.alterTable('Gym', (t) => {
    t.text('publicationBasis');
    t.text('publicationBasisNote');
    t.timestamp('publicationBasisRecordedAt', { useTz: true });
    t.text('publicationBasisRecordedBy');
  });
  await knex.raw(`UPDATE "Gym" SET "publicationBasis" = CASE WHEN "commercialStatus" = 'none' THEN 'none' ELSE 'partner_agreement' END`);
  await knex.raw(`ALTER TABLE "Gym" ALTER COLUMN "publicationBasis" SET NOT NULL`);
  await knex.raw(`ALTER TABLE "Gym" ADD CONSTRAINT gym_publication_basis_ck CHECK (
    "publicationBasis" IN ('none', 'partner_agreement', 'owner_consent', 'public_source', 'admin_decision'))`);
  // Triggers fire in name order: gym_state_sync must have decided the commercial state first, hence the zz_ prefix.
  await knex.raw(`CREATE OR REPLACE FUNCTION gym_publication_basis_default() RETURNS trigger AS $$
    BEGIN
      NEW."publicationBasis" := COALESCE(NEW."publicationBasis",
        CASE WHEN NEW."commercialStatus" = 'none' THEN 'none' ELSE 'partner_agreement' END);
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await knex.raw('CREATE TRIGGER zz_gym_publication_basis_default BEFORE INSERT ON "Gym" FOR EACH ROW EXECUTE FUNCTION gym_publication_basis_default()');
  await knex.raw(`ALTER TABLE "Gym" ADD CONSTRAINT gym_directory_publish_basis_ck CHECK (
    NOT ("commercialStatus" = 'none' AND "listingVisibility" = 'published' AND "publicationBasis" = 'none'))`);
};

exports.down = async function down(knex) {
  await knex.raw('DROP TRIGGER IF EXISTS zz_gym_publication_basis_default ON "Gym"');
  await knex.raw('DROP FUNCTION IF EXISTS gym_publication_basis_default()');
  await knex.raw('ALTER TABLE "Gym" DROP CONSTRAINT IF EXISTS gym_directory_publish_basis_ck');
  await knex.raw('ALTER TABLE "Gym" DROP CONSTRAINT IF EXISTS gym_publication_basis_ck');
  await knex.schema.alterTable('Gym', (t) => {
    t.dropColumns('publicationBasis', 'publicationBasisNote', 'publicationBasisRecordedAt', 'publicationBasisRecordedBy');
  });
};
