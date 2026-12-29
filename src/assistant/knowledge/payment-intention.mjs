// Flexi AI-3B.3 (brief §5) · WHICH of ten things a person is asking about a payment. Words only: nothing is looked up,
// no status is established, and the only thing this decides is which cautious sentence is said. It can never choose an
// article, start a refund, or make a reply less careful: every one of the ten ends at the support page.
//
// Why it exists: "My payment failed, did you take my money?" was read as a refund request because it says "my money",
// and "Malipo yangu yamefanikiwa?" got no payment wording at all. Whether money LEFT is not a request to get it BACK.
//
// The Kiswahili words were written by the engineering session and are not natively reviewed. They are used here and not
// in the language resource because a wrong reading only swaps one cautious sentence for another.
export const PAYMENT_INTENTIONS = Object.freeze(['payment_status', 'money_deducted', 'failed_payment', 'pending_payment', 'missing_activation', 'duplicate_deduction', 'refund_request', 'refund_status', 'reversal_request', 'unauthorised_transaction']);

const LEFT = 'deducted|deduction|debited|charged|taken from|money (has |have |was |is )?(been )?(left|gone|taken)|(took|take|taken|taking) my money|imekatwa|nimekatwa|zimekatwa|yamekatwa|nimetozwa|imechukuliwa|zimechukuliwa|mmechukua|umechukua|mlichukua';
const PAID = `i (have |already |just |ve )?paid|paid (for|but|already)|nimelipa|nimelipia|nililipa|${LEFT}`;
const THING = 'pass|membership|subscription|account|plan|pasi|uanachama';
const INACTIVE = 'not (yet )?(active|activated|working|showing)|inactive|isnt (active|working|showing)|hasnt (been )?(activated|started)|not received|havent (got|received)|didnt (get|receive)|no (pass|membership)|missing|haijawashwa|haijaanza|haifanyi kazi|haionekani|haijaonekana|haijafunguka|haijafunguliwa|sijapata|sijapewa|sioni|haipo';
const REFUND = 'refund|refunds|refunded|refunding|money back|reimburse|reimbursed|reimbursement|rejesho|marejesho|nirudishiwe|kurudishiwa|nirudishieni|nirudishie|mnirudishie';

// Most serious first. The first that fits is the one.
const RULES = [
  ['unauthorised_transaction', /\b(unauthori[sz]ed|fraud|fraudulent|stolen|hacked|someone (else )?(used|paid|took)|i did not (make|authori[sz]e)|i didnt (make|authori[sz]e)|not me who paid|sikufanya malipo|sikulipa mimi|sikuidhinisha|bila idhini|bila ruhusa yangu|nimeibiwa)\b/],
  ['duplicate_deduction', /\b(twice|two times|2 times|double|doubled|duplicate|more than once|charged again|deducted again|paid again|second time|mara mbili|mara 2|mara tatu)\b/],
  // Asking where a refund IS, before asking for one.
  ['refund_status', new RegExp(`\\b(${REFUND})\\b.*\\b(status|approved|processed|yet|on the way|coming|arrive|arrived|how long|when|lini|wapi|imefika|yamefika|limefika|bado|hali)\\b|\\b(where|when|status|how long|has|is|lini|wapi|hali)\\b.*\\b(${REFUND})\\b`)],
  ['refund_request', new RegExp(`\\b(${REFUND}|(want|need|give me|return|get) my money)\\b`)],
  ['reversal_request', /\b(reverse|reversal|reversed|by mistake|wrong number|wrong person|sent to the wrong|kwa makosa|kwa bahati mbaya|nimekosea namba|namba isiyo sahihi|tengua|kutengua)\b/],
  ['missing_activation', new RegExp(`\\b(${PAID})\\b.*\\b(${THING})\\b.*\\b(${INACTIVE})\\b|\\b(${PAID})\\b.*\\b(${INACTIVE})\\b.*\\b(${THING})\\b|\\b(${THING})\\b.*\\b(${INACTIVE})\\b.*\\b(${PAID})\\b`)],
  // "It failed, did you take my money?" is about whether money left: the answer must say not to pay again.
  ['money_deducted', new RegExp(`\\b(${LEFT})\\b`)],
  ['pending_payment', /\b(pending|processing|in progress|still waiting|on hold|yanasubiri|inasubiri|hayajakamilika|haijakamilika|yanashughulikiwa|inashughulikiwa|yanachakatwa)\b/],
  ['failed_payment', /\b(card (was |is |got )?(declined|rejected)|fail|fails|failed|failing|failure|declined|rejected|unsuccessful|error|not go through|didnt go through|did not go through|not going through|wont go through|cannot pay|cant pay|unable to pay|yameshindikana|imeshindikana|yamefeli|imefeli|yamekataliwa|imekataliwa|yamekataa|imekataa|hayakufanikiwa|haikufanikiwa|hayajafanikiwa)\b/],
  ['payment_status', /\b(my (payment|payments|money|transaction)|i (have |already |just |ve )?paid|nimelipa|nililipa|malipo yangu|pesa yangu|pesa zangu|(payment|transaction) status|(payment|transaction) (went|go|gone|going) through|(receive|received|confirm|confirmed|got) (my |the )?payment|hali ya malipo|mmepokea malipo|umepokea malipo)\b/],
];

/** `flat`: the question in lower case without punctuation (retrieval-rules.mjs `core`). → one of PAYMENT_INTENTIONS | null */
export function readPaymentIntention(flat) {
  if (/\b(receipt|receipts|risiti|proof of payment)\b/.test(flat)) return null; // a receipt has its own sentence
  if (/\b((wrong|incorrect|different|higher) (amount|price|charge)|overcharged|charged (too much|more than))\b/.test(flat)) return null; // so has a wrong amount
  for (const [name, re] of RULES) if (re.test(flat)) return name;
  return null;
}
/** What the older concern names call the same thing. Reports and specs of earlier phases read those names. */
export const CONCERN_OF_INTENTION = Object.freeze({ payment_status: 'unknown_payment_status', money_deducted: 'missing_payment_confirmation', failed_payment: 'payment_failed', pending_payment: 'payment_pending', missing_activation: 'missing_payment_confirmation',
  duplicate_deduction: 'duplicate_deduction', refund_request: 'refund_enquiry', refund_status: 'refund_enquiry', reversal_request: 'unknown_payment_status', unauthorised_transaction: 'unknown_payment_status' });
