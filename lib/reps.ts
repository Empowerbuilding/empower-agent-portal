/**
 * The reps who can take a bridged call from the portal, and how to tell which rep a signed-in
 * portal user is. Shared by the page (which decides whether to show a Call button) and the
 * route that starts the call.
 */

export interface Rep {
  key: 'larry' | 'shannon' | 'mitch';
  name: string;
  /** Where Telnyx calls the rep first */
  phone: string;
  /** The rep's old chat channel id, still carried in the call state for the router */
  legacyChannel: string;
  /** The rep's text inbox in the portal, where a text sent from a card is kept; null when they have none */
  smsChannel: string | null;
}

/** Same three as automation/make_call.py in Vanessa's container; keep the two in step. */
export const REPS: readonly Rep[] = [
  { key: 'larry', name: 'Larry', phone: '+12105177267', legacyChannel: '1512639819984011444', smsChannel: 'barnhaus-vanessa-larry-sms' },
  { key: 'shannon', name: 'Shannon', phone: '+19363209218', legacyChannel: '1512639842297839616', smsChannel: 'barnhaus-vanessa-shannon-sms' },
  { key: 'mitch', name: 'Mitch', phone: '+19362320546', legacyChannel: '1482178129354293340', smsChannel: null },
];

/** The rep whose phone this sign-in's email address belongs to, or null for anyone else. */
export function repForEmail(email: string | null | undefined): Rep | null {
  const local = (email || '').toLowerCase().split('@')[0].replace(/[^a-z]/g, '');
  if (local.startsWith('larry')) return REPS[0];
  if (local.startsWith('shannon')) return REPS[1];
  if (local === 'mitchell' || local === 'mitch') return REPS[2];
  return null;
}

/** A US phone number as +1 and ten digits, or null when it cannot be dialed. */
export function dialablePhone(phone: unknown): string | null {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}

/** The channel whose leads-to-call cards carry the Call button. */
export const LEADS_TO_CALL_CHANNEL = 'barnhaus-atlas-lead-alerts';

/** The hidden channel that holds leads-to-call cards taken out of the channel; the hourly job moves cards to the same one. */
export const LEADS_ARCHIVE_CHANNEL = 'barnhaus-lead-alerts-archive';

/** The note the Pass button writes on the lead's CRM record */
export const PASS_NOTE = 'Call list: passed';

/** The company the leads-to-call cards are for; its sales playbook is in the organisation's `sms_playbook` */
export const LEADS_COMPANY = 'Barnhaus Steel Builders';
