// Partner monetisation · P4c Usage-Based Monetisation (owner instructions 1 to 4, 2026-12-12; docs/partner-usage-api.md).
// ADDITIVE ONLY. Every financial or consumption row is a TEST row (check "isTest" = true), like P4. Nothing is charged,
// invoiced for real, collected or restricted. The meters below are DEFINITIONS of what can be measured: each starts
// NOT billable, and only a new meter version approved by a second person can make one billable.
//
// Tables
//   PartnerUsageMeter            stable identity of something that can be measured (key, partner types, unit, source)
//   PartnerUsageMeterVersion     immutable once approved: completion rule, precision, aggregation, reconciliation,
//                                implementation status, billable, required capability, operational cap, effective dates
//   PartnerUsageEvent            the consumption ledger, append-only. One row per source event (unique idempotency key).
//                                Its status only moves forward (attempted → pending_confirmation → verified | non_billable).
//                                A correction is a new row pointing at the one it corrects (negative quantity).
//   PartnerUsageAllowance        what a plan version, add-on version, arrangement, cohort or one account includes, per
//                                meter and period. Immutable once approved (ended by an effective-to date).
//   PartnerUsageAllocation       how each verified event was funded: allowance, pack, authorised overage, or an exception
//                                (no charge). Append-only; a correction adds rows with negative quantity.
//   PartnerUsagePack             a consumable pack: the balance of one add-on instance of kind consumption_pack
//   PartnerUsagePackEvent        every movement of a pack balance (append-only)
//   PartnerUsageReservation      a quantity set aside on a pack before an optional operation runs; confirmed or released once
//   PartnerUsageRateVersion      the price of a meter's billable unit; immutable once approved, never retroactive
//   PartnerUsageRating           one per billable (overage) allocation: quantity × the rate in force when it happened
//   PartnerUsagePeriod           the usage period of one account (calendar month, EAT): open → review → closed
//   PartnerUsageOverageAuthorization  the partner's written authorisation of postpaid overage, recorded by an administrator
//                                and approved by a second person (owner decision P4C-D2): cap, expiry, reference
//   PartnerUsageBudget           test spending policy: monthly and per-meter budgets, warning thresholds, tax in or out
//   PartnerUsageException        reconciliation and allocation exceptions that need a person (actionable queue)
//   PartnerUsageDispute          a dispute about consumption; resolved by an approved correction or rejected
//   PartnerUsageSourceCursor     where each real adapter last read its source records (the source rows are the outbox)
//
// Changed
//   PartnerAddOnVersion          kind + consumption_pack (grants.meters; no entitlement)
//   PartnerFinancialRequest      kinds + usage_meter_version_publish, usage_meter_version_retire, usage_rate_set,
//                                usage_allowance_set, usage_allowance_end, usage_overage_authorize, usage_budget_set,
//                                usage_correction
//
// Seeded (facts about the system, not commercial configuration): the twelve candidate meters from the P4c assessment,
// each with version 1 approved by 'migration' as NOT billable. Implementation status says how reliably each can be
// measured today: implemented (a real adapter reads a durable source record), synthetic (no reliable source: fixtures
// only) or unreliable (a source exists but cannot be verified). No allowance, rate, pack or budget is seeded.
//
// down: removes only what this migration added. NEVER run it where real commercial records exist.

const list = (a) => a.map(v => `'${v}'`).join(', ');
const KINDS_BEFORE = ['billing_policy_publish', 'tax_policy_publish', 'plan_price_set', 'one_time_charge', 'charge_release', 'charge_cancel',
  'invoice_void', 'credit_note', 'account_credit', 'debit_adjustment', 'unused_prepaid_credit', 'duplicate_payment_credit',
  'refund_request', 'payment_reversal', 'trial_extension', 'subscription_period_correction',
  'addon_version_publish', 'addon_version_retire', 'addon_price_set', 'addon_grant', 'addon_end', 'addon_extend', 'unapplied_resolve'];
const USAGE_KINDS = ['usage_meter_version_publish', 'usage_meter_version_retire', 'usage_rate_set', 'usage_allowance_set', 'usage_allowance_end',
  'usage_overage_authorize', 'usage_budget_set', 'usage_correction'];
const ADDON_KINDS_BEFORE = ['boolean_feature', 'additive_capacity', 'max_value', 'fixed_pack', 'time_limited', 'professional_service', 'metered'];
const CODE = `'^[A-Za-z0-9_]{1,60}$'`;
const testOnly = (t) => t.boolean('isTest').notNullable().defaultTo(true);
const ts = (t, name, nullable = true) => { const c = t.timestamp(name, { useTz: true }); return nullable ? c : c.notNullable(); };

