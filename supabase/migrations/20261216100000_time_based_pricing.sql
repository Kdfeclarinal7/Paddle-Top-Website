-- Time-based court pricing.
--
-- venue_rate_periods holds owner-edited hourly rates by time of day
-- (e.g. 08:00-16:00 = 200, 16:00-24:00 = 300). Each booked hour is priced by
-- its own START time in Asia/Manila, so 15:00-17:00 = 200 + 300.
-- While the table is empty the legacy flat venue_settings.hourly_rate_php is
-- used, so applying this migration does not change live prices until the
-- owner saves rate periods. Once any period exists, the periods must cover
-- every operating hour or online booking reports "not configured".
-- A closing time of 24:00 means midnight (end of the same day).

create table public.venue_rate_periods (
  id uuid primary key default gen_random_uuid(),
  start_time time without time zone not null,
  end_time time without time zone not null,
  hourly_rate_php numeric(12, 2) not null check (hourly_rate_php between 0 and 1000000),
  sort_order integer not null default 0,
  updated_at timestamptz not null default now(),
  check (end_time > start_time),
  check (extract(minute from start_time) = 0 and extract(second from start_time) = 0
     and extract(minute from end_time) = 0 and extract(second from end_time) = 0),
  -- No two periods may share an hour.
  exclude using gist (
    int4range(extract(hour from start_time)::integer, extract(hour from end_time)::integer) with &&)
);

revoke all on table public.venue_rate_periods from public, anon, authenticated;
alter table public.venue_rate_periods enable row level security;
grant select on table public.venue_rate_periods to anon, authenticated;
create policy "Rates are public" on public.venue_rate_periods
  for select to anon, authenticated using (true);

-- Rate for the hour that starts at p_hour; null when no rate applies.
create function private.rate_for_hour(p_hour time without time zone)
returns numeric
language sql stable security definer
set search_path = ''
as $$
  select case when exists (select 1 from public.venue_rate_periods)
    then (select p.hourly_rate_php from public.venue_rate_periods as p
          where p.start_time <= p_hour and p_hour < p.end_time)
    else (select s.hourly_rate_php from public.venue_settings as s where s.id = 1)
  end;
$$;
revoke all on function private.rate_for_hour(time without time zone) from public, anon, authenticated;

-- Every hour from opening to closing has exactly one rate.
create function private.rates_cover(p_open time without time zone, p_close time without time zone)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_open is not null and p_close is not null and p_close > p_open
     and not exists (
       select 1 from pg_catalog.generate_series(0, 23) as h
       where pg_catalog.make_time(h, 0, 0) >= p_open
         and pg_catalog.make_time(h, 0, 0) < p_close
         and private.rate_for_hour(pg_catalog.make_time(h, 0, 0)) is null);
$$;
revoke all on function private.rates_cover(time without time zone, time without time zone)
  from public, anon, authenticated;

-- Sum of each whole hour's rate, by the hour's start time in Manila.
create function private.price_for_range(p_starts_at timestamptz, p_ends_at timestamptz)
returns numeric(12, 2)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_slot timestamptz;
  v_rate numeric;
  v_total numeric(12, 2) := 0;
begin
  for v_slot in select pg_catalog.generate_series(
    p_starts_at, p_ends_at - interval '1 hour', interval '1 hour')
  loop
    v_rate := private.rate_for_hour((v_slot at time zone 'Asia/Manila')::time);
    if v_rate is null then
      raise exception 'No court rate is set for %',
        pg_catalog.to_char(v_slot at time zone 'Asia/Manila', 'FMHH12:MI AM');
    end if;
    v_total := v_total + v_rate;
  end loop;
  return v_total;
end;
$$;
revoke all on function private.price_for_range(timestamptz, timestamptz) from public, anon, authenticated;

-- Readiness now asks "does every open hour have a rate?" instead of "is the
-- flat rate set?". p_rate is kept only so existing callers stay unchanged.
create or replace function private.phase3_settings_ready(
  p_open time without time zone,
  p_close time without time zone,
  p_rate numeric,
  p_hold_minutes integer
)
returns boolean
language sql stable security invoker
set search_path = ''
as $$
  select p_open is not null and p_close is not null
     and p_hold_minutes is not null and p_hold_minutes > 0
     and p_close > p_open
     and extract(minute from p_open) = 0
     and extract(second from p_open) = 0
     and extract(minute from p_close) = 0
     and extract(second from p_close) = 0
     and private.rates_cover(p_open, p_close);
$$;

-- ---------------------------------------------------------------- owner: save rates

-- Replaces all periods. p_periods: [{"start_time":"08:00","end_time":"16:00","hourly_rate_php":200}, ...]
-- An empty array falls back to the flat default rate.
create function private.admin_set_rate_periods(p_periods jsonb)
returns setof public.venue_rate_periods
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_item jsonb;
  v_i integer := 0;
