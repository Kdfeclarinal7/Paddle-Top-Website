-- PADDLE TOP Phase 4: owner operations (settings, courts, reservations,
-- walk-ins, extensions, closures) and owner read access.
-- Phase 1-3 migrations remain immutable. No business values are seeded.
--
-- Conventions (same as Phase 3):
-- * private.* SECURITY DEFINER functions hold the logic, fixed search_path.
-- * public.* SECURITY INVOKER wrappers are the only exposed RPC entry points.
-- * Every occupancy change takes the per-court advisory lock
--   'paddle-top-court:<id>' first; multi-court work locks in display_order.
-- * court_slot_claims (court_id, slot_start_at) PK is the final double-booking barrier.

-- ---------------------------------------------------------------- helpers

create function private.require_owner()
returns uuid
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not private.is_current_user_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;
  return auth.uid();
end;
$$;
revoke all on function private.require_owner() from public, anon, authenticated;

create function private.lock_court(p_court_id text)
returns void
language sql volatile security invoker
set search_path = ''
as $$
  select pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('paddle-top-court:' || p_court_id, 0));
$$;
revoke all on function private.lock_court(text) from public, anon, authenticated;

create function private.new_reference(p_prefix text)
returns text
language sql volatile security invoker
set search_path = ''
as $$
  select p_prefix || pg_catalog.upper(pg_catalog.substr(
    pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 8));
$$;
revoke all on function private.new_reference(text) from public, anon, authenticated;

-- Caller MUST hold the court lock. Raises unless every hour in [start, end)
-- is free of closures and claims (stale hold claims are cleaned first).
create function private.assert_slots_free(
  p_court_id text, p_start timestamptz, p_end timestamptz)
returns void
language plpgsql volatile security invoker
set search_path = ''
as $$
begin
  perform private.phase3_cleanup_expired_holds(p_court_id);
  if exists (
    select 1 from public.court_closures cl
    where cl.active and (cl.scope = 'all_courts' or cl.court_id = p_court_id)
      and cl.starts_at < p_end and cl.ends_at > p_start
  ) then raise exception 'Selected court time is closed'; end if;
  if exists (
    select 1 from public.court_slot_claims c
    where c.court_id = p_court_id
      and c.slot_start_at >= p_start and c.slot_start_at < p_end
  ) then raise exception 'Selected court time is no longer available'; end if;
end;
$$;
revoke all on function private.assert_slots_free(text, timestamptz, timestamptz)
  from public, anon, authenticated;

create function private.insert_reservation_claims(
  p_court_id text, p_start timestamptz, p_end timestamptz,
  p_source text, p_reservation_id uuid)
returns void
language sql volatile security invoker
set search_path = ''
as $$
  insert into public.court_slot_claims(court_id, slot_start_at, claim_source, reservation_id)
  select p_court_id, s, p_source, p_reservation_id
  from pg_catalog.generate_series(p_start, p_end - interval '1 hour', interval '1 hour') as s;
$$;
revoke all on function private.insert_reservation_claims(text, timestamptz, timestamptz, text, uuid)
  from public, anon, authenticated;

-- Reservation payment_status mirrors its ledger rows: pending if any is pending,
-- otherwise paid if any is paid. Reservations with no ledger rows are unchanged.
create function private.sync_reservation_payment(p_reservation_id uuid)
returns void
language sql volatile security invoker
set search_path = ''
as $$
  update public.court_reservations as r
  set payment_status = case
        when exists (select 1 from public.financial_transactions t
                     where t.reservation_id = r.id and t.payment_status = 'pending') then 'pending'
        when exists (select 1 from public.financial_transactions t
                     where t.reservation_id = r.id and t.payment_status = 'paid') then 'paid'
        else r.payment_status end,
      updated_at = pg_catalog.now()
  where r.id = p_reservation_id;
$$;
revoke all on function private.sync_reservation_payment(uuid) from public, anon, authenticated;

