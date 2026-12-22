-- Product images are public assets. Owner-only writes are isolated from payment buckets.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('paddle-photos', 'paddle-photos', true, 5242880,
        array['image/jpeg','image/png','image/webp']);

alter table public.paddle_products
  add column photo_id uuid,
  add constraint paddle_one_photo_source check (photo_id is null or image_url is null);

create policy "paddle photos owner insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'paddle-photos' and (select private.is_current_user_owner())
    and name ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/(thumb|detail)$');
create policy "paddle photos owner select" on storage.objects for select to authenticated
  using (bucket_id = 'paddle-photos' and (select private.is_current_user_owner()));
-- Including hidden and archived products. A lost save response must never
-- allow a cleanup request to remove files that were actually committed.
create policy "paddle photos owner remove unused" on storage.objects for delete to authenticated
  using (bucket_id = 'paddle-photos' and (select private.is_current_user_owner())
    and not exists (
      select 1 from public.paddle_products p
      where p.photo_id::text = split_part(storage.objects.name, '/', 1)
        or p.image_url like '%/paddle-photos/' || split_part(storage.objects.name, '/', 1) || '/%'
    ));

create or replace function private.admin_save_paddle_product(p_id uuid, p_data jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_name text := pg_catalog.btrim(coalesce(p_data->>'name', ''));
  v_price numeric(12, 2) := nullif(p_data->>'price_php', '')::numeric;
  v_visible boolean := coalesce((p_data->>'visible')::boolean, false);
  v_featured boolean := coalesce((p_data->>'featured')::boolean, false);
  v_slug text;
  v_photo uuid;
  v_row public.paddle_products%rowtype;
begin
  perform private.require_owner();
  if p_data is null or pg_catalog.jsonb_typeof(p_data) <> 'object' then
    raise exception 'Product data is required'; end if;
  if v_name = '' or pg_catalog.length(v_name) > 120 then
    raise exception 'Product name is required (max 120 characters)'; end if;
  if v_price is not null and (v_price < 0 or v_price > 1000000) then
    raise exception 'Price must be between 0 and 1,000,000'; end if;
  if v_visible and v_price is null then
    raise exception 'Set a price before publishing'; end if;
  if pg_catalog.length(coalesce(p_data->>'series', '')) > 60
     or pg_catalog.length(coalesce(p_data->>'tagline', '')) > 200
     or pg_catalog.length(coalesce(p_data->>'short_description', '')) > 500
     or pg_catalog.length(coalesce(p_data->>'description', '')) > 5000
     or pg_catalog.length(coalesce(p_data->>'image_url', '')) > 2000 then
    raise exception 'One or more text fields are too long'; end if;
  if coalesce(pg_catalog.jsonb_typeof(p_data->'specifications'), 'object') <> 'object'
     or coalesce(pg_catalog.jsonb_typeof(p_data->'theme_color'), 'object') <> 'object' then
    raise exception 'Specifications and theme colors must be objects'; end if;

  -- Do not let a stale edit restore a photo that another owner replaced.
  if p_id is not null then
    select * into v_row from public.paddle_products
      where id = p_id and archived_at is null for update;
    if not found then raise exception 'Product not found or archived'; end if;
    if p_data ? 'previous_photo_id' and v_row.photo_id is distinct from
       (p_data->>'previous_photo_id')::uuid then
      raise exception 'The photo changed. Refresh the inventory before editing.'; end if;
  end if;
  v_photo := case when p_data ? 'photo_id' then (p_data->>'photo_id')::uuid
                  when nullif(p_data->>'image_url','') is null then v_row.photo_id end;
  if v_photo is not null and v_photo is distinct from v_row.photo_id and
     (not private.storage_object_exists('paddle-photos', v_photo::text || '/detail')
      or not private.storage_object_exists('paddle-photos', v_photo::text || '/thumb')) then
    raise exception 'Photo upload incomplete. Please select the photo again.'; end if;

  if p_id is null then
    v_slug := pg_catalog.btrim(pg_catalog.regexp_replace(
      pg_catalog.lower(v_name), '[^a-z0-9]+', '-', 'g'), '-');
    if v_slug = '' then v_slug := 'paddle'; end if;
    if exists (select 1 from public.paddle_products where slug = v_slug) then
      v_slug := v_slug || '-' || pg_catalog.lower(pg_catalog.substr(
        pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 6));
    end if;
    insert into public.paddle_products (slug, name, series, tagline, short_description,
      description, price_php, visible, featured, specifications, theme_color, image_url, photo_id)
    values (v_slug, v_name, nullif(p_data->>'series', ''), nullif(p_data->>'tagline', ''),
      nullif(p_data->>'short_description', ''), nullif(p_data->>'description', ''),
      v_price, v_visible, v_featured,
      coalesce(p_data->'specifications', '{}'::jsonb), coalesce(p_data->'theme_color', '{}'::jsonb),
      nullif(pg_catalog.btrim(p_data->>'image_url'), ''), v_photo)
    returning * into v_row;
  else
    update public.paddle_products set
      name = v_name, series = nullif(p_data->>'series', ''),
      tagline = nullif(p_data->>'tagline', ''),
      short_description = nullif(p_data->>'short_description', ''),
      description = nullif(p_data->>'description', ''),
      price_php = v_price, visible = v_visible, featured = v_featured,
      specifications = coalesce(p_data->'specifications', specifications),
      theme_color = coalesce(p_data->'theme_color', theme_color),
      photo_id = v_photo,
      image_url = nullif(pg_catalog.btrim(p_data->>'image_url'), ''),
      updated_at = pg_catalog.now()
    where id = p_id and archived_at is null
    returning * into v_row;
    if not found then raise exception 'Product not found or archived'; end if;
  end if;
  return pg_catalog.to_jsonb(v_row);
end;
$$;

create or replace function private.phase3_get_court_availability(p_date date)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_settings public.venue_settings%rowtype;
  v_court record;
  v_slot timestamptz;
  v_start timestamptz;
  v_end timestamptz;
  v_kind text;
  v_reason text;
  v_slots jsonb;
  v_courts jsonb := '[]'::jsonb;
begin
  if p_date is null then
    raise exception 'A booking date is required';
  end if;

  select * into v_settings from public.venue_settings where id = 1;
  if not found or not private.phase3_settings_ready(
     v_settings.opening_time, v_settings.closing_time,
     v_settings.hourly_rate_php, v_settings.hold_duration_minutes) then
    return pg_catalog.jsonb_build_object(
      'configured', false, 'message', 'Online booking is not configured yet.',
      'hold_duration_minutes', null, 'courts', '[]'::jsonb);
  end if;

  v_start := (p_date + v_settings.opening_time) at time zone 'Asia/Manila';
  v_end := (p_date + v_settings.closing_time) at time zone 'Asia/Manila';

  for v_court in
    select id, name from public.courts where enabled = true order by display_order
  loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('paddle-top-court:' || v_court.id, 0));
    perform private.phase3_cleanup_expired_holds(v_court.id);
    v_slots := '[]'::jsonb;

    for v_slot in select pg_catalog.generate_series(
      v_start, v_end - interval '1 hour', interval '1 hour'
    )
    loop
      -- The Other field is the custom reason. Never send an operator note
      -- attached to a preset reason, customer details, or the closure row.
      select case when cl.reason = 'Other'
               then coalesce(nullif(pg_catalog.btrim(cl.note), ''), 'Temporary closure')
               else cl.reason end
        into v_reason
        from public.court_closures cl
        where cl.active and (cl.scope = 'all_courts' or cl.court_id = v_court.id)
          and cl.starts_at < v_slot + interval '1 hour' and cl.ends_at > v_slot
          and cl.ends_at > clock_timestamp()
        order by (cl.scope = 'all_courts') desc, cl.created_at desc, cl.id
        limit 1;

      if v_slot + interval '1 hour' <= clock_timestamp() then
        v_kind := 'past';
      elsif v_reason is not null then
        v_kind := 'closed';
      elsif v_slot <= clock_timestamp() then
        v_kind := 'past';
      elsif exists (
        select 1 from public.court_slot_claims c
        where c.court_id = v_court.id and c.slot_start_at = v_slot
          and c.claim_source = 'hold'
      ) then
        v_kind := 'held';
      elsif exists (
        select 1 from public.court_slot_claims c
        where c.court_id = v_court.id and c.slot_start_at = v_slot
      ) then
        v_kind := 'booked';
      else
        v_kind := 'available';
      end if;

      v_slots := v_slots || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'time', pg_catalog.to_char(v_slot at time zone 'Asia/Manila', 'HH24:MI'),
          'status', v_kind,
          'closure_reason', case when v_kind = 'closed' then v_reason end,
          'price_php', private.rate_for_hour((v_slot at time zone 'Asia/Manila')::time)
        ));
    end loop;

    v_courts := v_courts || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'court_id', v_court.id, 'court_name', v_court.name, 'slots', v_slots
      ));
  end loop;

  return pg_catalog.jsonb_build_object(
    'configured', true, 'message', null,
    -- Kept for sites built before per-slot prices (they show it as an estimate only).
    'hourly_rate_php', private.rate_for_hour(v_settings.opening_time),
    'hold_duration_minutes', v_settings.hold_duration_minutes,
    'courts', v_courts
  );
end;
$$;
