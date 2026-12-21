// FitFlex Rewards D-R60 (founder, 2026-12-21): automated reward-case SLA monitoring, PREPARED, NOT REGISTERED.
//
// BFast registers a scheduled job only when an object with `rule` + `onJob` is exported from a file under functions/.
// This module lives outside functions/ on purpose: importing it registers nothing. Going live is an owner decision:
//   1. the owner approves the schedule in chat;
//   2. a reviewed PR re-exports the wanted job(s) from functions/jobs.mjs;
//   3. the owner sets the job's own switch to true in the BFast environment.
// Each job has its own switch (all off by default) and its own schedule, and every job also needs the reward-case
// module (LOYALTY_REDEMPTION_CORRECTIONS) to be on. The checks are idempotent and never approve, reject, reverse or
// restore anything.
import { loyaltyCaseSlaJobs } from './loyalty-case-sla-jobs-core.mjs';

export { loyaltyCaseSlaJobs };
