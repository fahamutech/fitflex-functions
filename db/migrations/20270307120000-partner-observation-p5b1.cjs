// Partner monetisation · P5b.1 observation isolation and controlled removal (owner instruction P5b.1 §3–§4).
// ADDITIVE ONLY. PRODUCTION OBSERVATION AND PRODUCTION DELETION ARE NOT AUTHORISED.
//
// Added
//   schema partner_observation_src   allowlisted, read-only views over the five observation sources. A dedicated source
//                                    role (provisioned outside migrations, see src/infra/partner-observation-roles.mjs) is
//                                    granted SELECT on these views and nothing else. No message text, recipient, phone
//                                    number, member id or provider payload is exposed: SMS length is exposed as GSM-7
//                                    septets or UCS-2 code units, computed in the database.
//     obs_comms_message              gym-sent messages: id, gymId, channel, category, status, deliveredAt, updatedAt,
//                                    smsUnits, smsEncoding (sms only)
//     obs_comms_campaign             gym campaigns: id, gymId, category, sentAt, updatedAt
//     obs_vendor_import_row          vendor import rows: id, vendorId, applyState, appliedAt
//     obs_gym_size                   per gym: distinct members who checked in during the last 90 days (a count only)
//     obs_vendor_size                per vendor: product count
//   PartnerObservationRemoval        one controlled removal of an ended run's observations (two people): preview counts,
//                                    a SHA-256 CHECKSUM of the removed row keys (a checksum, NOT an archive: nothing
//                                    removed can be restored from it), counts removed and the verification
//   PartnerObservationRun            + removedAt, removalId
//   PartnerFinancialRequest kinds    + observation_removal
// Guards
//   partner_observation_record_guard  observation records are never updated; they are deleted only inside an approved
//                                    removal of their own run (fitflex.observation_removal = '<removalId>:<runId>')
//   partner_observation_aggregate_guard  the same for aggregates (replaces the plain append-only trigger)
//   partner_observation_removal_guard    a completed removal is never changed or deleted
//
// down: refuses while removals exist; otherwise removes only what this migration added and restores the P5b
// append-only trigger on aggregates.

const NEW_KINDS = ['observation_removal'];
const GSM7_BASIC = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM7_EXT = '^{}\\[~]|€\f';
// A bracket expression for Postgres ARE: every character escaped (or written as a \u escape) so none is special.
const cls = s => [...s].map(ch => { const cp = ch.codePointAt(0); return cp < 0x20 || '\\]^-['.includes(ch) ? `\\u${cp.toString(16).padStart(4, '0')}` : ch; }).join('');
const lit = s => `'${s.replace(/'/g, "''")}'`;

