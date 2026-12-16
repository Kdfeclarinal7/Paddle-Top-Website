-- Manual QR payments (GCash / bank QR), verified by the owner in the Owner Desk.
--
-- Flow: the customer holds hours -> picks a QR account and accepts the policy
-- (begin_manual_payment; the amount always comes from the hold) -> pays in
-- their own app -> submits the reference number and a screenshot
-- (submit_manual_payment) -> the owner types the amount actually received
-- (admin_confirm_manual_payment):
--   less than the price  -> partially_paid, the customer submits a top-up
--   price or more        -> confirmed booking; the ledger records the price only
--                           and any excess is marked to_return
--   hours no longer free -> needs_reconciliation; the whole amount goes back
-- Rejection (reason required) releases the hold. Money is never kept as credit.
--
-- payment_mode picks the checkout: 'paymongo' (existing Edge Functions,
-- unchanged and still the default), 'manual_qr' or 'off'.

alter table public.venue_settings
  add column payment_mode text not null default 'paymongo'
    check (payment_mode in ('manual_qr', 'paymongo', 'off')),
  -- Defaults the owner can change in the Owner Desk.
  add column manual_payment_window_minutes integer not null default 30
    check (manual_payment_window_minutes between 5 and 120),
  add column manual_verify_window_minutes integer not null default 120
    check (manual_verify_window_minutes between 10 and 1440);

