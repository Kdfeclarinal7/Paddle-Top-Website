-- PADDLE TOP Phase 6: PayMongo hosted-checkout records and trusted payment
-- confirmation for online court bookings.
--
-- Only Edge Functions (service_role) can create/attach/confirm checkouts.
-- The browser never supplies amounts or payment status. A reservation is
-- created only by payment_record_paid(), after the Edge Function has verified
-- the payment with PayMongo (signed webhook + checkout-session retrieval).
--
-- Late payments: PayMongo checkout sessions never expire on their own, so a
-- payment can arrive after the hold expired. If the hours are still free the
-- booking is confirmed; otherwise the payment is stored as
-- needs_reconciliation for the owner. Payments are never silently dropped.

create table public.payment_checkouts (
  id uuid primary key default gen_random_uuid(),
  hold_id uuid not null unique references public.booking_holds(id) on delete restrict,
  customer_user_id uuid not null references auth.users(id) on delete restrict,
  provider text not null default 'paymongo' check (provider = 'paymongo'),
  provider_checkout_id text unique,
  checkout_url text,
  amount_php numeric(12, 2) not null check (amount_php > 0),
  status text not null default 'open'
    check (status in ('open', 'paid', 'expired', 'needs_reconciliation')),
  livemode boolean,
  provider_payment_id text unique,
  paid_amount_php numeric(12, 2),
  payment_method text,
  reservation_id uuid references public.court_reservations(id) on delete restrict,
  reconciliation_reason text,
  resolved_at timestamptz,
  resolution_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  paid_at timestamptz,
  constraint paid_checkout_has_reservation check (status <> 'paid' or reservation_id is not null)
);
create index payment_checkouts_customer_idx on public.payment_checkouts(customer_user_id, created_at);
create index payment_checkouts_reconcile_idx on public.payment_checkouts(status)
  where status = 'needs_reconciliation';

-- Webhook delivery log; the primary key makes duplicate deliveries visible.
create table public.payment_events (
  provider_event_id text primary key,
  event_type text not null,
  provider_checkout_id text,
  received_at timestamptz not null default now()
);

alter table public.payment_checkouts enable row level security;
alter table public.payment_events enable row level security;
revoke all on table public.payment_checkouts, public.payment_events
  from public, anon, authenticated;
grant select on public.payment_checkouts to authenticated;

create policy payment_checkouts_own_read on public.payment_checkouts
  for select to authenticated using (customer_user_id = (select auth.uid()));
create policy payment_checkouts_owner_read on public.payment_checkouts
  for select to authenticated using ((select private.is_current_user_owner()));

create function private.checkout_json(p_checkout public.payment_checkouts)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select pg_catalog.to_jsonb(p_checkout) || pg_catalog.jsonb_build_object(
    'reservation_reference',
    (select r.reference_code from public.court_reservations r where r.id = p_checkout.reservation_id),
    'hold', (select private.phase3_hold_json(h) from public.booking_holds h where h.id = p_checkout.hold_id));
$$;
revoke all on function private.checkout_json(public.payment_checkouts) from public, anon, authenticated;

-- ---------------------------------------------------------------- service-only RPCs

-- Returns the hold's existing checkout, or creates one for an active hold.
-- Starting checkout gives the customer one fresh hold window to pay in.
create function public.payment_begin_checkout(p_user_id uuid, p_hold_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_hold public.booking_holds%rowtype;
  v_checkout public.payment_checkouts%rowtype;
  v_minutes integer;
begin
  select * into v_hold from public.booking_holds
    where id = p_hold_id and customer_user_id = p_user_id;
  if not found then raise exception 'Hold not found'; end if;
  perform private.lock_court(v_hold.court_id);
  select * into v_hold from public.booking_holds where id = p_hold_id for update;

  select * into v_checkout from public.payment_checkouts where hold_id = p_hold_id;
  if found then return private.checkout_json(v_checkout); end if;

  if v_hold.status <> 'active' or v_hold.expires_at <= clock_timestamp() then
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

-- First writer wins; a concurrent duplicate gets the stored session back.
create function public.payment_attach_checkout(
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
    where id = p_checkout_id and provider_checkout_id is null
    returning * into v_checkout;
  if not found then
    select * into v_checkout from public.payment_checkouts where id = p_checkout_id;
    if not found then raise exception 'Checkout not found'; end if;
  end if;
  return private.checkout_json(v_checkout);
end;
$$;

create function public.payment_mark_expired(p_checkout_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_checkout public.payment_checkouts%rowtype;
begin
  update public.payment_checkouts set status = 'expired', updated_at = pg_catalog.now()
    where id = p_checkout_id and status = 'open'
    returning * into v_checkout;
  if not found then
    select * into v_checkout from public.payment_checkouts where id = p_checkout_id;
  end if;
  return private.checkout_json(v_checkout);
end;
$$;

-- Idempotent. Call only with a payment verified as paid by PayMongo.
create function public.payment_record_paid(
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

    if v_hold.status <> 'active' then
      if v_hold.starts_at <= clock_timestamp() then
        v_reason := 'booking_time_passed';
      else
        begin
          perform private.assert_slots_free(v_hold.court_id, v_hold.starts_at, v_hold.ends_at);
        exception when others then
          v_reason := 'slot_unavailable';
        end;
      end if;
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

-- ---------------------------------------------------------------- owner reconciliation

create function private.admin_resolve_reconciliation(p_checkout_id uuid, p_note text)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  perform private.require_owner();
  if pg_catalog.btrim(coalesce(p_note, '')) = '' or pg_catalog.length(p_note) > 500 then
    raise exception 'A resolution note is required (max 500 characters)'; end if;
  update public.payment_checkouts
    set resolved_at = pg_catalog.now(), resolution_note = pg_catalog.btrim(p_note),
        updated_at = pg_catalog.now()
    where id = p_checkout_id and status = 'needs_reconciliation' and resolved_at is null;
  if not found then raise exception 'No open reconciliation item found'; end if;
end;
$$;
revoke all on function private.admin_resolve_reconciliation(uuid, text) from public, anon, authenticated;
grant execute on function private.admin_resolve_reconciliation(uuid, text) to authenticated;

create function public.admin_resolve_reconciliation(p_checkout_id uuid, p_note text)
returns void language sql volatile security invoker set search_path = ''
as $$ select private.admin_resolve_reconciliation(p_checkout_id, p_note); $$;
revoke all on function public.admin_resolve_reconciliation(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_resolve_reconciliation(uuid, text) to authenticated;

do $grants$
declare
  v_sig text;
begin
  foreach v_sig in array array[
    'payment_begin_checkout(uuid,uuid)',
    'payment_attach_checkout(uuid,text,text,boolean)',
    'payment_mark_expired(uuid)',
    'payment_record_paid(text,text,bigint,text,text,boolean,text,text)'
  ] loop
    execute 'revoke all on function public.' || v_sig || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || v_sig || ' to service_role';
  end loop;
end;
$grants$;
