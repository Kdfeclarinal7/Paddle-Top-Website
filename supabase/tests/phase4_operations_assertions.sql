-- Phase 4-6 SQL assertions: owner operations, paddle sales, payments.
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

-- A brand-new venue has no operational records.
do $test$
begin
  if (select count(*) from public.court_reservations) <> 0
     or (select count(*) from public.financial_transactions) <> 0
     or (select count(*) from public.paddle_orders) <> 0
     or (select count(*) from public.court_closures) <> 0
     or (select count(*) from public.payment_checkouts) <> 0 then
    raise exception 'Fresh database contains operational records'; end if;
  if exists (select 1 from public.paddle_products where visible or price_php is not null or stock_quantity <> 0) then
    raise exception 'Seeded demo catalog must be hidden, unpriced and stockless'; end if;
end $test$;

-- ---------------------------------------------------------------- authorization

set local role anon;
do $test$
begin
  if has_function_privilege('anon', 'public.admin_create_walk_in(text,date,time without time zone,time without time zone,text,text,text,text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.create_paddle_order(uuid,integer,text,text,text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.payment_record_paid(text,text,bigint,text,text,boolean,text,text)', 'EXECUTE')
  then raise exception 'anon can execute privileged RPCs'; end if;
end $test$;
reset role;

do $test$
begin
  if has_function_privilege('authenticated', 'public.payment_record_paid(text,text,bigint,text,text,boolean,text,text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.payment_begin_checkout(uuid,uuid)', 'EXECUTE')
  then raise exception 'customers can execute service-only payment RPCs'; end if;
  if has_table_privilege('authenticated', 'public.financial_transactions', 'INSERT')
     or has_table_privilege('authenticated', 'public.court_reservations', 'UPDATE')
     or has_table_privilege('authenticated', 'public.paddle_products', 'UPDATE')
     or has_table_privilege('authenticated', 'public.venue_settings', 'UPDATE')
     or has_table_privilege('anon', 'public.payment_checkouts', 'SELECT')
  then raise exception 'direct client write/read grant exists'; end if;
end $test$;

-- A signed-in non-owner cannot use any owner RPC.
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select pg_temp.expect_error($$select public.admin_update_venue_settings('X',100,'08:00','12:00',14,0,5,null,null,null,null,false)$$, 'Owner access required');
select pg_temp.expect_error($$select public.admin_create_walk_in('court-1',current_date+3,'09:00','10:00','X',null,'cash',null)$$, 'Owner access required');
select pg_temp.expect_error($$select public.admin_create_closure('all_courts',null,now()+interval '1 day',now()+interval '2 days','Maintenance',null)$$, 'Owner access required');
select pg_temp.expect_error($$select public.admin_save_paddle_product(null,'{"name":"Hack"}')$$, 'Owner access required');
select pg_temp.expect_error($$select public.admin_adjust_paddle_stock((select id from public.paddle_products limit 1), 5)$$, 'Owner access required');
select pg_temp.expect_error($$select public.admin_resolve_reconciliation(gen_random_uuid(),'x')$$, 'Owner access required');
do $test$
begin
  if public.is_current_user_owner() then raise exception 'customer reported as owner'; end if;
  if (select count(*) from public.paddle_products) <> 0 then
    raise exception 'customer can read hidden draft products'; end if;
end $test$;
reset role;

-- ---------------------------------------------------------------- settings (owner)

