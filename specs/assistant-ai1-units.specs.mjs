// Flexi AI-1 · unit checks of the parts (contracts, policy, provider seam, language, redaction, context). Pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateRequest, validateProviderOutput, CARD_SCHEMAS, ALL_INTENTS, LIMITS } from '../src/assistant/contracts.mjs';
import { CAPABILITIES, KNOWN_ROLES, evaluateCapability, trustedSession } from '../src/assistant/capability-policy.mjs';
import { assertProvider, callProvider, createNotConfiguredProvider, ProviderTimeoutError, ProviderUnavailableError } from '../src/assistant/provider.mjs';
import { createMockProvider, resolveIntent } from '../src/assistant/mock-provider.mjs';
import { detectLanguage, requestedLanguageIn, responseLocale } from '../src/assistant/language.mjs';
import { redactText, usageEvent, mentionsSecret } from '../src/assistant/redaction.mjs';
import { createContextStore } from '../src/assistant/conversation-context.mjs';
import { createToolRegistry } from '../src/assistant/tool-registry.mjs';
import { createMockTools } from '../src/assistant/mock-tools.mjs';
import { SYNTHETIC_PRODUCT_TRUTH } from '../src/assistant/fixtures.mjs';
import { COPY, LABELS, NOTICES, formatDate, formatTzs } from '../src/assistant/copy.mjs';
import { AI_ASSISTANT_FLAGS, aiAssistantFlagOn, aiAssistantFlags } from '../src/shared/feature-flags.mjs';

const ON = aiAssistantFlags(Object.fromEntries(AI_ASSISTANT_FLAGS.map(f => [f, 'true'])));
const member = { sub: 'syn_mem_amina', userType: 'member' };

test('flags: the seven switches, accepted spellings, unknown names, and the process environment default', () => {
  assert.deepEqual([...AI_ASSISTANT_FLAGS], ['AI_ASSISTANT', 'AI_PUBLIC_ASSISTANT', 'AI_MEMBER_ASSISTANT', 'AI_LIVE_INFERENCE', 'AI_PARTNER_ASSISTANT', 'AI_WHATSAPP_ASSISTANT', 'AI_ACTIONS']);
  for (const value of ['1', 'true', 'TRUE', ' on ', 'Yes']) assert.equal(aiAssistantFlagOn('AI_ASSISTANT', { AI_ASSISTANT: value }), true, value);
  assert.equal(aiAssistantFlagOn('AI_EVERYTHING', { AI_ASSISTANT: 'true', AI_EVERYTHING: 'true' }), false);
  assert.equal(aiAssistantFlagOn('AI_ASSISTANT', null), false);
  assert.ok(Object.isFrozen(aiAssistantFlags({})));
  // This process has none of them set (the spec run sets no AI_* variable).
  assert.ok(Object.values(aiAssistantFlags()).every(v => v === false));
});

test('request: only the listed fields, sizes and formats are accepted', () => {
  assert.deepEqual(validateRequest({ channel: 'web', message: '  Habari  ' }).value, { channel: 'web', message: 'Habari', locale: null, language: null, conversationId: null, sessionToken: null });
  const bad = input => validateRequest(input).problems;
  assert.deepEqual(bad(null), ['request_not_object']);
  assert.deepEqual(bad([]), ['request_not_object']);
  assert.deepEqual(bad({ channel: 'sms', message: 'x' }), ['channel']);
  assert.deepEqual(bad({ channel: 'web', message: '   ' }), ['message_empty']);
  assert.deepEqual(bad({ channel: 'web', message: 7 }), ['message_empty']);
  assert.deepEqual(bad({ channel: 'web', message: 'x'.repeat(LIMITS.messageMaxChars + 1) }), ['message_too_long']);
  assert.deepEqual(bad({ channel: 'web', message: 'x', locale: 'fr' }), ['locale']);
  assert.deepEqual(bad({ channel: 'web', message: 'x', conversationId: 'a b' }), ['conversationId']);
  assert.deepEqual(bad({ channel: 'web', message: 'x', sessionToken: 12 }), ['sessionToken']);
  assert.deepEqual(bad({ channel: 'web', message: 'x', userId: 'u' }), ['unknown_field:userId']);
  // An object with a swapped prototype is refused outright; a JSON body carrying "__proto__" is an unknown field.
  assert.deepEqual(bad({ channel: 'web', message: 'x', __proto__: { userId: 'u' } }), ['request_not_object']);
  assert.deepEqual(bad(JSON.parse('{"channel":"web","message":"x","__proto__":{"userId":"u"}}')), ['unknown_field:__proto__']);
});

