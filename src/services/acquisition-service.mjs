// Acquisition gateway — the permanent install link (www.fitflex.africa/join): the centrally managed store addresses,
// the cookie-less events the /join page sends, what a signed-in person says about how they heard of FitFlex, the
// funnel report and the TestFlight expiry check. Dormant: every route is behind ACQUISITION_GATEWAY
// (functions/acquisition.mjs). Rules: src/shared/acquisition.mjs; docs: ACQUISITION_GATEWAY.md.
//
// Privacy: an event row holds campaign keys and a random per-page-load id. No address, no user agent, no hash of
// either, no account. Web numbers and account numbers meet only on a campaign/partner KEY, never on a person.
import { randomUUID, createHash } from 'node:crypto';
import { cleanReason } from '../shared/admin-reason.mjs';
import { whereMemberPayment } from '../shared/payment-product.mjs';
import {
  CONFIG_ID, DEFAULT_ANDROID_URL, CONFIG_AUDIT_TARGET, CONFIG_AUDIT_ACTION, CONFIG_EDITABLE, DISABLED_DISTRIBUTION, STORE_CLICK_EVENTS,
  EXPIRY_EXCEPTION_TYPE, PLATFORMS, EVENT_GLOBAL_PER_MINUTE, EVENT_RETENTION_DAYS, ATTRIBUTION_TRUST, SMALL_GROUP_MIN,
  validateConfigPatch, availabilityProblem, publicDistribution, expiryState, expiryAlert,
  validateAcquisitionEvent, validateUserSource, reportRange, eatDay,
} from '../shared/acquisition.mjs';

const CONFIG = 'AppDistributionConfig';
const EVENT = 'AcquisitionEvent';
const USER_SOURCE = 'UserAcquisition';
const EAT = 'Africa/Dar_es_Salaam';
const LIVE = ['open', 'investigating', 'retrying', 'permanently_failed'];
const HISTORY_LIMIT = 20;
const CAMPAIGN_LIMIT = 100;
const PARTNER_LIMIT = 200;
const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const iso = v => (v == null ? null : new Date(v).toISOString());
const json = v => (typeof v === 'string' ? JSON.parse(v) : v ?? null);
const sqlList = values => values.map(v => `'${v}'`).join(', ');   // constants from src/shared only, never input

/** The config row as the admin sees it. */
function adminRow(r) {
  return {
    androidUrl: r.androidUrl ?? null, androidAvailable: Boolean(r.androidAvailable),
    iosTestflightUrl: r.iosTestflightUrl ?? null, iosAppStoreUrl: r.iosAppStoreUrl ?? null,
    iosChannel: r.iosChannel, iosAvailable: Boolean(r.iosAvailable),
    maintenanceEn: r.maintenanceEn ?? null, maintenanceSw: r.maintenanceSw ?? null,
    iosInstructionsEn: r.iosInstructionsEn ?? null, iosInstructionsSw: r.iosInstructionsSw ?? null,
    lastVerifiedAt: iso(r.lastVerifiedAt),
    testflightBuildLabel: r.testflightBuildLabel ?? null, testflightBuildExpiresAt: iso(r.testflightBuildExpiresAt),
    version: Number(r.version), updatedAt: iso(r.updatedAt), updatedBy: r.updatedBy ?? null,
  };
}

export const distributionEtag = body => `"ad_${createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 20)}"`;

/**
 * @param {{ db: import('knex').Knex, now?: () => Date, env?: object, enabled?: () => boolean, cacheMs?: number }} deps
 *   `enabled` is the ACQUISITION_GATEWAY switch; `cacheMs` is how long this server keeps the public answer (default 30 s).
 */
