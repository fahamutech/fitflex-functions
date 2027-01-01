// Events beyond running races, route level against the CI database (docs/events-more-types.md): the switch, the document of an added type,
// what an old app is (not) sent, copying an event, the category's own limit, the door check-in, results, and the migration.
import './fixtures/azampay-env.mjs';
import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { ensureInit } from '../functions/index.mjs';
import { harness, s7On, s7Off, db, uid, phone, eventually, D, H } from './fixtures/events-s7.mjs';
import {
  organizerCreateEvent, organizerGetEvent, organizerPatchEvent, organizerSubmitEvent, organizerCopyEvent, organizerListEvents,
} from '../functions/events-organizer.mjs';
import { adminDecideEvent } from '../functions/events-admin.mjs';
import { eventsOptions, eventsList, eventDetail } from '../functions/events-public.mjs';
import { quoteEventOrder, resetEventsRegistrationLimits } from '../functions/events-registration.mjs';
import { getEventTicket, listMyEventTickets, resetEventsPaymentLimits } from '../functions/events-payments.mjs';
import { organizerVerifyTicket, organizerCollectKit, resetEventsOpsLimits } from '../functions/events-ops.mjs';
import { joinEventWaitlist, resetEventsWaitlistLimits } from '../functions/events-waitlist.mjs';
import { eventStore, eventsResultsService, eventsWaitlistService } from '../src/bootstrap/services.mjs';
import { eventsConsentTextVersion } from '../src/shared/events-config.mjs';
import { EVENT_TYPES } from '../src/shared/events-document.mjs';
import { MORE_EVENT_TYPES } from '../src/shared/events-types.mjs';

const require = createRequire(import.meta.url);
await ensureInit();
const h = harness();
const { call } = h;
const on = (opts = {}) => { s7On(opts); process.env.EVENTS_MORE_TYPES = '1'; };
afterEach(() => { resetEventsRegistrationLimits(); resetEventsPaymentLimits(); resetEventsOpsLimits(); resetEventsWaitlistLimits(); delete process.env.EVENTS_MORE_TYPES; delete process.env.EVENTS_RESULTS; s7Off(); });
after(async () => { await h.cleanup(); await db.destroy(); });

