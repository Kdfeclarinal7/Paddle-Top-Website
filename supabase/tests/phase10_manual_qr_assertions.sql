-- Manual QR payments, storage policies and owner verification.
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
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'owner@example.test', '{"full_name":"Owner"}');
insert into public.owner_admin_users(user_id) values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
create temp table ids (name text primary key, id uuid);
grant all on ids to authenticated;

-- ---------------------------------------------------------------- authorization

do $test$
begin
  if not has_function_privilege('anon', 'public.get_payment_options()', 'EXECUTE') then
    raise exception 'payment options must be public'; end if;
  if has_function_privilege('anon', 'public.begin_manual_payment(uuid,uuid,boolean)', 'EXECUTE')
     or has_function_privilege('anon', 'public.admin_confirm_manual_payment(uuid,numeric,text,numeric)', 'EXECUTE')
     or has_table_privilege('anon', 'public.manual_payments', 'SELECT')
     or has_table_privilege('authenticated', 'public.manual_payments', 'UPDATE')
     or has_table_privilege('authenticated', 'public.manual_payment_receipts', 'INSERT')
     or has_table_privilege('authenticated', 'public.payment_qr_accounts', 'INSERT')
  then raise exception 'manual payment tables or RPCs are exposed'; end if;
  if (select payment_mode from public.venue_settings where id = 1) <> 'paymongo' then
    raise exception 'existing sites must keep PayMongo until the owner switches'; end if;
end $test$;

set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select pg_temp.expect_error($$select public.admin_confirm_manual_payment(gen_random_uuid(), 100, 'gcash', 0)$$, 'Owner access required');
select pg_temp.expect_error($$select public.admin_reject_manual_payment(gen_random_uuid(), 'nope')$$, 'Owner access required');
select pg_temp.expect_error($$select public.admin_resolve_manual_reconciliation(gen_random_uuid(), 'nope')$$, 'Owner access required');
select pg_temp.expect_error($$select public.admin_save_qr_account(null, 'GCash', null, 'x.png', true, 0)$$, 'Owner access required');
select pg_temp.expect_error($$select public.admin_set_payment_settings('manual_qr', 30, 120)$$, 'Owner access required');

-- ---------------------------------------------------------------- storage policies

