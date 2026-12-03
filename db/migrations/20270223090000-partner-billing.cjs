// Partner monetisation · P4 Billing, invoicing and subscription lifecycle (docs/partner-billing-api.md).
// ADDITIVE ONLY. Nothing here is read while PARTNER_BILLING is off, and nothing is seeded: no policy, no
// tax configuration, no price, no invoice. With no approved billing policy the engine refuses to work.
//
// THE TEST CEILING. Every financial document made in this phase is a TEST document: "isTest" is NOT NULL
// DEFAULT true with CHECK ("isTest" = true) on tax policies, prices, charges, invoices, credit notes,
// payment notices and adjustments. A real invoice cannot be stored until a later migration, with the
// owner's authorisation, lifts those checks.
//
// New tables
//   PartnerFinancialRequest        maker-checker for every sensitive financial change (requestedBy <> decidedBy).
//   PartnerBillingPolicyVersion    versioned trial / grace / renewal / due-date / proration rules.
//   PartnerTaxPolicyVersion        versioned tax configuration per jurisdiction. No rate is assumed.
//   PartnerPlanPrice               price of a plan version per billing period (monthly / quarterly / annual).
//   PartnerCharge                  the charge ledger. "sourceKey" is unique: one obligation per source.
//   PartnerInvoiceNumberCounter    one row per series; numbers are taken under a row lock.
//   PartnerInvoice, PartnerInvoiceLine   immutable once issued (trigger).
//   PartnerPaymentNotice           "I have paid" against an invoice; verified, then approved by someone else.
//   PartnerPaymentAllocation       what an approved payment was applied to (invoice or account credit).
//   PartnerCreditEntry             the account-credit ledger (overpayments, credit notes, adjustments, use).
//   PartnerCreditNote              numbered correction of an issued invoice.
//   PartnerFinancialAdjustment     approved credits, debits and refund requests (nothing is disbursed).
//   PartnerBillingEvent            append-only financial history.
//   PartnerBillingNotification     notification outbox; one row per dedupe key; nothing is sent in P4.
//   PartnerSubscriptionAgreement   which agreement version a subscription was accepted under.
// Changed
//   PartnerSubscription   + payment_pending status; billingPeriod, anchorDay, graceEndsAt, policyVersionId,
//                           replacesSubscriptionId; at most one payment_pending per account.
//   PartnerBillingAccount + trialUsedAt (one standard trial per account).
//   PaymentRequest        + partnerNoticeId (the isolated PARTNER_BILLING product).
//
// Test cleanup: as in the P2 migration, a session on an isolated CI database (name ^fitflex_ci(_…)*$) with
// fitflex.audit_test_bypass = 'on' may DELETE protected rows. Updates are never bypassed. Ignored elsewhere.
//
// down: drops everything above. NEVER run it where real financial records exist.

const list = (a) => a.map(v => `'${v}'`).join(', ');
const REQUEST_KINDS = ['billing_policy_publish', 'tax_policy_publish', 'plan_price_set', 'one_time_charge', 'charge_release', 'charge_cancel',
  'invoice_void', 'credit_note', 'account_credit', 'debit_adjustment', 'unused_prepaid_credit', 'duplicate_payment_credit',
  'refund_request', 'payment_reversal', 'trial_extension', 'subscription_period_correction'];
const CHARGE_SOURCES = ['subscription_activation', 'subscription_renewal', 'one_time', 'adjustment', 'addon_recurring', 'addon_one_time', 'usage'];
const CHARGE_STATUSES = ['pending', 'held', 'invoiced', 'waived', 'cancelled'];
const INVOICE_STATUSES = ['draft', 'issued', 'partially_paid', 'paid', 'void'];
const NOTICE_STATUSES = ['submitted', 'verified', 'approved', 'rejected', 'withdrawn', 'reversed'];
const SUB_STATUSES = ['trialing', 'payment_pending', 'active', 'past_due', 'grace', 'cancelled', 'expired'];
const OLD_SUB_STATUSES = ['trialing', 'active', 'past_due', 'grace', 'cancelled', 'expired'];
const PERIODS = ['monthly', 'quarterly', 'annual'];
const TREATMENTS = ['standard', 'exempt', 'zero_rated', 'not_registered'];

