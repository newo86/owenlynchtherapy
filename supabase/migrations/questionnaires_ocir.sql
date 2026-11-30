-- Allow a third questionnaire: the OCI-R (Obsessive-Compulsive Inventory –
-- Revised). Widens the kind CHECK on both questionnaire tables from
-- ('values', 'cnip') to ('values', 'cnip', 'ocir'). Nothing else changes.
--
-- Safe for the code already deployed (it never writes 'ocir'), so apply this
-- BEFORE the code that sends OCI-R links. Idempotent: drops and re-adds the
-- two constraints by name.

alter table public.questionnaire_tokens drop constraint if exists questionnaire_tokens_kind_check;
alter table public.questionnaire_tokens
  add constraint questionnaire_tokens_kind_check check (kind in ('values', 'cnip', 'ocir'));

alter table public.questionnaire_responses drop constraint if exists questionnaire_responses_kind_check;
alter table public.questionnaire_responses
  add constraint questionnaire_responses_kind_check check (kind in ('values', 'cnip', 'ocir'));

-- Verify: expect two rows, each listing 'values', 'cnip' and 'ocir'.
select conrelid::regclass as table_name, pg_get_constraintdef(oid) as definition
from pg_constraint
where conname in ('questionnaire_tokens_kind_check', 'questionnaire_responses_kind_check')
order by 1;
