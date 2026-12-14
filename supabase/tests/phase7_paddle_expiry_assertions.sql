-- Paddle reservation expiry (migration 20261214050000).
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

insert into auth.users(id, email) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a@example.test'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'b@example.test'),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'owner@example.test');
insert into public.owner_admin_users(user_id) values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
update public.venue_settings set paddle_order_hold_hours = 24 where id = 1;
insert into public.paddle_products(slug, name, price_php, stock_quantity, visible)
  values ('expiry-paddle', 'Expiry Paddle', 1000, 2, true);
select set_config('t.product', (select id::text from public.paddle_products where slug = 'expiry-paddle'), true);

-- A reserves both paddles; the order carries a deadline 24 hours out.
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
do $test$
declare v jsonb;
begin
  v := public.create_paddle_order(current_setting('t.product')::uuid, 2, 'Buyer A', '0917', null);
  if (v->>'expires_at')::timestamptz not between now() + interval '23 hours 59 minutes' and now() + interval '24 hours 1 minute' then
    raise exception 'wrong pickup deadline: %', v->>'expires_at'; end if;
  perform set_config('t.order_a', v->>'id', true);
end $test$;
reset role;

-- Nothing expires before the deadline.
do $test$
begin
  if public.release_expired_paddle_orders() <> 0 then raise exception 'order expired early'; end if;
end $test$;

-- B cannot buy while A's reservation holds the stock.
set local role authenticated;
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
select pg_temp.expect_error(format($$select public.create_paddle_order(%L, 1, 'Buyer B', '0917', null)$$,
  current_setting('t.product')), 'This paddle is unavailable%');
reset role;

-- A abandons the order: after the deadline, B's purchase releases it first and succeeds.
update public.paddle_orders set expires_at = now() - interval '1 minute' where id = current_setting('t.order_a')::uuid;
set local role authenticated;
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
select set_config('t.order_b', public.create_paddle_order(current_setting('t.product')::uuid, 1, 'Buyer B', '0917', null)->>'id', true);
reset role;
do $test$
begin
  if (select order_status || '/' || cancelled_reason || '/' || payment_status from public.paddle_orders
      where id = current_setting('t.order_a')::uuid) <> 'cancelled/expired/failed' then
    raise exception 'abandoned order not expired'; end if;
  if (select stock_quantity from public.paddle_products where id = current_setting('t.product')::uuid) <> 1 then
    raise exception 'stock not restored exactly once (2 returned, 1 sold)'; end if;
  if public.release_expired_paddle_orders() <> 0 then raise exception 'second cleanup expired again'; end if;
  if (select stock_quantity from public.paddle_products where id = current_setting('t.product')::uuid) <> 1 then
    raise exception 'repeat cleanup changed stock'; end if;
end $test$;

-- Late payment on the expired order is refused; status changes too.
set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select pg_temp.expect_error(format($$select public.admin_record_paddle_order_payment(%L, 'cash')$$,
  current_setting('t.order_a')), 'This order expired%counter sale%');
select pg_temp.expect_error(format($$select public.admin_update_paddle_order_status(%L, 'confirmed')$$,
  current_setting('t.order_a')), 'This order expired%');

-- A paid order never expires, even past its deadline.
select public.admin_record_paddle_order_payment(current_setting('t.order_b')::uuid, 'gcash');
reset role;
update public.paddle_orders set expires_at = now() - interval '1 minute' where id = current_setting('t.order_b')::uuid;
do $test$
begin
  if public.release_expired_paddle_orders() <> 0
     or (select order_status from public.paddle_orders where id = current_setting('t.order_b')::uuid) <> 'pending' then
    raise exception 'paid order expired'; end if;
end $test$;

-- Owner cancellations are labelled 'owner'; anonymous visitors may trigger cleanup.
set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select public.admin_update_paddle_order_status(current_setting('t.order_b')::uuid, 'cancelled');
reset role;
do $test$
begin
  if (select cancelled_reason from public.paddle_orders where id = current_setting('t.order_b')::uuid) <> 'owner' then
    raise exception 'owner cancellation not labelled'; end if;
  if not has_function_privilege('anon', 'public.release_expired_paddle_orders()', 'EXECUTE')
     or has_function_privilege('anon', 'public.admin_set_paddle_order_hold_hours(integer)', 'EXECUTE') then
    raise exception 'wrong grants on expiry functions'; end if;
end $test$;
set local role anon;
select public.release_expired_paddle_orders();
reset role;

rollback;
