-- Pasalo: a paid online booking can be handed to another signed-in player.
--
-- The holder makes a one-time code (shown once; only its sha256 is stored),
-- the recipient signs in and accepts it. One accepted transfer per booking,
-- at most 3 codes per booking (the creation limit), one open code at a time,
-- and no transfer after the owner's cutoff before start. The ledger is not
-- touched: the payment stays with the booking.
-- An open code past expires_at is simply treated as expired when read.

alter table public.venue_settings
  add column pasalo_cutoff_minutes integer not null default 60
    check (pasalo_cutoff_minutes between 0 and 1440);

create table public.reservation_transfers (
  id uuid primary key default gen_random_uuid(),
  reservation_id uuid not null references public.court_reservations(id) on delete cascade,
  from_user_id uuid not null references auth.users(id) on delete restrict,
  to_user_id uuid references auth.users(id) on delete restrict,
  from_name text not null,
  to_name text,
  token_hash text not null unique,
  status text not null default 'open' check (status in ('open', 'accepted', 'cancelled')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  check ((status = 'accepted') = (to_user_id is not null and accepted_at is not null))
);
create unique index reservation_transfers_one_accepted
  on public.reservation_transfers(reservation_id) where status = 'accepted';
create unique index reservation_transfers_one_open
  on public.reservation_transfers(reservation_id) where status = 'open';
create index reservation_transfers_from_idx on public.reservation_transfers(from_user_id);

revoke all on table public.reservation_transfers from public, anon, authenticated;
alter table public.reservation_transfers enable row level security;
-- token_hash is never readable by clients.
grant select (id, reservation_id, from_user_id, to_user_id, from_name, to_name, status,
  created_at, expires_at, accepted_at) on public.reservation_transfers to authenticated;
create policy transfers_party_read on public.reservation_transfers
  for select to authenticated
  using (from_user_id = (select auth.uid()) or to_user_id = (select auth.uid())
         or (select private.is_current_user_owner()));

create function private.transfer_token_hash(p_code text)
returns text
language sql immutable security invoker
set search_path = ''
as $$
  select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.upper(pg_catalog.regexp_replace(coalesce(p_code, ''), '[^0-9A-Za-z]', '', 'g')), 'UTF8')), 'hex');
$$;
revoke all on function private.transfer_token_hash(text) from public, anon, authenticated;

create function private.user_display_name(p_user uuid)
returns text
language sql stable security definer
set search_path = ''
as $$
  select coalesce(nullif(pg_catalog.btrim(u.raw_user_meta_data->>'full_name'), ''),
                  -- Never the email: the other party of a transfer can read this name.
                  nullif(pg_catalog.btrim(u.raw_user_meta_data->>'name'), ''), 'Player')
  from auth.users as u where u.id = p_user;
$$;
revoke all on function private.user_display_name(uuid) from public, anon, authenticated;

-- Why a booking can't be handed over right now; null when it can.
create function private.transfer_problem(p_res public.court_reservations)
returns text
language sql stable security definer
set search_path = ''
as $$
  select case
    when p_res.origin <> 'online' or p_res.status <> 'confirmed' or p_res.payment_status <> 'paid'
      then 'Only paid, confirmed online bookings can be transferred'
    when p_res.starts_at - (select s.pasalo_cutoff_minutes from public.venue_settings as s where s.id = 1)
           * interval '1 minute' <= clock_timestamp()
      then 'It is too close to the start time to transfer this booking'
    when exists (select 1 from public.reservation_transfers as t
                 where t.reservation_id = p_res.id and t.status = 'accepted')
      then 'This booking has already been transferred once'
  end;
$$;
revoke all on function private.transfer_problem(public.court_reservations) from public, anon, authenticated;

-- ---------------------------------------------------------------- holder: create / cancel

