// Acquisition gateway — the pure rules (src/shared/acquisition.mjs): store-address checks (the open-redirect defence),
// the campaign-value sanitiser, event and source validation, the report range and the TestFlight expiry thresholds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateStoreUrl, safeStoreUrl, validateConfigPatch, availabilityProblem, publicDistribution,
  cleanAttribution, cleanPage, validateAcquisitionEvent, validateUserSource, ACQUISITION_EVENTS, HEARD_VIA,
  expiryState, expiryAlert, eventOriginAllowed, acquisitionOrigins, reportRange, eatDay,
} from '../src/shared/acquisition.mjs';

const PLAY = 'https://play.google.com/store/apps/details?id=com.fitflexafrica.mobile';
const TF = 'https://testflight.apple.com/join/AbCd1234';
const STORE = 'https://apps.apple.com/tz/app/fitflex-africa/id1234567890';
const ok = (field, raw, env) => assert.equal(validateStoreUrl(field, raw, env).error, undefined, `${field} should accept ${raw}`);
const refused = (field, raw, env) => assert.deepEqual(validateStoreUrl(field, raw, env), { error: 'invalid_url', status: 400, field }, `${field} should refuse ${JSON.stringify(raw)}`);

test('good store addresses pass and come back normalised; empty clears', () => {
  assert.deepEqual(validateStoreUrl('androidUrl', PLAY), { value: PLAY });
  assert.deepEqual(validateStoreUrl('androidUrl', `  ${PLAY}&hl=sw  `), { value: `${PLAY}&hl=sw` });
  assert.deepEqual(validateStoreUrl('iosTestflightUrl', TF), { value: TF });
  assert.deepEqual(validateStoreUrl('iosAppStoreUrl', STORE), { value: STORE });
  ok('iosAppStoreUrl', 'https://apps.apple.com/app/id123456');
  ok('iosAppStoreUrl', 'https://apps.apple.com/us/app/id1234567890');
  ok('iosAppStoreUrl', 'https://apps.apple.com/app/fitflex/id1234567890?pt=1&ct=join');
  for (const field of ['androidUrl', 'iosTestflightUrl', 'iosAppStoreUrl']) {
    for (const empty of ['', '   ', null, undefined]) assert.deepEqual(validateStoreUrl(field, empty), { value: null });
  }
  assert.throws(() => validateStoreUrl('somewhereElse', PLAY));
});

test('hostile and near-miss TestFlight addresses are refused', () => {
  for (const raw of [
    'http://testflight.apple.com/join/AbCd1234',
    'javascript:alert(1)',
    'javascript://testflight.apple.com/join/AbCd1234',
    'data:text/html,https://testflight.apple.com/join/AbCd1234',
    'https://testflight.apple.com.evil.com/join/abc',
    'https://testflight.apple.com.evil.com/join/AbCd1234',
    'https://evil.com/?x=testflight.apple.com/join/abc',
    'https://evil.com/?x=https://testflight.apple.com/join/AbCd1234',
    'https://evil.com/join/AbCd1234#testflight.apple.com',
    'https://testflight.apple.com@evil.com/join/x',
    'https://testflight.apple.com@evil.com/join/AbCd1234',
    'https://user:pass@testflight.apple.com/join/AbCd1234',
    'https://user@testflight.apple.com/join/AbCd1234',
    'https://testflight.apple.com:8443/join/AbCd1234',
    'https://testflight.apple.com:443/join/AbCd1234',
    'https://testflight.apple.com./join/AbCd1234',
    'https://xtestflight.apple.com/join/AbCd1234',
    'https://testflight.apple.com/join%2FAbCd1234',
    'https://testflight.apple.com/join/AbCd%2F1234',
    'https://testflight.apple.com/join/../join/AbCd1234/extra',
    'https://testflight.apple.com/join/AbCd1234/',
    'https://testflight.apple.com/join/AbCd1234?next=https://evil.com',
    'https://testflight.apple.com/join/AbCd1234#x',
    'https://testflight.apple.com/join/abc',                 // too short
    'https://testflight.apple.com/join/AbCd1234AbCd1234A',   // too long
    'https://testflight.apple.com/join/AbCd-1234',
    'https://testflight.apple.com\\@evil.com/join/AbCd1234',
    'https://testflight.apple.com/join/AbCd\n1234',   // (white space around a pasted address is trimmed; inside it is refused)
    'https://testflight.apple.com/jo\tin/AbCd1234',
    ' https://evil.com',
    '//testflight.apple.com/join/AbCd1234',
    'testflight.apple.com/join/AbCd1234',
    `https://testflight.apple.com/join/AbCd1234${'a'.repeat(300)}`,
    42, {}, [], true,
  ]) refused('iosTestflightUrl', raw);
});

