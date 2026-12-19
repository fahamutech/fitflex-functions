// Partner monetisation · P5a commercial integrity and technical hardening (owner instructions 1 to 4, 2026-12-15;
// docs/partner-usage-api.md, "P5a"). ADDITIVE ONLY. Every financial or consumption row stays a TEST row ("isTest" = true).
// Nothing is charged for real, collected, refunded or restricted.
//
// Added
//   PartnerUsageOutbox            durable capture: one row per qualifying state change of a source record, written by a
//                                 database trigger IN THE SOURCE'S OWN TRANSACTION (a committed operation always has its
//                                 row; a rolled-back one never does). Claimed with SKIP LOCKED, retried with back-off.
//   PartnerUsageCaptureSwitch     one row; the triggers write nothing unless it is on. The usage job keeps it equal to
//                                 PARTNER_USAGE && PARTNER_USAGE_ADAPTERS, so a server with the switches off captures nothing.
//   PartnerUsageLateReview        a verified event whose own month is already closed waits here for a second person
//                                 (owner decision P5A-D1); the closed month is never changed
//   PartnerUsageCorrectionCredit  what an accepted correction gave back on an invoice: credit note (reduce balance) or
//                                 account credit, by invoice state (owner decision P5A-D2); capped per charge
//
// Changed
//   PartnerUsageEvent             entitlementPeriodId (the month the usage belongs to: allowance, pack, rate and plan of
//                                 that month), providerUnits + providerUnitsBasis (e.g. SMS segments, estimated or
//                                 provider-confirmed), deliveryStatus (delivery is not consumption: P4C-D3), attempts
//   PartnerUsageAllocation        entitlementPeriodId (allowance use is counted in the month the usage belongs to)
//   PartnerUsageRating            append-only amounts: a re-rating voids the old row and adds a new one (supersedesId);
//                                 one live rating per allocation (partial unique index)
//   PartnerUsageOverageAuthorization  includesTax (gross by default, owner policy 2026-12-15), revocation
//   PartnerFinancialRequest       kinds + usage_late_review, usage_held_release
//
// Triggers on source tables (CommunicationMessage, CommunicationCampaign, VendorImportRow, PartnerAddOnInstance): AFTER
// INSERT OR UPDATE, one cheap condition, then one primary-key read of the switch. They store ids and a state code only.
//
// down: removes only what this migration added. NEVER run it where real commercial records exist.

const CODE = `'^[A-Za-z0-9_]{1,60}$'`;
const NEW_KINDS = ['usage_late_review', 'usage_held_release'];
const testOnly = (t) => t.boolean('isTest').notNullable().defaultTo(true);
const ts = (t, name, nullable = true) => { const c = t.timestamp(name, { useTz: true }); return nullable ? c : c.notNullable(); };

// The P4c event guard, extended: the new columns are set once (deliveryStatus and attempts may change).
const EVENT_GUARD = (extra) => `
  CREATE OR REPLACE FUNCTION partner_usage_event_guard() RETURNS trigger AS $$
  DECLARE rank_old int; rank_new int;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
      RAISE EXCEPTION 'Consumption events are never deleted: record a correction' USING ERRCODE = 'P0001';
    END IF;
    IF NEW."idempotencyKey" <> OLD."idempotencyKey" OR NEW."billingAccountId" <> OLD."billingAccountId" OR NEW."meterId" <> OLD."meterId"
      OR NEW."meterVersionId" <> OLD."meterVersionId" OR NEW."sourceSystem" <> OLD."sourceSystem" OR NEW."sourceEventId" <> OLD."sourceEventId"
      OR NEW.quantity <> OLD.quantity OR NEW.unit <> OLD.unit OR NEW."occurredAt" <> OLD."occurredAt" OR NEW."partnerType" <> OLD."partnerType"
      OR NEW."correctsEventId" IS DISTINCT FROM OLD."correctsEventId" OR NEW."recordedAt" <> OLD."recordedAt" OR NEW."isTest" <> OLD."isTest"
      OR (OLD."periodId" IS NOT NULL AND NEW."periodId" IS DISTINCT FROM OLD."periodId")${extra} THEN
      RAISE EXCEPTION 'A consumption event cannot be changed: record a correction' USING ERRCODE = 'P0001';
    END IF;
    rank_old := CASE OLD.status WHEN 'attempted' THEN 0 WHEN 'pending_confirmation' THEN 1 ELSE 2 END;
    rank_new := CASE NEW.status WHEN 'attempted' THEN 0 WHEN 'pending_confirmation' THEN 1 ELSE 2 END;
    IF rank_new < rank_old OR (rank_old = 2 AND NEW.status <> OLD.status) THEN
      RAISE EXCEPTION 'A consumption event status only moves forward' USING ERRCODE = 'P0001';
    END IF;
    IF OLD."confirmedAt" IS NOT NULL AND NEW."confirmedAt" IS DISTINCT FROM OLD."confirmedAt" THEN
      RAISE EXCEPTION 'A confirmation is recorded once' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END $$ LANGUAGE plpgsql;`;