exports.up = async function up(knex) {
  const ALL = lit(`^[${cls(GSM7_BASIC + GSM7_EXT)}]*$`);
  const EXT = lit(`[^${cls(GSM7_EXT)}]`);
  const BMP = lit('[\\u0001-\\uffff]');

  await knex.raw('CREATE SCHEMA IF NOT EXISTS partner_observation_src');
  await knex.raw('REVOKE ALL ON SCHEMA partner_observation_src FROM PUBLIC');
  // GSM-7 when every character is GSM-7: septets = characters + one more per extension character.
  // Otherwise UCS-2: UTF-16 code units = characters + one more per character outside the Basic Multilingual Plane.
  await knex.raw(`
    CREATE VIEW partner_observation_src.obs_comms_message AS
    SELECT m.id, m."gymId", m.channel, m.category, m.status, m."deliveredAt", m."updatedAt",
      CASE WHEN m.channel <> 'sms' THEN NULL
           WHEN coalesce(m.body, '') ~ ${ALL} THEN char_length(coalesce(m.body, '')) + char_length(regexp_replace(coalesce(m.body, ''), ${EXT}, '', 'g'))
           ELSE char_length(coalesce(m.body, '')) + char_length(regexp_replace(coalesce(m.body, ''), ${BMP}, '', 'g')) END AS "smsUnits",
      CASE WHEN m.channel <> 'sms' THEN NULL WHEN coalesce(m.body, '') ~ ${ALL} THEN 'gsm7' ELSE 'ucs2' END AS "smsEncoding"
    FROM "CommunicationMessage" m WHERE m."senderType" = 'gym'`);
  await knex.raw(`
    CREATE VIEW partner_observation_src.obs_comms_campaign AS
    SELECT c.id, c."gymId", c.category, c."sentAt", c."updatedAt" FROM "CommunicationCampaign" c WHERE c."senderType" = 'gym'`);
  await knex.raw(`
    CREATE VIEW partner_observation_src.obs_vendor_import_row AS
    SELECT r.id, r."vendorId", r."applyState", r."appliedAt" FROM "VendorImportRow" r`);
  await knex.raw(`
    CREATE VIEW partner_observation_src.obs_gym_size AS
    SELECT k."gymId", count(DISTINCT k."memberId")::int AS members90 FROM "Checkin" k
    WHERE k."timestamp" > now() - interval '90 days' GROUP BY k."gymId"`);
  await knex.raw(`
    CREATE VIEW partner_observation_src.obs_vendor_size AS
    SELECT p."vendorId", count(*)::int AS products FROM "Product" p GROUP BY p."vendorId"`);
  // Views are owned by the migrating role, so a role granted SELECT on a view reads only its columns and rows.
  for (const v of ['obs_comms_message', 'obs_comms_campaign', 'obs_vendor_import_row', 'obs_gym_size', 'obs_vendor_size']) {
    await knex.raw(`REVOKE ALL ON partner_observation_src.${v} FROM PUBLIC`);
  }

  await knex.schema.createTable('PartnerObservationRemoval', (t) => {
    t.text('id').primary();
    t.text('runId').notNullable().references('id').inTable('PartnerObservationRun').onDelete('RESTRICT');
    t.text('requestId').notNullable().unique();
    t.text('environment').notNullable();
    t.text('status').notNullable();                                       // in_progress → completed (same transaction)
    t.jsonb('preview').notNullable();                                     // counts approved for removal
    t.text('manifestSha256');                                             // checksum of removed row keys; NOT an archive
    t.integer('removedRecords'); t.integer('removedAggregates'); t.boolean('keyRemoved');
    t.jsonb('verification');                                              // counts left after removal (must be 0)
    t.text('requestedBy').notNullable(); t.text('approvedBy').notNullable();
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('completedAt', { useTz: true });
    t.boolean('isTest').notNullable().defaultTo(true);
  });
  await knex.raw(`ALTER TABLE "PartnerObservationRemoval"
    ADD CONSTRAINT partner_obs_removal_ck CHECK ("isTest" AND status IN ('in_progress', 'completed') AND environment <> 'production'
      AND "requestedBy" <> "approvedBy" AND (status <> 'completed' OR ("completedAt" IS NOT NULL AND "manifestSha256" ~ '^[0-9a-f]{64}$')))`);
  await knex.raw('CREATE UNIQUE INDEX partner_obs_removal_run_once ON "PartnerObservationRemoval" ("runId")');
  await knex.raw(`
    CREATE OR REPLACE FUNCTION partner_observation_removal_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' OR OLD.status = 'completed' THEN
        RAISE EXCEPTION 'A removal record is permanent' USING ERRCODE = 'P0001';
      END IF;
      IF (NEW.id, NEW."runId", NEW."requestId", NEW.environment, NEW."requestedBy", NEW."approvedBy") IS DISTINCT FROM
         (OLD.id, OLD."runId", OLD."requestId", OLD.environment, OLD."requestedBy", OLD."approvedBy") THEN
        RAISE EXCEPTION 'A removal record''s identity cannot change' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await knex.raw('CREATE TRIGGER partner_observation_removal_guard_trg BEFORE UPDATE OR DELETE ON "PartnerObservationRemoval" FOR EACH ROW EXECUTE FUNCTION partner_observation_removal_guard()');

  await knex.schema.alterTable('PartnerObservationRun', (t) => {
    t.timestamp('removedAt', { useTz: true });
    t.text('removalId');
  });

  // Records and aggregates: never updated; deleted only inside an approved, in-progress removal of their own run.
  await knex.raw(`
    CREATE OR REPLACE FUNCTION partner_observation_store_guard() RETURNS trigger AS $$
    DECLARE ctx text := coalesce(current_setting('fitflex.observation_removal', true), '');
    BEGIN
      IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'Observation % rows are never changed', TG_TABLE_NAME USING ERRCODE = 'P0001';
      END IF;
      IF ctx = '' OR split_part(ctx, ':', 2) <> OLD."runId" OR NOT EXISTS (
        SELECT 1 FROM "PartnerObservationRemoval" r WHERE r.id = split_part(ctx, ':', 1) AND r."runId" = OLD."runId" AND r.status = 'in_progress') THEN
        RAISE EXCEPTION 'Observation % rows are removed only by an approved removal of their run', TG_TABLE_NAME USING ERRCODE = 'P0001';
      END IF;
      RETURN OLD;
    END $$ LANGUAGE plpgsql`);
  await knex.raw('CREATE TRIGGER partner_observation_record_guard_trg BEFORE UPDATE OR DELETE ON "PartnerObservationRecord" FOR EACH ROW EXECUTE FUNCTION partner_observation_store_guard()');
  await knex.raw('DROP TRIGGER IF EXISTS partner_observation_aggregate_ao ON "PartnerObservationAggregate"');
  await knex.raw('CREATE TRIGGER partner_observation_aggregate_guard_trg BEFORE UPDATE OR DELETE ON "PartnerObservationAggregate" FOR EACH ROW EXECUTE FUNCTION partner_observation_store_guard()');
  // TRUNCATE skips row triggers: refuse it outright on the observation store.
  await knex.raw(`
    CREATE OR REPLACE FUNCTION partner_observation_no_truncate() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'Observation tables are not truncated' USING ERRCODE = 'P0001'; END $$ LANGUAGE plpgsql`);
  for (const t of ['PartnerObservationRecord', 'PartnerObservationAggregate', 'PartnerObservationRemoval']) {
    await knex.raw(`CREATE TRIGGER partner_observation_no_truncate_trg BEFORE TRUNCATE ON "${t}" FOR EACH STATEMENT EXECUTE FUNCTION partner_observation_no_truncate()`);
  }

  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'/g)].map(m => m[1]);
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${[...new Set([...kinds, ...NEW_KINDS])].map(k => `'${k}'`).join(', ')}))`);
};

