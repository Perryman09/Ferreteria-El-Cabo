-- Pedido a proveedor: permitir productos SIN cantidad (el proveedor la confirma).
-- quantity pasa a ser opcional: null = sin cantidad; si tiene valor debe ser mayor que 0.
-- Se puede ejecutar más de una vez sin problema.

alter table public.supplier_order_items alter column quantity drop not null;

do $$
declare
  c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'public.supplier_order_items'::regclass
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%quantity%'
  loop
    execute format('alter table public.supplier_order_items drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.supplier_order_items
  add constraint supplier_order_items_quantity_check check (quantity is null or quantity > 0);
