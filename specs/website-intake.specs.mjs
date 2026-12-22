// Website intake rules (no database): what the website's forms and button counts may send.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateLead, validateSiteEvent, normalisePhone, originAllowed, siteOrigins, leadAlertText, appLinkText, clean } from '../src/shared/website-intake.mjs';

test('phone numbers become +255 form; anything else is refused', () => {
  assert.equal(normalisePhone('0712 345 678'), '+255712345678');
  assert.equal(normalisePhone('+255 712 345 678'), '+255712345678');
  assert.equal(normalisePhone('712345678'), '+255712345678');
  assert.equal(normalisePhone('12345'), null);
  assert.equal(normalisePhone(''), null);
});

test('a lead needs a known type, consent (except an app-link request) and a valid phone or email', () => {
  assert.deepEqual(validateLead({ type: 'nope', fields: {} }), { error: 'bad_type', status: 400 });
  assert.deepEqual(validateLead({ type: 'contact', fields: { name: 'A' } }), { error: 'consent_required', status: 422 });
  assert.deepEqual(validateLead({ type: 'contact', fields: { consent: 'yes', phone: '123' } }), { error: 'bad_phone', status: 422 });
  assert.deepEqual(validateLead({ type: 'contact', fields: { consent: 'yes', email: 'nope' } }), { error: 'bad_email', status: 422 });
  assert.deepEqual(validateLead({ type: 'sms_link', fields: {} }), { error: 'phone_required', status: 422 });
  const ok = validateLead({ type: 'sms_link', fields: { phone: '0712345678' }, lang: 'sw' });
  assert.equal(ok.value.phone, '+255712345678');
  assert.equal(ok.value.lang, 'sw');
});

test('a filled honeypot is a bot: nothing to store', () => {
  assert.deepEqual(validateLead({ type: 'contact', fields: { consent: 'yes', website: 'http://spam' } }), { honeypot: true });
});

test('a gym application keeps its fields, cleaned, and takes the best name', () => {
  const r = validateLead({ type: 'gym_application', fields: { gym_name: ' Pemba\u0007 Gym ', owner_name: 'Asha', consent: 'yes', email: 'ASHA@Example.com', website: '' }, page: '/partners/gyms/', submittedAt: '2026-12-22T10:00:00Z' });
  assert.equal(r.value.name, 'Asha');
  assert.equal(r.value.fields.gym_name, 'Pemba  Gym');
  assert.equal(r.value.email, 'asha@example.com');
  assert.equal(r.value.fields.website, undefined);
  assert.equal(r.value.page, '/partners/gyms/');
  assert.equal(r.value.submittedAt.toISOString(), '2026-12-22T10:00:00.000Z');
  assert.equal(r.value.lang, 'en');
});

test('a button count keeps only event, label, page path and language', () => {
  assert.equal(validateSiteEvent({ event: 'hack' }), null);
  assert.deepEqual(validateSiteEvent({ event: 'choose_pass', label: 'Pro Pass!', page: '/sw/?x=1#y', lang: 'sw', ip: '1.2.3.4' }),
    { event: 'choose_pass', label: 'propass', page: '/sw/', lang: 'sw' });
  assert.equal(validateSiteEvent({ event: 'get_app', page: 'https://evil.example/' }).page, '');
});

test('only the website and its preview addresses may send counts', () => {
  const allowed = siteOrigins({});
  assert.ok(originAllowed('https://www.fitflex.africa', allowed));
  assert.ok(originAllowed('https://fitflex.africa', allowed));
  assert.ok(originAllowed('https://update-contact.fitflex-website.pages.dev', allowed));
  assert.ok(!originAllowed('https://evil.fitflex-website.pages.dev.example.com', allowed));
  assert.ok(!originAllowed('https://a.b.fitflex-website.pages.dev', allowed));
  assert.ok(!originAllowed('http://www.fitflex.africa', allowed));
  assert.ok(!originAllowed('', allowed));
  assert.deepEqual(siteOrigins({ WEBSITE_ORIGINS: 'https://x.example, https://y.example' }), ['https://x.example', 'https://y.example']);
});

test('the team alert and the app-link text', () => {
  const text = leadAlertText({ id: 'abcdef123456', type: 'gym_application', fields: { gym_name: 'Pemba Gym', area: 'Sinza', phone: '+255712345678' }, page: '/partners/gyms/', lang: 'sw' });
  assert.match(text, /^:weight_lifter: New gym application: Pemba Gym\n/);
  assert.match(text, /\*Area:\* Sinza/);
  assert.match(text, /_From \/partners\/gyms\/ · Kiswahili · lead abcdef12_$/);
  assert.equal(appLinkText('sw'), 'Pakua programu ya FitFlex Africa: https://www.fitflex.africa/app/');
  assert.equal(appLinkText('en', 'https://x.example/app'), 'Get the FitFlex Africa app: https://x.example/app');
  assert.equal(clean('a\nb', 2), 'a ');
});
