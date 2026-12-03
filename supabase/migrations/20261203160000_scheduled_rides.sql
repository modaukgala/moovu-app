-- Scheduled rides: allow the 'scheduled' trip status and let a driver reserve a ride ahead of time.
alter table public.trips drop constraint if exists trips_status_check;
alter table public.trips add constraint trips_status_check
  check (status = any (array['requested','offered','assigned','arrived','ongoing','completed','cancelled','scheduled']));

alter table public.trips
  add column if not exists scheduled_driver_id uuid references public.drivers(id) on delete set null,
  add column if not exists scheduled_claimed_at timestamptz,
  add column if not exists scheduled_golive_sent_at timestamptz,
  add column if not exists scheduled_checkin_sent_at timestamptz;

create index if not exists trips_scheduled_upcoming_idx
  on public.trips (scheduled_for) where status = 'scheduled';