set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select pg_temp.expect_error($$select public.admin_update_venue_settings('PT',500,'12:00','08:00',14,0,5,null,null,null,null,false)$$, 'Operating hours%');
select pg_temp.expect_error($$select public.admin_update_venue_settings('PT',500,'08:30','12:00',14,0,5,null,null,null,null,false)$$, 'Operating hours%');
select pg_temp.expect_error($$select public.admin_update_venue_settings('PT',-1,'08:00','12:00',14,0,5,null,null,null,null,false)$$, 'Hourly rate%');
select pg_temp.expect_error($$select public.admin_update_venue_settings('PT',500,'08:00','12:00',14,0,500,null,null,null,null,false)$$, 'Hold duration%');
select pg_temp.expect_error($$select public.admin_update_venue_settings('PT',500,'08:00','12:00',14,0,5,null,null,'not-an-email',null,false)$$, 'Venue email%');
select pg_temp.expect_error($$select public.admin_create_walk_in('court-1',current_date+3,'09:00','10:00','Walker',null,'cash',null)$$, 'Venue rate and operating hours%');
do $test$
declare v public.venue_settings;
begin
  v := public.admin_update_venue_settings('  Test Venue ', 500, '08:00', '20:00', 14, 0, 5,
         null, null, 'desk@example.test', null, false);
  if v.venue_name <> 'Test Venue' or v.hourly_rate_php <> 500 or v.closing_time <> '20:00' then
    raise exception 'settings not saved/trimmed'; end if;
  if public.is_current_user_owner() is not true then raise exception 'owner not recognized'; end if;
end $test$;
reset role;

-- ---------------------------------------------------------------- holds: one per customer

set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
do $test$
declare v_date date := (clock_timestamp() at time zone 'Asia/Manila')::date + 3;
begin
  perform set_config('t.hold_a', (public.create_booking_hold('court-1', v_date, '08:00', '10:00')->>'id'), true);
end $test$;
select pg_temp.expect_error(format($$select public.create_booking_hold('court-2', %L, '08:00', '09:00')$$,
  (clock_timestamp() at time zone 'Asia/Manila')::date + 3), 'You already have an active hold%');

-- Validation still enforced for a customer without an active hold.
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
select pg_temp.expect_error(format($$select public.create_booking_hold('court-2', %L, '08:30', '09:30')$$,
  (clock_timestamp() at time zone 'Asia/Manila')::date + 3), 'Select consecutive whole hours%');
select pg_temp.expect_error(format($$select public.create_booking_hold('court-2', %L, '07:00', '08:00')$$,
  (clock_timestamp() at time zone 'Asia/Manila')::date + 3), 'Select consecutive whole hours%');
select pg_temp.expect_error(format($$select public.create_booking_hold('court-2', %L, '09:00', '10:00')$$,
  (clock_timestamp() at time zone 'Asia/Manila')::date + 30), 'Date is outside%');
select pg_temp.expect_error(format($$select public.create_booking_hold('court-1', %L, '09:00', '10:00')$$,
  (clock_timestamp() at time zone 'Asia/Manila')::date + 3), 'Selected court time is no longer available');
reset role;

-- ---------------------------------------------------------------- walk-ins (owner)

set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
-- Overlaps customer A's active hold: rejected.
select pg_temp.expect_error(format($$select public.admin_create_walk_in('court-1', %L, '09:00', '11:00', 'Walker', null, 'cash', null)$$,
  (clock_timestamp() at time zone 'Asia/Manila')::date + 3), 'Selected court time is no longer available');
select pg_temp.expect_error(format($$select public.admin_create_walk_in('court-2', %L, '09:00', '10:00', '  ', null, 'cash', null)$$,
  (clock_timestamp() at time zone 'Asia/Manila')::date + 3), 'Customer name is required%');
select pg_temp.expect_error(format($$select public.admin_create_walk_in('court-2', %L, '09:00', '10:00', 'W', null, 'bitcoin', null)$$,
  (clock_timestamp() at time zone 'Asia/Manila')::date + 3), 'Unsupported payment method');
do $test$
declare
  v_date date := (clock_timestamp() at time zone 'Asia/Manila')::date + 3;
  v_paid jsonb;
  v_unpaid jsonb;
