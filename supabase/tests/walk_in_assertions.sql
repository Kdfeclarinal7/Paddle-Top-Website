-- Disposable database only
begin;
insert into auth.users(id,email) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','desk@example.test');
insert into public.owner_admin_users(user_id) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
update public.venue_settings set opening_time='08:00', closing_time='24:00',hold_duration_minutes=10;
insert into public.venue_rate_periods(start_time,end_time,hourly_rate_php)
values ('08:00','16:00',200),('16:00','24:00',300);
insert into public.court_closures(scope,reason,starts_at,ends_at)
values ('all_courts','Other',(current_date+2+time '12:00') at time zone 'Asia/Manila',
        (current_date+2+time '13:00') at time zone 'Asia/Manila');
with h as (
  insert into public.booking_holds(customer_user_id,court_id,starts_at,ends_at,hourly_rate_php,total_price_php,expires_at)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','court-1',
    (current_date+2+time '10:00') at time zone 'Asia/Manila',
    (current_date+2+time '11:00') at time zone 'Asia/Manila',200,200,now()+interval '10 minutes')
  returning *
)
insert into public.court_slot_claims(court_id,slot_start_at,claim_source,hold_id)
select court_id,starts_at,'hold',id from h;
set local role authenticated;
do $$
declare
  day date := current_date + 2;
  slots jsonb;
  result jsonb;
begin
  begin
    perform public.admin_walk_in_slots('court-1',day);
    raise exception 'Unauthorized access';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true);
  slots := public.admin_walk_in_slots('court-1',day);
  if jsonb_array_length(slots) is distinct from 16 or slots#>>'{2,status}' is distinct from 'Held'
    or slots#>>'{4,status}' is distinct from 'Closed' or slots#>>'{11,status}' is distinct from 'Open'
    then raise exception 'Incorrect availability %',slots; end if;
  result := public.admin_create_walk_in('court-1',day,'19:00','24:00','Evening',null,'cash',null);
  if (result->>'total_price_php')::numeric is distinct from 1500 then raise exception 'Wrong total'; end if;
  begin
    perform public.admin_create_walk_in('court-1',day,'17:00','20:00','Conflict',null,null,null);
    raise exception 'Stale selection accepted';
  exception when others then if sqlerrm not like '%no longer available%' then raise; end if; end;
  slots := public.admin_walk_in_slots('court-1',day);
  if slots#>>'{11,status}' is distinct from 'Booked' or slots#>>'{15,status}' is distinct from 'Booked'
    or public.admin_walk_in_slots('court-2',day)#>>'{11,status}' is distinct from 'Open'
    then raise exception 'Wrong court claims'; end if;
  result := public.admin_create_walk_in('court-1',day,'13:00','19:00','Adjacent',null,null,null);
  if (result->>'total_price_php')::numeric is distinct from 1500 then raise exception 'Mixed rate error'; end if;
end;
$$;
rollback;
