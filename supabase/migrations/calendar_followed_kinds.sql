-- GOOGLE LEADS (3 Dec 2026): three more kinds of change the 5-minute calendar
-- job copies from Google Calendar by itself, each recorded here so it shows
-- under "Followed from Google" and can be undone for 7 days.
--   moved       a session moved to the time Google now shows (an occurrence
--               dragged, or a Tuesday series ended and a Monday one created)
--   added       a new Google event Owen organised, for exactly one active
--               client, became a session
--   reinstated  a session cancelled in the app a while ago, but present in
--               Google, was brought back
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
  check (kind in ('cancelled_occurrence', 'series_ended', 'interval_changed', 'moved', 'added', 'reinstated'));

commit;

-- Verification: expect 1 constraint listing all six kinds.
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.calendar_followed_changes'::regclass and contype = 'c';