create table public.payment_qr_accounts (
  id uuid primary key default gen_random_uuid(),
  label text not null check (pg_catalog.length(label) between 1 and 60),
  account_name text check (pg_catalog.length(account_name) <= 120),
  image_path text not null,
  enabled boolean not null default true,
  sort_order integer not null default 0,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

create table public.manual_payments (
  id uuid primary key default gen_random_uuid(),
  hold_id uuid not null unique references public.booking_holds(id) on delete restrict,
  customer_user_id uuid not null references auth.users(id) on delete restrict,
  customer_name text not null,
  customer_email text,
  amount_php numeric(12, 2) not null check (amount_php > 0),
  payment_code text not null unique,
  qr_account_id uuid not null references public.payment_qr_accounts(id) on delete restrict,
  payment_method text check (payment_method in ('gcash', 'bank_transfer')),
  status text not null default 'awaiting_payment' check (status in (
    'awaiting_payment', 'submitted', 'partially_paid', 'confirmed', 'rejected', 'needs_reconciliation')),
  payer_reference text,
  proof_path text,
  submitted_at timestamptz,
  received_total_php numeric(12, 2) not null default 0 check (received_total_php >= 0),
  excess_php numeric(12, 2) not null default 0 check (excess_php >= 0),
  excess_status text not null default 'none' check (excess_status in ('none', 'to_return', 'returned')),
  excess_note text,
  policy_accepted_at timestamptz not null,
  policy_text_snapshot text not null,
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  review_note text,
  reservation_id uuid references public.court_reservations(id) on delete restrict,
  reconciliation_reason text,
  resolved_at timestamptz,
  resolution_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint confirmed_has_reservation check (status <> 'confirmed' or reservation_id is not null)
);
create index manual_payments_queue_idx on public.manual_payments(status, submitted_at);
create index manual_payments_customer_idx on public.manual_payments(customer_user_id);

-- Each transfer the customer reports. A reference number can back only one
-- live payment; a rejected payment frees its references.
create table public.manual_payment_receipts (
  id uuid primary key default gen_random_uuid(),
  manual_payment_id uuid not null references public.manual_payments(id) on delete cascade,
  payer_reference text not null,
  reported_amount_php numeric(12, 2) not null check (reported_amount_php > 0),
  received_amount_php numeric(12, 2) check (received_amount_php >= 0),
  proof_path text not null,
  rejected boolean not null default false,
  created_at timestamptz not null default now()
);
-- Compared without spaces/punctuation: apps print the same reference as "1234 567 891234".
create unique index manual_payment_receipts_reference_key
  on public.manual_payment_receipts (pg_catalog.regexp_replace(pg_catalog.upper(payer_reference), '[^A-Z0-9]', '', 'g'))
  where not rejected;
create index manual_payment_receipts_payment_idx on public.manual_payment_receipts(manual_payment_id);

-- Owner reads tables directly; customers only through the RPCs below, which
-- never return internal notes (resolution_note, excess_note).
revoke all on table public.payment_qr_accounts, public.manual_payments, public.manual_payment_receipts
  from public, anon, authenticated;
alter table public.payment_qr_accounts enable row level security;
alter table public.manual_payments enable row level security;
alter table public.manual_payment_receipts enable row level security;
grant select on public.payment_qr_accounts, public.manual_payments, public.manual_payment_receipts to authenticated;
create policy qr_accounts_owner_read on public.payment_qr_accounts
  for select to authenticated using ((select private.is_current_user_owner()));
create policy manual_payments_owner_read on public.manual_payments
  for select to authenticated using ((select private.is_current_user_owner()));
create policy manual_receipts_owner_read on public.manual_payment_receipts
  for select to authenticated using ((select private.is_current_user_owner()));

-- ---------------------------------------------------------------- storage

-- QR images: public read (anyone paying must see them), owner-only writes.
-- Payment proofs: private; a customer uploads only into their own folder,
-- the owner reads them through signed URLs.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('payment-qr', 'payment-qr', true, 2097152, array['image/png', 'image/jpeg', 'image/webp']),
  ('payment-proofs', 'payment-proofs', false, 5242880, array['image/png', 'image/jpeg', 'image/webp']);

create policy "payment-qr owner insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'payment-qr' and (select private.is_current_user_owner()));
create policy "payment-qr owner update" on storage.objects for update to authenticated
  using (bucket_id = 'payment-qr' and (select private.is_current_user_owner()));
create policy "payment-qr owner delete" on storage.objects for delete to authenticated
  using (bucket_id = 'payment-qr' and (select private.is_current_user_owner()));
create policy "payment-qr owner select" on storage.objects for select to authenticated
  using (bucket_id = 'payment-qr' and (select private.is_current_user_owner()));
create policy "payment-proofs own folder insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'payment-proofs' and (storage.foldername(name))[1] = (select auth.uid()::text));
create policy "payment-proofs owner select" on storage.objects for select to authenticated
  using (bucket_id = 'payment-proofs' and (select private.is_current_user_owner()));

-- ---------------------------------------------------------------- helpers

create function private.manual_payment_json(p public.manual_payments)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'id', p.id, 'hold_id', p.hold_id, 'amount_php', p.amount_php, 'payment_code', p.payment_code,
    -- An unpaid request whose hold lapsed reads as expired; proof can still be sent.
    'status', case when p.status = 'awaiting_payment' and not exists (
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
revoke all on function private.manual_payment_json(public.manual_payments) from public, anon, authenticated;

-- Short code the customer puts in the transfer message, e.g. PT-7K3Q.
create function private.new_payment_code()
returns text
language plpgsql volatile security invoker
set search_path = ''
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_code text;
begin
  loop
    v_code := 'PT-' || (select pg_catalog.string_agg(
      pg_catalog.substr(v_alphabet, 1 + pg_catalog.floor(pg_catalog.random() * 31)::integer, 1), '')
      from pg_catalog.generate_series(1, 4));
    exit when not exists (select 1 from public.manual_payments where payment_code = v_code);
  end loop;
  return v_code;
end;
$$;
revoke all on function private.new_payment_code() from public, anon, authenticated;

create function private.storage_object_exists(p_bucket text, p_name text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from storage.objects o where o.bucket_id = p_bucket and o.name = p_name);
$$;
revoke all on function private.storage_object_exists(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------- public: payment options

create function private.get_payment_options()
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'payment_mode', s.payment_mode,
    'manual_payment_window_minutes', s.manual_payment_window_minutes,
    'manual_verify_window_minutes', s.manual_verify_window_minutes,
    'qr_accounts', case when s.payment_mode = 'manual_qr' then coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', a.id, 'label', a.label,
        'account_name', a.account_name, 'image_path', a.image_path) order by a.sort_order, a.label)
      from public.payment_qr_accounts a where a.enabled), '[]'::jsonb) else '[]'::jsonb end)
  from public.venue_settings s where s.id = 1;
$$;

-- ---------------------------------------------------------------- customer

