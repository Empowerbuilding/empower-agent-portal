// Buying-signal tier, call-list rule and friendly labels for CRM contact facts.
//
// Pure functions only — no Supabase client, no React — so the Contacts list, the
// contact page and plain Node scripts all share one definition.

/** Columns on `contacts` that hold a lead's self-described facts. */
export type LeadFactKind =
  | 'project_stage'
  | 'land_status'
  | 'financing_status'
  | 'budget_range'
  | 'timeline'
  | 'lead_source';

/**
 * One friendly label per stored value. Each group covers both vocabularies in the
 * data: the words the website forms write and the words Sales Brain writes.
 * Values that are not listed here are shown as stored.
 */
export const LEAD_LABELS: Record<LeadFactKind, Record<string, string>> = {
  project_stage: {
    gathering_ideas: 'Gathering ideas',
    concept_budget: 'Needs concept and budget',
    ready_for_bid: 'Ready to bid',
    just_researching: 'Just researching',
    design_interest: 'Design interest',
    initial_inquiry: 'Initial inquiry',
  },
  land_status: {
    owned: 'Owns land',
    under_contract: 'Land under contract',
    looking: 'Looking for land',
    shopping: 'Looking for land',
    none: 'No land',
  },
  financing_status: {
    cash: 'Cash',
    approved: 'Loan approved',
    pre_approved: 'Loan approved',
    needs_help: 'Needs a lender',
    needs_lender: 'Needs a lender',
  },
  // Each stored value keeps its own label, so a lead's exact answer is never
  // widened or narrowed to a nearby band from the other vocabulary.
  budget_range: {
    under_150k: 'Under $150k',
    '<300k': 'Under $300k',
    '<500k': 'Under $500k',
    '150_300k': '$150k to $300k',
    '300k-500k': '$300k to $500k',
    '300_600k': '$300k to $600k',
    '300k_plus': '$300k+',
    '500k-700k': '$500k to $700k',
    '600k_1m': '$600k to $1M',
    '700k-1m': '$700k to $1M',
    '1m+': '$1M+',
    '1m_3m': '$1M to $3M',
    '3m_plus': '$3M+',
    unsure: 'Unsure',
  },
  timeline: {
    '0_3mo': '0 to 3 months',
    asap: 'As soon as possible',
    '1-3mo': '1 to 3 months',
    '3_12mo': '3 to 12 months',
    '3-6mo': '3 to 6 months',
    '6-12mo': '6 to 12 months',
    '12mo+': '12+ months',
    exploring: 'Just exploring',
  },
  lead_source: {
    cost_calc: 'Website calculator',
    shopify_cost_calc: 'Store calculator',
    facebook_lead_ad: 'Facebook ad',
    calendar_booking: 'Calendar booking',
    floor_plan_archive: 'Plan browsing',
    site_studio: 'Site Studio',
    barnhaus_contact: 'Website contact form',
    barnhaus_store_contact: 'Store contact form',
    style_swap: 'Style Swap',
    shopify_order: 'Store order',
    shopify_store_modification: 'Store modification request',
    guide_download: 'Guide download',
    direct_phone_call: 'Phone call',
    hallie_store_call: 'Hallie call (store line)',
    hallie_uncaptured_call: 'Hallie call (uncaptured)',
    email_inbound: 'Email',
    referral: 'Referral',
    direct_outreach: 'Outreach list',
    other: 'Other',
  },
};

/** Friendly label for a stored value. Unknown values fall back to the raw value. */
export function labelFor(kind: LeadFactKind, value: string | null | undefined): string {
  if (value == null) return '';
  const map = LEAD_LABELS[kind];
  return Object.prototype.hasOwnProperty.call(map, value) ? map[value] : value;
}

/**
 * Lead source text for the CRM chips and pickers that already showed lead sources
 * before the label map existed: the friendly label, or for a source without one the
 * same plain text they showed then (underscores as spaces).
 */
export function leadSourceText(source: string): string {
  return LEAD_LABELS.lead_source[source] ?? source.replace(/_/g, ' ');
}

// ── Buying-signal tier ────────────────────────────────────────────────────────

/** The contact columns the tier and the facts card read. */
export interface SignalFacts {
  project_stage?: string | null;
  land_status?: string | null;
  financing_status?: string | null;
  lead_source?: string | null;
  budget_range?: string | null;
  timeline?: string | null;
  /** The contact has a finished Design Concierge (see `finishedDesignConcierge`) */
  design_concierge?: boolean | null;
  /** Estimated value of the lead's current home, when a property record is on file */
  attom_avm_value?: number | null;
  /** The lead left a message in the cost calculator (see `CALCULATOR_MESSAGE_MIN_LENGTH`) */
  calculator_message?: boolean | null;
}