-- Customers cannot upload QR images, or proofs into someone else's folder.
select pg_temp.expect_error($$insert into storage.objects(bucket_id, name, owner_id) values ('payment-qr', 'fake.png', 'x')$$, '%row-level security%');
select pg_temp.expect_error($$insert into storage.objects(bucket_id, name, owner_id) values ('payment-proofs', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/p.png', 'x')$$, '%row-level security%');
insert into storage.objects(bucket_id, name, owner_id) values
  ('payment-proofs', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/p1.png', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  ('payment-proofs', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/p2.png', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
do $test$
begin
  if exists (select 1 from storage.objects) then raise exception 'customers must not read payment proofs back'; end if;
end $test$;
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
insert into storage.objects(bucket_id, name, owner_id) values
  ('payment-proofs', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/p1.png', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  ('payment-proofs', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/p2.png', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

-- ---------------------------------------------------------------- owner setup

set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
insert into storage.objects(bucket_id, name, owner_id) values ('payment-qr', 'gcash.png', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc');
do $test$
begin
  if (select count(*) from storage.objects where bucket_id = 'payment-proofs') <> 4 then
    raise exception 'the owner must read payment proofs'; end if;
end $test$;
select public.admin_update_venue_settings('PT', 300, '08:00', '24:00', 14, 0, 10, null, null, 'hello@example.test', null, false);
select pg_temp.expect_error($$select public.admin_set_payment_settings('manual_qr', 30, 120)$$, 'Add at least one QR account%');
select pg_temp.expect_error($$select public.admin_save_qr_account(null, 'GCash', 'Paddle Top', 'missing.png', true, 0)$$, 'Upload the QR image first');
insert into ids select 'acct', (public.admin_save_qr_account(null, 'GCash', 'Paddle Top', 'gcash.png', true, 0)).id;
select pg_temp.expect_error($$select public.admin_set_payment_settings('manual_qr', 30, 120)$$, 'Write the booking policy%');
select public.admin_update_venue_settings('PT', 300, '08:00', '24:00', 14, 0, 10, null, null, 'hello@example.test',
  'No refunds for cancellations or no-shows.', false);
select pg_temp.expect_error($$select public.admin_set_payment_settings('manual_qr', 4, 120)$$, 'Payment window must be 5 to 120 minutes');
select public.admin_set_payment_settings('manual_qr', 30, 120);
select pg_temp.expect_error($$select public.admin_save_qr_account((select id from ids where name = 'acct'), 'GCash', null, 'gcash.png', false, 0)$$,
  'Keep at least one QR account enabled%');

set local role anon;
do $test$
declare v jsonb := public.get_payment_options();
begin
  if v->>'payment_mode' <> 'manual_qr' or jsonb_array_length(v->'qr_accounts') <> 1
     or v->'qr_accounts'->0->>'image_path' <> 'gcash.png' then
    raise exception 'payment options wrong: %', v; end if;
end $test$;
reset role;

-- ---------------------------------------------------------------- A: underpaid, top-up, overpaid

set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into ids select 'holdA', (public.create_booking_hold('court-1', current_date + 3, '14:00', '16:00')->>'id')::uuid;
select pg_temp.expect_error($$select public.begin_manual_payment((select id from ids where name = 'holdA'), (select id from ids where name = 'acct'), false)$$,
  'Please read and accept the booking policy first');
do $test$
declare v jsonb := public.begin_manual_payment((select id from ids where name = 'holdA'), (select id from ids where name = 'acct'), true);
begin
  -- The amount comes from the hold, never from the caller.
  if (v->>'amount_php')::numeric <> 600 or v->>'status' <> 'awaiting_payment'
     or v->>'payment_code' !~ '^PT-[A-Z2-9]{4}$' then
    raise exception 'begin wrong: %', v; end if;
  if (v->'hold'->>'expires_at')::timestamptz < now() + interval '29 minutes' then
    raise exception 'begin must give a fresh payment window: %', v->'hold'; end if;
  insert into ids values ('payA', (v->>'id')::uuid);
end $test$;
-- Calling begin again returns the same request.
do $test$
begin
  if (public.begin_manual_payment((select id from ids where name = 'holdA'), (select id from ids where name = 'acct'), true)->>'id')::uuid
     <> (select id from ids where name = 'payA') then raise exception 'begin must be idempotent per hold'; end if;
end $test$;
select pg_temp.expect_error($$select public.submit_manual_payment((select id from ids where name = 'payA'), 'GC123456', 300, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/missing.png')$$,
  'Upload a screenshot of your payment first');
select pg_temp.expect_error($$select public.submit_manual_payment((select id from ids where name = 'payA'), 'GC123456', 300, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/p1.png')$$,
  'Upload a screenshot of your payment first');
select pg_temp.expect_error($$select public.submit_manual_payment((select id from ids where name = 'payA'), 'x', 300, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/p1.png')$$,
  'Enter the reference number%');
select pg_temp.expect_error($$select public.submit_manual_payment((select id from ids where name = 'payA'), '- - -a', 300, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/p1.png')$$,
  'Enter the reference number%');
select public.submit_manual_payment((select id from ids where name = 'payA'), 'GC123456', 300, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/p1.png');
do $test$
begin
  if exists (select 1 from public.manual_payments) then raise exception 'customers must not read manual_payments directly'; end if;
end $test$;

set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select pg_temp.expect_error($$select public.admin_confirm_manual_payment((select id from ids where name = 'payA'), null, 'gcash', 0)$$, 'Enter the amount you actually received');
select pg_temp.expect_error($$select public.admin_confirm_manual_payment((select id from ids where name = 'payA'), 300, 'cash', 0)$$, 'Payment method must be GCash or bank transfer');
do $test$
declare v jsonb := public.admin_confirm_manual_payment((select id from ids where name = 'payA'), 300, 'gcash', 0);
begin
  if v->>'status' <> 'partially_paid' or (v->>'received_total_php')::numeric <> 300 then
    raise exception 'underpayment should be partially_paid: %', v; end if;
  if exists (select 1 from public.court_reservations) then raise exception 'no booking before full payment'; end if;
end $test$;
-- A second click (or a second tab) on the same review must not count it again.
select pg_temp.expect_error($$select public.admin_confirm_manual_payment((select id from ids where name = 'payA'), 300, 'gcash', 0)$$,
  'This payment changed since you opened it%');
-- Money that lands later for an already reviewed receipt can still be recorded.
do $test$
declare v jsonb := public.admin_confirm_manual_payment((select id from ids where name = 'payA'), 100, 'gcash', 300);
begin
  if v->>'status' <> 'partially_paid' or (v->>'received_total_php')::numeric <> 400 then
    raise exception 'late money should add to the total: %', v; end if;
end $test$;

set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select pg_temp.expect_error($$select public.submit_manual_payment((select id from ids where name = 'payA'), ' gc 1234-56 ', 300, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/p2.png')$$,
  'This reference number has already been submitted');
select public.submit_manual_payment((select id from ids where name = 'payA'), 'GC999999', 300, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/p2.png');

set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
do $test$
declare v jsonb := public.admin_confirm_manual_payment((select id from ids where name = 'payA'), 250, 'gcash', 400);
  r public.court_reservations%rowtype;
begin
  if v->>'status' <> 'confirmed' or (v->>'excess_php')::numeric <> 50 or v->>'excess_status' <> 'to_return' then
    raise exception 'overpayment should confirm with 50 to return: %', v; end if;
  select * into r from public.court_reservations where reference_code = v->>'reservation_reference';
  if r.payment_status <> 'paid' or r.total_price_php <> 600 or r.customer_name <> 'Ana Cruz' then
    raise exception 'reservation wrong: %', to_jsonb(r); end if;
  if (select count(*) from public.financial_transactions where reservation_id = r.id) <> 1
     or (select amount_php from public.financial_transactions where reservation_id = r.id) <> 600
     or (select payment_method from public.financial_transactions where reservation_id = r.id) <> 'gcash'
     or (select recorded_by from public.financial_transactions where reservation_id = r.id) <> 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  then raise exception 'the ledger must record exactly the price, by the owner'; end if;
end $test$;
reset role;
do $test$
begin
  if (select count(*) from public.court_slot_claims c join public.court_reservations r on r.id = c.reservation_id
      where r.customer_user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') <> 2
     or (select status from public.booking_holds where id = (select id from ids where name = 'holdA')) <> 'converted' then
    raise exception 'claims should move to the reservation'; end if;
end $test$;
set local role authenticated;
select pg_temp.expect_error($$select public.admin_confirm_manual_payment((select id from ids where name = 'payA'), 1, 'gcash', 650)$$, 'This payment is already confirmed');
select pg_temp.expect_error($$select public.admin_resolve_manual_reconciliation((select id from ids where name = 'payA'), '')$$, 'Describe how the money was returned%');
select public.admin_resolve_manual_reconciliation((select id from ids where name = 'payA'), 'Sent ₱50 back by GCash');
select pg_temp.expect_error($$select public.admin_resolve_manual_reconciliation((select id from ids where name = 'payA'), 'again')$$, 'Nothing is waiting to be returned%');

-- ---------------------------------------------------------------- QR refuses a hold that started a PayMongo checkout

set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into ids select 'holdD', (public.create_booking_hold('court-1', current_date + 3, '08:00', '09:00')->>'id')::uuid;
reset role;
insert into public.payment_checkouts (hold_id, customer_user_id, amount_php)
  values ((select id from ids where name = 'holdD'), 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 200);
set local role authenticated;
select pg_temp.expect_error($$select public.begin_manual_payment((select id from ids where name = 'holdD'), (select id from ids where name = 'acct'), true)$$,
  'This hold already has an online checkout');

-- ---------------------------------------------------------------- cancel releases the hold (no free re-holding)

set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
insert into ids select 'holdC', (public.create_booking_hold('court-4', current_date + 3, '20:00', '21:00')->>'id')::uuid;
select public.cancel_manual_payment((public.begin_manual_payment((select id from ids where name = 'holdC'), (select id from ids where name = 'acct'), true)->>'id')::uuid);
select pg_temp.expect_error($$select public.begin_manual_payment((select id from ids where name = 'holdC'), (select id from ids where name = 'acct'), true)$$,
  'This hold has expired%');
reset role;
do $test$
begin
  if (select status from public.booking_holds where id = (select id from ids where name = 'holdC')) <> 'released'
     or exists (select 1 from public.court_slot_claims where hold_id = (select id from ids where name = 'holdC')) then
    raise exception 'cancel must release the hold and its hours'; end if;
end $test$;
set local role authenticated;

-- ---------------------------------------------------------------- B: rejection releases the hold

set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
insert into ids select 'holdB', (public.create_booking_hold('court-2', current_date + 3, '10:00', '11:00')->>'id')::uuid;
insert into ids select 'payB', (public.begin_manual_payment((select id from ids where name = 'holdB'), (select id from ids where name = 'acct'), true)->>'id')::uuid;
select public.submit_manual_payment((select id from ids where name = 'payB'), 'BDO-0001', 300, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/p1.png');
-- More proofs while waiting for review must not extend the hold again.
reset role;
update public.booking_holds set expires_at = now() + interval '5 minutes' where id = (select id from ids where name = 'holdB');
set local role authenticated;
select public.submit_manual_payment((select id from ids where name = 'payB'), 'BDO-0002', 300, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/p2.png');
reset role;
do $test$
begin
  if (select expires_at from public.booking_holds where id = (select id from ids where name = 'holdB')) > now() + interval '5 minutes' then
    raise exception 'a repeat proof must not extend the hold'; end if;
end $test$;
set local role authenticated;
select pg_temp.expect_error($$select public.cancel_manual_payment((select id from ids where name = 'payB'))$$, '%can no longer be cancelled');

set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select pg_temp.expect_error($$select public.admin_reject_manual_payment((select id from ids where name = 'payB'), '')$$, 'Give the customer a reason%');
select public.admin_reject_manual_payment((select id from ids where name = 'payB'), 'No payment with this reference arrived');
reset role;
do $test$
begin
  if (select status from public.booking_holds where id = (select id from ids where name = 'holdB')) <> 'released'
     or exists (select 1 from public.court_slot_claims where hold_id = (select id from ids where name = 'holdB')) then
    raise exception 'rejection must release the hold and its hours'; end if;
end $test$;
set local role authenticated;

-- B gets the rejection reason; a rejected reference can be used again.
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
do $test$
declare v jsonb := public.list_my_manual_payments()->0;
begin
  if v->>'status' <> 'rejected' or v->>'rejection_reason' <> 'No payment with this reference arrived' then
    raise exception 'customer should see the rejection reason: %', v; end if;
end $test$;

-- ---------------------------------------------------------------- B: paid after the hold lapsed and the hours were taken

insert into ids select 'holdB2', (public.create_booking_hold('court-3', current_date + 3, '18:00', '19:00')->>'id')::uuid;
insert into ids select 'payB2', (public.begin_manual_payment((select id from ids where name = 'holdB2'), (select id from ids where name = 'acct'), true)->>'id')::uuid;
-- A part payment with no proof yet would be counted twice once the proof arrives.
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select pg_temp.expect_error($$select public.admin_confirm_manual_payment((select id from ids where name = 'payB2'), 100, 'gcash', 0)$$,
  'Ask the customer to send the reference and screenshot first');
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
select public.submit_manual_payment((select id from ids where name = 'payB2'), 'BDO-0001', 300, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/p2.png');
reset role;
update public.booking_holds set created_at = now() - interval '3 hours', expires_at = now() - interval '1 minute'
  where id = (select id from ids where name = 'holdB2');
select private.phase3_cleanup_expired_holds('court-3');

set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select public.admin_create_walk_in('court-3', current_date + 3, '18:00', '19:00', 'Walk In', null, 'cash', null);
do $test$
declare v jsonb := public.admin_confirm_manual_payment((select id from ids where name = 'payB2'), 300, 'bank_transfer', 0);
begin
  if v->>'status' <> 'needs_reconciliation' or v->>'reconciliation_reason' <> 'slot_unavailable'
     or (v->>'excess_php')::numeric <> 300 or v->>'excess_status' <> 'to_return' then
    raise exception 'a payment for hours that are gone must be returned in full: %', v; end if;
  if (select status from public.booking_holds where id = (select id from ids where name = 'holdB2')) = 'active' then
    raise exception 'a payment that cannot become a booking must not keep the hold'; end if;
  if (select count(*) from public.court_reservations where customer_user_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') <> 0 then
    raise exception 'no double booking'; end if;
end $test$;

-- ---------------------------------------------------------------- B: court closed while the hold is still active

set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
insert into ids select 'holdB3', (public.create_booking_hold('court-2', current_date + 3, '12:00', '13:00')->>'id')::uuid;
insert into ids select 'payB3', (public.begin_manual_payment((select id from ids where name = 'holdB3'), (select id from ids where name = 'acct'), true)->>'id')::uuid;
select public.submit_manual_payment((select id from ids where name = 'payB3'), 'BDO-0003', 300, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/p1.png');
reset role;
insert into public.court_closures (scope, court_id, reason, starts_at, ends_at)
  select 'single_court', 'court-2', 'Leak', starts_at, ends_at from public.booking_holds where id = (select id from ids where name = 'holdB3');
set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
do $test$
declare v jsonb := public.admin_confirm_manual_payment((select id from ids where name = 'payB3'), 300, 'gcash', 0);
begin
  if v->>'status' <> 'needs_reconciliation' or v->>'reconciliation_reason' <> 'court_closed' then
    raise exception 'a closed court must send the payment to reconciliation: %', v; end if;
end $test$;
reset role;
do $test$
begin
  if (select status from public.booking_holds where id = (select id from ids where name = 'holdB3')) <> 'released'
     or exists (select 1 from public.court_slot_claims where hold_id = (select id from ids where name = 'holdB3')) then
    raise exception 'reconciliation must release an active hold and its hours'; end if;
end $test$;

rollback;