test('provider output: intents and tools come from the lists; identity never rides in params', () => {
  const tools = { toolNames: ['searchGyms'] };
  assert.deepEqual(validateProviderOutput({ intent: 'gym_discovery' }, tools).value, { intent: 'gym_discovery', toolCalls: [], usage: { tokensIn: 0, tokensOut: 0 } });
  assert.deepEqual(validateProviderOutput({ intent: 'gym_discovery', toolCalls: [{ name: 'searchGyms', params: { area: 'Masaki' } }] }, tools).ok, true);
  assert.deepEqual(validateProviderOutput({ intent: 'gym_discovery', toolCalls: [{ name: 'searchGyms' }] }, {}).problems, ['unknown_tool:searchGyms']);
  for (const key of ['userId', 'user_id', 'memberId', 'sub', 'role', 'userType', 'orgId', 'organisationId', 'tenant_id', 'aclPermissions', 'sessionToken', 'phone', 'email', 'ownerId', 'vendorId']) {
    assert.deepEqual(validateProviderOutput({ intent: 'gym_discovery', toolCalls: [{ name: 'searchGyms', params: { [key]: 'x' } }] }, tools).problems, [`identity_param:${key}`]);
  }
  assert.equal(ALL_INTENTS.length, 13);
});

test('cards: every type has a schema and none has a free-text description field', () => {
  assert.deepEqual(Object.keys(CARD_SCHEMAS).sort(), ['faq', 'gym', 'order', 'pass', 'payment', 'subscription', 'support_contact']);
  for (const schema of Object.values(CARD_SCHEMAS)) assert.ok(!('description' in schema) && !('notes' in schema) && !('phone' in schema) && !('email' in schema));
});

test('policy: unknown capability, switches, product status, audience and role, in that order', () => {
  const ctx = { flags: ON, session: member, productTruth: SYNTHETIC_PRODUCT_TRUTH };
  assert.deepEqual(evaluateCapability('me.payments', ctx), { allowed: true });
  assert.deepEqual(evaluateCapability('payments.refund', ctx), { allowed: false, reason: 'feature_unavailable' });
  assert.deepEqual(evaluateCapability('constructor', ctx), { allowed: false, reason: 'feature_unavailable' });
  assert.deepEqual(evaluateCapability('me.payments'), { allowed: false, reason: 'feature_unavailable' });
  assert.deepEqual(evaluateCapability('me.payments', { ...ctx, flags: { ...ON, AI_ASSISTANT: false } }), { allowed: false, reason: 'feature_unavailable' });
  assert.deepEqual(evaluateCapability('me.payments', { ...ctx, flags: { ...ON, AI_MEMBER_ASSISTANT: false } }), { allowed: false, reason: 'audience_disabled' });
  assert.deepEqual(evaluateCapability('me.payments', { ...ctx, flags: { ...ON, AI_MEMBER_ASSISTANT: 'true' } }), { allowed: false, reason: 'audience_disabled' }, 'a string is not true');
  assert.deepEqual(evaluateCapability('me.payments', { ...ctx, productTruth: {} }), { allowed: false, reason: 'feature_unavailable' });
  assert.deepEqual(evaluateCapability('me.payments', { ...ctx, productTruth: undefined }), { allowed: false, reason: 'feature_unavailable' });
  assert.deepEqual(evaluateCapability('me.payments', { ...ctx, session: null }), { allowed: false, reason: 'sign_in_required' });
  assert.deepEqual(evaluateCapability('me.payments', { ...ctx, session: { sub: 't', userType: 'trainer' } }), { allowed: false, reason: 'not_available_for_role' });
  assert.deepEqual(evaluateCapability('me.orders', { ...ctx, session: { sub: 't', userType: 'trainer' } }), { allowed: true }, 'any signed-in user has shop orders');
  assert.deepEqual(evaluateCapability('me.rewards', { ...ctx, session: null }), { allowed: false, reason: 'feature_unavailable' }, 'unavailable is said before sign-in');
  assert.deepEqual(evaluateCapability('gyms.search', { ...ctx, session: null }), { allowed: true });
  assert.ok(Object.values(CAPABILITIES).every(c => c.access === 'read'), 'AI-1 has no write capability');
  assert.ok(Object.values(CAPABILITIES).every(c => AI_ASSISTANT_FLAGS.includes(c.flag)));
});

