'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@supabase/supabase-js';
import { getClientTypeOptions } from '@/lib/crmTypes';
import { LEAD_LABELS, NO_ANSWER_NOTE } from '@/lib/leadSignals';
import { loadCallList, type CallListEntry } from '@/lib/callList';
import { ContactTierBadge, FactChip } from './LeadFacts';

interface Contact {
  id: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  lead_score: string | null;
  lead_score_reason: string | null;
  whale_score: number | null;
  whale_tier: string | null;
  lifecycle_stage: string | null;
  lead_source: string | null;
  client_type: string | null;
  owner_id: string | null;
  created_at: string;
  project_stage?: string | null;
  land_status?: string | null;
  financing_status?: string | null;
  budget_range?: string | null;
  timeline?: string | null;
  companies?: { name: string } | null;
}

interface Props {
  contacts: Contact[];
  totalCount: number;
  orgSlug: string;
  crmUrl: string;
  crmKey: string;
  ownerMap?: Record<string, string>;
  users?: { id: string; name: string }[];
}

const LEAD_SCORE_STYLES: Record<string, { bg: string; color: string; label: string }> = {
  hot:    { bg: '#fee2e2', color: '#b91c1c', label: 'Hot' },
  medium: { bg: '#fef9c3', color: '#92400e', label: 'Medium' },
  cold:   { bg: '#dbeafe', color: '#1d4ed8', label: 'Cold' },
};

const LIFECYCLE_STYLES: Record<string, { bg: string; color: string }> = {
  subscriber:    { bg: '#f3f4f6', color: '#6b7280' },
  lead:          { bg: '#dbeafe', color: '#1d4ed8' },
  mql:           { bg: '#e0e7ff', color: '#4338ca' },
  sql:           { bg: '#ede9fe', color: '#7c3aed' },
  customer:      { bg: '#dcfce7', color: '#15803d' },
  former_client: { bg: '#f3f4f6', color: '#6b7280' },
  dead:          { bg: '#f3f4f6', color: '#9ca3af' },
};

function LeadScoreBadge({ score }: { score: string | null }) {
  if (!score) return null;
  const s = LEAD_SCORE_STYLES[score.toLowerCase()] ?? { bg: '#f3f4f6', color: '#6b7280', label: score };
  return (
    <span style={{ padding: '2px 7px', borderRadius: 4, fontSize: 11, fontWeight: 600, background: s.bg, color: s.color }}>{s.label}</span>
  );
}

function WhaleBadge({ tier, score }: { tier: string | null; score: number | null }) {
  if (!tier || (tier !== 'WHALE' && tier !== 'SOLID' && tier !== 'WARM')) return null;
  const styles: Record<string, { bg: string; color: string }> = {
    WHALE: { bg: '#dbeafe', color: '#1d4ed8' },
    SOLID: { bg: '#e0e7ff', color: '#4338ca' },
    WARM:  { bg: '#f3f4f6', color: '#6b7280' },
  };
  const s = styles[tier];
  return (
    <span style={{ padding: '2px 7px', borderRadius: 4, fontSize: 11, fontWeight: 600, background: s.bg, color: s.color, border: `1px solid ${s.color}33` }}>
      🐋 {tier}{score != null ? ` ${score}` : ''}
    </span>
  );
}

function LifecyclePill({ stage }: { stage: string | null }) {
  if (!stage) return null;
  const s = LIFECYCLE_STYLES[stage] ?? { bg: '#f3f4f6', color: '#6b7280' };
  const label = stage.replace('_', ' ').replace(/\b\w/g, c => c.toUpperCase());
  return (
    <span style={{ padding: '2px 8px', borderRadius: 10, fontSize: 11, fontWeight: 500, background: s.bg, color: s.color }}>
      {label}
    </span>
  );
}

const PAGE_SIZE = 50;

/** Columns every list query reads (the server query in page.tsx selects the same ones). */
const CONTACT_COLUMNS = 'id, first_name, last_name, email, phone, lead_score, lead_score_reason, whale_score, whale_tier, lifecycle_stage, lead_source, client_type, owner_id, created_at, project_stage, land_status, financing_status, budget_range, timeline, companies(name)';

/** Rows shown at once when the Call list preset is on */
const CALL_LIST_LIMIT = 25;

// Lead sources without a friendly label keep the plain text the list already showed
const leadSourceText = (source: string): string => LEAD_LABELS.lead_source[source] ?? source.replace(/_/g, ' ');

