// Loads the Call list.
//
// The rule itself lives in ./leadSignals (pure). This file only reads: contacts
// with at least one buying signal first, then — only for those — meetings, call
// activities and notes, in id batches. It also holds the Design Concierge note
// lookup that the Contacts list uses for the tier badge, and the probe that
// tells whether a CRM has the lead-fact columns.
import { createClient } from '@supabase/supabase-js';
import {
  CALCULATOR_MESSAGE_MIN_LENGTH,
  CALCULATOR_SOURCES,
  CALL_LIST_WINDOW_DAYS,
  CONCIERGE_SOURCE_PREFIX,
  CONCIERGE_SUMMARY_PREFIX,
  FACT_KINDS,
  compareCallListOrder,
  contactIdsWithFinishedConcierge,
  contactIdsIn,
  contactIdsWithMeeting,
  contactIdsWithNoAnswerNote,
  getBoosters,
  getBuyingSignals,
  getTier,
  hasCallListBudget,
  isConsumerLead,
  isOnCallList,
  isRepCall,
  smsSentByRep,
  type CallListActivity,
  type Booster,
  type BuyingSignal,
  type ConciergeNote,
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
  client_type?: string | null;
  /** Attom automated home value, when one is on record */
  attom_avm_value?: number | null;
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
  /** The boosters on this lead (one of them lifts a one-signal lead to Promising) */
  boosters: Booster[];
  /** Whole days between creation and the moment the list was loaded */
  ageDays: number | null;
}

/**
 * Contacts with at least one of the four column signals, a near-term timeline,
 * or a home value of $500,000 or more. Each one could reach Promising, Strong or
 * Ready (with a finished Design Concierge or a booster when it has only one
 * signal), so each one gets the notes lookup; the tier itself is computed in
 * leadSignals.
 */
const CANDIDATE_FILTER =
  'project_stage.in.(concept_budget,ready_for_bid),land_status.in.(owned,under_contract),' +
  'financing_status.in.(cash,approved,pre_approved),lead_source.eq.shopify_order,' +
  'timeline.in.(0_3mo,asap,1-3mo),attom_avm_value.gte.500000';

const CANDIDATE_COLUMNS =
  'id, first_name, last_name, email, phone, lead_score, whale_score, whale_tier, lifecycle_stage, client_type, ' +
  'lead_source, owner_id, created_at, project_stage, land_status, financing_status, budget_range, timeline, attom_avm_value, ' +
  'last_contact_type, last_contacted_at, last_sms_rep';

/** PostgREST returns at most 1,000 rows per request unless told otherwise. */
const CANDIDATE_PAGE = 1000;

/** Meeting, activity and note lookups run for this many contacts at a time. */
export const LOOKUP_BATCH = 100;

/** Lookup batches in flight at the same time (five requests each) */
const LOOKUP_CONCURRENCY = 3;

const DAY_MS = 86_400_000;

/** Whole days between a contact's creation and `now`; null for an unreadable date */
function ageInDays(createdAt: string, now: number): number | null {
  const created = new Date(createdAt).getTime();
  return Number.isNaN(created) ? null : Math.floor((now - created) / DAY_MS);
}

