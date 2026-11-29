-- Named versions (snapshots) of a canvas: its tables, columns, links and positions at one moment.
-- Applied to the Comodel Supabase project on 2026-11-30 (migration canvas_versions).
-- Read and written only by the Comodel server (secret key); browsers get "permission denied". Removed with the canvas.
create table if not exists public.canvas_versions (
  id uuid primary key default gen_random_uuid(),
  canvas_id text not null references public.boards(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  data jsonb not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists canvas_versions_canvas_idx on public.canvas_versions (canvas_id, created_at desc);
alter table public.canvas_versions enable row level security;
revoke all on public.canvas_versions from anon, authenticated;
