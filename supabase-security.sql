-- Security settings (already applied to the Comodel project; run in Supabase -> SQL Editor for a new project).

-- rls_auto_enable is the event-trigger function behind "ensure_rls", Supabase's option that turns on row-level
-- security for every new table in public. Only the database runs it; nobody needs to call it through the API
-- (/rest/v1/rpc/rls_auto_enable), so signed-out and signed-in visitors lose the right to.
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;

-- Every Comodel table has row-level security on and no policies on purpose: the browser never reads them directly,
-- only the server does, with the secret key. Supabase's linter lists that as "RLS enabled, no policy" (info only).
