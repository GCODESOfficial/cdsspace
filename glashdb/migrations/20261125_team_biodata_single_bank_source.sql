-- 20261125_team_biodata_single_bank_source.sql
--
-- One account number, in one place.
--
-- The biodata table was given its own bank columns before it was noticed that
-- team_members already carries bank_name, account_name, account_number and
-- date_of_birth, and that those are the ones the HR dossier displays, the
-- finance screens read and the birthday reminders run on.
--
-- Two copies of a salary account is not a tidiness problem. It is the setup
-- where a person updates their details, payroll reads the other row, and the
-- money goes to an account they closed. The same goes for a birth date: the
-- reminder would stay silent while the biodata record knew the answer all
-- along.
--
-- So biodata keeps only the part that is genuinely its own: whether the
-- details have been confirmed and therefore locked. The values live where
-- they already lived. The table is new and empty, so nothing is lost here.

alter table public.team_biodata
  drop column if exists bank_name,
  drop column if exists bank_account_name,
  drop column if exists bank_account_number,
  drop column if exists date_of_birth;

comment on column public.team_biodata.bank_locked is
  'True once the member confirms their account details, which live on team_members. Only a finance officer can lift it, and lifting it is recorded in team_biodata_bank_unlocks.';