const fullName = (c: { first_name: string; last_name: string }): string => `${c.first_name} ${c.last_name}`.trim();

function OwnerBadge({ ownerId, ownerMap }: { ownerId: string | null; ownerMap: Record<string, string> }) {
  if (!ownerId) return null;
  const name = ownerMap[ownerId];
  if (!name) return null;
  const first = name.split(' ')[0];
  return (
    <span style={{ padding: '2px 7px', borderRadius: 4, fontSize: 11, fontWeight: 500, background: 'var(--sidebar-bg)', color: 'var(--muted)', border: '1px solid var(--border)' }}>
      👤 {first}
    </span>
  );
}

export default function ContactsClient({ contacts: initialContacts, totalCount, orgSlug, crmUrl, crmKey, ownerMap = {}, users = [] }: Props) {
  const router = useRouter();
  const crm = createClient(crmUrl, crmKey);

  const [search, setSearch] = useState('');
  const [lifecycleFilter, setLifecycleFilter] = useState('');
  const [scoreFilter, setScoreFilter] = useState('');
  const [ownerFilter, setOwnerFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [clientTypeFilter, setClientTypeFilter] = useState('');
  const [page, setPage] = useState(0);
  const [sortField, setSortField] = useState<'first_name' | 'created_at' | 'lead_score' | 'whale_score' | ''>('');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [showCreate, setShowCreate] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newContact, setNewContact] = useState({ first_name: '', last_name: '', phone: '', email: '' });

  // ── Call list preset ──
  const [callListOn, setCallListOn] = useState(false);
  const [callList, setCallList] = useState<CallListEntry[] | null>(null); // null = still loading
  const [callListError, setCallListError] = useState<string | null>(null);
  const [callListBusyId, setCallListBusyId] = useState<string | null>(null);
  const [callListActionError, setCallListActionError] = useState<string | null>(null);
  const [confirmNotInterested, setConfirmNotInterested] = useState<CallListEntry | null>(null);
  // Counts loads so a response that arrives after the preset was switched off is dropped
  const callListRunRef = useRef(0);

  // Server results state — null = use initialContacts
  const [serverResults, setServerResults] = useState<Contact[] | null>(null);
  const [searching, setSearching] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load more — fetches next batch from server when paginating past initial load
  const [allContacts, setAllContacts] = useState<Contact[]>(initialContacts);
  const [loadingMore, setLoadingMore] = useState(false);
  const [allLoaded, setAllLoaded] = useState(initialContacts.length >= totalCount);

  // Server-side query — fires when search OR lifecycleFilter changes
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);

    if (!search.trim() && !lifecycleFilter) {
      setServerResults(null);
      setPage(0);
      return;
    }


    setSearching(true);
    debounceRef.current = setTimeout(async () => {
      let query = crm
        .from('contacts')
        .select(CONTACT_COLUMNS)
        .order('created_at', { ascending: false })
        .limit(1000);

      if (search.trim()) {
        const q = search.trim();
        query = query.or(`first_name.ilike.%${q}%,last_name.ilike.%${q}%,email.ilike.%${q}%,phone.ilike.%${q}%`);
      }

      if (lifecycleFilter) {
        query = query.eq('lifecycle_stage', lifecycleFilter);
      }

      const { data } = await query;
      const normalized = (data ?? []).map((c: any) => ({
        ...c,
        companies: Array.isArray(c.companies) ? (c.companies[0] ?? null) : c.companies,
      }));
      setServerResults(normalized as Contact[]);
      setSearching(false);
      setPage(0);
    }, 300);
  }, [search, lifecycleFilter]);

  // Load more handler
  const loadMore = async () => {
    if (loadingMore || allLoaded) return;
    setLoadingMore(true);
    const { data } = await crm
      .from('contacts')
      .select(CONTACT_COLUMNS)
      .order('created_at', { ascending: false })
      .range(allContacts.length, allContacts.length + 499);
    const normalized = (data ?? []).map((c: any) => ({
      ...c,
      companies: Array.isArray(c.companies) ? (c.companies[0] ?? null) : c.companies,
    }));
    const next = [...allContacts, ...normalized];
    setAllContacts(next as Contact[]);
    if (next.length >= totalCount) setAllLoaded(true);
    setLoadingMore(false);
  };

  const crm2 = createClient(crmUrl, crmKey);

  async function createContact() {
    if (!newContact.first_name.trim() || creating) return;
    setCreating(true);
    const { data } = await crm2.from('contacts').insert({
      first_name: newContact.first_name.trim(),
      last_name: newContact.last_name.trim() || null,
      phone: newContact.phone.trim() || null,
      email: newContact.email.trim() || null,
      created_at: new Date().toISOString(),
    }).select().single();
    setCreating(false);
    if (data) {
      setAllContacts(prev => [data, ...prev]);
      setShowCreate(false);
      setNewContact({ first_name: '', last_name: '', phone: '', email: '' });
    }
  }

  const SCORE_ORDER: Record<string, number> = { hot: 0, medium: 1, cold: 2 };
  function toggleSort(field: typeof sortField) {
    if (sortField === field) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortField(field); setSortDir('asc'); }
  }
  const sIcon = (f: string) => sortField === f ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ' ↕';

  // ── Call list: Strong and Ready leads with no meeting on record that no rep has worked in 5 days ──
  // Reads fresh every time the preset is switched on.
  function showCallList() {
    setCallListOn(true);
    setCallList(null);
    setCallListError(null);
    setCallListActionError(null);
    const run = ++callListRunRef.current;
    loadCallList(crmUrl, crmKey).then(
      rows => { if (run === callListRunRef.current) setCallList(rows); },
      err => {
        if (run !== callListRunRef.current) return;
        setCallListError(err instanceof Error ? err.message : String(err));
        setCallList([]);
      },
    );
  }

  function hideCallList() {
    callListRunRef.current++; // a load still in flight is no longer wanted
    setCallListOn(false);
  }

  function dropFromCallList(id: string) {
    setCallList(prev => (prev ? prev.filter(e => e.id !== id) : prev));
  }

  // Writes a `notes` table row with the content the call-list rule looks for, so the lead
  // leaves the list until the note is 5 days old. The contact page lists these rows under Notes.
  async function markNoAnswer(entry: CallListEntry) {
    if (callListBusyId) return;
    setCallListBusyId(entry.id);
    setCallListActionError(null);
    const { error } = await crm.from('notes').insert({ contact_id: entry.id, content: NO_ANSWER_NOTE });
    setCallListBusyId(null);
    if (error) {
      setCallListActionError(`Couldn't record "no answer" for ${fullName(entry)}: ${error.message}`);
      return;
    }
    dropFromCallList(entry.id);
  }

  // Same update the contact page's Lifecycle dropdown makes
  async function markNotInterested(entry: CallListEntry) {
    if (callListBusyId) return;
    setConfirmNotInterested(null);
    setCallListBusyId(entry.id);
    setCallListActionError(null);
    const { error } = await crm.from('contacts').update({ lifecycle_stage: 'dead' }).eq('id', entry.id);
    setCallListBusyId(null);
    if (error) {
      setCallListActionError(`Couldn't mark ${fullName(entry)} as not interested: ${error.message}`);
      return;
    }
    dropFromCallList(entry.id);
    // Keep the full list in step with the new stage
    const asDead = (c: Contact) => (c.id === entry.id ? { ...c, lifecycle_stage: 'dead' } : c);
    setAllContacts(prev => prev.map(asDead));
    setServerResults(prev => (prev ? prev.map(asDead) : prev));
  }

  const stopRowClick = (e: React.MouseEvent) => e.stopPropagation();
  const openContact = (id: string) => router.push(`/${orgSlug}/crm/contacts/${id}`);
  // Row styles shared by the full list and the call list
  const rowStyle: React.CSSProperties = {
    display: 'flex', flexDirection: 'column',
    padding: '12px 14px', background: 'var(--surface)',
    border: '1px solid var(--border)', borderRadius: 8,
    cursor: 'pointer', gap: 6,
  };
  const nameLinkStyle: React.CSSProperties = { fontWeight: 600, fontSize: 14, color: 'var(--text)', textDecoration: 'none' };

  const callActionStyle: React.CSSProperties = {
    padding: '6px 10px', display: 'inline-flex', alignItems: 'center', gap: 4,
    background: 'var(--sidebar-bg)', border: '1px solid var(--border)', borderRadius: 6,
    color: 'var(--text)', cursor: 'pointer', fontSize: 12, fontWeight: 600,
    textDecoration: 'none', whiteSpace: 'nowrap',
  };
  const callListEmptyStyle: React.CSSProperties = {
    padding: 32, textAlign: 'center', color: 'var(--muted)', fontSize: 14,
    border: '1px solid var(--border)', borderRadius: 8,
  };

  const base = serverResults ?? allContacts;

  // Client-side filters
  const uniqueSources = Array.from(new Set(allContacts.map(c => c.lead_source).filter(Boolean))) as string[];
  const CLIENT_TYPE_OPTIONS = getClientTypeOptions(orgSlug);

  const filtered = base.filter(c => {
    if (scoreFilter && c.lead_score?.toLowerCase() !== scoreFilter) return false;
    if (ownerFilter && c.owner_id !== ownerFilter) return false;
    if (sourceFilter && c.lead_source !== sourceFilter) return false;
    if (clientTypeFilter && c.client_type !== clientTypeFilter) return false;
    return true;
  });

  const sorted = sortField
    ? [...filtered].sort((a, b) => {
        let cmp = 0;
        if (sortField === 'first_name') cmp = (`${a.first_name} ${a.last_name}`).localeCompare(`${b.first_name} ${b.last_name}`);
        if (sortField === 'created_at') cmp = (a.created_at ?? '').localeCompare(b.created_at ?? '');
        if (sortField === 'lead_score') cmp = (SCORE_ORDER[a.lead_score?.toLowerCase() ?? ''] ?? 9) - (SCORE_ORDER[b.lead_score?.toLowerCase() ?? ''] ?? 9);
        if (sortField === 'whale_score') cmp = (b.whale_score ?? -1) - (a.whale_score ?? -1);
        return sortDir === 'asc' ? cmp : -cmp;
      })
    : filtered;

  const paginated = sorted.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const totalPages = Math.ceil(sorted.length / PAGE_SIZE);

  // Call list rows: the search box narrows the list by name, phone or email; at most CALL_LIST_LIMIT show
  const callListQuery = search.trim().toLowerCase();
  const callListRows = (callList ?? [])
    .filter(e => !callListQuery || [e.first_name, e.last_name, e.email, e.phone].filter(Boolean).join(' ').toLowerCase().includes(callListQuery))
    .slice(0, CALL_LIST_LIMIT);
  const callListShowing = callListQuery
    ? `Showing ${callListRows.length} of ${(callList ?? []).length} for "${search.trim()}"`
    : `Showing ${Math.min(callListRows.length, CALL_LIST_LIMIT)} of ${(callList ?? []).length}`;

  const activeFilterCount = [lifecycleFilter, scoreFilter, ownerFilter, sourceFilter, clientTypeFilter, sortField].filter(Boolean).length;

  const pillBtn = (active: boolean): React.CSSProperties => ({
    padding: '5px 11px', borderRadius: 20, fontSize: 12, fontWeight: active ? 600 : 400,
    background: active ? 'var(--accent)' : 'var(--sidebar-bg)',
    color: active ? '#fff' : 'var(--muted)',
    border: active ? '1px solid var(--accent)' : '1px solid var(--border)',
    cursor: 'pointer',
  });

  return (
    <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Sticky header: search + filter button + new contact */}
      <div style={{ position: 'sticky', top: 0, zIndex: 10, background: 'var(--bg, #0f1117)', paddingBottom: 8, marginBottom: -4, display: 'flex', flexDirection: 'column', gap: 8 }}>

        {/* Row 1: search + filters + new */}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <div style={{ position: 'relative', flex: 1 }}>
            <input
              placeholder="Search name, phone, email…"
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(0); }}
              style={{
                width: '100%', boxSizing: 'border-box',
                background: 'var(--sidebar-bg)', border: '1px solid var(--border)',
                borderRadius: 6, color: 'var(--text)', padding: '8px 12px', fontSize: 13,
              }}
            />
            {searching && (
              <span style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', fontSize: 11, color: 'var(--muted)' }}>
                …
              </span>
            )}
          </div>

          {/* Filters button */}
          <button
            onClick={() => setShowFilters(true)}
            style={{
              position: 'relative', display: 'flex', alignItems: 'center', gap: 5,
              padding: '8px 12px', borderRadius: 6, fontSize: 13, fontWeight: activeFilterCount ? 600 : 400,
              background: activeFilterCount ? 'var(--accent)' : 'var(--sidebar-bg)',
              color: activeFilterCount ? '#fff' : 'var(--muted)',
              border: activeFilterCount ? '1px solid var(--accent)' : '1px solid var(--border)',
              cursor: 'pointer', whiteSpace: 'nowrap',
            }}
          >
            ⚙ Filters{activeFilterCount > 0 && (
              <span style={{ background: '#fff', color: 'var(--accent)', borderRadius: 10, fontSize: 10, fontWeight: 700, padding: '0px 5px', lineHeight: '16px' }}>
                {activeFilterCount}
              </span>
            )}
          </button>

          {/* New Contact */}
          <button onClick={() => setShowCreate(true)}
            style={{ padding: '8px 12px', background: 'var(--accent)', border: 'none', borderRadius: 6, color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' }}>
            + New
          </button>
        </div>

        {/* Presets: the full list, or the call list */}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <button style={pillBtn(!callListOn)} onClick={hideCallList}>All contacts</button>
          <button style={pillBtn(callListOn)} onClick={showCallList} aria-pressed={callListOn}>
            ☎ Call list
          </button>
        </div>

        {/* Active filter chips — shown when filters are set (they narrow the full list, not the call list) */}
        {activeFilterCount > 0 && !callListOn && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {lifecycleFilter && (
              <button onClick={() => { setLifecycleFilter(''); setPage(0); }}
                style={{ padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 600, background: 'rgba(99,102,241,0.15)', color: '#818cf8', border: '1px solid rgba(99,102,241,0.3)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                {lifecycleFilter.replace('_',' ').replace(/\b\w/g, c => c.toUpperCase())} ×
              </button>
            )}
            {scoreFilter && (
              <button onClick={() => { setScoreFilter(''); setPage(0); }}
                style={{ padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 600, background: 'rgba(99,102,241,0.15)', color: '#818cf8', border: '1px solid rgba(99,102,241,0.3)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                {scoreFilter.charAt(0).toUpperCase() + scoreFilter.slice(1)} ×
              </button>
            )}
            {ownerFilter && (
              <button onClick={() => { setOwnerFilter(''); setPage(0); }}
                style={{ padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 600, background: 'rgba(99,102,241,0.15)', color: '#818cf8', border: '1px solid rgba(99,102,241,0.3)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                {users.find(u => u.id === ownerFilter)?.name.split(' ')[0] ?? 'Rep'} ×
              </button>
            )}
            {sortField && (
              <button onClick={() => { setSortField(''); setPage(0); }}
                style={{ padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 600, background: 'rgba(99,102,241,0.15)', color: '#818cf8', border: '1px solid rgba(99,102,241,0.3)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                Sort: {sortField === 'first_name' ? 'Name' : sortField === 'created_at' ? 'Date' : sortField === 'lead_score' ? 'Score' : 'Whale'} {sortDir === 'asc' ? '↑' : '↓'} ×
              </button>
            )}
            <button onClick={() => { setLifecycleFilter(''); setScoreFilter(''); setOwnerFilter(''); setSourceFilter(''); setClientTypeFilter(''); setSortField(''); setPage(0); }}
              style={{ padding: '3px 8px', borderRadius: 12, fontSize: 11, color: 'var(--muted)', background: 'none', border: '1px solid var(--border)', cursor: 'pointer' }}>
              Clear all
            </button>
          </div>
        )}

        {/* Count */}
        {!callListOn && (
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>
            {search
              ? `${sorted.length} result${sorted.length !== 1 ? 's' : ''} for "${search}"`
              : `Showing ${allContacts.length.toLocaleString()} of ${totalCount.toLocaleString()} contacts`}
          </div>
        )}
      </div>{/* end sticky header */}

      {/* Filter Drawer */}
      {showFilters && (
        <>
          {/* Backdrop */}
          <div
            onClick={() => setShowFilters(false)}
            style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 200 }}
          />
          {/* Sheet */}
          <div style={{
            position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 201,
            background: 'var(--surface)', borderTop: '1px solid var(--border)',
            borderRadius: '16px 16px 0 0',
            padding: '0 20px 32px',
            maxHeight: '80vh', overflowY: 'auto',
          }}>
            {/* Handle */}
            <div style={{ display: 'flex', justifyContent: 'center', padding: '12px 0 8px' }}>
              <div style={{ width: 36, height: 4, borderRadius: 2, background: 'var(--border)' }} />
            </div>

            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
              <span style={{ fontWeight: 700, fontSize: 16, color: 'var(--text)' }}>Filters</span>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                {activeFilterCount > 0 && (
                  <button
                    onClick={() => { setLifecycleFilter(''); setScoreFilter(''); setOwnerFilter(''); setSourceFilter(''); setClientTypeFilter(''); setSortField(''); setPage(0); }}
                    style={{ fontSize: 12, color: 'var(--muted)', background: 'none', border: 'none', cursor: 'pointer' }}>
                    Clear all
                  </button>
                )}
                <button onClick={() => setShowFilters(false)}
                  style={{ fontSize: 18, color: 'var(--muted)', background: 'none', border: 'none', cursor: 'pointer', lineHeight: 1 }}>×</button>
              </div>
            </div>

            {/* Stage */}
            <div style={{ marginBottom: 20 }}>
              <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: 8 }}>Stage</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button style={pillBtn(!lifecycleFilter)} onClick={() => { setLifecycleFilter(''); setPage(0); }}>All</button>
                {['subscriber','lead','mql','sql','customer','former_client','dead'].map(s => (
                  <button key={s} style={pillBtn(lifecycleFilter === s)} onClick={() => { setLifecycleFilter(lifecycleFilter === s ? '' : s); setPage(0); }}>
                    {s.replace('_',' ').replace(/\b\w/g, c => c.toUpperCase())}
                  </button>
                ))}
              </div>
            </div>

            {/* Lead Score */}
            <div style={{ marginBottom: 20 }}>
              <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: 8 }}>Lead Score</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button style={pillBtn(!scoreFilter)} onClick={() => { setScoreFilter(''); setPage(0); }}>All</button>
                {['hot','medium','cold'].map(s => (
                  <button key={s} style={pillBtn(scoreFilter === s)} onClick={() => { setScoreFilter(s); setPage(0); }}>
                    {s.charAt(0).toUpperCase() + s.slice(1)}
                  </button>
                ))}
              </div>
            </div>

            {/* Owner */}
            {users.length > 0 && (
              <div style={{ marginBottom: 20 }}>
                <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: 8 }}>Rep</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button style={pillBtn(!ownerFilter)} onClick={() => { setOwnerFilter(''); setPage(0); }}>All</button>
                  {users.map(u => (
                    <button key={u.id} style={pillBtn(ownerFilter === u.id)} onClick={() => { setOwnerFilter(ownerFilter === u.id ? '' : u.id); setPage(0); }}>
                      {u.name.split(' ')[0]}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Lead Source */}
            {uniqueSources.length > 0 && (
              <div style={{ marginBottom: 20 }}>
                <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: 8 }}>Lead Source</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button style={pillBtn(!sourceFilter)} onClick={() => { setSourceFilter(''); setPage(0); }}>All</button>
                  {uniqueSources.map(s => (
                    <button key={s} style={pillBtn(sourceFilter === s)} onClick={() => { setSourceFilter(sourceFilter === s ? '' : s); setPage(0); }}>
                      {leadSourceText(s)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Sort */}
            <div style={{ marginBottom: 8 }}>
              <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: 8 }}>Sort</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {([['first_name','Name'],['created_at','Date'],['lead_score','Score'],['whale_score','Whale']] as [typeof sortField, string][]).map(([f,l]) => (
                  <button key={f} onClick={() => { toggleSort(f as typeof sortField); setPage(0); }}
                    style={{ ...pillBtn(sortField === f), display: 'flex', alignItems: 'center', gap: 4 }}>
                    {l} {sortField === f ? (sortDir === 'asc' ? '↑' : '↓') : ''}
                  </button>
                ))}
              </div>
            </div>

            {/* Apply button */}
            <button
              onClick={() => setShowFilters(false)}
              style={{ marginTop: 16, width: '100%', padding: '12px', background: 'var(--accent)', border: 'none', borderRadius: 8, color: '#fff', fontSize: 15, fontWeight: 700, cursor: 'pointer' }}>
              Apply Filters
            </button>
          </div>
        </>
      )}

      {/* Not interested — confirm before setting the lifecycle stage to dead */}
      {confirmNotInterested && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setConfirmNotInterested(null)}>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 24, width: 'min(360px, calc(100vw - 32px))', display: 'flex', flexDirection: 'column', gap: 12 }}
            onClick={e => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--text)' }}>Not interested</div>
            <div style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.5 }}>
              Mark <strong style={{ color: 'var(--text)' }}>{fullName(confirmNotInterested)}</strong> as not interested? Their lifecycle stage will be set to Dead and they will leave the call list.
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => setConfirmNotInterested(null)}
                style={{ padding: '8px 16px', background: 'none', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--muted)', cursor: 'pointer', fontSize: 13 }}>Cancel</button>
              <button onClick={() => markNotInterested(confirmNotInterested)} disabled={callListBusyId != null}
                style={{ padding: '8px 16px', background: '#ef4444', border: 'none', borderRadius: 6, color: '#fff', fontWeight: 600, cursor: 'pointer', fontSize: 13, opacity: callListBusyId != null ? 0.5 : 1 }}>
                {callListBusyId != null ? 'Saving…' : 'Not interested'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Contact Modal */}
      {showCreate && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setShowCreate(false)}>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 24, width: 360, display: 'flex', flexDirection: 'column', gap: 12 }}
            onClick={e => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--text)' }}>New Contact</div>
            {(['first_name','last_name','phone','email'] as const).map(f => (
              <input key={f} placeholder={f.replace('_',' ').replace(/\b\w/g,c=>c.toUpperCase())}
                value={newContact[f]} onChange={e => setNewContact(p => ({...p,[f]:e.target.value}))}
                style={{ background: 'var(--sidebar-bg)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '8px 12px', fontSize: 13, width: '100%', boxSizing: 'border-box' as const }} />
            ))}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => setShowCreate(false)} style={{ padding: '8px 16px', background: 'none', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--muted)', cursor: 'pointer', fontSize: 13 }}>Cancel</button>
              <button onClick={createContact} disabled={!newContact.first_name.trim() || creating}
                style={{ padding: '8px 16px', background: 'var(--accent)', border: 'none', borderRadius: 6, color: '#fff', fontWeight: 600, cursor: 'pointer', fontSize: 13, opacity: !newContact.first_name.trim() || creating ? 0.5 : 1 }}>
                {creating ? 'Creating…' : 'Create Contact'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* List */}
      {callListOn ? (
        callList == null ? (
          <div style={callListEmptyStyle}>Loading call list…</div>
        ) : callListError ? (
          <div style={{ ...callListEmptyStyle, color: '#f87171' }}>{"Couldn't load the call list: "}{callListError}</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12, color: 'var(--muted)', display: 'flex', flexDirection: 'column', gap: 2 }}>
              {(callList ?? []).length > 0 && <span>{callListShowing}</span>}
              <span>Strong and Ready leads with no meeting booked and no call, rep text or no-answer note in the last 5 days.</span>
            </div>
            {callListActionError && (
              <div role="alert" style={{ fontSize: 12, color: '#f87171', padding: '8px 12px', background: '#ef444415', border: '1px solid #ef444433', borderRadius: 6 }}>
                ⚠️ {callListActionError}
              </div>
            )}
            {callListRows.length === 0 ? (
              <div style={callListEmptyStyle}>
                {callListQuery ? 'No one on the call list matches that search.' : 'Nobody to call right now.'}
              </div>
            ) : callListRows.map(e => {
              const busy = callListBusyId === e.id;
              const added = e.ageDays != null ? `${e.ageDays}d old` : '';
              return (
                <div key={e.id} className="contact-list-row" onClick={() => openContact(e.id)} style={{ ...rowStyle, gap: 8 }}>
                  {/* Top row: name + lifecycle */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <Link href={`/${orgSlug}/crm/contacts/${e.id}`} onClick={stopRowClick} className="contact-row-name" style={nameLinkStyle}>
                        {fullName(e)}
                      </Link>
                      <div className="contact-row-meta" style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {e.phone && <span>{e.phone}</span>}
                        {e.email && <span>{e.email}</span>}
                        {added && <span>{added}</span>}
                        {e.lead_source && (
                          <span style={{ color: '#60a5fa', fontSize: 11, fontWeight: 600, background: 'rgba(96,165,250,0.12)', border: '1px solid rgba(96,165,250,0.3)', borderRadius: 4, padding: '1px 6px', letterSpacing: '0.02em' }}>
                            {leadSourceText(e.lead_source)}
                          </span>
                        )}
                      </div>
                    </div>
                    <LifecyclePill stage={e.lifecycle_stage} />
                  </div>
                  {/* Badge row */}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <LeadScoreBadge score={e.lead_score} />
                    <ContactTierBadge contact={e} />
                    <WhaleBadge tier={e.whale_tier} score={e.whale_score} />
                    <OwnerBadge ownerId={e.owner_id} ownerMap={ownerMap} />
                  </div>
                  {/* The facts that earned the tier */}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {e.signals.map(sig => <FactChip key={sig.key} value={sig.label} />)}
                  </div>
                  {/* Actions */}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    {e.phone && (
                      <a href={`tel:${e.phone}`} className="call-list-action" style={callActionStyle} onClick={stopRowClick}>📞 Call</a>
                    )}
                    {e.phone && (
                      <a href={`sms:${e.phone}`} className="call-list-action" style={callActionStyle} onClick={stopRowClick}>💬 Text</a>
                    )}
                    <button className="call-list-action" style={callActionStyle} onClick={e2 => { e2.stopPropagation(); openContact(e.id); }}>
                      Open
                    </button>
                    <button className="call-list-action" style={{ ...callActionStyle, opacity: callListBusyId != null ? 0.5 : 1 }} disabled={callListBusyId != null}
                      onClick={e2 => { e2.stopPropagation(); markNoAnswer(e); }}>
                      {busy ? 'Saving…' : 'No answer'}
                    </button>
                    <button className="call-list-action" style={{ ...callActionStyle, color: '#f87171', borderColor: '#ef444455', opacity: callListBusyId != null ? 0.5 : 1 }} disabled={callListBusyId != null}
                      onClick={e2 => { e2.stopPropagation(); setConfirmNotInterested(e); }}>
                      Not interested
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : paginated.length === 0 ? (
        <div style={{ padding: 32, textAlign: 'center', color: 'var(--muted)', fontSize: 14, border: '1px solid var(--border)', borderRadius: 8 }}>
          {searching ? 'Searching…' : 'No contacts found.'}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {paginated.map(c => (
            <div
              key={c.id}
              className="contact-list-row"
              onClick={() => openContact(c.id)}
              style={rowStyle}
              onMouseEnter={e => (e.currentTarget.style.background = 'rgba(255,255,255,0.04)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'var(--surface)')}
            >
              {/* Top row: name + lifecycle */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Link href={`/${orgSlug}/crm/contacts/${c.id}`} onClick={stopRowClick} className="contact-row-name" style={nameLinkStyle}>
                    {c.first_name} {c.last_name}
                  </Link>
                  <div className="contact-row-meta" style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {c.phone && <span>{c.phone}</span>}
                    {c.email && <span>{c.email}</span>}
                    {c.companies?.name && <span style={{ color: 'var(--accent)', opacity: 0.8 }}>{c.companies.name}</span>}
                    {c.lead_source && (
                      <span style={{ color: '#60a5fa', fontSize: 11, fontWeight: 600, background: 'rgba(96,165,250,0.12)', border: '1px solid rgba(96,165,250,0.3)', borderRadius: 4, padding: '1px 6px', letterSpacing: '0.02em' }}>
                        {leadSourceText(c.lead_source)}
                      </span>
                    )}
                  </div>
                </div>
                <LifecyclePill stage={c.lifecycle_stage} />
              </div>
              {/* Badge row: spreads horizontally */}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <LeadScoreBadge score={c.lead_score} />
                <ContactTierBadge contact={c} />
                <WhaleBadge tier={c.whale_tier} score={c.whale_score} />
                <OwnerBadge ownerId={c.owner_id} ownerMap={ownerMap} />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Pagination */}
      {!callListOn && totalPages > 1 && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>{page + 1} / {totalPages}</span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              onClick={() => setPage(p => Math.max(0, p - 1))}
              disabled={page === 0}
              style={{ padding: '6px 14px', background: 'var(--sidebar-bg)', border: '1px solid var(--border)', borderRadius: 6, color: page === 0 ? 'var(--muted)' : 'var(--text)', cursor: page === 0 ? 'default' : 'pointer', fontSize: 13 }}
            >
              ← Prev
            </button>
            <button
              onClick={() => {
                if (page >= totalPages - 1 && !allLoaded) {
                  loadMore().then(() => setPage(p => p + 1));
                } else {
                  setPage(p => Math.min(totalPages - 1, p + 1));
                }
              }}
              disabled={page >= totalPages - 1 && allLoaded}
              style={{ padding: '6px 14px', background: 'var(--sidebar-bg)', border: '1px solid var(--border)', borderRadius: 6, color: (page >= totalPages - 1 && allLoaded) ? 'var(--muted)' : 'var(--text)', cursor: (page >= totalPages - 1 && allLoaded) ? 'default' : 'pointer', fontSize: 13 }}
            >
              {loadingMore ? 'Loading…' : 'Next →'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
