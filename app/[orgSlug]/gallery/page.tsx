'use client';
export const dynamic = 'force-dynamic';

import { useState, useEffect, useCallback, useRef, type CSSProperties } from 'react';
import { useParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import ImageLightbox from '@/components/ui/ImageLightbox';

// The Render Gallery.
//
// Mitch, 2026-12-27: "all that we need is to be able to mark the images we like in that gallery as
// marketing ready so that esry can pull from those only ... all the other tabs other than marketing
// ready ... arent really needed", and "what is the submitted tab o dont think we need that".
//
// So the page is one list with two choices, and no review statuses:
//   Marketing ready — only what was marked; each item says whether it was already used in a post;
//   All renders     — the whole gallery of every account, with the button that marks an item.
// Items that go together in one post (a carousel) are put in a group: select them in the order
// of the post and press "Group as one post" (Mitch, 2026-12-27, 11:18 PM). Esry keeps a group
// together as one post and follows that order.
// Mitchell and Michael have both and mark the items. Anybody else signed in to an organization
// with the gallery sees "Marketing ready" only (the server gives them nothing else).
// The list comes from /api/renders/library (lib/render-library.ts).

type LibraryKind = 'picture' | 'video' | 'concept_card';
type LibrarySource = { ok: boolean; count: number; rows?: number; error?: string };
type LibraryPosted = { at: string; by: string; where: string | null; link: string | null };
// The items that go together in one post (a carousel), and this item's place in it.
type LibraryGroup = { id: string; name: string; order: number | null; size: number };
type GroupSummary = { group_id: string; group_name: string; size: number; posted_size: number; ready_size: number };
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
  ready: boolean;
  posted: LibraryPosted | null;
  group: LibraryGroup | null;
  created_at: string;
};
type LibraryCounts = Record<LibraryKind, number> & { total: number };
type LibraryReply = {
  ok: true;
  // Of the whole gallery. Null for somebody who may see only what is marked.
  counts: LibraryCounts | null;
  // Of the items marked "Marketing ready", by kind; and how many of those were used in a post.
  ready_counts: LibraryCounts;
  posted_count: number;
  groups: GroupSummary[];
  sources: Record<string, LibrarySource>;
  total: number;
  items: LibraryRow[];
};
const ALL_PAGE = 200;
// The most one refresh asks for at once. It is the same number as LIBRARY_MAX_LIMIT on the server
// (lib/render-library.ts). A refresh asks for as many rows as are on the page, so that a list made
// longer by "Show more" stays long. The gallery held 3,215 items on 12/28; with a maximum of
// 2,000 every refresh after the 2,000th item took the rest of the list away again.
const REFRESH_MAX = 10000;
const KIND_LABELS: Record<LibraryKind, string> = { picture: 'Pictures', video: 'Videos', concept_card: 'Concept cards' };
const LIBRARY_SOURCE_LABELS: Record<string, string> = {
  renders: 'the Render Studio table',
  cloudinary_videos: 'the Cloudinary videos',
  cloudinary_cards: 'the Cloudinary concept cards',
  catalog_cards: 'the catalog concept cards',
  marketing_ready: 'the marks',
};
const CHIP = (on: boolean, color: string): CSSProperties => ({
  padding: '5px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer',
  border: on ? `1px solid ${color}` : '1px solid var(--border)',
  background: on ? (color === '#22c55e' ? 'rgba(34,197,94,0.15)' : 'rgba(76,139,240,0.15)') : 'var(--surface)',
  color: on ? color : 'var(--muted)',
  fontWeight: on ? 600 : 400,
});

function dayOf(iso: string): string {
  try { return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); } catch { return ''; }
}

