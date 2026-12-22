-- =====================================================================
-- Ferretería El Cabo · CORRECCIONES DE LA AUDITORÍA · PASO 1
--
-- Correr COMPLETO en Supabase → SQL Editor, con la caja cerrada y ANTES de publicar la versión nueva
-- de la app. La versión actual de la app sigue funcionando después de correrlo.
--   * Es una sola transacción: si algo falla, no se aplica nada.
--   * No borra ventas, compras, productos ni clientes.
--   * Se puede repetir sin problema.
-- Al final muestra una tabla con lo aplicado y lo que quedó pendiente de revisar.
-- =====================================================================
begin;


-- =====================================================================
-- 0. Columnas de módulos ya existentes (por si faltaba correr presentaciones_unidad.sql)
-- =====================================================================
alter table public.product_presentations
  add column if not exists unit_id uuid references public.units(id) on delete set null,
  add column if not exists unit_qty numeric(14,4) check (unit_qty is null or unit_qty > 0);


-- =====================================================================
-- 1. Operaciones repetidas (C1): cada envío lleva un identificador único
-- =====================================================================
create table if not exists public.client_operations (
  client_uuid uuid primary key,
  kind text not null,
  result jsonb not null,
  user_id uuid,
  created_at timestamptz not null default now()
);
alter table public.client_operations enable row level security;
revoke all on public.client_operations from anon, authenticated;

-- Bloquea el identificador y devuelve el resultado anterior si la operación ya se guardó.
create or replace function public.op_begin(p_uuid uuid, p_kind text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_result jsonb;
begin
  if p_uuid is null then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_uuid::text, 0));
  select result || jsonb_build_object('duplicate', true) into v_result
  from public.client_operations where client_uuid = p_uuid and kind = p_kind;
  return v_result;
end $$;