export function createAcquisitionService({ db, now = () => new Date(), env = process.env, enabled = () => true, cacheMs = 30_000, eventsPerMinute = EVENT_GLOBAL_PER_MINUTE }) {
  let cached = null;   // { until, body, etag }
  let minute = { startedAt: 0, count: 0 };   // events this server has taken in the current minute (in memory)

  /** The single row; created as the migration seeds it (Android on Google Play, iPhone not available) if it is missing. */
  async function configRow(q = db, { forUpdate = false } = {}) {
    const read = () => { const s = q(CONFIG).where({ id: CONFIG_ID }); return (forUpdate ? s.forUpdate() : s).first(); };
    let row = await read();
    if (!row) {
      await q.raw(`INSERT INTO "${CONFIG}" ("id", "androidUrl", "androidAvailable") VALUES (?, ?, true) ON CONFLICT ("id") DO NOTHING`, [CONFIG_ID, DEFAULT_ANDROID_URL]);
      row = await read();
    }
    return row;
  }

  // ── Public config ───────────────────────────────────────────────────────────────────────────────────────────────

  /** What GET /public/app-distribution answers: { body, etag }. Flag off → { enabled: false }. */
  async function publicConfig() {
    if (!enabled()) return { body: DISABLED_DISTRIBUTION, etag: distributionEtag(DISABLED_DISTRIBUTION) };
    const at = now().getTime();
    if (cached && cached.until > at) return { body: cached.body, etag: cached.etag };
    const body = publicDistribution(await configRow(), env);
    const out = { body, etag: distributionEtag(body) };
    if (cacheMs > 0) cached = { until: at + cacheMs, ...out };
    return out;
  }

  // ── Admin config ────────────────────────────────────────────────────────────────────────────────────────────────

  async function history(q = db) {
    const rows = await q('AuditLog').where({ target: CONFIG_AUDIT_TARGET, action: CONFIG_AUDIT_ACTION })
      // Newest first; two saves in the same millisecond are told apart by the version they produced.
      .orderByRaw(`"at" desc, ("after"->>'version')::int desc nulls last`).limit(HISTORY_LIMIT);
    return rows.map(r => ({ at: iso(r.at), actor: r.actor ?? null, reason: r.reason ?? null, before: json(r.before), after: json(r.after) }));
  }

  const adminView = async (row, q = db) => ({
    ...adminRow(row), expiry: expiryState(row.testflightBuildExpiresAt, now()), history: await history(q),
  });

  async function adminGet() {
    return adminView(await configRow());
  }

  /**
   * Change the config. Body: any of CONFIG_EDITABLE + reason (always required) + expectedVersion (the version the
   * admin was looking at). The change and its AuditLog row commit together or not at all.
   */
  async function adminUpdate({ body, actorId }) {
    const reason = cleanReason(body?.reason);
    if (!reason) return fail('reason_required', 400);
    const expected = body?.expectedVersion;
    if (!Number.isInteger(expected)) return fail('expected_version_required', 400, { field: 'expectedVersion' });
    const checked = validateConfigPatch(body, env);
    if (checked.error) return checked;
    if (!Object.keys(checked.patch).length) return fail('nothing_to_change', 400);

    const out = await db.transaction(async (trx) => {
      const current = await configRow(trx, { forUpdate: true });
      if (Number(current.version) !== expected) return fail('version_conflict', 409, { currentVersion: Number(current.version) });
      const before = adminRow(current);
      const next = { ...before, ...checked.patch };
      const problem = availabilityProblem(next);
      if (problem) return problem;
      const changed = CONFIG_EDITABLE.filter(k => (before[k] ?? null) !== (next[k] ?? null));
      const at = now();
      const patch = { ...checked.patch, version: expected + 1, updatedAt: at, updatedBy: actorId ?? null };
      const [saved] = await trx(CONFIG).where({ id: CONFIG_ID, version: expected }).update(patch).returning('*');
      if (!saved) return fail('version_conflict', 409, { currentVersion: Number(current.version) });
      const pick = from => Object.fromEntries(changed.map(k => [k, from[k] ?? null]));
      await trx('AuditLog').insert({
        id: randomUUID(), at, actor: actorId ?? null, action: CONFIG_AUDIT_ACTION, target: CONFIG_AUDIT_TARGET, reason,
        before: JSON.stringify({ ...pick(before), version: before.version }),
        after: JSON.stringify({ ...pick(next), version: expected + 1 }),
      });
      return adminView(saved, trx);
    });
    if (!out.error) cached = null;
    return out;
  }

  // ── Events ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * One event from the /join page. Anything that does not pass, and a repeat of (visitId, event), is ignored quietly.
   * So is everything past `eventsPerMinute` valid events in one minute on this server, whoever sends them.
   */
  async function recordEvent({ body }) {
    const row = validateAcquisitionEvent(body);
    if (!row) return { stored: false };
    const at = now();
    if (at.getTime() - minute.startedAt >= 60_000 || at.getTime() < minute.startedAt) minute = { startedAt: at.getTime(), count: 0 };
    if (minute.count >= eventsPerMinute) return { stored: false, reason: 'server_busy' };
    minute.count += 1;
    const inserted = await db(EVENT).insert({ ...row, at, day: eatDay(at) }).onConflict(['visitId', 'event']).ignore().returning('id');
    return { stored: inserted.length > 0 };
  }

  /**
   * Job acquisition-event-purge: event rows older than EVENT_RETENTION_DAYS (by their EAT day) are deleted.
   * Nothing else is touched; UserAcquisition rows live and die with their account.
   */
  async function purgeOldEvents() {
    if (!enabled()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const before = eatDay(new Date(now().getTime() - EVENT_RETENTION_DAYS * 86_400_000));
    const deleted = await db(EVENT).where('day', '<', before).del();
    return { processed: deleted, succeeded: deleted, failed: 0, deleted, before, retentionDays: EVENT_RETENTION_DAYS };
  }

  // ── A person's own answer ───────────────────────────────────────────────────────────────────────────────────────
  //
  // CLIENT-ASSERTED (src/shared/acquisition.mjs validateUserSource): method, campaign, partner and ref are what the
  // client sent. Marketing counts only. Never a basis for partner credit, a referral reward or a payout.

  /** First write wins. → { saved: true } | { saved: false, reason: 'already_set' } | { error, status }. */
  async function saveUserSource({ userId, body }) {
    if (!userId) return fail('unauthenticated', 401);
    const checked = validateUserSource(body);
    if (checked.error) return checked;
    try {
      const inserted = await db(USER_SOURCE).insert({ userId, ...checked.value, createdAt: now() }).onConflict('userId').ignore().returning('userId');
      return inserted.length ? { saved: true } : { saved: false, reason: 'already_set' };
    } catch (err) {
      // The session outlived its account (foreign key): there is nobody to attach this to.
      if (err?.code === '23503') return fail('account_not_found', 404);
      throw err;
    }
  }

  async function userSourceSet({ userId }) {
    return { set: Boolean(userId && await db(USER_SOURCE).where({ userId }).first('userId')) };
  }

  // ── Report ──────────────────────────────────────────────────────────────────────────────────────────────────────
  //
  // Everything is aggregated in SQL. Definitions:
  //   visits         distinct visitId with a page_view in the range (AcquisitionEvent.day, an EAT date)
  //   storeClicks    distinct visitId with android_click, ios_testflight_click or ios_app_store_click
  //   registrations  "User" rows with userType 'member' whose createdAt falls in the range (EAT days)
  //   attributed     such a member with a UserAcquisition row that came from a link (method 'link') or names a
  //                  campaign, partner or ref
  //   selfReported   such a member with a UserAcquisition row that is not attributed (they only told us)
  //   checkedIn      has at least one "Checkin" row (memberId) whose status is not 'voided'
  //   paid           has at least one member-product "PaymentRequest" row (memberId) with status 'approved'
  //
  // Web counts (visits, clicks) and account counts (registered, checkedIn, paid) are put side by side ONLY by the
  // campaign key (source, medium, campaign) or the partner key (ref, else partner name) they carry. A visit is never joined to a person: AcquisitionEvent has no account, no
  // address and no device, so the report cannot say which visitor became which member, by design.

  const STORE_CLICKS = sqlList(STORE_CLICK_EVENTS);
  const ATTRIBUTED = `(a."method" = 'link' or a."campaign" is not null or a."partner" is not null or a."ref" is not null)`;
  const CHECKED_IN = `exists (select 1 from "Checkin" c where c."memberId" = u."id" and c."status" <> 'voided')`;
  // Member products only (pass, gym plan, trainer session, shop or event order): a partner's payment for a partner
  // invoice is not a member paying. The shared helper decides which rows those are (src/shared/payment-product.mjs).
  const PAID = `exists (${whereMemberPayment(db('PaymentRequest as p').select(db.raw('1')).whereRaw('p."memberId" = u."id"').where('p.status', 'approved')).toQuery()})`;
  /** Members who joined in the range, with their own answer (if any). Bindings: start, end. */
  const NEW_MEMBERS = `"User" u where u."userType" = 'member' and u."createdAt" >= ? and u."createdAt" < ?`;
  const n = v => Number(v ?? 0);
  const blank = v => (v === '' || v == null ? null : v);

  async function overview({ query = {} } = {}) {
    const range = reportRange({ from: query.from, to: query.to }, now());
    if (range.error) return range;
    const { from, to, start, end } = range;

    const web = (await db.raw(`
      select
        count(distinct "visitId") filter (where "event" = 'page_view') as "visits",
        ${PLATFORMS.map(p => `count(distinct "visitId") filter (where "event" = 'page_view' and "platform" = '${p}') as "${p}"`).join(',\n        ')},
        count(distinct "visitId") filter (where "event" = 'android_click') as "androidClicks",
        count(distinct "visitId") filter (where "event" = 'ios_testflight_click') as "iosTestflightClicks",
        count(distinct "visitId") filter (where "event" = 'ios_app_store_click') as "iosAppStoreClicks",
        count(distinct "visitId") filter (where "event" = 'partner_click') as "partnerClicks",
        count(distinct "visitId") filter (where "event" = 'lead_submitted') as "leads"
      from "${EVENT}" where "day" >= ?::date and "day" <= ?::date`, [from, to])).rows[0];

    const reg = (await db.raw(`
      select
        count(*) as "total",
        count(*) filter (where a."userId" is not null and ${ATTRIBUTED}) as "attributed",
        count(*) filter (where a."userId" is not null and not ${ATTRIBUTED}) as "selfReported",
        count(*) filter (where a."userId" is not null and ${ATTRIBUTED} and ${CHECKED_IN}) as "checkedIn",
        count(*) filter (where a."userId" is not null and ${ATTRIBUTED} and ${PAID}) as "paid"
      from "User" u left join "${USER_SOURCE}" a on a."userId" = u."id"
      where u."userType" = 'member' and u."createdAt" >= ? and u."createdAt" < ?`, [start, end])).rows[0];

    const trend = (await db.raw(`
      with days as (select generate_series(?::date, ?::date, interval '1 day')::date as "day"),
      web as (
        select "day",
          count(distinct "visitId") filter (where "event" = 'page_view') as "visits",
          count(distinct "visitId") filter (where "event" in (${STORE_CLICKS})) as "storeClicks"
        from "${EVENT}" where "day" >= ?::date and "day" <= ?::date group by "day"),
      reg as (
        select (u."createdAt" at time zone '${EAT}')::date as "day", count(*) as "registrations"
        from ${NEW_MEMBERS} group by 1)
      select to_char(d."day", 'YYYY-MM-DD') as "day", coalesce(w."visits", 0) as "visits",
        coalesce(w."storeClicks", 0) as "storeClicks", coalesce(r."registrations", 0) as "registrations"
      from days d left join web w on w."day" = d."day" left join reg r on r."day" = d."day"
      order by d."day"`, [from, to, from, to, start, end])).rows;

    // A small group does not say how many of its members checked in or paid (SMALL_GROUP_MIN): null, not a number.
    const counts = (r) => {
      const big = n(r.registered) >= SMALL_GROUP_MIN;
      return {
        visits: n(r.visits), storeClicks: n(r.storeClicks), registered: n(r.registered),
        checkedIn: big ? n(r.checkedIn) : null, paid: big ? n(r.paid) : null,
      };
    };

    // Campaign rows. Keys are compared as '' for "not set" so the two sides can be matched with plain equality.
    const campaignRows = async (keys, { limit }) => {
      const k = keys.map(c => `coalesce("${c}", '')`);
      const ak = keys.map(c => `coalesce(a."${c}", '')`);
      const on = keys.map((_, i) => `w.k${i} = r.k${i}`).join(' and ');
      const { rows } = await db.raw(`
        with web as (
          select ${k.map((e, i) => `${e} as k${i}`).join(', ')},
            count(distinct "visitId") filter (where "event" = 'page_view') as "visits",
            count(distinct "visitId") filter (where "event" in (${STORE_CLICKS})) as "storeClicks"
          from "${EVENT}" where "day" >= ?::date and "day" <= ?::date
          group by ${k.map((_, i) => i + 1).join(', ')}),
        reg as (
          select ${ak.map((e, i) => `${e} as k${i}`).join(', ')},
            count(*) as "registered",
            count(*) filter (where ${CHECKED_IN}) as "checkedIn",
            count(*) filter (where ${PAID}) as "paid"
          from "${USER_SOURCE}" a join "User" u on u."id" = a."userId"
          where u."userType" = 'member' and u."createdAt" >= ? and u."createdAt" < ?
          group by ${ak.map((_, i) => i + 1).join(', ')})
        select ${keys.map((c, i) => `coalesce(w.k${i}, r.k${i}) as "${c}"`).join(', ')},
          coalesce(w."visits", 0) as "visits", coalesce(w."storeClicks", 0) as "storeClicks",
          coalesce(r."registered", 0) as "registered", coalesce(r."checkedIn", 0) as "checkedIn", coalesce(r."paid", 0) as "paid"
        from web w full outer join reg r on ${on}
        order by "visits" desc, "registered" desc, ${keys.map((_, i) => i + 1).join(', ')}
        limit ${Number(limit)}`, [from, to, start, end]);
      return rows.map(r => ({ ...Object.fromEntries(keys.map(c => [c, blank(r[c])])), ...counts(r) }));
    };

    // Partner rows. ONE key per row, the same rule on both sides: the code (`ref`) when the event or the answer
    // carries one, else the partner name. The /join page sends both the name and the code of a link
    // (?partner=…&ref=…) while the app sends only the code the member typed, so a row keyed on the pair would never
    // hold both the visits and the registrations of one link. The page also shows the visitor "ref, or the partner
    // name when the link has no ref" as the code to type, so the same rule is what a member's typed code matches.
    //   ref      the key, when at least one event or answer behind the row carried it as a code; else null
    //   partner  a LABEL: the partner name, when every event and answer behind the row that names a partner names
    //            the same one; null when none does, or when they disagree (nothing here decides which is right)
    // No table maps names to codes and none is guessed: a visit with only ?partner=acme and an answer with only
    // ref "ac1" stay two rows.
    const partnerRows = async ({ limit }) => {
      const { rows } = await db.raw(`
        with web as (
          select coalesce("ref", "partner") as k, min("partner") as "nameMin", max("partner") as "nameMax", bool_or("ref" is not null) as "coded",
            count(distinct "visitId") filter (where "event" = 'page_view') as "visits",
            count(distinct "visitId") filter (where "event" in (${STORE_CLICKS})) as "storeClicks"
          from "${EVENT}" where "day" >= ?::date and "day" <= ?::date and ("partner" is not null or "ref" is not null)
          group by 1),
        reg as (
          select coalesce(a."ref", a."partner") as k, min(a."partner") as "nameMin", max(a."partner") as "nameMax", bool_or(a."ref" is not null) as "coded",
            count(*) as "registered",
            count(*) filter (where ${CHECKED_IN}) as "checkedIn",
            count(*) filter (where ${PAID}) as "paid"
          from "${USER_SOURCE}" a join "User" u on u."id" = a."userId"
          where u."userType" = 'member' and u."createdAt" >= ? and u."createdAt" < ? and (a."partner" is not null or a."ref" is not null)
          group by 1)
        select coalesce(w.k, r.k) as "key",
          case when least(w."nameMin", r."nameMin") = greatest(w."nameMax", r."nameMax") then least(w."nameMin", r."nameMin") end as "partner",
          case when coalesce(w."coded", false) or coalesce(r."coded", false) then coalesce(w.k, r.k) end as "ref",
          coalesce(w."visits", 0) as "visits", coalesce(w."storeClicks", 0) as "storeClicks",
          coalesce(r."registered", 0) as "registered", coalesce(r."checkedIn", 0) as "checkedIn", coalesce(r."paid", 0) as "paid"
        from web w full outer join reg r on w.k = r.k
        order by "visits" desc, "registered" desc, 1
        limit ${Number(limit)}`, [from, to, start, end]);
      return rows.map(r => ({ partner: blank(r.partner), ref: blank(r.ref), ...counts(r) }));
    };
    const campaigns = await campaignRows(['source', 'medium', 'campaign'], { limit: CAMPAIGN_LIMIT });
    const partners = await partnerRows({ limit: PARTNER_LIMIT });

    const heardVia = (await db.raw(`
      select a."heardVia", count(*) as "count"
      from "${USER_SOURCE}" a join "User" u on u."id" = a."userId"
      where u."userType" = 'member' and u."createdAt" >= ? and u."createdAt" < ? and a."heardVia" is not null
      group by a."heardVia" order by 2 desc, 1`, [start, end])).rows;

    const total = n(reg.total); const attributed = n(reg.attributed); const selfReported = n(reg.selfReported);
    return {
      range: { from, to },
      // registrations.attributed, attributedFunnel, campaigns and partners rest on what clients said about themselves.
      attributionTrust: ATTRIBUTION_TRUST, smallGroupMin: SMALL_GROUP_MIN,
      web: {
        visits: n(web.visits),
        byPlatform: Object.fromEntries(PLATFORMS.map(p => [p, n(web[p])])),
        androidClicks: n(web.androidClicks), iosTestflightClicks: n(web.iosTestflightClicks), iosAppStoreClicks: n(web.iosAppStoreClicks),
        partnerClicks: n(web.partnerClicks), leads: n(web.leads),
      },
      registrations: { total, attributed, selfReported, unattributed: total - attributed - selfReported },
      attributedFunnel: { registered: attributed, checkedIn: n(reg.checkedIn), paid: n(reg.paid) },
      trend: trend.map(r => ({ day: r.day, visits: n(r.visits), storeClicks: n(r.storeClicks), registrations: n(r.registrations) })),
      campaigns, partners,
      heardVia: heardVia.map(r => ({ heardVia: r.heardVia, count: n(r.count) })),
    };
  }

  // ── TestFlight expiry check (job testflight-expiry-check) ───────────────────────────────────────────────────────

  /**
   * Raises the alert the config calls for (src/shared/acquisition.mjs expiryAlert) and closes the ones that no longer
   * apply (a newer build, a threshold passed, another channel). Each build and threshold alerts ONCE: an alert a
   * person already resolved or ignored is not raised again.
   * @param {{ raise: Function, clear: Function }} ops  the job context (ops-service ctx.raise / ctx.clear)
   */
  async function checkTestflightExpiry({ raise, clear }) {
    if (!enabled()) return { processed: 0, succeeded: 0, failed: 0, skipped: 'flag_off' };
    const config = await configRow();
    const alert = expiryAlert(config, now());
    const live = await db('OpsException').where({ type: EXPIRY_EXCEPTION_TYPE }).whereIn('status', LIVE).pluck('dedupeKey');
    let cleared = 0;
    for (const key of live) {
      if (alert && key === alert.dedupeKey) continue;
      cleared += Number(await clear(key, alert ? 'Replaced by a newer state of the TestFlight build.' : 'No longer applies.')) || 0;
    }
    if (!alert) return { processed: 1, succeeded: 1, failed: 0, raised: 0, cleared, state: expiryState(config.testflightBuildExpiresAt, now()).state };
    // Closed by a person (resolved or ignored): they know. Closed by this job (the state moved on) does not count.
    const seen = await db('OpsException').where({ dedupeKey: alert.dedupeKey }).whereNotIn('status', LIVE)
      .where(q => q.whereNull('resolvedBy').orWhereRaw(`"resolvedBy" not like 'system%'`)).first('id');
    if (seen) return { processed: 1, succeeded: 1, failed: 0, raised: 0, cleared, state: alert.detail.state, alreadyHandled: true };
    const { threshold, ...exception } = alert;
    const { isNew } = await raise({ ...exception, entityType: 'app_distribution', entityId: CONFIG_ID, detail: { ...alert.detail, threshold } });
    return { processed: 1, succeeded: 1, failed: 0, raised: isNew ? 1 : 0, cleared, state: alert.detail.state, dedupeKey: alert.dedupeKey };
  }

  return {
    publicConfig, adminGet, adminUpdate, recordEvent, purgeOldEvents, saveUserSource, userSourceSet, overview, checkTestflightExpiry,
    internals: { resetCache: () => { cached = null; }, resetEventCeiling: () => { minute = { startedAt: 0, count: 0 }; } },
  };
}
