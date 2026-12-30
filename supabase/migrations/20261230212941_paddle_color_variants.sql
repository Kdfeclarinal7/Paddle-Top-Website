-- Each color is a real, independently orderable inventory row. No parent SKU
-- or duplicate stock pool. A family UUID survives removal of any member.
alter table public.paddle_products
  add column family_id uuid,
  add column model_name text,
  add column color_name text,
  add column color_hex text,
  add column default_color boolean not null default false,
  add column model_price numeric(12,2),
  add column price_override numeric(12,2),
  add constraint paddle_color_fields check (
    (family_id is null and color_name is null and not default_color)
    or (family_id is not null and model_name is not null and color_name is not null
      and color_hex is not null and color_hex ~ '^#[0-9a-fA-F]{6}$'));
create unique index paddle_unique_color on public.paddle_products(family_id,lower(color_name))
  where archived_at is null and family_id is not null;
create unique index paddle_default_color on public.paddle_products(family_id)
  where archived_at is null and default_color;

-- Preserve the purchased model and color when a listing changes or is hidden.
alter table public.paddle_orders add column purchased_name text;
create function private.capture_paddle_name() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select name into new.purchased_name from public.paddle_products where id = new.product_id;
  return new;
end;
$$;
revoke all on function private.capture_paddle_name() from public, anon, authenticated;
create trigger capture_paddle_name before insert on public.paddle_orders
for each row execute function private.capture_paddle_name();

