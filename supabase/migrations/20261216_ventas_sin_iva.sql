-- Ferretería El Cabo · Ventas sin IVA
-- Regla de negocio: el precio de venta es final y NO lleva IVA en ventas ni cotizaciones.
-- El IVA solo se usa en Compras (precio de compra con IVA).
-- Ejecutar manualmente en el SQL Editor de Supabase. Reemplaza process_pos_sale para que
-- cada línea se registre con tasa 0 y total = subtotal. No modifica ventas ya registradas.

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
begin
  -- Idempotencia: una venta reenviada desde la cola offline no se duplica.
  if p_payload ? 'client_uuid' then
    select id into v_existing from public.sales where client_uuid = (p_payload->>'client_uuid')::uuid;
    if v_existing is not null then
      return public.sale_document(v_existing) || jsonb_build_object('duplicate', true);
    end if;
  end if;

  select * into v_session from public.cash_sessions where id = (p_payload->>'session_id')::uuid for update;
  if v_session.id is null or v_session.status <> 'open' then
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

  perform public.rpc_write_begin();

  insert into public.sales(client_uuid, branch_id, register_id, session_id, customer_id, user_id, quote_id, notes, offline)
  values (nullif(p_payload->>'client_uuid', '')::uuid, v_session.branch_id, v_session.register_id, v_session.id,
          v_customer.id, v_profile.id, nullif(p_payload->>'quote_id', '')::uuid, p_payload->>'notes',
          coalesce((p_payload->>'offline')::boolean, false))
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
    v_base_qty := round(v_qty * v_factor, 3);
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

  -- Pagos
  for v_pay in select * from jsonb_array_elements(coalesce(p_payload->'payments', '[]'::jsonb)) loop
    if (v_pay->>'amount')::numeric <= 0 then continue; end if;
    insert into public.sale_payments(sale_id, method, amount, reference)
    values (v_sale.id, (v_pay->>'method')::public.payment_method, round((v_pay->>'amount')::numeric, 2), v_pay->>'reference');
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
    perform public.apply_drawer_breakdown(v_session, p_payload->'received_breakdown', 1);
    perform public.apply_drawer_breakdown(v_session, p_payload->'change_breakdown', -1);
    insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, sale_id, user_id)
    values (v_session.id, v_session.branch_id, v_session.register_id, 'sale', v_received,
            coalesce(p_payload->'received_breakdown', '[]'::jsonb), 'Venta #' || v_sale.folio, v_sale.id, v_profile.id);
    if v_change > 0 then
      insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, sale_id, user_id)
      values (v_session.id, v_session.branch_id, v_session.register_id, 'change', -v_change,
              coalesce(p_payload->'change_breakdown', '[]'::jsonb), 'Vuelto venta #' || v_sale.folio, v_sale.id, v_profile.id);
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

  select coalesce(jsonb_agg(jsonb_build_object('value', d.value, 'qty', cdd.quantity, 'threshold', d.low_threshold)
                  order by d.value), '[]'::jsonb)
  into v_low
  from public.cash_drawer_denominations cdd
  join public.currency_denominations d on d.value = cdd.denomination
  where cdd.session_id = v_session.id and d.active and d.low_threshold > 0 and cdd.quantity < d.low_threshold;

  return public.sale_document(v_sale.id) || jsonb_build_object('low_coins', v_low, 'duplicate', false);
end $$;
