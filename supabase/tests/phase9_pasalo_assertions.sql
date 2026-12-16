-- Pasalo (booking transfer) rules.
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
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a@example.test', '{"full_name":"Ana Cruz"}'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'b@example.test', '{"full_name":"Ben Reyes"}'),
 ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'd@example.test', '{}'),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'owner@example.test', '{"full_name":"Owner"}');
insert into public.owner_admin_users(user_id) values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc');

-- Paid online bookings for Ana: R1 (3 days out), R2 (4 days), R3 (in 30 min), R4 (in 3 hours).
insert into public.court_reservations (id, reference_code, court_id, customer_user_id, customer_name,
  customer_email, customer_phone, starts_at, ends_at, origin, status, payment_status, hourly_rate_php, total_price_php)
select v.id, v.ref, 'court-1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Ana Cruz', 'a@example.test', '0917',
       v.starts, v.starts + interval '1 hour', 'online', 'confirmed', 'paid', 300, 300
from (values
  ('11111111-1111-4111-8111-111111111111'::uuid, 'PT-R1', date_trunc('hour', now()) + interval '3 days'),
  ('22222222-2222-4222-8222-222222222222'::uuid, 'PT-R2', date_trunc('hour', now()) + interval '4 days'),
  ('33333333-3333-4333-8333-333333333333'::uuid, 'PT-R3', now() + interval '30 minutes'),
  ('44444444-4444-4444-8444-444444444444'::uuid, 'PT-R4', now() + interval '3 hours')) as v(id, ref, starts);
-- A nameless online customer's booking stores their email as the name; transfers must not show it.
update public.court_reservations set customer_name = 'a@example.test' where id = '22222222-2222-4222-8222-222222222222';
insert into public.financial_transactions (reference_code, transaction_type, reservation_id, amount_php, payment_method, payment_status)
values ('TXN-R1', 'court_booking', '11111111-1111-4111-8111-111111111111', 300, 'gcash', 'paid');
-- An unpaid walk-in can never be transferred.
insert into public.court_reservations (id, reference_code, court_id, customer_name, starts_at, ends_at,
  origin, status, payment_status, hourly_rate_php, total_price_php)
values ('55555555-5555-4555-8555-555555555555', 'PT-W5', 'court-2', 'Walker',
  date_trunc('hour', now()) + interval '3 days', date_trunc('hour', now()) + interval '3 days 1 hour',
  'walk_in', 'confirmed', 'pending', 300, 300);

-- ---------------------------------------------------------------- authorization

do $test$
begin
  if has_function_privilege('anon', 'public.accept_reservation_transfer(text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.create_reservation_transfer(uuid)', 'EXECUTE')
     or has_column_privilege('authenticated', 'public.reservation_transfers', 'token_hash', 'SELECT')
     or has_table_privilege('authenticated', 'public.reservation_transfers', 'INSERT')
     or has_table_privilege('authenticated', 'public.reservation_transfers', 'UPDATE')
  then raise exception 'transfer tables or RPCs are exposed'; end if;
end $test$;

set local role authenticated;
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
select pg_temp.expect_error($$select public.create_reservation_transfer('11111111-1111-4111-8111-111111111111')$$, 'Booking not found');
select pg_temp.expect_error($$select public.admin_set_pasalo_cutoff_minutes(30)$$, 'Owner access required');

-- ---------------------------------------------------------------- create, preview, accept

set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select pg_temp.expect_error($$select public.create_reservation_transfer('55555555-5555-4555-8555-555555555555')$$, 'Booking not found');
select pg_temp.expect_error($$select public.create_reservation_transfer('33333333-3333-4333-8333-333333333333')$$, 'It is too close to the start time%');
create temp table codes (name text primary key, code text);
grant all on codes to authenticated;
insert into codes select 'r1', public.create_reservation_transfer('11111111-1111-4111-8111-111111111111')->>'code';
do $test$
begin
  if (select code from codes where name = 'r1') !~ '^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$' then
    raise exception 'unexpected code format: %', (select code from codes where name = 'r1'); end if;
end $test$;
select pg_temp.expect_error($$select public.create_reservation_transfer('11111111-1111-4111-8111-111111111111')$$, '%already has an open transfer code%');
select pg_temp.expect_error($$select public.accept_reservation_transfer((select code from codes where name = 'r1'))$$, 'You cannot transfer a booking to yourself');

