// Acquisition gateway (initiative IOS; ACQUISITION_GATEWAY.md). Additive only: three new tables that nothing reads or
// writes until ACQUISITION_GATEWAY is on.
//
//   AppDistributionConfig  one row (id 'default'): where the permanent /join link sends Android and iPhone visitors.
//                          Seeded with Android available at the FitFlex page on Google Play, so the /join page keeps
//                          a working Android link from the moment the flag goes on. iPhone starts unavailable:
//                          channel 'none', no TestFlight or App Store address (an admin enters it when one exists).
//   AcquisitionEvent       one row per (visit, event) from the /join page. Campaign keys only: NO address, NO user
//                          agent, NO hash of either, no account. `event` is plain text checked in code
//                          (src/shared/acquisition.mjs), so a new event needs no migration.
//   UserAcquisition        what a signed-in person said about how they heard of FitFlex. One row per account,
//                          first write wins, and it goes with the account (ON DELETE CASCADE).

const SEED_ANDROID_URL = 'https://play.google.com/store/apps/details?id=com.fitflexafrica.mobile';

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  const ts = (t, col) => t.timestamp(col, { precision: 3, useTz: true });

  if (!(await knex.schema.hasTable('AppDistributionConfig'))) {
    await knex.schema.createTable('AppDistributionConfig', (t) => {
      t.text('id').primary();
      t.text('androidUrl');
      t.boolean('androidAvailable').notNullable().defaultTo(false);
      t.text('iosTestflightUrl');
      t.text('iosAppStoreUrl');
      t.text('iosChannel').notNullable().defaultTo('none');
      t.boolean('iosAvailable').notNullable().defaultTo(false);
      t.text('maintenanceEn');
      t.text('maintenanceSw');
      t.text('iosInstructionsEn');
      t.text('iosInstructionsSw');
      ts(t, 'lastVerifiedAt');
      t.text('testflightBuildLabel');
      ts(t, 'testflightBuildExpiresAt');
      t.integer('version').notNullable().defaultTo(1);
      ts(t, 'updatedAt').notNullable().defaultTo(knex.fn.now());
      t.text('updatedBy');
    });
    await knex.raw(`ALTER TABLE "AppDistributionConfig" ADD CONSTRAINT appdistributionconfig_single_chk CHECK ("id" = 'default')`);
    await knex.raw(`ALTER TABLE "AppDistributionConfig" ADD CONSTRAINT appdistributionconfig_channel_chk CHECK ("iosChannel" IN ('testflight', 'app_store', 'none'))`);
    await knex.raw(`ALTER TABLE "AppDistributionConfig" ADD CONSTRAINT appdistributionconfig_size_chk CHECK (
      char_length(coalesce("maintenanceEn", '')) <= 600 AND char_length(coalesce("maintenanceSw", '')) <= 600
      AND char_length(coalesce("iosInstructionsEn", '')) <= 600 AND char_length(coalesce("iosInstructionsSw", '')) <= 600
      AND char_length(coalesce("testflightBuildLabel", '')) <= 40
      AND char_length(coalesce("androidUrl", '')) <= 300 AND char_length(coalesce("iosTestflightUrl", '')) <= 300
      AND char_length(coalesce("iosAppStoreUrl", '')) <= 300)`);
    // A platform cannot be on without the address it sends people to (the service checks this too).
    await knex.raw(`ALTER TABLE "AppDistributionConfig" ADD CONSTRAINT appdistributionconfig_available_chk CHECK (
      (NOT "androidAvailable" OR "androidUrl" IS NOT NULL)
      AND (NOT "iosAvailable" OR ("iosChannel" = 'testflight' AND "iosTestflightUrl" IS NOT NULL)
                              OR ("iosChannel" = 'app_store' AND "iosAppStoreUrl" IS NOT NULL)))`);
  }
  // The starting row. Android is available at the FitFlex page on Google Play: com.fitflexafrica.mobile is the app's
  // applicationId and this is the link the website already uses. A literal, not an import of DEFAULT_ANDROID_URL
  // (src/shared/acquisition.mjs): a migration must keep meaning the same thing whatever the code later becomes;
  // specs/acquisition-gateway-db.specs.mjs checks the two are equal. iPhone: nothing, never seed an Apple address.
  await knex.raw(
    `INSERT INTO "AppDistributionConfig" ("id", "androidUrl", "androidAvailable") VALUES ('default', ?, true) ON CONFLICT ("id") DO NOTHING`,
    [SEED_ANDROID_URL],
  );

  if (!(await knex.schema.hasTable('AcquisitionEvent'))) {
    await knex.schema.createTable('AcquisitionEvent', (t) => {
      t.bigIncrements('id').primary();
      ts(t, 'at').notNullable().defaultTo(knex.fn.now());
      t.date('day').notNullable();                  // the East Africa Time calendar day of `at`
      t.text('event').notNullable();
      t.text('platform').notNullable().defaultTo('other');
      t.text('lang').notNullable().defaultTo('en');
      t.text('page').notNullable().defaultTo('');
      t.text('source');
      t.text('medium');
      t.text('campaign');
      t.text('content');
      t.text('partner');
      t.text('ref');
      t.text('visitId').notNullable();
      t.unique(['visitId', 'event'], { indexName: 'acquisitionevent_visit_event_uq' });
      t.index(['day'], 'acquisitionevent_day_idx');
      t.index(['day', 'campaign'], 'acquisitionevent_day_campaign_idx');
      t.index(['day', 'partner'], 'acquisitionevent_day_partner_idx');
    });
    await knex.raw(`ALTER TABLE "AcquisitionEvent" ADD CONSTRAINT acquisitionevent_platform_chk CHECK ("platform" IN ('android', 'ios', 'desktop', 'other'))`);
    await knex.raw(`ALTER TABLE "AcquisitionEvent" ADD CONSTRAINT acquisitionevent_lang_chk CHECK ("lang" IN ('en', 'sw'))`);
    await knex.raw(`ALTER TABLE "AcquisitionEvent" ADD CONSTRAINT acquisitionevent_size_chk CHECK (
      char_length("event") <= 40 AND char_length("page") <= 120 AND char_length("visitId") <= 40
      AND char_length(coalesce("source", '')) <= 64 AND char_length(coalesce("medium", '')) <= 64
      AND char_length(coalesce("campaign", '')) <= 64 AND char_length(coalesce("content", '')) <= 64
      AND char_length(coalesce("partner", '')) <= 64 AND char_length(coalesce("ref", '')) <= 64)`);
  }

  if (!(await knex.schema.hasTable('UserAcquisition'))) {
    await knex.schema.createTable('UserAcquisition', (t) => {
      t.text('userId').primary().references('id').inTable('User').onUpdate('CASCADE').onDelete('CASCADE');
      t.text('method').notNullable();
      t.text('heardVia');
      t.text('source');
      t.text('medium');
      t.text('campaign');
      t.text('partner');
      t.text('ref');
      ts(t, 'createdAt').notNullable().defaultTo(knex.fn.now());
      t.index(['campaign'], 'useracquisition_campaign_idx');
      t.index(['partner'], 'useracquisition_partner_idx');
    });
    await knex.raw(`ALTER TABLE "UserAcquisition" ADD CONSTRAINT useracquisition_method_chk CHECK ("method" IN ('self_reported', 'link'))`);
  }
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists('UserAcquisition');
  await knex.schema.dropTableIfExists('AcquisitionEvent');
  await knex.schema.dropTableIfExists('AppDistributionConfig');
};
