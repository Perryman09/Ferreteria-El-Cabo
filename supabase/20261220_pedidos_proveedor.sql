-- =====================================================================
-- Pedidos a proveedor (historial)
-- Ferretería El Cabo · 2026-12-20
--
-- Crea dos tablas nuevas: supplier_orders (cabecera) y supplier_order_items
-- (detalle). Solo guarda cantidades: NO guarda costo ni precio.
-- No modifica ninguna tabla existente. Se puede ejecutar varias veces.
-- Ejecutar manualmente en el SQL Editor de Supabase.
-- =====================================================================

create table if not exists public.supplier_orders (
  id uuid primary key default gen_random_uuid(),
  folio bigint generated always as identity,
  branch_id uuid not null references public.branches(id),
  supplier_id uuid references public.suppliers(id) on delete set null,
  supplier_name text,
  order_date date not null default current_date,
  status text not null default 'pending' check (status in ('pending', 'received')),
  notes text,
  user_id uuid references public.profiles(id) on delete set null,
  received_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.supplier_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.supplier_orders(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  sku text,
  description text not null,
  brand_name text,
  category_name text,
  unit_name text,
  quantity numeric(14,3) check (quantity is null or quantity > 0)
);

create index if not exists supplier_orders_branch_created_idx on public.supplier_orders(branch_id, created_at desc);
create index if not exists supplier_orders_supplier_idx on public.supplier_orders(supplier_id);
create index if not exists supplier_order_items_order_idx on public.supplier_order_items(order_id);

alter table public.supplier_orders enable row level security;
alter table public.supplier_order_items enable row level security;

-- Lectura: usuarios de la misma sucursal
drop policy if exists supplier_orders_read on public.supplier_orders;
create policy supplier_orders_read on public.supplier_orders for select to authenticated
  using (branch_id = public.current_branch_id());

drop policy if exists supplier_order_items_read on public.supplier_order_items;
create policy supplier_order_items_read on public.supplier_order_items for select to authenticated
  using (exists (select 1 from public.supplier_orders o where o.id = order_id and o.branch_id = public.current_branch_id()));

-- Escritura: quien gestiona compras o ajusta inventario
drop policy if exists supplier_orders_write on public.supplier_orders;
create policy supplier_orders_write on public.supplier_orders for all to authenticated
  using (branch_id = public.current_branch_id()
         and (public.has_permission('purchases.manage') or public.has_permission('inventory.adjust')))
  with check (branch_id = public.current_branch_id()
         and (public.has_permission('purchases.manage') or public.has_permission('inventory.adjust')));

drop policy if exists supplier_order_items_write on public.supplier_order_items;
create policy supplier_order_items_write on public.supplier_order_items for all to authenticated
  using ((public.has_permission('purchases.manage') or public.has_permission('inventory.adjust'))
         and exists (select 1 from public.supplier_orders o where o.id = order_id and o.branch_id = public.current_branch_id()))
  with check ((public.has_permission('purchases.manage') or public.has_permission('inventory.adjust'))
         and exists (select 1 from public.supplier_orders o where o.id = order_id and o.branch_id = public.current_branch_id()));

grant select, insert, update, delete on public.supplier_orders to authenticated;
grant select, insert, update, delete on public.supplier_order_items to authenticated;

-- Refresca la caché de esquema de la API para que las tablas estén disponibles de inmediato
notify pgrst, 'reload schema';
