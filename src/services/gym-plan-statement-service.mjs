// The weekly statement that pays a gym for its own plans sold in the app (GYM_PLAN_STATEMENTS, off by default;
// docs/gym-plan-statements.md), on the shared statement path (partner-statement-workflow).
//
// A statement holds the difference between all that is owed for a sale by the end of its week and what live statements already
// hold for it. That one rule covers a new sale, the next month of a long pass, a refund agreed after the gym was paid, a payment
// that was undone, and the sales of a statement that was voided.
// Money leaves by hand: nothing here pays anyone. Staff record the payment they made.
import { randomUUID } from 'node:crypto';
import { operatorGymIds } from '../shared/operator-gym-selection.mjs';
import { addDays, eatDay, isDay } from '../shared/gym-cash-book.mjs';
import { commissionAt, planOf, splitSale } from '../shared/gym-plan-sales.mjs';
import { nextLine, owedBy, partsOf, statementTotals } from '../shared/gym-plan-statement.mjs';
import { createStatementWorkflow, fail, weekToPrepare, STATEMENT_STATUSES, VISIBLE_TO_PARTNER } from './partner-statement-workflow.mjs';
import { plansSold } from './gym-plan-sales-service.mjs';

const TABLE = 'GymPlanStatement';
const LINES = 'GymPlanStatementLine';
const AMOUNTS = ['soldTzs', 'refundedTzs', 'commissionTzs', 'payoutTzs'];
const MAX_LISTED = 500;
const parse = v => (typeof v === 'string' ? JSON.parse(v) : v ?? null);
const startOf = day => new Date(`${day}T00:00:00+03:00`);

/** What an owner may see of a statement: the amounts, where it stands and where it was paid. No staff, reasons or void requests. */
function ownerView(s) {
  const dest = parse(s.destinationSnapshot);
  return {
    id: s.id, periodStartDate: s.periodStartDate, periodEndDate: s.periodEndDate, saleCount: s.saleCount, soldTzs: s.soldTzs, refundedTzs: s.refundedTzs,
    commissionTzs: s.commissionTzs, finalNetTzs: s.finalNetTzs, status: s.status, onHold: Boolean(s.holdReason), paidAt: s.paidAt ?? null, paymentReference: s.paymentReference ?? null,
    paidTo: s.status === 'paid' && dest ? { method: dest.method ?? null, provider: dest.provider ?? null, accountLast4: dest.accountLast4 ?? null } : null,
  };
}
const lineView = ({ id, kind, part, parts, soldOn, plan, buyer, priceTzs, commissionPct, soldTzs, refundedTzs, commissionTzs, payoutTzs }) => ({
  id, kind, part, parts, soldOn, plan: parse(plan), buyer: buyer ?? null, priceTzs, commissionPct: Number(commissionPct), soldTzs, refundedTzs, commissionTzs, payoutTzs,
});

/**
 * @param startsOn () => 'YYYY-MM-DD' (EAT), the first day whose sales count; anything else keeps it off
 * @param onStep (statement, 'approved' | 'paid') tells the gym's owners; it never fails the step
 */
