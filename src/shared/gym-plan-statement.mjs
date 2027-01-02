// What a week's statement owes a gym for its own plans sold in the app (docs/gym-plan-statements.md). Pure: no database, no clock.
import { splitSale } from './gym-plan-sales.mjs';

/** A pass that runs longer than this is paid to the gym month by month; anything shorter at once. */
const AT_ONCE = { days: 92, weeks: 13, months: 3 };
const EMPTY = Object.freeze({ soldTzs: 0, refundedTzs: 0, commissionTzs: 0, payoutTzs: 0 });
const KEYS = Object.keys(EMPTY);

/** In how many equal monthly parts the gym gets a sale. Daily, weekly and monthly plans have no snapshot: one part. */
export function partsOf(snapshot) {
  const { durationUnit: unit, durationValue } = snapshot ?? {};
  const n = Number(durationValue);
  if (!Object.hasOwn(AT_ONCE, String(unit)) || !(n > AT_ONCE[unit])) return 1;
  return unit === 'months' ? Math.ceil(n) : Math.ceil((unit === 'weeks' ? n * 7 : n) / 31);
}

/** The day `n` months after a day. The 31st becomes the last day of a shorter month. */
export function monthsAfter(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

/** How many of the parts have fallen due by the end of a day: the first on the day of the sale, then one each month. */
export function partsDue(soldOn, parts, by) {
  let n = 0;
  while (n < parts && monthsAfter(soldOn, n) <= by) n += 1;
  return n;
}

/** All that is owed for one sale up to a day, before what earlier statements already hold. Every part is rounded down; the last takes the rest. */
export function owedBy({ priceTzs, refundedTzs, pct, soldOn, parts, by }) {
  const due = partsDue(soldOn, parts, by);
  const split = splitSale({ priceTzs, refundedTzs, pct });
  const cut = tzs => (due === parts ? tzs : Math.floor(tzs * due / parts));
  const out = { soldTzs: cut(split.priceTzs), refundedTzs: cut(split.refundedTzs), commissionTzs: cut(split.commissionTzs) };
  return { ...out, payoutTzs: out.soldTzs - out.refundedTzs - out.commissionTzs, part: due };
}

/**
 * The line a sale adds to the next statement: what is owed by now minus what live statements already hold. null when nothing changed.
 * @param held the sum of the sale's live lines, or null when it was never on a statement
 * @returns kind: sale (its first line) | part (a later month of a long pass) | refund |
 *          cancelled (the payment itself was undone) | correction (money given back that an earlier line took off)
 */
export function nextLine(owed, held, { parts = 1, cancelled = false } = {}) {
  const now = cancelled ? EMPTY : owed;
  const line = Object.fromEntries(KEYS.map(k => [k, now[k] - (held?.[k] ?? 0)]));
  if (line.payoutTzs === 0) return null;
  const kind = cancelled ? 'cancelled' : !held ? 'sale' : line.payoutTzs < 0 ? 'refund' : parts > 1 ? 'part' : 'correction';
  return { kind, ...line };
}

/** A statement's totals. soldTzs - refundedTzs - commissionTzs = finalNetTzs. */
export function statementTotals(lines) {
  const sum = k => lines.reduce((n, l) => n + l[k], 0);
  return { saleCount: lines.filter(l => l.kind === 'sale').length, soldTzs: sum('soldTzs'), refundedTzs: sum('refundedTzs'), commissionTzs: sum('commissionTzs'), finalNetTzs: sum('payoutTzs') };
}

/** Where the gym's money for one sale is. */
export function payoutState({ gymTzs, paidTzs, inStatementTzs }) {
  if (paidTzs > 0) return paidTzs >= gymTzs ? 'paid' : 'part_paid';
  return inStatementTzs > 0 ? 'in_statement' : 'waiting';
}
