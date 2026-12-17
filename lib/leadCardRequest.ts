import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient, type SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { requireChannelMember } from '@/lib/api-auth';
import { checkRateLimit } from '@/lib/rate-limit';
import { LEADS_TO_CALL_CHANNEL, repForEmail, type Rep } from './reps';

const CONTACT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type LeadsCardRequest =
  | {
      ok: true;
      rep: Rep;
      userId: string;
      orgId: string;
      /** Service-role client for the portal */
      portal: SupabaseClient;
      /** The parsed request body */
      body: Record<string, unknown>;
      cardId: string;
      /** The card's text */
      cardText: string;
      /** The card's metadata as it is stored */
      meta: Record<string, unknown>;
      contactId: string;
      leadName: string;
    }
  | { ok: false; response: NextResponse };

/**
 * Reads `{ cardId }` from the body of a request about one leads-to-call card, and checks that the
 * signed-in rep may act on it: a member of the channel who is one of the reps, and a leads-to-call
 * card that is still in the channel and has a CRM record.
 */
export async function leadsCardRequest(
  req: NextRequest,
  rateKey: string,
  rateLimit: number,
): Promise<LeadsCardRequest> {
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const cardId = body.cardId;
  if (typeof cardId !== 'string' || !cardId) {
    return { ok: false, response: NextResponse.json({ ok: false, error: 'cardId is required.' }, { status: 400 }) };
  }

  const auth = await requireChannelMember(LEADS_TO_CALL_CHANNEL);
  if (!auth.ok) return { ok: false, response: auth.response };
  const limited = checkRateLimit(auth.userId, { key: rateKey, limit: rateLimit, windowMs: 60_000 });
  if (limited) return { ok: false, response: limited };

  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  const rep = repForEmail(user?.email);
  if (!rep) {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: 'Only Larry, Shannon and Mitch can do this from here.' },
        { status: 403 },
      ),
    };
  }

  const portal = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  );
  const { data: card } = await portal
    .from('portal_messages')
    .select('id, content, metadata')
    .eq('id', cardId)
    .eq('channel_id', LEADS_TO_CALL_CHANNEL)
    .maybeSingle();
  if (!card) {
    return { ok: false, response: NextResponse.json({ ok: false, error: 'That card is no longer in the channel.' }, { status: 404 }) };
  }

  const meta = (card.metadata ?? {}) as Record<string, unknown>;
  if (meta.alert_type !== 'lead_call') {
    return { ok: false, response: NextResponse.json({ ok: false, error: 'That message is not a leads-to-call card.' }, { status: 400 }) };
  }
  const contactId = typeof meta.contact_id === 'string' && CONTACT_ID.test(meta.contact_id) ? meta.contact_id : '';
  if (!contactId) {
    return { ok: false, response: NextResponse.json({ ok: false, error: 'This card has no CRM record.' }, { status: 400 }) };
  }

  const leadName = String(meta.contact_name || '').trim() || 'the lead';
  return {
    ok: true,
    rep,
    userId: auth.userId,
    orgId: auth.orgId,
    portal,
    body,
    cardId,
    cardText: String(card.content ?? ''),
    meta,
    contactId,
    leadName,
  };
}
