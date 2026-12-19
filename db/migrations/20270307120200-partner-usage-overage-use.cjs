// Partner monetisation · P5b.1 BL-53 running total (owner instruction P5b.1 §7: "running totals only with evidence").
//
// Evidence (2026-12-15, isolated perf database): at 68k overage ratings on one account the cap check's sum took ~46 ms
// per event and grows linearly. EXPLAIN shows a full scan is correct (every rating of the account matches), so no index
// can help; SQL aggregation and the indexes of 20270307120100 did not change the trend.
//
// PartnerUsageOverageUse keeps, per overage authorisation, exactly what overageFor used to sum on every event:
//   - an authorisation for one meter: the live (non-void) ratings whose allocation is funded under it;
//   - an account-wide authorisation (no meter): the live overage ratings of the account whose event occurred in its window.
// Per rating the amount is amountTzs − round_half_up(amountTzs × discountPercent / 100), the same expression as before.
//
// Kept by the DATABASE, not by the service: an AFTER trigger on PartnerUsageRating subtracts the old row and adds the new
// one on every insert, update and delete, so every path that writes ratings (allocation, re-rating, corrections, voids)
// is covered, including future ones. An AFTER INSERT trigger on PartnerUsageOverageAuthorization counts what already
// exists when an authorisation is recorded. Windows, meters, accounts, allocations and event times are immutable (their
// own guards), so a total can never go stale through them. The rating's account lock serialises writers.
//
// The service reads the total; if a row is missing it falls back to the exact sum. A spec and the BL-53 script check the
// total against the sum. Test-only like every usage table ("isTest" = true). Writes are refused in an observation
// transaction (partner_observation_guard), like the ratings themselves. ADDITIVE ONLY.
//
// down: drops the triggers, functions and table (the sum path still works without them).

const NET = (r) => `(${r}."amountTzs" - floor((${r}."amountTzs" * ${r}."discountPercent")::numeric / 100 + 0.5)::bigint)`;