/** Runs `tasks` with at most `limit` in flight. If one fails, the rest are not started and its error is thrown. */
async function runInParallel(tasks: ReadonlyArray<() => Promise<void>>, limit: number): Promise<void> {
  let next = 0;
  let stopped = false;
  const worker = async (): Promise<void> => {
    while (!stopped && next < tasks.length) {
      const task = tasks[next++];
      try {
        await task();
      } catch (err) {
        stopped = true;
        throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
}

function rowsAs<T>(data: unknown): T[] {
  return Array.isArray(data) ? (data as T[]) : [];
}

/** A table could not be read. `code` is the Postgres/PostgREST code (42703 = a column this CRM does not have) */
export class CallListReadError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = 'CallListReadError';
    this.code = code;
  }
}

/** True for the error Postgres returns when a query names a column this CRM does not have */
export function isMissingColumn(error: { code?: string } | null | undefined): boolean {
  return error?.code === '42703';
}

function connect(crmUrl: string, crmKey: string) {
  return createClient(crmUrl, crmKey);
}

type CrmClient = ReturnType<typeof connect>;

/**
 * Whether an organisation's CRM has the lead-fact columns the Call list reads.
 * Decided by a one-row probe of the first fact column: only the missing-column
 * error (Postgres 42703) answers no. Any other outcome answers yes, so a probe
 * that fails for another reason never takes the Call list tab away.
 */
export async function crmHasLeadFactColumns(crmUrl: string, crmKey: string): Promise<boolean> {
  try {
    const { error } = await connect(crmUrl, crmKey).from('contacts').select(FACT_KINDS[0]).limit(1);
    return !isMissingColumn(error);
  } catch {
    return true;
  }
}

/** A `form_submit` row from the cost calculator, as the calculator-message lookup reads it */
interface CalculatorFormRow {
  contact_id?: string | null;
  metadata?: { form_data?: { message?: unknown } } | null;
}

/** Ids of the contacts who left a message in the cost calculator (a booster; see `getBoosters`) */
export function contactIdsWithCalculatorMessage(rows: ReadonlyArray<CalculatorFormRow>): string[] {
  const ids: string[] = [];
  for (const row of rows) {
    const message = row.metadata?.form_data?.message;
    if (row.contact_id && typeof message === 'string' && message.trim().length >= CALCULATOR_MESSAGE_MIN_LENGTH && !ids.includes(row.contact_id)) {
      ids.push(row.contact_id);
    }
  }
  return ids;
}

/**
 * Design Concierge notes for these contacts: every `notes` row whose content
 * starts with "Summary:" or with "Source: Design Concierge", grouped by contact
 * id. Read in id batches, a few batches at a time.
 * Throws when `notes` cannot be read.
 */
export async function loadConciergeNotes(crm: CrmClient, ids: ReadonlyArray<string>): Promise<Map<string, ConciergeNote[]>> {
  const out = new Map<string, ConciergeNote[]>();
  const unique = Array.from(new Set(ids.filter(Boolean)));
  const tasks: Array<() => Promise<void>> = [];
  for (let i = 0; i < unique.length; i += LOOKUP_BATCH) {
    const batch = unique.slice(i, i + LOOKUP_BATCH);
    tasks.push(async () => {
      // `like` matches anywhere in the text, so the start of each note is checked in code.
      const [summaryNotes, sourceNotes] = await Promise.all([
        crm.from('notes').select('contact_id, content, created_at').in('contact_id', batch).like('content', `${CONCIERGE_SUMMARY_PREFIX}*`),
        crm.from('notes').select('contact_id, content, created_at').in('contact_id', batch).like('content', `${CONCIERGE_SOURCE_PREFIX}*`),
      ]);
      const failed = [summaryNotes, sourceNotes].find(r => r.error);
      if (failed?.error) throw new CallListReadError(failed.error.message, failed.error.code);
      for (const row of [...rowsAs<ConciergeNote>(summaryNotes.data), ...rowsAs<ConciergeNote>(sourceNotes.data)]) {
        if (!row.contact_id) continue;
        const list = out.get(row.contact_id);
        if (list) list.push(row);
        else out.set(row.contact_id, [row]);
      }
    });
  }
  await runInParallel(tasks, LOOKUP_CONCURRENCY);
  return out;
}

/**
 * The contacts among these ids who left a message in the cost calculator (a
 * booster for the tier). One read of `activities` per id batch, run the same way
 * as `loadConciergeNotes`, so the Contacts list, the Call list and the contact
 * page read the same rows.
 * Throws when `activities` cannot be read.
 */
export async function loadCalculatorMessageIds(crm: CrmClient, ids: ReadonlyArray<string>): Promise<Set<string>> {
  const out = new Set<string>();
  const unique = Array.from(new Set(ids.filter(Boolean)));
  const tasks: Array<() => Promise<void>> = [];
  for (let i = 0; i < unique.length; i += LOOKUP_BATCH) {
    const batch = unique.slice(i, i + LOOKUP_BATCH);
    tasks.push(async () => {
      const forms = await crm
        .from('activities')
        .select('contact_id, metadata')
        .in('contact_id', batch)
        .eq('activity_type', 'form_submit')
        .in('metadata->>source', CALCULATOR_SOURCES);
      if (forms.error) throw new CallListReadError(forms.error.message, forms.error.code);
      for (const id of contactIdsWithCalculatorMessage(rowsAs<CalculatorFormRow>(forms.data))) out.add(id);
    });
  }
  await runInParallel(tasks, LOOKUP_CONCURRENCY);
  return out;
}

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
    if (error) throw new CallListReadError(error.message, error.code);
    const rows = rowsAs<CallListContact>(data);
    if (total == null) total = count ?? null;
    if (rows.length === 0) return out;
    out.push(...rows);
    offset += rows.length;
    // Without a count (not expected) the loop simply ends on the first empty page
    if (total != null && out.length >= total) return out;
  }
}

/**
 * Contacts to call next: consumer leads (no builder, O&G or oil and gas contacts) whose home
 * value, when on record, is not below CALL_LIST_MIN_HOME_VALUE; that are Strong or
 * Ready, have no meeting on record, were not worked by a rep in the last 5 days
 * and are not dead. Ready first, then Strong; inside a tier the leads who
 * finished a Design Concierge come first, then newest first.
 * Throws when any table cannot be read.
 */
