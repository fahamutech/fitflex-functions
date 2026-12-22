// Website intake — the public website's lead forms and button counts, moved here from the website's own Supabase
// project (tables public.website_leads and public.website_events there). Additive only; nothing reads these tables
// except the two website routes, which stay off until WEBSITE_INTAKE is on.
//
//   WebsiteLead   one row per form sent: what the person typed, a salted hash of their address (rate limit only),
//                 the page and language, and how the team alert / app-link text went. legacyId keeps the Supabase id
//                 of a lead copied across, so a second copy run adds nothing twice.
//   WebsiteEvent  one row per button use: { event, label, page, lang }. Nothing about the visitor.

const list = values => values.map(v => `'${v}'`).join(', ');
const TYPES = ['gym_application', 'trainer_application', 'vendor_interest', 'business_call', 'contact', 'sms_link'];
const STATUSES = ['new', 'contacted', 'qualified', 'won', 'lost', 'spam'];
const EVENTS = ['get_app', 'sign_in', 'choose_pass', 'store_click', 'form_sent'];

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  const ts = (t, col) => t.timestamp(col, { precision: 3 });
  if (!(await knex.schema.hasTable('WebsiteLead'))) {
    await knex.schema.createTable('WebsiteLead', (t) => {
      t.text('id').primary();
      t.text('type').notNullable();
      t.jsonb('fields').notNullable().defaultTo('{}');
      t.text('name');
      t.text('phone');
      t.text('email');
      t.text('page');
      t.text('lang').notNullable().defaultTo('en');
      t.text('ipHash');
      t.text('userAgent');
      t.text('status').notNullable().defaultTo('new');
      t.text('assignedTo');
      t.text('notes');
      t.text('alertStatus');
      t.text('source').notNullable().defaultTo('website');   // 'website', or 'supabase' for a lead copied across
      t.text('legacyId');
      ts(t, 'submittedAt');
      ts(t, 'createdAt').notNullable().defaultTo(knex.fn.now());
      ts(t, 'updatedAt').notNullable().defaultTo(knex.fn.now());
      t.unique(['legacyId']);
      t.index(['type', 'createdAt']);
      t.index(['ipHash', 'createdAt']);
      t.index(['status', 'createdAt']);
    });
    await knex.raw(`ALTER TABLE "WebsiteLead" ADD CONSTRAINT websitelead_type_chk CHECK ("type" IN (${list(TYPES)}))`);
    await knex.raw(`ALTER TABLE "WebsiteLead" ADD CONSTRAINT websitelead_status_chk CHECK ("status" IN (${list(STATUSES)}))`);
    await knex.raw(`ALTER TABLE "WebsiteLead" ADD CONSTRAINT websitelead_lang_chk CHECK ("lang" IN ('en', 'sw'))`);
    await knex.raw(`ALTER TABLE "WebsiteLead" ADD CONSTRAINT websitelead_source_chk CHECK ("source" IN ('website', 'supabase'))`);
  }
  if (!(await knex.schema.hasTable('WebsiteEvent'))) {
    await knex.schema.createTable('WebsiteEvent', (t) => {
      t.bigIncrements('id').primary();
      t.text('event').notNullable();
      t.text('label').notNullable().defaultTo('');
      t.text('page').notNullable().defaultTo('');
      t.text('lang').notNullable().defaultTo('en');
      ts(t, 'createdAt').notNullable().defaultTo(knex.fn.now());
      t.index(['createdAt']);
    });
    await knex.raw(`ALTER TABLE "WebsiteEvent" ADD CONSTRAINT websiteevent_event_chk CHECK ("event" IN (${list(EVENTS)}))`);
    await knex.raw(`ALTER TABLE "WebsiteEvent" ADD CONSTRAINT websiteevent_size_chk CHECK (char_length("label") <= 40 AND char_length("page") <= 120)`);
    await knex.raw(`ALTER TABLE "WebsiteEvent" ADD CONSTRAINT websiteevent_lang_chk CHECK ("lang" IN ('en', 'sw'))`);
  }
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists('WebsiteEvent');
  await knex.schema.dropTableIfExists('WebsiteLead');
};