begin
  v_paid := public.admin_create_walk_in('court-2', v_date, '09:00', '11:00', 'Walker Paid', '0917', 'cash', 'desk');
  v_unpaid := public.admin_create_walk_in('court-3', v_date, '09:00', '10:00', 'Walker Later', null, null, null);
  perform set_config('t.walk_paid', v_paid->>'id', true);
  perform set_config('t.walk_unpaid', v_unpaid->>'id', true);
  if v_paid->>'origin' <> 'walk_in' or v_paid->>'status' <> 'confirmed'
     or v_paid->>'payment_status' <> 'paid' or (v_paid->>'total_price_php')::numeric <> 1000 then
    raise exception 'walk-in fields wrong: %', v_paid; end if;
  if v_unpaid->>'payment_status' <> 'pending' then raise exception 'unpaid walk-in not pending'; end if;
  if (select count(*) from public.court_reservations) <> 2 then
    raise exception 'owner cannot read reservations'; end if;
end $test$;
select pg_temp.expect_error(format($$select public.admin_create_walk_in('court-2', %L, '10:00', '12:00', 'Overlap', null, 'cash', null)$$,
  (clock_timestamp() at time zone 'Asia/Manila')::date + 3), 'Selected court time is no longer available');
reset role;

do $test$
begin
  if (select count(*) from public.court_slot_claims
      where reservation_id = current_setting('t.walk_paid')::uuid and claim_source = 'walk_in') <> 2 then
    raise exception 'walk-in claims missing'; end if;
  if (select count(*) from public.financial_transactions where transaction_type = 'walk_in') <> 2
     or (select payment_status from public.financial_transactions
         where reservation_id = current_setting('t.walk_unpaid')::uuid) <> 'pending' then
    raise exception 'walk-in ledger rows wrong'; end if;
end $test$;

-- Customers cannot see other customers' reservations or the ledger.
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
do $test$
begin
  if (select count(*) from public.court_reservations) <> 0 then raise exception 'customer read walk-ins'; end if;
  if (select count(*) from public.financial_transactions) <> 0 then raise exception 'customer read ledger'; end if;
  if (select count(*) from public.court_closures) <> 0 then raise exception 'customer read closures'; end if;
end $test$;
reset role;

-- ---------------------------------------------------------------- extensions, payments, status

set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
-- court-3 09-10 unpaid walk-in; court-3 10-11 blocked by another walk-in.
do $test$
declare v_date date := (clock_timestamp() at time zone 'Asia/Manila')::date + 3;
begin
  perform set_config('t.blocker', public.admin_create_walk_in('court-3', v_date, '11:00', '12:00', 'Blocker', null, 'gcash', null)->>'id', true);
end $test$;
select pg_temp.expect_error(format($$select public.admin_extend_reservation(%L, 2, 'cash')$$, current_setting('t.walk_unpaid')), 'Selected court time is no longer available');
select pg_temp.expect_error(format($$select public.admin_extend_reservation(%L, 0, 'cash')$$, current_setting('t.walk_unpaid')), 'Extension must be%');
do $test$
declare v jsonb;
begin
  v := public.admin_extend_reservation(current_setting('t.walk_unpaid')::uuid, 1, 'cash');
  if (v->>'total_price_php')::numeric <> 1000 then raise exception 'extension price wrong: %', v; end if;
  if v->>'payment_status' <> 'pending' then raise exception 'base walk-in still unpaid, must stay pending'; end if;
  -- Mark the original walk-in charge as paid; reservation becomes paid.
  perform public.admin_mark_transaction_paid(
    (select id from public.financial_transactions
     where reservation_id = current_setting('t.walk_unpaid')::uuid and payment_status = 'pending'), 'gcash');
  if (select payment_status from public.court_reservations where id = current_setting('t.walk_unpaid')::uuid) <> 'paid' then
    raise exception 'reservation payment status not synced'; end if;
end $test$;
-- Extension past closing time is rejected.
select pg_temp.expect_error(format($$select public.admin_extend_reservation(%L, 9, 'cash')$$, current_setting('t.blocker')), 'Extension would run past closing time');