create function private.valid_manual_method(p_method text)
returns boolean
language sql immutable security invoker
set search_path = ''
as $$
  select p_method in ('cash', 'gcash', 'card', 'bank_transfer', 'other');
$$;
revoke all on function private.valid_manual_method(text) from public, anon, authenticated;

-- ---------------------------------------------------------------- owner reads

grant select on public.court_closures, public.financial_transactions to authenticated;

create policy courts_owner_read on public.courts
  for select to authenticated using ((select private.is_current_user_owner()));
create policy reservations_owner_read on public.court_reservations
  for select to authenticated using ((select private.is_current_user_owner()));
create policy closures_owner_read on public.court_closures
  for select to authenticated using ((select private.is_current_user_owner()));
create policy transactions_owner_read on public.financial_transactions
  for select to authenticated using ((select private.is_current_user_owner()));
create policy paddle_products_owner_read on public.paddle_products
  for select to authenticated using ((select private.is_current_user_owner()));
create policy paddle_orders_owner_read on public.paddle_orders
  for select to authenticated using ((select private.is_current_user_owner()));
create policy booking_holds_owner_read on public.booking_holds
  for select to authenticated using ((select private.is_current_user_owner()));

-- One ledger row per original booking/sale source; extensions may repeat.
create unique index financial_transactions_one_booking_per_reservation
  on public.financial_transactions(reservation_id)
  where transaction_type in ('court_booking', 'walk_in');
create index financial_transactions_reservation_idx
  on public.financial_transactions(reservation_id) where reservation_id is not null;
create index reservations_starts_idx on public.court_reservations(starts_at);

-- ---------------------------------------------------------------- holds: abuse limit

-- Same Phase 3 logic plus: one active hold per customer (per-user lock
-- serializes a customer's concurrent attempts on different courts).
create or replace function private.phase3_create_booking_hold(
  p_court_id text, p_date date,
  p_start_time time without time zone,
  p_end_time time without time zone
)
returns jsonb
language plpgsql volatile security definer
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
  v_hold public.booking_holds%rowtype;
begin
  if v_user is null then raise exception 'Sign in is required to hold a court'; end if;
  if p_court_id is null or p_date is null or p_start_time is null or p_end_time is null then
    raise exception 'Court, date, start and end time are required';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('paddle-top-user:' || v_user::text, 0));
  if exists (
    select 1 from public.booking_holds
    where customer_user_id = v_user and status = 'active'
      and expires_at > clock_timestamp()
  ) then
    raise exception 'You already have an active hold. Complete or release it first.';
  end if;

  perform private.lock_court(p_court_id);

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

  insert into public.booking_holds (
    customer_user_id, court_id, starts_at, ends_at,
    hourly_rate_php, total_price_php, expires_at
  )
  values (
    v_user, p_court_id, v_start, v_end, v_settings.hourly_rate_php,
    v_settings.hourly_rate_php * v_hours,
    clock_timestamp() + v_settings.hold_duration_minutes * interval '1 minute'
  ) returning * into v_hold;

  for v_slot in select pg_catalog.generate_series(
    v_start, v_end - interval '1 hour', interval '1 hour')
  loop
    insert into public.court_slot_claims(court_id, slot_start_at, claim_source, hold_id)
    values (p_court_id, v_slot, 'hold', v_hold.id);
  end loop;

  return private.phase3_hold_json(v_hold);
end;
$$;

-- ---------------------------------------------------------------- venue settings

