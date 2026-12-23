import { NextRequest, NextResponse } from 'next/server';
import { createClient as createPortalClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getDesignProjectsForOrg } from '@/lib/design-os-projects';

// GET /api/files/folders?orgId=...
// Returns { projects: string[], folders: string[] } for the upload/move folder picker.
// Both lists belong to the caller's org only: projects come from that org's own
// Design OS and folders from that org's own file library.
export async function GET(req: NextRequest) {
  const supabase = await createPortalClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const orgId = req.nextUrl.searchParams.get('orgId');
  if (!orgId) return NextResponse.json({ error: 'Missing orgId' }, { status: 400 });

  // Must be a member of the org whose folders are being listed
  const { data: member } = await supabase
    .from('portal_users')
    .select('id')
    .eq('supabase_auth_id', user.id)
    .eq('org_id', orgId)
    .single();
  if (!member) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const admin = createAdminClient();

  // Design projects of this org only (an org without a Design OS gets none)
  const projects = await getDesignProjectsForOrg(admin, orgId);

  // Existing folder names already used in this org's library
  const { data: fRows } = await admin
    .from('project_files')
    .select('folder_name')
    .eq('org_id', orgId)
    .eq('archived', false);
  const folders = [...new Set((fRows ?? []).map(f => (f.folder_name ?? '').trim()).filter(Boolean))].sort();

  return NextResponse.json({ projects, folders });
}
