import { NextRequest, NextResponse } from 'next/server';
import { createClient as createPortalClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@supabase/supabase-js';
import {
  countByAccount,
  countByKind,
  filterLibrary,
  loadRenderLibrary,
  parseLimit,
  parseOffset,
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

const RENDER_TOOL_URL = 'https://weqooskgyaeryoekbhzi.supabase.co';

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
  };

  // ── The four sources ─────────────────────────────────────────────────────
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const cloudKey = process.env.CLOUDINARY_API_KEY;
  const cloudSecret = process.env.CLOUDINARY_API_SECRET;
  const crmUrl = process.env.CRM_SUPABASE_URL;
  const crmKey = process.env.CRM_SUPABASE_KEY;
  let library;
  try {
    library = await loadRenderLibrary({
      admin: createAdminClient(),
      renderClient: createClient(RENDER_TOOL_URL, process.env.RENDER_TOOL_SERVICE_KEY || ''),
      cloudinary: cloudName && cloudKey && cloudSecret ? { cloud: cloudName, key: cloudKey, secret: cloudSecret } : null,
      catalog: crmUrl && crmKey ? { crmUrl, crmKey } : null,
    });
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
