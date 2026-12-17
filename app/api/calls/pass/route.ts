import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { requireChannelMember } from '@/lib/api-auth';
import { checkRateLimit } from '@/lib/rate-limit';
import { LEADS_ARCHIVE_CHANNEL, LEADS_TO_CALL_CHANNEL, PASS_NOTE, repForEmail } from '@/lib/reps';

export const runtime = 'nodejs';

const CONTACT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST { cardId } — pass on one leads-to-call card.
 *
 * The card leaves the channel at once (it moves to the hidden archive, like the cards the hourly
 * job takes out) and the lead's CRM record gets a note. Nothing else about the lead changes: no
 * call is made and no text or email is sent.
 */
export async function POST(req: NextRequest) {
  try {
    const { cardId } = await req.json();
    if (typeof cardId !== 'string' || !cardId) {
      return NextResponse.json({ ok: false, error: 'cardId is required.' }, { status: 400 });
    }

    const auth = await requireChannelMember(LEADS_TO_CALL_CHANNEL);
    if (!auth.ok) return auth.response;
    const limited = checkRateLimit(auth.userId, { key: 'call:pass', limit: 12, windowMs: 60_000 });
    if (limited) return limited;

    const session = await createClient();
    const { data: { user } } = await session.auth.getUser();
    const rep = repForEmail(user?.email);
    if (!rep) {
      return NextResponse.json(
        { ok: false, error: 'Only Larry, Shannon and Mitch can pass on a card from here.' },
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
    const contactId = typeof meta.contact_id === 'string' ? meta.contact_id : '';
    if (!CONTACT_ID.test(contactId)) {
      return NextResponse.json({ ok: false, error: 'This card has no CRM record to write the note on.' }, { status: 400 });
    }

    const { data: org } = await portal
      .from('organizations')
      .select('crm_supabase_url, crm_supabase_key')
      .eq('id', auth.orgId)
      .maybeSingle();
    if (!org?.crm_supabase_url || !org.crm_supabase_key) {
      return NextResponse.json({ ok: false, error: 'This organisation has no CRM connection on file.' }, { status: 500 });
    }
    const crm = createServiceClient(org.crm_supabase_url, org.crm_supabase_key, { auth: { persistSession: false } });

    // The note comes first, so a card never leaves without a record of why.
    const now = new Date();
    const { data: note, error: noteError } = await crm
      .from('activities')
      .insert({
        contact_id: contactId,
        activity_type: 'note',
        title: PASS_NOTE,
        description: `Passed by ${rep.name} from the Lead Alerts channel. The card was taken out of the channel.`,
        metadata: { passed_by: rep.key, card_id: card.id },
        created_at: now.toISOString(),
      })
      .select('id')
      .single();
    if (!note || noteError) {
      return NextResponse.json(
        { ok: false, error: `Couldn't record the pass: ${noteError?.message ?? 'the CRM did not answer.'}` },
        { status: 502 },
      );
    }

    const { error: moveError } = await portal
      .from('portal_messages')
      .update({
        channel_id: LEADS_ARCHIVE_CHANNEL,
        metadata: {
          ...meta,
          archived_at: now.toISOString(),
          archive_reason: `passed by ${rep.name}`,
          passed_by: rep.key,
          passed_at: now.toISOString(),
        },
      })
      .eq('id', card.id)
      .eq('channel_id', LEADS_TO_CALL_CHANNEL);
    if (moveError) {
      // The card is still in the channel, so the note should not stay
      await crm.from('activities').delete().eq('id', note.id);
      return NextResponse.json({ ok: false, error: `Couldn't take the card out of the channel: ${moveError.message}` }, { status: 502 });
    }

    return NextResponse.json({ ok: true, lead: String(meta.contact_name || 'the lead') });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: `Could not pass on this card: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }
}
