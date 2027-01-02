// Service messages on WhatsApp: one message to one person about something
// they already have (a session, a pass, an order), through the provider
// behind the communication module (src/integrations/whatsapp/provider.mjs).
//
// Off unless WHATSAPP_SERVICE_MESSAGES is on, a provider is configured, the
// admin kill switch is on, and Meta has approved the template.
//
// - Reminders that used to go by SMS go by WhatsApp first. The SMS follows,
//   once, when WhatsApp refuses the number, says later that it could not
//   deliver, or has not delivered in time (`smsAfterMinutes`).
// - In-app notices (NOTICE_TEMPLATES) go by WhatsApp only when no phone took
//   the push, because the push is free. They have no SMS version.
//
// Each message is a row in WhatsAppLog, keyed so it goes out once. Meta's
// receipts reach it through the webhook (`applyStatus`).
import { randomUUID } from 'node:crypto';
import { channelAllowed } from '../shared/communications.mjs';
import { maskPhone } from '../shared/phone.mjs';
import { whatsappParameter } from '../shared/message-render.mjs';
import { ERRORS } from '../integrations/whatsapp/provider.mjs';
import { NOTICE_TEMPLATES, serviceTemplate, serviceWords } from '../shared/whatsapp-service-templates.mjs';
import { whatsappServiceMessagesOn } from '../shared/feature-flags.mjs';

const RANK = { queued: 0, sent: 1, delivered: 2, read: 3 };
/** A row still queued after this long belongs to a server that stopped half way. */
const STUCK_MINUTES = 10;
/** Nothing is texted for a message older than this. */
const GIVE_UP_HOURS = 24;

const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0] || null;