begin
  perform private.require_owner();
  if p_periods is null or pg_catalog.jsonb_typeof(p_periods) <> 'array'
     or pg_catalog.jsonb_array_length(p_periods) > 24 then
    raise exception 'Rates must be a list of at most 24 periods'; end if;

  delete from public.venue_rate_periods where true;
  for v_item in select pg_catalog.jsonb_array_elements(p_periods) loop
    begin
      insert into public.venue_rate_periods (start_time, end_time, hourly_rate_php, sort_order)
      values ((v_item->>'start_time')::time, (v_item->>'end_time')::time,
              (v_item->>'hourly_rate_php')::numeric, v_i);
    exception
      when exclusion_violation then
        raise exception 'Rate periods overlap. Each hour can have only one rate.';
      when check_violation or not_null_violation or invalid_datetime_format
        or datetime_field_overflow or invalid_text_representation then
        raise exception 'Each rate needs a whole-hour start, a later end and a rate of 0 to 1,000,000';
    end;
    v_i := v_i + 1;
  end loop;

  return query select * from public.venue_rate_periods order by start_time;
end;
$$;
revoke all on function private.admin_set_rate_periods(jsonb) from public, anon, authenticated;
grant execute on function private.admin_set_rate_periods(jsonb) to authenticated;

create function public.admin_set_rate_periods(p_periods jsonb)
returns setof public.venue_rate_periods
language sql volatile security invoker
set search_path = ''
as $$
  select * from private.admin_set_rate_periods(p_periods);
$$;
revoke all on function public.admin_set_rate_periods(jsonb) from public, anon, authenticated;
grant execute on function public.admin_set_rate_periods(jsonb) to authenticated;

-- ---------------------------------------------------------------- availability: price per slot

create or replace function private.phase3_get_court_availability(p_date date)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_settings public.venue_settings%rowtype;
  v_court record;
  v_slot timestamptz;
  v_start timestamptz;
  v_end timestamptz;
  v_kind text;
  v_slots jsonb;
  v_courts jsonb := '[]'::jsonb;
begin
  if p_date is null then
    raise exception 'A booking date is required';
  end if;

  select * into v_settings from public.venue_settings where id = 1;
  if not found or not private.phase3_settings_ready(
     v_settings.opening_time, v_settings.closing_time,
     v_settings.hourly_rate_php, v_settings.hold_duration_minutes) then
    return pg_catalog.jsonb_build_object(
      'configured', false, 'message', 'Online booking is not configured yet.',
      'hold_duration_minutes', null, 'courts', '[]'::jsonb);
  end if;

  v_start := (p_date + v_settings.opening_time) at time zone 'Asia/Manila';
  v_end := (p_date + v_settings.closing_time) at time zone 'Asia/Manila';

  for v_court in
    select id, name from public.courts where enabled = true order by display_order
  loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('paddle-top-court:' || v_court.id, 0));
    perform private.phase3_cleanup_expired_holds(v_court.id);
    v_slots := '[]'::jsonb;

    for v_slot in select pg_catalog.generate_series(
      v_start, v_end - interval '1 hour', interval '1 hour'
    )
    loop
      if v_slot <= clock_timestamp() then
        v_kind := 'past';
      elsif exists (
        select 1 from public.court_closures cl
        where cl.active and (cl.scope = 'all_courts' or cl.court_id = v_court.id)
          and cl.starts_at < v_slot + interval '1 hour'
          and cl.ends_at > v_slot
      ) then
        v_kind := 'booked';
      elsif exists (
        select 1 from public.court_slot_claims c
        where c.court_id = v_court.id and c.slot_start_at = v_slot
          and c.claim_source = 'hold'
      ) then
        v_kind := 'held';
      elsif exists (
        select 1 from public.court_slot_claims c
        where c.court_id = v_court.id and c.slot_start_at = v_slot
      ) then
        v_kind := 'booked';
      else
        v_kind := 'available';
      end if;

      v_slots := v_slots || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'time', pg_catalog.to_char(v_slot at time zone 'Asia/Manila', 'HH24:MI'),
          'status', v_kind,
          'price_php', private.rate_for_hour((v_slot at time zone 'Asia/Manila')::time)
        ));
    end loop;

    v_courts := v_courts || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'court_id', v_court.id, 'court_name', v_court.name, 'slots', v_slots
      ));
  end loop;

  return pg_catalog.jsonb_build_object(
    'configured', true, 'message', null,
    -- Kept for sites built before per-slot prices (they show it as an estimate only).
    'hourly_rate_php', private.rate_for_hour(v_settings.opening_time),
    'hold_duration_minutes', v_settings.hold_duration_minutes,
    'courts', v_courts
  );
end;
$$;

-- ---------------------------------------------------------------- holds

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
  v_total numeric(12, 2);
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

  v_total := private.price_for_range(v_start, v_end);
  insert into public.booking_holds (
    customer_user_id, court_id, starts_at, ends_at,
    hourly_rate_php, total_price_php, expires_at
  )
  values (
    -- hourly_rate_php is the average; total_price_php is the price charged.
    v_user, p_court_id, v_start, v_end, pg_catalog.round(v_total / v_hours, 2), v_total,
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

-- ---------------------------------------------------------------- walk-ins

create or replace function private.admin_create_walk_in(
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
  v_total numeric(12, 2);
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

  v_total := private.price_for_range(v_start, v_end);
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
    pg_catalog.round(v_total / v_hours, 2), v_total,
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

create or replace function private.admin_extend_reservation(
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

  -- The added hours are priced by their own start times at today's rates.
  v_amount := private.price_for_range(v_res.ends_at, v_new_end);
  update public.court_reservations
    set ends_at = v_new_end,
        total_price_php = total_price_php + v_amount,
        hourly_rate_php = pg_catalog.round((total_price_php + v_amount)
          / (extract(epoch from (v_new_end - starts_at)) / 3600), 2),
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
