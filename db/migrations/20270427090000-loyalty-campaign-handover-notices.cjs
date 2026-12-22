// FitFlex Rewards (internal name Loyalty) · M7-1D — persistent owner handover and recipient-specific notices
// (D-R94 owner action item, D-R95 inventory warnings, D-R99 "Ready for owner", D-R100 notices).
//
// Why new tables and not the existing Notification inbox (assessed 2026-12-22):
//   - Notification rows are one per user, written by notify(), which always attempts push (and WhatsApp): M7-1D must
//     not deliver anything (delivery is M9).
//   - it has no action-required / resolution state separate from read, no gym scope and no dedupe key, so it cannot
//     re-check a person's CURRENT permission when the notice is read, nor stop duplicates from retries.
//   PartnerBillingNotification is a billing outbox with its own states. So: one event table, one per-recipient read
//   table; visibility is worked out at read time from the reader's current gym role (revocation hides at once). M9
//   can deliver from LoyaltyCampaignNotice later without changing it.
//
//   LoyaltyCampaignNotice         one row per event (unique dedupeKey); audience owner | gym | person; actionRequired;
//                                 resolvedAt/resolvedBy/resolution set once (reading never resolves). Never deleted.
//   LoyaltyCampaignNoticeReceipt  (noticeId, userId) → readAt: one person reading marks it read for that person only.
//   LoyaltyCampaignHandover       manager → owner "Ready for owner" record per terms version; fingerprint of the terms it
//                                 covers; ready → returned | submitted | stale | withdrawn, once. One ready per campaign.
//   LoyaltyInventoryWarning       per campaign: the highest warning level raised in the current arming epoch.
//
// Additive. Down refuses while any notice, handover or warning state exists (fail closed: the record is evidence).

const KINDS = ['handover_ready', 'handover_returned', 'manager_pause', 'inventory_low', 'inventory_critical', 'inventory_full'];
const AUDIENCES = ['owner', 'gym', 'person'];
const RESOLUTIONS = ['acknowledged', 'submitted', 'returned', 'invalidated', 'withdrawn', 'resumed', 'rearmed', 'superseded'];
const HANDOVER = ['ready', 'returned', 'submitted', 'stale', 'withdrawn'];
const LEVELS = ['low', 'critical', 'full'];
const list = v => v.map(x => `'${x}'`).join(', ');