export function createWhatsAppServiceMessages({
  db,
  channel,            // whatsappChannelService
  sendSms = null,     // ({ phone, userId, text, dedupeKey }) → { outcome: 'sent' | 'failed' | 'skipped', retryable? }
  enabled = whatsappServiceMessagesOn,
  now = () => new Date(),
  logger = console,
}) {
  const provider = channel.provider;
  /** Whether service messages may go by WhatsApp right now. */
  const on = () => Boolean(enabled() && channel.available());

  const approved = async (name, language) => Boolean(await db('WhatsAppTemplate')
    .where({ provider: provider.name, providerTemplateName: name, language, approvalStatus: 'approved' }).first('id'));

  const update = (id, patch) => db('WhatsAppLog').where({ id }).update({ ...patch, updatedAt: now() });
  /** A message with this key already went, or is going, by WhatsApp. */
  const exists = async (dedupeKey) => Boolean(await db('WhatsAppLog').where({ dedupeKey }).first('id'));

  /**
   * Sends one message. `{ sent: true }`: WhatsApp took it, and any SMS is
   * this service's to send from now on. `{ sent: false, reason }`: nothing
   * was sent and the caller may use another channel; `reason: 'duplicate'`
   * means it was handled before.
   * @param {{ key: string, phone: string, userId?: string|null, prefs?: object|null, locale?: string|null,
   *   values: object, dedupeKey: string, smsText?: string|null, smsAfterMinutes?: number|null }} message
   */
  async function send({ key, phone, userId = null, prefs = null, locale = null, values, dedupeKey, smsText = null, smsAfterMinutes = null }) {
    if (await exists(dedupeKey)) return { sent: false, reason: 'duplicate' };
    if (!on()) return { sent: false, reason: ERRORS.notConfigured };
    const allowed = channelAllowed(prefs, 'whatsapp', 'transactional');
    if (!allowed.allowed) return { sent: false, reason: allowed.reason };
    const template = serviceTemplate(key);
    if (!template) return { sent: false, reason: 'unknown_template' };
    const to = provider.validateRecipient(phone);
    if (!to.ok) return { sent: false, reason: to.reason };
    const language = locale === 'en' ? 'en' : 'sw';
    if (!(await approved(template.name, language))) return { sent: false, reason: 'whatsapp_template_not_approved' };
    const parameters = template.variables.map(v => whatsappParameter(values[v]));
    // Meta refuses an empty value; better the next channel than a failed message.
    if (parameters.some(p => !p)) return { sent: false, reason: 'missing_value' };

    const at = now();
    const id = `wal_${randomUUID().slice(0, 12)}`;
    const taken = await db('WhatsAppLog').insert({
      id, userId, phone: to.to, kind: key, dedupeKey, templateName: template.name, language, status: 'queued',
      provider: provider.name, smsText, smsAfter: smsText && smsAfterMinutes ? new Date(+at + smsAfterMinutes * 60_000) : null,
      createdAt: at, updatedAt: at,
    }).onConflict('dedupeKey').ignore().returning('id');
    if (!taken.length) return { sent: false, reason: 'duplicate' };

    let r;
    try {
      r = await provider.sendTemplate({ to: to.to, templateName: template.name, language, parameters, parameterNames: template.variables, category: 'utility', reference: id });
    } catch (err) {
      r = { ok: false, error: ERRORS.unavailable, detail: String(err?.message || err) };
    }
    if (r.ok) {
      await update(id, { status: 'sent', providerMessageId: r.providerMessageId ?? null });
      return { sent: true };
    }
    const error = [r.error, r.detail].filter(Boolean).join(': ').slice(0, 300);
    await update(id, { status: 'failed', error });
    if (!smsText) return { sent: false, reason: r.error };
    const sms = await smsInstead(await db('WhatsAppLog').where({ id }).first());
    return sms === 'sent' ? { sent: true, by: 'sms' } : { sent: false, reason: 'duplicate' };
  }

  /** The SMS for one message, once. Claimed first, so two servers never both send it. */
  async function smsInstead(row) {
    if (!sendSms || !row?.smsText) return null;
    const won = await db('WhatsAppLog').where({ id: row.id }).whereNull('smsState').update({ smsState: 'sending', updatedAt: now() });
    if (!won) return null;
    let outcome = 'not_sent';
    try {
      const prefs = row.userId ? await db('CommunicationPreference').where({ id: row.userId }).first() : null;
      if (channelAllowed(prefs, 'sms', 'transactional').allowed) {
        const r = await sendSms({ phone: row.phone, userId: row.userId, text: row.smsText, dedupeKey: row.dedupeKey });
        if (r?.outcome === 'sent') outcome = 'sent';
        // The SMS provider was busy: the next run tries again (the SMS log caps how often).
        else if (r?.outcome === 'failed' && r.retryable) outcome = null;
      }
    } catch (err) {
      logger.warn?.(`[whatsapp] SMS instead of WhatsApp failed for ${maskPhone(row.phone)}: ${err.message}`);
    }
    await update(row.id, { smsState: outcome });
    return outcome;
  }

  /** One of Meta's receipts. True when the message is one of ours. */
  async function applyStatus({ providerMessageId, status, error = null }) {
    const row = await db('WhatsAppLog').where({ providerMessageId, provider: provider.name }).first('id', 'status');
    if (!row) return false;
    if (status === 'failed') {
      // A late failure never undoes a message the person already got.
      if ((RANK[row.status] ?? 0) < RANK.delivered) await update(row.id, { status: 'failed', error: error ? String(error).slice(0, 300) : 'provider_failed' });
    } else if (row.status === 'failed' || (RANK[status] ?? -1) > (RANK[row.status] ?? -1)) {
      await update(row.id, { status });
    }
    return true;
  }

  /**
   * Job: the SMS for messages WhatsApp could not deliver, or has not
   * delivered in time. Runs even while the switch is off, so a message
   * already on its way is not lost when it is turned off.
   */
  async function runFallbacks({ limit = 200 } = {}) {
    const at = now();
    const rows = await db('WhatsAppLog')
      .whereNull('smsState').whereNotNull('smsText').where('createdAt', '>', new Date(+at - GIVE_UP_HOURS * 3_600_000))
      .where(q => q.where('status', 'failed')
        .orWhere(x => x.where('status', 'queued').where('createdAt', '<', new Date(+at - STUCK_MINUTES * 60_000)))
        .orWhere(x => x.where('status', 'sent').where('smsAfter', '<=', at)))
      .orderBy('createdAt').limit(limit);
    let sms = 0;
    for (const row of rows) if ((await smsInstead(row)) === 'sent') sms += 1;
    return { checked: rows.length, sms };
  }

  /**
   * An in-app notice that no phone took as a push (notification-service).
   * Does nothing for a notice that has no WhatsApp version.
   */
  async function notice(userId, { noticeKey, params = {}, dedupeKey }) {
    const entry = Object.hasOwn(NOTICE_TEMPLATES, noticeKey ?? '') ? NOTICE_TEMPLATES[noticeKey] : null;
    if (!entry || !on()) return { sent: false, reason: entry ? ERRORS.notConfigured : 'no_whatsapp_version' };
    const [person, prefs] = await Promise.all([
      db('User').where({ id: userId }).first('phone', 'displayName', 'accountStatus'),
      db('CommunicationPreference').where({ id: userId }).first(),
    ]);
    if (!person?.phone || person.accountStatus === 'suspended') return { sent: false, reason: 'no_phone' };
    const locale = prefs?.locale === 'en' ? 'en' : 'sw';
    return send({
      key: entry.key, phone: person.phone, userId, prefs, locale, dedupeKey: `notice:${dedupeKey}`,
      values: entry.values(params, serviceWords(locale), firstName(person.displayName)),
    });
  }

  /** Counts for the admin page: the last 7 days. */
  async function stats() {
    const rows = await db('WhatsAppLog').where('createdAt', '>=', new Date(+now() - 7 * 86_400_000))
      .groupBy('status').select('status').count({ n: '*' });
    const sms = await db('WhatsAppLog').where('createdAt', '>=', new Date(+now() - 7 * 86_400_000)).where({ smsState: 'sent' }).count({ n: '*' }).first();
    return { on: Boolean(enabled()), last7Days: Object.fromEntries(rows.map(r => [r.status, Number(r.n)])), smsInstead: Number(sms?.n || 0) };
  }

  return { on, send, exists, notice, applyStatus, runFallbacks, stats };
}
