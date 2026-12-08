'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@supabase/supabase-js';
import {
  CALL_LIST_GROUP_LABELS,
  getReachReasons,
  getTierInfo,
  leadSourceText,
  noAnswerNoteRow,
  type CallListGroup,
} from '@/lib/leadSignals';
import { loadCallList, type CallListEntry } from '@/lib/callList';
import { LeadScoreBadge, LifecyclePill, OwnerBadge, WhaleBadge } from '../contacts/ContactBadges';
import { ContactTierBadge, FactChip } from '../contacts/LeadFacts';

interface Props {
  /** First load, read on the server so the section opens with the list in place */
  entries: CallListEntry[];
  /** Database message when the first load failed */
  error: string | null;
  orgSlug: string;
  /** Same-origin CRM proxy — used for Refresh and for the row actions */
  crmUrl: string;
  crmKey: string;
  ownerMap: Record<string, string>;
}

/** Rows shown at once, counted across both groups */
const CALL_LIST_LIMIT = 25;

/** The groups in the order they are shown */
const CALL_LIST_GROUPS: CallListGroup[] = ['reached_out', 'new_strong'];

const fullName = (c: { first_name: string; last_name: string }): string => `${c.first_name} ${c.last_name}`.trim();

/**
 * The groups as they are on screen, each with the rows that fit in `limit`
 * (counted from the first group, so "Show 25 more" fills it before it opens the
 * second) and with `count`: every row the group holds. A group with no row on
 * screen is left out.
 */
function visibleGroups(entries: CallListEntry[], limit: number) {
  const groups: Array<{ group: CallListGroup; label: string; count: number; visible: CallListEntry[] }> = [];
  let shown = 0;
  for (const group of CALL_LIST_GROUPS) {
    const rows = entries.filter(e => e.group === group);
    const visible = rows.slice(0, Math.max(0, limit - shown));
    shown += visible.length;
    if (visible.length > 0) groups.push({ group, label: CALL_LIST_GROUP_LABELS[group], count: rows.length, visible });
  }
  return groups;
}

/** A chip for one way the lead reached out to us. Green, to tell it from the fact chips beside it. */
function ReachChip({ value }: { value: string }) {
  return (
    <span style={{ padding: '3px 9px', borderRadius: 4, fontSize: 11, fontWeight: 600, background: '#dcfce7', border: '1px solid #bbf7d0', color: '#15803d' }}>
      {value}
    </span>
  );
}

/**
 * The Call list section, in two groups: the leads who reached out to us (replied
 * to a text, emailed, called in, finished a Design Concierge) and the new leads
 * that are Ready or Strong. None has a meeting on record, or a rep call, rep text
 * or no-answer note in the last 5 days. The rule lives in lib/leadSignals and the
 * reading in lib/callList; this component shows the rows and their actions.
 */
