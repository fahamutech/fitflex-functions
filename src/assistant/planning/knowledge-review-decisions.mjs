// Flexi AI-2D4 · the consolidated business review of the 43 proposed articles (brief §6). Planning data, written by
// hand from each draft's own open points. It approves nothing and changes no article. One place holds:
//   CLASSES    the six kinds of review an article may need
//   DECISIONS  the smallest set of decisions that covers every open point of the 36 articles that have one
//   ARTICLES   per article: its classes (the first is the main one) and the decisions it waits for
//   NO_OPEN    the seven articles with no open business question, each with what its evidence does and does not show

export const CLASSES = Object.freeze({
  A: 'Standard editorial review only', B: 'Product confirmation', C: 'Commercial confirmation', D: 'Operational verification', E: 'Finance or legal review', F: 'Physical gym UAT',
});

export const DECISIONS = Object.freeze([
  { id: 'RD-01', title: 'The public description of FitFlex', owner: 'Founder / Marketing', cls: 'A',
    decision: 'Confirm that these four answers are the approved public description: what FitFlex is, who it is for (including the sentence about organisations), that no city or region list is given, and that customers search the Play Store for "Fitflex Af".',
    recommended: 'Approve as drafted. Keep "starting in Tanzania" with no list of places until Marketing has an approved one. Keep the iPhone sentence ("not on the App Store yet") and change it on the day the iPhone app is public.',
    ifNot: 'Supply the approved description or store name; the four answers are re-drafted from it.' },
  { id: 'RD-02', title: 'Which sign-up and sign-in routes customers and partners have today', owner: 'Product', cls: 'B',
    decision: 'State which routes are switched on today: (a) member sign-up by email and Google only, or also PIN and SMS code; (b) whether a gym owner or a trainer can register on the web as well as in the app; (c) whether a new staff member signs in with a PIN the owner creates or by accepting an invitation; (d) where the language button is on each screen.',
    recommended: 'Keep the drafts as they are: they describe only the routes that were verified in the app (email and Google; registration in the app; a 4-digit PIN created by the owner). Add a route only when Product confirms it is on for everyone.',
    ifNot: 'If a described route is not on for everyone, the sentence is removed before review.' },
  { id: 'RD-03', title: 'The FitFlex pass as a customer promise', owner: 'Founder / Commercial', cls: 'C',
    decision: 'Confirm, as statements FitFlex stands behind: (1) the pass is on sale and what the passes are called; (2) a higher pass includes the gyms of the passes below it; (3) upgrading costs only the difference, keeps the same end date and counts visits already used; (4) nothing renews by itself; (5) what, if anything, is said about visits not used by the end date.',
    recommended: 'Approve rules 1 to 4 as drafted: each is taken from the app\'s own wording. For rule 5, say nothing (as drafted) unless Commercial wants a sentence; no price, visit number or gym count is quoted anywhere.',
    ifNot: 'Any rule Commercial will not stand behind is removed from every article that states it. These articles also need the pass confirmed for Flexi in the product register and the enhanced approval; this decision is neither.' },
  { id: 'RD-04', title: 'What may be said about a payment that is pending or has failed', owner: 'Founder / Finance', cls: 'E',
    decision: 'Confirm: (1) how a payment is confirmed today, in words a customer may be told; (2) whether "no money was taken" is true of a failed payment for every payment method; (3) that no waiting time is promised; (4) whether payments are a confirmed live service for Flexi to explain at all.',
    recommended: 'Keep the drafts free of any time and of "no money was taken" until Finance confirms it. Keep "do not pay again; contact support" in every one. Do not serve any of them while payments run in the AzamPay sandbox.',
    ifNot: 'They stay blocked. The seven fixed payment replies (reviewed separately) are what a customer is told meanwhile.' },
  { id: 'RD-05', title: 'Gym labels in customer words: Verified, participating, listed', owner: 'Partnerships', cls: 'B',
    decision: 'Say in Partnerships\' own words what "Verified" covers and whether any other badge is shown to members; confirm the names "participating gym" and "listed gym"; and confirm whether gym search is by name and area only.',
    recommended: 'Keep "A Verified label shows that FitFlex has verified the gym" and the warning that it does not mean a pass is accepted there. Keep `partner-vs-listed-gym` unserved until the gym directory is switched on.',
    ifNot: 'Without a meaning for Verified, the sentence about it is removed from `find-gym` and `gym-badges` is held.' },
  { id: 'RD-06', title: 'Check-in as it happens at a gym', owner: 'Operations', cls: 'F',
    decision: 'Confirm by a visit to a gym: what a member needs before checking in (a pass, a gym plan or a benefit); that both ways (reception scans the member, the member scans the gym) work as described; that the QR unlocks when a payment is confirmed; and whether the owner\'s check-in list shows member names.',
    recommended: 'Run the physical gym UAT checklist (scenarios 1 to 6), then approve the wording that matches what was seen. The drafts promise neither names nor a waiting time.',
    ifNot: 'The articles are held; nothing about check-in is served on the strength of app wording alone.' },
  { id: 'RD-07', title: 'The support route and what happens after someone uses it', owner: 'Operations', cls: 'D',
    decision: 'Confirm that "Contact support in the app" is the one approved route for members, for a gym complaint and for a new organisation (or supply the sales contact); confirm the sentence asking people not to send a PIN, password or card details; and say whether anything may be told about what happens next.',
    recommended: 'Approve the route and the safety sentence as drafted. Give no phone number, hours or response time until Operations supplies approved ones.',
    ifNot: 'Supply the approved route; four articles change one sentence each.' },
  { id: 'RD-08', title: 'Becoming a partner: what is said, and what is deliberately left out', owner: 'Partnerships / Commercial, with counsel for documents', cls: 'C',
    decision: 'Confirm that the three "how to join" answers should say nothing of fees, commission, payout timing or expected business; confirm "approval is not automatic"; and decide with counsel whether Flexi may name the documents a gym must provide.',
    recommended: 'Approve as drafted: register in the app, complete Verification, wait for the outcome. Leave documents unnamed ("the Verification screen lists what your gym needs") until counsel agrees a list.',
    ifNot: 'If commercial terms are to be stated, they come from the Wave 2 decisions (KD-10, KD-11), not from this pack.' },
  { id: 'RD-09', title: 'Partner tools: what every partner has today', owner: 'Commercial / Partnerships', cls: 'D',
    decision: 'Confirm: the details a vendor enters for a product and whether FitFlex checks a product before members see it; the order steps a vendor follows; that no delivery time is given; where members see a gym\'s photo and whether every gym has the photo setting.',
    recommended: 'Approve the order steps as drafted (they are the app\'s own). Hold `vendor-add-product` until its details are supplied: its evidence is thin. State `owner-photos` only for the places the photo is confirmed to show.',
    ifNot: 'An article describing a tool that is not on for every partner is held.' },
  { id: 'RD-10', title: 'Changing the runner on an event place', owner: 'Events lead', cls: 'B',
    decision: 'Confirm that changing the runner is offered for every event, or say for which.',
    recommended: 'Hold `event-transfer` until the switch that turns runner changes on can be named by the knowledge base (a small engineering change, not yet authorised), then approve as drafted.',
    ifNot: 'The article stays a draft.' },
  { id: 'RD-11', title: 'FitFlex for Business: joining, using a benefit, and what a sponsor sees', owner: 'Founder / B2B, with the privacy decision', cls: 'E',
    decision: 'Confirm the steps an employer\'s people are told to follow; confirm no price, package or minimum size is stated; and check the sentence on what a sponsor can see against the privacy decision before it is published.',
    recommended: 'Approve the joining steps as drafted. Keep the sponsor sentence out of the published answer until the privacy position is settled with counsel.',
    ifNot: 'The benefit article is published without the sponsor sentence, or held.' },
]);

