-- One QR checkout per group. Keep each hold and reservation on its own court
-- so the original (hold_id, court_id) foreign key and slot uniqueness still apply.
alter table public.booking_holds
  add column parent_hold_id uuid references public.booking_holds(id),
  add column court_items jsonb,
  add constraint hold_is_not_self_parent check (id <> parent_hold_id);
create unique index hold_child_court on public.booking_holds(parent_hold_id,court_id)
  where parent_hold_id is not null;

-- Each reservation still has a unique internal reference for transfers and extensions.
alter table public.court_reservations add column booking_reference text;

create function private.admin_set_paddle_visibility(p_id uuid, p_visible boolean)
returns void language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform private.require_owner();
  update public.paddle_products set visible = p_visible, updated_at = pg_catalog.now()
    where id = p_id and archived_at is null and (not p_visible or price_php is not null);
  if not found then raise exception 'Check the price and refresh the inventory.'; end if;
end;
$$;
create function public.admin_set_paddle_visibility(p_id uuid, p_visible boolean)
returns void language sql volatile security invoker set search_path = ''
as $$ select private.admin_set_paddle_visibility(p_id, p_visible); $$;
revoke all on function private.admin_set_paddle_visibility(uuid,boolean), public.admin_set_paddle_visibility(uuid,boolean) from public, anon, authenticated;
grant execute on function private.admin_set_paddle_visibility(uuid,boolean), public.admin_set_paddle_visibility(uuid,boolean) to authenticated;

create function private.hold_total(p_root uuid)
returns numeric language sql stable security invoker set search_path = ''
as $$
  select sum(total_price_php) from public.booking_holds where id = p_root or parent_hold_id = p_root;
$$;
revoke all on function private.hold_total(uuid) from public, anon, authenticated;

create or replace function private.phase3_hold_json(p_hold public.booking_holds)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'id', p_hold.id,
    'court_id', p_hold.court_id,
    'court_name', (select c.name from public.courts as c where c.id = p_hold.court_id),
    'starts_at', p_hold.starts_at,
    'ends_at', p_hold.ends_at,
    'hourly_rate_php', p_hold.hourly_rate_php,
    'total_price_php', case when p_hold.court_items is null then p_hold.total_price_php
                            else private.hold_total(p_hold.id) end,
    'court_items', p_hold.court_items,
    'created_at', p_hold.created_at,
    'expires_at', p_hold.expires_at,
    'status', p_hold.status
  );
$$;

create function private.insert_hold_line(
  p_parent uuid,
  p_court_id text, p_date date,
  p_start_time time without time zone,
  p_end_time time without time zone
)
returns public.booking_holds
language plpgsql volatile security invoker
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_settings public.venue_settings%rowtype;
  v_court public.courts%rowtype;
  v_start timestamptz;
  v_end timestamptz;
  v_slot timestamptz;
  v_hours integer;
  v_total numeric(12, 2);
  v_hold public.booking_holds%rowtype;