const EVENT_GUARD_P5A = `
      OR (OLD."entitlementPeriodId" IS NOT NULL AND NEW."entitlementPeriodId" IS DISTINCT FROM OLD."entitlementPeriodId")
      OR (OLD."providerUnitsBasis" = 'provider_confirmed' AND (NEW."providerUnits" IS DISTINCT FROM OLD."providerUnits" OR NEW."providerUnitsBasis" IS DISTINCT FROM OLD."providerUnitsBasis"))`;

// Source triggers. Each writes (source, sourceId, state) once; repeats are ignored by the unique key.
const SOURCES = [
  ['communication_messages', 'CommunicationMessage', `NEW."senderType" = 'gym' AND NEW.status IN ('sent','delivered','opened','clicked','failed')
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status)`, `CASE WHEN NEW.status = 'failed' THEN 'failed' ELSE 'done' END`],
  ['communication_campaigns', 'CommunicationCampaign', `NEW."senderType" = 'gym' AND NEW.category = 'marketing' AND NEW."sentAt" IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD."sentAt" IS NULL)`, `'sent'`],
  ['vendor_import_rows', 'VendorImportRow', `NEW."applyState" = 'applied' AND NEW."appliedAt" IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD."applyState" IS DISTINCT FROM NEW."applyState")`, `'applied'`],
  ['delivered_services', 'PartnerAddOnInstance', `NEW."fulfilmentStatus" = 'delivered' AND NEW."fulfilledAt" IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD."fulfilmentStatus" IS DISTINCT FROM NEW."fulfilmentStatus")`, `'delivered'`],
];

