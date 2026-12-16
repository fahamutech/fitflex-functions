// Partner monetisation · P5b isolated usage observation (owner instruction P5b 2 §6–§8; decision P5B-D3).
//
// PRODUCTION OBSERVATION IS NOT AUTHORISED. A run collects only from an allowlisted, non-production environment
// (PARTNER_OBSERVATION_ENVIRONMENT must be listed in PARTNER_OBSERVATION_ENVIRONMENTS and is never "production"), only
// while PARTNER_USAGE_OBSERVATION is on (off by default), only between its approved start and end, and only for its
// approved sources and cohort.
//
// What a run can touch (P5b.1: through two dedicated, least-privilege database identities, never the application's):
//   reads   the five reliable sources (gym SMS, WhatsApp and promotional push messages, gym marketing campaigns, applied
//           vendor import rows) through the allowlisted views in schema partner_observation_src, as the SOURCE identity
//           (SELECT on those views only, read-only by default), in READ ONLY transactions with statement and lock
//           timeouts. SMS length comes from the view as septets / code units; message text never leaves the database
//   writes  PartnerObservationRecord only, as the STORE identity (INSERT on that table only). Every transaction is also
//           marked as observation, so the database refuses any write to charges, invoices, payment requests, credits,
//           packs, allocations, usage events, ratings, entitlements or subscriptions (partner_observation_guard) even
//           if an identity were misconfigured
//   Before every collection both identities are inspected (src/infra/partner-observation-roles.mjs) and the run refuses
//   if either can do more than its purpose. Mapping a gym or vendor to its billing account stays with the application
//   (a read of ownership, outside the observation transactions).
// What a record holds: an HMAC pseudonym of the billing account and of the source row (a new key per run, destroyed when
// the run ends), partner type, a coarse size band, the day, meter, quantity, outcome and estimated SMS segments.
// Never: ids, names, phone numbers, message text, member identities, credentials or raw provider payloads.
import { createHmac, randomBytes } from 'node:crypto';
import { createHash } from 'node:crypto';
import { partnerObservationOn, partnerObservationRemovalOn } from '../shared/feature-flags.mjs';
import { smsSegmentsFromUnits } from '../shared/partner-usage.mjs';
import { inspectIdentity, identityProblems } from '../infra/partner-observation-roles.mjs';
import { kekFromEnv, wrapRunKey, unwrapRunKey } from '../infra/observation-key-wrap.mjs';

export const OBSERVATION_SOURCES = Object.freeze(['comms.sms', 'comms.whatsapp', 'comms.push_promotional', 'comms.campaign', 'vendor.bulk_import_rows']);
const PARTNER_TYPES = ['gym', 'trainer', 'vendor'];
const DONE = ['sent', 'delivered', 'read'];
const DAY = 86_400_000;

/**
 * The database names observation may touch (P5b.1, review R-05): PARTNER_OBSERVATION_DATABASES, comma-separated. Nothing
 * set → none. A label alone cannot be trusted, so every identity's actual current_database() must be on this list.
 */
export function observationDatabases(env = process.env) {
  return String(env.PARTNER_OBSERVATION_DATABASES || '').split(',').map(s => s.trim()).filter(Boolean);
}

/** Where this server may observe. Nothing set → nowhere. "production" is never accepted in P5b. */
export function observationEnvironment(env = process.env) {
  const here = String(env.PARTNER_OBSERVATION_ENVIRONMENT || '').trim().toLowerCase();
  const allowed = String(env.PARTNER_OBSERVATION_ENVIRONMENTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!here || here === 'production' || !allowed.includes(here)) return { allowed: false, here: here || null, list: allowed };
  return { allowed: true, here, list: allowed };
}

