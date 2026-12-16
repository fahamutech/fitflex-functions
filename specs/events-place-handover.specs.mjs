// Marathon & running events · place handover (owner decisions D86–D89, 16 Dec 2026; EVENTS_PLACE_HANDOVER).
// The purchaser of a paid place nobody has claimed changes who runs it (all participant details, checked as at checkout),
// until registration closes and never after the kit is collected, at most twice per place. The old claim link and the old
// ticket code stop working at once. Whoever holds the claim link sees the place's ticket QR without signing in (live test:
// runners who only want their kit). CI database only.
import './fixtures/azampay-env.mjs';
import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { ensureInit } from '../functions/index.mjs';
import {
  createEventOrder, quoteEventOrder, claimEventRegistration, getMyEventRegistration, previewEventClaim,
  changeMyEventParticipant, getEventClaimTicket, resetEventsRegistrationLimits,
} from '../functions/events-registration.mjs';
import { payForEventOrder, resetEventsPaymentLimits } from '../functions/events-payments.mjs';
import { eventsOptions } from '../functions/events-public.mjs';
import { adminDecidePaymentRequest } from '../functions/admin-payments.mjs';
import { harness, s4On, s4Off, uid, phone } from './fixtures/events-s4.mjs';
import { newClaimToken, hashToken } from '../src/shared/events-participants.mjs';
import { sha256hex, QR_PREFIX } from '../src/shared/events-ticket-token.mjs';

await ensureInit();
const h = harness();
const { db, call } = h;
afterEach(() => { s4Off(); delete process.env.EVENTS_PLACE_HANDOVER; resetEventsRegistrationLimits(); resetEventsPaymentLimits(); });
after(async () => { await h.cleanup(); await db.destroy(); });

const key = () => `ho_${uid('').slice(1)}`;
const member = async () => { const p = phone(); const sub = await h.user({ phone: p }); return { claims: h.claimsOf(sub), sub, phone: p }; };
const on = () => { s4On(); process.env.EVENTS_PLACE_HANDOVER = '1'; };
const CONSENT = { acceptedTerms: true, consentTextVersion: '2026-11-draft' };
const newRunner = (extra = {}) => ({ firstName: 'Baraka', lastName: 'Kimaro', phone: phone(), ...CONSENT, ...extra });

/** A paid, confirmed order of two places: place 0 is the buyer's own, place 1 is for a friend with a phone. */
async function paidOrder() {
  on();
  const f = await h.sellingEvent({ categories: [{ name: '10K', distanceMeters: 10000, tickets: [{ name: 'Early', priceTzs: 20000, capacity: 10 }] }] });
  const b = await member();
  const friendPhone = phone();
  const body = {
    eventId: f.event.id, lines: [{ ticketTypeId: f.ticket.id, quantity: 2 }], ...CONSENT,
    participants: [
      { ticketTypeId: f.ticket.id, firstName: 'Neema', lastName: 'Abdallah', phone: b.phone, consentBasis: 'self' },
      { ticketTypeId: f.ticket.id, firstName: 'Zawadi', lastName: 'Mollel', phone: friendPhone, consentBasis: 'purchaser_authorised' },
    ],
  };
  const q = await call(quoteEventOrder, b.claims, { body });
  const o = await call(createEventOrder, b.claims, { headers: { 'Idempotency-Key': key() }, body: { ...body, expectedTotalTzs: q.body.quote.totalTzs } });
  assert.equal(o.status, 201, JSON.stringify(o.body));
  const p = await call(payForEventOrder, b.claims, { params: { id: o.body.order.id }, headers: { 'Idempotency-Key': key() }, body: {} });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  const admin = h.claimsOf(await h.user({ userType: 'admin' }), 'admin');
  const request = await db('PaymentRequest').where({ eventOrderId: o.body.order.id }).first();
  const done = await call(adminDecidePaymentRequest, admin, { params: { id: request.id }, body: { decision: 'approve', amountTzs: 40000 } });
  assert.equal(done.body.event.outcome, 'confirmed', JSON.stringify(done.body));
  const regs = await db('EventRegistration').where({ orderId: o.body.order.id });
  const own = regs.find(r => r.consentBasis === 'self'); const friend = regs.find(r => r.consentBasis !== 'self');
  return { f, b, orderId: o.body.order.id, own, friend, friendPhone };
}

/** Plant a claim link we know (the real one went out by SMS and only its hash is stored). */
async function plantLink(registrationId) {
  const token = newClaimToken();
  await db('EventRegistration').where({ id: registrationId }).update({ claimTokenHash: hashToken(token), claimTokenExpiresAt: new Date(Date.now() + 86_400_000) });
  return token;
}

