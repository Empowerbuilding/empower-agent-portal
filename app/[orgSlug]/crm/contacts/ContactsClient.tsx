'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@supabase/supabase-js';
import { getClientTypeOptions } from '@/lib/crmTypes';
import { contactIdsWithFinishedConcierge, leadSourceText, tierChangesWithCalculatorMessage, tierChangesWithConcierge } from '@/lib/leadSignals';
import { loadCalculatorMessageIds, loadConciergeNotes } from '@/lib/callList';
import { ContactTierBadge } from './LeadFacts';
import { LeadScoreBadge, LifecyclePill, OwnerBadge, WhaleBadge } from './ContactBadges';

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
  /** Set by the server for the first page when the contact finished a Design Concierge */
  design_concierge?: boolean | null;
  /** Estimated value of the lead's current home, when a property record is on file */
  attom_avm_value?: number | null;
  /** Set by the server for the first page when the contact left a message in the cost calculator */
  calculator_message?: boolean | null;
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
  /** False when this organisation's CRM has no lead-fact columns: no tier badge, and list queries skip them */
  tierColumns?: boolean;
  /** Contacts on the first page that finished a Design Concierge (the tier badge counts it) */
  designConciergeIds?: string[];
  /** False when the server could not read the Design Concierge notes for the first page */
  designConciergeLoaded?: boolean;
  /** Contacts on the first page that left a message in the cost calculator (it can lift the tier) */
  calculatorMessageIds?: string[];
  /** False when the server could not read the calculator messages for the first page */
  calculatorMessageLoaded?: boolean;
}

const PAGE_SIZE = 50;

// Columns every list query reads (the server query in page.tsx builds the same two lists).
const LIST_COLUMNS = 'id, first_name, last_name, email, phone, lead_score, lead_score_reason, whale_score, whale_tier, lifecycle_stage, lead_source, client_type, owner_id, created_at';
const FACT_COLUMNS = 'project_stage, land_status, financing_status, budget_range, timeline, attom_avm_value';
const CONTACT_COLUMNS = `${LIST_COLUMNS}, ${FACT_COLUMNS}, companies(name)`;
const CONTACT_COLUMNS_WITHOUT_FACTS = `${LIST_COLUMNS}, companies(name)`;

