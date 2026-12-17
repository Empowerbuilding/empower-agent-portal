/**
 * When a Call was started from a leads-to-call card, the card stays off the lists until the hourly
 * job has had its chance to take it out of the channel.
 *
 * The job (automation/lead_call_alerts.py in Atlas's container) runs at the top of every hour from
 * 13:00 to 01:00 UTC and takes out the card of a lead a rep called. The call only reaches the CRM
 * some minutes after it ends, so the first run that can see it is the first one that starts 20
 * minutes or more after the call started.
 *
 * When the rep did not answer their own phone, no call is logged: the job leaves the card alone and
 * it shows again once this time has passed.
 */
const JOB_HOURS_UTC = [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 0, 1];
/** Time for a call to end and be written to the CRM */
const LOG_GRACE_MS = 20 * 60_000;
/** Time for the job's run to finish */
const MARGIN_MS = 10 * 60_000;

/** What the call route writes on a card when a call is started from it */
export interface CallRequest {
  at?: string;
  by?: string;
}

/** When a card that a call was started from may show again, as a time in milliseconds, or null. */
export function callHiddenUntil(requested: CallRequest | null | undefined): number | null {
  const started = requested?.at ? Date.parse(requested.at) : Number.NaN;
  if (!Number.isFinite(started)) return null;
  const run = new Date(started + LOG_GRACE_MS);
  run.setUTCSeconds(0, 0);
  run.setUTCMinutes(0);
  for (let step = 0; step < 26; step++) {
    run.setUTCHours(run.getUTCHours() + 1);
    if (JOB_HOURS_UTC.includes(run.getUTCHours())) break;
  }
  return run.getTime() + MARGIN_MS;
}

/** True while a card that a call was started from should stay off the lists. */
export function callPending(requested: CallRequest | null | undefined, now: number = Date.now()): boolean {
  const until = callHiddenUntil(requested);
  return until !== null && now < until;
}
