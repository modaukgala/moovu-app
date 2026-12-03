-- Let drivers save payout details with only a PayShap ID (bank fields optional).
alter table public.driver_payout_accounts
  alter column bank_name drop not null,
  alter column account_number drop not null,
  alter column branch_code drop not null,
  alter column account_type drop not null;
alter table public.driver_payout_accounts drop constraint if exists driver_payout_accounts_payshap_or_bank_check;
alter table public.driver_payout_accounts add constraint driver_payout_accounts_payshap_or_bank_check
  check (nullif(trim(coalesce(payshap_id, '')), '') is not null
         or (bank_name is not null and account_number is not null and branch_code is not null and account_type is not null));
