-- Run once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- Stores each schema board as one row. Only the server (with the service role key) can read or write it.
create table if not exists public.boards (
  id text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

-- Row level security on, with no policies: the public anon key can't touch this table.
alter table public.boards enable row level security;
