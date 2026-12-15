// Link tokens that survive SMS (live test 2026-12-15: a claim link arrived with "§" where the token had "_").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newLinkToken, repairLinkToken, smsUnsafeCharacters, LINK_TOKEN_LENGTH } from '../src/shared/link-token.mjs';
import { newClaimToken, isClaimTokenShape } from '../src/shared/events-participants.mjs';
import { createEventsRegistrationService } from '../src/services/events-registration-service.mjs';
import { gymPassMessage } from '../src/shared/gym-pass-texts.mjs';

test('new link tokens are 43 letters and digits: nothing an SMS alphabet can change', () => {
  const seen = new Set();
  for (let i = 0; i < 2000; i += 1) {
    const t = newLinkToken();
    assert.equal(t.length, LINK_TOKEN_LENGTH);
    assert.match(t, /^[A-Za-z0-9]+$/);
    seen.add(t);
  }
  assert.equal(seen.size, 2000, 'no repeats');
});

test('every character of the alphabet turns up (the sampling is not lopsided)', () => {
  const counts = new Map();
  for (let i = 0; i < 1000; i += 1) for (const c of newLinkToken()) counts.set(c, (counts.get(c) ?? 0) + 1);
  assert.equal(counts.size, 62);
  // 43 000 characters / 62 ≈ 694 each; a biased sampler would push the first characters far above the rest.
  for (const [c, n] of counts) assert.ok(n > 500 && n < 900, `${c}: ${n}`);
});

test('claim tokens use the new alphabet and still pass the claim-token shape check', () => {
  for (let i = 0; i < 200; i += 1) {
    const t = newClaimToken();
    assert.match(t, /^[A-Za-z0-9]{43}$/);
    assert.ok(isClaimTokenShape(t));
  }
});

test('repairLinkToken: "§" (raw or percent-encoded) goes back to "_"; other tokens are untouched', () => {
  assert.equal(repairLinkToken('UDRzgQnia0jDf-r§KO7gYDlLKNik4wal2kx0Pz2§ISE'), 'UDRzgQnia0jDf-r_KO7gYDlLKNik4wal2kx0Pz2_ISE');
  assert.equal(repairLinkToken('ab%C2%A7cd%c2%a7ef'), 'ab_cd_ef');
  assert.equal(repairLinkToken('abcDEF123-_'), 'abcDEF123-_');
  assert.equal(repairLinkToken(null), null);
  assert.equal(repairLinkToken(undefined), undefined);
});

test('smsUnsafeCharacters finds what an SMS would change', () => {
  assert.deepEqual(smsUnsafeCharacters('Claim it: https://fitflex-af-app.web.app/event-claim/#abc123'), []);
  assert.deepEqual(smsUnsafeCharacters('“quoted” — dash'), ['“', '”', '—']);
  assert.deepEqual(smsUnsafeCharacters('[SW-PENDING] {x}'), [], 'escape-table characters arrive unchanged (two places each)');
  assert.deepEqual(smsUnsafeCharacters('emoji 🏃'), ['🏃']);
  assert.deepEqual(smsUnsafeCharacters('https://x/#UDRzgQnia0jDf-r_KO7g'), ['_'], 'Beem turns "_" into "§"');
});

test('SMS templates that carry a link use only characters that reach the phone unchanged, in both languages, with a real token', () => {
  const link = `https://fitflex-af-app.web.app/event-claim/#${newClaimToken()}`;
  const { claimInvitationText } = createEventsRegistrationService({});
  const claim = claimInvitationText({ purchaser: 'Neema Abdallah', event: 'Dar Half Marathon', category: '10K', link });
  for (const [lang, text] of Object.entries(claim.sms)) assert.deepEqual(smsUnsafeCharacters(text), [], `claim SMS (${lang})`);
  const gift = `https://fitflex-af-app.web.app/gym-pass/#${newLinkToken()}`;
  for (const lang of ['en', 'sw']) {
    assert.deepEqual(smsUnsafeCharacters(gymPassMessage('invite', { buyerName: 'Neema', planName: 'Monthly', gymName: 'Gym One', link: gift }, lang)), [], `gym pass invite (${lang})`);
  }
});
