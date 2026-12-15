// Partner monetisation · P5b.1 least-privilege observation identities (owner instruction P5b.1 §3).
//
// Two database identities, separate from the application's own:
//   source  reads the allowlisted views in schema partner_observation_src and nothing else; every transaction is
//           read-only by default (default_transaction_read_only); no table in any schema is writable
//   store   inserts PartnerObservationRecord rows and reads them back; nothing else is readable or writable
// Neither can write a financial or entitlement table. The observation transaction guard (fitflex.observation = on)
// stays in place as a second, independent defence.
//
// Provisioning needs CREATEROLE (or a superuser) and is an INFRASTRUCTURE step, not a migration: run
// scripts/db/partner-observation-roles.mjs in an isolated environment. Passwords come from the caller (environment or a
// secret store); nothing here holds or prints one. Production provisioning is not authorised.

const NAME = /^[a-z_][a-z0-9_]{2,62}$/;
const ident = (name) => {
  if (!NAME.test(String(name))) throw new Error(`invalid role name: ${name}`);
  return `"${name}"`;
};

/** Create or update the two identities and their grants. Idempotent. Passwords optional (NOLOGIN without one). */
export async function provisionObservationRoles(knex, { sourceRole, storeRole, sourcePassword = null, storePassword = null, statementTimeoutMs = 5000 }) {
  if (sourceRole === storeRole) throw new Error('source and store roles must differ');
  const src = ident(sourceRole); const st = ident(storeRole);
  const db = (await knex.raw('SELECT current_database() AS d')).rows[0].d;
  for (const [role, q, pw] of [[sourceRole, src, sourcePassword], [storeRole, st, storePassword]]) {
    const exists = (await knex.raw('SELECT 1 FROM pg_roles WHERE rolname = ?', [role])).rows.length > 0;
    if (!exists) await knex.raw(`CREATE ROLE ${q} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT`);
    await knex.raw(`ALTER ROLE ${q} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT ${pw ? 'LOGIN' : 'NOLOGIN'} CONNECTION LIMIT 4`);
    if (pw) await knex.raw(`ALTER ROLE ${q} PASSWORD ${knex.raw('?', [String(pw)]).toQuery()}`);
    await knex.raw(`ALTER ROLE ${q} SET statement_timeout = ${Number(statementTimeoutMs) | 0}`);
    await knex.raw(`ALTER ROLE ${q} SET lock_timeout = 1000`);
    await knex.raw(`ALTER ROLE ${q} SET idle_in_transaction_session_timeout = 10000`);
    await knex.raw(`GRANT CONNECT ON DATABASE "${db.replace(/"/g, '""')}" TO ${q}`);
    // Nothing in the application schema unless granted below; no object creation anywhere.
    await knex.raw(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${q}`);
    await knex.raw(`REVOKE CREATE ON SCHEMA public FROM ${q}`);
  }
  await knex.raw(`ALTER ROLE ${src} SET default_transaction_read_only = on`);
  await knex.raw(`GRANT USAGE ON SCHEMA partner_observation_src TO ${src}`);
  await knex.raw(`GRANT SELECT ON ALL TABLES IN SCHEMA partner_observation_src TO ${src}`);
  await knex.raw(`REVOKE USAGE ON SCHEMA partner_observation_src FROM ${st}`);
  await knex.raw(`GRANT USAGE ON SCHEMA public TO ${st}`);
  await knex.raw(`GRANT SELECT, INSERT ON "PartnerObservationRecord" TO ${st}`);
  await knex.raw(`GRANT USAGE ON SEQUENCE "PartnerObservationRecord_id_seq" TO ${st}`);
  return { sourceRole, storeRole };
}

/** Remove both identities (isolated environments and tests). */
export async function dropObservationRoles(knex, { sourceRole, storeRole }) {
  for (const role of [sourceRole, storeRole]) {
    if (!(await knex.raw('SELECT 1 FROM pg_roles WHERE rolname = ?', [role])).rows.length) continue;
    await knex.raw(`DROP OWNED BY ${ident(role)}`);
    await knex.raw(`DROP ROLE ${ident(role)}`);
  }
}

const WRITE = ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];

/**
 * What the connected identity can actually do, read from the database's own privilege checks. Used before every
 * collection: the run refuses to read or write if the identity is broader than its purpose.
 */
export async function inspectIdentity(q) {
  const who = (await q.raw(`SELECT current_user AS u, r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls, r.rolreplication,
      current_setting('default_transaction_read_only') AS ro
    FROM pg_roles r WHERE r.rolname = current_user`)).rows[0];
  const objects = (await q.raw(`
    SELECT n.nspname AS schema, c.relname AS name,
      ${WRITE.map(p => `has_table_privilege(c.oid, '${p}') AS "${p.toLowerCase()}"`).join(', ')},
      has_table_privilege(c.oid, 'SELECT') AS select
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'`)).rows;
  const writable = objects.filter(o => WRITE.some(p => o[p.toLowerCase()])).map(o => ({ table: `${o.schema}.${o.name}`, privileges: WRITE.filter(p => o[p.toLowerCase()]) }));
  const readable = objects.filter(o => o.select).map(o => `${o.schema}.${o.name}`);
  const canCreate = (await q.raw(`SELECT n.nspname FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' AND has_schema_privilege(n.oid, 'CREATE')`)).rows.map(r => r.nspname);
  return { user: who.u, superuser: who.rolsuper, createRole: who.rolcreaterole, createDb: who.rolcreatedb, bypassRls: who.rolbypassrls, replication: who.rolreplication, readOnlyDefault: who.ro === 'on', writable, readable, canCreate };
}

const SOURCE_VIEWS = ['obs_comms_message', 'obs_comms_campaign', 'obs_vendor_import_row', 'obs_gym_size', 'obs_vendor_size'].map(v => `partner_observation_src.${v}`);

/** Problems with an identity for its purpose ('source' or 'store'); an empty list means it is fit to use. */
export function identityProblems(kind, i, { appUser = null } = {}) {
  const p = [];
  if (i.superuser || i.createRole || i.createDb || i.bypassRls || i.replication) p.push('identity_has_elevated_attributes');
  if (appUser && i.user === appUser) p.push('identity_is_the_application_user');
  if (i.canCreate.length) p.push('identity_can_create_objects');
  if (kind === 'source') {
    if (!i.readOnlyDefault) p.push('source_not_read_only_by_default');
    if (i.writable.length) p.push('source_can_write');
    if (i.readable.some(t => !SOURCE_VIEWS.includes(t))) p.push('source_reads_outside_allowlisted_views');
  } else if (kind === 'store') {
    const bad = i.writable.filter(w => w.table !== 'public.PartnerObservationRecord' || w.privileges.some(x => x !== 'INSERT'));
    if (bad.length) p.push('store_can_write_outside_observation_records');
    if (!i.writable.some(w => w.table === 'public.PartnerObservationRecord')) p.push('store_cannot_write_observation_records');
    if (i.readable.some(t => t !== 'public.PartnerObservationRecord')) p.push('store_reads_outside_observation_records');
  } else p.push('unknown_identity_kind');
  return p;
}
