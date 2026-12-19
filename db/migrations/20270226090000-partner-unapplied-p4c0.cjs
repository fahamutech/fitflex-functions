// Partner monetisation · P4c slice 0: closing P4b.1 (owner instruction "P4c Instruction 1 of 4", 2026-12-12).
// ADDITIVE ONLY. Nothing is seeded. Every new row is a TEST record; the test-only ceiling stays.
//
// New
//   PartnerUnappliedCase   one per payment notice whose benefits could not be applied after the money was approved
//                          (backlog BL-38). It shows the financial side (what was paid, for which invoice) and the
//                          fulfilment side (what was not applied, and why), and how it was resolved: the activation
//                          retried, the benefit given another way, or account credit, each by an approved request.
//                          Unique per notice, so a case is opened once and resolved once; nothing here moves money
//                          except an approved account-credit entry, which is itself unique per notice.
// Changed
//   PartnerPaymentNotice   + activationReason: a short code for why activation failed (never the error message).
//   PartnerShadowFailureDaily  lastError may only hold a short error code (never a message, payload or personal data):
//                          existing values that are not codes become 'unknown', and a check enforces it from now on.
//   PartnerFinancialRequest    kinds + unapplied_resolve.
//
// down: removes only what this migration added. NEVER run it where real commercial records exist.

const list = (a) => a.map(v => `'${v}'`).join(', ');
const KINDS_BEFORE = ['billing_policy_publish', 'tax_policy_publish', 'plan_price_set', 'one_time_charge', 'charge_release', 'charge_cancel',
  'invoice_void', 'credit_note', 'account_credit', 'debit_adjustment', 'unused_prepaid_credit', 'duplicate_payment_credit',
  'refund_request', 'payment_reversal', 'trial_extension', 'subscription_period_correction',
  'addon_version_publish', 'addon_version_retire', 'addon_price_set', 'addon_grant', 'addon_end', 'addon_extend'];
const CODE = `'^[A-Za-z0-9_]{1,60}$'`;

exports.up = async function up(knex) {
  // ── Failed-observation records hold codes only ────────────────────────────
  await knex.raw(`UPDATE "PartnerShadowFailureDaily" SET "lastError" = 'unknown' WHERE "lastError" IS NOT NULL AND "lastError" !~ ${CODE}`);
  await knex.raw(`ALTER TABLE "PartnerShadowFailureDaily" ADD CONSTRAINT partner_shadow_failure_code_ck CHECK ("lastError" IS NULL OR "lastError" ~ ${CODE})`);

  // ── Why an activation failed, as a code ───────────────────────────────────
  await knex.schema.alterTable('PartnerPaymentNotice', (t) => { t.text('activationReason'); });
  await knex.raw(`ALTER TABLE "PartnerPaymentNotice" ADD CONSTRAINT partner_notice_activation_reason_ck CHECK ("activationReason" IS NULL OR "activationReason" ~ ${CODE})`);

  // ── Paid, not applied ─────────────────────────────────────────────────────
  await knex.schema.createTable('PartnerUnappliedCase', (t) => {
    t.text('id').primary();
    t.text('noticeId').notNullable().unique().references('id').inTable('PartnerPaymentNotice').onDelete('RESTRICT');
    t.text('invoiceId').notNullable().references('id').inTable('PartnerInvoice').onDelete('RESTRICT');
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.bigInteger('paidTzs').notNullable();              // what the approved payment allocated to the invoice
    t.text('reason').notNullable();                     // code: why the benefits were not applied
    t.integer('failures').notNullable().defaultTo(1);   // how many activation attempts failed
    t.timestamp('detectedAt', { useTz: true }).notNullable();
    t.timestamp('lastFailedAt', { useTz: true }).notNullable();
    t.text('status').notNullable().defaultTo('open');   // open | resolved
    t.text('resolution');                                // retry_activation | alternative_fulfilment | account_credit
    t.text('resolutionRef');                             // what was given instead, or the credit entry
    t.text('requestId').references('id').inTable('PartnerFinancialRequest').onDelete('RESTRICT');
    t.text('resolvedBy');
    t.timestamp('resolvedAt', { useTz: true });
    t.boolean('isTest').notNullable().defaultTo(true);
    t.index(['status', 'detectedAt']);
    t.index(['billingAccountId']);
  });
  await knex.raw(`ALTER TABLE "PartnerUnappliedCase" ADD CONSTRAINT partner_unapplied_case_ck CHECK (
    "isTest" = true AND status IN ('open','resolved') AND "paidTzs" >= 0 AND failures >= 1 AND reason ~ ${CODE}
    AND (status = 'open' AND resolution IS NULL AND "resolvedAt" IS NULL
      OR status = 'resolved' AND resolution IN ('retry_activation','alternative_fulfilment','account_credit') AND "resolvedAt" IS NOT NULL AND "resolvedBy" IS NOT NULL))`);
  // What was paid and for what never changes; a resolved case is final. Only an open case may record another failure
  // or be resolved, once.
  await knex.raw(`
    CREATE FUNCTION partner_unapplied_case_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'Unapplied payment cases are kept' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status = 'resolved' THEN RAISE EXCEPTION 'A resolved unapplied payment case is final' USING ERRCODE = 'P0001'; END IF;
      IF NEW."noticeId" <> OLD."noticeId" OR NEW."invoiceId" <> OLD."invoiceId" OR NEW."billingAccountId" <> OLD."billingAccountId"
        OR NEW."paidTzs" <> OLD."paidTzs" OR NEW."detectedAt" <> OLD."detectedAt" OR NEW."isTest" <> OLD."isTest" THEN
        RAISE EXCEPTION 'What was paid and for what cannot be changed' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_unapplied_case_guard_trg BEFORE UPDATE OR DELETE ON "PartnerUnappliedCase" FOR EACH ROW EXECUTE FUNCTION partner_unapplied_case_guard();
  `);

  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${list([...KINDS_BEFORE, 'unapplied_resolve'])}))`);
};

exports.down = async function down(knex) {
  await knex.raw('DROP TRIGGER IF EXISTS partner_unapplied_case_guard_trg ON "PartnerUnappliedCase"');
  await knex.raw('DROP FUNCTION IF EXISTS partner_unapplied_case_guard()');
  await knex.schema.dropTableIfExists('PartnerUnappliedCase');
  // Refuses (by the check) while unapplied_resolve requests exist: financial history is not deleted to roll back.
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${list(KINDS_BEFORE)}))`);
  await knex.raw('ALTER TABLE "PartnerPaymentNotice" DROP CONSTRAINT IF EXISTS partner_notice_activation_reason_ck');
  await knex.schema.alterTable('PartnerPaymentNotice', (t) => { t.dropColumn('activationReason'); });
  await knex.raw('ALTER TABLE "PartnerShadowFailureDaily" DROP CONSTRAINT IF EXISTS partner_shadow_failure_code_ck');
};
