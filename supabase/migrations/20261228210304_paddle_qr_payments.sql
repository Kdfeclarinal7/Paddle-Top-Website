-- A receipt belongs to exactly one court checkout or one paddle pickup.
-- Reuse the original proof bucket, cross-shop reference index and review queue.
alter table public.paddle_orders add column qr_request_id uuid;
create unique index paddle_qr_request on public.paddle_orders(customer_user_id,qr_request_id)
  where qr_request_id is not null;

alter table public.manual_payments
  alter column hold_id drop not null,
  add column paddle_order_id uuid unique references public.paddle_orders(id) on delete restrict,
  drop constraint confirmed_has_reservation,
  add constraint manual_payment_subject check (
    (hold_id is not null and paddle_order_id is null and (status <> 'confirmed' or reservation_id is not null))
    or (hold_id is null and paddle_order_id is not null and reservation_id is null));

create or replace function private.manual_payment_json(p public.manual_payments)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'id', p.id, 'hold_id', p.hold_id, 'amount_php', p.amount_php, 'payment_code', p.payment_code,
    -- An unpaid request whose hold lapsed reads as expired; proof can still be sent.
    'paddle_order', (select pg_catalog.jsonb_build_object(
       'id', o.id, 'reference_code', o.reference_code, 'quantity', o.quantity,
       'product_name', pp.name, 'expires_at', o.expires_at,
       'order_status', o.order_status, 'payment_status', o.payment_status,
       'expired', coalesce(o.cancelled_reason = 'expired',false) or
          (o.payment_status = 'pending' and o.expires_at <= clock_timestamp()))
       from public.paddle_orders o join public.paddle_products pp on pp.id=o.product_id
       where o.id=p.paddle_order_id),
    'status', case when p.status = 'awaiting_payment' and p.paddle_order_id is not null then
       case when exists (select 1 from public.paddle_orders o where o.id=p.paddle_order_id
         and o.payment_status='pending' and o.expires_at > clock_timestamp()) then p.status else 'expired' end
      when p.status = 'awaiting_payment' and not exists (
        select 1 from public.booking_holds h
        where h.id = p.hold_id and h.status = 'active' and h.expires_at > clock_timestamp())
      then 'expired' else p.status end,
    'qr_account', (select pg_catalog.jsonb_build_object('id', a.id, 'label', a.label,
        'account_name', a.account_name, 'image_path', a.image_path)
      from public.payment_qr_accounts a where a.id = p.qr_account_id),
    'received_total_php', p.received_total_php, 'excess_php', p.excess_php, 'excess_status', p.excess_status,
    'rejection_reason', case when p.status = 'rejected' then p.review_note end,
    'reconciliation_reason', p.reconciliation_reason,
    'submitted_at', p.submitted_at, 'created_at', p.created_at,
    'reservation_reference', (select r.reference_code from public.court_reservations r where r.id = p.reservation_id),
    'receipts', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'payer_reference', rc.payer_reference, 'reported_amount_php', rc.reported_amount_php,
        'created_at', rc.created_at) order by rc.created_at)
      from public.manual_payment_receipts rc where rc.manual_payment_id = p.id), '[]'::jsonb),
    'hold', (select private.phase3_hold_json(h) from public.booking_holds h where h.id = p.hold_id));
$$;

create or replace function private.list_my_manual_payments()
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(j order by created_at desc), '[]'::jsonb)
  from (select private.manual_payment_json(p) as j, p.created_at from public.manual_payments p
        where p.customer_user_id = auth.uid() and p.hold_id is not null order by p.created_at desc limit 20) as recent;
$$;