begin
  if v_user is null then raise exception 'Sign in is required to hold a court'; end if;
  if p_court_id is null or p_date is null or p_start_time is null or p_end_time is null then
    raise exception 'Court, date, start and end time are required';
  end if;

  select * into v_court from public.courts
   where id = p_court_id and enabled = true;
  if not found then raise exception 'Selected court is unavailable'; end if;

  select * into v_settings from public.venue_settings where id = 1;
  if not found or not private.phase3_settings_ready(
     v_settings.opening_time, v_settings.closing_time,
     v_settings.hourly_rate_php, v_settings.hold_duration_minutes) then
    raise exception 'Online booking is not configured yet.';
  end if;

  if extract(minute from p_start_time) <> 0 or extract(second from p_start_time) <> 0
    or extract(minute from p_end_time) <> 0 or extract(second from p_end_time) <> 0
    or p_end_time <= p_start_time
    or p_start_time < v_settings.opening_time
    or p_end_time > v_settings.closing_time
  then raise exception 'Select consecutive whole hours inside operating hours'; end if;

  v_start := (p_date + p_start_time) at time zone 'Asia/Manila';
  v_end := (p_date + p_end_time) at time zone 'Asia/Manila';
  v_hours := (extract(epoch from (v_end - v_start)) / 3600)::integer;

  if v_hours < 1 or v_end <> v_start + v_hours * interval '1 hour' then
    raise exception 'Booking hours must be consecutive'; end if;
  if v_start <= clock_timestamp() then raise exception 'Cannot hold a past slot'; end if;
  if v_settings.min_booking_lead_minutes is not null
    and v_start < clock_timestamp() + v_settings.min_booking_lead_minutes * interval '1 minute'
  then raise exception 'Booking lead time has not been met'; end if;
  if v_settings.max_booking_days_ahead is not null
    and p_date > (clock_timestamp() at time zone 'Asia/Manila')::date
                 + v_settings.max_booking_days_ahead
  then raise exception 'Date is outside the advance booking window'; end if;

  perform private.assert_slots_free(p_court_id, v_start, v_end);

  v_total := private.price_for_range(v_start, v_end);
  insert into public.booking_holds (
    parent_hold_id, customer_user_id, court_id, starts_at, ends_at,
    hourly_rate_php, total_price_php, expires_at
  )
  values (
    -- hourly_rate_php is the average; total_price_php is the price charged.
    p_parent, v_user, p_court_id, v_start, v_end, pg_catalog.round(v_total / v_hours, 2), v_total,
    clock_timestamp() + v_settings.hold_duration_minutes * interval '1 minute'
  ) returning * into v_hold;

  for v_slot in select pg_catalog.generate_series(
    v_start, v_end - interval '1 hour', interval '1 hour')
  loop
    insert into public.court_slot_claims(court_id, slot_start_at, claim_source, hold_id)
    values (p_court_id, v_slot, 'hold', v_hold.id);
  end loop;

  return v_hold;
end;
$$;

revoke all on function private.insert_hold_line(uuid,text,date,time,time) from public, anon, authenticated;

create function private.create_booking_group(p_date date, p_items jsonb)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_item record;
  v_count integer;
  v_root public.booking_holds%rowtype;
  v_line public.booking_holds%rowtype;
  v_items jsonb := '[]';
  v_deadline timestamptz;
begin
  if v_user is null then raise exception 'Sign in is required to hold a court'; end if;
  if pg_catalog.jsonb_typeof(p_items) is distinct from 'array'
     or pg_catalog.jsonb_array_length(p_items) not between 1 and 4 then
    raise exception 'Choose one to four courts'; end if;
  v_count := pg_catalog.jsonb_array_length(p_items);
  if (select count(distinct c.id) from pg_catalog.jsonb_array_elements(p_items) j
      join public.courts c on c.id = j->>'court_id') <> v_count then
    raise exception 'Selected court is unavailable or repeated'; end if;
  if v_count > 1 and not exists (select 1 from public.venue_settings where id=1 and payment_mode='manual_qr') then
    raise exception 'Multiple courts require QR payment'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('paddle-top-user:' || v_user::text, 0));
  if exists (select 1 from public.booking_holds where customer_user_id=v_user
             and status='active' and expires_at > clock_timestamp()) then
    raise exception 'You already have an active hold. Complete or release it first.'; end if;

  -- Every writer uses court display order. Any failure rolls back the entire set.
  for v_item in
    select c.id,c.name,j->>'start_time' as start_time,j->>'end_time' as end_time
      from pg_catalog.jsonb_array_elements(p_items) j join public.courts c on c.id=j->>'court_id'
      order by c.display_order
  loop
    perform private.lock_court(v_item.id);
    v_line := private.insert_hold_line(v_root.id, v_item.id, p_date, v_item.start_time::time, v_item.end_time::time);
    if v_root.id is null then v_root := v_line; end if;
    v_deadline := least(v_deadline, v_line.starts_at, v_line.expires_at);
    v_items := v_items || pg_catalog.jsonb_build_object(
      'court_id',v_item.id,'court_name',v_item.name,'starts_at',v_line.starts_at,
      'ends_at',v_line.ends_at,'total_price_php',v_line.total_price_php);
  end loop;
  if v_count > 1 then
    if v_deadline <= clock_timestamp() then raise exception 'An hour has already started. Choose again.'; end if;
    update public.booking_holds set expires_at=v_deadline where parent_hold_id=v_root.id;
    update public.booking_holds set expires_at=v_deadline,court_items=v_items
      where id=v_root.id returning * into v_root;
  end if;
  return private.phase3_hold_json(v_root);
