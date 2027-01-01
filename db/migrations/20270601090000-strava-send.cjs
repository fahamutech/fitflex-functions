// A member sends their own FitFlex runs to Strava (STRAVA_SEND, off by default; docs/strava-send.md).
//   StravaConnection  one row per member who connected Strava: the two tokens, sealed, and when the access token runs out.
//                     Nothing about the person's Strava profile is kept.
//   StravaSend        one row per run sent, so that it is sent once: FitFlex's own record of when. uploadId is Strava's
//                     receipt while it reads the file, and is cleared once it has.
// Adds two tables; no existing row or table changes. Both go with the member, and a send goes with its run. down: removes them.

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.createTable('StravaConnection', (t) => {
    t.text('userId').primary().references('id').inTable('User').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('accessToken').notNullable();
    t.text('refreshToken').notNullable();
    t.timestamp('expiresAt', { useTz: true }).notNullable();
    t.timestamp('connectedAt', { useTz: true }).notNullable();
    t.timestamp('updatedAt', { useTz: true }).notNullable();
  });
  await knex.schema.createTable('StravaSend', (t) => {
    t.text('activityId').primary().references('id').inTable('Activity').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('userId').notNullable().references('id').inTable('User').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('status').notNullable();
    t.text('uploadId');
    t.timestamp('startedAt', { useTz: true }).notNullable();
    t.timestamp('sentAt', { useTz: true });
    t.index(['userId'], 'strava_send_user_idx');
  });
  await knex.raw(`ALTER TABLE "StravaSend" ADD CONSTRAINT strava_send_status CHECK (status IN ('processing', 'sent'))`);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.dropTableIfExists('StravaSend');
  await knex.schema.dropTableIfExists('StravaConnection');
};