create function private.create_reservation_transfer(p_reservation_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_res public.court_reservations%rowtype;
  v_problem text;
  v_code text;
  v_transfer public.reservation_transfers%rowtype;
begin
  if v_user is null then raise exception 'Sign in is required'; end if;
  select * into v_res from public.court_reservations where id = p_reservation_id for update;
  if not found or v_res.customer_user_id is distinct from v_user then
    raise exception 'Booking not found'; end if;
  v_problem := private.transfer_problem(v_res);
  if v_problem is not null then raise exception '%', v_problem; end if;

  if exists (select 1 from public.reservation_transfers
             where reservation_id = v_res.id and status = 'open' and expires_at > clock_timestamp()) then
    raise exception 'This booking already has an open transfer code. Cancel it to make a new one.'; end if;
  if (select count(*) from public.reservation_transfers where reservation_id = v_res.id) >= 3 then
    raise exception 'A booking can have at most 3 transfer codes'; end if;
  -- An expired open code frees the slot for a new one.
  update public.reservation_transfers set status = 'cancelled'
    where reservation_id = v_res.id and status = 'open';

  -- 16 hex characters (64 random bits) from two v4 UUIDs.
  v_code := pg_catalog.upper(pg_catalog.substr(pg_catalog.md5(
    gen_random_uuid()::text || gen_random_uuid()::text), 1, 16));
  insert into public.reservation_transfers (reservation_id, from_user_id, from_name, token_hash, expires_at)
  -- Not customer_name: for a nameless online customer that holds their email.
  values (v_res.id, v_user, private.user_display_name(v_user), private.transfer_token_hash(v_code),
    v_res.starts_at - (select pasalo_cutoff_minutes from public.venue_settings where id = 1) * interval '1 minute')
  returning * into v_transfer;

  return pg_catalog.jsonb_build_object(
    'id', v_transfer.id,
    'code', pg_catalog.regexp_replace(v_code, '(.{4})(?!$)', '\1-', 'g'),
    'expires_at', v_transfer.expires_at);
end;
$$;

create function private.cancel_reservation_transfer(p_transfer_id uuid)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'Sign in is required'; end if;
  update public.reservation_transfers set status = 'cancelled'
    where id = p_transfer_id and from_user_id = auth.uid() and status = 'open';
  if not found then raise exception 'No open transfer code to cancel'; end if;
end;
$$;

-- ---------------------------------------------------------------- recipient: preview / accept

create function private.get_reservation_transfer(p_code text)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_t public.reservation_transfers%rowtype;
  v_res public.court_reservations%rowtype;
begin
  if auth.uid() is null then raise exception 'Sign in is required'; end if;
  select * into v_t from public.reservation_transfers where token_hash = private.transfer_token_hash(p_code);
  if not found then raise exception 'Transfer code not found'; end if;
  select * into v_res from public.court_reservations where id = v_t.reservation_id;
  return pg_catalog.jsonb_build_object(
    'status', case when v_t.status = 'open' and v_t.expires_at <= clock_timestamp() then 'expired' else v_t.status end,
    'from_first_name', pg_catalog.split_part(v_t.from_name, ' ', 1),
    'is_mine', v_t.from_user_id = auth.uid(),
    'court_name', (select c.name from public.courts as c where c.id = v_res.court_id),
    'starts_at', v_res.starts_at,
    'ends_at', v_res.ends_at,
    'expires_at', v_t.expires_at,
    'problem', private.transfer_problem(v_res));
end;
$$;

create function private.accept_reservation_transfer(p_code text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_id uuid;
  v_t public.reservation_transfers%rowtype;
  v_res public.court_reservations%rowtype;
  v_problem text;
  v_name text;
begin
  if v_user is null then raise exception 'Sign in is required'; end if;
  select id into v_id from public.reservation_transfers where token_hash = private.transfer_token_hash(p_code);
  if not found then raise exception 'Transfer code not found'; end if;

  -- Reservation first, then transfer: the same order as create/cancel paths.
  select * into v_res from public.court_reservations
    where id = (select reservation_id from public.reservation_transfers where id = v_id) for update;
  select * into v_t from public.reservation_transfers where id = v_id for update;

  if v_t.status <> 'open' then raise exception 'This transfer code has already been used or cancelled'; end if;
  if v_t.expires_at <= clock_timestamp() then raise exception 'This transfer code has expired'; end if;
  if v_t.from_user_id = v_user or v_res.customer_user_id = v_user then
    raise exception 'You cannot transfer a booking to yourself'; end if;
  if v_res.customer_user_id is distinct from v_t.from_user_id then
    raise exception 'This transfer code is no longer valid'; end if;
  v_problem := private.transfer_problem(v_res);
  if v_problem is not null then raise exception '%', v_problem; end if;

  v_name := private.user_display_name(v_user);
  update public.court_reservations set
    customer_user_id = v_user,
    customer_name = v_name,
    customer_email = (select email from auth.users where id = v_user),
    customer_phone = null,
    updated_at = pg_catalog.now()
  where id = v_res.id returning * into v_res;
  update public.reservation_transfers set
    status = 'accepted', to_user_id = v_user, to_name = v_name, accepted_at = pg_catalog.now()
  where id = v_t.id;

  return pg_catalog.jsonb_build_object('reservation_id', v_res.id, 'reference_code', v_res.reference_code);
end;
$$;

-- The holder's own transfer history: lets the original player see
-- "Transferred to <first name>" after RLS hides the reservation from them.
create function private.list_my_reservation_transfers()
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id', t.id, 'reservation_id', t.reservation_id,
    'status', case when t.status = 'open' and t.expires_at <= clock_timestamp() then 'expired' else t.status end,
    'to_first_name', pg_catalog.split_part(t.to_name, ' ', 1),
    'created_at', t.created_at, 'expires_at', t.expires_at, 'accepted_at', t.accepted_at,
    'reference_code', r.reference_code, 'starts_at', r.starts_at, 'ends_at', r.ends_at,
    'court_name', c.name) order by t.created_at desc), '[]'::jsonb)
  from public.reservation_transfers as t
  join public.court_reservations as r on r.id = t.reservation_id
  join public.courts as c on c.id = r.court_id
  where t.from_user_id = auth.uid();
