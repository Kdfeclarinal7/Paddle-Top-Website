-- PADDLE TOP Phase 5: paddle catalog management, venue-pickup orders and
-- counter sales. Single product per order, venue pickup only, pay at pickup.
--
-- Stock model: stock is committed (decremented) atomically when an order is
-- placed or a counter sale is recorded, using a conditional UPDATE, so stock
-- can never go negative or be oversold. Cancelling an order that committed
-- stock returns it. Owner stock changes are deltas, never blind overwrites.

alter table public.paddle_products
  add column image_url text
    check (image_url is null or image_url ~ '^https://[^\s]+$'),
  add column archived_at timestamptz,
  add constraint archived_product_hidden
    check (archived_at is null or (not visible and not featured));

create index paddle_orders_product_idx on public.paddle_orders(product_id);
create index paddle_orders_created_idx on public.paddle_orders(created_at);

-- Demonstration catalog carried over from the original showcase: hidden drafts
-- with no price and zero stock. The owner must edit, price and publish them
-- (or delete them) before they appear publicly.
insert into public.paddle_products
  (slug, name, series, tagline, short_description, description, price_php,
   stock_quantity, visible, featured, specifications, theme_color)
values
  ('sample-paddle-alpha', 'PT Sample Paddle Alpha', 'Pro Series',
   'Balanced control and response (Demo model)',
   'Sample paddle profile for the showcase. Specifications are provisional.',
   'Sample paddle model for the PADDLE TOP equipment showcase. Replace all details before publishing.',
   null, 0, false, false,
   '{"weight":"TBD","surface":"TBD","core":"TBD","coreThickness":"TBD","gripSize":"TBD","shape":"Standard (TBD)","balancePoint":"TBD","playStyle":"All-Around (TBD)"}',
   '{"face":"#0A1120","bezel":"#84CC16","accent":"#A3E635"}'),
  ('sample-paddle-velocity', 'PT Sample Paddle Velocity', 'Velocity Series',
   'Lightweight feel and fast maneuverability (Demo model)',
   'Sample configuration tuned for hand speed. Specifications are provisional.',
   'Sample paddle model for the PADDLE TOP equipment showcase. Replace all details before publishing.',
   null, 0, false, false,
   '{"weight":"TBD","surface":"TBD","core":"TBD","coreThickness":"TBD","gripSize":"TBD","shape":"Standard (TBD)","balancePoint":"TBD","playStyle":"Speed / Attack (TBD)"}',
   '{"face":"#0D1526","bezel":"#38BDF8","accent":"#84CC16"}'),
  ('sample-paddle-tour', 'PT Sample Paddle Tour', 'Tour Series',
   'Stable, forgiving sweet spot (Demo model)',
   'Sample control-oriented profile. Specifications are provisional.',
   'Sample paddle model for the PADDLE TOP equipment showcase. Replace all details before publishing.',
   null, 0, false, false,
   '{"weight":"TBD","surface":"TBD","core":"TBD","coreThickness":"TBD","gripSize":"TBD","shape":"Standard (TBD)","balancePoint":"TBD","playStyle":"Control (TBD)"}',
   '{"face":"#111827","bezel":"#F59E0B","accent":"#84CC16"}'),
  ('sample-paddle-club', 'PT Sample Paddle Club', 'Club Series',
   'Approachable everyday paddle (Demo model)',
   'Sample entry-level profile. Specifications are provisional.',
   'Sample paddle model for the PADDLE TOP equipment showcase. Replace all details before publishing.',
   null, 0, false, false,
   '{"weight":"TBD","surface":"TBD","core":"TBD","coreThickness":"TBD","gripSize":"TBD","shape":"Standard (TBD)","balancePoint":"TBD","playStyle":"Recreational (TBD)"}',
   '{"face":"#0F172A","bezel":"#A3E635","accent":"#38BDF8"}'),
  ('sample-paddle-limited', 'PT Sample Paddle Limited', 'Limited Edition',
   'Limited colorway (Demo model)',
   'Sample limited-edition profile. Specifications are provisional.',
   'Sample paddle model for the PADDLE TOP equipment showcase. Replace all details before publishing.',
   null, 0, false, false,
   '{"weight":"TBD","surface":"TBD","core":"TBD","coreThickness":"TBD","gripSize":"TBD","shape":"Standard (TBD)","balancePoint":"TBD","playStyle":"All-Around (TBD)"}',
   '{"face":"#18181B","bezel":"#E11D48","accent":"#A3E635"}')
on conflict (slug) do nothing;

-- ---------------------------------------------------------------- catalog admin

