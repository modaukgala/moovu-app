-- Allow ending a trip before the minimum duration when the customer gave the
-- End OTP (present and agreeing), an admin completes it, or the driver's fresh
-- GPS is within 400 m of the destination. Everything else stays blocked.
do $mig$
declare d text; old_line text := $o$if v_elapsed<v_min then raise exception 'Minimum trip duration has not elapsed' using errcode='P0001'; end if;$o$;
new_line text := $n$if v_elapsed<v_min and p_mode not in ('otp','admin') and not exists(
    select 1 from public.drivers dr where dr.id=t.driver_id and dr.lat is not null and dr.lng is not null
      and t.dropoff_lat is not null and t.dropoff_lng is not null
      and dr.last_seen > now() - interval '3 minutes'
      and 2*6371*asin(sqrt(power(sin(radians(t.dropoff_lat-dr.lat)/2),2)
        + cos(radians(dr.lat))*cos(radians(t.dropoff_lat))*power(sin(radians(t.dropoff_lng-dr.lng)/2),2))) <= 0.4)
  then raise exception 'Minimum trip duration has not elapsed' using errcode='P0001'; end if;$n$;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='phase05b_complete_trip';
  if position(old_line in d)=0 then raise exception 'phase05b_complete_trip minimum-duration line not found'; end if;
  execute replace(d, old_line, new_line);
end $mig$;
