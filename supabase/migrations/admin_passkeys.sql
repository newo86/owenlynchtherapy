-- Passkey sign-in: Face ID on Owen's iPhone, Touch ID on his MacBook (OPTIONAL migration).
--   admin_passkeys            one row per registered device: the PUBLIC key only (the
--                             private key never leaves the device), a signature counter,
--                             a name Owen chose, and revoked_at when he removes it.
--   admin_passkey_challenges  one-time challenges for registering and signing in:
--                             5-minute expiry, single use (the code claims a row with a
--                             conditional update on used_at is null and expires_at > now()).
-- Without this migration nothing changes: the sign-in screen shows the password form
-- only, and the passkey routes refuse. These are credentials, not client data, so they
-- are NOT in the backup export.
-- Both tables are server-only: RLS on, no policies, no access for anon or authenticated.
-- Break-glass (lost or stolen device, from the Supabase SQL editor):
--   update public.admin_passkeys set revoked_at = now() where revoked_at is null;
-- Safe to re-run.

begin;

create table if not exists public.admin_passkeys (
  id            uuid primary key default gen_random_uuid(),
  credential_id text unique not null,            -- base64url
  public_key    text not null,                   -- base64url (COSE key)
  counter       bigint not null default 0,
  transports    text[],
  device_label  text not null,
  backed_up     boolean not null default false,   -- synced (e.g. iCloud Keychain) to other devices
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz
);

create table if not exists public.admin_passkey_challenges (
  id         uuid primary key default gen_random_uuid(),
  challenge  text not null,
  purpose    text not null check (purpose in ('register', 'login')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '5 minutes'),
  used_at    timestamptz,
  binding_hash text                              -- SHA-256 of a per-browser nonce cookie (register only)
);

alter table public.admin_passkeys add column if not exists backed_up boolean not null default false;
alter table public.admin_passkey_challenges add column if not exists binding_hash text;

create unique index if not exists admin_passkey_challenges_challenge_key
  on public.admin_passkey_challenges (challenge);

alter table public.admin_passkeys enable row level security;
alter table public.admin_passkey_challenges enable row level security;
revoke all on public.admin_passkeys from anon, authenticated;
revoke all on public.admin_passkey_challenges from anon, authenticated;
grant all on public.admin_passkeys to service_role;
grant all on public.admin_passkey_challenges to service_role;

commit;

-- Verification: expect tables = 2, rls_on = 2, policies = 0.
select
  (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name in ('admin_passkeys', 'admin_passkey_challenges')) as tables,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname in ('admin_passkeys', 'admin_passkey_challenges') and c.relrowsecurity) as rls_on,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename in ('admin_passkeys', 'admin_passkey_challenges')) as policies;