test('policy: a session is only what verified claims support', () => {
  const now = Date.parse('2026-12-24T09:00:00Z');
  const exp = now / 1000 + 60;
  assert.deepEqual(trustedSession({ sub: 'u1', userType: 'member', exp, aclPermissions: ['x'], email: 'a@example.test' }, now), { sub: 'u1', userType: 'member' });
  assert.ok(Object.isFrozen(trustedSession({ sub: 'u1', userType: 'member', exp }, now)));
  for (const claims of [null, undefined, 'u1', {}, { sub: '', userType: 'member', exp }, { sub: 5, userType: 'member', exp }, { sub: 'u1', exp },
    { sub: 'u1', userType: 'root', exp }, { sub: 'u1', userType: 'member' }, { sub: 'u1', userType: 'member', exp: now / 1000 }, { sub: 'u1', userType: 'member', exp: 'never' },
    { sub: 'u1', userType: 'member', exp, purpose: 'pin_reset' }, { sub: 'u1', userType: 'member', exp, pwc: true }]) {
    assert.equal(trustedSession(claims, now), null, JSON.stringify(claims));
  }
  assert.ok(KNOWN_ROLES.includes('gym_operator') && KNOWN_ROLES.includes('vendor_staff'));
});

test('tools: what is offered follows the policy; registration is strict', () => {
  const registry = createToolRegistry(createMockTools());
  const names = ctx => registry.offered(ctx).map(t => t.name);
  assert.deepEqual(names({ flags: ON, session: null, productTruth: SYNTHETIC_PRODUCT_TRUTH }), ['getFaqArticle', 'getSupportContact', 'searchGyms', 'getGymAccess', 'getMembershipPackages']);
  assert.deepEqual(names({ flags: ON, session: member, productTruth: SYNTHETIC_PRODUCT_TRUTH }), ['getFaqArticle', 'getSupportContact', 'searchGyms', 'getGymAccess', 'getMembershipPackages', 'getMySubscription', 'getMyPayments', 'getMyOrders']);
  assert.deepEqual(names({ flags: aiAssistantFlags({}), session: member, productTruth: SYNTHETIC_PRODUCT_TRUTH }), []);
  assert.throws(() => createToolRegistry([...createMockTools(), ...createMockTools()]), /registered twice/);
  assert.throws(() => createToolRegistry([{ name: 'x', capability: 'faq.read' }]), /not valid/);
});

test('provider seam: contract check, bounded call, typed errors', async () => {
  assert.throws(() => assertProvider({ name: 'x' }), /contract/);
  assert.throws(() => assertProvider(null), /contract/);
  assert.equal(assertProvider(createMockProvider()).live, false);
  await assert.rejects(callProvider(createNotConfiguredProvider(), {}), ProviderUnavailableError);
  await assert.rejects(callProvider(createMockProvider({ latencyMs: 100 }), { message: 'x' }, { timeoutMs: 10 }), ProviderTimeoutError);
  const thrower = { ...createMockProvider(), propose: () => { throw new Error('sync boom with secret'); } };
  await assert.rejects(callProvider(thrower, {}), e => e instanceof ProviderUnavailableError && !/secret/.test(e.message));
  let aborted = false;
  const hanging = { ...createMockProvider(), propose: ({ signal }) => new Promise(() => { signal.addEventListener('abort', () => { aborted = true; }); }) };
  await assert.rejects(callProvider(hanging, {}, { timeoutMs: 10 }), ProviderTimeoutError);
  assert.equal(aborted, true, 'the call is told to stop');
  assert.equal(createMockProvider().estimateCostUsd({ tokensIn: 1e6, tokensOut: 1e6 }), 0);
});

