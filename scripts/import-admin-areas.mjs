#!/usr/bin/env node
// Gym directory — load wards (mainland) and shehias (Zanzibar) into "AdminArea" from an official file
// (docs/gym-directory/23-national-areas.md). Regions and districts come with the migration; this adds the level below.
//
//   node scripts/import-admin-areas.mjs --file=wards.csv --expect-db=fitflex_ci_x            # check only (default)
//   node scripts/import-admin-areas.mjs --file=wards.csv --expect-db=fitflex_ci_x --apply    # write
//
// CSV with a header row: level,name,districtId,officialCode,nameSw,source
//   level        ward | shehia (shehia only under a Zanzibar district, ward only under a mainland one)
//   districtId   an AdminArea district id, e.g. tzd-arusha-arusha-city
//   officialCode optional; nameSw optional (empty = the same as name); source required (e.g. nbs-2022-census)
//
// Safety:
//   - Checks every row first; one bad row and nothing is written.
//   - Without --apply it writes nothing. With it, everything goes in one transaction.
//   - --expect-db must name the database the URL points at, so the wrong one is never written by accident.
//     A database that does not look like a test one is refused unless --i-have-approval is also given: loading
//     production needs the owner's separate approval.
//   - Only adds. A ward already there (same district and name, any case) is skipped and reported, never changed.
//   - Touches "AdminArea" only. Never "GeoArea": promotion, shop and discovery areas are not affected.
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import knexFactory from 'knex';

const argv = process.argv.slice(2);
const opt = k => argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const has = k => argv.includes(`--${k}`);
const stop = (msg, code = 2) => { console.error(msg); process.exit(code); };

const url = process.env.FITFLEX_USE_CI_DB === '1' ? process.env.DATABASE_URL_CI : process.env.DATABASE_URL;
if (!url) stop('No database URL (DATABASE_URL, or DATABASE_URL_CI with FITFLEX_USE_CI_DB=1).');
const dbName = (() => { try { return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')); } catch { return ''; } })();
if (!opt('expect-db') || opt('expect-db') !== dbName) stop(`--expect-db must be "${dbName}", the database this would use.`, 3);
if (!/(^|_)(ci|test|local|dev|uat)(_|$)/i.test(dbName) && !has('i-have-approval')) stop(`"${dbName}" does not look like a test database. Loading production needs the owner's approval (--i-have-approval).`, 3);
if (!opt('file')) stop('--file=<csv> is required.');

/** Minimal CSV: commas, double-quoted fields with "" for a quote. */
export function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell); cell = ''; if (row.some(v => v.trim())) rows.push(row); row = [];
    } else cell += c;
  }
  row.push(cell); if (row.some(v => v.trim())) rows.push(row);
  return rows;
}
const slug = s => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const knex = knexFactory({ client: 'pg', connection: url, pool: { min: 0, max: 1 } });
try {
  const [header, ...lines] = parseCsv(readFileSync(opt('file'), 'utf8').replace(/^﻿/, ''));
  const cols = ['level', 'name', 'districtId', 'officialCode', 'nameSw', 'source'];
  if (cols.some((c, i) => header?.[i]?.trim() !== c)) stop(`The header must be: ${cols.join(',')}`);
  const districts = new Map((await knex('AdminArea').where({ level: 'district' }).select('id', 'zone')).map(d => [d.id, d]));
  const held = new Set((await knex('AdminArea').whereIn('level', ['ward', 'shehia']).select('parentId', 'name')).map(w => `${w.parentId}|${w.name.toLowerCase()}`));
  const problems = []; const add = []; const skipped = []; const seen = new Set();
  lines.forEach((cells, i) => {
    const r = Object.fromEntries(cols.map((c, j) => [c, (cells[j] ?? '').trim()]));
    const at = `line ${i + 2}`;
    const d = districts.get(r.districtId);
    if (!['ward', 'shehia'].includes(r.level)) return problems.push(`${at}: level must be ward or shehia`);
    if (!r.name || r.name.length > 120) return problems.push(`${at}: name is required (at most 120 characters)`);
    if (!d) return problems.push(`${at}: unknown district "${r.districtId}"`);
    if ((r.level === 'shehia') !== (d.zone === 'zanzibar')) return problems.push(`${at}: a ${r.level} cannot be in ${d.zone === 'zanzibar' ? 'a Zanzibar' : 'a mainland'} district`);
    if (!r.source) return problems.push(`${at}: source is required`);
    const key = `${d.id}|${r.name.toLowerCase()}`;
    if (seen.has(key)) return problems.push(`${at}: "${r.name}" is twice in this file for ${d.id}`);
    seen.add(key);
    if (held.has(key)) return skipped.push(`${r.name} (${d.id})`);
    add.push({ id: `${r.level === 'ward' ? 'tzw' : 'tzs'}-${d.id.slice(4)}-${slug(r.name)}`, level: r.level, name: r.name, nameSw: r.nameSw || null, parentId: d.id,
      zone: d.zone, officialCode: r.officialCode || null, source: r.source });
  });
  console.log(`${lines.length} rows: ${add.length} to add, ${skipped.length} already there, ${problems.length} problems.`);
  if (problems.length) { console.log(problems.slice(0, 50).join('\n')); stop('Nothing was written.', 1); }
  if (!has('apply')) { console.log('Check only: nothing was written. Add --apply to write.'); process.exit(0); }
  await knex.transaction(async (q) => { for (let i = 0; i < add.length; i += 500) await q('AdminArea').insert(add.slice(i, i + 500)); });
  console.log(`Added ${add.length} to ${dbName}.`);
} finally {
  await knex.destroy();
}
