-- Render Gallery — the items marked "Marketing ready".
--
-- Mitch, 2026-12-27, 10:38 PM: "all that we need is to be able to mark the images we like in that
-- gallery as marketing ready so that esry can pull from those only instead of all of them".
--
-- One row for one file of the gallery (lib/render-library.ts). The old button under each picture
-- saved into render_gallery "on conflict (image_url)", a column without a unique rule, so the
-- database refused every click (42P10). This table has its unique rule on item_key.
--
-- Read and written by the portal server only (service key), for Mitchell and Michael.
create table if not exists public.render_marketing_ready (
  id uuid primary key default gen_random_uuid(),
  -- kind and file of the item, as the gallery tells one file from another
  item_key text not null unique,
  item_id text not null,
  url text not null,
  kind text not null check (kind in ('picture', 'video', 'concept_card')),
  thumb_url text,
  source text,
  account text,
  title text,
  item_created_at timestamptz,
  marked_by text not null,
  marked_at timestamptz not null default now()
);

alter table public.render_marketing_ready enable row level security;
-- No policy on purpose: nobody reads or writes this table through the browser's key.