export default function CallListClient({ entries: initialEntries, error: initialError, orgSlug, crmUrl, crmKey, ownerMap }: Props) {
  const router = useRouter();
  const crm = createClient(crmUrl, crmKey);

  const [entries, setEntries] = useState<CallListEntry[]>(initialEntries);
  // Rows on screen: the first CALL_LIST_LIMIT, plus CALL_LIST_LIMIT more each time
  // the rep presses "Show 25 more"
  const [limit, setLimit] = useState(CALL_LIST_LIMIT);
  const [error, setError] = useState<string | null>(initialError);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmNotInterested, setConfirmNotInterested] = useState<CallListEntry | null>(null);
  // Counts loads so a response that arrives after a newer one (or after leaving the page) is dropped
  const runRef = useRef(0);

  function refresh() {
    const run = ++runRef.current;
    setRefreshing(true);
    loadCallList(crmUrl, crmKey).then(
      rows => {
        if (run !== runRef.current) return;
        setEntries(rows);
        // The list is sorted again, so its first rows are the ones to call next
        setLimit(CALL_LIST_LIMIT);
        setError(null);
        setRefreshing(false);
      },
      err => {
        if (run !== runRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
        setRefreshing(false);
      },
    );
  }

  function dropFromList(id: string) {
    setEntries(prev => prev.filter(e => e.id !== id));
  }

  // Writes the same kind of row the contact page's "Add Note" writes (an `activities`
  // note) with the text the call-list rule looks for, so the lead leaves the list
  // until the note is 5 days old. The contact page lists it under Notes.
  async function markNoAnswer(entry: CallListEntry) {
    if (busyId) return;
    setBusyId(entry.id);
    setActionError(null);
    const { error } = await crm.from('activities').insert(noAnswerNoteRow(entry.id));
    setBusyId(null);
    if (error) {
      setActionError(`Couldn't record "no answer" for ${fullName(entry)}: ${error.message}`);
      return;
    }
    dropFromList(entry.id);
  }

  // Same update the contact page's Lifecycle dropdown makes
  async function markNotInterested(entry: CallListEntry) {
    if (busyId) return;
    setConfirmNotInterested(null);
    setBusyId(entry.id);
    setActionError(null);
    const { error } = await crm.from('contacts').update({ lifecycle_stage: 'dead' }).eq('id', entry.id);
    setBusyId(null);
    if (error) {
      setActionError(`Couldn't mark ${fullName(entry)} as not interested: ${error.message}`);
      return;
    }
    dropFromList(entry.id);
  }

  const stopRowClick = (e: React.MouseEvent) => e.stopPropagation();
  const openContact = (id: string) => router.push(`/${orgSlug}/crm/contacts/${id}`);
  const groups = visibleGroups(entries, limit);

  // How many leads on the list carry each tier label, strongest first (a lead who
  // reached out can be Early or not rated yet, so those are counted as well)
  const tierCounts: Array<[string, number]> = [];
  for (const e of entries) {
    const label = getTierInfo(e).label;
    const counted = tierCounts.find(([shown]) => shown === label);
    if (counted) counted[1] += 1;
    else tierCounts.push([label, 1]);
  }

  const actionStyle: React.CSSProperties = {
    padding: '6px 10px', display: 'inline-flex', alignItems: 'center', gap: 4,
    background: 'var(--sidebar-bg)', border: '1px solid var(--border)', borderRadius: 6,
    color: 'var(--text)', cursor: 'pointer', fontSize: 12, fontWeight: 600,
    textDecoration: 'none', whiteSpace: 'nowrap',
  };
  const noticeStyle: React.CSSProperties = {
    padding: 32, textAlign: 'center', color: 'var(--muted)', fontSize: 14,
    border: '1px solid var(--border)', borderRadius: 8,
  };

  return (
    <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: 'var(--text)' }}>Call list</h1>
          <button onClick={refresh} disabled={refreshing} className="call-list-action"
            style={{ ...actionStyle, opacity: refreshing ? 0.5 : 1 }}>
            {refreshing ? 'Refreshing…' : '↻ Refresh'}
          </button>
        </div>
        <div style={{ fontSize: 12, color: 'var(--muted)', display: 'flex', flexDirection: 'column', gap: 2 }}>
          {entries.length > 0 && (
            <>
              <span>Showing {Math.min(entries.length, limit)} of {entries.length}</span>
              <span>{tierCounts.map(([label, count]) => `${count} ${label}`).join(' · ')}</span>
            </>
          )}
          <span>
            Leads who reached out to us — replied to a text, emailed, called in or finished a Design Concierge —
            and new leads with two or more buying signals. Nobody with a meeting booked, or a rep call, rep
            text or no-answer note in the last 5 days.
          </span>
        </div>
      </div>

      {error && (
        <div role="alert" style={{ ...noticeStyle, color: '#f87171', textAlign: 'left' }}>
          {"Couldn't load the call list: "}{error}
        </div>
      )}
      {actionError && (
        <div role="alert" style={{ fontSize: 12, color: '#f87171', padding: '8px 12px', background: '#ef444415', border: '1px solid #ef444433', borderRadius: 6 }}>
          ⚠️ {actionError}
        </div>
      )}

      {entries.length === 0 ? (
        !error && <div style={noticeStyle}>Nobody to call right now.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {groups.map(g => (
            <section key={g.group} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {/* The group heading, with a count of every lead the group holds */}
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 4 }}>
                <h2 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>{g.label}</h2>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>{g.count} {g.count === 1 ? 'lead' : 'leads'}</span>
              </div>
              {g.visible.map(e => {
                // A lead in "Reached out to us" shows why it is there; in the other group the heading says it.
                const reasons = e.group === 'reached_out' ? getReachReasons(e.reach) : [];
                const busy = busyId === e.id;
                const disabled = busyId != null;
                return (
                  <div
                    key={e.id}
                    className="contact-list-row"
                    onClick={() => openContact(e.id)}
                    style={{
                      display: 'flex', flexDirection: 'column',
                      padding: '12px 14px', background: 'var(--surface)',
                      border: '1px solid var(--border)', borderRadius: 8,
                      cursor: 'pointer', gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <Link href={`/${orgSlug}/crm/contacts/${e.id}`} onClick={stopRowClick} className="contact-row-name"
                          style={{ fontWeight: 600, fontSize: 14, color: 'var(--text)', textDecoration: 'none' }}>
                          {fullName(e)}
                        </Link>
                        <div className="contact-row-meta" style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          {e.phone && <span>{e.phone}</span>}
                          {e.email && <span>{e.email}</span>}
                          {e.ageDays != null && <span>{e.ageDays}d old</span>}
                          {e.lead_source && (
                            <span style={{ color: '#60a5fa', fontSize: 11, fontWeight: 600, background: 'rgba(96,165,250,0.12)', border: '1px solid rgba(96,165,250,0.3)', borderRadius: 4, padding: '1px 6px', letterSpacing: '0.02em' }}>
                              {leadSourceText(e.lead_source)}
                            </span>
                          )}
                        </div>
                      </div>
                      <LifecyclePill stage={e.lifecycle_stage} />
                    </div>

                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      <LeadScoreBadge score={e.lead_score} />
                      <ContactTierBadge contact={e} />
                      <WhaleBadge tier={e.whale_tier} score={e.whale_score} />
                      <OwnerBadge ownerId={e.owner_id} ownerMap={ownerMap} />
                    </div>

                    {/* Why the lead is in its group, then the facts that earned the tier (the Design Concierge
                        chip stands for both when the lead is in "Reached out to us" for finishing one) */}
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {reasons.map(r => <ReachChip key={r.key} value={r.label} />)}
                      {e.signals.filter(sig => sig.key !== 'concierge' || !reasons.some(r => r.key === 'concierge')).map(sig => <FactChip key={sig.key} value={sig.label} />)}
                      {e.boosters.map(b => <FactChip key={b.key} value={b.label} />)}
                    </div>

                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      {e.phone && (
                        <a href={`tel:${e.phone}`} className="call-list-action" style={actionStyle} onClick={stopRowClick}>📞 Call</a>
                      )}
                      {e.phone && (
                        <a href={`sms:${e.phone}`} className="call-list-action" style={actionStyle} onClick={stopRowClick}>💬 Text</a>
                      )}
                      <button className="call-list-action" style={actionStyle} onClick={ev => { ev.stopPropagation(); openContact(e.id); }}>
                        Open
                      </button>
                      <button className="call-list-action" style={{ ...actionStyle, opacity: disabled ? 0.5 : 1 }} disabled={disabled}
                        onClick={ev => { ev.stopPropagation(); markNoAnswer(e); }}>
                        {busy ? 'Saving…' : 'No answer'}
                      </button>
                      <button className="call-list-action" style={{ ...actionStyle, color: '#f87171', borderColor: '#ef444455', opacity: disabled ? 0.5 : 1 }} disabled={disabled}
                        onClick={ev => { ev.stopPropagation(); setConfirmNotInterested(e); }}>
                        Not interested
                      </button>
                    </div>
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      )}

      {/* The list can hold more leads than fit on one screen */}
      {!error && limit < entries.length && (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <button onClick={() => setLimit(l => l + CALL_LIST_LIMIT)} className="call-list-action"
            style={{ ...actionStyle, padding: '8px 16px', fontSize: 13 }}>
            Show {CALL_LIST_LIMIT} more
          </button>
        </div>
      )}

      {/* Not interested — confirm before setting the lifecycle stage to dead */}
      {confirmNotInterested && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setConfirmNotInterested(null)}>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 24, width: 'min(360px, calc(100vw - 32px))', display: 'flex', flexDirection: 'column', gap: 12 }}
            onClick={ev => ev.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--text)' }}>Not interested</div>
            <div style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.5 }}>
              Mark <strong style={{ color: 'var(--text)' }}>{fullName(confirmNotInterested)}</strong> as not interested? Their lifecycle stage will be set to Dead and they will leave the call list.
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => setConfirmNotInterested(null)} className="call-list-action"
                style={{ padding: '8px 16px', background: 'none', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--muted)', cursor: 'pointer', fontSize: 13 }}>Cancel</button>
              <button onClick={() => markNotInterested(confirmNotInterested)} disabled={busyId != null} className="call-list-action"
                style={{ padding: '8px 16px', background: '#ef4444', border: 'none', borderRadius: 6, color: '#fff', fontWeight: 600, cursor: 'pointer', fontSize: 13, opacity: busyId != null ? 0.5 : 1 }}>
                {busyId != null ? 'Saving…' : 'Not interested'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