do $test$
declare v jsonb;
begin
  v := public.admin_update_reservation_status(current_setting('t.blocker')::uuid, 'cancelled');
  if v->>'status' <> 'cancelled' then raise exception 'cancel failed'; end if;
end $test$;
select pg_temp.expect_error(format($$select public.admin_update_reservation_status(%L, 'active')$$, current_setting('t.blocker')), 'Cannot change a cancelled reservation%');
reset role;

do $test$
begin
  if exists (select 1 from public.court_slot_claims where reservation_id = current_setting('t.blocker')::uuid) then
    raise exception 'cancelled reservation still blocks its hours'; end if;
end $test$;

-- ---------------------------------------------------------------- closures

set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
do $test$
declare
  v_date date := (clock_timestamp() at time zone 'Asia/Manila')::date + 3;
  v jsonb;
begin
  v := public.admin_create_closure('single_court', 'court-2',
         (v_date + time '10:00') at time zone 'Asia/Manila',
         (v_date + time '14:00') at time zone 'Asia/Manila', 'Maintenance', 'net repair');
  perform set_config('t.closure', v->'closure'->>'id', true);
  if jsonb_array_length(v->'conflicts') <> 1
     or v->'conflicts'->0->>'id' <> current_setting('t.walk_paid') then
    raise exception 'closure conflict not reported: %', v; end if;
  if (select status from public.court_reservations where id = current_setting('t.walk_paid')::uuid) <> 'confirmed' then
    raise exception 'closure silently changed an existing reservation'; end if;
end $test$;
select pg_temp.expect_error(format($$select public.admin_create_walk_in('court-2', %L, '12:00', '13:00', 'W', null, 'cash', null)$$,
  (clock_timestamp() at time zone 'Asia/Manila')::date + 3), 'Selected court time is closed');
select pg_temp.expect_error($$select public.admin_create_closure('single_court', 'court-9', now()+interval '1 day', now()+interval '2 days', 'X', null)$$, 'Unknown court');
reset role;

set local role authenticated;
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
select pg_temp.expect_error(format($$select public.create_booking_hold('court-2', %L, '12:00', '13:00')$$,
  (clock_timestamp() at time zone 'Asia/Manila')::date + 3), 'Selected court time is closed');
reset role;

set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select public.admin_end_closure(current_setting('t.closure')::uuid);
do $test$
begin
  perform public.admin_create_walk_in('court-2', (clock_timestamp() at time zone 'Asia/Manila')::date + 3,
    '12:00', '13:00', 'After reopen', null, 'cash', null);
end $test$;
reset role;

-- ---------------------------------------------------------------- paddles

set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select pg_temp.expect_error($$select public.admin_save_paddle_product(null, '{"name":"No Price","visible":true}')$$, 'Set a price before publishing');
do $test$
declare v jsonb;
begin
  v := public.admin_save_paddle_product(null, '{"name":"Test Paddle Pro","price_php":5000,"visible":true,"featured":true,"specifications":{"weight":"8oz"}}');
  perform set_config('t.product', v->>'id', true);
  if v->>'slug' <> 'test-paddle-pro' then raise exception 'slug not generated: %', v; end if;
  if public.admin_adjust_paddle_stock((v->>'id')::uuid, 2) <> 2 then raise exception 'stock add failed'; end if;
  if (select count(*) from public.paddle_products) <> 6 then raise exception 'owner cannot read drafts'; end if;
end $test$;
select pg_temp.expect_error(format($$select public.admin_adjust_paddle_stock(%L, -3)$$, current_setting('t.product')), '%stock would go negative');
reset role;

set local role anon;
do $test$
begin
  if (select count(*) from public.paddle_products) <> 1 then raise exception 'public catalog should show only the published product'; end if;
end $test$;
reset role;