-- Reserve inventory and start the QR request together. The client holds
-- a retry key, never a price or a claim that a payment was received.
create function private.create_qr_paddle_order(
  p_product_id uuid, p_quantity integer, p_customer_name text, p_customer_phone text,
  p_customer_note text, p_qr_account_id uuid, p_request_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_settings public.venue_settings%rowtype;
  v_order public.paddle_orders%rowtype;
  v_payment public.manual_payments%rowtype;
  v_new jsonb;
begin
  if v_user is null or p_request_id is null then raise exception 'Sign in to reserve a paddle'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('paddle-qr:'||v_user::text||p_request_id::text,0));
  select * into v_order from public.paddle_orders where customer_user_id=v_user and qr_request_id=p_request_id;
  if found then
    if v_order.product_id is distinct from p_product_id or v_order.quantity is distinct from p_quantity then
      raise exception 'This request is already linked to a different order'; end if;
    select * into strict v_payment from public.manual_payments where paddle_order_id=v_order.id;
    return private.manual_payment_json(v_payment);
  end if;
  select * into strict v_settings from public.venue_settings where id=1;
  if v_settings.payment_mode <> 'manual_qr' or not exists (
      select 1 from public.payment_qr_accounts where id=p_qr_account_id and enabled) then
    raise exception 'QR payment unavailable. Choose Pay at Pickup.'; end if;

  v_new := private.create_paddle_order(p_product_id,p_quantity,p_customer_name,p_customer_phone,p_customer_note);
  update public.paddle_orders set qr_request_id=p_request_id,
    expires_at=clock_timestamp()+v_settings.manual_payment_window_minutes*interval '1 minute'
    where id=(v_new->>'id')::uuid returning * into strict v_order;
  if v_order.total_price_php <= 0 or v_order.total_price_php > 1000000 then
    raise exception 'This total requires payment at pickup'; end if;
  insert into public.manual_payments(paddle_order_id,customer_user_id,customer_name,customer_email,
    amount_php,payment_code,qr_account_id,policy_accepted_at,policy_text_snapshot)
  values(v_order.id,v_user,v_order.customer_name,v_order.customer_email,v_order.total_price_php,
    private.new_payment_code(),p_qr_account_id,pg_catalog.now(),
    'Venue pickup. Send proof before the payment deadline. Payment requires venue verification.')
  returning * into v_payment;
  return private.manual_payment_json(v_payment);
end;
$$;

create function public.create_qr_paddle_order(
  p_product_id uuid, p_quantity integer, p_customer_name text, p_customer_phone text,
  p_customer_note text, p_qr_account_id uuid, p_request_id uuid)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.create_qr_paddle_order(p_product_id,p_quantity,p_customer_name,p_customer_phone,
 p_customer_note,p_qr_account_id,p_request_id); $$;
