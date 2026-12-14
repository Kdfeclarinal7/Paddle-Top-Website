-- PADDLE TOP: payment hardening after independent review of Phase 6.
--
-- 1. payment_begin_checkout no longer hands back a never-attached checkout for
--    a hold that has since expired or been released (a retry would otherwise
--    open a payable PayMongo session for a dead hold).
-- 2. payment_attach_checkout only attaches to checkouts that are still open,
--    so a cancel racing a start cannot leave a payable session behind.
-- 3. payment_record_paid checks closures and disabled courts on every path
--    (also for still-active holds) and no longer turns unexpected database
--    errors into "slot unavailable": problems are detected explicitly.
-- 4. Customers can no longer read the owner's internal resolution notes.

create function private.payment_slot_problem(p_hold public.booking_holds)
returns text
language sql stable security invoker
set search_path = ''
as $$
  select case
    when not exists (select 1 from public.courts c where c.id = p_hold.court_id and c.enabled)
      or exists (
        select 1 from public.court_closures cl
        where cl.active and (cl.scope = 'all_courts' or cl.court_id = p_hold.court_id)
          and cl.starts_at < p_hold.ends_at and cl.ends_at > p_hold.starts_at)
      then 'court_closed'
    when exists (
        select 1 from public.court_slot_claims s
        where s.court_id = p_hold.court_id
          and s.slot_start_at >= p_hold.starts_at and s.slot_start_at < p_hold.ends_at
          and s.hold_id is distinct from p_hold.id)
      then 'slot_unavailable'
  end;
$$;
revoke all on function private.payment_slot_problem(public.booking_holds) from public, anon, authenticated;

-- CREATE OR REPLACE keeps the service_role-only execute grants from Phase 6.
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
    where id = p_hold_id and customer_user_id = p_user_id;
  if not found then raise exception 'Hold not found'; end if;
  perform private.lock_court(v_hold.court_id);
  select * into v_hold from public.booking_holds where id = p_hold_id for update;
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

create or replace function public.payment_attach_checkout(
  p_checkout_id uuid, p_provider_checkout_id text, p_checkout_url text, p_livemode boolean)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_checkout public.payment_checkouts%rowtype;
begin
  update public.payment_checkouts
    set provider_checkout_id = p_provider_checkout_id, checkout_url = p_checkout_url,
        livemode = p_livemode, updated_at = pg_catalog.now()
    where id = p_checkout_id and provider_checkout_id is null and status = 'open'
    returning * into v_checkout;
  if not found then
    select * into v_checkout from public.payment_checkouts where id = p_checkout_id;
    if not found then raise exception 'Checkout not found'; end if;
  end if;
  return private.checkout_json(v_checkout);
end;
$$;

create or replace function public.payment_record_paid(
  p_provider_checkout_id text,
  p_provider_payment_id text,
  p_amount_centavos bigint,
  p_currency text,
  p_method text,
  p_livemode boolean,
  p_event_id text default null,
  p_event_type text default null
)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_checkout public.payment_checkouts%rowtype;
  v_hold public.booking_holds%rowtype;
  v_res public.court_reservations%rowtype;
  v_reason text;
  v_name text;
  v_email text;
begin
  if p_event_id is not null then
    insert into public.payment_events(provider_event_id, event_type, provider_checkout_id)
    values (p_event_id, coalesce(p_event_type, 'unknown'), p_provider_checkout_id)
    on conflict (provider_event_id) do nothing;
  end if;

  select * into v_checkout from public.payment_checkouts
    where provider_checkout_id = p_provider_checkout_id;
  if not found then
    return pg_catalog.jsonb_build_object('status', 'unknown_checkout');
  end if;

  select * into v_hold from public.booking_holds where id = v_checkout.hold_id;
  perform private.lock_court(v_hold.court_id);
  select * into v_checkout from public.payment_checkouts where id = v_checkout.id for update;
  if v_checkout.status in ('paid', 'needs_reconciliation') then
    return private.checkout_json(v_checkout);   -- duplicate delivery / status check
  end if;

  if p_currency is distinct from 'PHP'
     or p_amount_centavos is distinct from (v_checkout.amount_php * 100)::bigint then
    v_reason := 'amount_mismatch';
  else
    perform private.phase3_cleanup_expired_holds(v_hold.court_id);
    select * into v_hold from public.booking_holds where id = v_hold.id for update;
    if v_hold.status <> 'active' and v_hold.starts_at <= clock_timestamp() then
      v_reason := 'booking_time_passed';
    else
      v_reason := private.payment_slot_problem(v_hold);
    end if;
  end if;

  if v_reason is not null then
    update public.payment_checkouts set
      status = 'needs_reconciliation', reconciliation_reason = v_reason,
      provider_payment_id = p_provider_payment_id,
      paid_amount_php = p_amount_centavos / 100.0, payment_method = p_method,
      livemode = coalesce(p_livemode, livemode),
      paid_at = pg_catalog.now(), updated_at = pg_catalog.now()
    where id = v_checkout.id returning * into v_checkout;
    return private.checkout_json(v_checkout);
  end if;

  select coalesce(nullif(u.raw_user_meta_data->>'full_name', ''),
                  nullif(u.raw_user_meta_data->>'name', ''), u.email, 'Online customer'),
         u.email
    into v_name, v_email
  from auth.users u where u.id = v_hold.customer_user_id;

  insert into public.court_reservations (
    reference_code, court_id, customer_user_id, customer_name, customer_email,
    starts_at, ends_at, origin, status, payment_status, hourly_rate_php, total_price_php
  ) values (
    private.new_reference('PT-'), v_hold.court_id, v_hold.customer_user_id,
    coalesce(v_name, 'Online customer'), v_email, v_hold.starts_at, v_hold.ends_at,
    'online', 'confirmed', 'paid', v_hold.hourly_rate_php, v_hold.total_price_php
  ) returning * into v_res;

  if v_hold.status = 'active' then
    update public.court_slot_claims
      set claim_source = 'reservation', hold_id = null, reservation_id = v_res.id
      where hold_id = v_hold.id;
  else
    perform private.insert_reservation_claims(
      v_hold.court_id, v_hold.starts_at, v_hold.ends_at, 'reservation', v_res.id);
  end if;
  update public.booking_holds set status = 'converted' where id = v_hold.id;

  insert into public.financial_transactions (reference_code, transaction_type,
    reservation_id, amount_php, payment_method, payment_status, note)
  values (private.new_reference('TXN-'), 'court_booking', v_res.id,
    v_checkout.amount_php, 'paymongo_' || coalesce(p_method, 'unknown'), 'paid',
    'PayMongo ' || coalesce(p_provider_payment_id, ''));

  update public.payment_checkouts set
    status = 'paid', reservation_id = v_res.id,
    provider_payment_id = p_provider_payment_id,
    paid_amount_php = p_amount_centavos / 100.0, payment_method = p_method,
    livemode = coalesce(p_livemode, livemode),
    paid_at = pg_catalog.now(), updated_at = pg_catalog.now()
  where id = v_checkout.id returning * into v_checkout;
  return private.checkout_json(v_checkout);
end;
$$;

-- Internal resolution notes are owner-only reading; the owner reads open items
-- (resolution_note is always null there) and the Edge Functions use service_role.
revoke select on public.payment_checkouts from authenticated;
grant select (id, hold_id, customer_user_id, provider, provider_checkout_id, checkout_url,
  amount_php, status, livemode, provider_payment_id, paid_amount_php, payment_method,
  reservation_id, reconciliation_reason, resolved_at, created_at, updated_at, paid_at)
  on public.payment_checkouts to authenticated;
