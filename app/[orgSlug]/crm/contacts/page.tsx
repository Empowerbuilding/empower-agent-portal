export const dynamic = 'force-dynamic';
import { notFound, redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import ContactsClient from './ContactsClient';
import { crmProxyUrl, CRM_PROXY_KEY } from '@/lib/crm-proxy';

// Columns every list query reads.
const LIST_COLUMNS = 'id, first_name, last_name, email, phone, lead_score, lead_score_reason, whale_score, whale_tier, lifecycle_stage, lead_source, client_type, owner_id, created_at';
// The lead-fact columns behind the buying-signal tier. CRMs provisioned without them
// reject the query (Postgres 42703, undefined column) and are read without them instead.
const FACT_COLUMNS = 'project_stage, land_status, financing_status, budget_range, timeline';

const isMissingColumn = (error: { code?: string } | null): boolean => error?.code === '42703';

export default async function ContactsPage({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const { data: org, error: orgErr } = await supabase.from('organizations').select('*').eq('slug', orgSlug).single();
  console.log('[CONTACTS PAGE] orgSlug:', orgSlug, '| org:', org?.slug, '| crm_mode:', org?.crm_mode, '| url:', !!org?.crm_supabase_url, '| key:', !!org?.crm_supabase_key, '| err:', orgErr?.message);
  if (!org?.crm_supabase_url || !org?.crm_supabase_key) {
    return notFound();
  }

  const crm = createSupabaseClient(org.crm_supabase_url, org.crm_supabase_key);

  // One page of the Contacts list, newest first.
  const withFacts = await crm
    .from('contacts')
    .select(`${LIST_COLUMNS}, ${FACT_COLUMNS}, companies(name)`, { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(0, 499);
  // An organisation whose CRM has no lead-fact columns gets the same list as before the tier existed
  const withoutFacts = withFacts.error && isMissingColumn(withFacts.error)
    ? await crm
      .from('contacts')
      .select(`${LIST_COLUMNS}, companies(name)`, { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(0, 499)
    : null;
  // False only when this organisation's CRM has no lead-fact columns
  const tierColumns = !withFacts.error;
  const { data: contacts, error, count } = withoutFacts ?? withFacts;

  if (error) {
    console.error('ContactsPage error:', error);
  }

  // Fetch users for owner name lookup
  const { data: users } = await crm.from('users').select('id, name');
  const ownerMap: Record<string, string> = {};
  for (const u of users ?? []) {
    ownerMap[u.id] = u.name;
  }

  // Normalize Supabase relational join: companies comes as array, we want single object
  const normalized = (contacts ?? []).map(c => ({
    ...c,
    companies: Array.isArray(c.companies) ? (c.companies[0] ?? null) : c.companies,
  }));

  return (
    <ContactsClient
      contacts={normalized}
      totalCount={count ?? normalized.length}
      orgSlug={orgSlug}
      crmUrl={crmProxyUrl(orgSlug)}
      crmKey={CRM_PROXY_KEY}
      ownerMap={ownerMap}
      users={users ?? []}
      tierColumns={tierColumns}
    />
  );
}
