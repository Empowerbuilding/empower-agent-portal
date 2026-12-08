// Loads the call list shown on the Contacts page.
//
// The rule itself lives in ./leadSignals (pure). This file only reads: contacts
// with at least one buying signal first, then — only for those — meetings, call
// activities and notes, in id batches.
import { createClient } from '@supabase/supabase-js';
import {
  CALL_LIST_WINDOW_DAYS,
  compareCallListOrder,
  contactIdsIn,
  contactIdsWithMeeting,
  contactIdsWithNoAnswerNote,
  getBuyingSignals,
  getTier,
  isOnCallList,
  type BuyingSignal,
  type SignalFacts,
  type Tier,
} from './leadSignals';

export type CallListTier = Exclude<Tier, 'early'>;

export interface CallListContact extends SignalFacts {
  id: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  lead_score: string | null;
  whale_score: number | null;
  whale_tier: string | null;
  lifecycle_stage: string | null;
  lead_source: string | null;
  owner_id: string | null;
  created_at: string;
  last_contact_type?: string | null;
  last_contacted_at?: string | null;
  last_sms_rep?: string | null;
}

export interface CallListEntry extends CallListContact {
  tier: CallListTier;
  /** The facts that earned the tier */
  signals: BuyingSignal[];
  /** Whole days between creation and the moment the list was loaded */
  ageDays: number | null;
}

/**
 * Contacts with at least one buying signal. The tier itself is computed in
 * leadSignals, so this only keeps the rows that could possibly qualify.
 */
const CANDIDATE_FILTER =
  'project_stage.in.(concept_budget,ready_for_bid),land_status.in.(owned,under_contract),' +
  'financing_status.in.(cash,approved,pre_approved),lead_source.eq.shopify_order';

const CANDIDATE_COLUMNS =
  'id, first_name, last_name, email, phone, lead_score, whale_score, whale_tier, lifecycle_stage, ' +
  'lead_source, owner_id, created_at, project_stage, land_status, financing_status, budget_range, timeline, ' +
  'last_contact_type, last_contacted_at, last_sms_rep';

/** PostgREST returns at most 1,000 rows per request unless told otherwise. */
const CANDIDATE_PAGE = 1000;

/** Meeting, activity and note lookups run for this many contacts at a time. */
export const LOOKUP_BATCH = 100;

const DAY_MS = 86_400_000;

function rowsAs<T>(data: unknown): T[] {
  return Array.isArray(data) ? (data as T[]) : [];
}

function connect(crmUrl: string, crmKey: string) {
  return createClient(crmUrl, crmKey);
}

type CrmClient = ReturnType<typeof connect>;

async function fetchCandidates(crm: CrmClient): Promise<CallListContact[]> {
  const out: CallListContact[] = [];
  // Stable order (created_at, id) so paging never repeats or skips a contact.
  // The exact count from the first page tells us when to stop, whatever row cap
  // the API applies; the next page always starts after the rows actually returned.
  let offset = 0;
  let total: number | null = null;
  for (;;) {
    const { data, error, count } = await crm
      .from('contacts')
      .select(CANDIDATE_COLUMNS, offset === 0 ? { count: 'exact' } : undefined)
      .or(CANDIDATE_FILTER)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + CANDIDATE_PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = rowsAs<CallListContact>(data);
    if (total == null) total = count ?? null;
    if (rows.length === 0) return out;
    out.push(...rows);
    offset += rows.length;
    // Without a count (not expected) the loop simply ends on the first empty page
    if (total != null && out.length >= total) return out;
  }
}

function isCallListTier(tier: Tier): tier is CallListTier {
  return tier !== 'early';
}

/**
 * Contacts to call next: Strong or Ready, no meeting on record, not worked by a
 * rep in the last 5 days, not dead. Ready first, then Strong, newest first.
 * Throws when any table cannot be read.
 */
export async function loadCallList(crmUrl: string, crmKey: string, now: number = Date.now()): Promise<CallListEntry[]> {
  const crm = connect(crmUrl, crmKey);
  const sinceMs = now - CALL_LIST_WINDOW_DAYS * DAY_MS;
  const sinceIso = new Date(sinceMs).toISOString();

  const candidates = (await fetchCandidates(crm)).filter(
    c => getTier(c) !== 'early' && c.lifecycle_stage !== 'dead',
  );

  const meetingIds = new Set<string>();
  const calledIds = new Set<string>();
  const noAnswerIds = new Set<string>();

  for (let i = 0; i < candidates.length; i += LOOKUP_BATCH) {
    const ids = candidates.slice(i, i + LOOKUP_BATCH).map(c => c.id);
    const [meetings, calls, notes] = await Promise.all([
      crm.from('scheduled_meetings').select('contact_id, status').in('contact_id', ids),
      crm
        .from('activities')
        .select('contact_id')
        .in('contact_id', ids)
        .eq('activity_type', 'call')
        .gte('created_at', sinceIso),
      crm.from('notes').select('contact_id, content').in('contact_id', ids).gte('created_at', sinceIso),
    ]);
    const failed = [meetings, calls, notes].find(r => r.error);
    if (failed?.error) throw new Error(failed.error.message);

    for (const id of contactIdsWithMeeting(rowsAs<{ contact_id: string | null; status?: string | null }>(meetings.data))) meetingIds.add(id);
    for (const id of contactIdsIn(rowsAs<{ contact_id: string | null }>(calls.data))) calledIds.add(id);
    for (const id of contactIdsWithNoAnswerNote(rowsAs<{ contact_id: string | null; content?: string | null }>(notes.data))) noAnswerIds.add(id);
  }

  return candidates
    .filter(c =>
      isOnCallList(
        c,
        {
          hasMeeting: meetingIds.has(c.id),
          calledInWindow: calledIds.has(c.id),
          noAnswerInWindow: noAnswerIds.has(c.id),
        },
        sinceMs,
      ),
    )
    .map(c => {
      const created = new Date(c.created_at).getTime();
      return {
        ...c,
        tier: getTier(c),
        signals: getBuyingSignals(c),
        ageDays: Number.isNaN(created) ? null : Math.floor((now - created) / DAY_MS),
      };
    })
    .filter((c): c is CallListEntry => isCallListTier(c.tier))
    .sort(compareCallListOrder);
}
