// Whose payment QR it is (GYM_PAYMENT_QR, off by default; docs/gym-payment-qr.md).
//   provider  the name staff gave it: "M-Pesa", "CRDB Bank"…
//   acquirer  TIPS' code for that bank or company, read from the QR, so the next QR of the same one is named by itself.
// Adds two empty columns; no existing row changes. down: removes them.

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.alterTable('GymPaymentQr', (t) => { t.text('provider'); t.text('acquirer'); });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.alterTable('GymPaymentQr', (t) => { t.dropColumns('provider', 'acquirer'); });
};