-- Online reservations stay closed until the owner sets a pickup window.
set local role authenticated;
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
select pg_temp.expect_error(format($$select public.create_paddle_order(%L, 1, 'Buyer', '0917', null)$$, current_setting('t.product')), 'Online paddle reservations are not open yet%');
select pg_temp.expect_error($$select public.admin_set_paddle_order_hold_hours(24)$$, 'Owner access required');
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select pg_temp.expect_error($$select public.admin_set_paddle_order_hold_hours(0)$$, 'Paddle pickup window%');
select public.admin_set_paddle_order_hold_hours(24);
set local role authenticated;
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
select pg_temp.expect_error(format($$select public.create_paddle_order(%L, 3, 'Buyer', '0917', null)$$, current_setting('t.product')), 'This paddle is unavailable%');
select pg_temp.expect_error(format($$select public.create_paddle_order(%L, 1, 'Buyer', '', null)$$, current_setting('t.product')), 'A mobile number is required%');
select pg_temp.expect_error($$select public.create_paddle_order((select id from public.paddle_products where slug = 'sample-paddle-alpha'), 1, 'B', '0917', null)$$, 'This paddle is unavailable%');
do $test$
declare v jsonb;
begin
  v := public.create_paddle_order(current_setting('t.product')::uuid, 2, 'Buyer B', '0917', 'pickup sat');
  perform set_config('t.order', v->>'id', true);
  if (v->>'total_price_php')::numeric <> 10000 or v->>'order_status' <> 'pending'
     or v->>'customer_email' <> 'b@example.test' then raise exception 'order wrong: %', v; end if;
  if (select count(*) from public.paddle_orders) <> 1 then raise exception 'own order not readable'; end if;
end $test$;
select pg_temp.expect_error(format($$select public.create_paddle_order(%L, 1, 'Buyer', '0917', null)$$, current_setting('t.product')), 'This paddle is unavailable%');
reset role;

set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select pg_temp.expect_error(format($$select public.admin_update_paddle_order_status(%L, 'completed')$$, current_setting('t.order')), 'Record the payment%');
select pg_temp.expect_error(format($$select public.admin_record_counter_sale(%L, 1, null, 'cash')$$, current_setting('t.product')), 'Product unavailable%');
do $test$
begin
  perform public.admin_update_paddle_order_status(current_setting('t.order')::uuid, 'cancelled');
  if (select stock_quantity from public.paddle_products where id = current_setting('t.product')::uuid) <> 2 then
    raise exception 'cancel did not restore stock'; end if;
  perform public.admin_record_counter_sale(current_setting('t.product')::uuid, 1, null, 'cash');
  if (select stock_quantity from public.paddle_products where id = current_setting('t.product')::uuid) <> 1 then
    raise exception 'counter sale did not decrement stock'; end if;
  if (select count(*) from public.financial_transactions where transaction_type = 'paddle_sale' and payment_status = 'paid') <> 1 then
    raise exception 'counter sale ledger row missing'; end if;
  if public.admin_remove_paddle_product(current_setting('t.product')::uuid) <> 'archived' then
    raise exception 'product with orders must be archived, not deleted'; end if;
  if public.admin_remove_paddle_product((select id from public.paddle_products where slug = 'sample-paddle-club')) <> 'deleted' then
    raise exception 'product without orders should be deleted'; end if;
end $test$;
reset role;

-- ---------------------------------------------------------------- payments (service role)

set local role service_role;
do $test$
declare
  v_hold_id uuid := current_setting('t.hold_a')::uuid;
  v jsonb;
  v2 jsonb;