export type SignalKey = 'stage' | 'land' | 'financing' | 'purchase' | 'concierge';

export interface BuyingSignal {
  key: SignalKey;
  /** Chip text for the fact that earned the signal */
  label: string;
}

export type Tier = 'ready' | 'strong' | 'promising' | 'early';

export const TIER_LABELS: Record<Tier, string> = {
  ready: 'Ready',
  strong: 'Strong',
  promising: 'Promising',
  early: 'Early',
};

/** How many buying signals a contact can have (stage, land, financing, purchase, Design Concierge). */
export const BUYING_SIGNAL_TOTAL = 5;

/** Higher rank sorts first. */
export const TIER_RANK: Record<Tier, number> = {
  ready: 4,
  strong: 3,
  promising: 2,
  early: 1,
};

/** Shown instead of "Early" when the lead has answered none of the questions. */
export const NOT_RATED_LABEL = 'Not rated yet';

const SIGNAL_MIN_FOR: Record<Tier, number> = { ready: 3, strong: 2, promising: 1, early: 0 };

const isFilled = (value: string | null | undefined): value is string =>
  typeof value === 'string' && value.trim() !== '';

const STAGE_SIGNALS = ['concept_budget', 'ready_for_bid'];
const LAND_SIGNALS = ['owned', 'under_contract'];
const FINANCING_SIGNALS = ['cash', 'approved', 'pre_approved'];
/** Lead sources that count as a store purchase or modification signal */
const STORE_ACTION_SOURCES: ReadonlySet<string> = new Set(['shopify_order', 'shopify_store_modification']);

/** The buying signals this contact has, each with the chip text that shows it. */
export function getBuyingSignals(c: SignalFacts): BuyingSignal[] {
  const signals: BuyingSignal[] = [];
  if (c.project_stage != null && STAGE_SIGNALS.includes(c.project_stage)) {
    signals.push({ key: 'stage', label: labelFor('project_stage', c.project_stage) });
  }
  if (c.land_status != null && LAND_SIGNALS.includes(c.land_status)) {
    signals.push({ key: 'land', label: labelFor('land_status', c.land_status) });
  }
  if (c.financing_status != null && FINANCING_SIGNALS.includes(c.financing_status)) {
    signals.push({ key: 'financing', label: labelFor('financing_status', c.financing_status) });
  }
  if (c.lead_source != null && STORE_ACTION_SOURCES.has(c.lead_source)) {
    signals.push({ key: 'purchase', label: labelFor('lead_source', c.lead_source) });
  }
  if (c.design_concierge === true) {
    signals.push({ key: 'concierge', label: DESIGN_CONCIERGE_LABEL });
  }
  return signals;
}

/**
 * 3 or more buying signals = Ready; exactly 2 = Strong. Promising is exactly
 * 1 buying signal with a booster, or no buying signal with 2 boosters
 * (Mitch, 12/7). Everything else is Early.
 */
export function getTier(c: SignalFacts): Tier {
  const count = getBuyingSignals(c).length;
  if (count >= SIGNAL_MIN_FOR.ready) return 'ready';
  if (count >= SIGNAL_MIN_FOR.strong) return 'strong';
  const boosters = getBoosters(c).length;
  if ((count === 1 && boosters >= 1) || boosters >= 2) return 'promising';
  return 'early';
}

// ── Boosters ─────────────────────────────────────────────────────────────────

export type BoosterKey = 'timing' | 'home_value' | 'calculator_message';

export interface Booster {
  key: BoosterKey;
  /** Chip text for the fact that earned the booster */
  label: string;
}

/** A home value at or above this amount is a booster. */
export const BOOSTER_HOME_VALUE = 500000;

/** True when the lead's home value is on record and at or above BOOSTER_HOME_VALUE. */
export function hasHighHomeValue(c: Pick<SignalFacts, 'attom_avm_value'>): boolean {
  const homeValue = Number(c.attom_avm_value);
  return c.attom_avm_value != null && Number.isFinite(homeValue) && homeValue >= BOOSTER_HOME_VALUE;
}

/** "How soon" answers that mean the lead wants to build within about three months. */
const NEAR_TERM_TIMELINES = ['0_3mo', 'asap', '1-3mo'];

/** Shortest message in the cost calculator that counts as leaving a message. */
export const CALCULATOR_MESSAGE_MIN_LENGTH = 15;

