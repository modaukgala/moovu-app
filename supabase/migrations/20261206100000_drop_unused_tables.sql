-- Unused: no app code, database function or view references them. audit_logs (8 rows) backed up in supabase/archive/.
-- driver_payouts is kept: phase2_driver_finance_position reads it.
drop table if exists public.audit_logs;
drop table if exists public.driver_subscription_charges;
drop table if exists public.driver_subscriptions;
drop table if exists public.pricing_rules;
drop table if exists public.referral_relationships;