export default function GalleryPage() {
  const params = useParams();
  const orgSlug = params.orgSlug as string;

  const [currentUser, setCurrentUser] = useState<{ name?: string | null } | null>(null);
  const [featureAllowed, setFeatureAllowed] = useState<boolean | null>(null);
  const [orgId, setOrgId] = useState<string | null>(null);

  const [libTab, setLibTab] = useState<'all' | 'ready'>('all');
  const [allKind, setAllKind] = useState<'all' | LibraryKind>('all');
  const [allRenders, setAllRendersState] = useState<LibraryRow[]>([]);
  // The list as it is now, read at once by the loader and by the mark button; the same list is
  // what is drawn.
  const allRendersRef = useRef<LibraryRow[]>([]);
  const setAllRenders = (next: LibraryRow[]) => { allRendersRef.current = next; setAllRendersState(next); };
  const [allRendersLoading, setAllRendersLoading] = useState(false);
  // "Show more" is loading the next page. The list stays on the page meanwhile (Mitch, 12/28,
  // 12:10 AM: "i click on it and it laods more but it scrolls me back up to the top of the gallery
  // so i have to scroll all the way done to see thnew ones"). The list used to be taken away and
  // drawn again for that load; a list that is taken away leaves nothing to scroll, so it came
  // back at its top.
  const [loadingMore, setLoadingMore] = useState(false);
  // The rows an unfinished "Show more" asked for. A refresh that starts meanwhile asks for them as
  // well, so the press is not lost when its own answer is set aside for being the older one.
  const pendingMoreRef = useRef(0);
  const [allTotal, setAllTotal] = useState(0);
  const [allCounts, setAllCounts] = useState<LibraryCounts | null>(null);
  const [allReadyCounts, setAllReadyCounts] = useState<LibraryCounts | null>(null);
  const [postedCount, setPostedCount] = useState(0);
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  // The items picked for a new group, in the order they were picked (the order of the post).
  const [selected, setSelected] = useState<string[]>([]);
  const [groupName, setGroupName] = useState('');
  const [savingGroup, setSavingGroup] = useState(false);
  // When one group is shown: its id. The name is read from the list.
  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  const [allSources, setAllSources] = useState<LibraryReply['sources'] | null>(null);
  const [allError, setAllError] = useState<string | null>(null);
  const [marking, setMarking] = useState<string | null>(null);

  const [lightbox, setLightbox] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);
  const showToast = (msg: string, ok = true) => { setToast({ msg, ok }); setTimeout(() => setToast(null), 3000); };

  // The same two names as sessionMayReadLibrary on the server (lib/render-library.ts): the ones
  // who see the whole gallery and mark the items.
  const canMark = currentUser?.name === 'Mitchell' || currentUser?.name === 'Michael';
  const tab: 'all' | 'ready' = canMark ? libTab : 'ready';

  useEffect(() => {
    const init = async () => {
      const supabase = createClient();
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

  // One page of the list. `append` adds a page to what is there ("Show more"); a silent refresh
  // asks again for as many as are on screen, so a list that was made longer stays long.
  const loadAllRenders = useCallback(async (background = false, append = false) => {
    if (!orgId) return;
    const shown = allRendersRef.current.length;
    if (append) {
      pendingMoreRef.current += ALL_PAGE;
      setLoadingMore(true);
    } else if (!background) {
      // Another tab or kind is a new list: it owes no page of the old one.
      pendingMoreRef.current = 0;
      setAllRendersLoading(true);
    }
    // Only the newest request may fill the page: an older answer that arrives late (a refresh
    // that started before a mark was saved) would put the page back as it was.
    const seq = ++loadSeqRef.current;
    try {
      const offset = append ? shown : 0;
      const limit = append ? ALL_PAGE : Math.min(REFRESH_MAX, Math.max(ALL_PAGE, shown) + pendingMoreRef.current);
      const r = await fetch(`/api/renders/library?orgId=${orgId}&limit=${limit}&offset=${offset}${allKind !== 'all' ? `&kind=${allKind}` : ''}${tab === 'ready' ? '&ready=1' : ''}${groupFilter ? `&group_id=${encodeURIComponent(groupFilter)}` : ''}`);
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || `The gallery answered ${r.status}`);
      if (seq !== loadSeqRef.current) return;
      const reply = d as LibraryReply;
      setAllRenders(append ? [...allRendersRef.current, ...reply.items] : reply.items);
      setAllTotal(reply.total);
      setAllCounts(reply.counts);
      setAllReadyCounts(reply.ready_counts);
      setPostedCount(reply.posted_count);
      setGroups(reply.groups);
      // A group that is gone (ended, or its last item taken out) is not shown any more.
      if (groupFilter && !reply.groups.some((g) => g.group_id === groupFilter)) setGroupFilter(null);
      setAllSources(reply.sources);
      setAllError(null);
    } catch (e: unknown) {
      // keep existing data on failed background refresh
      if (!background) setAllError(e instanceof Error ? e.message : 'The gallery could not be read');
    } finally {
      if (seq === loadSeqRef.current) {
        setAllRendersLoading(false);
        setLoadingMore(false);
        pendingMoreRef.current = 0;
      }
    }
  }, [orgId, allKind, tab, groupFilter]);

  const loadSeqRef = useRef(0);

  // Load whenever the tab or the kind changes — the spinner only for a new tab or kind.
  const loadedOnce = useRef(false);
  const lastChoice = useRef<string>('');
  useEffect(() => {
    if (!orgId || !currentUser) return;
    const choice = `${tab}/${allKind}/${groupFilter ?? ''}`;
    const changed = lastChoice.current !== choice;
    lastChoice.current = choice;
    if (changed) setAllRenders([]);
    loadAllRenders(loadedOnce.current && !changed);
    loadedOnce.current = true;
  }, [orgId, currentUser, allKind, tab, groupFilter, loadAllRenders]);

  // Mark one item "Marketing ready", or take the mark back. The button changes at once; if the
  // mark was not saved it changes back and says so.
  const toggleReady = async (r: LibraryRow) => {
    if (!orgId || marking) return;
    const next = !r.ready;
    setMarking(r.id);
    setAllRenders(allRendersRef.current.map(x => (x.id === r.id ? { ...x, ready: next } : x)));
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
    } catch (e: unknown) {
      setAllRenders(allRendersRef.current.map(x => (x.id === r.id ? { ...x, ready: !next } : x)));
      showToast(e instanceof Error ? e.message : 'The mark could not be saved', false);
    } finally {
      setMarking(null);
    }
  };

  const groupAction = async (body: Record<string, unknown>, done: string) => {
    if (!orgId) return false;
    try {
      const res = await fetch('/api/renders/group', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, orgId }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) throw new Error(d?.error || d?.detail || `The gallery answered ${res.status}`);
      showToast(done);
      loadAllRenders(true);
      return true;
    } catch (e: unknown) {
      showToast(e instanceof Error ? e.message : 'The group could not be saved', false);
      return false;
    }
  };

  // The picked items become one group, in the order they were picked.
  const makeGroup = async () => {
    const name = groupName.trim();
    if (!name) { showToast('Give the group a name first', false); return; }
    setSavingGroup(true);
    try {
      if (await groupAction({ ids: selected, name }, `📎 Grouped as one post: ${name}`)) {
        setSelected([]);
        setGroupName('');
      }
    } finally {
      setSavingGroup(false);
    }
  };
  const renameGroup = async (g: LibraryGroup) => {
    const name = window.prompt('New name for this group', g.name)?.trim();
    if (!name || name === g.name) return;
    await groupAction({ group_id: g.id, name }, `Group renamed: ${name}`);
  };
  const leaveGroup = (r: LibraryRow) => groupAction({ group_id: r.group!.id, id: r.id }, 'Removed from its group');

  const toggleSelected = (id: string) => setSelected(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));

  // Live updates: poll every 30s while visible, and refetch when the page is seen again.
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') loadAllRenders(true); };
    const interval = setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', refresh); };
  }, [loadAllRenders]);

  // A new render made in the studio announces itself; the list follows a moment later.
  const pingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!orgId) return;
    const onPing = () => {
      if (pingTimer.current) clearTimeout(pingTimer.current);
      pingTimer.current = setTimeout(() => { pingTimer.current = null; loadAllRenders(true); }, 1000);
    };
    const sub = createClient().channel('render-updates').on('broadcast', { event: 'new_render' }, onPing).subscribe();
    return () => {
      if (pingTimer.current) clearTimeout(pingTimer.current);
      createClient().removeChannel(sub);
    };
  }, [orgId, loadAllRenders]);

  // A source that could not be read is named on the page, so a missing part is seen and not guessed.
  const brokenSources = Object.entries(allSources ?? {})
    .filter(([, status]) => !status.ok)
    .map(([name, status]) => `${LIBRARY_SOURCE_LABELS[name] ?? name} (${status.error})`);

  if (featureAllowed === false) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '60vh', color: 'var(--muted, #888)', fontSize: 14 }}>
        Render Gallery is not enabled for this organization.
      </div>
    );
  }

  const chipCounts = tab === 'ready' ? allReadyCounts : allCounts;
  const readyTotal = allReadyCounts?.total ?? 0;
  const groupShown = groupFilter ? allRenders.find((i) => i.group?.id === groupFilter)?.group ?? null : null;

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', background: 'var(--bg)', minHeight: 0, overflow: 'hidden' }}>

      {toast && (
        <div role="status" style={{ position: 'fixed', top: 16, right: 16, zIndex: 9999, background: toast.ok ? '#27ae60' : '#c0392b', color: '#fff', padding: '10px 18px', borderRadius: 8, fontWeight: 500, fontSize: 14, boxShadow: '0 4px 12px rgba(0,0,0,0.3)' }}>
          {toast.msg}
        </div>
      )}

      {lightbox && <ImageLightbox src={lightbox} onClose={() => setLightbox(null)} />}

      {/* Header */}
      <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 200 }}>
            <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--text)' }}>🖼️ Render Gallery</div>
            <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
              {canMark ? 'Mark the good ones marketing ready — Esry takes those' : 'Marked marketing ready'}
            </div>
          </div>
          {canMark && (
            <div style={{ display: 'flex', gap: 0, border: '1px solid var(--border)', borderRadius: 7, overflow: 'hidden' }}>
              <button onClick={() => setLibTab('ready')} style={{ padding: '6px 12px', fontSize: 12, fontWeight: tab === 'ready' ? 700 : 400, background: tab === 'ready' ? 'var(--accent)' : 'var(--surface)', color: tab === 'ready' ? '#fff' : 'var(--muted)', border: 'none', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                📣 Marketing ready{allReadyCounts ? ` ${readyTotal.toLocaleString('en-US')}` : ''}
              </button>
              <button onClick={() => setLibTab('all')} style={{ padding: '6px 12px', fontSize: 12, fontWeight: tab === 'all' ? 700 : 400, background: tab === 'all' ? 'var(--accent)' : 'var(--surface)', color: tab === 'all' ? '#fff' : 'var(--muted)', border: 'none', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                All renders
              </button>
            </div>
          )}
        </div>
      </div>

      <div style={{ flex: 1, overflow: 'auto', padding: '16px' }}>
        {/* What the list holds, and what is asked for */}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
          {(['all', 'picture', 'video', 'concept_card'] as const).map(k => {
            const n = chipCounts ? (k === 'all' ? chipCounts.total : chipCounts[k]) : null;
            const on = allKind === k;
            return (
              <button key={k} onClick={() => setAllKind(k)} style={CHIP(on, 'var(--accent)')}>
                {k === 'all' ? 'All' : KIND_LABELS[k]}{n === null ? '' : ` ${n.toLocaleString('en-US')}`}
              </button>
            );
          })}
        </div>

        {tab === 'ready' && allReadyCounts && (
          <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 10 }}>
            {readyTotal === 0
              ? ''
              : postedCount === 0
                ? `${readyTotal.toLocaleString('en-US')} marked, none used in a post yet.`
                : `${readyTotal.toLocaleString('en-US')} marked, ${(readyTotal - postedCount).toLocaleString('en-US')} not used in a post yet, ${postedCount.toLocaleString('en-US')} posted.`}
            {groups.length > 0 ? ` ${groups.length.toLocaleString('en-US')} group${groups.length === 1 ? '' : 's'}.` : ''}
          </div>
        )}
        {groupShown && (
          <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 10, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>Showing one group: <strong style={{ color: 'var(--text)' }}>{groupShown.name}</strong> ({groupShown.size} items, first slide first)</span>
            <button onClick={() => setGroupFilter(null)} style={{ background: 'none', border: '1px solid var(--border)', color: 'var(--accent)', padding: '2px 10px', borderRadius: 6, fontSize: 12, cursor: 'pointer' }}>Show everything</button>
          </div>
        )}

        {allError && (
          <div role="alert" style={{ color: '#f97316', fontSize: 13, margin: '8px 0 16px' }}>The gallery could not be read: {allError}</div>
        )}
        {brokenSources.length > 0 && !allError && (
          <div role="status" style={{ color: '#eab308', fontSize: 12, margin: '0 0 16px' }}>
            Not in this list right now: {brokenSources.join('; ')}.
          </div>
        )}

        {allRendersLoading ? (
          <div style={{ color: 'var(--muted)', textAlign: 'center', marginTop: 60, fontSize: 14 }}>Loading…</div>
        ) : allRenders.length === 0 ? (
          allError ? null : (
            <div style={{ color: 'var(--muted)', textAlign: 'center', marginTop: 60, fontSize: 14 }}>
              {tab === 'ready'
                ? 'Nothing is marked marketing ready yet.' + (canMark ? ' Open All renders and press the button under the good ones.' : '')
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
                const when = dayOf(r.created_at);
                return (
                  <div key={r.id} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                    <div
                      style={{ position: 'relative', aspectRatio: '4/3', overflow: 'hidden', cursor: isVideo ? 'pointer' : 'zoom-in', background: '#111' }}
                      onClick={isVideo ? openFile : () => setLightbox(r.url)}
                      title={isVideo ? 'Open the video' : undefined}
                    >
                      {isVideo
                        ? <video src={r.url} poster={r.thumb} muted playsInline preload="metadata" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        : <img src={r.url} alt={r.title || 'render'} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
                      {isVideo && <div style={{ position: 'absolute', top: 5, left: 5, background: 'rgba(0,0,0,0.6)', color: '#fff', fontSize: 10, padding: '2px 6px', borderRadius: 6 }}>▶ Video</div>}
                      {!isVideo && r.kind === 'concept_card' && <div style={{ position: 'absolute', bottom: 5, left: 5, background: 'rgba(0,0,0,0.6)', color: '#fff', fontSize: 10, padding: '2px 6px', borderRadius: 6 }}>Concept card</div>}
                      {/* Top left, for those who mark: pick the item for a group. */}
                      {canMark && (
                        <label
                          title={selected.includes(r.id) ? `Picked ${selected.indexOf(r.id) + 1}${selected.length === 1 ? '' : ` of ${selected.length}`} for a new group` : 'Pick it for a new group'}
                          onClick={(e) => e.stopPropagation()}
                          style={{ position: 'absolute', top: 5, left: isVideo ? 32 : 5, width: 20, height: 20, borderRadius: 5, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}
                        >
                          <input type="checkbox" checked={selected.includes(r.id)} onChange={() => toggleSelected(r.id)} style={{ width: 15, height: 15, cursor: 'pointer', accentColor: 'var(--accent)' }} />
                        </label>
                      )}
                      {/* Top right: used in a post, or marked. */}
                      <div style={{ position: 'absolute', top: 5, right: 5, display: 'flex', gap: 4 }}>
                        {r.posted && (
                          <div
                            title={`Used in a post on ${dayOf(r.posted.at)} by ${r.posted.by}${r.posted.where ? ` — ${r.posted.where}` : ''}`}
                            style={{ background: '#4c8bf0', color: '#fff', fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 10 }}
                          >
                            ✓ Posted
                          </div>
                        )}
                        {r.ready && <div style={{ background: '#22c55e', color: '#fff', fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 10 }}>📣</div>}
                        {r.favorite && !r.ready && !r.posted && <div style={{ fontSize: 14 }}>⭐</div>}
                      </div>
                    </div>
                    <div style={{ padding: '8px 10px', flex: 1, display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <div style={{ fontSize: 11, color: 'var(--muted)' }}>{r.account || 'Maker not recorded'}{when ? ` · ${when}` : ''}</div>
                      {r.type && r.kind === 'picture' && <div style={{ fontSize: 10, color: 'var(--muted)', opacity: 0.7 }}>{r.type}</div>}
                      {r.title && r.title !== 'Concept card' && (
                        <div title={r.title} style={{ fontSize: 10, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.7 }}>{r.title}</div>
                      )}
                      {r.group && (
                        <div style={{ fontSize: 10, color: 'var(--text)', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                          <span>📎</span>
                          <button
                            onClick={() => setGroupFilter(r.group!.id)}
                            title="Show this group alone, first slide first"
                            style={{ background: 'none', border: 'none', padding: 0, color: 'var(--text)', fontSize: 10, fontWeight: 600, cursor: 'pointer', textDecoration: 'underline' }}
                          >
                            {r.group.name}
                          </button>
                          {canMark && (
                            <button onClick={() => renameGroup(r.group!)} title="Rename the group" style={{ background: 'none', border: 'none', padding: 0, color: 'var(--muted)', fontSize: 10, cursor: 'pointer' }}>rename</button>
                          )}
                          <span style={{ color: 'var(--muted)' }}>
                            · slide {r.group.order ?? '–'} of {r.group.size}
                          </span>
                          {canMark && (
                            <button onClick={() => leaveGroup(r)} title="Take this item out of the group" style={{ background: 'none', border: 'none', padding: 0, color: 'var(--muted)', fontSize: 11, cursor: 'pointer' }}>✕</button>
                          )}
                        </div>
                      )}
                      {r.posted && (
                        <div style={{ fontSize: 10, color: '#4c8bf0' }}>
                          Posted {dayOf(r.posted.at)} by {r.posted.by}{r.posted.where ? ` — ${r.posted.where}` : ''}
                          {r.posted.link && <> · <a href={r.posted.link} target="_blank" rel="noopener noreferrer" style={{ color: '#4c8bf0' }}>the post</a></>}
                        </div>
                      )}
                    </div>
                    <div style={{ padding: '0 8px 8px', display: 'flex', gap: 5 }}>
                      {canMark && (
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
                      )}
                      <button onClick={openFile} title="Open the file" style={{ background: 'var(--accent)', border: 'none', color: '#fff', padding: '5px 10px', borderRadius: 5, fontSize: 11, cursor: 'pointer', fontWeight: 600 }}>↓</button>
                    </div>
                  </div>
                );
              })}
            </div>
            {allRenders.length < allTotal && (
              <div style={{ textAlign: 'center', padding: '16px 0 6px' }}>
                <button
                  onClick={() => loadAllRenders(false, true)}
                  disabled={loadingMore}
                  style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text)', padding: '7px 18px', borderRadius: 7, fontSize: 12, cursor: loadingMore ? 'wait' : 'pointer', fontWeight: 600, opacity: loadingMore ? 0.6 : 1 }}>
                  {loadingMore ? 'Loading…' : 'Show more'}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* The picked items, in the order they were picked */}
      {canMark && selected.length > 0 && (
        <div style={{ position: 'sticky', bottom: 0, flexShrink: 0, padding: '10px 16px', borderTop: '1px solid var(--border)', background: 'var(--surface)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', boxShadow: '0 -4px 12px rgba(0,0,0,0.25)' }}>
          <span style={{ fontSize: 12, color: 'var(--text)', fontWeight: 600 }}>{selected.length} picked{selected.length === 1 ? '' : ', in the order of the post'}</span>
          <input
            value={groupName}
            onChange={e => setGroupName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') makeGroup(); }}
            placeholder="Name of the post, e.g. Boerne Hilltop"
            maxLength={80}
            style={{ flex: 1, minWidth: 180, background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '7px 10px', fontSize: 13 }}
          />
          <button onClick={makeGroup} disabled={savingGroup} style={{ background: '#4c8bf0', border: 'none', color: '#fff', padding: '7px 14px', borderRadius: 7, fontSize: 12, cursor: savingGroup ? 'wait' : 'pointer', fontWeight: 600 }}>
            📎 Group as one post
          </button>
          <button onClick={() => { setSelected([]); setGroupName(''); }} style={{ background: 'none', border: '1px solid var(--border)', color: 'var(--muted)', padding: '7px 12px', borderRadius: 7, fontSize: 12, cursor: 'pointer' }}>
            Clear
          </button>
        </div>
      )}
    </div>
  );
}
