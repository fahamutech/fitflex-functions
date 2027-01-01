// Events · the limit of a category (a race, a session, a group). A ticket type has its own limit and its own counters; the category's
// limit is over the SUM of its ticket types: 20 bikes stay 20 however many kinds of ticket sell them. Counters live only on
// EventTicketType, so the sum is read under a lock on the category row.
//
// Lock order, everywhere: categories (by id) first, ticket types (by id) second. Only categories that HAVE a limit are locked, so an
// event without one pays nothing. FOR NO KEY UPDATE, because registrations of other orders reference the category row (FOR KEY SHARE).

/** Lock the limited categories of these ticket types. → Map<categoryId, capacity>. Call BEFORE locking the ticket types. */
export async function lockLimitedCategories(trx, ticketTypeIds) {
  const ids = [...new Set(ticketTypeIds)];
  if (!ids.length) return new Map();
  const rows = await trx('EventCategory')
    .whereIn('id', trx('EventTicketType').whereIn('id', ids).select('categoryId')).whereNotNull('capacity')
    .orderBy('id').forNoKeyUpdate().select('id', 'capacity');
  return new Map(rows.map(r => [r.id, Number(r.capacity)]));
}

/** Places taken in a category: sold + held of every ticket type, switched-off ones included (their places are still taken). */
export async function placesTaken(q, categoryId) {
  const r = await q('EventTicketType').where({ categoryId }).first(q.raw('coalesce(sum(sold + held), 0) as n'));
  return Number(r?.n || 0);
}

/**
 * The first category `lines` [{ ticketTypeId, categoryId, quantity }] do not fit in, or null.
 * → { categoryId, ticketTypeId (the first line in it), requested, remaining }. `limited` is what lockLimitedCategories returned.
 */
export async function categoryShortfall(q, limited, lines) {
  for (const [categoryId, capacity] of limited) {
    const own = lines.filter(l => l.categoryId === categoryId);
    if (!own.length) continue;
    const requested = own.reduce((n, l) => n + Number(l.quantity), 0);
    const remaining = Math.max(capacity - await placesTaken(q, categoryId), 0);
    if (requested > remaining) return { categoryId, ticketTypeId: own[0].ticketTypeId, requested, remaining };
  }
  return null;
}

/** SQL: the category `alias` has at least one place left. */
export const categoryHasRoomSql = alias => `("${alias}".capacity IS NULL OR "${alias}".capacity > (SELECT coalesce(sum(s.sold + s.held), 0) FROM "EventTicketType" s WHERE s."categoryId" = "${alias}".id))`;
