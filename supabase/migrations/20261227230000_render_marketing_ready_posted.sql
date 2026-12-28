-- Render Gallery — "Posted": a picture that was used in a post is labelled, so it is not used again.
--
-- Mitch, 2026-12-27, 11:10 PM: "when a picture is used and posted need to make sure its labeled so
-- its not tried to be used again later on". Esry marks it when she queues or publishes it
-- (POST /api/renders/posted, with her key).
--
-- A row of render_marketing_ready is now one item of the gallery with what was said about it:
--   ready_at   — marked "Marketing ready" by Mitchell or Michael (before this file the row itself
--                was the mark, so rows that exist get ready_at from marked_at);
--   posted_*   — used in a post: when, by whom, where, and the address of the post when there is one.
-- An item can be posted without being marked ready (a one-off post Mitch asked for).

alter table public.render_marketing_ready
  add column if not exists ready_at timestamptz,
  add column if not exists posted_at timestamptz,
  add column if not exists posted_by text,
  add column if not exists posted_where text,
  add column if not exists posted_link text;

update public.render_marketing_ready
set ready_at = marked_at
where ready_at is null and posted_at is null;
