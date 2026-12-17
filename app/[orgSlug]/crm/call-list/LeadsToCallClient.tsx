'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@supabase/supabase-js';
import Markdown from '@/components/ui/Markdown';
import CallButton from '@/components/calls/CallButton';
import PassButton from '@/components/calls/PassButton';
import TextButton from '@/components/calls/TextButton';
import { outreachPending } from '@/lib/leadCards';
import { noAnswerNoteRow } from '@/lib/leadSignals';
import type { LeadCard } from '@/lib/leadsToCall';

interface Props {
  /** First load, read on the server so the page opens with its rows in place */
  leads: LeadCard[];
  /** Database message when the first load failed */
  loadError: string | null;
  orgSlug: string;
  /** Same-origin CRM proxy, used by the "No answer" and "Not interested" actions */
  crmUrl: string;
  crmKey: string;
  /** Name of the signed-in rep, when that person can start calls from here */
  repName: string | null;
  /** Whether the signed-in rep can text a lead from here (they have a text inbox) */
  canText: boolean;
}

/** How often the page asks the server for the list again (cards come and go every hour) */
const REFRESH_MS = 5 * 60_000;
/** How long the note about a call or a text stays above the list */
const NOTE_MS = 5 * 60_000;

function acted(iso: string): string {
  const at = new Date(iso);
  const time = at.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit' });
  return at.toDateString() === new Date().toDateString()
    ? `today ${time}`
    : `${at.toLocaleString('en-US', { month: 'short', day: 'numeric' })} ${time}`;
}

/**
 * The Call list: the leads-to-call cards that are in the Lead Alerts channel right now, newest
 * lead first. "Call" starts the bridged call (the rep's phone rings first). "Pass" takes the lead
 * off the list. "No answer" and "Not interested" write to the CRM, and the hourly job takes the
 * card out of the channel and this list on its next run.
 */
