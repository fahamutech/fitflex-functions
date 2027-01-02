// A member may choose a gym that has not agreed to hold parcels yet (GYM_PARCELS, off by default; docs/gym-parcels.md).
//   ShopOrderParcel.answer   what the gym said about this parcel: null = it had agreed before, 'waiting' = its owner has been
//                            asked, 'yes', or 'no' (the member chooses another gym, or a home address).
//   ShopOrderParcel.askedAt  when its owner was asked.
// Adds two empty columns. down: removes them.

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.alterTable('ShopOrderParcel', (t) => {
    t.text('answer');
    t.timestamp('askedAt', { useTz: true });
  });
  await knex.raw(`ALTER TABLE "ShopOrderParcel"
    ADD CONSTRAINT shop_order_parcel_answer CHECK (answer IS NULL OR answer IN ('waiting', 'yes', 'no')),
    ADD CONSTRAINT shop_order_parcel_answered_first CHECK (status = 'expected' OR answer IS NULL OR answer = 'yes')`);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.raw(`ALTER TABLE "ShopOrderParcel" DROP CONSTRAINT IF EXISTS shop_order_parcel_answered_first, DROP CONSTRAINT IF EXISTS shop_order_parcel_answer`);
  await knex.schema.alterTable('ShopOrderParcel', (t) => { t.dropColumn('askedAt'); t.dropColumn('answer'); });
};
