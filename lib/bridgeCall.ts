import type { Rep } from './reps';

/** Telnyx connection (call application) that handles Barnhaus calls; the n8n "Telnyx Voice Router" answers its events */
export const TELNYX_CONNECTION_ID = '2987935797287584893';
/** The main Barnhaus line, which both the rep and the lead see as the caller */
export const BARNHAUS_LINE = '+18304076296';

export interface LeadToCall {
  phone: string;
  name: string;
  /** CRM contact id; the call is logged against it */
  contactId: string;
}

/**
 * The state Telnyx carries through every event of the call. The n8n workflow "Telnyx Voice
 * Router" reads the rep and the lead from it: when the rep answers, it dials the lead and joins
 * the two lines, records both sides and has the call transcribed.
 */
export function callState(rep: Rep, lead: LeadToCall): string {
  return Buffer.from(JSON.stringify({
    leg: 'rep',
    rep: rep.key,
    rep_phone: rep.phone,
    rep_name: rep.name,
    lead_phone: lead.phone,
    lead_name: lead.name,
    contact_id: lead.contactId,
    channel_id: rep.legacyChannel,
    barnhaus_from: BARNHAUS_LINE,
  })).toString('base64');
}

/**
 * Start a bridged call the way automation/make_call.py does: Telnyx calls the rep from the
 * Barnhaus line first. The lead is not dialed until the rep answers.
 */
export async function startBridgeCall(
  rep: Rep,
  lead: LeadToCall,
): Promise<{ ok: true; callControlId: string } | { ok: false; error: string }> {
  const key = process.env.TELNYX_API_KEY;
  if (!key) return { ok: false, error: 'Calling is not set up on the portal (no Telnyx key).' };
  try {
    const res = await fetch('https://api.telnyx.com/v2/calls', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        connection_id: TELNYX_CONNECTION_ID,
        to: rep.phone,
        from: BARNHAUS_LINE,
        from_display_name: 'Barnhaus',
        client_state: callState(rep, lead),
      }),
      cache: 'no-store',
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const detail = body?.errors?.[0]?.detail || body?.errors?.[0]?.title;
      return { ok: false, error: detail ? `Telnyx refused the call: ${detail}` : `Telnyx returned ${res.status}.` };
    }
    return { ok: true, callControlId: String(body?.data?.call_control_id ?? '') };
  } catch (err) {
    return { ok: false, error: `Could not reach Telnyx: ${err instanceof Error ? err.message : String(err)}` };
  }
}
