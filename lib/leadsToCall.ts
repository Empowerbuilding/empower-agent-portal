import type { SupabaseClient } from '@supabase/supabase-js';
import { outreachOf, type Outreach } from './leadCards';
import { LEADS_TO_CALL_CHANNEL } from './reps';

/**
 * The Call list for an organisation that has the leads-to-call channel: the cards that are in
 * that channel now. The hourly job that posts the cards (automation/lead_call_alerts.py in
 * Atlas's container) decides who qualifies, so this page and the channel always show the same
 * people; the channel is the alert, this list is where the reps work them.
 */

export interface LeadCard {
  /** The card's portal message id; the Call button names it */
  id: string;
  contactId: string;
  name: string;
  phone: string | null;
  email: string | null;
  reason: 'new' | 'engaged';
  /** The card's headline without the lead's name: why the lead is on the list */
  title: string;
  /** The card's "Why call" sentence */
  why: string;
  /** Everything under the contact line, for when the rep opens the card */
  details: string;
  /** When the lead last acted; the job stamps it on the card so the list sorts by it */
  lastActedAt: string;
  /** The call or text a rep most recently started from this card, when any */
  outreach: Outreach | null;
}

interface CardRow {
  id: string;
  content: string;
  created_at: string;
  metadata: Record<string, unknown> | null;
}

/** The contact line of a card ("📞 +12105550000 | name@example.com") → phone and email */
function readContactLine(line: string): { phone: string | null; email: string | null } {
  const phone = line.match(/\+1\d{10}/);
  const email = line.match(/[\w.+-]+@[\w-]+\.[\w.-]+/);
  return { phone: phone ? phone[0] : null, email: email ? email[0] : null };
}

/** One card's text → what the list shows. Returns null for a message that is not a lead card. */
export function readLeadCard(row: CardRow): LeadCard | null {
  const meta = row.metadata ?? {};
  if (meta.alert_type !== 'lead_call' || typeof meta.contact_id !== 'string') return null;
  const lines = (row.content ?? '').split('\n');
  const head = lines[0] ?? '';
  const title = head.includes(' — ') ? head.slice(head.indexOf(' — ') + 3).replace(/\*\*/g, '').trim() : '';
  const name = typeof meta.contact_name === 'string' && meta.contact_name.trim()
    ? meta.contact_name.trim()
    : head.replace(/^\S*\s*\*\*Call\s*/i, '').replace(/\*\*.*$/, '').trim();
  const whyLine = lines.find(l => l.startsWith('**Why call:**')) ?? '';
  const contactLine = lines.find(l => l.startsWith('📞 ') && l !== head) ?? '';
  const detailsStart = lines.findIndex(l => l.startsWith('Came in:'));
  const details = detailsStart >= 0
    ? lines.slice(detailsStart).filter(l => !l.startsWith('CRM: ')).join('\n')
    : '';
  return {
    id: row.id,
    contactId: meta.contact_id,
    name: name || 'Unknown',
    ...readContactLine(contactLine),
    reason: meta.reason === 'engaged' ? 'engaged' : 'new',
    title,
    why: whyLine.replace('**Why call:**', '').trim(),
    details,
    lastActedAt: row.created_at,
    outreach: outreachOf(meta),
  };
}

/** Every leads-to-call card now in the channel, freshest lead first. */
export async function loadLeadsToCall(admin: SupabaseClient): Promise<LeadCard[]> {
  const { data, error } = await admin
    .from('portal_messages')
    .select('id, content, created_at, metadata')
    .eq('channel_id', LEADS_TO_CALL_CHANNEL)
    .eq('metadata->>alert_type', 'lead_call')
    .order('created_at', { ascending: false })
    .limit(500);
  if (error) throw new Error(error.message);
  return (data ?? []).map(readLeadCard).filter((card): card is LeadCard => card !== null);
}