create function private.admin_update_venue_settings(
  p_venue_name text,
  p_hourly_rate_php numeric,
  p_opening_time time without time zone,
  p_closing_time time without time zone,
  p_max_booking_days_ahead integer,
  p_min_booking_lead_minutes integer,
  p_hold_duration_minutes integer,
  p_venue_address text,
  p_venue_phone text,
  p_venue_email text,
  p_policy_text text,
  p_auto_mark_completed boolean
)
returns public.venue_settings
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row public.venue_settings%rowtype;
begin
  perform private.require_owner();

  if (p_opening_time is null) <> (p_closing_time is null) then
    raise exception 'Set both opening and closing time, or neither'; end if;
  if p_opening_time is not null and (
       p_closing_time <= p_opening_time
       or extract(minute from p_opening_time) <> 0 or extract(second from p_opening_time) <> 0
       or extract(minute from p_closing_time) <> 0 or extract(second from p_closing_time) <> 0)
  then raise exception 'Operating hours must be whole hours, closing after opening on the same day'; end if;
  if p_hourly_rate_php is not null and (p_hourly_rate_php < 0 or p_hourly_rate_php > 1000000) then
    raise exception 'Hourly rate must be between 0 and 1,000,000'; end if;
  if p_max_booking_days_ahead is not null and p_max_booking_days_ahead not between 1 and 365 then
    raise exception 'Booking window must be 1 to 365 days'; end if;
  if p_min_booking_lead_minutes is not null and p_min_booking_lead_minutes not between 0 and 10080 then
    raise exception 'Lead time must be 0 to 10080 minutes'; end if;
  if p_hold_duration_minutes is not null and p_hold_duration_minutes not between 1 and 120 then
    raise exception 'Hold duration must be 1 to 120 minutes'; end if;
  if pg_catalog.length(coalesce(p_venue_name, '')) > 120
     or pg_catalog.length(coalesce(p_venue_address, '')) > 300
     or pg_catalog.length(coalesce(p_venue_phone, '')) > 40
     or pg_catalog.length(coalesce(p_venue_email, '')) > 254
     or pg_catalog.length(coalesce(p_policy_text, '')) > 5000
  then raise exception 'One or more text fields are too long'; end if;
  if nullif(pg_catalog.btrim(p_venue_email), '') is not null
     and p_venue_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
  then raise exception 'Venue email is not valid'; end if;

  update public.venue_settings set
    venue_name = nullif(pg_catalog.btrim(p_venue_name), ''),
    hourly_rate_php = p_hourly_rate_php,
    opening_time = p_opening_time,
    closing_time = p_closing_time,
    max_booking_days_ahead = p_max_booking_days_ahead,
    min_booking_lead_minutes = p_min_booking_lead_minutes,
    hold_duration_minutes = p_hold_duration_minutes,
    venue_address = nullif(pg_catalog.btrim(p_venue_address), ''),
    venue_phone = nullif(pg_catalog.btrim(p_venue_phone), ''),
    venue_email = nullif(pg_catalog.btrim(p_venue_email), ''),
    policy_text = nullif(pg_catalog.btrim(p_policy_text), ''),
    auto_mark_completed = coalesce(p_auto_mark_completed, false),
    updated_at = pg_catalog.now()
  where id = 1
  returning * into v_row;
  return v_row;
end;
$$;

create function private.admin_set_court_enabled(p_court_id text, p_enabled boolean)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  perform private.require_owner();
  if p_enabled is null then raise exception 'Enabled flag is required'; end if;
  perform private.lock_court(p_court_id);
  update public.courts set enabled = p_enabled where id = p_court_id;
  if not found then raise exception 'Unknown court'; end if;
end;
$$;

-- ---------------------------------------------------------------- walk-ins

create function private.admin_create_walk_in(
  p_court_id text,
  p_date date,
  p_start_time time without time zone,
  p_end_time time without time zone,
  p_customer_name text,
  p_customer_phone text,
  p_payment_method text,
  p_notes text
)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_owner uuid := private.require_owner();
  v_settings public.venue_settings%rowtype;
  v_start timestamptz;
  v_end timestamptz;
  v_hours integer;
  v_name text := pg_catalog.btrim(coalesce(p_customer_name, ''));
  v_res public.court_reservations%rowtype;
