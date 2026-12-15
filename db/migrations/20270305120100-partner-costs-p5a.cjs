// Partner monetisation · P5a service-cost registry, provider cost reconciliation and margin (BL-43; owner instruction 3
// of 4, 2026-12-15; docs/partner-usage-api.md, "P5a costs"). ADDITIVE ONLY. Every row is a TEST row ("isTest" = true).
//
// No real provider tariff is assumed or written here: the tables start EMPTY. Rates are entered as drafts and published by
// a second person; an approved rate version never changes (it can only be given an end date, or retired). Provider
// statements are entered as test fixtures (no provider is called) and keep references and amounts only: never a raw
// provider payload, a phone number, an e-mail address or a credential.
//
// Added
//   PartnerCostProvider            a provider of a service FitFlex pays for (SMS gateway, WhatsApp BSP, push, ...)
//   PartnerCostService             one billable service of a provider, optionally tied to a usage meter, with its unit and
//                                  pricing category
//   PartnerCostRateVersion         versioned estimated unit cost of a service (draft → approved → retired); approved rows
//                                  are immutable except for a one-time end date
//   PartnerCostEvent               append-only cost ledger: estimates (from the usage ledger and an approved rate), actuals
//                                  (from a reconciled statement line) and corrections (approved by two people)
//   PartnerCostStatement(+Line)    a provider statement entered as a TEST fixture: references, quantities and amounts only
//   PartnerCostReconciliation(+Item)  one run comparing statements, cost events, the usage ledger and operational events;
//                                  each difference is an item that only a two-person request resolves
//   PartnerFinancialRequest        kinds + cost_rate_publish, cost_rate_retire, cost_reconciliation_resolve
//
// down: removes only what this migration added. NEVER run it where real cost records exist.
const NEW_KINDS = ['cost_rate_publish', 'cost_rate_retire', 'cost_reconciliation_resolve'];
const ITEM_KINDS = ['missing_provider_cost', 'missing_source_event', 'quantity_mismatch', 'unexpected_charge', 'duplicate_charge',
  'failed_but_billed', 'accepted_undelivered', 'cost_difference', 'unverified_tariff'];
const CATEGORIES = ['included', 'pack', 'complimentary', 'overage', 'exception', 'non_billable', 'unallocated', 'platform'];
const testOnly = (t) => t.boolean('isTest').notNullable().defaultTo(true);
const ts = (t, name, nullable = true) => { const c = t.timestamp(name, { useTz: true }); return nullable ? c : c.notNullable(); };
const list = xs => xs.map(x => `'${x}'`).join(',');

