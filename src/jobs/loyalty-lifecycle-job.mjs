// FitFlex Rewards · the campaign lifecycle on a schedule: approved campaigns start on their start day and end on their
// end day without anyone calling POST /admin/loyalty/lifecycle/run. Exported from functions/loyalty-jobs.mjs, so BFast registers
// it, and it does NOTHING unless LOYALTY_LIFECYCLE_JOB=true (off by default) AND the processor itself is on
// (LOYALTY + LOYALTY_LIFECYCLE). docs/loyalty-rollout.md.

/** Every hour at :05. Campaign days begin at 00:00 EAT (21:00 UTC), so a campaign starts at 00:05 EAT; one approved later
 *  in its start day starts within the hour. */
export const LIFECYCLE_RULE = '5 * * * *';

export function buildLoyaltyLifecycleJob({ lifecycle, env = process.env, log = console }) {
  return {
    created: '2026-12-27T00:00:00.000Z', rule: LIFECYCLE_RULE,
    description: 'FitFlex Rewards: start approved campaigns whose start day has come, close the ones that have ended, and pause or resume campaigns when their gym may or may not take visits (hourly). Off unless LOYALTY_LIFECYCLE_JOB=true, and needs LOYALTY + LOYALTY_LIFECYCLE. Safe to rerun and to overlap: every change is made once, under the campaign\'s lock.',
    onJob: async () => {
      if (!/^(1|true|yes|on)$/i.test(String(env.LOYALTY_LIFECYCLE_JOB ?? '').trim())) return { skipped: 'switched_off' };
      const r = await lifecycle.run({ requestId: 'job:loyalty-lifecycle' });
      if (r?.error) return { skipped: r.error };
      const n = k => r[k]?.length ?? 0;
      if (n('activated') + n('closed') + n('restricted') + n('unrestricted') + n('finalised') + n('notActivated')) {
        log.log?.(`[loyalty-lifecycle] activated=${n('activated')} closed=${n('closed')} restricted=${n('restricted')} unrestricted=${n('unrestricted')} finalised=${n('finalised')} notActivated=${n('notActivated')}`);
      }
      return r;
    },
  };
}
