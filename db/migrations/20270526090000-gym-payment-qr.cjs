// Payment QRs linked to a gym (GYM_PAYMENT_QR, off by default; docs/gym-payment-qr.md).
//   GymPaymentQr  one row per payment QR: whose gym it is, a one-way key of the merchant accounts in it, and the merchant
//                 name and last 4 digits staff recognise it by. The scanned text itself is never stored.
// Adds one table; no existing row or table changes. down: removes it.

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.createTable('GymPaymentQr', (t) => {
    t.text('id').primary();
    t.text('gymId').notNullable().references('id').inTable('Gym').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('codeKey').notNullable().unique({ indexName: 'gym_payment_qr_one_gym' }); // one QR points at one gym
    t.text('merchantName');
    t.text('last4');
    t.text('createdBy').notNullable();
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['gymId'], 'gym_payment_qr_gym_idx');
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.dropTableIfExists('GymPaymentQr');
};
