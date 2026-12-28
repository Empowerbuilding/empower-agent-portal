'use client';
export const dynamic = 'force-dynamic';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import ImageLightbox from '@/components/ui/ImageLightbox';

type RenderStatus = 'pending_review' | 'approved' | 'revision' | 'in_use';

// The whole library (tab "All Renders"): every account of the Render Studio, Cloudinary and the
// catalog cards. Shapes come from /api/renders/library (lib/render-library.ts).
type LibraryKind = 'picture' | 'video' | 'concept_card';
type LibrarySource = { ok: boolean; count: number; rows?: number; error?: string };
type LibraryRow = {
  id: string;
  kind: LibraryKind;
  url: string;
  thumb?: string;
  source: string;
  type: string | null;
  account: string;
  title: string;
  prompt: string | null;
  favorite: boolean;
  /** Marked "Marketing ready": the ones Esry takes for ads and posts. */
  ready: boolean;
  created_at: string;
};
type LibraryCounts = Record<LibraryKind, number> & { total: number };
type LibraryReply = {
  ok: true;
  counts: LibraryCounts;
  // Of the items marked "Marketing ready", by kind.
  ready_counts: LibraryCounts;
  sources: Record<string, LibrarySource>;
  total: number;
  items: LibraryRow[];
};
const ALL_PAGE = 200;
const KIND_LABELS: Record<LibraryKind, string> = { picture: 'Pictures', video: 'Videos', concept_card: 'Concept cards' };

interface RenderItem {
  id: string;
  image_url: string;
  created_by: string;
  plan_name: string | null;
  client_name: string | null;
  status: RenderStatus;
  marketing_approved: boolean;
  channel_id: string | null;
  created_at: string;
}

