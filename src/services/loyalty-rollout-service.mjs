// FitFlex Rewards (Loyalty) · opening Rewards at many gyms at once (owner, 2026-12-27: every onboarded gym may use
// Rewards; no gym-by-gym pilot). Used by scripts/loyalty-rollout.mjs. docs/loyalty-rollout.md.
//
// It adds no rule of its own: each gym is opened through loyaltyEnablementService.put, so the gym gate, the version check,
// the history (LoyaltyEvent) and the AuditLog row are the same as when an admin opens one gym.
//   - plan()    reads only. Every gym falls in one group:
//                 open       already on (left exactly as it is, also when stamps are paused or its categories differ)
//                 ready      never opened, and the gym can take check-ins now
//                 closed     an admin turned it off before: opened again only by name, never by openAll
//                 not_ready  the gym cannot take check-ins now (code says why)
//   - openAll() opens the `ready` gyms only, and only when their number is the one the person saw (`expected`).
//   - setOne()  opens or closes one gym by id.
// Turning Rewards on at a gym gives nobody anything: members see it only while the LOYALTY* switches are on and the gym
// has an approved, running campaign.
import { GYM_PURPOSES } from '../shared/gym-eligibility.mjs';

const fail = (error, status, extra = {}) => ({ error, status, ...extra });

export function createLoyaltyRolloutService({ db, gymGate, enablement }) {
  async function plan() {
    const [gyms, rows] = await Promise.all([
      db('Gym').select('id', 'name').orderBy([{ column: 'name' }, { column: 'id' }]),
      db('LoyaltyGymEnablement').select('gymId', 'enabled', 'version')]);
    const current = new Map(rows.map(r => [r.gymId, r]));
    const out = [];
    for (const g of gyms) {
      const row = current.get(g.id);
      const item = { gymId: g.id, name: g.name ?? null, version: row?.version ?? 0 };
      if (row?.enabled) { out.push({ ...item, group: 'open' }); continue; }
      const gate = await gymGate.check(g.id, GYM_PURPOSES.CHECKIN);
      if (!gate?.allowed) out.push({ ...item, group: 'not_ready', code: gate?.code ?? 'unavailable' });
      else out.push({ ...item, group: row ? 'closed' : 'ready' });
    }
    const counts = { open: 0, ready: 0, closed: 0, not_ready: 0 };
    for (const g of out) counts[g.group] += 1;
    return { gyms: out, counts };
  }

  async function openAll({ actor, allowedCategories, reason, expected }) {
    const before = await plan();
    const ready = before.gyms.filter(g => g.group === 'ready');
    if (!Number.isInteger(expected) || expected !== ready.length) return fail('count_changed', 409, { ready: ready.length });
    const opened = []; const failed = [];
    for (const g of ready) {
      // expectedVersion 0: a gym someone else opened or closed since the plan is left alone.
      const r = await enablement.put(g.gymId, { enabled: true, allowedCategories, reason, expectedVersion: g.version }, { userId: actor?.id });
      if (r.error) failed.push({ gymId: g.gymId, name: g.name, error: r.error, ...(r.code ? { code: r.code } : {}) });
      else opened.push({ gymId: g.gymId, name: g.name });
    }
    return { opened, failed };
  }

  async function setOne({ actor, gymId, enabled, allowedCategories, reason }) {
    const now = await enablement.get(gymId);
    if (now.error) return now;
    // Closing keeps the categories on record, so opening the gym again later starts from what it had.
    const kept = now.allowedCategories.length ? now.allowedCategories : ['direct'];
    if (!enabled && !now.enabled) return { ...now, unchanged: true };
    return enablement.put(gymId, { enabled, allowedCategories: enabled ? allowedCategories : kept, reason, expectedVersion: now.version }, { userId: actor?.id });
  }

  return { plan, openAll, setOne };
}