/** Form sources whose message box is the cost calculator's. */
export const CALCULATOR_SOURCES = ['cost_calc', 'shopify_cost_calc'];

/**
 * The boosters this contact has. A booster alone does not make a lead Strong:
 * one booster lifts a lead with a single buying signal to Promising (see `getTier`).
 */
export function getBoosters(c: SignalFacts): Booster[] {
  const boosters: Booster[] = [];
  if (c.timeline != null && NEAR_TERM_TIMELINES.includes(c.timeline)) {
    boosters.push({ key: 'timing', label: 'Builds in 0-3 months' });
  }
  if (hasHighHomeValue(c)) {
    boosters.push({ key: 'home_value', label: 'Home value $500k+' });
  }
  if (c.calculator_message === true && hasHighHomeValue(c)) {
    boosters.push({ key: 'calculator_message', label: 'Calculator message' });
  }
  return boosters;
}

/** True when at least one of the five qualification questions has an answer. */
export function hasAnsweredQuestions(c: SignalFacts): boolean {
  return [c.project_stage, c.land_status, c.financing_status, c.budget_range, c.timeline].some(isFilled);
}

/** The five qualification questions whose answers show on the contact page */
export const FACT_KINDS: LeadFactKind[] = [
  'project_stage',
  'land_status',
  'financing_status',
  'budget_range',
  'timeline',
];

/**
 * True when a contact row carries the five fact columns (empty or not). CRMs
 * provisioned without them (some organisations in this portal) return no such
 * keys, and their pages show no tier or fact chips.
 */
export function hasFactColumns(contact: object): boolean {
  return FACT_KINDS.some(kind => kind in contact);
}

export interface TierInfo {
  tier: Tier;
  /** "Ready", "Strong", "Promising", "Early" or "Not rated yet" */
  label: string;
  signals: BuyingSignal[];
  /** The boosters this contact has (one of them lifts a one-signal lead to Promising) */
  boosters: Booster[];
}

export function getTierInfo(c: SignalFacts): TierInfo {
  const signals = getBuyingSignals(c);
  const boosters = getBoosters(c);
  const tier = getTier(c);
  const label = tier === 'early' && !hasAnsweredQuestions(c) ? NOT_RATED_LABEL : TIER_LABELS[tier];
  return { tier, label, signals, boosters };
}

/**
 * True when a finished Design Concierge would move this contact to another
 * tier. Only these contacts need their Design Concierge notes read to show the
 * right tier badge on a list.
 */
export function tierChangesWithConcierge(c: SignalFacts): boolean {
  return getTier(c) !== getTier({ ...c, design_concierge: true });
}

/**
 * True when a calculator message would move this contact to another tier, so
 * its activities need the calculator-message lookup before its badge can be
 * right. The booster needs a home value of BOOSTER_HOME_VALUE or more, so no
 * other contact needs the lookup.
 */
export function tierChangesWithCalculatorMessage(c: SignalFacts): boolean {
  return hasHighHomeValue(c) && getTier({ ...c, calculator_message: false }) !== getTier({ ...c, calculator_message: true });
}

/** Ready first, then Strong; leads who finished a Design Concierge first inside a tier, then newest first. */
export function compareCallListOrder(
  a: { tier: Tier; created_at: string; design_concierge?: boolean | null },
  b: { tier: Tier; created_at: string; design_concierge?: boolean | null },
): number {
  return (
    TIER_RANK[b.tier] - TIER_RANK[a.tier] ||
    Number(b.design_concierge === true) - Number(a.design_concierge === true) ||
    b.created_at.localeCompare(a.created_at)
  );
}

// ── Design Concierge (fifth buying signal) ────────────────────────────────────

/** Chip text for the Design Concierge signal */
export const DESIGN_CONCIERGE_LABEL = 'Design Concierge';

/** A finished Design Concierge leaves a summary note that starts with this text */
export const CONCIERGE_SUMMARY_PREFIX = 'Summary:';

/** …and a note that starts with this text */
export const CONCIERGE_SOURCE_PREFIX = 'Source: Design Concierge';

/** A `notes` row, as the Design Concierge lookups read it */
export interface ConciergeNote {
  contact_id?: string | null;
  content?: string | null;
  created_at?: string | null;
}

/** What a finished Design Concierge adds to a contact's facts */
export interface DesignConciergeFact {
  /** Full text of the summary note (it starts with "Summary:") */
  summary: string;
  created_at: string | null;
}

const noteText = (note: ConciergeNote): string | null =>
  typeof note?.content === 'string' ? note.content : null;