begin
  -- Another user's hold cannot be checked out.
  begin
    perform public.payment_begin_checkout('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', v_hold_id);
    raise exception 'foreign hold checkout allowed';
  exception when others then
    if sqlerrm <> 'Hold not found' then raise; end if;
  end;

  v := public.payment_begin_checkout('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', v_hold_id);
  if (v->>'amount_php')::numeric <> 1000 or v->>'status' <> 'open' then raise exception 'checkout wrong: %', v; end if;
  v2 := public.payment_begin_checkout('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', v_hold_id);
  if v2->>'id' <> v->>'id' then raise exception 'repeat checkout created a second record'; end if;

  perform public.payment_attach_checkout((v->>'id')::uuid, 'cs_test_a', 'https://checkout.example/a', false);
  v2 := public.payment_attach_checkout((v->>'id')::uuid, 'cs_test_dup', 'https://checkout.example/dup', false);
  if v2->>'provider_checkout_id' <> 'cs_test_a' then raise exception 'duplicate attach overwrote session'; end if;

  -- Wrong amount: recorded for reconciliation, no reservation.
  -- (Run against a second hold below; here pay correctly.)
  v := public.payment_record_paid('cs_test_a', 'pay_a', 100000, 'PHP', 'gcash', false, 'evt_1', 'checkout_session.payment.paid');
  if v->>'status' <> 'paid' or v->>'reservation_reference' is null then raise exception 'payment not confirmed: %', v; end if;
  perform set_config('t.res_a', v->>'reservation_id', true);
  v2 := public.payment_record_paid('cs_test_a', 'pay_a', 100000, 'PHP', 'gcash', false, 'evt_1', 'checkout_session.payment.paid');
  if v2->>'reservation_id' <> v->>'reservation_id' then raise exception 'duplicate webhook changed result'; end if;
  if (select count(*) from public.financial_transactions where transaction_type = 'court_booking') <> 1 then
    raise exception 'duplicate webhook duplicated ledger'; end if;
  if (select count(*) from public.court_reservations where origin = 'online') <> 1 then
    raise exception 'duplicate webhook duplicated reservation'; end if;
  if (select count(*) from public.court_slot_claims
      where reservation_id = (v->>'reservation_id')::uuid and claim_source = 'reservation') <> 2 then
    raise exception 'hold claims not transferred to reservation'; end if;
  if (select status from public.booking_holds where id = v_hold_id) <> 'converted' then
    raise exception 'hold not converted'; end if;
  if (select customer_name from public.court_reservations where id = (v->>'reservation_id')::uuid) <> 'Customer A' then
    raise exception 'customer name not taken from auth profile'; end if;
  if public.payment_record_paid('cs_unknown', 'pay_x', 1, 'PHP', 'card', false)->>'status' <> 'unknown_checkout' then
    raise exception 'unknown checkout not reported'; end if;
end $test$;
reset role;

-- Customer sees their own confirmed booking and checkout; not others'.
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
do $test$
begin
  if (select count(*) from public.court_reservations) <> 1 then raise exception 'customer cannot see own booking'; end if;
  if (select status from public.payment_checkouts limit 1) <> 'paid' then raise exception 'customer cannot see own checkout'; end if;
end $test$;
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
do $test$
begin
  if (select count(*) from public.payment_checkouts) <> 0 then raise exception 'customer read foreign checkout'; end if;
  -- Customer B: late-payment scenarios.
  perform set_config('t.hold_b', (public.create_booking_hold('court-4',
    (clock_timestamp() at time zone 'Asia/Manila')::date + 3, '14:00', '15:00')->>'id'), true);
end $test$;
reset role;

set local role service_role;
do $test$
declare v jsonb;
begin
  v := public.payment_begin_checkout('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', current_setting('t.hold_b')::uuid);
  perform set_config('t.checkout_b', v->>'id', true);
  perform public.payment_attach_checkout((v->>'id')::uuid, 'cs_test_b', 'https://checkout.example/b', false);
end $test$;
reset role;

-- Hold expires and someone else takes the hour; the late payment must not double-book.
update public.booking_holds set created_at = clock_timestamp() - interval '2 hours',
  expires_at = clock_timestamp() - interval '1 hour' where id = current_setting('t.hold_b')::uuid;
set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select public.admin_create_walk_in('court-4', (clock_timestamp() at time zone 'Asia/Manila')::date + 3,
  '14:00', '15:00', 'Took the slot', null, 'cash', null);
reset role;

