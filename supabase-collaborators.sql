-- Invite suggestions in Share. Applied to the Comodel Supabase project on 2026-11-29 (migration find_collaborators).
-- People who share at least one canvas with p_user, matched by email (start) or name (anywhere).
-- Only the Comodel server (secret key) can call it; browsers get "permission denied", so nobody can look up
-- arbitrary accounts or emails.
create or replace function public.find_collaborators(p_user uuid, p_query text, p_limit int default 8)
returns table (id uuid, email text, display_name text, color text, avatar_url text)
language sql
stable
security definer
set search_path = ''
as $$
  select u.id, u.email::text, p.display_name, p.color, p.avatar_url
  from auth.users u
  left join public.profiles p on p.id = u.id
  where u.id <> p_user
    and exists (
      select 1 from public.canvas_members me
      join public.canvas_members them on them.canvas_id = me.canvas_id
      where me.user_id = p_user and them.user_id = u.id
    )
    and (coalesce(p_query, '') = ''
         or u.email ilike p_query || '%'
         or p.display_name ilike '%' || p_query || '%')
  order by p.display_name nulls last, u.email
  limit least(greatest(coalesce(p_limit, 8), 1), 20);
$$;
revoke execute on function public.find_collaborators(uuid, text, int) from public, anon, authenticated;
grant execute on function public.find_collaborators(uuid, text, int) to service_role;
