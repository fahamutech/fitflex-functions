// WhatsApp service messages (WHATSAPP_SERVICE_MESSAGES): one row per message
// tied to something a person did or owns (a session, a pass, an order).
// - `dedupeKey` (unique) is what makes each go out once.
// - `status` moves with Meta's receipts, which arrive on the webhook.
// - `smsText` is what goes by SMS instead when WhatsApp can't reach the
//   number; null = this message has no SMS version. `smsState` says what
//   became of that: null (not needed yet) | sending | sent | not_sent.
// Campaigns and automations keep their own ledger (CommunicationMessage).

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  if (await knex.schema.hasTable('WhatsAppLog')) return;
  await knex.schema.createTable('WhatsAppLog', (t) => {
    t.text('id').primary();
    t.text('userId').references('id').inTable('User').onDelete('SET NULL').onUpdate('CASCADE');
    t.text('phone').notNullable(); // E.164
    t.text('kind').notNullable();
    t.text('dedupeKey').notNullable().unique();
    t.text('templateName').notNullable();
    t.text('language').notNullable();
    t.text('status').notNullable().defaultTo('queued'); // queued | sent | delivered | read | failed
    t.text('provider');
    t.text('providerMessageId');
    t.text('error');
    t.text('smsText');
    t.timestamp('smsAfter', { precision: 3 }); // not delivered by then: send the SMS
    t.text('smsState');
    t.timestamp('createdAt', { precision: 3 }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { precision: 3 }).notNullable().defaultTo(knex.fn.now());
    t.index('providerMessageId');
    t.index('createdAt');
    t.index(['userId', 'createdAt']);
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists('WhatsAppLog');
};