export default function ContactsClient({ contacts: initialContacts, totalCount, orgSlug, crmUrl, crmKey, ownerMap = {}, users = [], tierColumns = true, designConciergeIds = [], designConciergeLoaded = true, calculatorMessageIds = [], calculatorMessageLoaded = true }: Props) {
  const router = useRouter();
  const crm = createClient(crmUrl, crmKey);
  const contactColumns = tierColumns ? CONTACT_COLUMNS : CONTACT_COLUMNS_WITHOUT_FACTS;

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

  // Server results state — null = use initialContacts
  const [serverResults, setServerResults] = useState<Contact[] | null>(null);
  const [searching, setSearching] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Two facts need a lookup by contact id before the tier badge here can match
  // the Call list and the contact page: a finished Design Concierge (a buying
  // signal) and a message left in the cost calculator (a booster). After every
  // refetch the contacts whose tier each one could change are read, the same way
  // lib/callList reads them. What has been read is kept for the life of the page.
  const [conciergeIds, setConciergeIds] = useState<Set<string>>(() => new Set(designConciergeIds));
  const [calculatorIds, setCalculatorIds] = useState<Set<string>>(() => new Set(calculatorMessageIds));
  // Contact id → what was read, for every contact whose rows were read
  const [read] = useState(() => {
    const concierge = new Map<string, boolean>();
    const calculator = new Map<string, boolean>();
    if (designConciergeLoaded) {
      for (const c of initialContacts) concierge.set(c.id, designConciergeIds.includes(c.id));
    }
    if (calculatorMessageLoaded) {
      for (const c of initialContacts) calculator.set(c.id, calculatorMessageIds.includes(c.id));
    }
    return { concierge, calculator };
  });

  // Never rejects: on a failed read the contacts stay unread and the next refetch tries again
  async function readFact(kind: 'concierge' | 'calculator', contacts: Contact[]): Promise<Set<string>> {
    if (!tierColumns) return new Set();
    const known = read[kind];
    const ids = contacts
      .filter(c => !known.has(c.id) && (kind === 'concierge' ? tierChangesWithConcierge(c) : tierChangesWithCalculatorMessage(c)))
      .map(c => c.id);
    if (ids.length === 0) return new Set();
    for (const id of ids) known.set(id, false);
    try {
      const found = kind === 'concierge'
        ? contactIdsWithFinishedConcierge(await loadConciergeNotes(crm, ids))
        : await loadCalculatorMessageIds(crm, ids);
      for (const id of ids) known.set(id, found.has(id));
      return found;
    } catch (err) {
      for (const id of ids) known.delete(id);
      console.error(kind === 'concierge' ? 'Design Concierge lookup failed:' : 'Calculator-message lookup failed:', err);
      return new Set();
    }
  }

  // Shows what was read once it has been read
  function lookupFacts(contacts: Contact[]) {
    readFact('calculator', contacts).then(found => {
      if (found.size > 0) setCalculatorIds(prev => new Set([...prev, ...found]));
    });
    // The Design Concierge check is made without the calculator message. That can
    // only read one contact too many, never one too few: the message can lift a
    // tier, and a lift never makes the Design Concierge matter less.
    readFact('concierge', contacts).then(found => {
      if (found.size > 0) setConciergeIds(prev => new Set([...prev, ...found]));
    });
  }

  // The first page, when the server could not read these rows
  useEffect(() => {
    if (designConciergeLoaded && calculatorMessageLoaded) return;
    lookupFacts(initialContacts);
  }, []);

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
        .select(contactColumns)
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
      // The tier badge counts a finished Design Concierge and a calculator message
      lookupFacts(normalized as Contact[]);
    }, 300);
  }, [search, lifecycleFilter, contactColumns]);

  // Load more handler
  const loadMore = async () => {
    if (loadingMore || allLoaded) return;
    setLoadingMore(true);
    const { data } = await crm
      .from('contacts')
      .select(contactColumns)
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
    // The tier badge counts a finished Design Concierge and a calculator message
    lookupFacts(normalized as Contact[]);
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

  const stopRowClick = (e: React.MouseEvent) => e.stopPropagation();
  const openContact = (id: string) => router.push(`/${orgSlug}/crm/contacts/${id}`);
  const rowStyle: React.CSSProperties = {
    display: 'flex', flexDirection: 'column',
    padding: '12px 14px', background: 'var(--surface)',
    border: '1px solid var(--border)', borderRadius: 8,
    cursor: 'pointer', gap: 6,
  };
  const nameLinkStyle: React.CSSProperties = { fontWeight: 600, fontSize: 14, color: 'var(--text)', textDecoration: 'none' };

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

        {/* Shortcut to the Call list section (its own CRM tab). Only for CRMs with the
            lead-fact columns the Call list reads; the others have no Call list tab. */}
        {tierColumns && (
          <div>
            <Link href={`/${orgSlug}/crm/call-list`} className="call-list-link"
              style={{ ...pillBtn(false), display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>
              ☎ Call list
            </Link>
          </div>
        )}

        {/* Active filter chips — shown when filters are set */}
        {activeFilterCount > 0 && (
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
        <div style={{ fontSize: 12, color: 'var(--muted)' }}>
          {search
            ? `${sorted.length} result${sorted.length !== 1 ? 's' : ''} for "${search}"`
            : `Showing ${allContacts.length.toLocaleString()} of ${totalCount.toLocaleString()} contacts`}
        </div>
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
      {paginated.length === 0 ? (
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
                {tierColumns && <ContactTierBadge contact={{ ...c, design_concierge: conciergeIds.has(c.id), calculator_message: calculatorIds.has(c.id) }} />}
                <WhaleBadge tier={c.whale_tier} score={c.whale_score} />
                <OwnerBadge ownerId={c.owner_id} ownerMap={ownerMap} />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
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