create or replace function public.op_end(p_uuid uuid, p_kind text, p_result jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if p_uuid is not null then
    insert into public.client_operations(client_uuid, kind, result, user_id) values (p_uuid, p_kind, p_result, auth.uid());
  end if;
  return p_result;
end $$;
revoke execute on function public.op_begin(uuid, text) from public, anon, authenticated;
revoke execute on function public.op_end(uuid, text, jsonb) from public, anon, authenticated;


-- =====================================================================
-- 2. Caja: no puede salir más efectivo del que hay (M8)
-- =====================================================================
create or replace function public.session_cash(p_session_id uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(amount), 0) from public.cash_movements where session_id = p_session_id
$$;

create or replace function public.assert_session_cash(p_session_id uuid, p_amount numeric) returns void
language plpgsql security definer set search_path = public as $$
declare v_cash numeric := public.session_cash(p_session_id);
begin
  if p_amount > v_cash + 0.004 then
    raise exception 'No hay suficiente efectivo en la caja: disponible C$ %, solicitado C$ %', v_cash, p_amount using errcode = 'P0001';
  end if;
end $$;
revoke execute on function public.session_cash(uuid) from public, anon, authenticated;
revoke execute on function public.assert_session_cash(uuid, numeric) from public, anon, authenticated;

-- Los centavos que no existen como moneda se suman al monto, sin contarlos como piezas (A3).

create or replace function public.apply_drawer_breakdown(p_session public.cash_sessions, p_breakdown jsonb, p_sign int)
returns void
language plpgsql security definer set search_path = public as $$
declare
  e jsonb;
  v_value numeric;
  v_qty int;
  v_current int;
begin
  for e in select * from jsonb_array_elements(coalesce(p_breakdown, '[]'::jsonb)) loop
    v_value := (e->>'value')::numeric;
    v_qty := (e->>'qty')::int;
    if v_qty is null or v_qty < 0 then
      raise exception 'Cantidad inválida para la denominación C$ %', v_value;
    end if;
    continue when v_qty = 0;
    if not exists (select 1 from public.currency_denominations where value = v_value) then
      continue when v_value > 0 and v_value < 1;
      raise exception 'Denominación no registrada: C$ %', v_value;
    end if;
    insert into public.cash_drawer_denominations(session_id, branch_id, register_id, denomination, quantity)
    values (p_session.id, p_session.branch_id, p_session.register_id, v_value, 0)
    on conflict (session_id, denomination) do nothing;

    select quantity into v_current from public.cash_drawer_denominations
    where session_id = p_session.id and denomination = v_value for update;

    if v_current + p_sign * v_qty < 0 then
      raise exception 'No hay suficientes piezas de C$ % en gaveta (disponibles: %, requeridas: %)',
        v_value, v_current, v_qty using errcode = 'P0001';
    end if;

    update public.cash_drawer_denominations
    set quantity = quantity + p_sign * v_qty, updated_at = now()
    where session_id = p_session.id and denomination = v_value;
  end loop;
end $$;

drop function if exists public.register_cash_movement(uuid, text, jsonb, text);
drop function if exists public.register_cash_movement(uuid, text, jsonb, text, numeric);

create or replace function public.register_cash_movement(
  p_session_id uuid, p_type text, p_breakdown jsonb, p_reason text, p_amount numeric default null,
  p_client_uuid uuid default null
) returns public.cash_movements
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('cash.movements');
  v_session public.cash_sessions;
  v_pieces numeric := coalesce(public.breakdown_total(coalesce(p_breakdown, '[]'::jsonb)), 0);
  v_amount numeric;
  v_breakdown jsonb := coalesce(p_breakdown, '[]'::jsonb);
  v_row public.cash_movements;
  v_prev jsonb := public.op_begin(p_client_uuid, 'cash_movement');
begin
  if v_prev is not null then
    return jsonb_populate_record(null::public.cash_movements, v_prev);
  end if;
  if p_type not in ('deposit', 'withdrawal') then raise exception 'Tipo de movimiento inválido'; end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'El motivo es obligatorio'; end if;

  if v_pieces > 0 then
    v_amount := v_pieces;
  else
    v_amount := round(coalesce(p_amount, 0), 2);
    v_breakdown := '[]'::jsonb;
  end if;
  if v_amount <= 0 then raise exception 'Indique el monto del movimiento'; end if;

  select * into v_session from public.cash_sessions where id = p_session_id for update;
  if v_session.id is null or v_session.status <> 'open' then raise exception 'La sesión de caja no está abierta'; end if;
  if v_session.branch_id <> v_profile.branch_id then raise exception 'Sesión de otra sucursal'; end if;

  if p_type = 'withdrawal' then perform public.assert_session_cash(v_session.id, v_amount); end if;

  -- Solo se mueven piezas de la gaveta cuando el movimiento trae desglose
  if v_pieces > 0 then
    perform public.apply_drawer_breakdown(v_session, v_breakdown, case when p_type = 'deposit' then 1 else -1 end);
  end if;

  insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
  values (v_session.id, v_session.branch_id, v_session.register_id, p_type::public.cash_movement_type,
          case when p_type = 'deposit' then v_amount else -v_amount end, v_breakdown, p_reason, v_profile.id)
  returning * into v_row;

  perform public.write_audit('cash.' || p_type, 'cash_movements', v_row.id::text,
                             jsonb_build_object('amount', v_amount, 'reason', p_reason, 'breakdown', v_breakdown),
                             v_session.register_id);
  perform public.op_end(p_client_uuid, 'cash_movement', to_jsonb(v_row));
  return v_row;
end $$;

revoke execute on function public.register_cash_movement(uuid, text, jsonb, text, numeric, uuid) from public, anon;
grant execute on function public.register_cash_movement(uuid, text, jsonb, text, numeric, uuid) to authenticated;

create or replace function public.register_expense(p_payload jsonb)
returns public.expenses
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('expenses.manage');
  v_id uuid := coalesce(nullif(p_payload->>'id', '')::uuid, gen_random_uuid());
  v_amount numeric := round(coalesce((p_payload->>'amount')::numeric, 0), 2);
  v_method text := coalesce(nullif(p_payload->>'payment_method', ''), 'cash');
  v_from_register boolean := coalesce((p_payload->>'paid_from_register')::boolean, false);
  v_session public.cash_sessions;
  v_mov public.cash_movements;
  v_row public.expenses;
begin
  perform pg_advisory_xact_lock(hashtextextended(v_id::text, 0));
  perform public.rpc_write_begin();

  -- Idempotente: si el mismo gasto ya se registró (reintento sin conexión), se devuelve tal cual
  select * into v_row from public.expenses where id = v_id;
  if v_row.id is not null then return v_row; end if;

  if v_amount <= 0 then raise exception 'El monto del gasto debe ser mayor a cero'; end if;
  if coalesce(btrim(p_payload->>'description'), '') = '' then raise exception 'La descripción del gasto es obligatoria'; end if;
  if v_method not in ('cash', 'card', 'transfer', 'other') then raise exception 'Forma de pago inválida'; end if;
  if v_from_register and v_method <> 'cash' then raise exception 'Solo los gastos en efectivo pueden salir de la caja'; end if;

  if v_from_register then
    select * into v_session from public.cash_sessions
     where id = nullif(p_payload->>'session_id', '')::uuid for update;
    if v_session.id is null or v_session.status <> 'open' then
      raise exception 'La caja no está abierta: registre el gasto como «fuera de caja» o abra la caja';
    end if;
    if v_session.branch_id <> v_profile.branch_id then raise exception 'Caja de otra sucursal'; end if;
    perform public.assert_session_cash(v_session.id, v_amount);
  end if;

  insert into public.expenses(id, branch_id, category_id, expense_date, description, amount, payment_method,
                              paid_from_register, session_id, supplier_id, payee, reference, notes, user_id)
  values (v_id, v_profile.branch_id, nullif(p_payload->>'category_id', '')::uuid,
          coalesce(nullif(p_payload->>'expense_date', '')::timestamptz, now()),
          btrim(p_payload->>'description'), v_amount, v_method, v_from_register,
          case when v_from_register then v_session.id end,
          nullif(p_payload->>'supplier_id', '')::uuid, nullif(btrim(p_payload->>'payee'), ''),
          nullif(btrim(p_payload->>'reference'), ''), nullif(btrim(p_payload->>'notes'), ''), v_profile.id)
  returning * into v_row;

  if v_from_register then
    insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
    values (v_session.id, v_session.branch_id, v_session.register_id, 'withdrawal', -v_amount, '[]'::jsonb,
            'Gasto: ' || v_row.description, v_profile.id)
    returning * into v_mov;
    update public.expenses set cash_movement_id = v_mov.id where id = v_row.id returning * into v_row;
  end if;

  perform public.write_audit('expense.create', 'expenses', v_row.id::text,
                             jsonb_build_object('amount', v_amount, 'method', v_method, 'from_register', v_from_register,
                                                'description', v_row.description),
                             case when v_from_register then v_session.register_id end);
  return v_row;
end $$;

-- Anuladas fuera de los totales por método y devoluciones por medio de pago (M9).

create or replace function public.build_session_summary(p_session_id uuid, p_include_expected boolean)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_session public.cash_sessions;
  v_result jsonb;
begin
  select * into v_session from public.cash_sessions where id = p_session_id;
  if v_session.id is null then raise exception 'Sesión no encontrada'; end if;

  v_result := jsonb_build_object(
    'session', to_jsonb(v_session) - 'expected_cash' - 'difference' - 'summary',
    'register', (select to_jsonb(r) from public.cash_registers r where r.id = v_session.register_id),
    'opened_by_name', (select full_name from public.profiles where id = v_session.opened_by),
    'sales_count', (select count(*) from public.sales s where s.session_id = p_session_id and s.status <> 'voided'),
    'sales_total', (select coalesce(sum(s.total), 0) from public.sales s where s.session_id = p_session_id and s.status <> 'voided'),
    'tax_total', (select coalesce(sum(s.tax_total), 0) from public.sales s where s.session_id = p_session_id and s.status <> 'voided'),
    'discount_total', (select coalesce(sum(s.discount_total), 0) from public.sales s where s.session_id = p_session_id and s.status <> 'voided'),
    'by_method', (select coalesce(jsonb_object_agg(method, total), '{}'::jsonb) from (
                    select sp.method, sum(sp.amount) total from public.sale_payments sp
                    join public.sales s on s.id = sp.sale_id
                    where s.session_id = p_session_id and s.status <> 'voided' group by sp.method) m),
    'returns_total', (select coalesce(sum(r.amount), 0) from public.sale_returns r join public.sales s on s.id = r.sale_id
                      where r.session_id = p_session_id and not (r.is_void and s.session_id = p_session_id)),
    'returns_by_method', (select coalesce(jsonb_object_agg(refund_method, total), '{}'::jsonb) from (
                    select r.refund_method, sum(r.amount - r.applied_to_balance) total from public.sale_returns r
                    join public.sales s on s.id = r.sale_id
                    where r.session_id = p_session_id and not (r.is_void and s.session_id = p_session_id)
                    group by r.refund_method) rm),
    'credit_payments_total', (select coalesce(sum(c.amount), 0) from public.customer_credit_payments c where c.session_id = p_session_id),
    'movements', (select coalesce(jsonb_agg(jsonb_build_object('type', movement_type, 'amount', amount, 'reason', reason,
                    'created_at', created_at) order by created_at), '[]'::jsonb)
                  from public.cash_movements where session_id = p_session_id and movement_type in ('deposit', 'withdrawal')),
    'cash_by_type', (select coalesce(jsonb_object_agg(movement_type, total), '{}'::jsonb) from (
                    select movement_type, sum(amount) total from public.cash_movements
                    where session_id = p_session_id group by movement_type) t)
  );

  if p_include_expected then
    v_result := v_result || jsonb_build_object(
      'expected_cash', (select coalesce(sum(amount), 0) from public.cash_movements where session_id = p_session_id),
      'expected_drawer', (select coalesce(jsonb_agg(jsonb_build_object('value', denomination, 'qty', quantity)
                            order by denomination desc), '[]'::jsonb)
                          from public.cash_drawer_denominations where session_id = p_session_id)
    );
  end if;
  return v_result;
end $$;


-- =====================================================================
-- 3. Inventario: fracciones exactas (M10)
-- =====================================================================
drop view if exists public.v_reorder_list;
do $$
begin
  if (select numeric_scale from information_schema.columns
      where table_schema = 'public' and table_name = 'products' and column_name = 'stock') < 6 then
    alter table public.products alter column stock type numeric(16,6);
    alter table public.kardex_movements alter column quantity type numeric(16,6),
      alter column balance_before type numeric(16,6), alter column balance_after type numeric(16,6);
    alter table public.sale_items alter column base_quantity type numeric(16,6);
    alter table public.inventory_count_items alter column expected type numeric(16,6);
  end if;
end $$;

-- 0.1667 se interpreta como 1/6 exacto: seis metros de un tubo de 6 m descuentan 1 tubo completo.
create or replace function public.base_quantity(p_qty numeric, p_factor numeric) returns numeric
language sql immutable as $$
  select case
    when p_factor > 0 and p_factor < 1 and round(1 / round(1 / p_factor), 4) = p_factor
      then round(p_qty / round(1 / p_factor), 6)
    else round(p_qty * p_factor, 6) end
$$;

create or replace function public.move_stock(
  p_product_id uuid, p_delta numeric, p_type public.kardex_type,
  p_reference_type text, p_reference_id uuid, p_notes text, p_check_stock boolean default true
) returns public.kardex_movements
language plpgsql security definer set search_path = public as $$
declare
  v_product public.products;
  v_allow_negative boolean;
  v_row public.kardex_movements;
  v_delta numeric := p_delta;
begin
  perform public.rpc_write_begin();
  select * into v_product from public.products where id = p_product_id for update;
  if v_product.id is null then raise exception 'Producto no encontrado: %', p_product_id; end if;

  select allow_negative_stock into v_allow_negative from public.branches where id = v_product.branch_id;
  -- Residuo de redondeo de presentaciones fraccionadas: se vende lo que queda sin dejar negativo.
  if v_delta < 0 and v_product.stock > 0 and v_product.stock + v_delta >= -0.005 and v_product.stock + v_delta < 0.00005 then
    v_delta := -v_product.stock;
  end if;
  if p_check_stock and v_delta < 0 and not v_allow_negative and v_product.stock + v_delta < 0 then
    raise exception 'Stock insuficiente para "%": disponible %, requerido %',
      v_product.name, v_product.stock, -v_delta using errcode = 'P0001';
  end if;

  update public.products set stock = stock + v_delta where id = p_product_id;

  insert into public.kardex_movements(branch_id, product_id, movement_type, quantity, balance_before, balance_after,
                                      unit_cost, reference_type, reference_id, user_id, notes)
  values (v_product.branch_id, p_product_id, p_type, v_delta, v_product.stock, v_product.stock + v_delta,
          v_product.cost, p_reference_type, p_reference_id, auth.uid(), p_notes)
  returning * into v_row;
  return v_row;
end $$;


-- =====================================================================
-- 4. Costos y ganancias solo para quien tiene permiso (M2)
-- =====================================================================
create or replace function public.can_view_cost() returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_permission('reports.view') or public.has_permission('catalog.edit_cost')
      or public.has_permission('catalog.edit') or public.has_permission('purchases.manage')
$$;

create or replace function public.products_visible() returns setof public.products
language sql stable security definer set search_path = public as $$
  select (jsonb_populate_record(p, m.mask)).*
  from (select case when public.can_view_cost() then '{}'::jsonb else '{"cost":0}'::jsonb end as mask,
               public.current_branch_id() as branch_id offset 0) m
  join public.products p on p.branch_id = m.branch_id
$$;
create or replace function public.sales_visible() returns setof public.sales
language sql stable security definer set search_path = public as $$
  select (jsonb_populate_record(s, m.mask)).*
  from (select case when public.can_view_cost() then '{}'::jsonb else '{"cost_total":0,"profit_total":0}'::jsonb end as mask,
               public.current_branch_id() as branch_id offset 0) m
  join public.sales s on s.branch_id = m.branch_id
$$;
create or replace function public.sale_items_visible() returns setof public.sale_items
language sql stable security definer set search_path = public as $$
  select (jsonb_populate_record(i, m.mask)).*
  from (select case when public.can_view_cost() then '{}'::jsonb else '{"unit_cost":0,"cost_total":0}'::jsonb end as mask,
               public.current_branch_id() as branch_id offset 0) m
  join public.sales s on s.branch_id = m.branch_id
  join public.sale_items i on i.sale_id = s.id
$$;
create or replace function public.kardex_movements_visible() returns setof public.kardex_movements
language sql stable security definer set search_path = public as $$
  select (jsonb_populate_record(k, m.mask)).*
  from (select case when public.can_view_cost() then '{}'::jsonb else '{"unit_cost":0}'::jsonb end as mask,
               public.current_branch_id() as branch_id offset 0) m
  join public.kardex_movements k on k.branch_id = m.branch_id
$$;
revoke execute on function public.products_visible(), public.sales_visible(), public.sale_items_visible(),
  public.kardex_movements_visible() from public, anon;
grant execute on function public.products_visible(), public.sales_visible(), public.sale_items_visible(),
  public.kardex_movements_visible(), public.can_view_cost() to authenticated;

create view public.v_reorder_list with (security_invoker = true) as
select p.id as product_id, p.name, p.sku, p.stock, p.min_stock, p.reorder_qty, p.cost,
       greatest(p.reorder_qty, p.min_stock - p.stock) as suggested_qty,
       p.preferred_supplier_id as supplier_id, s.name as supplier_name, u.abbreviation as unit,
       p.branch_id
from public.products_visible() p
left join public.suppliers s on s.id = p.preferred_supplier_id
left join public.units u on u.id = p.base_unit_id
where p.active and not p.is_kit and p.min_stock > 0 and p.stock <= p.min_stock;
grant select on public.v_reorder_list to authenticated;

create or replace function public.sale_document(p_sale_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'sale', to_jsonb(s) || case when public.can_view_cost() then '{}'::jsonb else '{"cost_total":0,"profit_total":0}'::jsonb end,
    'items', (select coalesce(jsonb_agg(to_jsonb(i) || case when public.can_view_cost() then '{}'::jsonb else '{"unit_cost":0,"cost_total":0}'::jsonb end order by i.id), '[]'::jsonb) from public.sale_items i where i.sale_id = s.id),
    'payments', (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]'::jsonb) from public.sale_payments p where p.sale_id = s.id),
    'customer', (select to_jsonb(c) from public.customers c where c.id = s.customer_id),
    'cashier_name', (select full_name from public.profiles where id = s.user_id),
    'register', (select to_jsonb(r) from public.cash_registers r where r.id = s.register_id),
    'branch', (select to_jsonb(b) from public.branches b where b.id = s.branch_id)
  )
  from public.sales s
  where s.id = p_sale_id and s.branch_id = public.current_branch_id()
$$;


-- =====================================================================
-- 5. Ventas (C1, C2, M3, M6, M7, M10)
-- =====================================================================
create or replace function public.process_pos_sale(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('pos.sell');
  v_session public.cash_sessions;
  v_branch public.branches;
  v_existing uuid;
  v_sale public.sales;
  v_item jsonb;
  v_pay jsonb;
  v_product public.products;
  v_pres public.product_presentations;
  v_unit_allows_decimal boolean;
  v_factor numeric; v_qty numeric; v_base_qty numeric; v_price numeric; v_list_price numeric;
  v_disc numeric; v_gross numeric; v_line_sub numeric; v_rate numeric; v_tax numeric; v_unit_cost numeric;
  v_subtotal numeric := 0; v_discount numeric := 0; v_tax_total numeric := 0; v_cost_total numeric := 0;
  v_total numeric;
  v_paid numeric := 0; v_cash numeric := 0; v_credit numeric := 0; v_store_credit numeric := 0;
  v_received numeric := public.breakdown_total(p_payload->'received_breakdown');
  v_change numeric := public.breakdown_total(p_payload->'change_breakdown');
  v_rounding numeric := coalesce((p_payload->>'cash_rounding')::numeric, 0);
  v_customer public.customers;
  v_overdue numeric;
  v_can_override_price boolean := public.has_permission('pos.edit_price');
  v_can_over_cap boolean := public.has_permission('pos.discount_over_cap');
  v_low jsonb;
  v_offline boolean := coalesce((p_payload->>'offline')::boolean, false);
  v_late boolean := false;
  v_when timestamptz := now();
  v_seller uuid := v_profile.id;
  v_quote_id uuid := nullif(p_payload->>'quote_id', '')::uuid;
  v_quote public.quotes;
  v_negative jsonb;
begin
  -- Idempotencia: una venta reenviada desde la cola offline no se duplica.
  if nullif(p_payload->>'client_uuid', '') is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_payload->>'client_uuid', 0));
    select id into v_existing from public.sales where client_uuid = (p_payload->>'client_uuid')::uuid;
    if v_existing is not null then
      return public.sale_document(v_existing) || jsonb_build_object('duplicate', true);
    end if;
  end if;

  select * into v_session from public.cash_sessions where id = (p_payload->>'session_id')::uuid for update;
  -- Venta hecha sin conexión cuyo turno ya se cerró: solo un administrador la registra, y el cierre se recalcula.
  if v_offline and v_session.status = 'closed' and v_session.closing_notes is distinct from 'IMPORTACION_VENTAS' then
    if v_profile.role <> 'admin' then
      raise exception 'El turno de esta venta ya está cerrado. Un administrador debe iniciar sesión en este equipo y pulsar Reintentar para registrarla.'
        using errcode = 'P0001';
    end if;
    v_late := true;
  end if;
  if v_session.id is null or (v_session.status <> 'open' and not v_late) then
    raise exception 'No hay un turno de caja abierto. Abra caja antes de vender.' using errcode = 'P0001';
  end if;
  if v_session.branch_id <> v_profile.branch_id then raise exception 'La caja pertenece a otra sucursal'; end if;
  select * into v_branch from public.branches where id = v_session.branch_id;

  if jsonb_array_length(coalesce(p_payload->'items', '[]'::jsonb)) = 0 then
    raise exception 'La venta no tiene artículos';
  end if;

  if nullif(p_payload->>'customer_id', '') is not null then
    select * into v_customer from public.customers where id = (p_payload->>'customer_id')::uuid for update;
    if v_customer.id is null then raise exception 'Cliente no encontrado'; end if;
  end if;

  if v_offline then
    -- Fecha real de la venta (hasta 7 días atrás) y vendedor que la hizo.
    if nullif(p_payload->>'occurred_at', '') is not null
       and (p_payload->>'occurred_at')::timestamptz between now() - interval '7 days' and now() then
      v_when := (p_payload->>'occurred_at')::timestamptz;
    end if;
    if v_profile.role = 'admin' then
      select id into v_seller from public.profiles
      where id = nullif(p_payload->>'sold_by', '')::uuid and branch_id = v_session.branch_id;
      v_seller := coalesce(v_seller, v_profile.id);
    end if;
  end if;

  if v_quote_id is not null then
    select * into v_quote from public.quotes where id = v_quote_id and branch_id = v_session.branch_id for update;
    if v_quote.id is null or v_quote.status in ('converted', 'cancelled') then
      if not v_offline then
        raise exception 'La cotización % ya fue facturada o cancelada', coalesce('#' || v_quote.folio, '') using errcode = 'P0001';
      end if;
      v_quote_id := null; -- la mercadería ya se entregó: la venta entra sin enlazarse a la cotización
    end if;
  end if;

  perform public.rpc_write_begin();

  insert into public.sales(client_uuid, branch_id, register_id, session_id, customer_id, user_id, quote_id, notes, offline, created_at)
  values (nullif(p_payload->>'client_uuid', '')::uuid, v_session.branch_id, v_session.register_id, v_session.id,
          v_customer.id, v_seller, v_quote_id, p_payload->>'notes', v_offline, v_when)
  returning * into v_sale;

  for v_item in select * from jsonb_array_elements(p_payload->'items') loop
    select * into v_product from public.products
    where id = (v_item->>'product_id')::uuid and branch_id = v_session.branch_id and active;
    if v_product.id is null then raise exception 'Producto no disponible: %', v_item->>'product_id'; end if;

    v_pres := null;
    if nullif(v_item->>'presentation_id', '') is not null then
      select * into v_pres from public.product_presentations
      where id = (v_item->>'presentation_id')::uuid and product_id = v_product.id and active;
      if v_pres.id is null then raise exception 'Presentación no válida para %', v_product.name; end if;
      v_factor := v_pres.factor;
      v_list_price := v_pres.price;
    else
      v_factor := 1;
      v_list_price := v_product.price;
    end if;

    v_qty := (v_item->>'quantity')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'Cantidad inválida para %', v_product.name; end if;
    select coalesce(u.allows_decimal, false) into v_unit_allows_decimal from public.units u where u.id = v_product.base_unit_id;
    if v_qty <> trunc(v_qty) and not (v_product.allow_fraction or coalesce(v_unit_allows_decimal, false)) then
      raise exception '"%" no admite cantidades fraccionadas', v_product.name;
    end if;

    v_price := coalesce((v_item->>'unit_price')::numeric, v_list_price);
    if v_price <> v_list_price then
      if v_product.price_locked and not v_can_override_price then
        raise exception 'El precio de "%" está bloqueado (C$ %)', v_product.name, v_list_price using errcode = '42501';
      end if;
      if not v_can_override_price then raise exception 'Permiso requerido: pos.edit_price' using errcode = '42501'; end if;
      perform public.write_audit('pos.price_override', 'sales', v_sale.id::text,
        jsonb_build_object('product', v_product.name, 'list_price', v_list_price, 'sold_price', v_price),
        v_session.register_id);
    end if;

    v_gross := round(v_qty * v_price, 2);
    v_disc := round(coalesce((v_item->>'discount')::numeric, 0), 2);
    if v_disc < 0 or v_disc > v_gross then raise exception 'Descuento inválido en %', v_product.name; end if;
    if v_gross > 0 and v_disc / v_gross * 100 > v_profile.max_discount_pct + 0.001 then
      if not v_can_over_cap then
        raise exception 'El descuento en "%" supera su tope autorizado (% %%)', v_product.name, v_profile.max_discount_pct
          using errcode = '42501';
      end if;
      perform public.write_audit('pos.discount_over_cap', 'sales', v_sale.id::text,
        jsonb_build_object('product', v_product.name, 'gross', v_gross, 'discount', v_disc), v_session.register_id);
    end if;

    v_line_sub := v_gross - v_disc;
    v_rate := 0; -- Ventas sin IVA: el precio de venta ya es final
    v_tax := round(v_line_sub * v_rate / 100, 2);
    v_base_qty := public.base_quantity(v_qty, v_factor);
    v_unit_cost := public.product_unit_cost(v_product) * v_factor;

    insert into public.sale_items(sale_id, product_id, presentation_id, description, specs, quantity, factor, base_quantity,
                                  unit_price, discount, tax_rate, tax_amount, subtotal, total, unit_cost, cost_total)
    values (v_sale.id, v_product.id, v_pres.id,
            v_product.name || case when v_pres.id is not null and v_pres.factor <> 1 then ' (' || v_pres.name || ')' else '' end,
            v_product.specs, v_qty, v_factor, v_base_qty, v_price, v_disc, v_rate, v_tax, v_line_sub, v_line_sub + v_tax,
            v_unit_cost, round(v_unit_cost * v_qty, 2));

    -- Las ventas hechas sin conexión ya se entregaron físicamente: no se rechazan por stock al sincronizar.
    perform public.move_sold_product(v_product, v_base_qty, 'sale', v_sale.id,
                                     not v_branch.allow_negative_stock and not v_sale.offline);

    v_subtotal := v_subtotal + v_gross;
    v_discount := v_discount + v_disc;
    v_tax_total := v_tax_total + v_tax;
    v_cost_total := v_cost_total + round(v_unit_cost * v_qty, 2);
  end loop;

  v_total := v_subtotal - v_discount + v_tax_total;

  if v_offline then
    select jsonb_agg(distinct jsonb_build_object('product', p.name, 'stock', p.stock)) into v_negative
    from public.kardex_movements k join public.products p on p.id = k.product_id
    where k.reference_type = 'sale' and k.reference_id = v_sale.id and p.stock < 0;
    perform public.write_audit(case when v_negative is null then 'pos.offline_sale' else 'pos.offline_oversell' end,
      'sales', v_sale.id::text,
      jsonb_build_object('folio', v_sale.folio, 'sold_at', v_when, 'uploaded_at', now(), 'late', v_late,
                         'negative_stock', coalesce(v_negative, '[]'::jsonb)), v_session.register_id);
  end if;

  -- Pagos
  for v_pay in select * from jsonb_array_elements(coalesce(p_payload->'payments', '[]'::jsonb)) loop
    if (v_pay->>'amount')::numeric <= 0 then continue; end if;
    insert into public.sale_payments(sale_id, method, amount, reference, created_at)
    values (v_sale.id, (v_pay->>'method')::public.payment_method, round((v_pay->>'amount')::numeric, 2), v_pay->>'reference', v_when);
    v_paid := v_paid + round((v_pay->>'amount')::numeric, 2);
    case v_pay->>'method'
      when 'cash' then v_cash := v_cash + round((v_pay->>'amount')::numeric, 2);
      when 'credit' then v_credit := v_credit + round((v_pay->>'amount')::numeric, 2);
      when 'store_credit' then v_store_credit := v_store_credit + round((v_pay->>'amount')::numeric, 2);
      else null;
    end case;
  end loop;

  if abs(v_rounding) > 1 or (v_rounding <> 0 and v_cash = 0) then
    raise exception 'Redondeo de efectivo inválido';
  end if;
  if abs(v_paid + v_rounding - v_total) > 0.004 then
    raise exception 'Los pagos (C$ %) no coinciden con el total (C$ %)', v_paid + v_rounding, v_total using errcode = 'P0001';
  end if;

  if v_cash > 0 then
    if abs((v_received - v_change) - v_cash) > 0.004 then
      raise exception 'Efectivo recibido (C$ %) menos vuelto (C$ %) no coincide con el pago en efectivo (C$ %)',
        v_received, v_change, v_cash using errcode = 'P0001';
    end if;
    if not v_late then
      perform public.apply_drawer_breakdown(v_session, p_payload->'received_breakdown', 1);
      perform public.apply_drawer_breakdown(v_session, p_payload->'change_breakdown', -1);
    end if;
    insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, sale_id, user_id)
    values (v_session.id, v_session.branch_id, v_session.register_id, 'sale', v_received,
            coalesce(p_payload->'received_breakdown', '[]'::jsonb), 'Venta #' || v_sale.folio, v_sale.id, v_seller);
    if v_change > 0 then
      insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, sale_id, user_id)
      values (v_session.id, v_session.branch_id, v_session.register_id, 'change', -v_change,
              coalesce(p_payload->'change_breakdown', '[]'::jsonb), 'Vuelto venta #' || v_sale.folio, v_sale.id, v_seller);
    end if;
  elsif v_received > 0 or v_change > 0 then
    raise exception 'Hay desglose de efectivo sin pago en efectivo';
  end if;

  if v_credit > 0 or v_store_credit > 0 then
    if v_customer.id is null then raise exception 'Seleccione un cliente para crédito o saldo a favor'; end if;
  end if;

  if v_credit > 0 then
    select coalesce(sum(balance_due), 0) into v_overdue from public.sales
    where customer_id = v_customer.id and balance_due > 0 and due_date < current_date and status <> 'voided';
    if v_overdue > 0 then
      raise exception 'Crédito bloqueado: % tiene C$ % en facturas vencidas', v_customer.name, v_overdue using errcode = 'P0001';
    end if;
    if v_customer.credit_limit <= 0 then
      raise exception '% no tiene crédito autorizado', v_customer.name using errcode = 'P0001';
    end if;
    if v_customer.balance + v_credit > v_customer.credit_limit then
      raise exception 'Crédito excedido: disponible C$ %, solicitado C$ %',
        v_customer.credit_limit - v_customer.balance, v_credit using errcode = 'P0001';
    end if;
    update public.customers set balance = balance + v_credit where id = v_customer.id;
  end if;

  if v_store_credit > 0 then
    if v_customer.store_credit < v_store_credit then
      raise exception 'Saldo a favor insuficiente: disponible C$ %', v_customer.store_credit using errcode = 'P0001';
    end if;
    update public.customers set store_credit = store_credit - v_store_credit where id = v_customer.id;
  end if;

  update public.sales set
    subtotal = v_subtotal, discount_total = v_discount, tax_total = v_tax_total, total = v_total,
    cost_total = v_cost_total, profit_total = (v_subtotal - v_discount) - v_cost_total,
    cash_received = v_received, change_given = v_change, cash_rounding = v_rounding,
    received_breakdown = coalesce(p_payload->'received_breakdown', '[]'::jsonb),
    change_breakdown = coalesce(p_payload->'change_breakdown', '[]'::jsonb),
    is_credit = v_credit > 0,
    due_date = case when v_credit > 0 then current_date + v_customer.credit_days end,
    balance_due = v_credit
  where id = v_sale.id;

  if v_sale.quote_id is not null then
    update public.quotes set status = 'converted', converted_sale_id = v_sale.id where id = v_sale.quote_id;
  end if;

  if v_late then
    update public.cash_sessions cs set
      expected_cash = x.expected, difference = cs.counted_cash - x.expected,
      summary = public.build_session_summary(cs.id, true) || jsonb_build_object(
        'counted_cash', cs.counted_cash, 'difference', cs.counted_cash - x.expected,
        'counted_drawer', coalesce(cs.closing_breakdown, '[]'::jsonb), 'closed_at', cs.closed_at)
    from (select public.session_cash(v_session.id) as expected) x
    where cs.id = v_session.id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('value', d.value, 'qty', cdd.quantity, 'threshold', d.low_threshold)
                  order by d.value), '[]'::jsonb)
  into v_low
  from public.cash_drawer_denominations cdd
  join public.currency_denominations d on d.value = cdd.denomination
  where cdd.session_id = v_session.id and d.active and d.low_threshold > 0 and cdd.quantity < d.low_threshold;

  return public.sale_document(v_sale.id) || jsonb_build_object('low_coins', v_low, 'duplicate', false);
