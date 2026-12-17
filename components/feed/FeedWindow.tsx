'use client';

import { useState, useEffect, useRef } from 'react';
import { useMobileToolbar } from '@/context/MobileToolbar';
import { IconTrash, IconSearch } from '@/components/ui/Icons';
import PresenceButton from '@/components/presence/PresenceButton';
import SearchModal from '@/components/chat/SearchModal';
import { createClient } from '@/lib/supabase/client';
import { PortalChannel, PortalMessage } from '@/lib/types';
import Markdown from '@/components/ui/Markdown';
import CallButton from '@/components/calls/CallButton';
import PassButton from '@/components/calls/PassButton';
import TextButton from '@/components/calls/TextButton';
import { outreachOf, outreachPending } from '@/lib/leadCards';

interface Props {
  channel: PortalChannel;
  initialMessages: PortalMessage[];
  orgId: string;
  initialMemberCount?: number;
  /** Name of the signed-in rep when that person can start calls from a leads-to-call card */
  callRepName?: string | null;
  /** Whether the signed-in rep can text a lead from a card (they have a text inbox) */
  canText?: boolean;
}

function formatTime(iso: string) {
  return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export default function FeedWindow({ channel, initialMessages, orgId, initialMemberCount, callRepName = null, canText = false }: Props) {
  const [messages, setMessages] = useState<PortalMessage[]>(initialMessages);
  const [deleteMode, setDeleteMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [searchOpen, setSearchOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const supabase = createClient();
  // The leads-to-call cards on screen now; the check below asks which of them are still in this channel
  const leadCardIds = useRef<string[]>([]);
  useEffect(() => {
    leadCardIds.current = messages.filter(m => m.metadata?.alert_type === 'lead_call').map(m => m.id);
  }, [messages]);
  // Timers that take a card off the page a moment after a text was sent from it
  const leaving = useRef<number[]>([]);
  const { setToolbar } = useMobileToolbar();
  const [memberCount] = useState<number | null>(initialMemberCount ?? null);

  useEffect(() => {
    setToolbar(
      <>
        <button onClick={() => setSearchOpen(true)} title="Search" style={{ background: 'none', border: 'none', color: 'var(--text)', cursor: 'pointer', padding: '4px 6px', display: 'flex', alignItems: 'center', opacity: 0.85 }}><IconSearch size={17} /></button>
        <button onClick={() => setDeleteMode(d => !d)} title="Delete" style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', padding: '4px 6px', opacity: 0.7 }}><IconTrash size={16} /></button>
      </>
    );
    return () => setToolbar(null);
  }, [searchOpen]);

  const isInitialLoad = useRef(true);
  useEffect(() => {
    if (isInitialLoad.current) {
      // Defer initial snap scroll by one frame so fixed-header padding-top
      // is fully applied before calculating scroll position (same fix as ChatWindow)
      requestAnimationFrame(() => {
        if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
      });
      isInitialLoad.current = false;
    } else {
      if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages]);

  // Re-scroll when app comes back into focus (e.g. returning from PDF viewer)
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        setTimeout(() => { if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight; }, 50);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);
  useEffect(() => { if (!deleteMode) setSelected(new Set()); }, [deleteMode]);

  useEffect(() => {
    const sub = supabase.channel(`feed:${channel.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'portal_messages', filter: `channel_id=eq.${channel.id}` },
        (payload) => {
          const msg = payload.new as PortalMessage;
          setMessages(prev => prev.some(m => m.id === msg.id) ? prev : [...prev, msg]);
        }).subscribe();
    return () => { supabase.removeChannel(sub); };
  }, [channel.id]);

  // The removal check takes leads-to-call cards out of the channel by moving them to another channel.
  // That is a change to a message, and this feed is only told about new messages, so a page that stays
  // open would keep showing them. Every half minute, drop the lead cards that are no longer in the channel.
  const hasLeadCards = messages.some(m => m.metadata?.alert_type === 'lead_call');
  useEffect(() => {
    if (!hasLeadCards) return;
    let stopped = false;
    const dropMoved = async () => {
      if (document.visibilityState !== 'visible') return;
      const { data, error } = await supabase.from('portal_messages').select('id, channel_id').in('id', leadCardIds.current);
      if (stopped || error || !data) return;
      const here = new Set(
        data.filter((row: { id: string; channel_id: string }) => row.channel_id === channel.id).map((row: { id: string }) => row.id),
      );
      setMessages(prev => (
        prev.some(m => m.metadata?.alert_type === 'lead_call' && !here.has(m.id))
          ? prev.filter(m => m.metadata?.alert_type !== 'lead_call' || here.has(m.id))
          : prev
      ));
    };
    const timer = window.setInterval(dropMoved, 30_000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [channel.id, hasLeadCards, supabase]);

  useEffect(() => () => { leaving.current.forEach(id => window.clearTimeout(id)); }, []);

  function handleSelect(id: string, checked: boolean) {
    setSelected(prev => { const n = new Set(prev); checked ? n.add(id) : n.delete(id); return n; });
  }

  function selectAll() {
    setSelected(selected.size === shown.length ? new Set() : new Set(shown.map(m => m.id)));
  }

  async function deleteSelected() {
    const ids = Array.from(selected);
    setMessages(prev => prev.filter(m => !ids.includes(m.id)));
    setSelected(new Set()); setConfirming(false); setDeleteMode(false);
    for (const id of ids) await supabase.from('portal_messages').delete().eq('id', id);
  }

  // A card that a call was started from stays off until the hourly job has taken it out of the
  // channel. The rep who started the call still has it on screen while the button rests; it is then
  // taken out of this list below. Everyone who loads the channel again does not see it.
  const shown = messages.filter(m => m.metadata?.alert_type !== 'lead_call' || !outreachPending(outreachOf(m.metadata)));
  const allSelected = selected.size === shown.length && shown.length > 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' }}>
      {searchOpen && (
        <SearchModal
          channelId={channel.id}
          channelName={channel.display_name}
          onClose={() => setSearchOpen(false)}
          onJumpTo={(id) => {
            setSearchOpen(false);
            setTimeout(() => document.getElementById(`msg-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 100);
          }}
        />
      )}
      {confirming && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '12px', padding: '24px', width: '280px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ fontWeight: 700, fontSize: '15px', color: 'var(--text)' }}>Delete {selected.size} message{selected.size !== 1 ? 's' : ''}?</div>
            <div style={{ fontSize: '13px', color: 'var(--muted)' }}>This can't be undone.</div>
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <button onClick={() => setConfirming(false)} style={{ padding: '8px 16px', background: 'none', border: '1px solid var(--border)', borderRadius: '6px', color: 'var(--muted)', cursor: 'pointer', fontSize: '13px' }}>Cancel</button>
              <button onClick={deleteSelected} style={{ padding: '8px 16px', background: '#da3633', border: 'none', borderRadius: '6px', color: '#fff', fontWeight: 700, cursor: 'pointer', fontSize: '13px' }}>Delete</button>
            </div>
          </div>
        </div>
      )}

      <div className="channel-header" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
        {deleteMode ? (
          <>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px', color: 'var(--muted)' }}>
              <input type="checkbox" checked={allSelected} onChange={selectAll} style={{ accentColor: 'var(--accent)', cursor: 'pointer' }} />
              {allSelected ? 'Deselect all' : 'Select all'}
            </label>
            <button onClick={() => setDeleteMode(false)} style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: '13px', padding: '4px 8px' }}>Cancel</button>
          </>
        ) : (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
              <span style={{ fontWeight: 700, fontSize: '15px', color: 'var(--text)' }}># {channel.display_name}</span>
              {memberCount !== null && (
                <span style={{ fontSize: '11px', color: 'var(--muted)', lineHeight: 1 }}>{memberCount} member{memberCount !== 1 ? 's' : ''}</span>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '2px' }}>
              <button onClick={() => setSearchOpen(true)} title="Search" style={{ background: 'none', border: 'none', color: 'var(--text)', cursor: 'pointer', padding: '4px 6px', display: 'flex', alignItems: 'center', opacity: 0.85 }}><IconSearch size={17} /></button>
              <PresenceButton orgId={orgId} openDirection="down" align="right" size={15} badgeColor="#22c55e" />
              <button onClick={() => setDeleteMode(true)} title="Delete messages" style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', padding: '4px 8px', opacity: 0.6 }}><IconTrash size={16} /></button>
            </div>
          </>
        )}
      </div>

      <div className="feed-list" ref={listRef}>
        {shown.length === 0 && <div className="empty-state"><span className="icon">{channel.icon}</span><span className="label">No updates yet</span></div>}
        {shown.map(msg => (
          <div key={msg.id} id={`msg-${msg.id}`} className="feed-card" style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
            {deleteMode && (
              <input type="checkbox" checked={selected.has(msg.id)} onChange={e => handleSelect(msg.id, e.target.checked)}
                style={{ marginTop: '3px', cursor: 'pointer', accentColor: 'var(--accent)', flexShrink: 0 }} />
            )}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="feed-card-meta">
                <span style={{ fontWeight: 600 }}>{msg.sender_name ?? 'System'}</span>
                <span>{formatTime(msg.created_at)}</span>
              </div>
              <div className="feed-card-body"><Markdown content={msg.content} /></div>
              {/* A leads-to-call card carries the buttons that start the bridged call, text the lead, and Pass */}
              {msg.metadata?.alert_type === 'lead_call' && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                  <CallButton
                    cardId={msg.id}
                    phone={typeof msg.metadata.contact_phone === 'string' && msg.metadata.contact_phone ? msg.metadata.contact_phone : null}
                    name={typeof msg.metadata.contact_name === 'string' ? msg.metadata.contact_name : null}
                    repName={callRepName}
                    onSettled={() => setMessages(prev => prev.filter(m => m.id !== msg.id))}
                  />
                  <TextButton
                    cardId={msg.id}
                    phone={typeof msg.metadata.contact_phone === 'string' && msg.metadata.contact_phone ? msg.metadata.contact_phone : null}
                    name={typeof msg.metadata.contact_name === 'string' ? msg.metadata.contact_name : null}
                    repName={callRepName}
                    canText={canText}
                    onSent={() => {
                      // The rep sees "Text sent" for a moment; then the card leaves the page, as after a call or a pass
                      leaving.current.push(window.setTimeout(() => setMessages(prev => prev.filter(m => m.id !== msg.id)), 2000));
                    }}
                  />
                  <PassButton
                    cardId={msg.id}
                    name={typeof msg.metadata.contact_name === 'string' ? msg.metadata.contact_name : null}
                    repName={callRepName}
                    onPassed={() => setMessages(prev => prev.filter(m => m.id !== msg.id))}
                  />
                </div>
              )}
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      {deleteMode && (
        <div style={{ padding: '10px 16px', background: 'var(--surface)', borderTop: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
          <span style={{ fontSize: '13px', color: 'var(--muted)' }}>{selected.size} selected</span>
          <button onClick={() => selected.size > 0 && setConfirming(true)} disabled={selected.size === 0}
            style={{ padding: '8px 20px', background: selected.size > 0 ? '#da3633' : 'var(--border)', border: 'none', borderRadius: '6px', color: '#fff', fontWeight: 700, cursor: selected.size > 0 ? 'pointer' : 'not-allowed', fontSize: '13px' }}>
            Delete{selected.size > 0 ? ` (${selected.size})` : ''}
          </button>
        </div>
      )}
    </div>
  );
}
