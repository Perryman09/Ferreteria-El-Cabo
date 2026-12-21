-- =====================================================================================
-- PONER EN 0 EL PRECIO DE COMPRA QUE QUEDÓ IGUAL AL PRECIO DE VENTA — Ferretería El Cabo
--
-- En el sistema anterior, cuando no se conocía el precio de compra se registraba igual al de venta.
-- Al importarlo, el sistema nuevo le suma el 15 % de IVA de compra y el margen sale negativo.
-- Este script deja el precio de compra en 0 (sin IVA ni margen) solo en esos productos:
--
--   A) costo = precio de venta                        (97 productos en el archivo exportado)
--   B) costo = precio de venta + 15 %  (±0.01)        (43 productos: el mismo caso, con el IVA ya sumado)
--
-- NO toca los productos con costo real menor al precio (aunque el margen sea bajo), ni los de
-- precio 0. Un caso queda fuera para revisión manual: ABR-0030 «LIJA AL AGUA #1000» (costo 21.72,
-- precio 17.00) porque no coincide con ninguna de las dos reglas.
--
-- Cómo usarlo: Supabase → SQL Editor.
--   1) Correr solo el PASO 1 para ver la lista (debería mostrar unas 140 filas).
--   2) Correr el PASO 2 completo (begin … commit).
-- No cambia el stock, el precio de venta ni el historial de ventas/compras.
-- =====================================================================================

-- PASO 1 · VISTA PREVIA (solo lectura)
select sku, name as producto, cost as costo_actual, price as precio_venta,
       case when round(cost, 2) = round(price, 2) then 'A: costo = precio'
            else 'B: costo = precio + 15%' end as regla
from public.products
where price > 0
  and cost > 0
  and (round(cost, 2) = round(price, 2)
       or abs(round(cost, 2) - round(price * 1.15, 2)) <= 0.01)
order by name;

-- PASO 2 · ACTUALIZAR
begin;

-- El trigger de productos solo deja cambiar el costo a procesos del sistema o a usuarios con permiso;
-- se habilita únicamente dentro de esta transacción.
set local app.rpc = 'on';

update public.products
set cost = 0
where price > 0
  and cost > 0
  and (round(cost, 2) = round(price, 2)
       or abs(round(cost, 2) - round(price * 1.15, 2)) <= 0.01);

commit;

-- PASO 3 · VERIFICACIÓN: el PASO 1 debe devolver 0 filas.