end;
$$;
create function public.create_booking_group(p_date date, p_items jsonb)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.create_booking_group(p_date,p_items); $$;
revoke all on function public.create_booking_group(date,jsonb), private.create_booking_group(date,jsonb) from public, anon, authenticated;
grant execute on function public.create_booking_group(date,jsonb), private.create_booking_group(date,jsonb) to authenticated;

create or replace function private.phase3_create_booking_hold(
  p_court_id text, p_date date, p_start_time time, p_end_time time)
returns jsonb language sql volatile security definer set search_path = ''
as $$
  select private.create_booking_group(p_date,pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'court_id',p_court_id,'start_time',p_start_time,'end_time',p_end_time)));
$$;

-- Lock all member courts before any group state transition, including late payments.
create function private.lock_booking(p_root uuid)
returns void language plpgsql volatile security invoker set search_path = ''
as $$
declare v_id text;
begin
  for v_id in select h.court_id from public.booking_holds h join public.courts c on c.id=h.court_id
    where h.id=p_root or h.parent_hold_id=p_root order by c.display_order
  loop
    perform private.lock_court(v_id);
    perform private.phase3_cleanup_expired_holds(v_id);
  end loop;
end;
$$;
revoke all on function private.lock_booking(uuid) from public, anon, authenticated;

create function private.release_booking(p_root uuid)
returns void language plpgsql volatile security invoker set search_path = ''
as $$
begin
  delete from public.court_slot_claims s using public.booking_holds h
    where s.hold_id=h.id and (h.id=p_root or h.parent_hold_id=p_root) and s.claim_source='hold';
  update public.booking_holds set status='released'
    where (id=p_root or parent_hold_id=p_root) and status='active';
end;
$$;
revoke all on function private.release_booking(uuid) from public, anon, authenticated;

create function private.extend_booking_window(p_root uuid,p_minutes integer)
returns void language plpgsql volatile security invoker set search_path = ''
as $$
declare v_deadline timestamptz;
begin
  select greatest(min(expires_at),least(min(starts_at),clock_timestamp()+p_minutes*interval '1 minute'))
    into v_deadline from public.booking_holds where id=p_root or parent_hold_id=p_root;
  -- A late proof must never resurrect an expired hold.
  if exists (select 1 from public.booking_holds where (id=p_root or parent_hold_id=p_root)
             and (status<>'active' or expires_at<=clock_timestamp())) then return; end if;
  update public.booking_holds set expires_at=v_deadline where id=p_root or parent_hold_id=p_root;
end;
$$;
revoke all on function private.extend_booking_window(uuid,integer) from public, anon, authenticated;

create or replace function private.phase3_get_active_booking_hold(p_hold_id uuid default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_court record;
  v_hold public.booking_holds%rowtype;
begin
  if v_user is null then raise exception 'Sign in is required'; end if;

  -- In consistent court order, clean all stale held claims; this also ensures
  -- the latest active hold lookup does not return an already expired record.
  for v_court in select id from public.courts order by display_order loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('paddle-top-court:' || v_court.id, 0));
    perform private.phase3_cleanup_expired_holds(v_court.id);
  end loop;

  select * into v_hold from public.booking_holds
  where parent_hold_id is null and customer_user_id = v_user and status = 'active'
    and expires_at > clock_timestamp()
    and (p_hold_id is null or id = p_hold_id)
  order by created_at desc limit 1;

  if not found then return null; end if;
  return private.phase3_hold_json(v_hold);
end;
$$;

