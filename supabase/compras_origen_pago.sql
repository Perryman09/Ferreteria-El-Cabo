-- =====================================================================================
-- COMPRAS: ORIGEN DEL PAGO (Caja / Fuera de caja) — Ferretería El Cabo
-- Idempotente: se puede correr más de una vez. Pegar TODO en Supabase → SQL Editor y Run.
--
-- · purchases.paid_from_register = true  → la compra se paga con el efectivo de la caja abierta:
--   se registra una SALIDA («withdrawal») en cash_movements y baja el efectivo esperado del cierre.
-- · purchases.paid_from_register = false → se paga con otros fondos (fuera de caja): la caja no se toca.
-- · En ambos casos la compra sigue contando en el Dashboard (Compras / Egresos).
-- · Las compras ya registradas quedan como «fuera de caja» (así funcionaban hasta ahora).
-- =====================================================================================

alter table public.purchases add column if not exists paid_from_register boolean not null default false;
alter table public.purchases add column if not exists session_id uuid references public.cash_sessions(id);
alter table public.purchases add column if not exists cash_movement_id bigint references public.cash_movements(id);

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
begin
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
    insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
    values (v_session.id, v_session.branch_id, v_session.register_id, 'withdrawal', -v_purchase.total, '[]'::jsonb,
            'Compra' || coalesce(' #' || nullif(btrim(v_purchase.invoice_number), ''), ''), v_profile.id)
    returning * into v_mov;
    update public.purchases set cash_movement_id = v_mov.id where id = v_purchase.id returning * into v_purchase;
  end if;

  perform public.write_audit('purchases.create', 'purchases', v_purchase.id::text,
    jsonb_build_object('invoice', v_purchase.invoice_number, 'total', v_purchase.total, 'from_register', v_from_register),
    case when v_from_register then v_session.register_id end);
  return jsonb_build_object('purchase', to_jsonb(v_purchase), 'margin_warnings', v_warnings);
end $$;