set local role service_role;
do $test$
declare v jsonb;
begin
  v := public.payment_record_paid('cs_test_b', 'pay_b', 50000, 'PHP', 'card', false, 'evt_2', 'checkout_session.payment.paid');
  if v->>'status' <> 'needs_reconciliation' or v->>'reconciliation_reason' <> 'slot_unavailable' then
    raise exception 'late conflicting payment not flagged: %', v; end if;
  if (select count(*) from public.court_slot_claims c join public.court_reservations r on r.id = c.reservation_id
      where c.court_id = 'court-4' and r.origin = 'online') <> 0 then
    raise exception 'late payment double-booked'; end if;
end $test$;
reset role;

-- Late payment whose hours are still free is confirmed; wrong amount is flagged.
set local role authenticated;
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
do $test$
begin
  perform set_config('t.hold_c', (public.create_booking_hold('court-4',
    (clock_timestamp() at time zone 'Asia/Manila')::date + 3, '16:00', '17:00')->>'id'), true);
end $test$;
reset role;
set local role service_role;
do $test$
declare v jsonb;
begin
  v := public.payment_begin_checkout('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', current_setting('t.hold_c')::uuid);
  perform public.payment_attach_checkout((v->>'id')::uuid, 'cs_test_c', 'https://checkout.example/c', false);
end $test$;
reset role;
update public.booking_holds set created_at = clock_timestamp() - interval '2 hours',
  expires_at = clock_timestamp() - interval '1 hour' where id = current_setting('t.hold_c')::uuid;
set local role service_role;
do $test$
declare v jsonb;
begin
  v := public.payment_record_paid('cs_test_c', 'pay_c', 50000, 'PHP', 'gcash', false, 'evt_3', 'checkout_session.payment.paid');
  if v->>'status' <> 'paid' then raise exception 'late payment with free hours not confirmed: %', v; end if;
  if (select count(*) from public.court_slot_claims where reservation_id = (v->>'reservation_id')::uuid) <> 1 then
    raise exception 'late confirmation did not claim the hour'; end if;
end $test$;
reset role;

set local role authenticated;
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
do $test$
begin
  perform set_config('t.hold_d', (public.create_booking_hold('court-4',
    (clock_timestamp() at time zone 'Asia/Manila')::date + 3, '18:00', '19:00')->>'id'), true);
end $test$;
reset role;
set local role service_role;
do $test$
declare v jsonb;
begin
  v := public.payment_begin_checkout('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', current_setting('t.hold_d')::uuid);
  perform public.payment_attach_checkout((v->>'id')::uuid, 'cs_test_d', 'https://checkout.example/d', false);
  v := public.payment_record_paid('cs_test_d', 'pay_d', 100, 'PHP', 'card', false);
  if v->>'status' <> 'needs_reconciliation' or v->>'reconciliation_reason' <> 'amount_mismatch' then
    raise exception 'amount mismatch not flagged: %', v; end if;
end $test$;
reset role;

-- Owner resolves a reconciliation item; revenue counts only paid ledger rows.
set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
do $test$
begin
  perform public.admin_resolve_reconciliation(current_setting('t.checkout_b')::uuid, 'Refunded via PayMongo dashboard');
  if (select count(*) from public.payment_checkouts where status = 'needs_reconciliation' and resolved_at is null) <> 1 then
    raise exception 'reconciliation resolution wrong'; end if;
end $test$;
reset role;

do $test$
begin
  if exists (select 1 from public.financial_transactions t
             where t.payment_status = 'paid' and t.reservation_id is not null
               and not exists (select 1 from public.court_reservations r where r.id = t.reservation_id)) then
    raise exception 'orphan ledger row'; end if;
  if exists (select 1 from public.court_slot_claims c
             group by c.court_id, c.slot_start_at having count(*) > 1) then
    raise exception 'double-booked hour'; end if;
  raise notice 'Phase 4-6 assertions passed';
end $test$;

rollback;
