-- "No receipt needed": Owen can clear a paid session from "Needs receipt"
-- without emailing anything (a receipt from May is not worth sending in
-- November). The session stays paid; this only records that no receipt is
-- wanted. Nullable: null = not decided. Cleared again by Undo.
--
-- The app works without this column (the filter treats it as null and the
-- "No receipt needed" route answers "Needs a one-off database update"), so it
-- can ship before this is applied. Safe to re-run.

alter table public.sessions add column if not exists receipt_not_needed_at timestamptz;