set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
do $test$
declare v jsonb := public.get_reservation_transfer(lower(replace((select code from codes where name = 'r1'), '-', ' ')));
begin
  if v->>'status' <> 'open' or v->>'from_first_name' <> 'Ana' or (v->>'is_mine')::boolean then
    raise exception 'preview wrong (codes must match case- and dash-insensitively): %', v; end if;
end $test$;
select pg_temp.expect_error($$select public.get_reservation_transfer('0000-0000-0000-0000')$$, 'Transfer code not found');
select public.accept_reservation_transfer((select code from codes where name = 'r1'));

-- Single use; one accepted transfer per booking.
select pg_temp.expect_error($$select public.accept_reservation_transfer((select code from codes where name = 'r1'))$$, '%already been used or cancelled%');
select pg_temp.expect_error($$select public.create_reservation_transfer('11111111-1111-4111-8111-111111111111')$$, '%already been transferred once%');
reset role;

do $test$
declare r public.court_reservations%rowtype;
begin
  select * into r from public.court_reservations where id = '11111111-1111-4111-8111-111111111111';
  if r.customer_user_id <> 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' or r.customer_name <> 'Ben Reyes'
     or r.customer_email <> 'b@example.test' or r.customer_phone is not null then
    raise exception 'reservation not handed over correctly: %', to_jsonb(r); end if;
  if (select count(*) from public.financial_transactions where reservation_id = r.id) <> 1
     or (select sum(amount_php) from public.financial_transactions where reservation_id = r.id) <> 300 then
    raise exception 'ledger must be unchanged by a transfer'; end if;
end $test$;

-- Each side sees the right thing.
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
do $test$
declare v jsonb := public.list_my_reservation_transfers();
begin
  if exists (select 1 from public.court_reservations where id = '11111111-1111-4111-8111-111111111111') then
    raise exception 'the original player must no longer read the booking'; end if;
  if v->0->>'status' <> 'accepted' or v->0->>'to_first_name' <> 'Ben' or v->0->>'reference_code' <> 'PT-R1' then
    raise exception 'original player should see "Transferred to Ben": %', v; end if;
end $test$;
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
do $test$
begin
  if not exists (select 1 from public.court_reservations where id = '11111111-1111-4111-8111-111111111111') then
    raise exception 'the new holder must read the booking'; end if;
  if (select count(*) from public.reservation_transfers) <> 1 then
    raise exception 'recipient should read only their own transfer'; end if;
end $test$;
set local request.jwt.claim.sub = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
do $test$
begin
  if exists (select 1 from public.reservation_transfers) then raise exception 'outsider read a transfer'; end if;
end $test$;

-- ---------------------------------------------------------------- at most 3 codes per booking

set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
do $test$
declare i integer;
begin
  for i in 1..3 loop
    perform public.cancel_reservation_transfer(
      (public.create_reservation_transfer('22222222-2222-4222-8222-222222222222')->>'id')::uuid);
  end loop;
end $test$;
select pg_temp.expect_error($$select public.create_reservation_transfer('22222222-2222-4222-8222-222222222222')$$, 'A booking can have at most 3 transfer codes');
do $test$
begin
  if exists (select 1 from public.reservation_transfers where from_name like '%@%') then
    raise exception 'a transfer must not carry the sender email'; end if;
end $test$;
select pg_temp.expect_error($$select public.cancel_reservation_transfer(gen_random_uuid())$$, 'No open transfer code to cancel');

-- ---------------------------------------------------------------- cutoff applies at accept time

insert into codes select 'r4', public.create_reservation_transfer('44444444-4444-4444-8444-444444444444')->>'code';
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select pg_temp.expect_error($$select public.admin_set_pasalo_cutoff_minutes(1441)$$, 'Transfer cutoff must be 0 to 1440 minutes');
select public.admin_set_pasalo_cutoff_minutes(240);
do $test$
begin
  if (select count(*) from public.reservation_transfers) < 5 then raise exception 'owner should read every transfer'; end if;
end $test$;
set local request.jwt.claim.sub = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
select pg_temp.expect_error($$select public.accept_reservation_transfer((select code from codes where name = 'r4'))$$, 'It is too close to the start time%');
reset role;

-- The other party sees this name, so it must never fall back to the email.
do $test$
begin
  if private.user_display_name('dddddddd-dddd-4ddd-8ddd-dddddddddddd') <> 'Player' then
    raise exception 'nameless user should show as Player'; end if;
end $test$;

rollback;
