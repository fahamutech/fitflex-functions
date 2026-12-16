// P5c entry gate · review R-02: every payment reversal accounts for the account credit that came from the payment.
//
// One row per reversed payment notice (written in the reversal's own transaction):
//   paymentCreditTzs      credit that existed only because of this payment (its overpayment + its unapplied-money credit)
//   reversedCreditTzs     the part still unused, reversed now (a compensating credit entry)
//   consumedCreditTzs     the part already used (applied to an invoice or set aside for a refund): NOT clawed back and NOT
//                         left as a negative balance; it is an open obligation a person resolves (two-person request)
//   creditNoteHoldTzs     account credit from credit notes on the invoice that no longer has paid money behind it: NOT
//                         removed (no confiscation); held (cannot be spent or refunded) until the obligation is resolved
//   creditNoteConsumedTzs the part of that credit-note credit already used: an open obligation too
// Arithmetic is enforced here: reversed + consumed = paymentCredit; every amount is >= 0; status / resolution agree.
// Nothing existing is changed or re-checked; TEST data only (isTest = true), like every partner billing table.
//
// Also: the request kind `reversal_reconcile` is added to partner_fin_request_kind_ck, and the table gets the observation
// write guard every partner financial table has (P5b).
//
// down: refused while a reversal_reconcile request or an OPEN obligation exists (it would release holds silently);
// otherwise drops the kind, the guard and the table.
const NEW_KINDS = ['reversal_reconcile'];

const UNAPPLIED_BEFORE = ['retry_activation', 'alternative_fulfilment', 'account_credit'];
const UNAPPLIED_WITH_REVERSED = [...UNAPPLIED_BEFORE, 'payment_reversed'];
async function unappliedCheck(knex, resolutions) {
  await knex.raw('ALTER TABLE "PartnerUnappliedCase" DROP CONSTRAINT partner_unapplied_case_ck');
  await knex.raw(`ALTER TABLE "PartnerUnappliedCase" ADD CONSTRAINT partner_unapplied_case_ck CHECK (
    "isTest" = true AND status IN ('open','resolved') AND "paidTzs" >= 0 AND failures >= 1 AND reason ~ '^[A-Za-z0-9_]{1,60}$'
    AND (status = 'open' AND resolution IS NULL AND "resolvedAt" IS NULL
      OR status = 'resolved' AND resolution IN (${resolutions.map(r => `'${r}'`).join(',')}) AND "resolvedAt" IS NOT NULL AND "resolvedBy" IS NOT NULL))`);
}

exports.up = async function up(knex) {
  await knex.schema.createTable('PartnerReversalReconciliation', (t) => {
    t.text('id').primary();
    t.text('noticeId').notNullable().unique().references('id').inTable('PartnerPaymentNotice');
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount');
    t.text('invoiceId').notNullable().references('id').inTable('PartnerInvoice');
    t.text('reversalRequestId');
    t.bigInteger('paymentCreditTzs').notNullable();
    t.bigInteger('reversedCreditTzs').notNullable();
    t.bigInteger('consumedCreditTzs').notNullable();
    t.bigInteger('creditNoteHoldTzs').notNullable();
    t.bigInteger('creditNoteConsumedTzs').notNullable();
    t.text('status').notNullable();
    t.text('resolution');
    t.text('resolutionRef');
    t.text('resolutionRequestId');
    t.text('resolvedBy');
    t.timestamp('resolvedAt', { useTz: true });
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.boolean('isTest').notNullable().defaultTo(true);
    t.index(['billingAccountId', 'status']);
  });
  await knex.raw(`
    ALTER TABLE "PartnerReversalReconciliation" ADD CONSTRAINT partner_reversal_reconciliation_ck CHECK (
      "isTest" = true
      AND "paymentCreditTzs" >= 0 AND "reversedCreditTzs" >= 0 AND "consumedCreditTzs" >= 0
      AND "creditNoteHoldTzs" >= 0 AND "creditNoteConsumedTzs" >= 0
      AND "reversedCreditTzs" + "consumedCreditTzs" = "paymentCreditTzs"
      AND status IN ('open', 'resolved')
      AND ((status = 'open' AND resolution IS NULL AND "resolvedAt" IS NULL)
        OR (status = 'resolved' AND resolution IN ('nothing_owed', 'debit_adjustment', 'repaid', 'written_off') AND "resolvedAt" IS NOT NULL))
      AND (resolution IS DISTINCT FROM 'nothing_owed' OR ("consumedCreditTzs" = 0 AND "creditNoteHoldTzs" = 0 AND "creditNoteConsumedTzs" = 0))
    )`);
  const fn = (await knex.raw(`SELECT 1 FROM pg_proc WHERE proname = 'partner_observation_guard'`)).rows.length;
  if (fn) await knex.raw('CREATE TRIGGER partner_observation_guard_trg BEFORE INSERT OR UPDATE OR DELETE ON "PartnerReversalReconciliation" FOR EACH ROW EXECUTE FUNCTION partner_observation_guard()');
  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map(m => m[1]);
  if (!kinds.includes('payment_reversal')) throw new Error('partner_fin_request_kind_ck: payment_reversal not found');
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${[...kinds, ...NEW_KINDS.filter(k => !kinds.includes(k))].map(k => `'${k}'`).join(', ')}))`);
  // Review F3: one record settles one reversal, whatever the timing of two approvals.
  await knex.raw('CREATE UNIQUE INDEX partner_reversal_ref_uq ON "PartnerReversalReconciliation" ("resolutionRef") WHERE "resolutionRef" IS NOT NULL');
  // Re-review N4: a reversed payment's open unapplied case is closed as 'payment_reversed' (it can no longer become credit).
  await unappliedCheck(knex, UNAPPLIED_WITH_REVERSED);
};

exports.down = async function down(knex) {
  const used = Number((await knex('PartnerFinancialRequest').whereIn('kind', NEW_KINDS).count({ c: '*' }).first())?.c);
  const open = Number((await knex('PartnerReversalReconciliation').where({ status: 'open' }).count({ c: '*' }).first())?.c);
  if (used > 0 || open > 0) throw new Error(`Rollback refused: ${open} open reversal obligation(s) and ${used} reversal_reconcile request(s) exist. Resolve and export them first, or keep the migration.`);
  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map(m => m[1]).filter(k => !NEW_KINDS.includes(k));
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${kinds.map(k => `'${k}'`).join(', ')}))`);
  const reversedCases = Number((await knex('PartnerUnappliedCase').where({ resolution: 'payment_reversed' }).count({ c: '*' }).first())?.c);
  if (reversedCases > 0) throw new Error(`Rollback refused: ${reversedCases} unapplied case(s) were closed because their payment was reversed.`);
  await unappliedCheck(knex, UNAPPLIED_BEFORE);
  await knex.schema.dropTableIfExists('PartnerReversalReconciliation');
};
