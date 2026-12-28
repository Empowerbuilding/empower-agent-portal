-- Render Gallery — groups: the items that belong together in one post (a carousel).
--
-- Mitch, 2026-12-27, 11:18 PM: "we need to be able to gourp marketing ready content togethewr so
-- you know to use that group for one post. bc liek mcihael said alot of times its be a carusel.
-- dont want you brekaing them up between psots".
--
-- A group has no table of its own: it is the rows of render_marketing_ready that carry one
-- group_id. Each of them also carries the name, and its place in the post (slide_order, 1..N).
-- An item is in one group at most. To group items is to mark them "Marketing ready".

alter table public.render_marketing_ready
  add column if not exists group_id uuid,
  add column if not exists group_name text,
  add column if not exists slide_order integer;