create function private.begin_manual_payment(p_hold_id uuid, p_qr_account_id uuid, p_policy_accepted boolean)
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

  select * into v_hold from public.booking_holds where id = p_hold_id and customer_user_id = v_user;
  if not found then raise exception 'Hold not found'; end if;
  perform private.lock_court(v_hold.court_id);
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
  if v_hold.total_price_php <= 0 then
    raise exception 'This booking has no price to pay; please contact the venue'; end if;

  insert into public.manual_payments (hold_id, customer_user_id, customer_name, customer_email, amount_php,
    payment_code, qr_account_id, policy_accepted_at, policy_text_snapshot)
  values (v_hold.id, v_user,
    (select coalesce(nullif(u.raw_user_meta_data->>'full_name', ''), nullif(u.raw_user_meta_data->>'name', ''),
       u.email, 'Online customer') from auth.users u where u.id = v_user),
    (select u.email from auth.users u where u.id = v_user),
    v_hold.total_price_php, private.new_payment_code(), p_qr_account_id,
    pg_catalog.now(), coalesce(v_settings.policy_text, ''))
  returning * into v_mp;

  -- One fresh window to pay in, never past the booking's start.
  update public.booking_holds set expires_at = greatest(expires_at, least(starts_at,
      clock_timestamp() + v_settings.manual_payment_window_minutes * interval '1 minute'))
    where id = v_hold.id;
  return private.manual_payment_json(v_mp);
end;
$$;

create function private.submit_manual_payment(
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
  perform private.lock_court(v_hold.court_id);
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
    update public.booking_holds set expires_at = greatest(expires_at, least(starts_at,
        clock_timestamp() + v_verify * interval '1 minute'))
      where id = v_mp.hold_id and status = 'active' and expires_at > clock_timestamp();
  end if;

  update public.manual_payments set status = 'submitted', payer_reference = v_ref, proof_path = p_proof_path,
      submitted_at = pg_catalog.now(), updated_at = pg_catalog.now()
    where id = v_mp.id returning * into v_mp;
  return private.manual_payment_json(v_mp);
end;
$$;

-- Back out before anything was submitted. Also releases the hold, so
-- cancel + begin can't be repeated to keep a court held for free.
create function private.cancel_manual_payment(p_payment_id uuid)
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
  if found then perform private.lock_court(v_hold.court_id); end if;
  delete from public.manual_payments
    where id = p_payment_id and customer_user_id = auth.uid() and status = 'awaiting_payment'
      and not exists (select 1 from public.manual_payment_receipts r where r.manual_payment_id = p_payment_id);
  if not found then raise exception 'This payment was already submitted and can no longer be cancelled'; end if;
  delete from public.court_slot_claims where hold_id = v_hold.id and claim_source = 'hold';
  update public.booking_holds set status = 'released' where id = v_hold.id and status = 'active';
end;
$$;

-- The caller's recent QR payments, newest first (survives a lapsed hold).
create function private.list_my_manual_payments()
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_agg(j order by created_at desc), '[]'::jsonb)
  from (select private.manual_payment_json(p) as j, p.created_at from public.manual_payments p
        where p.customer_user_id = auth.uid() order by p.created_at desc limit 20) as recent;
$$;

-- ---------------------------------------------------------------- owner

