// Gym directory · team performance report (owner approval 2026-12-15, Scope A1; definitions in
// docs/gym-directory/30-reporting-and-completeness.md). Pure: the service passes the rows, this counts them.
//
// Dates are Tanzania days (Africa/Dar_es_Salaam, UTC+3, no daylight saving): `from` and `to` are inclusive "YYYY-MM-DD".
// Two kinds of figure:
//   in the range  what people DID between `from` and `to`: added, checked, published, owner answers recorded, and the
//                 figures about the records added then (duplicates, pins, days to publish, completeness);
//   now           where things STAND today, whatever the range: drafts still open, owners not yet answered, checks overdue.
// Each person is credited for their own part: the one who added a record (creator), who checked it (verifier), who recorded
// an owner's answer (consent recorder) and who published it (publisher). A supervisor publishing a representative's record
// counts as "published" for the supervisor and as "of theirs, published" for the representative.
// Partner gyms are not directory work and are left out. Merged and archived records still count for the work done on them
// (added, checked, answers); they are left out of the "now" figures and of average completeness.
export const EAT_OFFSET_MS = 3 * 60 * 60 * 1000;
export const MAX_RANGE_DAYS = 366;
const DAY = 24 * 60 * 60 * 1000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The Tanzania calendar day of a moment, "YYYY-MM-DD". */
export const eatDay = at => new Date(new Date(at).getTime() + EAT_OFFSET_MS).toISOString().slice(0, 10);
/** The moment a Tanzania day starts. */
export const eatStart = day => new Date(Date.parse(`${day}T00:00:00.000Z`) - EAT_OFFSET_MS);

/**
 * `from`/`to` as asked (defaults: the 30 days ending today) → { from, to, start, end (exclusive), days } or { error, field }.
 */
export function readRange({ from, to } = {}, now = new Date()) {
  const today = eatDay(now);
  const end = to === undefined || to === '' ? today : String(to);
  if (!DAY_RE.test(end) || Number.isNaN(Date.parse(`${end}T00:00:00Z`)) || eatDay(eatStart(end)) !== end) return { error: 'invalid_filter', field: 'to' };
  const startDay = from === undefined || from === '' ? eatDay(eatStart(end).getTime() - 29 * DAY) : String(from);
  if (!DAY_RE.test(startDay) || Number.isNaN(Date.parse(`${startDay}T00:00:00Z`)) || eatDay(eatStart(startDay)) !== startDay) return { error: 'invalid_filter', field: 'from' };
  const days = Math.round((eatStart(end) - eatStart(startDay)) / DAY) + 1;
  if (days < 1) return { error: 'invalid_filter', field: 'from', reason: 'after_to' };
  if (days > MAX_RANGE_DAYS) return { error: 'invalid_filter', field: 'from', reason: 'range_too_long', maxDays: MAX_RANGE_DAYS };
  return { from: startDay, to: end, start: eatStart(startDay), end: new Date(eatStart(end).getTime() + DAY), days };
}

const round1 = n => Math.round(n * 10) / 10;
const mean = list => (list.length ? round1(list.reduce((a, b) => a + b, 0) / list.length) : null);

/**
 * @param {object} input
 * @param {{ start: Date, end: Date }} input.range
 * @param {Array<{ id, createdBy, createdAt, listingVisibility, mergedIntoGymId, archivedAt, hasPin: boolean, verification: string, consent: string|null, completeness: number }>} input.gyms
 *        directory listings only (partner gyms left out), with today's verification status, combined owner answer and completeness.
 * @param {Array<{ actor, action, target, at }>} input.events  AuditLog rows for gym_directory_* actions (all time).
 * @param {Array<{ gymId, decision, recordedBy, recordedAt }>} input.answers  every owner answer ever recorded.
 * → { people: [row], totals: row }. A row: see EMPTY below.
 */
