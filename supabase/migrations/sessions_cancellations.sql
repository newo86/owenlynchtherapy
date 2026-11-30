-- Track cancelled and missed sessions (therapeutic agreement: more than 48
-- hours' notice = no charge; within 48 hours or a no-show = full fee).
--   cancelled_at          when it was recorded as cancelled
--   cancelled_by          'client' or 'therapist'
--   cancellation_notice   'early' (more than 48h, no charge) or 'late' (fee due)
--   fee_waived_at         Owen chose not to charge for this session
-- All nullable. Sessions cancelled before this (or by the old Cancel button or
-- by following Google) have no values and show as "Not recorded".
--
-- The app works without these columns (it treats them as null; the buttons
-- that need them say a one-off database update is needed). Safe to re-run.

alter table public.sessions add column if not exists cancelled_at timestamptz;
alter table public.sessions add column if not exists cancelled_by text
  check (cancelled_by in ('client', 'therapist'));
alter table public.sessions add column if not exists cancellation_notice text
  check (cancellation_notice in ('early', 'late'));
alter table public.sessions add column if not exists fee_waived_at timestamptz;