const starts = new Date(+new Date() + 20 * D);
const session = (version, over = {}) => ({
  version, title: 'Spin Saturday', type: 'indoor_cycling', description: { en: 'E'.repeat(60), sw: 'S'.repeat(60) }, timezone: 'Africa/Dar_es_Salaam',
  startsAt: starts.toISOString(), endsAt: new Date(+starts + 3 * H).toISOString(), registrationOpensAt: null, registrationClosesAt: new Date(+starts - H).toISOString(),
  venue: { name: 'Gym Masaki', address: 'Haile Selassie Rd', city: 'Dar es Salaam', region: 'dar-es-salaam', lat: -6.75, lng: 39.27 },
  categories: [
    { name: '7 AM', distanceM: 5000, startsAt: starts.toISOString(), capacity: 20, ticketTypes: [{ name: 'Member', priceTzs: 0, capacity: 20 }, { name: 'Guest', priceTzs: 0, capacity: null }] },
    { name: '9 AM', startsAt: new Date(+starts + 2 * H).toISOString(), capacity: 12, ticketTypes: [{ name: 'Everyone', priceTzs: 0, capacity: 12 }] },
  ],
  kitProvided: false, terms: { en: 'T'.repeat(120), sw: 'M'.repeat(120) }, contact: { email: 'gym@example.com' },
  schedule: [{ at: starts.toISOString(), label: { en: 'Warm up', sw: 'Kupasha mwili' } }], ...over,
});
const create = async (o, body) => { const r = await call(organizerCreateEvent, o.claims, { body }); assert.equal(r.status, 201, JSON.stringify(r.body)); h.made.events.push(r.body.id); return r.body; };
const patch = (o, id, body) => call(organizerPatchEvent, o.claims, { params: { id }, body });
const read = async (o, id) => (await call(organizerGetEvent, o.claims, { params: { id } })).body;
const codes = r => Object.fromEntries((r.body.fields ?? []).map(f => [f.path, f.code]));
async function publishedSession(o, over = {}) {
  const e = await create(o, { title: 'Spin Saturday', type: 'indoor_cycling' });
  const saved = await patch(o, e.id, session(e.version, over));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const sent = await call(organizerSubmitEvent, o.claims, { params: { id: e.id } });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const ok = await call(adminDecideEvent, await h.superAdmin(), { params: { id: e.id }, body: { decision: 'approve' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  return read(o, e.id);
}

test('switched off: the probe says nothing new, a draft starts as road whatever is asked, an added type is refused, there is no copy', async () => {
  s7On();
  const options = (await call(eventsOptions, null)).body;
  assert.deepEqual(options.types, [...EVENT_TYPES]);
  assert.equal('moreTypes' in options, false);
  const o = await h.organizer();
  const e = await create(o, { title: 'Spin Saturday', type: 'indoor_cycling' });
  assert.equal((await read(o, e.id)).type, 'road');
  const refused = await patch(o, e.id, { version: e.version, type: 'meetup' });
  assert.deepEqual([refused.status, refused.body.error, refused.body.fields], [422, 'event_invalid', [{ path: 'type', code: 'required' }]]);
  assert.deepEqual(await call(organizerCopyEvent, o.claims, { params: { id: e.id } }), { status: 404, body: { error: 'feature_disabled' } });
});

test('switched on: a free session goes from draft to published without a distance, a payout schedule or a refund rule', async () => {
  on();
  assert.deepEqual((await call(eventsOptions, null)).body.types, [...EVENT_TYPES], 'the list an old app builds its filter from does not change');
  assert.deepEqual((await call(eventsOptions, null)).body.moreTypes, [...MORE_EVENT_TYPES]);
  const o = await h.organizer();
  const e = await publishedSession(o);
  assert.deepEqual([e.type, e.status, e.payoutSchedule, e.refundPolicy.preset], ['indoor_cycling', 'published', null, null]);
  assert.deepEqual(e.categories.map(c => c.distanceM), [null, null], 'a distance sent for a session is not kept');
  assert.deepEqual(e.distancesM, []);
  const row = await db('EventCategory').where({ eventId: e.id }).first();
  assert.equal(row.distanceMeters, null);
  // Published: it can become another kind of session, never a race; and it stays free, because its payout schedule is locked.
  assert.equal((await patch(o, e.id, { version: e.version, type: 'group_workout' })).status, 200);
  const v2 = (await read(o, e.id)).version;
  assert.deepEqual(codes(await patch(o, e.id, { version: v2, type: 'road' })), { type: 'frozen' });
  const paid = e.categories.map(c => ({ ...c, ticketTypes: c.ticketTypes.map(t => ({ ...t, priceTzs: 10000 })) }));
  assert.deepEqual(codes(await patch(o, e.id, { version: v2, categories: paid })), { 'categories[0].ticketTypes[0].priceTzs': 'approvedAsFree', 'categories[0].ticketTypes[1].priceTzs': 'approvedAsFree', 'categories[1].ticketTypes[0].priceTzs': 'approvedAsFree' });
  assert.deepEqual((await call(organizerListEvents, o.claims, { query: { type: 'group_workout' } })).body.items.map(i => i.id), [e.id]);
});

test('a draft can change its mind: race to meet-up drops the distances, back to a race asks for them; a race can never be saved without one', async () => {
  on();
  const o = await h.organizer();
  const e = await create(o, { title: 'Sunday crew' });
  const race = await patch(o, e.id, { version: e.version, categories: [{ name: '5K', distanceM: 5000, ticketTypes: [{ name: 'Free', priceTzs: 0, capacity: 50 }] }] });
  assert.equal(race.status, 200, JSON.stringify(race.body));
  const meet = await patch(o, e.id, { version: race.body.version, type: 'meetup' });
  assert.equal(meet.status, 200, JSON.stringify(meet.body));
  let d = await read(o, e.id);
  assert.deepEqual([d.type, d.categories[0].distanceM], ['meetup', null]);
  const back = await patch(o, e.id, { version: d.version, type: 'road' });
  assert.equal(back.status, 200, 'a draft may be incomplete');
  d = await read(o, e.id);
  assert.deepEqual(codes(await patch(o, e.id, { version: d.version, categories: d.categories })), { 'categories[0].distanceM': 'required' });
  const missing = codes(await call(organizerSubmitEvent, o.claims, { params: { id: e.id } }));
  assert.equal(missing['categories[0].distanceM'], 'required'); assert.equal(missing.payoutSchedule, 'required'); assert.equal(missing['refundPolicy.preset'], 'required');
});

test('the public list: an app that does not ask is never sent an added type; one that asks gets them and can filter by them', async () => {
  on();
  const o = await h.organizer();
  const e = await publishedSession(o, { title: 'Quebec Spin Session' });
  const ids = async query => (await call(eventsList, null, { query: { q: 'Quebec Spin', ...query } })).body.items.map(i => i.id);
  assert.deepEqual(await ids({}), []);
  assert.deepEqual(await ids({ type: 'indoor_cycling' }), [], 'not by naming the type either');
  assert.deepEqual(await ids({ moreTypes: '1' }), [e.id]);
  assert.deepEqual(await ids({ moreTypes: '1', type: 'indoor_cycling' }), [e.id]);
  assert.deepEqual(await ids({ moreTypes: '1', type: ['meetup', 'road'] }), []);
  const detail = (await call(eventDetail, null, { params: { idOrSlug: e.slug } })).body;
  assert.deepEqual([detail.type, detail.categories[0].distanceM, detail.fromPriceTzs], ['indoor_cycling', null, 0]);
  delete process.env.EVENTS_MORE_TYPES;
  assert.deepEqual(await ids({ moreTypes: '1' }), [], 'switched off again: gone from the list');
});

test('copy: a new draft with the same content, every date moved by whole weeks (or to the asked start), nothing of the old event\'s life', async () => {
  on();
  const o = await h.organizer();
  const e = await publishedSession(o, { title: 'Weekly Spin' });
  const r = await call(organizerCopyEvent, o.claims, { params: { id: e.id } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  h.made.events.push(r.body.id);
  const c = await read(o, r.body.id);
  assert.notEqual(c.id, e.id); assert.notEqual(c.slug, e.slug);
  assert.deepEqual([c.status, c.version, c.title, c.type, c.publishedAt, c.submittedAt, c.changeLogCount], ['draft', 1, 'Weekly Spin', 'indoor_cycling', null, null, 0]);
  const week = 7 * D;
  for (const k of ['startsAt', 'endsAt', 'registrationClosesAt']) assert.equal(+new Date(c[k]) - +new Date(e[k]), week, k);
  assert.equal(+new Date(c.schedule[0].at) - +new Date(e.schedule[0].at), week);
  assert.deepEqual(c.categories.map(x => [x.name, x.capacity, x.ticketTypes.map(t => [t.name, t.priceTzs, t.capacity])]), e.categories.map(x => [x.name, x.capacity, x.ticketTypes.map(t => [t.name, t.priceTzs, t.capacity])]));
  assert.ok(c.categories.every((x, i) => x.id !== e.categories[i].id && +new Date(x.startsAt) - +new Date(e.categories[i].startsAt) === week));
  assert.deepEqual([c.description, c.terms, c.venue, c.contact], [e.description, e.terms, e.venue, e.contact]);
  const raw = await db('Event').where({ id: c.id }).first();
  assert.deepEqual([raw.termsSnapshot, raw.refundPolicySnapshot], [null, null]);
  assert.equal((await call(organizerSubmitEvent, o.claims, { params: { id: c.id } })).status, 200, 'a copy is ready to send');
  // An event long past: the same weekday in the first week that is at least two days away.
  const old = new Date(+new Date() - 30 * D);
  await db('Event').where({ id: e.id }).update({ startsAt: old, endsAt: new Date(+old + H), registrationClosesAt: new Date(+old - H) });
  const later = await call(organizerCopyEvent, o.claims, { params: { id: e.id } });
  h.made.events.push(later.body.id);
  const at = +new Date(later.body.startsAt);
  assert.equal((at - +new Date((await db('Event').where({ id: e.id }).first()).startsAt)) % week, 0);
  assert.ok(at >= +new Date() + 2 * D - 60_000 && at < +new Date() + 9 * D, later.body.startsAt);
  const asked = new Date(+new Date() + 50 * D);
  const exact = await call(organizerCopyEvent, o.claims, { params: { id: e.id }, body: { startsAt: asked.toISOString() } });
  h.made.events.push(exact.body.id);
  assert.equal(exact.body.startsAt, asked.toISOString());
  assert.deepEqual(codes(await call(organizerCopyEvent, o.claims, { params: { id: e.id }, body: { startsAt: new Date().toISOString() } })), { startsAt: 'startsTooSoon' });
  assert.equal((await call(organizerCopyEvent, (await h.organizer()).claims, { params: { id: e.id } })).body.error, 'not_your_organizer');
});

// ── The category's own limit (every type, races included) ───────────────────

const place = (f, tickets, userId) => eventStore.createOrderWithHolds({
  eventId: f.event.id, purchaserUserId: userId, lines: tickets.map(([t, quantity]) => ({ ticketTypeId: t.id, quantity })),
  participants: tickets.flatMap(([t, quantity]) => Array.from({ length: quantity }, () => ({ ticketTypeId: t.id, firstName: 'Asha', lastName: 'Mollel', phone: phone(), consentBasis: 'purchaser_authorised' }))),
});
const limited = (capacity, over = {}) => h.publishedEvent({ categories: [{ name: '10K', distanceMeters: 10000, capacity, tickets: [{ name: 'Early', priceTzs: 20000, capacity: 20 }, { name: 'Late', priceTzs: 25000, capacity: 20 }] }, { name: '5K', distanceMeters: 5000, tickets: [{ name: 'Fun', priceTzs: 5000, capacity: 20 }] }], ...over });

test('the category limit stops the sale over the SUM of its ticket types; nothing is written; another category is untouched; a released place can be sold', async () => {
  s7On();
  const f = await limited(3);
  const [early, late] = f.categories[0].tickets; const fun = f.categories[1].tickets[0];
  const u = await h.user();
  const first = await place(f, [[early, 2]], u);
  assert.equal(first.error, undefined, JSON.stringify(first));
  const over = await place(f, [[late, 2]], u);
  assert.deepEqual([over.error, over.status, over.ticketTypeId, over.categoryId, over.requested, over.remaining], ['capacity_unavailable', 409, late.id, f.categories[0].id, 2, 1]);
  assert.deepEqual(await h.counters(late.id), { sold: 0, held: 0, capacity: 20 });
  assert.equal((await place(f, [[early, 1], [late, 1]], u)).error, 'capacity_unavailable', 'two kinds of ticket in one order are added up');
  assert.equal((await place(f, [[late, 1], [fun, 5]], u)).error, undefined, 'the last place, and a category without a limit');
  const d = (await call(eventDetail, null, { params: { idOrSlug: f.event.id } })).body;
  assert.deepEqual([d.categories.find(c => c.name === '10K').availability, d.categories.find(c => c.name === '10K').remaining, d.categories.find(c => c.name === '5K').availability, d.availability], ['sold_out', 0, 'open', 'open']);
  assert.ok(d.categories.find(c => c.name === '10K').ticketTypes.every(t => t.availability === 'sold_out'));
  const q = await call(quoteEventOrder, h.claimsOf(u), { body: { eventId: f.event.id, lines: [{ ticketTypeId: early.id, quantity: 1 }], participants: [{ ticketTypeId: early.id, firstName: 'A', lastName: 'B', phone: phone(), consentBasis: 'purchaser_authorised' }] } });
  assert.ok(q.body.problems.some(p => p.code === 'capacity_unavailable' && p.remaining === 0), JSON.stringify(q.body.problems));
  assert.equal((await eventStore.releaseOrder(first.order.id)).changed, true);
  assert.equal((await place(f, [[late, 2]], u)).error, undefined);
});

test('the quote adds up two kinds of ticket of one category', async () => {
  s7On();
  const f = await limited(3);
  const [early, late] = f.categories[0].tickets;
  const u = await h.user();
  const line = (t, n) => ({ ticketTypeId: t.id, quantity: n });
  const who = t => ({ ticketTypeId: t.id, firstName: 'Asha', lastName: 'Mollel', phone: phone(), consentBasis: 'purchaser_authorised' });
  const ask = async (a, b) => (await call(quoteEventOrder, h.claimsOf(u), { body: { eventId: f.event.id, lines: [line(early, a), line(late, b)], participants: [...Array.from({ length: a }, () => who(early)), ...Array.from({ length: b }, () => who(late))] } })).body.problems.filter(p => p.code === 'capacity_unavailable');
  assert.deepEqual((await ask(2, 2)).map(p => [p.categoryId, p.requested, p.remaining]), [[f.categories[0].id, 4, 3]]);
  assert.deepEqual(await ask(2, 1), []);
});

test('many checkouts at once across two ticket types of one category: exactly the limit is sold, never more, and nobody gets a 500', async () => {
  s7On();
  const f = await limited(5);
  const [early, late] = f.categories[0].tickets;
  const users = await Promise.all(Array.from({ length: 14 }, () => h.user()));
  const out = await Promise.all(users.map((u, i) => place(f, [[i % 2 ? early : late, 1]], u)));
  assert.equal(out.filter(r => !r.error).length, 5);
  assert.ok(out.filter(r => r.error).every(r => r.error === 'capacity_unavailable' && r.status === 409), JSON.stringify(out.map(r => r.error)));
  const a = await h.counters(early.id); const b = await h.counters(late.id);
  assert.equal(a.held + b.held, 5);
});

test('the waitlist follows the category: a member can join when the category is full, and is offered a place only when the CATEGORY has one', async () => {
  s7On({ waitlist: true });
  const f = await limited(1);
  const [early, late] = f.categories[0].tickets;
  const taken = await place(f, [[early, 1]], await h.user());
  const p = phone();
  const m = await h.user({ phone: p, verified: true });
  const joined = await call(joinEventWaitlist, h.claimsOf(m), { params: { id: f.event.id }, body: { ticketTypeId: late.id, participants: [{ firstName: 'Baraka', lastName: 'Juma', phone: p, consentBasis: 'self' }], consent: { accepted: true, textVersion: eventsConsentTextVersion() } } });
  assert.equal(joined.status, 201, JSON.stringify(joined.body));
  const status = async () => (await db('EventWaitlistEntry').where({ id: joined.body.entry.id }).first()).status;
  await eventsWaitlistService.promote({ eventId: f.event.id });
  assert.equal(await status(), 'waiting', 'the ticket type has 20 free places, the category none');
  await eventStore.releaseOrder(taken.order.id);
  await eventsWaitlistService.promote({ eventId: f.event.id });
  assert.equal(await status(), 'offered');
});

// ── The door ────────────────────────────────────────────────────────────────

/** A published session (no kit, no collection points) with confirmed places. */
async function door(over = {}) {
  const f = await h.kitEvent({ n: 2, categories: [{ name: '7 AM', distanceMeters: null, capacity: 20, tickets: [{ name: 'Bike', priceTzs: 0, capacity: 20 }] }], eventOver: { eventType: 'indoor_cycling', kitProvided: false, title: 'Spin Saturday', ...over } });
  await db('EventCollectionPoint').where({ eventId: f.event.id }).del();
  return f;
}

test('the door check-in: the ticket says so, the desk admits once without asking for a bib, a kit or a collection point, and the person is told they are in', async () => {
  on();
  const f = await door();
  const me = h.claimsOf(f.regs[0].userId);
  const before = (await call(getEventTicket, me, { params: { id: f.regs[0].id } })).body;
  assert.deepEqual([before.scanning, before.doorCheckIn, before.kit.state, before.category.distanceM], [true, true, 'ready', null]);
  const scan = { method: 'scan', payload: f.regs[0].payload };
  const seen = (await call(organizerVerifyTicket, f.organizer.ops, { params: { id: f.event.id }, body: { payload: f.regs[0].payload } })).body;
  assert.deepEqual([seen.result, seen.warnings, seen.canCollect, seen.card.distanceM], ['valid', [], true, null]);
  const send = () => call(organizerCollectKit, f.organizer.ops, { params: { id: f.event.id }, headers: { 'Idempotency-Key': `dr_${uid('').slice(1)}` }, body: scan });
  const first = await send();
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.deepEqual(first.body.warnings, []);
  assert.equal((await send()).body.error, 'already_collected', 'the same code does not let a second person in');
  const mine = (await call(listMyEventTickets, me, {})).body.items[0];
  assert.deepEqual([mine.doorCheckIn, mine.kit.state], [true, 'collected']);
  const note = await eventually(() => db('Notification').where({ userId: f.regs[0].userId, type: 'event_kit_collected' }));
  assert.deepEqual([note[0].data.titleEn, note[0].data.titleSw], ["You're checked in", 'Check-in imekamilika']);
});

test('no finish times for a session: nothing can be imported or released', async () => {
  on(); process.env.EVENTS_RESULTS = '1';
  const f = await door();
  const actor = { kind: 'staff', userId: f.organizer.ownerUserId, role: 'owner' };
  const args = { actor, organizerId: f.organizer.id, eventId: f.event.id, key: `k_${uid('').slice(1)}`, body: { csv: 'bib,status,net_time\n1,finished,0:40:00\n', sourceType: 'timing_provider', stage: 'official' } };
  for (const fn of ['importPreview', 'importApply', 'releasePreview', 'release', 'updateSettings']) assert.deepEqual(await eventsResultsService[fn](args), { error: 'results_not_applicable', status: 409 }, fn);
});

test('MIGRATION: down refuses while an added type or a category without a distance exists, and up → down → up keeps the two constraints', async () => {
  const m = require('../db/migrations/20270529090000-event-more-types.cjs');
  const ROLLBACK = Symbol('rollback');
  const inRollback = async fn => { try { await db.transaction(async (trx) => { await fn(trx); throw ROLLBACK; }); } catch (err) { if (err !== ROLLBACK) throw err; } };
  on();
  const f = await door();
  await inRollback(async (trx) => {
    await assert.rejects(trx.transaction(sp => m.down(sp)), /events of the added types exist/);
    await trx('Event').whereIn('eventType', [...MORE_EVENT_TYPES]).update({ eventType: 'road' });
    await assert.rejects(trx.transaction(sp => m.down(sp)), /categories without a distance exist/);
    await trx('EventCategory').whereNull('distanceMeters').update({ distanceMeters: 5000 });
    await m.down(trx);
    await assert.rejects(trx.transaction(sp => sp('Event').where({ id: f.event.id }).update({ eventType: 'meetup' })), err => err.code === '23514');
    await assert.rejects(trx.transaction(sp => sp('EventCategory').where({ eventId: f.event.id }).update({ distanceMeters: null })), err => err.code === '23502');
    await m.up(trx);
    await trx('Event').where({ id: f.event.id }).update({ eventType: 'meetup' });
    await trx('EventCategory').where({ eventId: f.event.id }).update({ distanceMeters: null });
    await assert.rejects(trx.transaction(sp => sp('Event').where({ id: f.event.id }).update({ eventType: 'swim' })), err => err.code === '23514');
    await assert.rejects(trx.transaction(sp => sp('EventCategory').where({ eventId: f.event.id }).update({ distanceMeters: 0 })), err => err.code === '23514');
  });
});
