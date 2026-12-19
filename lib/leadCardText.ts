/**
 * The texts a lead and we have already exchanged, as the Text button of a leads-to-call card reads
 * them: one conversation, whoever of our side sent each text. The automatic line's answers sit in the
 * same thread as a rep's texts, so a text sent from a card has to carry that thread on (12/19: a rep
 * sent a lead a second introduction 18 minutes after the automatic line had answered her).
 */

/** A text activity row of the CRM */
export interface TextActivity {
  activity_type: string;
  title: string | null;
  description: string | null;
  metadata: unknown;
  created_at: string;
}

/** One text of the thread, oldest first */
export interface CardText {
  /** True for a text the lead sent */
  fromLead: boolean;
  /** True for a text our automatic line sent */
  automatic: boolean;
  /** Who sent it, as the rep reads it: "The lead", "Automatic line", a rep's first name or "We" */
  who: string;
  text: string;
  at: string;
}

/** How long after our last text a lead we are talking with is left to answer before a rep texts again from a card */
export const CARD_TEXT_QUIET_MS = 2 * 60 * 60 * 1000;

const repNames: Record<string, string> = { larry: 'Larry', shannon: 'Shannon', mitch: 'Mitch', mitchell: 'Mitch' };

/** The activity's metadata: the CRM stores it as an object, and some older flows as a JSON string */
function metaOf(row: TextActivity): Record<string, unknown> {
  const raw = row.metadata;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return {};
}

/** True for a text our automatic line sent (it stamps `sent_by: auto`, older flows `auto: true`) */
function isAutomatic(row: TextActivity, meta: Record<string, unknown>): boolean {
  return meta.sent_by === 'auto' || meta.auto === true || meta.auto === 'true' ||
    (row.title ?? '').startsWith('Auto SMS reply');
}

/** The activity rows of a lead's texts (newest first, as the CRM returns them) → the thread, oldest first */
export function readCardTexts(rows: TextActivity[] | null | undefined): CardText[] {
  return [...(rows ?? [])]
    .filter(row => row.activity_type === 'sms_received' || row.activity_type === 'sms_sent')
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
    .map(row => {
      const meta = metaOf(row);
      const fromLead = row.activity_type === 'sms_received';
      const automatic = !fromLead && isAutomatic(row, meta);
      const by = typeof meta.sent_by === 'string' ? meta.sent_by.trim().toLowerCase() : '';
      const who = fromLead ? 'The lead'
        : automatic ? 'Automatic line'
        : by ? (repNames[by] ?? by.charAt(0).toUpperCase() + by.slice(1))
        : 'We';
      return {
        fromLead,
        automatic,
        who,
        text: String(row.description ?? row.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 300),
        at: row.created_at,
      };
    });
}

/**
 * Why a text sent from a card now would repeat one we just sent, or null when it would not.
 *
 * This only applies to a lead who has written back, so a conversation is open. When our last text
 * went out less than `CARD_TEXT_QUIET_MS` ago and the lead has not answered it, the next word is
 * theirs: a second text from our side in that time asks the same thing twice. A lead who wrote last
 * is waiting for us, and a lead who never answered our first text can be texted again.
 */
export function cardTextTooSoon(thread: CardText[], now: number = Date.now()): { minutes: number } | null {
  const last = thread[thread.length - 1];
  if (!last || last.fromLead) return null;
  if (!thread.some(text => text.fromLead)) return null;
  const waited = now - new Date(last.at).getTime();
  if (!(waited < CARD_TEXT_QUIET_MS)) return null;
  return { minutes: Math.max(1, Math.round(waited / 60_000)) };
}