/**
 * A contact has finished a Design Concierge when it has one note whose content
 * starts with "Summary:" and another that starts with "Source: Design Concierge".
 * (A single note that starts with "Summary:" and also carries the source line
 * counts for both.) Returns the newest summary note, or null.
 */
export function finishedDesignConcierge(notes: ReadonlyArray<ConciergeNote>): DesignConciergeFact | null {
  const trimmed = (note: ConciergeNote) => noteText(note)?.trimStart() ?? null;
  const isSummary = (note: ConciergeNote) => trimmed(note)?.startsWith(CONCIERGE_SUMMARY_PREFIX) ?? false;
  const isSource = (note: ConciergeNote) => {
    const text = trimmed(note);
    if (!text) return false;
    return (
      text.startsWith(CONCIERGE_SOURCE_PREFIX) ||
      (isSummary(note) &&
        text.split('\n').some(line => line.trimStart().startsWith(CONCIERGE_SOURCE_PREFIX)))
    );
  };
  if (!notes.some(isSource)) return null;
  let newest: ConciergeNote | null = null;
  for (const note of notes) {
    if (!isSummary(note)) continue;
    if (!newest || String(note.created_at ?? '').localeCompare(String(newest.created_at ?? '')) > 0) {
      newest = note;
    }
  }
  return newest ? { summary: noteText(newest) ?? '', created_at: newest.created_at ?? null } : null;
}

/** Design Concierge notes for several contacts, grouped by contact id (see `loadConciergeNotes` in lib/callList) */
export type ConciergeNotes = ReadonlyMap<string, ReadonlyArray<ConciergeNote>>;

/** Grouped Design Concierge notes → ids that finished a Design Concierge */
export function contactIdsWithFinishedConcierge(notes: ConciergeNotes): Set<string> {
  const ids = new Set<string>();
  for (const [id, rows] of notes) {
    if (finishedDesignConcierge(rows)) ids.add(id);
  }
  return ids;
}

// ── Call list ─────────────────────────────────────────────────────────────────

export const DAY_MS = 86_400_000;

/** A lead counts as worked for this many days after a rep call, rep text or no-answer note. */
export const CALL_LIST_WINDOW_DAYS = 5;

/**
 * Exact text of the note written when a rep calls and nobody answers. A contact
 * with such a note inside the window is left off the list, and comes back once
 * the note is older than the window.
 */
export const NO_ANSWER_NOTE = 'Call list: called, no answer';

/**
 * The row written for a no-answer call. It is the same kind of row the contact
 * page's own "Add Note" writes (an `activities` row of type `note`), so it shows
 * in the contact's Notes list and the call-list rule reads it back.
 */
export function noAnswerNoteRow(contactId: string, createdAt: string = new Date().toISOString()) {
  return {
    contact_id: contactId,
    activity_type: 'note',
    title: NO_ANSWER_NOTE,
    created_at: createdAt,
  };
}

/** Client types that are not consumer leads: builders, O&G, oil and gas, pool builders and subcontractors (the last two are scraped trade lists). */
const NON_CONSUMER_CLIENT_TYPES = ['builder', 'o&g', 'oil_and_gas', 'pool_builder', 'subcontractor'];

/** False for builders, O&G, oil and gas, pool builder and subcontractor contacts: the call list is for consumer leads. */
export function isConsumerLead(c: { client_type?: string | null }): boolean {
  return !NON_CONSUMER_CLIENT_TYPES.includes((c.client_type ?? '').trim());
}

/**
 * A contact whose Attom home value (`attom_avm_value`) is on record and below this
 * amount is left off the call list. Contacts with no value on record stay on it.
 * This is a call-list rule only; it does not change the buying-signal tier.
 */
export const CALL_LIST_MIN_HOME_VALUE = 250000;

/** False only when a home value is on record and it is below CALL_LIST_MIN_HOME_VALUE. */
export function passesHomeValueRule(c: { attom_avm_value?: number | null }): boolean {
  if (c.attom_avm_value == null) return true;
  const amount = Number(c.attom_avm_value);
  return !Number.isFinite(amount) || amount >= CALL_LIST_MIN_HOME_VALUE;
}

/**
 * Lowest budget a lead can state and still be worth a rep's call (Mitch, 12/7:
 * a lead who typed a $200,000 budget into the Design Concierge was on the list).
 * A budget counts as stated when it appears in the Design Concierge summary, or
 * when the contact's budget band lies entirely below this amount.
 */
export const CALL_LIST_MIN_BUDGET = 300000;

/**
 * Budget bands on the contact that lie entirely below CALL_LIST_MIN_BUDGET.
 * `150_300k` is not listed: the cost calculator may come with that band pre-selected,
 * so it does not always show what the lead chose. Mitch has been asked about it.
 */