const money = (t, name) => t.bigInteger(name).notNullable().defaultTo(0);
const test = (t) => t.boolean('isTest').notNullable().defaultTo(true);

exports.up = async function up(knex) {
  await knex.schema.createTable('PartnerFinancialRequest', (t) => {
    t.text('id').primary();
    t.text('kind').notNullable();
    t.text('billingAccountId').references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.jsonb('payload').notNullable();
    t.jsonb('summary');
    t.text('reason').notNullable();
    t.text('documentRef');
    t.text('status').notNullable().defaultTo('pending'); // pending | approved | rejected | withdrawn
    t.text('requestedBy').notNullable();
    t.timestamp('requestedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.text('decidedBy');
    t.timestamp('decidedAt', { useTz: true });
    t.text('decisionNote');
    t.jsonb('result');
    t.index(['status', 'requestedAt']);
    t.index(['billingAccountId']);
  });
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${list(REQUEST_KINDS)}))`);
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_status_ck CHECK (status IN ('pending','approved','rejected','withdrawn'))`);
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_other_person_ck CHECK ("decidedBy" IS NULL OR status = 'withdrawn' OR "decidedBy" <> "requestedBy")`);
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_reason_ck CHECK (length(btrim(reason)) >= 5)`);

  await knex.schema.createTable('PartnerBillingPolicyVersion', (t) => {
    t.text('id').primary();
    t.integer('version').notNullable().unique();
    t.text('status').notNullable().defaultTo('approved'); // approved | retired
    t.jsonb('rules').notNullable();
    t.timestamp('effectiveFrom', { useTz: true }).notNullable();
    t.timestamp('effectiveTo', { useTz: true });
    t.text('requestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('requestedBy').notNullable();
    t.text('approvedBy').notNullable();
    test(t);
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable('PartnerTaxPolicyVersion', (t) => {
    t.text('id').primary();
    t.text('jurisdiction').notNullable(); // TZ-MAINLAND | TZ-ZANZIBAR | any approved code
    t.integer('version').notNullable();
    t.text('status').notNullable().defaultTo('approved');
    t.text('treatment').notNullable();
    t.integer('rateBps').notNullable().defaultTo(0); // hundredths of a percent; 0 unless treatment = standard
    t.boolean('pricesIncludeTax').notNullable().defaultTo(false);
    t.text('level').notNullable().defaultTo('line'); // line | invoice
    t.text('rounding').notNullable().defaultTo('half_up'); // half_up | half_even | down | up
    t.jsonb('registration'); // { legalName, taxId, vatNumber } as approved; never assumed
    t.boolean('fiscalReceiptRequired').notNullable().defaultTo(false);
    t.timestamp('effectiveFrom', { useTz: true }).notNullable();
    t.timestamp('effectiveTo', { useTz: true });
    t.text('requestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('requestedBy').notNullable();
    t.text('approvedBy').notNullable();
    test(t);
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.unique(['jurisdiction', 'version']);
  });
  await knex.raw(`ALTER TABLE "PartnerTaxPolicyVersion" ADD CONSTRAINT partner_tax_treatment_ck CHECK (treatment IN (${list(TREATMENTS)}))`);
  await knex.raw(`ALTER TABLE "PartnerTaxPolicyVersion" ADD CONSTRAINT partner_tax_rate_ck CHECK ("rateBps" >= 0 AND "rateBps" <= 10000 AND (treatment = 'standard' OR "rateBps" = 0))`);
  await knex.raw(`ALTER TABLE "PartnerTaxPolicyVersion" ADD CONSTRAINT partner_tax_level_ck CHECK (level IN ('line','invoice') AND rounding IN ('half_up','half_even','down','up'))`);

  await knex.schema.createTable('PartnerPlanPrice', (t) => {
    t.text('id').primary();
    t.text('planVersionId').notNullable().references('id').inTable('PartnerPlanVersion').onDelete('RESTRICT');
    t.text('billingPeriod').notNullable();
    money(t, 'priceTzs');
    t.text('currency').notNullable().defaultTo('TZS');
    t.timestamp('effectiveFrom', { useTz: true }).notNullable();
    t.timestamp('effectiveTo', { useTz: true });
    t.text('requestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('requestedBy').notNullable();
    t.text('approvedBy').notNullable();
    test(t);
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['planVersionId', 'billingPeriod']);
  });
  await knex.raw(`ALTER TABLE "PartnerPlanPrice" ADD CONSTRAINT partner_plan_price_ck CHECK ("billingPeriod" IN (${list(PERIODS)}) AND "priceTzs" >= 0 AND currency = 'TZS')`);
  // One price in force per plan version and period.
  await knex.raw(`CREATE UNIQUE INDEX partner_plan_price_open_uq ON "PartnerPlanPrice" ("planVersionId", "billingPeriod") WHERE "effectiveTo" IS NULL`);

  await knex.schema.createTable('PartnerInvoiceNumberCounter', (t) => {
    t.text('series').primary();
    t.bigInteger('lastNumber').notNullable().defaultTo(0);
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable('PartnerInvoice', (t) => {
    t.text('id').primary();
    t.text('number').unique(); // null while draft; set once, at issue
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('subscriptionId').references('id').inTable('PartnerSubscription').onDelete('RESTRICT');
    t.text('status').notNullable().defaultTo('draft');
    t.text('currency').notNullable().defaultTo('TZS');
    money(t, 'subtotalTzs'); money(t, 'discountTzs'); money(t, 'netTzs'); money(t, 'taxTzs'); money(t, 'totalTzs');
    money(t, 'paidTzs'); money(t, 'creditedTzs');
    t.timestamp('periodStart', { useTz: true });
    t.timestamp('periodEnd', { useTz: true });
    t.timestamp('issuedAt', { useTz: true });
    t.timestamp('dueAt', { useTz: true });
    t.timestamp('lapsedAt', { useTz: true }); // its subscription expired unpaid: no longer payable
    t.timestamp('voidedAt', { useTz: true });
    t.text('voidReason');
    t.text('taxPolicyVersionId').references('id').inTable('PartnerTaxPolicyVersion').onDelete('RESTRICT');
    t.text('policyVersionId').references('id').inTable('PartnerBillingPolicyVersion').onDelete('RESTRICT');
    t.jsonb('billTo').notNullable(); // { name, partnerType, subjectType, subjectId } as at issue
    t.jsonb('taxSnapshot');
    t.text('fiscalReceiptRef'); // filled only when a real fiscal receipt exists; an invoice is not one
    t.text('createdBy').notNullable();
    t.text('issuedBy');
    test(t);
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['billingAccountId', 'status']);
    t.index(['status', 'dueAt']);
  });
  await knex.raw(`ALTER TABLE "PartnerInvoice" ADD CONSTRAINT partner_invoice_status_ck CHECK (status IN (${list(INVOICE_STATUSES)}))`);
  await knex.raw(`ALTER TABLE "PartnerInvoice" ADD CONSTRAINT partner_invoice_number_ck CHECK ((status = 'draft') = (number IS NULL))`);
  await knex.raw(`ALTER TABLE "PartnerInvoice" ADD CONSTRAINT partner_invoice_amounts_ck CHECK ("subtotalTzs" >= 0 AND "discountTzs" >= 0 AND "netTzs" >= 0 AND "taxTzs" >= 0 AND "totalTzs" >= 0 AND "paidTzs" >= 0 AND "creditedTzs" >= 0 AND "paidTzs" + "creditedTzs" <= "totalTzs")`);

  await knex.schema.createTable('PartnerCharge', (t) => {
    t.text('id').primary();
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('sourceType').notNullable();
    t.text('sourceKey').notNullable().unique(); // deterministic identity of the obligation
    t.text('subscriptionId').references('id').inTable('PartnerSubscription').onDelete('RESTRICT');
    t.text('planVersionId').references('id').inTable('PartnerPlanVersion').onDelete('RESTRICT');
    t.text('planPriceId').references('id').inTable('PartnerPlanPrice').onDelete('RESTRICT');
    t.text('billingPeriod');
    t.text('description').notNullable();
    t.timestamp('periodStart', { useTz: true });
    t.timestamp('periodEnd', { useTz: true });
    t.integer('quantity').notNullable().defaultTo(1);
    money(t, 'unitPriceTzs'); money(t, 'discountTzs'); money(t, 'netTzs'); money(t, 'taxTzs'); money(t, 'grossTzs');
    t.integer('taxRateBps').notNullable().defaultTo(0);
    t.text('taxTreatment');
    t.text('taxPolicyVersionId').references('id').inTable('PartnerTaxPolicyVersion').onDelete('RESTRICT');
    t.text('currency').notNullable().defaultTo('TZS');
    t.text('status').notNullable().defaultTo('pending');
    t.text('statusReason'); // exemption | commitment | commercial_conflict | void | ...
    t.jsonb('commercialSource').notNullable(); // every arrangement that was weighed, and which one decided
    t.text('invoiceId').references('id').inTable('PartnerInvoice').onDelete('RESTRICT');
    t.timestamp('appliedAt', { useTz: true }); // when its payment took effect on the subscription (exactly once)
    t.text('requestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('createdBy').notNullable();
    test(t);
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['billingAccountId', 'status']);
    t.index(['subscriptionId']);
  });
  await knex.raw(`ALTER TABLE "PartnerCharge" ADD CONSTRAINT partner_charge_source_ck CHECK ("sourceType" IN (${list(CHARGE_SOURCES)}))`);
  await knex.raw(`ALTER TABLE "PartnerCharge" ADD CONSTRAINT partner_charge_status_ck CHECK (status IN (${list(CHARGE_STATUSES)}))`);
  await knex.raw(`ALTER TABLE "PartnerCharge" ADD CONSTRAINT partner_charge_amounts_ck CHECK (quantity >= 1 AND "unitPriceTzs" >= 0 AND "discountTzs" >= 0 AND "netTzs" >= 0 AND "taxTzs" >= 0 AND "grossTzs" >= 0 AND "netTzs" + "taxTzs" = "grossTzs" AND currency = 'TZS')`);

  await knex.schema.createTable('PartnerInvoiceLine', (t) => {
    t.text('id').primary();
    t.text('invoiceId').notNullable().references('id').inTable('PartnerInvoice').onDelete('RESTRICT');
    t.text('chargeId').notNullable().unique().references('id').inTable('PartnerCharge').onDelete('RESTRICT'); // a charge is invoiced once
    t.integer('position').notNullable();
    t.text('description').notNullable();
    t.timestamp('periodStart', { useTz: true });
    t.timestamp('periodEnd', { useTz: true });
    t.integer('quantity').notNullable();
    money(t, 'unitPriceTzs'); money(t, 'discountTzs'); money(t, 'netTzs'); money(t, 'taxTzs'); money(t, 'grossTzs');
    t.integer('taxRateBps').notNullable().defaultTo(0);
    t.text('taxTreatment');
    t.index(['invoiceId', 'position']);
  });

  await knex.schema.createTable('PartnerPaymentNotice', (t) => {
    t.text('id').primary();
    t.text('invoiceId').notNullable().references('id').inTable('PartnerInvoice').onDelete('RESTRICT');
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    money(t, 'amountTzs');
    t.text('method').notNullable(); // bank_transfer | mobile_money | cash_deposit | cheque | other
    t.text('reference').notNullable();
    t.text('referenceKey').notNullable(); // letters and digits only, upper case
    t.date('paidOn').notNullable();
    t.text('evidenceRef'); // a document reference; no file is stored in P4
    t.text('status').notNullable().defaultTo('submitted');
    t.text('submittedBy').notNullable();
    t.text('submittedRole').notNullable(); // partner | admin
    t.timestamp('submittedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.text('verifiedBy');
    t.timestamp('verifiedAt', { useTz: true });
    t.text('verificationNote');
    t.text('decidedBy');
    t.timestamp('decidedAt', { useTz: true });
    t.text('rejectionReason');
    t.text('paymentRequestId');
    t.text('activationStatus').notNullable().defaultTo('none'); // none | done | failed | not_applicable
    t.text('activationError');
    t.timestamp('reversedAt', { useTz: true });
    test(t);
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['invoiceId']);
    t.index(['billingAccountId', 'status']);
    t.index(['status', 'submittedAt']);
  });
  await knex.raw(`ALTER TABLE "PartnerPaymentNotice" ADD CONSTRAINT partner_notice_status_ck CHECK (status IN (${list(NOTICE_STATUSES)}) AND "amountTzs" > 0)`);
  await knex.raw(`ALTER TABLE "PartnerPaymentNotice" ADD CONSTRAINT partner_notice_people_ck CHECK (("verifiedBy" IS NULL OR "decidedBy" IS NULL OR status <> 'approved' OR "verifiedBy" <> "decidedBy") AND (status <> 'approved' OR ("verifiedBy" IS NOT NULL AND "decidedBy" IS NOT NULL AND "decidedBy" <> "submittedBy")))`);
  // A transaction reference backs one live payment notice only.
  await knex.raw(`CREATE UNIQUE INDEX partner_notice_reference_uq ON "PartnerPaymentNotice" ("referenceKey") WHERE status IN ('submitted','verified','approved')`);

  await knex.schema.createTable('PartnerPaymentAllocation', (t) => {
    t.text('id').primary();
    t.text('noticeId').notNullable().references('id').inTable('PartnerPaymentNotice').onDelete('RESTRICT');
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('target').notNullable(); // invoice | account_credit
    t.text('invoiceId').references('id').inTable('PartnerInvoice').onDelete('RESTRICT');
    t.bigInteger('amountTzs').notNullable(); // negative rows reverse earlier ones; rows are never edited
    t.text('reason'); // exact | partial | overpayment | invoice_void | invoice_lapsed | invoice_already_paid | reversal
    t.text('createdBy').notNullable();
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['noticeId']);
    t.index(['invoiceId']);
  });
  await knex.raw(`ALTER TABLE "PartnerPaymentAllocation" ADD CONSTRAINT partner_allocation_ck CHECK (target IN ('invoice','account_credit') AND (target = 'invoice') = ("invoiceId" IS NOT NULL) AND "amountTzs" <> 0)`);

  await knex.schema.createTable('PartnerCreditEntry', (t) => {
    t.text('id').primary();
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.bigInteger('amountTzs').notNullable(); // + adds credit, − uses or removes it
    t.text('sourceType').notNullable(); // overpayment | credit_note | adjustment | applied_to_invoice | reversal | refund_request
    t.text('sourceId').notNullable();
    t.text('invoiceId').references('id').inTable('PartnerInvoice').onDelete('RESTRICT');
    t.text('note');
    t.text('createdBy').notNullable();
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.unique(['sourceType', 'sourceId']);
    t.index(['billingAccountId']);
  });

  await knex.schema.createTable('PartnerCreditNote', (t) => {
    t.text('id').primary();
    t.text('number').notNullable().unique();
    t.text('invoiceId').notNullable().references('id').inTable('PartnerInvoice').onDelete('RESTRICT');
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    money(t, 'netTzs'); money(t, 'taxTzs'); money(t, 'totalTzs');
    t.text('disposition').notNullable(); // reduce_balance | account_credit
    t.text('reason').notNullable();
    t.text('requestId').notNullable().references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('requestedBy').notNullable();
    t.text('approvedBy').notNullable();
    test(t);
    t.timestamp('issuedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['invoiceId']);
  });
  await knex.raw(`ALTER TABLE "PartnerCreditNote" ADD CONSTRAINT partner_credit_note_ck CHECK ("totalTzs" > 0 AND "netTzs" + "taxTzs" = "totalTzs" AND disposition IN ('reduce_balance','account_credit'))`);

  await knex.schema.createTable('PartnerFinancialAdjustment', (t) => {
    t.text('id').primary();
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('kind').notNullable(); // account_credit | debit_adjustment | unused_prepaid_credit | duplicate_payment_credit | refund_request | payment_reversal
    money(t, 'amountTzs');
    t.text('reason').notNullable();
    t.text('status').notNullable(); // applied | approved_not_disbursed
    t.text('invoiceId').references('id').inTable('PartnerInvoice').onDelete('RESTRICT');
    t.text('noticeId').references('id').inTable('PartnerPaymentNotice').onDelete('RESTRICT');
    t.text('chargeId').references('id').inTable('PartnerCharge').onDelete('RESTRICT');
    t.text('requestId').notNullable().references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('requestedBy').notNullable();
    t.text('approvedBy').notNullable();
    test(t);
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['billingAccountId']);
  });

  await knex.schema.createTable('PartnerBillingEvent', (t) => {
    t.text('id').primary();
    t.timestamp('at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.text('billingAccountId');
    t.text('kind').notNullable();
    t.text('refType');
    t.text('refId');
    t.text('actorId');
    t.text('dedupeKey').unique(); // a lifecycle step that must happen once
    t.jsonb('data');
    t.index(['billingAccountId', 'at']);
    t.index(['kind', 'at']);
    t.index(['refType', 'refId']);
  });

  await knex.schema.createTable('PartnerBillingNotification', (t) => {
    t.text('id').primary();
    t.text('dedupeKey').notNullable().unique();
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('template').notNullable();
    t.jsonb('payload').notNullable();
    t.text('status').notNullable().defaultTo('prepared'); // prepared | suppressed. P4 sends nothing.
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['billingAccountId', 'createdAt']);
  });
  await knex.raw(`ALTER TABLE "PartnerBillingNotification" ADD CONSTRAINT partner_billing_notification_status_ck CHECK (status IN ('prepared','suppressed'))`);

  await knex.schema.createTable('PartnerSubscriptionAgreement', (t) => {
    t.text('id').primary();
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('subscriptionId').notNullable().references('id').inTable('PartnerSubscription').onDelete('RESTRICT');
    t.text('agreementVersion').notNullable();
    t.text('termsRef').notNullable();
    t.text('planVersionId').notNullable().references('id').inTable('PartnerPlanVersion').onDelete('RESTRICT');
    t.text('refundPolicyRef');
    t.text('taxPolicyVersionId').references('id').inTable('PartnerTaxPolicyVersion').onDelete('RESTRICT');
    t.timestamp('acceptedAt', { useTz: true }).notNullable();
    t.text('acceptedBy').notNullable();
    t.timestamp('effectiveAt', { useTz: true }).notNullable();
    t.text('recordedBy').notNullable();
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.unique(['subscriptionId', 'agreementVersion']);
  });

  // The test ceiling: no real financial document can be stored in this phase.
  for (const table of ['PartnerBillingPolicyVersion', 'PartnerTaxPolicyVersion', 'PartnerPlanPrice', 'PartnerInvoice', 'PartnerCharge', 'PartnerPaymentNotice', 'PartnerCreditNote', 'PartnerFinancialAdjustment']) {
    await knex.raw(`ALTER TABLE "${table}" ADD CONSTRAINT ${table.toLowerCase()}_test_only_ck CHECK ("isTest" = true)`);
  }

  // Issued invoices, their lines, decided requests, credit notes, allocations and events do not change.
  await knex.raw(`
    CREATE FUNCTION partner_invoice_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'An issued invoice cannot be deleted' USING ERRCODE = 'P0001'; END IF;
        RETURN OLD;
      END IF;
      IF OLD.status = 'draft' THEN RETURN NEW; END IF;
      IF OLD.status = 'void' THEN RAISE EXCEPTION 'A void invoice cannot be changed' USING ERRCODE = 'P0001'; END IF;
      IF NEW.status = 'draft' THEN RAISE EXCEPTION 'An issued invoice cannot go back to draft' USING ERRCODE = 'P0001'; END IF;
      IF (NEW.number, NEW."billingAccountId", NEW.currency, NEW."subtotalTzs", NEW."discountTzs", NEW."netTzs", NEW."taxTzs", NEW."totalTzs",
          NEW."issuedAt", NEW."dueAt", NEW."billTo"::text, NEW."taxSnapshot"::text, NEW."createdBy", NEW."issuedBy", NEW."isTest",
          NEW."taxPolicyVersionId", NEW."policyVersionId", NEW."periodStart", NEW."periodEnd", NEW."subscriptionId")
         IS DISTINCT FROM
         (OLD.number, OLD."billingAccountId", OLD.currency, OLD."subtotalTzs", OLD."discountTzs", OLD."netTzs", OLD."taxTzs", OLD."totalTzs",
          OLD."issuedAt", OLD."dueAt", OLD."billTo"::text, OLD."taxSnapshot"::text, OLD."createdBy", OLD."issuedBy", OLD."isTest",
          OLD."taxPolicyVersionId", OLD."policyVersionId", OLD."periodStart", OLD."periodEnd", OLD."subscriptionId") THEN
        RAISE EXCEPTION 'An issued invoice cannot be rewritten; use a void, a credit note or an adjustment' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_invoice_guard_trg BEFORE UPDATE OR DELETE ON "PartnerInvoice" FOR EACH ROW EXECUTE FUNCTION partner_invoice_guard();

    CREATE FUNCTION partner_invoice_line_guard() RETURNS trigger AS $$
    DECLARE st text;
    BEGIN
      IF TG_OP = 'DELETE' AND partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
      SELECT status INTO st FROM "PartnerInvoice" WHERE id = COALESCE(NEW."invoiceId", OLD."invoiceId");
      IF st IS NOT NULL AND st <> 'draft' THEN RAISE EXCEPTION 'Lines of an issued invoice cannot be changed' USING ERRCODE = 'P0001'; END IF;
      RETURN COALESCE(NEW, OLD);
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_invoice_line_guard_trg BEFORE INSERT OR UPDATE OR DELETE ON "PartnerInvoiceLine" FOR EACH ROW EXECUTE FUNCTION partner_invoice_line_guard();

    CREATE FUNCTION partner_billing_append_only() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' AND partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
      RAISE EXCEPTION '% rows are append-only (% refused)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'P0001';
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_billing_event_ao BEFORE UPDATE OR DELETE ON "PartnerBillingEvent" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();
    CREATE TRIGGER partner_payment_allocation_ao BEFORE UPDATE OR DELETE ON "PartnerPaymentAllocation" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();
    CREATE TRIGGER partner_credit_entry_ao BEFORE UPDATE OR DELETE ON "PartnerCreditEntry" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();
    CREATE TRIGGER partner_credit_note_ao BEFORE UPDATE OR DELETE ON "PartnerCreditNote" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();
    CREATE TRIGGER partner_fin_adjustment_ao BEFORE UPDATE OR DELETE ON "PartnerFinancialAdjustment" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();
    CREATE TRIGGER partner_billing_policy_ao BEFORE DELETE ON "PartnerBillingPolicyVersion" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();
    CREATE TRIGGER partner_tax_policy_ao BEFORE DELETE ON "PartnerTaxPolicyVersion" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only();

    CREATE FUNCTION partner_fin_request_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'Financial requests are never deleted' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status <> 'pending' THEN RAISE EXCEPTION 'A decided financial request cannot be changed' USING ERRCODE = 'P0001'; END IF;
      IF (NEW.kind, NEW.payload::text, NEW.reason, NEW."requestedBy", NEW."requestedAt") IS DISTINCT FROM (OLD.kind, OLD.payload::text, OLD.reason, OLD."requestedBy", OLD."requestedAt") THEN
        RAISE EXCEPTION 'What was asked for cannot be changed after it is asked' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_fin_request_guard_trg BEFORE UPDATE OR DELETE ON "PartnerFinancialRequest" FOR EACH ROW EXECUTE FUNCTION partner_fin_request_guard();
  `);

  // Subscription lifecycle.
  await knex.schema.alterTable('PartnerSubscription', (t) => {
    t.text('billingPeriod');
    t.integer('anchorDay'); // day of the month the period turns over on (1–31), in Africa/Dar_es_Salaam
    t.timestamp('graceEndsAt', { useTz: true });
    t.timestamp('pastDueSince', { useTz: true });
    t.text('policyVersionId').references('id').inTable('PartnerBillingPolicyVersion').onDelete('RESTRICT');
    t.text('replacesSubscriptionId');
    t.text('endReason');
  });
  await knex.raw('ALTER TABLE "PartnerSubscription" DROP CONSTRAINT partner_subscription_status_ck');
  await knex.raw(`ALTER TABLE "PartnerSubscription" ADD CONSTRAINT partner_subscription_status_ck CHECK (status IN (${list(SUB_STATUSES)}))`);
  await knex.raw(`CREATE UNIQUE INDEX partner_subscription_pending_uq ON "PartnerSubscription" ("billingAccountId") WHERE status = 'payment_pending'`);
  await knex.schema.alterTable('PartnerBillingAccount', (t) => {
    t.timestamp('trialUsedAt', { useTz: true });
    t.text('taxJurisdiction'); // which tax configuration applies; null = none decided, so nothing can be invoiced
  });

  // The isolated product on the existing payment path.
  await knex.schema.alterTable('PaymentRequest', (t) => { t.text('partnerNoticeId'); });
  await knex.raw('CREATE UNIQUE INDEX paymentrequest_partnernoticeid_uq ON "PaymentRequest" ("partnerNoticeId") WHERE "partnerNoticeId" IS NOT NULL');
};

exports.down = async function down(knex) {
  await knex.raw('DROP INDEX IF EXISTS paymentrequest_partnernoticeid_uq');
  await knex.raw('DELETE FROM "PaymentRequest" WHERE "partnerNoticeId" IS NOT NULL');
  await knex.schema.alterTable('PaymentRequest', (t) => { t.dropColumn('partnerNoticeId'); });
  await knex.schema.alterTable('PartnerBillingAccount', (t) => { t.dropColumn('trialUsedAt'); t.dropColumn('taxJurisdiction'); });
  for (const t of ['PartnerSubscriptionAgreement', 'PartnerBillingNotification', 'PartnerBillingEvent', 'PartnerFinancialAdjustment', 'PartnerCreditNote',
    'PartnerCreditEntry', 'PartnerPaymentAllocation', 'PartnerPaymentNotice', 'PartnerInvoiceLine', 'PartnerCharge', 'PartnerInvoice',
    'PartnerInvoiceNumberCounter', 'PartnerPlanPrice', 'PartnerTaxPolicyVersion']) {
    await knex.raw(`DROP TABLE IF EXISTS "${t}" CASCADE`);
  }
  await knex.raw('DROP INDEX IF EXISTS partner_subscription_pending_uq');
  await knex.raw(`DELETE FROM "PartnerSubscription" WHERE status = 'payment_pending'`);
  await knex.schema.alterTable('PartnerSubscription', (t) => {
    for (const c of ['billingPeriod', 'anchorDay', 'graceEndsAt', 'pastDueSince', 'policyVersionId', 'replacesSubscriptionId', 'endReason']) t.dropColumn(c);
  });
  await knex.raw('ALTER TABLE "PartnerSubscription" DROP CONSTRAINT partner_subscription_status_ck');
  await knex.raw(`ALTER TABLE "PartnerSubscription" ADD CONSTRAINT partner_subscription_status_ck CHECK (status IN (${list(OLD_SUB_STATUSES)}))`);
  await knex.raw('DROP TABLE IF EXISTS "PartnerBillingPolicyVersion" CASCADE');
  await knex.raw('DROP TABLE IF EXISTS "PartnerFinancialRequest" CASCADE');
  for (const f of ['partner_invoice_guard', 'partner_invoice_line_guard', 'partner_billing_append_only', 'partner_fin_request_guard']) {
    await knex.raw(`DROP FUNCTION IF EXISTS ${f}() CASCADE`);
  }
};
