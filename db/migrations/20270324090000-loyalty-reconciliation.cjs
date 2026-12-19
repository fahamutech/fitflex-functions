// FitFlex Rewards (Loyalty) · M4 — reconciliation, recovery and finalisation freshness (D-R24).
// docs/loyalty-m4-reconciliation-recovery.md. Builds on M3 (20270320090000).
//
//   LoyaltyReconcileRun  + scopeType (campaign | gym), gymId, dryRun, reason, requestId, heartbeatAt, passes,
//                          sourceFingerprint, watermarkAt; triggers 'admin_preview' and 'lifecycle'; at most one
//                          running (non-preview) run per campaign and per gym; a finalisable run carries a fingerprint
//                          and is never a preview or a gym run.
//   loyalty_campaign_fingerprint(campaignId)  md5 over everything a finalisation depends on: the gym's check-ins in the
//                          attendance window (id, status, category, source), the campaign's ledger size, enrolments,
//                          completions, its items, the gym's and the programme's availability records, and the campaign
//                          and gym enablement history.
//   loyalty_campaign_guard  as M2, plus: finalisation needs the run's fingerprint to equal the campaign's fingerprint
//                          NOW (inside the finalising transaction) and no open item for the campaign. A stale, failed,
//                          partial or preview run can never release inventory.
//
// Rollback: down fails closed while any M4-only field is in use, then restores the M2 guard and drops the M4 fields.

const NEW_TRIGGERS = ['schedule', 'admin_replay', 'admin_preview', 'lifecycle'];
const M2_TRIGGERS = ['schedule', 'admin_replay'];
const list = xs => xs.map(x => `'${x}'`).join(', ');

const FINGERPRINT = `CREATE OR REPLACE FUNCTION loyalty_campaign_fingerprint(cid text) RETURNS text AS $$
  DECLARE c record; parts text;
  BEGIN
    SELECT * INTO c FROM "LoyaltyCampaign" WHERE id = cid;
    IF c.id IS NULL THEN RETURN NULL; END IF;
    SELECT concat_ws('|',
      (SELECT coalesce(string_agg(k.id || ':' || coalesce(k.status, 'valid') || ':' || coalesce(k."subscriptionType", '') || ':' || coalesce(k.source, ''), ',' ORDER BY k.id), '')
         FROM "Checkin" k WHERE k."gymId" = c."gymId" AND k."timestamp" >= c."startsAt" AND k."timestamp" < coalesce(c."attendanceCutoffAt", c."endsAt")),
      (SELECT count(*) FROM "LoyaltyStampEntry" s WHERE s."campaignId" = cid),
      (SELECT coalesce(string_agg(e.id || ':' || e.status, ',' ORDER BY e.id), '') FROM "LoyaltyEnrolment" e WHERE e."campaignId" = cid),
      (SELECT coalesce(string_agg(x."enrolmentId" || ':' || x.status, ',' ORDER BY x."enrolmentId"), '') FROM "LoyaltyCompletion" x WHERE x."campaignId" = cid),
      (SELECT count(*) || ':' || count(*) FILTER (WHERE i.status = 'open') FROM "LoyaltyReconcileItem" i WHERE i."campaignId" = cid),
      (SELECT count(*) || ':' || coalesce(max(p."updatedAt")::text, '') || ':' || count(*) FILTER (WHERE p."voidedAt" IS NOT NULL)
         FROM "LoyaltyAvailabilityPeriod" p WHERE p.scope = 'programme' OR p."gymId" = c."gymId"),
      (SELECT count(*) FROM "LoyaltyEvent" v WHERE (v."entityType" = 'campaign' AND v."entityId" = cid) OR (v."entityType" = 'enablement' AND v."entityId" = c."gymId")
         OR (v."entityType" = 'availability' AND v."entityId" = 'programme:activation'))
    ) INTO parts;
    RETURN md5(parts);
  END;
$$ LANGUAGE plpgsql STABLE`;