export const LOW_BUDGET_BANDS: ReadonlySet<string> = new Set(['under_150k']);

/**
 * Dollars stated in text, or null when none is stated. A "Budget:" line is read
 * first, so a summary's own figure wins over figures in its prose.
 */
export function statedBudget(text: string): number | null {
  const line = text.match(/Budget:\s*([^\/\n]+)/i);
  const scope = line ? line[1] : text;
  const withUnit = scope.match(/\$?\s*([0-9][0-9,.]*)\s*(k|m)\b/i);
  const dollars = withUnit ? null : scope.match(/\$\s*([0-9][0-9,.]*)/);
  const match = withUnit ?? dollars;
  if (!match) return null;
  const n = Number(match[1].replace(/,/g, ''));
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = (withUnit?.[2] ?? '').toLowerCase();
  return n * (unit === 'k' ? 1000 : unit === 'm' ? 1000000 : 1);
}

/** False when the lead's stated budget is below CALL_LIST_MIN_BUDGET. */
export function hasCallListBudget(
  budgetRange: string | null | undefined,
  summaryText: string | null | undefined,
): boolean {
  if (budgetRange && LOW_BUDGET_BANDS.has(budgetRange)) return false;
  const stated = summaryText ? statedBudget(summaryText) : null;
  return stated == null || stated >= CALL_LIST_MIN_BUDGET;
}

export interface ContactReachFacts {
  last_contact_type?: string | null;
  last_contacted_at?: string | null;
  last_sms_rep?: string | null;
}

function toTime(value: string | null | undefined): number | null {
  if (!isFilled(value)) return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}

/**
 * A rep texted this contact on or after `sinceMs`. Only a text that carries a
 * rep's name counts: no name (null or empty) and the auto-responder (`auto`) do not.
 */
export function repTextedSince(c: ContactReachFacts, sinceMs: number): boolean {
  const rep = (c.last_sms_rep ?? '').trim();
  if (c.last_contact_type !== 'sms_sent' || rep === '' || rep.toLowerCase() === 'auto') return false;
  const time = toTime(c.last_contacted_at);
  return time != null && time >= sinceMs;
}

/** An `activities` row, as the call-list rule reads it */
export interface CallListActivity {
  contact_id: string | null;
  activity_type?: string | null;
  title?: string | null;
  /** jsonb. On `sms_sent` rows it is null, an object, or the same object stored as a JSON string */
  metadata?: unknown;
}

/** A jsonb value to a plain object: parses a stored JSON string; null for anything else */
function objectOf(value: unknown): Record<string, unknown> | null {
  let parsed = value;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return null;
    }
  }
  return parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
}

const AUTO_SENDER = 'auto';

/**
 * A rep sent this `sms_sent` activity. Only a text whose sender is on record
 * counts: `metadata.sent_by` must be present and not `auto`, and the row must
 * not be flagged `auto`. The first texts sent after a form or a calculator run
 * carry no sender, so they do not count.
 */
export function smsSentByRep(activity: Pick<CallListActivity, 'metadata'>): boolean {
  const metadata = objectOf(activity.metadata);
  if (!metadata || metadata.auto === true || metadata.auto === 'true') return false;
  const sender = typeof metadata.sent_by === 'string' ? metadata.sent_by.trim() : '';
  return sender !== '' && sender.toLowerCase() !== AUTO_SENDER;
}

/** Outgoing emails are compared over this many days to tell a rep's own email from a mass campaign. */
export const EMAIL_CAMPAIGN_DAYS = 14;

/** A subject that went to this many different leads in that time is a mass campaign. */
export const EMAIL_CAMPAIGN_MIN_LEADS = 5;

/**
 * Subjects of the outgoing emails in `rows` that went to EMAIL_CAMPAIGN_MIN_LEADS or
 * more different leads. Campaigns go out under a rep's name ("Closing your project
 * file" reached 155 leads in 14 days), so the rep's name alone cannot tell them apart.
 */
export function campaignEmailSubjects(
  rows: ReadonlyArray<{ contact_id?: string | null; title?: string | null }>,
): Set<string> {
  const leadsBySubject = new Map<string, Set<string>>();
  for (const row of rows) {
    const subject = (row.title ?? '').trim();
    if (!subject || !row.contact_id) continue;
    let leads = leadsBySubject.get(subject);
    if (!leads) leadsBySubject.set(subject, (leads = new Set<string>()));
    leads.add(row.contact_id);
  }
  return new Set(
    [...leadsBySubject].filter(([, leads]) => leads.size >= EMAIL_CAMPAIGN_MIN_LEADS).map(([subject]) => subject),
  );
}