export function teamReport({ range, gyms, events, answers }) {
  const inRange = at => { const t = new Date(at).getTime(); return t >= range.start.getTime() && t < range.end.getTime(); };
  const live = g => !g.mergedIntoGymId && !g.archivedAt;
  const byId = new Map(gyms.map(g => [g.id, g]));
  const firstPublished = new Map();
  for (const e of events) if (e.action === 'gym_directory_published') { const t = new Date(e.at).getTime(); if (!firstPublished.has(e.target) || t < firstPublished.get(e.target)) firstPublished.set(e.target, t); }

  const tally = () => ({
    added: 0, duplicatesCreated: 0, archivedOfAdded: 0, addedWithGps: 0,
    checks: 0, gymsChecked: new Set(),
    published: new Set(), publishEvents: 0, ofTheirsPublished: new Set(),
    consentGranted: 0, consentDeclined: 0, consentWithdrawn: 0,
    draftsOpen: 0, consentPending: 0, overdue: 0,
    daysToPublish: [], completeness: [], lastActivityAt: 0,
  });
  const people = new Map(); const totals = tally();
  const of = id => { const k = id || 'unknown'; if (!people.has(k)) people.set(k, tally()); return people.get(k); };
  const both = (id, fn) => { fn(of(id)); fn(totals); };

  // The creator: records added in the range, and what became of them.
  for (const g of gyms) {
    if (g.createdAt && inRange(g.createdAt)) {
      both(g.createdBy, (t) => {
        t.added += 1;
        if (g.mergedIntoGymId) t.duplicatesCreated += 1;
        if (g.archivedAt && !g.mergedIntoGymId) t.archivedOfAdded += 1;
        if (g.hasPin) t.addedWithGps += 1;
        if (live(g)) t.completeness.push(g.completeness);
        if (firstPublished.has(g.id)) t.daysToPublish.push((firstPublished.get(g.id) - new Date(g.createdAt).getTime()) / DAY);
      });
    }
    // Now: the creator's records as they stand today.
    if (live(g)) {
      both(g.createdBy, (t) => {
        if (g.listingVisibility === 'draft') t.draftsOpen += 1;
        if (!g.consent) t.consentPending += 1;
        if (g.verification === 'overdue') t.overdue += 1;
      });
    }
  }
  // The verifier and the publisher, from the audit log.
  for (const e of events) {
    if (e.at && new Date(e.at).getTime() > of(e.actor).lastActivityAt) of(e.actor).lastActivityAt = new Date(e.at).getTime();
    if (e.at && new Date(e.at).getTime() > totals.lastActivityAt) totals.lastActivityAt = new Date(e.at).getTime();
    if (!byId.has(e.target) || !inRange(e.at)) continue;
    if (e.action === 'gym_directory_checked') both(e.actor, (t) => { t.checks += 1; t.gymsChecked.add(e.target); });
    if (e.action === 'gym_directory_published') {
      both(e.actor, (t) => { t.publishEvents += 1; t.published.add(e.target); });
      both(byId.get(e.target).createdBy, t => t.ofTheirsPublished.add(e.target));
    }
  }
  // The consent recorder.
  for (const a of answers) {
    if (!byId.has(a.gymId) || !inRange(a.recordedAt)) continue;
    const key = { granted: 'consentGranted', declined: 'consentDeclined', withdrawn: 'consentWithdrawn' }[a.decision];
    if (key) both(a.recordedBy, (t) => { t[key] += 1; });
  }

  const finish = t => ({
    added: t.added, duplicatesCreated: t.duplicatesCreated, archivedOfAdded: t.archivedOfAdded, addedWithGps: t.addedWithGps,
    checks: t.checks, gymsChecked: t.gymsChecked.size,
    published: t.published.size, publishEvents: t.publishEvents, ofTheirsPublished: t.ofTheirsPublished.size,
    consentGranted: t.consentGranted, consentDeclined: t.consentDeclined, consentWithdrawn: t.consentWithdrawn,
    draftsOpen: t.draftsOpen, consentPending: t.consentPending, overdue: t.overdue,
    avgDaysToPublish: mean(t.daysToPublish), avgCompleteness: mean(t.completeness),
    lastActivityAt: t.lastActivityAt ? new Date(t.lastActivityAt).toISOString() : null,
  });
  const rows = [...people.entries()].map(([personId, t]) => ({ personId: personId === 'unknown' ? null : personId, ...finish(t) }))
    .filter(r => r.added || r.checks || r.published || r.ofTheirsPublished || r.consentGranted || r.consentDeclined || r.consentWithdrawn || r.draftsOpen || r.consentPending || r.overdue);
  return { people: rows, totals: finish(totals) };
}
