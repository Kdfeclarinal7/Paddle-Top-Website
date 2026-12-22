-- Disposable DB with the storage fixture from run_sql_tests.sh only.
begin;
insert into auth.users(id, email) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'customer@example.test'),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'owner@example.test');
insert into public.owner_admin_users(user_id) values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
update public.venue_settings set hourly_rate_php = 300, opening_time = '08:00',
  closing_time = '12:00', hold_duration_minutes = 10 where id = 1;
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
do $$
begin
  insert into storage.objects(bucket_id,name)
    values ('paddle-photos','11111111-1111-4111-8111-111111111111/detail');
  raise exception 'A customer could upload a product image';
exception when insufficient_privilege then null;
end $$;

set local request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
do $$
declare
  photo text := '11111111-1111-4111-8111-111111111111';
  product jsonb := jsonb_build_object('name','Photo test','photo_id',photo);
  saved jsonb;
  affected int;
  d timestamptz := ((now() at time zone 'Asia/Manila')::date + 1 + time '08:00') at time zone 'Asia/Manila';
  ending jsonb;
begin
  insert into storage.objects(bucket_id,name) values ('paddle-photos', photo || '/detail');
  begin
    perform public.admin_save_paddle_product(null,product);
    raise exception 'Accepted photo without thumbnail';
  exception when others then
    if sqlerrm not like 'Photo upload incomplete%' then raise; end if;
  end;
  insert into storage.objects(bucket_id,name) values ('paddle-photos', photo || '/thumb');
  saved := public.admin_save_paddle_product(null,product);
  if saved->>'photo_id' is distinct from photo then raise exception 'Photo was lost'; end if;
  delete from storage.objects where bucket_id = 'paddle-photos';
  if found then raise exception 'Removed a referenced image'; end if;
  begin
    perform public.admin_save_paddle_product((saved->>'id')::uuid,
      '{"name":"Outdated","photo_id":null,"previous_photo_id":null}');
    raise exception 'Stale edit replaced image';
  exception when others then
    if sqlerrm not like 'The photo changed%' then raise; end if;
  end;
  saved := public.admin_save_paddle_product((saved->>'id')::uuid,
    jsonb_build_object('name','Link','photo_id',null,'previous_photo_id',photo,'image_url','https://example.test/p.jpg'));
  if saved->>'photo_id' is not null or saved->>'image_url' is distinct from 'https://example.test/p.jpg' then
    raise exception 'Could not switch to link'; end if;
  delete from storage.objects where bucket_id = 'paddle-photos';
  get diagnostics affected = row_count;
  if affected <> 2 then raise exception 'Could not clean up both images'; end if;

  perform public.admin_create_closure('single_court','court-1',d,d+interval '1 hour','Maintenance','private staff note');
  perform public.admin_create_closure('all_courts',null,d+interval '1 hour',d+interval '2 hours','Other','Holiday morning');
  ending := public.admin_create_closure('all_courts',null,d+interval '2 hours',d+interval '3 hours','Maintenance',null);
  perform public.admin_end_closure((ending->'closure'->>'id')::uuid);
end $$;

reset request.jwt.claim.sub;
set local role anon;
do $$
declare
  result jsonb := public.get_court_availability((now() at time zone 'Asia/Manila')::date + 1);
  c jsonb;
begin
  if jsonb_array_length(result->'courts') < 2 or result::text like '%private staff note%' then
    raise exception 'Missing courts or exposed staff note'; end if;
  for c in select jsonb_array_elements(result->'courts') loop
    if c->>'court_id' = 'court-1' then
      if c#>>'{slots,0,status}' is distinct from 'closed' or c#>>'{slots,0,closure_reason}' is distinct from 'Maintenance' then
        raise exception 'Missing court closure'; end if;
    elsif c#>>'{slots,0,status}' is distinct from 'available' then raise exception 'Wrong court closed'; end if;
    if c#>>'{slots,1,status}' is distinct from 'closed' or c#>>'{slots,1,closure_reason}' is distinct from 'Holiday morning'
       or c#>>'{slots,2,status}' is distinct from 'available' or c#>>'{slots,2,closure_reason}' is not null then
      raise exception 'Venue closure or reopening failed'; end if;
  end loop;
end $$;
rollback;
