// Events beyond running races (EVENTS_MORE_TYPES, off by default; docs/events-more-types.md).
//   Event.eventType             also meetup, indoor_cycling, group_workout, jog_walk, cycling, hiking.
//   EventCategory.distanceMeters may be empty: a session or a meet-up has no distance. The "> 0" CHECK stays, and the document
//                               validator still asks for a distance wherever the type needs one (every running type does).
// No existing row changes. down: refuses while an event of an added type, or a category without a distance, exists, so a
// rollback can never lose or invent data.

const RUNNING = ['road', 'trail', 'fun', 'charity', 'virtual'];
const MORE = ['meetup', 'indoor_cycling', 'group_workout', 'jog_walk', 'cycling', 'hiking'];
const list = values => values.map(v => `'${v}'`).join(', ');

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.raw(`ALTER TABLE "Event" DROP CONSTRAINT event_type_check, ADD CONSTRAINT event_type_check CHECK ("eventType" IN (${list([...RUNNING, ...MORE])}))`);
  await knex.raw(`ALTER TABLE "EventCategory" ALTER COLUMN "distanceMeters" DROP NOT NULL`);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  const event = await knex('Event').whereIn('eventType', MORE).first('id');
  if (event) throw new Error('20270529090000 down refused: events of the added types exist');
  const category = await knex('EventCategory').whereNull('distanceMeters').first('id');
  if (category) throw new Error('20270529090000 down refused: categories without a distance exist');
  await knex.raw(`ALTER TABLE "EventCategory" ALTER COLUMN "distanceMeters" SET NOT NULL`);
  await knex.raw(`ALTER TABLE "Event" DROP CONSTRAINT event_type_check, ADD CONSTRAINT event_type_check CHECK ("eventType" IN (${list(RUNNING)}))`);
};
