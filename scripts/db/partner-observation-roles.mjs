// Partner monetisation · P5b.1: provision or check the two least-privilege observation identities in an ISOLATED
// environment. Not for production (production observation is not authorised).
//
//   node scripts/db/partner-observation-roles.mjs provision   creates/updates roles and grants (needs CREATEROLE)
//   node scripts/db/partner-observation-roles.mjs check       connects AS each identity and reports what it can do
//   node scripts/db/partner-observation-roles.mjs drop        removes both roles
//
// Environment: DATABASE_URL (admin connection), PARTNER_OBS_SOURCE_ROLE, PARTNER_OBS_STORE_ROLE,
// PARTNER_OBS_SOURCE_PASSWORD, PARTNER_OBS_STORE_PASSWORD (from a secret store; never committed or printed),
// PARTNER_OBSERVATION_SOURCE_DATABASE_URL / PARTNER_OBSERVATION_STORE_DATABASE_URL for `check`.
// Refuses when PARTNER_OBSERVATION_ENVIRONMENT is unset or "production".
import knexFactory from 'knex';
import { provisionObservationRoles, dropObservationRoles, inspectIdentity, identityProblems } from '../../src/infra/partner-observation-roles.mjs';

const env = process.env;
const here = String(env.PARTNER_OBSERVATION_ENVIRONMENT || '').trim().toLowerCase();
if (!here || here === 'production') { console.error('Refusing: set PARTNER_OBSERVATION_ENVIRONMENT to an isolated, non-production environment.'); process.exit(2); }
const cmd = process.argv[2];
const roles = { sourceRole: env.PARTNER_OBS_SOURCE_ROLE || 'fitflex_obs_source', storeRole: env.PARTNER_OBS_STORE_ROLE || 'fitflex_obs_store' };
const admin = () => knexFactory({ client: 'pg', connection: env.FITFLEX_USE_CI_DB === '1' ? env.DATABASE_URL_CI : env.DATABASE_URL, pool: { min: 0, max: 1 } });
const redact = u => String(u || '').replace(/\/\/[^@]*@/, '//***@');

if (cmd === 'provision') {
  const k = admin();
  try {
    await provisionObservationRoles(k, { ...roles, sourcePassword: env.PARTNER_OBS_SOURCE_PASSWORD || null, storePassword: env.PARTNER_OBS_STORE_PASSWORD || null });
    console.log(JSON.stringify({ provisioned: roles, environment: here, login: { source: !!env.PARTNER_OBS_SOURCE_PASSWORD, store: !!env.PARTNER_OBS_STORE_PASSWORD } }));
  } finally { await k.destroy(); }
} else if (cmd === 'check') {
  const out = {};
  for (const [kind, url] of [['source', env.PARTNER_OBSERVATION_SOURCE_DATABASE_URL], ['store', env.PARTNER_OBSERVATION_STORE_DATABASE_URL]]) {
    if (!url) { out[kind] = { problems: ['not_configured'] }; continue; }
    const k = knexFactory({ client: 'pg', connection: url, pool: { min: 0, max: 1 } });
    try { const i = await inspectIdentity(k); out[kind] = { connection: redact(url), user: i.user, problems: identityProblems(kind, i), writable: i.writable, readable: i.readable }; }
    finally { await k.destroy(); }
  }
  console.log(JSON.stringify(out, null, 2));
  process.exit(Object.values(out).some(o => o.problems.length) ? 1 : 0);
} else if (cmd === 'drop') {
  const k = admin();
  try { await dropObservationRoles(k, roles); console.log(JSON.stringify({ dropped: roles })); } finally { await k.destroy(); }
} else { console.error('usage: provision | check | drop'); process.exit(2); }