/**
 * True for an `email_sent` activity a rep sent to this lead personally: it carries a
 * rep's name, is not flagged automatic, and its subject is not one of the mass
 * campaigns in `campaignSubjects` (see `campaignEmailSubjects`). Mitch (12/7, 11:40pm):
 * a lead Shannon had emailed was still on the Call list.
 */
export function emailSentByRep(
  activity: Pick<CallListActivity, 'activity_type' | 'title' | 'metadata'>,
  campaignSubjects: ReadonlySet<string>,
): boolean {
  if (activity.activity_type !== 'email_sent') return false;
  if (!smsSentByRep(activity)) return false;
  return !campaignSubjects.has((activity.title ?? '').trim());
}

/**
 * Titles of `call` activities that are a rep call: a rep made the call (a
 * conversation, a dial that got no answer, a voicemail the rep left, a call at
 * the time of a meeting the lead missed) or took it (an inbound call that was
 * answered). Every other title is left out.
 */
const REP_CALL_TITLE =
  /^(call with\b|call [-–—]|outbound call\b|inbound call\b|call to\b|called\b|call recording\b|call attempt\b|call initiated\b|left voicemail\b|spoke with\b|brief call\b|intro call\b|introductory phone call\b|detailed (?:project|design) discussion\b|scheduling attempt\b|appointment confirmation\b)/i;

/**
 * True for a `call` activity a rep made or took. Left out: the lead's own
 * inbound calls that nobody answered ("Missed call from …"), voicemails the
 * lead left ("Voicemail from …", "Inbound Voicemail — …"), calls the voice AI
 * took ("Hallie call — …"), and titles that name no rep call at all.
 */
export function isRepCall(activity: Pick<CallListActivity, 'activity_type' | 'title'>): boolean {
  if (activity.activity_type !== 'call') return false;
  return typeof activity.title === 'string' && REP_CALL_TITLE.test(activity.title.trim());
}

/**
 * Start of the title on the lead's own calls: "Missed call from …" (nobody
 * answered), "Voicemail from …" (the lead left a voicemail) and "Hallie call — …"
 * (the voice AI took it). An answered inbound call carries the word "Inbound".
 * Not counted: "Missed Call — …", which is a rep's call that the lead missed, and
 * titles that name no inbound call.
 */
const INBOUND_CALL_TITLE_START = /^(?:missed call from\b|voicemail from\b|hallie call\b)/i;
const INBOUND_WORD = /\binbound\b/i;

/**
 * True for a `call` activity that shows the lead calling us in: a call nobody
 * answered, a voicemail the lead left, a call that was answered, or a call the
 * voice AI took. Whether a rep took the call is a separate question (`isRepCall`).
 */
export function isInboundCall(activity: Pick<CallListActivity, 'activity_type' | 'title'>): boolean {
  if (activity.activity_type !== 'call') return false;
  const title = typeof activity.title === 'string' ? activity.title.trim() : '';
  return INBOUND_CALL_TITLE_START.test(title) || INBOUND_WORD.test(title);
}

export function isNoAnswerNote(content: string | null | undefined): boolean {
  return typeof content === 'string' && content.startsWith(NO_ANSWER_NOTE);
}

/** `scheduled_meetings` rows → ids that have a meeting whose status is other than `cancelled` */
export function contactIdsWithMeeting(
  rows: ReadonlyArray<{ contact_id: string | null; status?: string | null }>,
): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.contact_id && row.status !== 'cancelled') ids.add(row.contact_id);
  }
  return ids;
}

/**
 * Note rows → ids whose note is the no-answer marker. Reads an `activities` note
 * (`title`) and a `notes` row (`content`) alike.
 */
export function contactIdsWithNoAnswerNote(
  rows: ReadonlyArray<{ contact_id: string | null; content?: string | null; title?: string | null }>,
): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.contact_id && (isNoAnswerNote(row.title) || isNoAnswerNote(row.content))) ids.add(row.contact_id);
  }
  return ids;
}

export function contactIdsIn(rows: ReadonlyArray<{ contact_id: string | null }>): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.contact_id) ids.add(row.contact_id);
  }
  return ids;
}

