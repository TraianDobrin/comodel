-- Site stats. Applied to the Schema Board Supabase project on 2026-11-29.
-- Visit log for the Stats page (/stats). Written and read only by the Schema Board server; no public access.
-- visitor = a random id from a first-party cookie (no IP address or other personal data is stored).
create table if not exists public.site_events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  kind text not null check (kind in ('page', 'canvas_open')),
  page text,                         -- 'board', 'canvases', 'login' (for kind = 'page')
  visitor text check (char_length(visitor) <= 40),
  user_id uuid references auth.users(id) on delete set null,
  canvas_id text                     -- no foreign key: keep history when a canvas is deleted
);
-- 2026-12-06: where a visit came from (the other site's name, or ?utm_source) and the kind of device
alter table public.site_events
  add column if not exists ref text check (char_length(ref) <= 80),
  add column if not exists device text check (device in ('desktop', 'mobile', 'tablet'));
create index if not exists site_events_at_idx on public.site_events (at desc);

-- Who can open the Stats page (only the site owner).
create table if not exists public.site_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.site_events enable row level security;
alter table public.site_admins enable row level security;
revoke all on table public.site_events, public.site_admins from anon, authenticated;

-- To let someone else see stats:
-- insert into public.site_admins (user_id) values ('<auth user id>');

-- Dec 6: browser family on page views, and time on page (kind = 'stay': a page view id and seconds on screen).
alter table public.site_events add column if not exists browser text;
alter table public.site_events add column if not exists secs integer;
alter table public.site_events add column if not exists pv text;
-- The kind check has to allow 'stay' (it only allowed 'page' and 'canvas_open', so every batch with a time report was refused)
alter table public.site_events drop constraint if exists site_events_kind_check;
alter table public.site_events add constraint site_events_kind_check check (kind = any (array['page','canvas_open','stay']));
alter table public.site_events add constraint site_events_browser_check check (char_length(browser) <= 20);
alter table public.site_events add constraint site_events_secs_check check (secs between 0 and 21600);
alter table public.site_events add constraint site_events_pv_check check (char_length(pv) <= 20);
