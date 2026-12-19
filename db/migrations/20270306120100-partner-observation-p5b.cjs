// Partner monetisation · P5b isolated usage observation and commercial intelligence (owner instructions P5b 2 §6–§8 and
// 3; decision P5B-D3; docs/partner-usage-api.md, "P5b observation"). ADDITIVE ONLY.
//
// PRODUCTION OBSERVATION IS NOT AUTHORISED. These tables hold synthetic or masked non-production observations only;
// the service refuses to run outside an allowlisted, non-production environment (and never in "production").
//
// Added
//   PartnerObservationRun        one bounded observation run: sources (allowlisted), environment, cohort, dates, sampling,
//                                batch and time limits, status (draft → approved → paused / killed / completed)
//   PartnerObservationRunKey     the run's own pseudonymisation key (P5B-D3: a new key per run); destroyed when the run is
//                                completed or killed, after which its pseudonyms cannot be linked to anyone
//   PartnerObservationRecord     allowlisted fields only: pseudonymous account, partner type, coarse size band, day, meter,
//                                quantity, outcome, provider units. No ids, names, phone numbers, text or raw payloads
//   PartnerObservationAggregate  aggregate statistics kept for a run (append-only)
//   PartnerDraftPlan             draft simulation plans (Basic / Growth / Pro per partner type) with allowances and NO
//                                price (decision D-8); never a real plan, nothing links them to the plan registry
//   PartnerFinancialRequest kinds  + observation_run_approve, observation_run_resume
// Guard
//   partner_observation_guard    while a transaction is marked as observation (fitflex.observation = on), any write to a
//                                financial or entitlement table is refused: charges, invoices and lines, payment requests,
//                                payment allocations, credit entries, packs and pack history, allocations, usage events,
//                                ratings, reservations, entitlement overrides, subscriptions, arrangements, add-on instances
//
// down: removes only what this migration added; refuses while observation runs or requests of the new kinds exist.

const NEW_KINDS = ['observation_run_approve', 'observation_run_resume'];
const GUARDED = ['PartnerCharge', 'PartnerInvoice', 'PartnerInvoiceLine', 'PaymentRequest', 'PartnerPaymentAllocation', 'PartnerCreditEntry', 'PartnerUsagePack', 'PartnerUsagePackEvent',
  'PartnerUsageAllocation', 'PartnerUsageEvent', 'PartnerUsageRating', 'PartnerUsageReservation', 'PartnerEntitlementOverride', 'PartnerSubscription', 'PartnerCommercialArrangement', 'PartnerAddOnInstance'];
const ts = (t, name, nullable = true) => { const c = t.timestamp(name, { useTz: true }); return nullable ? c : c.notNullable(); };

