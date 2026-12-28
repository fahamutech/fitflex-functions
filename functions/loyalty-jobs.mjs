// FitFlex Rewards: scheduled jobs. In its own file so that no other job file reaches into Rewards code.
// Does nothing unless LOYALTY_LIFECYCLE_JOB=true, and it also needs LOYALTY + LOYALTY_LIFECYCLE (docs/loyalty-rollout.md).
import '../src/bootstrap/init.mjs';
import { loyaltyLifecycleService } from '../src/bootstrap/services.mjs';
import { buildLoyaltyLifecycleJob } from '../src/jobs/loyalty-lifecycle-job.mjs';

export const loyaltyLifecycleJob = buildLoyaltyLifecycleJob({ lifecycle: loyaltyLifecycleService });
