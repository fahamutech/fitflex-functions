// Gym directory · Phase 2 — photos on directory listings, and pairs staff said are NOT duplicates
// (docs/gym-directory/20-phase-2-plan.md; owner decision 2026-12-14: admins may add photos).
//
// ADDITIVE: three new tables, nothing existing is touched.
//   GymListingPhoto      up to 5 per gym (the service's rule): its description, who allowed it, its place in the order
//   GymListingPhotoFile  the cleaned picture in two sizes. Kept here, not in the shared file storage, because a file
//                        there has a permanent public address that cannot be deleted. Removing a photo deletes these rows.
//   GymDirectoryDistinct two records a person compared and found to be different gyms (smaller id first)
//
// Nothing public reads these tables. down: drops them (the photos are lost; nothing else is).
const ts = (t, name) => t.timestamp(name, { useTz: true });

exports.up = async function up(knex) {
  await knex.schema.createTable('GymListingPhoto', (t) => {
    t.text('id').primary();
    t.text('gymId').notNullable().references('id').inTable('Gym').onUpdate('CASCADE').onDelete('CASCADE');
    t.integer('position').notNullable();
    t.text('description').notNullable();
    t.text('permission').notNullable();
    t.text('permissionNote').notNullable();
    t.boolean('peopleConfirmed').notNullable();
    t.integer('width').notNullable();
    t.integer('height').notNullable();
    t.text('addedBy').notNullable();
    ts(t, 'createdAt').notNullable().defaultTo(knex.fn.now());
    ts(t, 'updatedAt').notNullable().defaultTo(knex.fn.now());
    t.index(['gymId', 'position'], 'gym_listing_photo_gym_idx');
  });
  await knex.raw(`ALTER TABLE "GymListingPhoto" ADD CONSTRAINT gym_listing_photo_permission_ck CHECK (
    permission IN ('taken_with_permission', 'supplied_by_gym', 'licensed'))`);
  await knex.raw(`ALTER TABLE "GymListingPhoto" ADD CONSTRAINT gym_listing_photo_said_ck CHECK (
    "peopleConfirmed" AND btrim(description) <> '' AND btrim("permissionNote") <> '' AND position >= 0)`);
  await knex.schema.createTable('GymListingPhotoFile', (t) => {
    t.text('photoId').notNullable().references('id').inTable('GymListingPhoto').onDelete('CASCADE');
    t.text('size').notNullable();
    t.text('contentType').notNullable();
    t.integer('width').notNullable();
    t.integer('height').notNullable();
    t.binary('data').notNullable();
    t.primary(['photoId', 'size'], { constraintName: 'gym_listing_photo_file_pk' });
  });
  await knex.raw(`ALTER TABLE "GymListingPhotoFile" ADD CONSTRAINT gym_listing_photo_file_ck CHECK (
    size IN ('large', 'small') AND "contentType" = 'image/webp')`);
  await knex.schema.createTable('GymDirectoryDistinct', (t) => {
    t.text('firstId').notNullable().references('id').inTable('Gym').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('secondId').notNullable().references('id').inTable('Gym').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('decidedBy');
    ts(t, 'decidedAt').notNullable().defaultTo(knex.fn.now());
    t.primary(['firstId', 'secondId'], { constraintName: 'gym_directory_distinct_pk' });
  });
  await knex.raw(`ALTER TABLE "GymDirectoryDistinct" ADD CONSTRAINT gym_directory_distinct_order_ck CHECK ("firstId" < "secondId")`);
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists('GymDirectoryDistinct');
  await knex.schema.dropTableIfExists('GymListingPhotoFile');
  await knex.schema.dropTableIfExists('GymListingPhoto');
};
