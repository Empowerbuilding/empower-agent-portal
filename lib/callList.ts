// Loads the Call list.
//
// The rule itself lives in ./leadSignals (pure). This file only reads: three cheap
// lookups that find every lead that can be on the list (contacts with at least one
// buying signal; text replies, emails and calls inside the reach window; Design
// Concierge summary notes), then the contact rows the first lookup misses, then —
// only for the leads that pass the pre-filter — meetings, call activities and
// notes, in id batches. It also holds the Design Concierge note lookup that the
// Contacts list uses for the tier badge, and the probe that tells whether a CRM
// has the lead-fact columns.
import { createClient } from '@supabase/supabase-js';
import {
  CALCULATOR_MESSAGE_MIN_LENGTH,
  CALCULATOR_SOURCES,
  CALL_LIST_REACH_ACTIVITY_TYPES,
  CALL_LIST_REACH_DAYS,
  CALL_LIST_WINDOW_DAYS,
  CONCIERGE_SOURCE_PREFIX,
  CONCIERGE_SUMMARY_PREFIX,
  DAY_MS,
  FACT_KINDS,
  callListGroup,
  compareCallListGroups,
  compareCallListOrder,
  contactIdsWithFinishedConcierge,
  contactIdsIn,
  contactIdsWithMeeting,
  contactIdsWithNoAnswerNote,
  getBoosters,
  getBuyingSignals,
  getTier,
  hasCallListBudget,
  isNewAndStrong,
  isOnCallList,
  campaignEmailSubjects,
  emailSentByRep,
  EMAIL_CAMPAIGN_DAYS,
  isRepCall,
  reachOutByContact,
  smsSentByRep,
  type Booster,
  type BuyingSignal,
  type CallListActivity,
  type CallListGroup,
  type CallListLookups,
  type CallListReach,
  type ConciergeNote,
  type SignalFacts,
  type Tier,
} from './leadSignals';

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
  /** The buying-signal tier, as the Contacts list shows it. A lead that reached out can be Early or Promising. */
  tier: Tier;
  /** The facts that earned the tier */
  signals: BuyingSignal[];
  /** The boosters on this lead (one of them lifts a one-signal lead to Promising) */
  boosters: Booster[];
  /** Whole days between creation and the moment the list was loaded */
  ageDays: number | null;
  /** The group the lead is shown under: "Reached out to us" or "New and strong" (see `callListGroup`) */
  group: CallListGroup;
  /** How the lead reached out to us. Every way is false in the "New and strong" group. */
  reach: CallListReach;
}

/**
 * Contacts with at least one of the four column signals, a near-term timeline,
 * or a home value of $500,000 or more. A new lead is on the list only when it is
 * Ready or Strong: a new lead with two column signals is always in here, and one
 * with a single signal is in here when a finished Design Concierge adds the
 * second (it is found by the summary-note lookup). The tier itself is computed
 * in leadSignals.
 */
const CANDIDATE_FILTER =
  'project_stage.in.(concept_budget,ready_for_bid),land_status.in.(owned,under_contract),' +
  'financing_status.in.(cash,approved,pre_approved),lead_source.in.(shopify_order,shopify_store_modification),' +
  'timeline.in.(0_3mo,asap,1-3mo),attom_avm_value.gte.500000';

const CANDIDATE_COLUMNS =
  'id, first_name, last_name, email, phone, lead_score, whale_score, whale_tier, lifecycle_stage, client_type, ' +
  'lead_source, owner_id, created_at, project_stage, land_status, financing_status, budget_range, timeline, attom_avm_value, sms_opt_out, ' +
  'last_contact_type, last_contacted_at, last_sms_rep';

/** PostgREST returns at most 1,000 rows per request unless told otherwise. */
const PAGE_ROWS = 1000;

/** Pages of one query read at the same time, after its first page */
const PAGE_CONCURRENCY = 4;

/** Meeting, activity and note lookups run for this many contacts at a time. */
export const LOOKUP_BATCH = 100;

