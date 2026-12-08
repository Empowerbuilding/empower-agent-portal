export const dynamic = 'force-dynamic';

import { notFound, redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import ContactDetailClient from './ContactDetailClient';
import { crmProxyUrl, CRM_PROXY_KEY } from '@/lib/crm-proxy';
import { CONCIERGE_SOURCE_PREFIX, CONCIERGE_SUMMARY_PREFIX, finishedDesignConcierge } from '@/lib/leadSignals';
import { loadCalculatorMessageIds } from '@/lib/callList';

export default async function ContactDetailPage({ params }: { params: Promise<{ orgSlug: string; id: string }> }) {
  const { orgSlug, id } = await params;
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const { data: org } = await supabase.from('organizations').select('*').eq('slug', orgSlug).single();
  if (!org?.crm_supabase_url || !org?.crm_supabase_key) {
    return notFound();
  }

  const crm = createSupabaseClient(org.crm_supabase_url, org.crm_supabase_key);

  // Fetch contact with company
  const { data: contact, error: contactError } = await crm
    .from('contacts')
    .select('*, companies(name, type, phone)')
    .eq('id', id)
    .single();

  // Stale link (deleted/imported-over contact): send back to the list instead of 404
  if (contactError || !contact) redirect(`/${orgSlug}/crm/contacts`);

  const normalizedContact = {
    ...contact,
    companies: Array.isArray(contact.companies) ? (contact.companies[0] ?? null) : contact.companies,
  };

  // Design Concierge (fifth buying signal): the contact's summary note and its source
  // note. Read apart from the newest 30 notes below, which may be newer than both.
  // `like` matches anywhere in the text, so the start of each note is checked in code.
  const conciergeNotes = Promise.all([
    crm.from('notes').select('content, created_at').eq('contact_id', id).like('content', `${CONCIERGE_SUMMARY_PREFIX}*`).then(r => r.data ?? []),
    crm.from('notes').select('content, created_at').eq('contact_id', id).like('content', `${CONCIERGE_SOURCE_PREFIX}*`).then(r => r.data ?? []),
  ]);

  // Parallel fetches
  const [
    activitiesRes,
    tasksRes,
    completedTasksRes,
    dealsRaw,
    usersRes,
    meetingsRes,
    allActivitiesRes,
    notesRes,
    allDealsRes,
    transcriptsRes,
    salesBrainRes,
  ] = await Promise.all([
    crm.from('activities').select('*').eq('contact_id', id).order('created_at', { ascending: false }).limit(50),
    crm.from('tasks').select('*').eq('contact_id', id).eq('completed', false).order('due_date', { ascending: true }),
    crm.from('tasks').select('*').eq('contact_id', id).eq('completed', true).order('completed_at', { ascending: false }).limit(20),
    crm.from('deals').select('*').eq('contact_id', id).order('created_at', { ascending: false }),
    crm.from('users').select('id, name, role'),
    crm.from('scheduled_meetings').select('*').eq('contact_id', id).order('scheduled_at', { ascending: false }).limit(10),
    // For attribution — get all activities sorted ascending (first touch)
    crm.from('activities').select('activity_type, title, created_at').eq('contact_id', id).order('created_at', { ascending: true }).limit(100),
    // Notes from the separate notes table (original CRM)
    crm.from('notes').select('id, content, created_by, created_at').eq('contact_id', id).order('created_at', { ascending: false }).limit(30),
    // All deals for this contact (for task linking in add-task form)
    crm.from('deals').select('id, title').eq('contact_id', id).order('created_at', { ascending: false }),
    // Call transcripts (rep calls + Hallie voice AI)
    crm.from('call_transcripts').select('id, rep, lead_name, duration_str, recording_url, full_text, storage_url, total_words, created_at').eq('contact_id', id).order('created_at', { ascending: false }).limit(20),
    // Latest graded Sales Brain run (letter grade, reason, suggested next step,
    // the caller's own budget wording) for the facts card. A run that failed and
    // has no grade is skipped, so it cannot hide the last good one.
    crm.from('salesbrain_runs').select('grade, source, created_at, output').eq('contact_id', id).not('grade', 'is', null).order('created_at', { ascending: false }).limit(1),
  ]);

  const [conciergeSummaryNotes, conciergeSourceNotes] = await conciergeNotes;

  // The calculator-message booster (see `getBoosters`), read by the same lookup
  // the Call list and the Contacts list use, so all three rate the lead alike.
  const calculatorMessageIds = await loadCalculatorMessageIds(crm, [id]).catch((err: unknown) => {
    console.error('ContactDetailPage calculator-message lookup failed:', err);
    return new Set<string>();
  });
  const designConcierge = finishedDesignConcierge([...conciergeSummaryNotes, ...conciergeSourceNotes]);

  const allDeals = dealsRaw.data ?? [];
  // Primary active deal = first non-complete/non-lost (drives stage-move buttons)
  const deal = allDeals.find((d: any) => d.stage !== 'complete' && d.stage !== 'lost') ?? null;

  // Build owner map
  const ownerMap: Record<string, string> = {};
  for (const u of usersRes.data ?? []) ownerMap[u.id] = u.name;

  return (
    <ContactDetailClient
      contact={normalizedContact}
      activities={activitiesRes.data ?? []}
      crmNotes={(notesRes as any).data ?? []}
      allActivities={allActivitiesRes.data ?? []}
      tasks={tasksRes.data ?? []}
      completedTasks={completedTasksRes.data ?? []}
      deal={deal}
      deals={allDealsRes.data ?? []}
      allDeals={allDeals}
      meetings={(meetingsRes as any).data ?? []}
      transcripts={(transcriptsRes as any).data ?? []}
      salesBrainRun={salesBrainRes.data?.[0] ?? null}
      designConcierge={designConcierge}
      calculatorMessage={calculatorMessageIds.has(id)}
      users={usersRes.data ?? []}
      ownerMap={ownerMap}
      orgSlug={orgSlug}
      crmUrl={crmProxyUrl(orgSlug)}
      crmKey={CRM_PROXY_KEY}
    />
  );
}
