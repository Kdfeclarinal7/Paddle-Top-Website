-- Time-based pricing and the 24:00 (midnight) close.
-- DISPOSABLE PostgreSQL ONLY (see run_sql_tests.sh). Everything rolls back.
begin;

create function pg_temp.expect_error(p_sql text, p_message_like text)
returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'EXPECTED FAILURE DID NOT HAPPEN: %', p_sql;
exception when others then
  if sqlerrm like 'EXPECTED FAILURE%' then raise; end if;
  if sqlerrm not like p_message_like then
    raise exception 'Wrong error for %: got "%", wanted like "%"', p_sql, sqlerrm, p_message_like;
  end if;
end;
$$;

insert into auth.users(id, email, raw_user_meta_data) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a@example.test', '{"full_name":"Customer A"}'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'b@example.test', '{}'),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'owner@example.test', '{"full_name":"Owner"}');
insert into public.owner_admin_users(user_id) values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc');

-- ---------------------------------------------------------------- authorization

do $test$
begin
  if not has_table_privilege('anon', 'public.venue_rate_periods', 'SELECT') then
    raise exception 'rates must be publicly readable'; end if;
  if has_table_privilege('anon', 'public.venue_rate_periods', 'INSERT')
     or has_table_privilege('authenticated', 'public.venue_rate_periods', 'UPDATE')
     or has_table_privilege('authenticated', 'public.venue_rate_periods', 'DELETE')
     or has_function_privilege('anon', 'public.admin_set_rate_periods(jsonb)', 'EXECUTE')
  then raise exception 'rates are writable outside the owner RPC'; end if;
end $test$;

set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select pg_temp.expect_error($$select public.admin_set_rate_periods('[]')$$, 'Owner access required');
reset role;

-- ---------------------------------------------------------------- owner setup: 8 AM to midnight

set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select public.admin_update_venue_settings('PT', null, '08:00', '24:00', 14, 0, 10, null, null, null, null, false);
select pg_temp.expect_error($$select public.admin_update_venue_settings('PT', null, '08:00', '00:00', 14, 0, 10, null, null, null, null, false)$$,
  'Operating hours must be whole hours%');

-- Flat rate unset and no periods: not configured.
do $test$
begin
  if (public.get_court_availability(current_date + 3)->>'configured')::boolean then
    raise exception 'booking must be unconfigured without any rate'; end if;
end $test$;

select pg_temp.expect_error($$select public.admin_set_rate_periods('[{"start_time":"08:00","end_time":"17:00","hourly_rate_php":200},{"start_time":"16:00","end_time":"24:00","hourly_rate_php":300}]')$$,
  'Rate periods overlap%');
select pg_temp.expect_error($$select public.admin_set_rate_periods('[{"start_time":"16:00","end_time":"16:00","hourly_rate_php":300}]')$$,
  'Each rate needs%');
select pg_temp.expect_error($$select public.admin_set_rate_periods('[{"start_time":"08:30","end_time":"16:00","hourly_rate_php":300}]')$$,
  'Each rate needs%');
select pg_temp.expect_error($$select public.admin_set_rate_periods('[{"start_time":"08:00","end_time":"16:00","hourly_rate_php":-1}]')$$,
  'Each rate needs%');
select pg_temp.expect_error($$select public.admin_set_rate_periods('{"start_time":"08:00"}')$$,
  'Rates must be a list%');

-- A gap (12-13 has no rate) leaves booking unconfigured.
select public.admin_set_rate_periods('[{"start_time":"08:00","end_time":"12:00","hourly_rate_php":200},{"start_time":"13:00","end_time":"24:00","hourly_rate_php":300}]');
do $test$
begin
  if (public.get_court_availability(current_date + 3)->>'configured')::boolean then
    raise exception 'a gap in rates must leave booking unconfigured'; end if;
end $test$;

select public.admin_set_rate_periods('[{"start_time":"08:00","end_time":"16:00","hourly_rate_php":200},{"start_time":"16:00","end_time":"24:00","hourly_rate_php":300}]');
reset role;

-- ---------------------------------------------------------------- price_for_range boundaries

do $test$
declare d date := current_date + 3;
  tz constant text := 'Asia/Manila';
begin
  if private.price_for_range((d + time '15:00') at time zone tz, (d + time '16:00') at time zone tz) <> 200
  then raise exception '3-4 PM must cost 200'; end if;
  if private.price_for_range((d + time '16:00') at time zone tz, (d + time '17:00') at time zone tz) <> 300
  then raise exception '4-5 PM must cost 300'; end if;
  if private.price_for_range((d + time '14:00') at time zone tz, (d + time '17:00') at time zone tz) <> 700
  then raise exception '2-5 PM must cost 200+200+300'; end if;
  if private.price_for_range((d + time '23:00') at time zone tz, (d + time '24:00') at time zone tz) <> 300
  then raise exception '11 PM-12 AM must cost 300'; end if;
