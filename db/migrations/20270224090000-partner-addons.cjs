// Partner monetisation · P4b Modular add-ons (docs/partner-addons-api.md).
// ADDITIVE ONLY. Nothing here is read while PARTNER_ADDONS is off, and nothing is seeded: no add-on, no price.
// Every add-on document is a TEST document ("isTest" = true checks), as in P4.
//
// An add-on is a capability a partner can buy, be given or be assigned on top of whatever plan they are on,
// the free default plan included. It reuses the P4 engine: an add-on purchase is a PartnerCharge on a
// PartnerInvoice, paid through a payment notice. There is no second payment engine.
//
// New tables
//   PartnerAddOn             the product: a stable key, a name, a family, the partner types it is for.
//   PartnerAddOnVersion      what one version grants and how it is sold. Immutable once approved (trigger).
//   PartnerAddOnPrice        price of a version per billing period, or one-time.
//   PartnerAddOnEligibility  who may hold a version: by plan, plan rank or cohort (allow / deny).
//   PartnerAddOnDependency   other add-ons a version requires, or cannot be held with.
//   PartnerAddOnOrder        a purchase intent (partner or staff). Fulfilled by a verified, approved payment.
//   PartnerAddOnInstance     an add-on a billing account holds: bought, complimentary or promotional.
//   PartnerAddOnEvent        append-only add-on history.
// Changed
//   PartnerCharge            + addOnInstanceId (which add-on a charge pays for).
//   PartnerFinancialRequest  kinds + addon_version_publish, addon_version_retire, addon_price_set, addon_grant, addon_end.
//
// Test cleanup: as in the P2 and P4 migrations, a session on an isolated CI database with
// fitflex.audit_test_bypass = 'on' may DELETE protected rows. Ignored elsewhere.
//
// down: drops everything above. NEVER run it where real commercial records exist.

const list = (a) => a.map(v => `'${v}'`).join(', ');
const OLD_REQUEST_KINDS = ['billing_policy_publish', 'tax_policy_publish', 'plan_price_set', 'one_time_charge', 'charge_release', 'charge_cancel',
  'invoice_void', 'credit_note', 'account_credit', 'debit_adjustment', 'unused_prepaid_credit', 'duplicate_payment_credit',
  'refund_request', 'payment_reversal', 'trial_extension', 'subscription_period_correction'];
const REQUEST_KINDS = [...OLD_REQUEST_KINDS, 'addon_version_publish', 'addon_version_retire', 'addon_price_set', 'addon_grant', 'addon_end'];
const KINDS = ['boolean_feature', 'additive_capacity', 'max_value', 'fixed_pack', 'time_limited', 'professional_service', 'metered'];
const MERGES = ['grant', 'add', 'max', 'none'];
const BILLING_MODELS = ['recurring', 'one_time', 'complimentary', 'promotional'];
const PERIODS = ['monthly', 'quarterly', 'annual'];
const PRICE_PERIODS = [...PERIODS, 'one_time'];
const INSTANCE_STATUSES = ['payment_pending', 'active', 'grace', 'cancelled', 'expired'];

