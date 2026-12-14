-- PADDLE TOP: online paddle reservations expire.
--
-- An online order commits stock when it is placed and is paid at pickup.
-- Unpaid orders now carry a pickup deadline (expires_at). After it passes,
-- the order is cancelled with reason 'expired' and its stock is returned
-- exactly once. The window is an owner setting (paddle_order_hold_hours);
-- online reservations stay closed until it is set, so no policy is invented.
--
-- No scheduler: expiry runs lazily before every stock-sensitive read or write
-- (public shop, new orders, owner desk), like booking-hold cleanup. Concurrent
-- cleanups and payments serialize on the order row; UPDATE re-checks its WHERE
-- after waiting, so stock is restored once and a paid order never expires.

alter table public.venue_settings
  add column paddle_order_hold_hours integer
    check (paddle_order_hold_hours between 1 and 336);

alter table public.paddle_orders
  add column expires_at timestamptz,
  add column cancelled_reason text check (cancelled_reason in ('expired', 'owner'));
create index paddle_orders_expiry_idx on public.paddle_orders(expires_at)
  where order_status in ('pending', 'confirmed', 'ready_for_pickup');

-- Returns the number of orders expired.
create function private.release_expired_paddle_orders()
returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  with expired as (
    update public.paddle_orders
      set order_status = 'cancelled', cancelled_reason = 'expired',
          payment_status = 'failed', inventory_committed_at = null,
          updated_at = pg_catalog.now()
      where order_status in ('pending', 'confirmed', 'ready_for_pickup')
        and payment_status = 'pending'
        and inventory_committed_at is not null
        and expires_at <= pg_catalog.now()
      returning id, product_id, quantity
  ), restock as (
    update public.paddle_products p
      set stock_quantity = p.stock_quantity + e.quantity, updated_at = pg_catalog.now()
      from (select product_id, sum(quantity)::integer as quantity from expired group by product_id) e
      where p.id = e.product_id
  ), voided as (
    update public.financial_transactions
      set payment_status = 'failed', note = coalesce(note || ' · ', '') || 'voided: expired'
      where paddle_order_id in (select id from expired) and payment_status = 'pending'
  )
  select count(*) into v_count from expired;
  return v_count;
end;
$$;
revoke all on function private.release_expired_paddle_orders() from public, anon, authenticated;
grant execute on function private.release_expired_paddle_orders() to anon, authenticated;

-- Safe for anyone to trigger: it only cancels orders whose deadline has passed.
create function public.release_expired_paddle_orders()
returns integer language sql volatile security invoker set search_path = ''
as $$ select private.release_expired_paddle_orders(); $$;
revoke all on function public.release_expired_paddle_orders() from public, anon, authenticated;
grant execute on function public.release_expired_paddle_orders() to anon, authenticated;

create function private.admin_set_paddle_order_hold_hours(p_hours integer)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  perform private.require_owner();
  if p_hours is not null and p_hours not between 1 and 336 then
    raise exception 'Paddle pickup window must be 1 to 336 hours'; end if;
  update public.venue_settings
    set paddle_order_hold_hours = p_hours, updated_at = pg_catalog.now() where id = 1;
end;
$$;
revoke all on function private.admin_set_paddle_order_hold_hours(integer) from public, anon, authenticated;
grant execute on function private.admin_set_paddle_order_hold_hours(integer) to authenticated;
create function public.admin_set_paddle_order_hold_hours(p_hours integer)
returns void language sql volatile security invoker set search_path = ''
as $$ select private.admin_set_paddle_order_hold_hours(p_hours); $$;
revoke all on function public.admin_set_paddle_order_hold_hours(integer) from public, anon, authenticated;
grant execute on function public.admin_set_paddle_order_hold_hours(integer) to authenticated;

