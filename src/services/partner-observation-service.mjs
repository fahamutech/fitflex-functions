// Partner monetisation · P5b isolated usage observation (owner instruction P5b 2 §6–§8; decision P5B-D3).
//
// PRODUCTION OBSERVATION IS NOT AUTHORISED. A run collects only from an allowlisted, non-production environment
// (PARTNER_OBSERVATION_ENVIRONMENT must be listed in PARTNER_OBSERVATION_ENVIRONMENTS and is never "production"), only
// while PARTNER_USAGE_OBSERVATION is on (off by default), only between its approved start and end, and only for its
// approved sources and cohort.
//
// What a run can touch:
//   reads   the five reliable sources (gym SMS, WhatsApp and promotional push messages, gym marketing campaigns, applied
//           vendor import rows), allowlisted columns only, in READ ONLY transactions with statement and lock timeouts
//   writes  PartnerObservationRecord / PartnerObservationAggregate only. Every transaction is marked as observation, so
//           the database refuses any write to charges, invoices, payment requests, credits, packs, allocations, usage
//           events, ratings, entitlements or subscriptions (partner_observation_guard)
// What a record holds: an HMAC pseudonym of the billing account and of the source row (a new key per run, destroyed when
// the run ends), partner type, a coarse size band, the day, meter, quantity, outcome and estimated SMS segments.
// Never: ids, names, phone numbers, message text, member identities, credentials or raw provider payloads.
import { createHmac, randomBytes } from 'node:crypto';
import { partnerObservationOn } from '../shared/feature-flags.mjs';
import { smsSegments } from '../shared/partner-usage.mjs';

export const OBSERVATION_SOURCES = Object.freeze(['comms.sms', 'comms.whatsapp', 'comms.push_promotional', 'comms.campaign', 'vendor.bulk_import_rows']);
const PARTNER_TYPES = ['gym', 'trainer', 'vendor'];
const DONE = ['sent', 'delivered', 'read'];
const DAY = 86_400_000;

/** Where this server may observe. Nothing set → nowhere. "production" is never accepted in P5b. */
export function observationEnvironment(env = process.env) {
  const here = String(env.PARTNER_OBSERVATION_ENVIRONMENT || '').trim().toLowerCase();
  const allowed = String(env.PARTNER_OBSERVATION_ENVIRONMENTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!here || here === 'production' || !allowed.includes(here)) return { allowed: false, here: here || null, list: allowed };
  return { allowed: true, here, list: allowed };
}