const change = (b, id, body) => call(changeMyEventParticipant, b.claims, { params: { id }, body });

test('switched off: both routes answer 404 feature_disabled and /events/options says handover false; on, it says true', async () => {
  s4On();
  const b = await member();
  assert.deepEqual((await change(b, 'ereg_x', newRunner())).body, { error: 'feature_disabled' });
  assert.deepEqual((await call(getEventClaimTicket, null, { params: { token: 'x' } })).body, { error: 'feature_disabled' });
  assert.equal((await call(eventsOptions, null, {})).body.handover, false);
  process.env.EVENTS_PLACE_HANDOVER = '1';
  assert.equal((await call(eventsOptions, null, {})).body.handover, true);
});

test('the purchaser gives the friend\'s place to someone else: new details stored, old link and old ticket code dead, audit holds field names only', async () => {
  const { b, friend, friendPhone } = await paidOrder();
  const oldLink = await plantLink(friend.id);
  const oldTicket = await db('EventTicket').where({ registrationId: friend.id, status: 'active' }).first();
  const before = await call(getMyEventRegistration, b.claims, { params: { id: friend.id } });
  assert.ok(before.body.allowedActions.includes('change_participant'), JSON.stringify(before.body.allowedActions));
  assert.deepEqual([before.body.handover.changesLeft, before.body.handover.maxChanges, before.body.handover.consentText.version], [2, 2, '2026-11-draft']);
  assert.equal(before.body.handover.fields.phone, 'required');

  const runner = newRunner();
  const res = await change(b, friend.id, runner);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.changesLeft, 1);
  assert.equal(res.body.ticketRotated, true);
  assert.equal(typeof res.body.invitation.sent, 'boolean');

  const row = await db('EventRegistration').where({ id: friend.id }).first();
  assert.deepEqual([row.firstName, row.lastName, row.status, row.participantUserId, row.consentBasis], ['Baraka', 'Kimaro', 'confirmed', null, 'purchaser_authorised']);
  assert.notEqual(row.phoneNormalized, friendPhone);
  assert.ok(row.phoneNormalized.endsWith(runner.phone.slice(-6)));
  assert.notEqual(row.claimTokenHash, hashToken(oldLink), 'the old link no longer resolves');
  assert.deepEqual((await call(previewEventClaim, null, { params: { token: oldLink } })).body, { error: 'claim_token_invalid' });

  const ticket = await db('EventTicket').where({ id: oldTicket.id }).first();
  assert.equal(ticket.tokenVersion, oldTicket.tokenVersion + 1);
  assert.notEqual(ticket.tokenHash, oldTicket.tokenHash);

  const audit = await db('AuditLog').where({ action: 'events.participant_changed', target: friend.id });
  assert.equal(audit.length, 1);
  const dump = JSON.stringify(audit);
  for (const secret of ['Baraka', 'Kimaro', 'Zawadi', 'Mollel', runner.phone.slice(-6), friendPhone.slice(-6)]) assert.ok(!dump.includes(secret), `audit holds ${secret}`);
  assert.deepEqual(JSON.parse(typeof audit[0].after === 'string' ? audit[0].after : JSON.stringify(audit[0].after)).fields.sort(), ['firstName', 'lastName', 'phone']);
});

test('two changes per place (D87); after that the action is gone and the route says change_limit_reached', async () => {
  const { b, friend } = await paidOrder();
  assert.equal((await change(b, friend.id, newRunner())).status, 200);
  const second = await change(b, friend.id, newRunner({ firstName: 'Upendo' }));
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.changesLeft, 0);
  const third = await change(b, friend.id, newRunner({ firstName: 'Imani' }));
  assert.deepEqual([third.status, third.body.error, third.body.reason, third.body.max], [409, 'not_changeable', 'change_limit_reached', 2]);
  const reg = await call(getMyEventRegistration, b.claims, { params: { id: friend.id } });
  assert.ok(!reg.body.allowedActions.includes('change_participant'));
  assert.equal(reg.body.handover, null);
});