begin
  if v_name = '' or pg_catalog.length(v_name) > 120 then
    raise exception 'Customer name is required (max 120 characters)'; end if;
  if pg_catalog.length(coalesce(p_customer_phone, '')) > 40
     or pg_catalog.length(coalesce(p_notes, '')) > 500 then
    raise exception 'Phone or notes are too long'; end if;
  if p_payment_method is not null and not private.valid_manual_method(p_payment_method) then
    raise exception 'Unsupported payment method'; end if;
  if p_court_id is null or p_date is null or p_start_time is null or p_end_time is null then
    raise exception 'Court, date, start and end time are required'; end if;

  perform private.lock_court(p_court_id);
  if not exists (select 1 from public.courts where id = p_court_id and enabled) then
    raise exception 'Selected court is unavailable'; end if;

  select * into v_settings from public.venue_settings where id = 1;
  if not private.phase3_settings_ready(v_settings.opening_time, v_settings.closing_time,
       v_settings.hourly_rate_php, coalesce(v_settings.hold_duration_minutes, 1)) then
    raise exception 'Venue rate and operating hours must be configured first'; end if;

  if extract(minute from p_start_time) <> 0 or extract(second from p_start_time) <> 0
    or extract(minute from p_end_time) <> 0 or extract(second from p_end_time) <> 0
    or p_end_time <= p_start_time
    or p_start_time < v_settings.opening_time or p_end_time > v_settings.closing_time
  then raise exception 'Select consecutive whole hours inside operating hours'; end if;

  v_start := (p_date + p_start_time) at time zone 'Asia/Manila';
  v_end := (p_date + p_end_time) at time zone 'Asia/Manila';
  v_hours := (extract(epoch from (v_end - v_start)) / 3600)::integer;
  -- The current, already-started hour may still be sold at the desk.
  if v_start + interval '1 hour' <= clock_timestamp() then
    raise exception 'Cannot create a walk-in for a past hour'; end if;

  perform private.assert_slots_free(p_court_id, v_start, v_end);

  insert into public.court_reservations (
    reference_code, court_id, customer_user_id, customer_name, customer_phone,
    starts_at, ends_at, origin, status, payment_status,
    hourly_rate_php, total_price_php, notes
  ) values (
    private.new_reference('PT-W'), p_court_id, null, v_name,
    nullif(pg_catalog.btrim(p_customer_phone), ''),
    v_start, v_end, 'walk_in',
    case when v_start <= clock_timestamp() then 'active' else 'confirmed' end,
    case when p_payment_method is null then 'pending' else 'paid' end,
    v_settings.hourly_rate_php, v_settings.hourly_rate_php * v_hours,
    nullif(pg_catalog.btrim(p_notes), '')
  ) returning * into v_res;

  perform private.insert_reservation_claims(p_court_id, v_start, v_end, 'walk_in', v_res.id);

  insert into public.financial_transactions (
    reference_code, transaction_type, reservation_id, amount_php,
    payment_method, payment_status, recorded_by
  ) values (
    private.new_reference('TXN-'), 'walk_in', v_res.id, v_res.total_price_php,
    p_payment_method, case when p_payment_method is null then 'pending' else 'paid' end, v_owner
  );

  return pg_catalog.to_jsonb(v_res);
end;
$$;

-- ---------------------------------------------------------------- extensions