-- Same checks as Phase 5, plus: window must be set, stale orders are released
-- first (so expired stock is available), and the order gets its deadline.
create or replace function private.create_paddle_order(
  p_product_id uuid, p_quantity integer,
  p_customer_name text, p_customer_phone text, p_customer_note text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_name text := pg_catalog.btrim(coalesce(p_customer_name, ''));
  v_hours integer;
  v_product public.paddle_products%rowtype;
  v_order public.paddle_orders%rowtype;
begin
  if v_user is null then raise exception 'Sign in is required to reserve a paddle'; end if;
  if p_quantity is null or p_quantity not between 1 and 5 then
    raise exception 'Quantity must be 1 to 5'; end if;
  if v_name = '' or pg_catalog.length(v_name) > 120 then
    raise exception 'Name is required (max 120 characters)'; end if;
  if pg_catalog.btrim(coalesce(p_customer_phone, '')) = ''
     or pg_catalog.length(p_customer_phone) > 40
     or pg_catalog.length(coalesce(p_customer_note, '')) > 500 then
    raise exception 'A mobile number is required; phone/note too long'; end if;
  select paddle_order_hold_hours into v_hours from public.venue_settings where id = 1;
  if v_hours is null then
    raise exception 'Online paddle reservations are not open yet. Please ask at the venue counter.'; end if;

  perform private.release_expired_paddle_orders();
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('paddle-top-user:' || v_user::text, 0));
  if (select count(*) from public.paddle_orders
      where customer_user_id = v_user
        and order_status in ('pending', 'confirmed', 'ready_for_pickup')) >= 3 then
    raise exception 'You already have 3 open paddle orders. Collect or cancel one first.';
  end if;

  update public.paddle_products
    set stock_quantity = stock_quantity - p_quantity, updated_at = pg_catalog.now()
    where id = p_product_id and visible and archived_at is null
      and price_php is not null and stock_quantity >= p_quantity
    returning * into v_product;
  if not found then
    raise exception 'This paddle is unavailable or does not have enough stock'; end if;

  insert into public.paddle_orders (reference_code, product_id, customer_user_id,
    customer_name, customer_phone, customer_email, customer_note, quantity,
    unit_price_php, total_price_php, inventory_committed_at, expires_at)
  values (private.new_reference('PT-PDL-'), v_product.id, v_user, v_name,
    pg_catalog.btrim(p_customer_phone),
    (select u.email from auth.users u where u.id = v_user),
    nullif(pg_catalog.btrim(p_customer_note), ''), p_quantity,
    v_product.price_php, v_product.price_php * p_quantity, pg_catalog.now(),
    pg_catalog.now() + v_hours * interval '1 hour')
  returning * into v_order;

  return pg_catalog.to_jsonb(v_order) || pg_catalog.jsonb_build_object('product_name', v_product.name);
end;
$$;

-- Owner cancellations are labelled so customers can tell them from expiry.
create or replace function private.admin_update_paddle_order_status(p_order_id uuid, p_status text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_order public.paddle_orders%rowtype;
begin
  perform private.require_owner();
  perform private.release_expired_paddle_orders();
  select * into v_order from public.paddle_orders where id = p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  if v_order.order_status = p_status then return pg_catalog.to_jsonb(v_order); end if;
  if v_order.cancelled_reason = 'expired' then
    raise exception 'This order expired and its stock was released'; end if;
  if v_order.order_status in ('completed', 'cancelled') then
    raise exception 'This order is already %', v_order.order_status; end if;
  if p_status not in ('confirmed', 'ready_for_pickup', 'completed', 'cancelled') then
    raise exception 'Unsupported order status'; end if;
  if p_status = 'completed' and v_order.payment_status <> 'paid' then
    raise exception 'Record the payment before completing the order'; end if;

  if p_status = 'cancelled' then
    if v_order.inventory_committed_at is not null then
      update public.paddle_products set stock_quantity = stock_quantity + v_order.quantity,
        updated_at = pg_catalog.now() where id = v_order.product_id;
    end if;
    update public.financial_transactions set payment_status = 'failed',
        note = coalesce(note || ' · ', '') || 'voided: cancelled'
      where paddle_order_id = v_order.id and payment_status = 'pending';
    update public.paddle_orders set order_status = 'cancelled', cancelled_reason = 'owner',
        inventory_committed_at = null,
        payment_status = case when payment_status = 'pending' then 'failed' else payment_status end,
        updated_at = pg_catalog.now()
      where id = v_order.id returning * into v_order;
  else
    update public.paddle_orders set order_status = p_status, updated_at = pg_catalog.now()
      where id = v_order.id returning * into v_order;
  end if;
  return pg_catalog.to_jsonb(v_order);
end;
$$;

-- A payment after the deadline is refused: the stock went back on sale, so the
-- owner records a counter sale instead (which re-checks stock atomically).
create or replace function private.admin_record_paddle_order_payment(p_order_id uuid, p_payment_method text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_owner uuid := private.require_owner();
  v_order public.paddle_orders%rowtype;
begin
  if not private.valid_manual_method(p_payment_method) then
    raise exception 'Unsupported payment method'; end if;
  perform private.release_expired_paddle_orders();
  select * into v_order from public.paddle_orders where id = p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  if v_order.cancelled_reason = 'expired' then
    raise exception 'This order expired and its stock was released. Record a counter sale instead.'; end if;
  if v_order.order_status = 'cancelled' then raise exception 'Order is cancelled'; end if;
  if v_order.payment_status = 'paid' then return pg_catalog.to_jsonb(v_order); end if;

  insert into public.financial_transactions (reference_code, transaction_type,
    paddle_order_id, amount_php, payment_method, payment_status, recorded_by)
  values (private.new_reference('TXN-'), 'paddle_sale', v_order.id,
    v_order.total_price_php, p_payment_method, 'paid', v_owner);
  update public.paddle_orders set payment_status = 'paid', updated_at = pg_catalog.now()
    where id = v_order.id returning * into v_order;
  return pg_catalog.to_jsonb(v_order);
end;
$$;
