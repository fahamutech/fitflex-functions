// Events beyond running races · the pure rules (docs/events-more-types.md): what each type needs, the validator, the views and the door check-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RUNNING_EVENT_TYPES, MORE_EVENT_TYPES, ALL_EVENT_TYPES, typeProfile, sameKind, typesOfDiscipline, hasResults, isDoorCheckIn } from '../src/shared/events-types.mjs';
import { EVENT_TYPES, validateEvent, summaryView, detailView, categoryPlacesLeft, ticketAvailability, categoryAvailability, hasPaidTicket } from '../src/shared/events-document.mjs';
import { kitStateOf, scanningOf } from '../src/shared/events-kit-view.mjs';

const NOW = new Date('2027-01-10T08:00:00.000Z');
const H = 3_600_000; const D = 24 * H;
const starts = new Date(+NOW + 20 * D);
const doc = (over = {}) => ({
  title: 'Saturday ride', eventType: 'indoor_cycling', description: 'E'.repeat(60), descriptionSw: 'S'.repeat(60), timezone: 'Africa/Dar_es_Salaam',
  startsAt: starts, endsAt: new Date(+starts + 3 * H), registrationClosesAt: new Date(+starts - H),
  venueName: 'Gym Masaki', venueAddress: 'Haile Selassie Rd', venueRegion: 'dar-es-salaam', lat: -6.75, lng: 39.27,
  categories: [{ name: '7 AM session', distanceMeters: null, startTime: starts, capacity: 20, ticketTypes: [{ name: 'Bike', priceTzs: 0, capacity: 20, minPerOrder: 1, maxPerOrder: 2 }] }],
  terms: { en: 'T'.repeat(120), sw: 'M'.repeat(120) }, contact: { email: 'gym@example.com' }, ...over,
});
const problems = (d, mode = 'submit') => Object.fromEntries(validateEvent(d, { mode, now: NOW }).map(f => [f.path, f.code]));
const category = (over = {}) => ({ name: 'A', distanceMeters: null, ticketTypes: [{ name: 'T', priceTzs: 0, capacity: 5, minPerOrder: 1, maxPerOrder: 1 }], ...over });

test('the running types are the ones every client knows, and keep one and the same profile; the added ones are separate', () => {
  assert.deepEqual([...EVENT_TYPES], ['road', 'trail', 'fun', 'charity', 'virtual']);
  assert.deepEqual([...MORE_EVENT_TYPES], ['meetup', 'indoor_cycling', 'group_workout', 'jog_walk', 'cycling', 'hiking']);
  assert.equal(ALL_EVENT_TYPES.length, 11);
  for (const t of RUNNING_EVENT_TYPES) assert.deepEqual(typeProfile(t), { group: 'running', distance: 'required', results: 'time', discipline: 'run' });
  assert.equal(typeProfile('no_such_type').distance, 'required', 'an unknown type gets the strictest rules');
  assert.equal(sameKind('road', 'trail'), true); assert.equal(sameKind('indoor_cycling', 'group_workout'), true); assert.equal(sameKind('road', 'cycling'), false);
  assert.deepEqual(typesOfDiscipline('run'), [...RUNNING_EVENT_TYPES]); assert.deepEqual(typesOfDiscipline('ride'), ['cycling']);
  assert.deepEqual(MORE_EVENT_TYPES.filter(hasResults), ['cycling']);
});

test('distance: required for runs and outdoor cycling, optional for jogging and hiking, never asked for a session or a meet-up', () => {
  for (const t of [...RUNNING_EVENT_TYPES, 'cycling']) assert.equal(problems(doc({ eventType: t, categories: [category()] }))['categories[0].distanceM'], 'required', t);
  for (const t of ['meetup', 'indoor_cycling', 'group_workout', 'jog_walk', 'hiking']) assert.equal(problems(doc({ eventType: t, categories: [category()] }))['categories[0].distanceM'], undefined, t);
  for (const t of ['jog_walk', 'hiking', 'cycling', 'road']) assert.equal(problems(doc({ eventType: t, categories: [category({ distanceMeters: 100 })] }))['categories[0].distanceM'], 'range', t);
  assert.equal(problems(doc({ eventType: 'cycling', categories: [category({ distanceMeters: 109000 })] }))['categories[0].distanceM'], undefined);
});