const M2_GUARD = String.raw`CREATE OR REPLACE FUNCTION loyalty_campaign_guard() RETURNS trigger AS $$
    DECLARE run record;
    BEGIN
      -- A pause always says why (D-R18). Writers that name only the holder (M1 code) get the holder's default kind.
      IF NEW.status = 'paused' AND NEW."holdKind" IS NULL THEN
        NEW."holdKind" := CASE NEW."holdBy" WHEN 'owner' THEN 'voluntary' WHEN 'admin' THEN 'admin_suspension' WHEN 'system' THEN 'commercial_restriction' END;
      ELSIF NEW.status <> 'paused' THEN
        NEW."holdKind" := NULL;
      END IF;
      IF NEW."gymId" IS DISTINCT FROM OLD."gymId" THEN
        RAISE EXCEPTION 'LoyaltyCampaign: a campaign never moves to another gym' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status <> 'draft' THEN
        IF NEW."startsAt" IS DISTINCT FROM OLD."startsAt" THEN
          RAISE EXCEPTION 'LoyaltyCampaign: the start date is fixed once submitted' USING ERRCODE = 'P0001';
        END IF;
        IF NEW."endsAt" < OLD."endsAt" THEN
          RAISE EXCEPTION 'LoyaltyCampaign: the end date can only be extended once submitted' USING ERRCODE = 'P0001';
        END IF;
        IF NEW."endsAt" > OLD."endsAt" AND OLD.status IN ('closing', 'completed', 'cancelled') THEN
          RAISE EXCEPTION 'LoyaltyCampaign: an ended campaign cannot be extended' USING ERRCODE = 'P0001';
        END IF;
        IF NEW."inventoryTotal" < OLD."inventoryTotal" THEN
          RAISE EXCEPTION 'LoyaltyCampaign: inventory can only be increased once submitted' USING ERRCODE = 'P0001';
        END IF;
      END IF;
      IF OLD."attendanceCutoffAt" IS NOT NULL AND NEW."attendanceCutoffAt" IS DISTINCT FROM OLD."attendanceCutoffAt" THEN
        RAISE EXCEPTION 'LoyaltyCampaign: the attendance cut-off is fixed once set' USING ERRCODE = 'P0001';
      END IF;
      -- A scheduled campaign holding reservations is not cancelled outright: it closes first (D-R19).
      IF OLD.status = 'scheduled' AND NEW.status = 'cancelled' AND OLD."committedCount" > 0 THEN
        RAISE EXCEPTION 'LoyaltyCampaign: a campaign with reservations is cancelled through closing' USING ERRCODE = 'P0001';
      END IF;
      -- D-R19: a closing campaign is finalised only on a finished reconciliation run that covered its whole
      -- attendance window, started after the cut-off, and found nothing left to decide.
      IF OLD.status = 'closing' AND NEW.status IN ('completed', 'cancelled') THEN
        IF (OLD."endReason" = 'cancelled') <> (NEW.status = 'cancelled') THEN
          RAISE EXCEPTION 'LoyaltyCampaign: a % campaign cannot finalise as %', OLD."endReason", NEW.status USING ERRCODE = 'P0001';
        END IF;
        SELECT * INTO run FROM "LoyaltyReconcileRun" WHERE id = NEW."finaliseRunId";
        IF run.id IS NULL OR run."campaignId" IS DISTINCT FROM NEW.id OR run.status <> 'finished' OR NOT run.finalisable
           OR run."windowFrom" > NEW."startsAt" OR run."windowTo" < NEW."attendanceCutoffAt" OR run."startedAt" < NEW."attendanceCutoffAt" THEN
          RAISE EXCEPTION 'LoyaltyCampaign: finalisation needs a finished, finalisable reconciliation run covering the whole attendance window' USING ERRCODE = 'P0001';
        END IF;
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`;
const M4_GUARD = String.raw`CREATE OR REPLACE FUNCTION loyalty_campaign_guard() RETURNS trigger AS $$
    DECLARE run record;
    BEGIN
      -- A pause always says why (D-R18). Writers that name only the holder (M1 code) get the holder's default kind.
      IF NEW.status = 'paused' AND NEW."holdKind" IS NULL THEN
        NEW."holdKind" := CASE NEW."holdBy" WHEN 'owner' THEN 'voluntary' WHEN 'admin' THEN 'admin_suspension' WHEN 'system' THEN 'commercial_restriction' END;
      ELSIF NEW.status <> 'paused' THEN
        NEW."holdKind" := NULL;
      END IF;
      IF NEW."gymId" IS DISTINCT FROM OLD."gymId" THEN
        RAISE EXCEPTION 'LoyaltyCampaign: a campaign never moves to another gym' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status <> 'draft' THEN
        IF NEW."startsAt" IS DISTINCT FROM OLD."startsAt" THEN
          RAISE EXCEPTION 'LoyaltyCampaign: the start date is fixed once submitted' USING ERRCODE = 'P0001';
        END IF;
        IF NEW."endsAt" < OLD."endsAt" THEN
          RAISE EXCEPTION 'LoyaltyCampaign: the end date can only be extended once submitted' USING ERRCODE = 'P0001';
        END IF;
        IF NEW."endsAt" > OLD."endsAt" AND OLD.status IN ('closing', 'completed', 'cancelled') THEN
          RAISE EXCEPTION 'LoyaltyCampaign: an ended campaign cannot be extended' USING ERRCODE = 'P0001';
        END IF;
        IF NEW."inventoryTotal" < OLD."inventoryTotal" THEN
          RAISE EXCEPTION 'LoyaltyCampaign: inventory can only be increased once submitted' USING ERRCODE = 'P0001';
        END IF;
      END IF;
      IF OLD."attendanceCutoffAt" IS NOT NULL AND NEW."attendanceCutoffAt" IS DISTINCT FROM OLD."attendanceCutoffAt" THEN
        RAISE EXCEPTION 'LoyaltyCampaign: the attendance cut-off is fixed once set' USING ERRCODE = 'P0001';
      END IF;
      -- A scheduled campaign holding reservations is not cancelled outright: it closes first (D-R19).
      IF OLD.status = 'scheduled' AND NEW.status = 'cancelled' AND OLD."committedCount" > 0 THEN
        RAISE EXCEPTION 'LoyaltyCampaign: a campaign with reservations is cancelled through closing' USING ERRCODE = 'P0001';
      END IF;
      -- D-R19: a closing campaign is finalised only on a finished reconciliation run that covered its whole
      -- attendance window, started after the cut-off, and found nothing left to decide.
      IF OLD.status = 'closing' AND NEW.status IN ('completed', 'cancelled') THEN
        IF (OLD."endReason" = 'cancelled') <> (NEW.status = 'cancelled') THEN
          RAISE EXCEPTION 'LoyaltyCampaign: a % campaign cannot finalise as %', OLD."endReason", NEW.status USING ERRCODE = 'P0001';
        END IF;
        SELECT * INTO run FROM "LoyaltyReconcileRun" WHERE id = NEW."finaliseRunId";
        IF run.id IS NULL OR run."campaignId" IS DISTINCT FROM NEW.id OR run.status <> 'finished' OR NOT run.finalisable
           OR run."windowFrom" > NEW."startsAt" OR run."windowTo" < NEW."attendanceCutoffAt" OR run."startedAt" < NEW."attendanceCutoffAt" THEN
          RAISE EXCEPTION 'LoyaltyCampaign: finalisation needs a finished, finalisable reconciliation run covering the whole attendance window' USING ERRCODE = 'P0001';
        END IF;
        -- M4 (D-R24): the run's result must still be current. Anything relevant that changed since the run (late or
        -- re-statused attendance, new stamps, enrolments, completions, availability records, items) makes it stale.
        IF run."dryRun" OR run."sourceFingerprint" IS NULL OR run."sourceFingerprint" <> loyalty_campaign_fingerprint(NEW.id) THEN
          RAISE EXCEPTION 'LoyaltyCampaign: the reconciliation result is stale; reconcile again before finalising' USING ERRCODE = 'P0001';
        END IF;
        IF EXISTS (SELECT 1 FROM "LoyaltyReconcileItem" i WHERE i."campaignId" = NEW.id AND i.status = 'open') THEN
          RAISE EXCEPTION 'LoyaltyCampaign: open reconciliation items block finalisation' USING ERRCODE = 'P0001';
        END IF;
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`;

