-- Profiles for Comodel accounts. Applied to the Comodel Supabase project on 2026-11-29.
-- One profile per account, created automatically when someone signs up.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 60),
  color text not null default '#0d7480' check (color ~ '^#[0-9a-fA-F]{6}$'),
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- Signed-in people can see everyone's profile (names on the board); each person can only change their own.
create policy "profiles are visible to signed-in users" on public.profiles
  for select to authenticated using (true);
create policy "people update their own profile" on public.profiles
  for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

-- Create the profile on sign-up: name from the sign-up form, else the name Google gives (full_name / name),
-- else the part of the email before @; a random color; Google's photo link in avatar_url.
-- (Updated for Google sign-in on 2026-11-29, migration profile_name_from_google.)
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name, color, avatar_url)
  values (
    new.id,
    left(coalesce(
      nullif(trim(new.raw_user_meta_data->>'display_name'), ''),
      nullif(trim(new.raw_user_meta_data->>'full_name'), ''),
      nullif(trim(new.raw_user_meta_data->>'name'), ''),
      split_part(new.email, '@', 1),
      'New user'), 60),
    (array['#0d7480','#b86a00','#7a4fd1','#c2410c','#2f7d32','#b3261e','#1d6fb8','#a21caf'])[1 + floor(random() * 8)::int],
    nullif(coalesce(new.raw_user_meta_data->>'avatar_url', new.raw_user_meta_data->>'picture'), '')
  );
  return new;
end;
$$;

-- Only the auth system calls this; nobody can call it through the API.
revoke execute on function public.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
