-- Equivalencias de productos por proveedor (importación de facturas de compra en CSV/Excel)
-- Permite que el código o nombre que usa cada proveedor quede ligado a un producto del sistema.
-- Ejecutar manualmente en el SQL Editor de Supabase.

create table if not exists public.supplier_product_codes (
  id uuid primary key default gen_random_uuid(),
  supplier_id uuid not null references public.suppliers(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  match_key text not null,
  supplier_code text,
  supplier_description text,
  unit_name text,
  factor numeric(14,4) not null default 1 check (factor > 0),
  last_cost numeric(14,4),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (supplier_id, match_key)
);

create index if not exists supplier_product_codes_product_idx on public.supplier_product_codes(product_id);

alter table public.supplier_product_codes enable row level security;

drop policy if exists supplier_product_codes_read on public.supplier_product_codes;
create policy supplier_product_codes_read on public.supplier_product_codes for select to authenticated
  using (public.current_app_role() is not null);

drop policy if exists supplier_product_codes_write on public.supplier_product_codes;
create policy supplier_product_codes_write on public.supplier_product_codes for all to authenticated
  using (public.has_permission('purchases.manage') or public.has_permission('catalog.edit'))
  with check (public.has_permission('purchases.manage') or public.has_permission('catalog.edit'));

grant select, insert, update, delete on public.supplier_product_codes to authenticated;
