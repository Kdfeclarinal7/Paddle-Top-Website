#!/usr/bin/env bash
set -euo pipefail
: "${PG_CONTAINER:?set PG_CONTAINER to the disposable PostgreSQL service container}"

psql_db() {
  docker exec -i "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d "$1"
}

# Concurrent clients need committed fixtures in their own throwaway database.
# CI tears down this database with the container, without touching Supabase.
psql_db postgres <<'SQL'
create database phase13_race template postgres;
SQL

psql_db phase13_race <<'SQL'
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

insert into public.owner_admin_users(user_id) values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
set local role authenticated;
set local request.jwt.claim.sub='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select public.submit_manual_payment(
  (public.create_qr_paddle_order('22222222-2222-4222-8222-222222222222',1,'Buyer','09000000000',null,
    '11111111-1111-4111-8111-111111111111',gen_random_uuid())->>'id')::uuid,
  'PADDLE13',100,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/proof.png');
commit;
SQL

(
psql_db phase13_race <<'SQL'
begin;
set local role authenticated;
set local request.jwt.claim.sub='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select public.admin_confirm_manual_payment((select id from public.manual_payments where payer_reference='PADDLE13'),100,'gcash',0);
select pg_sleep(1);
commit;
SQL
) >/tmp/qr13-first.log 2>&1 &
pid=$!
sleep 0.2
set +e
psql_db phase13_race >/tmp/qr13-second.log 2>&1 <<'SQL'
begin;
set local role authenticated;
set local request.jwt.claim.sub='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
select public.admin_confirm_manual_payment((select id from public.manual_payments where payer_reference='PADDLE13'),100,'gcash',0);
commit;
SQL
second=$?
wait "$pid"
first=$?
set -e
if [[ "$first" == "$second" ]] || ! grep -q 'already confirmed' /tmp/qr13-{first,second}.log; then
  cat /tmp/qr13-{first,second}.log
  exit 1
fi

psql_db phase13_race <<'SQL'
do $$
begin
  if (select count(*) from public.financial_transactions t join public.manual_payments m
      on t.paddle_order_id=m.paddle_order_id where m.payer_reference='PADDLE13'
      and t.payment_status='paid' and t.amount_php=100)<>1
    or (select stock_quantity from public.paddle_products where slug='phase13')<>9
  then raise exception 'Concurrent QR review duplicated or lost a sale'; end if;
end;
$$;
SQL
echo "Concurrent paddle payment verification passed"