test('mock provider: the same text always gives the same proposal, and only offered tools are proposed', async () => {
  const provider = createMockProvider();
  const input = { message: 'Gym gani ipo karibu na Mikocheni?', tools: [{ name: 'searchGyms' }] };
  const a = await provider.propose(input); const b = await provider.propose(input);
  assert.deepEqual(a, b);
  assert.deepEqual(a, { intent: 'gym_discovery', toolCalls: [{ name: 'searchGyms', params: { area: 'Mikocheni' } }], usage: { tokensIn: 46, tokensOut: 12 } });
  assert.deepEqual((await provider.propose({ message: 'my payments', tools: [] })).toolCalls, []);
  assert.deepEqual((await provider.propose({ message: 'Natafuta gym', tools: [{ name: 'searchGyms' }], context: { area: 'Masaki' } })).toolCalls[0].params, { area: 'Masaki' });
  const samples = {
    'Gym gani ipo karibu na Mikocheni?': 'gym_discovery', 'Nimelipia lakini membership yangu bado haijaonekana.': 'my_payment_status',
    'Naweza kutumia gym hii kwa package yangu?': 'gym_access', 'How many visits do I have remaining?': 'my_membership', 'Nataka kuona my orders.': 'my_orders',
    'Trainer wa kunisaidia kuanza mazoezi nampataje?': 'unknown', 'Naomba kuongea na customer care.': 'human_support', 'Gym yangu imeingiza kiasi gani mwezi huu?': 'partner_insights',
  };
  for (const [message, intent] of Object.entries(samples)) assert.equal(resolveIntent(message).intent, intent, message);
});

test('language: English, Kiswahili, mixed and unknown', () => {
  assert.equal(detectLanguage('How many visits do I have remaining?'), 'en');
  assert.equal(detectLanguage('Gym gani ipo karibu na Mikocheni?'), 'sw');
  assert.equal(detectLanguage('Nataka kuona my orders.'), 'mixed');
  assert.equal(detectLanguage('12345 !!!'), 'unknown');
  assert.equal(detectLanguage(''), 'unknown');
  assert.equal(detectLanguage(null), 'unknown');
  const all = ['en', 'sw', 'mixed', 'unknown'];
  // requested > saved preference > reliable detection > default.
  assert.deepEqual(all.map(detected => responseLocale({ detected })), ['en', 'sw', 'en', 'en']);
  assert.deepEqual(all.map(detected => responseLocale({ detected, fallback: 'sw' })), ['en', 'sw', 'sw', 'sw']);
  assert.deepEqual(all.map(detected => responseLocale({ detected, preferred: 'sw' })), ['sw', 'sw', 'sw', 'sw']);
  assert.deepEqual(all.map(detected => responseLocale({ detected, preferred: 'sw', requested: 'en' })), ['en', 'en', 'en', 'en']);
  assert.equal(responseLocale({ requested: 'fr', preferred: 'de', detected: 'sw', fallback: 'xx' }), 'sw');
  assert.equal(responseLocale({ fallback: 'xx' }), 'en');
  assert.equal(responseLocale(), 'en');
  assert.equal(requestedLanguageIn('Nijibu kwa Kiswahili tafadhali'), 'sw');
  assert.equal(requestedLanguageIn('in English please'), 'en');
  assert.equal(requestedLanguageIn('I am learning Swahili at the gym'), null);
});

