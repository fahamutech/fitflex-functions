// FitFlex Rewards (Loyalty) · M1 — which gyms FitFlex lets run a loyalty programme, and with which member categories.
// Admin only (ACL `loyalty`). docs/loyalty-m1-foundation.md §6.
//
// - A gym is off until an admin turns it on, or loyalty-auto-enable-service does for an approved partner (no row = off).
//   Turning it on needs the gym to be able to take check-ins now (the gym gate, purpose `checkin`); turning it off is
//   always allowed.
// - allowedCategories is FitFlex's ceiling for the gym (D-R01): `direct` always; `platform_pass` / `sponsored` only while
//   their LOYALTY_* env switch is on; `trainer` never. A gym's campaigns can narrow it, never widen it.
// - stampsEnabled pauses stamp collection at the gym. Visits made while paused never earn later (the history below is
//   what the stamp processor reads; §3.2).
// - Every change writes the current row, one LoyaltyEvent (append-only history, with the full snapshot) and one AuditLog
//   row, in one transaction. A change with nothing different writes nothing.
// - Optimistic concurrency: `expectedVersion` (when given) must match; two first-time enables race on the primary key and
//   the loser gets 409 version_conflict.
// Turning a gym off does not touch any campaign, enrolment, stamp or reward (none exist before M2; later milestones
// define what a disabled gym means for a running programme: see the doc §8).
import { randomUUID } from 'node:crypto';
import { GYM_PURPOSES } from '../shared/gym-eligibility.mjs';
import { LOYALTY_CATEGORIES, platformCategories } from '../shared/loyalty-rules.mjs';

const fail = (error, status, extra = {}) => ({ error, status, ...extra });
const plain = row => (row ? JSON.parse(JSON.stringify(row)) : null);
const HISTORY_LIMIT = 20;

