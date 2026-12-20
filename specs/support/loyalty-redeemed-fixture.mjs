// Spec fixture (M6a): mark a reward redeemed the way the database now requires — with one effective LoyaltyRedemption as
// evidence (D-R47/D-R51). Synthetic hashes and references only; for isolated CI databases.
import { randomBytes, randomUUID } from 'node:crypto';

const id = p => `${p}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
const REF = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** Redeem `where` (a LoyaltyReward filter, e.g. { id } or { enrolmentId }) at `at` by `by`. Runs in one transaction. */
export async function markRedeemed(db, where, { at = new Date(), by = 'spec_staff' } = {}) {
  return db.transaction(async (trx) => {
    const r = await trx('LoyaltyReward').where(where).forUpdate().first();
    const cred = id('lrc'); const val = id('lrv');
    const t = new Date(at);
    await trx('LoyaltyRedemptionCredential').insert({ id: cred, rewardId: r.id, gymId: r.gymId, userId: r.userId, tokenHash: randomBytes(32).toString('hex'),
      codeHash: randomBytes(32).toString('hex'), codeKeyId: 'spec', status: 'consumed', issuedAt: new Date(+t - 60_000), expiresAt: new Date(+t + 240_000), endedAt: t });
    await trx('LoyaltyRedemptionValidation').insert({ id: val, rewardId: r.id, credentialId: cred, gymId: r.gymId, staffId: by, staffRole: 'staff',
      validatedAt: new Date(+t - 30_000), expiresAt: new Date(+t + 90_000), consumedAt: t });
    const bytes = randomBytes(6);
    await trx('LoyaltyRedemption').insert({ id: id('lrd'), rewardId: r.id, credentialId: cred, validationId: val, campaignId: r.campaignId, gymId: r.gymId, userId: r.userId,
      confirmedBy: by, confirmedRole: 'staff', reference: `FFR-${[...bytes].map(b => REF[b % REF.length]).join('')}`, idempotencyKey: id('spec'),
      rewardSnapshot: JSON.stringify(r.rewardSnapshot ?? {}), confirmedAt: t, correctionWindowEndsAt: new Date(+t + 15 * 60_000) });
    return trx('LoyaltyReward').where({ id: r.id }).update({ status: 'redeemed', redeemedAt: t, redeemedBy: by });
  });
}
