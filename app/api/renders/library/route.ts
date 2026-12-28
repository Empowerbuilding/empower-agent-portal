import { NextRequest, NextResponse } from 'next/server';
import { createClient as createPortalClient } from '@/lib/supabase/server';
import { libraryDepsFromEnv } from '@/lib/render-library-deps';
import {
  countByAccount,
  countByKind,
  filterLibrary,
  loadRenderLibrary,
  parseLimit,
  parseOffset,
  parseReady,
  parseSince,
  sessionMayReadLibrary,
  tokenMatches,
} from '@/lib/render-library';

// The Render Gallery library: every picture, video and concept card the Render Studio made, for
// every account (Mitch, 2026-12-27: "give esry access to the render studio gallery of all accounts
// ... it should have all pictures videos and concept cards made by us").
//
// Who may read it:
//   - an agent, with `Authorization: Bearer <RENDER_LIBRARY_TOKEN>` (Esry reads it this way);
//   - Mitchell or Michael, signed in to the portal, with `orgId` of their organization.
// Everything else is refused. The list is the same for both; nothing here writes.
// `ready=1` gives only what is marked "Marketing ready" — the list Esry takes for ads and posts
// (Mitch, 2026-12-27, 10:38 PM); marking is done by POST /api/renders/ready.

export async function GET(req: NextRequest) {
  // ── Who is asking ────────────────────────────────────────────────────────
  const isAgent = tokenMatches(req.headers.get('authorization'), process.env.RENDER_LIBRARY_TOKEN);
  if (!isAgent) {
    const supabase = await createPortalClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const orgId = req.nextUrl.searchParams.get('orgId');
    if (!orgId) return NextResponse.json({ error: 'Missing orgId' }, { status: 400 });

    const { data: portalUser } = await supabase
      .from('portal_users')
      .select('name, role')
      .eq('supabase_auth_id', user.id)
      .eq('org_id', orgId)
      .single();

    if (!portalUser || !sessionMayReadLibrary(portalUser.name)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
  }

  // ── What is asked for ────────────────────────────────────────────────────
  const p = req.nextUrl.searchParams;
  const limit = parseLimit(p.get('limit'));
  const offset = parseOffset(p.get('offset'));
  const filters = {
    kind: p.get('kind') ?? undefined,
    account: p.get('account') ?? undefined,
    type: p.get('type') ?? undefined,
    since: parseSince(p.get('since')),
    q: p.get('q') ?? undefined,
    favorites: p.get('favorites') === '1' || p.get('favorites') === 'true',
    ready: parseReady(p.get('ready')),
  };

  // ── The sources ───────────────────────────────────────────────────────────
  let library;
  try {
    library = await loadRenderLibrary(libraryDepsFromEnv());
  } catch (err) {
    return NextResponse.json({ error: 'The library could not be read', detail: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }

  const matching = filterLibrary(library.items, filters);
  const page = matching.slice(offset, offset + limit);

  return NextResponse.json(
    {
      ok: true,
      generated_at: new Date().toISOString(),
      access: isAgent ? 'agent' : 'session',
      counts: countByKind(library.items),
      // What is marked "Marketing ready", of each kind.
      ready_counts: countByKind(library.items.filter((i) => i.ready)),
      accounts: countByAccount(library.items),
      sources: library.sources,
      total: matching.length,
      offset,
      limit,
      items: page,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
