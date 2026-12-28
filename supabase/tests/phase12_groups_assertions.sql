-- Disposable fixtures. No writes survive the test.
begin;
insert into auth.users(id,email) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','player@example.test'),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','owner@example.test');
insert into public.owner_admin_users(user_id) values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
update public.venue_settings set opening_time='08:00', closing_time='24:00',
 hourly_rate_php=200, hold_duration_minutes=10,payment_mode='manual_qr' where id=1;
insert into public.venue_rate_periods(start_time,end_time,hourly_rate_php) values
 ('08:00','18:00',200),('18:00','24:00',300);
insert into public.payment_qr_accounts(id,label,image_path) values
 ('11111111-1111-4111-8111-111111111111','Bank','bank.png');
insert into storage.objects(bucket_id,name) values
 ('payment-proofs','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/proof.png');
insert into public.paddle_products(name,slug,price_php,visible) values ('Draft','draft-12',100,false);

set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
do $$
declare
  d date := current_date+3;
  items jsonb := '[
    {"court_id":"court-4","start_time":"23:00","end_time":"24:00"},
    {"court_id":"court-1","start_time":"17:00","end_time":"19:00"},
    {"court_id":"court-3","start_time":"18:00","end_time":"19:00"},
    {"court_id":"court-2","start_time":"08:00","end_time":"09:00"}]';
  h jsonb;
  child uuid;
  acct uuid := '11111111-1111-4111-8111-111111111111';
  p uuid;
begin
  if has_function_privilege('anon','public.create_booking_group(date,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','private.insert_hold_line(uuid,text,date,time,time)','EXECUTE') then
    raise exception 'unsafe hold permissions'; end if;
  begin
    perform public.admin_set_paddle_visibility(gen_random_uuid(),true);
    raise exception 'Customer could publish';
  exception when insufficient_privilege then null; end;
  begin
    perform public.create_booking_group(d,(items - 2) || (items->0));
    raise exception 'Repeated court accepted';
  exception when others then if sqlerrm not like '%repeated%' then raise; end if; end;
  h := public.create_booking_group(d,items);
  if (h->>'total_price_php')::numeric is distinct from 1300
     or jsonb_array_length(public.get_active_booking_hold()->'court_items') is distinct from 4 then
    raise exception 'Bad group total or restore: %',h; end if;
  select id into strict child from public.booking_holds where parent_hold_id=(h->>'id')::uuid and court_id='court-2';
  if public.release_booking_hold(child)->>'status' <> 'not_found' then raise exception 'Split release'; end if;
  begin
    perform public.begin_manual_payment(child,acct,true);
    raise exception 'Split payment';
  exception when others then if sqlerrm <> 'Hold not found' then raise; end if; end;
  perform public.release_booking_hold((h->>'id')::uuid);
  h := public.create_booking_group(d,items);
  p := (public.begin_manual_payment((h->>'id')::uuid,acct,true)->>'id')::uuid;
  perform public.cancel_manual_payment(p);
  h := public.create_booking_group(d,items);
  p := (public.begin_manual_payment((h->>'id')::uuid,acct,true)->>'id')::uuid;
  if (public.submit_manual_payment(p,'QR1200',1300,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/proof.png')->>'amount_php')::numeric
      is distinct from 1300 then raise exception 'Incorrect combined QR amount'; end if;
  if (select count(distinct expires_at) from public.booking_holds where status='active') <> 1 then
    raise exception 'Deadlines differ'; end if;
  perform set_config('test.payment',p::text,true);
  perform set_config('test.cart',items::text,true);
end $$;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
do $$
declare
  p uuid := current_setting('test.payment')::uuid;
  result jsonb;
  draft uuid := (select id from public.paddle_products where slug='draft-12');
begin
  perform public.admin_set_paddle_visibility(draft,true);
  if not (select visible from public.paddle_products where id=draft) then raise exception 'Publish failed'; end if;
  perform public.admin_set_paddle_visibility(draft,false);
  result := public.admin_confirm_manual_payment(p,500,'gcash',0);
  if result->>'status' <> 'partially_paid' or exists(select 1 from public.court_reservations) then
    raise exception 'Partial payment converted group'; end if;
  result := public.admin_confirm_manual_payment(p,800,'gcash',500);
  if result->>'status' is distinct from 'confirmed'
     or (select count(*) from public.court_reservations where booking_reference=result->>'reservation_reference')<>4
     or (select sum(amount_php) from public.financial_transactions) is distinct from 1300::numeric then
    raise exception 'Incorrect group settlement %',result; end if;
  begin
    perform public.admin_confirm_manual_payment(p,1300,'gcash',1300);
    raise exception 'Duplicate settlement';
  exception when others then if sqlerrm not like 'This payment is already%' then raise; end if; end;
end $$;
reset role;
do $$ begin
  if (select count(*) from public.court_slot_claims where claim_source='reservation')<>5 then
    raise exception 'Incorrect converted claims'; end if;
end $$;
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
do $$
declare items jsonb := current_setting('test.cart')::jsonb; h jsonb; p uuid;
begin
  begin
    perform public.create_booking_group(current_date+3,
      '[{"court_id":"court-1","start_time":"08:00","end_time":"09:00"}]'::jsonb || (items->0));
    raise exception 'Group despite conflict';
  exception when others then if sqlerrm not like '%no longer available%' then raise; end if; end;
  if public.get_active_booking_hold() is not null then raise exception 'Left partial hold'; end if;
  h := public.create_booking_group(current_date+4,items);
  p := (public.begin_manual_payment((h->>'id')::uuid,'11111111-1111-4111-8111-111111111111',true)->>'id')::uuid;
  perform set_config('test.late',p::text,true);
end $$;
reset role;
update public.booking_holds set created_at=now()-interval '1 hour', expires_at=now()-interval '1 minute' where status='active';
set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
do $$
declare d timestamptz := (current_date+4+time '18:00') at time zone 'Asia/Manila'; v jsonb;
begin
  perform public.admin_create_closure('single_court','court-3',d,d+interval '1 hour','Rain',null);
  v := public.admin_confirm_manual_payment(current_setting('test.late')::uuid,1300,'gcash',0);
  if v->>'status' is distinct from 'needs_reconciliation' or (v->>'excess_php')::numeric is distinct from 1300
     or (select count(*) from public.court_reservations)<>4
     or (select sum(amount_php) from public.financial_transactions)<>1300 then
    raise exception 'Late payment partially booked or counted'; end if;
end $$;
reset role;
do $$ begin
  if exists(select 1 from public.court_slot_claims where claim_source='hold') then raise exception 'Orphan claim'; end if;
end $$;
rollback;