exports.up = async function up(knex) {
  // ── Ledger columns ────────────────────────────────────────────────────────
  await knex.schema.alterTable('PartnerUsageEvent', (t) => {
    t.text('entitlementPeriodId').references('id').inTable('PartnerUsagePeriod').onDelete('RESTRICT');
    t.decimal('providerUnits', 18, 3);                                   // e.g. SMS segments; never the message text
    t.text('providerUnitsBasis');                                        // estimated_gsm7 | estimated_ucs2 | provider_confirmed | not_applicable
    t.text('deliveryStatus');                                            // unknown | pending | delivered | undelivered (delivery is not consumption)
    t.integer('attempts');                                               // send attempts at the source (retries)
  });
  await knex.raw(`ALTER TABLE "PartnerUsageEvent" ADD CONSTRAINT partner_usage_event_p5a_ck CHECK (
    ("providerUnits" IS NULL OR "providerUnits" >= 0)
    AND ("providerUnitsBasis" IS NULL OR "providerUnitsBasis" IN ('estimated_gsm7','estimated_ucs2','provider_confirmed','not_applicable'))
    AND ("deliveryStatus" IS NULL OR "deliveryStatus" IN ('unknown','pending','delivered','undelivered'))
    AND (attempts IS NULL OR attempts >= 0))`);
  await knex.raw(EVENT_GUARD(EVENT_GUARD_P5A));
  await knex.schema.alterTable('PartnerUsageAllocation', (t) => {
    t.text('entitlementPeriodId').references('id').inTable('PartnerUsagePeriod').onDelete('RESTRICT');
    t.index(['billingAccountId', 'meterId', 'entitlementPeriodId', 'funding']);
  });

  // ── Ratings: amounts never change; a re-rating is a new row ───────────────
  await knex.schema.alterTable('PartnerUsageRating', (t) => {
    t.dropUnique(['allocationId']);
    t.text('supersedesId').references('id').inTable('PartnerUsageRating').onDelete('RESTRICT');
    t.text('voidReason');
  });
  await knex.raw(`CREATE UNIQUE INDEX partner_usage_rating_live_uq ON "PartnerUsageRating" ("allocationId") WHERE status <> 'void'`);
  await knex.raw(`ALTER TABLE "PartnerUsageRating" ADD CONSTRAINT partner_usage_rating_p5a_ck CHECK ("voidReason" IS NULL OR "voidReason" ~ ${CODE})`);
  await knex.raw(`
    CREATE FUNCTION partner_usage_rating_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'Ratings are never deleted: void them' USING ERRCODE = 'P0001';
      END IF;
      IF NEW."allocationId" <> OLD."allocationId" OR NEW."eventId" <> OLD."eventId" OR NEW."billingAccountId" <> OLD."billingAccountId"
        OR NEW."meterId" <> OLD."meterId" OR NEW."rateVersionId" <> OLD."rateVersionId" OR NEW."periodId" <> OLD."periodId"
        OR NEW."allocatedQty" <> OLD."allocatedQty" OR NEW."billableQty" <> OLD."billableQty" OR NEW."unitPriceTzs" <> OLD."unitPriceTzs"
        OR NEW."amountTzs" <> OLD."amountTzs" OR NEW."discountPercent" <> OLD."discountPercent" OR NEW."sourceKey" <> OLD."sourceKey"
        OR NEW."supersedesId" IS DISTINCT FROM OLD."supersedesId" OR NEW."ratedAt" <> OLD."ratedAt" OR NEW."isTest" <> OLD."isTest" THEN
        RAISE EXCEPTION 'A rating cannot be changed: void it and rate again' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status IN ('invoiced','void') AND NEW.status <> OLD.status THEN
        RAISE EXCEPTION 'An invoiced or void rating keeps its status' USING ERRCODE = 'P0001';
      END IF;
      IF OLD."chargeId" IS NOT NULL AND NEW."chargeId" IS DISTINCT FROM OLD."chargeId" THEN
        RAISE EXCEPTION 'A rating keeps its charge' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_usage_rating_guard_trg BEFORE UPDATE OR DELETE ON "PartnerUsageRating" FOR EACH ROW EXECUTE FUNCTION partner_usage_rating_guard();
  `);

  // ── Spending authorisation ────────────────────────────────────────────────
  await knex.schema.alterTable('PartnerUsageOverageAuthorization', (t) => {
    t.boolean('includesTax').notNullable().defaultTo(true);
    ts(t, 'revokedAt'); t.text('revokedBy');
    t.text('revokeRequestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
  });
  await knex.raw(`ALTER TABLE "PartnerUsageOverageAuthorization" ADD CONSTRAINT partner_usage_overage_revoke_ck CHECK (
    (status = 'revoked') = ("revokedAt" IS NOT NULL) AND (status <> 'revoked' OR ("revokedBy" IS NOT NULL AND "revokeRequestId" IS NOT NULL)))`);
  // An authorisation never changes except to be revoked, once.
  await knex.raw(`
    CREATE FUNCTION partner_usage_overage_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'An overage authorisation is never deleted: revoke it' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status <> 'active' OR NEW.status <> 'revoked' OR NEW."capTzs" <> OLD."capTzs" OR NEW."startsAt" <> OLD."startsAt"
        OR NEW."expiresAt" <> OLD."expiresAt" OR NEW."meterId" IS DISTINCT FROM OLD."meterId" OR NEW."billingAccountId" <> OLD."billingAccountId"
        OR NEW."includesTax" <> OLD."includesTax" OR NEW."partnerReference" <> OLD."partnerReference" THEN
        RAISE EXCEPTION 'An overage authorisation can only be revoked' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_usage_overage_guard_trg BEFORE UPDATE OR DELETE ON "PartnerUsageOverageAuthorization" FOR EACH ROW EXECUTE FUNCTION partner_usage_overage_guard();
  `);

  // ── Late events (P5A-D1) ──────────────────────────────────────────────────
  await knex.schema.createTable('PartnerUsageLateReview', (t) => {
    t.text('id').primary();
    t.text('eventId').notNullable().unique().references('id').inTable('PartnerUsageEvent').onDelete('RESTRICT');
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('meterId').notNullable().references('id').inTable('PartnerUsageMeter').onDelete('RESTRICT');
    t.text('entitlementPeriodId').notNullable().references('id').inTable('PartnerUsagePeriod').onDelete('RESTRICT');
    t.text('status').notNullable().defaultTo('pending');                // pending | approved | rejected
    t.text('requestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('decidedBy'); ts(t, 'decidedAt');
    t.text('note');
    t.jsonb('outcome');                                                 // allocation summary: counts and codes only
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.index(['status', 'createdAt']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageLateReview" ADD CONSTRAINT partner_usage_late_review_ck CHECK ("isTest" = true
    AND status IN ('pending','approved','rejected') AND (status = 'pending') = ("decidedAt" IS NULL))`);

  // ── Corrections on invoices (P5A-D2) ──────────────────────────────────────
  await knex.schema.createTable('PartnerUsageCorrectionCredit', (t) => {
    t.text('id').primary();
    t.text('disputeId').notNullable().references('id').inTable('PartnerUsageDispute').onDelete('RESTRICT');
    t.text('ratingId').notNullable().references('id').inTable('PartnerUsageRating').onDelete('RESTRICT');
    t.text('chargeId').notNullable().references('id').inTable('PartnerCharge').onDelete('RESTRICT');
    t.text('invoiceId').notNullable().references('id').inTable('PartnerInvoice').onDelete('RESTRICT');
    t.text('disposition').notNullable();                                // reduce_balance | account_credit
    t.bigInteger('totalTzs').notNullable();                             // tax-inclusive amount given back
    t.text('creditNoteId').references('id').inTable('PartnerCreditNote').onDelete('RESTRICT');
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.unique(['disputeId', 'ratingId', 'disposition']);
    t.index(['chargeId']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageCorrectionCredit" ADD CONSTRAINT partner_usage_correction_credit_ck CHECK ("isTest" = true
    AND disposition IN ('reduce_balance','account_credit') AND "totalTzs" > 0)`);
  await knex.raw(`CREATE TRIGGER partner_usage_correction_credit_ao BEFORE UPDATE OR DELETE ON "PartnerUsageCorrectionCredit" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();`);

  // ── Durable capture: outbox and switch ────────────────────────────────────
  await knex.schema.createTable('PartnerUsageCaptureSwitch', (t) => {
    t.text('id').primary();
    t.boolean('enabled').notNullable().defaultTo(false);
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
  });
  await knex.raw(`ALTER TABLE "PartnerUsageCaptureSwitch" ADD CONSTRAINT partner_usage_capture_switch_ck CHECK (id = 'capture')`);
  await knex('PartnerUsageCaptureSwitch').insert({ id: 'capture', enabled: false });
  await knex.schema.createTable('PartnerUsageOutbox', (t) => {
    t.bigIncrements('id').primary();
    t.text('source').notNullable();                                     // adapter name
    t.text('sourceId').notNullable();
    t.text('state').notNullable();                                      // done | failed | sent | applied | delivered
    ts(t, 'capturedAt', false).defaultTo(knex.fn.now());
    ts(t, 'claimedAt'); t.text('claimedBy');
    t.integer('attempts').notNullable().defaultTo(0);
    ts(t, 'nextAttemptAt', false).defaultTo(knex.fn.now());
    ts(t, 'doneAt');
    t.text('outcome');                                                  // recorded | repeat | no_account | skipped | source_missing | gave_up
    t.text('lastError');                                                // code only
    t.unique(['source', 'sourceId', 'state']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageOutbox" ADD CONSTRAINT partner_usage_outbox_ck CHECK (source ~ ${CODE} AND state ~ ${CODE}
    AND attempts >= 0 AND ("lastError" IS NULL OR "lastError" ~ ${CODE}) AND (outcome IS NULL OR outcome ~ ${CODE}) AND (("doneAt" IS NULL) = (outcome IS NULL)))`);
  await knex.raw(`CREATE INDEX partner_usage_outbox_due_idx ON "PartnerUsageOutbox" ("nextAttemptAt") WHERE "doneAt" IS NULL`);
  for (const [source, table, cond, state] of SOURCES) {
    await knex.raw(`
      CREATE FUNCTION partner_usage_capture_${source}() RETURNS trigger AS $$
      BEGIN
        IF ${cond} THEN
          IF EXISTS (SELECT 1 FROM "PartnerUsageCaptureSwitch" WHERE id = 'capture' AND enabled) THEN
            INSERT INTO "PartnerUsageOutbox" (source, "sourceId", state) VALUES ('${source}', NEW.id, ${state}) ON CONFLICT DO NOTHING;
          END IF;
        END IF;
        RETURN NULL;
      END $$ LANGUAGE plpgsql;
      CREATE TRIGGER partner_usage_capture_${source}_trg AFTER INSERT OR UPDATE ON "${table}" FOR EACH ROW EXECUTE FUNCTION partner_usage_capture_${source}();
    `);
  }

  // ── Request kinds ─────────────────────────────────────────────────────────
  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map(m => m[1]);
  if (!kinds.includes('usage_correction')) throw new Error('partner_fin_request_kind_ck: P4c kinds not found');
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${[...kinds, ...NEW_KINDS].map(k => `'${k}'`).join(', ')}))`);
};

exports.down = async function down(knex) {
  // Approval history is append-only: never delete it to make a rollback fit. Stop, with a clear reason, before changing anything.
  const used = (await knex('PartnerFinancialRequest').whereIn('kind', NEW_KINDS).count({ c: '*' }).first())?.c;
  if (Number(used) > 0) throw new Error(`Rollback refused: ${used} request(s) of kinds ${NEW_KINDS.join(', ')} exist. Keep the migration, or export and remove them deliberately first (owner decision).`);
  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map(m => m[1]).filter(k => !NEW_KINDS.includes(k));
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${kinds.map(k => `'${k}'`).join(', ')}))`);
  for (const [source, table] of SOURCES) {
    await knex.raw(`DROP TRIGGER IF EXISTS partner_usage_capture_${source}_trg ON "${table}"`);
    await knex.raw(`DROP FUNCTION IF EXISTS partner_usage_capture_${source}()`);
  }
  for (const t of ['PartnerUsageOutbox', 'PartnerUsageCaptureSwitch', 'PartnerUsageCorrectionCredit', 'PartnerUsageLateReview']) await knex.schema.dropTableIfExists(t);
  await knex.raw('DROP TRIGGER IF EXISTS partner_usage_overage_guard_trg ON "PartnerUsageOverageAuthorization"');
  await knex.raw('DROP FUNCTION IF EXISTS partner_usage_overage_guard()');
  await knex.raw('ALTER TABLE "PartnerUsageOverageAuthorization" DROP CONSTRAINT IF EXISTS partner_usage_overage_revoke_ck');
  await knex.schema.alterTable('PartnerUsageOverageAuthorization', (t) => { t.dropColumn('revokeRequestId'); t.dropColumn('revokedBy'); t.dropColumn('revokedAt'); t.dropColumn('includesTax'); });
  await knex.raw('DROP TRIGGER IF EXISTS partner_usage_rating_guard_trg ON "PartnerUsageRating"');
  await knex.raw('DROP FUNCTION IF EXISTS partner_usage_rating_guard()');
  await knex.raw('ALTER TABLE "PartnerUsageRating" DROP CONSTRAINT IF EXISTS partner_usage_rating_p5a_ck');
  await knex.raw('DROP INDEX IF EXISTS partner_usage_rating_live_uq');
  await knex.schema.alterTable('PartnerUsageRating', (t) => { t.dropColumn('voidReason'); t.dropColumn('supersedesId'); t.unique(['allocationId']); });
  await knex.schema.alterTable('PartnerUsageAllocation', (t) => { t.dropIndex(['billingAccountId', 'meterId', 'entitlementPeriodId', 'funding']); t.dropColumn('entitlementPeriodId'); });
  await knex.raw(EVENT_GUARD(''));
  await knex.raw('ALTER TABLE "PartnerUsageEvent" DROP CONSTRAINT IF EXISTS partner_usage_event_p5a_ck');
  await knex.schema.alterTable('PartnerUsageEvent', (t) => { t.dropColumn('attempts'); t.dropColumn('deliveryStatus'); t.dropColumn('providerUnitsBasis'); t.dropColumn('providerUnits'); t.dropColumn('entitlementPeriodId'); });
};