test('who and when: only the purchaser; never the buyer\'s own place; not once claimed, kit collected or registration closed (D86, D88)', async () => {
  const { b, f, own, friend, friendPhone } = await paidOrder();
  const stranger = await member();
  assert.deepEqual((await change(stranger, friend.id, newRunner())).body, { error: 'registration_not_found' });
  assert.equal((await change(b, own.id, newRunner())).body.reason, 'own_place');

  // kit collected: no change even though registration is open (owner, 16 Dec)
  const kitBefore = (await db('EventRegistration').where({ id: friend.id }).first('kitStatus')).kitStatus;
  await db('EventRegistration').where({ id: friend.id }).update({ kitStatus: 'collected' });
  assert.equal((await change(b, friend.id, newRunner())).body.reason, 'kit_collected');
  await db('EventRegistration').where({ id: friend.id }).update({ kitStatus: kitBefore });

  // registration closed
  const closes = (await db('Event').where({ id: f.event.id }).first('registrationClosesAt')).registrationClosesAt;
  await db('Event').where({ id: f.event.id }).update({ registrationClosesAt: new Date(Date.now() - 60_000) });
  assert.equal((await change(b, friend.id, newRunner())).body.reason, 'registration_closed');
  await db('Event').where({ id: f.event.id }).update({ registrationClosesAt: closes });

  // claimed by the friend
  const fc = h.claimsOf(await h.user({ phone: friendPhone }));
  assert.equal((await call(claimEventRegistration, fc, { params: { id: friend.id }, body: {} })).status, 200);
  assert.equal((await change(b, friend.id, newRunner())).body.reason, 'claimed');
  assert.equal((await db('AuditLog').where({ action: 'events.participant_changed' }).whereIn('target', [own.id, friend.id])).length, 0);
});

test('the new runner is checked as at checkout: required fields, consent, one place per person per category', async () => {
  const { b, own, friend } = await paidOrder();
  const missing = await change(b, friend.id, { ...newRunner(), lastName: '' });
  assert.equal(missing.status, 422);
  assert.ok(missing.body.problems.some(p => p.field === 'lastName' && p.code === 'required'), JSON.stringify(missing.body));
  assert.equal((await change(b, friend.id, { ...newRunner(), acceptedTerms: false })).body.error, 'terms_not_accepted');
  assert.equal((await change(b, friend.id, newRunner({ consentTextVersion: 'old' }))).body.error, 'consent_version_stale');
  // the buyer's own number already holds a place in this category
  const dup = await change(b, friend.id, newRunner({ phone: own.phone }));
  assert.deepEqual([dup.status, dup.body.error], [409, 'duplicate_participant']);
  // nothing changed
  assert.equal((await db('EventRegistration').where({ id: friend.id }).first()).firstName, 'Zawadi');
});

test('the ticket from the claim link: no sign-in, the live code, first name and last initial only; gone once claimed, expired or handed over', async () => {
  const { b, friend, friendPhone } = await paidOrder();
  const token = await plantLink(friend.id);
  const res = await call(getEventClaimTicket, null, { params: { token } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const ticket = await db('EventTicket').where({ registrationId: friend.id, status: 'active' }).first();
  assert.ok(res.body.qrPayload.startsWith(QR_PREFIX));
  assert.equal(sha256hex(res.body.qrPayload.slice(QR_PREFIX.length)), ticket.tokenHash);
  assert.deepEqual(res.body.participant, { firstName: 'Zawadi', lastInitial: 'M.' });
  const text = JSON.stringify(res.body);
  for (const hidden of ['Mollel', friendPhone.slice(-6), b.sub, '"relation"', '"token"']) assert.ok(!text.includes(hidden), `link ticket shows ${hidden}`);
  assert.equal((await call(getEventClaimTicket, null, { params: { token: 'not-a-token' } })).body.error, 'claim_token_invalid');

  // expired
  await db('EventRegistration').where({ id: friend.id }).update({ claimTokenExpiresAt: new Date(Date.now() - 1000) });
  assert.equal((await call(getEventClaimTicket, null, { params: { token } })).status, 410);

  // handed over: the old link shows nothing
  await db('EventRegistration').where({ id: friend.id }).update({ claimTokenExpiresAt: new Date(Date.now() + 86_400_000) });
  assert.equal((await change(b, friend.id, newRunner())).status, 200);
  assert.equal((await call(getEventClaimTicket, null, { params: { token } })).body.error, 'claim_token_invalid');

  // claimed: the claim uses up the link (the claimer sees the new code in the app), so it shows nothing any more
  const runnerPhone = (await db('EventRegistration').where({ id: friend.id }).first()).phone;
  const fresh = await plantLink(friend.id);
  const rc = h.claimsOf(await h.user({ phone: runnerPhone }));
  assert.equal((await call(claimEventRegistration, rc, { params: { id: friend.id }, body: {} })).status, 200);
  assert.deepEqual((await call(getEventClaimTicket, null, { params: { token: fresh } })).body, { error: 'claim_token_invalid' });
});
