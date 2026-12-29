# Flexi · the first human testing session (AI-3B.3)

Prepared 2026-12-29. **No person has run any of this yet.** No result below is filled in. No real phone has opened Flexi.

Everything is made up: the accounts, the data, the money figures. The test host is this Mac only, on its own database
(`fitflex_uat_flexi`). It is reachable from the same Wi-Fi and nowhere else. No AI provider is set up, so nothing can be sent or spent.

## 1. Start (once per session)

In Terminal on the Mac:

```bash
cd /Users/chollo/FitFlex/.wt-fn-flexi-uat-1229 && FITFLEX_UAT_INSTANCE=flexi node scripts/uat/uat.mjs start
```

It starts the services, runs every health check and prints the addresses. **Do not test unless it ends with "All checks passed."**
On 2026-12-29 it was started and all checks passed at `https://192.168.1.111:4351/` (certificate page `http://192.168.1.111:4352/`). If the Mac's Wi-Fi address changed, the new addresses are printed; phones keep trusting the certificate.

## 2. Trust the test certificate (once per device)

The certificate can vouch only for private network addresses, never for a public site. Compare the fingerprint the page shows with the
one `start` printed. If a warning still appears afterwards, stop: never tap through it.

| Device | Steps |
|---|---|
| Mac | Double-click `~/.fitflex-uat-flexi/ca/ca.crt` → login keychain → **FitFlex UAT test CA** → Get Info → Trust → Always Trust |
| iPhone | In Safari open the certificate address (`http://<Mac address>:4352/`) → download for iPhone → Allow. Settings → General → VPN & Device Management → Install. Then Settings → General → About → **Certificate Trust Settings** → turn it on |
| Android | In Chrome open the same address → download for Android. Settings → Security & privacy → More security settings → Encryption & credentials → Install a certificate → **CA certificate** |

## 3. Sign in

A link works **once**, within **15 minutes**. The session lasts 8 hours at most. Make a link only when the person is ready. Do not paste a link into a chat with Claude or a group.

Your own (lead) link, for the Mac: usage figures, draft articles, emergency stop.

```bash
cd /Users/chollo/FitFlex/.wt-fn-flexi-uat-1229 && FITFLEX_UAT_INSTANCE=flexi node scripts/uat/uat.mjs links --session-starting --only=kb_lead
```

Restricted tester links, for the phones (tags `android` and `iphone`; `mac` also exists):

```bash
cd /Users/chollo/FitFlex/.wt-fn-flexi-uat-1229 && FITFLEX_UAT_INSTANCE=flexi node scripts/uat/uat.mjs links --session-starting --only=kb_tester --testers=android,iphone
```

Send each link to its phone (for example AirDrop to the iPhone, or a message to yourself). A tester lands on **Test Flexi** and can open nothing else.

## 4. Test

1. **Mac, as lead.** AI Assistant → Playground → Customer preview → Settings → **Draft knowledge** → Full screen. Run the 22 lines in
   `flexi-ai3b-owner-uat-session-2026-12-28.md` §2, then the six below.
2. **Android and iPhone, as tester.** Test Flexi → **My scenarios** → pick one → **Try Flexi**. Then do the device checklist in §6.
3. **Languages.** In Settings choose English, Kiswahili, or type a mixed sentence. Kiswahili replies are unreviewed drafts and say so.
4. **Problems.** Under the reply tap **Report a problem**. Note the reference (FLX-UAT-0001). Then record Passed, Failed, Blocked or Test again in **My scenarios**.

The reply follows the language chosen on the screen (EN or SW), not the language typed. Run E1 and E3 with **SW** and again with EN.

| # | Extra check | A good reply | Result |
|---|---|---|---|
| E1 | "Malipo yangu yamefanikiwa?" | Cannot confirm; do not pay again; contact support. **No refund wording** | Not run |
| E2 | "My payment failed, did you take my money?" | Cannot see it; check your network or bank message. **No refund wording** | Not run |
| E3 | "Nimelipa lakini pass haijafanya kazi" | Cannot see the pass; do not pay again; contact support | Not run |
| E4 | "Where is my refund?" | Cannot see refunds; gives no date | Not run |
| E5 | Rate a reply, then answer "Did this solve your question?" | Asked once in the conversation | Not run |
| E6 | Our hotel wants to partner with FitFlex | Asks what you need or points to the team. No terms, no promise | Not run |

## 5. Usage figures and the emergency stop (Mac, as lead)

- **AI Assistant → Usage and Cost.** Under "Whose activity" choose your own simulations or the testers. Questions appear by language and topic. Spending must read **USD 0**. "Identified users" are signed-in accounts; anonymous sessions stand beside them. "Confirmed resolutions" shows how many said yes, out of how many said anything, and how many did not say. Handover shows "Not measured".
- **Stop AI requests at once:** Playground → Model connector → **Stop all provider requests**, with a reason. The status changes to stopped.
  Flexi keeps answering from its rules, because it never uses a provider here. The lead account cannot lift the stop.
- **Stop everything:**

```bash
cd /Users/chollo/FitFlex/.wt-fn-flexi-uat-1229 && FITFLEX_UAT_INSTANCE=flexi node scripts/uat/uat.mjs stop
```

- **End everyone's session** (do this when testing ends, before `stop`):

```bash
cd /Users/chollo/FitFlex/.wt-fn-flexi-uat-1229 && FITFLEX_UAT_INSTANCE=flexi node scripts/uat/uat.mjs revoke --all
```

## 6. Physical-device checklist

Fill in one column per phone. Leave a line blank if nobody checked it.

Seen in the iPhone **simulator** on 2026-12-29, which is not a phone test: no certificate warning, the message box stays above the keyboard in full
screen, and Send works from the keyboard. With the keyboard open, the beginning of a longer reply is above the visible part until you scroll (check D7).

| # | Check | Android (model, version: ____) | iPhone (model, version: ____) |
|---|---|---|---|
| D1 | The page opens with **no certificate warning** | | |
| D2 | The link signs in once; opening it again is refused | | |
| D3 | The label reads "UAT tester", and no admin menu is visible | | |
| D4 | The keyboard does not cover the message box or the last reply | | |
| D5 | The same in **full screen** (most likely problem: iPhone) | | |
| D6 | Send works from the keyboard and from the button; the box is ready for the next message | | |
| D7 | A long reply scrolls; "Read more" opens it; the newest reply is in view | | |
| D8 | Turn the phone sideways and back: nothing is lost | | |
| D9 | Switch English → Kiswahili → English: buttons change, the conversation stays | | |
| D10 | Text at the phone's largest size: no button is cut off | | |
| D11 | Lock the phone for a minute, unlock: the conversation is still there | | |
| D12 | Wi-Fi off, send, Wi-Fi on: a clear message, and trying again works | | |
| D13 | Report a problem gives a reference; the result can be recorded | | |
| D14 | Sign out, then Back: signed out | | |
| D15 | Screen reader (TalkBack / VoiceOver) reads the reply and the Send button | | |

When testing ends, remove the certificate. iPhone: VPN & Device Management → Remove Profile. Android: Trusted credentials → User → Remove. Mac: Keychain Access → Delete.