export function createPartnerObservationService({ db, billing, plans, observationOn = partnerObservationOn, env = () => process.env, now: clock = null, registerKinds = true }) {
  const now = () => (clock ? clock() : new Date());
  const { audit, run, refuse, fail, uid, iso, n, str } = billing.internals;
  const off = () => ({ error: 'feature_disabled', status: 404 });
  const hmac = (key, s) => createHmac('sha256', key).update(String(s)).digest('hex');

  const runShape = r => ({
    id: r.id, name: r.name, status: r.status, sources: r.sources, environment: r.environment, partnerTypes: r.partnerTypes, cohortSize: r.accountIds?.length ?? null,
    startsAt: iso(r.startsAt), endsAt: iso(r.endsAt), samplingBps: r.samplingBps, batchSize: r.batchSize, maxRowsPerCall: r.maxRowsPerCall, statementTimeoutMs: r.statementTimeoutMs,
    createdBy: r.createdBy, approvedBy: r.approvedBy ?? null, approvedAt: iso(r.approvedAt), pausedAt: iso(r.pausedAt), killedAt: iso(r.killedAt), killReason: r.killReason ?? null,
    completedAt: iso(r.completedAt), keyDestroyedAt: iso(r.keyDestroyedAt), cursor: r.cursor, isTestData: true,
  });

  /** Mark a transaction as observation: the financial guard refuses any write to money or entitlement tables in it. */
  const mark = async (trx, { readOnly = false, timeoutMs = 5000 } = {}) => {
    if (readOnly) await trx.raw('SET TRANSACTION READ ONLY');
    await trx.raw(`SELECT set_config('fitflex.observation', 'on', true), set_config('statement_timeout', ?, true), set_config('lock_timeout', '1000', true)`, [String(timeoutMs)]);
  };

  // ── Runs ──────────────────────────────────────────────────────────────────
  async function createRun({ name, sources, partnerTypes, accountIds = null, startsAt, endsAt, samplingBps = 10000, batchSize = 500, maxRowsPerCall = 2000, statementTimeoutMs = 5000, actor }) {
    if (!observationOn()) return off();
    const where = observationEnvironment(env());
    if (!where.allowed) return fail('environment_not_allowed', 409, { environment: where.here, hint: 'Observation runs only in an allowlisted non-production environment. Production observation is not authorised.' });
    const label = str(name, 120);
    if (!label || label.length < 3) return fail('invalid_field', 400, { field: 'name' });
    const src = Array.isArray(sources) ? [...new Set(sources.map(String))] : [];
    if (!src.length || src.some(s => !OBSERVATION_SOURCES.includes(s))) return fail('invalid_field', 400, { field: 'sources', allowed: OBSERVATION_SOURCES });
    const types = Array.isArray(partnerTypes) ? [...new Set(partnerTypes.map(String))] : [];
    if (!types.length || types.some(t => !PARTNER_TYPES.includes(t))) return fail('invalid_field', 400, { field: 'partnerTypes', allowed: PARTNER_TYPES });
    const cohort = accountIds == null ? null : (Array.isArray(accountIds) ? [...new Set(accountIds.map(String))] : []);
    if (cohort && (!cohort.length || cohort.length > 200)) return fail('invalid_field', 400, { field: 'accountIds', max: 200 });
    if (cohort && (await db('PartnerBillingAccount').whereIn('id', cohort).count({ c: '*' }).first()).c != cohort.length) return fail('invalid_field', 400, { field: 'accountIds' });
    const s = new Date(startsAt); const e = new Date(endsAt);
    if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e <= s || e - s > 31 * DAY) return fail('invalid_field', 400, { field: 'endsAt', maxDays: 31 });
    const id = uid('pobr');
    try {
      await db('PartnerObservationRun').insert({ id, name: label, sources: src, environment: where.here, partnerTypes: types, accountIds: cohort, startsAt: s, endsAt: e, samplingBps, batchSize, maxRowsPerCall, statementTimeoutMs, createdBy: actor });
    } catch (err) {
      if (/partner_obs_run_/.test(String(err?.message))) return fail('invalid_field', 400, { field: 'limits' });
      throw err;
    }
    await audit(db, { actor, action: 'partner_observation_run_created', target: id, after: { sources: src, partnerTypes: types, cohortSize: cohort?.length ?? null, environment: where.here } });
    return { status: 201, run: runShape(await db('PartnerObservationRun').where({ id }).first()) };
  }
  async function runs() {
    if (!observationOn()) return off();
    const rows = await db('PartnerObservationRun').orderBy('createdAt', 'desc').limit(100);
    const counts = await db('PartnerObservationRecord').whereIn('runId', rows.map(r => r.id)).select('runId').count({ c: '*' }).groupBy('runId');
    const byRun = new Map(counts.map(c => [c.runId, n(c.c)]));
    return { status: 200, isTestData: true, environment: observationEnvironment(env()), productionAuthorised: false, rows: rows.map(r => ({ ...runShape(r), records: byRun.get(r.id) || 0 })) };
  }
  async function control({ id, action, reason, actor }) {
    if (!observationOn()) return off();
    return run(async (trx) => {
      const r = await trx('PartnerObservationRun').where({ id: String(id || '') }).forUpdate().first();
      if (!r) refuse('not_found', 404);
      const at = now();
      if (action === 'pause') {
        if (r.status !== 'approved') refuse('run_not_active', 409, { runStatus: r.status });
        await trx('PartnerObservationRun').where({ id: r.id }).update({ status: 'paused', pausedAt: at, pausedBy: actor, updatedAt: at });
      } else if (action === 'kill') {
        const why = str(reason, 300);
        if (!why || why.length < 5) refuse('invalid_field', 400, { field: 'reason' });
        if (['killed', 'completed'].includes(r.status)) refuse('run_ended', 409, { runStatus: r.status });
        await trx('PartnerObservationRun').where({ id: r.id }).update({ status: 'killed', killedAt: at, killedBy: actor, killReason: why, updatedAt: at, keyDestroyedAt: at });
        await trx('PartnerObservationRunKey').where({ runId: r.id }).del();
      } else if (action === 'complete') {
        if (!['approved', 'paused'].includes(r.status)) refuse('run_not_active', 409, { runStatus: r.status });
        await trx('PartnerObservationRun').where({ id: r.id }).update({ status: 'completed', completedAt: at, completedBy: actor, updatedAt: at, keyDestroyedAt: at });
        await trx('PartnerObservationRunKey').where({ runId: r.id }).del();
      } else refuse('invalid_field', 400, { field: 'action', allowed: ['pause', 'kill', 'complete'] });
      await audit(trx, { actor, action: `partner_observation_run_${action}`, target: r.id, reason: action === 'kill' ? str(reason, 300) : null });
      return { status: 200, run: runShape(await trx('PartnerObservationRun').where({ id: r.id }).first()) };
    });
  }

  // ── Collection ────────────────────────────────────────────────────────────
  // Each source: how to read it (allowlisted columns), which billing account it belongs to, and what one row records.
  const READERS = {
    'comms.sms': { table: 'CommunicationMessage', time: 'updatedAt', where: q => q.where({ senderType: 'gym', channel: 'sms' }).whereIn('status', [...DONE, 'failed']), cols: ['id', 'gymId', 'status', 'deliveredAt', 'updatedAt', 'body'], subject: 'gym' },
    'comms.whatsapp': { table: 'CommunicationMessage', time: 'updatedAt', where: q => q.where({ senderType: 'gym', channel: 'whatsapp' }).whereIn('status', [...DONE, 'failed']), cols: ['id', 'gymId', 'status', 'deliveredAt', 'updatedAt'], subject: 'gym' },
    'comms.push_promotional': { table: 'CommunicationMessage', time: 'updatedAt', where: q => q.where({ senderType: 'gym', category: 'marketing' }).whereNotIn('channel', ['sms', 'whatsapp']).whereIn('status', [...DONE, 'failed']), cols: ['id', 'gymId', 'status', 'deliveredAt', 'updatedAt'], subject: 'gym' },
    'comms.campaign': { table: 'CommunicationCampaign', time: 'updatedAt', where: q => q.where({ senderType: 'gym', category: 'marketing' }).whereNotNull('sentAt'), cols: ['id', 'gymId', 'updatedAt'], subject: 'gym' },
    'vendor.bulk_import_rows': { table: 'VendorImportRow', time: 'appliedAt', where: q => q.where({ applyState: 'applied' }).whereNotNull('appliedAt'), cols: ['id', 'vendorId', 'appliedAt'], subject: 'vendor' },
  };
  const PARTNER_OF = { gym: 'gym', vendor: 'vendor' };

  /** A coarse size band (P5B-D3): gyms by member count, vendors by product count. Nothing more precise is kept. */
  async function bandOf(q, subject, id) {
    try {
      if (subject === 'gym') {
        // Distinct members who checked in during the last 90 days (a count only; no member is read).
        const c = n((await q('Checkin').where({ gymId: id }).where('timestamp', '>', new Date(Date.now() - 90 * DAY)).countDistinct({ c: 'memberId' }).first())?.c);
        return c < 50 ? 'small' : c < 300 ? 'medium' : 'large';
      }
      if (subject === 'vendor') {
        const c = n((await q('Product').where({ vendorId: id }).count({ c: '*' }).first())?.c);
        return c < 20 ? 'small' : c < 200 ? 'medium' : 'large';
      }
    } catch { /* table missing in this environment */ }
    return 'unknown';
  }

  /**
   * Collect one bounded batch for an approved run. Reads in READ ONLY observation transactions; writes only observation
   * records, in an observation transaction. Idempotent: a row seen twice is one record. Returns what it did.
   */
  async function collect({ id, at = now() }) {
    if (!observationOn()) return off();
    const where = observationEnvironment(env());
    if (!where.allowed) return fail('environment_not_allowed', 409, { environment: where.here });
    const r = await db('PartnerObservationRun').where({ id: String(id || '') }).first();
    if (!r) return fail('not_found', 404);
    if (r.environment !== where.here) return fail('environment_not_allowed', 409, { environment: where.here, runEnvironment: r.environment });
    if (r.status !== 'approved') return fail('run_not_active', 409, { runStatus: r.status });
    if (at < new Date(r.startsAt) || at > new Date(r.endsAt)) return fail('outside_window', 409, { startsAt: iso(r.startsAt), endsAt: iso(r.endsAt) });
    const keyRow = await db('PartnerObservationRunKey').where({ runId: r.id }).first();
    if (!keyRow) return fail('key_destroyed', 409);
    const key = keyRow.key;
    const cursor = { ...(r.cursor || {}) };
    const out = { read: 0, recorded: 0, repeat: 0, skipped: 0, sampledOut: 0, outOfCohort: 0, bySource: {} };
    let budget = r.maxRowsPerCall;
    for (const meterKey of r.sources) {
      const rd = READERS[meterKey];
      if (!PARTNER_OF[rd.subject] || !r.partnerTypes.includes(PARTNER_OF[rd.subject])) { out.bySource[meterKey] = { skipped: 'partner_type_not_in_run' }; continue; }
      const from = cursor[meterKey] ? new Date(cursor[meterKey]) : new Date(r.startsAt);
      const limit = Math.min(r.batchSize, budget);
      if (limit <= 0) break;
      // READ ONLY, observation-marked, time-limited read of allowlisted columns.
      const { rows, owners, bands } = await db.transaction(async (trx) => {
        await mark(trx, { readOnly: true, timeoutMs: r.statementTimeoutMs });
        const rowsRead = await rd.where(trx(rd.table)).where(rd.time, '>', from).where(rd.time, '<=', new Date(Math.min(at.getTime(), new Date(r.endsAt).getTime())))
          .orderBy(rd.time).orderBy('id').limit(limit).select(rd.cols);
        const own = new Map(); const bnd = new Map();
        for (const row of rowsRead) {
          const sid = rd.subject === 'gym' ? row.gymId : row.vendorId;
          if (!own.has(sid)) {
            const subjectId = rd.subject === 'gym' ? await plans.billingOwnerOfGym(sid).catch(() => null) : sid;
            const acct = subjectId ? await trx('PartnerBillingAccount').where({ subjectId }).first('id') : null;
            own.set(sid, acct?.id ?? null);
            bnd.set(sid, await bandOf(trx, rd.subject, sid));
          }
        }
        return { rows: rowsRead, owners: own, bands: bnd };
      });
      const recs = [];
      for (const row of rows) {
        const sid = rd.subject === 'gym' ? row.gymId : row.vendorId;
        const account = owners.get(sid);
        if (!account) { out.skipped += 1; continue; }
        if (r.accountIds && !r.accountIds.includes(account)) { out.outOfCohort += 1; continue; }
        const pseudo = hmac(key, `account:${account}`);
        if (r.samplingBps < 10000 && (parseInt(pseudo.slice(0, 8), 16) % 10000) >= r.samplingBps) { out.sampledOut += 1; continue; }
        const failed = row.status === 'failed';
        const segments = meterKey === 'comms.sms' ? smsSegments(row.body ?? '') : null;
        recs.push({
          runId: r.id, meterKey, rowKey: hmac(key, `${meterKey}:${row.id}:${failed ? 'failed' : row.deliveredAt ? 'delivered' : 'accepted'}`), pseudoAccount: pseudo,
          partnerType: PARTNER_OF[rd.subject], sizeBand: bands.get(sid) || 'unknown', day: new Date(row[rd.time]).toISOString().slice(0, 10), quantity: 1,
          outcome: failed ? 'failed' : row.deliveredAt ? 'delivered' : 'accepted',
          providerUnits: segments ? segments.segments : null, providerUnitsBasis: segments ? segments.basis : null,
        });
      }
      const inserted = recs.length ? await db.transaction(async (trx) => {
        await mark(trx, { timeoutMs: r.statementTimeoutMs });
        return trx('PartnerObservationRecord').insert(recs).onConflict(['runId', 'rowKey']).ignore().returning('id');
      }) : [];
      out.read += rows.length; out.recorded += inserted.length; out.repeat += recs.length - inserted.length; budget -= rows.length;
      out.bySource[meterKey] = { read: rows.length, recorded: inserted.length };
      if (rows.length) cursor[meterKey] = new Date(rows[rows.length - 1][rd.time]).toISOString();
    }
    await db('PartnerObservationRun').where({ id: r.id, status: 'approved' }).update({ cursor, updatedAt: now() });
    return { status: 200, isTestData: true, runId: r.id, ...out };
  }

  /** Records per source and day against the source rows in the same window (read-only): what was missed or extra. */
  async function reconcile({ id }) {
    if (!observationOn()) return off();
    const r = await db('PartnerObservationRun').where({ id: String(id || '') }).first();
    if (!r) return fail('not_found', 404);
    const rows = [];
    for (const meterKey of r.sources) {
      const rd = READERS[meterKey];
      const until = r.cursor?.[meterKey] ? new Date(r.cursor[meterKey]) : new Date(r.startsAt);
      const source = await db.transaction(async (trx) => {
        await mark(trx, { readOnly: true, timeoutMs: r.statementTimeoutMs });
        return n((await rd.where(trx(rd.table)).where(rd.time, '>', new Date(r.startsAt)).where(rd.time, '<=', until).count({ c: '*' }).first()).c);
      });
      const observed = n((await db('PartnerObservationRecord').where({ runId: r.id, meterKey }).count({ c: '*' }).first()).c);
      rows.push({ meterKey, sourceRowsReadWindow: source, observedRecords: observed, readUntil: iso(until),
        note: r.accountIds || r.samplingBps < 10000 ? 'Cohort and sampling make fewer records than source rows expected.' : 'Rows without a billing owner are skipped; a difference beyond those is an error.' });
    }
    return { status: 200, isTestData: true, runId: r.id, rows };
  }

  /** What removing a run's observations would cover (read-only). Removal itself is not authorised in P5b. */
  async function removalPreview({ id }) {
    if (!observationOn()) return off();
    const r = await db('PartnerObservationRun').where({ id: String(id || '') }).first();
    if (!r) return fail('not_found', 404);
    const records = n((await db('PartnerObservationRecord').where({ runId: r.id }).count({ c: '*' }).first()).c);
    const aggregates = n((await db('PartnerObservationAggregate').where({ runId: r.id }).count({ c: '*' }).first()).c);
    const keyHeld = !!(await db('PartnerObservationRunKey').where({ runId: r.id }).first());
    return { status: 200, isTestData: true, runId: r.id, records, aggregates, keyHeld, deletes: false,
      note: 'Preview only. Destroying the key (complete or kill) makes the pseudonyms unlinkable; deleting records needs a retention period approved by counsel (BL-52).' };
  }

  // ── Approval (two people) ─────────────────────────────────────────────────
  const HANDLERS = {
    observation_run_approve: {
      async prepare(q, p) {
        if (!observationOn()) refuse('feature_disabled', 404);
        const where = observationEnvironment(env());
        if (!where.allowed) refuse('environment_not_allowed', 409, { environment: where.here });
        const r = await q('PartnerObservationRun').where({ id: String(p.runId || '') }).first();
        if (!r) refuse('not_found', 404);
        if (r.status !== 'draft') refuse('run_not_draft', 409, { runStatus: r.status });
        if (r.environment !== where.here) refuse('environment_not_allowed', 409);
        return { billingAccountId: null, payload: { runId: r.id }, summary: { title: `Approve observation run "${r.name}" (TEST, ${r.environment})`, run: runShape(r), productionAuthorised: false } };
      },
      async apply(trx, req, p, approver) {
        const r = await trx('PartnerObservationRun').where({ id: p.runId, status: 'draft' }).forUpdate().first();
        if (!r) refuse('run_not_draft', 409);
        if (r.createdBy === approver) refuse('maker_cannot_approve', 409);
        const at = now();
        await trx('PartnerObservationRun').where({ id: r.id }).update({ status: 'approved', requestId: req.id, approvedBy: approver, approvedAt: at, updatedAt: at });
        await trx('PartnerObservationRunKey').insert({ runId: r.id, key: randomBytes(32) });
        await audit(trx, { actor: approver, action: 'partner_observation_run_approved', target: r.id });
        return { refType: 'observation_run', refId: r.id };
      },
    },
    observation_run_resume: {
      async prepare(q, p) {
        if (!observationOn()) refuse('feature_disabled', 404);
        const r = await q('PartnerObservationRun').where({ id: String(p.runId || '') }).first();
        if (!r) refuse('not_found', 404);
        if (r.status !== 'paused') refuse('run_not_paused', 409, { runStatus: r.status });
        return { billingAccountId: null, payload: { runId: r.id }, summary: { title: `Resume observation run "${r.name}" (TEST)`, pausedAt: iso(r.pausedAt), pausedBy: r.pausedBy } };
      },
      async apply(trx, req, p, approver) {
        const done = await trx('PartnerObservationRun').where({ id: p.runId, status: 'paused' }).update({ status: 'approved', pausedAt: null, pausedBy: null, updatedAt: now() });
        if (!done) refuse('run_not_paused', 409);
        await audit(trx, { actor: approver, action: 'partner_observation_run_resumed', target: p.runId });
        return { refType: 'observation_run', refId: p.runId };
      },
    },
  };
  if (registerKinds) billing.registerRequestKinds(HANDLERS);

  return { createRun, runs, control, collect, reconcile, removalPreview, internals: { HANDLERS, READERS, hmac, mark } };
}
