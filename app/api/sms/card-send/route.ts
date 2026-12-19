import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient, type SupabaseClient } from '@supabase/supabase-js';
import { leadsCardRequest } from '@/lib/leadCardRequest';
import { cardTextTooSoon, readCardTexts, type TextActivity } from '@/lib/leadCardText';
import { dialablePhone, repForEmail } from '@/lib/reps';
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

/** The inbox of the rep who owns a lead in the CRM, when that owner is a rep with an inbox here */
async function ownerInbox(portal: SupabaseClient, orgId: string, ownerId: string | null | undefined): Promise<string | null> {
  if (!ownerId) return null;
  const { data: owner } = await portal
    .from('portal_users')
    .select('email')
    .eq('org_id', orgId)
    .eq('crm_user_id', ownerId)
    .maybeSingle();
  return repForEmail(owner?.email)?.smsChannel ?? null;
}

/**
 * POST { cardId, body } — send the text a rep read and approved for the lead on one leads-to-call card.
 *
 * The text goes from the Barnhaus line through Telnyx and is written to the lead's CRM record as a
 * text from this rep (so the hourly job sees the lead as contacted). The card then leaves the call
 * list and the channel.
 *
 * One lead, one conversation. A lead we are already talking with is left to answer our last text:
 * a second text from a card inside two hours of it is refused (12/19, Teri Tingey: a rep sent a new
 * introduction 18 minutes after the automatic line had asked for the consultation). The text is
 * kept in one text inbox, the one where the lead's conversation lives: the owner's. A lead without
 * an owner becomes this rep's, and the conversation already kept for the lead moves to the rep's
 * inbox with it; a lead another rep owns stays that rep's.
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
    const firstName = ask.leadName.split(/\s+/)[0] || 'this lead';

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
    const { data: leadRow } = await crm.from('contacts').select('sms_opt_out, owner_id').eq('id', ask.contactId).maybeSingle();
    if (leadRow?.sms_opt_out) {
      return NextResponse.json(
        { ok: false, error: 'This lead replied STOP and is opted out of texts, so they cannot be texted.' },
        { status: 403 },
      );
    }

    // What the lead and we have texted so far. Our automatic line's texts count as ours.
    const { data: texts, error: textsError } = await crm
      .from('activities')
      .select('activity_type, title, description, metadata, created_at')
      .eq('contact_id', ask.contactId)
      .in('activity_type', ['sms_received', 'sms_sent'])
      .order('created_at', { ascending: false })
      .limit(8);
    if (textsError) {
      console.error('[sms/card-send] the text history could not be read:', textsError.message);
    }
    const tooSoon = cardTextTooSoon(readCardTexts(texts as TextActivity[] | null));
    if (tooSoon) {
      return NextResponse.json(
        { ok: false, error: `We already texted ${firstName} ${tooSoon.minutes} minute${tooSoon.minutes === 1 ? '' : 's'} ago and they have not answered. Wait for their reply, or call them.` },
        { status: 409 },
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

    const { data: repUser } = await ask.portal
      .from('portal_users')
      .select('crm_user_id')
      .eq('org_id', ask.orgId)
      .eq('supabase_auth_id', ask.userId)
      .maybeSingle();
    const unowned = !leadRow?.owner_id;

    // The lead's record: a text from this rep. The hourly job reads it as the rep reaching the lead.
    // A lead without an owner becomes the rep's; a lead another rep owns stays that rep's (the rule
    // the call and text flows already follow).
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
      await crm
        .from('contacts')
        .update({
          last_contacted_at: now,
          last_contact_type: 'sms_sent',
          ...(unowned && repUser?.crm_user_id ? { owner_id: repUser.crm_user_id } : {}),
        })
        .eq('id', ask.contactId);
    }

    // Keep the text where the lead's conversation lives: the owner's inbox. A lead that just became
    // this rep's takes its earlier conversation along from the inbox it was shown in until now.
    const kept = await conversationInbox(ask.portal, ask.orgId, phone);
    let inbox: string | null;
    if (unowned) {
      inbox = ask.rep.smsChannel ?? kept;   // the rep's own; a rep without one writes where the conversation is
    } else {
      inbox = (await ownerInbox(ask.portal, ask.orgId, leadRow?.owner_id)) ?? kept ?? ask.rep.smsChannel;
    }
    if (unowned && inbox && inbox !== kept) {
      const { data: others } = await ask.portal
        .from('portal_channels')
        .select('id')
        .eq('org_id', ask.orgId)
        .eq('channel_type', 'sms')
        .neq('id', inbox);
      const otherInboxes = (others ?? []).map(channel => channel.id as string);
      // The cards name the lead in one of three fields, by which flow wrote them. A draft a rep has
      // not approved yet stays where the flow that wrote it looks for it.
      const earlier: string[] = [];
      for (const [field, value] of [['metadata->>contact_id', ask.contactId], ['metadata->>contact_phone', phone], ['metadata->>to', phone]] as const) {
        if (!otherInboxes.length) break;
        const { data: rows } = await ask.portal
          .from('portal_messages')
          .select('id, metadata')
          .in('channel_id', otherInboxes)
          .eq(field, value);
        for (const row of rows ?? []) {
          const state = (row.metadata as Record<string, unknown> | null)?.approval_state;
          if (state !== 'pending' && !earlier.includes(row.id as string)) earlier.push(row.id as string);
        }
      }
      for (let i = 0; i < earlier.length; i += 100) {
        const { error: moveError } = await ask.portal
          .from('portal_messages')
          .update({ channel_id: inbox })
          .in('id', earlier.slice(i, i + 100));
        if (moveError) console.error('[sms/card-send] the earlier conversation did not move inboxes:', moveError.message);
      }
    }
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
