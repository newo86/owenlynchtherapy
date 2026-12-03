-- GOOGLE LEADS (3 Dec 2026): three more kinds of change the 5-minute calendar
-- job copies from Google Calendar by itself, each recorded here so it shows
-- under "Followed from Google" and can be undone for 7 days.
--   moved       a session moved to the time Google now shows (an occurrence
--               dragged, or a Tuesday series ended and a Monday one created)
--   added       a new Google event Owen organised, for exactly one active
--               client, became a session
--   reinstated  a session the follower cancelled (or that Owen re-created or
--               edited in Google after cancelling) was brought back
--   google_deleted  the app deleted ONE Google occurrence again for a session
--               it cancelled (the app's own change; logged, not undoable)
-- Also adds sessions.updated_at (set by a trigger on every update) so the job can
-- tell an app edit from an older Google one. Without it the job never moves a
-- session automatically.
-- Widens the CHECK from calendar_followed_changes.sql. Until this is applied
-- the job does NOT decide any of these three (it probes the constraint);
-- deletions and repeat changes keep working.
--
-- Safe to re-run.

begin;

-- Drop whatever CHECK currently limits `kind` (its generated name can differ).
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.calendar_followed_changes'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%kind%'
  loop
    execute format('alter table public.calendar_followed_changes drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.calendar_followed_changes
  add constraint calendar_followed_changes_kind_check
  check (kind in ('cancelled_occurrence', 'series_ended', 'interval_changed', 'moved', 'added', 'reinstated', 'google_deleted'));

-- When a session row was last changed (any write).
alter table public.sessions add column if not exists updated_at timestamptz not null default now();

create or replace function public.sessions_set_updated_at() returns trigger
language plpgsql
set search_path = ''
as $f$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$f$;

drop trigger if exists sessions_set_updated_at on public.sessions;
create trigger sessions_set_updated_at before update on public.sessions
  for each row execute function public.sessions_set_updated_at();

commit;

-- Verification: expect 1 constraint listing all seven kinds, then updated_at = 1.
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.calendar_followed_changes'::regclass and contype = 'c';

select count(*) as updated_at from information_schema.columns
where table_schema = 'public' and table_name = 'sessions' and column_name = 'updated_at';
