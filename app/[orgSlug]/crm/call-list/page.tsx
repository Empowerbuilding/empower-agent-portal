export const dynamic = 'force-dynamic';
import { notFound, redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import CallListClient from './CallListClient';
import { CallListReadError, loadCallList, type CallListEntry } from '@/lib/callList';
import { crmProxyUrl, CRM_PROXY_KEY } from '@/lib/crm-proxy';

// Postgres: undefined_column — this organisation's CRM has no lead-fact columns
const MISSING_COLUMN_MESSAGE =
  'This organisation\'s CRM does not record lead facts (stage, land, financing, budget, timeline), so there is no call list for it.';

export default async function CallListPage({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const { data: org } = await supabase.from('organizations').select('*').eq('slug', orgSlug).single();
  if (!org?.crm_supabase_url || !org?.crm_supabase_key) {
    return notFound();
  }

  // Read the list here so the section opens with its rows in place. A table that
  // cannot be read is reported on the page instead of breaking it.
  let entries: CallListEntry[] = [];
  let error: string | null = null;
  try {
    entries = await loadCallList(org.crm_supabase_url, org.crm_supabase_key);
  } catch (err) {
    error = err instanceof CallListReadError && err.code === '42703' ? MISSING_COLUMN_MESSAGE : err instanceof Error ? err.message : String(err);
    console.error('[CALL LIST PAGE] load failed:', error);
  }

  // Owner names for the row badges
  const { data: users } = await createSupabaseClient(org.crm_supabase_url, org.crm_supabase_key)
    .from('users').select('id, name');
  const ownerMap: Record<string, string> = {};
  for (const u of users ?? []) {
    ownerMap[u.id] = u.name;
  }

  return (
    <CallListClient
      entries={entries}
      error={error}
      orgSlug={orgSlug}
      crmUrl={crmProxyUrl(orgSlug)}
      crmKey={CRM_PROXY_KEY}
      ownerMap={ownerMap}
    />
  );
}
