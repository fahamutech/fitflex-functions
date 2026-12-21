// D-R60 job definitions, built from a case service so specs can run them against an isolated database.
// See loyalty-case-sla-jobs.mjs for how (and whether) they are registered.

/** The three monitors, each independently switched and scheduled. Proposed intervals are the founder's (D-R60). */
export const SLA_JOB_SPECS = Object.freeze([
  { key: 'escalation', name: 'loyaltyCaseEscalationMonitor', switchEnv: 'LOYALTY_CASE_SLA_ESCALATION_JOB', ruleEnv: 'LOYALTY_CASE_SLA_ESCALATION_RULE',
    defaultRule: '*/30 * * * *', description: 'Escalate reward cases past their escalation target (every 30 minutes).' },
  { key: 'infoFollowUp', name: 'loyaltyCaseInfoFollowUp', switchEnv: 'LOYALTY_CASE_SLA_INFO_FOLLOWUP_JOB', ruleEnv: 'LOYALTY_CASE_SLA_INFO_FOLLOWUP_RULE',
    defaultRule: '0 6 * * *', description: 'Prepare one reminder a day for information requests left unanswered (daily, 09:00 EAT).' },
  { key: 'seniorReview', name: 'loyaltyCaseSeniorReviewMonitor', switchEnv: 'LOYALTY_CASE_SLA_SENIOR_REVIEW_JOB', ruleEnv: 'LOYALTY_CASE_SLA_SENIOR_REVIEW_RULE',
    defaultRule: '30 5 * * *', description: 'Mark reward cases needing senior review (daily, 08:30 EAT).' },
]);

const CRON = /^(\S+\s+){4}\S+$/;

/**
 * → { [name]: { rule, description, onJob } } for a case service. `onJob` does nothing unless the job's own switch is
 * 'true' (and the case module is on, which the service checks). A malformed schedule falls back to the default.
 */
export function buildLoyaltyCaseSlaJobs({ cases, env = process.env, log = console }) {
  const jobs = {};
  for (const spec of SLA_JOB_SPECS) {
    const rule = CRON.test(String(env[spec.ruleEnv] ?? '').trim()) ? String(env[spec.ruleEnv]).trim() : spec.defaultRule;
    jobs[spec.name] = {
      created: '2026-12-21T00:00:00.000Z', rule,
      description: `${spec.description} Off unless ${spec.switchEnv}=true. Never decides a case.`,
      onJob: async () => {
        if (String(env[spec.switchEnv] ?? '').toLowerCase() !== 'true') return { skipped: 'switched_off', job: spec.key };
        const out = await cases.slaRun({ checks: [spec.key] });
        if (out?.error) return { skipped: out.error, job: spec.key };
        const n = out.escalated.length + out.seniorReview.length + out.informationReminded.length;
        if (n) log.log?.(`[loyalty-sla] ${spec.key}: ${n} case(s) flagged`);
        return { job: spec.key, ...out };
      },
    };
  }
  return jobs;
}

/** Lazily bound to the app's case service (only when the module is actually wired in). */
export const loyaltyCaseSlaJobs = async () => {
  const { loyaltyRedemptionCaseService } = await import('../bootstrap/services.mjs');
  return buildLoyaltyCaseSlaJobs({ cases: loyaltyRedemptionCaseService });
};
