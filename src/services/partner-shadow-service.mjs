// Partner monetisation · P3 Shadow Enforcement and Commercial Intelligence (PARTNER_PLANS).
// Watches what partners use, works out what a proposed plan WOULD say, and records that. Then reports on it.
//
// IT NEVER REFUSES ANYTHING. A watcher runs after the route has answered (response `finish`), outside the
// request, and every failure is swallowed and counted: a broken commercial evaluation cannot touch a partner.
// Nothing here creates a charge, an invoice or billable usage. `actualRestrictions` is always 0.
//
// What an observation holds: who is billed (subject), partner type, gym context where there is one, the
// feature key, the plan it was measured against, a count and a limit, the hypothetical outcome and why, the
// rule that set the mode, the time and a correlation id. It holds NO request body, member, customer, health,
// training or payment data.
//
// The plan a partner is measured against: their own plan when they have one that is not the default
// (a commitment); otherwise the PROPOSED Basic plan for their partner type (plan key `sim_basic`, a draft
// that is never offered). Arrangements, cohorts and overrides are applied on top, so a protected partner
// shows as `protected`, not as restricted.
import { createHash, randomUUID } from 'node:crypto';
import { PARTNER_TYPES, PARTNER_TYPE_OF_ROLE, SUBJECT_TYPE_OF_PARTNER_TYPE, PARTNER_TYPE_OF_SUBJECT_TYPE, normaliseEntitlements, UNLIMITED } from '../shared/partner-plans.mjs';
import { effectiveMode, evaluateShadow, eatDay, resolveCommercial, subscriptionApplies, arrangementIsLive, membershipIsLive } from '../shared/partner-commercial.mjs';
import { isCalendarDay } from '../shared/date-of-birth.mjs';
import { SHADOW_MAP } from '../shared/partner-shadow-map.mjs';
import { safeErrorCode, SAFE_ERROR_CODE } from '../shared/safe-error.mjs';
import { partnerPlansOn as defaultPlansOn, partnerPlansEnforceMode as defaultCeiling } from '../shared/feature-flags.mjs';

/** Detailed observations are kept this long; the daily totals stay. */
export const SHADOW_RETENTION_DAYS = 90;
const BASELINE_PLAN_KEY = 'sim_basic';
const USER_TYPE_OF_SUBJECT_TYPE = Object.freeze({ gym_owner: 'gym_operator', trainer: 'trainer', vendor: 'vendor' });
const CLOSED = new Set(['suspended', 'closed', 'deleted']);
const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const given = v => v !== undefined && v !== null && v !== '';
const gymIdsOf = u => (Array.isArray(u?.gymIds) && u.gymIds.length ? u.gymIds : u?.gymId ? [u.gymId] : []);
const sha = v => createHash('sha256').update(String(v)).digest('hex').slice(0, 32);
const day = v => (isCalendarDay(String(v || '')) ? String(v) : null);

