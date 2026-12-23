// Flexi (AI-1) · short-lived conversation context, in memory only. A conversation belongs to the subject that
// started it. If the same conversation id turns up under another subject (someone signed out, signed in as someone
// else, or a session expired) the old context is thrown away before anything is read from it. Nothing is persisted,
// no message text is kept, and entries expire.

const fresh = () => ({ turns: 0, lastIntent: null, area: null, language: null, privateRefs: [] });

export function createContextStore({ clock = Date.now, ttlMs = 15 * 60 * 1000, max = 500 } = {}) {
  const entries = new Map();

  return Object.freeze({
    /** → { context, reset, isNew, save(next) }. Without an id there is no memory at all. */
    open(conversationId, subjectKey) {
      if (!conversationId) return { context: fresh(), reset: false, isNew: true, save() {} };
      const entry = entries.get(conversationId);
      const mine = entry && entry.subjectKey === subjectKey;
      const live = entry && clock() - entry.at < ttlMs;
      if (entry && !(mine && live)) entries.delete(conversationId);
      return {
        context: mine && live ? { ...entry.context, privateRefs: [...entry.context.privateRefs] } : fresh(),
        reset: Boolean(entry) && !mine,
        isNew: !(mine && live),
        save(next) {
          if (!entries.has(conversationId) && entries.size >= max) entries.delete(entries.keys().next().value);
          entries.set(conversationId, { subjectKey, at: clock(), context: next });
        },
      };
    },
    /** Drop everything a subject has (call on sign-out and account deletion). */
    forget(subjectKey) {
      for (const [id, entry] of entries) if (entry.subjectKey === subjectKey) entries.delete(id);
    },
    /** For specs: what is stored under an id right now. */
    peek: conversationId => entries.get(conversationId) ?? null,
    size: () => entries.size,
  });
}