create function private.admin_extend_reservation(
  p_reservation_id uuid, p_hours integer, p_payment_method text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_owner uuid := private.require_owner();
  v_court_id text;
  v_res public.court_reservations%rowtype;
  v_settings public.venue_settings%rowtype;
  v_new_end timestamptz;
  v_amount numeric(12, 2);
begin
  if p_hours is null or p_hours not between 1 and 12 then
    raise exception 'Extension must be 1 to 12 hours'; end if;
  if p_payment_method is not null and not private.valid_manual_method(p_payment_method) then
    raise exception 'Unsupported payment method'; end if;

  select court_id into v_court_id from public.court_reservations where id = p_reservation_id;
  if not found then raise exception 'Reservation not found'; end if;
  perform private.lock_court(v_court_id);

  select * into v_res from public.court_reservations where id = p_reservation_id for update;
  if v_res.status not in ('confirmed', 'active') then
    raise exception 'Only confirmed or active reservations can be extended'; end if;
  if v_res.ends_at <= clock_timestamp() then
    raise exception 'This session has already ended'; end if;

  select * into v_settings from public.venue_settings where id = 1;
  v_new_end := v_res.ends_at + p_hours * interval '1 hour';
  if v_settings.closing_time is null
     or v_new_end > ((v_res.starts_at at time zone 'Asia/Manila')::date
                     + v_settings.closing_time) at time zone 'Asia/Manila'
  then raise exception 'Extension would run past closing time'; end if;

  perform private.assert_slots_free(v_court_id, v_res.ends_at, v_new_end);
  perform private.insert_reservation_claims(v_court_id, v_res.ends_at, v_new_end, 'extension', v_res.id);

  -- Extensions are priced at the reservation's own hourly-rate snapshot.
  v_amount := v_res.hourly_rate_php * p_hours;
  update public.court_reservations
    set ends_at = v_new_end,
        total_price_php = total_price_php + v_amount,
        updated_at = pg_catalog.now()
    where id = v_res.id;

  insert into public.financial_transactions (
    reference_code, transaction_type, reservation_id, amount_php,
    payment_method, payment_status, note, recorded_by
  ) values (
    private.new_reference('TXN-'), 'court_extension', v_res.id, v_amount,
    p_payment_method, case when p_payment_method is null then 'pending' else 'paid' end,
    'Extended +' || p_hours || 'h', v_owner
  );
  perform private.sync_reservation_payment(v_res.id);

  select * into v_res from public.court_reservations where id = v_res.id;
  return pg_catalog.to_jsonb(v_res);
end;
$$;

-- ---------------------------------------------------------------- status & payment

create function private.admin_update_reservation_status(
  p_reservation_id uuid, p_status text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_court_id text;
  v_res public.court_reservations%rowtype;
begin
  perform private.require_owner();
  if p_status not in ('active', 'completed', 'no_show', 'cancelled') then
    raise exception 'Unsupported status'; end if;

  select court_id into v_court_id from public.court_reservations where id = p_reservation_id;
  if not found then raise exception 'Reservation not found'; end if;
  perform private.lock_court(v_court_id);
  select * into v_res from public.court_reservations where id = p_reservation_id for update;

  if v_res.status = p_status then return pg_catalog.to_jsonb(v_res); end if;
  if not (
    (v_res.status = 'confirmed' and p_status in ('active', 'completed', 'no_show', 'cancelled'))
    or (v_res.status = 'active' and p_status in ('completed', 'cancelled'))
  ) then
    raise exception 'Cannot change a % reservation to %', v_res.status, p_status;
  end if;

  if p_status in ('cancelled', 'no_show') then
    -- Free the current and future hours for new bookings.
    delete from public.court_slot_claims
      where reservation_id = v_res.id
        and slot_start_at + interval '1 hour' > clock_timestamp();
    -- Unpaid ledger entries are voided; paid entries stay (refunds are manual).
    update public.financial_transactions set payment_status = 'failed',
        note = coalesce(note || ' · ', '') || 'voided: ' || p_status
      where reservation_id = v_res.id and payment_status = 'pending';
  elsif p_status = 'completed' then
    delete from public.court_slot_claims
      where reservation_id = v_res.id and slot_start_at > clock_timestamp();
  end if;

  update public.court_reservations set status = p_status, updated_at = pg_catalog.now()
    where id = v_res.id returning * into v_res;
  perform private.sync_reservation_payment(v_res.id);
  select * into v_res from public.court_reservations where id = v_res.id;
  return pg_catalog.to_jsonb(v_res);
end;
$$;

-- Records a manual (desk) payment against a pending ledger entry.
create function private.admin_mark_transaction_paid(
  p_transaction_id uuid, p_payment_method text)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_owner uuid := private.require_owner();
  v_tx public.financial_transactions%rowtype;
begin
  if not private.valid_manual_method(p_payment_method) then
    raise exception 'Unsupported payment method'; end if;
  select * into v_tx from public.financial_transactions where id = p_transaction_id for update;
  if not found then raise exception 'Transaction not found'; end if;
  if v_tx.payment_status <> 'pending' then
    raise exception 'Only pending transactions can be marked paid'; end if;

  update public.financial_transactions
    set payment_status = 'paid', payment_method = p_payment_method, recorded_by = v_owner
    where id = v_tx.id;
  if v_tx.reservation_id is not null then
    perform private.sync_reservation_payment(v_tx.reservation_id);
  else
    update public.paddle_orders set payment_status = 'paid', updated_at = pg_catalog.now()
      where id = v_tx.paddle_order_id;
  end if;
end;
$$;

-- ---------------------------------------------------------------- closures

create function private.admin_create_closure(
  p_scope text, p_court_id text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_reason text, p_note text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_owner uuid := private.require_owner();
  v_court record;
  v_closure public.court_closures%rowtype;
  v_conflicts jsonb;
begin
  if p_scope not in ('single_court', 'all_courts') then raise exception 'Invalid scope'; end if;
  if p_scope = 'single_court' and not exists (select 1 from public.courts where id = p_court_id) then
    raise exception 'Unknown court'; end if;
  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at then
    raise exception 'Closure end must be after its start'; end if;
  if p_ends_at <= clock_timestamp() then raise exception 'Closure is entirely in the past'; end if;
  if p_ends_at - p_starts_at > interval '366 days' then raise exception 'Closure is too long'; end if;
  if pg_catalog.btrim(coalesce(p_reason, '')) = '' or pg_catalog.length(p_reason) > 80
     or pg_catalog.length(coalesce(p_note, '')) > 500 then
    raise exception 'Reason is required; reason/note too long'; end if;

  for v_court in
    select id from public.courts
    where p_scope = 'all_courts' or id = p_court_id order by display_order
  loop
    perform private.lock_court(v_court.id);
  end loop;

  insert into public.court_closures(scope, court_id, reason, note, starts_at, ends_at, created_by)
  values (p_scope, case when p_scope = 'single_court' then p_court_id end,
          pg_catalog.btrim(p_reason), nullif(pg_catalog.btrim(p_note), ''),
          p_starts_at, p_ends_at, v_owner)
  returning * into v_closure;

  -- Existing reservations are never cancelled silently; they are reported.
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', r.id, 'reference_code', r.reference_code, 'court_id', r.court_id,
           'customer_name', r.customer_name, 'starts_at', r.starts_at, 'ends_at', r.ends_at,
           'status', r.status) order by r.starts_at), '[]'::jsonb)
    into v_conflicts
  from public.court_reservations r
  where r.status in ('confirmed', 'active')
    and (p_scope = 'all_courts' or r.court_id = p_court_id)
    and r.starts_at < p_ends_at and r.ends_at > p_starts_at;

  return pg_catalog.jsonb_build_object('closure', pg_catalog.to_jsonb(v_closure),
                                       'conflicts', v_conflicts);
