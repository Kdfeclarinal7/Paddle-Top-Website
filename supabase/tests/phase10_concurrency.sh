#!/usr/bin/env bash
# Two real concurrent transactions, in a throwaway database:
#  the owner confirms and rejects the same QR payment at once -> exactly one wins
set -euo pipefail
: "${PG_CONTAINER:?set PG_CONTAINER to the disposable PostgreSQL service container}"
psql_db() { docker exec -i "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d "$1"; }
LOG_DIR="$(mktemp -d)"

psql_db postgres <<'SQL'
create database phase10_race template postgres;
SQL

psql_db phase10_race <<'SQL'
insert into auth.users (id, email) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a@example.test'),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'owner@example.test');
insert into public.owner_admin_users(user_id) values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
update public.venue_settings set hourly_rate_php = 300, opening_time = '08:00', closing_time = '24:00',
  hold_duration_minutes = 10 where id = 1;
insert into public.booking_holds (id, customer_user_id, court_id, starts_at, ends_at, hourly_rate_php, total_price_php, expires_at)
values ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'court-1',
  date_trunc('hour', now()) + interval '3 days', date_trunc('hour', now()) + interval '3 days 1 hour',
  300, 300, now() + interval '1 hour');
insert into public.court_slot_claims (court_id, slot_start_at, claim_source, hold_id)
values ('court-1', date_trunc('hour', now()) + interval '3 days', 'hold', '11111111-1111-4111-8111-111111111111');
insert into public.payment_qr_accounts (id, label, image_path)
values ('22222222-2222-4222-8222-222222222222', 'GCash', 'gcash.png');
insert into public.manual_payments (id, hold_id, customer_user_id, customer_name, amount_php, payment_code, qr_account_id,
  status, policy_accepted_at, policy_text_snapshot)
values ('33333333-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Ana', 300, 'PT-RACE', '22222222-2222-4222-8222-222222222222',
  'submitted', now(), 'No refunds.');
SQL

( psql_db phase10_race > "$LOG_DIR/a.log" 2>&1 <<'SQL'
begin;
set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select public.admin_confirm_manual_payment('33333333-3333-4333-8333-333333333333', 300, 'gcash', 0);
select pg_sleep(2);
commit;
SQL
) &
a_pid=$!
sleep 0.5
set +e
psql_db phase10_race > "$LOG_DIR/b.log" 2>&1 <<'SQL'
begin;
set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select public.admin_reject_manual_payment('33333333-3333-4333-8333-333333333333', 'Racing reject');
commit;
SQL
b_code=$?
wait "$a_pid"; a_code=$?
set -e
if [[ $a_code -ne 0 || $b_code -eq 0 ]]; then
  echo "Expected the confirm to win and the reject to fail; got A=$a_code B=$b_code"
  cat "$LOG_DIR/a.log" "$LOG_DIR/b.log"; exit 1
fi

psql_db phase10_race <<'SQL'
do $test$
begin
  if (select status from public.manual_payments) <> 'confirmed'
     or (select status from public.booking_holds) <> 'converted'
     or (select count(*) from public.court_reservations) <> 1
     or (select count(*) from public.court_slot_claims where reservation_id is not null) <> 1
  then raise exception 'Concurrent confirm/reject left an inconsistent payment'; end if;
end
$test$;
SQL

psql_db postgres <<'SQL'
drop database phase10_race;
SQL
echo "Phase 10 concurrency checks passed"