export function createGymPlanStatementService({ db, enabled = () => false, startsOn = () => null, payoutEligibility, onStep = async () => {}, now = () => new Date() }) {
  const ready = () => enabled() && isDay(startsOn());
  const off = () => fail('feature_disabled', 404);
  const workflow = createStatementWorkflow({
    db, now, table: TABLE, lineTable: LINES, lineKey: 'statementId', auditPrefix: 'gym_plan_statement',
    payoutCheck: (s, at) => payoutEligibility.forGym(s.gymId, { at }),
  });

  // ── Preparing ─────────────────────────────────────────────────────────────

  /**
   * Draft statements for a week that has ended (the last one when none is named). A draft of that week is made again; a gym whose
   * statement for it was sent on, or that has one for a later week, is left alone. A gym that owes more than it earned gets no
   * statement: nothing is written, so the debt is simply still there next week (`carried`).
   */
  async function prepare({ periodStart = null, actorId } = {}) {
    if (!actorId) return fail('actor_required', 403);
    if (!ready()) return off();
    if (periodStart !== null && !isDay(periodStart)) return fail('invalid_field', 400, { field: 'periodStart' });
    const at = now();
    const week = weekToPrepare(periodStart, at);
    if (week.error) return week;

    return db.transaction(async (q) => {
      // One at a time, so that two runs never both see a sale as unpaid.
      await q.raw(`SELECT pg_advisory_xact_lock(hashtext('gym-plan-statements'))`);
      const live = await q(TABLE).whereNot({ status: 'voided' }).where('periodStartDate', '>=', week.periodStartDate).forUpdate().select('id', 'gymId', 'status', 'periodStartDate');
      const closed = new Set(live.filter(s => s.status !== 'draft' || s.periodStartDate > week.periodStartDate).map(s => s.gymId));
      const drafts = new Map(live.filter(s => !closed.has(s.gymId)).map(s => [s.gymId, s.id]));
      if (drafts.size) await q(LINES).whereIn('statementId', [...drafts.values()]).del();

      // What live statements hold for each sale, and the terms it was first put on one with.
      const held = new Map();
      for (const l of await q(LINES).where({ voided: false }).orderBy('createdAt').select('paymentRequestId', 'gymId', 'soldOn', 'commissionPct', 'parts', 'plan', 'priceTzs', ...AMOUNTS)) {
        const sum = held.get(l.paymentRequestId) ?? { gymId: l.gymId, soldOn: l.soldOn, pct: Number(l.commissionPct), parts: l.parts, plan: parse(l.plan), priceTzs: l.priceTzs, soldTzs: 0, refundedTzs: 0, commissionTzs: 0, payoutTzs: 0 };
        for (const k of AMOUNTS) sum[k] += l[k];
        held.set(l.paymentRequestId, sum);
      }
      const [sales, rates] = await Promise.all([
        plansSold(q, { from: startOf(startsOn()), to: startOf(addDays(week.periodEndDate, 1)), alsoIds: q(LINES).where({ voided: false }).select('paymentRequestId') }),
        q('GymPlanCommission').select('gymId', 'pct', 'effectiveFrom'),
      ]);

      const byGym = new Map();
      for (const p of sales) {
        const before = held.get(p.id) ?? null;
        // A sale keeps the gym, day, rate and months it was first put on a statement with, wherever its buyer trains now.
        const gymId = before?.gymId ?? p.gymId;
        if (closed.has(gymId)) continue;
        const terms = before ?? { soldOn: eatDay(p.decidedAt), pct: commissionAt(rates.filter(r => !r.gymId || r.gymId === gymId), p.decidedAt), parts: partsOf(p.snapshot), plan: planOf(p), priceTzs: Number(p.amountTzs) };
        const { part, ...owed } = owedBy({ ...terms, refundedTzs: Number(p.refundedTzs), by: week.periodEndDate });
        const line = nextLine(owed, before, { parts: terms.parts, cancelled: p.status !== 'approved' });
        if (!line) continue;
        if (!byGym.has(gymId)) byGym.set(gymId, []);
        byGym.get(gymId).push({ paymentRequestId: p.id, memberId: p.memberId, soldOn: terms.soldOn, part, parts: terms.parts, plan: terms.plan, priceTzs: terms.priceTzs, commissionPct: terms.pct, ...line });
      }

      const out = { ...week, prepared: 0, rebuilt: 0, skipped: closed.size, removed: 0, statements: [], carried: [] };
      for (const [gymId, lines] of byGym) {
        const totals = statementTotals(lines);
        if (!(totals.finalNetTzs > 0)) { if (totals.finalNetTzs < 0) out.carried.push({ gymId, netTzs: totals.finalNetTzs }); continue; }
        const existing = drafts.get(gymId);
        const id = existing ?? `gps_${randomUUID().slice(0, 12)}`;
        const fields = { ...totals, preparedBy: actorId, updatedAt: at };
        if (existing) { await q(TABLE).where({ id }).update(fields); drafts.delete(gymId); out.rebuilt += 1; }
        else { await q(TABLE).insert({ id, gymId, periodStartDate: week.periodStartDate, periodEndDate: week.periodEndDate, status: 'draft', ...fields, createdAt: at }); out.prepared += 1; }
        // Newest first as they were read; kept oldest first.
        for (const l of lines.reverse()) await q(LINES).insert({ id: randomUUID(), statementId: id, gymId, ...l, plan: JSON.stringify(l.plan), createdAt: at });
        out.statements.push({ id, gymId, saleCount: totals.saleCount, finalNetTzs: totals.finalNetTzs });
      }
      for (const id of drafts.values()) { await q(TABLE).where({ id }).del(); out.removed += 1; }
      const names = await gymNames(q, out.carried.map(c => c.gymId));
      out.carried = out.carried.map(c => ({ gym: { id: c.gymId, name: names.get(c.gymId) ?? null }, netTzs: c.netTzs }));
      await workflow.audit(q, 'prepared', actorId, week.periodStartDate, null, { ...week, prepared: out.prepared, rebuilt: out.rebuilt, skipped: out.skipped, removed: out.removed, carried: out.carried.length });
      return out;
    });
  }

  /** Runs a step and, when it went through, tells the owners. */
  const telling = (step, action) => async (args) => {
    const r = await step(args);
    if (r.statement) { try { await onStep(r.statement, action); } catch { /* the step itself is recorded */ } }
    return r;
  };

  // ── Reading ───────────────────────────────────────────────────────────────

  const gymNames = async (q, ids) => new Map(ids.length ? (await q('Gym').whereIn('id', [...new Set(ids)]).select('id', 'name')).map(g => [g.id, g.name]) : []);
  const withGym = (s, names) => ({ ...s, gym: { id: s.gymId, name: names.get(s.gymId) ?? null } });
  const linesOf = async (id, { includeVoided = false } = {}) => (await db(`${LINES} as l`).leftJoin('User as u', 'u.id', 'l.memberId').where('l.statementId', id)
    .modify(w => { if (!includeVoided) w.where('l.voided', false); }).orderBy(['l.soldOn', 'l.paymentRequestId']).select('l.*', 'u.displayName as buyer'));

  /** Staff: statements, newest week first. */
  async function list({ status, gymId, limit = MAX_LISTED } = {}) {
    if (!ready()) return off();
    if (status && !STATEMENT_STATUSES.includes(status)) return fail('invalid_status', 400, { allowed: STATEMENT_STATUSES });
    const rows = await db(TABLE).modify(w => { if (status) w.where({ status }); if (gymId) w.where({ gymId: String(gymId) }); })
      .orderBy([{ column: 'periodStartDate', order: 'desc' }, { column: 'gymId' }]).limit(Math.min(Math.max(Number(limit) || MAX_LISTED, 1), MAX_LISTED));
    const names = await gymNames(db, rows.map(r => r.gymId));
    return { statements: rows.map(r => withGym(r, names)) };
  }

  /** Staff: one statement, its sales, and whether the gym can be paid right now. */
  async function get(id) {
    if (!ready()) return off();
    const s = await db(TABLE).where({ id: String(id) }).first();
    if (!s) return fail('statement_not_found', 404);
    const [lines, names, payout] = await Promise.all([linesOf(s.id, { includeVoided: s.status === 'voided' }), gymNames(db, [s.gymId]), payoutEligibility.forGym(s.gymId, { at: now() })]);
    return { statement: withGym(s, names), lines: lines.map(l => ({ ...lineView(l), voided: l.voided })), payout };
  }

  async function ownGym(owner, gymId) {
    if (!ready()) return off();
    if (!operatorGymIds(owner).includes(String(gymId))) return fail('not_your_gym', 403);
    return await db('Gym').where({ id: String(gymId) }).first('id', 'name') ?? fail('gym_not_found', 404);
  }

  /** Owner: this gym's statements once staff sent them for approval, and whether its payout account is ready. */
  async function listForOwner({ owner, gymId }) {
    const gym = await ownGym(owner, gymId);
    if (gym.error) return gym;
    const [rows, payout] = await Promise.all([
      db(TABLE).where({ gymId: gym.id }).whereIn('status', VISIBLE_TO_PARTNER).orderBy('periodStartDate', 'desc').limit(104),
      payoutEligibility.forGym(gym.id, { at: now(), ownerId: owner.id }),
    ]);
    return { gym, currency: 'TZS', statements: rows.map(ownerView), payoutReady: payout.ok, payoutBlockedBy: payout.ok ? null : payout.reason };
  }

  /** Owner: one of this gym's statements with its sales. */
  async function getForOwner({ owner, gymId, id }) {
    const gym = await ownGym(owner, gymId);
    if (gym.error) return gym;
    const s = await db(TABLE).where({ id: String(id), gymId: gym.id }).whereIn('status', VISIBLE_TO_PARTNER).first();
    if (!s) return fail('statement_not_found', 404);
    return { gym, currency: 'TZS', statement: ownerView(s), lines: (await linesOf(s.id)).map(lineView) };
  }

  /** For the owner's page of sales: what statements they can see hold for each payment. null while statements are off. */
  async function payoutsOf(paymentIds) {
    if (!ready()) return null;
    const held = new Map();
    if (!paymentIds.length) return held;
    const rows = await db(`${LINES} as l`).join(`${TABLE} as s`, 's.id', 'l.statementId').where('l.voided', false).whereIn('s.status', VISIBLE_TO_PARTNER).whereIn('l.paymentRequestId', paymentIds)
      .select('l.paymentRequestId', 'l.payoutTzs', 's.status');
    for (const r of rows) {
      const sum = held.get(r.paymentRequestId) ?? { paidTzs: 0, inStatementTzs: 0 };
      sum[r.status === 'paid' ? 'paidTzs' : 'inStatementTzs'] += r.payoutTzs;
      held.set(r.paymentRequestId, sum);
    }
    return held;
  }

  /**
   * For the owner's book of money in and out: the gym's share of all its app sales so far that has not been paid to it, on a statement
   * or not. A refund of a sale it was already paid for takes money off, so this is below zero when the gym owes more than it is owed.
   * null while statements are off.
   */
  async function toComeOf(gymId) {
    if (!ready()) return null;
    const [sales, rates] = await Promise.all([
      plansSold(db, { gymId, from: startOf(startsOn()), to: startOf(addDays(eatDay(now()), 1)), alsoIds: db(LINES).where({ gymId, voided: false }).select('paymentRequestId') }),
      db('GymPlanCommission').where({ gymId }).orWhereNull('gymId').select('gymId', 'pct', 'effectiveFrom'),
    ]);
    const held = new Map();
    if (sales.length) {
      for (const l of await db(`${LINES} as l`).join(`${TABLE} as s`, 's.id', 'l.statementId').where('l.voided', false).whereIn('l.paymentRequestId', sales.map(p => p.id))
        .select('l.paymentRequestId', 'l.gymId', 'l.commissionPct', 'l.payoutTzs', 's.status')) {
        const sum = held.get(l.paymentRequestId) ?? { gymId: l.gymId, pct: Number(l.commissionPct), paidTzs: 0 };
        if (l.status === 'paid') sum.paidTzs += l.payoutTzs;
        held.set(l.paymentRequestId, sum);
      }
    }
    return sales.reduce((n, p) => {
      const before = held.get(p.id);
      // A sale stays with the gym and the rate it was first put on a statement with.
      if (before && before.gymId !== gymId) return n;
      const gymTzs = p.status !== 'approved' ? 0 : splitSale({ priceTzs: Number(p.amountTzs), refundedTzs: Number(p.refundedTzs), pct: before?.pct ?? commissionAt(rates, p.decidedAt) }).gymTzs;
      return n + gymTzs - (before?.paidTzs ?? 0);
    }, 0);
  }

  const { submit, reject, hold, release, markPayable, requestVoid, cancelVoidRequest, voidStatement } = workflow;
  return {
    prepare, submit, reject, hold, release, markPayable, requestVoid, cancelVoidRequest, voidStatement,
    approve: telling(workflow.approve, 'approved'), pay: telling(workflow.pay, 'paid'), list, get, listForOwner, getForOwner, payoutsOf, toComeOf,
  };
}