// The candidate meters (P4c Instruction 2 §1). Facts about how each can be measured today; none is billable.
const METERS = [
  ['comms.sms', 'SMS messages', ['gym'], 'message', 'communications', 'message_sent', 'implemented', 'accepted', 'provider_confirmation', 'SMS to members from a gym campaign or automation. Counted when the provider accepts the message (owner decision P4C-D3); delivery reports are reconciled.'],
  ['comms.whatsapp', 'WhatsApp business messages', ['gym'], 'message', 'communications', 'message_sent', 'implemented', 'accepted', 'provider_confirmation', 'WhatsApp template messages to members from a gym. Counted when the provider accepts the message (P4C-D3). The production Meta connection is not set up.'],
  ['comms.push_promotional', 'Promotional notifications', ['gym'], 'message', 'communications', 'message_sent', 'implemented', 'completed', 'internal_record', 'Marketing push and in-app messages from a gym. FitFlex records delivery itself; no provider cost.'],
  ['comms.campaign', 'Marketing campaigns', ['gym'], 'campaign', 'communications', 'campaign_sent', 'implemented', 'completed', 'internal_record', 'A gym marketing campaign that was sent (one per campaign, whatever its audience).'],
  ['promo.impressions', 'Sponsored impressions', ['gym', 'trainer', 'vendor'], 'impression', 'promotions', 'impression', 'unreliable', 'completed', 'none', 'Reported by the apps and capped per session: cannot be verified. Never billable as it stands.'],
  ['promo.clicks', 'Sponsored clicks', ['gym', 'trainer', 'vendor'], 'click', 'promotions', 'click', 'unreliable', 'completed', 'none', 'Reported by the apps and capped per session: cannot be verified. Never billable as it stands.'],
  ['reports.premium', 'Premium report generation', ['gym', 'trainer', 'vendor'], 'report', 'reports', 'report_generated', 'synthetic', 'completed', 'internal_record', 'No premium report exists. Existing reports and exports are access to the partner\'s own data and are never metered.'],
  ['ai.operations', 'AI-assisted business operations', ['gym', 'trainer', 'vendor'], 'operation', 'ai', 'operation_completed', 'synthetic', 'completed', 'internal_record', 'No AI-assisted operation exists.'],
  ['vendor.bulk_import_rows', 'Bulk product processing', ['vendor'], 'row', 'vendor_import', 'row_applied', 'implemented', 'completed', 'internal_record', 'Rows applied by a vendor import. The capability exists (VENDOR_TOOLS); charging for it needs its own commercial decision.'],
  ['api.premium_calls', 'Premium API access', ['gym', 'trainer', 'vendor'], 'call', 'integrations', 'api_call', 'synthetic', 'completed', 'internal_record', 'API clients exist only for event organisers, who are not a partner type here.'],
  ['services.completed', 'Completed professional services', ['gym', 'trainer', 'vendor'], 'service', 'addons', 'service_delivered', 'implemented', 'completed', 'internal_record', 'A professional-service add-on marked delivered. Already charged when bought: recorded, never billed again.'],
  ['promo.listing_days', 'Sponsored listing duration', ['gym', 'trainer', 'vendor'], 'day', 'promotions', 'placement_day', 'synthetic', 'completed', 'internal_record', 'Placements are run by FitFlex staff today; a purchase cannot place a listing.'],
];

