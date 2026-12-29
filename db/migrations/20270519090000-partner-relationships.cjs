// Partner relationships P1 (PARTNER_RELATIONSHIPS, off by default; docs/partner-relationships.md).
//   PartnerRelationship      one business FitFlex wants to work with, or already does
//   PartnerRelationshipLink  the FitFlex records it is about: a gym, an account or an organisation (exactly one per row)
//   PartnerContact           the people to talk to there; can be erased
//   PartnerActivity          what happened; append-only, only a note can be erased
//   PartnerFollowUp          what to do next, and by when
// Adds five tables and two trigger functions. No existing table, row, trigger or index changes. down: removes them.
const ts = (t, name) => t.timestamp(name, { useTz: true });
const list = values => values.map(v => `'${v}'`).join(', ');

const TYPES = ['gym', 'trainer', 'vendor', 'hotel', 'insurer', 'corporate'];
const STAGES = ['identified', 'contacted', 'engaged', 'meeting', 'evaluating', 'agreed', 'converted'];
const DISPOSITIONS = ['open', 'on_hold', 'declined', 'disqualified'];
const RESPONSES = ['none', 'no_answer', 'replied', 'call_back', 'interested', 'not_now', 'refused'];
const DECLINES = ['price_or_commission', 'does_not_want_app', 'with_competitor', 'too_small_or_seasonal', 'not_reachable', 'closing_or_moved', 'trust_or_payment', 'other'];
const SOURCES = ['field_visit', 'referral', 'social_media', 'whatsapp', 'website_enquiry', 'directory_listing', 'member_request', 'import', 'self_registration', 'claim', 'existing_partner', 'other'];
const KINDS = ['call', 'visit', 'message', 'email', 'meeting', 'demo', 'note', 'correction', 'created', 'edited', 'stage_change', 'disposition_change', 'assignment', 'link', 'unlink', 'contact_change', 'follow_up'];
const CHANNELS = ['phone', 'whatsapp', 'sms', 'email', 'in_person', 'social_media', 'video', 'other'];
const CONTACT_SOURCES = ['the_person', 'colleague', 'public_information', 'referral', 'fitflex_account', 'other'];
const TASKS = ['call', 'visit', 'message', 'email', 'meeting', 'send_information', 'other'];

// The original source is a fact about how FitFlex first heard of the business: later channels are on the activities.
const SOURCE_FIXED = `CREATE FUNCTION partner_relationship_source_fixed() RETURNS trigger AS $$
BEGIN
  IF NEW.source IS DISTINCT FROM OLD.source OR NEW."sourceRef" IS DISTINCT FROM OLD."sourceRef" OR NEW."partnerType" IS DISTINCT FROM OLD."partnerType"
     OR NEW."openedAt" IS DISTINCT FROM OLD."openedAt" OR NEW."openedBy" IS DISTINCT FROM OLD."openedBy" THEN
    RAISE EXCEPTION 'The original source of a partner relationship cannot be changed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql`;

// History is corrected by a new entry. The one permitted change removes a note's text (a personal data request).
// contactId may become empty with its contact, so it is not compared.
const APPEND_ONLY = `CREATE FUNCTION partner_activity_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'note' - 'noteErasedAt' - 'noteErasedBy' - 'contactId') = (to_jsonb(OLD) - 'note' - 'noteErasedAt' - 'noteErasedBy' - 'contactId')
       AND (NEW."contactId" IS NOT DISTINCT FROM OLD."contactId" OR NEW."contactId" IS NULL)
       AND ((NEW.note IS NOT DISTINCT FROM OLD.note AND NEW."noteErasedAt" IS NOT DISTINCT FROM OLD."noteErasedAt" AND NEW."noteErasedBy" IS NOT DISTINCT FROM OLD."noteErasedBy")
         OR (NEW.note IS NULL AND NEW."noteErasedAt" IS NOT NULL AND NEW."noteErasedBy" IS NOT NULL AND OLD."noteErasedAt" IS NULL)) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'PartnerActivity is append-only' USING ERRCODE = '23514';
END $$ LANGUAGE plpgsql`;

