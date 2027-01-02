// A gym owner's own book of money in and out (GYM_CASH_BOOK, off by default; docs/gym-cash-book.md).
//   - What FitFlex already knows fills itself in: FitFlex Pass money and app sales of the gym's own plans once the gym is paid
//     for them, and memberships paid at the desk.
//   - The owner writes down the rest: passes sold to a member (gym-pass-sale-service.mjs), other income, and every expense.
//   - It is the gym's private book. It pays nobody, feeds no FitFlex report, and only the gym's owners can read it.
import { randomUUID } from 'node:crypto';
import { operatorGymIds } from '../shared/operator-gym-selection.mjs';
import { standardPlanRates } from '../shared/gym-standard-plans.mjs';
import { eatDay, FIRST_DAY, isDay, missingDays, monthRange, passesOnSale, readBuyer, readEntry, readMonth } from '../shared/gym-cash-book.mjs';

export const MAX_LISTED = 1000;
const CLIENT_REF = /^[A-Za-z0-9._:-]{8,100}$/;
const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const sum = rows => rows.reduce((n, r) => n + Number(r.totalTzs), 0);
const FIELDS = ['category', 'amountTzs', 'onDate', 'method', 'note', 'pass'];
const pick = r => Object.fromEntries(FIELDS.map(k => [k, r[k] ?? null]));
const view = r => ({
  id: r.id, direction: r.direction, ...pick(r), by: r.by ?? null, createdAt: new Date(r.createdAt).toISOString(),
  // Who bought the pass: a member, someone invited who has not accepted yet, or whose invitation lapsed.
  ...(r.paymentRequestId ? { member: { id: r.memberId ?? null, name: r.member ?? r.memberName ?? null, state: r.memberId ? 'member' : ['pending', 'claimed', 'accepting'].includes(r.invitation) ? 'invited' : 'lapsed' } } : {}),
  changed: +new Date(r.updatedAt) !== +new Date(r.createdAt), ...(r.deletedAt ? { deletedAt: new Date(r.deletedAt).toISOString() } : {}),
});

/** @param plansToCome (gymId) => the gym's share of its app sales that FitFlex has not paid yet, or null while there are no
 *  statements for them (GYM_PLAN_STATEMENTS) */