test('hostile and near-miss Google Play addresses are refused, wrong package included', () => {
  for (const raw of [
    'http://play.google.com/store/apps/details?id=com.fitflexafrica.mobile',
    'https://play.google.com/store/apps/details?id=com.evil.app',
    'https://play.google.com/store/apps/details?id=com.fitflexafrica.mobile.evil',
    'https://play.google.com/store/apps/details',
    'https://play.google.com/store/apps/details?id=com.evil.app&id=com.fitflexafrica.mobile',
    'https://play.google.com/store/apps/details?id=com.fitflexafrica.mobile&id=com.evil.app',
    'https://play.google.com/store/apps/details?id=com.fitflexafrica.mobile&url=https://evil.com',
    'https://play.google.com/store/apps/details?id=com.fitflexafrica.mobile#x',
    'https://play.google.com/store/apps/details/?id=com.fitflexafrica.mobile',
    'https://play.google.com/store/apps%2Fdetails?id=com.fitflexafrica.mobile',
    'https://play.google.com/store/apps/dev?id=com.fitflexafrica.mobile',
    'https://play.google.com.evil.com/store/apps/details?id=com.fitflexafrica.mobile',
    'https://play.google.com@evil.com/store/apps/details?id=com.fitflexafrica.mobile',
    'https://play.google.com:444/store/apps/details?id=com.fitflexafrica.mobile',
    'https://evil.com/store/apps/details?id=com.fitflexafrica.mobile',
    'market://details?id=com.fitflexafrica.mobile',
    TF,
  ]) refused('androidUrl', raw);
});

test('the Android package can be overridden by ANDROID_APP_ID, and the default no longer passes then', () => {
  const env = { ANDROID_APP_ID: 'africa.fitflex.staging' };
  ok('androidUrl', 'https://play.google.com/store/apps/details?id=africa.fitflex.staging', env);
  refused('androidUrl', PLAY, env);
  ok('androidUrl', PLAY, { ANDROID_APP_ID: '  ' });
});

test('hostile and near-miss App Store addresses are refused', () => {
  for (const raw of [
    'http://apps.apple.com/app/id1234567890',
    'https://apps.apple.com.evil.com/app/id1234567890',
    'https://apps.apple.com@evil.com/app/id1234567890',
    'https://apps.apple.com:8080/app/id1234567890',
    'https://evil.com/app/id1234567890',
    'https://itunes.apple.com/app/id1234567890',
    'https://apps.apple.com/app/id12345',                 // too few digits
    'https://apps.apple.com/app/id1234567890123',         // too many
    'https://apps.apple.com/app/idabcdefg',
    'https://apps.apple.com/TZ/app/id1234567890',
    'https://apps.apple.com/tza/app/id1234567890',
    'https://apps.apple.com/tz/app/a/b/id1234567890',
    'https://apps.apple.com/tz/app/id1234567890/',
    'https://apps.apple.com/tz/developer/id1234567890',
    'https://apps.apple.com/app/id1234567890#x',
    TF, PLAY,
  ]) refused('iosAppStoreUrl', raw);
});