export function createPartnerShadowService({
  db, plans, verifyToken, now = () => new Date(), plansOn = defaultPlansOn, ceiling = defaultCeiling, logger = console,
}) {
  const stats = { observed: 0, recorded: 0, duplicates: 0, skippedOff: 0, failures: 0, lastFailure: null };

  // ── Counting what a partner has (stock) or has used this month (flow) ──────
  const quantities = {
    async gym_locations({ subjectId }) {
      return gymIdsOf(await db('User').where({ id: subjectId }).first('gymId', 'gymIds')).length;
    },
    async gym_staff({ subjectId }) {
      const mine = new Set(gymIdsOf(await db('User').where({ id: subjectId }).first('gymId', 'gymIds')));
      if (!mine.size) return 0;
      const staff = await db('User').where({ userType: 'gym_staff' }).select('gymId', 'gymIds', 'accountStatus');
      return staff.filter(u => !CLOSED.has(u.accountStatus) && gymIdsOf(u).some(g => mine.has(g))).length;
    },
    async gym_photos({ subjectId, gymId }) {
      const mine = gymIdsOf(await db('User').where({ id: subjectId }).first('gymId', 'gymIds'));
      const ids = gymId && mine.includes(gymId) ? [gymId] : mine;
      if (!ids.length) return 0;
      const gyms = await db('Gym').whereIn('id', ids).select('images');
      // The fullest gym is what a per-gym allowance would be measured against.
      return Math.max(0, ...gyms.map(g => (Array.isArray(g.images) ? g.images.length : 0)));
    },
    async trainer_clients({ subjectId }) {
      const profile = await db('TrainerProfile').where({ userId: subjectId }).first('id');
      if (!profile) return 0;
      return Number((await db('TrainerMemberRelationship').where({ trainerId: profile.id, status: 'active' }).count('* as n').first()).n);
    },
    async vendor_products({ subjectId }) {
      return Number((await db('Product').where({ vendorId: subjectId }).whereNull('deletedAt').count('* as n').first()).n);
    },
    async vendor_staff({ subjectId }) {
      const rows = await db('User').where({ userType: 'vendor_staff', vendorId: subjectId }).select('accountStatus');
      return rows.filter(u => !CLOSED.has(u.accountStatus)).length;
    },
    /** Uses of this feature recorded this calendar month (Dar es Salaam), counting the one being recorded. */
    async flow_month({ subjectType, subjectId, feature }) {
      const month = eatDay(now()).slice(0, 7);
      const row = await db('PartnerShadowDaily').where({ subjectType, subjectId, featureKey: feature, kind: 'usage' })
        .whereRaw(`to_char(day, 'YYYY-MM') = ?`, [month]).sum('events as n').first();
      return Number(row?.n || 0) + 1;
    },
  };
  /** The stock a partner holds for a limit feature, or null when the feature has no counter here. */
  const STOCK_OF = Object.freeze({ 'gym.locations': 'gym_locations', 'gym.staff_seats': 'gym_staff', 'gym.gallery_photos': 'gym_photos', 'trainer.clients': 'trainer_clients', 'vendor.products': 'vendor_products', 'vendor.staff_seats': 'vendor_staff' });

  /** The proposed Basic version partners without a commitment are measured against. */
  async function baselineOf(partnerType) {
    const row = await db('PartnerPlanVersion as v').join('PartnerPlan as p', 'p.id', 'v.planId')
      .where({ 'p.partnerType': partnerType, 'p.key': BASELINE_PLAN_KEY }).orderBy('v.version', 'desc').first('v.id', 'v.version', 'p.key');
    return row || null;
  }

  async function modeFor({ partnerType, featureKey, resolution }) {
    const rules = await db('PartnerEnforcementRule').select('*');
    return effectiveMode({ ceiling: ceiling(), rules, partnerType, featureKey, billingAccountId: resolution?.billingAccountId ?? null, cohorts: resolution?.cohorts ?? [], now: now() });
  }

  /**
   * Evaluate one use of a feature for the signed-in partner and record it. For the watchers; safe to call
   * anywhere. → the observation as recorded, `{ skipped }`, or `{ error }`. NEVER throws and never blocks.
   * `status`: the HTTP status the route answered with. 2xx = used; anything else = attempted.
   */
  async function observe({ claims, featureKey, quantityOf = null, gymId = null, status = 200, correlationId = null, dedupe = null }) {
    try {
      if (!plansOn()) { stats.skippedOff += 1; return { skipped: 'module_off' }; }
      const partnerType = PARTNER_TYPE_OF_ROLE[claims?.userType];
      if (!partnerType) return { skipped: 'not_a_partner' };
      stats.observed += 1;
      const feature = await db('PartnerFeature').where({ key: featureKey }).first();
      // A watcher for a key that is not registered records nothing (a spec keeps the two in step).
      if (!feature || feature.status !== 'active') return { skipped: 'feature_not_registered' };
      const subject = await plans.subjectOf(claims, { gymId });
      const at = now();
      const base = {
        id: `pso_${randomUUID().replace(/-/g, '').slice(0, 20)}`, at, day: eatDay(at), partnerType, featureKey, gymId: gymId ?? subject.gymId ?? null,
        kind: status >= 200 && status < 300 ? 'usage' : 'attempt', correlationId: correlationId ? String(correlationId).slice(0, 80) : null, mode: 'shadow',
      };
      if (subject.error) {
        // No billing subject (staff of several owners with no gym named, a gym with no owner): recorded as unresolved, never guessed.
        if (!['gym_context_required', 'billing_owner_not_found', 'no_gym'].includes(subject.error)) return { skipped: subject.error };
        return record({ ...base, subjectType: SUBJECT_TYPE_OF_PARTNER_TYPE[partnerType], subjectId: `unresolved:${claims.sub}`, outcome: 'unresolved', reason: subject.error }, dedupe);
      }
      const current = await plans.resolveCached(subject.subjectType, subject.subjectId);
      if (current.error) return { skipped: current.error };
      const mode = await modeFor({ partnerType, featureKey, resolution: current });
      if (mode.mode === 'off') { stats.skippedOff += 1; return { skipped: 'mode_off' }; }
      // A partner with a plan of their own is measured against it; everyone else against the proposed Basic.
      const baseline = current.isDefaultPlan ? await baselineOf(partnerType) : null;
      const measured = baseline ? await plans.resolveCached(subject.subjectType, subject.subjectId, { previewVersionId: baseline.id }) : current;
      const row = (measured.error ? current : measured).features.find(f => f.key === featureKey) || null;
      const counter = feature.entitlementType === 'limit' ? (quantityOf || STOCK_OF[featureKey] || null) : null;
      const quantity = counter && quantities[counter] ? await quantities[counter]({ ...subject, gymId: base.gymId, feature: featureKey }) : null;
      const verdict = evaluateShadow(row, { neverGated: feature.neverGated === true, quantity });
      return record({
        ...base, subjectType: subject.subjectType, subjectId: subject.subjectId, outcome: verdict.outcome, reason: verdict.reason,
        planKey: baseline ? baseline.key : current.plan.key, planVersion: baseline ? baseline.version : current.version.version,
        quantity, limitValue: verdict.limitValue, ruleId: mode.ruleId,
      }, dedupe);
    } catch (err) {
      stats.failures += 1;
      // A code only: an error message can hold request content, SQL values or personal data (P4c slice 0).
      stats.lastFailure = { at: now().toISOString(), feature: featureKey, code: safeErrorCode(err) };
      // Ids and the feature only: never a body, a name or a token.
      logger.warn(`[partner-shadow] observation failed feature=${featureKey} code=${stats.lastFailure.code}`);
      void countFailure(featureKey, stats.lastFailure.code);
      return { error: 'observation_failed' };
    }
  }

  /**
   * P4b.1 (backlog BL-4): a failed observation is counted per day and feature, so that it is seen in Insights
   * instead of only in a log line. The feature and a safe error CODE only (safeErrorCode): never an error message, request
   * content or personal data; the database refuses anything else. Best effort.
   */
  async function countFailure(featureKey, code) {
    try {
      await db.raw(`INSERT INTO "PartnerShadowFailureDaily" (day, "featureKey", count, "lastError", "updatedAt") VALUES (?, ?, 1, ?, now())
        ON CONFLICT (day, "featureKey") DO UPDATE SET count = "PartnerShadowFailureDaily".count + 1, "lastError" = EXCLUDED."lastError", "updatedAt" = now()`,
      [eatDay(now()), String(featureKey || 'unknown').slice(0, 80), SAFE_ERROR_CODE.test(String(code || '')) ? String(code) : 'unknown']);
    } catch { /* counting a failure must never fail a request */ }
  }
  /**
   * P4c slice 0 (BL-34): for the operations job. At or above the alert level, raise ONE operations exception a day
   * (the existing staff alert job emails it to OPS_ALERT_EMAILS); below it, clear earlier days' exceptions. Feature keys,
   * counts and error codes only.
   */
  async function healthCheck({ raise, clear, liveKeys = async () => [] }) {
    const h = await failureHealth();
    const today = eatDay(now());
    const key = `partner_shadow_failures:${today}`;
    if (h.alert) {
      await raise({
        type: 'partner_shadow_failures', severity: 'high', dedupeKey: key,
        title: `${h.failedToday} partner shadow observations failed to record today (alert level ${h.alertThreshold})`,
        detail: { day: today, failedToday: h.failedToday, alertThreshold: h.alertThreshold, features: h.byDay.filter(d => d.day === today).map(d => ({ featureKey: d.featureKey, count: d.count, lastError: d.lastError })) },
      });
    }
    const stale = (await liveKeys()).filter(k => k !== key || !h.alert);
    for (const k of stale) await clear(k);
    return { alert: h.alert, failedToday: h.failedToday, cleared: stale.length };
  }
  /** Failed observations of the last 30 days, and whether today's count is over the alert threshold. */
  async function failureHealth() {
    const threshold = Math.max(1, Number.parseInt(process.env.PARTNER_SHADOW_FAILURE_ALERT || '', 10) || 20);
    try {
      const since = eatDay(new Date(now().getTime() - 29 * 86_400_000));
      const rows = await db('PartnerShadowFailureDaily').where('day', '>=', since).orderBy([{ column: 'day', order: 'desc' }, { column: 'count', order: 'desc' }]).limit(300);
      const today = eatDay(now());
      const dayOf = r => (typeof r.day === 'string' ? r.day.slice(0, 10) : eatDay(new Date(r.day.getTime() + 12 * 3_600_000)));
      const list = rows.map(r => ({ day: dayOf(r), featureKey: r.featureKey, count: r.count, lastError: r.lastError ?? null }));
      const failedToday = list.filter(r => r.day === today).reduce((n, r) => n + r.count, 0);
      return { failedToday, failedLast30Days: list.reduce((n, r) => n + r.count, 0), alertThreshold: threshold, alert: failedToday >= threshold, byDay: list.slice(0, 60) };
    } catch { return { failedToday: null, failedLast30Days: null, alertThreshold: threshold, alert: false, byDay: [] }; }
  }

  /** Store an observation once. A repeat of the same request (same dedupe key) changes nothing. */
  async function record(o, dedupe) {
    // Same partner, feature and request → one observation. Without a request key: one per minute at most.
    const dedupeKey = sha(`${o.subjectType}:${o.subjectId}:${o.featureKey}:${o.kind}:${dedupe ?? `t:${Math.floor(o.at.getTime() / 60_000)}`}`);
    const inserted = await db('PartnerShadowObservation').insert({ ...o, dedupeKey }).onConflict('dedupeKey').ignore().returning('id');
    if (!inserted.length) { stats.duplicates += 1; return { duplicate: true, dedupeKey }; }
    await db.raw(`INSERT INTO "PartnerShadowDaily" (day, "subjectType", "subjectId", "partnerType", "featureKey", kind, outcome, events, "maxQuantity", "limitValue")
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT ON CONSTRAINT partner_shadow_daily_pk DO UPDATE SET events = "PartnerShadowDaily".events + 1,
        "maxQuantity" = GREATEST(COALESCE("PartnerShadowDaily"."maxQuantity", 0), COALESCE(EXCLUDED."maxQuantity", 0)), "limitValue" = EXCLUDED."limitValue"`,
    [o.day, o.subjectType, o.subjectId, o.partnerType, o.featureKey, o.kind, o.outcome, o.quantity ?? null, o.limitValue ?? null]);
    stats.recorded += 1;
    return { ...o, dedupeKey };
  }

  /**
   * The watcher for one line of SHADOW_MAP. It is mounted as a guard but decides nothing: it calls next() at
   * once and looks at the request only after the response has been sent.
   */
  function watcher(entry) {
    const read = (req, from) => { if (!from) return null; const [where, key] = from.split('.'); const v = req?.[where]?.[key]; return typeof v === 'string' && v ? v : null; };
    return (req, res, next) => {
      try {
        if (plansOn() && ceiling() !== 'off') {
          const header = req.headers?.authorization;
          const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null;
          // Read once, before the route runs: what is needed afterwards, and nothing else from the request.
          const gymId = read(req, entry.gymFrom);
          const requestKey = req.get?.('idempotency-key') || req.get?.('x-request-id') || null;
          const fingerprint = requestKey ? `k:${requestKey}` : (req.method === 'GET' ? null : `b:${sha(`${req.originalUrl}|${JSON.stringify(req.body ?? null)}`)}`);
          res.on('finish', () => {
            const claims = token ? verifyToken(token) : null;
            if (!claims || claims.purpose) return;
            for (const featureKey of [entry.feature, ...(entry.also || [])]) {
              void observe({ claims, featureKey, quantityOf: featureKey === entry.feature ? entry.quantity ?? null : null, gymId, status: res.statusCode, correlationId: requestKey, dedupe: fingerprint });
            }
          });
        }
      } catch (err) {
        stats.failures += 1;
        logger.warn(`[partner-shadow] watcher failed code=${safeErrorCode(err)}`);
      }
      next();
    };
  }

  /** Detailed rows older than the retention period are removed; the daily totals are kept. */
  async function retention() {
    const cutoff = eatDay(new Date(now().getTime() - SHADOW_RETENTION_DAYS * 86_400_000));
    const removed = await db('PartnerShadowObservation').where('day', '<', cutoff).del();
    return { removed, cutoff };
  }

  // ── Reports ────────────────────────────────────────────────────────────────

  function range({ from, to } = {}) {
    const end = day(to) || eatDay(now());
    const start = day(from) || eatDay(new Date(new Date(`${end}T00:00:00Z`).getTime() - 29 * 86_400_000));
    if (given(from) && !day(from)) return fail('invalid_filter', 400, { field: 'from' });
    if (given(to) && !day(to)) return fail('invalid_filter', 400, { field: 'to' });
    if (start > end) return fail('invalid_filter', 400, { field: 'from' });
    return { from: start, to: end };
  }
  async function partnersOf(partnerType) {
    const types = (partnerType ? [partnerType] : PARTNER_TYPES).map(t => USER_TYPE_OF_SUBJECT_TYPE[SUBJECT_TYPE_OF_PARTNER_TYPE[t]]);
    const rows = await db('User').whereIn('userType', types).select('id', 'userType', 'displayName', 'email', 'accountStatus', 'gymId', 'gymIds');
    return rows.filter(u => !CLOSED.has(u.accountStatus)).map(u => {
      const subjectType = Object.keys(USER_TYPE_OF_SUBJECT_TYPE).find(k => USER_TYPE_OF_SUBJECT_TYPE[k] === u.userType);
      return { subjectType, subjectId: u.id, partnerType: PARTNER_TYPE_OF_SUBJECT_TYPE[subjectType], name: u.displayName || u.email || u.id };
    });
  }
  function dailyQuery({ from, to }, f = {}) {
    const q = db('PartnerShadowDaily').whereBetween('day', [from, to]);
    if (given(f.partnerType)) q.where({ partnerType: f.partnerType });
    if (given(f.featureKey)) q.where({ featureKey: f.featureKey });
    if (given(f.subjectId)) q.where({ subjectId: f.subjectId });
    return q;
  }
  async function cohortFilter(cohortId) {
    if (!given(cohortId)) return null;
    const at = now();
    const rows = await db('PartnerCohortMember as m').join('PartnerBillingAccount as a', 'a.id', 'm.billingAccountId').where('m.cohortId', cohortId).select('m.startsAt', 'm.endsAt', 'a.subjectId');
    return new Set(rows.filter(m => membershipIsLive(m, at)).map(m => m.subjectId));
  }

  /** GET /insights/overview: who is observed, who is protected, what would be restricted. Nothing is. */
  async function overview(filter = {}) {
    if (given(filter.partnerType) && !PARTNER_TYPES.includes(filter.partnerType)) return fail('invalid_filter', 400, { field: 'partnerType' });
    const r = range(filter);
    if (r.error) return r;
    const inCohort = await cohortFilter(filter.cohortId);
    const [partners, daily, features, cohorts, members, arrangements, accounts] = await Promise.all([
      partnersOf(filter.partnerType), dailyQuery(r, filter), db('PartnerFeature').select('key', 'availability', 'neverGated', 'defaultAccess'),
      db('PartnerCohort').where({ status: 'active' }), db('PartnerCohortMember'), db('PartnerCommercialArrangement').where({ status: 'approved' }),
      db('PartnerBillingAccount').select('id', 'subjectId'),
    ]);
    const rows = daily.filter(d => !d.subjectId.startsWith('unresolved:') && (!inCohort || inCohort.has(d.subjectId)));
    const used = rows.filter(d => d.kind === 'usage');
    const distinct = list => new Set(list.map(d => d.subjectId)).size;
    const at = now();
    const accountSubject = new Map(accounts.map(a => [a.id, a.subjectId]));
    const liveMembers = members.filter(m => membershipIsLive(m, at));
    const protectedCohorts = new Set(cohorts.filter(c => c.protected).map(c => c.id));
    const protectedSubjects = new Set([
      ...arrangements.filter(a => a.scope === 'account' && a.protected).map(a => accountSubject.get(a.billingAccountId)),
      ...liveMembers.filter(m => protectedCohorts.has(m.cohortId)).map(m => accountSubject.get(m.billingAccountId)),
    ].filter(Boolean));
    const hypothetical = used.filter(d => d.outcome === 'would_restrict' || d.outcome === 'would_exceed_limit');
    return {
      range: r, mode: ceiling(), maxMode: 'shadow',
      totals: {
        partners: partners.filter(p => !inCohort || inCohort.has(p.subjectId)).length,
        observedPartners: distinct(rows),
        activePartners: distinct(used),
        partnersUsingPremium: distinct(used.filter(d => d.outcome === 'would_restrict')),
        partnersOverBasicLimits: distinct(used.filter(d => d.outcome === 'would_exceed_limit')),
        partnersProtected: protectedSubjects.size,
        hypotheticalRestrictions: hypothetical.reduce((n, d) => n + d.events, 0),
        // Nothing has been restricted and nothing can be in this phase.
        actualRestrictions: 0,
        unresolvedObservations: daily.filter(d => d.outcome === 'unresolved').reduce((n, d) => n + d.events, 0),
      },
      byPartnerType: PARTNER_TYPES.filter(t => !filter.partnerType || t === filter.partnerType).map(t => ({
        partnerType: t, partners: partners.filter(p => p.partnerType === t).length, active: distinct(used.filter(d => d.partnerType === t)),
        wouldNeedUpgrade: distinct(hypothetical.filter(d => d.partnerType === t)),
      })),
      byCohort: cohorts.map((c) => {
        const ids = new Set(liveMembers.filter(m => m.cohortId === c.id).map(m => accountSubject.get(m.billingAccountId)));
        return { cohortId: c.id, key: c.key, name: c.name, protected: c.protected === true, members: ids.size, active: distinct(used.filter(d => ids.has(d.subjectId))) };
      }),
      registry: { features: features.length, planned: features.filter(f => f.availability !== 'implemented').length, neverGated: features.filter(f => f.neverGated).length },
      health: { ...stats, cache: plans.cacheStats(), observationFailures: await failureHealth() },
    };
  }

  /** GET /insights/adoption: per feature — who uses it, how often, how it trends, how close limits are. */
  async function adoption(filter = {}) {
    if (given(filter.partnerType) && !PARTNER_TYPES.includes(filter.partnerType)) return fail('invalid_filter', 400, { field: 'partnerType' });
    const r = range(filter);
    if (r.error) return r;
    const inCohort = await cohortFilter(filter.cohortId);
    const [daily, features] = await Promise.all([dailyQuery(r, filter), db('PartnerFeature').where({ status: 'active' }).orderBy('key')]);
    const rows = daily.filter(d => d.kind === 'usage' && !d.subjectId.startsWith('unresolved:') && (!inCohort || inCohort.has(d.subjectId)));
    const half = new Date((new Date(`${r.from}T00:00:00Z`).getTime() + new Date(`${r.to}T00:00:00Z`).getTime()) / 2).toISOString().slice(0, 10);
    const dayOf = d => (d.day instanceof Date ? eatDay(d.day) : String(d.day).slice(0, 10));
    const items = features.filter(f => !filter.partnerType || f.partnerTypes.includes(filter.partnerType)).map((f) => {
      const mine = rows.filter(d => d.featureKey === f.key);
      const by = new Map();
      for (const d of mine) by.set(d.subjectId, (by.get(d.subjectId) || 0) + d.events);
      const over = new Set(mine.filter(d => d.outcome === 'would_exceed_limit').map(d => d.subjectId));
      const limited = mine.filter(d => Number.isInteger(d.limitValue) && d.limitValue > 0 && Number.isInteger(d.maxQuantity));
      const earlier = mine.filter(d => dayOf(d) < half).reduce((n, d) => n + d.events, 0);
      const later = mine.filter(d => dayOf(d) >= half).reduce((n, d) => n + d.events, 0);
      return {
        key: f.key, nameEn: f.nameEn, partnerTypes: f.partnerTypes, type: f.entitlementType, limitKind: f.limitKind ?? null, availability: f.availability, neverGated: f.neverGated === true,
        partners: by.size, uses: mine.reduce((n, d) => n + d.events, 0), repeatPartners: [...by.values()].filter(n => n > 1).length,
        trend: { earlier, later },
        byPartnerType: Object.fromEntries(PARTNER_TYPES.map(t => [t, new Set(mine.filter(d => d.partnerType === t).map(d => d.subjectId)).size]).filter(([, n]) => n)),
        outcomes: Object.fromEntries(['within_plan', 'protected', 'would_restrict', 'would_exceed_limit', 'never_gated'].map(o => [o, new Set(mine.filter(d => d.outcome === o).map(d => d.subjectId)).size]).filter(([, n]) => n)),
        // Of the partners with a limit: how full the fullest is, and how many are over.
        limit: f.entitlementType === 'limit' ? { partnersOver: over.size, highestUsePct: limited.length ? Math.max(...limited.map(d => Math.round((d.maxQuantity / d.limitValue) * 100))) : null } : null,
      };
    });
    return { range: r, features: items };
  }

  /**
   * GET /insights/impact?versionId=: if every partner of that type were on this plan version today — who keeps
   * what they use, who would need more, and why. It reads; it changes nobody's plan.
   * Uses what each partner HOLDS now (gyms, staff, products, clients) and what they USED in the range.
   */
  async function impact(filter = {}) {
    const picked = given(filter.versionId) ? await plans.versionWithPlan(filter.versionId) : null;
    if (!picked) return fail('invalid_filter', 400, { field: 'versionId' });
    const r = range(filter);
    if (r.error) return r;
    const partnerType = picked.plan.partnerType;
    const inCohort = await cohortFilter(filter.cohortId);
    const [partners, daily, registry] = await Promise.all([partnersOf(partnerType), dailyQuery(r, { partnerType }), db('PartnerFeature').where({ status: 'active' })]);
    const reg = new Map(registry.map(f => [f.key, f]));
    const out = [];
    for (const p of partners.filter(x => !inCohort || inCohort.has(x.subjectId))) {
      const res = await plans.resolve(p.subjectType, p.subjectId, { previewVersionId: picked.version.id });
      if (res.error) continue;
      const usedKeys = new Set(daily.filter(d => d.subjectId === p.subjectId && d.kind === 'usage').map(d => d.featureKey));
      const affected = [];
      let protectedBy = 0;
      for (const row of res.features) {
        const f = reg.get(row.key);
        if (!f || f.neverGated || f.availability !== 'implemented') continue;
        const counter = STOCK_OF[row.key];
        const quantity = counter ? await quantities[counter]({ ...p }) : null;
        // A feature counts only if the partner uses it (was observed) or holds some of it (stock above zero).
        const relevant = row.type === 'boolean' ? usedKeys.has(row.key) : (quantity ?? 0) > 0 || usedKeys.has(row.key);
        if (!relevant) continue;
        const v = evaluateShadow(row, { quantity });
        if (v.outcome === 'protected') protectedBy += 1;
        if (v.outcome === 'would_restrict' || v.outcome === 'would_exceed_limit') affected.push({ key: row.key, nameEn: f.nameEn, outcome: v.outcome, quantity, limit: v.limitValue });
      }
      const live = res.arrangements.filter(a => arrangementIsLive(a.row, a.window, now()));
      out.push({
        subjectType: p.subjectType, subjectId: p.subjectId, name: p.name, cohorts: res.cohorts.map(c => c.key),
        status: affected.length ? 'needs_upgrade' : 'keeps_access', affected, protectedFeatures: protectedBy,
        hasProtectedCommitment: live.some(a => a.row.protected || a.cohort?.protected),
        ownPlan: res.isDefaultPlan ? null : res.plan.key, conflicts: res.conflicts.map(c => c.code),
      });
    }
    const byFeature = new Map();
    for (const p of out) for (const a of p.affected) byFeature.set(a.key, { key: a.key, nameEn: a.nameEn, partners: (byFeature.get(a.key)?.partners || 0) + 1 });
    return {
      range: r, version: { id: picked.version.id, planKey: picked.plan.key, planName: picked.plan.name, version: picked.version.version, status: picked.version.status, partnerType, purpose: picked.plan.purpose },
      // What this is: a calculation over today's holdings and the period's use. No plan was changed.
      simulationOnly: true,
      totals: {
        partners: out.length, keepAccess: out.filter(p => p.status === 'keeps_access').length, needUpgrade: out.filter(p => p.status === 'needs_upgrade').length,
        overLimits: out.filter(p => p.affected.some(a => a.outcome === 'would_exceed_limit')).length,
        protectedCommitments: out.filter(p => p.hasProtectedCommitment).length, conflicts: out.filter(p => p.conflicts.length).length,
      },
      featuresAffected: [...byFeature.values()].sort((a, b) => b.partners - a.partners || a.key.localeCompare(b.key)),
      partners: out.sort((a, b) => b.affected.length - a.affected.length || a.name.localeCompare(b.name)),
    };
  }

  /**
   * POST /insights/revenue: an ILLUSTRATION. For each partner type, walk the proposed tiers lowest first; a
   * partner is a prospect for the FIRST tier that covers what they hold and use (so nobody is counted twice),
   * and only tiers with a price above zero count. Prices are typed in by the admin for this calculation and are
   * stored nowhere. Use of a feature is not willingness to pay: `conversionPct` is the admin's own assumption.
   * Body: { tiers: [{ versionId, monthlyPriceTzs }], conversionPct, from?, to?, cohortId? }
   */
  async function revenue(body = {}) {
    const tiers = Array.isArray(body.tiers) ? body.tiers : [];
    if (!tiers.length || tiers.length > 12) return fail('invalid_request', 400, { field: 'tiers' });
    const conversion = Number(body.conversionPct);
    if (!Number.isFinite(conversion) || conversion < 0 || conversion > 100) return fail('invalid_request', 400, { field: 'conversionPct' });
    const loaded = [];
    for (const t of tiers) {
      const price = Number(t?.monthlyPriceTzs);
      if (!Number.isInteger(price) || price < 0 || price > 1_000_000_000) return fail('invalid_request', 400, { field: 'monthlyPriceTzs' });
      const i = await impact({ versionId: t?.versionId, from: body.from, to: body.to, cohortId: body.cohortId });
      if (i.error) return fail('invalid_request', 400, { field: 'versionId' });
      loaded.push({ price, impact: i });
    }
    const byType = [];
    for (const partnerType of PARTNER_TYPES) {
      const ladder = loaded.filter(l => l.impact.version.partnerType === partnerType).sort((a, b) => a.price - b.price);
      if (!ladder.length) continue;
      const placed = new Map(); // partner → the first tier that covers them
      for (const l of ladder) for (const p of l.impact.partners) if (!placed.has(p.subjectId) && p.status === 'keeps_access') placed.set(p.subjectId, l);
      const everyone = new Set(ladder.flatMap(l => l.impact.partners.map(p => p.subjectId)));
      const rows = ladder.map((l) => {
        const prospects = [...placed.values()].filter(x => x === l).length;
        return { versionId: l.impact.version.id, planKey: l.impact.version.planKey, planName: l.impact.version.planName, monthlyPriceTzs: l.price, partnersFitting: prospects, prospects: l.price > 0 ? prospects : 0 };
      });
      const monthly = Math.round(rows.reduce((n, x) => n + x.prospects * x.monthlyPriceTzs, 0) * (conversion / 100));
      byType.push({ partnerType, partners: everyone.size, beyondEveryTier: everyone.size - placed.size, tiers: rows, estimatedMonthlyTzs: monthly, estimatedAnnualTzs: monthly * 12 });
    }
    return {
      // Said in the data itself so no export of it can be mistaken for income.
      estimateOnly: true, actualRevenueTzs: 0, conversionPct: conversion, byPartnerType: byType,
      estimatedMonthlyTzs: byType.reduce((n, t) => n + t.estimatedMonthlyTzs, 0), estimatedAnnualTzs: byType.reduce((n, t) => n + t.estimatedAnnualTzs, 0),
      notes: ['prices_entered_for_this_calculation_only', 'each_partner_counted_once', 'usage_is_not_willingness_to_pay', 'protected_and_exempt_partners_not_excluded_from_counts'],
    };
  }

  /** GET /insights/observations: the detailed rows (newest first), for checking a report against its source. */
  async function observations(filter = {}) {
    const r = range(filter);
    if (r.error) return r;
    const q = db('PartnerShadowObservation').whereBetween('day', [r.from, r.to]);
    for (const k of ['partnerType', 'featureKey', 'subjectId', 'outcome', 'gymId']) if (given(filter[k])) q.where({ [k]: filter[k] });
    const n = Math.min(Math.max(Math.floor(Number(filter.limit)) || 100, 1), 1000);
    const rows = await q.orderBy([{ column: 'at', order: 'desc' }, { column: 'id', order: 'desc' }]).limit(n);
    return { range: r, items: rows.map(o => ({ ...o, at: new Date(o.at).toISOString(), day: o.day instanceof Date ? eatDay(o.day) : String(o.day).slice(0, 10) })) };
  }

  /**
   * Default plan check (P3, section 4): for each partner type, what the explicit default version gives next to
   * what the "everything" version it replaced gave, feature by feature. `lost` must be empty.
   */
  async function defaultPlanComparison() {
    const registry = await db('PartnerFeature').where({ status: 'active' });
    const out = [];
    for (const partnerType of PARTNER_TYPES) {
      const plan = await db('PartnerPlan').where({ partnerType, isDefault: true }).first();
      const versions = plan ? await db('PartnerPlanVersion').where({ planId: plan.id }).whereIn('status', ['approved', 'retired']).orderBy('version') : [];
      const before = versions.find(v => normaliseEntitlements(v.entitlements).features['*'] === true) || null;
      const after = versions.filter(v => v.status === 'approved' && !v.effectiveTo).pop() || null;
      const grant = (version) => {
        const r = resolveCommercial({ partnerType, defaultPlan: { plan, version }, registry, now: now() });
        return new Map(r.features.map(f => [f.key, f.value]));
      };
      const a = before ? grant(before) : new Map();
      const b = after ? grant(after) : new Map();
      const rows = registry.filter(f => f.partnerTypes.includes(partnerType)).map(f => ({ key: f.key, nameEn: f.nameEn, availability: f.availability, before: a.get(f.key) ?? null, after: b.get(f.key) ?? null }));
      const less = (x, y) => (typeof x === 'boolean' ? x === true && y !== true : x === UNLIMITED ? y !== UNLIMITED : Number.isInteger(x) && Number.isInteger(y) && y !== UNLIMITED && y < x);
      out.push({
        partnerType, plan: plan?.key ?? null, beforeVersion: before?.version ?? null, afterVersion: after?.version ?? null,
        usesWildcard: after ? normaliseEntitlements(after.entitlements).features['*'] === true : null,
        features: rows, lost: rows.filter(x => less(x.before, x.after)).map(x => x.key), gained: rows.filter(x => less(x.after, x.before)).map(x => x.key),
      });
    }
    return { comparisons: out, preserved: out.every(c => c.lost.length === 0) };
  }

  void subscriptionApplies;
  return { observe, watcher, retention, countFailure, failureHealth, healthCheck, overview, adoption, impact, revenue, observations, defaultPlanComparison, stats: () => ({ ...stats }), map: SHADOW_MAP };
}
