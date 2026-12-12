// Partner monetisation · P4c slice 0 (BL-36): the operational caps register agrees with the code and the registry.
// A plan, add-on or usage allowance may never promise more than a system cap; this keeps the register honest.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/infra/knex-store.mjs';
import { CAPABILITY_CAPS, OPERATION_CAPS, capabilityCap } from '../src/shared/operational-caps.mjs';
import { GYM_MAX_IMAGES } from '../src/services/owner-gym-service.mjs';
import { SMS_MAX_LENGTH, DELIVERY_MAX_CHECKS } from '../src/services/sms-service.mjs';
import { BEEM_MAX_RECIPIENTS } from '../src/integrations/sms/beem.mjs';
import { PARTNER_MEDIA_LIMITS } from '../src/shared/partner-media-rules.mjs';
import { MAX_STOCK } from '../src/shared/vendor-import-rules.mjs';

assert.equal(process.env.FITFLEX_USE_CI_DB, '1', 'runs only against the CI database');
after(() => db.destroy());

test('every limit capability in the feature registry is in the caps register, and the database holds the same cap', async () => {
  // The product registry: rows the migrations created (specs add short-lived capabilities of their own).
  const limits = await db('PartnerFeature').where({ entitlementType: 'limit', createdBy: 'migration' }).select('key', 'operationalCap');
  assert.ok(limits.length >= 10);
  for (const f of limits) {
    assert.notEqual(capabilityCap(f.key), undefined, `${f.key} is not in the operational caps register`);
    assert.equal(f.operationalCap ?? null, capabilityCap(f.key), `${f.key}: registry ${f.operationalCap} vs register ${capabilityCap(f.key)}`);
  }
  for (const c of CAPABILITY_CAPS) assert.ok(limits.some(f => f.key === c.key), `${c.key} is in the register but not a registry limit`);
  for (const c of CAPABILITY_CAPS) assert.ok(c.cap === null || (Number.isInteger(c.cap) && c.cap > 0), c.key);
  for (const c of CAPABILITY_CAPS.filter(x => x.cap === null)) assert.ok(c.note.length > 10, `${c.key}: say why there is no cap`);
});

test('every cap the register cites is the value the code enforces', () => {
  const op = key => OPERATION_CAPS.find(c => c.key === key).cap;
  assert.equal(capabilityCap('gym.gallery_photos'), GYM_MAX_IMAGES);
  assert.equal(op('sms.message_length'), SMS_MAX_LENGTH);
  assert.equal(op('sms.recipients_per_request'), BEEM_MAX_RECIPIENTS);
  assert.equal(op('sms.delivery_checks'), DELIVERY_MAX_CHECKS);
  assert.equal(op('partner_media.hero_bytes'), PARTNER_MEDIA_LIMITS.hero.maxBytes);
  assert.equal(op('partner_media.hero_pixels'), PARTNER_MEDIA_LIMITS.hero.maxPixels);
  assert.equal(op('partner_media.logo_side'), PARTNER_MEDIA_LIMITS.logo.maxSide);
  assert.equal(op('vendor_import.stock_per_row'), MAX_STOCK);
  assert.equal(new Set(OPERATION_CAPS.map(c => c.key)).size, OPERATION_CAPS.length);
});
