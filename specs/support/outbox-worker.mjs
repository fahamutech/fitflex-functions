// A real, separate worker process for the P5b outbox resilience specs (never used outside tests).
// argv: <worker name> <mode>
//   stall-after-claim   claim, tell the parent, then hang until killed (worker termination with rows claimed)
//   crash-after-record  record the first row, then SIGKILL itself before acknowledging it
//   disconnect-after-record  terminate this process's other database connections mid-batch, then carry on
//   drain               drain once and print the counts
// The parent starts it with FITFLEX_USE_CI_DB=1 and the switches on; it refuses anything else.
import { ensureInit } from '../../functions/index.mjs';
import { db } from '../../src/infra/knex-store.mjs';

if (process.env.FITFLEX_USE_CI_DB !== '1') { console.error('CI database only'); process.exit(2); }
await ensureInit();
const { partnerUsageService: usage } = await import('../../src/bootstrap/services.mjs');
const [worker, mode] = process.argv.slice(2);
const say = obj => process.stdout.write(`${JSON.stringify(obj)}\n`);

if (mode === 'stall-after-claim') {
  await usage.drainOutbox({ worker, onClaimed: async (rows) => { say({ claimed: rows.map(r => Number(r.id)) }); await new Promise(() => {}); } });
} else if (mode === 'crash-after-record') {
  await usage.drainOutbox({ worker, afterRecord: async (c, outcome) => { say({ recorded: Number(c.id), outcome }); process.kill(process.pid, 'SIGKILL'); await new Promise(() => {}); } });
} else if (mode === 'disconnect-after-record') {
  // A real database disconnect: after the first record, every other connection of this process is terminated.
  let done = false;
  try {
    const counts = await usage.drainOutbox({ worker, afterRecord: async () => {
      if (done) return; done = true;
      const r = await db.raw(`SELECT count(*)::int AS n FROM (SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = current_setting('application_name') AND pid <> pg_backend_pid()) x`);
      say({ terminated: r.rows[0].n });
    } });
    say({ counts });
  } catch (err) { say({ error: err?.code || err?.name || 'error' }); }
  process.exit(0);
} else {
  say({ counts: await usage.drainOutbox({ worker }) });
  await db.destroy();
}
