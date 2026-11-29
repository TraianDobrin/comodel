-- Canvas access rules. Applied to the Schema Board Supabase project on 2026-11-29.
-- Who may use each canvas. Read and written only by the Schema Board server (secret key); no public access.
create table if not exists public.canvas_members (
  canvas_id text not null references public.boards(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('view', 'edit', 'admin')),
  added_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (canvas_id, user_id)
);

-- Invites by email, for people who may not have an account yet. Turned into a membership when they sign in.
create table if not exists public.canvas_invites (
  canvas_id text not null references public.boards(id) on delete cascade,
  email text not null check (email = lower(email)),
  role text not null check (role in ('view', 'edit', 'admin')),
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (canvas_id, email)
);

-- "Request access" from people who opened a link they can't see; admins approve or deny.
create table if not exists public.canvas_requests (
  canvas_id text not null references public.boards(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (canvas_id, user_id)
);

create index if not exists canvas_members_user_idx on public.canvas_members (user_id);
create index if not exists canvas_invites_email_idx on public.canvas_invites (email);

alter table public.canvas_members enable row level security;
alter table public.canvas_invites enable row level security;
alter table public.canvas_requests enable row level security;
revoke all on table public.canvas_members, public.canvas_invites, public.canvas_requests from anon, authenticated;

-- (On the live project, the two canvases made before accounts existed were given one admin here.)
