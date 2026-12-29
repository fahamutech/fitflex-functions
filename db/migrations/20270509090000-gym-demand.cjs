// Gym directory Phase 6 · what members tell FitFlex about a directory gym (GYM_DEMAND, off by default; docs/gym-demand.md).
//   GymRequest        "I want this gym on FitFlex": one per member and gym. Goes with the member's account and with the gym.
//   GymListingReport  "something here is wrong": kept for the reviewer when the account goes, without who sent it or their words.
// Adds two tables and one trigger function; no existing row or table changes. down: removes them.
const ts = (t, name) => t.timestamp(name, { useTz: true });

const FORGET = `CREATE OR REPLACE FUNCTION gym_report_sender_gone() RETURNS trigger AS $$
BEGIN
  IF OLD."userId" IS NOT NULL AND NEW."userId" IS NULL THEN NEW.message := NULL; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql`;

exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.createTable('GymRequest', (t) => {
    t.text('id').primary();
    t.text('gymId').notNullable().references('id').inTable('Gym').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('userId').notNullable().references('id').inTable('User').onUpdate('CASCADE').onDelete('CASCADE');
    t.specificType('interests', 'text[]').notNullable().defaultTo(knex.raw(`ARRAY[]::text[]`));
    t.boolean('notify').notNullable().defaultTo(false); // the member asked to be told when the gym opens on FitFlex
    ts(t, 'notifiedAt');
    ts(t, 'createdAt').notNullable().defaultTo(knex.fn.now());
    ts(t, 'updatedAt').notNullable().defaultTo(knex.fn.now());
    t.unique(['gymId', 'userId'], { indexName: 'gym_request_one_each' });
    t.index(['userId'], 'gym_request_user_idx');
  });
  await knex.raw(`ALTER TABLE "GymRequest" ADD CONSTRAINT gym_request_interests_ck CHECK (interests <@ ARRAY['fitflex_pass', 'gym_plans', 'classes', 'personal_training', 'corporate_wellness'])`);
  await knex.schema.createTable('GymListingReport', (t) => {
    t.text('id').primary();
    t.text('gymId').notNullable().references('id').inTable('Gym').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('userId').references('id').inTable('User').onUpdate('CASCADE').onDelete('SET NULL');
    t.text('kind').notNullable();
    t.text('message');
    t.text('status').notNullable().defaultTo('open');
    t.text('staffNote');
    t.text('handledBy');
    ts(t, 'handledAt');
    ts(t, 'createdAt').notNullable().defaultTo(knex.fn.now());
    t.index(['status', 'createdAt'], 'gym_listing_report_status_idx');
    t.index(['gymId'], 'gym_listing_report_gym_idx');
  });
  await knex.raw(`ALTER TABLE "GymListingReport" ADD CONSTRAINT gym_listing_report_values_ck CHECK (
    kind IN ('wrong_details', 'closed', 'moved', 'duplicate', 'other') AND status IN ('open', 'done', 'dismissed')
    AND (status = 'open' OR ("handledBy" IS NOT NULL AND "handledAt" IS NOT NULL)))`);
  // The same thing said twice by one person about one gym is one report while it is open.
  await knex.raw(`CREATE UNIQUE INDEX gym_listing_report_one_open ON "GymListingReport" ("gymId", "userId", kind) WHERE status = 'open'`);
  await knex.raw(FORGET);
  await knex.raw('CREATE TRIGGER gym_report_sender_gone BEFORE UPDATE OF "userId" ON "GymListingReport" FOR EACH ROW EXECUTE FUNCTION gym_report_sender_gone()');
};

exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.dropTableIfExists('GymListingReport');
  await knex.schema.dropTableIfExists('GymRequest');
  await knex.raw('DROP FUNCTION IF EXISTS gym_report_sender_gone()');
};