exports.up = async function up(knex) {
  await knex.schema.createTable('PartnerObservationRun', (t) => {
    t.text('id').primary();
    t.text('name').notNullable();
    t.text('status').notNullable().defaultTo('draft');                   // draft | approved | paused | killed | completed
    t.specificType('sources', 'text[]').notNullable();
    t.text('environment').notNullable();
    t.specificType('partnerTypes', 'text[]').notNullable();
    t.specificType('accountIds', 'text[]');                              // optional cohort allowlist (billing account ids)
    ts(t, 'startsAt', false); ts(t, 'endsAt', false);
    t.integer('samplingBps').notNullable().defaultTo(10000);              // 10000 = every account
    t.integer('batchSize').notNullable().defaultTo(500);
    t.integer('maxRowsPerCall').notNullable().defaultTo(2000);
    t.integer('statementTimeoutMs').notNullable().defaultTo(5000);
    t.jsonb('cursor').notNullable().defaultTo('{}');                       // per source: the last source time read
    t.text('createdBy').notNullable();
    t.text('requestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('approvedBy'); ts(t, 'approvedAt');
    ts(t, 'pausedAt'); t.text('pausedBy');
    ts(t, 'killedAt'); t.text('killedBy'); t.text('killReason');
    ts(t, 'completedAt'); t.text('completedBy');
    ts(t, 'keyDestroyedAt');
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
    t.boolean('isTest').notNullable().defaultTo(true);
    t.index(['status']);
  });
  await knex.raw(`ALTER TABLE "PartnerObservationRun"
    ADD CONSTRAINT partner_obs_run_status_ck CHECK (status IN ('draft', 'approved', 'paused', 'killed', 'completed')),
    ADD CONSTRAINT partner_obs_run_test_ck CHECK ("isTest"),
    ADD CONSTRAINT partner_obs_run_env_ck CHECK (lower(environment) <> 'production' AND environment ~ '^[a-z0-9_-]{1,40}$'),
    ADD CONSTRAINT partner_obs_run_sources_ck CHECK (cardinality(sources) BETWEEN 1 AND 5 AND sources <@ ARRAY['comms.sms', 'comms.whatsapp', 'comms.push_promotional', 'comms.campaign', 'vendor.bulk_import_rows']::text[]),
    ADD CONSTRAINT partner_obs_run_types_ck CHECK (cardinality("partnerTypes") BETWEEN 1 AND 3 AND "partnerTypes" <@ ARRAY['gym', 'trainer', 'vendor']::text[]),
    ADD CONSTRAINT partner_obs_run_cohort_ck CHECK ("accountIds" IS NULL OR cardinality("accountIds") BETWEEN 1 AND 200),
    ADD CONSTRAINT partner_obs_run_window_ck CHECK ("endsAt" > "startsAt" AND "endsAt" - "startsAt" <= interval '31 days'),
    ADD CONSTRAINT partner_obs_run_limits_ck CHECK ("samplingBps" BETWEEN 1 AND 10000 AND "batchSize" BETWEEN 1 AND 500 AND "maxRowsPerCall" BETWEEN 1 AND 5000 AND "statementTimeoutMs" BETWEEN 100 AND 5000)`);

  await knex.schema.createTable('PartnerObservationRunKey', (t) => {
    t.text('runId').primary().references('id').inTable('PartnerObservationRun').onDelete('RESTRICT');
    t.binary('key').notNullable();
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
  });

  await knex.schema.createTable('PartnerObservationRecord', (t) => {
    t.bigIncrements('id').primary();
    t.text('runId').notNullable().references('id').inTable('PartnerObservationRun').onDelete('RESTRICT');
    t.text('meterKey').notNullable();
    t.text('rowKey').notNullable();                                       // HMAC of source + row id with the run's key
    t.text('pseudoAccount').notNullable();                                // HMAC of the billing account with the run's key
    t.text('partnerType').notNullable();
    t.text('sizeBand');                                                   // coarse band only (P5B-D3)
    t.date('day').notNullable();
    t.integer('quantity').notNullable();
    t.text('outcome').notNullable();                                      // accepted | delivered | failed
    t.integer('providerUnits');                                           // estimated SMS segments only
    t.text('providerUnitsBasis');
    ts(t, 'observedAt', false).defaultTo(knex.fn.now());
    t.boolean('isTest').notNullable().defaultTo(true);
    t.unique(['runId', 'rowKey']);
    t.index(['runId', 'meterKey', 'day']);
  });
  await knex.raw(`ALTER TABLE "PartnerObservationRecord"
    ADD CONSTRAINT partner_obs_rec_test_ck CHECK ("isTest"),
    ADD CONSTRAINT partner_obs_rec_hex_ck CHECK ("pseudoAccount" ~ '^[0-9a-f]{64}$' AND "rowKey" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT partner_obs_rec_outcome_ck CHECK (outcome IN ('accepted', 'delivered', 'failed')),
    ADD CONSTRAINT partner_obs_rec_qty_ck CHECK (quantity BETWEEN 0 AND 1000000),
    ADD CONSTRAINT partner_obs_rec_band_ck CHECK ("sizeBand" IS NULL OR "sizeBand" IN ('small', 'medium', 'large', 'unknown'))`);

  await knex.schema.createTable('PartnerObservationAggregate', (t) => {
    t.text('id').primary();
    t.text('runId').notNullable().references('id').inTable('PartnerObservationRun').onDelete('RESTRICT');
    t.text('meterKey').notNullable();
    t.text('partnerType').notNullable();
    t.date('periodStart').notNullable(); t.date('periodEnd').notNullable();
    t.jsonb('stats').notNullable();
    t.text('createdBy').notNullable();
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    t.boolean('isTest').notNullable().defaultTo(true);
  });
  await knex.raw(`ALTER TABLE "PartnerObservationAggregate" ADD CONSTRAINT partner_obs_agg_test_ck CHECK ("isTest")`);
  await knex.raw(`CREATE TRIGGER partner_observation_aggregate_ao BEFORE UPDATE OR DELETE ON "PartnerObservationAggregate" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();`);

  await knex.schema.createTable('PartnerDraftPlan', (t) => {
    t.text('id').primary();
    t.text('partnerType').notNullable();
    t.text('tier').notNullable();                                         // basic | growth | pro (draft labels)
    t.text('name').notNullable();
    t.jsonb('allowances').notNullable().defaultTo('{}');                  // { meterKey: units a month }
    t.text('note');
    t.text('status').notNullable().defaultTo('draft');                    // draft | archived
    t.text('createdBy').notNullable(); t.text('updatedBy');
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
    t.boolean('isTest').notNullable().defaultTo(true);
  });
  await knex.raw(`ALTER TABLE "PartnerDraftPlan"
    ADD CONSTRAINT partner_draft_plan_ck CHECK ("isTest" AND "partnerType" IN ('gym', 'trainer', 'vendor') AND tier IN ('basic', 'growth', 'pro') AND status IN ('draft', 'archived') AND jsonb_typeof(allowances) = 'object')`);

  // ── No path from observation to money or entitlements ─────────────────────
  await knex.raw(`
    CREATE OR REPLACE FUNCTION partner_observation_guard() RETURNS trigger AS $$
    BEGIN
      IF coalesce(current_setting('fitflex.observation', true), '') = 'on' THEN
        RAISE EXCEPTION 'Observation cannot change % (financial or entitlement record)', TG_TABLE_NAME USING ERRCODE = 'P0001';
      END IF;
      RETURN COALESCE(NEW, OLD);
    END $$ LANGUAGE plpgsql;
  `);
  for (const table of GUARDED) {
    await knex.raw(`CREATE TRIGGER partner_observation_guard_trg BEFORE INSERT OR UPDATE OR DELETE ON "${table}" FOR EACH ROW EXECUTE FUNCTION partner_observation_guard()`);
  }

  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map(m => m[1]);
  if (!kinds.includes('retention_archive_approve')) throw new Error('partner_fin_request_kind_ck: P5b remediation kinds not found');
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${[...kinds, ...NEW_KINDS].map(k => `'${k}'`).join(', ')}))`);
};

exports.down = async function down(knex) {
  const used = Number((await knex('PartnerFinancialRequest').whereIn('kind', NEW_KINDS).count({ c: '*' }).first())?.c);
  const runs = Number((await knex('PartnerObservationRun').count({ c: '*' }).first())?.c);
  if (used > 0 || runs > 0) throw new Error(`Rollback refused: ${runs} observation run(s) and ${used} request(s) of kinds ${NEW_KINDS.join(', ')} exist. Keep the migration, or export and remove them deliberately first (owner decision).`);
  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map(m => m[1]).filter(k => !NEW_KINDS.includes(k));
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${kinds.map(k => `'${k}'`).join(', ')}))`);
  for (const table of GUARDED) await knex.raw(`DROP TRIGGER IF EXISTS partner_observation_guard_trg ON "${table}"`);
  await knex.raw('DROP FUNCTION IF EXISTS partner_observation_guard()');
  for (const t of ['PartnerDraftPlan', 'PartnerObservationAggregate', 'PartnerObservationRecord', 'PartnerObservationRunKey', 'PartnerObservationRun']) await knex.schema.dropTableIfExists(t);
};