-- p_expected_received_total is the "received so far" the owner was looking at:
-- a repeated or stale click (double click, second tab) is refused, never counted twice.
create function private.admin_confirm_manual_payment(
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
  perform private.lock_court(v_hold.court_id);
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

  -- Same checks as payment_record_paid (PayMongo): the hours must still be ours.
  perform private.phase3_cleanup_expired_holds(v_hold.court_id);
  select * into v_hold from public.booking_holds where id = v_hold.id for update;
  if v_hold.status <> 'active' and v_hold.starts_at <= clock_timestamp() then
    v_reason := 'booking_time_passed';
  else
    v_reason := private.payment_slot_problem(v_hold);
  end if;

  if v_reason is not null then
    if v_hold.status = 'active' then -- the customer may hold other hours meanwhile
      delete from public.court_slot_claims where hold_id = v_hold.id and claim_source = 'hold';
      update public.booking_holds set status = 'released' where id = v_hold.id;
    end if;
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

  -- The ledger records the price only; any excess is owed back to the customer.
  insert into public.financial_transactions (reference_code, transaction_type,
    reservation_id, amount_php, payment_method, payment_status, note, recorded_by)
  values (private.new_reference('TXN-'), 'court_booking', v_res.id, v_mp.amount_php, p_method, 'paid',
    'QR ' || v_mp.payment_code || ' ref ' || coalesce(v_mp.payer_reference, '-'), v_owner);

  update public.manual_payments set status = 'confirmed', reservation_id = v_res.id,
      received_total_php = v_total, excess_php = v_total - v_mp.amount_php,
      excess_status = case when v_total > v_mp.amount_php then 'to_return' else 'none' end,
      payment_method = p_method, reviewed_by = v_owner, reviewed_at = pg_catalog.now(), updated_at = pg_catalog.now()
    where id = v_mp.id returning * into v_mp;
  return private.manual_payment_json(v_mp);
end;
$$;

create function private.admin_reject_manual_payment(p_payment_id uuid, p_reason text)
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
  perform private.lock_court(v_hold.court_id);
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

  select * into v_hold from public.booking_holds where id = v_mp.hold_id for update;
  if v_hold.status = 'active' then
    delete from public.court_slot_claims where hold_id = v_hold.id and claim_source = 'hold';
    update public.booking_holds set status = 'released' where id = v_hold.id;
  end if;
  return private.manual_payment_json(v_mp);
end;
$$;

-- Records that money owed back (overpayment, rejected partial payment or a
-- payment whose hours were gone) has been returned.
create function private.admin_resolve_manual_reconciliation(p_payment_id uuid, p_note text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_owner uuid := private.require_owner();
  v_note text := pg_catalog.btrim(coalesce(p_note, ''));
  v_mp public.manual_payments%rowtype;
begin
  if pg_catalog.length(v_note) not between 3 and 500 then
    raise exception 'Describe how the money was returned (3 to 500 characters)'; end if;
  update public.manual_payments set excess_status = 'returned', excess_note = v_note,
      resolved_at = pg_catalog.now(), resolution_note = v_note,
      reviewed_by = coalesce(reviewed_by, v_owner), updated_at = pg_catalog.now()
    where id = p_payment_id and excess_status = 'to_return'
    returning * into v_mp;
  if not found then raise exception 'Nothing is waiting to be returned for this payment'; end if;
  return private.manual_payment_json(v_mp);
end;
$$;

create function private.admin_save_qr_account(
  p_id uuid, p_label text, p_account_name text, p_image_path text, p_enabled boolean, p_sort_order integer)
returns public.payment_qr_accounts
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_owner uuid := private.require_owner();
  v_row public.payment_qr_accounts%rowtype;
begin
  if pg_catalog.length(pg_catalog.btrim(coalesce(p_label, ''))) not between 1 and 60
     or pg_catalog.length(coalesce(p_account_name, '')) > 120 then
    raise exception 'Give the account a label (max 60 characters) and a name (max 120)'; end if;
  if not private.storage_object_exists('payment-qr', p_image_path) then
    raise exception 'Upload the QR image first'; end if;

  if p_id is null then
    insert into public.payment_qr_accounts (label, account_name, image_path, enabled, sort_order, updated_by)
    values (pg_catalog.btrim(p_label), nullif(pg_catalog.btrim(p_account_name), ''), p_image_path,
      coalesce(p_enabled, true), coalesce(p_sort_order, 0), v_owner)
    returning * into v_row;
  else
    update public.payment_qr_accounts set label = pg_catalog.btrim(p_label),
        account_name = nullif(pg_catalog.btrim(p_account_name), ''), image_path = p_image_path,
        enabled = coalesce(p_enabled, true), sort_order = coalesce(p_sort_order, 0),
        updated_at = pg_catalog.now(), updated_by = v_owner
      where id = p_id returning * into v_row;
    if not found then raise exception 'QR account not found'; end if;
  end if;

  if (select payment_mode from public.venue_settings where id = 1) = 'manual_qr'
     and not exists (select 1 from public.payment_qr_accounts where enabled) then
    raise exception 'Keep at least one QR account enabled while QR payment is on'; end if;
  return v_row;
end;
$$;

create function private.admin_set_payment_settings(
  p_mode text, p_payment_window_minutes integer, p_verify_window_minutes integer)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  perform private.require_owner();
  if p_mode is null or p_mode not in ('manual_qr', 'paymongo', 'off') then
    raise exception 'Unknown payment mode'; end if;
  if p_payment_window_minutes is null or p_payment_window_minutes not between 5 and 120 then
    raise exception 'Payment window must be 5 to 120 minutes'; end if;
  if p_verify_window_minutes is null or p_verify_window_minutes not between 10 and 1440 then
    raise exception 'Verification window must be 10 to 1440 minutes'; end if;
  if p_mode = 'manual_qr' then
    if not exists (select 1 from public.payment_qr_accounts where enabled) then
      raise exception 'Add at least one QR account before turning on QR payment'; end if;
    if (select nullif(pg_catalog.btrim(policy_text), '') from public.venue_settings where id = 1) is null then
      raise exception 'Write the booking policy before turning on QR payment: customers must accept it'; end if;
  end if;
  update public.venue_settings set payment_mode = p_mode,
      manual_payment_window_minutes = p_payment_window_minutes,
      manual_verify_window_minutes = p_verify_window_minutes, updated_at = pg_catalog.now()
    where id = 1;
end;
$$;

-- ---------------------------------------------------------------- grants + public wrappers

do $grants$
declare
  f text;
  v_customer text[] := array[
    'begin_manual_payment(uuid,uuid,boolean)', 'submit_manual_payment(uuid,text,numeric,text)',
    'cancel_manual_payment(uuid)', 'list_my_manual_payments()',
    'admin_confirm_manual_payment(uuid,numeric,text,numeric)', 'admin_reject_manual_payment(uuid,text)',
    'admin_resolve_manual_reconciliation(uuid,text)',
    'admin_save_qr_account(uuid,text,text,text,boolean,integer)',
    'admin_set_payment_settings(text,integer,integer)'];
begin
  foreach f in array v_customer || array['get_payment_options()'] loop
    execute format('revoke all on function private.%s from public, anon, authenticated', f);
    execute format('grant execute on function private.%s to authenticated', f);
  end loop;
  execute 'grant execute on function private.get_payment_options() to anon';
end
$grants$;

create function public.get_payment_options() returns jsonb
language sql stable security invoker set search_path = ''
as $$ select private.get_payment_options(); $$;
create function public.begin_manual_payment(p_hold_id uuid, p_qr_account_id uuid, p_policy_accepted boolean) returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.begin_manual_payment(p_hold_id, p_qr_account_id, p_policy_accepted); $$;
create function public.submit_manual_payment(p_payment_id uuid, p_payer_reference text, p_reported_amount numeric, p_proof_path text) returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.submit_manual_payment(p_payment_id, p_payer_reference, p_reported_amount, p_proof_path); $$;
create function public.cancel_manual_payment(p_payment_id uuid) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.cancel_manual_payment(p_payment_id); $$;
create function public.list_my_manual_payments() returns jsonb
language sql stable security invoker set search_path = ''
as $$ select private.list_my_manual_payments(); $$;
create function public.admin_confirm_manual_payment(
  p_payment_id uuid, p_received_amount numeric, p_method text, p_expected_received_total numeric) returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.admin_confirm_manual_payment(p_payment_id, p_received_amount, p_method, p_expected_received_total); $$;
create function public.admin_reject_manual_payment(p_payment_id uuid, p_reason text) returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.admin_reject_manual_payment(p_payment_id, p_reason); $$;
create function public.admin_resolve_manual_reconciliation(p_payment_id uuid, p_note text) returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.admin_resolve_manual_reconciliation(p_payment_id, p_note); $$;
create function public.admin_save_qr_account(p_id uuid, p_label text, p_account_name text, p_image_path text, p_enabled boolean, p_sort_order integer)
returns public.payment_qr_accounts
language sql volatile security invoker set search_path = ''
as $$ select private.admin_save_qr_account(p_id, p_label, p_account_name, p_image_path, p_enabled, p_sort_order); $$;
create function public.admin_set_payment_settings(p_mode text, p_payment_window_minutes integer, p_verify_window_minutes integer) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.admin_set_payment_settings(p_mode, p_payment_window_minutes, p_verify_window_minutes); $$;

do $grants$
declare f text;
begin
  foreach f in array array[
    'begin_manual_payment(uuid,uuid,boolean)', 'submit_manual_payment(uuid,text,numeric,text)',
    'cancel_manual_payment(uuid)', 'list_my_manual_payments()',
    'admin_confirm_manual_payment(uuid,numeric,text,numeric)', 'admin_reject_manual_payment(uuid,text)',
    'admin_resolve_manual_reconciliation(uuid,text)',
    'admin_save_qr_account(uuid,text,text,text,boolean,integer)',
    'admin_set_payment_settings(text,integer,integer)', 'get_payment_options()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  execute 'grant execute on function public.get_payment_options() to anon';
end
$grants$;
