export const dynamic = 'force-dynamic';
import { notFound, redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import ContactsClient from './ContactsClient';
import { crmProxyUrl, CRM_PROXY_KEY } from '@/lib/crm-proxy';
import { isMissingColumn, loadCalculatorMessageIds, loadConciergeNotes } from '@/lib/callList';
import { contactIdsWithFinishedConcierge, tierChangesWithCalculatorMessage, tierChangesWithConcierge } from '@/lib/leadSignals';

// Columns every list query reads.
const LIST_COLUMNS = 'id, first_name, last_name, email, phone, lead_score, lead_score_reason, whale_score, whale_tier, lifecycle_stage, lead_source, client_type, owner_id, created_at';
// The lead-fact columns behind the buying-signal tier. CRMs provisioned without them
// reject the query (Postgres 42703, undefined column) and are read without them instead.
const FACT_COLUMNS = 'project_stage, land_status, financing_status, budget_range, timeline, attom_avm_value';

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
  // False only when this organisation's CRM has no lead-fact columns. Only the
  // missing-column error says so: on any other error (a dropped request, for
  // example) the columns stay and the list simply loads without rows this time.
  const tierColumns = !isMissingColumn(withFacts.error);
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

  // Design Concierge (fifth buying signal) for the contacts on this page, so the
  // tier badge here counts it as the Call list and the contact page do. Only the
  // contacts whose tier it could change need the lookup. A failed read leaves the
  // badges without the signal for this page load; the browser then reads the notes itself.
  const conciergeIds: Set<string> = new Set();
  let conciergeLoaded = false;
  if (tierColumns) {
    try {
      const ids = (contacts ?? []).filter(c => tierChangesWithConcierge(c)).map(c => c.id);
      for (const id of contactIdsWithFinishedConcierge(await loadConciergeNotes(crm, ids))) conciergeIds.add(id);
      conciergeLoaded = true;
    } catch (err) {
      console.error('ContactsPage Design Concierge lookup failed:', err);
    }
  }

  // The calculator-message booster, read the same way for the contacts whose tier it could change.
  // A failed read leaves the badges without it for this page load; the browser then reads it itself.
  const calculatorMessageIds: Set<string> = new Set();
  let calculatorMessageLoaded = false;
  if (tierColumns) {
    try {
      const ids = (contacts ?? []).filter(c => tierChangesWithCalculatorMessage(c)).map(c => c.id);
      for (const id of await loadCalculatorMessageIds(crm, ids)) calculatorMessageIds.add(id);
      calculatorMessageLoaded = true;
    } catch (err) {
      console.error('ContactsPage calculator-message lookup failed:', err);
    }
  }

  // Normalize Supabase relational join: companies comes as array, we want single object
  const normalized = (contacts ?? []).map(c => ({
    ...c,
    companies: Array.isArray(c.companies) ? (c.companies[0] ?? null) : c.companies,
    design_concierge: conciergeIds.has(c.id),
    calculator_message: calculatorMessageIds.has(c.id),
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
      designConciergeIds={Array.from(conciergeIds)}
      designConciergeLoaded={conciergeLoaded}
      calculatorMessageIds={Array.from(calculatorMessageIds)}
      calculatorMessageLoaded={calculatorMessageLoaded}
    />
  );
}
