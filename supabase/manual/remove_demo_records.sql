-- Removes the records created while verifying the hosted site (names start with "DEMO ").
-- NOT a migration: the CLI never runs files in supabase/manual.
-- Run in Supabase Dashboard -> SQL Editor. It ROLLS BACK by default: check the counts,
-- then change the final ROLLBACK to COMMIT and run it again.
-- Released/expired test holds are left in place; they block nothing.
begin;

create temp table demo_res on commit drop as
  select id from public.court_reservations where customer_name like 'DEMO %';
create temp table demo_prod on commit drop as
  select id from public.paddle_products where name like 'DEMO %';
create temp table demo_ord on commit drop as
  select id from public.paddle_orders where product_id in (select id from demo_prod);

select
  (select count(*) from demo_res) as reservations,
  (select count(*) from demo_ord) as paddle_orders,
  (select count(*) from demo_prod) as paddle_products,
  (select count(*) from public.financial_transactions
    where reservation_id in (select id from demo_res)
       or paddle_order_id in (select id from demo_ord)) as ledger_rows,
  (select count(*) from public.court_closures where note like 'DEMO %') as closures;

delete from public.financial_transactions
  where reservation_id in (select id from demo_res) or paddle_order_id in (select id from demo_ord);
delete from public.court_slot_claims where reservation_id in (select id from demo_res);
delete from public.court_reservations where id in (select id from demo_res);
delete from public.paddle_orders where id in (select id from demo_ord);
delete from public.paddle_products where id in (select id from demo_prod);
delete from public.court_closures where note like 'DEMO %';

rollback; -- change to COMMIT once the counts above match what you expect
