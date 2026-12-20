// FitFlex Rewards (Loyalty) · M3 — reconciliation items: unresolved cases kept for investigation (D-R23 rule 6, D-R25).
// One open item per dedupe key (database unique index); a resolved item never changes. Shared by the stamp processor
// (M3), the enrolment service (M3) and the reconciler (M4).
import { randomUUID } from 'node:crypto';

export const newLoyaltyId = prefix => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

/**
 * Open an item unless an open one with the same dedupe key exists. → { id, created }
 * item: { kind, dedupeKey, campaignId?, gymId?, checkinId?, enrolmentId?, rewardId?, userId?, detail?, openedBy, runId? }
 */
export async function openItem(q, item, at = new Date()) {
  const id = newLoyaltyId('lri');
  const { rows } = await q.raw(`INSERT INTO "LoyaltyReconcileItem" (id, kind, "dedupeKey", "campaignId", "gymId", "checkinId", "enrolmentId",
      "rewardId", "userId", detail, "openedBy", "runId", "openedAt", "updatedAt")
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?)
    ON CONFLICT ("dedupeKey") WHERE status = 'open' DO NOTHING RETURNING id`,
  [id, item.kind, item.dedupeKey, item.campaignId ?? null, item.gymId ?? null, item.checkinId ?? null, item.enrolmentId ?? null,
    item.rewardId ?? null, item.userId ?? null, JSON.stringify(item.detail ?? {}), item.openedBy, item.runId ?? null, at, at]);
  if (rows.length) return { id: rows[0].id, created: true };
  const open = await q('LoyaltyReconcileItem').where({ dedupeKey: item.dedupeKey, status: 'open' }).first('id');
  return { id: open?.id ?? null, created: false };
}