end;
$$;

create function private.admin_end_closure(p_closure_id uuid)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  perform private.require_owner();
  update public.court_closures set active = false where id = p_closure_id;
  if not found then raise exception 'Closure not found'; end if;
end;
$$;

-- ---------------------------------------------------------------- grants + wrappers

do $grants$
declare
  v_sig text;
begin
  foreach v_sig in array array[
    'admin_update_venue_settings(text,numeric,time without time zone,time without time zone,integer,integer,integer,text,text,text,text,boolean)',
    'admin_set_court_enabled(text,boolean)',
    'admin_create_walk_in(text,date,time without time zone,time without time zone,text,text,text,text)',
    'admin_extend_reservation(uuid,integer,text)',
    'admin_update_reservation_status(uuid,text)',
    'admin_mark_transaction_paid(uuid,text)',
    'admin_create_closure(text,text,timestamptz,timestamptz,text,text)',
    'admin_end_closure(uuid)'
  ] loop
    execute 'revoke all on function private.' || v_sig || ' from public, anon, authenticated';
    execute 'grant execute on function private.' || v_sig || ' to authenticated';
  end loop;
end;
$grants$;

create function public.admin_update_venue_settings(
  p_venue_name text, p_hourly_rate_php numeric,
  p_opening_time time without time zone, p_closing_time time without time zone,
  p_max_booking_days_ahead integer, p_min_booking_lead_minutes integer,
  p_hold_duration_minutes integer, p_venue_address text, p_venue_phone text,
  p_venue_email text, p_policy_text text, p_auto_mark_completed boolean)