test('safeStoreUrl gives the address only while it still passes', () => {
  assert.equal(safeStoreUrl('iosTestflightUrl', TF), TF);
  assert.equal(safeStoreUrl('iosTestflightUrl', 'https://evil.com/join/AbCd1234'), null);
  assert.equal(safeStoreUrl('iosTestflightUrl', null), null);
});

test('a config patch keeps only what was sent, normalises it, and names the bad field', () => {
  assert.deepEqual(validateConfigPatch({}), { patch: {} });
  assert.deepEqual(validateConfigPatch({ reason: 'x', expectedVersion: 1, version: 9, updatedBy: 'me', id: 'other' }), { patch: {} });
  const { patch } = validateConfigPatch({
    androidUrl: PLAY, androidAvailable: true, iosTestflightUrl: '', iosChannel: 'testflight', maintenanceEn: '  Back soon\u0007 ',
    maintenanceSw: '', testflightBuildLabel: ' 1.0.5 (42) ', testflightBuildExpiresAt: '2027-03-20T00:00:00+03:00', lastVerifiedAt: null,
  });
  assert.deepEqual(patch, {
    androidUrl: PLAY, androidAvailable: true, iosTestflightUrl: null, iosChannel: 'testflight', maintenanceEn: 'Back soon',
    maintenanceSw: null, lastVerifiedAt: null, testflightBuildLabel: '1.0.5 (42)', testflightBuildExpiresAt: '2027-03-19T21:00:00.000Z',
  });
  assert.deepEqual(validateConfigPatch({ iosTestflightUrl: 'https://evil.com/join/AbCd1234' }), { error: 'invalid_url', status: 400, field: 'iosTestflightUrl' });
  assert.deepEqual(validateConfigPatch({ androidUrl: 7 }), { error: 'invalid_url', status: 400, field: 'androidUrl' });
  for (const [body, field] of [
    [{ androidAvailable: 'true' }, 'androidAvailable'], [{ iosAvailable: 1 }, 'iosAvailable'], [{ iosChannel: 'beta' }, 'iosChannel'],
    [{ iosInstructionsEn: 'x'.repeat(601) }, 'iosInstructionsEn'], [{ maintenanceSw: 5 }, 'maintenanceSw'],
    [{ testflightBuildLabel: 'x'.repeat(41) }, 'testflightBuildLabel'],
  ]) assert.deepEqual(validateConfigPatch(body), { error: 'invalid_field', status: 400, field }, field);
  assert.equal(validateConfigPatch({ iosInstructionsSw: 'x'.repeat(600) }).patch.iosInstructionsSw.length, 600);
  // Times: ISO-8601 as the portal sends them; null or '' clears; anything unparseable is invalid_date.
  assert.deepEqual(validateConfigPatch({ testflightBuildExpiresAt: '2027-03-15T20:59:59.000Z', lastVerifiedAt: '2027-01-05T09:00:00Z' }).patch,
    { lastVerifiedAt: '2027-01-05T09:00:00.000Z', testflightBuildExpiresAt: '2027-03-15T20:59:59.000Z' });
  assert.deepEqual(validateConfigPatch({ testflightBuildExpiresAt: '', lastVerifiedAt: null }).patch, { lastVerifiedAt: null, testflightBuildExpiresAt: null });
  for (const field of ['testflightBuildExpiresAt', 'lastVerifiedAt']) {
    for (const v of ['soon', '15/03/2027', '2027-13-45T00:00:00.000Z', 'March 15, 2027', 1700000000000, true, {}]) {
      assert.deepEqual(validateConfigPatch({ [field]: v }), { error: 'invalid_date', status: 400, field }, `${field} ${JSON.stringify(v)}`);
    }
  }
  // Only changed fields are sent; a cleared text or address is null ('' too).
  assert.deepEqual(validateConfigPatch({ maintenanceEn: null, iosAppStoreUrl: null }).patch, { iosAppStoreUrl: null, maintenanceEn: null });
  assert.deepEqual(validateConfigPatch({ maintenanceEn: '', iosAppStoreUrl: '' }).patch, { iosAppStoreUrl: null, maintenanceEn: null });
});

