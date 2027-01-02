// A gym owner's own book of money in and out (docs/gym-cash-book.md). Owners only: staff cannot read or write it.
// Dormant: every route answers 404 feature_disabled until GYM_CASH_BOOK is on. Never logged: an amount, a note, a category.
import '../src/bootstrap/init.mjs';
import { requireAuth } from '../src/auth/jwt.mjs';
import { effectiveOperator, requireGymOwner } from '../src/auth/org-authz.mjs';
import { gymCashBookService as svc, resolveRequestUser } from '../src/bootstrap/services.mjs';
import { gymCashBookOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();
const on = (_req, res, next) => (gymCashBookOn() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const owner = (method, path, description, run) => ({
  created, method, path, description: `Gym owner (GYM_CASH_BOOK): ${description} 403 not_your_gym.`,
  onGuard: routeGuard(method, [on, requireAuth('gym_operator'), requireGymOwner(`${method.toUpperCase()} ${path}`)]),
  onRequest: async (req, res) => {
    try {
      const me = effectiveOperator(req, await resolveRequestUser(req));
      if (!me) return res.status(404).json({ error: 'user_not_found' });
      const { error, status, ...rest } = await run({ owner: me, gymId: req.params?.gymId, id: req.params?.id, date: req.params?.date, query: req.query || {}, body: req.body || {}, actor: req.user });
      return error ? res.status(status || 400).json({ error, ...rest }) : res.status(200).json(rest);
    } catch (err) {
      console.error(`[gym-cash-book] ${method} ${path} failed:`, err?.code ?? err?.name);
      return res.status(500).json({ error: 'gym_cash_book_failed' });
    }
  },
});

const BASE = '/owner/gyms/:gymId/cash-book';
const ENTRY = 'category, amountTzs (whole TZS), onDate (YYYY-MM-DD, EAT, not in the future), method (cash | mobile_money | bank | other), note? (200)';
const SALE = 'For category pass also: pass { kind: daily | weekly | monthly | custom | other, planId (custom), name + durationValue + durationUnit days | weeks | months (other) } and member: { id } of the gym\'s member, or { name, phone | email, existing? } of someone new to the gym. The pass takes its name, price and length from the gym\'s rate card; amountTzs may be left out or say what was really paid. The member\'s membership starts or runs longer and the payment is recorded; someone new gets an account, or an invitation (V2_INVITES) whose link is returned once.';
export const ownerCashBook = owner('get', BASE, 'one month of money in and out. Query: month (YYYY-MM, this month when left out). { gym, month, today, in { totalTzs, fitflexPaidTzs, plansPaid { totalTzs, count }, desk { totalTzs, count }, recorded [{ category, totalTzs, count }] }, out { totalTzs, recorded }, leftTzs, previous { month, inTzs, outTzs }, waitingTzs, appSales { count, paidByMembersTzs, gymToComeTzs? }, missingDays [date], passes [{ kind, planId, name, priceTzs, durationValue, durationUnit, people }], entries, moreEntries, removed }. plansPaid: the weekly statements of the gym\'s own plans paid that month, after commission and refunds. gymToComeTzs (GYM_PLAN_STATEMENTS): the gym\'s share of its app sales not paid yet, below zero when it owes. waitingTzs and appSales are in no total. 400 invalid_field { field: month }.', a => svc.month(a));
export const ownerCashBookAdd = owner('post', `${BASE}/entries`, `write down money in or out. Body: clientRef (8 to 100 characters; the same one again returns the first entry), direction (in | out), ${ENTRY}. ${SALE} { entry, already, membershipEndsAt?, invitation? { id, token } }. 400 invalid_field { field }; 403 not_your_member; 409 plan_not_offered | already_a_member | already_invited | on_fitflex { maskedName } (they have a FitFlex account: send it again with member.existing true once the owner says it is them) | member_suspended | gym_not_available.`, a => svc.add(a));
export const ownerCashBookEntry = owner('get', `${BASE}/entries/:id`, 'one entry and everything changed on it, newest first: { entry, changes [{ action, at, by, before, after }] }. 404 entry_not_found.', a => svc.history(a));
export const ownerCashBookCorrect = owner('put', `${BASE}/entries/:id`, `correct an entry. Body: ${ENTRY} { entry }. A sold pass keeps its pass, member and day: only amountTzs, method and note change. 400 invalid_field { field }; 404 entry_not_found.`, a => svc.correct(a));
export const ownerCashBookRemove = owner('delete', `${BASE}/entries/:id`, 'take an entry out of the totals; it stays in `removed`. A sold pass also takes back what it did. { ok, membership: ended | restored | kept | not_started | null }. 404 entry_not_found; 409 sale_in_progress.', a => svc.remove(a));
export const ownerCashBookNoneDay = owner('put', `${BASE}/none-days/:date`, 'there was no income to write down on this day. { date, none }. 400 invalid_field { field: date }.', a => svc.noneDay({ ...a, none: true }));
export const ownerCashBookNoneDayUndo = owner('delete', `${BASE}/none-days/:date`, 'take that back. { date, none }. 400 invalid_field { field: date }.', a => svc.noneDay({ ...a, none: false }));
