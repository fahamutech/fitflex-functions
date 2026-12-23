#!/usr/bin/env node
// FitFlex Rewards · D-R112 (F-1) — find terms copies credited to the reviewer (or withdrawing owner) before the fix.
// See src/services/loyalty-attribution-review.mjs.
//
//   node scripts/loyalty-attribution-review.mjs                       # dry run: report only, nothing written
//   node scripts/loyalty-attribution-review.mjs --apply --db=<name>   # correct unsubmitted drafts; <name> must be the connected database
//
// --apply needs the founder's go-ahead for the target database. It appends history; it never rewrites it.
import dotenv from 'dotenv';
process.env.DOTENV_CONFIG_QUIET = 'true';
dotenv.config({ quiet: true });
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const confirmDb = args.find(a => a.startsWith('--db='))?.slice('--db='.length) || null;
const { db } = await import('../src/infra/knex-store.mjs');
const { reviewRedraftAttribution } = await import('../src/services/loyalty-attribution-review.mjs');
try {
  const { rows } = await db.raw('select current_database() as name');
  const connected = rows[0]?.name;
  if (apply && confirmDb !== connected) {
    console.error(`[loyalty-attribution-review] refused: --apply needs --db=${connected} (the connected database). Nothing written.`);
    process.exitCode = 2;
  } else {
    console.error(`[loyalty-attribution-review] database: ${connected} · ${apply ? 'APPLY (writes)' : 'dry run (no writes)'}`);
    const r = await reviewRedraftAttribution(db, { apply });
    for (const a of r.affected) console.log(`${a.outcome.padEnd(18)} campaign=${a.campaignId} copy=${a.copyId} cause=${a.cause} status=${a.copyStatus}${a.reviewerIsAuthor ? ' reviewer-as-author' : ''}`);
    console.log(`\n${r.scanned} copy event(s) scanned; ${Object.entries(r.counts).map(([k, v]) => `${k}=${v}`).join(', ') || 'none affected'}.`);
    if (!apply) console.log('Dry run: nothing written.');
  }
} finally {
  await db.destroy();
}