end $test$;

-- ---------------------------------------------------------------- availability shows per-slot prices

set local role anon;
do $test$
declare v jsonb := public.get_court_availability(current_date + 3);
  v_slots jsonb := v->'courts'->0->'slots';
begin
  if not (v->>'configured')::boolean then raise exception 'booking should be configured'; end if;
  if jsonb_array_length(v_slots) <> 16 then raise exception 'expected 16 hourly slots 8 AM-12 AM, got %', jsonb_array_length(v_slots); end if;
  if v_slots->0->>'time' <> '08:00' or (v_slots->0->>'price_php')::numeric <> 200 then
    raise exception 'first slot should be 08:00 at 200: %', v_slots->0; end if;
  if (v_slots->7->>'price_php')::numeric <> 200 or (v_slots->8->>'price_php')::numeric <> 300 then
    raise exception '15:00 should be 200 and 16:00 should be 300'; end if;
  if v_slots->15->>'time' <> '23:00' or v_slots->15->>'status' <> 'available'
     or (v_slots->15->>'price_php')::numeric <> 300 then
    raise exception 'the 11 PM slot should be bookable at 300: %', v_slots->15; end if;
end $test$;
reset role;

-- ---------------------------------------------------------------- holds use the server price

set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
do $test$
declare v jsonb := public.create_booking_hold('court-1', current_date + 3, '14:00', '17:00');
begin
  if (v->>'total_price_php')::numeric <> 700 or (v->>'hourly_rate_php')::numeric <> 233.33 then
    raise exception 'hold 2-5 PM should total 700 (avg 233.33): %', v; end if;
end $test$;

set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
do $test$
declare v jsonb := public.create_booking_hold('court-2', current_date + 3, '23:00', '24:00');
begin
  if (v->>'total_price_php')::numeric <> 300
     or (v->>'ends_at')::timestamptz <> ((current_date + 4) + time '00:00') at time zone 'Asia/Manila' then
    raise exception 'the 11 PM hold should end at midnight Manila and cost 300: %', v; end if;
end $test$;

-- ---------------------------------------------------------------- walk-ins and extensions

set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select pg_temp.expect_error($$select public.create_booking_hold('court-3', current_date + 3, '07:00', '08:00')$$,
  'Select consecutive whole hours inside operating hours');
do $test$
declare v jsonb := public.admin_create_walk_in('court-3', current_date + 3, '15:00', '17:00', 'Walk In', null, 'cash', null);
  v_tx numeric;
begin
  if (v->>'total_price_php')::numeric <> 500 then raise exception 'walk-in 3-5 PM should be 200+300: %', v; end if;
  select amount_php into v_tx from public.financial_transactions where reservation_id = (v->>'id')::uuid;
  if v_tx <> 500 then raise exception 'walk-in ledger should record 500'; end if;
end $test$;

do $test$
declare v jsonb := public.admin_create_walk_in('court-4', current_date + 3, '14:00', '16:00', 'Extend Me', null, 'cash', null);
  v_ext jsonb;
  v_added numeric;
begin
  v_ext := public.admin_extend_reservation((v->>'id')::uuid, 2, 'gcash');
  select amount_php into v_added from public.financial_transactions
   where reservation_id = (v->>'id')::uuid and transaction_type = 'court_extension';
  if v_added <> 600 or (v_ext->>'total_price_php')::numeric <> 1000
     or (v_ext->>'hourly_rate_php')::numeric <> 250 then
    raise exception 'extending 2-4 PM by 2h should add 600 (300+300), total 1000: % / %', v_added, v_ext; end if;
  perform pg_temp.expect_error(format($$select public.admin_extend_reservation(%L, 7, null)$$, v->>'id'),
    'Extension would run past closing time');
end $test$;

-- ---------------------------------------------------------------- flat-rate fallback

select public.admin_set_rate_periods('[]');
select public.admin_update_venue_settings('PT', 250, '08:00', '24:00', 14, 0, 10, null, null, null, null, false);
do $test$
declare v jsonb := public.admin_create_walk_in('court-1', current_date + 5, '15:00', '17:00', 'Flat', null, null, null);
begin
  if (v->>'total_price_php')::numeric <> 500 then
    raise exception 'with no periods the flat 250/h rate applies: %', v; end if;
end $test$;
reset role;

rollback;