test('a platform cannot be available without the address of its channel', () => {
  const base = { androidAvailable: false, androidUrl: null, iosAvailable: false, iosChannel: 'none', iosTestflightUrl: null, iosAppStoreUrl: null };
  const missing = field => ({ error: 'channel_url_missing', status: 400, field });
  assert.equal(availabilityProblem(base), null);
  assert.deepEqual(availabilityProblem({ ...base, androidAvailable: true }), missing('androidUrl'));
  assert.equal(availabilityProblem({ ...base, androidAvailable: true, androidUrl: PLAY }), null);
  assert.deepEqual(availabilityProblem({ ...base, iosAvailable: true }), missing('iosChannel'));
  assert.deepEqual(availabilityProblem({ ...base, iosAvailable: true, iosChannel: 'testflight', iosAppStoreUrl: STORE }), missing('iosTestflightUrl'));
  assert.deepEqual(availabilityProblem({ ...base, iosAvailable: true, iosChannel: 'app_store', iosTestflightUrl: TF }), missing('iosAppStoreUrl'));
  assert.equal(availabilityProblem({ ...base, iosAvailable: true, iosChannel: 'app_store', iosAppStoreUrl: STORE }), null);
  // An address may be saved ahead of switching the channel on.
  assert.equal(availabilityProblem({ ...base, iosChannel: 'testflight' }), null);
});

test('the public view shows only the channel in use, re-checks addresses, and leaks nothing else', () => {
  const row = {
    version: 7, androidUrl: PLAY, androidAvailable: true, iosTestflightUrl: TF, iosAppStoreUrl: STORE, iosChannel: 'testflight', iosAvailable: true,
    maintenanceEn: null, maintenanceSw: '', iosInstructionsEn: 'Install TestFlight first', iosInstructionsSw: 'Sakinisha TestFlight kwanza',
    lastVerifiedAt: new Date('2027-01-05T09:00:00.000Z'), testflightBuildLabel: '1.0.5 (42)', testflightBuildExpiresAt: new Date('2027-03-20T00:00:00.000Z'),
    updatedBy: 'usr_admin_secret', updatedAt: new Date('2027-01-05T09:00:00.000Z'),
  };
  const view = publicDistribution(row);
  assert.deepEqual(view, {
    enabled: true, version: 7, android: { available: true, url: PLAY }, ios: { available: true, channel: 'testflight', url: TF, beta: true },
    maintenance: { en: null, sw: null }, iosInstructions: { en: 'Install TestFlight first', sw: 'Sakinisha TestFlight kwanza' },
    verifiedAt: '2027-01-05T09:00:00.000Z',
  });
  const text = JSON.stringify(view);
  for (const secret of [STORE, '1.0.5 (42)', '2027-03-20', 'usr_admin_secret']) assert.ok(!text.includes(secret), secret);

  const store = publicDistribution({ ...row, iosChannel: 'app_store' });
  assert.deepEqual(store.ios, { available: true, channel: 'app_store', url: STORE, beta: false });
  assert.ok(!JSON.stringify(store).includes(TF));

  // Switched off: no address at all, even though one is saved.
  const off = publicDistribution({ ...row, androidAvailable: false, iosAvailable: false });
  assert.deepEqual([off.android, off.ios], [{ available: false, url: null }, { available: false, channel: 'testflight', url: null, beta: true }]);
  // A stored address that no longer passes (tampered row, or the package id changed) is not served.
  const tampered = publicDistribution({ ...row, iosTestflightUrl: 'https://evil.com/join/AbCd1234', androidUrl: 'https://play.google.com/store/apps/details?id=com.evil.app' });
  assert.deepEqual([tampered.android, tampered.ios.available, tampered.ios.url], [{ available: false, url: null }, false, null]);
  assert.deepEqual(publicDistribution(row, { ANDROID_APP_ID: 'other.app' }).android, { available: false, url: null });
  assert.deepEqual(publicDistribution({ ...row, iosChannel: 'none' }).ios, { available: false, channel: 'none', url: null, beta: false });
});