end $$;

alter table public.branches add column if not exists return_max_days integer not null default 15 check (return_max_days >= 0);
alter table public.branches add column if not exists return_max_amount numeric(14,2) not null default 1000 check (return_max_amount >= 0);


-- =====================================================================
-- 6. Devoluciones (A4, B4, C1, M9)
-- =====================================================================
-- Límites para quien no puede anular ventas: plazo, monto y mismo medio de pago. El administrador no tiene límite.

create or replace function public.process_sale_return(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_is_void boolean := coalesce((p_payload->>'void')::boolean, false);
  v_profile public.profiles := public.require_permission(case when v_is_void then 'sales.void' else 'sales.return' end);
  v_sale public.sales;
  v_session public.cash_sessions;
  v_return public.sale_returns;
  v_item public.sale_items;
  v_product public.products;
  v_req jsonb;
  v_qty numeric;
  v_amount numeric;
  v_total numeric := 0;
  v_to_balance numeric := 0;
  v_refund numeric;
  v_method text := coalesce(p_payload->>'refund_method', 'store_credit');
  v_remaining numeric;
  v_op uuid := nullif(p_payload->>'client_uuid', '')::uuid;
  v_prev jsonb := public.op_begin(v_op, 'sale_return');
  v_lines int := 0;
  v_free boolean := public.has_permission('sales.void');
  v_branch public.branches;
  v_available numeric;
begin
  if v_prev is not null then return v_prev; end if;
  if coalesce(btrim(p_payload->>'reason'), '') = '' then raise exception 'El motivo es obligatorio'; end if;
  select * into v_sale from public.sales where id = (p_payload->>'sale_id')::uuid for update;
  if v_sale.id is null or v_sale.branch_id <> v_profile.branch_id then raise exception 'Venta no encontrada'; end if;
  if v_sale.status in ('returned', 'voided') then raise exception 'La venta ya fue devuelta o anulada'; end if;

  select * into v_branch from public.branches where id = v_sale.branch_id;
  if not v_free and v_sale.created_at < now() - make_interval(days => v_branch.return_max_days) then
    raise exception 'La venta tiene más de % días: pida a un administrador que registre la devolución', v_branch.return_max_days using errcode = '42501';
  end if;

  perform public.rpc_write_begin();

  insert into public.sale_returns(sale_id, branch_id, user_id, reason, is_void, refund_method)
  values (v_sale.id, v_sale.branch_id, v_profile.id, p_payload->>'reason', v_is_void, v_method)
  returning * into v_return;

  for v_item in
    select * from public.sale_items where sale_id = v_sale.id and quantity > returned_quantity order by id for update
  loop
    if v_is_void then
      v_qty := v_item.quantity - v_item.returned_quantity;
    else
      v_req := null;
      select e into v_req from jsonb_array_elements(coalesce(p_payload->'items', '[]'::jsonb)) e
      where (e->>'sale_item_id')::bigint = v_item.id;
      continue when v_req is null;
      v_qty := (v_req->>'quantity')::numeric;
      continue when v_qty is null or v_qty <= 0;
      if v_qty > v_item.quantity - v_item.returned_quantity then
        raise exception 'Cantidad a devolver de "%" supera lo vendido pendiente (%)', v_item.description,
          v_item.quantity - v_item.returned_quantity;
      end if;
    end if;

    v_amount := round(v_item.total * v_qty / v_item.quantity, 2);
    select * into v_product from public.products where id = v_item.product_id;
    perform public.move_sold_product(v_product, case when v_qty = v_item.quantity then v_item.base_quantity else public.base_quantity(v_qty, v_item.factor) end, 'return', v_sale.id, false);
    update public.sale_items set returned_quantity = returned_quantity + v_qty where id = v_item.id;
    insert into public.sale_return_items(return_id, sale_item_id, quantity, amount) values (v_return.id, v_item.id, v_qty, v_amount);
    v_total := v_total + v_amount;
    v_lines := v_lines + 1;
  end loop;

  if v_lines = 0 then raise exception 'No se indicaron artículos a devolver'; end if;

  -- Si la venta fue a crédito, la devolución primero reduce la deuda pendiente.
  if v_sale.balance_due > 0 then
    v_to_balance := least(v_total, v_sale.balance_due);
    update public.sales set balance_due = balance_due - v_to_balance where id = v_sale.id;
    update public.customers set balance = balance - v_to_balance where id = v_sale.customer_id;
  end if;
  v_refund := v_total - v_to_balance;

  if not v_free and v_refund > 0 then
    if v_refund > v_branch.return_max_amount then
      raise exception 'Las devoluciones de más de C$ % las debe registrar un administrador', v_branch.return_max_amount using errcode = '42501';
    end if;
    if v_method in ('cash', 'card', 'transfer') then
      select coalesce((select sum(amount) from public.sale_payments where sale_id = v_sale.id and method::text = v_method), 0)
           - coalesce((select sum(amount - applied_to_balance) from public.sale_returns
                       where sale_id = v_sale.id and refund_method = v_method and id <> v_return.id), 0)
      into v_available;
      if v_refund > greatest(v_available, 0) + (case when v_available > 0 then 1 else 0 end) then -- 1: redondeo del vuelto
        raise exception 'Esta venta no se pagó con ese medio (disponible para devolver: C$ %). Use el mismo medio de pago, una nota de crédito o pida autorización a un administrador',
          greatest(v_available, 0) using errcode = '42501';
      end if;
    end if;
  end if;

  if v_refund > 0 then
    if v_method = 'cash' then
      select * into v_session from public.cash_sessions where id = (p_payload->>'session_id')::uuid for update;
      if v_session.id is null or v_session.status <> 'open' then raise exception 'Se requiere un turno de caja abierto para reembolsar efectivo'; end if;
      if abs(public.breakdown_total(p_payload->'refund_breakdown') - v_refund) > 0.004 then
        raise exception 'El desglose de reembolso no suma C$ %', v_refund;
      end if;
      if v_session.branch_id <> v_sale.branch_id then raise exception 'Caja de otra sucursal'; end if;
      perform public.assert_session_cash(v_session.id, v_refund);
      perform public.apply_drawer_breakdown(v_session, p_payload->'refund_breakdown', -1);
      insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, sale_id, user_id)
      values (v_session.id, v_session.branch_id, v_session.register_id, 'refund', -v_refund, p_payload->'refund_breakdown',
              'Devolución venta #' || v_sale.folio, v_sale.id, v_profile.id);
    elsif v_method = 'store_credit' then
      if v_sale.customer_id is null then raise exception 'Asigne un cliente para emitir la nota de crédito'; end if;
      update public.customers set store_credit = store_credit + v_refund where id = v_sale.customer_id;
    elsif v_method not in ('transfer', 'card') then
      raise exception 'Método de reembolso inválido';
    end if;
  end if;

  -- Toda devolución queda ligada al turno abierto, aunque no salga efectivo.
  if v_session.id is null then
    select * into v_session from public.cash_sessions
    where status = 'open' and branch_id = v_sale.branch_id
    order by (id::text = coalesce(p_payload->>'session_id', '')) desc, (register_id = v_sale.register_id) desc limit 1;
  end if;

  select coalesce(sum(quantity - returned_quantity), 0) into v_remaining from public.sale_items where sale_id = v_sale.id;
  update public.sales set status = case
      when v_remaining = 0 and v_is_void then 'voided'::public.sale_status
      when v_remaining = 0 then 'returned'::public.sale_status
      else 'partially_returned'::public.sale_status end
  where id = v_sale.id;

  if v_is_void and v_remaining = 0 and v_sale.quote_id is not null then
    update public.quotes set status = 'open', converted_sale_id = null where id = v_sale.quote_id and converted_sale_id = v_sale.id;
  end if;

  update public.sale_returns set amount = v_total, applied_to_balance = v_to_balance,
    refund_breakdown = coalesce(p_payload->'refund_breakdown', '[]'::jsonb), session_id = v_session.id
  where id = v_return.id returning * into v_return;

  perform public.write_audit(case when v_is_void then 'sales.void' else 'sales.return' end, 'sales', v_sale.id::text,
    jsonb_build_object('folio', v_sale.folio, 'amount', v_total, 'refund_method', v_method, 'reason', p_payload->>'reason'),
    v_sale.register_id);

  return public.op_end(v_op, 'sale_return',
    jsonb_build_object('return', to_jsonb(v_return), 'refund', v_refund, 'applied_to_balance', v_to_balance));