exports.up = async function up(knex) {
  await knex.schema.createTable('PartnerAddOn', (t) => {
    t.text('id').primary();
    t.text('key').notNullable().unique(); // stable product key, never reused
    t.text('name').notNullable();
    t.text('nameSw');
    t.text('description');
    t.text('family').notNullable(); // capacity | operations | engagement | sales | presence | coaching | insight | service | other
    t.specificType('partnerTypes', 'text[]').notNullable();
    t.text('status').notNullable().defaultTo('active'); // active | retired
    t.text('createdBy').notNullable();
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
  await knex.raw(`ALTER TABLE "PartnerAddOn" ADD CONSTRAINT partner_addon_ck CHECK (status IN ('active','retired') AND key ~ '^[a-z0-9_.]{2,80}$' AND array_length("partnerTypes", 1) >= 1)`);

  await knex.schema.createTable('PartnerAddOnVersion', (t) => {
    t.text('id').primary();
    t.text('addOnId').notNullable().references('id').inTable('PartnerAddOn').onDelete('RESTRICT');
    t.integer('version').notNullable();
    t.text('status').notNullable().defaultTo('draft'); // draft | approved | retired  (commercial publication)
    t.text('implementationStatus').notNullable().defaultTo('implemented'); // implemented | planned (a planned add-on cannot be published)
    t.text('kind').notNullable();
    t.jsonb('grants').notNullable(); // { features: { key: true }, limits: { key: n } }
    t.text('mergeMethod').notNullable();
    t.text('billingModel').notNullable();
    t.text('billingPeriod'); // recurring only: the period it is sold for by default
    t.text('activationPolicy').notNullable().defaultTo('on_payment'); // on_payment | immediate
    t.text('expiryPolicy').notNullable().defaultTo('with_billing_period'); // with_billing_period | after_days | never
    t.integer('durationDays'); // after_days only
    t.text('renewalPolicy').notNullable().defaultTo('none'); // renews | none
    t.integer('minQuantity').notNullable().defaultTo(1);
    t.integer('maxQuantity').notNullable().defaultTo(1); // the most one account may hold at a time
    t.text('taxPolicyRef'); // which tax configuration applies if not the account's own; a reference, never a rate
    t.text('agreementRef'); // the commercial agreement or terms it is sold under
    t.timestamp('effectiveFrom', { useTz: true });
    t.timestamp('effectiveTo', { useTz: true });
    t.text('reason');
    t.text('requestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('createdBy').notNullable();
    t.text('approvedBy');
    t.timestamp('approvedAt', { useTz: true });
    t.boolean('isTest').notNullable().defaultTo(true);
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.unique(['addOnId', 'version']);
  });
  await knex.raw(`ALTER TABLE "PartnerAddOnVersion" ADD CONSTRAINT partner_addon_version_ck CHECK (
    status IN ('draft','approved','retired') AND "implementationStatus" IN ('implemented','planned')
    AND kind IN (${list(KINDS)}) AND "mergeMethod" IN (${list(MERGES)}) AND "billingModel" IN (${list(BILLING_MODELS)})
    AND ("billingPeriod" IS NULL OR "billingPeriod" IN (${list(PERIODS)}))
    AND "activationPolicy" IN ('on_payment','immediate') AND "expiryPolicy" IN ('with_billing_period','after_days','never')
    AND "renewalPolicy" IN ('renews','none') AND "minQuantity" >= 1 AND "maxQuantity" >= "minQuantity" AND "maxQuantity" <= 1000
    AND (("expiryPolicy" = 'after_days') = ("durationDays" IS NOT NULL)) AND ("durationDays" IS NULL OR ("durationDays" BETWEEN 1 AND 3660))
    AND "isTest" = true)`);
  // Metered add-ons are reserved for the usage phase: one can be drafted for design, never approved.
  await knex.raw(`ALTER TABLE "PartnerAddOnVersion" ADD CONSTRAINT partner_addon_version_metered_ck CHECK (kind <> 'metered' OR status = 'draft')`);
  await knex.raw(`ALTER TABLE "PartnerAddOnVersion" ADD CONSTRAINT partner_addon_version_planned_ck CHECK ("implementationStatus" = 'implemented' OR status = 'draft')`);
  await knex.raw(`ALTER TABLE "PartnerAddOnVersion" ADD CONSTRAINT partner_addon_version_approved_ck CHECK (status = 'draft' OR ("approvedBy" IS NOT NULL AND "approvedBy" <> "createdBy" AND "effectiveFrom" IS NOT NULL))`);

  await knex.schema.createTable('PartnerAddOnPrice', (t) => {
    t.text('id').primary();
    t.text('addOnVersionId').notNullable().references('id').inTable('PartnerAddOnVersion').onDelete('RESTRICT');
    t.text('billingPeriod').notNullable(); // monthly | quarterly | annual | one_time
    t.bigInteger('priceTzs').notNullable(); // per unit of quantity
    t.text('currency').notNullable().defaultTo('TZS');
    t.timestamp('effectiveFrom', { useTz: true }).notNullable();
    t.timestamp('effectiveTo', { useTz: true });
    t.text('requestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('requestedBy').notNullable();
    t.text('approvedBy').notNullable();
    t.boolean('isTest').notNullable().defaultTo(true);
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
  await knex.raw(`ALTER TABLE "PartnerAddOnPrice" ADD CONSTRAINT partner_addon_price_ck CHECK ("billingPeriod" IN (${list(PRICE_PERIODS)}) AND "priceTzs" >= 0 AND currency = 'TZS' AND "isTest" = true AND "requestedBy" <> "approvedBy")`);
  await knex.raw(`CREATE UNIQUE INDEX partner_addon_price_open_uq ON "PartnerAddOnPrice" ("addOnVersionId", "billingPeriod") WHERE "effectiveTo" IS NULL`);

  await knex.schema.createTable('PartnerAddOnEligibility', (t) => {
    t.text('id').primary();
    t.text('addOnVersionId').notNullable().references('id').inTable('PartnerAddOnVersion').onDelete('CASCADE');
    t.text('kind').notNullable(); // plan | min_plan_rank | max_plan_rank | cohort
    t.text('refId'); // a PartnerPlan id or a PartnerCohort id
    t.integer('value'); // a plan rank
    t.text('effect').notNullable().defaultTo('allow'); // allow | deny
    t.index(['addOnVersionId']);
  });
  await knex.raw(`ALTER TABLE "PartnerAddOnEligibility" ADD CONSTRAINT partner_addon_eligibility_ck CHECK (kind IN ('plan','min_plan_rank','max_plan_rank','cohort') AND effect IN ('allow','deny')
    AND ((kind IN ('plan','cohort')) = ("refId" IS NOT NULL)) AND ((kind IN ('min_plan_rank','max_plan_rank')) = (value IS NOT NULL)))`);

  await knex.schema.createTable('PartnerAddOnDependency', (t) => {
    t.text('id').primary();
    t.text('addOnVersionId').notNullable().references('id').inTable('PartnerAddOnVersion').onDelete('CASCADE');
    t.text('kind').notNullable(); // requires | incompatible
    t.text('otherAddOnId').notNullable().references('id').inTable('PartnerAddOn').onDelete('RESTRICT');
    t.unique(['addOnVersionId', 'kind', 'otherAddOnId']);
  });
  await knex.raw(`ALTER TABLE "PartnerAddOnDependency" ADD CONSTRAINT partner_addon_dependency_ck CHECK (kind IN ('requires','incompatible'))`);

  await knex.schema.createTable('PartnerAddOnInstance', (t) => {
    t.text('id').primary();
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('addOnId').notNullable().references('id').inTable('PartnerAddOn').onDelete('RESTRICT');
    t.text('addOnVersionId').notNullable().references('id').inTable('PartnerAddOnVersion').onDelete('RESTRICT');
    t.text('status').notNullable();
    t.text('source').notNullable(); // purchase | complimentary | promotional
    t.integer('quantity').notNullable().defaultTo(1);
    t.text('billingPeriod'); // monthly | quarterly | annual | one_time | null (granted)
    t.integer('anchorDay');
    t.timestamp('currentPeriodStart', { useTz: true });
    t.timestamp('currentPeriodEnd', { useTz: true }); // null = no end (a one-time add-on that never expires)
    t.timestamp('graceEndsAt', { useTz: true });
    t.boolean('cancelAtPeriodEnd').notNullable().defaultTo(false);
    t.text('cancelReason');
    t.text('endReason');
    t.text('invoiceId'); // the invoice that last paid for it
    t.text('requestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT'); // the approval that granted it
    t.text('agreementRef');
    t.text('createdBy').notNullable();
    t.boolean('isTest').notNullable().defaultTo(true);
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['billingAccountId', 'status']);
    t.index(['status', 'currentPeriodEnd']);
  });
  await knex.raw(`ALTER TABLE "PartnerAddOnInstance" ADD CONSTRAINT partner_addon_instance_ck CHECK (status IN (${list(INSTANCE_STATUSES)}) AND source IN ('purchase','complimentary','promotional')
    AND quantity BETWEEN 1 AND 1000 AND "isTest" = true AND (source = 'purchase' OR "requestId" IS NOT NULL))`);

  await knex.schema.createTable('PartnerAddOnOrder', (t) => {
    t.text('id').primary();
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('addOnVersionId').notNullable().references('id').inTable('PartnerAddOnVersion').onDelete('RESTRICT');
    t.text('instanceId').notNullable().references('id').inTable('PartnerAddOnInstance').onDelete('RESTRICT');
    t.integer('quantity').notNullable();
    t.text('billingPeriod').notNullable();
    t.bigInteger('unitPriceTzs').notNullable();
    t.text('status').notNullable().defaultTo('pending'); // pending | fulfilled | cancelled | expired
    t.text('chargeId');
    t.text('invoiceId');
    t.text('orderedBy').notNullable();
    t.text('orderedRole').notNullable(); // partner | admin
    t.boolean('isTest').notNullable().defaultTo(true);
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['billingAccountId', 'status']);
  });
  await knex.raw(`ALTER TABLE "PartnerAddOnOrder" ADD CONSTRAINT partner_addon_order_ck CHECK (status IN ('pending','fulfilled','cancelled','expired') AND "orderedRole" IN ('partner','admin') AND quantity >= 1 AND "isTest" = true)`);

  await knex.schema.createTable('PartnerAddOnEvent', (t) => {
    t.text('id').primary();
    t.timestamp('at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.text('billingAccountId');
    t.text('addOnId');
    t.text('kind').notNullable();
    t.text('refType');
    t.text('refId');
    t.text('actorId');
    t.text('dedupeKey').unique();
    t.jsonb('data');
    t.index(['billingAccountId', 'at']);
    t.index(['addOnId', 'at']);
  });

  await knex.raw(`
    CREATE FUNCTION partner_addon_version_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'An approved add-on version cannot be deleted' USING ERRCODE = 'P0001'; END IF;
        RETURN OLD;
      END IF;
      IF OLD.status = 'draft' THEN RETURN NEW; END IF;
      IF NEW.status = 'draft' THEN RAISE EXCEPTION 'An approved add-on version cannot go back to draft' USING ERRCODE = 'P0001'; END IF;
      IF (NEW."addOnId", NEW.version, NEW."implementationStatus", NEW.kind, NEW.grants::text, NEW."mergeMethod", NEW."billingModel", NEW."billingPeriod",
          NEW."activationPolicy", NEW."expiryPolicy", NEW."durationDays", NEW."renewalPolicy", NEW."minQuantity", NEW."maxQuantity", NEW."taxPolicyRef",
          NEW."agreementRef", NEW."effectiveFrom", NEW."createdBy", NEW."approvedBy", NEW."approvedAt", NEW."requestId")
         IS DISTINCT FROM
         (OLD."addOnId", OLD.version, OLD."implementationStatus", OLD.kind, OLD.grants::text, OLD."mergeMethod", OLD."billingModel", OLD."billingPeriod",
          OLD."activationPolicy", OLD."expiryPolicy", OLD."durationDays", OLD."renewalPolicy", OLD."minQuantity", OLD."maxQuantity", OLD."taxPolicyRef",
          OLD."agreementRef", OLD."effectiveFrom", OLD."createdBy", OLD."approvedBy", OLD."approvedAt", OLD."requestId") THEN
        RAISE EXCEPTION 'An approved add-on version cannot be changed; publish a new version' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_addon_version_guard_trg BEFORE UPDATE OR DELETE ON "PartnerAddOnVersion" FOR EACH ROW EXECUTE FUNCTION partner_addon_version_guard();

    -- Eligibility and dependency rows belong to a version: they are fixed with it.
    CREATE FUNCTION partner_addon_rule_guard() RETURNS trigger AS $$
    DECLARE st text;
    BEGIN
      IF TG_OP = 'DELETE' AND partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
      SELECT status INTO st FROM "PartnerAddOnVersion" WHERE id = COALESCE(NEW."addOnVersionId", OLD."addOnVersionId");
      IF st IS NOT NULL AND st <> 'draft' THEN RAISE EXCEPTION 'The rules of an approved add-on version cannot be changed' USING ERRCODE = 'P0001'; END IF;
      RETURN COALESCE(NEW, OLD);
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_addon_eligibility_guard_trg BEFORE INSERT OR UPDATE OR DELETE ON "PartnerAddOnEligibility" FOR EACH ROW EXECUTE FUNCTION partner_addon_rule_guard();
    CREATE TRIGGER partner_addon_dependency_guard_trg BEFORE INSERT OR UPDATE OR DELETE ON "PartnerAddOnDependency" FOR EACH ROW EXECUTE FUNCTION partner_addon_rule_guard();
    CREATE TRIGGER partner_addon_event_ao BEFORE UPDATE OR DELETE ON "PartnerAddOnEvent" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();
  `);

  await knex.schema.alterTable('PartnerCharge', (t) => {
    t.text('addOnInstanceId').references('id').inTable('PartnerAddOnInstance').onDelete('RESTRICT');
    t.index(['addOnInstanceId']);
  });
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${list(REQUEST_KINDS)}))`);
};

exports.down = async function down(knex) {
  await knex.raw(`DELETE FROM "PartnerCharge" WHERE "addOnInstanceId" IS NOT NULL AND "invoiceId" IS NULL`);
  await knex.schema.alterTable('PartnerCharge', (t) => { t.dropColumn('addOnInstanceId'); });
  for (const t of ['PartnerAddOnEvent', 'PartnerAddOnOrder', 'PartnerAddOnInstance', 'PartnerAddOnDependency', 'PartnerAddOnEligibility', 'PartnerAddOnPrice', 'PartnerAddOnVersion', 'PartnerAddOn']) {
    await knex.raw(`DROP TABLE IF EXISTS "${t}" CASCADE`);
  }
  for (const f of ['partner_addon_version_guard', 'partner_addon_rule_guard']) await knex.raw(`DROP FUNCTION IF EXISTS ${f}() CASCADE`);
  await knex.raw(`SET LOCAL fitflex.audit_test_bypass = 'on'`).catch(() => {});
  await knex.raw(`DELETE FROM "PartnerFinancialRequest" WHERE kind LIKE 'addon_%'`).catch(() => {});
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${list(OLD_REQUEST_KINDS)}))`);
};
