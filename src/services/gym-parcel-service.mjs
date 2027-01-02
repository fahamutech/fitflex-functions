// Shop orders collected at a gym (GYM_PARCELS, off by default; docs/gym-parcels.md).
//   expected → at_gym → collected, one parcel per seller of a paid pickup order.
//   - The gym's owner agrees to hold parcels. A member may choose a gym that has not been asked yet: they pay, its owner is
//     asked, and the seller sends nothing until the answer. One yes is for every member. On a no, or while nobody has
//     answered, the member chooses another gym or a home address.
//   - Staff take the parcel in: the order becomes ready for pickup, and the buyer is sent six digits.
//   - Staff type the buyer's code, see a first name with an initial and what is in the parcel, and hand it over: the order
//     is delivered. With no phone, the order number and the buyer's phone number must match, and the owner sees it.
// The order itself moves through shopService, under its row lock and the one set of rules in order-lifecycle.mjs. Every step
// can be repeated after a lost answer. Never sent to the gym: a phone number, an email, a price, the code. The code is worked
// out again each time, and written down only in the message sent to the buyer.
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { notificationText } from '../shared/notification-texts.mjs';
import { normalizePhone } from '../shared/identifiers.mjs';
import { GYM_PURPOSES } from '../shared/gym-eligibility.mjs';
import { TERMINAL, anyAtLeast, fulfilmentsOf, canonicalStatus } from '../shared/order-lifecycle.mjs';
import {
  ASK_AGAIN_DAYS, MAX_ADDRESS, MAX_WRONG_TRIES, NO_CODE_REASONS, PARCEL_PROBLEMS, SILENT_HOURS, UNANSWERED, WRONG_TRIES_MINUTES, comingStage, itemsOf, orderIsLive, partIsLive, pickupCode, readCode, readName, readOrderRef, shortRef,
} from '../shared/gym-parcels.mjs';
import { operatorGymIds } from '../shared/operator-gym-selection.mjs';
import { shortName } from './invitation-service.mjs';

const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const parse = (v, or) => (typeof v === 'string' ? JSON.parse(v) : v ?? or);
const iso = v => (v ? new Date(v).toISOString() : null);
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const mine = (who, gymId) => operatorGymIds(who).includes(String(gymId));
const LIST_MAX = 200;
const COLLECTED_SHOWN = 20;
const COLLECTED_DAYS = 30;
const tail = v => String(v).replace(/[^A-Za-z0-9]/g, '').slice(-16);
const say = items => items.map(i => `${i.qty > 1 ? `${i.qty}× ` : ''}${i.name ?? '?'}`).join(', ').slice(0, 120);

