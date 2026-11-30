-- Track cancelled and missed sessions (therapeutic agreement: more than 48
-- hours' notice = no charge; within 48 hours or a no-show = full fee).
--   cancelled_at          when it was recorded as cancelled
--   cancelled_by          'client' or 'therapist'
--   cancellation_notice   'early' (more than 48h, no charge) or 'late' (fee due)
--   fee_waived_at         Owen chose not to charge for this session
--   free_pass_used        true when this late cancellation used the client's
--                         free pass for the calendar year (once a year, Owen's
--                         choice each time; never for a no-show). Not null,
--                         default false.
-- All nullable. Sessions cancelled before this (or by the old Cancel button or
-- by following Google) have no values and show as "Not recorded".
--
-- The app works without these columns (it treats them as null; the buttons
-- that need them say a one-off database update is needed). Safe to re-run.

begin;

alter table public.sessions add column if not exists cancelled_at timestamptz;
alter table public.sessions add column if not exists cancelled_by text
  check (cancelled_by in ('client', 'therapist'));
alter table public.sessions add column if not exists cancellation_notice text
  check (cancellation_notice in ('early', 'late'));
alter table public.sessions add column if not exists fee_waived_at timestamptz;
alter table public.sessions add column if not exists free_pass_used boolean not null default false;

-- At most one free pass per client per calendar year (Europe/Dublin), enforced
-- by the database so two saves at once cannot both win.
-- `create index if not exists` never changes an existing index, so drop first.
drop index if exists public.sessions_free_pass_once_a_year;
create unique index if not exists sessions_free_pass_once_a_year
  on public.sessions (client_id, (extract(year from (session_date at time zone 'Europe/Dublin'))))
  where free_pass_used and status = 'cancelled';

commit;

-- Verification: expect columns = 5 and index = 1.
select
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'sessions'
      and column_name in ('cancelled_at', 'cancelled_by', 'cancellation_notice', 'fee_waived_at', 'free_pass_used')) as columns,
  (select count(*) from pg_indexes
    where schemaname = 'public' and indexname = 'sessions_free_pass_once_a_year') as index;
