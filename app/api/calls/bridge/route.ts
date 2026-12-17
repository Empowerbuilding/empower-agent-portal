import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { requireChannelMember } from '@/lib/api-auth';
import { checkRateLimit } from '@/lib/rate-limit';
import { startBridgeCall } from '@/lib/bridgeCall';
import { dialablePhone, LEADS_TO_CALL_CHANNEL, repForEmail } from '@/lib/reps';

export const runtime = 'nodejs';

/** A second press on the same card inside this time does not start a second call */
const ONE_CALL_PER_MS = 90_000;

const CONTACT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST { cardId } — start the bridged call for one leads-to-call card.
 *
 * Telnyx calls the signed-in rep first; the lead is dialed only when the rep answers. The call
 * always goes to the rep's own phone: the request names a card, never a person to call as.
 */
export async function POST(req: NextRequest) {
  try {
    const { cardId } = await req.json();
    if (typeof cardId !== 'string' || !cardId) {
      return NextResponse.json({ ok: false, error: 'cardId is required.' }, { status: 400 });
    }

    const auth = await requireChannelMember(LEADS_TO_CALL_CHANNEL);
    if (!auth.ok) return auth.response;
    const limited = checkRateLimit(auth.userId, { key: 'call:bridge', limit: 6, windowMs: 60_000 });
    if (limited) return limited;

    const session = await createClient();
    const { data: { user } } = await session.auth.getUser();
    const rep = repForEmail(user?.email);
    if (!rep) {
      return NextResponse.json(
        { ok: false, error: 'Only Larry, Shannon and Mitch can start calls from here.' },
        { status: 403 },
      );
    }

    const portal = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false } },
    );
    const { data: card } = await portal
      .from('portal_messages')
      .select('id, metadata')
      .eq('id', cardId)
      .eq('channel_id', LEADS_TO_CALL_CHANNEL)
      .maybeSingle();
    if (!card) {
      return NextResponse.json({ ok: false, error: 'That card is no longer in the channel.' }, { status: 404 });
    }

    const meta = (card.metadata ?? {}) as Record<string, unknown>;
    if (meta.alert_type !== 'lead_call') {
      return NextResponse.json({ ok: false, error: 'That message is not a leads-to-call card.' }, { status: 400 });
    }
    const phone = dialablePhone(meta.contact_phone);
    if (!phone) {
      return NextResponse.json({ ok: false, error: 'This lead has no phone number that can be dialed.' }, { status: 400 });
    }
    const contactId = typeof meta.contact_id === 'string' ? meta.contact_id : '';
    if (!CONTACT_ID.test(contactId)) {
      return NextResponse.json({ ok: false, error: 'This card has no CRM record to log the call against.' }, { status: 400 });
    }
    const requested = meta.call_requested as { at?: string } | undefined;
    const sinceMs = requested?.at ? Date.now() - Date.parse(requested.at) : Infinity;
    if (sinceMs < ONE_CALL_PER_MS) {
      return NextResponse.json(
        {
          ok: false,
          error: `A call for this lead was started ${Math.max(1, Math.round(sinceMs / 1000))} seconds ago. ` +
            'Your phone should be ringing from the Barnhaus line.',
        },
        { status: 409 },
      );
    }

    const lead = { phone, name: String(meta.contact_name || 'the lead'), contactId };
    const started = await startBridgeCall(rep, lead);
    if (!started.ok) {
      return NextResponse.json({ ok: false, error: started.error }, { status: 502 });
    }

    // Remember it on the card, so the button can say so and a second press waits.
    await portal
      .from('portal_messages')
      .update({
        metadata: {
          ...meta,
          call_requested: { at: new Date().toISOString(), by: rep.key, call_control_id: started.callControlId },
        },
      })
      .eq('id', card.id);

    return NextResponse.json({ ok: true, rep: rep.name, lead: lead.name });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: `Could not start the call: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }
}
