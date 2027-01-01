// Shop orders collected at a gym (GYM_PARCELS, off by default; docs/gym-parcels.md).
//   GymParcelSetting    whether a gym has agreed to hold parcels. No row = it has not.
//   ShopOrderParcel     one seller's part of a paid pickup order, from the seller to the gym to the buyer: who took it in,
//                       who handed it over, when, and how the buyer proved it is theirs. The buyer's code is not in it.
//   ShopParcelEvent     what happened at the desk, kept: taken in, a wrong code or number, handed over, a problem. Never the
//                       code or the phone number that was typed.
// Adds three tables; no existing row or table changes. down: removes them.

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.createTable('GymParcelSetting', (t) => {
    t.text('gymId').primary().references('id').inTable('Gym').onUpdate('CASCADE').onDelete('CASCADE');
    t.boolean('accepts').notNullable().defaultTo(false);
    t.text('changedBy').notNullable();
    t.timestamp('changedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
  await knex.schema.createTable('ShopOrderParcel', (t) => {
    t.text('id').primary();
    t.text('orderId').notNullable().references('id').inTable('ShopOrder').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('vendorId').notNullable();
    t.text('gymId').notNullable().references('id').inTable('Gym').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('status').notNullable().defaultTo('expected');
    t.timestamp('receivedAt', { useTz: true });
    t.text('receivedBy');
    t.timestamp('collectedAt', { useTz: true });
    t.text('handedBy');
    t.text('proof');          // code | phone
    t.text('noCodeReason');   // why there was no code (proof = phone)
    t.text('collectorName');  // someone else collected it, with the buyer's code
    t.text('problem');
    t.text('problemNote');
    t.timestamp('problemAt', { useTz: true });
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.unique(['orderId', 'vendorId'], { indexName: 'shop_order_parcel_one_per_seller' });
    t.index(['gymId', 'status'], 'shop_order_parcel_gym_idx');
  });
  await knex.raw(`ALTER TABLE "ShopOrderParcel"
    ADD CONSTRAINT shop_order_parcel_status CHECK (status IN ('expected', 'at_gym', 'collected')),
    ADD CONSTRAINT shop_order_parcel_proof CHECK (proof IS NULL OR proof IN ('code', 'phone')),
    ADD CONSTRAINT shop_order_parcel_received CHECK (status = 'expected' OR ("receivedAt" IS NOT NULL AND "receivedBy" IS NOT NULL)),
    ADD CONSTRAINT shop_order_parcel_collected CHECK ((status = 'collected') = ("collectedAt" IS NOT NULL)),
    ADD CONSTRAINT shop_order_parcel_handed CHECK (status <> 'collected' OR ("handedBy" IS NOT NULL AND proof IS NOT NULL))`);
  await knex.schema.createTable('ShopParcelEvent', (t) => {
    t.text('id').primary();
    t.text('gymId').notNullable().references('id').inTable('Gym').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('orderId').references('id').inTable('ShopOrder').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('parcelId');
    t.text('actorId').notNullable();
    t.text('kind').notNullable(); // received | wrong_code | wrong_phone | handed_over | problem
    t.text('detail');
    t.timestamp('at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['actorId', 'at'], 'shop_parcel_event_actor_idx');
    t.index(['gymId', 'at'], 'shop_parcel_event_gym_idx');
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.dropTableIfExists('ShopParcelEvent');
  await knex.schema.dropTableIfExists('ShopOrderParcel');
  await knex.schema.dropTableIfExists('GymParcelSetting');
};
