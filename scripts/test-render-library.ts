// Run: node scripts/test-render-library.ts
// The Render Gallery library: what the list holds (Mitch, 2026-12-27: "all pictures videos and
// concept cards made by us"), who may read it, and how it is filtered. Every check is written so
// that it fails when the guard it names is taken out of lib/render-library.ts.
import assert from 'node:assert/strict';
import {
  EXTRAS_TTL_MS,
  applyGalleryMarks,
  createGroup,
  dissolveGroup,
  flatItem,
  GROUP_MAX_ITEMS,
  GROUP_NAME_MAX,
  groupMembers,
  groupSummaries,
  accountName,
  catalogCards,
  cloudinaryFileKey,
  dedupeKey,
  cloudinaryVideoThumb,
  countByAccount,
  countByKind,
  fetchRenders,
  filterLibrary,
  isVideoUrl,
  LIBRARY_DEFAULT_LIMIT,
  LIBRARY_MAX_LIMIT,
  itemFromCloudinaryCard,
  itemFromCloudinaryVideo,
  itemFromRender,
  mergeLibrary,
  onePerFile,
  originAllowed,
  parseLimit,
  parseOffset,
  parseFlag,
  parseGroupRequest,
  parsePostedRequest,
  parseReadyRequest,
  parseSince,
  planTitle,
  removeFromGroup,
  readGalleryMarks,
  renameGroup,
  resetExtrasCache,
  setGroupMembers,
  sortLibrary,
  setMarketingReady,
  type GalleryMark,
  findItemByUrl,
  isReadyMark,
  setPosted,
  POSTED_MAX_URLS,
  loadRenderLibrary,
  type ExtrasCache,
  type LibraryDeps,
  scopeFilters,
  sessionMayReadLibrary,
  tokenMatches,
  type LibraryItem,
  type RenderRow,
} from '../lib/render-library.ts';

const names: Record<string, string> = {
  '8f984616-ab8c-4106-9c44-e86ac7bce9b3': 'Arooba Umar',
  '19bd12de-ca38-4677-8991-5e2ce115bdd4': 'Mitchell',
};
const row = (over: Partial<RenderRow>): RenderRow => ({
  id: 'row-1',
  created_at: '2026-12-20T10:00:00+00:00',
  render_type: 'exterior',
  original_image_url: 'https://weqooskgyaeryoekbhzi.supabase.co/storage/v1/object/public/renders/uploads/a.png',
  enhanced_image_url: 'https://res.cloudinary.com/dbyz6clmj/image/upload/v1798407597/home-designs/generated/dzx8.jpg',
  prompt: '  A modern   barndominio at dusk, with a long   list of details that goes on past one hundred and twenty characters so that the title is cut and the end of it is marked\n',
  profile_id: 'maca',
  is_favorited: true,
  metadata: { profile_id: 'maca' },
  ...over,
});
const CL_VIDEO = 'https://res.cloudinary.com/dbyz6clmj/video/upload/v1796508458/zvmpi3mftjog0ukcjiii.mp4';
const item = (over: Partial<LibraryItem>): LibraryItem => ({
  id: 'x',
  kind: 'picture',
  url: 'https://example.test/a.jpg',
  source: 'render_studio',
  type: 'exterior',
  account: 'Michael',
  title: 'A house',
  prompt: null,
  favorite: false,
  ready: false,
  created_at: '2026-12-20T10:00:00+00:00',
  ...over,
});

// 1. A picture: the enhanced file first, the original only when there is no enhanced one.
{
  const it = itemFromRender(row({}), names)!;
  assert.equal(it.kind, 'picture');
  assert.equal(it.url, 'https://res.cloudinary.com/dbyz6clmj/image/upload/v1798407597/home-designs/generated/dzx8.jpg');
  assert.equal(it.source, 'render_studio');
  assert.equal(it.type, 'exterior');
  assert.equal(it.favorite, true);
  assert.ok(it.title.length <= 120 && it.title.endsWith('…'), 'a long prompt is cut to 120 characters and marked as cut');
  assert.ok(!it.title.includes('  '), 'a title has single spaces');
  assert.equal(itemFromRender(row({ enhanced_image_url: null }), names)!.url, row({}).original_image_url);
  assert.equal(itemFromRender(row({ enhanced_image_url: null, original_image_url: null }), names), null, 'a row without a file is not an item');
}

// 2. A video: the studio's own video rows, and any row whose file is a video.
{
  const video = itemFromRender(row({ render_type: 'video', enhanced_image_url: CL_VIDEO, prompt: '' }), names)!;
  assert.equal(video.kind, 'video');
  assert.equal(video.url, CL_VIDEO);
  assert.equal(video.thumb, row({}).original_image_url, 'the still it was made from is the thumbnail');
  const sniffed = itemFromRender(row({ render_type: 'upload', enhanced_image_url: null, original_image_url: 'https://x.test/a.mov' }), names)!;
  assert.equal(sniffed.kind, 'video', 'a .mov is a video whatever the row says');
  const still = itemFromRender(row({ render_type: 'video', original_image_url: CL_VIDEO }), names)!;
  assert.equal(still.thumb, undefined, 'a video made from another video has no still');
  assert.equal(isVideoUrl('https://x.test/a.mp4?x=1'), true);
  assert.equal(isVideoUrl('https://x.test/a.jpg'), false);
  assert.equal(isVideoUrl(null), false);
}

// 3. A concept card of the studio's card maker: the card it finished, else its picture.
{
  const cardUrl = 'https://weqooskgyaeryoekbhzi.supabase.co/storage/v1/object/public/renders/concept-cards/49a43f66.png';
  const card = itemFromRender(row({ render_type: 'concept-card', enhanced_image_url: null, metadata: { status: 'done', cardUrl } }), names)!;
  assert.equal(card.kind, 'concept_card');
  assert.equal(card.url, cardUrl);
  assert.equal(card.source, 'card_maker');
  assert.equal(card.type, 'concept-card');
  const older = itemFromRender(row({ render_type: 'concept-card', metadata: {} }), names)!;
  assert.equal(older.kind, 'concept_card');
  assert.equal(older.url, row({}).enhanced_image_url, 'a card row without a finished card shows its own picture');
}

// 4. Who made it.
{
  assert.equal(accountName('maca'), 'Michael');
  assert.equal(accountName('mitch'), 'Mitchell');
  assert.equal(accountName('banks'), 'Banks');
  assert.equal(accountName('8f984616-ab8c-4106-9c44-e86ac7bce9b3', names), 'Arooba Umar');
  assert.equal(accountName('19bd12de-ca38-4677-8991-5e2ce115bdd4', names), 'Mitchell');
  assert.equal(accountName('11111111-2222-4333-8444-555555555555', names), 'Unknown', 'a portal user who is gone is Unknown, not a number');
  assert.equal(accountName(null), '');
  assert.equal(accountName(undefined), '');
  assert.equal(itemFromRender(row({ profile_id: null }), names)!.account, '');
}

// 5. Cloudinary: a video with a still frame, a card, and one key for one file written two ways.
{
  const v = itemFromCloudinaryVideo({ public_id: 'concept-cards/videos/titan', resource_type: 'video', format: 'mp4', secure_url: CL_VIDEO, created_at: '2026-12-05T22:07:00Z' });
  assert.equal(v.kind, 'video');
  assert.equal(v.url, CL_VIDEO);
  assert.equal(v.thumb, 'https://res.cloudinary.com/dbyz6clmj/video/upload/so_0/v1796508458/zvmpi3mftjog0ukcjiii.jpg');
  assert.equal(v.account, '', 'Cloudinary does not record who made it');
  assert.match(v.title, /concept-cards videos/);
  const c = itemFromCloudinaryCard({ public_id: 'concept-cards/final/abc', resource_type: 'image', format: 'jpg', secure_url: 'https://res.cloudinary.com/dbyz6clmj/image/upload/v1/concept-cards/final/abc.jpg', created_at: '2026-12-01T00:00:00Z' });
  assert.equal(c.kind, 'concept_card');
  assert.equal(c.source, 'cloudinary_cards');
  assert.equal(cloudinaryVideoThumb('https://res.cloudinary.com/dbyz6clmj/video/upload/ac_none,q_auto:best/v12/abc.mp4'), 'https://res.cloudinary.com/dbyz6clmj/video/upload/so_0/ac_none,q_auto:best/v12/abc.jpg');
  assert.equal(
    cloudinaryFileKey('https://res.cloudinary.com/dbyz6clmj/video/upload/ac_none,q_auto:best/v1796508458/zvmpi3mftjog0ukcjiii.mp4'),
    cloudinaryFileKey(CL_VIDEO),
  );
  assert.equal(cloudinaryFileKey('https://res.cloudinary.com/dbyz6clmj/image/upload/v1797926518/home-designs/edits/wkut.jpg'), 'image/v1797926518/home-designs/edits/wkut');
  assert.equal(cloudinaryFileKey('https://weqooskgyaeryoekbhzi.supabase.co/storage/v1/object/public/renders/a.png'), null);
}

