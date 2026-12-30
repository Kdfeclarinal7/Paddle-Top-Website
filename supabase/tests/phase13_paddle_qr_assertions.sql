-- Disposable fixtures for the shared receipt and inventory paths.
begin;
insert into auth.users(id,email) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','player@example.test'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','other@example.test'),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','owner@example.test');
insert into public.owner_admin_users(user_id) values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
update public.venue_settings set paddle_order_hold_hours=48, payment_mode='manual_qr',
  manual_payment_window_minutes=30, manual_verify_window_minutes=600 where id=1;
insert into public.payment_qr_accounts(id,label,image_path) values
 ('11111111-1111-4111-8111-111111111111','Bank','bank.png');
insert into storage.objects(bucket_id,name) values
 ('payment-proofs','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/proof.png');
insert into public.paddle_products(id,name,slug,price_php,stock_quantity,visible) values
 ('22222222-2222-4222-8222-222222222222','Test Paddle','phase13',100,10,true);

set local role authenticated;
do $$
declare
  player uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  owner_id uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  acct uuid := '11111111-1111-4111-8111-111111111111';
  product uuid := '22222222-2222-4222-8222-222222222222';
  request_id uuid := gen_random_uuid();
  proof text := player::text||'/proof.png';
  m jsonb;
  p uuid;
  o uuid;
