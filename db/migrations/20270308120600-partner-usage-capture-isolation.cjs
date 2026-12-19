// P5c · R-16 option B (owner 2026-12-16 §6: approved in principle, full design to be confirmed). DORMANT.
//
// Today a fault while writing the capture outbox row fails the partner's own operation (fail-closed). This adds a mode:
// - PartnerUsageCaptureSwitch.failureMode: 'fail_closed' (DEFAULT, today's behaviour, unchanged) | 'isolate'.
// - In 'isolate', the outbox insert runs in a sub-block; if it fails, a minimal failure row is written instead
//   (PartnerUsageCaptureFailure: adapter name, source row id, SQLSTATE; no content, no person data) and the partner's
//   operation succeeds. If writing the failure row fails too, the error propagates: nothing is ever lost silently.
// - Recovery (service): each failure row is queued to the outbox retry path, which re-reads the AUTHORITATIVE source row by
//   id. A source that no longer exists becomes 'source_missing' and an exception; it is never recorded or billed.
//
// No API changes the mode in this release: it is changed only after the owner confirms the design.
// down: refused while any failure row is not recovered; restores the original function bodies.
const MARK = '-- r16-isolation';
const INSERT_RE = /INSERT INTO "PartnerUsageOutbox" \(source, "sourceId", state\) VALUES \('([a-z_]+)', NEW\.id, ([^;]+?)\) ON CONFLICT DO NOTHING;/;

const fns = async knex => (await knex.raw(`SELECT p.proname, pg_get_functiondef(p.oid) AS def FROM pg_proc p
  WHERE p.proname LIKE 'partner_usage_capture\\_%' AND p.proname <> 'partner_usage_capture_switch_log'`)).rows;

exports.up = async function up(knex) {
  await knex.schema.alterTable('PartnerUsageCaptureSwitch', (t) => { t.text('failureMode').notNullable().defaultTo('fail_closed'); });
  await knex.raw(`ALTER TABLE "PartnerUsageCaptureSwitch" ADD CONSTRAINT partner_usage_capture_failure_mode_ck CHECK ("failureMode" IN ('fail_closed','isolate'))`);
  await knex.schema.createTable('PartnerUsageCaptureFailure', (t) => {
    t.bigIncrements('id').primary();
    t.text('source').notNullable();
    t.text('sourceId').notNullable();
    t.text('sqlstate');
    t.timestamp('failedAt', { useTz: true }).notNullable().defaultTo(knex.raw('clock_timestamp()'));
    t.timestamp('recoveredAt', { useTz: true });
    t.text('outcome');
  });
  await knex.raw(`ALTER TABLE "PartnerUsageCaptureFailure" ADD CONSTRAINT partner_usage_capture_failure_ck CHECK (source ~ '^[a-z_]{1,60}$'
    AND (sqlstate IS NULL OR sqlstate ~ '^[0-9A-Z]{5}$') AND (outcome IS NULL OR outcome ~ '^[a-z_]{1,60}$') AND (("recoveredAt" IS NULL) = (outcome IS NULL)))`);
  await knex.raw('CREATE INDEX partner_usage_capture_failure_open_idx ON "PartnerUsageCaptureFailure" ("failedAt") WHERE "recoveredAt" IS NULL');
  const list = await fns(knex);
  if (list.length !== 4) throw new Error(`expected 4 capture trigger functions, found ${list.length}`);
  for (const f of list) {
    const m = f.def.match(INSERT_RE);
    if (!m || f.def.includes(MARK)) throw new Error(`capture function ${f.proname} has an unexpected body`);
    const [insert, source] = m;
    const block = `${MARK}
            IF coalesce((SELECT "failureMode" FROM "PartnerUsageCaptureSwitch" WHERE id = 'capture'), 'fail_closed') = 'isolate' THEN
              BEGIN
                ${insert}
              EXCEPTION WHEN OTHERS THEN
                INSERT INTO "PartnerUsageCaptureFailure" (source, "sourceId", sqlstate) VALUES ('${source}', NEW.id, SQLSTATE);
              END;
            ELSE
              ${insert}
            END IF; ${MARK}-end`;
    await knex.raw(f.def.replace(insert, () => block));
  }
};

exports.down = async function down(knex) {
  const open = Number((await knex('PartnerUsageCaptureFailure').whereNull('recoveredAt').count({ c: '*' }).first())?.c);
  if (open > 0) throw new Error(`Rollback refused: ${open} capture failure(s) not yet recovered.`);
  for (const f of await fns(knex)) {
    const start = f.def.indexOf(MARK); const end = f.def.indexOf(`${MARK}-end`);
    if (start < 0 || end < 0) continue;
    const insert = f.def.slice(start, end).match(INSERT_RE)[0];
    await knex.raw(f.def.slice(0, start) + insert + f.def.slice(end + `${MARK}-end`.length));
  }
  await knex.schema.dropTableIfExists('PartnerUsageCaptureFailure');
  await knex.raw('ALTER TABLE "PartnerUsageCaptureSwitch" DROP CONSTRAINT IF EXISTS partner_usage_capture_failure_mode_ck');
  await knex.schema.alterTable('PartnerUsageCaptureSwitch', (t) => { t.dropColumn('failureMode'); });
};