exports.up = async function up(knex) {
  const ts = (t, name) => t.timestamp(name, { precision: 3 });
  await knex.schema.createTable('LoyaltyCampaignNotice', (t) => {
    t.text('id').primary();
    t.text('gymId').notNullable().references('id').inTable('Gym').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('campaignId').notNullable().references('id').inTable('LoyaltyCampaign').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('kind').notNullable();
    t.text('audience').notNullable();
    t.text('recipientUserId');
    t.boolean('actionRequired').notNullable().defaultTo(false);
    t.text('dedupeKey').notNullable().unique();
    t.jsonb('data').notNullable().defaultTo('{}');
    t.text('createdBy').notNullable();
    ts(t, 'createdAt').notNullable();
    ts(t, 'resolvedAt');
    t.text('resolvedBy');
    t.text('resolution');
    t.index(['gymId', 'createdAt']);
    t.index(['campaignId']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyCampaignNotice"
    ADD CONSTRAINT loyaltynotice_kind_check CHECK (kind IN (${list(KINDS)})),
    ADD CONSTRAINT loyaltynotice_audience_check CHECK (audience IN (${list(AUDIENCES)}) AND ((audience = 'person') = ("recipientUserId" IS NOT NULL))),
    ADD CONSTRAINT loyaltynotice_resolution_check CHECK (resolution IS NULL OR resolution IN (${list(RESOLUTIONS)})),
    ADD CONSTRAINT loyaltynotice_resolved_check CHECK ((("resolvedAt" IS NULL) = (resolution IS NULL)) AND (("resolvedAt" IS NULL) = ("resolvedBy" IS NULL))
      AND ("resolvedAt" IS NULL OR "actionRequired"))`);
  // Append-only except a single resolution of an action item.
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_notice_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'LoyaltyCampaignNotice: notices are kept' USING ERRCODE = 'P0001'; END IF;
      IF (to_jsonb(NEW) - ARRAY['resolvedAt','resolvedBy','resolution']) <> (to_jsonb(OLD) - ARRAY['resolvedAt','resolvedBy','resolution'])
         OR (OLD."resolvedAt" IS NOT NULL AND (to_jsonb(NEW) <> to_jsonb(OLD))) THEN
        RAISE EXCEPTION 'LoyaltyCampaignNotice: only an open action can be resolved, once' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltynotice_guard BEFORE UPDATE OR DELETE ON "LoyaltyCampaignNotice" FOR EACH ROW EXECUTE FUNCTION loyalty_notice_guard()`);

  await knex.schema.createTable('LoyaltyCampaignNoticeReceipt', (t) => {
    t.text('noticeId').notNullable().references('id').inTable('LoyaltyCampaignNotice').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('userId').notNullable();
    ts(t, 'readAt').notNullable();
    t.primary(['noticeId', 'userId']);
  });

  await knex.schema.createTable('LoyaltyCampaignHandover', (t) => {
    t.text('id').primary();
    t.text('campaignId').notNullable().references('id').inTable('LoyaltyCampaign').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('gymId').notNullable();
    t.text('termsId').notNullable().references('id').inTable('LoyaltyCampaignTerms').onDelete('RESTRICT').onUpdate('CASCADE');
    t.integer('termsVersion').notNullable();
    t.boolean('revision').notNullable();
    t.text('fingerprint').notNullable();
    t.text('status').notNullable().defaultTo('ready');
    t.text('note');
    t.text('preparedBy').notNullable();
    ts(t, 'preparedAt').notNullable();
    t.text('closedBy');
    ts(t, 'closedAt');
    t.text('closeReason');
    t.index(['campaignId', 'preparedAt']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyCampaignHandover"
    ADD CONSTRAINT loyaltyhandover_status_check CHECK (status IN (${list(HANDOVER)})),
    ADD CONSTRAINT loyaltyhandover_note_check CHECK (note IS NULL OR char_length(note) <= 500),
    ADD CONSTRAINT loyaltyhandover_closed_check CHECK ((status = 'ready') = ("closedAt" IS NULL) AND ("closedAt" IS NULL) = ("closedBy" IS NULL))`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltyhandover_one_ready_uq ON "LoyaltyCampaignHandover" ("campaignId") WHERE status = 'ready'`);
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_handover_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'LoyaltyCampaignHandover: handovers are kept' USING ERRCODE = 'P0001'; END IF;
      IF OLD.status <> 'ready' OR (to_jsonb(NEW) - ARRAY['status','closedBy','closedAt','closeReason']) <> (to_jsonb(OLD) - ARRAY['status','closedBy','closedAt','closeReason']) THEN
        RAISE EXCEPTION 'LoyaltyCampaignHandover: only a ready handover can be closed, once' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltyhandover_guard BEFORE UPDATE OR DELETE ON "LoyaltyCampaignHandover" FOR EACH ROW EXECUTE FUNCTION loyalty_handover_guard()`);

  await knex.schema.createTable('LoyaltyInventoryWarning', (t) => {
    t.text('campaignId').primary().references('id').inTable('LoyaltyCampaign').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('level');
    t.integer('epoch').notNullable().defaultTo(0);
    ts(t, 'updatedAt').notNullable();
  });
  await knex.raw(`ALTER TABLE "LoyaltyInventoryWarning" ADD CONSTRAINT loyaltywarning_level_check CHECK (level IS NULL OR level IN (${list(LEVELS)})), ADD CONSTRAINT loyaltywarning_epoch_check CHECK (epoch >= 0)`);
};

exports.down = async function down(knex) {
  const { n } = (await knex.raw(`SELECT (SELECT count(*) FROM "LoyaltyCampaignNotice") + (SELECT count(*) FROM "LoyaltyCampaignHandover")
    + (SELECT count(*) FROM "LoyaltyInventoryWarning") AS n`)).rows[0];
  if (Number(n) > 0) throw new Error(`loyalty-campaign-handover-notices down: ${n} row(s) exist; rollback fails closed so the record is kept`);
  await knex.schema.dropTable('LoyaltyInventoryWarning');
  await knex.raw('DROP TRIGGER IF EXISTS loyaltyhandover_guard ON "LoyaltyCampaignHandover"');
  await knex.raw('DROP FUNCTION IF EXISTS loyalty_handover_guard()');
  await knex.schema.dropTable('LoyaltyCampaignHandover');
  await knex.schema.dropTable('LoyaltyCampaignNoticeReceipt');
  await knex.raw('DROP TRIGGER IF EXISTS loyaltynotice_guard ON "LoyaltyCampaignNotice"');
  await knex.raw('DROP FUNCTION IF EXISTS loyalty_notice_guard()');
  await knex.schema.dropTable('LoyaltyCampaignNotice');
};

exports.KINDS = KINDS;
exports.AUDIENCES = AUDIENCES;
exports.RESOLUTIONS = RESOLUTIONS;
exports.HANDOVER = HANDOVER;
exports.TABLES = ['LoyaltyCampaignNotice', 'LoyaltyCampaignNoticeReceipt', 'LoyaltyCampaignHandover', 'LoyaltyInventoryWarning'];