/** article key → [classes (main first), decisions]. The seven with no open point carry no decision. */
export const ARTICLES = Object.freeze({
  'what-is-fitflex': ['A', ['RD-01']], 'where-fitflex-operates': ['A', ['RD-01']], 'who-fitflex-is-for': ['A', ['RD-01']], 'how-fitflex-differs-from-membership': ['C', ['RD-03']],
  'fitflex-app-download': ['AD', ['RD-01']], 'create-account': ['B', ['RD-02']], 'verification-code-not-received': ['DB', ['RD-07', 'RD-02']], 'change-language': ['B', ['RD-02']],
  'what-is-a-pass': ['C', ['RD-03']], 'upgrade-pass': ['C', ['RD-03']], 'renew-pass': ['C', ['RD-03']], 'pass-expiry': ['C', ['RD-03']], 'pass-pending': ['ECF', ['RD-04', 'RD-06']],
  'find-gym': ['B', ['RD-05']], 'gyms-for-my-tier': ['A', []], 'partner-vs-listed-gym': ['BD', ['RD-05']], 'gym-badges': ['B', ['RD-05']], 'gym-reviews': ['A', []],
  'checkin-how': ['FD', ['RD-06']], 'payment-failed': ['EC', ['RD-04']], 'payment-pending': ['EC', ['RD-04']],
  'owner-join': ['CB', ['RD-08', 'RD-02']], 'owner-kyc': ['E', ['RD-08']], 'owner-add-staff': ['B', ['RD-02']], 'owner-checkins': ['FD', ['RD-06']], 'owner-photos': ['D', ['RD-09']],
  'find-trainer': ['A', []], 'book-trainer': ['E', ['RD-04']], 'become-trainer': ['CB', ['RD-08', 'RD-02']], 'trainer-plans': ['A', []],
  'become-vendor': ['C', ['RD-08']], 'vendor-add-product': ['D', ['RD-09']], 'vendor-orders': ['D', ['RD-09']], 'shop-order-track': ['D', ['RD-09']],
  'record-activity': ['A', []], 'join-challenge': ['A', []], 'event-transfer': ['B', ['RD-10']], 'event-results': ['A', []],
  'corporate-what': ['CD', ['RD-11', 'RD-07']], 'corporate-join-company': ['B', ['RD-11']], 'corporate-benefit-use': ['EF', ['RD-11', 'RD-06']],
  'contact-support': ['D', ['RD-07']], 'report-problem-gym': ['D', ['RD-07']],
});

