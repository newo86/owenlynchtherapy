-- "Ask clients to sign the agreement again": Owen asks existing clients to
-- read and agree to the therapeutic agreement and privacy policy again (for
-- example after a move to a new room). Consents only, not the full intake.
--
-- Only a SHA-256 hash of the private link token is stored; the raw token
-- exists only in the email link. A request is single-use (signed_at) and
-- expires after 30 days. Row level security is on with no public policies and
-- no grants to anon/authenticated: only the server (service role) reads or
-- writes this table.
--
-- One open claim per client: a row with sent_at null is a claim made before
-- the email goes out, and a second concurrent claim for the same client is
-- rejected by the partial unique index below (the app reads that as "already
-- asked").
--
-- Optional: the app works without it. The new buttons answer "Needs a
-- one-off database update" and nothing else is affected. Safe to re-run.

begin;

create table if not exists public.agreement_requests (
  id                            uuid primary key default gen_random_uuid(),
  client_id                     uuid not null references public.clients(id) on delete cascade,
  token_hash                    text not null unique,
  sent_at                       timestamptz,
  expires_at                    timestamptz not null,
  signed_at                     timestamptz,
  consent_therapeutic_agreement boolean,
  consent_privacy_policy        boolean,
  consent_data_storage          boolean,
  agreement_version             text,
  created_at                    timestamptz not null default now()
);

create index if not exists agreement_requests_client_idx
  on public.agreement_requests (client_id, created_at desc);

create unique index if not exists agreement_requests_one_open
  on public.agreement_requests (client_id)
  where signed_at is null and sent_at is null;

alter table public.agreement_requests enable row level security;
revoke all on public.agreement_requests from anon, authenticated;
grant all on public.agreement_requests to service_role;

commit;

-- Verification: expect rls_enabled = true, anon_or_authenticated_grants = 0,
-- and the one_open index present.
select
  (select relrowsecurity from pg_class where oid = 'public.agreement_requests'::regclass) as rls_enabled,
  (select count(*) from information_schema.role_table_grants
     where table_schema = 'public' and table_name = 'agreement_requests'
       and grantee in ('anon', 'authenticated')) as anon_or_authenticated_grants,
  exists (select 1 from pg_indexes where schemaname = 'public'
            and indexname = 'agreement_requests_one_open') as one_open_index;
