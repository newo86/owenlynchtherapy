-- "Delete session" = booked by mistake. The row stays (so Google sync can't
-- bring it back) but deleted_at marks it as not a real session: it never shows
-- as a cancellation, a fee, income or history. OPTIONAL: without this column
-- the delete button works as before (status 'cancelled' only) and the session
-- may show as "Not recorded" in Cancelled and missed. Safe to re-run.

begin;

alter table public.sessions add column if not exists deleted_at timestamptz;

commit;

-- Verification: expect 1.
select count(*) as deleted_at_column
from information_schema.columns
where table_schema = 'public' and table_name = 'sessions' and column_name = 'deleted_at';
