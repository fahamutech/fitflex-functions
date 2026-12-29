// FitFlex Rewards: scheduled jobs. In its own file so that no other job file reaches into Rewards code.
// Does nothing unless LOYALTY_LIFECYCLE_JOB=true, and it also needs LOYALTY + LOYALTY_LIFECYCLE (docs/loyalty-rollout.md).
import '../src/bootstrap/init.mjs';
import { loyaltyLifecycleService, opsService } from '../src/bootstrap/services.mjs';
import { buildLoyaltyLifecycleJob } from '../src/jobs/loyalty-lifecycle-job.mjs';

export const loyaltyLifecycleJob = buildLoyaltyLifecycleJob({ lifecycle: loyaltyLifecycleService });

// Founder 2026-12-30: approved partner gyms have Rewards without an admin opening them. New partners are opened as they are
// approved; this run opens the partners that were there before and anything missed. Off unless LOYALTY + LOYALTY_AUTO_ENABLE.
export const loyaltyAutoEnableJob = {
  created: '2026-12-30T00:00:00.000Z', rule: '40 * * * *', // every hour at :40
  description: 'FitFlex Rewards: open Rewards at every approved partner gym that has no Rewards decision yet (hourly). Never reopens a gym an admin turned off and never creates a campaign. Off unless LOYALTY and LOYALTY_AUTO_ENABLE are on. Safe to rerun and to overlap: a gym is opened once.',
  onJob: async () => {
    const r = await opsService.runJob('loyalty-auto-enable');
    if (r?.succeeded || r?.failed) console.log(`[loyalty-auto-enable] checked=${r.processed} opened=${r.succeeded} failed=${r.failed}`);
    return r;
  },
};
