import { NextRequest, NextResponse } from 'next/server';
import { createClient as createPortalClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { libraryDepsFromEnv } from '@/lib/render-library-deps';
import {
  loadRenderLibrary,
  originAllowed,
  parsePostedRequest,
  sessionMayReadLibrary,
  setPosted,
  tokenMatches,
} from '@/lib/render-library';

// Mark files of the Render Gallery "Posted" — used in a post — or take that back, so a picture
// that was used is not used again.
//
// Mitch, 2026-12-27, 11:10 PM: "when a picture is used and posted need to make sure its labeled
// so its not tried to be used again later on". Esry sends it when she queues or publishes a post.
//
// Body: { urls: [ ... ], posted, where?, link? }, { id, posted, … } or { group_id, posted, … }
// (a whole group, first slide first). Who may send it:
//   - an agent with `Authorization: Bearer <RENDER_LIBRARY_TOKEN>` (the one write an agent has in
//     the gallery; marking "Marketing ready" stays with Mitchell and Michael);
//   - Mitchell or Michael signed in to the portal, with `orgId`.
// A file is found by its address as the gallery writes it, or by another writing of the same
// Cloudinary file. An address that is not in the gallery is said in the answer and changes nothing.

export async function POST(req: NextRequest) {
  // A request from another site is not the gallery.
  if (!originAllowed(req.headers.get('origin'), process.env.NEXT_PUBLIC_APP_URL)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const ask = parsePostedRequest(body);
  if (!ask) return NextResponse.json({ error: 'Bad request' }, { status: 400 });

  // ── Who is asking ────────────────────────────────────────────────────────
  let by: string | null = null;
  if (tokenMatches(req.headers.get('authorization'), process.env.RENDER_LIBRARY_TOKEN)) {
    by = 'Esry';
  } else {
    const supabase = await createPortalClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!ask.orgId) return NextResponse.json({ error: 'Missing orgId' }, { status: 400 });
    const { data: portalUser } = await supabase
      .from('portal_users')
      .select('name, role')
      .eq('supabase_auth_id', user.id)
      .eq('org_id', ask.orgId)
      .single();
    if (!portalUser || !sessionMayReadLibrary(portalUser.name)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    by = portalUser.name;
  }

  // ── The files and their marks ────────────────────────────────────────────
  let library;
  try {
    library = await loadRenderLibrary(libraryDepsFromEnv());
  } catch (err) {
    return NextResponse.json({ error: 'The gallery could not be read', detail: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }

  try {
    const one = ask.id ? library.items.find((i) => i.id === ask.id) : undefined;
    const urls = ask.id ? [one?.url ?? '']
      // A group is marked as one post, in the order of its slides.
      : ask.groupId ? library.items.filter((i) => i.group?.id === ask.groupId).sort((x, y) => (x.group?.order ?? 0) - (y.group?.order ?? 0)).map((i) => i.url)
      : ask.urls;
    const { results, alsoMarked } = await setPosted(createAdminClient(), library.items, urls, ask.posted, by ?? 'Esry', { where: ask.where, link: ask.link });
    const found = results.filter((r) => r.item).length;
    if (found === 0) {
      return NextResponse.json({ error: ask.groupId ? 'There is no group with that id' : 'None of these files is in the gallery', results: results.map((r) => ({ url: r.url, found: false })) }, { status: 404 });
    }
    return NextResponse.json({
      ok: true,
      posted: ask.posted,
      found,
      // The items marked besides the ones asked for: the other slides of a group.
      also_marked: alsoMarked,
      results: results.map((r) => ({ url: r.url, found: !!r.item, item_id: r.item?.id ?? null, posted: r.item?.posted ?? null })),
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return NextResponse.json({ error: 'The mark could not be saved', detail: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
