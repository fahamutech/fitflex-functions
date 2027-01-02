// The weekly statement that pays a gym for its own plans sold in the app (GYM_PLAN_STATEMENTS, off by default;
// docs/gym-plan-statements.md).
//   GymPlanStatement      one per gym and Monday-Sunday week (EAT), on the same path as a vendor's or trainer's statement:
//                         draft -> submitted -> approved -> payable -> paid, or voided. A second person approves; a void
//                         takes two people; a payable or paid one carries the payout account it was cleared for.
//   GymPlanStatementLine  what one sale adds to or takes off a statement. A sale may have several live lines (a long pass
//                         paid month by month, a refund after it was paid), so the amounts may be negative.
// The database keeps the money true whatever the code does: a statement's figures add up and are more than zero; they and its
// lines are fixed once it leaves draft; a paid or voided one never changes; and the live lines of one sale never pay the gym
// more than the buyer paid.
// Adds two tables; no existing row or table changes. down: refuses once a statement left draft.

const STATUSES = ['draft', 'submitted', 'approved', 'payable', 'paid', 'voided'];
const KINDS = ['sale', 'part', 'refund', 'cancelled', 'correction'];
const inList = (col, values) => `"${col}" IN (${values.map(v => `'${v}'`).join(', ')})`;

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.createTable('GymPlanStatement', (t) => {
    const ts = name => t.timestamp(name, { precision: 3 });
    t.text('id').primary();
    // No foreign key: a statement is a money record and outlives the gym.
    t.text('gymId').notNullable();
    t.text('periodStartDate').notNullable();   // YYYY-MM-DD, a Monday (EAT)
    t.text('periodEndDate').notNullable();     // YYYY-MM-DD, the Sunday
    t.integer('saleCount').notNullable().defaultTo(0);      // sales that appear for the first time
    t.integer('soldTzs').notNullable();
    t.integer('refundedTzs').notNullable();
    t.integer('commissionTzs').notNullable();
    t.integer('finalNetTzs').notNullable();                 // what the gym is paid
    t.text('status').notNullable().defaultTo('draft');
    t.text('preparedBy');
    t.text('submittedBy'); ts('submittedAt');
    t.text('approvedBy'); ts('approvedAt');
    t.text('rejectedBy'); ts('rejectedAt'); t.text('rejectReason');
    t.text('holdReason'); t.text('heldBy'); ts('heldAt');
    ts('payableAt');
    t.jsonb('destinationSnapshot');
    t.text('paidBy'); ts('paidAt'); t.text('paymentReference'); t.text('receiptUrl');
    t.text('voidRequestedBy'); ts('voidRequestedAt'); t.text('voidRequestReason');
    t.text('voidedBy'); ts('voidedAt'); t.text('voidReason');
    ts('createdAt').notNullable().defaultTo(knex.fn.now(3));
    ts('updatedAt').notNullable().defaultTo(knex.fn.now(3));
    t.index(['gymId']);
    t.index(['status']);
  });
  await knex.raw(`ALTER TABLE "GymPlanStatement" ADD CONSTRAINT gym_plan_statement_ck CHECK (
    ${inList('status', STATUSES)} AND "periodEndDate" > "periodStartDate"
    AND "finalNetTzs" > 0 AND "finalNetTzs" = "soldTzs" - "refundedTzs" - "commissionTzs"
    AND ("approvedBy" IS NULL OR ("submittedBy" IS NOT NULL AND "approvedBy" <> "submittedBy"))
    AND ("status" NOT IN ('approved', 'payable', 'paid') OR "approvedBy" IS NOT NULL)
    AND ("status" NOT IN ('payable', 'paid') OR ("holdReason" IS NULL AND "destinationSnapshot" IS NOT NULL))
    AND ("status" <> 'paid' OR ("paidAt" IS NOT NULL AND "paymentReference" IS NOT NULL))
    AND ("status" <> 'voided' OR ("voidReason" IS NOT NULL AND "voidedBy" IS NOT NULL AND "voidRequestedBy" IS NOT NULL AND "voidedBy" <> "voidRequestedBy"))
    AND (("holdReason" IS NULL) = ("heldAt" IS NULL))
    AND (("voidRequestedBy" IS NULL) = ("voidRequestedAt" IS NULL)) AND (("voidRequestedBy" IS NULL) = ("voidRequestReason" IS NULL)))`);
  // One live statement per gym and week.
  await knex.raw(`CREATE UNIQUE INDEX gym_plan_statement_week_unique ON "GymPlanStatement" ("gymId", "periodStartDate") WHERE "status" <> 'voided'`);

  await knex.schema.createTable('GymPlanStatementLine', (t) => {
    t.text('id').primary();
    t.text('statementId').notNullable().references('id').inTable('GymPlanStatement').onDelete('CASCADE');
    t.text('gymId').notNullable();
    t.text('paymentRequestId').notNullable();
    t.text('memberId');                         // who bought it
    t.text('kind').notNullable();
    t.integer('part').notNullable();            // the month of a long pass this line reaches, of `parts`
    t.integer('parts').notNullable();
    t.text('soldOn').notNullable();             // YYYY-MM-DD (EAT)
    t.jsonb('plan').notNullable();              // { kind, name, forTrainer } as it was sold
    t.integer('priceTzs').notNullable();        // the full price the buyer paid
    t.decimal('commissionPct', 5, 2).notNullable();
    t.integer('soldTzs').notNullable();
    t.integer('refundedTzs').notNullable();
    t.integer('commissionTzs').notNullable();
    t.integer('payoutTzs').notNullable();
    t.boolean('voided').notNullable().defaultTo(false);
    t.timestamp('createdAt', { precision: 3 }).notNullable().defaultTo(knex.fn.now(3));
    t.index(['statementId']);
  });
  await knex.raw(`ALTER TABLE "GymPlanStatementLine" ADD CONSTRAINT gym_plan_statement_line_ck CHECK (
    ${inList('kind', KINDS)} AND "part" >= 0 AND "parts" >= 1 AND "part" <= "parts" AND "priceTzs" > 0
    AND "payoutTzs" <> 0 AND "payoutTzs" = "soldTzs" - "refundedTzs" - "commissionTzs")`);
  await knex.raw(`CREATE UNIQUE INDEX gym_plan_statement_line_sale_unique ON "GymPlanStatementLine" ("statementId", "paymentRequestId")`);
  await knex.raw(`CREATE INDEX gym_plan_statement_line_live_idx ON "GymPlanStatementLine" ("paymentRequestId") WHERE "voided" = false`);

  await knex.raw(`CREATE FUNCTION gym_plan_statement_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF OLD."status" <> 'draft' THEN RAISE EXCEPTION 'GymPlanStatement: only a draft statement can be deleted' USING ERRCODE = 'P0001'; END IF;
        RETURN OLD;
      END IF;
      IF OLD."status" IN ('paid', 'voided') THEN RAISE EXCEPTION 'GymPlanStatement: a % statement is final', OLD."status" USING ERRCODE = 'P0001'; END IF;
      IF (NEW."gymId", NEW."periodStartDate", NEW."periodEndDate") IS DISTINCT FROM (OLD."gymId", OLD."periodStartDate", OLD."periodEndDate")
         OR (OLD."status" <> 'draft' AND (NEW."saleCount", NEW."soldTzs", NEW."refundedTzs", NEW."commissionTzs", NEW."finalNetTzs")
           IS DISTINCT FROM (OLD."saleCount", OLD."soldTzs", OLD."refundedTzs", OLD."commissionTzs", OLD."finalNetTzs")) THEN
        RAISE EXCEPTION 'GymPlanStatement: amounts are frozen once a statement leaves draft' USING ERRCODE = 'P0001';
      END IF;
      IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
           (OLD."status" = 'draft'     AND NEW."status" IN ('submitted', 'voided'))
        OR (OLD."status" = 'submitted' AND NEW."status" IN ('draft', 'approved', 'voided'))
        OR (OLD."status" = 'approved'  AND NEW."status" IN ('payable', 'voided'))
        OR (OLD."status" = 'payable'   AND NEW."status" IN ('approved', 'paid'))
      ) THEN
        RAISE EXCEPTION 'GymPlanStatement: % -> % is not an allowed transition', OLD."status", NEW."status" USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER gym_plan_statement_guard BEFORE UPDATE OR DELETE ON "GymPlanStatement" FOR EACH ROW EXECUTE FUNCTION gym_plan_statement_guard()`);

  await knex.raw(`CREATE FUNCTION gym_plan_statement_line_guard() RETURNS trigger AS $$
    DECLARE parent text; live bigint;
    BEGIN
      IF TG_OP = 'UPDATE' THEN
        IF OLD."voided" OR NOT NEW."voided" OR (to_jsonb(NEW) - 'voided') IS DISTINCT FROM (to_jsonb(OLD) - 'voided') THEN
          RAISE EXCEPTION 'GymPlanStatementLine: a line can only be voided' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END IF;
      SELECT "status" INTO parent FROM "GymPlanStatement" WHERE "id" = CASE WHEN TG_OP = 'DELETE' THEN OLD."statementId" ELSE NEW."statementId" END;
      -- A deleted draft takes its lines with it: by then it is gone.
      IF parent IS NOT NULL AND parent <> 'draft' THEN
        RAISE EXCEPTION 'GymPlanStatementLine: the lines of a % statement are fixed', parent USING ERRCODE = 'P0001';
      END IF;
      IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
      SELECT COALESCE(SUM("payoutTzs"), 0) INTO live FROM "GymPlanStatementLine" WHERE "paymentRequestId" = NEW."paymentRequestId" AND "voided" = false;
      IF live + NEW."payoutTzs" > NEW."priceTzs" THEN
        RAISE EXCEPTION 'GymPlanStatementLine: a sale cannot pay the gym more than its price' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER gym_plan_statement_line_guard BEFORE INSERT OR UPDATE OR DELETE ON "GymPlanStatementLine" FOR EACH ROW EXECUTE FUNCTION gym_plan_statement_line_guard()`);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  const [{ n }] = await knex('GymPlanStatement').whereNot({ status: 'draft' }).count({ n: '*' });
  if (Number(n) > 0) throw new Error(`gym-plan-statements: ${n} statements left draft; not rolled back`);
  await knex.schema.dropTable('GymPlanStatementLine');
  await knex.schema.dropTable('GymPlanStatement');
  await knex.raw('DROP FUNCTION IF EXISTS gym_plan_statement_line_guard()');
  await knex.raw('DROP FUNCTION IF EXISTS gym_plan_statement_guard()');
};