exports.up = async function up(knex) {
  await knex.schema.alterTable('LoyaltyReconcileRun', (t) => {
    t.text('scopeType').notNullable().defaultTo('campaign');
    t.text('gymId').references('id').inTable('Gym').onDelete('RESTRICT').onUpdate('CASCADE');
    t.boolean('dryRun').notNullable().defaultTo(false);
    t.text('reason');
    t.text('requestId');
    t.timestamp('heartbeatAt', { useTz: true });
    t.integer('passes').notNullable().defaultTo(0);
    t.text('sourceFingerprint');
    t.timestamp('watermarkAt', { useTz: true });
    t.index(['gymId', 'startedAt']);
    t.index(['status', 'heartbeatAt']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyReconcileRun" DROP CONSTRAINT loyaltyreconcilerun_trigger_check,
    ADD CONSTRAINT loyaltyreconcilerun_trigger_check CHECK ("trigger" IN (${list(NEW_TRIGGERS)})),
    ADD CONSTRAINT loyaltyreconcilerun_scope_check CHECK (("scopeType" = 'campaign' AND "campaignId" IS NOT NULL) OR ("scopeType" = 'gym' AND "gymId" IS NOT NULL AND "campaignId" IS NULL)),
    ADD CONSTRAINT loyaltyreconcilerun_fresh_check CHECK (NOT finalisable OR ("sourceFingerprint" IS NOT NULL AND NOT "dryRun" AND "scopeType" = 'campaign')),
    ADD CONSTRAINT loyaltyreconcilerun_preview_check CHECK (("trigger" = 'admin_preview') = "dryRun")`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltyreconcilerun_one_running_campaign_uq ON "LoyaltyReconcileRun" ("campaignId") WHERE status = 'running' AND NOT "dryRun" AND "scopeType" = 'campaign'`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltyreconcilerun_one_running_gym_uq ON "LoyaltyReconcileRun" ("gymId") WHERE status = 'running' AND NOT "dryRun" AND "scopeType" = 'gym'`);
  await knex.raw(FINGERPRINT);
  await knex.raw(M4_GUARD);
};

exports.down = async function down(knex) {
  const { rows } = await knex.raw(`SELECT count(*)::int AS n FROM "LoyaltyReconcileRun"
    WHERE "scopeType" <> 'campaign' OR "dryRun" OR "trigger" NOT IN (${list(M2_TRIGGERS)}) OR "sourceFingerprint" IS NOT NULL OR passes > 0`);
  if (rows[0].n) throw new Error(`loyalty-reconciliation down fails closed: ${rows[0].n} M4 reconciliation run(s) exist; Loyalty history is never dropped by a rollback`);
  await knex.raw(M2_GUARD);
  await knex.raw('DROP FUNCTION IF EXISTS loyalty_campaign_fingerprint(text)');
  await knex.raw('DROP INDEX IF EXISTS loyaltyreconcilerun_one_running_campaign_uq');
  await knex.raw('DROP INDEX IF EXISTS loyaltyreconcilerun_one_running_gym_uq');
  await knex.raw(`ALTER TABLE "LoyaltyReconcileRun" DROP CONSTRAINT loyaltyreconcilerun_trigger_check,
    DROP CONSTRAINT loyaltyreconcilerun_scope_check, DROP CONSTRAINT loyaltyreconcilerun_fresh_check, DROP CONSTRAINT loyaltyreconcilerun_preview_check,
    ADD CONSTRAINT loyaltyreconcilerun_trigger_check CHECK ("trigger" IN (${list(M2_TRIGGERS)}))`);
  await knex.schema.alterTable('LoyaltyReconcileRun', (t) => {
    t.dropIndex(['gymId', 'startedAt']);
    t.dropIndex(['status', 'heartbeatAt']);
    t.dropColumns('scopeType', 'gymId', 'dryRun', 'reason', 'requestId', 'heartbeatAt', 'passes', 'sourceFingerprint', 'watermarkAt');
  });
};

exports.RUN_TRIGGERS = NEW_TRIGGERS;
