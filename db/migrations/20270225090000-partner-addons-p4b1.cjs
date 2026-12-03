// Partner monetisation · P4b.1 completion of modular add-ons (docs/partner-addons-api.md).
// ADDITIVE ONLY. Nothing is seeded except two facts about the system itself (below). Everything stays behind
// PARTNER_ADDONS, every add-on record stays a TEST record, and enforcement stays capped at shadow.
//
// Facts recorded (not commercial configuration):
//   - PartnerFeature."operationalCap": the most the SYSTEM can hold of something, whatever a plan or add-on says.
//     gym.gallery_photos = 10 (the listing holds at most 10 photographs today). No cap is raised here.
//   - Promotions (gym / trainer / vendor) are "partial": placements exist but are run by FitFlex staff; a partner
//     cannot be given one by an entitlement. A partial capability cannot be sold, like a planned one.
//
// New
//   PartnerAddOnFamily          configurable commercial product families (classifications, not products).
//   PartnerShadowFailureDaily   how many shadow observations failed to record per day (P3 backlog BL-4).
// Changed
//   PartnerFeature         + operationalCap; availability may be 'partial'.
//   PartnerAddOn           + familyKey.
//   PartnerAddOnVersion    + billingAlignment (independent | subscription), firstPeriodPolicy, decisionRef.
//   PartnerAddOnEligibility  kinds + account (one partner), requires_feature.
//   PartnerAddOnPrice      period + initial_period (an approved price for the first, shorter aligned period).
//   PartnerAddOnInstance   + scheduled status, startsAt, pendingQuantity, alignedSubscriptionId, fulfilment fields,
//                            redundantSince, renewalStopped, renewalStopReason.
//   PartnerInvoice         + separateReason (why a charge was not put on an existing draft).
//   PartnerFinancialRequest  kinds + addon_extend.
//
// down: removes only what this migration added. NEVER run it where real commercial records exist.

const list = (a) => a.map(v => `'${v}'`).join(', ');
const BASE_KINDS = ['billing_policy_publish', 'tax_policy_publish', 'plan_price_set', 'one_time_charge', 'charge_release', 'charge_cancel',
  'invoice_void', 'credit_note', 'account_credit', 'debit_adjustment', 'unused_prepaid_credit', 'duplicate_payment_credit',
  'refund_request', 'payment_reversal', 'trial_extension', 'subscription_period_correction',
  'addon_version_publish', 'addon_version_retire', 'addon_price_set', 'addon_grant', 'addon_end'];
const PERIODS = ['monthly', 'quarterly', 'annual'];
const OLD_STATUSES = ['payment_pending', 'active', 'grace', 'cancelled', 'expired'];
const VERSION_COLUMNS = `"addOnId", version, "implementationStatus", kind, grants::text, "mergeMethod", "billingModel", "billingPeriod",
          "activationPolicy", "expiryPolicy", "durationDays", "renewalPolicy", "minQuantity", "maxQuantity", "taxPolicyRef",
          "agreementRef", "effectiveFrom", "createdBy", "approvedBy", "approvedAt", "requestId"`;
const guard = (columns) => `
    CREATE OR REPLACE FUNCTION partner_addon_version_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'An approved add-on version cannot be deleted' USING ERRCODE = 'P0001'; END IF;
        RETURN OLD;
      END IF;
      IF OLD.status = 'draft' THEN RETURN NEW; END IF;
      IF NEW.status = 'draft' THEN RAISE EXCEPTION 'An approved add-on version cannot go back to draft' USING ERRCODE = 'P0001'; END IF;
      IF (${columns.replace(/"(\w+)"/g, 'NEW."$1"').replace(/\b(version|kind|grants)\b/g, 'NEW.$1')})
         IS DISTINCT FROM
         (${columns.replace(/"(\w+)"/g, 'OLD."$1"').replace(/\b(version|kind|grants)\b/g, 'OLD.$1')}) THEN
        RAISE EXCEPTION 'An approved add-on version cannot be changed; publish a new version' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;`;