exports.up = async function up(knex) {
  await knex.schema.createTable('PartnerUsageOverageUse', (t) => {
    t.text('authorizationId').primary().references('id').inTable('PartnerUsageOverageAuthorization').onDelete('CASCADE');
    t.bigInteger('usedNetTzs').notNullable().defaultTo(0);
    t.integer('ratings').notNullable().defaultTo(0);
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.boolean('isTest').notNullable().defaultTo(true);
  });
  await knex.raw(`ALTER TABLE "PartnerUsageOverageUse" ADD CONSTRAINT partner_usage_overage_use_ck CHECK ("isTest" = true AND ratings >= 0)`);

  await knex.raw(`
    CREATE FUNCTION partner_usage_overage_use_apply(r "PartnerUsageRating", sign int) RETURNS void AS $$
    DECLARE f text; fid text; occ timestamptz; net bigint;
    BEGIN
      IF r.status = 'void' THEN RETURN; END IF;
      SELECT a.funding, a."fundingId" INTO f, fid FROM "PartnerUsageAllocation" a WHERE a.id = r."allocationId";
      IF f IS DISTINCT FROM 'overage' THEN RETURN; END IF;
      net := ${NET('r')};
      UPDATE "PartnerUsageOverageUse" u SET "usedNetTzs" = u."usedNetTzs" + sign * net, ratings = u.ratings + sign, "updatedAt" = now()
        FROM "PartnerUsageOverageAuthorization" o
        WHERE u."authorizationId" = o.id AND o.id = fid AND o."meterId" IS NOT NULL AND o."billingAccountId" = r."billingAccountId";
      SELECT e."occurredAt" INTO occ FROM "PartnerUsageEvent" e WHERE e.id = r."eventId";
      IF occ IS NULL THEN RETURN; END IF;
      UPDATE "PartnerUsageOverageUse" u SET "usedNetTzs" = u."usedNetTzs" + sign * net, ratings = u.ratings + sign, "updatedAt" = now()
        FROM "PartnerUsageOverageAuthorization" o
        WHERE u."authorizationId" = o.id AND o."billingAccountId" = r."billingAccountId" AND o."meterId" IS NULL
          AND o."startsAt" <= occ AND o."expiresAt" > occ;
    END $$ LANGUAGE plpgsql;

    CREATE FUNCTION partner_usage_overage_use_rating() RETURNS trigger AS $$
    BEGIN
      IF TG_OP IN ('UPDATE', 'DELETE') THEN PERFORM partner_usage_overage_use_apply(OLD, -1); END IF;
      IF TG_OP IN ('INSERT', 'UPDATE') THEN PERFORM partner_usage_overage_use_apply(NEW, 1); END IF;
      RETURN NULL;
    END $$ LANGUAGE plpgsql;

    CREATE TRIGGER partner_usage_overage_use_ins AFTER INSERT OR DELETE ON "PartnerUsageRating"
      FOR EACH ROW EXECUTE FUNCTION partner_usage_overage_use_rating();
    CREATE TRIGGER partner_usage_overage_use_upd AFTER UPDATE ON "PartnerUsageRating" FOR EACH ROW
      WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD."amountTzs" IS DISTINCT FROM NEW."amountTzs"
        OR OLD."discountPercent" IS DISTINCT FROM NEW."discountPercent" OR OLD."allocationId" IS DISTINCT FROM NEW."allocationId"
        OR OLD."eventId" IS DISTINCT FROM NEW."eventId" OR OLD."billingAccountId" IS DISTINCT FROM NEW."billingAccountId")
      EXECUTE FUNCTION partner_usage_overage_use_rating();

    CREATE FUNCTION partner_usage_overage_use_count(o "PartnerUsageOverageAuthorization") RETURNS TABLE (used bigint, n int) AS $$
      SELECT coalesce(sum(${NET('r')}), 0)::bigint, count(*)::int
      FROM "PartnerUsageRating" r JOIN "PartnerUsageAllocation" a ON a.id = r."allocationId"
      LEFT JOIN "PartnerUsageEvent" e ON e.id = r."eventId"
      WHERE a.funding = 'overage' AND r."billingAccountId" = o."billingAccountId" AND r.status <> 'void'
        AND CASE WHEN o."meterId" IS NOT NULL THEN a."fundingId" = o.id
                 ELSE e."occurredAt" >= o."startsAt" AND e."occurredAt" < o."expiresAt" END
    $$ LANGUAGE sql STABLE;

    CREATE FUNCTION partner_usage_overage_use_auth() RETURNS trigger AS $$
    BEGIN
      INSERT INTO "PartnerUsageOverageUse" ("authorizationId", "usedNetTzs", ratings)
        SELECT NEW.id, c.used, c.n FROM partner_usage_overage_use_count(NEW) c
        ON CONFLICT ("authorizationId") DO NOTHING;
      RETURN NULL;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER partner_usage_overage_use_auth_trg AFTER INSERT ON "PartnerUsageOverageAuthorization"
      FOR EACH ROW EXECUTE FUNCTION partner_usage_overage_use_auth();

    CREATE TRIGGER partner_observation_guard_trg BEFORE INSERT OR UPDATE OR DELETE ON "PartnerUsageOverageUse"
      FOR EACH ROW EXECUTE FUNCTION partner_observation_guard();
  `);
  // Authorisations recorded before this migration.
  await knex.raw(`INSERT INTO "PartnerUsageOverageUse" ("authorizationId", "usedNetTzs", ratings)
    SELECT o.id, c.used, c.n FROM "PartnerUsageOverageAuthorization" o, LATERAL partner_usage_overage_use_count(o) c
    ON CONFLICT ("authorizationId") DO NOTHING`);
};

exports.down = async function down(knex) {
  await knex.raw('DROP TRIGGER IF EXISTS partner_usage_overage_use_ins ON "PartnerUsageRating"');
  await knex.raw('DROP TRIGGER IF EXISTS partner_usage_overage_use_upd ON "PartnerUsageRating"');
  await knex.raw('DROP TRIGGER IF EXISTS partner_usage_overage_use_auth_trg ON "PartnerUsageOverageAuthorization"');
  await knex.raw('DROP TABLE IF EXISTS "PartnerUsageOverageUse"');
  await knex.raw('DROP FUNCTION IF EXISTS partner_usage_overage_use_auth()');
  await knex.raw('DROP FUNCTION IF EXISTS partner_usage_overage_use_count("PartnerUsageOverageAuthorization")');
  await knex.raw('DROP FUNCTION IF EXISTS partner_usage_overage_use_rating()');
  await knex.raw('DROP FUNCTION IF EXISTS partner_usage_overage_use_apply("PartnerUsageRating", int)');
};
