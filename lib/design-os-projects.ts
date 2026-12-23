import { createClient, type SupabaseClient } from '@supabase/supabase-js';

type OrgDesignOs = { design_os_url: string | null; design_os_key: string | null } | null;

/**
 * Client names from an org's own Design OS (organizations.design_os_url /
 * design_os_key). The File Library uses them as folder names in its picker.
 *
 * Scoped to the org since 2026-12-23: an org without its own Design OS gets an
 * empty list. Before that, every org's picker listed Barnhaus's design projects.
 * An unreachable Design OS also gives an empty list, so the picker still works
 * with the folders already in the library.
 */
export async function getDesignProjectsForOrg(
  admin: SupabaseClient,
  orgId: string,
  createDesignOs: (url: string, key: string) => SupabaseClient = createClient,
): Promise<string[]> {
  let org: OrgDesignOs = null;
  try {
    const { data } = await admin
      .from('organizations')
      .select('design_os_url, design_os_key')
      .eq('id', orgId)
      .maybeSingle();
    org = data ?? null;
  } catch {
    return [];
  }
  if (!org?.design_os_url || !org?.design_os_key) return [];

  try {
    const designos = createDesignOs(org.design_os_url, org.design_os_key);
    const { data } = await designos
      .from('projects')
      .select('client_name')
      .order('client_name');
    return [...new Set((data ?? []).map((p: { client_name: string | null }) => (p.client_name ?? '').trim()).filter(Boolean))];
  } catch {
    return [];
  }
}
