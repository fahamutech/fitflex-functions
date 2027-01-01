// What a gym owner may write in the gym's book of money in and out (docs/gym-cash-book.md). Pure: no database, no clock.
export const IN_CATEGORIES = ['pass', 'drinks', 'products', 'studio_rent', 'parking', 'other'];
export const OUT_CATEGORIES = ['electricity', 'water', 'rent', 'salaries', 'cleaning', 'maintenance', 'equipment', 'internet', 'security', 'tax_licences', 'marketing', 'other'];
export const METHODS = ['cash', 'mobile_money', 'bank', 'other'];
/** daily / weekly / monthly: the gym's standard plans. custom: one of its own passes. other: a pass that is on no list. */
export const PASS_KINDS = ['daily', 'weekly', 'monthly', 'custom', 'other'];
export const MAX_AMOUNT_TZS = 1_000_000_000;
export const MAX_QUANTITY = 1000;
export const MAX_NOTE = 200;
export const FIRST_DAY = '2020-01-01';

const EAT_MS = 3 * 3_600_000;
const DAY_MS = 86_400_000;
const invalid = (field, extra = {}) => ({ error: 'invalid_field', status: 400, field, ...extra });
const wholeIn = (v, max) => Number.isInteger(v) && v >= 1 && v <= max;
const line = v => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

/** The EAT calendar day of an instant, YYYY-MM-DD. */
export const eatDay = at => new Date(+new Date(at) + EAT_MS).toISOString().slice(0, 10);
export const isDay = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const isMonth = v => typeof v === 'string' && isDay(`${v}-01`);
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** One month: its days [from, to) and the instants those days begin in EAT. */
export function monthRange(month) {
  const [y, m] = month.split('-').map(Number);
  const next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
  const from = `${month}-01`; const to = `${next}-01`;
  return { month, from, to, start: new Date(`${from}T00:00:00+03:00`), end: new Date(`${to}T00:00:00+03:00`), previous: addDays(from, -1).slice(0, 7) };
}

/** ?month=YYYY-MM; this month when left out → { month } | error. */
export function readMonth(value, today) {
  if (value === undefined || value === null || value === '') return { month: today.slice(0, 7) };
  if (!isMonth(value) || value > today.slice(0, 7) || value < FIRST_DAY.slice(0, 7)) return invalid('month');
  return { month: value };
}

/**
 * The passes a gym can record a sale of, from its rate card. A gym that sells only its own passes (Gym.ownPassesOnly) has
 * no standard plans on sale.
 */
export function passesOnSale(gym, customPlans = [], { customOn = false } = {}) {
  const standard = gym?.ownPassesOnly === true && customOn ? [] : [['daily', gym?.ratePerDay], ['weekly', gym?.ratePerWeek], ['monthly', gym?.ratePerMonth]];
  return [
    ...standard.map(([kind, rate]) => ({ kind, planId: null, name: null, priceTzs: Math.round(Number(rate || 0)) })).filter(p => p.priceTzs > 0),
    ...(customOn ? customPlans : []).map(p => ({ kind: 'custom', planId: p.id, name: p.name, priceTzs: p.priceTzs })),
  ];
}

/**
 * The pass that was sold. Its name and price come from the gym's rate card, never from the app. `before` is the pass the
 * entry already has: correcting the number sold keeps the price of that day, and a pass since taken off sale.
 */
function readPass(raw, passes, before) {
  if (!raw || typeof raw !== 'object' || !PASS_KINDS.includes(raw.kind)) return invalid('pass');
  const quantity = raw.quantity ?? 1;
  if (!wholeIn(quantity, MAX_QUANTITY)) return invalid('pass.quantity', { max: MAX_QUANTITY });
  if (raw.kind === 'other') {
    const name = line(raw.name);
    if (name.length < 2 || name.length > 80) return invalid('pass.name');
    return { pass: { kind: 'other', planId: null, name, unitPriceTzs: null, quantity } };
  }
  const planId = raw.kind === 'custom' ? raw.planId : null;
  if (before && before.kind === raw.kind && (before.planId ?? null) === planId) return { pass: { ...before, quantity } };
  const plan = passes.find(p => p.kind === raw.kind && p.planId === planId);
  if (!plan) return { error: 'plan_not_offered', status: 409 };
  return { pass: { kind: plan.kind, planId: plan.planId, name: plan.name, unitPriceTzs: plan.priceTzs, quantity } };
}

/** The fields of an entry → { fields } | error. Every field is sent each time, also on a correction. */
export function readEntry(body, { direction, today, passes = [], before = null }) {
  const b = body && typeof body === 'object' ? body : {};
  if (direction !== 'in' && direction !== 'out') return invalid('direction');
  if (!(direction === 'in' ? IN_CATEGORIES : OUT_CATEGORIES).includes(b.category)) return invalid('category');
  if (!METHODS.includes(b.method)) return invalid('method');
  if (!isDay(b.onDate) || b.onDate < FIRST_DAY) return invalid('onDate');
  if (b.onDate > today) return invalid('onDate', { reason: 'in_the_future' });
  if (b.note !== undefined && b.note !== null && typeof b.note !== 'string') return invalid('note');
  const note = line(b.note) || null;
  if (note && note.length > MAX_NOTE) return invalid('note', { max: MAX_NOTE });
  let pass = null;
  if (b.category === 'pass') {
    const read = readPass(b.pass, passes, before?.pass ?? null);
    if (read.error) return read;
    pass = read.pass;
  }
  // The rate card's price unless the owner says what was really paid (a discount, a round sum).
  const amountTzs = b.amountTzs ?? (pass?.unitPriceTzs ? pass.unitPriceTzs * pass.quantity : undefined);
  if (!wholeIn(amountTzs, MAX_AMOUNT_TZS)) return invalid('amountTzs', { max: MAX_AMOUNT_TZS });
  return { fields: { direction, category: b.category, amountTzs, onDate: b.onDate, method: b.method, note, pass } };
}

/**
 * Days with no income written down: from the day the gym started its book (or the month's first day) to yesterday.
 * Today is not over, so it is never missing.
 */
export function missingDays({ from, to, today, startedOn, known }) {
  if (!startedOn) return [];
  const have = new Set(known); const out = [];
  for (let d = startedOn > from ? startedOn : from; d < to && d < today; d = addDays(d, 1)) if (!have.has(d)) out.push(d);
  return out;
}