export function createGymParcelService({
  db, enabled = () => false, secret,
  // (order move) shopService.updateOrderStatus, reached lazily.
  moveOrder,
  gymGate = null,
  // (userId, message) → inbox and push. Best effort: a failed message never undoes a step at the desk.
  notify = async () => null,
  // (gymId) → the ids of the people told about parcels there; those who can agree to hold them; the gyms that have such a person.
  gymPeople = async () => [], gymOwners = async () => [], gymsWithOwner = async () => new Set(),
  // (gymId) → a gym the public can see and choose.
  openGym = async () => true,
  logger = console, now = () => new Date(),
}) {
  const off = () => fail('feature_disabled', 404);
  const codeOf = p => pickupCode({ secret, orderId: p.orderId, gymId: p.gymId });
  const tell = async (userId, key, params, data, id) => {
    try { await notify(userId, { id, type: key, ...notificationText(key, params), data }); } catch (err) { logger.warn?.(`[gym-parcels] ${key} not sent:`, err?.message); }
  };
  const event = (q, { gymId, orderId = null, parcelId = null, actorId, kind, detail = null }) => q('ShopParcelEvent').insert({ id: `spe_${randomUUID().replace(/-/g, '').slice(0, 20)}`, gymId, orderId, parcelId, actorId, kind, detail, at: now() });

  async function ordersOf(parcels) {
    const ids = [...new Set(parcels.map(p => p.orderId))];
    const rows = ids.length ? await db('ShopOrder').whereIn('id', ids).select('id', 'buyerId', 'items', 'status', 'paymentStatus', 'fulfilments') : [];
    return new Map(rows.map(r => [r.id, { ...r, items: parse(r.items, []), fulfilments: parse(r.fulfilments, []) }]));
  }
  async function peopleOf(ids) {
    const wanted = [...new Set(ids.filter(Boolean))];
    const rows = wanted.length ? await db('User').whereIn('id', wanted).select('id', 'displayName', 'phone', 'userType', db.raw(`"vendorProfile"->>'businessName' as business`)) : [];
    return new Map(rows.map(r => [r.id, r]));
  }

  /** Parcels as the desk sees them. */
  async function views(parcels) {
    const orders = await ordersOf(parcels);
    const people = await peopleOf([...parcels.flatMap(p => [p.vendorId, p.receivedBy, p.handedBy]), ...[...orders.values()].map(o => o.buyerId)]);
    return parcels.filter(p => orders.has(p.orderId)).map((p) => {
      const order = orders.get(p.orderId); const seller = people.get(p.vendorId);
      return {
        id: p.id, orderRef: shortRef(p.orderId), status: p.status,
        memberName: shortName(people.get(order.buyerId)?.displayName), sellerName: seller?.business || seller?.displayName || null,
        items: itemsOf(order, p.vendorId),
        ...(p.status === 'expected' ? { stage: comingStage(order, p.vendorId) } : { receivedAt: iso(p.receivedAt), receivedBy: people.get(p.receivedBy)?.displayName ?? null }),
        // Cancelled or refunded while the gym has it: it goes back to the seller, never to the buyer.
        ...(p.status === 'at_gym' ? { handOver: partIsLive(order, p.vendorId) } : {}),
        ...(p.problemAt ? { problem: { reason: p.problem, note: p.problemNote, at: iso(p.problemAt) } } : {}),
        ...(p.status === 'collected' ? { collectedAt: iso(p.collectedAt), handedBy: people.get(p.handedBy)?.displayName ?? null, proof: p.proof, noCodeReason: p.noCodeReason, collectorName: p.collectorName } : {}),
        live: orderIsLive(order) && !(p.status === 'expected' && TERMINAL.has(canonicalStatus(fulfilmentsOf(order).find(f => f.vendorId === p.vendorId)?.status))),
      };
    });
  }

  // ── the gym's own choice ────────────────────────────────────────────────────
  const accepts = async gymId => Boolean((await db('GymParcelSetting').where({ gymId: String(gymId) }).first('accepts'))?.accepts);
  /**
   * What choosing each gym means now: 'yes' (it holds parcels), 'ask' (its owner will be asked), or 'no' (its owner said no in
   * the last ASK_AGAIN_DAYS, nobody at the gym can answer, or it may not be used for this). Map gymId → one of them.
   */
  async function choices(gymIds) {
    const ids = [...new Set(gymIds.map(String))];
    if (!enabled() || !ids.length) return new Map();
    const settings = new Map((await db('GymParcelSetting').whereIn('gymId', ids).select('gymId', 'accepts', 'changedAt')).map(r => [r.gymId, r]));
    const owned = await gymsWithOwner();
    const since = +now() - ASK_AGAIN_DAYS * 86_400_000;
    return new Map(await Promise.all(ids.map(async (id) => {
      const s = settings.get(id);
      const said = s?.accepts ? 'yes' : (s && +new Date(s.changedAt) > since) || !owned.has(id) ? 'no' : 'ask';
      return [id, said !== 'no' && (await gymGate?.check(id, GYM_PURPOSES.SHOP_PICKUP))?.allowed === false ? 'no' : said];
    })));
  }
  const choice = async gymId => (await choices([gymId])).get(String(gymId)) ?? 'no';
  async function setAccepts({ who, gymId, body = {} }) {
    if (!enabled()) return off();
    if (!mine(who, gymId)) return fail('not_your_gym', 403);
    if (typeof body.accepts !== 'boolean') return fail('invalid_field', 400, { field: 'accepts' });
    const gym = await db('Gym').where({ id: String(gymId) }).first('id');
    if (!gym) return fail('gym_not_found', 404);
    await db('GymParcelSetting').insert({ gymId: gym.id, accepts: body.accepts, changedBy: who.id, changedAt: now() }).onConflict('gymId').merge(['accepts', 'changedBy', 'changedAt']);
    await db('AuditLog').insert({ id: randomUUID(), at: now(), actor: who.id, action: body.accepts ? 'gym_parcels_accepted' : 'gym_parcels_stopped', target: gym.id, reason: null, before: null, after: null });
    return { accepts: body.accepts, answered: await answer(gym.id, body.accepts) };
  }
  /** The owner's yes or no reaches every order that waits for it. → how many orders. */
  async function answer(gymId, yes) {
    const rows = await db('ShopOrderParcel').where({ gymId, status: 'expected' }).whereIn('answer', yes ? UNANSWERED : ['waiting'])
      .update({ answer: yes ? 'yes' : 'no', updatedAt: now() }).returning('*');
    if (!rows.length) return 0;
    const orders = await ordersOf(rows);
    const gym = (await db('Gym').where({ id: gymId }).first('name'))?.name ?? '';
    const told = new Set();
    for (const p of rows) {
      const order = orders.get(p.orderId);
      if (!partIsLive(order, p.vendorId)) continue;
      const ref = shortRef(p.orderId);
      if (!told.has(p.orderId)) {
        told.add(p.orderId);
        await tell(order.buyerId, yes ? 'shop_gym_accepted' : 'shop_gym_declined', { ref, gym }, { orderId: p.orderId, gymId }, `ntf_${p.id}_${yes ? 'yes' : 'no'}_${tail(gymId)}`);
      }
      if (yes) await tell(p.vendorId, 'vendor_gym_accepted', { ref, gym }, { orderId: p.orderId }, `ntf_${p.id}_vyes_${tail(gymId)}`);
    }
    return told.size;
  }
  /** The owner is asked about this order, once for each gym. */
  async function ask(order, gymId, parcels) {
    const gym = await db('Gym').where({ id: gymId }).first('name');
    for (const userId of await gymOwners(gymId)) {
      await tell(userId, 'gym_parcel_request', { items: say(parcels.flatMap(p => itemsOf(order, p.vendorId))), gym: gym?.name ?? '' }, { gymId, parcelId: parcels[0].id }, `ntf_${parcels[0].id}_ask_${tail(gymId)}_${tail(userId)}`);
    }
  }

  // ── what the shop asks ──────────────────────────────────────────────────────
  /** A paid pickup order: one expected parcel per seller. A gym that has not agreed yet is asked now. */
  async function orderPaid(order) {
    if (!enabled() || order?.deliveryMethod !== 'gym_pickup' || !order.pickupGymId) return;
    const sellers = [...new Set((order.items || []).map(i => i?.vendorId).filter(Boolean))];
    if (!sellers.length) return;
    const gymId = String(order.pickupGymId);
    const said = await choice(gymId);
    const state = { yes: null, ask: 'waiting', no: 'no' }[said]; // 'no': its owner said so after the order was placed
    const made = await db('ShopOrderParcel').insert(sellers.map(vendorId => ({
      id: `prc_${randomUUID().replace(/-/g, '').slice(0, 20)}`, orderId: order.id, vendorId, gymId, answer: state, askedAt: state ? now() : null, createdAt: now(), updatedAt: now(),
    }))).onConflict(['orderId', 'vendorId']).ignore().returning('*');
    if (!made.length || !state) return;
    if (said === 'ask') { await ask(order, gymId, made); return; }
    const gym = (await db('Gym').where({ id: gymId }).first('name'))?.name ?? '';
    await tell(order.buyerId, 'shop_gym_declined', { ref: shortRef(order.id), gym }, { orderId: order.id, gymId }, `ntf_${made[0].id}_no_${tail(gymId)}`);
  }
  /**
   * Of these orders, those where the gym, not this seller, says "ready" and "delivered": Map orderId → 'held', or 'waiting'
   * while no gym has agreed to take it, when the seller must not send it either.
   */
  async function heldFor(vendorId, orderIds) {
    if (!enabled() || !orderIds.length) return new Map();
    return new Map((await db('ShopOrderParcel').where({ vendorId }).whereIn('orderId', orderIds).select('orderId', 'answer')).map(r => [r.orderId, UNANSWERED.includes(r.answer) ? 'waiting' : 'held']));
  }
  /**
   * The buyer chooses again, while the gym has not answered or after it said no: another gym, or a home address. Nothing has
   * been sent yet, and the price does not change. Decided under the order's row lock, so the seller cannot send it meanwhile.
   */
  async function changeDelivery({ buyerId, orderId, body = {} }) {
    if (!enabled()) return off();
    const b = body ?? {};
    const home = b.deliveryMethod === 'home_delivery';
    if (!home && b.deliveryMethod !== 'gym_pickup') return fail('invalid_delivery_method', 400);
    const address = home && typeof b.deliveryAddress === 'string' ? b.deliveryAddress.trim() : '';
    if (home && !address) return fail('delivery_address_required', 400);
    if (address.length > MAX_ADDRESS) return fail('invalid_field', 400, { field: 'deliveryAddress' });
    if (!home && (typeof b.pickupGymId !== 'string' || !b.pickupGymId)) return fail('pickup_gym_required', 400);
    const gymId = home ? null : b.pickupGymId;
    const said = home ? null : (await openGym(gymId)) ? await choice(gymId) : 'no';
    if (said === 'no') return fail('gym_no_parcels', 409);
    const done = await db.transaction(async (trx) => {
      const row = await trx('ShopOrder').where({ id: String(orderId ?? ''), buyerId }).forUpdate().first();
      if (!row) return fail('order_not_found', 404);
      const order = { ...row, items: parse(row.items, []), fulfilments: parse(row.fulfilments, []) };
      if (!orderIsLive(order)) return fail('order_cancelled', 409);
      const parcels = await trx('ShopOrderParcel').where({ orderId: row.id }).orderBy('createdAt').orderBy('id').forUpdate();
      const open = parcels.length && parcels.every(p => p.status === 'expected' && UNANSWERED.includes(p.answer)) && !anyAtLeast(fulfilmentsOf(order), 'dispatched');
      if (!open) return fail('delivery_settled', 409);
      if (!home && parcels[0].gymId === gymId && parcels[0].answer === 'waiting') return { same: true };
      const before = { deliveryMethod: row.deliveryMethod, pickupGymId: row.pickupGymId };
      await trx('ShopOrder').where({ id: row.id }).update({ deliveryMethod: b.deliveryMethod, pickupGymId: gymId, deliveryAddress: home ? address : null, updatedAt: now() });
      const now_ = home
        ? (await trx('ShopOrderParcel').where({ orderId: row.id }).del(), [])
        : await trx('ShopOrderParcel').where({ orderId: row.id }).update({ gymId, answer: said === 'yes' ? 'yes' : 'waiting', askedAt: said === 'yes' ? null : now(), updatedAt: now() }).returning('*');
      await trx('AuditLog').insert({ id: randomUUID(), at: now(), actor: buyerId, action: 'shop_order_delivery_changed', target: row.id, reason: null, before: JSON.stringify(before), after: JSON.stringify({ deliveryMethod: b.deliveryMethod, pickupGymId: gymId }) });
      return { order, parcels, moved: now_ };
    });
    if (done.error) return done;
    if (!done.same) {
      if (said === 'ask') await ask(done.order, gymId, done.moved);
      const gym = home ? null : (await db('Gym').where({ id: gymId }).first('name'))?.name ?? '';
      const key = { null: 'vendor_delivery_home', yes: 'vendor_gym_accepted' }[String(said)];
      if (key) for (const p of done.parcels) await tell(p.vendorId, key, { ref: shortRef(done.order.id), gym }, { orderId: done.order.id }, `ntf_${p.id}_${home ? 'vhome' : `vyes_${tail(gymId)}`}`);
    }
    return { ok: true, waiting: said === 'ask' };
  }
  /** A gym that has not answered for SILENT_HOURS: its buyer is told once that they can choose again. → how many. */
  async function remindUnanswered() {
    if (!enabled()) return 0;
    const rows = await db('ShopOrderParcel').where({ status: 'expected', answer: 'waiting' }).where('askedAt', '<', new Date(+now() - SILENT_HOURS * 3_600_000)).orderBy('askedAt').limit(500);
    const orders = await ordersOf(rows);
    const gyms = new Map((rows.length ? await db('Gym').whereIn('id', [...new Set(rows.map(p => p.gymId))]).select('id', 'name') : []).map(g => [g.id, g.name]));
    const told = new Set();
    for (const p of rows) {
      const order = orders.get(p.orderId);
      if (told.has(p.orderId) || !partIsLive(order, p.vendorId)) continue;
      told.add(p.orderId);
      await tell(order.buyerId, 'shop_gym_silent', { ref: shortRef(p.orderId), gym: gyms.get(p.gymId) ?? '' }, { orderId: p.orderId, gymId: p.gymId }, `ntf_${p.id}_silent_${tail(p.gymId)}`);
    }
    return told.size;
  }
  /** The seller sent it: the gym's people are told once. */
  async function onTheWay({ orderId, vendorId }) {
    if (!enabled()) return;
    const p = await db('ShopOrderParcel').where({ orderId, vendorId, status: 'expected' }).first();
    if (!p) return;
    const order = (await ordersOf([p])).get(orderId);
    const gym = await db('Gym').where({ id: p.gymId }).first('name');
    for (const userId of await gymPeople(p.gymId)) {
      await tell(userId, 'gym_parcel_on_the_way', { ref: shortRef(orderId), items: say(itemsOf(order, vendorId)), gym: gym?.name ?? '' }, { gymId: p.gymId, parcelId: p.id }, `ntf_${p.id}_way_${String(userId).replace(/[^A-Za-z0-9]/g, '').slice(-16)}`);
    }
  }
  /** The buyer's own orders, each with its parcels, and the code while one is waiting at the gym. */
  async function forBuyer(orders) {
    if (!enabled() || !orders.length) return orders;
    const parcels = await db('ShopOrderParcel').whereIn('orderId', orders.map(o => o.id)).orderBy('createdAt').orderBy('id');
    if (!parcels.length) return orders;
    const gyms = new Map((await db('Gym').whereIn('id', [...new Set(parcels.map(p => p.gymId))]).select('id', 'name', 'location')).map(g => [g.id, g]));
    const stored = await ordersOf(parcels); // the buyer's copy leaves out each seller's progress
    const by = new Map();
    for (const p of parcels) by.set(p.orderId, [...(by.get(p.orderId) ?? []), p]);
    return orders.map((o) => {
      const own = by.get(o.id);
      if (!own) return o;
      const waiting = own.some(p => p.status === 'at_gym' && partIsLive(stored.get(o.id), p.vendorId));
      const gym = gyms.get(own[0].gymId);
      return { ...o, pickup: {
        gym: { id: own[0].gymId, name: gym?.name ?? null, location: gym?.location ?? null },
        code: waiting ? codeOf(own[0]) : null,
        // The gym has not agreed yet ('waiting'), or said no: the buyer may choose again until one agrees.
        ...(own.some(p => UNANSWERED.includes(p.answer)) ? { gymAnswer: own.some(p => p.answer === 'no') ? 'no' : 'waiting', canChange: orderIsLive(stored.get(o.id)) && !anyAtLeast(fulfilmentsOf(stored.get(o.id)), 'dispatched') } : {}),
        parcels: own.map(p => ({ items: itemsOf(o, p.vendorId), status: p.status, arrivedAt: iso(p.receivedAt), collectedAt: iso(p.collectedAt), collectorName: p.collectorName })),
      } };
    });
  }

  // ── the desk ────────────────────────────────────────────────────────────────
  async function desk({ who, gymId }) {
    if (!enabled()) return off();
    if (!mine(who, gymId)) return fail('not_your_gym', 403);
    const gym = await db('Gym').where({ id: String(gymId) }).first('id', 'name');
    if (!gym) return fail('gym_not_found', 404);
    const since = new Date(+now() - COLLECTED_DAYS * 86_400_000);
    const at = status => db('ShopOrderParcel').where({ gymId: gym.id, status });
    const [here, coming, gone, accepting, waiting] = await Promise.all([
      at('at_gym').orderBy('receivedAt').orderBy('id').limit(LIST_MAX),
      at('expected').where(q => q.whereNull('answer').orWhere('answer', 'yes')).orderBy('createdAt').orderBy('id').limit(LIST_MAX),
      at('collected').where('collectedAt', '>', since).orderBy('collectedAt', 'desc').orderBy('id').limit(COLLECTED_SHOWN),
      accepts(gym.id),
      who.userType === 'gym_operator' ? at('expected').where('answer', 'waiting').orderBy('askedAt').orderBy('id').limit(LIST_MAX) : [],
    ]);
    const asked = waiting.length ? await ordersOf(waiting) : new Map();
    const all = (await views([...here, ...coming, ...gone])).map(({ live, ...p }) => ({ p, live }));
    return {
      gym, accepts: accepting, canChange: who.userType === 'gym_operator',
      // Members who chose this gym before it agreed. What is coming, never who: the gym has not said yes.
      requests: waiting.filter(p => partIsLive(asked.get(p.orderId), p.vendorId)).map(p => ({ items: itemsOf(asked.get(p.orderId), p.vendorId), askedAt: iso(p.askedAt) })),
      atGym: all.filter(x => x.p.status === 'at_gym').map(x => x.p),
      // A cancelled or refunded order is no longer coming, nor is one FitFlex has already closed.
      coming: all.filter(x => x.p.status === 'expected' && x.live).map(x => x.p),
      collected: all.filter(x => x.p.status === 'collected').map(x => x.p),
    };
  }

  const one = async (gymId, id) => db('ShopOrderParcel').where({ id: String(id ?? ''), gymId: String(gymId) }).first();
  const shown = async (p) => { const [v] = await views([p]); delete v.live; return v; };

  /** The parcel is in the gym's hands. Repeating it changes nothing and sends nothing. */
  async function receive({ who, gymId, body = {} }) {
    if (!enabled()) return off();
    if (!mine(who, gymId)) return fail('not_your_gym', 403);
    const p = await one(gymId, body.parcelId);
    if (!p) return fail('parcel_not_found', 404);
    if (p.status !== 'expected') return { parcel: await shown(p), already: true };
    const order = (await ordersOf([p])).get(p.orderId);
    if (!partIsLive(order, p.vendorId)) return fail('order_cancelled', 409);
    if (UNANSWERED.includes(p.answer)) return fail('gym_not_accepted', 409);
    const part = fulfilmentsOf(order).find(f => f.vendorId === p.vendorId);
    if (canonicalStatus(part?.status) === 'pending') return fail('seller_not_accepted', 409);
    const moved = await moveOrder({ orderId: p.orderId, vendorId: p.vendorId, status: 'ready_for_pickup', actorId: who.id, actorRole: 'gym' });
    if (moved.error) return fail(moved.error, moved.status || 409);
    const [row] = await db('ShopOrderParcel').where({ id: p.id, status: 'expected' }).update({ status: 'at_gym', receivedAt: now(), receivedBy: who.id, updatedAt: now() }).returning('*');
    if (!row) return { parcel: await shown(await one(gymId, p.id)), already: true };
    await event(db, { gymId: p.gymId, orderId: p.orderId, parcelId: p.id, actorId: who.id, kind: 'received' });
    const gym = (await db('Gym').where({ id: p.gymId }).first('name'))?.name ?? '';
    const ref = shortRef(p.orderId);
    await tell(order.buyerId, 'shop_parcel_at_gym', { ref, items: say(itemsOf(order, p.vendorId)), gym, code: codeOf(p) }, { orderId: p.orderId, gymId: p.gymId }, `ntf_${p.id}_here`);
    await tell(p.vendorId, 'vendor_parcel_at_gym', { ref, gym }, { orderId: p.orderId }, `ntf_${p.id}_vhere`);
    return { parcel: await shown(row), already: false };
  }

  /** Too many wrong codes or numbers from this person lately → the refusal, else null. */
  async function paused(actorId) {
    const since = new Date(+now() - WRONG_TRIES_MINUTES * 60_000);
    const wrong = await db('ShopParcelEvent').where({ actorId }).whereIn('kind', ['wrong_code', 'wrong_phone']).where('at', '>', since).orderBy('at', 'desc').limit(MAX_WRONG_TRIES).select('at');
    if (wrong.length < MAX_WRONG_TRIES) return null;
    return fail('too_many_tries', 429, { retryAfterSeconds: Math.max(1, Math.ceil((+new Date(wrong.at(-1).at) + WRONG_TRIES_MINUTES * 60_000 - +now()) / 1000)) });
  }

  /**
   * Whose parcel is it? Exactly one order waiting at this gym matches the code, or the order number and the buyer's phone.
   * → { proof, parcels, order } | error. The answer never says which half of a number was wrong.
   */
  async function match({ who, gymId, body }) {
    const byCode = body.code !== undefined && body.code !== null && body.code !== '';
    const code = byCode ? readCode(body.code) : null;
    const ref = byCode ? null : readOrderRef(body.orderRef);
    const phone = byCode ? null : normalizePhone(body.phone);
    if (byCode && !code) return fail('invalid_field', 400, { field: 'code' });
    if (!byCode && !ref) return fail('invalid_field', 400, { field: 'orderRef' });
    if (!byCode && !phone) return fail('invalid_field', 400, { field: 'phone' });
    const wait = await paused(who.id);
    if (wait) return wait;
    const waiting = await db('ShopOrderParcel').where({ gymId: String(gymId), status: 'at_gym' }).orderBy('receivedAt').orderBy('id');
    const fits = byCode ? waiting.filter(p => same(codeOf(p), code)) : waiting.filter(p => shortRef(p.orderId) === ref);
    const orders = await ordersOf(fits);
    const people = byCode ? null : await peopleOf([...orders.values()].map(o => o.buyerId));
    const ids = [...new Set(fits.filter(p => orders.has(p.orderId) && (byCode || normalizePhone(people.get(orders.get(p.orderId).buyerId)?.phone) === phone)).map(p => p.orderId))];
    if (!ids.length) {
      await event(db, { gymId: String(gymId), actorId: who.id, kind: byCode ? 'wrong_code' : 'wrong_phone' });
      return fail(byCode ? 'wrong_code' : 'no_match', 404);
    }
    // Two orders here share these digits (one in a million for each pair): the order number and phone settle it.
    if (ids.length > 1) return fail('use_order_number', 409);
    const order = orders.get(ids[0]);
    const parcels = fits.filter(p => p.orderId === ids[0] && partIsLive(order, p.vendorId));
    if (!parcels.length) return fail('order_cancelled', 409);
    return { proof: byCode ? 'code' : 'phone', order, parcels };
  }

  async function check({ who, gymId, body = {} }) {
    if (!enabled()) return off();
    if (!mine(who, gymId)) return fail('not_your_gym', 403);
    const m = await match({ who, gymId, body: body ?? {} });
    if (m.error) return m;
    const parcels = (await views(m.parcels)).map(({ live, ...p }) => p);
    // Another seller's part of the same order that is not here yet: the buyer is told before they leave.
    const [{ n }] = await db('ShopOrderParcel').where({ orderId: m.order.id, status: 'expected' }).count({ n: '*' });
    return { proof: m.proof, orderRef: shortRef(m.order.id), memberName: parcels[0]?.memberName ?? null, parcels, stillComing: Number(n) };
  }

  /** The buyer, or someone they gave the code to, has the parcels of this order that are here. The proof is checked again. */
  async function handOver({ who, gymId, body = {} }) {
    if (!enabled()) return off();
    if (!mine(who, gymId)) return fail('not_your_gym', 403);
    const b = body ?? {};
    const ids = Array.isArray(b.parcelIds) ? [...new Set(b.parcelIds.map(String))] : [];
    if (!ids.length || ids.length > 50) return fail('invalid_field', 400, { field: 'parcelIds' });
    const other = b.collector === 'other';
    if (!other && b.collector !== 'self') return fail('invalid_field', 400, { field: 'collector' });
    const collectorName = other ? readName(b.collectorName) : null;
    if (other && !collectorName) return fail('invalid_field', 400, { field: 'collectorName' });
    // A lost answer: the same person asks again about parcels they have just handed over.
    const old = await db('ShopOrderParcel').whereIn('id', ids).where({ gymId: String(gymId) }).orderBy('id');
    if (old.length !== ids.length || new Set(old.map(p => p.orderId)).size !== 1) return fail('parcel_not_found', 404);
    if (old.every(p => p.status === 'collected')) return { parcels: (await views(old)).map(({ live, ...p }) => p), already: true };
    const m = await match({ who, gymId, body: b });
    if (m.error) return m;
    if (m.order.id !== old[0].orderId) return fail('parcel_not_found', 404);
    if (old.some(p => p.status === 'at_gym' && !m.parcels.some(x => x.id === p.id))) return fail('order_cancelled', 409);
    if (old.some(p => p.status === 'expected')) return fail('parcel_not_here', 409);
    // Without the code only the buyer collects: knowing someone's number is not their permission.
    if (m.proof === 'phone' && other) return fail('code_needed_for_other', 409);
    const noCodeReason = m.proof === 'phone' ? b.noCodeReason : null;
    if (m.proof === 'phone' && !NO_CODE_REASONS.has(noCodeReason)) return fail('invalid_field', 400, { field: 'noCodeReason' });
    const done = [];
    for (const p of old.filter(x => x.status === 'at_gym')) {
      const moved = await moveOrder({ orderId: p.orderId, vendorId: p.vendorId, status: 'delivered', actorId: who.id, actorRole: 'gym' });
      if (moved.error) return fail(moved.error, moved.status || 409);
      const [row] = await db('ShopOrderParcel').where({ id: p.id, status: 'at_gym' }).update({ status: 'collected', collectedAt: now(), handedBy: who.id, proof: m.proof, noCodeReason, collectorName, updatedAt: now() }).returning('*');
      if (!row) continue; // handed over by someone else a moment ago
      done.push(row);
      await event(db, { gymId: p.gymId, orderId: p.orderId, parcelId: p.id, actorId: who.id, kind: 'handed_over', detail: m.proof });
    }
    if (done.length) {
      const gym = (await db('Gym').where({ id: String(gymId) }).first('name'))?.name ?? '';
      const ref = shortRef(m.order.id);
      await tell(m.order.buyerId, 'shop_parcel_collected', { ref, gym, by: collectorName }, { orderId: m.order.id, gymId: String(gymId) }, `ntf_${done[0].id}_gone`);
      for (const p of done) await tell(p.vendorId, 'vendor_parcel_collected', { ref, gym }, { orderId: p.orderId }, `ntf_${p.id}_vgone`);
    }
    const rows = await db('ShopOrderParcel').whereIn('id', ids).orderBy('id');
    return { parcels: (await views(rows)).map(({ live, ...p }) => p), already: !done.length };
  }

  /** The buyer opened it at the desk and something is wrong: it stays at the gym, and the seller is told. */
  async function problem({ who, gymId, body = {} }) {
    if (!enabled()) return off();
    if (!mine(who, gymId)) return fail('not_your_gym', 403);
    const b = body ?? {};
    if (!PARCEL_PROBLEMS.has(b.reason)) return fail('invalid_field', 400, { field: 'reason' });
    const note = typeof b.note === 'string' ? b.note.trim().slice(0, 200) : '';
    if (b.reason === 'other' && !note) return fail('invalid_field', 400, { field: 'note' });
    const p = await one(gymId, b.parcelId);
    if (!p) return fail('parcel_not_found', 404);
    const [row] = await db('ShopOrderParcel').where({ id: p.id, status: 'at_gym' }).update({ problem: b.reason, problemNote: note || null, problemAt: now(), updatedAt: now() }).returning('*');
    if (!row) return fail('parcel_not_here', 409);
    await event(db, { gymId: p.gymId, orderId: p.orderId, parcelId: p.id, actorId: who.id, kind: 'problem', detail: b.reason });
    const gym = (await db('Gym').where({ id: p.gymId }).first('name'))?.name ?? '';
    // Told once for each reason: pressing twice is one message.
    await tell(p.vendorId, 'vendor_parcel_problem', { ref: shortRef(p.orderId), gym, reason: b.reason }, { orderId: p.orderId }, `ntf_${p.id}_bad_${b.reason}`);
    return { parcel: await shown(row) };
  }

  return { enabled, choice, choices, setAccepts, orderPaid, heldFor, changeDelivery, remindUnanswered, onTheWay, forBuyer, desk, receive, check, handOver, problem };
}