// 6. Catalog cards: one per plan, the highest numbered version, the plain file only when there is no numbered one.
{
  const base = 'https://crm.test/storage/v1/object/public/docs';
  const cards = catalogCards(
    [
      { folder: 'silverton', files: [{ name: 'concept-card-v8.jpg', updated_at: '2026-12-05T01:00:00Z' }, { name: 'concept-card-v9.jpg', updated_at: '2026-12-06T04:40:56Z' }, { name: 'fp1.webp', updated_at: '2026-12-01T00:00:00Z' }] },
      { folder: 'live_oak', files: [{ name: 'concept-card.jpg', updated_at: '2026-12-20T17:54:06Z' }, { name: 'base.jpg', updated_at: '2026-12-20T10:00:00Z' }] },
      { folder: 'blueprint', files: [{ name: 'the-retreat-20261128', updated_at: '2026-12-01T00:00:00Z' }, { name: 'sheet-01.pdf', updated_at: '2026-12-01T00:00:00Z' }] },
      { folder: 'ads', files: [] },
      { folder: 'stonebridge', files: [{ name: 'concept-cards.png', updated_at: '2026-12-01T00:00:00Z' }] },
    ],
    base + '/',
  );
  assert.equal(cards.length, 2, 'a folder without a card named as the card script names it gives no card');
  const [silverton, liveOak] = cards;
  assert.equal(silverton.url, `${base}/silverton/concept-card-v9.jpg`);
  assert.equal(silverton.title, 'Silverton — concept card v9');
  assert.equal(silverton.created_at, '2026-12-06T04:40:56Z', 'the date is the date of the chosen file');
  assert.equal(silverton.kind, 'concept_card');
  assert.equal(silverton.source, 'catalog_card');
  assert.equal(liveOak.url, `${base}/live_oak/concept-card.jpg`);
  assert.equal(liveOak.title, 'Live Oak — concept card');
  assert.equal(catalogCards([{ folder: 'x y', files: [{ name: 'concept-card.jpg', updated_at: '2026-01-01T00:00:00Z' }] }], base)[0].url, `${base}/x%20y/concept-card.jpg`);
  assert.equal(planTitle('the-retreat'), 'The Retreat');
  assert.equal(planTitle('live_oak'), 'Live Oak');
}

// 7. The merged list: one entry for one file, the row with its maker kept, newest first.
{
  const studio = itemFromRender(row({ render_type: 'video', enhanced_image_url: CL_VIDEO, prompt: '' }), names)!;
  const sameFile = itemFromCloudinaryVideo({ public_id: 'zvmpi3mftjog0ukcjiii', resource_type: 'video', format: 'mp4', secure_url: 'https://res.cloudinary.com/dbyz6clmj/video/upload/ac_none,q_auto:best/v1796508458/zvmpi3mftjog0ukcjiii.mp4', created_at: studio.created_at });
  const older = item({ id: 'older', created_at: '2026-12-01T00:00:00Z' });
  const merged = mergeLibrary([studio, older], [sameFile]);
  assert.equal(merged.length, 2, 'the studio video and the same file from Cloudinary are one item');
  assert.equal(merged[0].id, 'r:row-1');
  assert.equal(merged[0].account, 'Michael', 'the row that knows its maker is the one kept');
  assert.equal(merged[1].id, 'older', 'newest first');
}

// 7b. One picture saved in two rows of the studio table is one item, the starred row.
{
  const same = 'https://res.cloudinary.com/dbyz6clmj/image/upload/v1/home-designs/generated/same.jpg';
  const starredOlder = item({ id: 'r:older', url: same, created_at: '2026-12-21T20:58:48Z', favorite: true, prompt: 'kept' });
  const plainNewer = item({ id: 'r:newer', url: same, created_at: '2026-12-21T21:02:10Z' });
  const other = item({ id: 'r:other', url: 'https://res.cloudinary.com/dbyz6clmj/image/upload/v1/home-designs/generated/other.jpg' });
  const one = onePerFile([plainNewer, starredOlder, other]);
  assert.equal(one.length, 2, 'two rows of one file give one item');
  assert.equal(one.find((i) => i.url === same)!.id, 'r:older', 'the starred row is the one kept');
  assert.equal(one.find((i) => i.url === same)!.prompt, 'kept');
  const newest = onePerFile([item({ id: 'a', url: same }), item({ id: 'b', url: same })]);
  assert.equal(newest.length, 1);
  assert.equal(newest[0].id, 'a', 'without a starred row the first of the list is kept');
  const twoKinds = onePerFile([item({ id: 'v', kind: 'video', url: 'https://res.cloudinary.com/dbyz6clmj/video/upload/v1/x.mp4' }), item({ id: 'p', url: 'https://res.cloudinary.com/dbyz6clmj/video/upload/v1/x.mp4' })]);
  assert.equal(twoKinds.length, 2, 'the key has the kind in it');
}

// 8. Filters.
{
  const items = [
    item({ id: 'p1' }),
    item({ id: 'v1', kind: 'video', url: CL_VIDEO, account: 'Mitchell', created_at: '2026-11-15T00:00:00Z' }),
    item({ id: 'c1', kind: 'concept_card', account: '', created_at: '2026-12-25T00:00:00Z', favorite: true }),
    item({ id: 'p2', type: 'interior', account: 'Banks', created_at: '2026-10-01T00:00:00Z', prompt: 'A kitchen with brass taps' }),
  ];
  assert.deepEqual(filterLibrary(items, {}).map((i) => i.id), ['p1', 'v1', 'c1', 'p2'], 'no filter: the list as it came');
  assert.deepEqual(filterLibrary(items, { kind: 'video' }).map((i) => i.id), ['v1']);
  assert.deepEqual(filterLibrary(items, { kind: 'concept_card' }).map((i) => i.id), ['c1']);
  assert.deepEqual(filterLibrary(items, { account: 'mitchell' }).map((i) => i.id), ['v1'], 'an account is matched without regard to case');
  assert.deepEqual(filterLibrary(items, { account: 'Banks' }).map((i) => i.id), ['p2']);
  assert.deepEqual(filterLibrary(items, { type: 'interior' }).map((i) => i.id), ['p2']);
  assert.deepEqual(filterLibrary(items, { since: '2026-12-01' }).map((i) => i.id), ['p1', 'c1']);
  assert.deepEqual(filterLibrary(items, { favorites: true }).map((i) => i.id), ['c1']);
  assert.deepEqual(filterLibrary(items, { q: 'brass' }).map((i) => i.id), ['p2'], 'a search reads the prompt');
  assert.deepEqual(filterLibrary(items, { q: 'banks' }).map((i) => i.id), ['p2'], 'a search reads the maker');
  assert.deepEqual(filterLibrary(items, { kind: 'picture', since: '2026-11-01', q: 'house' }).map((i) => i.id), ['p1']);
  assert.deepEqual(filterLibrary(items, { kind: 'nope' }), []);
  assert.deepEqual(countByKind(items), { picture: 2, video: 1, concept_card: 1, total: 4 });
  assert.deepEqual(
    countByAccount(items),
    [{ account: 'Banks', count: 1 }, { account: 'Michael', count: 1 }, { account: 'Mitchell', count: 1 }],
    'the most first, then by name; items without a maker are not counted under an empty name',
  );
}

// 9. The numbers of a request.
{
  assert.equal(parseLimit(null), LIBRARY_DEFAULT_LIMIT);
  assert.equal(parseLimit('abc'), LIBRARY_DEFAULT_LIMIT);
  assert.equal(parseLimit('0'), LIBRARY_DEFAULT_LIMIT);
  assert.equal(parseLimit('-5'), LIBRARY_DEFAULT_LIMIT);
  assert.equal(parseLimit('50.7'), 50);
  assert.equal(parseLimit('999999'), LIBRARY_MAX_LIMIT);
  assert.equal(parseOffset(null), 0);
  assert.equal(parseOffset('-3'), 0);
  assert.equal(parseOffset('40.9'), 40);
  assert.equal(parseSince('2026-12-01'), '2026-12-01');
  assert.equal(parseSince('2026-12-01T05:00:00Z'), '2026-12-01');
  assert.equal(parseSince('yesterday'), undefined, 'a date that is not a date widens the list');
  assert.equal(parseSince(null), undefined);
}

