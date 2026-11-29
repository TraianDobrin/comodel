-- Personal access tokens for AI assistants (the MCP endpoint at /mcp). Applied to the Comodel Supabase project on
-- 2026-11-29 (migration api_tokens). Only a SHA-256 hash of each token is stored; the token itself is shown to its
-- owner once. Read and written only by the Comodel server (secret key); browsers get "permission denied".
create table if not exists public.api_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  token_hash text not null unique,
  prefix text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index if not exists api_tokens_user_idx on public.api_tokens (user_id);
alter table public.api_tokens enable row level security;
revoke all on public.api_tokens from anon, authenticated;
