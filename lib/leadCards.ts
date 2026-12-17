/**
 * When a rep started a call or sent a text from a leads-to-call card, the card stays off the lists
 * until the hourly job has had its chance to take it out of the channel.
 *
 * The job (automation/lead_call_alerts.py in Atlas's container) runs at the top of every hour from
 * 13:00 to 01:00 UTC and takes out the card of a lead a rep contacted. A text is in the CRM at
 * once; a call only reaches it some minutes after it ends. So the first run that can see either is
 * the first one that starts 20 minutes or more after the rep acted.
 *
 * When the rep never answered their own phone, no call is logged: the job leaves the card alone and
 * it shows again once this time has passed.
 */
const JOB_HOURS_UTC = [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 0, 1];
/** Time for a call to end and be written to the CRM */
const LOG_GRACE_MS = 20 * 60_000;
/** Time for the job's run to finish */
const MARGIN_MS = 10 * 60_000;

/** What the call and text routes write on a card when a rep reaches the lead from it */
export interface Outreach {
  at?: string;
  by?: string;
  kind?: 'call' | 'text';
}

/** The call or text a rep most recently started from this card, or null. */
export function outreachOf(meta: Record<string, unknown> | null | undefined): Outreach | null {
  const pick = (value: unknown, kind: 'call' | 'text'): Outreach | null => {
    const at = (value as Outreach | undefined)?.at;
    return at && Number.isFinite(Date.parse(at)) ? { ...(value as Outreach), kind } : null;
  };
  const call = pick(meta?.call_requested, 'call');
  const text = pick(meta?.text_requested, 'text');
  if (call && text) return Date.parse(call.at ?? '') >= Date.parse(text.at ?? '') ? call : text;
  return call ?? text;
}

/** When a card that a rep acted on may show again, as a time in milliseconds, or null. */
export function outreachHiddenUntil(outreach: Outreach | null | undefined): number | null {
  const acted = outreach?.at ? Date.parse(outreach.at) : Number.NaN;
  if (!Number.isFinite(acted)) return null;
  const run = new Date(acted + LOG_GRACE_MS);
  run.setUTCSeconds(0, 0);
  run.setUTCMinutes(0);
  for (let step = 0; step < 26; step++) {
    run.setUTCHours(run.getUTCHours() + 1);
    if (JOB_HOURS_UTC.includes(run.getUTCHours())) break;
  }
  return run.getTime() + MARGIN_MS;
}

/** True while a card that a rep called or texted from should stay off the lists. */
export function outreachPending(outreach: Outreach | null | undefined, now: number = Date.now()): boolean {
  const until = outreachHiddenUntil(outreach);
  return until !== null && now < until;
}