export interface CallListLookups {
  /** a `scheduled_meetings` row with a status other than `cancelled` */
  hasMeeting: boolean;
  /** a `call` activity a rep made or took inside the window */
  calledInWindow: boolean;
  /** an `sms_sent` activity inside the window that a rep sent */
  textedInWindow: boolean;
  /** an `email_sent` activity inside the window that a rep sent to this lead personally (not a mass campaign) */
  emailedInWindow: boolean;
  /** the no-answer marker inside the window: an `activities` note, or a `notes` row */
  noAnswerInWindow: boolean;
}

/** What the call-list rule needs to know about a contact beyond its facts. */
export type CallListContactFacts = SignalFacts & ContactReachFacts & {
  lifecycle_stage?: string | null;
  client_type?: string | null;
  attom_avm_value?: number | null;
  /** The lead replied STOP to a text */
  sms_opt_out?: boolean | null;
};

/**
 * The call-list exclusions: a consumer lead (not a builder, O&G, oil and gas, pool
 * builder or subcontractor contact) whose home value, when on record, is not below
 * CALL_LIST_MIN_HOME_VALUE; that is not dead, is not a customer (unless it is a
 * study-set buyer who has not booked the design session that comes with the
 * purchase), has no meeting on record, and was not worked in the last
 * CALL_LIST_WINDOW_DAYS (rep call, rep text, no-answer note).
 *
 * The buying-signal tier is not checked here. A lead that passes is on the list
 * only when `callListGroup` says so.
 */
export function isOnCallList(c: CallListContactFacts, lookups: CallListLookups, sinceMs: number): boolean {
  if (!isConsumerLead(c)) return false;
  if (!passesHomeValueRule(c)) return false;
  if (c.lifecycle_stage === 'dead') return false;
  // Mitch (12/7, 10:43pm): a customer is not a lead to call. One exception: a study-set buyer or modification buyer
  // marked "customer" who has not booked the design session that comes with the purchase. The meeting rule
  // below already leaves out everyone who has had it.
  if (c.lifecycle_stage === 'customer' && !STORE_ACTION_SOURCES.has(c.lead_source ?? '')) return false;
  // The scraped outreach list is not a source of leads: its "emails" are automatic replies.
  if (c.lead_source === 'direct_outreach') return false;
  // Someone who replied STOP has asked not to be contacted.
  if (c.sms_opt_out === true) return false;
  if (lookups.hasMeeting) return false;
  if (lookups.calledInWindow || lookups.textedInWindow || lookups.emailedInWindow || lookups.noAnswerInWindow || repTextedSince(c, sinceMs)) return false;
  return true;
}

/**
 * A lead's text reply, email or inbound call counts as reaching out for this many days.
 * 180 days put 475 leads on the list; Mitch approved the rule at about 190 leads in
 * total, which a 60-day window gives (checked 12/7, 11:25pm).
 */
export const CALL_LIST_REACH_DAYS = 60;

/** A lead created this recently can be on the list for its buying signals alone. */
export const CALL_LIST_NEW_DAYS = 30;

/**
 * The `activities` rows that can show a lead reaching out: its text replies, its
 * emails and its calls. Whether a call was inbound is read from its title
 * (`isInboundCall`).
 */
export const CALL_LIST_REACH_ACTIVITY_TYPES = ['sms_received', 'email_received', 'call'] as const;

/** How a lead has reached out to us. Each way puts the lead on the call list. */
export interface CallListReach {
  /** Replied to a text: an `sms_received` activity in the last CALL_LIST_REACH_DAYS days */
  replied: boolean;
  /** Emailed us: an `email_received` activity in the last CALL_LIST_REACH_DAYS days */
  emailed: boolean;
  /** Called us in: an inbound call activity in the last CALL_LIST_REACH_DAYS days (see `isInboundCall`) */
  called: boolean;
  /** Finished a Design Concierge, at any age */
  concierge: boolean;
}

/** The three ways of reaching out that are read from `activities` rows */
export type CallListReachActivityFacts = Pick<CallListReach, 'replied' | 'emailed' | 'called'>;

/** Chip text for each way a lead reached out */
export const CALL_LIST_REACH_LABELS: Record<keyof CallListReach, string> = {
  replied: 'Replied to a text',
  emailed: 'Emailed us',
  called: 'Called us',
  concierge: DESIGN_CONCIERGE_LABEL,
};

/** The ways this lead reached out, each with its chip text, in the order the chips show them. */
export function getReachReasons(reach: CallListReach): Array<{ key: keyof CallListReach; label: string }> {
  const keys: Array<keyof CallListReach> = ['replied', 'emailed', 'called', 'concierge'];
  return keys.filter(key => reach[key] === true).map(key => ({ key, label: CALL_LIST_REACH_LABELS[key] }));
}

