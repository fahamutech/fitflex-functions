# Website intake

The public website (www.fitflex.africa, repository `nassabuba/fitflex-website`) already reads pass prices and partner
gyms from this backend (`GET /passes`, `GET /gyms`). Its six lead forms and its button counter still post to a separate
Supabase project (Edge Functions `website-lead` and `website-event`). This module moves both into this backend, so
every FitFlex surface uses one backend. It answers the platform's open question Q-19 (gym directory decisions) for the
website forms.

It ships **dormant**: both routes answer `404 feature_disabled` until `WEBSITE_INTAKE` is on, and nothing else reads
the new tables. Behaviour matches the Supabase functions, so the website only has to change two URLs.

## Routes

| Route | Who | What |
| --- | --- | --- |
| `POST /website/leads` | Public, no session | One form: `{ type, fields, page?, lang?, submittedAt? }` → `200 { ok, id }`, plus `sms: accepted | duplicate | failed` for `sms_link` (the website's app-link form shows its message from it). Types: `gym_application`, `trainer_application`, `vendor_interest`, `business_call`, `contact`, `sms_link`. Consent `"yes"` is required except for `sms_link`; phones are stored as `+255…`. A filled hidden `website` field (honeypot) answers `{ ok: true }` and stores nothing. 5 leads per address per 10 minutes, then `429 rate_limited`. |
| `POST /website/events` | Public, no session | One button count `{ event, label?, page?, lang? }` → always `204`. Counted only from the website's own origins (`WEBSITE_ORIGINS`). Accepts the website's `text/plain` body as well as JSON. |

## Data

- `WebsiteLead`: what the person typed (`fields`), name, phone, email, page, language, a salted SHA-256 of the client
  address (`ipHash`, rate limit only; the address itself is never stored), user agent, `status`
  (`new` → `contacted` / `qualified` / `won` / `lost` / `spam`), `alertStatus`, `source` (`website`, or `supabase` for
  a lead copied across, with its old id in `legacyId`).
- `WebsiteEvent`: `{ event, label, page, lang, createdAt }`. Nothing about the visitor.

Leads are personal data (Tanzania PDPA 2022). Once the old Supabase leads are copied here, delete them there.

## Settings

| Variable | Meaning |
| --- | --- |
| `WEBSITE_INTAKE` | `true` to open both routes. Off by default. |
| `WEBSITE_LEAD_ALERT_WEBHOOK` | URL that gets `{ text }` for every new lead (the Slack #website-leads incoming webhook today). Unset = no alert. Secret store only, never the repo. |
| `WEBSITE_LEAD_IP_SALT` | Salt for the address hash. Set a random value in production. |
| `WEBSITE_ORIGINS` | Comma-separated origins allowed to send button counts. Default `https://www.fitflex.africa, https://fitflex.africa, https://*.fitflex-website.pages.dev`. |
| `WEBSITE_APP_LINK` | Link texted for `sms_link`. Default `https://www.fitflex.africa/app/`. |

The app-link text goes through the shared SMS service (`SMS_PROVIDER`, Beem keys) as category `app_link`, once a day per
number. With no SMS provider configured the lead is still stored and `alertStatus` records why nothing was sent.

## Switching the website over (later steps, each on the owner's go-ahead)

1. Deploy this backend with `WEBSITE_INTAKE` off; set the variables above.
2. Turn `WEBSITE_INTAKE` on; test from a Cloudflare preview branch of the website with `forms.endpoint` and
   `events.endpoint` pointed at `<API>/website/leads` and `<API>/website/events`.
3. Merge the website change to its `main`.
4. Copy the old Supabase leads (`source = 'supabase'`, `legacyId` = their id), check the counts, then delete them in
   Supabase and pause the project's website functions.
