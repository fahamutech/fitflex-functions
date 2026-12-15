// Partner monetisation · P5b remediation (owner instructions P5b 1 to 4, 2026-12-15; decisions P5B-D1, P5B-D2;
// docs/partner-usage-api.md, "P5b"). ADDITIVE ONLY. Financial rows stay TEST rows ("isTest" = true). Nothing is charged
// for real, deleted, archived, sent or restricted.
//
// Added
//   PartnerUsageDraftHold          a dispute on usage already on a DRAFT invoice holds that charge; a draft with an open
//                                  hold cannot be issued (database guard below), so a known-wrong invoice is never issued
//   PartnerUsageDraftCorrection    an approved correction on a draft (P5B-D1): the original charge is cancelled and leaves
//                                  the draft, a replacement charge for what remains joins it; before/after totals; append-only
//   PartnerUsageCaptureSwitchLog   every change of the database capture switch, with its own transaction time (the
//                                  documented capture boundary); append-only
//   PartnerUsageCaptureSwitch      + killed, killedBy, killReason: an immediate kill the server's sync cannot undo; resume
//                                  needs two people (usage_capture_resume)
//   PartnerUsageOutboxReplay       an approved replay of given-up outbox rows (usage_outbox_replay); append-only
//   PartnerUsageMonitorSetting     configurable thresholds (late-review age, BL-51); none set by default
//   PartnerUsageAlert              deduplicated alert records (BL-51); never sent anywhere
//   PartnerRetentionCategory       the seven record categories of P5b I2 §2; financial ones can never get a period
//   PartnerRetentionPolicy         versioned periods by category; no value = keep (no period is approved)
//   PartnerLegalHold               holds by category and/or account; placed and released by two people
//   PartnerRetentionManifest       an approved archival MANIFEST (P5B-D2): counts and a checksum; nothing moved or deleted
//   PartnerFinancialRequest kinds  + usage_capture_resume, usage_outbox_replay, retention_policy_set, legal_hold_place,
//                                    legal_hold_release, retention_archive_approve
// Guards
//   partner_invoice_dispute_guard  draft → issued refused while any of its charges has an open hold
//   partner_mass_delete_guard      a DELETE of more than 100 rows at once from the outbox or exception tables is refused
//                                  (accidental mass deletion); there is no deletion path in the application
//
// down: removes only what this migration added; refuses while requests of the new kinds exist.

const NEW_KINDS = ['usage_capture_resume', 'usage_outbox_replay', 'retention_policy_set', 'legal_hold_place', 'legal_hold_release', 'retention_archive_approve'];
const CATEGORIES = [
  ['observation_records', false, 'Observation records (P5b store)'],
  ['usage_events', true, 'Usage events and their allocations and ratings'],
  ['outbox_records', false, 'Capture outbox rows'],
  ['reconciliation_exceptions', false, 'Usage and provider reconciliation exceptions'],
  ['provider_cost_records', true, 'Provider cost ledger and statements'],
  ['disputes', true, 'Usage disputes and their corrections'],
  ['aggregate_statistics', false, 'Aggregated statistics'],
];
const testOnly = (t) => t.boolean('isTest').notNullable().defaultTo(true);
const ts = (t, name, nullable = true) => { const c = t.timestamp(name, { useTz: true }); return nullable ? c : c.notNullable(); };
const CODE = `'^[A-Za-z0-9_]{1,60}$'`;

