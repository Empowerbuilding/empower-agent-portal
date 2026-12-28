import { NextRequest, NextResponse } from 'next/server';
import { createClient as createPortalClient } from '@/lib/supabase/server';
import { libraryDepsFromEnv } from '@/lib/render-library-deps';
import {
  countByAccount,
  countByKind,
  flatItem,
  groupSummaries,
  loadRenderLibrary,
  parseLimit,
  parseOffset,
  parseFlag,
  parseSince,
  scopeFilters,
  sessionMayReadLibrary,
  sortLibrary,
  tokenMatches,
} from '@/lib/render-library';

// The Render Gallery library: every picture, video and concept card the Render Studio made, for
// every account (Mitch, 2026-12-27: "give esry access to the render studio gallery of all accounts
// ... it should have all pictures videos and concept cards made by us").
//
// Who may read it:
//   - an agent, with `Authorization: Bearer <RENDER_LIBRARY_TOKEN>` (Esry reads it this way);
//   - Mitchell or Michael, signed in to the portal, with `orgId` of their organization;
//   - any other member of an organization with the gallery, signed in the same way, who gets
//     only what is marked "Marketing ready" and no count of the rest.
// Everything else is refused. Nothing here writes.
// `ready=1` gives only what is marked "Marketing ready" — the list Esry takes for ads and posts
// (Mitch, 2026-12-27, 10:38 PM); marking is done by POST /api/renders/ready.
// `posted=0` leaves out what was used in a post already (Mitch, 2026-12-27, 11:10 PM); that mark
// is made by POST /api/renders/posted.
// `group_id=<id>` gives one group — the items that go together in one post — in the order of the
// post; `grouped=1` only what belongs to a group, `grouped=0` only what stands alone (Mitch,
// 2026-12-27, 11:18 PM). Each item also says its group and its post flat out: group_id,
// group_name, slide_order, group_size, posted_at, post_ref.

export async function GET(req: NextRequest) {
  // ── Who is asking ────────────────────────────────────────────────────────
  const isAgent = tokenMatches(req.headers.get('authorization'), process.env.RENDER_LIBRARY_TOKEN);
  // Who sees the whole gallery: an agent, Mitchell or Michael.
  let fullAccess = isAgent;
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

    if (!portalUser) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    fullAccess = sessionMayReadLibrary(portalUser.name);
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
    ready: parseFlag(p.get('ready')),
    posted: parseFlag(p.get('posted')),
    grouped: parseFlag(p.get('grouped')),
    groupId: p.get('group_id')?.trim().slice(0, 80) || undefined,
  };
  // Another member of the organization sees what is marked "Marketing ready", whatever was asked.
  const scoped = scopeFilters(filters, fullAccess);

  // ── The sources ───────────────────────────────────────────────────────────
  let library;
  try {
    library = await loadRenderLibrary(libraryDepsFromEnv());
  } catch (err) {
    return NextResponse.json({ error: 'The library could not be read', detail: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }

  const matching = sortLibrary(library.items, scoped);
  const page = matching.slice(offset, offset + limit);

  return NextResponse.json(
    {
      ok: true,
      generated_at: new Date().toISOString(),
      access: isAgent ? 'agent' : 'session',
      // Of the whole gallery: only for those who may see it.
      counts: fullAccess ? countByKind(library.items) : null,
      accounts: fullAccess ? countByAccount(library.items) : [],
      // What is marked "Marketing ready", of each kind; and how many of those were used in a post.
      ready_counts: countByKind(library.items.filter((i) => i.ready)),
      posted_count: library.items.filter((i) => i.ready && i.posted).length,
      // Every group: its name, how many items, how many of them used in a post.
      groups: fullAccess ? groupSummaries(library.items) : groupSummaries(library.items.filter((i) => i.ready)),
      sources: library.sources,
      total: matching.length,
      offset,
      limit,
      items: page.map(flatItem),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