end $$;


-- =====================================================================
-- 7. Compras (C1, M8, factura repetida)
-- =====================================================================
create or replace function public.invoice_key(p text) returns text
language sql immutable as $$
  select case when lower(btrim(coalesce(p, ''))) ~ '^(s/?n|n/?a|sin.*|[-0. ]*)$' then null else lower(btrim(p)) end
$$;

create or replace function public.process_purchase(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('purchases.manage');
  v_purchase public.purchases;
  v_item jsonb;
  v_product public.products;
  v_qty numeric; v_factor numeric; v_base_qty numeric; v_unit_cost numeric; v_base_cost numeric; v_new_cost numeric;
  v_line numeric; v_subtotal numeric := 0; v_margin numeric;
  v_method text := coalesce(p_payload->>'cost_method', 'average');
  v_update_cost boolean := coalesce((p_payload->>'update_cost')::boolean, true);
  v_warnings jsonb := '[]'::jsonb;
  v_from_register boolean := coalesce((p_payload->>'paid_from_register')::boolean, false);
  v_session public.cash_sessions;
  v_mov public.cash_movements;
  v_op uuid := nullif(p_payload->>'client_uuid', '')::uuid;
  v_prev jsonb := public.op_begin(v_op, 'purchase');
begin
  if v_prev is not null then return v_prev; end if;
  if public.invoice_key(p_payload->>'invoice_number') is not null and exists (
    select 1 from public.purchases
    where branch_id = v_profile.branch_id and supplier_id = nullif(p_payload->>'supplier_id', '')::uuid
      and public.invoice_key(invoice_number) = public.invoice_key(p_payload->>'invoice_number')) then
    raise exception 'La factura % de este proveedor ya está registrada', btrim(p_payload->>'invoice_number') using errcode = 'P0001';
  end if;
  if jsonb_array_length(coalesce(p_payload->'items', '[]'::jsonb)) = 0 then raise exception 'La compra no tiene artículos'; end if;
  perform public.rpc_write_begin();

  -- Origen del pago: si sale de la caja, la caja debe estar abierta (se registra una salida de efectivo)
  if v_from_register then
    select * into v_session from public.cash_sessions
     where id = nullif(p_payload->>'session_id', '')::uuid for update;
    if v_session.id is null or v_session.status <> 'open' then
      raise exception 'La caja no está abierta: registre la compra como «fuera de caja» o abra la caja';
    end if;
    if v_session.branch_id <> v_profile.branch_id then raise exception 'Caja de otra sucursal'; end if;
  end if;

  insert into public.purchases(branch_id, supplier_id, invoice_number, invoice_date, cost_method, tax_total, notes, user_id,
                               paid_from_register, session_id)
  values (v_profile.branch_id, nullif(p_payload->>'supplier_id', '')::uuid, p_payload->>'invoice_number',
          coalesce(nullif(p_payload->>'invoice_date', '')::date, current_date), v_method,
          coalesce((p_payload->>'tax_total')::numeric, 0), p_payload->>'notes', v_profile.id,
          v_from_register, case when v_from_register then v_session.id end)
  returning * into v_purchase;

  for v_item in select * from jsonb_array_elements(p_payload->'items') loop
    select * into v_product from public.products
    where id = (v_item->>'product_id')::uuid and branch_id = v_profile.branch_id for update;
    if v_product.id is null then raise exception 'Producto no encontrado'; end if;
    if v_product.is_kit then raise exception 'Los kits no se compran; compre sus componentes (%)', v_product.name; end if;

    v_qty := (v_item->>'quantity')::numeric;
    v_factor := coalesce((v_item->>'factor')::numeric, 1);
    v_unit_cost := (v_item->>'unit_cost')::numeric;
    if v_qty is null or v_qty <= 0 or v_factor <= 0 or v_unit_cost is null or v_unit_cost < 0 then
      raise exception 'Datos inválidos en la línea de %', v_product.name;
    end if;
    v_base_qty := round(v_qty * v_factor, 3);
    v_base_cost := round(v_unit_cost / v_factor, 4);
    v_line := round(v_qty * v_unit_cost, 2);

    if not v_update_cost then
      v_new_cost := v_product.cost;
    elsif v_method = 'last' or greatest(v_product.stock, 0) + v_base_qty = 0 then
      v_new_cost := v_base_cost;
    else
      v_new_cost := round((greatest(v_product.stock, 0) * v_product.cost + v_base_qty * v_base_cost)
                          / (greatest(v_product.stock, 0) + v_base_qty), 4);
    end if;

    insert into public.purchase_items(purchase_id, product_id, unit_name, quantity, factor, base_quantity, unit_cost,
                                      base_unit_cost, total, previous_cost, new_cost)
    values (v_purchase.id, v_product.id, coalesce(nullif(v_item->>'unit_name', ''), 'Unidad'), v_qty, v_factor, v_base_qty,
            v_unit_cost, v_base_cost, v_line, v_product.cost, v_new_cost);

    if v_update_cost then
      update public.products set cost = v_new_cost where id = v_product.id;
    end if;
    perform public.move_stock(v_product.id, v_base_qty, 'purchase', 'purchase', v_purchase.id,
      coalesce(p_payload->>'invoice_number', '') || ' ' || v_qty || ' ' || coalesce(v_item->>'unit_name', '') || ' x' || v_factor,
      false);

    if v_product.price > 0 then
      v_margin := round((v_product.price - v_new_cost) / v_product.price * 100, 2);
      if v_margin < v_product.min_margin_pct then
        v_warnings := v_warnings || jsonb_build_object('product_id', v_product.id, 'name', v_product.name,
          'price', v_product.price, 'new_cost', v_new_cost, 'margin_pct', v_margin, 'min_margin_pct', v_product.min_margin_pct);
      end if;
    end if;
    v_subtotal := v_subtotal + v_line;
  end loop;

  update public.purchases set subtotal = v_subtotal, total = v_subtotal + tax_total where id = v_purchase.id
  returning * into v_purchase;

  if v_from_register and v_purchase.total > 0 then
    perform public.assert_session_cash(v_session.id, v_purchase.total);
    insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
    values (v_session.id, v_session.branch_id, v_session.register_id, 'withdrawal', -v_purchase.total, '[]'::jsonb,
            'Compra' || coalesce(' #' || nullif(btrim(v_purchase.invoice_number), ''), ''), v_profile.id)
    returning * into v_mov;
    update public.purchases set cash_movement_id = v_mov.id where id = v_purchase.id returning * into v_purchase;
  end if;

  perform public.write_audit('purchases.create', 'purchases', v_purchase.id::text,
    jsonb_build_object('invoice', v_purchase.invoice_number, 'total', v_purchase.total, 'from_register', v_from_register),
    case when v_from_register then v_session.register_id end);
  return public.op_end(v_op, 'purchase', jsonb_build_object('purchase', to_jsonb(v_purchase), 'margin_warnings', v_warnings));
end $$;

create or replace function public.update_purchase(p_purchase_id uuid, p_payload jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission(null);
  v_purchase public.purchases;
  v_before jsonb;
  v_old_items jsonb;
  v_reason text := btrim(coalesce(p_payload->>'reason', ''));
  v_update_cost boolean := coalesce((p_payload->>'update_cost')::boolean, true);
  v_item jsonb;
  r record;
  v_product public.products;
  v_qty numeric; v_factor numeric; v_base_qty numeric; v_unit_cost numeric; v_base_cost numeric;
  v_line numeric; v_subtotal numeric := 0; v_new_cost numeric; v_prev_cost numeric; v_stock_before numeric;
  v_target numeric; v_delta numeric; v_note text;
  v_result jsonb := '[]'::jsonb;
  v_old_total numeric;
  v_cash_diff numeric := 0;
  v_cash_amount numeric := 0;      -- efecto neto en la caja: + depósito / − salida
  v_cash_skipped boolean := false; -- había que mover caja pero ese turno ya está cerrado
  v_was_reg boolean;
  v_now_reg boolean;
  v_session public.cash_sessions;
  v_mov public.cash_movements;
  v_ref text;
begin
  if v_profile.role <> 'admin' then
    raise exception 'Solo el administrador puede editar compras' using errcode = '42501';
  end if;
  if v_reason = '' then raise exception 'Indique el motivo de la corrección'; end if;
  if jsonb_array_length(coalesce(p_payload->'items', '[]'::jsonb)) = 0 then
    raise exception 'La compra debe tener al menos un artículo (para quitarla completa use Eliminar compra)';
  end if;

  select * into v_purchase from public.purchases
  where id = p_purchase_id and branch_id = v_profile.branch_id for update;
  if v_purchase.id is null then raise exception 'Compra no encontrada'; end if;
  v_before := to_jsonb(v_purchase);
  v_old_total := v_purchase.total;
  v_was_reg := coalesce(v_purchase.paid_from_register, false);
  v_now_reg := coalesce((p_payload->>'paid_from_register')::boolean, v_was_reg);
  if v_now_reg and not v_was_reg then
    select * into v_session from public.cash_sessions where id = nullif(p_payload->>'session_id', '')::uuid for update;
    if v_session.id is null or v_session.status <> 'open' or v_session.branch_id <> v_profile.branch_id then
      raise exception 'La caja no está abierta: deje la compra como «fuera de caja» o abra la caja';
    end if;
  end if;
  select coalesce(jsonb_agg(to_jsonb(pi) order by pi.id), '[]'::jsonb) into v_old_items
  from public.purchase_items pi where pi.purchase_id = v_purchase.id;

  perform public.rpc_write_begin();
  v_note := 'Compra corregida ' || coalesce(nullif(p_payload->>'invoice_number', ''), nullif(v_purchase.invoice_number, ''), 's/n')
            || ': ' || v_reason;

  -- Validar líneas nuevas
  for v_item in select * from jsonb_array_elements(p_payload->'items') loop
    select * into v_product from public.products
    where id = (v_item->>'product_id')::uuid and branch_id = v_profile.branch_id;
    if v_product.id is null then raise exception 'Producto no encontrado'; end if;
    if v_product.is_kit then raise exception 'Los kits no se compran (%)', v_product.name; end if;
    v_qty := (v_item->>'quantity')::numeric;
    v_factor := coalesce((v_item->>'factor')::numeric, 1);
    v_unit_cost := (v_item->>'unit_cost')::numeric;
    if v_qty is null or v_qty <= 0 or v_factor <= 0 or v_unit_cost is null or v_unit_cost < 0 then
      raise exception 'Datos inválidos en la línea de %', v_product.name;
    end if;
  end loop;

  -- Resumen por producto: cantidad anterior vs nueva
  create temp table if not exists _purchase_edit (
    product_id uuid primary key, old_qty numeric, new_qty numeric,
    old_prev_cost numeric, old_new_cost numeric, apply_cost boolean, run_cost numeric, run_stock numeric
  ) on commit drop;
  delete from _purchase_edit where true; -- Supabase exige WHERE en DELETE

  insert into _purchase_edit(product_id, old_qty, new_qty, old_prev_cost, old_new_cost)
  select pi.product_id, sum(pi.base_quantity), 0,
         (array_agg(pi.previous_cost order by pi.id))[1], (array_agg(pi.new_cost order by pi.id desc))[1]
  from public.purchase_items pi where pi.purchase_id = v_purchase.id group by pi.product_id;

  for v_item in select * from jsonb_array_elements(p_payload->'items') loop
    v_base_qty := round((v_item->>'quantity')::numeric * coalesce((v_item->>'factor')::numeric, 1), 3);
    insert into _purchase_edit(product_id, old_qty, new_qty) values ((v_item->>'product_id')::uuid, 0, v_base_qty)
    on conflict (product_id) do update set new_qty = _purchase_edit.new_qty + excluded.new_qty;
  end loop;

  -- Aplicar diferencias de stock y decidir si se recalcula el costo
  for r in select * from _purchase_edit loop
    select * into v_product from public.products where id = r.product_id for update;
    continue when v_product.id is null;
    v_delta := round(r.new_qty - r.old_qty, 3);
    if v_delta < 0 then
      v_target := greatest(v_product.stock + v_delta, least(v_product.stock, 0));
      v_delta := round(v_target - v_product.stock, 3);
    end if;
    if v_delta <> 0 then
      perform public.move_stock(r.product_id, v_delta, 'purchase', 'purchase_edit', v_purchase.id, v_note, false);
    end if;

    update _purchase_edit set
      apply_cost = v_update_cost
        and not exists (
          select 1 from public.purchase_items pi3 join public.purchases p3 on p3.id = pi3.purchase_id
          where pi3.product_id = r.product_id and p3.id <> v_purchase.id and p3.created_at > v_purchase.created_at)
        and (r.old_qty = 0 or v_product.cost = r.old_new_cost),
      run_cost = case when r.old_qty > 0 then r.old_prev_cost else v_product.cost end,
      run_stock = greatest(v_product.stock + v_delta - r.new_qty, 0)
    where product_id = r.product_id;

    if r.old_qty <> r.new_qty then
      v_result := v_result || jsonb_build_object('product_id', r.product_id, 'name', v_product.name,
        'old_qty', r.old_qty, 'new_qty', r.new_qty, 'stock_delta', v_delta,
        'clamped', (r.new_qty - r.old_qty) < 0 and v_delta > (r.new_qty - r.old_qty));
    end if;
  end loop;

  -- Reemplazar renglones
  delete from public.purchase_items where purchase_id = v_purchase.id;

  for v_item in select * from jsonb_array_elements(p_payload->'items') loop
    select * into v_product from public.products where id = (v_item->>'product_id')::uuid;
    select * into r from _purchase_edit where product_id = v_product.id;
    v_qty := (v_item->>'quantity')::numeric;
    v_factor := coalesce((v_item->>'factor')::numeric, 1);
    v_unit_cost := (v_item->>'unit_cost')::numeric;
    v_base_qty := round(v_qty * v_factor, 3);
    v_base_cost := round(v_unit_cost / v_factor, 4);
    v_line := round(v_qty * v_unit_cost, 2);
    v_prev_cost := r.run_cost;
    v_stock_before := r.run_stock;

    if not r.apply_cost then
      v_new_cost := v_product.cost;
    elsif v_purchase.cost_method = 'last' or v_stock_before + v_base_qty = 0 then
      v_new_cost := v_base_cost;
    else
      v_new_cost := round((v_stock_before * v_prev_cost + v_base_qty * v_base_cost) / (v_stock_before + v_base_qty), 4);
    end if;

    insert into public.purchase_items(purchase_id, product_id, unit_name, quantity, factor, base_quantity, unit_cost,
                                      base_unit_cost, total, previous_cost, new_cost)
    values (v_purchase.id, v_product.id, coalesce(nullif(v_item->>'unit_name', ''), 'Unidad'), v_qty, v_factor, v_base_qty,
            v_unit_cost, v_base_cost, v_line, v_prev_cost, v_new_cost);

    if r.apply_cost then
      update public.products set cost = v_new_cost where id = v_product.id;
    end if;
    update _purchase_edit set run_cost = v_new_cost, run_stock = v_stock_before + v_base_qty where product_id = v_product.id;
    v_subtotal := v_subtotal + v_line;
  end loop;

  -- Productos que se quitaron de la compra: revertir su costo si esta compra fue la última en cambiarlo
  for r in select * from _purchase_edit where new_qty = 0 and apply_cost and old_prev_cost is distinct from old_new_cost loop
    update public.products set cost = r.old_prev_cost where id = r.product_id;
  end loop;

  update public.purchases set
    supplier_id = nullif(p_payload->>'supplier_id', '')::uuid,
    invoice_number = nullif(btrim(coalesce(p_payload->>'invoice_number', '')), ''),
    invoice_date = coalesce(nullif(p_payload->>'invoice_date', '')::date, invoice_date),
    tax_total = round(coalesce((p_payload->>'tax_total')::numeric, tax_total), 2),
    notes = nullif(btrim(coalesce(p_payload->>'notes', '')), ''),
    subtotal = round(v_subtotal, 2),
    total = round(v_subtotal + coalesce((p_payload->>'tax_total')::numeric, tax_total), 2)
  where id = v_purchase.id
  returning * into v_purchase;

  -- Caja: diferencia del total y/o cambio del origen del pago
  v_cash_diff := round(v_purchase.total - v_old_total, 2);
  v_ref := coalesce(' #' || nullif(btrim(v_purchase.invoice_number), ''), '');
  if v_was_reg and v_now_reg then
    if v_cash_diff <> 0 then
      select * into v_session from public.cash_sessions where id = v_purchase.session_id for update;
      if v_session.id is not null and v_session.status = 'open' then
        perform public.assert_session_cash(v_session.id, v_cash_diff);
        insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
        values (v_session.id, v_session.branch_id, v_session.register_id,
                case when v_cash_diff > 0 then 'withdrawal' else 'deposit' end::public.cash_movement_type,
                -v_cash_diff, '[]'::jsonb, 'Corrección de compra' || v_ref, v_profile.id);
        v_cash_amount := -v_cash_diff;
      else
        v_cash_skipped := true;
      end if;
    end if;
  elsif v_now_reg and not v_was_reg then
    -- Fuera de caja → caja: sale el total del turno abierto (v_session validado arriba)
    if v_purchase.total > 0 then
      perform public.assert_session_cash(v_session.id, v_purchase.total);
      insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
      values (v_session.id, v_session.branch_id, v_session.register_id, 'withdrawal', -v_purchase.total, '[]'::jsonb,
              'Compra' || v_ref || ' (pagada desde caja)', v_profile.id)
      returning * into v_mov;
      v_cash_amount := -v_purchase.total;
    end if;
    update public.purchases set paid_from_register = true, session_id = v_session.id, cash_movement_id = v_mov.id
    where id = v_purchase.id returning * into v_purchase;
  elsif v_was_reg and not v_now_reg then
    -- Caja → fuera de caja: vuelve a la caja lo que salió, si ese turno sigue abierto
    if v_old_total > 0 then
      select * into v_session from public.cash_sessions where id = v_purchase.session_id for update;
      if v_session.id is not null and v_session.status = 'open' then
        insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
        values (v_session.id, v_session.branch_id, v_session.register_id, 'deposit', v_old_total, '[]'::jsonb,
                'Compra' || v_ref || ' pasada a fuera de caja', v_profile.id);
        v_cash_amount := v_old_total;
      else
        v_cash_skipped := true;
      end if;
    end if;
    update public.purchases set paid_from_register = false, session_id = null, cash_movement_id = null
    where id = v_purchase.id returning * into v_purchase;
  end if;

  perform public.write_audit('purchases.update', 'purchases', v_purchase.id::text,
    jsonb_build_object('invoice', v_purchase.invoice_number, 'reason', v_reason,
                       'before', v_before, 'old_items', v_old_items,
                       'after', to_jsonb(v_purchase), 'stock', v_result,
                       'paid_from_register_before', v_was_reg, 'paid_from_register_after', v_now_reg,
                       'cash_amount', v_cash_amount, 'cash_skipped', v_cash_skipped),
    case when v_cash_amount <> 0 then v_session.register_id end);

  return jsonb_build_object(
    'cash_amount', v_cash_amount,
    'cash_skipped', v_cash_skipped,
    'paid_from_register', v_now_reg,
    'purchase', to_jsonb(v_purchase),
    'items', (select coalesce(jsonb_agg(to_jsonb(pi) order by pi.id), '[]'::jsonb)
              from public.purchase_items pi where pi.purchase_id = v_purchase.id),
    'products', v_result);
end $$;


-- =====================================================================
-- 8. Conteo físico: ajusta contra el stock del momento en que se contó (A5)
-- =====================================================================
alter table public.inventory_count_items add column if not exists counted_at timestamptz;

create or replace function public.tg_count_snapshot() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.counted is distinct from old.counted then
    if new.counted is null then
      new.counted_at := null;
    else
      select stock into new.expected from public.products where id = new.product_id;
      new.counted_at := now();
    end if;
  end if;
  return new;
end $$;
drop trigger if exists count_snapshot on public.inventory_count_items;
create trigger count_snapshot before update on public.inventory_count_items
for each row execute function public.tg_count_snapshot();

create or replace function public.apply_inventory_count(p_count_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('inventory.adjust');
  v_count public.inventory_counts;
  r record;
  v_adjusted int := 0;
  v_diff numeric;
begin
  select * into v_count from public.inventory_counts where id = p_count_id for update;
  if v_count.id is null or v_count.branch_id <> v_profile.branch_id then raise exception 'Conteo no encontrado'; end if;
  if v_count.status <> 'open' then raise exception 'El conteo ya fue aplicado o cancelado'; end if;

  for r in
    select ci.*, p.stock, p.name from public.inventory_count_items ci
    join public.products p on p.id = ci.product_id
    where ci.count_id = p_count_id and ci.counted is not null
    for update of p
  loop
    v_diff := r.counted - case when r.counted_at is null then r.stock else r.expected end;
    continue when abs(v_diff) < 0.001;
    if coalesce(btrim(r.reason), '') = '' and coalesce(btrim(v_count.notes), '') = '' then
      raise exception 'Falta el motivo del ajuste para "%"', r.name;
    end if;
    perform public.move_stock(r.product_id, v_diff, 'count', 'inventory_count', p_count_id,
                              coalesce(nullif(btrim(r.reason), ''), v_count.notes), false);
    v_adjusted := v_adjusted + 1;
  end loop;

  update public.inventory_counts set status = 'applied', applied_by = v_profile.id, applied_at = now() where id = p_count_id;
  perform public.write_audit('inventory.count_applied', 'inventory_counts', p_count_id::text,
    jsonb_build_object('name', v_count.name, 'adjusted_products', v_adjusted), null);
  return jsonb_build_object('adjusted', v_adjusted);
end $$;


-- =====================================================================
-- 9. Abonos: detalle por factura en su propia tabla
-- =====================================================================
create table if not exists public.credit_payment_allocations (
  payment_id uuid not null references public.customer_credit_payments(id) on delete cascade,
  sale_id uuid not null references public.sales(id),
  amount numeric(14,2) not null check (amount > 0),
  primary key (payment_id, sale_id)
);
create index if not exists credit_payment_allocations_sale_idx on public.credit_payment_allocations(sale_id);
alter table public.credit_payment_allocations enable row level security;
revoke insert, update, delete on public.credit_payment_allocations from anon, authenticated;
drop policy if exists credit_payment_allocations_read on public.credit_payment_allocations;
create policy credit_payment_allocations_read on public.credit_payment_allocations for select to authenticated
  using (exists (select 1 from public.customer_credit_payments c where c.id = payment_id and c.branch_id = public.current_branch_id()));
insert into public.credit_payment_allocations(payment_id, sale_id, amount)
select c.id, (a->>'sale_id')::uuid, (a->>'amount')::numeric
from public.customer_credit_payments c cross join lateral jsonb_array_elements(c.allocations) a
where (a->>'amount')::numeric > 0 and exists (select 1 from public.sales s where s.id = (a->>'sale_id')::uuid)
on conflict do nothing;

create or replace function public.register_credit_payment(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('customers.manage');
  v_customer public.customers;
  v_session public.cash_sessions;
  v_amount numeric := round((p_payload->>'amount')::numeric, 2);
  v_method text := coalesce(p_payload->>'method', 'cash');
  v_left numeric;
  v_apply numeric;
  v_alloc jsonb := '[]'::jsonb;
  v_payment public.customer_credit_payments;
  s record;
  v_op uuid := nullif(p_payload->>'client_uuid', '')::uuid;
  v_prev jsonb := public.op_begin(v_op, 'credit_payment');
begin
  if v_prev is not null then return v_prev; end if;
  select * into v_customer from public.customers where id = (p_payload->>'customer_id')::uuid for update;
  if v_customer.id is null or v_customer.branch_id <> v_profile.branch_id then raise exception 'Cliente no encontrado'; end if;
  if v_amount is null or v_amount <= 0 then raise exception 'Monto inválido'; end if;
  if v_amount > v_customer.balance then raise exception 'El abono supera el saldo pendiente (C$ %)', v_customer.balance; end if;

  perform public.rpc_write_begin();
  v_left := v_amount;
  for s in
    select id, folio, balance_due from public.sales
    where customer_id = v_customer.id and balance_due > 0 and status <> 'voided'
      and (nullif(p_payload->>'sale_id', '') is null or id = (p_payload->>'sale_id')::uuid)
    order by created_at
    for update
  loop
    exit when v_left <= 0;
    v_apply := least(v_left, s.balance_due);
    update public.sales set balance_due = balance_due - v_apply where id = s.id;
    v_alloc := v_alloc || jsonb_build_object('sale_id', s.id, 'folio', s.folio, 'amount', v_apply);
    v_left := v_left - v_apply;
  end loop;
  if v_left > 0.004 then raise exception 'El abono supera el saldo de las facturas seleccionadas'; end if;

  update public.customers set balance = balance - v_amount where id = v_customer.id returning * into v_customer;

  if v_method = 'cash' then
    select * into v_session from public.cash_sessions where id = (p_payload->>'session_id')::uuid for update;
    if v_session.id is null or v_session.status <> 'open' then raise exception 'Se requiere un turno de caja abierto para abonos en efectivo'; end if;
    if abs(public.breakdown_total(p_payload->'received_breakdown') - public.breakdown_total(p_payload->'change_breakdown') - v_amount) > 0.004 then
      raise exception 'El efectivo recibido menos el vuelto no coincide con el abono';
    end if;
    perform public.apply_drawer_breakdown(v_session, p_payload->'received_breakdown', 1);
    perform public.apply_drawer_breakdown(v_session, p_payload->'change_breakdown', -1);
    insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
    values (v_session.id, v_session.branch_id, v_session.register_id, 'credit_payment', v_amount,
            coalesce(p_payload->'received_breakdown', '[]'::jsonb), 'Abono de ' || v_customer.name, v_profile.id);
  end if;

  insert into public.customer_credit_payments(customer_id, branch_id, session_id, user_id, amount, method, reference,
                                              received_breakdown, change_breakdown, allocations, balance_after)
  values (v_customer.id, v_customer.branch_id, v_session.id, v_profile.id, v_amount, v_method::public.payment_method,
          p_payload->>'reference', coalesce(p_payload->'received_breakdown', '[]'::jsonb),
          coalesce(p_payload->'change_breakdown', '[]'::jsonb), v_alloc, v_customer.balance)
  returning * into v_payment;

  insert into public.credit_payment_allocations(payment_id, sale_id, amount)
  select v_payment.id, (a->>'sale_id')::uuid, (a->>'amount')::numeric from jsonb_array_elements(v_alloc) a;

  return public.op_end(v_op, 'credit_payment', jsonb_build_object('payment', to_jsonb(v_payment), 'customer', to_jsonb(v_customer)));
end $$;


-- =====================================================================
-- 10. Producto: guardar todo o nada (M11) y auditar todos los precios (M4)
-- =====================================================================
create or replace function public.tg_products_before() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_extra text;
begin
  if tg_op = 'UPDATE' then
    if new.stock is distinct from old.stock and not public.is_rpc_write() then
      raise exception 'El stock solo se modifica mediante ventas, compras, ajustes o conteos (kardex)' using errcode = '42501';
    end if;
    if new.cost is distinct from old.cost and not public.is_rpc_write() and not public.has_permission('catalog.edit_cost') then
      raise exception 'Permiso requerido: catalog.edit_cost' using errcode = '42501';
    end if;
    if new.price2 is distinct from old.price2 or new.price3 is distinct from old.price3 then
      insert into public.audit_logs(branch_id, user_id, action, entity, entity_id, details)
      values (new.branch_id, auth.uid(), 'product.price_change', 'products', new.id::text,
              jsonb_build_object('name', new.name, 'old_price2', old.price2, 'new_price2', new.price2,
                                 'old_price3', old.price3, 'new_price3', new.price3));
    end if;
    if new.price is distinct from old.price then
      insert into public.audit_logs(branch_id, user_id, action, entity, entity_id, details)
      values (new.branch_id, auth.uid(), 'product.price_change', 'products', new.id::text,
              jsonb_build_object('name', new.name, 'old_price', old.price, 'new_price', new.price));
    end if;
    new.updated_at := now();
  else
    if new.cost > 0 and not public.has_permission('catalog.edit_cost') and not public.has_permission('catalog.edit') then
      new.cost := 0;
    end if;
    new.created_by := coalesce(new.created_by, auth.uid());
  end if;

  select concat_ws(' ', b.name, c.name, sc.name) into v_extra
  from (select 1) x
  left join public.brands b on b.id = new.brand_id
  left join public.categories c on c.id = new.category_id
  left join public.subcategories sc on sc.id = new.subcategory_id;

  new.search_text := public.normalize_search(concat_ws(' ', new.name, new.sku, new.barcode, new.specs, v_extra,
    (select string_agg(a.alias, ' ') from public.product_aliases a where a.product_id = new.id),
    (select string_agg(concat_ws(' ', pp.name, pp.barcode), ' ') from public.product_presentations pp where pp.product_id = new.id)));
  return new;
end $$;

create or replace function public.tg_presentation_price_audit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.price is distinct from old.price or new.factor is distinct from old.factor then
    insert into public.audit_logs(branch_id, user_id, action, entity, entity_id, details)
    select p.branch_id, auth.uid(), 'product.price_change', 'products', p.id::text,
           jsonb_build_object('name', p.name, 'presentation', new.name, 'old_price', old.price, 'new_price', new.price,
                              'old_factor', old.factor, 'new_factor', new.factor)
    from public.products p where p.id = new.product_id;
  end if;
  return new;
end $$;
drop trigger if exists presentation_price_audit on public.product_presentations;
create trigger presentation_price_audit after update on public.product_presentations
for each row execute function public.tg_presentation_price_audit();

create or replace function public.save_product(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission(null);
  v_id uuid := nullif(p_payload->>'id', '')::uuid;
  v_new boolean := nullif(p_payload->>'id', '') is null;
  v_in public.products := jsonb_populate_record(null::public.products, p_payload->'product');
  v_row public.products;
  v_kit uuid;
  v_kept uuid[] := '{}';
  v_pid uuid;
  e jsonb;
  r record;
  i int := 0;
begin
  if not (public.has_permission('catalog.edit') or (v_new and public.has_permission('pos.create_product'))) then
    raise exception 'Permiso requerido: catalog.edit' using errcode = '42501';
  end if;
  if coalesce(btrim(v_in.name), '') = '' then raise exception 'El nombre del producto es obligatorio'; end if;

  if v_new then
    insert into public.products(branch_id, sku, barcode, name, specs, description, brand_id, category_id, subcategory_id,
      base_unit_id, cost, price, price2, price3, is_taxable, tax_rate, min_margin_pct, stock, min_stock, reorder_qty,
      allow_fraction, price_locked, is_kit, aisle, shelf, bin, preferred_supplier_id, active)
    values (v_profile.branch_id, v_in.sku, v_in.barcode, btrim(v_in.name), v_in.specs, v_in.description, v_in.brand_id,
      v_in.category_id, v_in.subcategory_id, v_in.base_unit_id, coalesce(v_in.cost, 0), coalesce(v_in.price, 0),
      coalesce(v_in.price2, 0), coalesce(v_in.price3, 0), coalesce(v_in.is_taxable, true), coalesce(v_in.tax_rate, 15),
      coalesce(v_in.min_margin_pct, 20), case when v_in.is_kit then 0 else coalesce(v_in.stock, 0) end,
      coalesce(v_in.min_stock, 0), coalesce(v_in.reorder_qty, 0), coalesce(v_in.allow_fraction, false),
      coalesce(v_in.price_locked, true), coalesce(v_in.is_kit, false), v_in.aisle, v_in.shelf, v_in.bin,
      v_in.preferred_supplier_id, coalesce(v_in.active, true))
    returning * into v_row;
  else
    select * into v_row from public.products where id = v_id and branch_id = v_profile.branch_id for update;
    if v_row.id is null then raise exception 'Producto no encontrado'; end if;
    update public.products set
      sku = v_in.sku, barcode = v_in.barcode, name = btrim(v_in.name), specs = v_in.specs, description = v_in.description,
      brand_id = v_in.brand_id, category_id = v_in.category_id, subcategory_id = v_in.subcategory_id,
      base_unit_id = v_in.base_unit_id,
      -- Solo cambia el costo si el usuario lo editó: no pisa el que dejó una compra mientras el formulario estaba abierto.
      cost = case when v_in.cost is null or v_in.cost = nullif(p_payload->>'original_cost', '')::numeric then cost else v_in.cost end,
      price = coalesce(v_in.price, 0), price2 = coalesce(v_in.price2, 0), price3 = coalesce(v_in.price3, 0),
      is_taxable = coalesce(v_in.is_taxable, is_taxable), tax_rate = coalesce(v_in.tax_rate, tax_rate),
      min_margin_pct = coalesce(v_in.min_margin_pct, min_margin_pct), min_stock = coalesce(v_in.min_stock, 0),
      reorder_qty = coalesce(v_in.reorder_qty, 0), allow_fraction = coalesce(v_in.allow_fraction, false),
      price_locked = coalesce(v_in.price_locked, true), is_kit = coalesce(v_in.is_kit, false),
      aisle = v_in.aisle, shelf = v_in.shelf, bin = v_in.bin, preferred_supplier_id = v_in.preferred_supplier_id,
      active = coalesce(v_in.active, true)
    where id = v_id returning * into v_row;
  end if;
  v_id := v_row.id;

  -- Presentaciones: quitar las eliminadas (si ya se vendieron, se desactivan) y guardar las demás.
  select coalesce(array_agg((x->>'id')::uuid), '{}') into v_kept
  from jsonb_array_elements(coalesce(p_payload->'presentations', '[]'::jsonb)) x
  where nullif(x->>'id', '') is not null
    and exists (select 1 from public.product_presentations pp where pp.id = (x->>'id')::uuid and pp.product_id = v_id and pp.active);
  for r in select id from public.product_presentations where product_id = v_id and active and not (id = any(v_kept)) loop
    begin
      delete from public.product_presentations where id = r.id;
    exception when foreign_key_violation then
      update public.product_presentations set active = false, barcode = null where id = r.id;
    end;
  end loop;
  for e in select * from jsonb_array_elements(coalesce(p_payload->'presentations', '[]'::jsonb)) loop
    i := i + 1;
    v_pid := nullif(e->>'id', '')::uuid;
    if v_pid is not null and v_pid = any(v_kept) then
      update public.product_presentations set name = btrim(e->>'name'), barcode = nullif(btrim(e->>'barcode'), ''),
        factor = (e->>'factor')::numeric, price = (e->>'price')::numeric, sort = i,
        unit_id = nullif(e->>'unit_id', '')::uuid, unit_qty = nullif(e->>'unit_qty', '')::numeric
      where id = v_pid;
    else
      insert into public.product_presentations(product_id, name, barcode, factor, price, sort, unit_id, unit_qty)
      values (v_id, btrim(e->>'name'), nullif(btrim(e->>'barcode'), ''), (e->>'factor')::numeric, (e->>'price')::numeric, i,
              nullif(e->>'unit_id', '')::uuid, nullif(e->>'unit_qty', '')::numeric);
    end if;
  end loop;

  delete from public.product_aliases where product_id = v_id;
  insert into public.product_aliases(product_id, alias)
  select distinct on (public.normalize_search(a)) v_id, btrim(a)
  from jsonb_array_elements_text(coalesce(p_payload->'aliases', '[]'::jsonb)) a where btrim(a) <> '';

  delete from public.product_relations where product_id = v_id;
  insert into public.product_relations(product_id, related_id, relation)
  select v_id, (x->>'related_id')::uuid, (x->>'relation')::public.relation_type
  from jsonb_array_elements(coalesce(p_payload->'relations', '[]'::jsonb)) x
  where nullif(x->>'related_id', '') is not null and (x->>'related_id')::uuid <> v_id
  on conflict do nothing;

  delete from public.product_kits where product_id = v_id;
  if v_row.is_kit and jsonb_array_length(coalesce(p_payload->'kit_components', '[]'::jsonb)) > 0 then
    insert into public.product_kits(product_id) values (v_id) returning id into v_kit;
    insert into public.product_kit_items(kit_id, component_id, quantity)
    select v_kit, (x->>'component_id')::uuid, (x->>'quantity')::numeric
    from jsonb_array_elements(p_payload->'kit_components') x
    where (x->>'component_id')::uuid <> v_id and (x->>'quantity')::numeric > 0;
  end if;

  select * into v_row from public.products where id = v_id;
  return to_jsonb(v_row);
end $$;
revoke execute on function public.save_product(jsonb) from public, anon;
grant execute on function public.save_product(jsonb) to authenticated;


-- =====================================================================
-- 11. Cotizaciones facturadas: no se pueden cambiar ni borrar (M6)
-- =====================================================================
create or replace function public.tg_quote_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'converted' and not public.is_rpc_write() and auth.uid() is not null
     and (tg_op = 'DELETE' or (to_jsonb(new) - 'customer_id' - 'converted_sale_id')
                           is distinct from (to_jsonb(old) - 'customer_id' - 'converted_sale_id')) then
    raise exception 'La cotización #% ya fue facturada y no se puede modificar', old.folio using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists quote_guard on public.quotes;
create trigger quote_guard before update or delete on public.quotes for each row execute function public.tg_quote_guard();

create or replace function public.tg_quote_items_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_rpc_write()
     and exists (select 1 from public.quotes q where q.status = 'converted'
                 and q.id = case when tg_op = 'INSERT' then new.quote_id else old.quote_id end) then
    if tg_op <> 'UPDATE' or (to_jsonb(new) - 'product_id' - 'presentation_id')
                            is distinct from (to_jsonb(old) - 'product_id' - 'presentation_id') then
      raise exception 'La cotización ya fue facturada y no se puede modificar' using errcode = '42501';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists quote_items_guard on public.quote_items;
create trigger quote_items_guard before insert or update or delete on public.quote_items
for each row execute function public.tg_quote_items_guard();


-- =====================================================================
-- 12. Ventas importadas con descuento (M12)
-- =====================================================================
create or replace function public.import_historical_sales(p_payload jsonb, p_deduct_stock boolean default false)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles;
  v_branch uuid := public.current_branch_id();
  v_register uuid;
  v_session uuid;
  v_sale public.sales;
  v_prod public.products;
  s jsonb;
  it jsonb;
  v_ref text;
  v_ts timestamptz;
  v_qty numeric; v_price numeric; v_disc numeric; v_gross numeric; v_line numeric;
  v_sub numeric; v_disc_tot numeric; v_cost numeric; v_total numeric;
  v_imported int := 0;
  v_skipped int := 0;
begin
  v_profile := public.require_permission('settings.manage');
  perform public.rpc_write_begin();

  select id into v_register from public.cash_registers where branch_id = v_branch order by created_at limit 1;
  if v_register is null then raise exception 'No hay caja registradora configurada'; end if;

  select id into v_session from public.cash_sessions
   where register_id = v_register and status = 'closed' and closing_notes = 'IMPORTACION_VENTAS' limit 1;
  if v_session is null then
    insert into public.cash_sessions(branch_id, register_id, opened_by, opened_at, status, closed_by, closed_at,
                                     expected_cash, counted_cash, difference, closing_notes)
    values (v_branch, v_register, v_profile.id, now(), 'closed', v_profile.id, now(), 0, 0, 0, 'IMPORTACION_VENTAS')
    returning id into v_session;
  end if;

  for s in select * from jsonb_array_elements(coalesce(p_payload, '[]'::jsonb)) loop
    v_ref := nullif(trim(s->>'ref'), '');
    if v_ref is not null and exists (select 1 from public.sales where notes = 'Importada: ' || v_ref) then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    v_ts := coalesce(nullif(s->>'date', '')::timestamptz, now());
    v_sub := 0; v_disc_tot := 0; v_cost := 0;

    insert into public.sales(branch_id, register_id, session_id, customer_id, user_id, status, notes, created_at)
    values (v_branch, v_register, v_session, nullif(s->>'customer_id', '')::uuid, v_profile.id, 'completed',
            'Importada: ' || coalesce(v_ref, 'sin referencia'), v_ts)
    returning * into v_sale;

    for it in select * from jsonb_array_elements(s->'items') loop
      select * into v_prod from public.products where id = (it->>'product_id')::uuid;
      if v_prod.id is null then raise exception 'Producto no encontrado en factura %', coalesce(v_ref, '?'); end if;
      v_qty := (it->>'quantity')::numeric;
      v_price := (it->>'unit_price')::numeric;
      v_disc := coalesce((it->>'discount')::numeric, 0);
      if v_qty <= 0 then raise exception 'Cantidad inválida en factura %', coalesce(v_ref, '?'); end if;
      v_gross := round(v_qty * v_price, 2);
      v_line := v_gross - v_disc;
      insert into public.sale_items(sale_id, product_id, description, specs, quantity, factor, base_quantity,
                                    unit_price, discount, tax_rate, tax_amount, subtotal, total, unit_cost, cost_total)
      values (v_sale.id, v_prod.id, v_prod.name, v_prod.specs, v_qty, 1, v_qty,
              v_price, v_disc, 0, 0, v_line, v_line, v_prod.cost, round(v_qty * v_prod.cost, 2));
      v_sub := v_sub + v_gross;
      v_disc_tot := v_disc_tot + v_disc;
      v_cost := v_cost + round(v_qty * v_prod.cost, 2);
      if p_deduct_stock and not v_prod.is_kit then
        perform public.move_stock(v_prod.id, -v_qty, 'sale', 'sale', v_sale.id, 'Venta importada ' || coalesce(v_ref, ''), false);
      end if;
    end loop;

    v_total := v_sub - v_disc_tot;
    insert into public.sale_payments(sale_id, method, amount, reference, created_at)
    values (v_sale.id, coalesce(nullif(s->>'method', ''), 'cash')::public.payment_method, v_total,
            nullif(s->>'payment_reference', ''), v_ts);
    update public.sales
       set subtotal = v_sub, discount_total = v_disc_tot, total = v_total, cost_total = v_cost,
           profit_total = v_total - v_cost
     where id = v_sale.id;
    v_imported := v_imported + 1;
  end loop;

  perform public.write_audit('sales.import', 'sales', null,
    jsonb_build_object('imported', v_imported, 'skipped', v_skipped, 'deduct_stock', p_deduct_stock));
  return jsonb_build_object('imported', v_imported, 'skipped', v_skipped);
end $$;

update public.sale_items i set subtotal = i.total - i.tax_amount
from public.sales s
where s.id = i.sale_id and s.notes like 'Importada:%' and i.discount > 0 and i.subtotal <> i.total - i.tax_amount;


-- =====================================================================
-- 13. Usuarios (M1, B5, B7)
-- =====================================================================
-- Solo el primer usuario de un proyecto vacío queda como administrador, aunque se vacíe la tabla de perfiles.

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_branch uuid;
  v_first boolean;
begin
  select id into v_branch from public.branches order by created_at limit 1;
  select not exists (select 1 from public.profiles)
     and not exists (select 1 from auth.users where id <> new.id) into v_first;
  insert into public.profiles(id, full_name, email, username, role, branch_id, active, max_discount_pct)
  values (new.id,
          coalesce(nullif(new.raw_user_meta_data->>'full_name', ''), split_part(new.email, '@', 1)),
          new.email,
          coalesce(nullif(new.raw_user_meta_data->>'username', ''), split_part(new.email, '@', 1)),
          case when v_first then 'admin'::public.app_role else 'cashier'::public.app_role end,
          v_branch, v_first, case when v_first then 100 else 5 end)
  on conflict (id) do update
    set email = coalesce(public.profiles.email, excluded.email),
        username = coalesce(public.profiles.username, excluded.username);
  return new;
end $$;

create or replace function public.tg_profiles_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.current_app_role() = 'admin' then return new; end if;
  if (new.role = 'admin' and old.role <> 'admin')
     or (old.role = 'admin' and to_jsonb(new) is distinct from to_jsonb(old)) then
    raise exception 'Solo un administrador puede asignar o modificar administradores' using errcode = '42501';
  end if;
  if new.id = auth.uid() and (new.role <> old.role or new.max_discount_pct <> old.max_discount_pct) then
    raise exception 'No puede cambiar su propio rol ni su tope de descuento' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists profiles_guard on public.profiles;
create trigger profiles_guard before update on public.profiles for each row execute function public.tg_profiles_guard();

drop policy if exists role_permissions_write on public.role_permissions;
create policy role_permissions_write on public.role_permissions for all to authenticated
  using (public.current_app_role() = 'admin') with check (public.current_app_role() = 'admin' and role <> 'admin');

create or replace function public.admin_manage_user(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_admin public.profiles := public.require_permission('users.manage');
  v_target public.profiles;
  v_user_id uuid := (p_payload->>'user_id')::uuid;
  v_role public.app_role := coalesce(nullif(p_payload->>'role', '')::public.app_role, 'cashier'::public.app_role);
  v_active boolean := coalesce((p_payload->>'active')::boolean, true);
  v_full_name text := btrim(coalesce(p_payload->>'full_name', ''));
  v_email text := lower(nullif(btrim(coalesce(p_payload->>'email', '')), ''));
  v_username text := lower(nullif(btrim(coalesce(p_payload->>'username', '')), ''));
  v_password text := nullif(p_payload->>'password', '');
  v_max_disc numeric := coalesce((p_payload->>'max_discount_pct')::numeric, 5);
  v_reg_id uuid := nullif(p_payload->>'default_register_id', '')::uuid;
  v_other_admins int;
begin
  select * into v_target from public.profiles where id = v_user_id for update;
  if v_target.id is null then raise exception 'Perfil de usuario no encontrado'; end if;
  if v_admin.role <> 'admin' and (v_target.role = 'admin' or v_role = 'admin') then
    raise exception 'Solo un administrador puede asignar o modificar administradores' using errcode = '42501';
  end if;

  if v_target.role = 'admin' and (not v_active or v_role <> 'admin') then
    select count(*) into v_other_admins from public.profiles
    where role = 'admin' and active and id <> v_user_id;
    if v_other_admins = 0 then
      raise exception 'Debe permanecer al menos un Administrador activo en el sistema';
    end if;
  end if;

  update public.profiles set
    full_name = case when v_full_name <> '' then v_full_name else full_name end,
    email = coalesce(v_email, email),
    username = coalesce(v_username, username),
    role = v_role,
    active = v_active,
    branch_id = coalesce(branch_id, v_admin.branch_id),
    default_register_id = coalesce(v_reg_id, default_register_id),
    max_discount_pct = greatest(0, least(100, v_max_disc))
  where id = v_user_id
  returning * into v_target;

  if v_email is not null then
    update auth.users set email = v_email, email_confirmed_at = coalesce(email_confirmed_at, now()), updated_at = now()
    where id = v_user_id and email is distinct from v_email;
  end if;

  if v_password is not null then
    if length(v_password) < 8 then
      raise exception 'La contraseña debe tener al menos 8 caracteres';
    end if;
    update auth.users
    set encrypted_password = extensions.crypt(v_password, extensions.gen_salt('bf')),
        email_confirmed_at = coalesce(email_confirmed_at, now()),
        updated_at = now()
    where id = v_user_id;
  end if;

  perform public.write_audit('users.manage', 'profiles', v_user_id::text,
    jsonb_build_object('full_name', v_target.full_name, 'role', v_target.role, 'active', v_target.active,
                       'password_changed', v_password is not null), null);

  return to_jsonb(v_target);
end $$;

-- Crea la cuenta desde el servidor, para poder apagar el registro público en Supabase.
create or replace function public.admin_create_user(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_admin public.profiles := public.require_permission('users.manage');
  v_id uuid := gen_random_uuid();
  v_email text := lower(btrim(coalesce(p_payload->>'email', '')));
  v_name text := btrim(coalesce(p_payload->>'full_name', ''));
  v_username text := lower(coalesce(nullif(btrim(p_payload->>'username'), ''), split_part(v_email, '@', 1)));
  v_password text := coalesce(p_payload->>'password', '');
begin
  if v_name = '' then raise exception 'El nombre completo es obligatorio'; end if;
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then raise exception 'El correo o usuario no es válido'; end if;
  if length(v_password) < 8 then raise exception 'La contraseña debe tener al menos 8 caracteres'; end if;
  if v_admin.role <> 'admin' and p_payload->>'role' = 'admin' then
    raise exception 'Solo un administrador puede asignar o modificar administradores' using errcode = '42501';
  end if;
  if exists (select 1 from auth.users where lower(email) = v_email)
     or exists (select 1 from public.profiles where lower(username) = v_username) then
    raise exception 'Ya existe un usuario con ese identificador';
  end if;

  insert into auth.users(instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                         raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                         confirmation_token, recovery_token, email_change_token_new, email_change)
  values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
          extensions.crypt(v_password, extensions.gen_salt('bf')), now(),
          '{"provider":"email","providers":["email"]}'::jsonb,
          jsonb_build_object('full_name', v_name, 'username', v_username), now(), now(), '', '', '', '');
  insert into auth.identities(id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), v_id::text, v_id,
          jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true, 'phone_verified', false),
          'email', now(), now(), now());

  -- El perfil lo crea el disparador on_auth_user_created; aquí se completa.
  return public.admin_manage_user((p_payload - 'password') || jsonb_build_object('user_id', v_id, 'email', v_email, 'username', v_username));
end $$;
revoke execute on function public.admin_create_user(jsonb) from public, anon;
grant execute on function public.admin_create_user(jsonb) to authenticated;


-- =====================================================================
-- 14. Contexto: avisa a la app que estas correcciones ya están instaladas
-- =====================================================================
create or replace function public.get_my_context() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_profile public.profiles;
  v_perms jsonb;
begin
  select * into v_profile from public.profiles where id = auth.uid();
  if v_profile.id is null then return null; end if;

  if v_profile.role = 'admin' then
    select coalesce(jsonb_agg(distinct permission), '[]'::jsonb) into v_perms from public.role_permissions;
  else
    select coalesce(jsonb_agg(permission), '[]'::jsonb) into v_perms
    from public.role_permissions where role = v_profile.role;
    if v_profile.role::text = 'seller' and jsonb_array_length(v_perms) = 0 then
      v_perms := '["pos.sell","quotes.manage","customers.manage","sales.reprint"]'::jsonb;
    end if;
  end if;

  return jsonb_build_object(
    'schema_version', 2,
    'profile', to_jsonb(v_profile),
    'branch', (select to_jsonb(b) from public.branches b where b.id = v_profile.branch_id),
    'permissions', v_perms,
    'registers', (select coalesce(jsonb_agg(to_jsonb(r) order by r.code), '[]'::jsonb)
                  from public.cash_registers r where r.branch_id = v_profile.branch_id and r.active),
    'denominations', (select coalesce(jsonb_agg(to_jsonb(d) order by d.value desc), '[]'::jsonb)
                      from public.currency_denominations d where d.active)
  );
end $$;


-- =====================================================================
-- 15. Llaves, índices y restricciones
-- =====================================================================
create index if not exists cash_movements_sale_id_fk_idx on public.cash_movements(sale_id);
create index if not exists cash_movements_user_id_fk_idx on public.cash_movements(user_id);
create index if not exists cash_sessions_register_id_fk_idx on public.cash_sessions(register_id);
create index if not exists customer_credit_payments_customer_id_fk_idx on public.customer_credit_payments(customer_id);
create index if not exists customer_credit_payments_session_id_fk_idx on public.customer_credit_payments(session_id);
create index if not exists kardex_movements_reference_id_fk_idx on public.kardex_movements(reference_id);
create index if not exists products_brand_id_fk_idx on public.products(brand_id);
create index if not exists products_subcategory_id_fk_idx on public.products(subcategory_id);
create index if not exists products_base_unit_id_fk_idx on public.products(base_unit_id);
create index if not exists products_preferred_supplier_id_fk_idx on public.products(preferred_supplier_id);
create index if not exists product_kit_items_component_id_fk_idx on public.product_kit_items(component_id);
create index if not exists product_relations_related_id_fk_idx on public.product_relations(related_id);
create index if not exists product_presentations_unit_id_fk_idx on public.product_presentations(unit_id);
create index if not exists purchases_supplier_id_fk_idx on public.purchases(supplier_id);
create index if not exists purchases_session_id_fk_idx on public.purchases(session_id);
create index if not exists purchases_branch_id_fk_idx on public.purchases(branch_id);
create index if not exists purchase_items_purchase_id_fk_idx on public.purchase_items(purchase_id);
create index if not exists purchase_items_product_id_fk_idx on public.purchase_items(product_id);
create index if not exists quotes_customer_id_fk_idx on public.quotes(customer_id);
create index if not exists quotes_converted_sale_id_fk_idx on public.quotes(converted_sale_id);
create index if not exists quote_items_quote_id_fk_idx on public.quote_items(quote_id);
create index if not exists quote_items_product_id_fk_idx on public.quote_items(product_id);
create index if not exists quote_items_presentation_id_fk_idx on public.quote_items(presentation_id);
create index if not exists sales_quote_id_fk_idx on public.sales(quote_id);
create index if not exists sales_user_id_fk_idx on public.sales(user_id);
create index if not exists sale_items_presentation_id_fk_idx on public.sale_items(presentation_id);
create index if not exists sale_returns_sale_id_fk_idx on public.sale_returns(sale_id);
create index if not exists sale_returns_session_id_fk_idx on public.sale_returns(session_id);
create index if not exists sale_return_items_return_id_fk_idx on public.sale_return_items(return_id);
create index if not exists sale_return_items_sale_item_id_fk_idx on public.sale_return_items(sale_item_id);
create index if not exists inventory_count_items_product_id_fk_idx on public.inventory_count_items(product_id);
create index if not exists expenses_supplier_id_fk_idx on public.expenses(supplier_id);

-- NOT VALID: rige para lo nuevo sin rechazar datos viejos; luego se intenta validar todo.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'cash_movements_sale_fk') then
    alter table public.cash_movements add constraint cash_movements_sale_fk
      foreign key (sale_id) references public.sales(id) on delete set null not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'quotes_converted_sale_fk') then
    alter table public.quotes add constraint quotes_converted_sale_fk
      foreign key (converted_sale_id) references public.sales(id) on delete set null not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'subcategories_id_category_uq') then
    alter table public.subcategories add constraint subcategories_id_category_uq unique (id, category_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'products_subcategory_match_fk') then
    alter table public.products add constraint products_subcategory_match_fk
      foreign key (subcategory_id, category_id) references public.subcategories(id, category_id)
      on update cascade deferrable initially deferred not valid;
  end if;
  begin alter table public.cash_movements validate constraint cash_movements_sale_fk; exception when others then null; end;
  begin alter table public.quotes validate constraint quotes_converted_sale_fk; exception when others then null; end;
  begin alter table public.products validate constraint products_subcategory_match_fk; exception when others then null; end;
  begin create unique index if not exists suppliers_name_uq on public.suppliers (lower(btrim(name)));
  exception when unique_violation then null; end;
  begin create unique index if not exists purchases_invoice_uq on public.purchases (branch_id, supplier_id, public.invoice_key(invoice_number))
      where supplier_id is not null and public.invoice_key(invoice_number) is not null;
  exception when unique_violation then null; end;
end $$;

commit;
notify pgrst, 'reload schema';

select * from (values
  ('Correcciones instaladas', 'LISTO', 'Ya puede publicar la versión nueva de la app'),
  ('Proveedores con nombre repetido',
    case when to_regclass('public.suppliers_name_uq') is null then 'REVISAR' else 'LISTO' end,
    coalesce((select string_agg(n, ', ') from (select min(name) || ' (' || count(*) || ')' n from public.suppliers group by lower(btrim(name)) having count(*) > 1) q), 'Sin repetidos')),
  ('Facturas de compra repetidas',
    case when to_regclass('public.purchases_invoice_uq') is null then 'REVISAR' else 'LISTO' end,
    coalesce((select string_agg(n, ', ') from (select min(p.invoice_number) || ' de ' || min(s.name) n from public.purchases p join public.suppliers s on s.id = p.supplier_id
              where public.invoice_key(p.invoice_number) is not null group by p.branch_id, p.supplier_id, public.invoice_key(p.invoice_number) having count(*) > 1) q), 'Sin repetidas')),
  ('Productos con subcategoría de otra categoría',
    case when (select convalidated from pg_constraint where conname = 'products_subcategory_match_fk') then 'LISTO' else 'REVISAR' end,
    (select count(*)::text || ' producto(s)' from public.products p join public.subcategories sc on sc.id = p.subcategory_id where p.category_id is not null and sc.category_id <> p.category_id)),
  ('Movimientos de caja o cotizaciones ligados a ventas que no existen',
    case when (select bool_and(convalidated) from pg_constraint where conname in ('cash_movements_sale_fk', 'quotes_converted_sale_fk')) then 'LISTO' else 'REVISAR' end, '')
) as t(revision, estado, detalle);
