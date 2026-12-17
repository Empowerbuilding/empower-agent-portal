import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { requireChannelMember } from '@/lib/api-auth';
import { checkRateLimit } from '@/lib/rate-limit';

export const runtime = 'nodejs';

const TELNYX_KEY = process.env.TELNYX_API_KEY!;
const PORTAL_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const PORTAL_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;

export async function POST(req: NextRequest) {
  try {
    const { to, body, channelId, contactName, contactId, userFlag, draftMessageId } = await req.json();
    if (!to || !body || !channelId) return NextResponse.json({ error: 'to, body, channelId required' }, { status: 400 });

    // Auth: caller must be a member of the org that owns this channel.
    // (Previously only required *a* session — any rep could send from another
    // org's Telnyx number / write another org's CRM by passing its channelId.)
    const chAuth = await requireChannelMember(channelId);
    if (!chAuth.ok) return chAuth.response;
    const { orgId, agentId } = chAuth;

    // Throttle outbound sends per user (real SMS spend).
    const rl = checkRateLimit(chAuth.userId, { key: 'sms:send', limit: 30, windowMs: 60_000 });
    if (rl) return rl;

    const portal = createServiceClient(PORTAL_URL, PORTAL_SERVICE_KEY, { auth: { persistSession: false } });

    // ── Look up agent → carrier + phone credentials ────────────────────────────
    const { data: agent } = await portal
      .from('agents')
      .select('telnyx_phone_number, sms_gateway, textbee_api_key, textbee_phone_number, textbee_device_id')
      .eq('id', agentId)
      .single();
    const smsGateway = agent?.sms_gateway || 'telnyx';
    const telnyxFrom = agent?.telnyx_phone_number || process.env.TELNYX_FROM_NUMBER || '+18304076296';

    // ── Look up org → CRM credentials ────────────────────────────────────────
    const { data: org } = await portal
      .from('organizations')
      .select('crm_supabase_url, crm_supabase_key')
      .eq('id', orgId)
      .single();
    const crmUrl = org?.crm_supabase_url || null;
    const crmKey = org?.crm_supabase_key || null;

    // ── Look up sending rep → crm_user_id for owner update ───────────────────
    let repCrmUserId: string | null = null;
    let repDisplayName = userFlag || 'Agent';
    if (userFlag) {
      const { data: repUser } = await portal
        .from('portal_users')
        .select('crm_user_id, name')
        .eq('org_id', orgId)
        .ilike('name', `%${userFlag}%`)
        .limit(1)
        .single();
      if (repUser) {
        repCrmUserId = repUser.crm_user_id || null;
        repDisplayName = repUser.name || userFlag;
      }
    }

    // ── Opt-out guard: block sends to contacts who replied STOP ──────────────
    if (crmUrl && crmKey) {
      try {
        const optRes = await fetch(
          `${crmUrl}/rest/v1/contacts?phone=eq.${encodeURIComponent(to)}&select=sms_opt_out&limit=1`,
          { headers: { apikey: crmKey, Authorization: `Bearer ${crmKey}` } }
        );
        const optRows = await optRes.json().catch(() => []);
        if (Array.isArray(optRows) && optRows[0]?.sms_opt_out) {
          return NextResponse.json(
            { ok: false, error: 'This contact replied STOP and is opted out of texts. Sending is blocked (TCPA).' },
            { status: 403 }
          );
        }
        // NOTE: fails OPEN on lookup error. Cannot fail closed yet — the
        // sms_opt_out column only exists in Barnhaus CRM; ITS/Showcase/MD/CW
        // return a 400 (no such column) which would block ALL their sends.
        // Fail-closed is gated on adding sms_opt_out fleet-wide first
        // (tracked as an S13 follow-up / open item).
      } catch { /* fail open if CRM column missing or lookup fails */ }
    }

    // ── Send via carrier (TextBee or Telnyx) ────────────────────────────────
    let msgId = 'unknown';

    if (smsGateway === 'textbee') {
      const deviceId = agent?.textbee_device_id;
      const apiKey   = agent?.textbee_api_key;
      if (!deviceId || !apiKey) {
        console.error('[sms/send] TextBee credentials missing for agent', agentId);
        return NextResponse.json({ ok: false, error: 'TextBee credentials not configured for this agent' }, { status: 500 });
      }
      const tbRes = await fetch(`https://api.textbee.dev/api/v1/gateway/devices/${deviceId}/send-sms`, {
        method: 'POST',
        headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipients: [to], message: body }),
      });
      if (!tbRes.ok) {
        const err = await tbRes.text();
        console.error('[sms/send] TextBee error:', tbRes.status, err);
        return NextResponse.json({ ok: false, error: `TextBee ${tbRes.status}: ${err.slice(0, 200)}` }, { status: 502 });
      }
      const tbData = await tbRes.json();
      msgId = tbData?.data?.messages?.[0]?._id || 'unknown';
    } else {
      // Default: Telnyx
      const telRes = await fetch('https://api.telnyx.com/v2/messages', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${TELNYX_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: telnyxFrom, to, text: body }),
      });
      if (!telRes.ok) {
        const err = await telRes.text();
        console.error('[sms/send] Telnyx error:', telRes.status, err);
        return NextResponse.json({ ok: false, error: `Telnyx ${telRes.status}: ${err.slice(0, 200)}` }, { status: 502 });
      }
      const telData = await telRes.json();
      msgId = telData?.data?.id || 'unknown';
    }

    // ── Write to portal_messages ──────────────────────────────────────────────
    const sentMeta = {
      approval_state: 'sent',
      contact_phone: to,
      contact_name: contactName || null,
      contact_id: contactId || null,
      direction: 'outbound',
      to,
      sent_by: userFlag || 'direct',
      telnyx_id: msgId,
    };

    if (draftMessageId) {
      // Approving an existing draft — update in place
      const { data: draft } = await portal.from('portal_messages').select('metadata').eq('id', draftMessageId).single();
      if (draft) {
        await portal.from('portal_messages').update({ metadata: { ...draft.metadata, ...sentMeta } }).eq('id', draftMessageId);
      }
    } else {
      // Direct reply — post new sent message
      await portal.from('portal_messages').insert({
        channel_id: channelId,
        org_id: orgId,
        sender_type: 'system',
        sender_name: repDisplayName,
        content: body,
        metadata: sentMeta,
        processed: true,
      });
    }

    // ── CRM log (best effort) ─────────────────────────────────────────────────
    if (crmUrl && crmKey) {
      try {
        const crm = createServiceClient(crmUrl, crmKey, { auth: { persistSession: false } });
        const digits = to.replace(/\D/g, '').slice(-10);
        let cId = contactId;

        if (!cId) {
          const { data: contacts } = await crm.from('contacts').select('id,owner_id').ilike('phone', `%${digits}%`).limit(1);
          if (contacts?.[0]) cId = contacts[0].id;
        }

        if (cId) {
          const now = new Date().toISOString();
          await crm.from('activities').insert({
            contact_id: cId, activity_type: 'sms_sent', title: `SMS sent to ${to}`, description: body, created_at: now,
            // Who sent it, so the CRM Call list and the leads-to-call list count this as a rep's text
            metadata: { sent_by: userFlag || 'direct' },
          });
          const patch: Record<string, any> = { last_contacted_at: now, last_contact_type: 'sms_sent' };
          if (repCrmUserId) patch.owner_id = repCrmUserId;
          await crm.from('contacts').update(patch).eq('id', cId);
        }
      } catch (e) {
        console.warn('[sms/send] CRM log failed (non-fatal):', e);
      }
    }

    return NextResponse.json({ ok: true, telnyx_id: msgId });
  } catch (err: any) {
    console.error('[sms/send] ERROR:', err.message);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}
