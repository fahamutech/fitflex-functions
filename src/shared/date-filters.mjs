// Date filters on list and report routes (P4c slice 0, backlog BL-40).
// A filter is a calendar day (2026-12-01) or a full date and time (2026-12-01T09:00:00Z / +03:00). Anything else is
// refused with 400 invalid_filter { field } instead of reaching the database and failing as a 503, and a range whose
// start is after its end is refused the same way. Empty values mean "no filter".
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/;
const given = v => v !== undefined && v !== null && v !== '';

/** A valid filter value → Date; empty → null; anything else → undefined. */
export function parseDateFilter(v) {
  if (!given(v)) return null;
  const s = String(v).trim();
  if (!DAY.test(s) && !DATE_TIME.test(s)) return undefined;
  const d = new Date(DAY.test(s) ? `${s}T00:00:00Z` : s);
  if (Number.isNaN(+d)) return undefined;
  // 2026-02-31 parses to March: refuse it rather than move the user's day.
  if (DAY.test(s) && d.toISOString().slice(0, 10) !== s) return undefined;
  return d;
}

/** null when the filters are fine; otherwise { error: 'invalid_filter', status: 400, field }. */
export function dateFilterError(f = {}, fields = ['from', 'to']) {
  const parsed = {};
  for (const field of fields) {
    const d = parseDateFilter(f?.[field]);
    if (d === undefined) return { error: 'invalid_filter', status: 400, field };
    parsed[field] = d;
  }
  if (parsed.from && parsed.to && parsed.from > parsed.to) return { error: 'invalid_filter', status: 400, field: 'to', reason: 'to_before_from' };
  return null;
}