test('campaign values are trimmed and lower-cased; anything else is null', () => {
  assert.equal(cleanAttribution('  Instagram '), 'instagram');
  assert.equal(cleanAttribution('jan-launch_2027.v2'), 'jan-launch_2027.v2');
  assert.equal(cleanAttribution(2027), '2027');
  assert.equal(cleanAttribution('a'.repeat(64)), 'a'.repeat(64));
  for (const bad of ['', '   ', 'a'.repeat(65), '-lead', '.x', '_x', 'two words', 'a/b', 'a?b=c', '<script>', 'café', 'a@b.com', '+255712345678', null, undefined, {}, [], true]) {
    assert.equal(cleanAttribution(bad), null, JSON.stringify(bad));
  }
});

test('a page is a path with no query string', () => {
  assert.equal(cleanPage('/join?utm_source=x&phone=0712'), '/join');
  assert.equal(cleanPage('/join/#top'), '/join/');
  assert.equal(cleanPage(`/${'a'.repeat(200)}`).length, 120);
  for (const bad of ['join', 'https://evil.com/join', '//evil.com/join', '', null, 5]) assert.equal(cleanPage(bad), '', JSON.stringify(bad));
});

test('an event is kept only with a known name and a well-formed visit id', () => {
  const visitId = 'k3J9x0QmVt1b7Zc2LpXa';
  const body = { event: 'android_click', visitId, platform: 'android', lang: 'sw', page: '/join?x=1', attribution: { source: 'Instagram', medium: 'social', campaign: 'jan launch', content: 'reel-1', partner: 'gym-msasani', ref: 'TR-0042' }, ip: '1.2.3.4', userAgent: 'x' };
  assert.deepEqual(validateAcquisitionEvent(body), {
    event: 'android_click', visitId, platform: 'android', lang: 'sw', page: '/join',
    source: 'instagram', medium: 'social', campaign: null, content: 'reel-1', partner: 'gym-msasani', ref: 'tr-0042',
  });
  assert.deepEqual(validateAcquisitionEvent({ event: 'page_view', visitId }), {
    event: 'page_view', visitId, platform: 'other', lang: 'en', page: '', source: null, medium: null, campaign: null, content: null, partner: null, ref: null,
  });
  assert.equal(validateAcquisitionEvent({ ...body, platform: 'windows-phone', lang: 'fr', attribution: 'x' }).platform, 'other');
  assert.equal(validateAcquisitionEvent({ ...body, lang: 'fr' }).lang, 'en');
  for (const event of ACQUISITION_EVENTS) assert.equal(validateAcquisitionEvent({ event, visitId }).event, event);
  for (const bad of [
    null, 'x', [], {}, { event: 'page_view' }, { visitId }, { ...body, event: 'install' }, { ...body, event: ['page_view'] },
    { ...body, visitId: 'short' }, { ...body, visitId: 'a'.repeat(41) }, { ...body, visitId: 'has space in the id!!' }, { ...body, visitId: 1234567890123456 },
  ]) assert.equal(validateAcquisitionEvent(bad), null, JSON.stringify(bad));
});

test('a person\'s own source needs a method and at least one usable answer', () => {
  assert.deepEqual(validateUserSource({ method: 'self_reported', heardVia: 'instagram' }),
    { value: { method: 'self_reported', heardVia: 'instagram', source: null, medium: null, campaign: null, partner: null, ref: null } });
  assert.deepEqual(validateUserSource({ method: 'link', heardVia: 'carrier-pigeon', source: 'IG', medium: 'social', campaign: 'Jan-Launch', partner: 'gym msasani', ref: 'tr-1' }),
    { value: { method: 'link', heardVia: null, source: 'ig', medium: 'social', campaign: 'jan-launch', partner: null, ref: 'tr-1' } });
  for (const v of HEARD_VIA) assert.equal(validateUserSource({ method: 'self_reported', heardVia: v }).value.heardVia, v);
  for (const body of [null, {}, { heardVia: 'friend' }, { method: 'guess', heardVia: 'friend' }]) assert.deepEqual(validateUserSource(body), { error: 'invalid_method', status: 400 });
  for (const body of [{ method: 'link' }, { method: 'self_reported', heardVia: 'telepathy' }, { method: 'link', medium: 'social' }, { method: 'link', campaign: 'two words', partner: '', ref: null }]) {
    assert.deepEqual(validateUserSource(body), { error: 'nothing_to_save', status: 400 }, JSON.stringify(body));
  }
});