create or replace function private.phase3_release_booking_hold(p_hold_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_court_id text;
  v_hold public.booking_holds%rowtype;
begin
  if v_user is null then raise exception 'Sign in is required'; end if;
  if p_hold_id is null then raise exception 'Hold ID is required'; end if;

  select court_id into v_court_id from public.booking_holds
  where id = p_hold_id and parent_hold_id is null and customer_user_id = v_user;
  if not found then return pg_catalog.jsonb_build_object('status','not_found'); end if;

  perform private.lock_booking(p_hold_id);
  if exists (select 1 from public.manual_payments where hold_id=p_hold_id
      and status in ('submitted','partially_paid')) then
    raise exception 'Payment is already being reviewed'; end if;

  select * into v_hold from public.booking_holds
    where id = p_hold_id and parent_hold_id is null and customer_user_id = v_user for update;
  if not found then return pg_catalog.jsonb_build_object('status','not_found'); end if;

  if v_hold.status = 'active' and v_hold.expires_at > clock_timestamp() then
    perform private.release_booking(v_hold.id);
    return pg_catalog.jsonb_build_object('status','released');
  end if;
  if v_hold.status in ('released','expired') then
    return pg_catalog.jsonb_build_object('status',v_hold.status);
  end if;
  raise exception 'This hold can no longer be released';
end;
$$;

create or replace function public.payment_begin_checkout(p_user_id uuid, p_hold_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_hold public.booking_holds%rowtype;
  v_checkout public.payment_checkouts%rowtype;
  v_minutes integer;
  v_hold_live boolean;
begin
  select * into v_hold from public.booking_holds
    where id = p_hold_id and parent_hold_id is null and court_items is null and customer_user_id = p_user_id;
  if not found then raise exception 'Hold not found'; end if;
  perform private.lock_court(v_hold.court_id);
  select * into v_hold from public.booking_holds where id = p_hold_id for update;
  if exists (select 1 from public.manual_payments where hold_id=p_hold_id) then
    raise exception 'This booking already has a QR payment'; end if;
  v_hold_live := v_hold.status = 'active' and v_hold.expires_at > clock_timestamp();

  select * into v_checkout from public.payment_checkouts where hold_id = p_hold_id for update;
  if found then
    -- Never attached to PayMongo and the hold is gone: refuse instead of
    -- letting the caller open a payable session for it.
    if v_checkout.status = 'open' and v_checkout.provider_checkout_id is null and not v_hold_live then
      raise exception 'This hold has expired. Please select your hours again.';
    end if;
    return private.checkout_json(v_checkout);
  end if;

  if not v_hold_live then
    raise exception 'This hold has expired. Please select your hours again.'; end if;
  if v_hold.total_price_php <= 0 then
    raise exception 'Online payment requires a positive booking amount'; end if;

  select hold_duration_minutes into v_minutes from public.venue_settings where id = 1;
  update public.booking_holds
    set expires_at = greatest(expires_at,
          clock_timestamp() + coalesce(v_minutes, 10) * interval '1 minute')
    where id = v_hold.id;

  insert into public.payment_checkouts (hold_id, customer_user_id, amount_php)
  values (v_hold.id, p_user_id, v_hold.total_price_php)
  returning * into v_checkout;
  return private.checkout_json(v_checkout);
end;
$$;

create or replace function private.begin_manual_payment(p_hold_id uuid, p_qr_account_id uuid, p_policy_accepted boolean)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_settings public.venue_settings%rowtype;
  v_hold public.booking_holds%rowtype;
  v_mp public.manual_payments%rowtype;
begin
  if v_user is null then raise exception 'Sign in is required'; end if;
  select * into v_settings from public.venue_settings where id = 1;
  if v_settings.payment_mode <> 'manual_qr' then raise exception 'QR payment is not available right now'; end if;
  if not exists (select 1 from public.payment_qr_accounts where id = p_qr_account_id and enabled) then
    raise exception 'Choose an available payment account'; end if;

  select * into v_hold from public.booking_holds where id = p_hold_id and parent_hold_id is null and customer_user_id = v_user;
  if not found then raise exception 'Hold not found'; end if;
  perform private.lock_booking(v_hold.id);
  select * into v_hold from public.booking_holds where id = p_hold_id for update;

  select * into v_mp from public.manual_payments where hold_id = p_hold_id for update;
  if found then
    -- Switching accounts is allowed until something was submitted.
    if v_mp.status = 'awaiting_payment' and p_qr_account_id <> v_mp.qr_account_id then
      update public.manual_payments set qr_account_id = p_qr_account_id, updated_at = pg_catalog.now()
        where id = v_mp.id returning * into v_mp;
    end if;
    return private.manual_payment_json(v_mp);
  end if;

  if not coalesce(p_policy_accepted, false) then
    raise exception 'Please read and accept the booking policy first'; end if;
  if v_hold.status <> 'active' or v_hold.expires_at <= clock_timestamp() then
    raise exception 'This hold has expired. Please select your hours again.'; end if;
  if exists (select 1 from public.payment_checkouts c where c.hold_id = p_hold_id) then
    raise exception 'This hold already has an online checkout'; end if;
  if private.hold_total(v_hold.id) <= 0 then
    raise exception 'This booking has no price to pay; please contact the venue'; end if;

  insert into public.manual_payments (hold_id, customer_user_id, customer_name, customer_email, amount_php,
    payment_code, qr_account_id, policy_accepted_at, policy_text_snapshot)
  values (v_hold.id, v_user,
    (select coalesce(nullif(u.raw_user_meta_data->>'full_name', ''), nullif(u.raw_user_meta_data->>'name', ''),
       u.email, 'Online customer') from auth.users u where u.id = v_user),
    (select u.email from auth.users u where u.id = v_user),
    private.hold_total(v_hold.id), private.new_payment_code(), p_qr_account_id,
    pg_catalog.now(), coalesce(v_settings.policy_text, ''))
  returning * into v_mp;

  -- One fresh window to pay in, never past the booking's start.
  perform private.extend_booking_window(v_hold.id,v_settings.manual_payment_window_minutes);
  return private.manual_payment_json(v_mp);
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
  v_hold public.booking_holds%rowtype;
  v_verify integer;
begin
  if v_user is null then raise exception 'Sign in is required'; end if;
  select * into v_mp from public.manual_payments where id = p_payment_id and customer_user_id = v_user;
  if not found then raise exception 'Payment not found'; end if;
  select * into v_hold from public.booking_holds where id = v_mp.hold_id;
  perform private.lock_booking(v_hold.id);
  select * into v_mp from public.manual_payments where id = p_payment_id for update;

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
    perform private.extend_booking_window(v_hold.id,v_verify);
  end if;

  update public.manual_payments set status = 'submitted', payer_reference = v_ref, proof_path = p_proof_path,
      submitted_at = pg_catalog.now(), updated_at = pg_catalog.now()
    where id = v_mp.id returning * into v_mp;
  return private.manual_payment_json(v_mp);
end;
$$;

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
    where id = p_payment_id and customer_user_id = auth.uid() and status = 'awaiting_payment'
      and not exists (select 1 from public.manual_payment_receipts r where r.manual_payment_id = p_payment_id);
  if not found then raise exception 'This payment was already submitted and can no longer be cancelled'; end if;
  perform private.release_booking(v_hold.id);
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
  v_hold public.booking_holds%rowtype;
begin
  if pg_catalog.length(v_reason) not between 3 and 500 then
    raise exception 'Give the customer a reason (3 to 500 characters)'; end if;
  select * into v_mp from public.manual_payments where id = p_payment_id;
  if not found then raise exception 'Payment not found'; end if;
  select * into v_hold from public.booking_holds where id = v_mp.hold_id;
  perform private.lock_booking(v_hold.id);
  select * into v_mp from public.manual_payments where id = p_payment_id for update;
  if v_mp.status not in ('awaiting_payment', 'submitted', 'partially_paid') then
    raise exception 'This payment is already %', pg_catalog.replace(v_mp.status, '_', ' '); end if;

  -- Anything already received (a partial payment) must be returned.
  update public.manual_payments set status = 'rejected', review_note = v_reason,
      excess_php = received_total_php,
      excess_status = case when received_total_php > 0 then 'to_return' else 'none' end,
      reviewed_by = v_owner, reviewed_at = pg_catalog.now(), updated_at = pg_catalog.now()
    where id = v_mp.id returning * into v_mp;
  update public.manual_payment_receipts set rejected = true where manual_payment_id = v_mp.id;

  perform private.release_booking(v_hold.id);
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
  select * into v_hold from public.booking_holds where id = v_mp.hold_id;
  perform private.lock_booking(v_hold.id);
  select * into v_mp from public.manual_payments where id = p_payment_id for update;
  if v_mp.status not in ('awaiting_payment', 'submitted', 'partially_paid') then
    raise exception 'This payment is already %', pg_catalog.replace(v_mp.status, '_', ' '); end if;

  if p_expected_received_total is distinct from v_mp.received_total_php then
    raise exception 'This payment changed since you opened it. Refresh and check again'; end if;
  -- A part payment with no receipt yet could be counted again when its proof arrives.
  -- (Later, partly paid money can land without a new receipt: one proof may cover two transfers.)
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

  if v_total < v_mp.amount_php then
    update public.manual_payments set status = 'partially_paid', received_total_php = v_total,
        payment_method = p_method, reviewed_by = v_owner, reviewed_at = pg_catalog.now(), updated_at = pg_catalog.now()
      where id = v_mp.id returning * into v_mp;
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