/** Lookup batches in flight at the same time (five requests each) */
const LOOKUP_CONCURRENCY = 3;

/** The lookups as they are before anything is read: nothing on record. */
const NOTHING_ON_RECORD: CallListLookups = {
  hasMeeting: false,
  calledInWindow: false,
  textedInWindow: false,
  emailedInWindow: false,
  noAnswerInWindow: false,
};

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

/** One page as PostgREST returned it. */
interface Page {
  data: unknown;
  error: { message: string; code?: string } | null;
  /** How many rows the whole query returns. Only the first page asks for it. */
  count: number | null;
}

/**
 * Reads every row of a query, one page of at most PAGE_ROWS rows at a time.
 * `readPage` makes the request for the page that starts at `offset`. The query
 * must come back in the same order every time (created_at, then id), so that
 * paging never repeats or skips a row.
 *
 * The first page also returns the exact row count, which tells how many pages
 * follow whatever row cap the API applies; each one starts after the rows the
 * page before it returned. The other pages do not depend on each other, so they
 * are read a few at a time. Without a count (not expected) pages are read one
 * at a time until one comes back empty.
 * Throws when a page cannot be read.
 */
async function readAllPages(readPage: (offset: number, withCount: boolean) => Promise<Page>): Promise<unknown[]> {
  const first = await readPage(0, true);
  if (first.error) throw new CallListReadError(first.error.message, first.error.code);
  const out = [...rowsAs<unknown>(first.data)];
  const total = first.count;
  if (out.length === 0 || (total != null && out.length >= total)) return out;

  const readAt = async (offset: number): Promise<unknown[]> => {
    const { data, error } = await readPage(offset, false);
    if (error) throw new CallListReadError(error.message, error.code);
    return rowsAs<unknown>(data);
  };
  if (total == null) {
    for (let offset = out.length; ; ) {
      const page = await readAt(offset);
      if (page.length === 0) return out;
      out.push(...page);
      offset += page.length;
    }
  }
  // Each page starts a full first page (as many rows as the API returned) after the one before.
  const offsets: number[] = [];
  for (let offset = out.length; offset < total; offset += out.length) offsets.push(offset);
  const pages: unknown[][] = new Array(offsets.length);
  await runInParallel(
    offsets.map((offset, i) => async () => {
      pages[i] = await readAt(offset);
    }),
    PAGE_CONCURRENCY,
  );
  for (const page of pages) out.push(...page);
  return out;
}

/** Contacts that could be new and strong: every contact with a signal, a near-term timeline or a high home value (see `CANDIDATE_FILTER`). */
async function fetchCandidates(crm: CrmClient): Promise<CallListContact[]> {
  const rows = await readAllPages(async (offset, withCount) => {
    const { data, error, count } = await crm
      .from('contacts')
      .select(CANDIDATE_COLUMNS, withCount ? { count: 'exact' } : undefined)
      .or(CANDIDATE_FILTER)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + PAGE_ROWS - 1);
    return { data, error, count };
  });
  return rowsAs<CallListContact>(rows);
}

/** An `activities` row as the reach-out lookup reads it: only the columns `reachOutByContact` looks at */
type ReachActivityRow = Pick<CallListActivity, 'contact_id' | 'activity_type' | 'title'>;

/**
 * The rows that can show a lead reaching out to us since `sinceIso`: every text
 * reply, every inbound email and every call. A lead who reached out may hold no
 * buying signal, so the candidate query does not find it. Whether a call was the
 * lead's own is read from its title in code (`isInboundCall`), so that rule is
 * written once.
 * Throws when `activities` cannot be read.
 */
async function fetchReachActivities(crm: CrmClient, sinceIso: string): Promise<ReachActivityRow[]> {
  const rows = await readAllPages(async (offset, withCount) => {
    const { data, error, count } = await crm
      .from('activities')
      .select('contact_id, activity_type, title', withCount ? { count: 'exact' } : undefined)
      .in('activity_type', [...CALL_LIST_REACH_ACTIVITY_TYPES])
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + PAGE_ROWS - 1);
    return { data, error, count };
  });
  return rowsAs<ReachActivityRow>(rows);
}

