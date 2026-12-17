import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient, type SupabaseClient } from '@supabase/supabase-js';
import { leadsCardRequest } from '@/lib/leadCardRequest';
import { dialablePhone } from '@/lib/reps';
import { BARNHAUS_LINE } from '@/lib/bridgeCall';

export const runtime = 'nodejs';

/** The longest text a rep can send from a card */
const MAX_CHARS = 600;

/** Where a conversation with this lead is already kept among the organisation's text inboxes, or null. */
async function conversationInbox(portal: SupabaseClient, orgId: string, phone: string): Promise<string | null> {
  const { data: inboxes } = await portal
    .from('portal_channels')
    .select('id')
    .eq('org_id', orgId)
    .eq('channel_type', 'sms');
  const ids = (inboxes ?? []).map(channel => channel.id as string);
  if (!ids.length) return null;
  const { data: last } = await portal
    .from('portal_messages')
    .select('channel_id')
    .in('channel_id', ids)
    .eq('metadata->>contact_phone', phone)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return (last?.channel_id as string | undefined) ?? null;
}

/**
 * POST { cardId, body } — send the text a rep read and approved for the lead on one leads-to-call card.
 *
 * The text goes from the Barnhaus line through Telnyx, is kept in a text inbox in the lead's
 * conversation (the rep's own, or where the lead's conversation already is), and is written to the
 * lead's CRM record as a text from this rep (so the hourly job sees the lead as contacted). The
 * card then leaves the call list and the channel.
 */
export async function POST(req: NextRequest) {
  try {
    const ask = await leadsCardRequest(req, 'sms:card-send', 12);
    if (!ask.ok) return ask.response;
    const text = typeof ask.body.body === 'string' ? ask.body.body.trim() : '';
    if (!text || text.length > MAX_CHARS) {
      return NextResponse.json({ ok: false, error: `The text needs to be between 1 and ${MAX_CHARS} characters.` }, { status: 400 });
    }
    const phone = dialablePhone(ask.meta.contact_phone);
    if (!phone) {
      return NextResponse.json({ ok: false, error: 'This lead has no phone number that can be texted.' }, { status: 400 });
    }

    const { data: org } = await ask.portal
      .from('organizations')
      .select('crm_supabase_url, crm_supabase_key')
      .eq('id', ask.orgId)
      .maybeSingle();
    if (!org?.crm_supabase_url || !org.crm_supabase_key) {
      return NextResponse.json({ ok: false, error: 'This organisation has no CRM connection on file.' }, { status: 500 });
    }
    const crm = createServiceClient(org.crm_supabase_url, org.crm_supabase_key, { auth: { persistSession: false } });

    // A lead who replied STOP is never texted
    const { data: leadRow } = await crm.from('contacts').select('sms_opt_out').eq('id', ask.contactId).maybeSingle();
    if (leadRow?.sms_opt_out) {
      return NextResponse.json(
        { ok: false, error: 'This lead replied STOP and is opted out of texts, so they cannot be texted.' },
        { status: 403 },
      );
    }

    const telnyxKey = process.env.TELNYX_API_KEY;
    if (!telnyxKey) {
      return NextResponse.json({ ok: false, error: 'Texting is not set up on the portal (no Telnyx key).' }, { status: 500 });
    }
    const res = await fetch('https://api.telnyx.com/v2/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${telnyxKey}` },
      body: JSON.stringify({ from: BARNHAUS_LINE, to: phone, text }),
      cache: 'no-store',
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const detail = data?.errors?.[0]?.detail || data?.errors?.[0]?.title;
      console.error('[sms/card-send] Telnyx refused the text:', res.status, detail ?? '');
      return NextResponse.json(
        { ok: false, error: detail ? `The text was not sent: ${detail}` : `The text was not sent (Telnyx ${res.status}).` },
        { status: 502 },
      );
    }
    const telnyxId = String(data?.data?.id ?? 'unknown');

    // Keep the text in a text inbox, in the conversation with this lead: the rep's own, or, for a
    // rep without one, where the lead's conversation is already kept (when it is).
    const inbox = ask.rep.smsChannel ?? (await conversationInbox(ask.portal, ask.orgId, phone));
    if (inbox) {
      await ask.portal.from('portal_messages').insert({
        channel_id: inbox,
        org_id: ask.orgId,
        sender_type: 'system',
        sender_name: ask.rep.name,
        content: text,
        processed: true,
        metadata: {
          approval_state: 'sent',
          contact_id: ask.contactId,
          contact_name: ask.leadName,
          contact_phone: phone,
          direction: 'outbound',
          to: phone,
          sent_by: ask.rep.key,
          telnyx_id: telnyxId,
          source: 'lead-alerts-text-button',
        },
      });
    }

    // The lead's record: a text from this rep. The hourly job reads it as the rep reaching the lead.
    const now = new Date().toISOString();
    const { error: logError } = await crm.from('activities').insert({
      contact_id: ask.contactId,
      activity_type: 'sms_sent',
      title: `SMS sent to ${phone}`,
      description: text,
      metadata: { sent_by: ask.rep.key },
      created_at: now,
    });
    if (logError) {
      console.error('[sms/card-send] the text was sent but the CRM record was not written:', logError.message);
    } else {
      const { data: repUser } = await ask.portal
        .from('portal_users')
        .select('crm_user_id')
        .eq('org_id', ask.orgId)
        .eq('supabase_auth_id', ask.userId)
        .maybeSingle();
      await crm
        .from('contacts')
        .update({
          last_contacted_at: now,
          last_contact_type: 'sms_sent',
          ...(repUser?.crm_user_id ? { owner_id: repUser.crm_user_id } : {}),
        })
        .eq('id', ask.contactId);
    }

    // The card leaves the lists now; the hourly job takes it out of the channel on its next run
    await ask.portal
      .from('portal_messages')
      .update({ metadata: { ...ask.meta, text_requested: { at: now, by: ask.rep.key } } })
      .eq('id', ask.cardId);

    return NextResponse.json({ ok: true, to: phone, name: ask.leadName });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: `Could not send the text: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }
}
