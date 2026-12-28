import { NextRequest, NextResponse } from 'next/server';
import { createClient as createPortalClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { libraryDepsFromEnv } from '@/lib/render-library-deps';
import {
  createGroup,
  dissolveGroup,
  GroupError,
  loadRenderLibrary,
  originAllowed,
  parseGroupRequest,
  removeFromGroup,
  renameGroup,
  sessionMayReadLibrary,
  setGroupMembers,
} from '@/lib/render-library';

// Groups of the Render Gallery: the items that go together in one post (a carousel).
//
// Mitch, 2026-12-27, 11:18 PM: "we need to be able to gourp marketing ready content togethewr so
// you know to use that group for one post. bc liek mcihael said alot of times its be a carusel.
// dont want you brekaing them up between psots".
//
// Body (one thing at a time), from Mitchell or Michael signed in to the portal only:
//   { ids: [...], name, orgId }          a new group, in this order (first slide first);
//   { group_id, ids: [...], orgId }      the group holds exactly these, in this order;
//   { group_id, name, orgId }            a new name;
//   { group_id, id, orgId }              this item leaves the group;
//   { group_id, dissolve: true, orgId }  the group ends (its items stay marked).
// An agent's key is not enough: what goes together in a post is a person's choice.

export async function POST(req: NextRequest) {
  // A request from another site is not the gallery.
  if (!originAllowed(req.headers.get('origin'), process.env.NEXT_PUBLIC_APP_URL)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const ask = parseGroupRequest(body);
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

  // ── The group ────────────────────────────────────────────────────────────
  let library;
  try {
    library = await loadRenderLibrary(libraryDepsFromEnv());
  } catch (err) {
    return NextResponse.json({ error: 'The gallery could not be read', detail: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }

  const admin = createAdminClient();
  const by = portalUser.name;
  try {
    const out = ask.type === 'create' ? await createGroup(admin, library.items, ask.ids, ask.name, by)
      : ask.type === 'members' ? await setGroupMembers(admin, library.items, ask.groupId, ask.ids, by)
      : ask.type === 'rename' ? await renameGroup(admin, ask.groupId, ask.name)
      : ask.type === 'remove' ? await removeFromGroup(admin, library.items, ask.groupId, ask.id)
      : await dissolveGroup(admin, ask.groupId);
    return NextResponse.json({ ok: true, ...out }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof GroupError) return NextResponse.json({ error: err.message }, { status: 404 });
    return NextResponse.json({ error: 'The group could not be saved', detail: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
