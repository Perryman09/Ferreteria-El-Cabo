-- Costos con 6 decimales, para que un precio de compra con IVA como 35.7678 se conserve exacto.
-- Ejecutar en Supabase > SQL Editor ANTES de publicar la versión nueva de la app. Se puede correr más de una vez.
-- No cambia ningún costo ya guardado, ni precios de venta, totales o caja (siguen en centavos).
begin;

drop view if exists public.v_reorder_list;

alter table public.products alter column cost type numeric(16,6);
alter table public.purchase_items
  alter column unit_cost type numeric(16,6), alter column base_unit_cost type numeric(16,6),
  alter column previous_cost type numeric(16,6), alter column new_cost type numeric(16,6);
alter table public.sale_items alter column unit_cost type numeric(16,6);
alter table public.kardex_movements alter column unit_cost type numeric(16,6);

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

-- Compras: el costo por unidad y el costo promedio se redondeaban a 4 decimales; ahora a 6.
do $$
declare
  f regprocedure;
  v_def text;
  v_new text;
begin
  foreach f in array array['public.process_purchase(jsonb)', 'public.update_purchase(uuid,jsonb)']::regprocedure[] loop
    v_def := pg_get_functiondef(f);
    v_new := regexp_replace(v_def, 'round\(v_unit_cost / v_factor, 4\)', 'round(v_unit_cost / v_factor, 6)', 'g');
    v_new := regexp_replace(v_new, '\+ v_base_qty\), 4\)', '+ v_base_qty), 6)', 'g');
    if position('round(v_unit_cost / v_factor, 6)' in v_new) = 0 or position('+ v_base_qty), 6)' in v_new) = 0 then
      raise exception 'La función % no es la esperada: no se aplicó ningún cambio', f;
    end if;
    if v_new <> v_def then execute v_new; end if;
  end loop;
end $$;

commit;
notify pgrst, 'reload schema';

select 'Costos con decimales exactos' as revision, 'LISTO' as estado,
       'Ya puede publicar la versión nueva de la app' as detalle;