exports.down = async function down(knex) {
  const used = await knex('PartnerObservationRemoval').count({ c: '*' }).first();
  if (Number(used.c) > 0) throw new Error('Refusing to roll back: observation removals exist (their evidence is permanent).');
  const reqs = await knex('PartnerFinancialRequest').whereIn('kind', NEW_KINDS).count({ c: '*' }).first();
  if (Number(reqs.c) > 0) throw new Error('Refusing to roll back: observation_removal requests exist.');
  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'/g)].map(m => m[1]).filter(k => !NEW_KINDS.includes(k));
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${kinds.map(k => `'${k}'`).join(', ')}))`);
  for (const t of ['PartnerObservationRecord', 'PartnerObservationAggregate', 'PartnerObservationRemoval']) {
    await knex.raw(`DROP TRIGGER IF EXISTS partner_observation_no_truncate_trg ON "${t}"`);
  }
  await knex.raw('DROP FUNCTION IF EXISTS partner_observation_no_truncate()');
  await knex.raw('DROP TRIGGER IF EXISTS partner_observation_record_guard_trg ON "PartnerObservationRecord"');
  await knex.raw('DROP TRIGGER IF EXISTS partner_observation_aggregate_guard_trg ON "PartnerObservationAggregate"');
  await knex.raw('CREATE TRIGGER partner_observation_aggregate_ao BEFORE UPDATE OR DELETE ON "PartnerObservationAggregate" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only()');
  await knex.raw('DROP FUNCTION IF EXISTS partner_observation_store_guard()');
  await knex.schema.alterTable('PartnerObservationRun', (t) => { t.dropColumn('removedAt'); t.dropColumn('removalId'); });
  await knex.schema.dropTable('PartnerObservationRemoval');
  await knex.raw('DROP FUNCTION IF EXISTS partner_observation_removal_guard()');
  await knex.raw('DROP SCHEMA IF EXISTS partner_observation_src CASCADE');
};
