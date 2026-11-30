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

-- Password changes end every session through this table (the same one as
-- admin_session_state.sql; created here too so the two never depend on order).
create table if not exists public.admin_session_state (
  id          int primary key default 1 check (id = 1),
  valid_after timestamptz not null default 'epoch',
  updated_at  timestamptz not null default now()
);
insert into public.admin_session_state (id) values (1) on conflict (id) do nothing;
alter table public.admin_session_state enable row level security;
grant all on public.admin_session_state to service_role;

-- A two-factor code can be used once: remember the last accepted time step.
do $$
begin
  if to_regclass('public.admin_mfa') is not null then
    alter table public.admin_mfa add column if not exists last_step bigint;
  end if;
end $$;

alter table public.admin_credentials enable row level security;
alter table public.admin_password_resets enable row level security;
revoke all on public.admin_credentials from anon, authenticated;
revoke all on public.admin_password_resets from anon, authenticated;
grant all on public.admin_credentials to service_role;
grant all on public.admin_password_resets to service_role;

commit;

-- Verification: expect tables = 3, rls_on = 3 (last_step_column = 1 once admin_mfa exists).
select
  (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name in ('admin_credentials', 'admin_password_resets', 'admin_session_state')) as tables,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname in ('admin_credentials', 'admin_password_resets', 'admin_session_state') and c.relrowsecurity) as rls_on,
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'admin_mfa' and column_name = 'last_step') as last_step_column;