returns public.venue_settings
language sql volatile security invoker set search_path = ''
as $$ select private.admin_update_venue_settings(p_venue_name, p_hourly_rate_php,
  p_opening_time, p_closing_time, p_max_booking_days_ahead, p_min_booking_lead_minutes,
  p_hold_duration_minutes, p_venue_address, p_venue_phone, p_venue_email,
  p_policy_text, p_auto_mark_completed); $$;

create function public.admin_set_court_enabled(p_court_id text, p_enabled boolean)
returns void language sql volatile security invoker set search_path = ''
as $$ select private.admin_set_court_enabled(p_court_id, p_enabled); $$;

create function public.admin_create_walk_in(
  p_court_id text, p_date date, p_start_time time without time zone,
  p_end_time time without time zone, p_customer_name text, p_customer_phone text,
  p_payment_method text, p_notes text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.admin_create_walk_in(p_court_id, p_date, p_start_time, p_end_time,
  p_customer_name, p_customer_phone, p_payment_method, p_notes); $$;

create function public.admin_extend_reservation(
  p_reservation_id uuid, p_hours integer, p_payment_method text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.admin_extend_reservation(p_reservation_id, p_hours, p_payment_method); $$;

create function public.admin_update_reservation_status(p_reservation_id uuid, p_status text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.admin_update_reservation_status(p_reservation_id, p_status); $$;

create function public.admin_mark_transaction_paid(p_transaction_id uuid, p_payment_method text)
returns void language sql volatile security invoker set search_path = ''
as $$ select private.admin_mark_transaction_paid(p_transaction_id, p_payment_method); $$;

create function public.admin_create_closure(
  p_scope text, p_court_id text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_reason text, p_note text)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.admin_create_closure(p_scope, p_court_id, p_starts_at, p_ends_at,
  p_reason, p_note); $$;

create function public.admin_end_closure(p_closure_id uuid)
returns void language sql volatile security invoker set search_path = ''
as $$ select private.admin_end_closure(p_closure_id); $$;

do $grants$
declare
  v_sig text;
begin
  foreach v_sig in array array[
    'admin_update_venue_settings(text,numeric,time without time zone,time without time zone,integer,integer,integer,text,text,text,text,boolean)',
    'admin_set_court_enabled(text,boolean)',
    'admin_create_walk_in(text,date,time without time zone,time without time zone,text,text,text,text)',
    'admin_extend_reservation(uuid,integer,text)',
    'admin_update_reservation_status(uuid,text)',
    'admin_mark_transaction_paid(uuid,text)',
    'admin_create_closure(text,text,timestamptz,timestamptz,text,text)',
    'admin_end_closure(uuid)'
  ] loop
    execute 'revoke all on function public.' || v_sig || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || v_sig || ' to authenticated';
  end loop;
end;
$grants$;
