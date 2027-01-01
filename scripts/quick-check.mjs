#!/usr/bin/env node
// Quick check before a push: npm run check:quick
//
// Runs the small part of the suite that a change is most likely to break, in about a minute, so that a typo does
// not cost a 20 minute run on GitHub. It does NOT replace `npm test`, which GitHub still runs in full.
//
//   1. syntax of every changed .mjs file
//   2. the changed specs, and the specs that import a changed file directly
//   3. the specs that check a rule over the whole codebase (GUARDS): they fail when a new route, permission or
//      payment reader was not registered, whatever file it is in
//
// Changed = different from where this branch left release-candidate (or the branch given: npm run check:quick -- main),
// plus what is not committed yet.
//
// Exit code: 0 passed, 1 something failed, 2 could not run (no Postgres, no packages). 2 is never a pass.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const GUARDS = [
  'specs/fbs-1-0-authz-coverage.specs.mjs',
  'specs/payment-reader-isolation.specs.mjs',
  'specs/portal-acl-scopes.specs.mjs',
];
// A file that more specs than this import (the service wiring, the database) says little about which ones to run.
const MAX_SPECS_PER_FILE = 20;
const LOCAL_DB = 'postgresql://fitflex:fitflex@localhost:5432/fitflex_ci';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const lines = text => text.split('\n').filter(Boolean);
const stop = (code, message) => { console.error(`\n${message}`); process.exit(code); };

process.chdir(git('rev-parse', '--show-toplevel'));

const base = `origin/${process.argv[2] || 'release-candidate'}`;
let from;
try {
  git('rev-parse', '--verify', '--quiet', `${base}^{commit}`);
} catch {
  stop(2, `Could not run: ${base} is not here. Fetch it first: git fetch origin ${base.slice(7)}`);
}
try {
  from = git('merge-base', 'HEAD', base);
} catch {
  from = base; // a shallow clone: compare with the branch itself, which can only add files
}
const changed = [...new Set([...lines(git('diff', '--name-only', from)), ...lines(git('ls-files', '--others', '--exclude-standard'))])];
const code = changed.filter(f => f.endsWith('.mjs'));
console.log(`Quick check: ${changed.length} changed file(s) since ${base}.`);

const broken = code.filter(f => existsSync(f)).filter(f => {
  const out = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (out.status !== 0) console.error(out.stderr);
  return out.status !== 0;
});
if (broken.length) stop(1, `FAILED: syntax error in ${broken.join(', ')}`);

const isSpec = f => f.startsWith('specs/') && f.endsWith('.specs.mjs');
const specs = readdirSync('specs', { recursive: true }).map(f => join('specs', f)).filter(isSpec);
const text = new Map(specs.map(f => [f, readFileSync(f, 'utf8')]));
const run = new Set([...GUARDS, ...code.filter(f => isSpec(f) && existsSync(f))]);
for (const file of code.filter(f => !isSpec(f))) {
  const name = `/${basename(file)}`;
  const users = specs.filter(s => text.get(s).includes(`${name}'`) || text.get(s).includes(`${name}"`));
  if (users.length > MAX_SPECS_PER_FILE) console.log(`  ${file}: ${users.length} specs use it, left to GitHub.`);
  else users.forEach(s => run.add(s));
}
const missing = GUARDS.filter(f => !existsSync(f));
if (missing.length) stop(1, `FAILED: ${missing.join(', ')} moved or was removed. Update GUARDS in scripts/quick-check.mjs.`);

// The specs write to the database, so only ever a local one.
const url = process.env.DATABASE_URL_CI || LOCAL_DB;
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
  stop(2, 'Could not run: DATABASE_URL_CI must be a database on this computer.');
}
if (!existsSync('node_modules')) stop(2, 'Could not run: packages are missing. Run: npm ci --ignore-scripts');
const env = { JWT_SECRET: 'quick-check-only', ...process.env, DATABASE_URL_CI: url, FITFLEX_USE_CI_DB: '1' };
const db = spawnSync('npm', ['run', '--silent', 'db:setup:ci'], { encoding: 'utf8', env });
if (db.status !== 0) {
  stop(2, `Could not run: the local database did not open, or a migration failed.\n${(db.stdout + db.stderr).slice(-1500)}`);
}

const files = [...run].sort();
console.log(`Running ${files.length} spec file(s):\n${files.map(f => `  ${f}`).join('\n')}`);
// The same settings as `npm test`.
const out = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=dot', '--test-reporter-destination=stdout', ...files], {
  stdio: 'inherit', env: { ...env, KYC_ENFORCEMENT: 'off', DB_POOL_IDLE_TIMEOUT_MS: '200' },
});
if (out.status !== 0) stop(1, 'FAILED: fix it before you push.');
console.log('\nPassed. GitHub still runs the whole suite.');