revoke all on function public.create_qr_paddle_order(uuid,integer,text,text,text,uuid,uuid),
 private.create_qr_paddle_order(uuid,integer,text,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.create_qr_paddle_order(uuid,integer,text,text,text,uuid,uuid),
 private.create_qr_paddle_order(uuid,integer,text,text,text,uuid,uuid) to authenticated;

create function private.my_paddle_payment(p_order_id uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$
  select private.manual_payment_json(p) from public.manual_payments p
  where p.customer_user_id=auth.uid() and p.paddle_order_id=p_order_id;
$$;
create function public.my_paddle_payment(p_order_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.my_paddle_payment(p_order_id); $$;
revoke all on function public.my_paddle_payment(uuid), private.my_paddle_payment(uuid) from public,anon,authenticated;
grant execute on function public.my_paddle_payment(uuid), private.my_paddle_payment(uuid) to authenticated;

create or replace function private.cancel_manual_payment(p_payment_id uuid)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_hold public.booking_holds%rowtype;
begin
  if auth.uid() is null then raise exception 'Sign in is required'; end if;
  select h.* into v_hold from public.booking_holds h
    join public.manual_payments p on p.hold_id = h.id
    where p.id = p_payment_id and p.customer_user_id = auth.uid();
  if found then perform private.lock_booking(v_hold.id); end if;
  delete from public.manual_payments
    where id = p_payment_id and hold_id is not null and customer_user_id = auth.uid() and status = 'awaiting_payment'
      and not exists (select 1 from public.manual_payment_receipts r where r.manual_payment_id = p_payment_id);
  if not found then raise exception 'This payment was already submitted and can no longer be cancelled'; end if;
  perform private.release_booking(v_hold.id);
end;
$$;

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
  if v_order.qr_request_id is not null then
    raise exception 'Verify the QR receipt in Payments instead'; end if;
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
  if v_order.qr_request_id is not null and
      (p_status='cancelled' or v_order.payment_status<>'paid') then
    raise exception 'Review this QR order in Payments first'; end if;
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

create or replace function private.submit_manual_payment(
  p_payment_id uuid, p_payer_reference text, p_reported_amount numeric, p_proof_path text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_ref text := pg_catalog.btrim(coalesce(p_payer_reference, ''));
  v_mp public.manual_payments%rowtype;
  v_order public.paddle_orders%rowtype;
  v_hold public.booking_holds%rowtype;
  v_verify integer;
begin
  if v_user is null then raise exception 'Sign in is required'; end if;
  select * into v_mp from public.manual_payments where id = p_payment_id and customer_user_id = v_user;
  if not found then raise exception 'Payment not found'; end if;
  if v_mp.paddle_order_id is not null then
    perform private.release_expired_paddle_orders();
    select * into strict v_order from public.paddle_orders where id=v_mp.paddle_order_id for update;
  else
    select * into v_hold from public.booking_holds where id = v_mp.hold_id;
    perform private.lock_booking(v_hold.id);
  end if;
  select * into v_mp from public.manual_payments where id = p_payment_id for update;
  if not found then raise exception 'Payment not found'; end if;

  if v_mp.status not in ('awaiting_payment', 'submitted', 'partially_paid') then
    raise exception 'This payment can no longer be updated'; end if;
  if v_ref !~ '^[A-Za-z0-9 -]{4,64}$'
     or pg_catalog.length(pg_catalog.regexp_replace(v_ref, '[^A-Za-z0-9]', '', 'g')) < 4 then
    raise exception 'Enter the reference number from your payment receipt'; end if;
  if p_reported_amount is null or p_reported_amount <= 0 or p_reported_amount > 1000000 then
    raise exception 'Enter the amount you sent'; end if;
  if p_proof_path is null or pg_catalog.split_part(p_proof_path, '/', 1) <> v_user::text
     or not private.storage_object_exists('payment-proofs', p_proof_path) then
    raise exception 'Upload a screenshot of your payment first'; end if;

  begin
    insert into public.manual_payment_receipts (manual_payment_id, payer_reference, reported_amount_php, proof_path)
    values (v_mp.id, v_ref, p_reported_amount, p_proof_path);
  exception when unique_violation then
    raise exception 'This reference number has already been submitted';
  end;

  -- Keep the hours for the owner to verify, never past the booking's start.
  -- Only a new review round extends (more proofs while waiting don't), and a
  -- lapsed hold is not revived: confirmation then re-checks the hours.
  if v_mp.status <> 'submitted' then
    select manual_verify_window_minutes into v_verify from public.venue_settings where id = 1;
    if v_mp.paddle_order_id is not null then
      update public.paddle_orders set expires_at=greatest(expires_at,clock_timestamp()+v_verify*interval '1 minute')
        where id=v_order.id and payment_status='pending' and expires_at>clock_timestamp();
    else
      perform private.extend_booking_window(v_hold.id,v_verify);
    end if;
  end if;

  update public.manual_payments set status = 'submitted', payer_reference = v_ref, proof_path = p_proof_path,
      submitted_at = pg_catalog.now(), updated_at = pg_catalog.now()
    where id = v_mp.id returning * into v_mp;
  return private.manual_payment_json(v_mp);
end;
$$;

create or replace function private.admin_reject_manual_payment(p_payment_id uuid, p_reason text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_owner uuid := private.require_owner();
  v_reason text := pg_catalog.btrim(coalesce(p_reason, ''));
  v_mp public.manual_payments%rowtype;
  v_order public.paddle_orders%rowtype;
  v_hold public.booking_holds%rowtype;
begin
  if pg_catalog.length(v_reason) not between 3 and 500 then
    raise exception 'Give the customer a reason (3 to 500 characters)'; end if;
  select * into v_mp from public.manual_payments where id = p_payment_id;
  if not found then raise exception 'Payment not found'; end if;
  if v_mp.paddle_order_id is not null then
    perform private.release_expired_paddle_orders();
    select * into strict v_order from public.paddle_orders where id=v_mp.paddle_order_id for update;
  else
    select * into v_hold from public.booking_holds where id = v_mp.hold_id;
    perform private.lock_booking(v_hold.id);
  end if;
  select * into v_mp from public.manual_payments where id = p_payment_id for update;
  if not found then raise exception 'Payment not found'; end if;
  if v_mp.status not in ('awaiting_payment', 'submitted', 'partially_paid') then
    raise exception 'This payment is already %', pg_catalog.replace(v_mp.status, '_', ' '); end if;

  -- Anything already received (a partial payment) must be returned.
  update public.manual_payments set status = 'rejected', review_note = v_reason,
      excess_php = received_total_php,
      excess_status = case when received_total_php > 0 then 'to_return' else 'none' end,
      reviewed_by = v_owner, reviewed_at = pg_catalog.now(), updated_at = pg_catalog.now()
    where id = v_mp.id returning * into v_mp;
  update public.manual_payment_receipts set rejected = true where manual_payment_id = v_mp.id;

  if v_mp.paddle_order_id is null then
    perform private.release_booking(v_hold.id);
  elsif v_order.payment_status='pending' and v_order.inventory_committed_at is not null then
    update public.paddle_orders set order_status='cancelled', cancelled_reason='owner', payment_status='failed',
      inventory_committed_at=null, updated_at=pg_catalog.now() where id=v_order.id;
    update public.paddle_products set stock_quantity=stock_quantity+v_order.quantity, updated_at=pg_catalog.now()
      where id=v_order.product_id;
  end if;
  return private.manual_payment_json(v_mp);
end;
$$;

create or replace function private.admin_confirm_manual_payment(
  p_payment_id uuid, p_received_amount numeric, p_method text, p_expected_received_total numeric)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_owner uuid := private.require_owner();
  v_mp public.manual_payments%rowtype;
  v_order public.paddle_orders%rowtype;
  v_hold public.booking_holds%rowtype;
  v_res public.court_reservations%rowtype;
  v_total numeric(12, 2);
  v_reason text;
  v_primary uuid;
  v_ref text := private.new_reference('PT-');
  v_name text;
  v_email text;
begin
  if p_received_amount is null or p_received_amount <= 0 or p_received_amount > 1000000 then
    raise exception 'Enter the amount you actually received'; end if;
  if p_method is null or p_method not in ('gcash', 'bank_transfer') then
    raise exception 'Payment method must be GCash or bank transfer'; end if;

  select * into v_mp from public.manual_payments where id = p_payment_id;
  if not found then raise exception 'Payment not found'; end if;
  if v_mp.paddle_order_id is not null then
    perform private.release_expired_paddle_orders();
    select * into strict v_order from public.paddle_orders where id=v_mp.paddle_order_id for update;
  else
    select * into v_hold from public.booking_holds where id = v_mp.hold_id;
    perform private.lock_booking(v_hold.id);
  end if;
  select * into v_mp from public.manual_payments where id = p_payment_id for update;
  if not found then raise exception 'Payment not found'; end if;
  if v_mp.status not in ('awaiting_payment', 'submitted', 'partially_paid') then
    raise exception 'This payment is already %', pg_catalog.replace(v_mp.status, '_', ' '); end if;

  if p_expected_received_total is distinct from v_mp.received_total_php then
    raise exception 'This payment changed since you opened it. Refresh and check again'; end if;
  -- A part payment with no receipt yet could be counted again when its proof arrives.
  -- (Later, partly paid money can land without a new receipt: one proof may cover two transfers.)
  if v_mp.paddle_order_id is not null and v_mp.status='awaiting_payment' then
    raise exception 'Ask the customer to send the reference and screenshot first'; end if;
  if v_mp.status = 'awaiting_payment' and p_received_amount < v_mp.amount_php then
    raise exception 'Ask the customer to send the reference and screenshot first'; end if;
  -- The amount is the money that arrived since the last review; it goes on the
  -- newest receipt not yet reviewed (0 on older ones of the same round).
  update public.manual_payment_receipts r set received_amount_php =
      case when r.id = (select id from public.manual_payment_receipts where manual_payment_id = v_mp.id
                          and received_amount_php is null order by created_at desc limit 1)
           then p_received_amount else 0 end
    where r.manual_payment_id = v_mp.id and r.received_amount_php is null;
  v_total := v_mp.received_total_php + p_received_amount;

  -- Expired stock may have been sold. Never revive that order or book a sale.
  if v_mp.paddle_order_id is not null and (v_order.payment_status<>'pending'
      or v_order.inventory_committed_at is null or v_order.expires_at<=clock_timestamp()) then
    update public.manual_payments set status='needs_reconciliation', reconciliation_reason='paddle_order_expired',
      received_total_php=v_total, excess_php=v_total, excess_status='to_return', payment_method=p_method,
      reviewed_by=v_owner, reviewed_at=pg_catalog.now(), updated_at=pg_catalog.now()
      where id=v_mp.id returning * into v_mp;
    return private.manual_payment_json(v_mp);
  end if;

  if v_total < v_mp.amount_php then
    update public.manual_payments set status = 'partially_paid', received_total_php = v_total,
        payment_method = p_method, reviewed_by = v_owner, reviewed_at = pg_catalog.now(), updated_at = pg_catalog.now()
      where id = v_mp.id returning * into v_mp;
    return private.manual_payment_json(v_mp);
  end if;

  if v_mp.paddle_order_id is not null then
    if v_order.total_price_php <> v_mp.amount_php then raise exception 'Order total changed'; end if;
    insert into public.financial_transactions(reference_code, transaction_type,paddle_order_id,
      amount_php,payment_method,payment_status,note,recorded_by)
    values(private.new_reference('TXN-'),'paddle_sale',v_order.id,v_mp.amount_php,p_method,'paid',
      'QR '||v_mp.payment_code||' ref '||coalesce(v_mp.payer_reference,'-'),v_owner);
    update public.paddle_orders set payment_status='paid', order_status='confirmed',
      expires_at=null, updated_at=pg_catalog.now() where id=v_order.id;
    update public.manual_payments set status='confirmed',received_total_php=v_total,
      excess_php=v_total-v_mp.amount_php,
      excess_status=case when v_total>v_mp.amount_php then 'to_return' else 'none' end,
      payment_method=p_method, reviewed_by=v_owner, reviewed_at=pg_catalog.now(), updated_at=pg_catalog.now()
      where id=v_mp.id returning * into v_mp;
    return private.manual_payment_json(v_mp);
  end if;

  -- First validate the complete set. A late payment with one unavailable
  -- court goes to review in full, without confirming a partial reservation.
  for v_hold in select * from public.booking_holds
      where id=v_mp.hold_id or parent_hold_id=v_mp.hold_id for update
  loop
    if v_hold.status <> 'active' and v_hold.starts_at <= clock_timestamp() then
      v_reason := 'booking_time_passed';
    else
      v_reason := private.payment_slot_problem(v_hold);
    end if;
    exit when v_reason is not null;
  end loop;
  if v_reason is not null then
    perform private.release_booking(v_mp.hold_id);
    update public.manual_payments set status = 'needs_reconciliation', reconciliation_reason = v_reason,
        received_total_php = v_total, excess_php = v_total, excess_status = 'to_return',
        payment_method = p_method, reviewed_by = v_owner, reviewed_at = pg_catalog.now(), updated_at = pg_catalog.now()
      where id = v_mp.id returning * into v_mp;
    return private.manual_payment_json(v_mp);
  end if;

  select coalesce(nullif(u.raw_user_meta_data->>'full_name', ''),
                  nullif(u.raw_user_meta_data->>'name', ''), u.email, 'Online customer'), u.email
    into v_name, v_email
  from auth.users u where u.id = v_hold.customer_user_id;

  -- One payment, one shared reference and one priced ledger allocation
  -- per court. Never also insert a combined ledger row.
  for v_hold in select * from public.booking_holds
      where id=v_mp.hold_id or parent_hold_id=v_mp.hold_id order by parent_hold_id nulls first
  loop
    insert into public.court_reservations (
      reference_code, booking_reference, court_id, customer_user_id, customer_name, customer_email,
      starts_at, ends_at, origin, status, payment_status, hourly_rate_php, total_price_php
    ) values (
      case when v_hold.parent_hold_id is null then v_ref else private.new_reference('PT-') end,
      case when v_hold.parent_hold_id is not null or v_hold.court_items is not null then v_ref end,
      v_hold.court_id, v_hold.customer_user_id,
      coalesce(v_name, 'Online customer'), v_email, v_hold.starts_at, v_hold.ends_at,
      'online', 'confirmed', 'paid', v_hold.hourly_rate_php, v_hold.total_price_php
    ) returning * into v_res;

    if v_hold.parent_hold_id is null then v_primary := v_res.id; end if;
    if v_hold.status = 'active' then
      update public.court_slot_claims
        set claim_source = 'reservation', hold_id = null, reservation_id = v_res.id
        where hold_id = v_hold.id;
    else
      perform private.insert_reservation_claims(
        v_hold.court_id, v_hold.starts_at, v_hold.ends_at, 'reservation', v_res.id);
    end if;
    update public.booking_holds set status = 'converted' where id = v_hold.id;

    -- The ledger records the price only; any excess is owed back to the customer.
    insert into public.financial_transactions (reference_code, transaction_type,
      reservation_id, amount_php, payment_method, payment_status, note, recorded_by)
    values (private.new_reference('TXN-'), 'court_booking', v_res.id, v_hold.total_price_php, p_method, 'paid',
      'QR ' || v_mp.payment_code || ' ref ' || coalesce(v_mp.payer_reference, '-'), v_owner);
  end loop;
  update public.manual_payments set status = 'confirmed', reservation_id = v_primary,
      received_total_php = v_total, excess_php = v_total - v_mp.amount_php,
      excess_status = case when v_total > v_mp.amount_php then 'to_return' else 'none' end,
      payment_method = p_method, reviewed_by = v_owner, reviewed_at = pg_catalog.now(), updated_at = pg_catalog.now()
    where id = v_mp.id returning * into v_mp;
  return private.manual_payment_json(v_mp);
end;
$$;
