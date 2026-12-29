# Email sending

FitFlex sends its own codes by email, through Mailgun. Nothing is sent until these are set in the backend's settings (BFast); the values never go into code, chat or tickets.

| Setting | What it is |
|---|---|
| `VERIFICATION_EMAIL_PROVIDER` | `mailgun` switches email codes on. Remove it to switch them off again. |
| `MAILGUN_API_KEY` | A sending key made for this domain in Mailgun. |
| `MAILGUN_DOMAIN` | The sending domain verified in Mailgun, for example `mail.fitflex.africa`. A name of its own keeps the support mailbox's mail records untouched. |
| `MAILGUN_API_URL` | Only for an EU Mailgun account: `https://api.eu.mailgun.net`. |
| `VERIFICATION_EMAIL_FROM` | Optional. Default `FitFlex <no-reply@MAILGUN_DOMAIN>`. |
| `VERIFICATION_EMAIL_REPLY_TO` | Optional. Default `support@fitflex.africa`. |
| `EMAIL_NOTICES` | `true` also lets jobs send their own emails (organisation invites and reminders, statements, event and alert emails). Off by default, so switching codes on starts none of these. |
| `FIREBASE_WEB_API_KEY` | The public key the apps already ship with. Set it before switching codes on: it lets people who signed up with email and a PIN before keep that PIN. Without it they are told the PIN is wrong and have to use Forgot PIN once. |

## What switching codes on changes

`GET /auth/options` answers `emailCodes: true`, and the apps already released follow it without an update:

- **Sign up with email:** a 6-digit code first, then the PIN. Before, an email was never checked.
- **Sign in with email:** the PIN is checked by FitFlex instead of Firebase. Earlier email accounts are asked for one code to move their PIN across.
- **Forgot PIN** works for email accounts.
- **Google and mobile numbers** are unchanged.

## Limits

A code lasts 10 minutes, works once, and stops after 5 wrong tries. One email gets at most 5 codes an hour with 60 seconds between them; one network address may start 30 sign-ups an hour; 1,000 codes a day in total. Only a keyed hash of the code is stored, and it is never logged.

Signing up with an email that already has an account gives the same answer as a new one. The owner gets an email saying they already have an account, with no code in it.
