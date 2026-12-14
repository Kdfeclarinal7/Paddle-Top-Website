-- Payment hardening assertions (migration 20261214031455).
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
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'owner@example.test', '{}');
insert into public.owner_admin_users(user_id) values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
select set_config('t.day', ((clock_timestamp() at time zone 'Asia/Manila')::date + 3)::text, true);

set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select public.admin_update_venue_settings('PT', 500, '08:00', '22:00', 30, 0, 10, null, null, null, null, false);
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select set_config('t.hold1', public.create_booking_hold('court-1', current_setting('t.day')::date, '09:00', '10:00')->>'id', true);
reset role;

-- 1. A never-attached checkout for an expired hold cannot be restarted.
set local role service_role;
select set_config('t.c1', public.payment_begin_checkout('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', current_setting('t.hold1')::uuid)->>'id', true);
reset role;
update public.booking_holds set created_at = clock_timestamp() - interval '2 hours',
  expires_at = clock_timestamp() - interval '1 hour' where id = current_setting('t.hold1')::uuid;
set local role service_role;
select pg_temp.expect_error(format($$select public.payment_begin_checkout('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', %L)$$,
  current_setting('t.hold1')), 'This hold has expired%');
reset role;

-- 2. A cancelled (expired) checkout never gets a PayMongo session attached.
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select set_config('t.hold2', public.create_booking_hold('court-1', current_setting('t.day')::date, '11:00', '12:00')->>'id', true);
reset role;
set local role service_role;
do $test$
declare v jsonb;
begin
  v := public.payment_begin_checkout('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', current_setting('t.hold2')::uuid);
  perform public.payment_mark_expired((v->>'id')::uuid);
  v := public.payment_attach_checkout((v->>'id')::uuid, 'cs_late', 'https://checkout.example/late', false);
  if v->>'provider_checkout_id' is not null or v->>'status' <> 'expired' then
    raise exception 'session attached to an expired checkout: %', v; end if;
end $test$;
reset role;
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select public.release_booking_hold(current_setting('t.hold2')::uuid);

-- 3. Paying an active hold inside a closure goes to reconciliation, not a booking.
select set_config('t.hold3', public.create_booking_hold('court-2', current_setting('t.day')::date, '13:00', '14:00')->>'id', true);
reset role;
set local role service_role;
do $test$
declare v jsonb;
begin
  v := public.payment_begin_checkout('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', current_setting('t.hold3')::uuid);
  perform public.payment_attach_checkout((v->>'id')::uuid, 'cs_closed', 'https://checkout.example/closed', false);
end $test$;
reset role;
set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select public.admin_create_closure('single_court', 'court-2',
  (current_setting('t.day') || ' 12:00+08')::timestamptz, (current_setting('t.day') || ' 18:00+08')::timestamptz,
  'Maintenance', null);
reset role;
set local role service_role;
do $test$
declare v jsonb;
begin
  v := public.payment_record_paid('cs_closed', 'pay_closed', 50000, 'PHP', 'card', false, 'evt_closed', 'checkout_session.payment.paid');
  if v->>'status' <> 'needs_reconciliation' or v->>'reconciliation_reason' <> 'court_closed' then
    raise exception 'payment inside closure not flagged: %', v; end if;
  if exists (select 1 from public.court_reservations where court_id = 'court-2') then
    raise exception 'payment inside closure created a booking'; end if;
end $test$;
reset role;

-- 4. Customers read their checkout but not the owner's resolution notes.
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
do $test$
begin
  if (select count(*) from public.payment_checkouts where status = 'needs_reconciliation') <> 1 then
    raise exception 'customer cannot read own checkout status'; end if;
end $test$;
select pg_temp.expect_error($$select resolution_note from public.payment_checkouts$$, 'permission denied%');
reset role;

rollback;
\echo 'Payment hardening assertions passed'
