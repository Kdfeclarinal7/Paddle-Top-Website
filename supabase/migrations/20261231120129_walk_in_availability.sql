-- Owner preview only. admin_create_walk_in still locks and checks all claims
-- at submission. Unlike public booking, the current hour is eligible.
create function private.admin_walk_in_slots(p_court_id text, p_date date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  opens time;
  closes time;
begin
  perform private.require_owner();
  if p_date is null then raise exception 'Choose a date'; end if;
  if not exists(select from public.courts where id=p_court_id and enabled) then
    raise exception 'This court is unavailable';
  end if;
  select opening_time,closing_time into opens,closes from public.venue_settings where id=1;
  if opens is null or closes is null or closes<=opens then
    raise exception 'Set operating hours in Settings first';
  end if;
  perform private.lock_court(p_court_id);
  perform private.phase3_cleanup_expired_holds(p_court_id);
  return (
    select jsonb_agg(jsonb_build_object(
      'time',to_char(t at time zone 'Asia/Manila','HH24:MI'),
      'price',private.rate_for_hour((t at time zone 'Asia/Manila')::time),
      'status',case
        when t + interval '1 hour' <= clock_timestamp() then 'Past'
        when exists(select from public.court_closures cl where cl.active
          and (cl.scope='all_courts' or cl.court_id=p_court_id)
          and cl.starts_at<t+interval '1 hour' and cl.ends_at>t) then 'Closed'
        when c.claim_source='hold' then 'Held'
        when c.court_id is not null then 'Booked'
        else 'Open' end
    ) order by t)
    from generate_series((p_date+opens) at time zone 'Asia/Manila',
      (p_date+closes) at time zone 'Asia/Manila' - interval '1 hour',interval '1 hour') as slots(t)
    left join public.court_slot_claims c on c.court_id=p_court_id and c.slot_start_at=t
  );
end;
$$;
create function public.admin_walk_in_slots(p_court_id text,p_date date)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.admin_walk_in_slots(p_court_id,p_date);
$$;
revoke all on function private.admin_walk_in_slots(text,date), public.admin_walk_in_slots(text,date) from public,anon;
grant execute on function private.admin_walk_in_slots(text,date), public.admin_walk_in_slots(text,date) to authenticated;