export function createLoyaltyEnablementService({ db, gymGate, flags, now = () => new Date() }) {
  const view = (gym, row, history) => {
    const env = flags();
    return {
      gymId: gym.id,
      gymName: gym.name ?? null,
      enabled: Boolean(row?.enabled),
      stampsEnabled: row ? Boolean(row.stampsEnabled) : false,
      allowedCategories: row ? row.allowedCategories : [],
      version: row?.version ?? 0,
      updatedAt: row?.updatedAt ? new Date(row.updatedAt).toISOString() : null,
      updatedBy: row?.updatedBy ?? null,
      reason: row?.reason ?? null,
      // What FitFlex could allow here right now (the env switches), so the admin screen can explain a refusal.
      platformCategories: platformCategories(env),
      history: history.map(e => ({
        at: new Date(e.at).toISOString(), from: e.fromState, to: e.toState, actorId: e.actorId, reason: e.reason, data: e.data,
      })),
    };
  };

  async function load(gymId, q = db) {
    const gym = plain(await q('Gym').where({ id: gymId }).first('id', 'name', 'status'));
    if (!gym) return null;
    const row = plain(await q('LoyaltyGymEnablement').where({ gymId }).first());
    const history = (await q('LoyaltyEvent').where({ entityType: 'enablement', entityId: gymId })
      .orderBy([{ column: 'at', order: 'desc' }, { column: 'id', order: 'desc' }]).limit(HISTORY_LIMIT)).map(plain);
    return { gym, row, history };
  }

  async function get(gymId) {
    if (typeof gymId !== 'string' || !gymId.trim() || gymId.length > 100) return fail('invalid_gym_id', 400);
    const found = await load(gymId);
    if (!found) return fail('gym_not_found', 404);
    return view(found.gym, found.row, found.history);
  }

  function validate(body) {
    const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const fields = [];
    const out = {};
    if (typeof b.enabled !== 'boolean') fields.push({ path: 'enabled', code: 'required_boolean' });
    else out.enabled = b.enabled;
    if (b.stampsEnabled !== undefined && typeof b.stampsEnabled !== 'boolean') fields.push({ path: 'stampsEnabled', code: 'invalid' });
    else out.stampsEnabled = b.stampsEnabled ?? true;
    const cats = b.allowedCategories ?? ['direct'];
    if (!Array.isArray(cats) || !cats.length || cats.some(c => typeof c !== 'string' || !LOYALTY_CATEGORIES.includes(c))) {
      fields.push({ path: 'allowedCategories', code: 'invalid' });
    } else if (cats.includes('trainer')) {
      fields.push({ path: 'allowedCategories', code: 'trainer_excluded' });
    } else {
      out.allowedCategories = [...new Set(cats)].sort();
    }
    const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
    if (reason.length < 3 || reason.length > 500) fields.push({ path: 'reason', code: reason ? 'length' : 'required' });
    else out.reason = reason;
    if (b.expectedVersion !== undefined && (!Number.isInteger(b.expectedVersion) || b.expectedVersion < 0)) fields.push({ path: 'expectedVersion', code: 'invalid' });
    else out.expectedVersion = b.expectedVersion;
    return fields.length ? fail('validation_failed', 422, { fields }) : { values: out };
  }

  async function put(gymId, body, actor) {
    if (typeof gymId !== 'string' || !gymId.trim() || gymId.length > 100) return fail('invalid_gym_id', 400);
    const v = validate(body);
    if (v.error) return v;
    const want = v.values;
    // FitFlex's financial eligibility ceiling: a category without its env switch cannot be allowed (D-R01).
    const ceiling = new Set(platformCategories(flags()));
    const blocked = (want.allowedCategories || []).filter(c => !ceiling.has(c));
    if (blocked.length) return fail('category_not_available', 422, { categories: blocked });

    const gymRow = await db('Gym').where({ id: gymId }).first('id', 'name', 'status');
    if (!gymRow) return fail('gym_not_found', 404);
    if (want.enabled) {
      const gate = await gymGate.check(gymId, GYM_PURPOSES.CHECKIN);
      if (!gate?.allowed) return fail('gym_not_eligible', 409, { code: gate?.code ?? 'unavailable' });
    }

    const at = now();
    const actorId = actor?.userId ?? actor?.sub ?? actor?.id ?? null;
    if (!actorId) return fail('unauthorized', 401);
    try {
      return await db.transaction(async (trx) => {
        const cur = plain(await trx('LoyaltyGymEnablement').where({ gymId }).forUpdate().first());
        if (want.expectedVersion !== undefined && want.expectedVersion !== (cur?.version ?? 0)) {
          return fail('version_conflict', 409, { version: cur?.version ?? 0 });
        }
        const next = { enabled: want.enabled, stampsEnabled: want.stampsEnabled, allowedCategories: want.allowedCategories };
        const before = cur ? { enabled: cur.enabled, stampsEnabled: cur.stampsEnabled, allowedCategories: [...cur.allowedCategories].sort() } : null;
        if (before && JSON.stringify(before) === JSON.stringify(next)) {
          const found = await load(gymId, trx);
          return { ...view(found.gym, found.row, found.history), unchanged: true };
        }
        if (cur) {
          await trx('LoyaltyGymEnablement').where({ gymId, version: cur.version }).update({
            ...next, version: cur.version + 1, updatedBy: actorId, reason: want.reason, updatedAt: at,
          });
        } else {
          await trx('LoyaltyGymEnablement').insert({ gymId, ...next, version: 1, updatedBy: actorId, reason: want.reason, createdAt: at, updatedAt: at });
        }
        const fromState = cur ? (cur.enabled ? 'enabled' : 'disabled') : null;
        const toState = next.enabled ? 'enabled' : 'disabled';
        await trx('LoyaltyEvent').insert({
          id: `lev_${randomUUID().replace(/-/g, '').slice(0, 16)}`, entityType: 'enablement', entityId: gymId, gymId,
          fromState, toState, actorId, actorRole: actor?.system === true ? 'system' : 'admin', reason: want.reason, data: JSON.stringify(next), at,
        });
        await trx('AuditLog').insert({
          id: `aud_${randomUUID().slice(0, 12)}`, at, actor: actorId, action: 'loyalty.gym_enablement_changed', target: gymId,
          before: before ? JSON.stringify(before) : null, after: JSON.stringify(next), reason: want.reason,
        });
        const found = await load(gymId, trx);
        return view(found.gym, found.row, found.history);
      });
    } catch (err) {
      // Two first-time enables at once: the primary key refuses the second.
      if (err?.code === '23505') return fail('version_conflict', 409);
      throw err;
    }
  }

  return { get, put };
}
