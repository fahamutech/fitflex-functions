// FitFlex Rewards local UAT seeds · shared isolation checks and clean-up (used by rewards-m6c-demo.mjs and
// rewards-m5b-demo.mjs). Instructions: scripts/uat/README-rewards-demo.md.
//
// openIsolatedDb() refuses unless FITFLEX_USE_CI_DB=1, DATABASE_URL_CI points at a database server on this machine, the
// database is named fitflex_ci_* or fitflex_uat_*, and NODE_ENV is not production. It never reads DATABASE_URL (the live
// one) and never prints a connection string.

export const refuse = (why) => { console.error(`refused: ${why}`); process.exit(1); };

/** Checks the environment, then connects. → { db, name } */
export async function openIsolatedDb({ needed = [], needKeys = false } = {}) {
  if (process.env.NODE_ENV === 'production') refuse('NODE_ENV is production');
  if (process.env.FITFLEX_USE_CI_DB !== '1' || !process.env.DATABASE_URL_CI) refuse('set FITFLEX_USE_CI_DB=1 and DATABASE_URL_CI to an isolated local database');
  let host = '';
  try { host = new URL(process.env.DATABASE_URL_CI).hostname; } catch { refuse('DATABASE_URL_CI is not a URL'); }
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) refuse('the database server must be on this machine (localhost)');
  const missing = needed.filter(f => process.env[f] !== 'true');
  if (missing.length) refuse(`turn on ${missing.join(', ')} (local only)`);
  if (needKeys && !process.env.LOYALTY_CODE_HMAC_KEYS) refuse('set LOYALTY_CODE_HMAC_KEYS to a throw-away local key (keyId:secret)');
  const { db } = await import('../../src/infra/knex-store.mjs');
  const name = (await db.raw('select current_database() as n')).rows[0].n;
  if (!/^fitflex_(ci|uat)_/.test(name)) { await db.destroy(); refuse(`database ${name} is not an isolated fitflex_ci_* / fitflex_uat_* one`); }
  return { db, name };
}

/**
 * Removes everything one seed run made (its gyms and people, and every Rewards row that hangs off them). Local isolated
 * database only (checked by openIsolatedDb): the append-only guards are bypassed inside this one transaction, exactly
 * as the specs' teardown does. The programme activation and platform rows are left: other runs may rely on them.
 */
export async function removeDemo(db, { gyms, users }) {
  const has = t => db.schema.hasTable(t);
  await db.transaction(async (trx) => {
    await trx.raw('SET LOCAL session_replication_role = replica');
    const c = trx('LoyaltyCampaign').whereIn('gymId', gyms).select('id');
    const rw = trx('LoyaltyReward').whereIn('gymId', gyms).select('id');
    const ks = trx('LoyaltyRedemptionCase').whereIn('rewardId', rw).select('id');
    for (const t of ['LoyaltyRedemptionCaseAction', 'LoyaltyRedemptionCaseNote', 'LoyaltyRedemptionCaseSubmission']) await trx(t).whereIn('caseId', ks).del();
    await trx('LoyaltyRedemptionCorrection').whereIn('rewardId', rw).del();
    await trx('LoyaltyRedemptionCase').whereIn('rewardId', rw).del();
    await trx('LoyaltyRedemption').whereIn('rewardId', rw).del();
    // M6d: fulfilment evidence (resolutions and duplicates before the incidents they point at).
    if (await has('LoyaltyFulfilmentResolution')) {
      await trx('LoyaltyFulfilmentResolution').whereIn('exceptionId', trx('LoyaltyFulfilmentException').whereIn('rewardId', rw).select('id')).del();
    }
    if (await has('LoyaltyFulfilmentSignal')) await trx('LoyaltyFulfilmentSignal').whereIn('gymId', gyms).orWhereIn('rewardId', rw).orWhereIn('campaignId', c).del();
    if (await has('LoyaltyFulfilmentException')) {
      if (await db.schema.hasColumn('LoyaltyFulfilmentException', 'duplicateOf')) await trx('LoyaltyFulfilmentException').whereIn('rewardId', rw).whereNotNull('duplicateOf').del();
      await trx('LoyaltyFulfilmentException').whereIn('rewardId', rw).del();
    }
    for (const t of ['LoyaltyRedemptionValidation', 'LoyaltyRedemptionCredential', 'LoyaltyRewardExpiryAdjustment', 'LoyaltyRewardReview']) await trx(t).whereIn('rewardId', rw).del();
    await trx('LoyaltyRedemptionAttempt').whereIn('gymId', gyms).del();
    await trx('LoyaltyRedemptionInterruption').whereIn('gymId', gyms).orWhereIn('campaignId', c).orWhereIn('rewardId', rw).del();
    await trx('LoyaltyReconcileItem').whereIn('gymId', gyms).orWhereIn('userId', users).del();
    for (const t of ['LoyaltyCompletion', 'LoyaltyStampDayClaim', 'LoyaltyStampEntry', 'LoyaltyReward']) await trx(t).whereIn('gymId', gyms).del();
    for (const t of ['LoyaltyEnrolmentAttempt', 'LoyaltyEnrolment', 'LoyaltyCampaignTerms']) await trx(t).whereIn('campaignId', c).del();
    await trx('LoyaltyEvent').whereIn('gymId', gyms).del();
    const ids = (await c).map(r => r.id);
    await trx('LoyaltyCampaign').whereIn('id', ids).update({ finaliseRunId: null, finalisedAt: null });
    await trx('LoyaltyReconcileRun').whereIn('campaignId', ids).orWhereIn('gymId', gyms).del();
    await trx('LoyaltyCampaign').whereIn('id', ids).del();
    await trx('LoyaltyGymEnablement').whereIn('gymId', gyms).del();
    await trx('Checkin').whereIn('gymId', gyms).orWhereIn('memberId', users).del();
    await trx('Subscription').whereIn('memberId', users).del();
    await trx('AuditLog').where('action', 'like', 'loyalty.%').whereIn('actor', users).del();
    await trx('User').whereIn('id', users).del();
    await trx('Gym').whereIn('id', gyms).del();
  });
}

/** Clean-up mode shared by the seeds: refuses a file seeded in another database. */
export async function cleanupFrom(out, label) {
  const fs = await import('node:fs');
  const { db, name } = await openIsolatedDb();
  const seeded = JSON.parse(fs.readFileSync(out, 'utf8'));
  if (seeded.database !== name) { await db.destroy(); refuse(`the output file was seeded in ${seeded.database}, not ${name}`); }
  await removeDemo(db, seeded.made);
  console.log(`${label} removed from ${name}: ${seeded.made.gyms.length} gyms, ${seeded.made.users.length} people.`);
  await db.destroy();
  process.exit(0);
}