exports.up = async function up(knex) {
  // ── Meters ────────────────────────────────────────────────────────────────
  await knex.schema.createTable('PartnerUsageMeter', (t) => {
    t.text('id').primary();
    t.text('key').notNullable().unique();
    t.text('name').notNullable();
    t.text('nameSw');
    t.specificType('partnerTypes', 'text[]').notNullable();
    t.text('unit').notNullable();
    t.text('sourceSystem').notNullable();
    t.text('sourceEventType').notNullable();
    t.text('description');
    t.text('status').notNullable().defaultTo('active');
    t.text('createdBy').notNullable();
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
  });
  await knex.raw(`ALTER TABLE "PartnerUsageMeter" ADD CONSTRAINT partner_usage_meter_ck CHECK (key ~ '^[a-z0-9_]+(\\.[a-z0-9_]+)+$' AND status IN ('active','retired')
    AND cardinality("partnerTypes") >= 1 AND "partnerTypes" <@ ARRAY['gym','trainer','vendor'])`);

  await knex.schema.createTable('PartnerUsageMeterVersion', (t) => {
    t.text('id').primary();
    t.text('meterId').notNullable().references('id').inTable('PartnerUsageMeter').onDelete('RESTRICT');
    t.integer('version').notNullable();
    t.text('status').notNullable().defaultTo('draft');                   // draft | approved | retired
    t.text('implementationStatus').notNullable();                        // implemented | synthetic | unreliable | planned
    t.text('completionRule').notNullable();                              // accepted | delivered | completed
    t.integer('quantityPrecision').notNullable().defaultTo(0);           // decimal places; 0 for every seeded meter
    t.text('aggregation').notNullable().defaultTo('sum');                // sum | count
    t.text('reconciliationPolicy').notNullable();                        // provider_confirmation | internal_record | none
    t.boolean('billable').notNullable().defaultTo(false);
    t.text('requiresFeature');                                           // a registry capability the partner must hold
    t.text('operationalCapKey');                                         // a key in src/shared/operational-caps.mjs
    t.integer('reservationMinutes').notNullable().defaultTo(15);
    ts(t, 'effectiveFrom'); ts(t, 'effectiveTo');
    t.text('decisionRef');
    t.text('createdBy').notNullable();
    t.text('approvedBy'); ts(t, 'approvedAt');
    t.text('requestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.unique(['meterId', 'version']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageMeterVersion" ADD CONSTRAINT partner_usage_meter_version_ck CHECK (
    status IN ('draft','approved','retired') AND "implementationStatus" IN ('implemented','synthetic','unreliable','planned')
    AND "completionRule" IN ('accepted','delivered','completed') AND aggregation IN ('sum','count')
    AND "reconciliationPolicy" IN ('provider_confirmation','internal_record','none') AND "quantityPrecision" BETWEEN 0 AND 3
    AND "reservationMinutes" BETWEEN 1 AND 1440 AND "isTest" = true
    AND (status = 'draft' OR ("approvedBy" IS NOT NULL AND "approvedBy" <> "createdBy" AND "effectiveFrom" IS NOT NULL))
    AND (NOT billable OR "implementationStatus" = 'implemented'))`);
  // Approved meter versions never change (only effectiveTo / retirement); drafts may be edited.
  await knex.raw(`
    CREATE FUNCTION partner_usage_meter_version_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF OLD.status = 'draft' OR partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'An approved meter version is kept' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status <> 'draft' THEN
        IF NEW."meterId" <> OLD."meterId" OR NEW.version <> OLD.version OR NEW."implementationStatus" <> OLD."implementationStatus"
          OR NEW."completionRule" <> OLD."completionRule" OR NEW."quantityPrecision" <> OLD."quantityPrecision" OR NEW.aggregation <> OLD.aggregation
          OR NEW."reconciliationPolicy" <> OLD."reconciliationPolicy" OR NEW.billable <> OLD.billable
          OR NEW."requiresFeature" IS DISTINCT FROM OLD."requiresFeature" OR NEW."operationalCapKey" IS DISTINCT FROM OLD."operationalCapKey"
          OR NEW."reservationMinutes" <> OLD."reservationMinutes" OR NEW."effectiveFrom" IS DISTINCT FROM OLD."effectiveFrom"
          OR NEW."approvedBy" IS DISTINCT FROM OLD."approvedBy" OR NEW."createdBy" <> OLD."createdBy" OR NEW."isTest" <> OLD."isTest" THEN
          RAISE EXCEPTION 'An approved meter version cannot be changed: draft a new version' USING ERRCODE = 'P0001';
        END IF;
        IF NEW.status = 'draft' THEN RAISE EXCEPTION 'An approved meter version cannot go back to draft' USING ERRCODE = 'P0001'; END IF;
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_usage_meter_version_guard_trg BEFORE UPDATE OR DELETE ON "PartnerUsageMeterVersion" FOR EACH ROW EXECUTE FUNCTION partner_usage_meter_version_guard();
  `);

  // ── Periods (needed by the ledger) ────────────────────────────────────────
  await knex.schema.createTable('PartnerUsagePeriod', (t) => {
    t.text('id').primary();
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    ts(t, 'startsAt', false); ts(t, 'endsAt', false);
    ts(t, 'closesAt', false);                                            // end + reconciliation window
    t.text('status').notNullable().defaultTo('open');                   // open | review | closed
    ts(t, 'reviewedAt'); t.text('reviewedBy');
    ts(t, 'closedAt'); t.text('closedBy');
    t.jsonb('closeSummary');
    testOnly(t);
    t.unique(['billingAccountId', 'startsAt']);
    t.index(['status', 'closesAt']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsagePeriod" ADD CONSTRAINT partner_usage_period_ck CHECK ("isTest" = true AND status IN ('open','review','closed')
    AND "endsAt" > "startsAt" AND "closesAt" >= "endsAt" AND (status <> 'closed' OR ("closedAt" IS NOT NULL AND "closedBy" IS NOT NULL)))`);
  // A period only moves forward (open → review → closed). A closed period is never reopened or changed: usage that arrives
  // later goes to the next open period, and a correction after closure is a new ledger entry, never an edit.
  await knex.raw(`
    CREATE FUNCTION partner_usage_period_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'Usage periods are kept' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status = 'closed' THEN RAISE EXCEPTION 'A closed usage period cannot be changed or reopened' USING ERRCODE = 'P0001'; END IF;
      IF OLD.status = 'review' AND NEW.status = 'open' THEN RAISE EXCEPTION 'A usage period only moves forward' USING ERRCODE = 'P0001'; END IF;
      IF NEW."billingAccountId" <> OLD."billingAccountId" OR NEW."startsAt" <> OLD."startsAt" OR NEW."endsAt" <> OLD."endsAt" OR NEW."closesAt" <> OLD."closesAt" THEN
        RAISE EXCEPTION 'A usage period keeps its dates' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_usage_period_guard_trg BEFORE UPDATE OR DELETE ON "PartnerUsagePeriod" FOR EACH ROW EXECUTE FUNCTION partner_usage_period_guard();
  `);

  // ── The consumption ledger ────────────────────────────────────────────────
  await knex.schema.createTable('PartnerUsageEvent', (t) => {
    t.text('id').primary();
    t.text('idempotencyKey').notNullable().unique();                    // meter : source system : source event id [: correction]
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('partnerType').notNullable();
    t.text('contextType'); t.text('contextId');                          // e.g. gym + campaign; ids only
    t.text('meterId').notNullable().references('id').inTable('PartnerUsageMeter').onDelete('RESTRICT');
    t.text('meterVersionId').notNullable().references('id').inTable('PartnerUsageMeterVersion').onDelete('RESTRICT');
    t.text('sourceSystem').notNullable();
    t.text('sourceEventId').notNullable();
    t.decimal('quantity', 18, 3).notNullable();
    t.text('unit').notNullable();
    ts(t, 'occurredAt', false); ts(t, 'confirmedAt');
    t.text('status').notNullable();                                     // attempted | pending_confirmation | verified | non_billable
    t.text('nonBillableReason');                                        // code
    t.text('correlationId');
    t.text('authorizationRef');                                         // the commercial authorisation that allowed it, if any
    t.text('correctsEventId').references('id').inTable('PartnerUsageEvent').onDelete('RESTRICT');
    t.bigInteger('providerCostTzs');                                    // what a provider charged FitFlex, when known; never passed on
    t.text('periodId').references('id').inTable('PartnerUsagePeriod').onDelete('RESTRICT');
    t.boolean('late').notNullable().defaultTo(false);                   // arrived after its own period closed
    t.text('belongsToPeriodStart');                                     // the period it happened in, when late (yyyy-mm)
    t.text('recordedBy').notNullable();
    ts(t, 'recordedAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.index(['billingAccountId', 'meterId', 'occurredAt']);
    t.index(['periodId']);
    t.index(['status', 'recordedAt']);
    t.index(['sourceSystem', 'sourceEventId']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageEvent" ADD CONSTRAINT partner_usage_event_ck CHECK ("isTest" = true
    AND status IN ('attempted','pending_confirmation','verified','non_billable') AND "partnerType" IN ('gym','trainer','vendor')
    AND ("nonBillableReason" IS NULL OR "nonBillableReason" ~ ${CODE}) AND (status <> 'non_billable' OR "nonBillableReason" IS NOT NULL)
    AND (quantity > 0 OR "correctsEventId" IS NOT NULL) AND ("providerCostTzs" IS NULL OR "providerCostTzs" >= 0)
    AND (status <> 'verified' OR "confirmedAt" IS NOT NULL))`);
  // Append-only, except that a status may move FORWARD once and its confirmation be recorded, and the period be set once.
  await knex.raw(`
    CREATE FUNCTION partner_usage_event_guard() RETURNS trigger AS $$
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
        OR (OLD."periodId" IS NOT NULL AND NEW."periodId" IS DISTINCT FROM OLD."periodId") THEN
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
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_usage_event_guard_trg BEFORE UPDATE OR DELETE ON "PartnerUsageEvent" FOR EACH ROW EXECUTE FUNCTION partner_usage_event_guard();
  `);

  // ── Allowances ────────────────────────────────────────────────────────────
  await knex.schema.createTable('PartnerUsageAllowance', (t) => {
    t.text('id').primary();
    t.text('meterId').notNullable().references('id').inTable('PartnerUsageMeter').onDelete('RESTRICT');
    t.text('sourceType').notNullable();      // plan_version | addon_version | arrangement | cohort | account
    t.text('sourceId').notNullable();
    t.decimal('quantity', 18, 3).notNullable();                          // -1 = unlimited
    t.text('period').notNullable();          // usage_period (recurring, each period) | one_time (once, within its dates)
    t.integer('priority').notNullable().defaultTo(100);                 // lower is used first
    ts(t, 'effectiveFrom', false); ts(t, 'effectiveTo');
    t.text('status').notNullable().defaultTo('approved');               // approved | ended
    t.text('requestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('createdBy').notNullable(); t.text('approvedBy').notNullable();
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.index(['meterId', 'sourceType', 'sourceId']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageAllowance" ADD CONSTRAINT partner_usage_allowance_ck CHECK ("isTest" = true
    AND "sourceType" IN ('plan_version','addon_version','arrangement','cohort','account') AND period IN ('usage_period','one_time')
    AND (quantity = -1 OR quantity > 0) AND status IN ('approved','ended') AND "approvedBy" <> "createdBy"
    AND ("effectiveTo" IS NULL OR "effectiveTo" > "effectiveFrom") AND priority BETWEEN 0 AND 1000)`);

  // ── Packs ─────────────────────────────────────────────────────────────────
  await knex.schema.createTable('PartnerUsagePack', (t) => {
    t.text('id').primary();
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('addOnInstanceId').notNullable().unique().references('id').inTable('PartnerAddOnInstance').onDelete('RESTRICT');
    t.specificType('meterIds', 'text[]').notNullable();
    t.text('source').notNullable();                                     // purchase | complimentary | promotional
    t.decimal('purchasedQty', 18, 3).notNullable().defaultTo(0);
    t.decimal('complimentaryQty', 18, 3).notNullable().defaultTo(0);
    t.decimal('consumedQty', 18, 3).notNullable().defaultTo(0);
    t.decimal('reservedQty', 18, 3).notNullable().defaultTo(0);
    t.decimal('correctedQty', 18, 3).notNullable().defaultTo(0);         // given back by approved corrections
    t.decimal('expiredQty', 18, 3).notNullable().defaultTo(0);
    ts(t, 'activatesAt', false); ts(t, 'expiresAt');
    t.text('carryForward').notNullable().defaultTo('none');             // none (expires) | next_pack (moves to a renewal)
    t.text('chargeId').references('id').inTable('PartnerCharge').onDelete('RESTRICT');
    t.text('requestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('status').notNullable().defaultTo('active');                 // active | exhausted | expired | ended
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.index(['billingAccountId', 'status', 'expiresAt']);
  });
  // A balance never goes below zero: purchased + complimentary + corrected − consumed − reserved − expired ≥ 0.
  await knex.raw(`ALTER TABLE "PartnerUsagePack" ADD CONSTRAINT partner_usage_pack_ck CHECK ("isTest" = true
    AND source IN ('purchase','complimentary','promotional') AND status IN ('active','exhausted','expired','ended') AND "carryForward" IN ('none','next_pack')
    AND "purchasedQty" >= 0 AND "complimentaryQty" >= 0 AND "consumedQty" >= 0 AND "reservedQty" >= 0 AND "correctedQty" >= 0 AND "expiredQty" >= 0
    AND "purchasedQty" + "complimentaryQty" + "correctedQty" - "consumedQty" - "reservedQty" - "expiredQty" >= 0
    AND (source = 'purchase' OR "requestId" IS NOT NULL) AND ("expiresAt" IS NULL OR "expiresAt" > "activatesAt"))`);
  await knex.raw(`ALTER TABLE "PartnerUsagePack" RENAME CONSTRAINT partner_usage_pack_ck TO partner_usage_pack_balance_ck`);

  await knex.schema.createTable('PartnerUsagePackEvent', (t) => {
    t.text('id').primary();
    t.text('packId').notNullable().references('id').inTable('PartnerUsagePack').onDelete('RESTRICT');
    t.text('kind').notNullable();             // activated | consumed | reserved | released | reservation_confirmed | expired | corrected | carried_forward
    t.decimal('quantity', 18, 3).notNullable();
    t.text('eventId').references('id').inTable('PartnerUsageEvent').onDelete('RESTRICT');
    t.text('reservationId');
    t.text('dedupeKey').notNullable().unique();
    t.text('actorId').notNullable();
    ts(t, 'at', false).defaultTo(knex.fn.now());
    t.index(['packId', 'at']);
  });

  await knex.schema.createTable('PartnerUsageReservation', (t) => {
    t.text('id').primary();
    t.text('reservationKey').notNullable().unique();                     // idempotent: the operation that reserved
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('meterId').notNullable().references('id').inTable('PartnerUsageMeter').onDelete('RESTRICT');
    t.text('packId').notNullable().references('id').inTable('PartnerUsagePack').onDelete('RESTRICT');
    t.decimal('quantity', 18, 3).notNullable();
    t.text('status').notNullable().defaultTo('held');                   // held | confirmed | released | expired
    ts(t, 'expiresAt', false);
    t.text('eventId').references('id').inTable('PartnerUsageEvent').onDelete('RESTRICT');
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    ts(t, 'settledAt');
    testOnly(t);
    t.index(['status', 'expiresAt']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageReservation" ADD CONSTRAINT partner_usage_reservation_ck CHECK ("isTest" = true AND quantity > 0
    AND status IN ('held','confirmed','released','expired') AND (status = 'held') = ("settledAt" IS NULL))`);

  // ── Overage authorisation and budgets ─────────────────────────────────────
  await knex.schema.createTable('PartnerUsageOverageAuthorization', (t) => {
    t.text('id').primary();
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('meterId').references('id').inTable('PartnerUsageMeter').onDelete('RESTRICT'); // null = every meter
    t.bigInteger('capTzs').notNullable();                               // the most postpaid usage this authorisation covers
    ts(t, 'startsAt', false); ts(t, 'expiresAt', false);
    t.text('partnerReference').notNullable();                           // the partner's written authorisation (document or message)
    t.text('status').notNullable().defaultTo('active');                 // active | revoked
    t.text('requestId').notNullable().references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('recordedBy').notNullable(); t.text('approvedBy').notNullable();
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.index(['billingAccountId', 'status']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageOverageAuthorization" ADD CONSTRAINT partner_usage_overage_ck CHECK ("isTest" = true AND "capTzs" > 0
    AND "expiresAt" > "startsAt" AND status IN ('active','revoked') AND "approvedBy" <> "recordedBy" AND length(btrim("partnerReference")) >= 5)`);

  await knex.schema.createTable('PartnerUsageBudget', (t) => {
    t.text('id').primary();
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('meterId').references('id').inTable('PartnerUsageMeter').onDelete('RESTRICT');  // null = all usage
    t.bigInteger('monthlyBudgetTzs');
    t.bigInteger('maxPostpaidExposureTzs');
    t.specificType('warnAtPercent', 'integer[]').notNullable();
    t.boolean('includesTax').notNullable().defaultTo(true);
    ts(t, 'effectiveFrom', false); ts(t, 'effectiveTo');
    t.text('requestId').notNullable().references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('createdBy').notNullable(); t.text('approvedBy').notNullable();
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.index(['billingAccountId']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageBudget" ADD CONSTRAINT partner_usage_budget_ck CHECK ("isTest" = true
    AND ("monthlyBudgetTzs" IS NULL OR "monthlyBudgetTzs" >= 0) AND ("maxPostpaidExposureTzs" IS NULL OR "maxPostpaidExposureTzs" >= 0)
    AND cardinality("warnAtPercent") BETWEEN 0 AND 5 AND "approvedBy" <> "createdBy")`);

  // ── Rates and ratings ─────────────────────────────────────────────────────
  await knex.schema.createTable('PartnerUsageRateVersion', (t) => {
    t.text('id').primary();
    t.text('meterId').notNullable().references('id').inTable('PartnerUsageMeter').onDelete('RESTRICT');
    t.integer('version').notNullable();
    t.text('model').notNullable();                                      // per_unit (built) | graduated | volume | ... (designed only)
    t.bigInteger('unitPriceTzs').notNullable();
    t.text('currency').notNullable().defaultTo('TZS');
    ts(t, 'effectiveFrom', false); ts(t, 'effectiveTo');
    t.text('requestId').notNullable().references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('createdBy').notNullable(); t.text('approvedBy').notNullable();
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.unique(['meterId', 'version']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageRateVersion" ADD CONSTRAINT partner_usage_rate_ck CHECK ("isTest" = true AND model = 'per_unit'
    AND "unitPriceTzs" >= 0 AND currency = 'TZS' AND "approvedBy" <> "createdBy" AND ("effectiveTo" IS NULL OR "effectiveTo" > "effectiveFrom"))`);
  // A rate never changes; a new rate closes the old one by its effective-to date (set once).
  await knex.raw(`
    CREATE FUNCTION partner_usage_rate_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'Rates are kept' USING ERRCODE = 'P0001';
      END IF;
      IF NEW."unitPriceTzs" <> OLD."unitPriceTzs" OR NEW."effectiveFrom" <> OLD."effectiveFrom" OR NEW.model <> OLD.model OR NEW."meterId" <> OLD."meterId"
        OR NEW.version <> OLD.version OR (OLD."effectiveTo" IS NOT NULL AND NEW."effectiveTo" IS DISTINCT FROM OLD."effectiveTo") THEN
        RAISE EXCEPTION 'An approved rate cannot be changed' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_usage_rate_guard_trg BEFORE UPDATE OR DELETE ON "PartnerUsageRateVersion" FOR EACH ROW EXECUTE FUNCTION partner_usage_rate_guard();
  `);

  await knex.schema.createTable('PartnerUsageAllocation', (t) => {
    t.text('id').primary();
    t.text('eventId').notNullable().references('id').inTable('PartnerUsageEvent').onDelete('RESTRICT');
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('meterId').notNullable().references('id').inTable('PartnerUsageMeter').onDelete('RESTRICT');
    t.text('periodId').notNullable().references('id').inTable('PartnerUsagePeriod').onDelete('RESTRICT');
    t.text('funding').notNullable();                                    // allowance | pack | overage | exception | unlimited
    t.text('fundingId');                                                // allowance id | pack id | authorisation id | default_plan
    t.decimal('quantity', 18, 3).notNullable();
    t.text('reason');                                                   // code, for exceptions
    t.text('dedupeKey').notNullable().unique();
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.index(['eventId']);
    t.index(['billingAccountId', 'meterId', 'periodId', 'funding']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageAllocation" ADD CONSTRAINT partner_usage_allocation_ck CHECK ("isTest" = true
    AND funding IN ('unlimited','allowance','pack','overage','exception') AND quantity <> 0 AND (reason IS NULL OR reason ~ ${CODE}))`);

  await knex.schema.createTable('PartnerUsageRating', (t) => {
    t.text('id').primary();
    t.text('allocationId').notNullable().unique().references('id').inTable('PartnerUsageAllocation').onDelete('RESTRICT');
    t.text('eventId').notNullable().references('id').inTable('PartnerUsageEvent').onDelete('RESTRICT');
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('meterId').notNullable().references('id').inTable('PartnerUsageMeter').onDelete('RESTRICT');
    t.text('meterVersionId').notNullable().references('id').inTable('PartnerUsageMeterVersion').onDelete('RESTRICT');
    t.text('rateVersionId').notNullable().references('id').inTable('PartnerUsageRateVersion').onDelete('RESTRICT');
    t.text('periodId').notNullable().references('id').inTable('PartnerUsagePeriod').onDelete('RESTRICT');
    t.text('arrangementId');                                            // the commercial arrangement that decided a discount, if any
    t.decimal('allocatedQty', 18, 3).notNullable();
    t.decimal('billableQty', 18, 3).notNullable();
    t.bigInteger('unitPriceTzs').notNullable();
    t.bigInteger('amountTzs').notNullable();                            // billableQty × unitPriceTzs, before discount and tax
    t.integer('discountPercent').notNullable().defaultTo(0);
    t.text('currency').notNullable().defaultTo('TZS');
    t.text('status').notNullable().defaultTo('rated');                 // rated | held | invoiced | void
    t.text('holdReason');
    t.text('chargeId').references('id').inTable('PartnerCharge').onDelete('RESTRICT');
    t.text('sourceKey').notNullable().unique();                        // usage-rating:<allocation id>
    ts(t, 'ratedAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.index(['periodId', 'status']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageRating" ADD CONSTRAINT partner_usage_rating_ck CHECK ("isTest" = true AND currency = 'TZS'
    AND status IN ('rated','held','invoiced','void') AND "billableQty" >= 0 AND "unitPriceTzs" >= 0 AND "amountTzs" >= 0
    AND "discountPercent" BETWEEN 0 AND 100 AND (status <> 'invoiced' OR "chargeId" IS NOT NULL) AND ("holdReason" IS NULL OR "holdReason" ~ ${CODE}))`);

  // ── Exceptions, disputes, adapter cursors ─────────────────────────────────
  await knex.schema.createTable('PartnerUsageException', (t) => {
    t.text('id').primary();
    t.text('kind').notNullable();             // missing_ledger_entry | missing_source | duplicate | quantity_mismatch | unallocated | unrated |
                                              // price_mismatch | duplicate_charge | paid_unapplied | unresolved_dispute | unfunded_usage |
                                              // undelivered_message | over_operational_cap
    t.text('billingAccountId').references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('meterId').references('id').inTable('PartnerUsageMeter').onDelete('RESTRICT');
    t.text('eventId').references('id').inTable('PartnerUsageEvent').onDelete('RESTRICT');
    t.text('periodId').references('id').inTable('PartnerUsagePeriod').onDelete('RESTRICT');
    t.text('sourceRef');                                                // ids only
    t.jsonb('detail');                                                  // counts and codes only
    t.text('dedupeKey').notNullable().unique();
    t.text('status').notNullable().defaultTo('open');                  // open | resolved
    t.text('resolution'); t.text('resolvedBy'); ts(t, 'resolvedAt');
    ts(t, 'detectedAt', false).defaultTo(knex.fn.now());
    testOnly(t);
    t.index(['status', 'kind']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageException" ADD CONSTRAINT partner_usage_exception_ck CHECK ("isTest" = true AND kind ~ ${CODE} AND status IN ('open','resolved')
    AND (status = 'open') = ("resolvedAt" IS NULL))`);

  await knex.schema.createTable('PartnerUsageDispute', (t) => {
    t.text('id').primary();
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('eventId').notNullable().references('id').inTable('PartnerUsageEvent').onDelete('RESTRICT');
    t.decimal('disputedQty', 18, 3).notNullable();
    t.text('reason').notNullable();                                     // code
    t.text('note');
    t.text('supportingRef');
    t.text('raisedBy').notNullable(); t.text('raisedRole').notNullable(); // admin | partner
    t.text('status').notNullable().defaultTo('open');                  // open | under_review | accepted | rejected
    t.text('reviewNote'); t.text('reviewedBy');
    t.text('correctionEventId').references('id').inTable('PartnerUsageEvent').onDelete('RESTRICT');
    t.text('requestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    ts(t, 'createdAt', false).defaultTo(knex.fn.now()); ts(t, 'resolvedAt');
    testOnly(t);
    t.index(['status']);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageDispute" ADD CONSTRAINT partner_usage_dispute_ck CHECK ("isTest" = true AND "disputedQty" > 0 AND reason ~ ${CODE}
    AND status IN ('open','under_review','accepted','rejected') AND "raisedRole" IN ('admin','partner')
    AND (status IN ('open','under_review')) = ("resolvedAt" IS NULL))`);
  // One open dispute per event.
  await knex.raw(`CREATE UNIQUE INDEX partner_usage_dispute_open_uq ON "PartnerUsageDispute" ("eventId") WHERE status IN ('open','under_review')`);

  await knex.schema.createTable('PartnerUsageSourceCursor', (t) => {
    t.text('adapter').primary();
    ts(t, 'readUntil', false);                                          // source rows updated before this were read
    t.integer('lastBatch').notNullable().defaultTo(0);
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
  });

  // ── Append-only tables ────────────────────────────────────────────────────
  await knex.raw(`
    CREATE TRIGGER partner_usage_allocation_ao BEFORE UPDATE OR DELETE ON "PartnerUsageAllocation" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();
    CREATE TRIGGER partner_usage_pack_event_ao BEFORE UPDATE OR DELETE ON "PartnerUsagePackEvent" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();
  `);

  // ── Add-on engine: consumption packs ──────────────────────────────────────
  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_addon_version_ck'`)).rows[0].d;
  const widened = def.replace(`'metered'::text])`, `'metered'::text, 'consumption_pack'::text])`);
  if (widened === def) throw new Error('partner_addon_version_ck: kind list not found');
  await knex.raw('ALTER TABLE "PartnerAddOnVersion" DROP CONSTRAINT partner_addon_version_ck');
  await knex.raw(`ALTER TABLE "PartnerAddOnVersion" ADD CONSTRAINT partner_addon_version_ck ${widened}`);

  // ── Request kinds ─────────────────────────────────────────────────────────
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${list([...KINDS_BEFORE, ...USAGE_KINDS])}))`);

  // ── Seed: the meter definitions (not billable) ────────────────────────────
  const at = new Date('2026-12-12T00:00:00Z');
  for (const [key, name, partnerTypes, unit, sourceSystem, sourceEventType, impl, completion, reconciliation, description] of METERS) {
    const id = `pum_${key.replace(/\./g, '_')}`;
    await knex('PartnerUsageMeter').insert({ id, key, name, partnerTypes, unit, sourceSystem, sourceEventType, description, status: 'active', createdBy: 'migration', createdAt: at });
    await knex('PartnerUsageMeterVersion').insert({
      id: `${id}_v1`, meterId: id, version: 1, status: 'approved', implementationStatus: impl, completionRule: completion, quantityPrecision: 0, aggregation: 'sum',
      reconciliationPolicy: reconciliation, billable: false, operationalCapKey: key === 'comms.sms' ? 'sms.message_length' : null,
      effectiveFrom: at, decisionRef: 'P4c meter assessment 2026-12-12 (definition only; not billable)', createdBy: 'migration', approvedBy: 'migration_review', approvedAt: at, createdAt: at, isTest: true,
    });
  }
};

exports.down = async function down(knex) {
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${list(KINDS_BEFORE)}))`);
  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_addon_version_ck'`)).rows[0].d;
  await knex.raw('ALTER TABLE "PartnerAddOnVersion" DROP CONSTRAINT partner_addon_version_ck');
  await knex.raw(`ALTER TABLE "PartnerAddOnVersion" ADD CONSTRAINT partner_addon_version_ck ${def.replace(`, 'consumption_pack'::text])`, '])')}`);
  for (const t of ['PartnerUsageSourceCursor', 'PartnerUsageDispute', 'PartnerUsageException', 'PartnerUsageRating', 'PartnerUsageAllocation',
    'PartnerUsageReservation', 'PartnerUsagePackEvent', 'PartnerUsagePack', 'PartnerUsageBudget', 'PartnerUsageOverageAuthorization',
    'PartnerUsageRateVersion', 'PartnerUsageAllowance', 'PartnerUsageEvent', 'PartnerUsagePeriod', 'PartnerUsageMeterVersion', 'PartnerUsageMeter']) {
    await knex.schema.dropTableIfExists(t);
  }
  await knex.raw('DROP FUNCTION IF EXISTS partner_usage_meter_version_guard()');
  await knex.raw('DROP FUNCTION IF EXISTS partner_usage_event_guard()');
  await knex.raw('DROP FUNCTION IF EXISTS partner_usage_rate_guard()');
  await knex.raw('DROP FUNCTION IF EXISTS partner_usage_period_guard()');
};