export function createPartnerObservationService({ db, billing, plans, observationOn = partnerObservationOn, removalOn = partnerObservationRemovalOn, identities = () => null, env = () => process.env, now: clock = null, registerKinds = true }) {
  const now = () => (clock ? clock() : new Date());
  const { audit, run, refuse, fail, uid, iso, n, str } = billing.internals;
  const off = () => ({ error: 'feature_disabled', status: 404 });
  const hmac = (key, s) => createHmac('sha256', key).update(String(s)).digest('hex');

  const runShape = r => ({
    id: r.id, name: r.name, status: r.status, sources: r.sources, environment: r.environment, partnerTypes: r.partnerTypes, cohortSize: r.accountIds?.length ?? null,
    startsAt: iso(r.startsAt), endsAt: iso(r.endsAt), samplingBps: r.samplingBps, batchSize: r.batchSize, maxRowsPerCall: r.maxRowsPerCall, statementTimeoutMs: r.statementTimeoutMs,
    createdBy: r.createdBy, approvedBy: r.approvedBy ?? null, approvedAt: iso(r.approvedAt), pausedAt: iso(r.pausedAt), killedAt: iso(r.killedAt), killReason: r.killReason ?? null,
    completedAt: iso(r.completedAt), keyDestroyedAt: iso(r.keyDestroyedAt), cursor: r.cursor, removedAt: iso(r.removedAt), removalId: r.removalId ?? null, isTestData: true,
  });

  /** Mark a transaction as observation: the financial guard refuses any write to money or entitlement tables in it. */
  const mark = async (trx, { readOnly = false, timeoutMs = 5000 } = {}) => {
    if (readOnly) await trx.raw('SET TRANSACTION READ ONLY');
    await trx.raw(`SELECT set_config('fitflex.observation', 'on', true), set_config('statement_timeout', ?, true), set_config('lock_timeout', '1000', true)`, [String(timeoutMs)]);
  };

  const dbAllowed = async (q = db) => observationDatabases(env()).includes((await q.raw('SELECT current_database() AS d')).rows[0].d);

  /**
   * A run whose window has ended is completed and its key destroyed, without waiting for a person (review R-07), so
   * pseudonyms stop being linkable as soon as collection can no longer happen.
   */
  async function expireEnded() {
    const at = now();
    const due = await db('PartnerObservationRun').whereIn('status', ['approved', 'paused']).where('endsAt', '<', at).select('id');
    for (const { id } of due) {
      await run(async (trx) => {
        const done = await trx('PartnerObservationRun').where({ id }).whereIn('status', ['approved', 'paused']).where('endsAt', '<', at)
          .update({ status: 'completed', completedAt: at, completedBy: 'system:window_ended', keyDestroyedAt: at, updatedAt: at });
        if (!done) return;
        await trx('PartnerObservationRunKey').where({ runId: id }).del();
        await audit(trx, { actor: 'system', action: 'partner_observation_run_window_ended', target: id });
      });
    }
    return due.length;
  }

  // ── Runs ──────────────────────────────────────────────────────────────────
  async function createRun({ name, sources, partnerTypes, accountIds = null, startsAt, endsAt, samplingBps = 10000, batchSize = 500, maxRowsPerCall = 2000, statementTimeoutMs = 5000, actor }) {
    if (!observationOn()) return off();
    const where = observationEnvironment(env());
    if (!where.allowed) return fail('environment_not_allowed', 409, { environment: where.here, hint: 'Observation runs only in an allowlisted non-production environment. Production observation is not authorised.' });
    if (!(await dbAllowed())) return fail('observation_database_not_allowed', 409, { hint: 'List this isolated database in PARTNER_OBSERVATION_DATABASES. Production is never listed.' });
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
    await expireEnded();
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
  const V = 'partner_observation_src';
  const READERS = {
    'comms.sms': { table: `${V}.obs_comms_message`, time: 'updatedAt', where: q => q.where({ channel: 'sms' }).whereIn('status', [...DONE, 'failed']), cols: ['id', 'gymId', 'status', 'deliveredAt', 'updatedAt', 'smsUnits', 'smsEncoding'], subject: 'gym' },
    'comms.whatsapp': { table: `${V}.obs_comms_message`, time: 'updatedAt', where: q => q.where({ channel: 'whatsapp' }).whereIn('status', [...DONE, 'failed']), cols: ['id', 'gymId', 'status', 'deliveredAt', 'updatedAt'], subject: 'gym' },
    'comms.push_promotional': { table: `${V}.obs_comms_message`, time: 'updatedAt', where: q => q.where({ category: 'marketing' }).whereNotIn('channel', ['sms', 'whatsapp']).whereIn('status', [...DONE, 'failed']), cols: ['id', 'gymId', 'status', 'deliveredAt', 'updatedAt'], subject: 'gym' },
    'comms.campaign': { table: `${V}.obs_comms_campaign`, time: 'updatedAt', where: q => q.where({ category: 'marketing' }).whereNotNull('sentAt'), cols: ['id', 'gymId', 'updatedAt'], subject: 'gym' },
    'vendor.bulk_import_rows': { table: `${V}.obs_vendor_import_row`, time: 'appliedAt', where: q => q.where({ applyState: 'applied' }).whereNotNull('appliedAt'), cols: ['id', 'vendorId', 'appliedAt'], subject: 'vendor' },
  };
  const PARTNER_OF = { gym: 'gym', vendor: 'vendor' };

  /** A coarse size band (P5B-D3): gyms by member count, vendors by product count, read from aggregate views. */
  async function bandOf(q, subject, id) {
    try {
      if (subject === 'gym') {
        const c = n((await q(`${V}.obs_gym_size`).where({ gymId: id }).first('members90'))?.members90);
        return c < 50 ? 'small' : c < 300 ? 'medium' : 'large';
      }
      if (subject === 'vendor') {
        const c = n((await q(`${V}.obs_vendor_size`).where({ vendorId: id }).first('products'))?.products);
        return c < 20 ? 'small' : c < 200 ? 'medium' : 'large';
      }
    } catch { /* view missing in this environment */ }
    return 'unknown';
  }

  /** The two observation identities, inspected now. Refuses (never falls back to the application's connection). */
  let appUser = null;
  async function checkedIdentities() {
    const ids = identities();
    if (!ids?.source || !ids?.store) return { error: fail('observation_identities_missing', 409, { hint: 'Set PARTNER_OBSERVATION_SOURCE_DATABASE_URL and PARTNER_OBSERVATION_STORE_DATABASE_URL to the dedicated least-privilege identities (scripts/db/partner-observation-roles.mjs).' }) };
    if (!appUser) appUser = (await db.raw('SELECT current_user AS u')).rows[0].u;
    const allowedDbs = observationDatabases(env());
    const names = {};
    for (const [kind, q] of [['application', db], ['source', ids.source], ['store', ids.store]]) names[kind] = (await q.raw('SELECT current_database() AS d')).rows[0].d;
    if (new Set(Object.values(names)).size !== 1) return { error: fail('observation_database_mismatch', 409, { databases: names }) };
    if (!allowedDbs.includes(names.application)) return { error: fail('observation_database_not_allowed', 409, { database: names.application, hint: 'List this isolated database in PARTNER_OBSERVATION_DATABASES. Production is never listed.' }) };
    const problems = {};
    for (const kind of ['source', 'store']) {
      const p = identityProblems(kind, await inspectIdentity(ids[kind]), { appUser });
      if (p.length) problems[kind] = p;
    }
    if (Object.keys(problems).length) return { error: fail('observation_identity_unsafe', 409, { problems }) };
    return { source: ids.source, store: ids.store };
  }

  /** Which billing account a gym or vendor belongs to: the application's own read of ownership (no source data). */
  async function accountOf(subject, sid) {
    const subjectId = subject === 'gym' ? await plans.billingOwnerOfGym(sid).catch(() => null) : sid;
    return subjectId ? (await db('PartnerBillingAccount').where({ subjectId }).first('id'))?.id ?? null : null;
  }

  /**
   * Collect one bounded batch for an approved run. Reads in READ ONLY observation transactions; writes only observation
   * records, in an observation transaction. Idempotent: a row seen twice is one record. Returns what it did.
   */
  /*
   * P5b.1 rehearsal finding: the cursor was the last row's time alone, so rows sharing that time across a batch boundary
   * were never read. It is now a keyset (time to the millisecond, id): `cursor[meterKey]` keeps the time (as before) and
   * `cursor[meterKey + '#id']` the last id. Reads continue strictly after the pair; reconciliation counts up to the pair.
   * A cursor without an id (written before this change) falls back to the time alone.
   */
  const TRUNC = "date_trunc('milliseconds', ??)";
  const afterCursor = (q, rd, time, lastId) => (lastId == null ? q.where(rd.time, '>', time) : q.whereRaw(`(${TRUNC}, ??) > (?::timestamptz, ?)`, [rd.time, 'id', time, String(lastId)]));
  const upToCursor = (q, rd, time, lastId) => (lastId == null ? q.where(rd.time, '<=', time) : q.whereRaw(`(${TRUNC}, ??) <= (?::timestamptz, ?)`, [rd.time, 'id', time, String(lastId)]));

  async function collect({ id, at = now() }) {
    if (!observationOn()) return off();
    const where = observationEnvironment(env());
    if (!where.allowed) return fail('environment_not_allowed', 409, { environment: where.here });
    await expireEnded();
    const r = await db('PartnerObservationRun').where({ id: String(id || '') }).first();
    if (!r) return fail('not_found', 404);
    if (r.environment !== where.here) return fail('environment_not_allowed', 409, { environment: where.here, runEnvironment: r.environment });
    if (r.status !== 'approved') return fail('run_not_active', 409, { runStatus: r.status });
    if (at < new Date(r.startsAt) || at > new Date(r.endsAt)) return fail('outside_window', 409, { startsAt: iso(r.startsAt), endsAt: iso(r.endsAt) });
    const keyRow = await db('PartnerObservationRunKey').where({ runId: r.id }).first();
    if (!keyRow) return fail('key_destroyed', 409);
    // R-07: the run key is stored wrapped; it is unwrapped in memory only, with the key-encryption key from the secret store.
    const opened = unwrapRunKey(keyRow.key, kekFromEnv());
    if (opened.error) return fail(opened.error, 409);
    const key = opened.key;
    const ids = await checkedIdentities();
    if (ids.error) return ids.error;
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
      const { rows, bands } = await ids.source.transaction(async (trx) => {
        await mark(trx, { readOnly: true, timeoutMs: r.statementTimeoutMs });
        const rowsRead = await afterCursor(rd.where(trx(rd.table)), rd, from, cursor[`${meterKey}#id`]).where(rd.time, '<=', new Date(Math.min(at.getTime(), new Date(r.endsAt).getTime())))
          .orderByRaw(`${TRUNC}, ??`, [rd.time, 'id']).limit(limit).select(rd.cols);
        const bnd = new Map();
        for (const row of rowsRead) {
          const sid = rd.subject === 'gym' ? row.gymId : row.vendorId;
          if (!bnd.has(sid)) bnd.set(sid, await bandOf(trx, rd.subject, sid));
        }
        return { rows: rowsRead, bands: bnd };
      });
      const owners = new Map();
      for (const sid of bands.keys()) owners.set(sid, await accountOf(rd.subject, sid));
      const recs = [];
      for (const row of rows) {
        const sid = rd.subject === 'gym' ? row.gymId : row.vendorId;
        const account = owners.get(sid);
        if (!account) { out.skipped += 1; continue; }
        if (r.accountIds && !r.accountIds.includes(account)) { out.outOfCohort += 1; continue; }
        const pseudo = hmac(key, `account:${account}`);
        if (r.samplingBps < 10000 && (parseInt(pseudo.slice(0, 8), 16) % 10000) >= r.samplingBps) { out.sampledOut += 1; continue; }
        const failed = row.status === 'failed';
        const segments = meterKey === 'comms.sms' ? smsSegmentsFromUnits({ units: row.smsUnits, encoding: row.smsEncoding }) : null;
        recs.push({
          runId: r.id, meterKey, rowKey: hmac(key, `${meterKey}:${row.id}:${failed ? 'failed' : row.deliveredAt ? 'delivered' : 'accepted'}`), pseudoAccount: pseudo,
          partnerType: PARTNER_OF[rd.subject], sizeBand: bands.get(sid) || 'unknown', day: new Date(row[rd.time]).toISOString().slice(0, 10), quantity: 1,
          outcome: failed ? 'failed' : row.deliveredAt ? 'delivered' : 'accepted',
          providerUnits: segments ? segments.segments : null, providerUnitsBasis: segments ? segments.basis : null,
        });
      }
      const inserted = recs.length ? await ids.store.transaction(async (trx) => {
        await mark(trx, { timeoutMs: r.statementTimeoutMs });
        return trx('PartnerObservationRecord').insert(recs).onConflict(['runId', 'rowKey']).ignore().returning('id');
      }) : [];
      out.read += rows.length; out.recorded += inserted.length; out.repeat += recs.length - inserted.length; budget -= rows.length;
      out.bySource[meterKey] = { read: rows.length, recorded: inserted.length };
      if (rows.length) { const last = rows[rows.length - 1]; cursor[meterKey] = new Date(last[rd.time]).toISOString(); cursor[`${meterKey}#id`] = String(last.id); }
    }
    await db('PartnerObservationRun').where({ id: r.id, status: 'approved' }).update({ cursor, updatedAt: now() });
    return { status: 200, isTestData: true, runId: r.id, ...out };
  }

  /** Records per source and day against the source rows in the same window (read-only): what was missed or extra. */
  async function reconcile({ id }) {
    if (!observationOn()) return off();
    const r = await db('PartnerObservationRun').where({ id: String(id || '') }).first();
    if (!r) return fail('not_found', 404);
    const ids = await checkedIdentities();
    if (ids.error) return ids.error;
    const rows = [];
    for (const meterKey of r.sources) {
      const rd = READERS[meterKey];
      const until = r.cursor?.[meterKey] ? new Date(r.cursor[meterKey]) : new Date(r.startsAt);
      const source = await ids.source.transaction(async (trx) => {
        await mark(trx, { readOnly: true, timeoutMs: r.statementTimeoutMs });
        const lastId = r.cursor?.[meterKey] ? r.cursor[`${meterKey}#id`] : null;
        return n((await upToCursor(rd.where(trx(rd.table)).where(rd.time, '>', new Date(r.startsAt)), rd, until, lastId).count({ c: '*' }).first()).c);
      });
      const observed = n((await db('PartnerObservationRecord').where({ runId: r.id, meterKey }).count({ c: '*' }).first()).c);
      rows.push({ meterKey, sourceRowsReadWindow: source, observedRecords: observed, readUntil: iso(until),
        note: r.accountIds || r.samplingBps < 10000 ? 'Cohort and sampling make fewer records than source rows expected.' : 'Rows without a billing owner are skipped; a difference beyond those is an error.' });
    }
    return { status: 200, isTestData: true, runId: r.id, rows };
  }

  // ── Controlled removal (P5b.1 §4; PARTNER_OBSERVATION_REMOVAL, off) ───────
  // Only an ENDED run (completed or killed: its key is already destroyed) in an allowlisted non-production environment.
  // Removes the run's observation records and aggregates (and its key, if somehow still held); keeps the run row, the
  // removal record and the audit trail as evidence. Never touches a financial or entitlement table (the transaction is
  // observation-marked) and never runs while a legal hold covers observation data. The manifest is a SHA-256 CHECKSUM of
  // the removed row keys: proof of what was removed, NOT an archive; nothing removed can be restored from it.
  const OBS_CATEGORIES = ['observation_records', 'aggregate_statistics'];
  async function removalState(q, r) {
    const records = n((await q('PartnerObservationRecord').where({ runId: r.id }).count({ c: '*' }).first()).c);
    const aggregates = n((await q('PartnerObservationAggregate').where({ runId: r.id }).count({ c: '*' }).first()).c);
    const keyHeld = !!(await q('PartnerObservationRunKey').where({ runId: r.id }).first());
    const holds = await q('PartnerLegalHold').whereNull('releasedAt').where(b => b.whereNull('category').orWhereIn('category', OBS_CATEGORIES)).select('id', 'category', 'billingAccountId', 'reasonCode');
    const blockers = [];
    const where = observationEnvironment(env());
    if (!removalOn()) blockers.push('removal_switch_off');
    if (!where.allowed) blockers.push('environment_not_allowed');
    else if (r.environment !== where.here) blockers.push('run_from_another_environment');
    if (!(await dbAllowed(q))) blockers.push('database_not_allowed');
    if (!['completed', 'killed'].includes(r.status)) blockers.push('run_not_ended');
    if (r.removedAt) blockers.push('already_removed');
    // An account-level hold cannot be matched to pseudonyms once the run's key is destroyed, so any hold that covers
    // observation data blocks removal until it is released.
    if (holds.length) blockers.push('legal_hold');
    const pending = await q('PartnerFinancialRequest').where({ kind: 'observation_removal', status: 'pending' }).whereRaw(`payload->>'runId' = ?`, [r.id]).first('id');
    return { records, aggregates, keyHeld, holds: holds.map(h => ({ id: h.id, category: h.category ?? null, accountLevel: !!h.billingAccountId, reasonCode: h.reasonCode })), blockers, pendingRequestId: pending?.id ?? null };
  }

  /** What removing a run's observations would cover, and whether it may be requested now (read-only). */
  async function removalPreview({ id }) {
    if (!observationOn()) return off();
    const r = await db('PartnerObservationRun').where({ id: String(id || '') }).first();
    if (!r) return fail('not_found', 404);
    const st = await removalState(db, r);
    const done = r.removalId ? await db('PartnerObservationRemoval').where({ id: r.removalId }).first() : null;
    return { status: 200, isTestData: true, runId: r.id, runStatus: r.status, records: st.records, aggregates: st.aggregates, keyHeld: st.keyHeld,
      legalHolds: st.holds, blockers: st.blockers, eligible: !st.blockers.length && !st.pendingRequestId, pendingRequestId: st.pendingRequestId,
      removal: done ? removalShape(done) : null, productionDeletionAuthorised: false, deletes: false,
      keeps: ['the run row (name, dates, limits, approvals)', 'the removal record and its checksum manifest', 'audit entries'],
      note: 'Preview only. Removal is a two-person request (observation_removal). The manifest is a checksum of the removed row keys, not an archive.' };
  }
  const removalShape = x => ({ id: x.id, runId: x.runId, requestId: x.requestId, environment: x.environment, status: x.status, preview: x.preview, manifestSha256: x.manifestSha256 ?? null,
    manifestIsArchive: false, removedRecords: x.removedRecords ?? null, removedAggregates: x.removedAggregates ?? null, keyRemoved: x.keyRemoved ?? null, verification: x.verification ?? null,
    requestedBy: x.requestedBy, approvedBy: x.approvedBy, createdAt: iso(x.createdAt), completedAt: iso(x.completedAt), isTestData: true });

  async function removals() {
    if (!observationOn()) return off();
    return { status: 200, isTestData: true, removalOn: removalOn(), rows: (await db('PartnerObservationRemoval').orderBy('createdAt', 'desc').limit(100)).map(removalShape) };
  }

  /** Re-check a completed removal now: nothing of the run may be left in the observation store (read-only). */
  async function verifyRemoval({ id }) {
    if (!observationOn()) return off();
    const x = await db('PartnerObservationRemoval').where({ id: String(id || '') }).first();
    if (!x) return fail('not_found', 404);
    const left = { records: n((await db('PartnerObservationRecord').where({ runId: x.runId }).count({ c: '*' }).first()).c),
      aggregates: n((await db('PartnerObservationAggregate').where({ runId: x.runId }).count({ c: '*' }).first()).c),
      keyHeld: !!(await db('PartnerObservationRunKey').where({ runId: x.runId }).first()) };
    return { status: 200, isTestData: true, removal: removalShape(x), checkedAt: iso(now()), left, verified: x.status === 'completed' && !left.records && !left.aggregates && !left.keyHeld };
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
        if (!(await dbAllowed(q))) refuse('observation_database_not_allowed', 409);
        return { billingAccountId: null, payload: { runId: r.id }, summary: { title: `Approve observation run "${r.name}" (TEST, ${r.environment})`, run: runShape(r), productionAuthorised: false } };
      },
      async apply(trx, req, p, approver) {
        const r = await trx('PartnerObservationRun').where({ id: p.runId, status: 'draft' }).forUpdate().first();
        if (!r) refuse('run_not_draft', 409);
        if (r.createdBy === approver) refuse('maker_cannot_approve', 409);
        const at = now();
        await trx('PartnerObservationRun').where({ id: r.id }).update({ status: 'approved', requestId: req.id, approvedBy: approver, approvedAt: at, updatedAt: at });
        // R-07: a new random key per run, stored only wrapped by the key-encryption key (refused without one).
        const kek = kekFromEnv();
        if (!kek) refuse('key_store_unavailable', 409);
        await trx('PartnerObservationRunKey').insert({ runId: r.id, key: wrapRunKey(randomBytes(32), kek) });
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
    observation_removal: {
      async prepare(q, p) {
        if (!observationOn()) refuse('feature_disabled', 404);
        const r = await q('PartnerObservationRun').where({ id: String(p.runId || '') }).first();
        if (!r) refuse('not_found', 404);
        const st = await removalState(q, r);
        if (st.blockers.length) refuse('removal_not_allowed', 409, { blockers: st.blockers });
        // A second pending request is harmless: whichever is approved first removes; the other then finds already_removed.
        const preview = { records: st.records, aggregates: st.aggregates, keyHeld: st.keyHeld };
        return { billingAccountId: null, payload: { runId: r.id, preview },
          summary: { title: `Remove the observations of run "${r.name}" (TEST, ${r.environment})`, ...preview, keeps: 'run row, removal record with a checksum manifest (not an archive), audit', productionDeletionAuthorised: false } };
      },
      async apply(trx, req, p, approver) {
        const r = await trx('PartnerObservationRun').where({ id: p.runId }).forUpdate().first();
        if (!r) refuse('not_found', 404);
        const st = await removalState(trx, r);
        if (st.blockers.length) refuse('removal_not_allowed', 409, { blockers: st.blockers });
        const rid = uid('pobx');
        const at = now();
        await trx('PartnerObservationRemoval').insert({ id: rid, runId: r.id, requestId: req.id, environment: r.environment, status: 'in_progress', preview: p.preview,
          requestedBy: req.requestedBy, approvedBy: approver, createdAt: at });
        // A checksum of exactly what is removed (row keys and aggregate ids, sorted). Not an archive.
        const keys = (await trx('PartnerObservationRecord').where({ runId: r.id }).orderBy('rowKey').pluck('rowKey')).map(k => `r:${k}`);
        const aggs = (await trx('PartnerObservationAggregate').where({ runId: r.id }).orderBy('id').pluck('id')).map(k => `a:${k}`);
        const manifestSha256 = createHash('sha256').update([...keys, ...aggs].join('\n')).digest('hex');
        // Observation-marked (no financial or entitlement write can happen here) and scoped to this removal and run.
        await trx.raw(`SELECT set_config('fitflex.observation', 'on', true), set_config('fitflex.observation_removal', ?, true)`, [`${rid}:${r.id}`]);
        const removedRecords = await trx('PartnerObservationRecord').where({ runId: r.id }).del();
        const removedAggregates = await trx('PartnerObservationAggregate').where({ runId: r.id }).del();
        const keyRemoved = (await trx('PartnerObservationRunKey').where({ runId: r.id }).del()) > 0;
        await trx.raw(`SELECT set_config('fitflex.observation_removal', '', true), set_config('fitflex.observation', '', true)`);
        const left = { records: n((await trx('PartnerObservationRecord').where({ runId: r.id }).count({ c: '*' }).first()).c),
          aggregates: n((await trx('PartnerObservationAggregate').where({ runId: r.id }).count({ c: '*' }).first()).c) };
        if (left.records || left.aggregates) refuse('removal_incomplete', 500, left);
        await trx('PartnerObservationRemoval').where({ id: rid }).update({ status: 'completed', manifestSha256, removedRecords, removedAggregates, keyRemoved, completedAt: now(),
          verification: { ...left, keyHeld: false, checkedAt: iso(now()), expected: p.preview } });
        await trx('PartnerObservationRun').where({ id: r.id }).update({ removedAt: at, removalId: rid, cursor: {}, updatedAt: at });
        await audit(trx, { actor: approver, action: 'partner_observation_removed', target: r.id, after: { removalId: rid, removedRecords, removedAggregates, keyRemoved, manifestSha256 } });
        return { refType: 'observation_removal', refId: rid };
      },
    },
  };
  if (registerKinds) billing.registerRequestKinds(HANDLERS);

  return { createRun, runs, control, collect, reconcile, removalPreview, removals, verifyRemoval, expireEnded, internals: { HANDLERS, READERS, hmac, mark, checkedIdentities } };
}
