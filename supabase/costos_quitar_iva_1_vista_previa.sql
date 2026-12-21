-- =====================================================================================
-- VISTA PREVIA (solo lectura) · Precio de compra que ya traía el IVA — Ferretería El Cabo
--
-- En el sistema nuevo el «precio de compra sin IVA» de los productos importados es en realidad el
-- precio CON IVA. La corrección es:
--     precio de compra con IVA = precio actual
--     precio de compra sin IVA = precio actual / 1.15
-- Ejemplo: hoy dice «sin IVA 367.86 / con IVA 423.04» → queda «sin IVA 319.8783 / con IVA 367.86».
--
-- Incluye: productos con precio de compra mayor a 0.
-- Excluye: productos que ya tienen una compra registrada en el sistema nuevo (su costo ya lo
--          calculó la compra correctamente) y los que tienen costo 0 (sin costo).
-- Pegar TODO el archivo en Supabase → SQL Editor y Run. Elegir «No limit» para ver todas las filas.
-- =====================================================================================

select p.sku,
       p.name                                as producto,
       p.cost                                as compra_sin_iva_actual,
       round(p.cost / 1.15, 4)               as compra_sin_iva_nueva,
       round(p.cost, 2)                      as compra_con_iva_nueva,
       p.price                               as precio_venta,
       round((p.price - p.cost) / nullif(p.price, 0) * 100, 1) as margen_nuevo_pct
from public.products p
where p.cost > 0
  and not exists (select 1 from public.purchase_items pi where pi.product_id = p.id)
order by p.name;
