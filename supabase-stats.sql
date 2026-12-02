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
create index if not exists site_events_at_idx on public.site_events (at desc);
-- Where a visit came from (added 2026-12-02): 'google', 'reddit', 'direct', another site's name, or a ?ref= tag.
-- Null = a click from one Comodel page to another. Safe to run again; until it has run, visits are saved without it.
alter table public.site_events add column if not exists source text check (char_length(source) <= 40);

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
