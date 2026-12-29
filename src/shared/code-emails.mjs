// The emails that carry a FitFlex code, in English and Swahili.
//
// Text and HTML say the same thing. No pictures, no links and no tracking: the
// code is typed into the app, and an email about an account that asks people to
// press something is what a scam looks like. The code stays out of the subject,
// because subjects are kept in the sending service's own log.
// Swahili wording: everyday words, with the English ones people already use.

/** What the code is for; anything else gets the plain "confirm your email" line. */
const WHY = {
  en: {
    register: 'Use this code to create your FitFlex account.',
    pin_reset: 'Use this code to choose a new FitFlex PIN.',
    pin_adopt: 'Use this code to finish signing in to FitFlex.',
    other: 'Use this code to confirm your email on FitFlex.',
  },
  sw: {
    register: 'Tumia code hii kufungua akaunti yako ya FitFlex.',
    pin_reset: 'Tumia code hii kuweka PIN mpya ya FitFlex.',
    pin_adopt: 'Tumia code hii kumaliza kuingia kwenye FitFlex.',
    other: 'Tumia code hii kuthibitisha email yako kwenye FitFlex.',
  },
};

const COPY = {
  en: {
    codeSubject: 'Your FitFlex verification code',
    expires: minutes => `It works for ${minutes} minutes and only once.`,
    keep: 'Do not share it with anyone. Nobody from FitFlex will ask you for it.',
    ignore: 'If you did not ask for this code, ignore this email.',
    knownSubject: 'You already have a FitFlex account',
    knownTitle: 'You already have an account',
    known: [
      'Someone tried to create a new FitFlex account with this email. If it was you, you can sign in instead.',
      'Use the same way as before: Google, or this email and your PIN. If you forgot your PIN, open Sign in, enter this email and choose Forgot PIN.',
      'If it was not you, there is nothing to do. Your account has not changed.',
    ],
    help: 'Need help? Reply to this email.',
  },
  sw: {
    codeSubject: 'Code yako ya FitFlex',
    expires: minutes => `Inafanya kazi kwa dakika ${minutes}, na mara moja tu.`,
    keep: 'Usimpe mtu yeyote. Hakuna mtu wa FitFlex atakayekuomba code hii.',
    ignore: 'Kama hukuomba code hii, achana na email hii.',
    knownSubject: 'Tayari una akaunti ya FitFlex',
    knownTitle: 'Tayari una akaunti',
    known: [
      'Kuna mtu amejaribu kufungua akaunti mpya ya FitFlex kwa email hii. Kama ni wewe, ingia kwenye akaunti yako.',
      'Ingia kama ulivyozoea: kwa Google, au kwa email hii na PIN yako. Kama umesahau PIN, nenda sehemu ya kuingia, weka email hii, kisha chagua Umesahau PIN.',
      'Kama si wewe, huhitaji kufanya chochote. Akaunti yako haijabadilika.',
    ],
    help: 'Unahitaji msaada? Jibu email hii.',
  },
};

const langOf = locale => (locale === 'sw' ? 'sw' : 'en');
const FONT = "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const p = (text, style = '') => `<p style="margin:0 0 14px;${FONT};font-size:16px;line-height:24px;color:#1c1f1d;${style}">${text}</p>`;

function page({ lang, title, inner, help }) {
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${title}</title></head>
<body style="margin:0;padding:0;background:#f3f5f2">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5f2"><tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:18px;overflow:hidden">
<tr><td style="background:#0d0f0e;padding:20px 28px;${FONT};font-size:20px;font-weight:800;color:#ffffff">Fit<span style="color:#D4EF68">Flex</span></td></tr>
<tr><td style="padding:28px 28px 16px">${inner}</td></tr>
<tr><td style="padding:0 28px 26px">${p(help, 'margin:0;font-size:13px;line-height:20px;color:#5d655f')}</td></tr>
</table></td></tr></table></body></html>`;
}

/** { subject, text, html } for a verification code. `purpose` is the flow that asked for it. */
export function codeEmail({ code, minutes, purpose, locale }) {
  const lang = langOf(locale);
  const c = COPY[lang];
  const why = WHY[lang][purpose] ?? WHY[lang].other;
  return {
    subject: c.codeSubject,
    text: [why, code, `${c.expires(minutes)} ${c.keep}`, c.ignore, c.help].join('\n\n'),
    html: page({
      lang, title: c.codeSubject, help: c.help,
      inner: [
        p(why),
        `<p style="margin:6px 0 20px;padding:18px 8px;background:#f3f5f2;border-radius:12px;text-align:center;font-family:'SF Mono',Menlo,Consolas,monospace;font-size:34px;line-height:40px;font-weight:700;letter-spacing:8px;color:#0d0f0e">${code}</p>`,
        p(`${c.expires(minutes)} ${c.keep}`),
        p(c.ignore, 'color:#5d655f'),
      ].join(''),
    }),
  };
}

/** Sent instead of a code when the email already has an account. */
export function alreadyRegisteredEmail({ locale }) {
  const lang = langOf(locale);
  const c = COPY[lang];
  return {
    subject: c.knownSubject,
    text: [...c.known, c.help].join('\n\n'),
    html: page({
      lang, title: c.knownSubject, help: c.help,
      inner: p(c.knownTitle, 'font-size:22px;line-height:28px;font-weight:800') + c.known.map(t => p(t)).join(''),
    }),
  };
}
