-- Dashboard password you can change and reset (OPTIONAL migration).
--   admin_credentials      the current password as a scrypt hash (one row, id = 1).
--                          While there is no row, the dashboard password is the
--                          INTAKE_ADMIN_SECRET env var, exactly as before.
--                          Break-glass: delete the row in Supabase and the env
--                          password works again.
--   admin_password_resets  "Forgot password?" links: only a SHA-256 of the token
--                          is stored; 30-minute expiry; single use.
-- Without this migration everything works as today and "Forgot password?" says
-- it is not set up yet. Both tables are server-only: RLS on, no access for the
-- anon or authenticated roles. Safe to re-run.

begin;

create table if not exists public.admin_credentials (
  id            smallint primary key check (id = 1),
  password_hash text not null,
  updated_at    timestamptz
);

create table if not exists public.admin_password_resets (
  id         uuid primary key default gen_random_uuid(),
  token_hash text unique not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at    timestamptz
);

alter table public.admin_credentials enable row level security;
alter table public.admin_password_resets enable row level security;
revoke all on public.admin_credentials from anon, authenticated;
revoke all on public.admin_password_resets from anon, authenticated;
grant all on public.admin_credentials to service_role;
grant all on public.admin_password_resets to service_role;

commit;

-- Verification: expect tables = 2 and rls_on = 2.
select
  (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name in ('admin_credentials', 'admin_password_resets')) as tables,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname in ('admin_credentials', 'admin_password_resets') and c.relrowsecurity) as rls_on;