exports.up = async function up(knex) {
  await knex.schema.createTable('PartnerCostProvider', (t) => {
    t.text('id').primary();
    t.text('key').notNullable().unique();
    t.text('name').notNullable();
    t.text('channel').notNullable();
    t.text('status').notNullable().defaultTo('active');
    t.text('note');
    t.text('createdBy').notNullable();
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
    testOnly(t);
  });
  await knex.raw(`ALTER TABLE "PartnerCostProvider" ADD CONSTRAINT partner_cost_provider_ck CHECK ("isTest" = true
    AND key ~ '^[a-z][a-z0-9_.]{1,60}$' AND channel IN ('sms','whatsapp','push','email','payments','other') AND status IN ('active','retired'))`);

  await knex.schema.createTable('PartnerCostService', (t) => {
    t.text('id').primary();
    t.text('providerId').notNullable().references('id').inTable('PartnerCostProvider');
    t.text('key').notNullable();
    t.text('name').notNullable();
    t.text('meterId').references('id').inTable('PartnerUsageMeter');
    t.text('unit').notNullable();
    t.text('pricingCategory').notNullable();
    t.text('currency').notNullable().defaultTo('TZS');
    t.text('status').notNullable().defaultTo('active');
    t.text('createdBy').notNullable();
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.unique(['providerId', 'key']);
    t.index(['meterId']);
  });
  await knex.raw(`ALTER TABLE "PartnerCostService" ADD CONSTRAINT partner_cost_service_ck CHECK ("isTest" = true
    AND key ~ '^[a-z][a-z0-9_.]{1,60}$' AND unit ~ '^[a-z][a-z0-9_]{0,30}$' AND currency ~ '^[A-Z]{3}$' AND status IN ('active','retired')
    AND "pricingCategory" IN ('per_message','per_segment','per_unit','per_session','flat_period'))`);

  await knex.schema.createTable('PartnerCostRateVersion', (t) => {
    t.text('id').primary();
    t.text('serviceId').notNullable().references('id').inTable('PartnerCostService');
    t.integer('version').notNullable();
    t.text('status').notNullable().defaultTo('draft');
    t.decimal('unitCost', 18, 4).notNullable();
    t.text('currency').notNullable();
    ts(t, 'effectiveFrom');
    ts(t, 'effectiveTo');
    t.text('basis').notNullable();                    // fixture | quote | contract | statement_derived
    t.boolean('tariffVerified').notNullable().defaultTo(false);
    t.text('reference');
    t.text('note');
    t.text('createdBy').notNullable();
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    t.text('requestId');
    t.text('approvedBy');
    ts(t, 'approvedAt');
    t.text('retireRequestId');
    testOnly(t);
    t.unique(['serviceId', 'version']);
  });
  await knex.raw(`ALTER TABLE "PartnerCostRateVersion" ADD CONSTRAINT partner_cost_rate_ck CHECK ("isTest" = true
    AND "unitCost" >= 0 AND currency ~ '^[A-Z]{3}$' AND status IN ('draft','approved','retired')
    AND basis IN ('fixture','quote','contract','statement_derived')
    AND (status = 'draft' OR ("effectiveFrom" IS NOT NULL AND "approvedBy" IS NOT NULL AND "requestId" IS NOT NULL))
    AND ("effectiveTo" IS NULL OR "effectiveTo" > "effectiveFrom"))`);
  await knex.raw(`CREATE FUNCTION partner_cost_rate_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF OLD.status = 'draft' OR partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'partner_cost_rate_immutable: an approved cost rate is never deleted' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status = 'draft' THEN RETURN NEW; END IF;
      IF (NEW."unitCost", NEW.currency, NEW."effectiveFrom", NEW.basis, NEW."tariffVerified", NEW."serviceId", NEW.version, NEW."approvedBy", NEW."requestId")
         IS DISTINCT FROM (OLD."unitCost", OLD.currency, OLD."effectiveFrom", OLD.basis, OLD."tariffVerified", OLD."serviceId", OLD.version, OLD."approvedBy", OLD."requestId")
         OR (OLD."effectiveTo" IS NOT NULL AND NEW."effectiveTo" IS DISTINCT FROM OLD."effectiveTo")
         OR NOT (NEW.status = OLD.status OR (OLD.status = 'approved' AND NEW.status = 'retired')) THEN
        RAISE EXCEPTION 'partner_cost_rate_immutable: an approved cost rate never changes; publish a new version' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await knex.raw('CREATE TRIGGER partner_cost_rate_guard_trg BEFORE UPDATE OR DELETE ON "PartnerCostRateVersion" FOR EACH ROW EXECUTE FUNCTION partner_cost_rate_guard()');

  await knex.schema.createTable('PartnerCostStatement', (t) => {
    t.text('id').primary();
    t.text('providerId').notNullable().references('id').inTable('PartnerCostProvider');
    t.text('reference').notNullable();
    ts(t, 'periodStart', false);
    ts(t, 'periodEnd', false);
    t.text('currency').notNullable();
    t.decimal('totalCost', 18, 4).notNullable();
    t.integer('lineCount').notNullable();
    t.text('source').notNullable().defaultTo('test_fixture');
    t.text('recordedBy').notNullable();
    ts(t, 'recordedAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.unique(['providerId', 'reference']);
  });
  await knex.raw(`ALTER TABLE "PartnerCostStatement" ADD CONSTRAINT partner_cost_statement_ck CHECK ("isTest" = true AND source = 'test_fixture'
    AND reference ~ '^[A-Za-z0-9_.:/-]{1,80}$' AND currency ~ '^[A-Z]{3}$' AND "periodEnd" > "periodStart" AND "lineCount" >= 0)`);
  await knex.schema.createTable('PartnerCostStatementLine', (t) => {
    t.text('id').primary();
    t.text('statementId').notNullable().references('id').inTable('PartnerCostStatement');
    t.integer('position').notNullable();
    t.text('serviceId').notNullable().references('id').inTable('PartnerCostService');
    t.text('providerReference');
    t.text('sourceRef');
    t.decimal('quantity', 18, 3).notNullable();
    t.decimal('amount', 18, 4).notNullable();
    ts(t, 'occurredAt');
    testOnly(t);
    t.unique(['statementId', 'position']);
    t.index(['sourceRef']);
  });
  // References are codes: a phone number or an e-mail address can never be stored here.
  await knex.raw(`ALTER TABLE "PartnerCostStatementLine" ADD CONSTRAINT partner_cost_statement_line_ck CHECK ("isTest" = true
    AND ("providerReference" IS NULL OR ("providerReference" ~ '^[A-Za-z0-9_.:-]{1,80}$' AND "providerReference" !~ '^\\+?[0-9]{9,15}$'))
    AND ("sourceRef" IS NULL OR "sourceRef" ~ '^[A-Za-z0-9_.:-]{1,80}$') AND quantity >= 0)`);

  await knex.schema.createTable('PartnerCostEvent', (t) => {
    t.text('id').primary();
    t.text('dedupeKey').notNullable().unique();
    t.text('kind').notNullable();                     // estimate | actual | correction
    t.text('serviceId').notNullable().references('id').inTable('PartnerCostService');
    t.text('rateVersionId').references('id').inTable('PartnerCostRateVersion');
    t.text('usageEventId').references('id').inTable('PartnerUsageEvent');
    t.text('allocationId').references('id').inTable('PartnerUsageAllocation');
    t.text('billingAccountId').references('id').inTable('PartnerBillingAccount');
    t.text('meterId').references('id').inTable('PartnerUsageMeter');
    t.text('category').notNullable();
    t.decimal('quantity', 18, 3).notNullable();
    t.decimal('unitCost', 18, 4);
    t.decimal('amount', 18, 4).notNullable();
    t.text('currency').notNullable();
    t.boolean('tariffVerified').notNullable().defaultTo(false);
    t.text('statementLineId').references('id').inTable('PartnerCostStatementLine');
    t.text('correctsId').references('id').inTable('PartnerCostEvent');
    t.text('requestId');
    ts(t, 'occurredAt', false);
    t.text('createdBy').notNullable();
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.index(['serviceId', 'occurredAt']);
    t.index(['usageEventId']);
    t.index(['billingAccountId', 'occurredAt']);
  });
  await knex.raw(`ALTER TABLE "PartnerCostEvent" ADD CONSTRAINT partner_cost_event_ck CHECK ("isTest" = true
    AND kind IN ('estimate','actual','correction') AND category IN (${list(CATEGORIES)}) AND currency ~ '^[A-Z]{3}$'
    AND (kind <> 'actual' OR "statementLineId" IS NOT NULL) AND (kind <> 'correction' OR ("correctsId" IS NOT NULL AND "requestId" IS NOT NULL)))`);
  await knex.raw('CREATE TRIGGER partner_cost_event_ao BEFORE UPDATE OR DELETE ON "PartnerCostEvent" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only()');
  await knex.raw('CREATE TRIGGER partner_cost_statement_ao BEFORE UPDATE OR DELETE ON "PartnerCostStatement" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only()');
  await knex.raw('CREATE TRIGGER partner_cost_statement_line_ao BEFORE UPDATE OR DELETE ON "PartnerCostStatementLine" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only()');

  await knex.schema.createTable('PartnerCostReconciliation', (t) => {
    t.text('id').primary();
    t.text('providerId').references('id').inTable('PartnerCostProvider');
    t.text('statementId').references('id').inTable('PartnerCostStatement');
    ts(t, 'periodStart', false);
    ts(t, 'periodEnd', false);
    t.jsonb('summary').notNullable();
    t.text('runBy').notNullable();
    ts(t, 'runAt', false).defaultTo(knex.fn.now());
    testOnly(t);
  });
  await knex.raw('CREATE TRIGGER partner_cost_reconciliation_ao BEFORE UPDATE OR DELETE ON "PartnerCostReconciliation" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only()');
  await knex.schema.createTable('PartnerCostReconciliationItem', (t) => {
    t.text('id').primary();
    t.text('dedupeKey').notNullable().unique();
    t.text('reconciliationId').notNullable().references('id').inTable('PartnerCostReconciliation');
    t.text('kind').notNullable();
    t.text('serviceId').references('id').inTable('PartnerCostService');
    t.text('costEventId').references('id').inTable('PartnerCostEvent');
    t.text('statementLineId').references('id').inTable('PartnerCostStatementLine');
    t.text('usageEventId').references('id').inTable('PartnerUsageEvent');
    t.decimal('expected', 18, 4);
    t.decimal('actual', 18, 4);
    t.jsonb('detail').notNullable().defaultTo('{}');
    t.text('status').notNullable().defaultTo('open');
    t.text('resolution');
    t.text('requestId');
    t.text('resolvedBy');
    ts(t, 'resolvedAt');
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.index(['status', 'kind']);
  });
  await knex.raw(`ALTER TABLE "PartnerCostReconciliationItem" ADD CONSTRAINT partner_cost_item_ck CHECK ("isTest" = true
    AND kind IN (${list(ITEM_KINDS)}) AND status IN ('open','resolved')
    AND (status = 'open' OR ("resolvedBy" IS NOT NULL AND "requestId" IS NOT NULL AND "resolvedAt" IS NOT NULL)))`);
  // An item only moves open → resolved, once; nothing else about it changes.
  await knex.raw(`CREATE FUNCTION partner_cost_item_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'partner_cost_item_immutable' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status <> 'open' OR (NEW.kind, NEW."costEventId", NEW."statementLineId", NEW."usageEventId", NEW.expected, NEW.actual, NEW."reconciliationId", NEW."dedupeKey")
         IS DISTINCT FROM (OLD.kind, OLD."costEventId", OLD."statementLineId", OLD."usageEventId", OLD.expected, OLD.actual, OLD."reconciliationId", OLD."dedupeKey") THEN
        RAISE EXCEPTION 'partner_cost_item_immutable: a reconciliation item is resolved once and never changed' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await knex.raw('CREATE TRIGGER partner_cost_item_guard_trg BEFORE UPDATE OR DELETE ON "PartnerCostReconciliationItem" FOR EACH ROW EXECUTE FUNCTION partner_cost_item_guard()');

  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map(m => m[1]);
  if (!kinds.includes('usage_late_review')) throw new Error('partner_fin_request_kind_ck: P5a usage kinds not found');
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
  for (const t of ['PartnerCostReconciliationItem', 'PartnerCostReconciliation', 'PartnerCostEvent', 'PartnerCostStatementLine', 'PartnerCostStatement', 'PartnerCostRateVersion', 'PartnerCostService', 'PartnerCostProvider']) {
    await knex.schema.dropTableIfExists(t);
  }
  await knex.raw('DROP FUNCTION IF EXISTS partner_cost_item_guard()');
  await knex.raw('DROP FUNCTION IF EXISTS partner_cost_rate_guard()');
};