test('events are counted from the listed origins; no Origin only off production', () => {
  assert.deepEqual(acquisitionOrigins({}), ['https://www.fitflex.africa', 'https://fitflex.africa']);
  assert.deepEqual(acquisitionOrigins({ ACQUISITION_ORIGINS: ' https://a.example , https://*.preview.example ' }), ['https://a.example', 'https://*.preview.example']);
  const prod = { NODE_ENV: 'production' };
  assert.equal(eventOriginAllowed('https://www.fitflex.africa', prod), true);
  assert.equal(eventOriginAllowed('https://fitflex.africa', prod), true);
  for (const o of ['https://evil.com', 'http://www.fitflex.africa', 'https://www.fitflex.africa.evil.com', 'https://xfitflex.africa', 'null']) {
    assert.equal(eventOriginAllowed(o, prod), false, o);
    assert.equal(eventOriginAllowed(o, {}), false, o);
  }
  assert.equal(eventOriginAllowed(undefined, prod), false);
  assert.equal(eventOriginAllowed('', prod), false);
  assert.equal(eventOriginAllowed(undefined, { NODE_ENV: 'test' }), true);
  assert.equal(eventOriginAllowed(undefined, {}), true);
  const custom = { NODE_ENV: 'production', ACQUISITION_ORIGINS: 'https://*.preview.example' };
  assert.equal(eventOriginAllowed('https://pr-12.preview.example', custom), true);
  assert.equal(eventOriginAllowed('https://www.fitflex.africa', custom), false);
});

test('expiry state: unknown, ok, 30 / 14 / 7 day warnings, expired', () => {
  const now = new Date('2027-01-01T00:00:00.000Z');
  const inDays = d => new Date(now.getTime() + d * 86_400_000);
  assert.deepEqual(expiryState(null, now), { daysLeft: null, state: 'unknown' });
  assert.deepEqual(expiryState('not a date', now), { daysLeft: null, state: 'unknown' });
  assert.deepEqual(expiryState(inDays(90), now), { daysLeft: 90, state: 'ok' });
  assert.deepEqual(expiryState(inDays(31), now), { daysLeft: 31, state: 'ok' });
  assert.deepEqual(expiryState(inDays(30.5), now), { daysLeft: 30, state: 'warn_30' });
  assert.deepEqual(expiryState(inDays(30), now), { daysLeft: 30, state: 'warn_30' });
  assert.deepEqual(expiryState(inDays(15), now), { daysLeft: 15, state: 'warn_30' });
  assert.deepEqual(expiryState(inDays(14), now), { daysLeft: 14, state: 'warn_14' });
  assert.deepEqual(expiryState(inDays(8), now), { daysLeft: 8, state: 'warn_14' });
  assert.deepEqual(expiryState(inDays(7), now), { daysLeft: 7, state: 'warn_7' });
  assert.deepEqual(expiryState(inDays(0.25), now), { daysLeft: 0, state: 'warn_7' });
  assert.deepEqual(expiryState(now, now), { daysLeft: 0, state: 'expired' });
  assert.deepEqual(expiryState(inDays(-2.5), now), { daysLeft: -3, state: 'expired' });
  assert.equal(expiryState(inDays(10).toISOString(), now).state, 'warn_14');
});

