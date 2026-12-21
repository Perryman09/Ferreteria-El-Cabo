-- =====================================================================================
-- ACTUALIZAR · Precio de compra que ya traía el IVA — Ferretería El Cabo
--
--     precio de compra sin IVA = precio actual / 1.15   (el precio actual pasa a ser el precio CON IVA)
-- Ejemplo: hoy dice «sin IVA 367.86 / con IVA 423.04» → queda «sin IVA 319.8783 / con IVA 367.86».
--
-- Solo productos con precio de compra > 0 y SIN compras registradas en el sistema nuevo.
-- No cambia el precio de venta, el stock ni las ventas.
-- Protección: deja una marca en la bitácora; si se corre otra vez, no vuelve a dividir.
-- Pegar TODO el archivo en Supabase → SQL Editor y Run. Al final muestra cuántos se corrigieron.
-- =====================================================================================

do $$
declare
  v_count int;
begin
  if exists (select 1 from public.audit_logs where action in ('fix.cost_remove_iva', 'fix.cost_minus_15pct')) then
    raise notice 'Esta corrección ya se aplicó antes; no se cambió nada.';
    return;
  end if;

  -- El trigger de productos solo deja cambiar el costo a procesos del sistema; se habilita solo
  -- durante esta ejecución.
  perform set_config('app.rpc', 'on', true);

  update public.products p
  set cost = round(p.cost / 1.15, 4)
  where p.cost > 0
    and not exists (select 1 from public.purchase_items pi where pi.product_id = p.id);

  get diagnostics v_count = row_count;

  insert into public.audit_logs (branch_id, action, entity, details)
  values ((select id from public.branches order by created_at limit 1), 'fix.cost_remove_iva', 'products',
          jsonb_build_object('productos', v_count, 'regla', 'cost = cost / 1.15'));

  raise notice 'Productos corregidos: %', v_count;
end $$;

-- Resultado (solo lectura): precio de compra con IVA que ahora muestra el sistema
select p.sku, p.name as producto, p.cost as compra_sin_iva, round(p.cost * 1.15, 2) as compra_con_iva, p.price as precio_venta
from public.products p
where p.cost > 0
  and not exists (select 1 from public.purchase_items pi where pi.product_id = p.id)
order by p.name;