/**
 * Contact ids that have a Design Concierge summary note (its text starts with
 * "Summary:"), however old. A finished Design Concierge always leaves one, so
 * this is where such leads are found at any age; whether the Design Concierge
 * was finished is then decided per contact by the Design Concierge note lookup.
 * Throws when `notes` cannot be read.
 */
async function fetchIdsWithSummaryNote(crm: CrmClient): Promise<Set<string>> {
  const rows = await readAllPages(async (offset, withCount) => {
    const { data, error, count } = await crm
      .from('notes')
      .select('contact_id', withCount ? { count: 'exact' } : undefined)
      .like('content', `${CONCIERGE_SUMMARY_PREFIX}*`)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + PAGE_ROWS - 1);
    return { data, error, count };
  });
  const ids = new Set<string>();
  for (const row of rowsAs<{ contact_id: string | null }>(rows)) {
    if (row.contact_id) ids.add(row.contact_id);
  }
  return ids;
}

/** The contact rows for these ids, with the columns the list reads, in id batches. Throws when `contacts` cannot be read. */
async function fetchContactsByIds(crm: CrmClient, ids: ReadonlyArray<string>): Promise<CallListContact[]> {
  const out: CallListContact[] = [];
  const tasks: Array<() => Promise<void>> = [];
  for (let i = 0; i < ids.length; i += LOOKUP_BATCH) {
    const batch = ids.slice(i, i + LOOKUP_BATCH);
    tasks.push(async () => {
      const { data, error } = await crm.from('contacts').select(CANDIDATE_COLUMNS).in('id', batch);
      if (error) throw new CallListReadError(error.message, error.code);
      out.push(...rowsAs<CallListContact>(data));
    });
  }
  await runInParallel(tasks, LOOKUP_CONCURRENCY);
  return out;
}

/**
 * The Call list in the order it is shown: the leads who reached out to us first,
 * then the new leads that are Ready or Strong. Inside a group the leads with the
 * stronger tier come first, then those who finished a Design Concierge, then the
 * newest. Which leads belong on the list is decided by `callListGroup`
 * (lib/leadSignals); this reads what that rule needs, and only for the leads
 * that can be on it.
 * Throws when any table cannot be read.
 */