test('a free session needs no payout schedule and no refund rule; the first paid ticket asks for both; a free RACE still needs both', () => {
  assert.deepEqual(problems(doc()), {}, 'a complete free session');
  const paid = doc({ categories: [{ ...doc().categories[0], ticketTypes: [{ name: 'Bike', priceTzs: 15000, capacity: 20, minPerOrder: 1, maxPerOrder: 2 }] }] });
  assert.equal(hasPaidTicket(paid), true); assert.equal(hasPaidTicket(doc()), false);
  assert.deepEqual(problems(paid), { payoutSchedule: 'required', 'refundPolicy.preset': 'required' });
  assert.deepEqual(problems({ ...paid, payoutSchedule: 'monthly', refundPolicy: { preset: 'refund_until_close', text: {} } }), {});
  const race = problems(doc({ eventType: 'road', categories: [category({ distanceMeters: 5000 })] }));
  assert.equal(race.payoutSchedule, 'required'); assert.equal(race['refundPolicy.preset'], 'required');
  assert.equal(problems(doc({ refundPolicy: { preset: 'nonsense' } }))['refundPolicy.preset'], 'required', 'a wrong preset is refused even where none is needed');
});

const joined = (event = {}, categories = null) => ({
  event: { id: 'evt_1', slug: 's', title: 'T', eventType: 'group_workout', status: 'published', startsAt: starts.toISOString(), endsAt: new Date(+starts + H).toISOString(), timezone: 'Africa/Dar_es_Salaam', registrationClosesAt: null, ...event },
  categories: categories ?? [
    { id: 'c1', name: 'Morning', distanceMeters: null, capacity: 20, status: 'active', ticketTypes: [
      { id: 't1', name: 'Member', priceTzs: 0, capacity: 20, sold: 12, held: 1, status: 'active', minPerOrder: 1, maxPerOrder: 1 },
      { id: 't2', name: 'Guest', priceTzs: 5000, capacity: 20, sold: 2, held: 0, status: 'active', minPerOrder: 1, maxPerOrder: 1 },
      { id: 't3', name: 'Old', priceTzs: 5000, capacity: 20, sold: 1, held: 0, status: 'inactive', minPerOrder: 1, maxPerOrder: 1 },
    ] },
  ],
  organizer: { id: 'o', name: 'O', status: 'active' }, collectionPoints: [],
});

test('views: no distance is null and never 0; the places left count every ticket type, switched-off ones too', () => {
  const j = joined();
  assert.deepEqual(summaryView(j, { now: NOW }).distancesM, []);
  const d = detailView(j, { now: NOW });
  assert.equal(d.categories[0].distanceM, null);
  assert.equal(categoryPlacesLeft(j.categories[0]), 4);
  assert.equal(d.categories[0].remaining, 4);
  assert.equal(categoryPlacesLeft({ capacity: null, ticketTypes: [] }), null);
  assert.equal(categoryPlacesLeft({ capacity: 100000, ticketTypes: [] }), null, 'the stored maximum means no limit');
  assert.equal(categoryPlacesLeft({ capacity: 1, ticketTypes: [{ sold: 3, held: 0 }] }), 0, 'never negative');
});

test('a full category makes each of its ticket types sold out, whatever their own counters say', () => {
  const t = { id: 't', priceTzs: 0, capacity: 20, sold: 5, held: 0, status: 'active' };
  assert.equal(ticketAvailability(t, { now: NOW }), 'open');
  assert.equal(ticketAvailability({ ...t, categoryFull: true }, { now: NOW }), 'sold_out');
  assert.equal(categoryAvailability('open', [{ ...t, categoryFull: true }], { now: NOW }), 'sold_out');
});

test('the door check-in: only an added type without a kit; a race without a kit and a walk with T-shirts stay as they were', () => {
  const reg = { status: 'confirmed', kitStatus: 'not_ready' };
  const session = { eventType: 'group_workout', kitProvided: false, status: 'published' };
  assert.equal(isDoorCheckIn(session), true);
  assert.equal(isDoorCheckIn({ ...session, kitProvided: true }), false);
  assert.equal(isDoorCheckIn({ ...session, eventType: 'road' }), false);
  assert.equal(isDoorCheckIn(null), false);
  assert.equal(kitStateOf({ reg, hasActiveTicket: true, event: session }), 'ready');
  assert.equal(kitStateOf({ reg, hasActiveTicket: false, event: session }), 'not_ready');
  assert.equal(kitStateOf({ reg, hasActiveTicket: true, event: { ...session, eventType: 'road' } }), 'not_ready');
  assert.equal(scanningOf(session, true), true); assert.equal(scanningOf(session, false), false);
  assert.equal(scanningOf({ ...session, status: 'completed' }, true), false);
  assert.equal(scanningOf({ ...session, eventType: 'trail' }, true), false);
});
