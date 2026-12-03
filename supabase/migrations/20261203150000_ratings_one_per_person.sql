-- Allow both the rider and the driver to rate the same trip (was: one rating per trip in total).
alter table public.trip_ratings drop constraint if exists trip_ratings_trip_id_key;
create unique index if not exists trip_ratings_trip_reviewer_role_uidx
  on public.trip_ratings (trip_id, coalesce(reviewer_role, 'customer'));
