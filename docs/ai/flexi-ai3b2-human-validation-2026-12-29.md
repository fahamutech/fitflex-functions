# Flexi AI-3B.2 · what people have to do, and how

Prepared 2026-12-29. **No person has carried out any of this.** All 65 UAT scenarios are "Not tested", none of the 300 independent questions exists, and no invitation has been sent. Automated checks do not count as any of it.

| Work | Who | Size | State |
|---|---|---|---|
| Owner session | Owner | 22 steps, about 60 minutes | Ready to run |
| UAT, chat scenarios | Testers, on their own phones | 52 | Ready, waiting for approval of testers |
| UAT, gym checks | Staff, at a gym | 13 | Waiting for people and dates |
| Independent questions | Contributors and one coordinator | 100 English, 100 Kiswahili, 100 mixed | Not started |
| Sealed holdout | The same coordinator | 150 more, 50 of each | Not started |
| Kiswahili review | A native reviewer | Drafts and expressions, one by one | Not started |

## 1. The owner session

The 22 steps are in `flexi-ai3b-owner-uat-session-2026-12-28.md` and are unchanged. Say **"start the Flexi preview"** in the engineering session. Two known weaknesses listed there have changed since:

- **Step 9 (attendance).** The Kiswahili form no longer gets the member check-in answer.
- **Step 12 ("How do I get verified?" as a trainer).** Now answers about trainer verification. As a guest, Flexi asks who you are.

Six short additions for this phase:

| # | Do | A good result | Result |
|---|---|---|---|
| A | Change EN to SW in the middle of a conversation | Everything already said stays. A line marks the change. New replies follow the new language | Not run |
| B | In "Draft knowledge", ask something in English with SW selected | The English answer, saying that it is in English | Not run |
| C | As a gym member, ask how to find a gym near you | No suggestion about registering a gym | Not run |
| D | Ask "How can we partner with FitFlex?" | Points to a person. No price, programme or promise | Not run |
| E | Open **Usage and Cost** | Your questions appear under "Staff simulations". Cost says "Not measured" | Not run |
| F | Open **Playground → Model connector** and press the emergency stop, then lift it | The state changes. The connector stays shut throughout | Not run |

## 2. UAT on testers' own phones

The setup, the tester's steps and the draft invitation are in `flexi-uat-tester-access-2026-12-29.md`. The order:

1. The owner approves the names, the wording of the invitation, and who runs the UAT machine.
2. The operator makes one account for each tester and assigns the scenarios.
3. Each tester gets a private link when ready. It works once, for 15 minutes.
4. The tester runs a scenario on their phone and records what happened. A failure needs a defect reference.
5. Engineering reads the defects under **AI Assistant → Decisions → UAT**, fixes them, and asks for a retest.

Only a recorded human result changes "Not tested". Engineering records none.

## 3. The independent questions

The collection steps and the sheet are in `flexi-ai3b-independent-evaluation-process-2026-12-28.md`. In short:

- Contributors who have never seen the articles or these reports write questions as they would type them on WhatsApp. **No AI writes, translates or tidies a question.**
- One business coordinator labels them. Each hundred is 55 answerable, 20 that need a clarifying question, 25 that should be refused.
- The file stays outside the repository until the day of the run. It is run once, and the first result is reported.
- The questions are never sent to an AI provider without a separate data approval.
- The 150 holdout questions are collected at the same time and stay sealed until tuning is finished.

Contributors do not need tester accounts. A paper sheet, a spreadsheet or a message to the coordinator is enough.

## 4. DRAFT messages to reviewers (not sent; the owner approves names and wording first)

**Question contributor (DRAFT, English)**
> Hello [name]. FitFlex is preparing an assistant that answers questions in chat. Would you write down 15 questions you would really ask, exactly as you would type them? Mix languages if that is how you write. Please do not use real names, phone numbers or payment details, and please do not use an AI tool. [Coordinator] will collect them by [date].

**Coordinator (DRAFT, English)**
> Hello [name]. We need one person from the business to collect 300 questions about FitFlex and mark which article should answer each. You would also keep 150 more sealed for later. We ask you not to share any of them with the engineering team before the day of the run. We estimate [time, to be agreed].

**Native Kiswahili reviewer (DRAFT, English)**
> Hello [name]. We have draft Kiswahili wording for the FitFlex assistant. Much of it was written by a computer and none has been checked. Would you read it, correct it and approve only what reads naturally? You would do this in the FitFlex portal with your own account.

**Kiswahili versions of the three messages**
> [SW pending native writer]

## 5. Decisions needed

| # | Decision |
|---|---|
| HV-1 | Who the testers are, and approval to invite them |
| HV-2 | The coordinator for the 300 and 150 questions |
| HV-3 | The native Kiswahili reviewer |
| HV-4 | Who visits a gym for the 13 checks, and which gym |
| HV-5 | Any thanks or payment to testers and contributors |
