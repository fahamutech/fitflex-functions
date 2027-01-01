// A pass in a gym owner's book is sold to a member of the gym (GYM_CASH_BOOK; docs/gym-cash-book.md).
//   paymentRequestId  the payment of the membership this sale started or extended. Known before the payment exists: an
//                     invited person gets theirs when they accept. Lets the month count the money once.
//   memberName        the name the owner typed for a new person, shown until they have an account.
//   membership        what the sale did to the membership, so that removing the sale can take it back.
// Adds three empty columns; no row changes. down: refuses while a sale is tied to a membership.

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.alterTable('GymCashEntry', (t) => {
    t.text('paymentRequestId');
    t.text('memberName');
    t.jsonb('membership');
  });
  await knex.raw('CREATE UNIQUE INDEX gym_cash_entry_payment_unique ON "GymCashEntry" ("paymentRequestId") WHERE "paymentRequestId" IS NOT NULL');
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  const [{ n }] = await knex('GymCashEntry').whereNotNull('paymentRequestId').count({ n: '*' });
  if (Number(n) > 0) throw new Error(`gym-cash-book-member: ${n} pass sales are tied to a membership; not rolled back`);
  await knex.schema.alterTable('GymCashEntry', (t) => t.dropColumns('paymentRequestId', 'memberName', 'membership'));
};
