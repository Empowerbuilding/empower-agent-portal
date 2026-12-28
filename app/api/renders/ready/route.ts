import { NextRequest, NextResponse } from 'next/server';
import { createClient as createPortalClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { libraryDepsFromEnv } from '@/lib/render-library-deps';
import { loadRenderLibrary, originAllowed, parseReadyRequest, sessionMayReadLibrary, setMarketingReady } from '@/lib/render-library';

// Mark one item of the Render Gallery "Marketing ready", or take the mark back.
//
// Mitch, 2026-12-27, 10:38 PM: "all that we need is to be able to mark the images we like in that
// gallery as marketing ready so that esry can pull from those only instead of all of them".
//
// Body: { id, ready, orgId }. Only Mitchell or Michael signed in to the portal may send it; an
// agent's token is not enough, because the mark is a person's choice. The item is looked up in the
// gallery by its id, so only a file that is in the gallery can be marked.

export async function POST(req: NextRequest) {
  // A request from another site is not the button in the gallery.
  if (!originAllowed(req.headers.get('origin'), process.env.NEXT_PUBLIC_APP_URL)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const ask = parseReadyRequest(body);
  if (!ask) return NextResponse.json({ error: 'Bad request' }, { status: 400 });

  // ── Who is asking ────────────────────────────────────────────────────────
  const supabase = await createPortalClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { data: portalUser } = await supabase
    .from('portal_users')
    .select('name, role')
    .eq('supabase_auth_id', user.id)
    .eq('org_id', ask.orgId)
    .single();
  if (!portalUser || !sessionMayReadLibrary(portalUser.name)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  // ── The item and its mark ────────────────────────────────────────────────
  let library;
  try {
    library = await loadRenderLibrary(libraryDepsFromEnv());
  } catch (err) {
    return NextResponse.json({ error: 'The gallery could not be read', detail: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }

  try {
    const { item } = await setMarketingReady(createAdminClient(), library.items, ask.id, ask.ready, portalUser.name);
    if (!item) return NextResponse.json({ error: 'That picture is not in the gallery any more' }, { status: 404 });
    return NextResponse.json({ ok: true, ready: item.ready, item }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return NextResponse.json({ error: 'The mark could not be saved', detail: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