begin
  if has_function_privilege('anon','public.my_paddle_payment(uuid)','EXECUTE') or
     has_function_privilege('anon','public.create_qr_paddle_order(uuid,integer,text,text,text,uuid,uuid)','EXECUTE')
    then raise exception 'Anonymous access'; end if;
  perform set_config('request.jwt.claim.sub',player::text,true);
  begin
    perform public.create_qr_paddle_order(product,2,'Customer','09000000000',null,gen_random_uuid(),request_id);
    raise exception 'Missing account accepted';
  exception when others then if sqlerrm not like 'QR payment unavailable%' then raise; end if; end;

  m := public.create_qr_paddle_order(product,2,'Customer','09000000000',null,acct,request_id);
  p := (m->>'id')::uuid;
  o := (m#>>'{paddle_order,id}')::uuid;
  if o is null or m->>'status'<>'awaiting_payment' or (m->>'amount_php')::numeric<>200
      or (m#>>'{paddle_order,expires_at}')::timestamptz not between now()+interval '29 minutes' and now()+interval '31 minutes'
      or public.my_paddle_payment(o) is distinct from m or public.list_my_manual_payments()<>'[]'::jsonb
    then raise exception 'Invalid QR checkout %',m; end if;
  if public.create_qr_paddle_order(product,2,'Customer','09000000000',null,acct,request_id) is distinct from m
     or (select stock_quantity from public.paddle_products where id=product)<>8
    then raise exception 'Retry duplicated the sale'; end if;
  begin
    perform public.cancel_manual_payment(p);
    raise exception 'Court cancellation accepted';
  exception when others then if sqlerrm not like '%no longer be cancelled%' then raise; end if; end;
  perform set_config('request.jwt.claim.sub','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',true);
  if public.my_paddle_payment(o) is not null then raise exception 'Payment leak'; end if;
  begin
    perform public.submit_manual_payment(p,'WRONGUSER',200,proof);
    raise exception 'Another customer submitted proof';
  exception when others then if sqlerrm not like '%not found%' then raise; end if; end;
  begin
    perform public.admin_confirm_manual_payment(p,200,'gcash',0);
    raise exception 'Customer confirmed payment';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  begin
    perform public.admin_record_paddle_order_payment(o,'cash');
    raise exception 'Counter payment allowed';
  exception when others then if sqlerrm not like 'Verify the QR%' then raise; end if; end;
  begin
    perform public.admin_update_paddle_order_status(o,'confirmed');
    raise exception 'Unpaid order confirmed';
  exception when others then if sqlerrm not like 'Review this QR%' then raise; end if; end;
  begin
    perform public.admin_confirm_manual_payment(p,200,'bank_transfer',0);
    raise exception 'Confirmed with no receipt';
  exception when others then if sqlerrm not like 'Ask the customer%' then raise; end if; end;
  perform set_config('request.jwt.claim.sub',player::text,true);
  m := public.submit_manual_payment(p,'PADDLEPAY1',150,proof);
  if m->>'status'<>'submitted' or (m#>>'{paddle_order,expires_at}')::timestamptz<now()+interval '599 minutes'
    then raise exception 'Review window missing'; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  m := public.admin_confirm_manual_payment(p,150,'bank_transfer',0);
  if m->>'status'<>'partially_paid' then raise exception 'Expected top-up'; end if;
  begin
    perform public.admin_confirm_manual_payment(p,150,'bank_transfer',0);
    raise exception 'Stale confirmation accepted';
  exception when others then if sqlerrm not like 'This payment changed%' then raise; end if; end;
  perform set_config('request.jwt.claim.sub',player::text,true);
  perform public.submit_manual_payment(p,'PADDLEPAY2',60,proof);
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  m := public.admin_confirm_manual_payment(p,60,'bank_transfer',150);
  if m->>'status'<>'confirmed' or (m->>'excess_php')::numeric<>10 or m->>'excess_status'<>'to_return'
     or m#>>'{paddle_order,payment_status}'<>'paid' or m#>>'{paddle_order,expires_at}' is not null
     then raise exception 'Invalid paid order %',m; end if;
  begin
    perform public.admin_confirm_manual_payment(p,60,'bank_transfer',150);
    raise exception 'Duplicate confirmation accepted';
  exception when others then if sqlerrm not like 'This payment is already%' then raise; end if; end;
  if (select count(*) from public.financial_transactions where paddle_order_id=o)<>1
    or (select amount_php from public.financial_transactions where paddle_order_id=o)<>200
    then raise exception 'Ledger mismatch'; end if;
  perform public.admin_update_paddle_order_status(o,'ready_for_pickup');
  perform public.admin_update_paddle_order_status(o,'completed');

  perform set_config('request.jwt.claim.sub',player::text,true);
  m := public.create_qr_paddle_order(product,1,'Customer','09000000000',null,acct,gen_random_uuid());
  p := (m->>'id')::uuid;
  begin
    perform public.submit_manual_payment(p,'PADDLEPAY1',100,proof);
    raise exception 'Reference reuse accepted';
  exception when others then if sqlerrm not like '%already been submitted%' then raise; end if; end;
  perform public.submit_manual_payment(p,'PADDLEPAY3',100,proof);
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.admin_reject_manual_payment(p,'No transfer received');
  if (select stock_quantity from public.paddle_products where id=product)<>8
    then raise exception 'Reject did not restore stock'; end if;
  perform set_config('request.jwt.claim.sub',player::text,true);
  m := public.create_qr_paddle_order(product,1,'Customer','09000000000',null,acct,gen_random_uuid());
  perform set_config('test.qr_payment',m->>'id',true);
  perform set_config('test.qr_order',m#>>'{paddle_order,id}',true);
end;
$$;

reset role;
update public.paddle_orders set expires_at=now()-interval '1 minute' where id=current_setting('test.qr_order')::uuid;
set local role authenticated;
do $$
declare
  p uuid := current_setting('test.qr_payment')::uuid;
  o uuid := current_setting('test.qr_order')::uuid;
  m jsonb;
begin
  perform set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true);
  if public.my_paddle_payment(o)->>'status'<>'expired' then raise exception 'Expired QR still payable'; end if;
  perform public.submit_manual_payment(p,'LATEPADDLE1',100,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/proof.png');
  perform set_config('request.jwt.claim.sub','cccccccc-cccc-4ccc-8ccc-cccccccccccc',true);
  m := public.admin_confirm_manual_payment(p,100,'gcash',0);
  perform public.release_expired_paddle_orders();
  if m->>'status'<>'needs_reconciliation' or m->>'excess_status'<>'to_return'
     or (m->>'excess_php')::numeric<>100 or exists(select from public.financial_transactions where paddle_order_id=o)
     or (select stock_quantity from public.paddle_products where slug='phase13')<>8
    then raise exception 'Unsafe late payment %',m; end if;
end;
$$;

-- Color variants reuse the stock ledger for pickup and manual QR.
set local role authenticated;
do $$
declare
  owner_id uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  player uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  payload jsonb := '{"name":"Ace","price_php":300,"visible":true,"color_name":"Blue","color_hex":"#0011ff","stock_delta":2,"specifications":{}}';
  blue uuid;
  red uuid;
  receipt jsonb;
begin
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  blue := (public.admin_save_paddle_color(null,payload)->>'id')::uuid;
  red := (public.admin_save_paddle_color(null,payload || jsonb_build_object(
    'link_id',blue,'color_name','Red','color_hex','#ff0011','price_override',450))->>'id')::uuid;
  begin
    perform public.admin_save_paddle_color(null,payload || jsonb_build_object('link_id',blue));
    raise exception 'Duplicate accepted';
  exception when others then if sqlerrm not like '%already has that color%' then raise; end if; end;
  perform set_config('request.jwt.claim.sub',player::text,true);
  receipt := public.create_paddle_order(red,1,'Customer','09000000000',null);
  if receipt->>'purchased_name' is distinct from 'Ace — Red' or (receipt->>'total_price_php')::numeric<>450
    then raise exception 'Wrong variant %',receipt; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.admin_update_paddle_order_status((receipt->>'id')::uuid,'cancelled');
  perform set_config('request.jwt.claim.sub',player::text,true);
  receipt := public.create_qr_paddle_order(blue,1,'Customer','09000000000',null,
    '11111111-1111-4111-8111-111111111111',gen_random_uuid());
  if receipt#>>'{paddle_order,product_name}' is distinct from 'Ace — Blue'
    or (select stock_quantity from public.paddle_products where id=blue)<>1
    or (select stock_quantity from public.paddle_products where id=red)<>2
    then raise exception 'Color inventory leaked %',receipt; end if;
end;
$$;
do $$
declare
  saved jsonb;
  d jsonb := '{"name":"Test","color_name":"Ocean","color_hex":"#1277ff","price_php":990,"visible":true,"specifications":{"weight":"6oz"}}';
  original uuid;
  sibling uuid;
begin
  perform set_config('request.jwt.claim.sub','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',true);
  begin
    perform public.admin_save_paddle_color(null,d);
    raise exception 'unauthorized accepted';
  exception when others then if sqlerrm='unauthorized accepted' then raise; end if; end;
  perform set_config('request.jwt.claim.sub','cccccccc-cccc-4ccc-8ccc-cccccccccccc',true);
  original := (public.admin_save_paddle_product(null,d)->>'id')::uuid;
  sibling := (public.admin_save_paddle_product(null,d)->>'id')::uuid;
  perform public.admin_adjust_paddle_stock(original,3);
  perform public.admin_adjust_paddle_stock(sibling,5);
  saved := public.admin_save_paddle_color(original,d);
  perform public.admin_save_paddle_color(sibling,d || jsonb_build_object('link_id',original,'color_name','Gold','price_override',1490,'default_color',true));
  perform public.admin_save_paddle_color(original,d || jsonb_build_object('family_id',saved->>'family_id','price_php',1250,'name','Pro','specifications',jsonb_build_object('weight','7oz')));
  if not exists(select from public.paddle_products where id=sibling and stock_quantity=5 and price_php=1490 and model_price=1250 and name='Pro — Gold' and specifications->>'weight'='7oz' and default_color) then raise exception 'link failed'; end if;
  if not exists(select from public.paddle_products where id=original and stock_quantity=3 and price_php=1250 and not default_color) then raise exception 'original failed'; end if;
end;
$$;
rollback;