// 10. Who may read the library.
{
  const token = 'token-abcdef';
  assert.equal(tokenMatches('Bearer token-abcdef', token), true);
  assert.equal(tokenMatches('Bearer TOKEN-ABCDEF', token), false);
  assert.equal(tokenMatches('Bearer token-abcdef ', token), false);
  assert.equal(tokenMatches('token-abcdef', token), false, 'the word Bearer is part of the credential');
  assert.equal(tokenMatches('Basic token-abcdef', token), false);
  assert.equal(tokenMatches('Bearer token-abcde', token), false);
  assert.equal(tokenMatches('', token), false);
  assert.equal(tokenMatches(null, token), false);
  assert.equal(tokenMatches('Bearer ', token), false);
  // No token configured: nothing matches, not even a header that says "Bearer " alone.
  assert.equal(tokenMatches('Bearer ', undefined), false);
  assert.equal(tokenMatches('Bearer ', ''), false);
  assert.equal(tokenMatches(null, null), false);
  assert.equal(sessionMayReadLibrary('Mitchell'), true);
  assert.equal(sessionMayReadLibrary('Michael'), true);
  assert.equal(sessionMayReadLibrary('mitchell'), false, 'the two names are written exactly');
  assert.equal(sessionMayReadLibrary('Michael Wells'), false);
  assert.equal(sessionMayReadLibrary('Larry'), false);
  assert.equal(sessionMayReadLibrary(null), false);
}

