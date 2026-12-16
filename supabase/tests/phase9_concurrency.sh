#!/usr/bin/env bash
# Two real concurrent transactions, in a throwaway database:
#  two players accept the same pasalo code at once -> exactly one gets the booking
set -euo pipefail
: "${PG_CONTAINER:?set PG_CONTAINER to the disposable PostgreSQL service container}"
psql_db() { docker exec -i "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d "$1"; }
LOG_DIR="$(mktemp -d)"

psql_db postgres <<'SQL'
create database phase9_race template postgres;
SQL

psql_db phase9_race <<'SQL'
insert into auth.users (id, email, raw_user_meta_data) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a@example.test', '{"full_name":"Ana"}'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'b@example.test', '{"full_name":"Ben"}'),
 ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'd@example.test', '{"full_name":"Dee"}');
insert into public.court_reservations (id, reference_code, court_id, customer_user_id, customer_name,
  starts_at, ends_at, origin, status, payment_status, hourly_rate_php, total_price_php)
values ('11111111-1111-4111-8111-111111111111', 'PT-RACE', 'court-1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Ana',
  date_trunc('hour', now()) + interval '3 days', date_trunc('hour', now()) + interval '3 days 1 hour',
  'online', 'confirmed', 'paid', 300, 300);
-- Known code, so both sessions can use it.
insert into public.reservation_transfers (reservation_id, from_user_id, from_name, token_hash, expires_at)
values ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Ana',
  private.transfer_token_hash('RACE-CODE-0000-0001'), now() + interval '2 days');
SQL

( psql_db phase9_race > "$LOG_DIR/a.log" 2>&1 <<'SQL'
begin;
set local role authenticated;
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
select public.accept_reservation_transfer('RACE-CODE-0000-0001');
select pg_sleep(2);
commit;
SQL
) &
a_pid=$!
sleep 0.5
set +e
psql_db phase9_race > "$LOG_DIR/b.log" 2>&1 <<'SQL'
begin;
set local role authenticated;
set local request.jwt.claim.sub = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
select public.accept_reservation_transfer('RACE-CODE-0000-0001');
commit;
SQL
b_code=$?
wait "$a_pid"; a_code=$?
set -e
if [[ $a_code -ne 0 || $b_code -eq 0 ]]; then
  echo "Expected only the first accept to win; got A=$a_code B=$b_code"; cat "$LOG_DIR/a.log" "$LOG_DIR/b.log"; exit 1
fi

psql_db phase9_race <<'SQL'
do $test$
begin
  if (select customer_user_id from public.court_reservations where reference_code = 'PT-RACE')
       <> 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
     or (select count(*) from public.reservation_transfers where status = 'accepted') <> 1
  then raise exception 'Concurrent pasalo accept handed the booking over twice'; end if;
end
$test$;
SQL

psql_db postgres <<'SQL'
drop database phase9_race;
SQL
echo "Phase 9 concurrency checks passed"