export function createGymCashBookService({ db, passSales, enabled = () => false, customPassesOn = () => false, plansToCome = async () => null, now = () => new Date() }) {
  const off = () => fail('feature_disabled', 404);
  const day = (q, col) => q.raw('to_char(??, \'YYYY-MM-DD\')', [col]);
  const columns = q => ['e.id', 'e.gymId', 'e.direction', 'e.category', 'e.amountTzs', 'e.method', 'e.note', 'e.pass', 'e.createdAt', 'e.updatedAt', 'e.deletedAt', q.raw('to_char("e"."onDate", \'YYYY-MM-DD\') as "onDate"'), 'u.displayName as by',
    'e.paymentRequestId', 'e.memberName', 'e.membership', 'p.memberId', 'm.displayName as member',
    q.raw(`CASE WHEN e."paymentRequestId" IS NOT NULL AND p.id IS NULL THEN (SELECT i.status FROM "Invitation" i WHERE i."gymId" = e."gymId" AND i.payload->'payment'->>'id' = e."paymentRequestId" ORDER BY i."createdAt" DESC LIMIT 1) END AS "invitation"`)];
  const entries = q => q('GymCashEntry as e').leftJoin('User as u', 'u.id', 'e.createdBy')
    .leftJoin('PaymentRequest as p', 'p.id', 'e.paymentRequestId').leftJoin('User as m', 'm.id', 'p.memberId');
  const mine = (owner, gymId) => operatorGymIds(owner).includes(String(gymId));

  async function passesOf(gym, q = db) {
    const own = customPassesOn() ? await q('GymPassPlan').where({ gymId: gym.id, status: 'active' }).orderBy('priceTzs').orderBy('id').select('id', 'name', 'priceTzs', 'durationValue', 'durationUnit', 'beneficiaryLimit') : [];
    return passesOnSale(standardPlanRates(gym), own);
  }

  /** Money in and out in one month. What FitFlex knows is read where it is kept and never copied into the book. */
  async function totals(gymId, r) {
    const within = (q, col) => q.where(col, '>=', r.start).where(col, '<', r.end);
    const [statements, invoices, plans, desk, written] = await Promise.all([
      within(db('GymSettlement').where({ gymId, mode: 'live', status: 'paid' }).where('finalNetTzs', '>', 0), 'paidAt').sum({ n: 'finalNetTzs' }).first(),
      within(db('Invoice').where({ gymId, status: 'paid' }), 'paidAt').sum({ n: 'amount' }).first(),
      // The gym's own plans sold in the app: what it was really paid, after commission and refunds.
      within(db('GymPlanStatement').where({ gymId, status: 'paid' }), 'paidAt').sum({ n: 'finalNetTzs' }).count({ c: '*' }).first(),
      within(db('PaymentRequest as p').join('Subscription as s', 's.id', 'p.subscriptionId').where({ 's.homeGymId': gymId, 's.type': 'direct_sub', 'p.status': 'approved', 'p.provider': 'admin_manual' })
        // A pass sold in the book is counted there.
        .whereNotExists(db('GymCashEntry as own').whereRaw('own."paymentRequestId" = p.id')), 'p.decidedAt').sum({ n: 'p.amountTzs' }).count({ c: '*' }).first(),
      db('GymCashEntry').where({ gymId }).whereNull('deletedAt').where('onDate', '>=', r.from).where('onDate', '<', r.to)
        .groupBy('direction', 'category').select('direction', 'category').sum({ totalTzs: 'amountTzs' }).count({ count: '*' }),
    ]);
    const by = d => written.filter(w => w.direction === d).map(w => ({ category: w.category, totalTzs: Number(w.totalTzs), count: Number(w.count) })).sort((a, b) => b.totalTzs - a.totalTzs || a.category.localeCompare(b.category));
    const fitflexPaidTzs = Number(statements.n ?? 0) + Number(invoices.n ?? 0);
    const deskTzs = Number(desk.n ?? 0);
    const plansTzs = Number(plans.n ?? 0);
    const recorded = by('in'); const spent = by('out');
    return {
      in: { totalTzs: fitflexPaidTzs + plansTzs + deskTzs + sum(recorded), fitflexPaidTzs, plansPaid: { totalTzs: plansTzs, count: Number(plans.c) }, desk: { totalTzs: deskTzs, count: Number(desk.c) }, recorded },
      out: { totalTzs: sum(spent), recorded: spent },
    };
  }

  /** FitFlex money not in the gym's hands yet: statements cleared for payment, and invoices still unpaid. Never in a total. */
  async function waiting(gymId) {
    const s = await db('GymSettlement').where({ gymId, mode: 'live' }).whereIn('status', ['approved', 'payable']).where('finalNetTzs', '>', 0).sum({ n: 'finalNetTzs' }).first();
    const i = await db('Invoice').where({ gymId, status: 'unpaid' }).sum({ n: 'amount' }).first();
    return Number(s.n ?? 0) + Number(i.n ?? 0);
  }

  /** The gym's plans and passes bought in the app: members pay FitFlex, so this is shown and never counted as money in. It counts when
   *  FitFlex pays the gym (`plansPaid`). `gymToComeTzs`: what it has not paid yet, whatever month they were bought in. */
  async function appSales(gymId, r) {
    const row = await db('PaymentRequest as p')
      .leftJoin('Subscription as s', 's.id', 'p.subscriptionId').leftJoin('GymPassPurchase as g', 'g.id', 'p.passPurchaseId')
      .where('p.status', 'approved').whereNot('p.provider', 'admin_manual').where('p.decidedAt', '>=', r.start).where('p.decidedAt', '<', r.end)
      .where(w => w.where('g.gymId', gymId).orWhere(x => x.whereNull('p.passPurchaseId').where({ 's.homeGymId': gymId, 's.type': 'direct_sub' })))
      .sum({ n: 'p.amountTzs' }).count({ c: '*' }).first();
    const gymToComeTzs = await plansToCome(gymId);
    return { count: Number(row.c), paidByMembersTzs: Number(row.n ?? 0), ...(gymToComeTzs === null ? {} : { gymToComeTzs }) };
  }

  async function month({ owner, gymId, query = {} }) {
    if (!enabled()) return off();
    if (!mine(owner, gymId)) return fail('not_your_gym', 403);
    const gym = await db('Gym').where({ id: String(gymId) }).first();
    if (!gym) return fail('gym_not_found', 404);
    const today = eatDay(now());
    const asked = readMonth(query?.month, today);
    if (asked.error) return asked;
    const r = monthRange(asked.month);
    const inMonth = q => q.where('e.gymId', gym.id).where('e.onDate', '>=', r.from).where('e.onDate', '<', r.to);
    const [t, before, waitingTzs, sales, passes, rows, removed, first, none, earned] = await Promise.all([
      totals(gym.id, r), totals(gym.id, monthRange(r.previous)), waiting(gym.id), appSales(gym.id, r), passesOf(gym),
      inMonth(entries(db)).whereNull('e.deletedAt').orderBy('e.onDate', 'desc').orderBy('e.createdAt', 'desc').orderBy('e.id').limit(MAX_LISTED + 1).select(columns(db)),
      inMonth(entries(db)).whereNotNull('e.deletedAt').orderBy('e.deletedAt', 'desc').limit(50).select(columns(db)),
      db('GymCashEntry').where({ gymId: gym.id }).min({ at: 'createdAt' }).first(),
      db('GymCashNoneDay').where({ gymId: gym.id }).where('onDate', '>=', r.from).where('onDate', '<', r.to).select({ d: day(db, 'onDate') }),
      db('GymCashEntry').where({ gymId: gym.id, direction: 'in' }).whereNull('deletedAt').where('onDate', '>=', r.from).where('onDate', '<', r.to).distinct({ d: day(db, 'onDate') }),
    ]);
    return {
      gym: { id: gym.id, name: gym.name }, month: r.month, today, currency: 'TZS',
      ...t, leftTzs: t.in.totalTzs - t.out.totalTzs,
      previous: { month: r.previous, inTzs: before.in.totalTzs, outTzs: before.out.totalTzs },
      waitingTzs, appSales: sales,
      missingDays: missingDays({ from: r.from, to: r.to, today, startedOn: first?.at ? eatDay(first.at) : null, known: [...none, ...earned].map(x => x.d) }),
      passes, entries: rows.slice(0, MAX_LISTED).map(view), moreEntries: rows.length > MAX_LISTED, removed: removed.map(view),
    };
  }

  const one = (q, gymId, where) => entries(q).where('e.gymId', gymId).where(where).first(columns(q));
  const row = f => ({ ...f, pass: f.pass ? JSON.stringify(f.pass) : null });
  const change = (q, entryId, actor, action, before, after, at) => q('GymCashEntryChange').insert({
    id: `gcc_${randomUUID().replace(/-/g, '').slice(0, 20)}`, entryId, action, by: actor.sub, at,
    before: before && JSON.stringify(pick(before)), after: after && JSON.stringify(pick(after)),
  });

  async function add({ owner, gymId, body = {}, actor }) {
    if (!enabled()) return off();
    if (!mine(owner, gymId)) return fail('not_your_gym', 403);
    const { clientRef } = body ?? {};
    if (typeof clientRef !== 'string' || !CLIENT_REF.test(clientRef)) return fail('invalid_field', 400, { field: 'clientRef' });
    const gym = await db('Gym').where({ id: String(gymId) }).first();
    if (!gym) return fail('gym_not_found', 404);
    // A repeated tap or a retry after a lost answer is the same entry, whatever the rate card says by then.
    const same = async (q) => { const old = await one(q, gym.id, { 'e.clientRef': clientRef }); return old ? { entry: view(old), already: true } : null; };
    const first = await same(db);
    if (first) return first;
    const at = now();
    const isPass = body.category === 'pass';
    const read = readEntry(body, { direction: body.direction, today: eatDay(at), passes: isPass ? await passesOf(gym) : [] });
    if (read.error) return read;
    const { fields } = read;
    const save = async (q, more = {}) => {
      const id = `gce_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
      const [made] = await q('GymCashEntry').insert({ id, gymId: gym.id, ...row(fields), ...more, clientRef, createdBy: actor.sub, createdAt: at, updatedAt: at }).onConflict(['gymId', 'clientRef']).ignore().returning('id');
      if (!made) return same(q);
      await change(q, id, actor, 'added', null, fields, at);
      return { entry: view(await one(q, gym.id, { 'e.id': id })), already: false };
    };
    if (!isPass) return db.transaction(q => save(q));

    // A pass is sold to somebody: the sale, its payment and the membership are one thing.
    const who = readBuyer(body.member);
    if (who.error) return who;
    const refused = await passSales.refusal(gym);
    if (refused) return refused;
    const sale = { owner, gym, buyer: who.buyer, pass: fields.pass, amountTzs: fields.amountTzs, onDate: fields.onDate, from: new Date(`${fields.onDate}T00:00:00.000Z`), paymentId: passSales.paymentId(gym.id, clientRef), at };
    const person = who.buyer.id ? { memberId: who.buyer.id } : await passSales.welcome(sale);
    if (person.error) return person;
    let started = null;
    const out = await db.transaction(async (q) => {
      await q.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`gym-cash-sale:${sale.paymentId}`]);
      const old = await same(q);
      if (old) return old;
      if (person.invited) return save(q, { paymentRequestId: sale.paymentId, memberName: who.buyer.name, membership: JSON.stringify({ before: null, expiresAt: person.expiresAt }) });
      const g = await passSales.grant(q, { ...sale, memberId: person.memberId, isNew: !who.buyer.id });
      if (g.error) return g;
      started = g.sub;
      return save(q, { paymentRequestId: sale.paymentId, membership: JSON.stringify(g.membership) });
    });
    if (out.error) return out;
    if (started) await passSales.started(started);
    return { ...out, ...(started ? { membershipEndsAt: new Date(started.expiresAt).toISOString() } : {}), ...(person.invited ? { invitation: person.invited } : {}) };
  }

  /** Lock an entry that still stands, then change it. */
  const onEntry = ({ owner, gymId, id }, run) => {
    if (!enabled()) return off();
    if (!mine(owner, gymId)) return fail('not_your_gym', 403);
    return db.transaction(async (q) => {
      const held = await q('GymCashEntry').where({ id: String(id), gymId: String(gymId) }).whereNull('deletedAt').forUpdate().first('id');
      if (!held) return fail('entry_not_found', 404);
      return run(q, await one(q, String(gymId), { 'e.id': held.id }));
    });
  };

  const correct = ({ owner, gymId, id, body = {}, actor }) => onEntry({ owner, gymId, id }, async (q, old) => {
    const at = now();
    const sale = old.paymentRequestId;
    // A sale keeps its pass, its member and its day: those made a membership. Remove it and record it again to change them.
    if (!sale && body?.category === 'pass') return fail('invalid_field', 400, { field: 'category' });
    const read = readEntry(sale ? { ...body, category: 'pass', onDate: old.onDate } : body, { direction: old.direction, today: eatDay(at), sale: old.pass });
    if (read.error) return read;
    const { direction: _same, ...fields } = read.fields;
    const key = f => JSON.stringify([f.category, f.amountTzs, f.onDate, f.method, f.note ?? null]);
    if (key(fields) === key(old)) return { entry: view(old) };
    if (sale && fields.amountTzs !== old.amountTzs) await passSales.reprice(q, { gymId: old.gymId, paymentId: sale, amountTzs: fields.amountTzs });
    await q('GymCashEntry').where({ id: old.id }).update({ ...row(fields), updatedAt: at });
    await change(q, old.id, actor, 'corrected', old, fields, at);
    return { entry: view(await one(q, old.gymId, { 'e.id': old.id })) };
  });

  /** `membership`: what happened to the one a pass had made (ended | restored | kept | not_started); null for anything else. */
  async function remove({ owner, gymId, id, actor }) {
    if (!enabled()) return off();
    if (!mine(owner, gymId)) return fail('not_your_gym', 403);
    const entry = await db('GymCashEntry').where({ id: String(id), gymId: String(gymId) }).whereNull('deletedAt').first('paymentRequestId');
    if (entry?.paymentRequestId) {
      const refused = await passSales.withdraw({ owner, gymId: String(gymId), paymentId: entry.paymentRequestId });
      if (refused) return refused;
    }
    return onEntry({ owner, gymId, id }, async (q, old) => {
      const at = now();
      const membership = old.paymentRequestId ? await passSales.undo(q, { paymentId: old.paymentRequestId, membership: old.membership, at }) : null;
      await q('GymCashEntry').where({ id: old.id }).update({ deletedAt: at });
      await change(q, old.id, actor, 'removed', old, null, at);
      return { ok: true, membership };
    });
  }

  /** One entry, removed or not, with everything that was changed on it, newest first. */
  async function history({ owner, gymId, id }) {
    if (!enabled()) return off();
    if (!mine(owner, gymId)) return fail('not_your_gym', 403);
    const entry = await one(db, String(gymId), { 'e.id': String(id) });
    if (!entry) return fail('entry_not_found', 404);
    const rows = await db('GymCashEntryChange as c').leftJoin('User as u', 'u.id', 'c.by').where('c.entryId', entry.id).orderBy('c.at', 'desc').orderBy('c.id').select('c.action', 'c.at', 'c.before', 'c.after', 'u.displayName as by');
    return { entry: view(entry), changes: rows.map(c => ({ action: c.action, at: new Date(c.at).toISOString(), by: c.by ?? null, before: c.before, after: c.after })) };
  }

  /** "There was no income to write down that day", or take that back. */
  async function noneDay({ owner, gymId, date, none, actor }) {
    if (!enabled()) return off();
    if (!mine(owner, gymId)) return fail('not_your_gym', 403);
    const at = now();
    if (!isDay(date) || date < FIRST_DAY || date > eatDay(at)) return fail('invalid_field', 400, { field: 'date' });
    const key = { gymId: String(gymId), onDate: date };
    if (!none) await db('GymCashNoneDay').where(key).del();
    else await db('GymCashNoneDay').insert({ ...key, by: actor.sub, at }).onConflict(['gymId', 'onDate']).ignore();
    return { date, none };
  }

  return { month, add, correct, remove, history, noneDay };
}
