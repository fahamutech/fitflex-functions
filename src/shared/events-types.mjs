// Events · what each kind of event needs (docs/events-more-types.md). Pure: no I/O, no flags.
//
// The module was built for running races, so a distance, a route and a finish time were taken for granted. A type now has a
// PROFILE that says what it needs, and the validator, the document views, the desk and the results service read the profile
// instead of knowing type names. A new type is one row here plus its value in the database CHECK (a migration) and its words
// in the portal and the app.
//
//   group      'running' (the five original types) | 'class' | 'social' | 'outdoor': how the portal groups the list
//   distance   'required' | 'optional' | 'none': whether a category (race, session, group …) has a distance
//   results    'time' (ranked by finish time) | 'none' (nothing to publish afterwards)
//   discipline what a finish time or a medal may be compared with: a ride is never a personal best of a run
//
// The five running types behave exactly as before. Everything else exists only while EVENTS_MORE_TYPES is on.

const profile = (group, distance, results, discipline = null) => Object.freeze({ group, distance, results, discipline });

const RUNNING = profile('running', 'required', 'time', 'run');

export const EVENT_TYPE_PROFILES = Object.freeze({
  road: RUNNING,
  trail: RUNNING,
  fun: RUNNING,
  charity: RUNNING,
  virtual: RUNNING,
  meetup: profile('social', 'none', 'none'),
  indoor_cycling: profile('class', 'none', 'none'),
  group_workout: profile('class', 'none', 'none'),
  jog_walk: profile('social', 'optional', 'none'),
  cycling: profile('outdoor', 'required', 'time', 'ride'),
  hiking: profile('outdoor', 'optional', 'none'),
});

/** The types the module started with. Old app builds know only these. */
export const RUNNING_EVENT_TYPES = Object.freeze(['road', 'trail', 'fun', 'charity', 'virtual']);
/** The types EVENTS_MORE_TYPES adds. */
export const MORE_EVENT_TYPES = Object.freeze(Object.keys(EVENT_TYPE_PROFILES).filter(t => !RUNNING_EVENT_TYPES.includes(t)));
export const ALL_EVENT_TYPES = Object.freeze([...RUNNING_EVENT_TYPES, ...MORE_EVENT_TYPES]);

/** An unknown or missing type is read as a running type: the strictest rules apply. */
export const typeProfile = type => EVENT_TYPE_PROFILES[type] ?? RUNNING;
/** Do two types ask for the same things, so that changing one into the other changes nothing people signed up for? */
export const sameKind = (a, b) => JSON.stringify(typeProfile(a)) === JSON.stringify(typeProfile(b));
export const isMoreType = type => MORE_EVENT_TYPES.includes(type);
export const typesOfDiscipline = discipline => ALL_EVENT_TYPES.filter(t => EVENT_TYPE_PROFILES[t].discipline === discipline);
export const hasResults = type => typeProfile(type).results !== 'none';

/**
 * Does scanning a ticket of this event mean "this person is here" instead of "this person took their kit"?
 * Only for the added types, and only without a kit: with a kit the one scan a place has is the kit handover, as in a race.
 */
export const isDoorCheckIn = event => Boolean(event) && isMoreType(event.eventType) && event.kitProvided !== true;