-- p_id NULL creates. p_data keys: name, series, tagline, short_description,
-- description, price_php, visible, featured, specifications, theme_color, image_url.
-- Stock is changed only through admin_adjust_paddle_stock.
create function private.admin_save_paddle_product(p_id uuid, p_data jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_name text := pg_catalog.btrim(coalesce(p_data->>'name', ''));
  v_price numeric(12, 2) := nullif(p_data->>'price_php', '')::numeric;
  v_visible boolean := coalesce((p_data->>'visible')::boolean, false);
  v_featured boolean := coalesce((p_data->>'featured')::boolean, false);
  v_slug text;
  v_row public.paddle_products%rowtype;
begin
  perform private.require_owner();
  if p_data is null or pg_catalog.jsonb_typeof(p_data) <> 'object' then
    raise exception 'Product data is required'; end if;
  if v_name = '' or pg_catalog.length(v_name) > 120 then
    raise exception 'Product name is required (max 120 characters)'; end if;
  if v_price is not null and (v_price < 0 or v_price > 1000000) then
    raise exception 'Price must be between 0 and 1,000,000'; end if;
  if v_visible and v_price is null then
    raise exception 'Set a price before publishing'; end if;
  if pg_catalog.length(coalesce(p_data->>'series', '')) > 60
     or pg_catalog.length(coalesce(p_data->>'tagline', '')) > 200
     or pg_catalog.length(coalesce(p_data->>'short_description', '')) > 500
     or pg_catalog.length(coalesce(p_data->>'description', '')) > 5000
     or pg_catalog.length(coalesce(p_data->>'image_url', '')) > 2000 then
    raise exception 'One or more text fields are too long'; end if;
  if coalesce(pg_catalog.jsonb_typeof(p_data->'specifications'), 'object') <> 'object'
     or coalesce(pg_catalog.jsonb_typeof(p_data->'theme_color'), 'object') <> 'object' then
    raise exception 'Specifications and theme colors must be objects'; end if;

  if p_id is null then
    v_slug := pg_catalog.btrim(pg_catalog.regexp_replace(
      pg_catalog.lower(v_name), '[^a-z0-9]+', '-', 'g'), '-');
    if v_slug = '' then v_slug := 'paddle'; end if;
    if exists (select 1 from public.paddle_products where slug = v_slug) then
      v_slug := v_slug || '-' || pg_catalog.lower(pg_catalog.substr(
        pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 6));
    end if;
    insert into public.paddle_products (slug, name, series, tagline, short_description,
      description, price_php, visible, featured, specifications, theme_color, image_url)
    values (v_slug, v_name, nullif(p_data->>'series', ''), nullif(p_data->>'tagline', ''),
      nullif(p_data->>'short_description', ''), nullif(p_data->>'description', ''),
      v_price, v_visible, v_featured,
      coalesce(p_data->'specifications', '{}'::jsonb), coalesce(p_data->'theme_color', '{}'::jsonb),
      nullif(pg_catalog.btrim(p_data->>'image_url'), ''))
    returning * into v_row;
  else
    update public.paddle_products set
      name = v_name, series = nullif(p_data->>'series', ''),
      tagline = nullif(p_data->>'tagline', ''),
      short_description = nullif(p_data->>'short_description', ''),
      description = nullif(p_data->>'description', ''),
      price_php = v_price, visible = v_visible, featured = v_featured,
      specifications = coalesce(p_data->'specifications', specifications),
      theme_color = coalesce(p_data->'theme_color', theme_color),
      image_url = nullif(pg_catalog.btrim(p_data->>'image_url'), ''),
      updated_at = pg_catalog.now()
    where id = p_id and archived_at is null
    returning * into v_row;
    if not found then raise exception 'Product not found or archived'; end if;
  end if;
  return pg_catalog.to_jsonb(v_row);
end;
$$;

create function private.admin_adjust_paddle_stock(p_id uuid, p_delta integer)
returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_stock integer;
begin
  perform private.require_owner();
  if p_delta is null or p_delta = 0 or abs(p_delta) > 10000 then
    raise exception 'Stock change must be a non-zero whole number'; end if;
  update public.paddle_products
    set stock_quantity = stock_quantity + p_delta, updated_at = pg_catalog.now()
    where id = p_id and stock_quantity + p_delta >= 0
    returning stock_quantity into v_stock;
  if not found then raise exception 'Product not found or stock would go negative'; end if;
  return v_stock;
end;
$$;

-- Deletes a product that has no order history; otherwise archives it so
-- historical orders keep their product reference.
create function private.admin_remove_paddle_product(p_id uuid)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  perform private.require_owner();
  if not exists (select 1 from public.paddle_products where id = p_id) then
    raise exception 'Product not found'; end if;
  if exists (select 1 from public.paddle_orders where product_id = p_id) then
    update public.paddle_products
      set archived_at = coalesce(archived_at, pg_catalog.now()),
          visible = false, featured = false, updated_at = pg_catalog.now()
      where id = p_id;
    return 'archived';
  end if;
  delete from public.paddle_products where id = p_id;
  return 'deleted';
end;
$$;

-- ---------------------------------------------------------------- customer orders

create function private.create_paddle_order(
  p_product_id uuid, p_quantity integer,
  p_customer_name text, p_customer_phone text, p_customer_note text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_name text := pg_catalog.btrim(coalesce(p_customer_name, ''));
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
    unit_price_php, total_price_php, inventory_committed_at)
  values (private.new_reference('PT-PDL-'), v_product.id, v_user, v_name,
    pg_catalog.btrim(p_customer_phone),
    (select u.email from auth.users u where u.id = v_user),
    nullif(pg_catalog.btrim(p_customer_note), ''), p_quantity,
    v_product.price_php, v_product.price_php * p_quantity, pg_catalog.now())
  returning * into v_order;

  return pg_catalog.to_jsonb(v_order) || pg_catalog.jsonb_build_object('product_name', v_product.name);
end;
$$;

-- ---------------------------------------------------------------- order admin

create function private.admin_update_paddle_order_status(p_order_id uuid, p_status text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_order public.paddle_orders%rowtype;
begin
  perform private.require_owner();
  select * into v_order from public.paddle_orders where id = p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  if v_order.order_status = p_status then return pg_catalog.to_jsonb(v_order); end if;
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
    update public.paddle_orders set order_status = 'cancelled',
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

-- Records payment collected at the counter for an online pickup order.
create function private.admin_record_paddle_order_payment(p_order_id uuid, p_payment_method text)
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
  select * into v_order from public.paddle_orders where id = p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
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

create function private.admin_record_counter_sale(
  p_product_id uuid, p_quantity integer, p_customer_name text, p_payment_method text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_owner uuid := private.require_owner();
  v_product public.paddle_products%rowtype;
  v_order public.paddle_orders%rowtype;
begin
  if p_quantity is null or p_quantity not between 1 and 100 then
    raise exception 'Quantity must be 1 to 100'; end if;
  if not private.valid_manual_method(p_payment_method) then
    raise exception 'Unsupported payment method'; end if;

  update public.paddle_products
    set stock_quantity = stock_quantity - p_quantity, updated_at = pg_catalog.now()
    where id = p_product_id and archived_at is null and price_php is not null
      and stock_quantity >= p_quantity
    returning * into v_product;
  if not found then
    raise exception 'Product unavailable, unpriced, or not enough stock'; end if;

  insert into public.paddle_orders (reference_code, product_id, customer_name, quantity,
    unit_price_php, total_price_php, order_status, payment_status,
    pickup_note, inventory_committed_at)
  values (private.new_reference('PT-PDL-'), v_product.id,
    coalesce(nullif(pg_catalog.btrim(p_customer_name), ''), 'Counter sale'),
    p_quantity, v_product.price_php, v_product.price_php * p_quantity,
    'completed', 'paid', 'Counter sale', pg_catalog.now())
  returning * into v_order;

  insert into public.financial_transactions (reference_code, transaction_type,
    paddle_order_id, amount_php, payment_method, payment_status, recorded_by)
  values (private.new_reference('TXN-'), 'paddle_sale', v_order.id,
    v_order.total_price_php, p_payment_method, 'paid', v_owner);
  return pg_catalog.to_jsonb(v_order);
end;
$$;

-- ---------------------------------------------------------------- grants + wrappers

create function public.admin_save_paddle_product(p_id uuid, p_data jsonb)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.admin_save_paddle_product(p_id, p_data); $$;
create function public.admin_adjust_paddle_stock(p_id uuid, p_delta integer)
returns integer language sql volatile security invoker set search_path = ''
as $$ select private.admin_adjust_paddle_stock(p_id, p_delta); $$;
create function public.admin_remove_paddle_product(p_id uuid)
returns text language sql volatile security invoker set search_path = ''
as $$ select private.admin_remove_paddle_product(p_id); $$;
create function public.create_paddle_order(p_product_id uuid, p_quantity integer,
  p_customer_name text, p_customer_phone text, p_customer_note text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.create_paddle_order(p_product_id, p_quantity, p_customer_name,
  p_customer_phone, p_customer_note); $$;
create function public.admin_update_paddle_order_status(p_order_id uuid, p_status text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.admin_update_paddle_order_status(p_order_id, p_status); $$;
create function public.admin_record_paddle_order_payment(p_order_id uuid, p_payment_method text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.admin_record_paddle_order_payment(p_order_id, p_payment_method); $$;
create function public.admin_record_counter_sale(p_product_id uuid, p_quantity integer,
  p_customer_name text, p_payment_method text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.admin_record_counter_sale(p_product_id, p_quantity, p_customer_name,
  p_payment_method); $$;

do $grants$
declare
  v_sig text;
begin
  foreach v_sig in array array[
    'admin_save_paddle_product(uuid,jsonb)',
    'admin_adjust_paddle_stock(uuid,integer)',
    'admin_remove_paddle_product(uuid)',
    'create_paddle_order(uuid,integer,text,text,text)',
    'admin_update_paddle_order_status(uuid,text)',
    'admin_record_paddle_order_payment(uuid,text)',
    'admin_record_counter_sale(uuid,integer,text,text)'
  ] loop
    execute 'revoke all on function private.' || v_sig || ' from public, anon, authenticated';
    execute 'grant execute on function private.' || v_sig || ' to authenticated';
    execute 'revoke all on function public.' || v_sig || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || v_sig || ' to authenticated';
  end loop;
end;
$grants$;