create function private.admin_save_paddle_color(p_id uuid, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  target public.paddle_products%rowtype;
  source public.paddle_products%rowtype;
  family uuid;
  model text := btrim(p_data->>'name');
  shade text := btrim(p_data->>'color_name');
  swatch text := p_data->>'color_hex';
  preferred boolean := coalesce((p_data->>'default_color')::boolean,false);
  base numeric(12,2) := (p_data->>'price_php')::numeric;
  special numeric(12,2) := (p_data->>'price_override')::numeric;
  link_id uuid := (p_data->>'link_id')::uuid;
  delta integer := coalesce((p_data->>'stock_delta')::integer,0);
  saved uuid;
begin
  perform private.require_owner();
  -- Serialize family edits, including joining an existing inventory item.
  perform pg_catalog.pg_advisory_xact_lock(421715, 14);
  if p_id is not null then
    select * into strict target from public.paddle_products
      where id=p_id and archived_at is null for update;
    if target.family_id is distinct from (p_data->>'family_id')::uuid then
      raise exception 'Color group changed. Refresh inventory and try again.';
    end if;
    family := target.family_id;
  end if;
  if link_id is not null then
    if family is not null then raise exception 'Already linked to a model'; end if;
    select * into strict source from public.paddle_products
      where id=link_id and archived_at is null and family_id is not null for update;
    family := source.family_id;
    model := source.model_name;
    base := source.model_price;
    p_data := p_data || jsonb_build_object('series',source.series,'description',source.description,
      'short_description',source.short_description,'specifications',source.specifications);
  end if;
  if coalesce(shade,'')='' or length(shade)>40 or coalesce(swatch,'') !~ '^#[0-9a-fA-F]{6}$'
    or coalesce(model,'')='' or length(model)+length(shade)>117 then
    raise exception 'Enter a model and color (up to 40 characters for color, 117 combined)';
  end if;
  if base is null or base not between 0 and 1000000 or special not between 0 and 1000000 then
    raise exception 'Set a model price and check the color price';
  end if;
  if family is null then family := gen_random_uuid(); preferred := true; end if;
  if exists(select from public.paddle_products where family_id=family and archived_at is null
    and id is distinct from p_id and lower(color_name)=lower(shade)) then
    raise exception 'This model already has that color';
  end if;
  if preferred then
    update public.paddle_products set default_color=false
      where family_id=family and default_color and archived_at is null;
  end if;
  saved := (private.admin_save_paddle_product(p_id,p_data || jsonb_build_object(
    'name',model || ' — ' || shade,'price_php',coalesce(special,base)))->>'id')::uuid;
  update public.paddle_products set family_id=family, model_name=model, color_name=shade,
    color_hex=swatch, default_color=preferred, model_price=base, price_override=special
    where id=saved;
  if link_id is null then
    if exists(select from public.paddle_products where family_id=family and archived_at is null
      and length(model)+length(color_name)>117) then raise exception 'Model name too long for another color'; end if;
    update public.paddle_products set model_name=model, name=model || ' — ' || color_name,
      series=nullif(p_data->>'series',''), description=nullif(p_data->>'description',''),
      short_description=nullif(p_data->>'short_description',''), specifications=p_data->'specifications',
      model_price=base, price_php=coalesce(price_override,base), updated_at=now()
      where family_id=family and id<>saved and archived_at is null;
  end if;
  if delta<>0 then perform private.admin_adjust_paddle_stock(saved,delta); end if;
  return (select to_jsonb(p) from public.paddle_products p where id=saved);
end;
$$;
create function public.admin_save_paddle_color(p_id uuid,p_data jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.admin_save_paddle_color(p_id,p_data);
$$;
revoke all on function private.admin_save_paddle_color(uuid,jsonb), public.admin_save_paddle_color(uuid,jsonb) from public,anon;
grant execute on function private.admin_save_paddle_color(uuid,jsonb), public.admin_save_paddle_color(uuid,jsonb) to authenticated;

-- Preserve the existing QR payload and use the purchase-time label.
CREATE OR REPLACE FUNCTION private.manual_payment_json(p public.manual_payments)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select pg_catalog.jsonb_build_object(
    'id', p.id, 'hold_id', p.hold_id, 'amount_php', p.amount_php, 'payment_code', p.payment_code,
    -- An unpaid request whose hold lapsed reads as expired; proof can still be sent.
    'paddle_order', (select pg_catalog.jsonb_build_object(
       'id', o.id, 'reference_code', o.reference_code, 'quantity', o.quantity,
       'product_name', coalesce(o.purchased_name,pp.name), 'expires_at', o.expires_at,
       'order_status', o.order_status, 'payment_status', o.payment_status,
       'expired', coalesce(o.cancelled_reason = 'expired',false) or
          (o.payment_status = 'pending' and o.expires_at <= clock_timestamp()))
       from public.paddle_orders o join public.paddle_products pp on pp.id=o.product_id
       where o.id=p.paddle_order_id),
    'status', case when p.status = 'awaiting_payment' and p.paddle_order_id is not null then
       case when exists (select 1 from public.paddle_orders o where o.id=p.paddle_order_id
         and o.payment_status='pending' and o.expires_at > clock_timestamp()) then p.status else 'expired' end
      when p.status = 'awaiting_payment' and not exists (
        select 1 from public.booking_holds h
        where h.id = p.hold_id and h.status = 'active' and h.expires_at > clock_timestamp())
      then 'expired' else p.status end,
    'qr_account', (select pg_catalog.jsonb_build_object('id', a.id, 'label', a.label,
        'account_name', a.account_name, 'image_path', a.image_path)
      from public.payment_qr_accounts a where a.id = p.qr_account_id),
    'received_total_php', p.received_total_php, 'excess_php', p.excess_php, 'excess_status', p.excess_status,
    'rejection_reason', case when p.status = 'rejected' then p.review_note end,
    'reconciliation_reason', p.reconciliation_reason,
    'submitted_at', p.submitted_at, 'created_at', p.created_at,
    'reservation_reference', (select r.reference_code from public.court_reservations r where r.id = p.reservation_id),
    'receipts', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'payer_reference', rc.payer_reference, 'reported_amount_php', rc.reported_amount_php,
        'created_at', rc.created_at) order by rc.created_at)
      from public.manual_payment_receipts rc where rc.manual_payment_id = p.id), '[]'::jsonb),
    'hold', (select private.phase3_hold_json(h) from public.booking_holds h where h.id = p.hold_id));
$function$
;
