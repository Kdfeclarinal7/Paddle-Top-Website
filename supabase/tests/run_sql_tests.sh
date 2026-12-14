#!/usr/bin/env bash
# Applies every migration to a DISPOSABLE PostgreSQL 17 container with a
# minimal Supabase Auth fixture, then runs all SQL assertion files and the
# concurrency checks. Used by CI and locally:
#   docker run -d --name pt-test -e POSTGRES_PASSWORD=test postgres:17-alpine
#   PG_CONTAINER=pt-test bash supabase/tests/run_sql_tests.sh
# Never point this at a hosted Supabase database.
set -euo pipefail
: "${PG_CONTAINER:?set PG_CONTAINER to the disposable PostgreSQL container}"
cd "$(dirname "$0")/../.."

psql_run() { docker exec -i "$PG_CONTAINER" psql -q -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }

psql_run <<'SQL'
create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
create function auth.uid()
returns uuid language sql stable
as 'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
-- Mirrors Supabase: service_role gets full table access by default.
alter default privileges in schema public grant all on tables to service_role;
SQL

for f in supabase/migrations/*.sql supabase/tests/*_assertions.sql; do
  echo "== $f"
  psql_run < "$f" > /dev/null
done

for f in supabase/tests/*_concurrency.sh; do
  echo "== $f"
  bash "$f"
done
echo "All SQL checks passed"
