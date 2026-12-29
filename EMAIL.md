# Email sending

FitFlex sends its own codes by email, through Resend (chosen on 30 Dec 2026; Mailgun also works). Nothing is sent until these are set in the backend's settings (BFast); the values never go into code, chat or tickets.

| Setting | What it is |
|---|---|
| `VERIFICATION_EMAIL_PROVIDER` | `resend` switches email codes on. Remove it to switch them off again. |
| `RESEND_API_KEY` | A key made in Resend with **Sending access**, limited to the sending domain. It can send, and read nothing. |
| `RESEND_DOMAIN` | The sending domain verified in Resend, for example `mail.fitflex.africa`. A name of its own keeps the support mailbox's mail records untouched. |
| `VERIFICATION_EMAIL_FROM` | Optional. Default `FitFlex <no-reply@` the sending domain`>`. |
| `VERIFICATION_EMAIL_REPLY_TO` | Optional. Default `support@fitflex.africa`. |
| `EMAIL_NOTICES` | `true` also lets jobs send their own emails (organisation invites and reminders, statements, event and alert emails). Off by default, so switching codes on starts none of these. |
| `FIREBASE_WEB_API_KEY` | The public key the apps already ship with. Set it before switching codes on: it lets people who signed up with email and a PIN before keep that PIN. Without it they are told the PIN is wrong and have to use Forgot PIN once. |

Resend's free plan sends 100 emails a day and 3,000 a month. Past that a code is not sent and the app says to try again later; the log line `email not accepted` names the reason.

To use Mailgun instead: `VERIFICATION_EMAIL_PROVIDER=mailgun` with `MAILGUN_API_KEY` and `MAILGUN_DOMAIN` (and `MAILGUN_API_URL=https://api.eu.mailgun.net` for an EU account).

## What switching codes on changes

`GET /auth/options` answers `emailCodes: true`, and the apps already released follow it without an update:

- **Sign up with email:** a 6-digit code first, then the PIN. Before, an email was never checked.
- **Sign in with email:** the PIN is checked by FitFlex instead of Firebase. Earlier email accounts are asked for one code to move their PIN across.
- **Forgot PIN** works for email accounts.
- **Google and mobile numbers** are unchanged.

## Limits

A code lasts 10 minutes, works once, and stops after 5 wrong tries. One email gets at most 5 codes an hour with 60 seconds between them; one network address may start 30 sign-ups an hour; 1,000 codes a day in total. Only a keyed hash of the code is stored, and it is never logged.

Signing up with an email that already has an account gives the same answer as a new one. The owner gets an email saying they already have an account, with no code in it.