test('expiry alerts: one per build and threshold, only while TestFlight is the channel in use', () => {
  const now = new Date('2027-01-01T00:00:00.000Z');
  const inDays = d => new Date(now.getTime() + d * 86_400_000);
  const cfg = (days, extra = {}) => ({ iosChannel: 'testflight', iosAvailable: true, testflightBuildLabel: '1.0.5 (42)', testflightBuildExpiresAt: days == null ? null : inDays(days), ...extra });
  assert.equal(expiryAlert(cfg(60), now), null);
  assert.equal(expiryAlert(cfg(5, { iosChannel: 'app_store' }), now), null);
  assert.equal(expiryAlert(cfg(5, { iosAvailable: false }), now), null);
  assert.equal(expiryAlert(cfg(null, { iosChannel: 'none' }), now), null);
  assert.equal(expiryAlert(null, now), null);

  const keys = [30, 22, 14, 9, 7, 1, -1].map(d => expiryAlert(cfg(d), now));
  assert.deepEqual(keys.map(a => a.dedupeKey), [
    'testflight-expiry:1.0.5 (42):30', 'testflight-expiry:1.0.5 (42):30', 'testflight-expiry:1.0.5 (42):14', 'testflight-expiry:1.0.5 (42):14',
    'testflight-expiry:1.0.5 (42):7', 'testflight-expiry:1.0.5 (42):7', 'testflight-expiry:1.0.5 (42):expired',
  ]);
  assert.ok(keys.every(a => a.severity === 'high' && a.type === 'testflight_expiry'));
  assert.match(keys[5].title, /expires in 1 day \(2027-01-02\)/);
  assert.match(keys[6].title, /has expired/);
  assert.deepEqual(keys[2].detail, { buildLabel: '1.0.5 (42)', expiresAt: inDays(14).toISOString(), daysLeft: 14, state: 'warn_14' });
  // No label: the expiry instant identifies the build.
  assert.equal(expiryAlert(cfg(7, { testflightBuildLabel: null }), now).dedupeKey, `testflight-expiry:${inDays(7).toISOString()}:7`);
  // A new build is a new set of alerts.
  assert.equal(expiryAlert(cfg(7, { testflightBuildLabel: '1.0.6 (43)' }), now).dedupeKey, 'testflight-expiry:1.0.6 (43):7');

  const missing = expiryAlert(cfg(null), now);
  assert.deepEqual([missing.severity, missing.dedupeKey, missing.threshold], ['medium', 'testflight-expiry:1.0.5 (42):missing', 'missing']);
  assert.equal(expiryAlert(cfg(null, { testflightBuildLabel: null }), now).dedupeKey, 'testflight-expiry:unlabelled:missing');
});

test('the report range is East Africa Time days, 30 by default, 92 at most', () => {
  const now = new Date('2027-02-10T22:30:00.000Z');   // already 11 Feb in Dar es Salaam
  assert.equal(eatDay(now), '2027-02-11');
  const d = reportRange({}, now);
  assert.deepEqual([d.from, d.to, d.days], ['2027-01-13', '2027-02-11', 30]);
  assert.deepEqual([d.start.toISOString(), d.end.toISOString()], ['2027-01-12T21:00:00.000Z', '2027-02-11T21:00:00.000Z']);
  assert.equal(reportRange({ from: '2027-01-01', to: '2027-01-01' }, now).days, 1);
  assert.equal(reportRange({ from: '2027-01-01', to: '2027-04-02' }, now).days, 92);
  assert.equal(reportRange({ to: '2027-01-31' }, now).from, '2027-01-02');
  const invalid = { error: 'invalid_range', status: 400, maxDays: 92 };
  for (const q of [
    { from: '2027-01-01', to: '2027-04-03' }, { from: '2027-02-02', to: '2027-02-01' }, { from: '2027-02-30', to: '2027-03-01' },
    { from: '01/02/2027' }, { to: 'yesterday' }, { from: ['2027-01-01'] }, { from: '2026-01-01' },
  ]) assert.deepEqual(reportRange(q, now), invalid, JSON.stringify(q));
});
