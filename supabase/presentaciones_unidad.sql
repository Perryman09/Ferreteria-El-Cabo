-- =====================================================================
-- Presentaciones de venta: unidad elegible en «Equivale a»
-- Correr UNA vez en Supabase → SQL Editor (se puede repetir sin problema).
--
--   unit_id  = unidad en la que el usuario expresó la equivalencia (ej. m, kg, und)
--   unit_qty = cantidad en esa unidad (ej. Rollo = 100 m)
--   factor   = (sin cambios) cuántas unidades BASE del producto descuenta del inventario
-- Si la unidad elegida es la base del producto, factor = unit_qty.
-- =====================================================================
alter table public.product_presentations
  add column if not exists unit_id uuid references public.units(id) on delete set null,
  add column if not exists unit_qty numeric(14,4) check (unit_qty is null or unit_qty > 0);

notify pgrst, 'reload schema';

select count(*) as presentaciones, count(unit_id) as con_unidad from public.product_presentations;
