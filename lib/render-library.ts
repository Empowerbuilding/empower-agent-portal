// Render Gallery library — one list of everything the Render Studio made, for every account.
//
// Mitch, 2026-12-27: "give esry access to the render studio gallery of all accounts ... it should
// have all pictures videos and concept cards made by us". The gallery icon in the portal showed
// only the newest 200 rows of the Render Studio's table and drew videos as broken pictures.
//
// Four sources, merged into one list (see app/api/renders/library/route.ts):
//   1. the Render Studio's own table `renders` (render tool project) — every account, every row:
//      pictures, the videos made in the studio and the cards of its card maker;
//   2. Cloudinary videos — the render workflows (n8n) put every video there and record it nowhere else;
//   3. Cloudinary `concept-cards/final` — the cards of the concept card workflow;
//   4. catalog cards — `docs/<plan>/concept-card-vN.jpg` in the CRM, made by make_concept_card.py.
// A source that cannot be read is reported in `sources` and the rest of the list still goes out.
//
// The functions below take their data as arguments, so scripts/test-render-library.ts can check
// them without a network.

import { createHash, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

export type LibraryKind = 'picture' | 'video' | 'concept_card';

export const LIBRARY_KINDS: LibraryKind[] = ['picture', 'video', 'concept_card'];

export interface LibraryItem {
  id: string;
  kind: LibraryKind;
  /** The picture, the card, or the video file. */
  url: string;
  /** A still frame of a video. */
  thumb?: string;
  /** render_studio · cloudinary_video · card_maker · cloudinary_cards · catalog_card */
  source: string;
  /** What the Render Studio called it: exterior, interior, remodel, upload, … (null outside the studio). */
  type: string | null;
  /** Who made it, as far as it is recorded: Michael, Mitchell, Banks, … Empty when not recorded. */
  account: string;
  title: string;
  prompt: string | null;
  favorite: boolean;
  /** Marked "Marketing ready" in the gallery: the ones Esry takes for ads and posts. */
  ready: boolean;
  /** Used in a post (when, by whom, where), so it is not used again. Null when it was not. */
  posted: PostedInfo | null;
  created_at: string;
}

export interface RenderRow {
  id: string;
  created_at: string;
  render_type: string | null;
  original_image_url: string | null;
  enhanced_image_url: string | null;
  prompt: string | null;
  profile_id: string | null;
  is_favorited: boolean | null;
  metadata?: { cardUrl?: string; projectCode?: string } | null;
}

export interface CloudResource {
  public_id: string;
  resource_type: string;
  format: string;
  secure_url: string;
  created_at: string;
}

export interface CatalogFolder {
  folder: string;
  /** The files inside the folder that are concept cards, e.g. concept-card-v7.jpg, with the date of the file. */
  files: { name: string; updated_at: string }[];
}

export interface LibraryFilters {
  kind?: string;
  account?: string;
  type?: string;
  since?: string;
  q?: string;
  favorites?: boolean;
  /** Only what is marked "Marketing ready" (true), or only what is not (false). */
  ready?: boolean;
  /** Only what was used in a post (true), or only what was not (false). */
  posted?: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VIDEO_RE = /\.(mp4|webm|mov)(\?|$)/i;
const NICKNAMES: Record<string, string> = { maca: 'Michael', mitch: 'Mitchell' };

export function isVideoUrl(url: string | null | undefined): boolean {
  return !!url && VIDEO_RE.test(url);
}

/** Who made a Render Studio row: a portal user's name, a known nickname, or the profile as written. */
export function accountName(profileId: string | null | undefined, nameById: Record<string, string> = {}): string {
  if (!profileId) return '';
  if (UUID_RE.test(profileId)) return nameById[profileId] ?? 'Unknown';
  const lower = profileId.toLowerCase();
  if (NICKNAMES[lower]) return NICKNAMES[lower];
  return profileId.charAt(0).toUpperCase() + profileId.slice(1);
}

function titleFromPrompt(prompt: string | null | undefined): string {
  const text = (prompt ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > 120 ? text.slice(0, 117).trimEnd() + '…' : text;
}

/** One Render Studio row as a library item. Null when the row holds no file at all. */
export function itemFromRender(row: RenderRow, nameById: Record<string, string> = {}): LibraryItem | null {
  const cardUrl = row.metadata?.cardUrl || null;
  const url = row.render_type === 'concept-card'
    ? cardUrl || row.enhanced_image_url || row.original_image_url
    : row.enhanced_image_url || row.original_image_url;
  if (!url) return null;

  const kind: LibraryKind = row.render_type === 'video' || isVideoUrl(url)
    ? 'video'
    : row.render_type === 'concept-card' ? 'concept_card' : 'picture';

  return {
    id: `r:${row.id}`,
    kind,
    url,
    thumb: kind === 'video' && row.original_image_url && !isVideoUrl(row.original_image_url) ? row.original_image_url : undefined,
    source: row.render_type === 'concept-card' ? 'card_maker' : 'render_studio',
    type: row.render_type ?? null,
    account: accountName(row.profile_id, nameById),
    title: kind === 'video' && row.original_image_url && row.enhanced_image_url ? 'Video made in the Render Studio' : titleFromPrompt(row.prompt),
    prompt: row.prompt ?? null,
    favorite: row.is_favorited === true,
    ready: false,
    posted: null,
    created_at: row.created_at,
  };
}

/** A still frame of a Cloudinary video: the same file as a JPG of its first frame. */
export function cloudinaryVideoThumb(videoUrl: string): string {
  return videoUrl
    .replace('/video/upload/', '/video/upload/so_0/')
    .replace(/\.(mp4|webm|mov)(\?.*)?$/i, '.jpg');
}

export function itemFromCloudinaryVideo(res: CloudResource): LibraryItem {
  const folder = res.public_id.includes('/') ? res.public_id.slice(0, res.public_id.lastIndexOf('/')) : '';
  return {
    id: `cl:${res.public_id}`,
    kind: 'video',
    url: res.secure_url,
    thumb: cloudinaryVideoThumb(res.secure_url),
    source: 'cloudinary_video',
    type: null,
    account: '',
    title: folder ? `Video — ${folder.replace(/\//g, ' ')}` : 'Video',
    prompt: null,
    favorite: false,
    ready: false,
    posted: null,
    created_at: res.created_at,
  };
}

export function itemFromCloudinaryCard(res: CloudResource): LibraryItem {
  return {
    id: `cl:${res.public_id}`,
    kind: 'concept_card',
    url: res.secure_url,
    source: 'cloudinary_cards',
    type: 'concept-card',
    account: '',
    title: 'Concept card',
    prompt: null,
    favorite: false,
    ready: false,
    posted: null,
    created_at: res.created_at,
  };
}

/** One word per folder that is a plan name: silverton → Silverton, the-retreat → The Retreat. */
export function planTitle(folder: string): string {
  return folder.split(/[-_]+/).filter(Boolean).map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' ');
}

/**
 * The newest concept card of each plan folder: the highest `-vN` there is; the file without a
 * number (concept-card.jpg) only when the folder has no numbered one.
 */
export function catalogCards(folders: CatalogFolder[], publicBase: string): LibraryItem[] {
  const out: LibraryItem[] = [];
  for (const { folder, files } of folders) {
    // Only a card at the top of the folder, named as make_concept_card.py names it (a folder of
    // working files such as blueprint/<date>/concept-cards.png is not a plan's card).
    const cards = files.filter((f) => /^concept-card(?:-v\d+)?\.(?:jpe?g|png|webp)$/i.test(f.name));
    if (!cards.length) continue;
    const version = (f: CatalogFolder['files'][number]) => {
      const m = /-v(\d+)/i.exec(f.name);
      return m ? Number(m[1]) : -1;
    };
    const best = [...cards].sort((a, b) => version(b) - version(a) || (a.name > b.name ? 1 : -1))[0];
    const n = version(best);
    out.push({
      id: `catalog:${folder}`,
      kind: 'concept_card',
      url: `${publicBase.replace(/\/+$/, '')}/${folder.split('/').map(encodeURIComponent).join('/')}/${best.name.split('/').map(encodeURIComponent).join('/')}`,
      source: 'catalog_card',
      type: 'concept-card',
      account: 'Tony',
      title: `${planTitle(folder)} — concept card${n > 0 ? ` v${n}` : ''}`,
      prompt: null,
      favorite: false,
      ready: false,
    posted: null,
      created_at: best.updated_at,
    });
  }
  return out;
}

/**
 * The part of a Cloudinary address that names the file — the version and the public id — so that
 * one file written two ways (with and without a transformation such as ac_none,q_auto:best) gets
 * one key. Null for an address that is not a Cloudinary file.
 */
export function cloudinaryFileKey(url: string): string | null {
  const m = /^https?:\/\/res\.cloudinary\.com\/[^/]+\/(video|image|raw)\/upload\/([^?#]+)/i.exec(url);
  if (!m) return null;
  const segments = m[2].split('/');
  // The version is the first segment that is only "v" and digits; what follows it is the public id.
  const version = segments.findIndex((s, i) => i < segments.length - 1 && /^v\d+$/.test(s));
  if (version < 0) return null;
  const file = segments[segments.length - 1].replace(/\.\w+$/, '');
  return `${m[1].toLowerCase()}/${[...segments.slice(version, -1), file].join('/').toLowerCase()}`;
}

export function dedupeKey(item: Pick<LibraryItem, 'kind' | 'url'>): string {
  return `${item.kind}|${cloudinaryFileKey(item.url) ?? item.url}`;
}

/**
 * Joins the lists and sorts them, newest first. When a file is in two lists (a studio video is
 * also in Cloudinary) the row with the account and the prompt is kept — the earlier argument.
 */
export function mergeLibrary(...lists: LibraryItem[][]): LibraryItem[] {
  const seen = new Set<string>();
  const out: LibraryItem[] = [];
  for (const list of lists) {
    for (const item of list) {
      const key = dedupeKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : a.id < b.id ? 1 : -1));
}

/**
 * One item for one file inside one list. The Render Studio's table keeps a picture in more than
 * one row when it was saved again (one row starred, the others not): 246 such rows on 2026-12-27.
 * Of the rows of one file the starred one is kept; else the first, which is the newest when the
 * list came newest first.
 */
export function onePerFile(items: LibraryItem[]): LibraryItem[] {
  const best = new Map<string, LibraryItem>();
  for (const item of items) {
    const key = dedupeKey(item);
    const have = best.get(key);
    if (!have || (item.favorite && !have.favorite)) best.set(key, item);
  }
  return [...best.values()];
}

export function countByKind(items: LibraryItem[]): Record<LibraryKind, number> & { total: number } {
  const counts: Record<LibraryKind, number> & { total: number } = { picture: 0, video: 0, concept_card: 0, total: 0 };
  for (const item of items) {
    counts[item.kind] += 1;
    counts.total += 1;
  }
  return counts;
}

export function countByAccount(items: LibraryItem[]): { account: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!item.account) continue;
    counts.set(item.account, (counts.get(item.account) ?? 0) + 1);
  }
  return [...counts.entries()].map(([account, count]) => ({ account, count })).sort((a, b) => b.count - a.count || a.account.localeCompare(b.account));
}

export function filterLibrary(items: LibraryItem[], f: LibraryFilters): LibraryItem[] {
  const kind = (f.kind ?? '').trim().toLowerCase();
  const account = (f.account ?? '').trim().toLowerCase();
  const type = (f.type ?? '').trim().toLowerCase();
  const q = (f.q ?? '').trim().toLowerCase();
  return items.filter((item) => {
    if (kind && item.kind !== kind) return false;
    if (account && item.account.toLowerCase() !== account) return false;
    if (type && (item.type ?? '').toLowerCase() !== type) return false;
    if (f.since && item.created_at.slice(0, 10) < f.since) return false;
    if (f.favorites && !item.favorite) return false;
    if (f.ready === true && !item.ready) return false;
    if (f.ready === false && item.ready) return false;
    if (f.posted === true && !item.posted) return false;
    if (f.posted === false && item.posted) return false;
    if (q && !`${item.title} ${item.prompt ?? ''} ${item.account}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

/**
 * What a listing is asked for, once the caller is known. Another member of the organization
 * (not Mitchell or Michael, not an agent) sees what is marked "Marketing ready" whatever was
 * asked for: the rest of the gallery is not theirs to list.
 */
export function scopeFilters(filters: LibraryFilters, wholeGallery: boolean): LibraryFilters {
  return wholeGallery ? filters : { ...filters, ready: true };
}

export const LIBRARY_DEFAULT_LIMIT = 200;
export const LIBRARY_MAX_LIMIT = 2000;

/** `limit` as asked, between 1 and the maximum; the default when absent or unreadable. */
export function parseLimit(raw: string | null): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return LIBRARY_DEFAULT_LIMIT;
  return Math.min(Math.floor(n), LIBRARY_MAX_LIMIT);
}

/** `offset` as asked, 0 or more; 0 when absent or unreadable. */
export function parseOffset(raw: string | null): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

/**
 * A date as `since` takes it: YYYY-MM-DD from the start of the text. Null for anything else, so a
 * wrong value widens the list instead of emptying it.
 */
export function parseSince(raw: string | null): string | undefined {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(raw ?? '');
  return m ? m[1] : undefined;
}

/** The two people who had the "All Renders" tab before the library existed. */
const LIBRARY_SESSION_NAMES = ['Mitchell', 'Michael'];

/** May the person signed in to the portal read the whole library? Only Mitchell and Michael. */
export function sessionMayReadLibrary(name: string | null | undefined): boolean {
  return !!name && LIBRARY_SESSION_NAMES.includes(name);
}

function digest(text: string): Buffer {
  return createHash('sha256').update(text, 'utf8').digest();
}

/**
 * Does the request carry the library token of an agent? The comparison takes the same time
 * whatever was sent. With no token configured nothing matches, so a missing setting never opens
 * the library.
 */
export function tokenMatches(authHeader: string | null | undefined, token: string | null | undefined): boolean {
  const expected = token ?? '';
  if (!expected) return false;
  const sent = authHeader ?? '';
  const prefix = 'Bearer ';
  if (!sent.startsWith(prefix)) return false;
  return timingSafeEqual(digest(sent.slice(prefix.length)), digest(expected));
}

// ─────────────────────────────────────────────────────────────────────────────
// Reading the four sources. Every dependency is a parameter, so the test runs it against fakes.
// A source that fails is reported and the other sources still go out.
// ─────────────────────────────────────────────────────────────────────────────

export interface SourceStatus {
  ok: boolean;
  /** How many items this source put in the list. */
  count: number;
  /** The studio table only: how many rows it read, before pictures saved twice were made one. */
  rows?: number;
  /** Why nothing went out: "not configured" when a setting is missing, else the error. */
  error?: string;
}

export interface LibrarySources {
  renders: SourceStatus;
  cloudinary_videos: SourceStatus;
  cloudinary_cards: SourceStatus;
  catalog_cards: SourceStatus;
  /** The marks "Marketing ready": count is how many marked items are in the list. */
  marketing_ready: SourceStatus;
}

export interface LibraryResult {
  items: LibraryItem[];
  sources: LibrarySources;
}

export interface LibraryDeps {
  /** The portal project (its `portal_users` names the accounts that are portal users). */
  admin: SupabaseClient;
  /** The Render Studio's project (its `renders` table). */
  renderClient: SupabaseClient;
  cloudinary?: { cloud: string; key: string; secret: string } | null;
  catalog?: { crmUrl: string; crmKey: string } | null;
  fetchImpl?: typeof fetch;
}

const RENDERS_PAGE = 1000;
/** Cloudinary answers with at most 500 files a page. */
const CLOUDINARY_PAGE = 500;
const CLOUD_CARDS_PREFIX = 'concept-cards/final';
const SOURCE_TIMEOUT_MS = 20000;
/** The Cloudinary and catalog lists change seldom; the studio table is read on every request. */
export const EXTRAS_TTL_MS = 5 * 60 * 1000;

export interface ExtrasCache {
  at: number;
  items: LibraryItem[] | null;
  sources: Pick<LibrarySources, 'cloudinary_videos' | 'cloudinary_cards' | 'catalog_cards'> | null;
}

/** The cache of the server process. Shared by every request of this instance. */
export const extrasCache: ExtrasCache = { at: 0, items: null, sources: null };

/** Reads one source: its items when it answers, or the reason it did not. Never throws. */
async function readSource(read: () => Promise<LibraryItem[] | { items: LibraryItem[]; rows: number }>): Promise<{ status: SourceStatus; items: LibraryItem[] }> {
  try {
    const read_ = await read();
    const items = Array.isArray(read_) ? read_ : read_.items;
    const rows = Array.isArray(read_) ? undefined : read_.rows;
    return { status: { ok: true, count: items.length, ...(rows === undefined ? {} : { rows }) }, items };
  } catch (err) {
    return { status: { ok: false, count: 0, error: err instanceof Error ? err.message : String(err) }, items: [] };
  }
}

async function renderPage(renderClient: SupabaseClient, offset: number, withCount: boolean): Promise<{ rows: RenderRow[]; count: number | null }> {
  const { data, error, count } = await renderClient
    .from('renders')
    .select('*', withCount ? { count: 'exact' } : undefined)
    .order('created_at', { ascending: false })
    .range(offset, offset + RENDERS_PAGE - 1);
  if (error) throw new Error(error.message);
  return { rows: (data ?? []) as unknown as RenderRow[], count: typeof count === 'number' ? count : null };
}

/**
 * Every row of the Render Studio's table, newest first. One page is at most 1,000 rows. The first
 * page tells how many rows there are, and the other pages are read all at once.
 */
export async function fetchRenders(renderClient: SupabaseClient): Promise<RenderRow[]> {
  const first = await renderPage(renderClient, 0, true);
  const rows = [...first.rows];
  if (first.rows.length < RENDERS_PAGE) return rows;

  if (first.count !== null) {
    const pages = Math.ceil(first.count / RENDERS_PAGE);
    const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => renderPage(renderClient, (i + 1) * RENDERS_PAGE, false)));
    for (const page of rest) rows.push(...page.rows);
    return rows;
  }
  // No count came with the first page: read on until a short page.
  for (let offset = RENDERS_PAGE; ; offset += RENDERS_PAGE) {
    const page = await renderPage(renderClient, offset, false);
    rows.push(...page.rows);
    if (page.rows.length < RENDERS_PAGE) break;
  }
  return rows;
}

async function namesOfPortalUsers(admin: SupabaseClient, ids: string[]): Promise<Record<string, string>> {
  const names: Record<string, string> = {};
  if (!ids.length) return names;
  const { data, error } = await admin.from('portal_users').select('id, name').in('id', ids);
  if (error) throw new Error(error.message);
  for (const u of (data ?? []) as { id: string; name: string | null }[]) {
    if (u.name) names[u.id] = u.name;
  }
  return names;
}

/**
 * The studio's rows as items, one for each file. A portal user whose name cannot be read is
 * "Unknown", not a reason to fail.
 */
export async function readStudioItems(deps: Pick<LibraryDeps, 'admin' | 'renderClient'>): Promise<{ items: LibraryItem[]; rows: number }> {
  const rows = await fetchRenders(deps.renderClient);
  const uuidIds = [...new Set(rows.map((r) => r.profile_id).filter((p): p is string => !!p && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p)))];
  const nameById = await namesOfPortalUsers(deps.admin, uuidIds).catch(() => ({} as Record<string, string>));
  return { items: onePerFile(rows.map((r) => itemFromRender(r, nameById)).filter((i): i is LibraryItem => !!i)), rows: rows.length };
}

async function listCloudinary(
  cloudinary: { cloud: string; key: string; secret: string },
  resourceType: 'video' | 'image',
  prefix: string | null,
  fetchImpl: typeof fetch,
): Promise<CloudResource[]> {
  const authorization = 'Basic ' + Buffer.from(`${cloudinary.key}:${cloudinary.secret}`).toString('base64');
  const base = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudinary.cloud)}/resources/${resourceType}`;
  // `type=upload` is required by Cloudinary as soon as a prefix is given ("Missing required
  // parameter - type", seen live on 2026-12-27) and harmless without one.
  const query = `max_results=${CLOUDINARY_PAGE}&type=upload&fields=public_id,resource_type,format,secure_url,created_at`
    + (prefix ? `&prefix=${encodeURIComponent(prefix)}` : '');
  const out: CloudResource[] = [];
  let url = `${base}?${query}`;
  for (;;) {
    const res = await fetchImpl(url, { headers: { Authorization: authorization }, signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS), cache: 'no-store' });
    if (!res.ok) throw new Error(`Cloudinary answered ${res.status}`);
    const body = (await res.json()) as { resources?: CloudResource[]; next_cursor?: string };
    out.push(...(body.resources ?? []));
    if (!body.next_cursor) break;
    url = `${base}?${query}&next_cursor=${encodeURIComponent(body.next_cursor)}`;
  }
  return out;
}

interface StorageEntry {
  id: string | null;
  name: string;
  updated_at?: string;
}

async function listStorageFolder(crmUrl: string, crmKey: string, prefix: string, limit: number, fetchImpl: typeof fetch): Promise<StorageEntry[]> {
  const res = await fetchImpl(`${crmUrl.replace(/\/+$/, '')}/storage/v1/object/list/docs`, {
    method: 'POST',
    headers: { apikey: crmKey, Authorization: `Bearer ${crmKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefix, limit, offset: 0, sortBy: { column: 'name', order: 'asc' } }),
    signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`the CRM storage answered ${res.status}`);
  return (await res.json()) as StorageEntry[];
}

const CATALOG_CARD_NAME = /^concept-card(?:-v\d+)?\.(?:jpe?g|png|webp)$/i;

/** The top folders of the CRM `docs` bucket, each with the concept card files directly inside it. */
export async function fetchCatalogFolders(catalog: { crmUrl: string; crmKey: string }, fetchImpl: typeof fetch): Promise<CatalogFolder[]> {
  const top = await listStorageFolder(catalog.crmUrl, catalog.crmKey, '', 1000, fetchImpl);
  const folders = top.filter((e) => e.id === null && e.name).map((e) => e.name.replace(/\/+$/, ''));
  const out: CatalogFolder[] = [];
  // A few folders at a time: about a hundred small requests.
  for (let i = 0; i < folders.length; i += 12) {
    const batch = folders.slice(i, i + 12);
    const listed = await Promise.all(batch.map(async (folder) => {
      const files = (await listStorageFolder(catalog.crmUrl, catalog.crmKey, `${folder}/`, 500, fetchImpl))
        .filter((e) => e.id !== null && CATALOG_CARD_NAME.test(e.name))
        .map((e) => ({ name: e.name, updated_at: e.updated_at ?? '' }));
      return { folder, files };
    }));
    out.push(...listed);
  }
  return out;
}

/**
 * The whole library. The studio table is read on every call (the portal page refreshes it as work
 * comes in); the Cloudinary and catalog lists are kept in `cache` for its lifetime.
 */
export async function loadRenderLibrary(deps: LibraryDeps, cache: ExtrasCache = extrasCache, now: () => number = Date.now): Promise<LibraryResult> {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const studio = await readSource(() => readStudioItems(deps));
  const sources: LibrarySources = {
    renders: studio.status,
    cloudinary_videos: { ok: false, count: 0, error: 'not configured' },
    cloudinary_cards: { ok: false, count: 0, error: 'not configured' },
    catalog_cards: { ok: false, count: 0, error: 'not configured' },
    marketing_ready: { ok: false, count: 0, error: 'not read' },
  };

  let extras: LibraryItem[];
  if (cache.items && cache.sources && now() - cache.at < EXTRAS_TTL_MS) {
    Object.assign(sources, cache.sources);
    extras = cache.items;
  } else {
    const cloudinary = deps.cloudinary;
    const catalogCfg = deps.catalog;
    const [videos, cards, catalog] = await Promise.all([
      cloudinary
        ? readSource(async () => (await listCloudinary(cloudinary, 'video', null, fetchImpl)).map(itemFromCloudinaryVideo))
        : Promise.resolve({ status: sources.cloudinary_videos, items: [] as LibraryItem[] }),
      cloudinary
        ? readSource(async () => (await listCloudinary(cloudinary, 'image', CLOUD_CARDS_PREFIX, fetchImpl)).map(itemFromCloudinaryCard))
        : Promise.resolve({ status: sources.cloudinary_cards, items: [] as LibraryItem[] }),
      catalogCfg
        ? readSource(async () => catalogCards(
            await fetchCatalogFolders(catalogCfg, fetchImpl),
            `${catalogCfg.crmUrl.replace(/\/+$/, '')}/storage/v1/object/public/docs`,
          ))
        : Promise.resolve({ status: sources.catalog_cards, items: [] as LibraryItem[] }),
    ]);
    sources.cloudinary_videos = videos.status;
    sources.cloudinary_cards = cards.status;
    sources.catalog_cards = catalog.status;
    extras = [...videos.items, ...cards.items, ...catalog.items];
    // Only a complete read is kept. A source that failed is read again at the next request,
    // not held as empty for five minutes.
    const complete = [videos, cards, catalog].every((s) => s.status.ok || s.status.error === 'not configured');
    if (complete) {
      cache.items = extras;
      cache.sources = { cloudinary_videos: videos.status, cloudinary_cards: cards.status, catalog_cards: catalog.status };
      cache.at = now();
    } else {
      resetExtrasCache(cache);
    }
  }
  // The marks "Marketing ready" are read on every call: one is made or taken back in the portal
  // and Esry asks for them a moment later. They are never kept in the cache, and the cached lists
  // are not changed: each item gets a copy with its mark.
  const items = mergeLibrary(studio.items, extras);
  try {
    const withMarks = applyGalleryMarks(items, await readGalleryMarks(deps.admin));
    sources.marketing_ready = { ok: true, count: withMarks.filter((i) => i.ready).length };
    return { items: withMarks, sources };
  } catch (err) {
    // Without the marks nothing can be called ready: the list goes out with none marked, and it is said.
    sources.marketing_ready = { ok: false, count: 0, error: err instanceof Error ? err.message : String(err) };
    return { items, sources };
  }
}
/** Forgets the Cloudinary and catalog lists, so the next request reads them again. */
export function resetExtrasCache(cache: ExtrasCache = extrasCache): void {
  cache.items = null;
  cache.sources = null;
  cache.at = 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// What is said about an item of the gallery, kept in the table render_marketing_ready:
//   "Marketing ready" — marked by Mitchell or Michael; the ones Esry takes for ads and posts
//     (Mitch, 2026-12-27, 10:38 PM: "mark the images we like in that gallery as marketing ready
//     so that esry can pull from those only");
//   "Posted" — used in a post; marked by Esry when she queues or publishes it, so it is not used
//     again (Mitch, 2026-12-27, 11:10 PM: "when a picture is used and posted need to make sure its
//     labeled so its not tried to be used again later on").
// ─────────────────────────────────────────────────────────────────────────────

/** Who and when something is used on a picture or a card; "where" and "link" say in which post. */
export interface PostedInfo {
  at: string;
  by: string;
  where: string | null;
  link: string | null;
}

export interface GalleryMark {
  item_key: string;
  url: string;
  marked_by: string | null;
  marked_at: string | null;
  ready_at: string | null;
  posted_at: string | null;
  posted_by: string | null;
  posted_where: string | null;
  posted_link: string | null;
}

const MARKS_TABLE = 'render_marketing_ready';
const MARK_COLUMNS = 'item_key, url, marked_by, marked_at, ready_at, posted_at, posted_by, posted_where, posted_link';

/** Every row of the table. Throws when it cannot be read — the caller tells the list so. */
export async function readGalleryMarks(admin: SupabaseClient): Promise<GalleryMark[]> {
  const { data, error } = await admin.from(MARKS_TABLE).select(MARK_COLUMNS);
  if (error) throw new Error(error.message);
  return (data ?? []) as GalleryMark[];
}

/**
 * Is a row a mark "Marketing ready"? It is when it says so. A row made before the column
 * `ready_at` existed was the mark itself, and still is — unless it has since been used for a post.
 */
export function isReadyMark(mark: Pick<GalleryMark, 'ready_at' | 'posted_at'>): boolean {
  return mark.ready_at !== null || mark.posted_at === null;
}

/** A copy of the list with each item's marks on it. The list given is not changed (it may be the kept one). */
export function applyGalleryMarks(items: LibraryItem[], marks: GalleryMark[]): LibraryItem[] {
  const byKey = new Map(marks.map((m) => [m.item_key, m] as const));
  return items.map((item) => {
    const mark = byKey.get(dedupeKey(item));
    if (!mark) return item;
    const ready = isReadyMark(mark);
    const posted: PostedInfo | null = mark.posted_at
      ? { at: mark.posted_at, by: mark.posted_by ?? '', where: mark.posted_where ?? null, link: mark.posted_link ?? null }
      : null;
    return ready === item.ready && !posted ? item : { ...item, ready, posted };
  });
}

/** The columns that say which file a row is about. */
function rowOf(item: LibraryItem, by: string, now: string): Record<string, unknown> {
  return {
    item_key: dedupeKey(item),
    item_id: item.id,
    url: item.url,
    kind: item.kind,
    thumb_url: item.thumb ?? null,
    source: item.source,
    account: item.account || null,
    title: item.title || null,
    item_created_at: item.created_at || null,
    marked_by: by,
    marked_at: now,
  };
}

/**
 * Marks one item of the gallery "Marketing ready", or takes the mark back. The item is looked up
 * in the gallery by its id, so a mark always belongs to a file that is in the gallery. Null when
 * no item has that id. Taking the mark back leaves a post that was made with the item.
 */
export async function setMarketingReady(
  admin: SupabaseClient,
  items: LibraryItem[],
  id: string,
  ready: boolean,
  markedBy: string,
  now: () => string = () => new Date().toISOString(),
): Promise<{ item: LibraryItem | null }> {
  const item = items.find((i) => i.id === id);
  if (!item) return { item: null };
  const key = dedupeKey(item);
  if (!ready) {
    // A row that says nothing about a post has nothing left to say: it goes.
    const { error: gone } = await admin.from(MARKS_TABLE).delete().eq('item_key', key).is('posted_at', null);
    if (gone) throw new Error(gone.message);
    const { error } = await admin.from(MARKS_TABLE).update({ ready_at: null }).eq('item_key', key);
    if (error) throw new Error(error.message);
    return { item: { ...item, ready: false } };
  }
  // The table has its unique rule on item_key (unlike render_gallery.image_url, where the old
  // button failed on 2026-12-27), so saving again only moves the mark.
  const { error } = await admin.from(MARKS_TABLE).upsert(
    { ...rowOf(item, markedBy, now()), ready_at: now() },
    { onConflict: 'item_key' },
  );
  if (error) throw new Error(error.message);
  return { item: { ...item, ready: true } };
}

/** What the row of one item says about its post. Nulls when there is no row. */
async function readPostedNote(admin: SupabaseClient, key: string): Promise<{ where: string | null; link: string | null }> {
  const { data, error } = await admin.from(MARKS_TABLE).select('posted_where, posted_link').eq('item_key', key).maybeSingle();
  if (error) throw new Error(error.message);
  const row = data as { posted_where: string | null; posted_link: string | null } | null;
  return { where: row?.posted_where ?? null, link: row?.posted_link ?? null };
}

/** The item of the gallery whose file is at this address — the address as the gallery writes it, or another writing of the same Cloudinary file. */
export function findItemByUrl(items: LibraryItem[], url: string): LibraryItem | null {
  const wanted = (url ?? '').trim();
  if (!wanted) return null;
  const exact = items.find((i) => i.url === wanted);
  if (exact) return exact;
  const key = cloudinaryFileKey(wanted);
  return key ? items.find((i) => cloudinaryFileKey(i.url) === key) ?? null : null;
}

export interface PostedResult {
  /** The address as it was given. */
  url: string;
  /** Null when no item of the gallery has that file. */
  item: LibraryItem | null;
}

/**
 * Marks items of the gallery "Posted" (used in a post), or takes that back, each found by the
 * address of its file. An address that is not in the gallery is returned with a null item and
 * changes nothing.
 */
export async function setPosted(
  admin: SupabaseClient,
  items: LibraryItem[],
  urls: string[],
  posted: boolean,
  by: string,
  note: { where: string | null; link: string | null },
  now: () => string = () => new Date().toISOString(),
): Promise<{ results: PostedResult[] }> {
  const results: PostedResult[] = urls.map((url) => ({ url, item: findItemByUrl(items, url) }));
  const found = [...new Map(results.filter((r) => r.item).map((r) => [dedupeKey(r.item!), r.item!] as const)).values()];
  // What each marked file says about its post when the function returns.
  const keptNotes = new Map<string, { where: string | null; link: string | null }>();
  for (const item of found) {
    const key = dedupeKey(item);
    if (posted) {
      // A note given again replaces the old one. A mark without a note (the same file marked a
      // second time, or a post with no link) keeps what was said before.
      const before = note.where !== null && note.link !== null ? null : await readPostedNote(admin, key);
      const kept = { where: note.where ?? before?.where ?? null, link: note.link ?? before?.link ?? null };
      const { error } = await admin.from(MARKS_TABLE).upsert(
        { ...rowOf(item, by, now()), posted_at: now(), posted_by: by, posted_where: kept.where, posted_link: kept.link },
        { onConflict: 'item_key' },
      );
      if (error) throw new Error(error.message);
      keptNotes.set(dedupeKey(item), kept);
    } else {
      const { error: cleared } = await admin.from(MARKS_TABLE)
        .update({ posted_at: null, posted_by: null, posted_where: null, posted_link: null })
        .eq('item_key', key);
      if (cleared) throw new Error(cleared.message);
      // Not ready and no longer posted: nothing is said about it, so it has no row. (Left there,
      // a row without ready_at and without a post would read as a mark made before the column existed.)
      const { error: gone } = await admin.from(MARKS_TABLE).delete().eq('item_key', key).is('ready_at', null);
      if (gone) throw new Error(gone.message);
    }
  }
  return {
    results: results.map((r) => (r.item
      ? { url: r.url, item: { ...r.item, posted: posted ? { at: now(), by, where: keptNotes.get(dedupeKey(r.item!))?.where ?? null, link: keptNotes.get(dedupeKey(r.item!))?.link ?? null } : null } }
      : r)),
  };
}

export interface ReadyRequest {
  id: string;
  ready: boolean;
  orgId: string;
}

function shortText(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

const HTTP_URL = /^https?:\/\/\S+$/i;

/**
 * The body of a request to mark or unmark: `{ id, ready, orgId }`. Null when any of the three is
 * missing or of the wrong kind, so nothing is marked on a malformed request.
 */
export function parseReadyRequest(body: unknown): ReadyRequest | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const { id, ready, orgId } = b;
  if (typeof id !== 'string' || !id.trim() || id.length > 200) return null;
  if (typeof ready !== 'boolean') return null;
  if (typeof orgId !== 'string' || !orgId.trim() || orgId.length > 80) return null;
  return { id: id.trim(), ready, orgId: orgId.trim() };
}

export interface PostedRequest {
  /** The addresses of the files (as the gallery writes them), or one item's id. */
  urls: string[];
  id: string | null;
  posted: boolean;
  /** In which post or queue it was used, in a few words. */
  where: string | null;
  /** The address of the post, when there is one. */
  link: string | null;
  orgId: string | null;
}

/** At most this many files in one request: a carousel holds ten. */
export const POSTED_MAX_URLS = 50;

/**
 * The body of a request to mark files "Posted" or to take that back:
 * `{ urls: [...], posted, where?, link?, orgId? }` or `{ id, posted, … }`. Null when it is not
 * well formed, so nothing is marked on a malformed request. A link that is not an address of the
 * web makes the whole request null.
 */
export function parsePostedRequest(body: unknown): PostedRequest | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (typeof b.posted !== 'boolean') return null;
  const orgId = typeof b.orgId === 'string' && b.orgId.trim() ? b.orgId.trim().slice(0, 80) : null;
  const id = typeof b.id === 'string' && b.id.trim() ? b.id.trim().slice(0, 200) : null;
  const urls: string[] = [];
  if (Array.isArray(b.urls)) {
    if (b.urls.length < 1 || b.urls.length > POSTED_MAX_URLS) return null;
    for (const u of b.urls) {
      if (typeof u !== 'string') return null;
      const t = u.trim();
      if (!t || t.length > 2000 || !HTTP_URL.test(t)) return null;
      urls.push(t);
    }
  }
  if (!id && urls.length === 0) return null;
  let link: string | null = null;
  if (b.link !== undefined && b.link !== null) {
    if (typeof b.link !== 'string') return null;
    const t = b.link.trim();
    if (!t) link = null;
    else if (t.length > 2000 || !HTTP_URL.test(t)) return null;
    else link = t;
  }
  // In which post: a few words, or nothing. An empty text is nothing.
  let where: string | null = null;
  if (b.where !== undefined && b.where !== null) {
    if (typeof b.where !== 'string') return null;
    where = shortText(b.where, 200);
  }
  return { urls, id, posted: b.posted, where, link, orgId };
}

/** May a request that says it comes from `origin` change the marks? Only the portal's own address;
 * a request that names no origin (a test, a command line) is judged by who is signed in. */
export function originAllowed(origin: string | null | undefined, appUrl: string | null | undefined): boolean {
  if (!origin) return true;
  const own = (appUrl || '').trim().replace(/\/+$/, '');
  return origin === 'https://portal.empowerbuilding.ai' || (!!own && origin === own);
}

/** A yes-or-no in the address of a listing: `1` or `true`, `0` or `false`, else no choice. */
export function parseFlag(raw: string | null): boolean | undefined {
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  return undefined;
}
