-- =====================================================================
-- EDITAR Y ELIMINAR COMPRAS (solo administrador)
-- Ejecutar una vez en Supabase → SQL Editor. Es idempotente (create or replace).
--
-- Reglas de stock:
--   * Eliminar: cada producto de la compra se descuenta del stock. Si el producto fue creado
--     con esa compra (no tenía movimientos de stock antes), queda en 0. El stock nunca baja de 0
--     por esta operación (si ya se vendió parte, queda en 0).
--   * Editar: se aplica la diferencia de cantidades (nueva - anterior) al stock, con el mismo tope en 0.
--   * Todo movimiento queda en el kardex (referencia purchase_void / purchase_edit) y en auditoría.
-- Reglas de caja (compras pagadas «desde caja», ver compras_origen_pago.sql — correr ese script ANTES):
--   * Eliminar: si el turno donde se pagó sigue abierto, el efectivo vuelve a la caja (depósito).
--   * Editar: si cambia el total y el turno sigue abierto, se registra la diferencia (salida o depósito).
--   * Editar el ORIGEN DEL PAGO: de «fuera de caja» a «caja» registra la salida del total en el turno abierto
--     (payload.session_id); de «caja» a «fuera de caja» devuelve a la caja lo que salió (depósito).
--   * Si ese turno ya se cerró, la caja no se toca (el cierre ya cuadró) y se informa en la respuesta.
-- Reglas de costo:
--   * Solo se toca el costo del producto si esta compra es la última que lo afectó y nadie
--     cambió el costo después (el costo actual coincide con el que dejó la compra).
-- =====================================================================

create or replace function public.delete_purchase(p_purchase_id uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission(null);
  v_purchase public.purchases;
  r record;
  v_product public.products;
  v_is_new boolean;
  v_target numeric;
  v_delta numeric;
  v_note text;
  v_items jsonb;
  v_result jsonb := '[]'::jsonb;
  v_session public.cash_sessions;
  v_cash_returned boolean := false;
begin
  if v_profile.role <> 'admin' then
    raise exception 'Solo el administrador puede eliminar compras' using errcode = '42501';
  end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'Indique el motivo de la eliminación'; end if;

  select * into v_purchase from public.purchases
  where id = p_purchase_id and branch_id = v_profile.branch_id for update;
  if v_purchase.id is null then raise exception 'Compra no encontrada'; end if;

  perform public.rpc_write_begin();
  v_note := 'Compra eliminada ' || coalesce(nullif(v_purchase.invoice_number, ''), 's/n') || ': ' || btrim(p_reason);

  select coalesce(jsonb_agg(to_jsonb(pi) order by pi.id), '[]'::jsonb) into v_items
  from public.purchase_items pi where pi.purchase_id = v_purchase.id;

  for r in
    select pi.product_id,
           sum(pi.base_quantity) as qty,
           (array_agg(pi.previous_cost order by pi.id))[1] as previous_cost,
           (array_agg(pi.new_cost order by pi.id desc))[1] as new_cost
    from public.purchase_items pi
    where pi.purchase_id = v_purchase.id
    group by pi.product_id
  loop
    select * into v_product from public.products where id = r.product_id for update;
    continue when v_product.id is null;

    -- Producto nuevo de esta compra: sin movimientos de stock ni compras anteriores.
    v_is_new := not exists (
        select 1 from public.kardex_movements k
        where k.product_id = r.product_id and k.quantity <> 0
          and k.reference_id is distinct from v_purchase.id
          and k.created_at < v_purchase.created_at)
      and not exists (
        select 1 from public.purchase_items pi2 join public.purchases p2 on p2.id = pi2.purchase_id
        where pi2.product_id = r.product_id and p2.id <> v_purchase.id and p2.created_at < v_purchase.created_at);

    if v_is_new then
      v_target := 0;
    else
      v_target := greatest(v_product.stock - r.qty, least(v_product.stock, 0));
    end if;
    v_delta := round(v_target - v_product.stock, 3);
    if v_delta <> 0 then
      perform public.move_stock(r.product_id, v_delta, 'purchase', 'purchase_void', v_purchase.id, v_note, false);
    end if;

    -- Revertir costo si esta compra fue la última en cambiarlo
    if not v_is_new
       and r.previous_cost is distinct from r.new_cost
       and v_product.cost = r.new_cost
       and not exists (
         select 1 from public.purchase_items pi3 join public.purchases p3 on p3.id = pi3.purchase_id
         where pi3.product_id = r.product_id and p3.id <> v_purchase.id and p3.created_at > v_purchase.created_at) then
      update public.products set cost = r.previous_cost where id = r.product_id;
    end if;

    v_result := v_result || jsonb_build_object(
      'product_id', r.product_id, 'name', v_product.name, 'purchased', r.qty,
      'removed', -v_delta, 'stock_after', v_product.stock + v_delta,
      'is_new', v_is_new, 'clamped', (not v_is_new and -v_delta < r.qty));
  end loop;

  -- Compra pagada desde caja: si el turno sigue abierto, el efectivo vuelve a la caja
  if coalesce(v_purchase.paid_from_register, false) and v_purchase.session_id is not null and v_purchase.total > 0 then
    select * into v_session from public.cash_sessions where id = v_purchase.session_id for update;
    if v_session.status = 'open' then
      insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
      values (v_session.id, v_session.branch_id, v_session.register_id, 'deposit', v_purchase.total, '[]'::jsonb,
              'Compra eliminada' || coalesce(' #' || nullif(btrim(v_purchase.invoice_number), ''), ''), v_profile.id);
      v_cash_returned := true;
    end if;
  end if;

  delete from public.purchases where id = v_purchase.id; -- purchase_items en cascada

  perform public.write_audit('purchases.delete', 'purchases', v_purchase.id::text,
    jsonb_build_object('invoice', v_purchase.invoice_number, 'invoice_date', v_purchase.invoice_date,
                       'supplier_id', v_purchase.supplier_id, 'total', v_purchase.total,
                       'paid_from_register', coalesce(v_purchase.paid_from_register, false), 'cash_returned', v_cash_returned,
                       'reason', btrim(p_reason), 'items', v_items, 'stock', v_result),
    case when v_cash_returned then v_session.register_id end);

  return jsonb_build_object('deleted', true, 'products', v_result,
    'paid_from_register', coalesce(v_purchase.paid_from_register, false), 'cash_returned', v_cash_returned);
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

grant execute on function public.delete_purchase(uuid, text) to authenticated;
grant execute on function public.update_purchase(uuid, jsonb) to authenticated;