$$;

-- ---------------------------------------------------------------- owner setting

create function private.admin_set_pasalo_cutoff_minutes(p_minutes integer)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  perform private.require_owner();
  if p_minutes is null or p_minutes not between 0 and 1440 then
    raise exception 'Transfer cutoff must be 0 to 1440 minutes'; end if;
  update public.venue_settings set pasalo_cutoff_minutes = p_minutes, updated_at = pg_catalog.now() where id = 1;
end;
$$;

-- ---------------------------------------------------------------- grants + public wrappers

do $grants$
declare f text;
begin
  foreach f in array array[
    'private.create_reservation_transfer(uuid)', 'private.cancel_reservation_transfer(uuid)',
    'private.get_reservation_transfer(text)', 'private.accept_reservation_transfer(text)',
    'private.list_my_reservation_transfers()', 'private.admin_set_pasalo_cutoff_minutes(integer)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end
$grants$;

create function public.create_reservation_transfer(p_reservation_id uuid) returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.create_reservation_transfer(p_reservation_id); $$;
create function public.cancel_reservation_transfer(p_transfer_id uuid) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.cancel_reservation_transfer(p_transfer_id); $$;
create function public.get_reservation_transfer(p_code text) returns jsonb
language sql stable security invoker set search_path = ''
as $$ select private.get_reservation_transfer(p_code); $$;
create function public.accept_reservation_transfer(p_code text) returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.accept_reservation_transfer(p_code); $$;
create function public.list_my_reservation_transfers() returns jsonb
language sql stable security invoker set search_path = ''
as $$ select private.list_my_reservation_transfers(); $$;
create function public.admin_set_pasalo_cutoff_minutes(p_minutes integer) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.admin_set_pasalo_cutoff_minutes(p_minutes); $$;

do $grants$
declare f text;
begin
  foreach f in array array[
    'public.create_reservation_transfer(uuid)', 'public.cancel_reservation_transfer(uuid)',
    'public.get_reservation_transfer(text)', 'public.accept_reservation_transfer(text)',
    'public.list_my_reservation_transfers()', 'public.admin_set_pasalo_cutoff_minutes(integer)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end
$grants$;
