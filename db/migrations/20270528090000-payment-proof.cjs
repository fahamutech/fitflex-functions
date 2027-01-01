// Lipa Namba payments (LIPA_NAMBA_PAYMENTS; docs/lipa-namba-payments.md): what a member sends to show they paid.
//
// ADDITIVE.
// - "PaymentProof": one row per payment request. The pasted SMS (its balance removed), the receipt (photo or PDF) or the
//   typed transaction ID. Private: read by staff with `payments` only. Goes with its request.
// - "PaymentRequest"."proofKind" / "proofAt": that there is one and since when, so lists need not read the proof.
//
// down: refuses while proofs exist, because staff may still be checking them.
exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.createTable('PaymentProof', (t) => {
    t.text('paymentRequestId').primary().references('id').inTable('PaymentRequest').onDelete('CASCADE');
    t.text('memberId').notNullable().index();
    t.text('kind').notNullable();
    t.text('smsText');
    t.text('reference');
    t.bigInteger('amountTzs');
    t.text('contentKey').notNullable().index();
    t.text('mimeType');
    t.text('fileName');
    t.binary('data');
    t.timestamp('submittedAt', { useTz: true }).notNullable();
  });
  await knex.raw(`ALTER TABLE "PaymentProof" ADD CONSTRAINT payment_proof_kind_ck CHECK (
    (kind = 'sms' AND "smsText" IS NOT NULL AND data IS NULL)
    OR (kind = 'receipt' AND data IS NOT NULL AND "mimeType" IS NOT NULL AND "smsText" IS NULL)
    OR (kind = 'transaction_id' AND reference IS NOT NULL AND data IS NULL AND "smsText" IS NULL))`);
  await knex.schema.alterTable('PaymentRequest', (t) => {
    t.text('proofKind');
    t.timestamp('proofAt', { useTz: true });
  });
};

exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  if (await knex.schema.hasTable('PaymentProof')) {
    if (await knex('PaymentProof').first('paymentRequestId')) throw new Error('PaymentProof still holds members\' proofs of payment');
    await knex.schema.dropTable('PaymentProof');
  }
  await knex.schema.alterTable('PaymentRequest', (t) => { t.dropColumn('proofKind'); t.dropColumn('proofAt'); });
};