export async function loadCallList(crmUrl: string, crmKey: string, now: number = Date.now()): Promise<CallListEntry[]> {
  const crm = connect(crmUrl, crmKey);
  const sinceMs = now - CALL_LIST_WINDOW_DAYS * DAY_MS;
  const sinceIso = new Date(sinceMs).toISOString();

  // Every row has at least one buying signal (the query below only matches those).
  // Builders, O&G and oil and gas contacts are not consumer leads; measure.py
  // leaves out the first two.
  const candidates = (await fetchCandidates(crm)).filter(
    c => c.lifecycle_stage !== 'dead' && isConsumerLead(c),
  );

  const meetingIds = new Set<string>();
  const calledIds = new Set<string>();
  const textedIds = new Set<string>();
  const noAnswerIds = new Set<string>();
  const conciergeIds = new Set<string>();
  const calculatorMessageIds = new Set<string>();
  const conciergeSummary = new Map<string, ConciergeNote>();

  // The lookups run a few batches at a time (six requests per batch). One failed
  // batch stops the remaining ones and its error is thrown here.
  const batches: Array<() => Promise<void>> = [];
  for (let i = 0; i < candidates.length; i += LOOKUP_BATCH) {
    const ids = candidates.slice(i, i + LOOKUP_BATCH).map(c => c.id);
    batches.push(async () => {
      // Meetings, then one read of `activities` inside the window for rep calls,
      // rep texts and the no-answer marker, which is written as an `activities`
      // note the same way the contact page's "Add Note" writes. `notes` is read
      // for markers written there by the first version of the call list, and
      // (loadConciergeNotes) for the Design Concierge summary and source notes.
      // The calculator-message booster is read by loadCalculatorMessageIds.
      const [meetings, activities, markerNotes, conciergeNotes, calculatorMessageBatch] = await Promise.all([
        crm.from('scheduled_meetings').select('contact_id, status').in('contact_id', ids),
        crm
          .from('activities')
          .select('contact_id, activity_type, title, metadata')
          .in('contact_id', ids)
          .in('activity_type', ['call', 'note', 'sms_sent'])
          .gte('created_at', sinceIso),
        crm.from('notes').select('contact_id, content').in('contact_id', ids).gte('created_at', sinceIso),
        loadConciergeNotes(crm, ids),
        loadCalculatorMessageIds(crm, ids),
      ]);
      const failed = [meetings, activities, markerNotes].find(r => r.error);
      if (failed?.error) throw new CallListReadError(failed.error.message, failed.error.code);

      for (const id of contactIdsWithMeeting(rowsAs<{ contact_id: string | null; status?: string | null }>(meetings.data))) meetingIds.add(id);
      const windowActivities = rowsAs<CallListActivity>(activities.data);
      for (const id of contactIdsIn(windowActivities.filter(isRepCall))) calledIds.add(id);
      for (const id of contactIdsIn(windowActivities.filter(a => a.activity_type === 'sms_sent' && smsSentByRep(a)))) textedIds.add(id);
      for (const id of contactIdsWithNoAnswerNote(windowActivities.filter(a => a.activity_type === 'note'))) noAnswerIds.add(id);
      for (const id of contactIdsWithNoAnswerNote(rowsAs<{ contact_id: string | null; content?: string | null }>(markerNotes.data))) noAnswerIds.add(id);

      // The finished-Concierge rule, then the newest note that mentions "Summary:"
      // per contact (the budget rule below reads it whether or not it is finished)
      for (const id of contactIdsWithFinishedConcierge(conciergeNotes)) conciergeIds.add(id);
      for (const id of calculatorMessageBatch) calculatorMessageIds.add(id);
      for (const [id, rows] of conciergeNotes) {
        for (const row of rows) {
          if (typeof row.content !== 'string' || !row.content.includes(CONCIERGE_SUMMARY_PREFIX)) continue;
          const seen = conciergeSummary.get(id);
          if (!seen || String(row.created_at) > String(seen.created_at)) conciergeSummary.set(id, row);
        }
      }
    });
  }
  await runInParallel(batches, LOOKUP_CONCURRENCY);

  // Mitch (12/7, 9:46pm): a lead who states a low budget is not worth a rep's
  // call, whether it was typed into the Design Concierge or picked on a form.
  const lowBudgetIds = new Set<string>();
  for (const c of candidates) {
    if (!hasCallListBudget(c.budget_range, conciergeSummary.get(c.id)?.content ?? null)) lowBudgetIds.add(c.id);
  }

  return candidates
    .map(c => ({ ...c, design_concierge: conciergeIds.has(c.id), calculator_message: calculatorMessageIds.has(c.id) }))
    .filter(c =>
      !lowBudgetIds.has(c.id) &&
      isOnCallList(
        c,
        {
          hasMeeting: meetingIds.has(c.id),
          calledInWindow: calledIds.has(c.id),
          textedInWindow: textedIds.has(c.id),
          noAnswerInWindow: noAnswerIds.has(c.id),
        },
        sinceMs,
      ),
    )
    .flatMap((c): CallListEntry[] => {
      const tier = getTier(c);
      if (tier === 'early') return [];
      return [{ ...c, design_concierge: c.design_concierge === true, tier, signals: getBuyingSignals(c), boosters: getBoosters(c), ageDays: ageInDays(c.created_at, now) }];
    })
    .sort(compareCallListOrder);
}