const STATUS_META: Record<RenderStatus, { label: string; bg: string; color: string }> = {
  pending_review: { label: 'Pending Review', bg: 'rgba(234,179,8,0.15)', color: '#eab308' },
  approved:       { label: 'Approved',       bg: 'rgba(34,197,94,0.15)',  color: '#22c55e' },
  revision:       { label: 'Needs Revision', bg: 'rgba(249,115,22,0.15)', color: '#f97316' },
  in_use:         { label: 'In Use',          bg: 'rgba(76,139,240,0.15)', color: '#4c8bf0' },
};

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export default function GalleryPage() {
  const params = useParams();
  const orgSlug = params.orgSlug as string;
  const supabase = createClient();

  const [currentUser, setCurrentUser] = useState<any>(null);
  const [featureAllowed, setFeatureAllowed] = useState<boolean | null>(null);
  const [orgId, setOrgId] = useState<string | null>(null);
  const [renders, setRenders] = useState<RenderItem[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters
  const [statusFilter, setStatusFilter] = useState<RenderStatus | 'all'>('all');
  const [marketingOnly, setMarketingOnly] = useState(false);
  const [search, setSearch] = useState('');

  // The list of submitted renders with its review statuses is what the other logins see.
  const [activeTab, setActiveTab] = useState<'submitted' | 'all'>('submitted');
  // Mitchell and Michael get the whole gallery in two tabs ( Mitch, 2026-12-27, 10:38 PM: "all
  // that we need is to be able to mark the images we like in that gallery as marketing ready ...
  // all the other tabs other than marketing ready ... arent really needed" ):
  //   All renders — everything, with a "Marketing ready" button on each item;
  //   Marketing ready — only what was marked, and the list Esry takes from.
  const [libTab, setLibTab] = useState<'all' | 'ready'>('all');
  const [allRenders, setAllRenders] = useState<LibraryRow[]>([]);
  const [allRendersLoading, setAllRendersLoading] = useState(false);
  // What the library holds in all (counts on the kind chips), how many the filter leaves, and why
  // a source is missing when one is.
  const [allKind, setAllKind] = useState<'all' | LibraryKind>('all');
  const [allTotal, setAllTotal] = useState(0);
  const [allCounts, setAllCounts] = useState<LibraryCounts | null>(null);
  const [allReadyCounts, setAllReadyCounts] = useState<LibraryCounts | null>(null);
  const [marking, setMarking] = useState<string | null>(null);
  const [allSources, setAllSources] = useState<LibraryReply['sources'] | null>(null);
  const [allError, setAllError] = useState<string | null>(null);
  const allRendersRef = useRef<LibraryRow[]>([]);
  const canSeeAllRenders = currentUser?.name === 'Mitchell' || currentUser?.name === 'Michael';

  // Lightbox
  const [lightbox, setLightbox] = useState<string | null>(null);

  // QA modal
  const [qaTarget, setQaTarget] = useState<RenderItem | null>(null);
  const [qaStatus, setQaStatus] = useState<RenderStatus>('approved');
  const [savingQa, setSavingQa] = useState(false);

  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);
  const showToast = (msg: string, ok = true) => { setToast({ msg, ok }); setTimeout(() => setToast(null), 3000); };

  // Init
  useEffect(() => {
    const init = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { data: org } = await supabase.from('organizations').select('id, features').eq('slug', orgSlug).single();
      if (!org) return;
      const allowed = Array.isArray(org.features) && org.features.includes('gallery');
      setFeatureAllowed(allowed);
      if (!allowed) return;
      setOrgId(org.id);
      const { data: pu } = await supabase.from('portal_users').select('*').eq('supabase_auth_id', user.id).eq('org_id', org.id).single();
      if (pu) setCurrentUser(pu);
    };
    init();
  }, [orgSlug]);

  // background=true skips the loading spinner — used for silent refreshes
  const loadRenders = useCallback(async (background = false) => {
    if (!orgId || !currentUser) return;
    if (!background) setLoading(true);
    try {
      let query = supabase
        .from('render_gallery')
        .select('*')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false });

      // Contractors only see their own
      if (currentUser.role === 'contractor') {
        query = query.eq('created_by', currentUser.name);
      }

      const { data, error } = await query;
      if (error) throw error;
      setRenders(data ?? []);
    } finally {
      if (!background) setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, currentUser]);

  // One page of the library. `append` adds a page to what is there ("Show more"); a silent
  // refresh asks again for as many as are on screen, so a list that was made longer stays long.
  const loadAllRenders = useCallback(async (background = false, append = false) => {
    if (!orgId) return;
    const shown = allRendersRef.current.length;
    if (append) setAllRendersLoading(true);
    else if (!background) setAllRendersLoading(true);
    // Only the newest request may fill the page: an older answer that arrives late (a refresh
    // that started before a mark was saved) would put the page back as it was.
    const seq = ++loadSeqRef.current;
    try {
      const offset = append ? shown : 0;
      const limit = append ? ALL_PAGE : Math.min(2000, Math.max(ALL_PAGE, shown));
      const r = await fetch(`/api/renders/library?orgId=${orgId}&limit=${limit}&offset=${offset}${allKind !== 'all' ? `&kind=${allKind}` : ''}${libTab === 'ready' ? '&ready=1' : ''}`);
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || `The gallery answered ${r.status}`);
      if (seq !== loadSeqRef.current) return;
      const reply = d as LibraryReply;
      setAllRenders(prev => (append ? [...prev, ...reply.items] : reply.items));
      setAllTotal(reply.total);
      setAllCounts(reply.counts);
      setAllReadyCounts(reply.ready_counts);
      setAllSources(reply.sources);
      setAllError(null);
    } catch (e: any) {
      // keep existing data on failed background refresh
      if (!background) setAllError(e.message || 'The gallery could not be read');
    } finally {
      if ((append || !background) && seq === loadSeqRef.current) setAllRendersLoading(false);
    }
  }, [orgId, allKind, libTab]);

  useEffect(() => { allRendersRef.current = allRenders; }, [allRenders]);
  const loadSeqRef = useRef(0);

  useEffect(() => { loadRenders(); }, [loadRenders]);

  // Refetch "all renders" every time the tab is activated — spinner only on first load
  const allLoadedOnce = useRef(false);
  // The kind of the last load: a new kind starts the list over, with the spinner.
  const lastKindRef = useRef<'all' | LibraryKind>('all');
  const lastTabRef = useRef<'all' | 'ready'>('all');
  useEffect(() => {
    if (!canSeeAllRenders || !orgId) return;
    const changed = lastKindRef.current !== allKind || lastTabRef.current !== libTab;
    lastKindRef.current = allKind;
    lastTabRef.current = libTab;
    if (changed) setAllRenders([]);
    loadAllRenders(allLoadedOnce.current && !changed);
    allLoadedOnce.current = true;
  }, [canSeeAllRenders, orgId, allKind, libTab, loadAllRenders]);

  // Mark one item "Marketing ready", or take the mark back. The button changes at once; if the
  // mark was not saved it changes back and says so.
  const toggleReady = async (r: LibraryRow) => {
    if (!orgId || marking) return;
    const next = !r.ready;
    setMarking(r.id);
    setAllRenders(prev => prev.map(x => (x.id === r.id ? { ...x, ready: next } : x)));
    try {
      const res = await fetch('/api/renders/ready', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: r.id, ready: next, orgId }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) throw new Error(d?.error || d?.detail || `The gallery answered ${res.status}`);
      showToast(next ? '📣 Marked as marketing ready' : 'Removed from marketing ready');
      // The counts and the Marketing ready tab follow the saved mark.
      loadAllRenders(true);
    } catch (e: any) {
      setAllRenders(prev => prev.map(x => (x.id === r.id ? { ...x, ready: !next } : x)));
      showToast(e.message || 'The mark could not be saved', false);
    } finally {
      setMarking(null);
    }
  };

  // Live updates: poll every 30s while visible + refetch when tab regains visibility
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      if (canSeeAllRenders) loadAllRenders(true);
      else loadRenders(true);
    };
    const interval = setInterval(refresh, 30000);
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [canSeeAllRenders, loadAllRenders, loadRenders]);

  // Instant push updates — no waiting on the 30s poll:
  // 1. broadcast ping 'render-updates' fired by a DB trigger in the render tool
  //    the moment a new render row is created → refresh the All tab live
  // 2. postgres_changes on render_gallery → refresh the Submitted tab live
  const canSeeAllRef = useRef(false);
  useEffect(() => { canSeeAllRef.current = canSeeAllRenders; }, [canSeeAllRenders]);
  const pingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!orgId) return;
    const onPing = () => {
      // trailing debounce — burst of renders collapses into one refetch
      if (pingTimer.current) clearTimeout(pingTimer.current);
      pingTimer.current = setTimeout(() => {
        pingTimer.current = null;
        // Only refresh live when the All tab is open — tab activation already refetches
        if (canSeeAllRef.current) loadAllRenders(true);
      }, 1000);
    };
    const sub = supabase
      .channel('render-updates')
      .on('broadcast', { event: 'new_render' }, onPing)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'render_gallery', filter: `org_id=eq.${orgId}` },
        () => loadRenders(true))
      .subscribe();
    return () => {
      if (pingTimer.current) clearTimeout(pingTimer.current);
      supabase.removeChannel(sub);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, canSeeAllRenders, loadAllRenders, loadRenders]);

  // A source that could not be read is named on the page, so a missing part is seen and not guessed.
  const LIBRARY_SOURCE_LABELS: Record<string, string> = {
    renders: 'the Render Studio table',
    cloudinary_videos: 'the Cloudinary videos',
    cloudinary_cards: 'the Cloudinary concept cards',
    catalog_cards: 'the catalog concept cards',
    marketing_ready: 'the marketing-ready marks',
  };
  const allBrokenSources = Object.entries(allSources ?? {})
    .filter(([, status]) => !status.ok)
    .map(([name, status]) => `${LIBRARY_SOURCE_LABELS[name] ?? name} (${status.error})`);

  const isInternal = currentUser && currentUser.role !== 'contractor';
  const canQA = isInternal;
  const canToggleMarketing = currentUser?.role === 'owner' || currentUser?.role === 'admin' || currentUser?.name === 'Esry';

  const handleSubmitForApproval = async (render: RenderItem) => {
    try {
      const { error } = await supabase
        .from('render_gallery')
        .update({ status: 'pending_review' })
        .eq('id', render.id)
        .eq('org_id', orgId!);
      if (error) throw error;
      showToast('Submitted for review ✅');
      loadRenders();
    } catch (e: any) {
      showToast(e.message, false);
    }
  };

  const filtered = renders.filter(r => {
    if (statusFilter !== 'all' && r.status !== statusFilter) return false;
    if (marketingOnly && !r.marketing_approved) return false;
    if (search) {
      const q = search.toLowerCase();
      if (!r.plan_name?.toLowerCase().includes(q) && !r.client_name?.toLowerCase().includes(q) && !r.created_by?.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const handleQaSave = async () => {
    if (!qaTarget || !orgId) return;
    setSavingQa(true);
    try {
      const { error } = await supabase
        .from('render_gallery')
        .update({ status: qaStatus })
        .eq('id', qaTarget.id)
        .eq('org_id', orgId);
      if (error) throw error;
      showToast('Status updated');
      setQaTarget(null);
      loadRenders();
    } catch (e: any) {
      showToast(e.message, false);
    } finally {
      setSavingQa(false);
    }
  };

  const toggleMarketing = async (render: RenderItem) => {
    try {
      const { error } = await supabase
        .from('render_gallery')
        .update({ marketing_approved: !render.marketing_approved })
        .eq('id', render.id)
        .eq('org_id', orgId!);
      if (error) throw error;
      showToast(render.marketing_approved ? 'Removed from marketing' : '✅ Marked as marketing-approved');
      loadRenders();
    } catch (e: any) {
      showToast(e.message, false);
    }
  };

  if (featureAllowed === false) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '60vh', color: 'var(--muted, #888)', fontSize: 14 }}>
        Render Gallery is not enabled for this organization.
      </div>
    );
  }

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', background: 'var(--bg)', minHeight: 0, overflow: 'hidden' }}>

      {toast && (
        <div style={{ position: 'fixed', top: 16, right: 16, zIndex: 9999, background: toast.ok ? '#27ae60' : '#c0392b', color: '#fff', padding: '10px 18px', borderRadius: 8, fontWeight: 500, fontSize: 14, boxShadow: '0 4px 12px rgba(0,0,0,0.3)' }}>
          {toast.msg}
        </div>
      )}

      {lightbox && <ImageLightbox src={lightbox} onClose={() => setLightbox(null)} />}

      {/* Header */}
      <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--text)' }}>🖼️ Render Gallery</div>
            <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
              {canSeeAllRenders
                ? 'Mark the good ones marketing ready — Esry takes those'
                : isInternal ? 'All submitted renders' : 'Your submitted renders'}
            </div>
          </div>
          {canSeeAllRenders && (
            <div style={{ display: 'flex', gap: 0, border: '1px solid var(--border)', borderRadius: 7, overflow: 'hidden' }}>
              <button onClick={() => setLibTab('ready')} style={{ padding: '6px 12px', fontSize: 12, fontWeight: libTab === 'ready' ? 700 : 400, background: libTab === 'ready' ? 'var(--accent)' : 'var(--surface)', color: libTab === 'ready' ? '#fff' : 'var(--muted)', border: 'none', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                📣 Marketing ready{allReadyCounts ? ` ${allReadyCounts.total.toLocaleString('en-US')}` : ''}
              </button>
              <button onClick={() => setLibTab('all')} style={{ padding: '6px 12px', fontSize: 12, fontWeight: libTab === 'all' ? 700 : 400, background: libTab === 'all' ? 'var(--accent)' : 'var(--surface)', color: libTab === 'all' ? '#fff' : 'var(--muted)', border: 'none', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                All renders
              </button>
              <button onClick={() => setActiveTab('submitted')} style={{ padding: '6px 12px', fontSize: 12, fontWeight: activeTab === 'submitted' ? 700 : 400, background: activeTab === 'submitted' ? 'var(--accent)' : 'var(--surface)', color: activeTab === 'submitted' ? '#fff' : 'var(--muted)', border: 'none', cursor: 'pointer' }}>Submitted</button>
              <button onClick={() => setActiveTab('all')} style={{ padding: '6px 12px', fontSize: 12, fontWeight: activeTab === 'all' ? 700 : 400, background: activeTab === 'all' ? 'var(--accent)' : 'var(--surface)', color: activeTab === 'all' ? '#fff' : 'var(--muted)', border: 'none', cursor: 'pointer' }}>All Renders</button>
            </div>
          )}
        </div>
      </div>

      {/* Filters of the list of submitted renders — the other logins */}
      {!canSeeAllRenders && (
      <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--border)', flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search plan, client, or drafter…"
          style={{ width: '100%', boxSizing: 'border-box', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '8px 12px', fontSize: 13 }}
        />
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {(['all', 'pending_review', 'approved', 'revision', 'in_use'] as const).map(s => (
            <button key={s} onClick={() => setStatusFilter(s)} style={{
              padding: '5px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer', flexShrink: 0,
              border: statusFilter === s ? '1px solid var(--accent)' : '1px solid var(--border)',
              background: statusFilter === s ? 'rgba(76,139,240,0.15)' : 'var(--surface)',
              color: statusFilter === s ? 'var(--accent)' : 'var(--muted)',
              fontWeight: statusFilter === s ? 600 : 400,
            }}>
              {s === 'all' ? 'All' : STATUS_META[s as RenderStatus].label}
            </button>
          ))}
          {isInternal && (
            <button onClick={() => setMarketingOnly(!marketingOnly)} style={{
              padding: '5px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer', flexShrink: 0,
              border: marketingOnly ? '1px solid #22c55e' : '1px solid var(--border)',
              background: marketingOnly ? 'rgba(34,197,94,0.15)' : 'var(--surface)',
              color: marketingOnly ? '#22c55e' : 'var(--muted)',
              fontWeight: marketingOnly ? 600 : 400,
            }}>
              ✅ Marketing Ready
            </button>
          )}
        </div>
      </div>
      )}

      {/* The whole gallery for Mitchell + Michael: every account of the Render Studio, the
          Cloudinary videos and every concept card (lib/render-library.ts), all of it or only what
          is marked "Marketing ready" */}
      {canSeeAllRenders && (
        <div style={{ flex: 1, overflow: 'auto', padding: '16px' }}>
          {/* What the library holds, and what is asked for */}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
            {(['all', 'picture', 'video', 'concept_card'] as const).map(k => {
              const counts = libTab === 'ready' ? allReadyCounts : allCounts;
              const n = counts ? (k === 'all' ? counts.total : counts[k]) : null;
              const on = allKind === k;
              return (
                <button key={k} onClick={() => setAllKind(k)} style={{
                  padding: '5px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer',
                  border: on ? '1px solid var(--accent)' : '1px solid var(--border)',
                  background: on ? 'rgba(76,139,240,0.15)' : 'var(--surface)',
                  color: on ? 'var(--accent)' : 'var(--muted)',
                  fontWeight: on ? 600 : 400,
                }}>
                  {k === 'all' ? 'All' : KIND_LABELS[k]}{n === null ? '' : ` ${n.toLocaleString('en-US')}`}
                </button>
              );
            })}
          </div>

          {allError && (
            <div role="alert" style={{ color: '#f97316', fontSize: 13, margin: '8px 0 16px' }}>The gallery could not be read: {allError}</div>
          )}
          {allBrokenSources.length > 0 && !allError && (
            <div role="status" style={{ color: '#eab308', fontSize: 12, margin: '0 0 16px' }}>
              Not in this list right now: {allBrokenSources.join('; ')}.
            </div>
          )}

          {allRendersLoading ? (
            <div style={{ color: 'var(--muted)', textAlign: 'center', marginTop: 60, fontSize: 14 }}>Loading…</div>
          ) : allRenders.length === 0 ? (
            allError ? null : (
              <div style={{ color: 'var(--muted)', textAlign: 'center', marginTop: 60, fontSize: 14 }}>
                {libTab === 'ready'
                  ? 'Nothing is marked marketing ready yet. Open All renders and press the button under the good ones.'
                  : 'Nothing in the gallery for this choice.'}
              </div>
            )
          ) : (
            <>
              <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 10 }}>
                Showing {allRenders.length.toLocaleString('en-US')} of {allTotal.toLocaleString('en-US')}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10 }}>
                {allRenders.map(r => {
                  const isVideo = r.kind === 'video';
                  const openFile = () => window.open(r.url, '_blank');
                  let when = '';
                  try { when = new Date(r.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); } catch {}
                  return (
                    <div key={r.id} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                      {isVideo ? (
                        <div style={{ position: 'relative', aspectRatio: '4/3', overflow: 'hidden', cursor: 'pointer', background: '#111' }} onClick={openFile} title="Open the video">
                          <video src={r.url} poster={r.thumb} muted playsInline preload="metadata" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                          <div style={{ position: 'absolute', top: 5, left: 5, background: 'rgba(0,0,0,0.6)', color: '#fff', fontSize: 10, padding: '2px 6px', borderRadius: 6 }}>▶ Video</div>
                        </div>
                      ) : (
                        <div style={{ position: 'relative', aspectRatio: '4/3', overflow: 'hidden', cursor: 'zoom-in', background: '#111' }} onClick={() => setLightbox(r.url)}>
                          <img src={r.url} alt={r.title || 'render'} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                          {r.ready && <div style={{ position: 'absolute', top: 5, right: 5, background: '#22c55e', color: '#fff', fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 10 }}>📣</div>}
                          {r.favorite && !r.ready && <div style={{ position: 'absolute', top: 5, right: 5, fontSize: 14 }}>⭐</div>}
                          {r.kind === 'concept_card' && <div style={{ position: 'absolute', bottom: 5, left: 5, background: 'rgba(0,0,0,0.6)', color: '#fff', fontSize: 10, padding: '2px 6px', borderRadius: 6 }}>Concept card</div>}
                        </div>
                      )}
                      <div style={{ padding: '8px 10px', flex: 1, display: 'flex', flexDirection: 'column', gap: 3 }}>
                        <div style={{ fontSize: 11, color: 'var(--muted)' }}>{r.account || 'Maker not recorded'}{when ? ` · ${when}` : ''}</div>
                        {r.type && r.kind === 'picture' && <div style={{ fontSize: 10, color: 'var(--muted)', opacity: 0.7 }}>{r.type}</div>}
                        {r.title && r.title !== 'Concept card' && (
                          <div title={r.title} style={{ fontSize: 10, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.7 }}>{r.title}</div>
                        )}
                      </div>
                      <div style={{ padding: '0 8px 8px', display: 'flex', gap: 5 }}>
                        <button
                          onClick={() => toggleReady(r)}
                          disabled={marking === r.id}
                          aria-pressed={r.ready}
                          title={r.ready ? 'Take back the mark' : 'Mark it marketing ready: Esry takes the marked ones for ads and posts'}
                          style={{
                            flex: 1, padding: '5px 0', borderRadius: 5, fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap',
                            cursor: marking === r.id ? 'wait' : 'pointer',
                            background: r.ready ? 'rgba(34,197,94,0.15)' : 'rgba(234,179,8,0.15)',
                            border: r.ready ? '1px solid #22c55e' : '1px solid #eab308',
                            color: r.ready ? '#22c55e' : '#eab308',
                            opacity: marking === r.id ? 0.6 : 1,
                          }}>
                          {r.ready ? '📣 Marketing ready' : '📣 Mark marketing ready'}
                        </button>
                        <button onClick={openFile} title="Open the file" style={{ background: 'var(--accent)', border: 'none', color: '#fff', padding: '5px 10px', borderRadius: 5, fontSize: 11, cursor: 'pointer', fontWeight: 600 }}>↓</button>
                      </div>
                    </div>
                  );
                })}
              </div>
              {allRenders.length < allTotal && (
                <div style={{ textAlign: 'center', padding: '16px 0 6px' }}>
                  <button onClick={() => loadAllRenders(false, true)} disabled={allRendersLoading} style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text)', padding: '7px 18px', borderRadius: 7, fontSize: 12, cursor: allRendersLoading ? 'wait' : 'pointer', fontWeight: 600 }}>
                    Show more
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
      {/* Submitted renders grid — the other logins */}
      {activeTab === 'submitted' && !canSeeAllRenders && (
      <div style={{ flex: 1, overflow: 'auto', padding: '16px' }}>
        {loading ? (
          <div style={{ color: 'var(--muted)', textAlign: 'center', marginTop: 60, fontSize: 14 }}>Loading…</div>
        ) : filtered.length === 0 ? (
          <div style={{ color: 'var(--muted)', textAlign: 'center', marginTop: 60, fontSize: 14 }}>
            {renders.length === 0 ? 'No renders submitted yet.' : 'No renders match your filters.'}
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 14 }}>
            {filtered.map(r => {
              const meta = STATUS_META[r.status] ?? STATUS_META.pending_review;
              return (
                <div key={r.id} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>

                  {/* Image */}
                  <div style={{ position: 'relative', aspectRatio: '16/10', overflow: 'hidden', cursor: 'zoom-in', background: '#111' }} onClick={() => setLightbox(r.image_url)}>
                    <img src={r.image_url} alt={r.plan_name ?? 'render'} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                    {r.marketing_approved && (
                      <div style={{ position: 'absolute', top: 6, right: 6, background: '#22c55e', color: '#fff', fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 10 }}>📣 Ad Ready</div>
                    )}
                    <div style={{ position: 'absolute', top: 6, left: 6, background: meta.bg, color: meta.color, fontSize: 10, fontWeight: 600, padding: '2px 8px', borderRadius: 10, backdropFilter: 'blur(4px)' }}>
                      {meta.label}
                    </div>
                  </div>

                  {/* Info */}
                  <div style={{ padding: '10px 12px', flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {r.plan_name ?? 'Untitled'}{r.client_name ? ` — ${r.client_name}` : ''}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>{r.created_by} · {formatDate(r.created_at)}</div>
                  </div>

                  {/* Actions */}
                  <div style={{ padding: '0 10px 10px', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {/* Submit for Approval — shown to everyone when render is not already pending/approved */}
                    {(r.status === 'revision' || r.status === 'in_use') && (
                      <button
                        onClick={() => handleSubmitForApproval(r)}
                        style={{ flex: 1, background: 'rgba(234,179,8,0.15)', border: '1px solid #eab308', color: '#eab308', padding: '6px 0', borderRadius: 6, fontSize: 12, cursor: 'pointer', fontWeight: 600, whiteSpace: 'nowrap' }}
                        title="Re-submit this render for approval review"
                      >
                        ✅ Submit for Approval
                      </button>
                    )}
                    {canQA && (
                      <button onClick={() => { setQaTarget(r); setQaStatus(r.status); }} style={{ flex: 1, background: 'var(--sidebar-bg)', border: '1px solid var(--border)', color: 'var(--muted)', padding: '6px 0', borderRadius: 6, fontSize: 12, cursor: 'pointer' }}>
                        Review
                      </button>
                    )}
                    {canToggleMarketing && (
                      <button onClick={() => toggleMarketing(r)} title={r.marketing_approved ? 'Remove from marketing' : 'Mark as ad-ready'} style={{
                        background: r.marketing_approved ? 'rgba(34,197,94,0.15)' : 'var(--sidebar-bg)',
                        border: r.marketing_approved ? '1px solid #22c55e' : '1px solid var(--border)',
                        color: r.marketing_approved ? '#22c55e' : 'var(--muted)',
                        padding: '6px 10px', borderRadius: 6, fontSize: 13, cursor: 'pointer',
                      }}>
                        📣
                      </button>
                    )}
                    <button onClick={() => window.open(r.image_url, '_blank')} style={{ background: 'var(--accent)', border: 'none', color: '#fff', padding: '6px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer', fontWeight: 600 }}>
                      ↓
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      )}{/* end submitted tab */}

      {/* QA Modal */}
      {qaTarget && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', zIndex: 1000, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }} onClick={() => setQaTarget(null)}>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '12px 12px 0 0', padding: '20px 16px', width: '100%', maxWidth: 480, boxSizing: 'border-box' }} onClick={e => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--text)', marginBottom: 4 }}>Review Render</div>
            <div style={{ color: 'var(--muted)', fontSize: 13, marginBottom: 16 }}>
              {qaTarget.plan_name ?? 'Untitled'}{qaTarget.client_name ? ` — ${qaTarget.client_name}` : ''} · {qaTarget.created_by}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 18 }}>
              {(['pending_review', 'approved', 'revision', 'in_use'] as RenderStatus[]).map(s => {
                const m = STATUS_META[s];
                return (
                  <button key={s} onClick={() => setQaStatus(s)} style={{
                    padding: '10px 8px', borderRadius: 8, cursor: 'pointer', fontSize: 13, fontWeight: 600,
                    border: qaStatus === s ? `1.5px solid ${m.color}` : '1px solid var(--border)',
                    background: qaStatus === s ? m.bg : 'var(--sidebar-bg)',
                    color: qaStatus === s ? m.color : 'var(--muted)',
                  }}>{m.label}</button>
                );
              })}
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button onClick={() => setQaTarget(null)} style={{ flex: 1, background: 'var(--sidebar-bg)', border: '1px solid var(--border)', color: 'var(--muted)', padding: '10px 0', borderRadius: 7, cursor: 'pointer', fontSize: 14 }}>Cancel</button>
              <button onClick={handleQaSave} disabled={savingQa} style={{ flex: 2, background: 'var(--accent)', border: 'none', color: '#fff', padding: '10px 0', borderRadius: 7, cursor: 'pointer', fontSize: 14, fontWeight: 600 }}>
                {savingQa ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