/** The seven with no open business question: is the evidence really enough? A finding, not an approval. */
export const NO_OPEN = Object.freeze({
  'gyms-for-my-tier': { enough: false, finding: 'Not free of a business question after all. It states "a higher pass includes the gyms of the passes below it", which is one of the commercial rules in RD-03, and it is only useful once the pass is on sale.', needs: 'Treat as waiting for RD-03 (rule 2). Otherwise editorial review.' },
  'gym-reviews': { enough: true, finding: 'Four app texts support every sentence, including that a member must have checked in first and that deleting a review removes the rating from the average.', needs: 'Editorial review. A reviewer should see the Write a review button on a device once.' },
  'find-trainer': { enough: true, finding: 'Three navigation statements, each an app text. No rule, price or promise.', needs: 'Editorial review.' },
  'trainer-plans': { enough: true, finding: 'Six app texts cover offer, accept, decline and a withdrawn plan. The behaviour matches the decisions recorded for trainer-made plans (client accepts first).', needs: 'Editorial review.' },
  'record-activity': { enough: false, finding: 'The text is supported, but it describes behaviour that depends on the phone: recording with the screen locked, the notification, location permission and step counting. None of it has been checked on a real device for this article, and iPhone run recording has never been tested on a real iPhone.', needs: 'Operational verification on a real Android phone before approval; say nothing of iPhone until the iPhone app is public.' },
  'join-challenge': { enough: true, finding: 'Four app texts; the paused-challenge sentence matches the recorded rule (a paused challenge takes no new people).', needs: 'Editorial review.' },
  'event-results': { enough: true, finding: 'Three app texts. Sends the person to the organizer, which is the app\'s own wording. Served only while the events switch is on.', needs: 'Editorial review.' },
});
export const PRODUCT_NAME = Object.freeze({ company_info: 'Company information', registration: 'Registration', platform_pass: 'FitFlex pass', gym_discovery: 'Gym discovery', gym_directory: 'Gym directory', check_in: 'Check-in',
  payments: 'Payments', gym_owner_tools: 'Gym owner tools', trainers: 'Trainers', vendor_tools: 'Vendor tools', marketplace: 'Shop', activities: 'Activities', events: 'Events', corporate_wellness: 'FitFlex for Business', support: 'Support' });