exports.up = async function up(knex) {
  // ── Draft invoice disputes (P5B-D1) ───────────────────────────────────────
  await knex.schema.createTable('PartnerUsageDraftHold', (t) => {
    t.text('id').primary();
    t.text('disputeId').notNullable().unique().references('id').inTable('PartnerUsageDispute').onDelete('RESTRICT');
    t.text('chargeId').notNullable().references('id').inTable('PartnerCharge').onDelete('RESTRICT');
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('status').notNullable().defaultTo('open');                   // open | resolved
    t.text('resolution');                                               // corrected | rejected
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    ts(t, 'resolvedAt');
    testOnly(t);
    t.index(['chargeId', 'status']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageDraftHold" ADD CONSTRAINT partner_usage_draft_hold_ck CHECK ("isTest" = true
    AND status IN ('open','resolved') AND (status = 'open') = (resolution IS NULL) AND (status = 'open') = ("resolvedAt" IS NULL)
    AND (resolution IS NULL OR resolution IN ('corrected','rejected')))`);
  await knex.raw(`
    CREATE FUNCTION partner_usage_draft_hold_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'A dispute hold is never deleted: resolve it' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status <> 'open' OR NEW."disputeId" <> OLD."disputeId" OR NEW."chargeId" <> OLD."chargeId" OR NEW."billingAccountId" <> OLD."billingAccountId" OR NEW."isTest" <> OLD."isTest" THEN
        RAISE EXCEPTION 'A dispute hold is only resolved, once' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_usage_draft_hold_guard_trg BEFORE UPDATE OR DELETE ON "PartnerUsageDraftHold" FOR EACH ROW EXECUTE FUNCTION partner_usage_draft_hold_guard();

    CREATE FUNCTION partner_invoice_dispute_guard() RETURNS trigger AS $$
    BEGIN
      IF OLD.status = 'draft' AND NEW.status <> 'draft' AND EXISTS (
        SELECT 1 FROM "PartnerInvoiceLine" l JOIN "PartnerUsageDraftHold" h ON h."chargeId" = l."chargeId" AND h.status = 'open'
        WHERE l."invoiceId" = NEW.id) THEN
        RAISE EXCEPTION 'An invoice with disputed usage under review cannot be issued' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_invoice_dispute_guard_trg BEFORE UPDATE ON "PartnerInvoice" FOR EACH ROW EXECUTE FUNCTION partner_invoice_dispute_guard();
  `);
  await knex.schema.createTable('PartnerUsageDraftCorrection', (t) => {
    t.text('id').primary();
    t.text('disputeId').notNullable().unique().references('id').inTable('PartnerUsageDispute').onDelete('RESTRICT');
    t.text('invoiceId').notNullable().references('id').inTable('PartnerInvoice').onDelete('RESTRICT');
    t.text('originalChargeId').notNullable().unique().references('id').inTable('PartnerCharge').onDelete('RESTRICT');
    t.text('replacementChargeId').unique().references('id').inTable('PartnerCharge').onDelete('RESTRICT');
    t.decimal('correctedQty', 18, 3).notNullable();
    t.integer('quantityBefore').notNullable(); t.integer('quantityAfter').notNullable();
    t.bigInteger('chargeGrossBefore').notNullable(); t.bigInteger('chargeGrossAfter').notNullable();
    t.bigInteger('invoiceTotalBefore').notNullable(); t.bigInteger('invoiceTotalAfter').notNullable();
    t.text('requestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('approvedBy').notNullable();
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    testOnly(t);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageDraftCorrection" ADD CONSTRAINT partner_usage_draft_correction_ck CHECK ("isTest" = true
    AND "correctedQty" > 0 AND "quantityAfter" >= 0 AND "quantityAfter" < "quantityBefore" AND ("quantityAfter" = 0) = ("replacementChargeId" IS NULL))`);
  await knex.raw(`CREATE TRIGGER partner_usage_draft_correction_ao BEFORE UPDATE OR DELETE ON "PartnerUsageDraftCorrection" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();`);

  // ── Capture switch: kill, resume, history (P5b I2 §3) ─────────────────────
  await knex.schema.alterTable('PartnerUsageCaptureSwitch', (t) => {
    t.boolean('killed').notNullable().defaultTo(false);
    t.text('killedBy'); t.text('killReason');
  });
  await knex.schema.createTable('PartnerUsageCaptureSwitchLog', (t) => {
    t.bigIncrements('id').primary();
    t.boolean('enabled').notNullable(); t.boolean('killed').notNullable();
    t.text('changedBy');                                                // set by the application in fitflex.actor; null = sync
    ts(t, 'changedAt', false).defaultTo(knex.raw('clock_timestamp()'));
    t.bigInteger('txid').notNullable().defaultTo(knex.raw('txid_current()'));
  });
  await knex.raw(`
    CREATE FUNCTION partner_usage_capture_switch_log() RETURNS trigger AS $$
    BEGIN
      IF NEW.enabled IS DISTINCT FROM OLD.enabled OR NEW.killed IS DISTINCT FROM OLD.killed THEN
        INSERT INTO "PartnerUsageCaptureSwitchLog" (enabled, killed, "changedBy") VALUES (NEW.enabled, NEW.killed, NULLIF(current_setting('fitflex.actor', true), ''));
      END IF;
      RETURN NULL;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_usage_capture_switch_log_trg AFTER UPDATE ON "PartnerUsageCaptureSwitch" FOR EACH ROW EXECUTE FUNCTION partner_usage_capture_switch_log();
    CREATE TRIGGER partner_usage_capture_switch_log_ao BEFORE UPDATE OR DELETE ON "PartnerUsageCaptureSwitchLog" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();
  `);
  // The source triggers capture only while the switch is on AND not killed.
  const fns = (await knex.raw(`SELECT p.proname, pg_get_functiondef(p.oid) AS def FROM pg_proc p WHERE p.proname LIKE 'partner_usage_capture\\_%' AND p.proname <> 'partner_usage_capture_switch_log'`)).rows;
  if (fns.length !== 4) throw new Error(`expected 4 capture trigger functions, found ${fns.length}`);
  for (const f of fns) {
    const needle = `WHERE id = 'capture' AND enabled)`;
    if (!f.def.includes(needle)) throw new Error(`capture function ${f.proname} has an unexpected body`);
    await knex.raw(f.def.replace(needle, `WHERE id = 'capture' AND enabled AND NOT killed)`));
  }

  await knex.schema.createTable('PartnerUsageOutboxReplay', (t) => {
    t.text('id').primary();
    t.specificType('outboxIds', 'bigint[]').notNullable();
    t.text('requestId').notNullable().references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('requestedBy').notNullable(); t.text('approvedBy').notNullable();
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
  });
  await knex.raw(`CREATE TRIGGER partner_usage_outbox_replay_ao BEFORE UPDATE OR DELETE ON "PartnerUsageOutboxReplay" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();`);

  // ── Monitoring (BL-51) ────────────────────────────────────────────────────
  await knex.schema.createTable('PartnerUsageMonitorSetting', (t) => {
    t.text('key').primary();                                            // late_review_age
    t.specificType('thresholdDays', 'integer[]').notNullable();
    t.text('updatedBy').notNullable();
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
  });
  await knex.raw(`ALTER TABLE "PartnerUsageMonitorSetting" ADD CONSTRAINT partner_usage_monitor_setting_ck CHECK (key IN ('late_review_age')
    AND cardinality("thresholdDays") BETWEEN 1 AND 5 AND 1 <= ALL ("thresholdDays") AND 365 >= ALL ("thresholdDays"))`);
  await knex.schema.createTable('PartnerUsageAlert', (t) => {
    t.text('id').primary();
    t.text('kind').notNullable();                                       // late_review_age
    t.text('refType').notNullable(); t.text('refId').notNullable();
    t.text('billingAccountId').references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.integer('thresholdDays').notNullable();
    t.integer('ageDays').notNullable();
    t.text('dedupeKey').notNullable().unique();
    ts(t, 'raisedAt', false).defaultTo(knex.fn.now());
    ts(t, 'acknowledgedAt'); t.text('acknowledgedBy');
    ts(t, 'closedAt'); t.text('closedReason');                          // the review was decided
    testOnly(t);
    t.index(['kind', 'closedAt']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageAlert" ADD CONSTRAINT partner_usage_alert_ck CHECK ("isTest" = true AND kind ~ ${CODE}
    AND "thresholdDays" > 0 AND "ageDays" >= "thresholdDays" AND ("closedReason" IS NULL OR "closedReason" ~ ${CODE}))`);

  // ── Retention (BL-52, P5B-D2) ─────────────────────────────────────────────
  await knex.schema.createTable('PartnerRetentionCategory', (t) => {
    t.text('key').primary();
    t.boolean('financial').notNullable();
    t.text('label').notNullable();
  });
  await knex('PartnerRetentionCategory').insert(CATEGORIES.map(([key, financial, label]) => ({ key, financial, label })));
  await knex.raw(`CREATE TRIGGER partner_retention_category_ao BEFORE UPDATE OR DELETE ON "PartnerRetentionCategory" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();`);
  await knex.schema.createTable('PartnerRetentionPolicy', (t) => {
    t.text('id').primary();
    t.text('category').notNullable().references('key').inTable('PartnerRetentionCategory').onDelete('RESTRICT');
    t.integer('version').notNullable();
    t.integer('retainDays');                                            // null = keep (no period approved)
    t.integer('archiveAfterDays');                                      // null = no archival manifest suggested
    t.text('legalBasisRef');                                            // a reference to counsel's approval; free text, no personal data
    t.text('requestId').notNullable().references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('approvedBy').notNullable();
    ts(t, 'effectiveFrom', false).defaultTo(knex.fn.now());
    ts(t, 'effectiveTo');
    t.unique(['category', 'version']);
  });
  await knex.raw(`ALTER TABLE "PartnerRetentionPolicy" ADD CONSTRAINT partner_retention_policy_ck CHECK (
    ("retainDays" IS NULL OR "retainDays" BETWEEN 30 AND 3650) AND ("archiveAfterDays" IS NULL OR "archiveAfterDays" BETWEEN 30 AND 3650)
    AND ("retainDays" IS NULL OR "archiveAfterDays" IS NULL OR "archiveAfterDays" <= "retainDays"))`);
  await knex.raw(`
    CREATE FUNCTION partner_retention_policy_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'Retention policies are never deleted' USING ERRCODE = 'P0001';
      END IF;
      IF TG_OP = 'UPDATE' THEN
        IF OLD."effectiveTo" IS NOT NULL OR (NEW.category, NEW.version, NEW."retainDays", NEW."archiveAfterDays", NEW."requestId", NEW."effectiveFrom")
           IS DISTINCT FROM (OLD.category, OLD.version, OLD."retainDays", OLD."archiveAfterDays", OLD."requestId", OLD."effectiveFrom") THEN
          RAISE EXCEPTION 'A retention policy version only ends' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END IF;
      IF NEW."retainDays" IS NOT NULL AND (SELECT financial FROM "PartnerRetentionCategory" WHERE key = NEW.category) THEN
        RAISE EXCEPTION 'Financial records are preserved: no retention period can be set' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_retention_policy_guard_trg BEFORE INSERT OR UPDATE OR DELETE ON "PartnerRetentionPolicy" FOR EACH ROW EXECUTE FUNCTION partner_retention_policy_guard();
  `);
  await knex.schema.createTable('PartnerLegalHold', (t) => {
    t.text('id').primary();
    t.text('category').references('key').inTable('PartnerRetentionCategory').onDelete('RESTRICT');   // null = every category
    t.text('billingAccountId').references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT'); // null = every account
    t.text('reasonCode').notNullable();                                 // litigation | regulator | audit | dispute | other
    t.text('reference');                                                // a case or matter reference, no personal data
    t.text('requestId').notNullable().references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('placedBy').notNullable();
    ts(t, 'placedAt', false).defaultTo(knex.fn.now());
    ts(t, 'releasedAt'); t.text('releasedBy');
    t.text('releaseRequestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
  });
  await knex.raw(`ALTER TABLE "PartnerLegalHold" ADD CONSTRAINT partner_legal_hold_ck CHECK ("reasonCode" IN ('litigation','regulator','audit','dispute','other')
    AND ("releasedAt" IS NULL) = ("releasedBy" IS NULL) AND ("releasedAt" IS NULL) = ("releaseRequestId" IS NULL))`);
  await knex.raw(`
    CREATE FUNCTION partner_legal_hold_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'A legal hold is never deleted: release it' USING ERRCODE = 'P0001';
      END IF;
      IF OLD."releasedAt" IS NOT NULL OR (NEW.category, NEW."billingAccountId", NEW."reasonCode", NEW.reference, NEW."requestId", NEW."placedBy", NEW."placedAt")
         IS DISTINCT FROM (OLD.category, OLD."billingAccountId", OLD."reasonCode", OLD.reference, OLD."requestId", OLD."placedBy", OLD."placedAt") THEN
        RAISE EXCEPTION 'A legal hold is only released, once' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_legal_hold_guard_trg BEFORE UPDATE OR DELETE ON "PartnerLegalHold" FOR EACH ROW EXECUTE FUNCTION partner_legal_hold_guard();
  `);
  await knex.schema.createTable('PartnerRetentionManifest', (t) => {
    t.text('id').primary();
    t.text('category').notNullable().references('key').inTable('PartnerRetentionCategory').onDelete('RESTRICT');
    t.text('policyId').notNullable().references('id').inTable('PartnerRetentionPolicy').onDelete('RESTRICT');
    ts(t, 'cutoff', false);
    t.integer('eligibleCount').notNullable(); t.integer('heldCount').notNullable();
    t.text('checksum').notNullable();                                   // sha256 of the eligible ids, sorted
    t.text('requestId').notNullable().references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('requestedBy').notNullable(); t.text('approvedBy').notNullable();
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
  });
  await knex.raw(`ALTER TABLE "PartnerRetentionManifest" ADD CONSTRAINT partner_retention_manifest_ck CHECK ("eligibleCount" >= 0 AND "heldCount" >= 0 AND checksum ~ '^[0-9a-f]{64}$')`);
  await knex.raw(`CREATE TRIGGER partner_retention_manifest_ao BEFORE UPDATE OR DELETE ON "PartnerRetentionManifest" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();`);

  // ── Mass deletion guard ───────────────────────────────────────────────────
  await knex.raw(`
    CREATE FUNCTION partner_mass_delete_guard() RETURNS trigger AS $$
    DECLARE c bigint;
    BEGIN
      IF partner_commercial_ci_bypass() THEN RETURN NULL; END IF;
      SELECT count(*) INTO c FROM gone;
      IF c > 100 THEN RAISE EXCEPTION 'Refused: % rows deleted at once from %', c, TG_TABLE_NAME USING ERRCODE = 'P0001'; END IF;
      RETURN NULL;
    END $$ LANGUAGE plpgsql;
  `);
  for (const table of ['PartnerUsageOutbox', 'PartnerUsageException', 'PartnerCostReconciliationItem', 'PartnerUsageAlert']) {
    await knex.raw(`CREATE TRIGGER partner_mass_delete_guard_trg AFTER DELETE ON "${table}" REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION partner_mass_delete_guard()`);
  }

  // ── Request kinds ─────────────────────────────────────────────────────────
  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map(m => m[1]);
  if (!kinds.includes('cost_rate_publish')) throw new Error('partner_fin_request_kind_ck: P5a kinds not found');
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${[...kinds, ...NEW_KINDS].map(k => `'${k}'`).join(', ')}))`);
};

exports.down = async function down(knex) {
  const used = (await knex('PartnerFinancialRequest').whereIn('kind', NEW_KINDS).count({ c: '*' }).first())?.c;
  if (Number(used) > 0) throw new Error(`Rollback refused: ${used} request(s) of kinds ${NEW_KINDS.join(', ')} exist. Keep the migration, or export and remove them deliberately first (owner decision).`);
  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map(m => m[1]).filter(k => !NEW_KINDS.includes(k));
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${kinds.map(k => `'${k}'`).join(', ')}))`);
  for (const table of ['PartnerUsageOutbox', 'PartnerUsageException', 'PartnerCostReconciliationItem', 'PartnerUsageAlert']) {
    await knex.raw(`DROP TRIGGER IF EXISTS partner_mass_delete_guard_trg ON "${table}"`);
  }
  await knex.raw('DROP FUNCTION IF EXISTS partner_mass_delete_guard()');
  const fns = (await knex.raw(`SELECT p.proname, pg_get_functiondef(p.oid) AS def FROM pg_proc p WHERE p.proname LIKE 'partner_usage_capture\\_%' AND p.proname <> 'partner_usage_capture_switch_log'`)).rows;
  for (const f of fns) await knex.raw(f.def.replace(`WHERE id = 'capture' AND enabled AND NOT killed)`, `WHERE id = 'capture' AND enabled)`));
  await knex.raw('DROP TRIGGER IF EXISTS partner_invoice_dispute_guard_trg ON "PartnerInvoice"');
  await knex.raw('DROP FUNCTION IF EXISTS partner_invoice_dispute_guard()');
  await knex.raw('DROP TRIGGER IF EXISTS partner_usage_capture_switch_log_trg ON "PartnerUsageCaptureSwitch"');
  for (const t of ['PartnerRetentionManifest', 'PartnerLegalHold', 'PartnerRetentionPolicy', 'PartnerRetentionCategory', 'PartnerUsageAlert', 'PartnerUsageMonitorSetting',
    'PartnerUsageOutboxReplay', 'PartnerUsageCaptureSwitchLog', 'PartnerUsageDraftCorrection', 'PartnerUsageDraftHold']) {
    await knex.schema.dropTableIfExists(t);
  }
  for (const f of ['partner_legal_hold_guard', 'partner_retention_policy_guard', 'partner_usage_capture_switch_log', 'partner_usage_draft_hold_guard']) await knex.raw(`DROP FUNCTION IF EXISTS ${f}()`);
  await knex.schema.alterTable('PartnerUsageCaptureSwitch', (t) => { t.dropColumn('killReason'); t.dropColumn('killedBy'); t.dropColumn('killed'); });
};
