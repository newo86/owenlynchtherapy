-- "Ask clients to sign the agreement again": Owen asks existing clients to
-- read and agree to the therapeutic agreement and privacy policy again (for
-- example after a move to a new room). Consents only, not the full intake.
--
-- Only a SHA-256 hash of the private link token is stored; the raw token
-- exists only in the email link. A request is single-use (signed_at) and
-- expires after 30 days. Row level security is on with no public policies:
-- only the server (service role) reads or writes this table.
--
-- Optional: the app works without it. The two new buttons answer "Needs a
-- one-off database update" and nothing else is affected. Safe to re-run.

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

alter table public.agreement_requests enable row level security;
grant all on public.agreement_requests to service_role;