/**
 * `activities` rows → how each contact reached out: an `sms_received` row,
 * an `email_received` row, a `call` row whose title shows an inbound call.
 * The rows are expected to come from inside the reach window; only their
 * contact, type and title are read.
 */
export function reachOutByContact(
  rows: ReadonlyArray<Pick<CallListActivity, 'contact_id' | 'activity_type' | 'title'>>,
): Map<string, CallListReachActivityFacts> {
  const out = new Map<string, CallListReachActivityFacts>();
  for (const row of rows) {
    if (!row.contact_id) continue;
    let facts = out.get(row.contact_id);
    if (!facts) {
      facts = { replied: false, emailed: false, called: false };
      out.set(row.contact_id, facts);
    }
    if (row.activity_type === 'sms_received') facts.replied = true;
    else if (row.activity_type === 'email_received') facts.emailed = true;
    else if (isInboundCall(row)) facts.called = true;
  }
  return out;
}

/** True when the lead has reached out to us in any of the four ways. */
export function hasReachedOut(reach: CallListReach): boolean {
  return getReachReasons(reach).length > 0;
}

/** The two groups the Call list is shown in. */
export type CallListGroup = 'reached_out' | 'new_strong';

/** Heading of each group */
export const CALL_LIST_GROUP_LABELS: Record<CallListGroup, string> = {
  reached_out: 'Reached out to us',
  new_strong: 'New and strong',
};

/**
 * True for a lead created in the last CALL_LIST_NEW_DAYS days whose tier is
 * Ready or Strong (two or more buying signals).
 */
export function isNewAndStrong(c: SignalFacts & { created_at: string }, nowMs: number): boolean {
  const created = new Date(c.created_at).getTime();
  if (Number.isNaN(created) || created < nowMs - CALL_LIST_NEW_DAYS * DAY_MS) return false;
  const tier = getTier(c);
  return tier === 'ready' || tier === 'strong';
}

/**
 * The call-list rule (Mitch, 12/7, 10:59pm). A lead is on the list when it
 * passes every exclusion (`isOnCallList`) and has reached out to us — replied to
 * a text, emailed, called in, or finished a Design Concierge — or when it is new
 * and strong. Everything else is left off: older leads whose only facts are form
 * answers, and Promising leads that have not reached out.
 *
 * Returns the group the lead is shown under, or null when it is left off. A lead
 * that qualifies for both groups is shown under "Reached out to us".
 */
/**
 * Mitch (12/7, 11:31pm): the Call list shows only new and strong leads. Leads who
 * reached out are still recognised (their facts are read and their reason shows on
 * the contact page), but they are not listed until this is turned back on.
 */
export const CALL_LIST_SHOW_REACHED_OUT = false;

export function callListGroup(
  c: CallListContactFacts & { created_at: string },
  lookups: CallListLookups,
  reach: CallListReach,
  nowMs: number,
): CallListGroup | null {
  if (!isOnCallList(c, lookups, nowMs - CALL_LIST_WINDOW_DAYS * DAY_MS)) return null;
  if (CALL_LIST_SHOW_REACHED_OUT && hasReachedOut(reach)) return 'reached_out';
  return isNewAndStrong(c, nowMs) ? 'new_strong' : null;
}

/** "Reached out to us" first; inside a group, `compareCallListOrder`. */
export function compareCallListGroups(a: { group: CallListGroup }, b: { group: CallListGroup }): number {
  return Number(b.group === 'reached_out') - Number(a.group === 'reached_out');
}

// ── Sales Brain ───────────────────────────────────────────────────────────────

/** Latest `salesbrain_runs` row that has a grade, as the contact page fetches it. */
export interface SalesBrainRun {
  grade?: string | null;
  source?: string | null;
  created_at?: string | null;
  /** jsonb; holds `grade_reason` and `next_best_action` */
  output?: unknown;
}

export interface SalesBrainSummary {
  reason: string | null;
  nextAction: string | null;
  /** The caller's own budget wording as Sales Brain wrote it down ("$450k"); null when none was stated */
  budgetStated: string | null;
}

/** Reads `grade_reason`, `next_best_action` and `budget_stated` out of a run's jsonb `output`. */
export function readSalesBrainOutput(output: unknown): SalesBrainSummary {
  let value = output;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return { reason: null, nextAction: null, budgetStated: null };
    }
  }
  if (value == null || typeof value !== 'object') return { reason: null, nextAction: null, budgetStated: null };
  const record = value as Record<string, unknown>;
  const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
  return {
    reason: text(record.grade_reason),
    nextAction: text(record.next_best_action),
    budgetStated: text(record.budget_stated),
  };
}