// 11. Reading the four sources against fakes: pages, failures, what is not configured, the cache.
{
  type Reply = { status: number; body: unknown };
  type Call = { url: string; init?: RequestInit };
  const fakeFetch = (routes: { match: RegExp; reply: Reply | ((url: string) => Reply) }[]) => {
    const calls: Call[] = [];
    const fn = (async (url: string | URL | Request, init?: RequestInit) => {
      const text = String(url);
      calls.push({ url: text, init });
      const route = routes.find((r) => r.match.test(text));
      if (!route) return new Response('no route', { status: 599 });
      const reply = typeof route.reply === 'function' ? route.reply(text) : route.reply;
      return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } });
    }) as unknown as typeof fetch;
    return { fn, calls };
  };
  const crmFetch = () => fakeFetch([
    { match: /storage\/v1\/object\/list\/docs$/, reply: { status: 200, body: [{ id: null, name: 'silverton' }, { id: null, name: 'ads' }, { id: 'f1', name: 'readme.txt' }] } },
    { match: /never/, reply: { status: 200, body: [] } },
  ]);
  const storageFetch = (folders: Record<string, unknown[]>) => {
    const { fn, calls } = fakeFetch([]);
    const real = (async (url: string | URL | Request, init?: RequestInit) => {
      const text = String(url);
      calls.push({ url: text, init });
      const prefix = JSON.parse(String(init?.body ?? '{}')).prefix as string;
      const body = prefix === '' ? [{ id: null, name: 'silverton' }, { id: null, name: 'ads' }, { id: 'f1', name: 'readme.txt' }] : (folders[prefix] ?? []);
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as unknown as typeof fetch;
    return { fn: real, calls };
  };
  const cloudinaryFetch = (first: Reply, second?: Reply) => {
    const { fn, calls } = fakeFetch([
      {
        // The page asked for by its cursor: the first page without one, else the second.
        match: /api\.cloudinary\.com\/v1_1\/barn\/resources\/video/,
        reply: (url) => (url.includes('next_cursor=') ? (second ?? { status: 200, body: { resources: [] } }) : first),
      },
      {
        match: /api\.cloudinary\.com\/v1_1\/barn\/resources\/image/,
        reply: { status: 200, body: { resources: [{ public_id: 'concept-cards/final/a', resource_type: 'image', format: 'jpg', secure_url: 'https://res.cloudinary.com/barn/image/upload/v1/concept-cards/final/a.jpg', created_at: '2026-12-01T00:00:00Z' }] } },
      },
    ]);
    return { fn, calls };
  };

  // The studio table: three pages of 1,000, 1,000 and 677 rows, newest first.
  const mk = (i: number): RenderRow => row({
    id: `row-${i}`,
    created_at: new Date(Date.UTC(2026, 11, 27, 0, 0, 0) - i * 1000).toISOString(),
    enhanced_image_url: `https://res.cloudinary.com/dbyz6clmj/image/upload/v1798407597/home-designs/generated/g${i}.jpg`,
    profile_id: i % 3 === 0 ? '19bd12de-ca38-4677-8991-5e2ce115bdd4' : 'maca',
  });
  // 2,677 pictures, and one of them saved in a second row that is newer and not starred.
  const studioRows = [...Array.from({ length: 2677 }, (_, i) => mk(i)), mk(5)];
  const ranges: [number, number][] = [];
  const renderClient = (fail = false) => ({
    from(table: string) {
      assert.equal(table, 'renders');
      return {
        select() { return this; },
        order() { return this; },
        async range(from: number, to: number) {
          ranges.push([from, to]);
          if (fail) return { data: null, error: { message: 'relation "renders" does not exist' } };
          return { data: studioRows.slice(from, to + 1), error: null };
        },
      };
    },
  });
  const adminCalls: string[][] = [];
  // The table of marks as the database has it: one row for one item_key, with a unique rule on
  // it. `markTableFails` makes it refuse.
  const markRows = new Map<string, Record<string, unknown>>();
  let markTableFails = false;
  const markWrites: string[] = [];
  const admin = {
    from(table: string) {
      if (table === 'render_marketing_ready') {
        if (markTableFails) throw new Error('relation "render_marketing_ready" does not exist');
        const pick = (r: Record<string, unknown>): GalleryMark => ({
          item_key: String(r.item_key), item_id: (r.item_id as string) ?? null, url: String(r.url), marked_by: (r.marked_by as string) ?? null, marked_at: (r.marked_at as string) ?? null,
          ready_at: (r.ready_at as string) ?? null, posted_at: (r.posted_at as string) ?? null, posted_by: (r.posted_by as string) ?? null,
          posted_where: (r.posted_where as string) ?? null, posted_link: (r.posted_link as string) ?? null,
          group_id: (r.group_id as string) ?? null, group_name: (r.group_name as string) ?? null, slide_order: typeof r.slide_order === 'number' ? r.slide_order : null,
        });
        const has = (r: Record<string, unknown>, column: string, value: unknown) => {
          const v = r[column];
          return value === null ? v === null || v === undefined : v === value;
        };
        const write = (keys: string[], changes: Record<string, unknown> | null) => {
          for (const k of keys) {
            if (changes === null) markRows.delete(k);
            // Only the columns sent are written; the others of the row stay. As in the database,
            // a change to a row that is not there makes no row.
            else if (markRows.has(k)) markRows.set(k, { ...markRows.get(k)!, ...changes });
          }
        };
        // What `.eq(column, value)` gives: awaited as it is, narrowed with `.is(column, null)`,
        // or followed by `.select('item_key')`, which answers with the rows that were changed.
        const tail = (keys: string[], changes: Record<string, unknown> | null, label: string) => {
          const run = () => { markWrites.push(label); write(keys, changes); return keys; };
          return {
            is(column: string, value: unknown) {
              const kept = keys.filter((k) => has(markRows.get(k)!, column, value));
              markWrites.push(`${label} where ${column} is ${value}`);
              write(kept, changes);
              return Promise.resolve({ error: null });
            },
            select(_columns: string) { return Promise.resolve({ data: run().map((k) => ({ item_key: k })), error: null }); },
            then(onOk: (v: unknown) => unknown) { run(); return onOk({ error: null }); },
          };
        };
        return {
          // Awaited as it is: every row. With `.eq(column, key).maybeSingle()`: that one row or null.
          select() {
            return {
              data: [...markRows.values()].map(pick), error: null,
              eq: (column: string, key: unknown) => ({ maybeSingle: async () => ({ data: [...markRows.values()].find((r) => has(r, column, key)) ? pick([...markRows.values()].find((r) => has(r, column, key))!) : null, error: null }) }),
            };
          },
          async upsert(row: Record<string, unknown>, opts: { onConflict: string }) {
            assert.equal(opts.onConflict, 'item_key', 'the save is made on the column that has the unique rule');
            markWrites.push('upsert ' + row.item_key);
            // The unique rule: a second save of one item_key changes its row, it does not add one.
            markRows.set(String(row.item_key), { ...(markRows.get(String(row.item_key)) ?? {}), ...row });
            return { error: null };
          },
          update(changes: Record<string, unknown>) { return { eq: (column: string, value: unknown) => tail([...markRows.entries()].filter(([, r]) => has(r, column, value)).map(([k]) => k), changes, `update ${column}=${value}`) }; },
          delete() { return { eq: (column: string, value: unknown) => tail([...markRows.entries()].filter(([, r]) => has(r, column, value)).map(([k]) => k), null, `delete ${column}=${value}`) }; },
        };
      }
      assert.equal(table, 'portal_users');
      return {
        select() { return this; },
        in(_column: string, ids: string[]) {
          adminCalls.push(ids);
          return { data: [{ id: '19bd12de-ca38-4677-8991-5e2ce115bdd4', name: 'Mitchell' }], error: null };
        },
      };
    },
  };
  assert.equal((await fetchRenders(renderClient() as never)).length, 2678, 'the whole table, page after page');
  assert.deepEqual(ranges, [[0, 999], [1000, 1999], [2000, 2999]], 'pages of 1,000 until a short page, and no page after it');

  // A table that tells its count with the first page: the other pages are read all at once.
  {
    const asked: [number, number][] = [];
    let selects = 0;
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const big = Array.from({ length: 2500 }, (_, i) => mk(i));
    const counted = {
      from(table: string) {
        assert.equal(table, 'renders');
        return {
          select(_cols: string, opts?: { count?: string }) {
            if (selects++ === 0) assert.ok(opts?.count === 'exact', 'the first page asks for the count');
            else assert.equal(opts, undefined, 'the other pages are read without asking for the count again');
            return this;
          },
          order() { return this; },
          async range(from: number, to: number) {
            asked.push([from, to]);
            // The second and the third page both wait here: they can only have been asked together.
            if (from > 0) await gate;
            return { data: big.slice(from, to + 1), error: null, count: from === 0 ? big.length : null };
          },
        };
      },
    };
    const reading = fetchRenders(counted as never);
    await new Promise((r) => setTimeout(r, 20));
    // Both later pages are waiting at the gate: read one after the other, the third could not have
    // been asked yet.
    assert.deepEqual(asked[0], [0, 999], 'the first page is asked first');
    assert.deepEqual(asked.slice(1), [[1000, 1999], [2000, 2999]], 'the other pages are asked together, before any of them answers');
    release!();
    const all = await reading;
    assert.equal(all.length, 2500);
    assert.deepEqual(asked, [[0, 999], [1000, 1999], [2000, 2999]], 'the other pages follow from the count, and no page past the end');
    assert.equal(all[0].id, 'row-0');
    assert.equal(all[2500 - 1].id, 'row-2499', 'the rows come back in the order of the pages');
  }
  // A short first page is the whole table: no other page is asked for.
  {
    const small = Array.from({ length: 400 }, (_, i) => mk(i));
    const askedSmall: number[] = [];
    const countedSmall = {
      from() {
        return {
          select() { return this; },
          order() { return this; },
          async range(from: number, to: number) {
            askedSmall.push(from);
            return { data: small.slice(from, to + 1), error: null, count: small.length };
          },
        };
      },
    };
    assert.equal((await fetchRenders(countedSmall as never)).length, 400);
    assert.deepEqual(askedSmall, [0], 'a short first page is the whole table: nothing else is asked');
  }

  const video500 = Array.from({ length: 500 }, (_, i) => ({ public_id: `v${i}`, resource_type: 'video', format: 'mp4', secure_url: `https://res.cloudinary.com/barn/video/upload/v1/v${i}.mp4`, created_at: '2026-12-01T00:00:00Z' }));
  const cf = cloudinaryFetch(
    { status: 200, body: { resources: video500, next_cursor: 'abc' } },
    { status: 200, body: { resources: [{ public_id: 'last', resource_type: 'video', format: 'mp4', secure_url: 'https://res.cloudinary.com/barn/video/upload/v1/last.mp4', created_at: '2026-12-01T00:00:00Z' }] } },
  );
  // In silverton/: the card, a working file, and a FOLDER that is named like a newer card.
  const sf = storageFetch({
    'silverton/': [
      { id: 's9', name: 'concept-card-v9.jpg', updated_at: '2026-12-06T04:40:56Z' },
      { id: 's8', name: 'concept-card-v8.jpg', updated_at: '2026-12-05T01:00:00Z' },
      { id: 'w1', name: 'base-widen-input.jpg', updated_at: '2026-12-05T01:00:00Z' },
      { id: null, name: 'concept-card-v12.jpg', updated_at: '2026-12-07T00:00:00Z' },
    ],
    'ads/': [],
  });
  // Cloudinary's calls go to the Cloudinary fake, the CRM's to the CRM fake.
  const both = (async (...a: unknown[]) => (String(a[0]).includes('cloudinary') ? (cf.fn as never)(...a) : (sf.fn as never)(...a))) as never;
  const cache: ExtrasCache = { at: 0, items: null, sources: null };
  let clock = 1_000_000;
  const deps = { admin, renderClient: renderClient(), cloudinary: { cloud: 'barn', key: 'k', secret: 's' }, catalog: { crmUrl: 'https://crm.test', crmKey: 'crm-key' } } as unknown as LibraryDeps;

  const first = await loadRenderLibrary({ ...deps, fetchImpl: both }, cache, () => clock);
  assert.deepEqual(first.sources.renders, { ok: true, count: 2677, rows: 2678 }, 'every row is read; a picture saved twice is one item');
  assert.deepEqual(first.sources.cloudinary_videos, { ok: true, count: 501 }, 'a second page is asked for when Cloudinary names a next cursor');
  assert.ok(cf.calls.some((c) => c.url.includes('next_cursor=abc') && c.url.includes('resources/video')));
  assert.ok(cf.calls.find((c) => c.url.includes('resources/video'))!.url.includes('max_results=500'));
  assert.equal(first.sources.cloudinary_cards.count, 1);
  assert.equal(first.sources.catalog_cards.count, 1);
  assert.ok(first.sources.catalog_cards.ok);
  assert.equal(cf.calls.filter((c) => c.url.includes('resources/image')).length, 1);
  assert.ok(cf.calls.find((c) => c.url.includes('resources/image'))!.url.includes('prefix=concept-cards%2Ffinal'), 'the cards are asked for by their folder');
  // Cloudinary answers 400 to a listing with a prefix that has no type (live, 2026-12-27).
  assert.ok(cf.calls.filter((c) => c.url.includes('prefix=')).every((c) => c.url.includes('type=upload')), 'a listing by folder names the type too');
  assert.ok(
    cf.calls.every((c) => (c.init?.headers as Record<string, string> | undefined)?.Authorization === 'Basic ' + Buffer.from('k:s').toString('base64')),
    'every Cloudinary call carries the account it was given (key k, secret s)',
  );
  assert.equal(adminCalls.length, 1);
  assert.deepEqual(adminCalls[0], ['19bd12de-ca38-4677-8991-5e2ce115bdd4'], 'every portal user of the table is named in one request');
  assert.equal(first.items.length, 2677 + 501 + 1 + 1, 'four sources, nothing dropped: ' + JSON.stringify(first.sources));
  assert.ok(first.items.some((i) => i.source === 'catalog_card' && i.title === 'Silverton — concept card v9'));
  assert.equal(new Set(first.items.map((i) => i.id)).size, first.items.length, 'no item is in the list twice');
  assert.deepEqual(countByKind(first.items), { picture: 2677, video: 501, concept_card: 2, total: 3180 });

  // Inside the lifetime of the cache the studio table is read again; Cloudinary and the CRM are not.
  clock += 1000;
  const cloudCallsBefore = cf.calls.length;
  const storageCallsBefore = sf.calls.length;
  const second = await loadRenderLibrary({ ...deps, fetchImpl: both }, cache, () => clock);
  assert.equal(second.items.length, first.items.length);
  assert.equal(cf.calls.length - cloudCallsBefore, 0, 'Cloudinary is not asked again inside the cache lifetime');
  assert.equal(sf.calls.length - storageCallsBefore, 0, 'the CRM is not asked again inside the cache lifetime');

  // After it, they are.
  clock += EXTRAS_TTL_MS + 1;
  resetExtrasCache(cache);
  const third = await loadRenderLibrary({ ...deps, fetchImpl: both }, cache, () => clock);
  assert.ok(cf.calls.length - cloudCallsBefore >= 2, 'Cloudinary is asked again after the cache lifetime');
  assert.equal(third.items.length, first.items.length);

  // A studio table that cannot be read is reported; the other sources still go out.
  const broken = await loadRenderLibrary({ ...deps, renderClient: renderClient(true) as never, fetchImpl: both }, { at: 0, items: null, sources: null }, () => clock);
  assert.deepEqual(broken.sources.renders, { ok: false, count: 0, error: 'relation "renders" does not exist' });
  assert.equal(broken.items.length, 503);

  // Nothing configured for Cloudinary or the CRM: said so, and nothing is asked.
  const none = fakeFetch([]);
  const bare = await loadRenderLibrary({ admin, renderClient: renderClient() as never, fetchImpl: none.fn }, { at: 0, items: null, sources: null }, () => clock);
  assert.deepEqual(bare.sources, {
    renders: { ok: true, count: 2677, rows: 2678 },
    cloudinary_videos: { ok: false, count: 0, error: 'not configured' },
    cloudinary_cards: { ok: false, count: 0, error: 'not configured' },
    catalog_cards: { ok: false, count: 0, error: 'not configured' },
    marketing_ready: { ok: true, count: 0 },
  });
  assert.equal(none.calls.length, 0, 'with nothing configured no request leaves the server');
  assert.equal(bare.items.length, 2677);
  assert.equal(bare.sources.renders.rows, 2678);

  // Cloudinary refuses the key: said so, the rest still goes out, and the failed read replaces
  // the good list that was kept before, instead of leaving it to stand for five more minutes.
  const refusedCache: ExtrasCache = { at: 0, items: null, sources: null };
  await loadRenderLibrary({ ...deps, fetchImpl: both }, refusedCache, () => clock);
  assert.equal(refusedCache.items?.length, 503, 'a complete read is kept');
  clock += EXTRAS_TTL_MS + 1;
  const refused = cloudinaryFetch({ status: 401, body: { message: 'invalid' } });
  const withRefusal = (async (...a: unknown[]) => (String(a[0]).includes('cloudinary') ? (refused.fn as never)(...a) : (sf.fn as never)(...a))) as never;
  const r1 = await loadRenderLibrary({ ...deps, fetchImpl: withRefusal }, refusedCache, () => clock);
  assert.equal(r1.sources.cloudinary_videos.error, 'Cloudinary answered 401');
  assert.equal(r1.sources.cloudinary_videos.ok, false);
  assert.equal(r1.items.filter((i) => i.source === 'catalog_card').length, 1, 'the catalog cards still go out');
  assert.equal(r1.items.filter((i) => i.kind === 'video').length, 0, 'a refused source adds nothing');
  assert.equal(refusedCache.items, null, 'a failed read is not kept in place of the list that was there');
  assert.ok(refused.calls.length >= 2, 'Cloudinary was asked again once the kept list was old');

  // ── "Marketing ready" ──────────────────────────────────────────────────────
  // Mitch, 12/27, 10:38 PM: mark the images they like, and Esry pulls from those only.
  {
    const pic = item({ id: 'r:pic', url: 'https://res.cloudinary.com/dbyz6clmj/image/upload/v1/home-designs/generated/a.jpg' });
    const vid = item({ id: 'cl:v', kind: 'video', url: 'https://res.cloudinary.com/dbyz6clmj/video/upload/v1/v.mp4', thumb: 'https://res.cloudinary.com/dbyz6clmj/video/upload/so_0/v1/v.jpg', source: 'cloudinary_video', account: '' });
    const two = [pic, vid];
    const mark: GalleryMark = { item_key: dedupeKey(pic), url: pic.url, marked_by: 'Mitchell', marked_at: '2026-12-27T04:40:00Z', ready_at: '2026-12-27T04:40:00Z', posted_at: null, posted_by: null, posted_where: null, posted_link: null };
    const withMark = applyGalleryMarks(two, [mark]);
    assert.deepEqual(withMark.map((i) => i.ready), [true, false], 'the mark is on its own file and on no other');
    assert.equal(two[0].ready, false, 'the list given is not changed');
    assert.notEqual(withMark[0], pic, 'a marked item is a copy');
    assert.equal(withMark[1], vid, 'an item without a mark is the same object');
    assert.deepEqual(applyGalleryMarks(two, []).map((i) => i.ready), [false, false]);
    // One file written two ways is one file: the mark written with a transformation is on the item without it.
    const plain = item({ id: 'r:plain', kind: 'video', url: 'https://res.cloudinary.com/dbyz6clmj/video/upload/v12/abc.mp4' });
    const transformed: GalleryMark = { item_key: dedupeKey(item({ id: 'x', kind: 'video', url: 'https://res.cloudinary.com/dbyz6clmj/video/upload/ac_none,q_auto:best/v12/abc.mp4' })), url: '', marked_by: null, marked_at: null, ready_at: '2026-12-27T04:40:00Z', posted_at: null, posted_by: null, posted_where: null, posted_link: null };
    assert.equal(applyGalleryMarks([plain], [transformed])[0].ready, true);

    const unknown = await setMarketingReady(admin as never, first.items, 'no-such-item', true, 'Mitchell');
    assert.equal(unknown.item, null, 'an id that is not in the gallery marks nothing');
    assert.equal(markWrites.length, 0);

    const video = first.items.find((i) => i.kind === 'video' && i.thumb)!;
    const marked = await setMarketingReady(admin as never, first.items, video.id, true, 'Mitchell');
    assert.equal(marked.item?.ready, true);
    assert.equal(markRows.size, 1);
    const row = [...markRows.values()][0];
    assert.equal(row.item_key, dedupeKey(video));
    assert.equal(row.url, video.url);
    assert.equal(row.kind, 'video');
    assert.equal(row.thumb_url, video.thumb, 'the still of a video is kept with its mark');
    assert.equal(row.marked_by, 'Mitchell');
    assert.equal(typeof row.ready_at, 'string', 'the row says when it was marked ready');
    assert.equal(row.posted_at, undefined, 'nothing is said about a post');

    // Inside the lifetime of the kept lists a new mark is seen at once: the marks are read on every call.
    {
      // The kept lists are still good, so nothing is read again but the marks.
      const before = cf.calls.length + sf.calls.length;
      const fresh = await loadRenderLibrary({ ...deps, fetchImpl: both }, cache, () => cache.at + 1000);
      assert.deepEqual(fresh.sources.marketing_ready, { ok: true, count: 1 }, 'a new mark is seen while the kept lists are still good');
      assert.equal(cf.calls.length + sf.calls.length, before, 'Cloudinary and the CRM are not asked again for a mark');
    }
    const clockNow = clock;
    const withOne = await loadRenderLibrary({ ...deps, fetchImpl: both }, cache, () => clockNow);
    assert.deepEqual(withOne.sources.marketing_ready, { ok: true, count: 1 });
    assert.equal(withOne.items.filter((i) => i.ready).length, 1);
    assert.equal(filterLibrary(withOne.items, { ready: true }).length, 1, 'the only thing Esry is to pull');
    assert.equal(filterLibrary(withOne.items, { ready: true })[0].id, video.id);
    assert.equal(filterLibrary(withOne.items, { ready: false }).length, withOne.items.length - 1);
    assert.equal(filterLibrary(withOne.items, { ready: true, kind: 'picture' }).length, 0, 'kind and mark together');

    await setMarketingReady(admin as never, first.items, video.id, true, 'Michael');
    assert.equal(markRows.size, 1, 'marking the same file again replaces its mark; it does not add a row');
    assert.equal([...markRows.values()][0].marked_by, 'Michael');

    const unmarked = await setMarketingReady(admin as never, first.items, video.id, false, 'Mitchell');
    assert.equal(unmarked.item?.ready, false);
    assert.equal(markRows.size, 0);
    assert.deepEqual((await loadRenderLibrary({ ...deps, fetchImpl: both }, cache, () => clockNow)).sources.marketing_ready, { ok: true, count: 0 });

    // The marks cannot be read: the list still goes out, nothing in it is called ready, and it is said.
    await setMarketingReady(admin as never, first.items, video.id, true, 'Mitchell');
    markTableFails = true;
    const blind = await loadRenderLibrary({ ...deps, fetchImpl: both }, cache, () => clockNow);
    assert.equal(blind.items.length, withOne.items.length);
    assert.equal(blind.items.some((i) => i.ready), false, 'a mark nobody can read marks nothing');
    assert.equal(blind.sources.marketing_ready.ok, false);
    assert.match(blind.sources.marketing_ready.error ?? '', /render_marketing_ready/);
    assert.deepEqual(filterLibrary(blind.items, { ready: true }), []);
    markTableFails = false;

    // The body of a request to mark: all three fields, of their kinds, or nothing.
    assert.deepEqual(parseReadyRequest({ id: ' r:abc ', ready: true, orgId: 'org-1' }), { id: 'r:abc', ready: true, orgId: 'org-1' });
    assert.deepEqual(parseReadyRequest({ id: 'r:abc', ready: false, orgId: 'org-1' }), { id: 'r:abc', ready: false, orgId: 'org-1' });
    assert.equal(parseReadyRequest({ id: 'r:abc', ready: 'true', orgId: 'org-1' }), null, '"true" as text is not a yes');
    assert.equal(parseReadyRequest({ id: '', ready: true, orgId: 'org-1' }), null);
    assert.equal(parseReadyRequest({ id: '   ', ready: true, orgId: 'org-1' }), null);
    assert.equal(parseReadyRequest({ ready: true, orgId: 'org-1' }), null);
    assert.equal(parseReadyRequest({ id: 'r:abc', ready: true }), null, 'no organization: nothing is marked');
    assert.equal(parseReadyRequest({ id: 'x'.repeat(201), ready: true, orgId: 'org-1' }), null);
    assert.equal(parseReadyRequest(null), null);
    assert.equal(parseReadyRequest('mark it'), null);
    assert.equal(parseReadyRequest([ 'r:abc', true, 'org-1' ]), null);

    // `ready` in the address of a listing.
    assert.equal(parseFlag('1'), true);
    assert.equal(parseFlag('true'), true);
    assert.equal(parseFlag('0'), false);
    assert.equal(parseFlag('false'), false);
    assert.equal(parseFlag('yes'), undefined, 'a word that is not 1 or 0 is no choice: the whole list, not an empty one');
    assert.equal(parseFlag(''), undefined);
    assert.equal(parseFlag(null), undefined);

    // What a listing is asked for, once the caller is known.
    assert.deepEqual(scopeFilters({ kind: 'video', posted: false }, true), { kind: 'video', posted: false }, 'who sees the whole gallery asks for what they want');
    assert.deepEqual(scopeFilters({ kind: 'video', posted: false }, false), { kind: 'video', posted: false, ready: true }, 'another member gets the marked ones only');
    assert.deepEqual(scopeFilters({ ready: false }, false), { ready: true }, 'even when they ask for the unmarked ones');
    // A request from another site is not the button in the gallery.
    assert.equal(originAllowed('https://portal.empowerbuilding.ai', 'https://portal.empowerbuilding.ai'), true);
    assert.equal(originAllowed('https://portal.empowerbuilding.ai', undefined), true, 'the portal is known even without the setting');
    assert.equal(originAllowed('https://portal.empowerbuilding.ai', 'https://portal.empowerbuilding.ai/'), true, 'a slash at the end of the setting is nothing');
    assert.equal(originAllowed('https://portal.empowerbuilding.ai/', 'https://portal.empowerbuilding.ai'), false, 'an origin is written without a slash');
    assert.equal(originAllowed(null, undefined), true, 'no origin named: judged by who is signed in');
    assert.equal(originAllowed(undefined, undefined), true);
    assert.equal(originAllowed('https://evil.test', 'https://portal.empowerbuilding.ai'), false);
    assert.equal(originAllowed('https://portal.empowerbuilding.ai.evil.test', 'https://portal.empowerbuilding.ai'), false);
    assert.equal(originAllowed('http://portal.empowerbuilding.ai', 'https://portal.empowerbuilding.ai'), false, 'the plain address is not the portal');
    assert.equal(originAllowed('https://preview.example.test', 'https://portal.empowerbuilding.ai'), false);
    assert.equal(originAllowed('https://staging.example.test', 'https://staging.example.test'), true, 'another address set for the app is its own');

    // ── "Posted" — a picture that was used is labelled, so it is not used again ──────
    {
      const video = first.items.find((i) => i.kind === 'video' && i.thumb)!;
      const pic = first.items.find((i) => i.kind === 'picture' && i.source === 'render_studio')!;
      assert.notEqual(pic.id, video.id);
      // The table starts empty: the mark of the block above is taken back.
      await setMarketingReady(admin as never, first.items, video.id, false, 'Mitchell');
      assert.equal(markRows.size, 0, 'the table starts empty');

      // What a row says.
      assert.equal(isReadyMark({ ready_at: '2026-12-27T04:40:00Z', posted_at: null }), true);
      assert.equal(isReadyMark({ ready_at: null, posted_at: null }), true, 'a row made before the column existed is the mark itself');
      assert.equal(isReadyMark({ ready_at: null, posted_at: '2026-12-28T05:00:00Z' }), false, 'a post alone is not a mark "Marketing ready"');

      // A file is found by its address, or by another writing of the same Cloudinary file.
      assert.equal(findItemByUrl(first.items, pic.url)?.id, pic.id);
      assert.equal(findItemByUrl(first.items, ' ' + video.url + ' ')?.id, video.id, 'spaces around an address are nothing');
      const otherWriting = video.url.replace('/video/upload/', '/video/upload/ac_none,q_auto:best/');
      assert.notEqual(otherWriting, video.url);
      assert.equal(findItemByUrl(first.items, otherWriting)?.id, video.id, 'the same Cloudinary file written with a transformation');
      assert.equal(findItemByUrl(first.items, 'https://example.test/nothing.jpg'), null);
      assert.equal(findItemByUrl(first.items, ''), null);

      // Esry marks what she used, right after the post went out.
      const posted = await setPosted(admin as never, first.items, [pic.url, otherWriting, 'https://example.test/nothing.jpg'], true, 'Esry', { where: 'Barnhaus Facebook carousel, January 2', link: 'https://www.facebook.com/posts/1' }, () => '2026-12-28T05:00:00Z');
      assert.deepEqual(posted.results.map((r) => !!r.item), [true, true, false], 'an address that is not in the gallery is said, and changes nothing');
      assert.equal(posted.results[1].item?.id, video.id);
      assert.equal(posted.results[0].item?.posted?.where, 'Barnhaus Facebook carousel, January 2');
      assert.equal(markRows.size, 2, 'one row for each file, none for the address that is not there');
      const picRow = markRows.get(dedupeKey(pic))!;
      assert.equal(picRow.posted_at, '2026-12-28T05:00:00Z');
      assert.equal(picRow.posted_by, 'Esry');
      assert.equal(picRow.posted_where, 'Barnhaus Facebook carousel, January 2');
      assert.equal(picRow.posted_link, 'https://www.facebook.com/posts/1');
      assert.equal(picRow.url, pic.url, 'the row keeps the address as the gallery writes it');
      assert.equal(picRow.ready_at, undefined, 'a post does not mark the item "Marketing ready"');

      // Marked a second time without a note: the note of the first time stays.
      const again = await setPosted(admin as never, first.items, [pic.url], true, 'Esry', { where: null, link: null });
      assert.equal(again.results[0].item?.posted?.where, 'Barnhaus Facebook carousel, January 2', 'the note said before is kept');
      assert.equal(again.results[0].item?.posted?.link, 'https://www.facebook.com/posts/1');
      assert.equal(markRows.get(dedupeKey(pic))!.posted_where, 'Barnhaus Facebook carousel, January 2');
      // A note given again replaces the old one.
      await setPosted(admin as never, first.items, [pic.url], true, 'Esry', { where: 'IG story, January 3', link: null }, () => '2026-12-28T06:00:00Z');
      assert.equal(markRows.get(dedupeKey(pic))!.posted_where, 'IG story, January 3');
      assert.equal(markRows.get(dedupeKey(pic))!.posted_link, 'https://www.facebook.com/posts/1', 'a link not given again stays');
      await setPosted(admin as never, first.items, [pic.url], true, 'Esry', { where: 'Barnhaus Facebook carousel, January 2', link: 'https://www.facebook.com/posts/1' }, () => '2026-12-28T05:00:00Z');

      const withPosted = await loadRenderLibrary({ ...deps, fetchImpl: both }, cache, () => cache.at + 1000);
      const picNow = withPosted.items.find((i) => i.id === pic.id)!;
      const videoNow = withPosted.items.find((i) => i.id === video.id)!;
      assert.equal(picNow.posted?.by, 'Esry');
      assert.equal(picNow.posted?.link, 'https://www.facebook.com/posts/1');
      assert.equal(picNow.ready, false, 'posted, and not marked ready');
      assert.equal(videoNow.posted?.at, '2026-12-28T05:00:00Z');
      assert.equal(withPosted.items.filter((i) => i.posted).length, 2);
      assert.equal(withPosted.sources.marketing_ready.count, 0);
      assert.equal(filterLibrary(withPosted.items, { posted: true }).length, 2);
      assert.equal(filterLibrary(withPosted.items, { posted: false }).length, withPosted.items.length - 2);

      // Marking it ready afterwards keeps the post.
      await setMarketingReady(admin as never, first.items, pic.id, true, 'Mitchell');
      assert.equal(markRows.get(dedupeKey(pic))!.posted_at, '2026-12-28T05:00:00Z', 'a mark "Marketing ready" does not erase the post');
      const markedToo = await loadRenderLibrary({ ...deps, fetchImpl: both }, cache, () => cache.at + 1000);
      const bothMarks = markedToo.items.find((i) => i.id === pic.id)!;
      assert.equal(bothMarks.ready, true);
      assert.equal(bothMarks.posted?.where, 'Barnhaus Facebook carousel, January 2');
      assert.equal(markedToo.sources.marketing_ready.count, 1);
      assert.equal(filterLibrary(markedToo.items, { ready: true, posted: false }).length, 0, 'nothing marked is left to post');
      assert.equal(filterLibrary(markedToo.items, { ready: true, posted: true }).length, 1);

      // Taking that mark back leaves the post.
      await setMarketingReady(admin as never, first.items, pic.id, false, 'Mitchell');
      assert.equal(markRows.size, 2, 'the row of a posted item stays');
      assert.equal(markRows.get(dedupeKey(pic))!.posted_at, '2026-12-28T05:00:00Z');
      assert.equal(markRows.get(dedupeKey(pic))!.ready_at, null);

      // Taking the post back: a row that then says nothing goes.
      const undone = await setPosted(admin as never, first.items, [pic.url], false, 'Esry', { where: null, link: null });
      assert.equal(undone.results[0].item?.posted, null);
      assert.equal(markRows.size, 1, 'not ready and no longer posted: no row');
      assert.equal(markRows.has(dedupeKey(video)), true, 'the other file keeps its post');
      await setPosted(admin as never, first.items, [video.url], false, 'Mitchell', { where: null, link: null });
      assert.equal(markRows.size, 0);

      // The body of a request to mark files posted.
      assert.deepEqual(parsePostedRequest({ urls: [' https://a.test/1.jpg '], posted: true }), { urls: ['https://a.test/1.jpg'], id: null, groupId: null, posted: true, where: null, link: null, orgId: null });
      assert.deepEqual(
        parsePostedRequest({ urls: ['https://a.test/1.jpg', 'https://a.test/2.jpg'], posted: false, where: ' IG story ', link: 'https://www.instagram.com/p/1', orgId: 'org-1' }),
        { urls: ['https://a.test/1.jpg', 'https://a.test/2.jpg'], id: null, groupId: null, posted: false, where: 'IG story', link: 'https://www.instagram.com/p/1', orgId: 'org-1' },
      );
      assert.deepEqual(parsePostedRequest({ id: ' r:abc ', posted: true, link: null }), { urls: [], id: 'r:abc', groupId: null, posted: true, where: null, link: null, orgId: null });
      assert.equal(parsePostedRequest({ urls: Array.from({ length: POSTED_MAX_URLS }, (_, i) => `https://a.test/${i}.jpg`), posted: true })?.urls.length, POSTED_MAX_URLS);
      assert.equal(parsePostedRequest({ urls: Array.from({ length: POSTED_MAX_URLS + 1 }, (_, i) => `https://a.test/${i}.jpg`), posted: true }), null, 'too many files in one request');
      assert.equal(parsePostedRequest({ urls: [], posted: true }), null, 'no file: nothing is marked');
      assert.equal(parsePostedRequest({ posted: true }), null);
      assert.equal(parsePostedRequest({ urls: 'https://a.test/1.jpg', posted: true }), null, 'one address as text is not a list');
      assert.equal(parsePostedRequest({ urls: [1], posted: true }), null);
      assert.equal(parsePostedRequest({ urls: ['notaurl'], posted: true }), null, 'an address starts with http');
      assert.equal(parsePostedRequest({ urls: ['https://a.test/with space.jpg'], posted: true }), null);
      assert.equal(parsePostedRequest({ urls: [''], posted: true }), null);
      assert.equal(parsePostedRequest({ urls: ['https://a.test/1.jpg'], posted: 'true' }), null, '"true" as text is not a yes');
      assert.equal(parsePostedRequest({ urls: ['https://a.test/1.jpg'] }), null, 'no yes or no: nothing is marked');
      assert.equal(parsePostedRequest({ urls: ['https://a.test/1.jpg'], posted: true, link: 'not an address' }), null, 'a link is an address or nothing');
      assert.equal(parsePostedRequest({ urls: ['https://a.test/1.jpg'], posted: true, link: 5 }), null);
      assert.equal(parsePostedRequest({ urls: ['https://a.test/1.jpg'], posted: true, link: '' })?.link, null, 'an empty link is no link');
      assert.equal(parsePostedRequest({ urls: ['https://a.test/1.jpg'], posted: true, where: 5 }), null, 'where is a few words');
      assert.equal(parsePostedRequest({ urls: ['https://a.test/1.jpg'], posted: true, where: '' })?.where, null);
      assert.equal(parsePostedRequest(null), null);
      assert.equal(parsePostedRequest('posted'), null);
      // A whole group, by its id.
      assert.deepEqual(parsePostedRequest({ group_id: ' g-1 ', posted: true, where: 'Barnhaus carousel' }), { urls: [], id: null, groupId: 'g-1', posted: true, where: 'Barnhaus carousel', link: null, orgId: null });
      assert.equal(parsePostedRequest({ group_id: '', posted: true }), null, 'an empty id is no group');
      assert.equal(parsePostedRequest({ group_id: 'g-1', posted: true, urls: ['https://a.test/1.jpg'] }), null, 'a group and addresses together: not one thing');

    // ── Groups — the items that go together in one post ──────────────────────────────
    {
      const [a, b, c, d] = first.items.filter((i) => i.kind === 'picture' && i.source === 'render_studio').slice(0, 4);
      await setMarketingReady(admin as never, first.items, pic.id, false, 'Mitchell');
      await setMarketingReady(admin as never, first.items, video.id, false, 'Mitchell');
      assert.equal(markRows.size, 0, 'the table starts empty');

      // The body of a request about groups says one thing.
      assert.deepEqual(parseGroupRequest({ ids: [' a ', 'b'], name: ' Boerne Hilltop ', orgId: 'org-1' }), { type: 'create', ids: ['a', 'b'], name: 'Boerne Hilltop', orgId: 'org-1' });
      assert.deepEqual(parseGroupRequest({ group_id: 'g-1', ids: ['b', 'a'], orgId: 'org-1' }), { type: 'members', groupId: 'g-1', ids: ['b', 'a'], orgId: 'org-1' });
      assert.deepEqual(parseGroupRequest({ group_id: 'g-1', name: 'The Highland', orgId: 'org-1' }), { type: 'rename', groupId: 'g-1', name: 'The Highland', orgId: 'org-1' });
      assert.deepEqual(parseGroupRequest({ group_id: 'g-1', id: 'a', orgId: 'org-1' }), { type: 'remove', groupId: 'g-1', id: 'a', orgId: 'org-1' });
      assert.deepEqual(parseGroupRequest({ group_id: 'g-1', dissolve: true, orgId: 'org-1' }), { type: 'dissolve', groupId: 'g-1', orgId: 'org-1' });
      assert.equal(parseGroupRequest({ ids: ['a'], name: 'Boerne' }), null, 'no organization signed into: nothing');
      assert.equal(parseGroupRequest({ group_id: 'g-1', ids: ['a'], name: 'Boerne', orgId: 'org-1' }), null, 'two things at once');
      assert.equal(parseGroupRequest({ group_id: 'g-1', dissolve: true, ids: ['a'], orgId: 'org-1' }), null);
      assert.equal(parseGroupRequest({ group_id: 'g-1', orgId: 'org-1' }), null, 'nothing said');
      assert.equal(parseGroupRequest({ ids: [], name: 'Boerne', orgId: 'org-1' }), null, 'a group of nothing');
      assert.equal(parseGroupRequest({ ids: Array.from({ length: GROUP_MAX_ITEMS + 1 }, (_, i) => `id-${i}`), name: 'Boerne', orgId: 'org-1' }), null, 'too many items for one group');
      assert.equal(parseGroupRequest({ ids: [1], name: 'Boerne', orgId: 'org-1' }), null);
      assert.equal(parseGroupRequest({ ids: ['a', ''], name: 'Boerne', orgId: 'org-1' }), null);
      assert.equal(parseGroupRequest({ ids: ['a'], orgId: 'org-1' }), null, 'a new group needs a name');
      assert.equal(parseGroupRequest({ ids: ['a'], name: '   ', orgId: 'org-1' }), null);
      assert.equal(parseGroupRequest({ ids: ['a'], name: 5, orgId: 'org-1' }), null);
      assert.equal(parseGroupRequest({ ids: ['a'], name: 'x'.repeat(GROUP_NAME_MAX + 20), orgId: 'org-1' })?.type === 'create' ? (parseGroupRequest({ ids: ['a'], name: 'x'.repeat(GROUP_NAME_MAX + 20), orgId: 'org-1' }) as { name: string }).name.length : 0, GROUP_NAME_MAX, 'a long name is cut, not refused');
      assert.equal(parseGroupRequest({ group_id: '', dissolve: true, orgId: 'org-1' }), null, 'an empty id is no group');
      assert.equal(parseGroupRequest({ group_id: 'g-1', dissolve: 'yes', orgId: 'org-1' }), null);
      assert.equal(parseGroupRequest({ group_id: 'g-1', name: '', orgId: 'org-1' }), null);
      assert.equal(parseGroupRequest({ group_id: 'g-1', id: '  ', orgId: 'org-1' }), null);
      assert.equal(parseGroupRequest(null), null);
      assert.equal(parseGroupRequest('group'), null);

      // A new group: its items in the order given, each marked "Marketing ready".
      // In an order that is not the order of the dates (the list is newest first, a then b then c).
      const made = await createGroup(admin as never, first.items, [c.id, a.id, 'no-such-id', b.id, a.id], 'Boerne Hilltop', 'Mitchell', () => '2026-12-28T06:00:00Z');
      assert.deepEqual(made.unknown, ['no-such-id'], 'an id that is not in the gallery is said, and nothing is done for it');
      assert.deepEqual(made.members, [{ item_id: c.id, slide_order: 1 }, { item_id: a.id, slide_order: 2 }, { item_id: b.id, slide_order: 3 }], 'the order given, and an id twice once');
      assert.equal(made.group_name, 'Boerne Hilltop');
      assert.equal(markRows.size, 3);
      const rowA = markRows.get(dedupeKey(a))!;
      assert.equal(rowA.group_id, made.group_id);
      assert.equal(rowA.group_name, 'Boerne Hilltop');
      assert.equal(rowA.slide_order, 2);
      assert.equal(rowA.ready_at, '2026-12-28T06:00:00Z', 'to group items is to mark them ready');

      // What the gallery says of the group.
      const lib = await loadRenderLibrary({ ...deps, fetchImpl: both }, cache, () => cache.at + 1000);
      const ga = lib.items.find((i) => i.id === a.id)!;
      assert.deepEqual(ga.group, { id: made.group_id, name: 'Boerne Hilltop', order: 2, size: 3 });
      assert.equal(ga.ready, true);
      assert.equal(lib.items.find((i) => i.id === d.id)!.group, null, 'an item outside the group');
      const flat = flatItem(ga);
      assert.equal(flat.group_id, made.group_id);
      assert.equal(flat.group_name, 'Boerne Hilltop');
      assert.equal(flat.slide_order, 2);
      assert.equal(flat.group_size, 3);
      assert.equal(flat.posted_at, null);
      assert.equal(flat.post_ref, null);
      assert.deepEqual(sortLibrary(lib.items, { groupId: made.group_id }).map((i) => i.id), [c.id, a.id, b.id], 'a group is listed in the order of the post, not of the dates');
      assert.equal(filterLibrary(lib.items, { grouped: true }).length, 3);
      assert.equal(filterLibrary(lib.items, { grouped: false }).length, lib.items.length - 3);
      assert.equal(filterLibrary(lib.items, { ready: true }).length, 3, 'the items of a group are the marked ones');
      assert.deepEqual(groupSummaries(lib.items), [{ group_id: made.group_id, group_name: 'Boerne Hilltop', size: 3, posted_size: 0, ready_size: 3 }]);

      // A group is one post: one slide marked posted marks the whole group.
      const posted = await setPosted(admin as never, lib.items, [b.url], true, 'Esry', { where: 'Barnhaus carousel', link: null }, () => '2026-12-28T07:00:00Z');
      assert.deepEqual(posted.alsoMarked.map((x) => x.item_id), [a.id, c.id], 'the other slides are marked with it');
      assert.ok([...markRows.values()].every((r) => r.posted_at === '2026-12-28T07:00:00Z' && r.posted_where === 'Barnhaus carousel'));
      await setPosted(admin as never, lib.items, [c.url], false, 'Esry', { where: null, link: null });
      assert.ok([...markRows.values()].every((r) => !r.posted_at), 'and the mark taken from one slide is taken from all');
      // The mark "Marketing ready" taken from an item that was posted: its row stays (for the post)
      // and it leaves the group.
      await setPosted(admin as never, lib.items, [a.url], true, 'Esry', { where: 'Carousel', link: null }, () => '2026-12-28T07:30:00Z');
      await setMarketingReady(admin as never, lib.items, b.id, false, 'Mitchell');
      const rowB = markRows.get(dedupeKey(b))!;
      assert.equal(rowB.ready_at, null);
      assert.equal(rowB.posted_at, '2026-12-28T07:30:00Z', 'the post is kept');
      assert.equal(rowB.group_id, null, 'and the item is out of the group');
      assert.equal(markRows.get(dedupeKey(a))!.slide_order, 2, 'the places of the group close up: the third slide becomes the second');
      assert.equal(markRows.get(dedupeKey(c))!.slide_order, 1);
      await setPosted(admin as never, lib.items, [c.url], false, 'Esry', { where: null, link: null });
      await setMarketingReady(admin as never, first.items, b.id, true, 'Mitchell');
      await setGroupMembers(admin as never, lib.items, made.group_id, [c.id, a.id, b.id], 'Mitchell');

      // A new name.
      await renameGroup(admin as never, made.group_id, 'The Boerne House');
      assert.ok([...markRows.values()].every((r) => r.group_name === 'The Boerne House'));
      await assert.rejects(renameGroup(admin as never, 'no-such-group', 'x'), /no group/);

      // One item leaves: the places of the others close up, and it stays marked.
      const after = await removeFromGroup(admin as never, lib.items, made.group_id, a.id);
      assert.deepEqual(after.members, [{ item_id: c.id, slide_order: 1 }, { item_id: b.id, slide_order: 2 }]);
      assert.equal(markRows.get(dedupeKey(a))!.group_id, null);
      assert.equal(markRows.get(dedupeKey(a))!.slide_order, null);
      assert.equal(typeof markRows.get(dedupeKey(a))!.ready_at, 'string', 'it leaves the group, not the marks');
      assert.equal(markRows.get(dedupeKey(b))!.slide_order, 2, 'the second slide stays the second');
      assert.equal(markRows.get(dedupeKey(c))!.slide_order, 1);
      await assert.rejects(removeFromGroup(admin as never, lib.items, made.group_id, d.id), /not in this group/);

      // The group holds exactly these, in this order: one added in front, one taken out.
      const set = await setGroupMembers(admin as never, lib.items, made.group_id, [d.id, b.id], 'Mitchell');
      assert.deepEqual(set.members, [{ item_id: d.id, slide_order: 1 }, { item_id: b.id, slide_order: 2 }]);
      assert.equal(set.group_name, 'The Boerne House', 'the name stays');
      assert.equal(markRows.get(dedupeKey(c))!.group_id, null, 'an item not named any more leaves the group');
      assert.equal(typeof markRows.get(dedupeKey(d))!.ready_at, 'string', 'an item added to a group is marked ready');
      await assert.rejects(setGroupMembers(admin as never, lib.items, made.group_id, ['nope'], 'Mitchell'), /None of these/);

      // Taking the mark "Marketing ready" back takes the item out of the group.
      await setMarketingReady(admin as never, lib.items, d.id, false, 'Mitchell');
      assert.equal(markRows.has(dedupeKey(d)), false, 'not posted and not marked: no row');
      assert.deepEqual(groupMembers(await readGalleryMarks(admin as never), made.group_id).map((m) => m.item_key), [dedupeKey(b)]);

      // The group ends; its item stays marked and stands alone.
      await dissolveGroup(admin as never, made.group_id);
      assert.equal(markRows.get(dedupeKey(b))!.group_id, null);
      assert.equal(typeof markRows.get(dedupeKey(b))!.ready_at, 'string');
      assert.deepEqual(groupSummaries((await loadRenderLibrary({ ...deps, fetchImpl: both }, cache, () => cache.at + 1000)).items), []);

      // A group of nothing that is in the gallery makes nothing.
      await assert.rejects(createGroup(admin as never, first.items, ['nope'], 'Nothing', 'Mitchell'), /None of these/);
      assert.equal(markRows.size, 3, 'nothing was made: the three items that are still marked');
      // A group of one item is a post of one picture.
      const single = await createGroup(admin as never, first.items, [d.id], 'One picture', 'Mitchell');
      assert.equal(single.members.length, 1);
      assert.equal(markRows.size, 4);
      await dissolveGroup(admin as never, single.group_id);
      for (const one of [a, b, c, d]) await setMarketingReady(admin as never, first.items, one.id, false, 'Mitchell');
      assert.equal(markRows.size, 0, 'the table ends empty');
    }
    }
  }
}

console.log('test-render-library: 14 checks passed');