exports.up = async function up(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.schema.createTable('PartnerRelationship', (t) => {
    t.text('id').primary();
    t.text('partnerType').notNullable();
    t.text('name'); // empty: the linked gym's own name is shown, never a copy of it
    t.text('nameKey'); // name in comparable form, for the duplicate check
    t.text('adminRegionId').references('id').inTable('AdminArea').onUpdate('CASCADE').onDelete('RESTRICT');
    t.text('adminDistrictId').references('id').inTable('AdminArea').onUpdate('CASCADE').onDelete('RESTRICT');
    t.text('areaText');
    t.integer('knownBranches'); // how many places staff say the business has; conversion counts against it
    t.text('stage').notNullable().defaultTo('identified');
    t.text('disposition').notNullable().defaultTo('open');
    t.text('responseStatus').notNullable().defaultTo('none');
    t.text('priority').notNullable().defaultTo('normal');
    t.text('priorityReason');
    t.text('officerId').references('id').inTable('User').onUpdate('CASCADE').onDelete('SET NULL');
    t.text('source').notNullable();
    t.text('sourceRef');
    t.text('reviewOn');
    t.text('closeReason');
    t.text('closeNote');
    ts(t, 'closedAt');
    ts(t, 'convertedAt'); // first time; stays when the relationship is moved back
    ts(t, 'openedAt').notNullable().defaultTo(knex.fn.now());
    t.text('openedBy').notNullable();
    ts(t, 'updatedAt').notNullable().defaultTo(knex.fn.now());
    t.integer('version').notNullable().defaultTo(1);
    t.index(['disposition', 'stage'], 'partner_relationship_stage_idx');
    t.index(['officerId'], 'partner_relationship_officer_idx');
    t.index(['nameKey'], 'partner_relationship_name_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerRelationship" ADD CONSTRAINT partner_relationship_values_ck CHECK (
    "partnerType" IN (${list(TYPES)}) AND stage IN (${list(STAGES)}) AND disposition IN (${list(DISPOSITIONS)}) AND "responseStatus" IN (${list(RESPONSES)})
    AND priority IN ('high', 'normal', 'low') AND source IN (${list(SOURCES)}) AND version >= 1 AND ("knownBranches" IS NULL OR "knownBranches" BETWEEN 1 AND 500))`);
  await knex.raw(`ALTER TABLE "PartnerRelationship" ADD CONSTRAINT partner_relationship_disposition_ck CHECK (
    (disposition <> 'on_hold' OR "reviewOn" IS NOT NULL) AND ("reviewOn" IS NULL OR "reviewOn" ~ '^\\d{4}-\\d{2}-\\d{2}$')
    AND (disposition <> 'declined' OR COALESCE("closeReason" IN (${list(DECLINES)}), false)) AND (disposition <> 'disqualified' OR "closeNote" IS NOT NULL)
    AND ((disposition IN ('declined', 'disqualified')) = ("closedAt" IS NOT NULL)) AND (stage <> 'converted' OR "convertedAt" IS NOT NULL))`);
  await knex.raw(SOURCE_FIXED);
  await knex.raw('CREATE TRIGGER partner_relationship_source_fixed BEFORE UPDATE ON "PartnerRelationship" FOR EACH ROW EXECUTE FUNCTION partner_relationship_source_fixed()');

  const child = (t) => t.text('relationshipId').notNullable().references('id').inTable('PartnerRelationship').onUpdate('CASCADE').onDelete('CASCADE');
  await knex.schema.createTable('PartnerRelationshipLink', (t) => {
    t.text('id').primary();
    child(t);
    t.text('gymId').references('id').inTable('Gym').onUpdate('CASCADE').onDelete('RESTRICT');
    t.text('userId').references('id').inTable('User').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('organizationId').references('id').inTable('B2BOrganization').onUpdate('CASCADE').onDelete('CASCADE');
    t.text('method').notNullable();
    ts(t, 'linkedAt').notNullable().defaultTo(knex.fn.now());
    t.text('linkedBy').notNullable();
    ts(t, 'endedAt');
    t.text('endedBy');
    t.text('endReason');
    t.index(['relationshipId'], 'partner_link_relationship_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerRelationshipLink" ADD CONSTRAINT partner_link_values_ck CHECK (
    num_nonnulls("gymId", "userId", "organizationId") = 1 AND method IN ('manual', 'created_from')
    AND (("endedAt" IS NULL) = ("endedBy" IS NULL)) AND (("endedAt" IS NULL) = ("endReason" IS NULL)))`);
  // A gym is one business identity: one relationship at a time. An account or organisation may belong to several.
  await knex.raw(`CREATE UNIQUE INDEX partner_link_one_per_gym ON "PartnerRelationshipLink" ("gymId") WHERE "gymId" IS NOT NULL AND "endedAt" IS NULL`);
  await knex.raw(`CREATE UNIQUE INDEX partner_link_account_once ON "PartnerRelationshipLink" ("relationshipId", "userId") WHERE "userId" IS NOT NULL AND "endedAt" IS NULL`);
  await knex.raw(`CREATE UNIQUE INDEX partner_link_organization_once ON "PartnerRelationshipLink" ("relationshipId", "organizationId") WHERE "organizationId" IS NOT NULL AND "endedAt" IS NULL`);

  await knex.schema.createTable('PartnerContact', (t) => {
    t.text('id').primary();
    child(t);
    t.text('role').notNullable();
    t.text('name');
    t.text('phone');
    t.text('email');
    t.text('preferredLanguage');
    t.text('mayContact').notNullable().defaultTo('unknown');
    t.text('mayContactBasis');
    t.text('source').notNullable(); // where FitFlex got these details; kept when they are corrected or erased
    ts(t, 'createdAt').notNullable().defaultTo(knex.fn.now());
    t.text('createdBy').notNullable();
    ts(t, 'updatedAt').notNullable().defaultTo(knex.fn.now());
    t.integer('version').notNullable().defaultTo(1);
    ts(t, 'erasedAt');
    t.text('erasedBy');
    t.index(['relationshipId'], 'partner_contact_relationship_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerContact" ADD CONSTRAINT partner_contact_values_ck CHECK (
    role IN ('owner', 'manager', 'reception', 'finance', 'other') AND "mayContact" IN ('yes', 'no', 'unknown') AND ("preferredLanguage" IS NULL OR "preferredLanguage" IN ('en', 'sw'))
    AND source IN (${list(CONTACT_SOURCES)})
    AND CASE WHEN "erasedAt" IS NULL THEN name IS NOT NULL ELSE num_nonnulls(name, phone, email, "mayContactBasis") = 0 AND "erasedBy" IS NOT NULL END)`);

  await knex.schema.createTable('PartnerActivity', (t) => {
    t.text('id').primary();
    child(t);
    t.text('kind').notNullable();
    t.text('channel');
    ts(t, 'at').notNullable(); // when it happened
    ts(t, 'recordedAt').notNullable().defaultTo(knex.fn.now());
    t.text('by').notNullable();
    t.text('contactId').references('id').inTable('PartnerContact').onUpdate('CASCADE').onDelete('SET NULL');
    t.text('responseStatus');
    t.text('note');
    t.jsonb('data').notNullable().defaultTo('{}'); // codes and ids only: never contact details
    t.text('correctsId').references('id').inTable('PartnerActivity').onUpdate('CASCADE').onDelete('CASCADE');
    ts(t, 'noteErasedAt');
    t.text('noteErasedBy');
    t.index(['relationshipId', 'at'], 'partner_activity_relationship_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerActivity" ADD CONSTRAINT partner_activity_values_ck CHECK (
    kind IN (${list(KINDS)}) AND (channel IS NULL OR channel IN (${list(CHANNELS)})) AND ("responseStatus" IS NULL OR "responseStatus" IN (${list(RESPONSES)}))
    AND ((kind = 'correction') = ("correctsId" IS NOT NULL)))`);
  await knex.raw('CREATE UNIQUE INDEX partner_activity_corrected_once ON "PartnerActivity" ("correctsId") WHERE "correctsId" IS NOT NULL');
  await knex.raw(APPEND_ONLY);
  await knex.raw('CREATE TRIGGER partner_activity_append_only BEFORE UPDATE OR DELETE ON "PartnerActivity" FOR EACH ROW EXECUTE FUNCTION partner_activity_append_only()');

  await knex.schema.createTable('PartnerFollowUp', (t) => {
    t.text('id').primary();
    child(t);
    t.text('dueOn').notNullable();
    t.text('kind').notNullable();
    t.text('note');
    t.text('assignedTo').references('id').inTable('User').onUpdate('CASCADE').onDelete('SET NULL');
    t.text('status').notNullable().defaultTo('open');
    ts(t, 'createdAt').notNullable().defaultTo(knex.fn.now());
    t.text('createdBy').notNullable();
    ts(t, 'closedAt');
    t.text('closedBy');
    t.index(['relationshipId'], 'partner_follow_up_relationship_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerFollowUp" ADD CONSTRAINT partner_follow_up_values_ck CHECK (
    kind IN (${list(TASKS)}) AND status IN ('open', 'done', 'cancelled') AND "dueOn" ~ '^\\d{4}-\\d{2}-\\d{2}$'
    AND ((status = 'open') = ("closedAt" IS NULL)) AND ((status = 'open') = ("closedBy" IS NULL)))`);
  await knex.raw(`CREATE INDEX partner_follow_up_open_idx ON "PartnerFollowUp" ("assignedTo", "dueOn") WHERE status = 'open'`);
};

exports.down = async function down(knex) {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  for (const t of ['PartnerFollowUp', 'PartnerActivity', 'PartnerContact', 'PartnerRelationshipLink', 'PartnerRelationship']) await knex.schema.dropTableIfExists(t);
  await knex.raw('DROP FUNCTION IF EXISTS partner_activity_append_only()');
  await knex.raw('DROP FUNCTION IF EXISTS partner_relationship_source_fixed()');
};
