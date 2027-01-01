// Payouts through AzamPay (AZAMPAY_PAYOUTS, off): one row per attempt to send a gym, trainer or vendor statement's money.
//
//  PayoutTransfer   sending → sent → succeeded | failed, with 'unknown' for "AzamPay may have it, we can't tell".
//                   - A statement has at most ONE transfer that is not failed (partial unique index): money can't go twice.
//                   - The amount, statement, destination and reference never change once written; 'succeeded' is final.
//                   - Whoever approved the statement can't send it, and whoever sent it can't resolve it by hand.
//                   - The account number is never copied here: only the account's id and its last four digits.
//  Statement guard  while a transfer is open, its statement stays payable: it can't be held, and it becomes paid only
//                   once the transfer succeeded.
//
// down: refused while any transfer exists (it is the record of money sent).
const STATUSES = ['sending', 'sent', 'unknown', 'succeeded', 'failed'];
const TYPES = { gym: 'GymSettlement', trainer: 'TrainerSettlement', vendor: 'VendorSettlement' };
const list = a => a.map(x => `'${x}'`).join(', ');

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable('PayoutTransfer', (t) => {
    const ts = name => t.timestamp(name, { useTz: true, precision: 3 });
    t.text('id').primary();
    t.text('reference').notNullable().unique();        // our externalReferenceId (letters and digits, ≤ 30)
    t.text('statementType').notNullable();             // gym | trainer | vendor
    t.text('statementId').notNullable();
    t.integer('amountTzs').notNullable();
    t.text('provider').notNullable().defaultTo('azampay');
    t.text('environment').notNullable();               // sandbox | live
    t.text('bankName').notNullable();                  // AzamPay's name for the wallet network
    t.text('accountId').notNullable();
    t.text('accountLast4').notNullable();
    t.text('registeredName');                          // what AzamPay's name lookup answered
    t.jsonb('destination').notNullable();              // the masked destination the payout check gave
    t.text('status').notNullable().defaultTo('sending');
    t.text('pgReferenceId').unique();                  // AzamPay's reference
    t.text('fspReferenceId');                          // the wallet network's reference
    t.text('providerMessage');
    t.text('failureReason');
    t.text('confirmedBy');                             // callback | status_query | person
    t.text('requestedBy').notNullable();
    t.text('approvedBy').notNullable();                // the statement's approver at the time
    ts('requestedAt').notNullable();
    ts('sentAt');
    ts('finishedAt');
    ts('settledAt');                                   // the statement was marked paid from this transfer
    ts('lastCheckedAt');
    t.text('resolvedBy');
    t.text('resolutionEvidence');
    ts('updatedAt').notNullable();
    t.index(['statementType', 'statementId']);
    t.index(['status', 'lastCheckedAt']);
  });
  await knex.raw(`ALTER TABLE "PayoutTransfer" ADD CONSTRAINT payout_transfer_ck CHECK (
    "status" IN (${list(STATUSES)}) AND "statementType" IN (${list(Object.keys(TYPES))}) AND "environment" IN ('sandbox', 'live')
    AND "amountTzs" > 0 AND "reference" ~ '^[a-z0-9]{1,30}$'
    AND "requestedBy" <> "approvedBy"
    AND ("resolvedBy" IS NULL OR ("resolvedBy" <> "requestedBy" AND "resolutionEvidence" IS NOT NULL))
    AND ("status" NOT IN ('succeeded', 'failed') OR "finishedAt" IS NOT NULL)
    AND ("settledAt" IS NULL OR "status" = 'succeeded'))`);
  await knex.raw(`CREATE UNIQUE INDEX payout_transfer_one_open_ux ON "PayoutTransfer" ("statementType", "statementId") WHERE "status" <> 'failed'`);

  await knex.raw(`CREATE OR REPLACE FUNCTION payout_transfer_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'PayoutTransfer: a transfer is a record of money sent and is never deleted' USING ERRCODE = 'P0001'; END IF;
      IF (NEW."reference", NEW."statementType", NEW."statementId", NEW."amountTzs", NEW."environment", NEW."bankName", NEW."accountId", NEW."accountLast4", NEW."requestedBy", NEW."approvedBy", NEW."requestedAt")
         IS DISTINCT FROM (OLD."reference", OLD."statementType", OLD."statementId", OLD."amountTzs", OLD."environment", OLD."bankName", OLD."accountId", OLD."accountLast4", OLD."requestedBy", OLD."approvedBy", OLD."requestedAt") THEN
        RAISE EXCEPTION 'PayoutTransfer: what was sent, where and by whom never changes' USING ERRCODE = 'P0001';
      END IF;
      IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
           (OLD."status" = 'sending' AND NEW."status" IN ('sent', 'unknown', 'succeeded', 'failed'))
        OR (OLD."status" = 'sent'    AND NEW."status" IN ('unknown', 'succeeded', 'failed'))
        OR (OLD."status" = 'unknown' AND NEW."status" IN ('sent', 'succeeded', 'failed'))
        OR (OLD."status" = 'failed'  AND NEW."status" = 'succeeded')   -- a late success: the money did go
      ) THEN
        RAISE EXCEPTION 'PayoutTransfer: % → % is not an allowed transition', OLD."status", NEW."status" USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER payout_transfer_guard_tg BEFORE UPDATE OR DELETE ON "PayoutTransfer" FOR EACH ROW EXECUTE FUNCTION payout_transfer_guard()`);

  await knex.raw(`CREATE OR REPLACE FUNCTION statement_open_transfer_guard() RETURNS trigger AS $$
    DECLARE open_status text;
    BEGIN
      SELECT "status" INTO open_status FROM "PayoutTransfer"
        WHERE "statementType" = TG_ARGV[0] AND "statementId" = OLD."id" AND "status" <> 'failed';
      IF open_status IS NOT NULL AND NOT (NEW."status" = 'paid' AND open_status = 'succeeded') THEN
        RAISE EXCEPTION '%: a payout transfer is % for this statement', TG_TABLE_NAME, open_status USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  for (const [type, table] of Object.entries(TYPES)) {
    await knex.raw(`CREATE TRIGGER statement_open_transfer_tg BEFORE UPDATE OF "status" ON "${table}" FOR EACH ROW
      WHEN (OLD."status" = 'payable' AND NEW."status" IS DISTINCT FROM OLD."status") EXECUTE FUNCTION statement_open_transfer_guard('${type}')`);
  }
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const [{ count }] = await knex('PayoutTransfer').count({ count: '*' });
  if (Number(count) > 0) throw new Error('PayoutTransfer has rows: they record money sent. Not rolled back.');
  for (const table of Object.values(TYPES)) await knex.raw(`DROP TRIGGER IF EXISTS statement_open_transfer_tg ON "${table}"`);
  await knex.raw('DROP FUNCTION IF EXISTS statement_open_transfer_guard()');
  await knex.schema.dropTable('PayoutTransfer');
  await knex.raw('DROP FUNCTION IF EXISTS payout_transfer_guard()');
};