export default function LeadsToCallClient({ leads: initialLeads, loadError: initialLoadError, orgSlug, crmUrl, crmKey, repName, canText }: Props) {
  const router = useRouter();
  const crm = createClient(crmUrl, crmKey);
  const [leads, setLeads] = useState<LeadCard[]>(initialLeads);
  const [loadError] = useState<string | null>(initialLoadError);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmNotInterested, setConfirmNotInterested] = useState<LeadCard | null>(null);
  /** The lead the rep just called or texted from this page */
  const [note, setNote] = useState<{ lead: LeadCard; kind: 'call' | 'text' } | null>(null);
  /** Leads the rep asked to see again after starting a call */
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  // Rows this page took down itself. They stay down when the page refreshes, until the hourly job
  // has moved their cards out of the channel.
  const takenDown = useRef(new Set<string>());

  useEffect(() => {
    const timer = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [router]);

  // A refresh brings the cards that are in the channel now; keep the rows in step with it
  useEffect(() => {
    setLeads(initialLeads.filter(lead => !takenDown.current.has(lead.id)));
  }, [initialLeads]);

  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(timer);
  }, [note]);

  function drop(id: string) {
    takenDown.current.add(id);
    setLeads(prev => prev.filter(lead => lead.id !== id));
  }

  // The row leaves the list now. It stays off until the hourly job has taken the card out of the
  // channel, unless the rep asks to see it again.
  function reached(lead: LeadCard, kind: 'call' | 'text') {
    setLeads(prev => prev.map(row => row.id === lead.id
      ? { ...row, outreach: { at: new Date().toISOString(), by: 'me', kind } }
      : row));
    setNote({ lead, kind });
  }

  function showAgain(lead: LeadCard) {
    setRevealed(prev => new Set(prev).add(lead.id));
    setNote(null);
  }

  // The same note the contact page's "Add Note" writes. The leads-to-call job reads it as a
  // rep contact, so the card leaves the channel on its next run.
  async function markNoAnswer(lead: LeadCard) {
    if (busyId) return;
    setBusyId(lead.id);
    setActionError(null);
    const { error } = await crm.from('activities').insert(noAnswerNoteRow(lead.contactId));
    setBusyId(null);
    if (error) {
      setActionError(`Couldn't record "no answer" for ${lead.name}: ${error.message}`);
      return;
    }
    drop(lead.id);
  }

  // Same update the contact page's Lifecycle dropdown makes
  async function markNotInterested(lead: LeadCard) {
    if (busyId) return;
    setConfirmNotInterested(null);
    setBusyId(lead.id);
    setActionError(null);
    const { error } = await crm.from('contacts').update({ lifecycle_stage: 'dead' }).eq('id', lead.contactId);
    setBusyId(null);
    if (error) {
      setActionError(`Couldn't mark ${lead.name} as not interested: ${error.message}`);
      return;
    }
    drop(lead.id);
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
  const muted = { fontSize: 12, color: 'var(--muted)' as string };

  const rows = leads.filter(lead => revealed.has(lead.id) || !outreachPending(lead.outreach));

  return (
    <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: 'var(--text)' }}>Call list</h1>
          <span style={muted}>{rows.length} lead{rows.length === 1 ? '' : 's'} to call</span>
        </div>
        <div style={{ ...muted, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span>
            The same people as the Lead Alerts channel: leads who texted us back or sent us a message and have
            not booked a meeting. Newest first.
          </span>
          <span>
            Press Call and your own phone rings first, from the Barnhaus line. When you answer, the lead is
            called and the call is recorded and transcribed. Press Text for a draft you can change and send.
            Press Pass to take a lead off the list.
          </span>
        </div>
      </div>

      {note && (
        <div role="status" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '10px 12px', background: '#16a34a15', border: '1px solid #16a34a40', borderRadius: 6, fontSize: 13, color: 'var(--text)' }}>
          {note.kind === 'call' ? (
            <span>☎️ Calling you now from the Barnhaus line. Answer to be connected to <strong>{note.lead.name}</strong>.</span>
          ) : (
            <span>✅ Text sent to <strong>{note.lead.name}</strong>.</span>
          )}
          {note.kind === 'text' && note.lead.phone && (
            <CallButton
              cardId={note.lead.id}
              phone={note.lead.phone}
              name={note.lead.name}
              repName={repName}
              onStarted={() => reached(note.lead, 'call')}
            />
          )}
          <button type="button" onClick={() => showAgain(note.lead)} style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: 12, padding: 0, textDecoration: 'underline' }}>
            {note.kind === 'call' ? `Didn't ring? Show ${note.lead.name.trim().split(/\s+/)[0] || 'the lead'} again` : `Show ${note.lead.name.trim().split(/\s+/)[0] || 'the lead'} again`}
          </button>
        </div>
      )}

      {loadError && (
        <div role="alert" style={{ ...noticeStyle, color: '#f87171', textAlign: 'left' }}>
          {"Couldn't load the call list: "}{loadError}
        </div>
      )}

      {actionError && (
        <div role="alert" style={{ fontSize: 12, color: '#f87171', padding: '8px 12px', background: '#ef444415', border: '1px solid #ef444433', borderRadius: 6 }}>
          ⚠️ {actionError}
        </div>
      )}

      {rows.length === 0 ? (
        <div style={noticeStyle}>Nobody to call right now. New leads land here as they come in.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rows.map(lead => {
            const busy = busyId === lead.id;
            const disabled = busyId != null;
            const open = openId === lead.id;
            return (
              <div
                key={lead.id}
                className="contact-list-row"
                style={{
                  display: 'flex', flexDirection: 'column',
                  padding: '12px 14px', background: 'var(--surface)',
                  border: '1px solid var(--border)', borderRadius: 8, gap: 6,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ minWidth: 0 }}>
                    <Link href={`/${orgSlug}/crm/contacts/${lead.contactId}`} className="contact-row-name"
                      style={{ fontWeight: 600, fontSize: 14, color: 'var(--text)', textDecoration: 'none' }}>
                      {lead.name}
                    </Link>
                    <div className="contact-row-meta" style={{ ...muted, marginTop: 2, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {lead.phone && <span>{lead.phone}</span>}
                      {lead.email && <span>{lead.email}</span>}
                      <span>last heard from {acted(lead.lastActedAt)}</span>
                    </div>
                  </div>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>{lead.title}</span>
                </div>

                {lead.why && <div style={{ fontSize: 13, color: 'var(--text)', lineHeight: 1.45 }}>{lead.why}</div>}

                {open && lead.details && (
                  <div style={{ fontSize: 13, color: 'var(--muted)', borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                    <Markdown content={lead.details} />
                  </div>
                )}

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-start', marginTop: 2 }}>
                  <CallButton
                    cardId={lead.id}
                    phone={lead.phone}
                    name={lead.name}
                    repName={repName}
                    onStarted={() => reached(lead, 'call')}
                  />
                  <TextButton
                    cardId={lead.id}
                    phone={lead.phone}
                    name={lead.name}
                    repName={repName}
                    canText={canText}
                    onSent={() => reached(lead, 'text')}
                  />
                  <PassButton
                    cardId={lead.id}
                    name={lead.name}
                    repName={repName}
                    onPassed={() => drop(lead.id)}
                  />
                  <button className="call-list-action" style={actionStyle} onClick={() => setOpenId(open ? null : lead.id)}>
                    {open ? 'Hide details' : 'Details'}
                  </button>
                  <button className="call-list-action" style={{ ...actionStyle, opacity: disabled ? 0.5 : 1 }} disabled={disabled}
                    onClick={() => markNoAnswer(lead)}>
                    {busy ? 'Saving…' : 'No answer'}
                  </button>
                  <button className="call-list-action" style={{ ...actionStyle, color: '#f87171', borderColor: '#ef444455', opacity: disabled ? 0.5 : 1 }} disabled={disabled}
                    onClick={() => setConfirmNotInterested(lead)}>
                    Not interested
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {confirmNotInterested && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setConfirmNotInterested(null)}>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 24, width: 'min(360px, calc(100vw - 32px))', display: 'flex', flexDirection: 'column', gap: 12 }}
            onClick={ev => ev.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--text)' }}>Not interested</div>
            <div style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.5 }}>
              Mark <strong style={{ color: 'var(--text)' }}>{confirmNotInterested.name}</strong> as not interested?
              Their lifecycle stage will be set to Dead and they will leave the call list.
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
