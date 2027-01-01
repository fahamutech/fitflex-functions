// What a gym owner may write in the gym's book of money in and out (docs/gym-cash-book.md). Pure: no database, no clock.
import { normalizeEmail, normalizePhone } from './identifiers.mjs';

export const IN_CATEGORIES = ['pass', 'drinks', 'products', 'studio_rent', 'parking', 'other'];
export const OUT_CATEGORIES = ['electricity', 'water', 'rent', 'salaries', 'cleaning', 'maintenance', 'equipment', 'internet', 'security', 'tax_licences', 'marketing', 'other'];
export const METHODS = ['cash', 'mobile_money', 'bank', 'other'];
/** daily / weekly / monthly: the gym's standard plans. custom: one of its own passes. other: a pass that is on no list. */
export const PASS_KINDS = ['daily', 'weekly', 'monthly', 'custom', 'other'];
export const MAX_AMOUNT_TZS = 1_000_000_000;
/** How long a pass that is on no list may run. */
export const MAX_DURATION = { days: 730, weeks: 104, months: 24 };
const STANDARD_UNIT = { daily: 'days', weekly: 'weeks', monthly: 'months' };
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

/** The passes a gym can record a sale of: its standard plans ({ daily, weekly, monthly } prices, 0 = not for sale), then its own. */
export function passesOnSale(rates, customPlans = []) {
  return [
    ...Object.entries(STANDARD_UNIT).map(([kind, durationUnit]) => ({ kind, planId: null, name: null, priceTzs: Math.round(Number(rates?.[kind] || 0)), durationValue: 1, durationUnit, people: 1 })).filter(p => p.priceTzs > 0),
    ...customPlans.map(p => ({ kind: 'custom', planId: p.id, name: p.name, priceTzs: p.priceTzs, durationValue: p.durationValue, durationUnit: p.durationUnit, people: p.beneficiaryLimit })),
  ];
}

/** The pass that was sold. Its name, price and length come from the gym's rate card, never from the app. */
function readPass(raw, passes) {
  if (!raw || typeof raw !== 'object' || !PASS_KINDS.includes(raw.kind)) return invalid('pass');
  if (raw.kind === 'other') {
    const name = line(raw.name);
    if (name.length < 2 || name.length > 80) return invalid('pass.name');
    if (!Object.hasOwn(MAX_DURATION, String(raw.durationUnit))) return invalid('pass.durationUnit');
    if (!wholeIn(raw.durationValue, MAX_DURATION[raw.durationUnit])) return invalid('pass.durationValue', { max: MAX_DURATION[raw.durationUnit] });
    return { pass: { kind: 'other', planId: null, name, unitPriceTzs: null, durationValue: raw.durationValue, durationUnit: raw.durationUnit } };
  }
  const planId = raw.kind === 'custom' ? raw.planId : null;
  const plan = passes.find(p => p.kind === raw.kind && p.planId === planId);
  if (!plan) return { error: 'plan_not_offered', status: 409 };
  return { pass: { kind: plan.kind, planId: plan.planId, name: plan.name, unitPriceTzs: plan.priceTzs, durationValue: plan.durationValue, durationUnit: plan.durationUnit } };
}

/**
 * Who bought the pass: { id } for a member of the gym, or { name, phone | email } for someone new to it → { buyer } | error.
 * `existing: true`: the owner has confirmed that the FitFlex account found with that contact is theirs.
 */
export function readBuyer(raw) {
  if (!raw || typeof raw !== 'object') return invalid('member');
  if (raw.id !== undefined) return typeof raw.id === 'string' && raw.id ? { buyer: { id: raw.id } } : invalid('member');
  const name = line(raw.name);
  if (name.length < 2 || name.length > 80) return invalid('member.name');
  const email = normalizeEmail(raw.email);
  const phone = raw.phone ? normalizePhone(raw.phone) : null;
  if (Boolean(raw.phone) === Boolean(email) || (raw.phone && !phone) || (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) return invalid('member.contact');
  return { buyer: { name, ...(phone ? { phone } : { email }), ...(raw.existing === true ? { existing: true } : {}) } };
}

/**
 * The fields of an entry → { fields } | error. Every field is sent each time, also on a correction. `sale`: the pass a
 * sale already has, which a correction never changes.
 */
export function readEntry(body, { direction, today, passes = [], sale = null }) {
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
    const read = sale ? { pass: sale } : readPass(b.pass, passes);
    if (read.error) return read;
    pass = read.pass;
  }
  // The rate card's price unless the owner says what was really paid (a discount, a round sum).
  const amountTzs = b.amountTzs ?? pass?.unitPriceTzs ?? undefined;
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
