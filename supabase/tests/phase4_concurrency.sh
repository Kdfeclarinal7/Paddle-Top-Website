#!/usr/bin/env bash
# Two real concurrent transactions per scenario, in a throwaway database:
#  1. owner walk-in vs customer hold for the same court hour -> exactly one wins
#  2. two customers ordering the last paddle in stock        -> exactly one wins
#  3. two cleanups expiring the same abandoned paddle order  -> stock restored once
set -euo pipefail
: "${PG_CONTAINER:?set PG_CONTAINER to the disposable PostgreSQL service container}"
psql_db() { docker exec -i "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d "$1"; }
LOG_DIR="$(mktemp -d)"

psql_db postgres <<'SQL'
create database phase4_race template postgres;
SQL

psql_db phase4_race <<'SQL'
begin;
insert into auth.users (id, email) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a@example.test'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'b@example.test'),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'owner@example.test');
insert into public.owner_admin_users(user_id) values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
update public.venue_settings set hourly_rate_php=500, opening_time='08:00',
  closing_time='12:00', hold_duration_minutes=5, paddle_order_hold_hours=24 where id=1;
insert into public.paddle_products(slug, name, price_php, stock_quantity, visible)
  values ('race-paddle', 'Race Paddle', 1000, 1, true);
commit;
SQL

# race <sql-a> <sql-b>: A sleeps inside its transaction so B must wait on it.
race() {
  ( psql_db phase4_race > "$LOG_DIR/a.log" 2>&1 <<SQL
begin;
set local role authenticated;
$1
select pg_sleep(2);
commit;
SQL
  ) &
  local a_pid=$!
  sleep 0.5
  set +e
  psql_db phase4_race > "$LOG_DIR/b.log" 2>&1 <<SQL
begin;
set local role authenticated;
$2
commit;
SQL
  local b_code=$?
  wait "$a_pid"; local a_code=$?
  set -e
  if ! { [[ $a_code -eq 0 && $b_code -ne 0 ]] || [[ $a_code -ne 0 && $b_code -eq 0 ]]; }; then
    echo "Expected exactly one winner; got A=$a_code B=$b_code"; cat "$LOG_DIR/a.log" "$LOG_DIR/b.log"; exit 1
  fi
}

race "set local request.jwt.claim.sub='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
select public.admin_create_walk_in('court-1','2035-01-02','09:00','11:00','Walk-in',null,'cash',null);" \
     "set local request.jwt.claim.sub='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select public.create_booking_hold('court-1','2035-01-02','10:00','11:00');"

race "set local request.jwt.claim.sub='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select public.create_paddle_order((select id from public.paddle_products where slug='race-paddle'),1,'A','0917',null);" \
     "set local request.jwt.claim.sub='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
select public.create_paddle_order((select id from public.paddle_products where slug='race-paddle'),1,'B','0918',null);"

psql_db phase4_race <<'SQL'
do $test$
begin
  if exists (select 1 from public.court_slot_claims group by court_id, slot_start_at having count(*) > 1)
     or (select count(*) from public.court_slot_claims
         where court_id='court-1' and slot_start_at = timestamp '2035-01-02 10:00' at time zone 'Asia/Manila') <> 1
  then raise exception 'Walk-in/hold race double-booked'; end if;
  if (select stock_quantity from public.paddle_products where slug='race-paddle') <> 0
     or (select count(*) from public.paddle_orders) <> 1
  then raise exception 'Paddle race oversold'; end if;
end
$test$;
update public.paddle_orders set expires_at = now() - interval '1 minute';
SQL

# Both cleanups succeed; the row lock makes the second see the order already cancelled.
( psql_db phase4_race > "$LOG_DIR/a.log" 2>&1 <<'SQL'
begin;
select public.release_expired_paddle_orders();
select pg_sleep(2);
commit;
SQL
) &
a_pid=$!
sleep 0.5
psql_db phase4_race > "$LOG_DIR/b.log" 2>&1 <<'SQL' || { cat "$LOG_DIR/b.log"; exit 1; }
select public.release_expired_paddle_orders();
SQL
wait "$a_pid" || { cat "$LOG_DIR/a.log"; exit 1; }

psql_db phase4_race <<'SQL'
do $test$
begin
  if (select stock_quantity from public.paddle_products where slug='race-paddle') <> 1
     or (select count(*) from public.paddle_orders where cancelled_reason = 'expired') <> 1
     or (select count(*) from public.financial_transactions where payment_status = 'pending') <> 0
  then raise exception 'Concurrent expiry restored stock more than once'; end if;
  raise notice 'Phase 4 concurrency checks passed';
end
$test$;
SQL
