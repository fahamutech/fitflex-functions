# Flexi AI-3B.2 · completion report

2026-12-29. Both pull requests are open and **not merged**. Nothing is on main, deployed, published or visible to a customer. No AI provider was contacted; USD 0 spent.

| # | Asked for | Where |
|---|---|---|
| 1 | AI-3B.1 merge evidence | fitflex-functions#518 → release-candidate `8aa8163`; fitflex-portal#395 → `17dd60e` |
| 2 | AI-3B.2 pull requests | fitflex-functions#526, then fitflex-portal#401 |
| 3 | Corrected intent handling | `flexi-ai3b2-evaluation-2026-12-28.md` |
| 4 | Customer previews, English and Kiswahili | Screenshots 90 to 93, sent with this report |
| 5 | Restricted tester access | `flexi-uat-tester-access-2026-12-29.md`; screenshots 98 and 99 |
| 6 | Usage and Cost | Screenshots 94 to 96 |
| 7 | Six configurations | `flexi-ai3b2-six-configurations-2026-12-29.md` |
| 8 | Request and spending limits | `specs/assistant-ai3b2-trial.specs.mjs`, `specs/assistant-ai3b-llm.specs.mjs` |
| 9 | Final synthetic payload | `flexi-ai3b2-trial-payload-2026-12-29.md` |
| 10 | Business decisions | Below |
| 11 | Owner testing instructions | `flexi-ai3b2-human-validation-2026-12-29.md` §1 |
| 12 | Trial approval request | `flexi-ai3b2-provider-trial-proposal-2026-12-29.md` |

## Results against the targets (272 questions written by engineering, not independent)

| | Target | A. Rules in use | B. Proposed Kiswahili (simulation) |
|---|---|---|---|
| Overall | 95% | 67.6% (184/272) | 87.8% (239/272) |
| Answerable questions answered | 95% | 55.8% (77/138) | 83.3% (115/138) |
| Correct refusals | 95% | 95.9% (71/74) | 95.9% (71/74) |
| Irrelevant share of clarifying questions | 5% or less | 19.0% (11/58) | 15.9% (11/69) |
| English | | 125/136 | 125/136 |
| Kiswahili | | 22/71 | 56/71 |
| Mixed | | 37/65 | 58/65 |

C to F (with a model) have **not been run**, so no result is claimed. The most a perfect model could reach is 220 (80.9%) for C and D, and 247 (90.8%) for E and F.

## Business decisions still open

- PE-1 to PE-8: partnership enquiries (`flexi-partnership-enquiry-design-2026-12-29.md`).
- HV-1 to HV-5: testers, coordinator, native reviewer, gym visits, thanks or payment.
- What a guest should hear when asking "How do I get verified?".
- What gym owners may be told about settlements.
- The wording that compares partner gyms with listed gyms.

## Not verified

No person has run any UAT scenario. No real phone was used. The 300 independent and 150 sealed questions do not exist. No Kiswahili has been reviewed by a native speaker. The provider terms were not reviewed by counsel.