exports.up = async function up(knex) {
  // ── Registry: operational caps and the "partial" class ─────────────────────
  await knex.schema.alterTable('PartnerFeature', (t) => { t.integer('operationalCap'); });
  await knex.raw('ALTER TABLE "PartnerFeature" DROP CONSTRAINT partner_feature_availability_ck');
  await knex.raw(`ALTER TABLE "PartnerFeature" ADD CONSTRAINT partner_feature_availability_ck CHECK (availability IN ('implemented', 'partial', 'planned'))`);
  await knex.raw(`ALTER TABLE "PartnerFeature" ADD CONSTRAINT partner_feature_cap_ck CHECK ("operationalCap" IS NULL OR ("operationalCap" >= 1 AND "entitlementType" = 'limit'))`);
  await knex('PartnerFeature').where({ key: 'gym.gallery_photos' }).update({ operationalCap: 10 });
  await knex('PartnerFeature').whereIn('key', ['gym.promotions', 'trainer.promotions', 'vendor.promotions']).where({ availability: 'planned' }).update({ availability: 'partial' });

  // ── Families ───────────────────────────────────────────────────────────────
  await knex.schema.createTable('PartnerAddOnFamily', (t) => {
    t.text('key').primary();
    t.text('name').notNullable();
    t.text('nameSw');
    t.text('description');
    t.integer('sortOrder').notNullable().defaultTo(0);
    t.text('status').notNullable().defaultTo('active'); // active | retired
    t.text('createdBy').notNullable();
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
  await knex.raw(`ALTER TABLE "PartnerAddOnFamily" ADD CONSTRAINT partner_addon_family_ck CHECK (status IN ('active','retired') AND key ~ '^[a-z0-9_]{2,40}$')`);
  await knex.schema.alterTable('PartnerAddOn', (t) => { t.text('familyKey').references('key').inTable('PartnerAddOnFamily').onDelete('RESTRICT'); });

  // ── Versions: alignment with the base subscription ─────────────────────────
  await knex.schema.alterTable('PartnerAddOnVersion', (t) => {
    t.text('billingAlignment').notNullable().defaultTo('independent'); // independent | subscription
    t.text('firstPeriodPolicy').notNullable().defaultTo('full_period'); // full_period | future_activation | initial_price
    t.text('decisionRef'); // the business decision this version rests on (kept with the approval)
  });
  await knex.raw(`ALTER TABLE "PartnerAddOnVersion" ADD CONSTRAINT partner_addon_version_alignment_ck CHECK (
    "billingAlignment" IN ('independent','subscription') AND "firstPeriodPolicy" IN ('full_period','future_activation','initial_price')
    AND ("billingAlignment" = 'independent' OR "billingModel" = 'recurring')
    AND (("billingAlignment" = 'independent') = ("firstPeriodPolicy" = 'full_period')))`);
  await knex.raw(guard(`${VERSION_COLUMNS}, "billingAlignment", "firstPeriodPolicy"`));

  await knex.raw('ALTER TABLE "PartnerAddOnPrice" DROP CONSTRAINT partner_addon_price_ck');
  await knex.raw(`ALTER TABLE "PartnerAddOnPrice" ADD CONSTRAINT partner_addon_price_ck CHECK ("billingPeriod" IN (${list([...PERIODS, 'one_time', 'initial_period'])}) AND "priceTzs" >= 0 AND currency = 'TZS' AND "isTest" = true AND "requestedBy" <> "approvedBy")`);

  await knex.raw('ALTER TABLE "PartnerAddOnEligibility" DROP CONSTRAINT partner_addon_eligibility_ck');
  await knex.raw(`ALTER TABLE "PartnerAddOnEligibility" ADD CONSTRAINT partner_addon_eligibility_ck CHECK (kind IN ('plan','min_plan_rank','max_plan_rank','cohort','account','requires_feature') AND effect IN ('allow','deny')
    AND ((kind IN ('plan','cohort','account','requires_feature')) = ("refId" IS NOT NULL)) AND ((kind IN ('min_plan_rank','max_plan_rank')) = (value IS NOT NULL))
    AND (kind <> 'requires_feature' OR effect = 'allow'))`);

  // ── Instances: future start, quantity change, alignment, fulfilment, redundancy ─
  await knex.schema.alterTable('PartnerAddOnInstance', (t) => {
    t.timestamp('startsAt', { useTz: true }); // asked-for start; null = when it is paid or granted
    t.integer('pendingQuantity'); // a lower quantity booked for the next renewal
    t.text('alignedSubscriptionId').references('id').inTable('PartnerSubscription').onDelete('RESTRICT');
    t.text('fulfilmentStatus').notNullable().defaultTo('not_required'); // not_required | pending | in_progress | delivered | cancelled
    t.timestamp('fulfilledAt', { useTz: true });
    t.text('fulfilledBy');
    t.text('fulfilmentNote');
    t.timestamp('redundantSince', { useTz: true }); // the base plan now includes everything this add-on gives
    t.boolean('renewalStopped').notNullable().defaultTo(false);
    t.text('renewalStopReason');
  });
  await knex.raw('ALTER TABLE "PartnerAddOnInstance" DROP CONSTRAINT partner_addon_instance_ck');
  await knex.raw(`ALTER TABLE "PartnerAddOnInstance" ADD CONSTRAINT partner_addon_instance_ck CHECK (status IN (${list([...OLD_STATUSES, 'scheduled'])}) AND source IN ('purchase','complimentary','promotional')
    AND quantity BETWEEN 1 AND 1000 AND "isTest" = true AND (source = 'purchase' OR "requestId" IS NOT NULL)
    AND ("pendingQuantity" IS NULL OR ("pendingQuantity" >= 1 AND "pendingQuantity" < quantity))
    AND "fulfilmentStatus" IN ('not_required','pending','in_progress','delivered','cancelled'))`);

  await knex.schema.alterTable('PartnerInvoice', (t) => { t.text('separateReason'); });

  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${list([...BASE_KINDS, 'addon_extend'])}))`);

  // ── Shadow observation failures (BL-4) ─────────────────────────────────────
  await knex.schema.createTable('PartnerShadowFailureDaily', (t) => {
    t.date('day').notNullable();
    t.text('featureKey').notNullable();
    t.integer('count').notNullable().defaultTo(0);
    t.text('lastError'); // an error message; never request content
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.primary(['day', 'featureKey']);
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists('PartnerShadowFailureDaily');
  await knex.raw(`SET LOCAL fitflex.audit_test_bypass = 'on'`).catch(() => {});
  await knex.raw(`DELETE FROM "PartnerFinancialRequest" WHERE kind = 'addon_extend'`).catch(() => {});
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${list(BASE_KINDS)}))`);
  await knex.schema.alterTable('PartnerInvoice', (t) => { t.dropColumn('separateReason'); });
  await knex.raw(`DELETE FROM "PartnerAddOnInstance" WHERE status = 'scheduled'`);
  await knex.raw('ALTER TABLE "PartnerAddOnInstance" DROP CONSTRAINT partner_addon_instance_ck');
  await knex.schema.alterTable('PartnerAddOnInstance', (t) => {
    for (const c of ['startsAt', 'pendingQuantity', 'alignedSubscriptionId', 'fulfilmentStatus', 'fulfilledAt', 'fulfilledBy', 'fulfilmentNote', 'redundantSince', 'renewalStopped', 'renewalStopReason']) t.dropColumn(c);
  });
  await knex.raw(`ALTER TABLE "PartnerAddOnInstance" ADD CONSTRAINT partner_addon_instance_ck CHECK (status IN (${list(OLD_STATUSES)}) AND source IN ('purchase','complimentary','promotional')
    AND quantity BETWEEN 1 AND 1000 AND "isTest" = true AND (source = 'purchase' OR "requestId" IS NOT NULL))`);
  await knex.raw(`DELETE FROM "PartnerAddOnEligibility" WHERE kind IN ('account','requires_feature')`);
  await knex.raw('ALTER TABLE "PartnerAddOnEligibility" DROP CONSTRAINT partner_addon_eligibility_ck');
  await knex.raw(`ALTER TABLE "PartnerAddOnEligibility" ADD CONSTRAINT partner_addon_eligibility_ck CHECK (kind IN ('plan','min_plan_rank','max_plan_rank','cohort') AND effect IN ('allow','deny')
    AND ((kind IN ('plan','cohort')) = ("refId" IS NOT NULL)) AND ((kind IN ('min_plan_rank','max_plan_rank')) = (value IS NOT NULL)))`);
  await knex.raw(`DELETE FROM "PartnerAddOnPrice" WHERE "billingPeriod" = 'initial_period'`);
  await knex.raw('ALTER TABLE "PartnerAddOnPrice" DROP CONSTRAINT partner_addon_price_ck');
  await knex.raw(`ALTER TABLE "PartnerAddOnPrice" ADD CONSTRAINT partner_addon_price_ck CHECK ("billingPeriod" IN (${list([...PERIODS, 'one_time'])}) AND "priceTzs" >= 0 AND currency = 'TZS' AND "isTest" = true AND "requestedBy" <> "approvedBy")`);
  await knex.raw(guard(VERSION_COLUMNS));
  await knex.raw('ALTER TABLE "PartnerAddOnVersion" DROP CONSTRAINT partner_addon_version_alignment_ck');
  await knex.schema.alterTable('PartnerAddOnVersion', (t) => { t.dropColumn('billingAlignment'); t.dropColumn('firstPeriodPolicy'); t.dropColumn('decisionRef'); });
  await knex.schema.alterTable('PartnerAddOn', (t) => { t.dropColumn('familyKey'); });
  await knex.schema.dropTableIfExists('PartnerAddOnFamily');
  await knex('PartnerFeature').whereIn('key', ['gym.promotions', 'trainer.promotions', 'vendor.promotions']).where({ availability: 'partial' }).update({ availability: 'planned' });
  await knex.raw('ALTER TABLE "PartnerFeature" DROP CONSTRAINT partner_feature_cap_ck');
  await knex.raw('ALTER TABLE "PartnerFeature" DROP CONSTRAINT partner_feature_availability_ck');
  await knex.raw(`ALTER TABLE "PartnerFeature" ADD CONSTRAINT partner_feature_availability_ck CHECK (availability IN ('implemented', 'planned'))`);
  await knex.schema.alterTable('PartnerFeature', (t) => { t.dropColumn('operationalCap'); });
};