export async function loadCallList(crmUrl: string, crmKey: string, now: number = Date.now()): Promise<CallListEntry[]> {
  const crm = connect(crmUrl, crmKey);
  const sinceMs = now - CALL_LIST_WINDOW_DAYS * DAY_MS;
  const sinceIso = new Date(sinceMs).toISOString();
  const reachSinceIso = new Date(now - CALL_LIST_REACH_DAYS * DAY_MS).toISOString();

  // Three cheap reads, run at once. Together they find every lead that can be on
  // the list: the contacts with a buying signal, the text replies, emails and
  // calls inside the reach window, and the Design Concierge summary notes.
  const [candidateRows, reachRows, summaryNoteIds] = await Promise.all([
    fetchCandidates(crm),
    fetchReachActivities(crm, reachSinceIso),
    fetchIdsWithSummaryNote(crm),
  ]);
  const reachedOut = reachOutByContact(reachRows);

  // The contact rows the candidate query did not return (a lead who reached out
  // may hold no buying signal), read in id batches.
  const candidateIds = new Set(candidateRows.map(c => c.id));
  const missingIds = Array.from(new Set([...reachedOut.keys(), ...summaryNoteIds])).filter(id => !candidateIds.has(id));
  const missingRows = await fetchContactsByIds(crm, missingIds);

  // One row per contact, so a lead is never listed twice.
  const contacts = new Map<string, CallListContact>();
  for (const c of [...candidateRows, ...missingRows]) contacts.set(c.id, c);

  // The per-batch lookups below are the expensive part of the page, so they run
  // only for leads that can be on the list. `isOnCallList` with nothing on record
  // yet leaves out everyone the contact row alone rules out: not a consumer lead
  // (builders, O&G, oil and gas, pool builders and subcontractors — measure.py
  // leaves out the first two), dead, a customer, a low home value, or a rep's
  // text inside the window. A lead that stays is kept when it reached out, has a
  // Design Concierge summary note (it may have finished one), or is new with two
  // or more buying signals.
  const considered = Array.from(contacts.values()).filter(c =>
    isOnCallList(c, NOTHING_ON_RECORD, sinceMs) &&
    (reachedOut.has(c.id) || summaryNoteIds.has(c.id) || isNewAndStrong(c, now)),
  );

  // Mass campaigns go out under a rep's name too ("Closing your project file" reached 155
  // leads in 14 days), so an email counts as the rep's own only when few leads got the
  // same subject (see `campaignEmailSubjects`).
  let campaignSubjects = new Set<string>();
  {
    const campaignSinceIso = new Date(now - EMAIL_CAMPAIGN_DAYS * DAY_MS).toISOString();
    const campaignRows: Array<{ contact_id: string | null; title?: string | null }> = [];
    for (let from = 0; ; from += PAGE_ROWS) {
      const { data, error } = await crm
        .from('activities')
        .select('contact_id, title')
        .eq('activity_type', 'email_sent')
        .gte('created_at', campaignSinceIso)
        .order('id')
        .range(from, from + PAGE_ROWS - 1);
      if (error) throw new CallListReadError(error.message, error.code);
      const page = rowsAs<{ contact_id: string | null; title?: string | null }>(data);
      campaignRows.push(...page);
      if (page.length < PAGE_ROWS) break;
    }
    campaignSubjects = campaignEmailSubjects(campaignRows);
  }

  const meetingIds = new Set<string>();
  const calledIds = new Set<string>();
  const textedIds = new Set<string>();
  const emailedIds = new Set<string>();
  const noAnswerIds = new Set<string>();
  const conciergeIds = new Set<string>();
  const calculatorMessageIds = new Set<string>();
  const conciergeSummary = new Map<string, ConciergeNote>();

  // The lookups run a few batches at a time (six requests per batch). One failed
  // batch stops the remaining ones and its error is thrown here.
  const batches: Array<() => Promise<void>> = [];
  for (let i = 0; i < considered.length; i += LOOKUP_BATCH) {
    const ids = considered.slice(i, i + LOOKUP_BATCH).map(c => c.id);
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
          .in('activity_type', ['call', 'note', 'sms_sent', 'email_sent'])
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
      for (const id of contactIdsIn(windowActivities.filter(a => emailSentByRep(a, campaignSubjects)))) emailedIds.add(id);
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
  for (const c of considered) {
    if (!hasCallListBudget(c.budget_range, conciergeSummary.get(c.id)?.content ?? null)) lowBudgetIds.add(c.id);
  }

  return considered
    .filter(c => !lowBudgetIds.has(c.id))
    .flatMap((c): CallListEntry[] => {
      const finished = conciergeIds.has(c.id);
      const facts = { ...c, design_concierge: finished, calculator_message: calculatorMessageIds.has(c.id) };
      const reach: CallListReach = { ...(reachedOut.get(c.id) ?? { replied: false, emailed: false, called: false }), concierge: finished };
      const lookups: CallListLookups = {
        hasMeeting: meetingIds.has(c.id),
        calledInWindow: calledIds.has(c.id),
        textedInWindow: textedIds.has(c.id),
        emailedInWindow: emailedIds.has(c.id),
        noAnswerInWindow: noAnswerIds.has(c.id),
      };
      const group = callListGroup(facts, lookups, reach, now);
      if (!group) return [];
      return [{ ...facts, group, reach, tier: getTier(facts), signals: getBuyingSignals(facts), boosters: getBoosters(facts), ageDays: ageInDays(c.created_at, now) }];
    })
    .sort((a, b) => compareCallListGroups(a, b) || compareCallListOrder(a, b));
}