test('redaction: secrets, tokens, e-mail, phone numbers and long numbers', () => {
  assert.deepEqual(redactText('PIN yangu ni 4821, simu 0712 345 678'), { text: 'PIN [secret] simu [phone]', redactions: ['secret', 'phone'] });
  assert.equal(redactText('otp: 993311').text, 'otp: [secret]');
  assert.equal(redactText('call +255 712 345 678 or 255712345678').text, 'call [phone] or [phone]');
  assert.equal(redactText('NIDA 19900101-12345-00001-23').text, 'NIDA [number]');
  assert.equal(redactText('mail a.b@example.test now').text, 'mail [email] now');
  assert.deepEqual(redactText('Gym gani ipo karibu na Mikocheni?'), { text: 'Gym gani ipo karibu na Mikocheni?', redactions: [] });
  assert.deepEqual(redactText(null), { text: '', redactions: [] });
  assert.equal(mentionsSecret('nimesahau nenosiri'), true);
  assert.equal(mentionsSecret('shopping'), false);
});

test('usage event: only named fields, only code-like values', () => {
  const event = usageEvent({
    requestId: 'air_1', intent: 'gym_discovery', message: 'Habari yangu', sub: 'syn_mem_amina', sessionToken: 'tok', cards: [{ x: 1 }],
    outcome: 'free text with spaces', tools: ['searchGyms', 'a b c', 7], latencyMs: 12, tokensIn: Infinity, contextReset: false,
  });
  assert.deepEqual(event, { requestId: 'air_1', intent: 'gym_discovery', tools: ['searchGyms'], latencyMs: 12, contextReset: false });
  assert.deepEqual(usageEvent(null), {});
});

test('context: per subject, expires, bounded, and absent without an id', () => {
  let now = 1000;
  const store = createContextStore({ clock: () => now, ttlMs: 100, max: 2 });
  const none = store.open(null, 'anon'); none.save({ turns: 1 });
  assert.equal(store.size(), 0);
  const first = store.open('c1', 'u:a');
  assert.deepEqual([first.isNew, first.reset], [true, false]);
  first.save({ turns: 1, lastIntent: 'x', area: 'Masaki', privateRefs: ['p1'] });
  const again = store.open('c1', 'u:a');
  assert.deepEqual([again.isNew, again.reset, again.context.area], [false, false, 'Masaki']);
  again.context.privateRefs.push('leak');
  assert.deepEqual(store.peek('c1').context.privateRefs, ['p1'], 'a copy is handed out');
  const other = store.open('c1', 'u:b');
  assert.deepEqual([other.isNew, other.reset, other.context.area, other.context.privateRefs], [true, true, null, []]);
  assert.equal(store.peek('c1'), null, 'dropped as soon as another subject opens it');
  store.open('c2', 'u:a').save({ turns: 1, privateRefs: [] });
  now += 200;
  assert.equal(store.open('c2', 'u:a').isNew, true, 'expired');
  store.open('c3', 'u:a').save({ turns: 1, privateRefs: [] });
  store.open('c4', 'u:a').save({ turns: 1, privateRefs: [] });
  store.open('c5', 'u:a').save({ turns: 1, privateRefs: [] });
  assert.equal(store.size(), 2);
});

test('copy: both languages everywhere, East Africa dates, TZS', () => {
  const pairs = [];
  const collect = (value) => {
    if (typeof value === 'function') return collect(value('X', 'Y'));
    if (value && typeof value.en === 'string') return pairs.push(value);
    if (value && typeof value === 'object') return Object.values(value).forEach(collect);
    return undefined;
  };
  collect(COPY.planActive('P', { en: 'd', sw: 'd' })); collect(COPY.planActive('P', null));
  [COPY, LABELS, NOTICES].forEach(collect);
  assert.ok(pairs.length > 45);
  for (const pair of pairs) assert.ok(pair.en.trim() && pair.sw.trim() && pair.en !== pair.sw, JSON.stringify(pair));
  // 21:30 UTC on the 31st is already 1 January in Dar es Salaam.
  assert.equal(formatDate('2026-12-31T21:30:00.000Z', 'en'), '1 January 2027');
  assert.equal(formatDate('2026-12-31T21:30:00.000Z', 'sw'), '1 Januari 2027');
  assert.equal(formatDate('not a date', 'en'), null);
  assert.equal(formatDate(null, 'sw'), null);
  assert.equal(formatTzs(1250000), 'TZS 1,250,000');
});
