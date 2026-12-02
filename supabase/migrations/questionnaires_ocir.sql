-- OCI-R (Obsessive-Compulsive Inventory – Revised) as a third client
-- questionnaire kind, 'ocir'. The kind columns are constrained to
-- ('values', 'cnip'), so widen both check constraints.
--
-- Optional: without it the dashboard works as before, but sending the OCI-R
-- fails to create the link (the old constraint refuses 'ocir').
-- Idempotent and safe to re-run. Changes no rows.

begin;

alter table public.questionnaire_tokens    drop constraint if exists questionnaire_tokens_kind_check;
alter table public.questionnaire_responses drop constraint if exists questionnaire_responses_kind_check;

alter table public.questionnaire_tokens
  add constraint questionnaire_tokens_kind_check check (kind in ('values', 'cnip', 'ocir'));
alter table public.questionnaire_responses
  add constraint questionnaire_responses_kind_check check (kind in ('values', 'cnip', 'ocir'));

commit;

-- Verify: expect 2 rows, each definition listing 'values', 'cnip' and 'ocir'.
select conrelid::regclass as table_name, conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conname in ('questionnaire_tokens_kind_check', 'questionnaire_responses_kind_check')
order by 1;
