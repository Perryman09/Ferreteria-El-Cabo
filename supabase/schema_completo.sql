-- =====================================================================
-- Ferretería El Cabo · ESQUEMA COMPLETO (PostgreSQL 15+ / Supabase)
-- Versión consolidada 2026-12-17. Ejecutar completo en el SQL Editor de Supabase
-- sobre un proyecto NUEVO. Ya incluye todo lo de supabase/migrations/ (no hace falta
-- ejecutar esos archivos después).
-- Es re-ejecutable: usa IF NOT EXISTS / CREATE OR REPLACE / DROP POLICY IF EXISTS.
--
-- Convenciones:
--   * Dinero en numeric(14,2); costos en numeric(14,4); cantidades en numeric(14,3).
--   * Las VENTAS no llevan IVA: el precio de venta es final (tax_rate = 0 en sale_items).
--     El IVA (15 %) solo se usa en Compras.
--   * Desgloses de efectivo (jsonb): [{"value": 100, "qty": 2}, {"value": 5, "qty": 1}]
--   * Las tablas operativas (ventas, caja, kardex) solo se escriben mediante funciones RPC
--     SECURITY DEFINER; RLS no expone políticas de escritura directa sobre ellas.
-- =====================================================================

create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;
create extension if not exists pgcrypto with schema extensions;
set search_path = public, extensions;

-- ---------------------------------------------------------------------
-- Tipos enumerados
-- ---------------------------------------------------------------------
do $$ begin create type public.app_role as enum ('admin', 'cashier', 'warehouse', 'seller');
exception when duplicate_object then null; end $$;

do $$ begin create type public.payment_method as enum ('cash', 'transfer', 'card', 'credit', 'store_credit');
exception when duplicate_object then null; end $$;

do $$ begin create type public.sale_status as enum ('completed', 'partially_returned', 'returned', 'voided');
exception when duplicate_object then null; end $$;

do $$ begin create type public.session_status as enum ('open', 'closed');
exception when duplicate_object then null; end $$;

do $$ begin create type public.cash_movement_type as enum ('opening', 'sale', 'change', 'deposit', 'withdrawal', 'refund', 'credit_payment');
exception when duplicate_object then null; end $$;

do $$ begin create type public.kardex_type as enum ('initial', 'sale', 'purchase', 'return', 'adjustment_in', 'adjustment_out', 'shrinkage', 'count');
exception when duplicate_object then null; end $$;

do $$ begin create type public.quote_status as enum ('open', 'converted', 'expired', 'cancelled');
exception when duplicate_object then null; end $$;

do $$ begin create type public.relation_type as enum ('similar', 'complement');
exception when duplicate_object then null; end $$;

do $$ begin create type public.denomination_kind as enum ('bill', 'coin');
exception when duplicate_object then null; end $$;

do $$ begin create type public.count_status as enum ('open', 'applied', 'cancelled');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------
-- Estructura organizativa: sucursales, cajas, perfiles y permisos
-- ---------------------------------------------------------------------
create table if not exists public.branches (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  legal_name text,
  address text,
  phone text,
  tax_id text,
  receipt_footer text not null default '15 días para cambios presentando este ticket. No se aceptan devoluciones de efectivo ni cambios en material cortado o eléctrico.',
  default_tax_rate numeric(5,2) not null default 15,
  allow_negative_stock boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.cash_registers (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id) on delete restrict,
  name text not null,
  code text not null,
  drawer_pin smallint not null default 2 check (drawer_pin in (2, 5)),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (branch_id, code)
);

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  role public.app_role not null default 'cashier',
  branch_id uuid references public.branches(id),
  default_register_id uuid references public.cash_registers(id),
  max_discount_pct numeric(5,2) not null default 5 check (max_discount_pct between 0 and 100),
  email text,
  username text,
  active boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.role_permissions (
  role public.app_role not null,
  permission text not null,
  primary key (role, permission)
);

create table if not exists public.currency_denominations (
  value numeric(10,2) primary key check (value > 0),
  kind public.denomination_kind not null,
  label text not null,
  low_threshold integer not null default 0 check (low_threshold >= 0),
  active boolean not null default true
);

-- ---------------------------------------------------------------------
-- Caja: sesiones (turnos), gaveta por denominación y movimientos
-- ---------------------------------------------------------------------
create table if not exists public.cash_sessions (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id),
  register_id uuid not null references public.cash_registers(id),
  opened_by uuid not null references public.profiles(id),
  opened_at timestamptz not null default now(),
  opening_amount numeric(14,2) not null default 0,
  opening_breakdown jsonb not null default '[]'::jsonb,
  status public.session_status not null default 'open',
  closed_by uuid references public.profiles(id),
  closed_at timestamptz,
  expected_cash numeric(14,2),
  counted_cash numeric(14,2),
  difference numeric(14,2),
  closing_breakdown jsonb,
  closing_notes text,
  summary jsonb
);
create unique index if not exists cash_sessions_one_open_per_register
  on public.cash_sessions(register_id) where status = 'open';

create table if not exists public.cash_drawer_denominations (
  session_id uuid not null references public.cash_sessions(id) on delete cascade,
  branch_id uuid not null references public.branches(id),
  register_id uuid not null references public.cash_registers(id),
  denomination numeric(10,2) not null references public.currency_denominations(value),
  quantity integer not null default 0 check (quantity >= 0),
  updated_at timestamptz not null default now(),
  primary key (session_id, denomination)
);

create table if not exists public.cash_movements (
  id bigint generated always as identity primary key,
  session_id uuid not null references public.cash_sessions(id) on delete cascade,
  branch_id uuid not null references public.branches(id),
  register_id uuid not null references public.cash_registers(id),
  movement_type public.cash_movement_type not null,
  amount numeric(14,2) not null,
  breakdown jsonb not null default '[]'::jsonb,
  reason text,
  sale_id uuid,
  user_id uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists cash_movements_session_idx on public.cash_movements(session_id);

-- ---------------------------------------------------------------------
-- Catálogo: taxonomía, unidades, proveedores y productos
-- ---------------------------------------------------------------------
create table if not exists public.brands (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists brands_name_uq on public.brands(lower(name));

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists categories_name_uq on public.categories(lower(name));

create table if not exists public.subcategories (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.categories(id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now()
);
create unique index if not exists subcategories_name_uq on public.subcategories(category_id, lower(name));

create table if not exists public.units (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  abbreviation text not null,
  allows_decimal boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists units_name_uq on public.units(lower(name));

create table if not exists public.suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  tax_id text,
  phone text,
  email text,
  contact_name text,
  address text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id),
  sku text,
  barcode text,
  name text not null,
  specs text,
  description text,
  brand_id uuid references public.brands(id) on delete set null,
  category_id uuid references public.categories(id) on delete set null,
  subcategory_id uuid references public.subcategories(id) on delete set null,
  base_unit_id uuid references public.units(id) on delete set null,
  cost numeric(14,4) not null default 0 check (cost >= 0),
  price numeric(14,2) not null default 0 check (price >= 0),
  price2 numeric(14,2) not null default 0 check (price2 >= 0),
  price3 numeric(14,2) not null default 0 check (price3 >= 0),
  is_taxable boolean not null default true,
  tax_rate numeric(5,2) not null default 15 check (tax_rate >= 0),
  min_margin_pct numeric(6,2) not null default 20,
  stock numeric(14,3) not null default 0,
  min_stock numeric(14,3) not null default 0,
  reorder_qty numeric(14,3) not null default 0,
  allow_fraction boolean not null default false,
  price_locked boolean not null default true,
  is_kit boolean not null default false,
  aisle text,
  shelf text,
  bin text,
  preferred_supplier_id uuid references public.suppliers(id) on delete set null,
  active boolean not null default true,
  search_text text not null default '',
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (branch_id, sku),
  unique (branch_id, barcode)
);
create index if not exists products_search_trgm on public.products using gin (search_text gin_trgm_ops);
create index if not exists products_branch_active on public.products(branch_id, active);
create index if not exists products_category on public.products(category_id, subcategory_id);

create table if not exists public.product_presentations (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  name text not null,
  barcode text,
  factor numeric(14,4) not null default 1 check (factor > 0),
  price numeric(14,2) not null default 0 check (price >= 0),
  is_default boolean not null default false,
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now()
);
create unique index if not exists product_presentations_barcode_uq
  on public.product_presentations(barcode) where barcode is not null;
create index if not exists product_presentations_product on public.product_presentations(product_id);

create table if not exists public.product_aliases (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  alias text not null,
  normalized text not null default '',
  created_at timestamptz not null default now()
);
create unique index if not exists product_aliases_uq on public.product_aliases(product_id, normalized);

create table if not exists public.product_relations (
  product_id uuid not null references public.products(id) on delete cascade,
  related_id uuid not null references public.products(id) on delete cascade,
  relation public.relation_type not null,
  primary key (product_id, related_id, relation),
  check (product_id <> related_id)
);

create table if not exists public.product_kits (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null unique references public.products(id) on delete cascade,
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists public.product_kit_items (
  id uuid primary key default gen_random_uuid(),
  kit_id uuid not null references public.product_kits(id) on delete cascade,
  component_id uuid not null references public.products(id) on delete restrict,
  quantity numeric(14,3) not null check (quantity > 0),
  unique (kit_id, component_id)
);

-- ---------------------------------------------------------------------
-- Clientes, ventas, pagos y devoluciones
-- ---------------------------------------------------------------------
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id),
  name text not null,
  tax_id text,
  phone text,
  email text,
  address text,
  credit_limit numeric(14,2) not null default 0 check (credit_limit >= 0),
  credit_days integer not null default 0 check (credit_days >= 0),
  balance numeric(14,2) not null default 0,
  store_credit numeric(14,2) not null default 0 check (store_credit >= 0),
  notes text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists customers_name_trgm on public.customers using gin (lower(name) gin_trgm_ops);

create table if not exists public.quotes (
  id uuid primary key default gen_random_uuid(),
  folio bigint generated always as identity,
  branch_id uuid not null references public.branches(id),
  customer_id uuid references public.customers(id) on delete set null,
  customer_name text,
  user_id uuid references public.profiles(id),
  valid_days integer not null default 15 check (valid_days > 0),
  valid_until date not null default (current_date + 15),
  status public.quote_status not null default 'open',
  subtotal numeric(14,2) not null default 0,
  discount_total numeric(14,2) not null default 0,
  tax_total numeric(14,2) not null default 0,
  total numeric(14,2) not null default 0,
  notes text,
  converted_sale_id uuid,
  created_at timestamptz not null default now()
);

create table if not exists public.quote_items (
  id uuid primary key default gen_random_uuid(),
  quote_id uuid not null references public.quotes(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  presentation_id uuid references public.product_presentations(id) on delete set null,
  description text not null,
  quantity numeric(14,3) not null check (quantity > 0),
  factor numeric(14,4) not null default 1,
  unit_price numeric(14,2) not null,
  discount numeric(14,2) not null default 0,
  tax_rate numeric(5,2) not null default 0,
  tax_amount numeric(14,2) not null default 0,
  subtotal numeric(14,2) not null default 0,
  total numeric(14,2) not null default 0
);

create table if not exists public.sales (
  id uuid primary key default gen_random_uuid(),
  folio bigint generated always as identity,
  client_uuid uuid unique,
  branch_id uuid not null references public.branches(id),
  register_id uuid not null references public.cash_registers(id),
  session_id uuid not null references public.cash_sessions(id),
  customer_id uuid references public.customers(id),
  user_id uuid not null references public.profiles(id),
  status public.sale_status not null default 'completed',
  subtotal numeric(14,2) not null default 0,
  discount_total numeric(14,2) not null default 0,
  tax_total numeric(14,2) not null default 0,
  total numeric(14,2) not null default 0,
  cost_total numeric(14,2) not null default 0,
  profit_total numeric(14,2) not null default 0,
  cash_received numeric(14,2) not null default 0,
  change_given numeric(14,2) not null default 0,
  cash_rounding numeric(14,2) not null default 0,
  received_breakdown jsonb not null default '[]'::jsonb,
  change_breakdown jsonb not null default '[]'::jsonb,
  is_credit boolean not null default false,
  due_date date,
  balance_due numeric(14,2) not null default 0,
  quote_id uuid references public.quotes(id),
  notes text,
  offline boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists sales_created_idx on public.sales(branch_id, created_at desc);
create index if not exists sales_customer_idx on public.sales(customer_id) where customer_id is not null;
create index if not exists sales_session_idx on public.sales(session_id);

create table if not exists public.sale_items (
  id bigint generated always as identity primary key,
  sale_id uuid not null references public.sales(id) on delete cascade,
  product_id uuid not null references public.products(id),
  presentation_id uuid references public.product_presentations(id),
  description text not null,
  specs text,
  quantity numeric(14,3) not null check (quantity > 0),
  factor numeric(14,4) not null default 1,
  base_quantity numeric(14,3) not null,
  unit_price numeric(14,2) not null,
  discount numeric(14,2) not null default 0,
  tax_rate numeric(5,2) not null default 0,
  tax_amount numeric(14,2) not null default 0,
  subtotal numeric(14,2) not null,
  total numeric(14,2) not null,
  unit_cost numeric(14,4) not null default 0,
  cost_total numeric(14,2) not null default 0,
  returned_quantity numeric(14,3) not null default 0
);
create index if not exists sale_items_sale_idx on public.sale_items(sale_id);
create index if not exists sale_items_product_idx on public.sale_items(product_id);

create table if not exists public.sale_payments (
  id bigint generated always as identity primary key,
  sale_id uuid not null references public.sales(id) on delete cascade,
  method public.payment_method not null,
  amount numeric(14,2) not null check (amount > 0),
  reference text,
  created_at timestamptz not null default now()
);
create index if not exists sale_payments_sale_idx on public.sale_payments(sale_id);

create table if not exists public.sale_returns (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id),
  branch_id uuid not null references public.branches(id),
  session_id uuid references public.cash_sessions(id),
  user_id uuid not null references public.profiles(id),
  reason text not null,
  is_void boolean not null default false,
  refund_method text not null check (refund_method in ('cash', 'store_credit', 'transfer', 'card', 'credit_balance')),
  amount numeric(14,2) not null default 0,
  applied_to_balance numeric(14,2) not null default 0,
  refund_breakdown jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.sale_return_items (
  id bigint generated always as identity primary key,
  return_id uuid not null references public.sale_returns(id) on delete cascade,
  sale_item_id bigint not null references public.sale_items(id),
  quantity numeric(14,3) not null check (quantity > 0),
  amount numeric(14,2) not null
);

create table if not exists public.customer_credit_payments (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id),
  branch_id uuid not null references public.branches(id),
  session_id uuid references public.cash_sessions(id),
  user_id uuid not null references public.profiles(id),
  amount numeric(14,2) not null check (amount > 0),
  method public.payment_method not null check (method in ('cash', 'transfer', 'card')),
  reference text,
  received_breakdown jsonb not null default '[]'::jsonb,
  change_breakdown jsonb not null default '[]'::jsonb,
  allocations jsonb not null default '[]'::jsonb,
  balance_after numeric(14,2) not null default 0,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Compras, kardex, conteos físicos y auditoría
-- ---------------------------------------------------------------------
create table if not exists public.purchases (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id),
  supplier_id uuid references public.suppliers(id),
  invoice_number text,
  invoice_date date not null default current_date,
  cost_method text not null default 'average' check (cost_method in ('average', 'last')),
  subtotal numeric(14,2) not null default 0,
  tax_total numeric(14,2) not null default 0,
  total numeric(14,2) not null default 0,
  notes text,
  user_id uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);
-- Origen del pago de la compra: caja (salida de efectivo del turno) o fuera de caja (otros fondos)
alter table public.purchases add column if not exists paid_from_register boolean not null default false;
alter table public.purchases add column if not exists session_id uuid references public.cash_sessions(id);
alter table public.purchases add column if not exists cash_movement_id bigint references public.cash_movements(id);

create table if not exists public.purchase_items (
  id bigint generated always as identity primary key,
  purchase_id uuid not null references public.purchases(id) on delete cascade,
  product_id uuid not null references public.products(id),
  unit_name text not null,
  quantity numeric(14,3) not null check (quantity > 0),
  factor numeric(14,4) not null default 1 check (factor > 0),
  base_quantity numeric(14,3) not null,
  unit_cost numeric(14,4) not null check (unit_cost >= 0),
  base_unit_cost numeric(14,4) not null,
  total numeric(14,2) not null,
  previous_cost numeric(14,4) not null default 0,
  new_cost numeric(14,4) not null default 0
);

-- Equivalencias de productos por proveedor (importación de facturas de compra en CSV/Excel):
-- el código o nombre que usa cada proveedor queda ligado a un producto del sistema.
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

create table if not exists public.kardex_movements (
  id bigint generated always as identity primary key,
  branch_id uuid not null references public.branches(id),
  product_id uuid not null references public.products(id) on delete cascade,
  movement_type public.kardex_type not null,
  quantity numeric(14,3) not null,
  balance_before numeric(14,3) not null,
  balance_after numeric(14,3) not null,
  unit_cost numeric(14,4) not null default 0,
  reference_type text,
  reference_id uuid,
  user_id uuid references public.profiles(id),
  notes text,
  created_at timestamptz not null default now()
);
create index if not exists kardex_product_idx on public.kardex_movements(product_id, created_at desc);

create table if not exists public.inventory_counts (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id),
  name text not null,
  status public.count_status not null default 'open',
  notes text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  applied_by uuid references public.profiles(id),
  applied_at timestamptz
);

create table if not exists public.inventory_count_items (
  id bigint generated always as identity primary key,
  count_id uuid not null references public.inventory_counts(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  expected numeric(14,3) not null default 0,
  counted numeric(14,3),
  reason text,
  unique (count_id, product_id)
);

create table if not exists public.audit_logs (
  id bigint generated always as identity primary key,
  branch_id uuid references public.branches(id),
  register_id uuid references public.cash_registers(id),
  user_id uuid references public.profiles(id),
  action text not null,
  entity text,
  entity_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_created_idx on public.audit_logs(created_at desc);

-- =====================================================================
-- Funciones auxiliares de identidad y permisos
-- =====================================================================
create or replace function public.current_app_role() returns public.app_role
language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid() and active
$$;

create or replace function public.current_branch_id() returns uuid
language sql stable security definer set search_path = public as $$
  select branch_id from public.profiles where id = auth.uid() and active
$$;

create or replace function public.has_permission(p_permission text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles pr
    where pr.id = auth.uid() and pr.active
      and (pr.role = 'admin'
           or exists (select 1 from public.role_permissions rp
                      where rp.role = pr.role and rp.permission = p_permission)
           or (pr.role::text = 'seller'
               and not exists (select 1 from public.role_permissions rp2 where rp2.role::text = 'seller')
               and p_permission in ('pos.sell', 'quotes.manage', 'customers.manage', 'sales.reprint')))
  )
$$;

create or replace function public.require_permission(p_permission text) returns public.profiles
language plpgsql stable security definer set search_path = public as $$
declare v_profile public.profiles;
begin
  select * into v_profile from public.profiles where id = auth.uid();
  if v_profile.id is null or not v_profile.active then
    raise exception 'Usuario sin perfil activo' using errcode = '42501';
  end if;
  if p_permission is not null and not public.has_permission(p_permission) then
    raise exception 'Permiso requerido: %', p_permission using errcode = '42501';
  end if;
  return v_profile;
end $$;

-- Marca la transacción actual como escritura autorizada desde una RPC.
create or replace function public.rpc_write_begin() returns void
language sql volatile as $$ select set_config('app.rpc', 'on', true) $$;

create or replace function public.is_rpc_write() returns boolean
language sql stable as $$ select coalesce(current_setting('app.rpc', true), '') = 'on' $$;

-- Normaliza texto de búsqueda: minúsculas, sin acentos, fracciones a decimales, unidades homogéneas.
-- Debe mantenerse en sincronía con src/lib/search.ts (normalizeSearch).
create or replace function public.normalize_search(p text) returns text
language plpgsql immutable parallel safe as $$
declare
  s text;
  f text[];
  fracs text[][] := array[
    ['15/16', '9375'], ['13/16', '8125'], ['11/16', '6875'], ['9/16', '5625'], ['7/16', '4375'],
    ['5/16', '3125'], ['3/16', '1875'], ['1/16', '0625'], ['7/8', '875'], ['5/8', '625'],
    ['3/8', '375'], ['1/8', '125'], ['3/4', '75'], ['1/4', '25'], ['1/2', '5']
  ];
  i int;
begin
  if p is null then return ''; end if;
  s := lower(p);
  s := translate(s, 'áàäâãéèëêíìïîóòöôõúùüûñç”″', 'aaaaaeeeeiiiiooooouuuunc""');
  s := regexp_replace(s, '(\d),(\d)', '\1.\2', 'g');
  for i in 1 .. array_length(fracs, 1) loop
    -- mixtas: 1 1/2 o 1-1/2 -> 1.5
    s := regexp_replace(s, '(\d+)[ -]+' || replace(fracs[i][1], '/', '\/') || '(?![0-9])', '\1.' || fracs[i][2], 'g');
    -- simples: 1/2 -> 0.5
    s := regexp_replace(s, '(^|[^0-9.])' || replace(fracs[i][1], '/', '\/') || '(?![0-9])', '\10.' || fracs[i][2], 'g');
  end loop;
  s := regexp_replace(s, '(^|[^0-9])\.(\d)', '\10.\2', 'g');
  s := regexp_replace(s, '\s*(pulgadas|pulgada|pulg\.?|plg\.?|")', ' in ', 'g');
  s := regexp_replace(s, '\s*(milimetros|milimetro)', ' mm ', 'g');
  s := regexp_replace(s, '([0-9])([a-z])', '\1 \2', 'g');
  s := regexp_replace(s, '([a-z])([0-9])', '\1 \2', 'g');
  s := regexp_replace(s, '[^a-z0-9. ]', ' ', 'g');
  s := regexp_replace(s, '\.(\s|$)', '\1', 'g');
  s := regexp_replace(s, '\s+', ' ', 'g');
  return btrim(s);
end $$;

create or replace function public.breakdown_total(p jsonb) returns numeric
language sql immutable as $$
  select coalesce(sum((e->>'value')::numeric * (e->>'qty')::int), 0)
  from jsonb_array_elements(coalesce(p, '[]'::jsonb)) e
$$;

create or replace function public.write_audit(
  p_action text, p_entity text, p_entity_id text, p_details jsonb, p_register_id uuid default null
) returns void
language sql security definer set search_path = public as $$
  insert into public.audit_logs(branch_id, register_id, user_id, action, entity, entity_id, details)
  values (public.current_branch_id(), p_register_id, auth.uid(), p_action, p_entity, p_entity_id, coalesce(p_details, '{}'::jsonb))
$$;

-- Aplica un desglose (+1 suma / -1 resta) a la gaveta de la sesión. Falla si faltan piezas.
create or replace function public.apply_drawer_breakdown(p_session public.cash_sessions, p_breakdown jsonb, p_sign int)
returns void
language plpgsql security definer set search_path = public as $$
declare
  e jsonb;
  v_value numeric;
  v_qty int;
  v_current int;
begin
  for e in select * from jsonb_array_elements(coalesce(p_breakdown, '[]'::jsonb)) loop
    v_value := (e->>'value')::numeric;
    v_qty := (e->>'qty')::int;
    if v_qty is null or v_qty < 0 then
      raise exception 'Cantidad inválida para la denominación C$ %', v_value;
    end if;
    continue when v_qty = 0;
    if not exists (select 1 from public.currency_denominations where value = v_value) then
      raise exception 'Denominación no registrada: C$ %', v_value;
    end if;
    insert into public.cash_drawer_denominations(session_id, branch_id, register_id, denomination, quantity)
    values (p_session.id, p_session.branch_id, p_session.register_id, v_value, 0)
    on conflict (session_id, denomination) do nothing;

    select quantity into v_current from public.cash_drawer_denominations
    where session_id = p_session.id and denomination = v_value for update;

    if v_current + p_sign * v_qty < 0 then
      raise exception 'No hay suficientes piezas de C$ % en gaveta (disponibles: %, requeridas: %)',
        v_value, v_current, v_qty using errcode = 'P0001';
    end if;

    update public.cash_drawer_denominations
    set quantity = quantity + p_sign * v_qty, updated_at = now()
    where session_id = p_session.id and denomination = v_value;
  end loop;
end $$;

-- Mueve stock con bloqueo de fila y deja rastro inmutable en el kardex.
create or replace function public.move_stock(
  p_product_id uuid, p_delta numeric, p_type public.kardex_type,
  p_reference_type text, p_reference_id uuid, p_notes text, p_check_stock boolean default true
) returns public.kardex_movements
language plpgsql security definer set search_path = public as $$
declare
  v_product public.products;
  v_allow_negative boolean;
  v_row public.kardex_movements;
begin
  perform public.rpc_write_begin();
  select * into v_product from public.products where id = p_product_id for update;
  if v_product.id is null then raise exception 'Producto no encontrado: %', p_product_id; end if;

  select allow_negative_stock into v_allow_negative from public.branches where id = v_product.branch_id;
  if p_check_stock and p_delta < 0 and not v_allow_negative and v_product.stock + p_delta < 0 then
    raise exception 'Stock insuficiente para "%": disponible %, requerido %',
      v_product.name, v_product.stock, -p_delta using errcode = 'P0001';
  end if;

  update public.products set stock = stock + p_delta where id = p_product_id;

  insert into public.kardex_movements(branch_id, product_id, movement_type, quantity, balance_before, balance_after,
                                      unit_cost, reference_type, reference_id, user_id, notes)
  values (v_product.branch_id, p_product_id, p_type, p_delta, v_product.stock, v_product.stock + p_delta,
          v_product.cost, p_reference_type, p_reference_id, auth.uid(), p_notes)
  returning * into v_row;
  return v_row;
end $$;

-- Descuenta o reingresa un producto vendido; los kits mueven sus componentes.
create or replace function public.move_sold_product(
  p_product public.products, p_base_qty numeric, p_type public.kardex_type, p_sale_id uuid, p_check boolean
) returns void
language plpgsql security definer set search_path = public as $$
declare
  c record;
  v_sign int := case when p_type = 'sale' then -1 else 1 end;
begin
  if p_product.is_kit then
    for c in
      select ki.component_id, ki.quantity from public.product_kit_items ki
      join public.product_kits k on k.id = ki.kit_id
      where k.product_id = p_product.id
    loop
      perform public.move_stock(c.component_id, v_sign * c.quantity * p_base_qty, p_type, 'sale', p_sale_id,
                                'Kit: ' || p_product.name, p_check);
    end loop;
  else
    perform public.move_stock(p_product.id, v_sign * p_base_qty, p_type, 'sale', p_sale_id, null, p_check);
  end if;
end $$;

create or replace function public.product_unit_cost(p_product public.products) returns numeric
language sql stable security definer set search_path = public as $$
  select case when p_product.is_kit then coalesce((
    select sum(ki.quantity * c.cost) from public.product_kit_items ki
    join public.product_kits k on k.id = ki.kit_id
    join public.products c on c.id = ki.component_id
    where k.product_id = p_product.id), 0)
  else p_product.cost end
$$;

-- =====================================================================
-- Triggers de integridad
-- =====================================================================
create or replace function public.tg_products_before() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_extra text;
begin
  if tg_op = 'UPDATE' then
    if new.stock is distinct from old.stock and not public.is_rpc_write() then
      raise exception 'El stock solo se modifica mediante ventas, compras, ajustes o conteos (kardex)' using errcode = '42501';
    end if;
    if new.cost is distinct from old.cost and not public.is_rpc_write() and not public.has_permission('catalog.edit_cost') then
      raise exception 'Permiso requerido: catalog.edit_cost' using errcode = '42501';
    end if;
    if new.price is distinct from old.price then
      insert into public.audit_logs(branch_id, user_id, action, entity, entity_id, details)
      values (new.branch_id, auth.uid(), 'product.price_change', 'products', new.id::text,
              jsonb_build_object('name', new.name, 'old_price', old.price, 'new_price', new.price));
    end if;
    new.updated_at := now();
  else
    if new.cost > 0 and not public.has_permission('catalog.edit_cost') and not public.has_permission('catalog.edit') then
      new.cost := 0;
    end if;
    new.created_by := coalesce(new.created_by, auth.uid());
  end if;

  select concat_ws(' ', b.name, c.name, sc.name) into v_extra
  from (select 1) x
  left join public.brands b on b.id = new.brand_id
  left join public.categories c on c.id = new.category_id
  left join public.subcategories sc on sc.id = new.subcategory_id;

  new.search_text := public.normalize_search(concat_ws(' ', new.name, new.sku, new.barcode, new.specs, v_extra,
    (select string_agg(a.alias, ' ') from public.product_aliases a where a.product_id = new.id),
    (select string_agg(concat_ws(' ', pp.name, pp.barcode), ' ') from public.product_presentations pp where pp.product_id = new.id)));
  return new;
end $$;

drop trigger if exists products_before on public.products;
create trigger products_before before insert or update on public.products
for each row execute function public.tg_products_before();

create or replace function public.tg_products_after_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.stock <> 0 then
    insert into public.kardex_movements(branch_id, product_id, movement_type, quantity, balance_before, balance_after,
                                        unit_cost, reference_type, user_id, notes)
    values (new.branch_id, new.id, 'initial', new.stock, 0, new.stock, new.cost, 'product', auth.uid(), 'Saldo inicial');
  end if;
  return new;
end $$;

drop trigger if exists products_after_insert on public.products;
create trigger products_after_insert after insert on public.products
for each row execute function public.tg_products_after_insert();

-- Al cambiar alias o presentaciones se recalcula el texto de búsqueda del producto.
create or replace function public.tg_refresh_product_search() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_product_id uuid;
begin
  if tg_table_name = 'product_aliases' and tg_op <> 'DELETE' then
    new.normalized := public.normalize_search(new.alias);
  end if;
  v_product_id := case when tg_op = 'DELETE' then old.product_id else new.product_id end;
  if tg_when = 'AFTER' then
    update public.products set search_text = search_text where id = v_product_id;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

drop trigger if exists product_aliases_normalize on public.product_aliases;
create trigger product_aliases_normalize before insert or update on public.product_aliases
for each row execute function public.tg_refresh_product_search();
drop trigger if exists product_aliases_refresh on public.product_aliases;
create trigger product_aliases_refresh after insert or update or delete on public.product_aliases
for each row execute function public.tg_refresh_product_search();
drop trigger if exists product_presentations_refresh on public.product_presentations;
create trigger product_presentations_refresh after insert or update or delete on public.product_presentations
for each row execute function public.tg_refresh_product_search();

-- Un código de barras no puede repetirse entre productos y presentaciones.
create or replace function public.tg_barcode_unique() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.barcode is null or btrim(new.barcode) = '' then
    new.barcode := null;
    return new;
  end if;
  new.barcode := btrim(new.barcode);
  if tg_table_name = 'products' then
    if exists (select 1 from public.product_presentations pp where pp.barcode = new.barcode and pp.product_id <> new.id) then
      raise exception 'El código de barras % ya está asignado a una presentación', new.barcode using errcode = '23505';
    end if;
  else
    if exists (select 1 from public.products p where p.barcode = new.barcode and p.id <> new.product_id) then
      raise exception 'El código de barras % ya está asignado a otro producto', new.barcode using errcode = '23505';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists products_barcode_unique on public.products;
create trigger products_barcode_unique before insert or update of barcode on public.products
for each row execute function public.tg_barcode_unique();
drop trigger if exists presentations_barcode_unique on public.product_presentations;
create trigger presentations_barcode_unique before insert or update of barcode on public.product_presentations
for each row execute function public.tg_barcode_unique();

create or replace function public.tg_customers_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if (new.balance <> 0 or new.store_credit <> 0) and not public.is_rpc_write() then
      raise exception 'Saldo y crédito a favor solo se modifican mediante operaciones' using errcode = '42501';
    end if;
    if (new.credit_limit > 0 or new.credit_days > 0) and not public.has_permission('customers.credit') then
      raise exception 'Permiso requerido: customers.credit' using errcode = '42501';
    end if;
    return new;
  end if;
  if (new.balance is distinct from old.balance or new.store_credit is distinct from old.store_credit)
     and not public.is_rpc_write() then
    raise exception 'Saldo y crédito a favor solo se modifican mediante operaciones' using errcode = '42501';
  end if;
  if (new.credit_limit is distinct from old.credit_limit or new.credit_days is distinct from old.credit_days) then
    if not public.has_permission('customers.credit') then
      raise exception 'Permiso requerido: customers.credit' using errcode = '42501';
    end if;
    insert into public.audit_logs(branch_id, user_id, action, entity, entity_id, details)
    values (new.branch_id, auth.uid(), 'customer.credit_change', 'customers', new.id::text,
            jsonb_build_object('name', new.name, 'old_limit', old.credit_limit, 'new_limit', new.credit_limit,
                               'old_days', old.credit_days, 'new_days', new.credit_days));
  end if;
  return new;
end $$;

drop trigger if exists customers_guard on public.customers;
create trigger customers_guard before insert or update on public.customers
for each row execute function public.tg_customers_guard();

create or replace function public.tg_immutable() returns trigger
language plpgsql as $$
begin
  raise exception 'Registro inmutable: % no admite % ', tg_table_name, tg_op using errcode = '42501';
end $$;

drop trigger if exists kardex_immutable on public.kardex_movements;
create trigger kardex_immutable before update or delete on public.kardex_movements
for each row execute function public.tg_immutable();
drop trigger if exists audit_immutable on public.audit_logs;
create trigger audit_immutable before update or delete on public.audit_logs
for each row execute function public.tg_immutable();

-- Perfil automático al registrarse. El primer usuario queda como administrador activo;
-- los siguientes quedan inactivos hasta que un administrador los habilite.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_branch uuid;
  v_first boolean;
begin
  select id into v_branch from public.branches order by created_at limit 1;
  select not exists (select 1 from public.profiles) into v_first;
  insert into public.profiles(id, full_name, email, username, role, branch_id, active, max_discount_pct)
  values (new.id,
          coalesce(nullif(new.raw_user_meta_data->>'full_name', ''), split_part(new.email, '@', 1)),
          new.email,
          coalesce(nullif(new.raw_user_meta_data->>'username', ''), split_part(new.email, '@', 1)),
          case when v_first then 'admin'::public.app_role else 'cashier'::public.app_role end,
          v_branch, v_first, case when v_first then 100 else 5 end)
  on conflict (id) do update
    set email = coalesce(public.profiles.email, excluded.email),
        username = coalesce(public.profiles.username, excluded.username);
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
for each row execute function public.handle_new_user();

-- =====================================================================
-- RPC: contexto de sesión
-- =====================================================================
create or replace function public.get_my_context() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_profile public.profiles;
  v_perms jsonb;
begin
  select * into v_profile from public.profiles where id = auth.uid();
  if v_profile.id is null then return null; end if;

  if v_profile.role = 'admin' then
    select coalesce(jsonb_agg(distinct permission), '[]'::jsonb) into v_perms from public.role_permissions;
  else
    select coalesce(jsonb_agg(permission), '[]'::jsonb) into v_perms
    from public.role_permissions where role = v_profile.role;
    if v_profile.role::text = 'seller' and jsonb_array_length(v_perms) = 0 then
      v_perms := '["pos.sell","quotes.manage","customers.manage","sales.reprint"]'::jsonb;
    end if;
  end if;

  return jsonb_build_object(
    'profile', to_jsonb(v_profile),
    'branch', (select to_jsonb(b) from public.branches b where b.id = v_profile.branch_id),
    'permissions', v_perms,
    'registers', (select coalesce(jsonb_agg(to_jsonb(r) order by r.code), '[]'::jsonb)
                  from public.cash_registers r where r.branch_id = v_profile.branch_id and r.active),
    'denominations', (select coalesce(jsonb_agg(to_jsonb(d) order by d.value desc), '[]'::jsonb)
                      from public.currency_denominations d where d.active)
  );
end $$;

-- =====================================================================
-- RPC: caja (apertura, movimientos, corte X, cierre ciego Z, gaveta manual)
-- =====================================================================
create or replace function public.open_cash_session(p_register_id uuid, p_breakdown jsonb)
returns public.cash_sessions
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('cash.session');
  v_register public.cash_registers;
  v_session public.cash_sessions;
  v_amount numeric := public.breakdown_total(p_breakdown);
begin
  select * into v_register from public.cash_registers where id = p_register_id and active;
  if v_register.id is null or v_register.branch_id <> v_profile.branch_id then
    raise exception 'Caja no válida para esta sucursal';
  end if;
  if exists (select 1 from public.cash_sessions where register_id = p_register_id and status = 'open') then
    raise exception 'La caja % ya tiene un turno abierto', v_register.name;
  end if;

  insert into public.cash_sessions(branch_id, register_id, opened_by, opening_amount, opening_breakdown)
  values (v_register.branch_id, v_register.id, v_profile.id, v_amount, coalesce(p_breakdown, '[]'::jsonb))
  returning * into v_session;

  insert into public.cash_drawer_denominations(session_id, branch_id, register_id, denomination, quantity)
  select v_session.id, v_session.branch_id, v_session.register_id, d.value, 0
  from public.currency_denominations d where d.active;

  perform public.apply_drawer_breakdown(v_session, p_breakdown, 1);

  insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
  values (v_session.id, v_session.branch_id, v_session.register_id, 'opening', v_amount,
          coalesce(p_breakdown, '[]'::jsonb), 'Fondo inicial', v_profile.id);

  perform public.write_audit('cash.open_session', 'cash_sessions', v_session.id::text,
                             jsonb_build_object('amount', v_amount), v_session.register_id);
  return v_session;
end $$;

create or replace function public.register_cash_movement(
  p_session_id uuid, p_type text, p_breakdown jsonb, p_reason text, p_amount numeric default null
) returns public.cash_movements
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('cash.movements');
  v_session public.cash_sessions;
  v_pieces numeric := coalesce(public.breakdown_total(coalesce(p_breakdown, '[]'::jsonb)), 0);
  v_amount numeric;
  v_breakdown jsonb := coalesce(p_breakdown, '[]'::jsonb);
  v_row public.cash_movements;
begin
  if p_type not in ('deposit', 'withdrawal') then raise exception 'Tipo de movimiento inválido'; end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'El motivo es obligatorio'; end if;

  if v_pieces > 0 then
    v_amount := v_pieces;
  else
    v_amount := round(coalesce(p_amount, 0), 2);
    v_breakdown := '[]'::jsonb;
  end if;
  if v_amount <= 0 then raise exception 'Indique el monto del movimiento'; end if;

  select * into v_session from public.cash_sessions where id = p_session_id for update;
  if v_session.id is null or v_session.status <> 'open' then raise exception 'La sesión de caja no está abierta'; end if;
  if v_session.branch_id <> v_profile.branch_id then raise exception 'Sesión de otra sucursal'; end if;

  -- Solo se mueven piezas de la gaveta cuando el movimiento trae desglose
  if v_pieces > 0 then
    perform public.apply_drawer_breakdown(v_session, v_breakdown, case when p_type = 'deposit' then 1 else -1 end);
  end if;

  insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
  values (v_session.id, v_session.branch_id, v_session.register_id, p_type::public.cash_movement_type,
          case when p_type = 'deposit' then v_amount else -v_amount end, v_breakdown, p_reason, v_profile.id)
  returning * into v_row;

  perform public.write_audit('cash.' || p_type, 'cash_movements', v_row.id::text,
                             jsonb_build_object('amount', v_amount, 'reason', p_reason, 'breakdown', v_breakdown),
                             v_session.register_id);
  return v_row;
end $$;

create or replace function public.build_session_summary(p_session_id uuid, p_include_expected boolean)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_session public.cash_sessions;
  v_result jsonb;
begin
  select * into v_session from public.cash_sessions where id = p_session_id;
  if v_session.id is null then raise exception 'Sesión no encontrada'; end if;

  v_result := jsonb_build_object(
    'session', to_jsonb(v_session) - 'expected_cash' - 'difference' - 'summary',
    'register', (select to_jsonb(r) from public.cash_registers r where r.id = v_session.register_id),
    'opened_by_name', (select full_name from public.profiles where id = v_session.opened_by),
    'sales_count', (select count(*) from public.sales s where s.session_id = p_session_id and s.status <> 'voided'),
    'sales_total', (select coalesce(sum(s.total), 0) from public.sales s where s.session_id = p_session_id and s.status <> 'voided'),
    'tax_total', (select coalesce(sum(s.tax_total), 0) from public.sales s where s.session_id = p_session_id and s.status <> 'voided'),
    'discount_total', (select coalesce(sum(s.discount_total), 0) from public.sales s where s.session_id = p_session_id and s.status <> 'voided'),
    'by_method', (select coalesce(jsonb_object_agg(method, total), '{}'::jsonb) from (
                    select sp.method, sum(sp.amount) total from public.sale_payments sp
                    join public.sales s on s.id = sp.sale_id
                    where s.session_id = p_session_id group by sp.method) m),
    'returns_total', (select coalesce(sum(r.amount), 0) from public.sale_returns r where r.session_id = p_session_id),
    'credit_payments_total', (select coalesce(sum(c.amount), 0) from public.customer_credit_payments c where c.session_id = p_session_id),
    'movements', (select coalesce(jsonb_agg(jsonb_build_object('type', movement_type, 'amount', amount, 'reason', reason,
                    'created_at', created_at) order by created_at), '[]'::jsonb)
                  from public.cash_movements where session_id = p_session_id and movement_type in ('deposit', 'withdrawal')),
    'cash_by_type', (select coalesce(jsonb_object_agg(movement_type, total), '{}'::jsonb) from (
                    select movement_type, sum(amount) total from public.cash_movements
                    where session_id = p_session_id group by movement_type) t)
  );

  if p_include_expected then
    v_result := v_result || jsonb_build_object(
      'expected_cash', (select coalesce(sum(amount), 0) from public.cash_movements where session_id = p_session_id),
      'expected_drawer', (select coalesce(jsonb_agg(jsonb_build_object('value', denomination, 'qty', quantity)
                            order by denomination desc), '[]'::jsonb)
                          from public.cash_drawer_denominations where session_id = p_session_id)
    );
  end if;
  return v_result;
end $$;

-- Corte X: acumulados parciales sin cerrar. El efectivo esperado solo lo ven perfiles con reports.view
-- para no romper el arqueo ciego del cajero.
create or replace function public.cash_session_summary(p_session_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_profile public.profiles := public.require_permission('cash.session');
begin
  if not exists (select 1 from public.cash_sessions where id = p_session_id and branch_id = v_profile.branch_id) then
    raise exception 'Sesión no encontrada';
  end if;
  return public.build_session_summary(p_session_id, public.has_permission('reports.view'));
end $$;

-- Corte Z con arqueo ciego: recibe el conteo físico y solo entonces devuelve esperado y diferencia.
create or replace function public.close_cash_session(p_session_id uuid, p_counted jsonb, p_notes text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('cash.session');
  v_session public.cash_sessions;
  v_expected numeric;
  v_counted numeric := public.breakdown_total(p_counted);
  v_diff numeric;
  v_summary jsonb;
begin
  select * into v_session from public.cash_sessions where id = p_session_id for update;
  if v_session.id is null or v_session.status <> 'open' then raise exception 'La sesión no está abierta'; end if;
  if v_session.branch_id <> v_profile.branch_id then raise exception 'Sesión de otra sucursal'; end if;

  select coalesce(sum(amount), 0) into v_expected from public.cash_movements where session_id = p_session_id;
  v_diff := v_counted - v_expected;
  v_summary := public.build_session_summary(p_session_id, true) || jsonb_build_object(
    'counted_cash', v_counted, 'difference', v_diff, 'counted_drawer', coalesce(p_counted, '[]'::jsonb));

  update public.cash_sessions set
    status = 'closed', closed_by = v_profile.id, closed_at = now(),
    expected_cash = v_expected, counted_cash = v_counted, difference = v_diff,
    closing_breakdown = coalesce(p_counted, '[]'::jsonb), closing_notes = p_notes, summary = v_summary
  where id = p_session_id;

  perform public.write_audit(case when v_diff = 0 then 'cash.close_session' else 'cash.close_difference' end,
    'cash_sessions', p_session_id::text,
    jsonb_build_object('expected', v_expected, 'counted', v_counted, 'difference', v_diff, 'notes', p_notes),
    v_session.register_id);

  return v_summary || jsonb_build_object('closed_at', now());
end $$;

create or replace function public.log_manual_drawer_open(p_register_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v_profile public.profiles := public.require_permission('cash.open_drawer_manual');
begin
  if coalesce(btrim(p_reason), '') = '' then raise exception 'El motivo es obligatorio'; end if;
  perform public.write_audit('cash.drawer_manual_open', 'cash_registers', p_register_id::text,
                             jsonb_build_object('reason', p_reason), p_register_id);
end $$;

-- Eventos de auditoría generados en el cliente (eliminación de ítems del carrito, reimpresiones).
create or replace function public.log_client_event(p_action text, p_entity text, p_entity_id text, p_details jsonb,
                                                   p_register_id uuid default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_permission(null);
  if p_action not in ('pos.item_removed', 'pos.cart_cleared', 'pos.sale_held', 'sales.reprint', 'pos.drawer_failed',
                      'pos.offline_sale') then
    raise exception 'Evento no permitido: %', p_action;
  end if;
  perform public.write_audit(p_action, p_entity, p_entity_id, p_details, p_register_id);
end $$;

-- =====================================================================
-- RPC: venta POS atómica
-- payload = {
--   client_uuid, session_id, customer_id?, quote_id?, notes?, offline?,
--   items: [{product_id, presentation_id?, quantity, unit_price, discount}],
--   payments: [{method, amount, reference?}],
--   received_breakdown: [{value, qty}], change_breakdown: [{value, qty}], cash_rounding?
-- }
-- =====================================================================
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

-- Documento completo de una venta (ticket / reimpresión).
create or replace function public.sale_document(p_sale_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'sale', to_jsonb(s),
    'items', (select coalesce(jsonb_agg(to_jsonb(i) order by i.id), '[]'::jsonb) from public.sale_items i where i.sale_id = s.id),
    'payments', (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]'::jsonb) from public.sale_payments p where p.sale_id = s.id),
    'customer', (select to_jsonb(c) from public.customers c where c.id = s.customer_id),
    'cashier_name', (select full_name from public.profiles where id = s.user_id),
    'register', (select to_jsonb(r) from public.cash_registers r where r.id = s.register_id),
    'branch', (select to_jsonb(b) from public.branches b where b.id = s.branch_id)
  )
  from public.sales s
  where s.id = p_sale_id and s.branch_id = public.current_branch_id()
$$;

-- =====================================================================
-- RPC: devoluciones, cambios, notas de crédito y anulaciones
-- payload = { sale_id, session_id?, reason, refund_method, refund_breakdown?, void?,
--             items: [{sale_item_id, quantity}] }
-- =====================================================================
create or replace function public.process_sale_return(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_is_void boolean := coalesce((p_payload->>'void')::boolean, false);
  v_profile public.profiles := public.require_permission(case when v_is_void then 'sales.void' else 'sales.return' end);
  v_sale public.sales;
  v_session public.cash_sessions;
  v_return public.sale_returns;
  v_item public.sale_items;
  v_product public.products;
  v_req jsonb;
  v_qty numeric;
  v_amount numeric;
  v_total numeric := 0;
  v_to_balance numeric := 0;
  v_refund numeric;
  v_method text := coalesce(p_payload->>'refund_method', 'store_credit');
  v_remaining numeric;
begin
  if coalesce(btrim(p_payload->>'reason'), '') = '' then raise exception 'El motivo es obligatorio'; end if;
  select * into v_sale from public.sales where id = (p_payload->>'sale_id')::uuid for update;
  if v_sale.id is null or v_sale.branch_id <> v_profile.branch_id then raise exception 'Venta no encontrada'; end if;
  if v_sale.status in ('returned', 'voided') then raise exception 'La venta ya fue devuelta o anulada'; end if;

  perform public.rpc_write_begin();

  insert into public.sale_returns(sale_id, branch_id, user_id, reason, is_void, refund_method)
  values (v_sale.id, v_sale.branch_id, v_profile.id, p_payload->>'reason', v_is_void, v_method)
  returning * into v_return;

  for v_item in
    select * from public.sale_items where sale_id = v_sale.id and quantity > returned_quantity order by id for update
  loop
    if v_is_void then
      v_qty := v_item.quantity - v_item.returned_quantity;
    else
      v_req := null;
      select e into v_req from jsonb_array_elements(coalesce(p_payload->'items', '[]'::jsonb)) e
      where (e->>'sale_item_id')::bigint = v_item.id;
      continue when v_req is null;
      v_qty := (v_req->>'quantity')::numeric;
      continue when v_qty is null or v_qty <= 0;
      if v_qty > v_item.quantity - v_item.returned_quantity then
        raise exception 'Cantidad a devolver de "%" supera lo vendido pendiente (%)', v_item.description,
          v_item.quantity - v_item.returned_quantity;
      end if;
    end if;

    v_amount := round(v_item.total * v_qty / v_item.quantity, 2);
    select * into v_product from public.products where id = v_item.product_id;
    perform public.move_sold_product(v_product, round(v_qty * v_item.factor, 3), 'return', v_sale.id, false);
    update public.sale_items set returned_quantity = returned_quantity + v_qty where id = v_item.id;
    insert into public.sale_return_items(return_id, sale_item_id, quantity, amount) values (v_return.id, v_item.id, v_qty, v_amount);
    v_total := v_total + v_amount;
  end loop;

  if v_total = 0 then raise exception 'No se indicaron artículos a devolver'; end if;

  -- Si la venta fue a crédito, la devolución primero reduce la deuda pendiente.
  if v_sale.balance_due > 0 then
    v_to_balance := least(v_total, v_sale.balance_due);
    update public.sales set balance_due = balance_due - v_to_balance where id = v_sale.id;
    update public.customers set balance = balance - v_to_balance where id = v_sale.customer_id;
  end if;
  v_refund := v_total - v_to_balance;

  if v_refund > 0 then
    if v_method = 'cash' then
      select * into v_session from public.cash_sessions where id = (p_payload->>'session_id')::uuid for update;
      if v_session.id is null or v_session.status <> 'open' then raise exception 'Se requiere un turno de caja abierto para reembolsar efectivo'; end if;
      if abs(public.breakdown_total(p_payload->'refund_breakdown') - v_refund) > 0.004 then
        raise exception 'El desglose de reembolso no suma C$ %', v_refund;
      end if;
      perform public.apply_drawer_breakdown(v_session, p_payload->'refund_breakdown', -1);
      insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, sale_id, user_id)
      values (v_session.id, v_session.branch_id, v_session.register_id, 'refund', -v_refund, p_payload->'refund_breakdown',
              'Devolución venta #' || v_sale.folio, v_sale.id, v_profile.id);
    elsif v_method = 'store_credit' then
      if v_sale.customer_id is null then raise exception 'Asigne un cliente para emitir la nota de crédito'; end if;
      update public.customers set store_credit = store_credit + v_refund where id = v_sale.customer_id;
    elsif v_method not in ('transfer', 'card') then
      raise exception 'Método de reembolso inválido';
    end if;
  end if;

  select coalesce(sum(quantity - returned_quantity), 0) into v_remaining from public.sale_items where sale_id = v_sale.id;
  update public.sales set status = case
      when v_remaining = 0 and v_is_void then 'voided'::public.sale_status
      when v_remaining = 0 then 'returned'::public.sale_status
      else 'partially_returned'::public.sale_status end
  where id = v_sale.id;

  update public.sale_returns set amount = v_total, applied_to_balance = v_to_balance,
    refund_breakdown = coalesce(p_payload->'refund_breakdown', '[]'::jsonb), session_id = v_session.id
  where id = v_return.id returning * into v_return;

  perform public.write_audit(case when v_is_void then 'sales.void' else 'sales.return' end, 'sales', v_sale.id::text,
    jsonb_build_object('folio', v_sale.folio, 'amount', v_total, 'refund_method', v_method, 'reason', p_payload->>'reason'),
    v_sale.register_id);

  return jsonb_build_object('return', to_jsonb(v_return), 'refund', v_refund, 'applied_to_balance', v_to_balance);
end $$;

-- =====================================================================
-- RPC: compras con conversión de unidades y costo promedio ponderado
-- payload = { supplier_id?, invoice_number?, invoice_date?, cost_method: 'average'|'last', tax_total?, notes?,
--             items: [{product_id, unit_name, quantity, factor, unit_cost}] }
-- =====================================================================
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

-- =====================================================================
-- RPC: ajustes de inventario y conteos físicos
-- =====================================================================
create or replace function public.adjust_inventory(p_product_id uuid, p_delta numeric, p_type text, p_reason text)
returns public.kardex_movements
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('inventory.adjust');
  v_row public.kardex_movements;
begin
  if coalesce(btrim(p_reason), '') = '' then raise exception 'El motivo del ajuste es obligatorio'; end if;
  if p_delta = 0 then raise exception 'El ajuste no puede ser cero'; end if;
  if p_type not in ('adjustment_in', 'adjustment_out', 'shrinkage') then raise exception 'Tipo de ajuste inválido'; end if;
  if (p_type = 'adjustment_in' and p_delta < 0) or (p_type <> 'adjustment_in' and p_delta > 0) then
    raise exception 'El signo de la cantidad no corresponde al tipo de ajuste';
  end if;
  if not exists (select 1 from public.products where id = p_product_id and branch_id = v_profile.branch_id) then
    raise exception 'Producto no encontrado';
  end if;
  v_row := public.move_stock(p_product_id, p_delta, p_type::public.kardex_type, 'adjustment', null, p_reason, false);
  perform public.write_audit('inventory.adjust', 'products', p_product_id::text,
    jsonb_build_object('delta', p_delta, 'type', p_type, 'reason', p_reason), null);
  return v_row;
end $$;

create or replace function public.apply_inventory_count(p_count_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('inventory.adjust');
  v_count public.inventory_counts;
  r record;
  v_adjusted int := 0;
  v_diff numeric;
begin
  select * into v_count from public.inventory_counts where id = p_count_id for update;
  if v_count.id is null or v_count.branch_id <> v_profile.branch_id then raise exception 'Conteo no encontrado'; end if;
  if v_count.status <> 'open' then raise exception 'El conteo ya fue aplicado o cancelado'; end if;

  for r in
    select ci.*, p.stock, p.name from public.inventory_count_items ci
    join public.products p on p.id = ci.product_id
    where ci.count_id = p_count_id and ci.counted is not null
    for update of p
  loop
    v_diff := r.counted - r.stock;
    continue when v_diff = 0;
    if coalesce(btrim(r.reason), '') = '' and coalesce(btrim(v_count.notes), '') = '' then
      raise exception 'Falta el motivo del ajuste para "%"', r.name;
    end if;
    perform public.move_stock(r.product_id, v_diff, 'count', 'inventory_count', p_count_id,
                              coalesce(nullif(btrim(r.reason), ''), v_count.notes), false);
    v_adjusted := v_adjusted + 1;
  end loop;

  update public.inventory_counts set status = 'applied', applied_by = v_profile.id, applied_at = now() where id = p_count_id;
  perform public.write_audit('inventory.count_applied', 'inventory_counts', p_count_id::text,
    jsonb_build_object('name', v_count.name, 'adjusted_products', v_adjusted), null);
  return jsonb_build_object('adjusted', v_adjusted);
end $$;

-- =====================================================================
-- RPC: abonos de clientes
-- payload = { customer_id, sale_id?, amount, method, reference?, session_id?, received_breakdown?, change_breakdown? }
-- =====================================================================
create or replace function public.register_credit_payment(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('customers.manage');
  v_customer public.customers;
  v_session public.cash_sessions;
  v_amount numeric := round((p_payload->>'amount')::numeric, 2);
  v_method text := coalesce(p_payload->>'method', 'cash');
  v_left numeric;
  v_apply numeric;
  v_alloc jsonb := '[]'::jsonb;
  v_payment public.customer_credit_payments;
  s record;
begin
  select * into v_customer from public.customers where id = (p_payload->>'customer_id')::uuid for update;
  if v_customer.id is null or v_customer.branch_id <> v_profile.branch_id then raise exception 'Cliente no encontrado'; end if;
  if v_amount is null or v_amount <= 0 then raise exception 'Monto inválido'; end if;
  if v_amount > v_customer.balance then raise exception 'El abono supera el saldo pendiente (C$ %)', v_customer.balance; end if;

  perform public.rpc_write_begin();
  v_left := v_amount;
  for s in
    select id, folio, balance_due from public.sales
    where customer_id = v_customer.id and balance_due > 0 and status <> 'voided'
      and (nullif(p_payload->>'sale_id', '') is null or id = (p_payload->>'sale_id')::uuid)
    order by created_at
    for update
  loop
    exit when v_left <= 0;
    v_apply := least(v_left, s.balance_due);
    update public.sales set balance_due = balance_due - v_apply where id = s.id;
    v_alloc := v_alloc || jsonb_build_object('sale_id', s.id, 'folio', s.folio, 'amount', v_apply);
    v_left := v_left - v_apply;
  end loop;
  if v_left > 0.004 then raise exception 'El abono supera el saldo de las facturas seleccionadas'; end if;

  update public.customers set balance = balance - v_amount where id = v_customer.id returning * into v_customer;

  if v_method = 'cash' then
    select * into v_session from public.cash_sessions where id = (p_payload->>'session_id')::uuid for update;
    if v_session.id is null or v_session.status <> 'open' then raise exception 'Se requiere un turno de caja abierto para abonos en efectivo'; end if;
    if abs(public.breakdown_total(p_payload->'received_breakdown') - public.breakdown_total(p_payload->'change_breakdown') - v_amount) > 0.004 then
      raise exception 'El efectivo recibido menos el vuelto no coincide con el abono';
    end if;
    perform public.apply_drawer_breakdown(v_session, p_payload->'received_breakdown', 1);
    perform public.apply_drawer_breakdown(v_session, p_payload->'change_breakdown', -1);
    insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
    values (v_session.id, v_session.branch_id, v_session.register_id, 'credit_payment', v_amount,
            coalesce(p_payload->'received_breakdown', '[]'::jsonb), 'Abono de ' || v_customer.name, v_profile.id);
  end if;

  insert into public.customer_credit_payments(customer_id, branch_id, session_id, user_id, amount, method, reference,
                                              received_breakdown, change_breakdown, allocations, balance_after)
  values (v_customer.id, v_customer.branch_id, v_session.id, v_profile.id, v_amount, v_method::public.payment_method,
          p_payload->>'reference', coalesce(p_payload->'received_breakdown', '[]'::jsonb),
          coalesce(p_payload->'change_breakdown', '[]'::jsonb), v_alloc, v_customer.balance)
  returning * into v_payment;

  return jsonb_build_object('payment', to_jsonb(v_payment), 'customer', to_jsonb(v_customer));
end $$;

-- =====================================================================
-- Reportes
-- =====================================================================
create or replace view public.v_reorder_list with (security_invoker = true) as
select p.id as product_id, p.name, p.sku, p.stock, p.min_stock, p.reorder_qty, p.cost,
       greatest(p.reorder_qty, p.min_stock - p.stock) as suggested_qty,
       p.preferred_supplier_id as supplier_id, s.name as supplier_name, u.abbreviation as unit,
       p.branch_id
from public.products p
left join public.suppliers s on s.id = p.preferred_supplier_id
left join public.units u on u.id = p.base_unit_id
where p.active and not p.is_kit and p.min_stock > 0 and p.stock <= p.min_stock;

create or replace function public.report_sales(p_from timestamptz, p_to timestamptz, p_group text)
returns table(group_key text, group_name text, quantity numeric, sales numeric, tax numeric, cost numeric, profit numeric, tickets bigint)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  perform public.require_permission('reports.view');
  return query
  select
    case p_group
      when 'brand' then coalesce(b.id::text, '-')
      when 'category' then coalesce(c.id::text, '-')
      when 'subcategory' then coalesce(sc.id::text, '-')
      when 'product' then p.id::text
      when 'user' then s.user_id::text
      else to_char(s.created_at at time zone 'America/Managua', 'YYYY-MM-DD') end,
    case p_group
      when 'brand' then coalesce(b.name, 'Sin marca')
      when 'category' then coalesce(c.name, 'Sin categoría')
      when 'subcategory' then coalesce(c.name || ' / ' || sc.name, 'Sin subcategoría')
      when 'product' then p.name
      when 'user' then pr.full_name
      else to_char(s.created_at at time zone 'America/Managua', 'YYYY-MM-DD') end,
    sum(i.quantity - i.returned_quantity),
    sum(i.subtotal * (i.quantity - i.returned_quantity) / i.quantity)::numeric(14,2),
    sum(i.tax_amount * (i.quantity - i.returned_quantity) / i.quantity)::numeric(14,2),
    sum(i.cost_total * (i.quantity - i.returned_quantity) / i.quantity)::numeric(14,2),
    sum((i.subtotal - i.cost_total) * (i.quantity - i.returned_quantity) / i.quantity)::numeric(14,2),
    count(distinct s.id)
  from public.sale_items i
  join public.sales s on s.id = i.sale_id
  join public.products p on p.id = i.product_id
  left join public.brands b on b.id = p.brand_id
  left join public.categories c on c.id = p.category_id
  left join public.subcategories sc on sc.id = p.subcategory_id
  left join public.profiles pr on pr.id = s.user_id
  where s.branch_id = public.current_branch_id() and s.status <> 'voided'
    and s.created_at >= p_from and s.created_at < p_to
  group by 1, 2
  order by 4 desc;
end $$;

create or replace function public.report_inventory_valuation(p_group text)
returns table(group_name text, products bigint, units numeric, cost_value numeric, retail_value numeric)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  perform public.require_permission('reports.view');
  return query
  select
    case p_group
      when 'brand' then coalesce(b.name, 'Sin marca')
      when 'subcategory' then coalesce(c.name || ' / ' || sc.name, 'Sin subcategoría')
      else coalesce(c.name, 'Sin categoría') end,
    count(*),
    sum(greatest(p.stock, 0)),
    sum(greatest(p.stock, 0) * p.cost)::numeric(14,2),
    sum(greatest(p.stock, 0) * p.price)::numeric(14,2)
  from public.products p
  left join public.brands b on b.id = p.brand_id
  left join public.categories c on c.id = p.category_id
  left join public.subcategories sc on sc.id = p.subcategory_id
  where p.branch_id = public.current_branch_id() and p.active and not p.is_kit
  group by 1
  order by 4 desc;
end $$;

create or replace function public.report_rotation(p_from timestamptz, p_to timestamptz)
returns table(product_id uuid, name text, sold numeric, stock numeric, rotation numeric, days_of_stock numeric)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare v_days numeric := greatest(extract(epoch from (p_to - p_from)) / 86400, 1);
begin
  perform public.require_permission('reports.view');
  return query
  select p.id, p.name,
         coalesce(sum(-k.quantity) filter (where k.movement_type = 'sale'), 0)
           - coalesce(sum(k.quantity) filter (where k.movement_type = 'return'), 0) as sold,
         p.stock,
         case when p.stock > 0 then round((coalesce(sum(-k.quantity) filter (where k.movement_type = 'sale'), 0)) / p.stock, 2) end,
         case when coalesce(sum(-k.quantity) filter (where k.movement_type = 'sale'), 0) > 0
              then round(p.stock / (sum(-k.quantity) filter (where k.movement_type = 'sale') / v_days), 1) end
  from public.products p
  left join public.kardex_movements k on k.product_id = p.id and k.created_at >= p_from and k.created_at < p_to
  where p.branch_id = public.current_branch_id() and p.active and not p.is_kit
  group by p.id
  order by 3 desc, p.name;
end $$;

create or replace function public.report_dead_stock(p_days int)
returns table(product_id uuid, name text, stock numeric, cost_value numeric, last_movement timestamptz)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  perform public.require_permission('reports.view');
  return query
  select p.id, p.name, p.stock, (greatest(p.stock, 0) * p.cost)::numeric(14,2),
         (select max(k.created_at) from public.kardex_movements k where k.product_id = p.id and k.movement_type = 'sale')
  from public.products p
  where p.branch_id = public.current_branch_id() and p.active and not p.is_kit and p.stock > 0
    and not exists (select 1 from public.kardex_movements k where k.product_id = p.id and k.movement_type = 'sale'
                    and k.created_at >= now() - make_interval(days => p_days))
  order by 4 desc;
end $$;

create or replace function public.report_receivables()
returns table(customer_id uuid, customer_name text, sale_id uuid, folio bigint, created_at timestamptz, due_date date,
              balance_due numeric, days_overdue int)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  perform public.require_permission('customers.manage');
  return query
  select c.id, c.name, s.id, s.folio, s.created_at, s.due_date, s.balance_due,
         greatest(current_date - s.due_date, 0)
  from public.sales s
  join public.customers c on c.id = s.customer_id
  where s.branch_id = public.current_branch_id() and s.balance_due > 0 and s.status <> 'voided'
  order by s.due_date nulls last, c.name;
end $$;

-- =====================================================================
-- RPC: eliminación segura (productos, proveedores, clientes) y gestión de usuarios
-- =====================================================================
-- Elimina el producto si no tiene historial; si lo tiene (ventas, compras, kardex, conteos o kits)
-- lo desactiva para conservar la trazabilidad. Devuelve 'deleted' o 'deactivated'.
create or replace function public.delete_product(p_product_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('catalog.edit');
  v_name text;
  v_history boolean;
begin
  select name into v_name from public.products where id = p_product_id and branch_id = v_profile.branch_id;
  if v_name is null then raise exception 'Producto no encontrado'; end if;

  v_history := exists (select 1 from public.sale_items where product_id = p_product_id)
    or exists (select 1 from public.purchase_items where product_id = p_product_id)
    or exists (select 1 from public.kardex_movements where product_id = p_product_id)
    or exists (select 1 from public.inventory_count_items where product_id = p_product_id)
    or exists (select 1 from public.product_kit_items where component_id = p_product_id);

  if v_history then
    update public.products set active = false where id = p_product_id;
    perform public.write_audit('product.deactivate', 'products', p_product_id::text,
      jsonb_build_object('name', v_name, 'reason', 'tiene historial'), null);
    return 'deactivated';
  end if;

  delete from public.products where id = p_product_id;
  perform public.write_audit('product.delete', 'products', p_product_id::text, jsonb_build_object('name', v_name), null);
  return 'deleted';
end $$;

-- Eliminación segura de proveedores: desactiva si tiene compras o productos vinculados.
create or replace function public.delete_supplier(p_supplier_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_name text;
  v_has_refs boolean;
begin
  if not public.has_permission('purchases.manage') and not public.has_permission('catalog.edit') then
    raise exception 'Permiso requerido para gestionar proveedores' using errcode = '42501';
  end if;

  select name into v_name from public.suppliers where id = p_supplier_id;
  if v_name is null then raise exception 'Proveedor no encontrado'; end if;

  v_has_refs := exists (select 1 from public.purchases where supplier_id = p_supplier_id)
    or exists (select 1 from public.products where preferred_supplier_id = p_supplier_id);

  if v_has_refs then
    update public.suppliers set active = false where id = p_supplier_id;
    perform public.write_audit('supplier.deactivate', 'suppliers', p_supplier_id::text,
      jsonb_build_object('name', v_name, 'reason', 'tiene historial'), null);
    return 'deactivated';
  end if;

  delete from public.suppliers where id = p_supplier_id;
  perform public.write_audit('supplier.delete', 'suppliers', p_supplier_id::text, jsonb_build_object('name', v_name), null);
  return 'deleted';
end $$;

-- Eliminación segura de clientes: bloquea si tiene deuda pendiente; desactiva si tiene historial.
create or replace function public.delete_customer(p_customer_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('customers.manage');
  v_customer public.customers;
  v_has_refs boolean;
begin
  select * into v_customer from public.customers where id = p_customer_id and branch_id = v_profile.branch_id;
  if v_customer.id is null then raise exception 'Cliente no encontrado'; end if;
  if v_customer.balance > 0 then
    raise exception 'No se puede eliminar "%" porque mantiene saldo de crédito pendiente (C$ %)',
      v_customer.name, v_customer.balance using errcode = 'P0001';
  end if;

  v_has_refs := v_customer.store_credit > 0
    or exists (select 1 from public.sales where customer_id = p_customer_id)
    or exists (select 1 from public.quotes where customer_id = p_customer_id)
    or exists (select 1 from public.customer_credit_payments where customer_id = p_customer_id);

  if v_has_refs then
    update public.customers set active = false where id = p_customer_id;
    perform public.write_audit('customer.deactivate', 'customers', p_customer_id::text,
      jsonb_build_object('name', v_customer.name, 'reason', 'tiene historial'), null);
    return 'deactivated';
  end if;

  delete from public.customers where id = p_customer_id;
  perform public.write_audit('customer.delete', 'customers', p_customer_id::text, jsonb_build_object('name', v_customer.name), null);
  return 'deleted';
end $$;

-- Administración integral de usuarios por administradores (perfil, estado, rol y contraseña).
create or replace function public.admin_manage_user(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_admin public.profiles := public.require_permission('users.manage');
  v_target public.profiles;
  v_user_id uuid := (p_payload->>'user_id')::uuid;
  v_role public.app_role := coalesce(nullif(p_payload->>'role', '')::public.app_role, 'cashier'::public.app_role);
  v_active boolean := coalesce((p_payload->>'active')::boolean, true);
  v_full_name text := btrim(coalesce(p_payload->>'full_name', ''));
  v_email text := lower(nullif(btrim(coalesce(p_payload->>'email', '')), ''));
  v_username text := lower(nullif(btrim(coalesce(p_payload->>'username', '')), ''));
  v_password text := nullif(p_payload->>'password', '');
  v_max_disc numeric := coalesce((p_payload->>'max_discount_pct')::numeric, 5);
  v_reg_id uuid := nullif(p_payload->>'default_register_id', '')::uuid;
  v_other_admins int;
begin
  select * into v_target from public.profiles where id = v_user_id for update;
  if v_target.id is null then raise exception 'Perfil de usuario no encontrado'; end if;

  if v_target.role = 'admin' and (not v_active or v_role <> 'admin') then
    select count(*) into v_other_admins from public.profiles
    where role = 'admin' and active and id <> v_user_id;
    if v_other_admins = 0 then
      raise exception 'Debe permanecer al menos un Administrador activo en el sistema';
    end if;
  end if;

  update public.profiles set
    full_name = case when v_full_name <> '' then v_full_name else full_name end,
    email = coalesce(v_email, email),
    username = coalesce(v_username, username),
    role = v_role,
    active = v_active,
    branch_id = coalesce(branch_id, v_admin.branch_id),
    default_register_id = coalesce(v_reg_id, default_register_id),
    max_discount_pct = greatest(0, least(100, v_max_disc))
  where id = v_user_id
  returning * into v_target;

  if v_email is not null then
    update auth.users set email = v_email, email_confirmed_at = coalesce(email_confirmed_at, now()), updated_at = now()
    where id = v_user_id and email is distinct from v_email;
  end if;

  if v_password is not null then
    if length(v_password) < 6 then
      raise exception 'La contraseña debe tener al menos 6 caracteres';
    end if;
    update auth.users
    set encrypted_password = extensions.crypt(v_password, extensions.gen_salt('bf')),
        email_confirmed_at = coalesce(email_confirmed_at, now()),
        updated_at = now()
    where id = v_user_id;
  end if;

  perform public.write_audit('users.manage', 'profiles', v_user_id::text,
    jsonb_build_object('full_name', v_target.full_name, 'role', v_target.role, 'active', v_target.active,
                       'password_changed', v_password is not null), null);

  return to_jsonb(v_target);
end $$;

-- =====================================================================
-- RPC: importación de ventas históricas (CSV/Excel)
-- Usa un turno de caja CERRADO "IMPORTACION_VENTAS"; no altera la caja real.
-- El stock solo se descuenta si p_deduct_stock = true.
-- =====================================================================
create or replace function public.import_historical_sales(p_payload jsonb, p_deduct_stock boolean default false)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles;
  v_branch uuid := public.current_branch_id();
  v_register uuid;
  v_session uuid;
  v_sale public.sales;
  v_prod public.products;
  s jsonb;
  it jsonb;
  v_ref text;
  v_ts timestamptz;
  v_qty numeric; v_price numeric; v_disc numeric; v_gross numeric; v_line numeric;
  v_sub numeric; v_disc_tot numeric; v_cost numeric; v_total numeric;
  v_imported int := 0;
  v_skipped int := 0;
begin
  v_profile := public.require_permission('settings.manage');
  perform public.rpc_write_begin();

  select id into v_register from public.cash_registers where branch_id = v_branch order by created_at limit 1;
  if v_register is null then raise exception 'No hay caja registradora configurada'; end if;

  select id into v_session from public.cash_sessions
   where register_id = v_register and status = 'closed' and closing_notes = 'IMPORTACION_VENTAS' limit 1;
  if v_session is null then
    insert into public.cash_sessions(branch_id, register_id, opened_by, opened_at, status, closed_by, closed_at,
                                     expected_cash, counted_cash, difference, closing_notes)
    values (v_branch, v_register, v_profile.id, now(), 'closed', v_profile.id, now(), 0, 0, 0, 'IMPORTACION_VENTAS')
    returning id into v_session;
  end if;

  for s in select * from jsonb_array_elements(coalesce(p_payload, '[]'::jsonb)) loop
    v_ref := nullif(trim(s->>'ref'), '');
    if v_ref is not null and exists (select 1 from public.sales where notes = 'Importada: ' || v_ref) then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    v_ts := coalesce(nullif(s->>'date', '')::timestamptz, now());
    v_sub := 0; v_disc_tot := 0; v_cost := 0;

    insert into public.sales(branch_id, register_id, session_id, customer_id, user_id, status, notes, created_at)
    values (v_branch, v_register, v_session, nullif(s->>'customer_id', '')::uuid, v_profile.id, 'completed',
            'Importada: ' || coalesce(v_ref, 'sin referencia'), v_ts)
    returning * into v_sale;

    for it in select * from jsonb_array_elements(s->'items') loop
      select * into v_prod from public.products where id = (it->>'product_id')::uuid;
      if v_prod.id is null then raise exception 'Producto no encontrado en factura %', coalesce(v_ref, '?'); end if;
      v_qty := (it->>'quantity')::numeric;
      v_price := (it->>'unit_price')::numeric;
      v_disc := coalesce((it->>'discount')::numeric, 0);
      if v_qty <= 0 then raise exception 'Cantidad inválida en factura %', coalesce(v_ref, '?'); end if;
      v_gross := round(v_qty * v_price, 2);
      v_line := v_gross - v_disc;
      insert into public.sale_items(sale_id, product_id, description, specs, quantity, factor, base_quantity,
                                    unit_price, discount, tax_rate, tax_amount, subtotal, total, unit_cost, cost_total)
      values (v_sale.id, v_prod.id, v_prod.name, v_prod.specs, v_qty, 1, v_qty,
              v_price, v_disc, 0, 0, v_gross, v_line, v_prod.cost, round(v_qty * v_prod.cost, 2));
      v_sub := v_sub + v_gross;
      v_disc_tot := v_disc_tot + v_disc;
      v_cost := v_cost + round(v_qty * v_prod.cost, 2);
      if p_deduct_stock and not v_prod.is_kit then
        perform public.move_stock(v_prod.id, -v_qty, 'sale', 'sale', v_sale.id, 'Venta importada ' || coalesce(v_ref, ''), false);
      end if;
    end loop;

    v_total := v_sub - v_disc_tot;
    insert into public.sale_payments(sale_id, method, amount, reference, created_at)
    values (v_sale.id, coalesce(nullif(s->>'method', ''), 'cash')::public.payment_method, v_total,
            nullif(s->>'payment_reference', ''), v_ts);
    update public.sales
       set subtotal = v_sub, discount_total = v_disc_tot, total = v_total, cost_total = v_cost,
           profit_total = v_total - v_cost
     where id = v_sale.id;
    v_imported := v_imported + 1;
  end loop;

  perform public.write_audit('sales.import', 'sales', null,
    jsonb_build_object('imported', v_imported, 'skipped', v_skipped, 'deduct_stock', p_deduct_stock));
  return jsonb_build_object('imported', v_imported, 'skipped', v_skipped);
end $$;

-- =====================================================================
-- Row Level Security
-- =====================================================================
do $$
declare t text;
begin
  foreach t in array array[
    'branches', 'cash_registers', 'profiles', 'role_permissions', 'currency_denominations', 'cash_sessions',
    'cash_drawer_denominations', 'cash_movements', 'brands', 'categories', 'subcategories', 'units', 'suppliers',
    'products', 'product_presentations', 'product_aliases', 'product_relations', 'product_kits', 'product_kit_items',
    'customers', 'quotes', 'quote_items', 'sales', 'sale_items', 'sale_payments', 'sale_returns', 'sale_return_items',
    'customer_credit_payments', 'purchases', 'purchase_items', 'kardex_movements', 'inventory_counts',
    'inventory_count_items', 'audit_logs', 'supplier_product_codes'
  ] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- Lectura general para usuarios activos
do $$
declare t text;
begin
  foreach t in array array['role_permissions', 'currency_denominations', 'brands', 'categories', 'subcategories', 'units',
                           'suppliers', 'product_presentations', 'product_aliases', 'product_relations', 'product_kits',
                           'product_kit_items', 'profiles', 'branches', 'supplier_product_codes'] loop
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.current_app_role() is not null)', t || '_read', t);
  end loop;
end $$;

-- Lectura por sucursal
do $$
declare t text;
begin
  foreach t in array array['cash_registers', 'cash_sessions', 'cash_drawer_denominations', 'cash_movements', 'products',
                           'customers', 'quotes', 'sales', 'sale_returns', 'customer_credit_payments', 'kardex_movements',
                           'inventory_counts'] loop
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (branch_id = public.current_branch_id())', t || '_read', t);
  end loop;
end $$;

-- Tablas hijas: visibles si la cabecera es visible
drop policy if exists sale_items_read on public.sale_items;
create policy sale_items_read on public.sale_items for select to authenticated
  using (exists (select 1 from public.sales s where s.id = sale_id and s.branch_id = public.current_branch_id()));
drop policy if exists sale_payments_read on public.sale_payments;
create policy sale_payments_read on public.sale_payments for select to authenticated
  using (exists (select 1 from public.sales s where s.id = sale_id and s.branch_id = public.current_branch_id()));
drop policy if exists sale_return_items_read on public.sale_return_items;
create policy sale_return_items_read on public.sale_return_items for select to authenticated
  using (exists (select 1 from public.sale_returns r where r.id = return_id and r.branch_id = public.current_branch_id()));
drop policy if exists quote_items_read on public.quote_items;
create policy quote_items_read on public.quote_items for select to authenticated
  using (exists (select 1 from public.quotes q where q.id = quote_id and q.branch_id = public.current_branch_id()));
drop policy if exists inventory_count_items_read on public.inventory_count_items;
create policy inventory_count_items_read on public.inventory_count_items for select to authenticated
  using (exists (select 1 from public.inventory_counts c where c.id = count_id and c.branch_id = public.current_branch_id()));

drop policy if exists purchases_read on public.purchases;
create policy purchases_read on public.purchases for select to authenticated
  using (branch_id = public.current_branch_id() and (public.has_permission('purchases.manage') or public.has_permission('reports.view')));
drop policy if exists purchase_items_read on public.purchase_items;
create policy purchase_items_read on public.purchase_items for select to authenticated
  using (exists (select 1 from public.purchases p where p.id = purchase_id and p.branch_id = public.current_branch_id()
                 and (public.has_permission('purchases.manage') or public.has_permission('reports.view'))));

drop policy if exists audit_logs_read on public.audit_logs;
create policy audit_logs_read on public.audit_logs for select to authenticated
  using (public.has_permission('audit.view'));

-- Escritura: configuración
drop policy if exists branches_write on public.branches;
create policy branches_write on public.branches for update to authenticated
  using (public.has_permission('settings.manage')) with check (public.has_permission('settings.manage'));
drop policy if exists cash_registers_write on public.cash_registers;
create policy cash_registers_write on public.cash_registers for all to authenticated
  using (public.has_permission('settings.manage') and branch_id = public.current_branch_id())
  with check (public.has_permission('settings.manage') and branch_id = public.current_branch_id());
drop policy if exists currency_denominations_write on public.currency_denominations;
create policy currency_denominations_write on public.currency_denominations for all to authenticated
  using (public.has_permission('settings.manage')) with check (public.has_permission('settings.manage'));
drop policy if exists profiles_write on public.profiles;
create policy profiles_write on public.profiles for update to authenticated
  using (public.has_permission('users.manage')) with check (public.has_permission('users.manage'));
drop policy if exists role_permissions_write on public.role_permissions;
create policy role_permissions_write on public.role_permissions for all to authenticated
  using (public.has_permission('users.manage')) with check (public.has_permission('users.manage') and role <> 'admin');

-- Escritura: catálogo
do $$
declare t text;
begin
  foreach t in array array['brands', 'categories', 'subcategories', 'units'] loop
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.has_permission(''catalog.edit'') or public.has_permission(''pos.create_product''))', t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_modify', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.has_permission(''catalog.edit'')) with check (public.has_permission(''catalog.edit''))', t || '_modify', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.has_permission(''catalog.edit''))', t || '_delete', t);
  end loop;
  foreach t in array array['product_presentations', 'product_aliases', 'product_relations', 'product_kits', 'product_kit_items'] loop
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.has_permission(''catalog.edit'') or public.has_permission(''pos.create_product''))', t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_modify', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.has_permission(''catalog.edit'')) with check (public.has_permission(''catalog.edit''))', t || '_modify', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.has_permission(''catalog.edit''))', t || '_delete', t);
  end loop;
end $$;

drop policy if exists suppliers_write on public.suppliers;
create policy suppliers_write on public.suppliers for all to authenticated
  using (public.has_permission('purchases.manage') or public.has_permission('catalog.edit'))
  with check (public.has_permission('purchases.manage') or public.has_permission('catalog.edit'));

drop policy if exists supplier_product_codes_write on public.supplier_product_codes;
create policy supplier_product_codes_write on public.supplier_product_codes for all to authenticated
  using (public.has_permission('purchases.manage') or public.has_permission('catalog.edit'))
  with check (public.has_permission('purchases.manage') or public.has_permission('catalog.edit'));

grant select, insert, update, delete on public.supplier_product_codes to authenticated;

drop policy if exists products_insert on public.products;
create policy products_insert on public.products for insert to authenticated
  with check (branch_id = public.current_branch_id()
              and (public.has_permission('catalog.edit') or public.has_permission('pos.create_product')));
drop policy if exists products_update on public.products;
create policy products_update on public.products for update to authenticated
  using (branch_id = public.current_branch_id() and public.has_permission('catalog.edit'))
  with check (branch_id = public.current_branch_id() and public.has_permission('catalog.edit'));

-- Escritura: clientes, cotizaciones, conteos
drop policy if exists customers_insert on public.customers;
create policy customers_insert on public.customers for insert to authenticated
  with check (branch_id = public.current_branch_id() and public.has_permission('customers.manage'));
drop policy if exists customers_update on public.customers;
create policy customers_update on public.customers for update to authenticated
  using (branch_id = public.current_branch_id() and public.has_permission('customers.manage'))
  with check (branch_id = public.current_branch_id() and public.has_permission('customers.manage'));

drop policy if exists quotes_write on public.quotes;
create policy quotes_write on public.quotes for all to authenticated
  using (branch_id = public.current_branch_id() and public.has_permission('quotes.manage'))
  with check (branch_id = public.current_branch_id() and public.has_permission('quotes.manage'));
drop policy if exists quote_items_write on public.quote_items;
create policy quote_items_write on public.quote_items for all to authenticated
  using (public.has_permission('quotes.manage') and exists (select 1 from public.quotes q where q.id = quote_id and q.branch_id = public.current_branch_id()))
  with check (public.has_permission('quotes.manage') and exists (select 1 from public.quotes q where q.id = quote_id and q.branch_id = public.current_branch_id()));

drop policy if exists inventory_counts_write on public.inventory_counts;
create policy inventory_counts_write on public.inventory_counts for all to authenticated
  using (branch_id = public.current_branch_id() and public.has_permission('inventory.count'))
  with check (branch_id = public.current_branch_id() and public.has_permission('inventory.count') and status <> 'applied');
drop policy if exists inventory_count_items_write on public.inventory_count_items;
create policy inventory_count_items_write on public.inventory_count_items for all to authenticated
  using (public.has_permission('inventory.count') and exists (select 1 from public.inventory_counts c where c.id = count_id and c.status = 'open' and c.branch_id = public.current_branch_id()))
  with check (public.has_permission('inventory.count') and exists (select 1 from public.inventory_counts c where c.id = count_id and c.status = 'open' and c.branch_id = public.current_branch_id()));

drop policy if exists customers_delete on public.customers;
create policy customers_delete on public.customers for delete to authenticated
  using (branch_id = public.current_branch_id() and public.has_permission('customers.manage'));

-- Funciones internas: no invocables directamente desde el cliente.
revoke execute on function public.apply_drawer_breakdown(public.cash_sessions, jsonb, int) from public, anon, authenticated;
revoke execute on function public.move_stock(uuid, numeric, public.kardex_type, text, uuid, text, boolean) from public, anon, authenticated;
revoke execute on function public.move_sold_product(public.products, numeric, public.kardex_type, uuid, boolean) from public, anon, authenticated;
revoke execute on function public.write_audit(text, text, text, jsonb, uuid) from public, anon, authenticated;
revoke execute on function public.build_session_summary(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.rpc_write_begin() from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- =====================================================================
-- Datos base
-- =====================================================================
insert into public.branches (name, legal_name, address, phone, tax_id)
select 'Ferretería El Cabo', 'Ferretería El Cabo', null, null, null
where not exists (select 1 from public.branches);

insert into public.cash_registers (branch_id, name, code, drawer_pin)
select b.id, 'Caja 1', 'CAJA-01', 2 from public.branches b
where not exists (select 1 from public.cash_registers)
order by b.created_at limit 1;

-- Córdoba nicaragüense (NIO). Ajuste low_threshold según la operación real.
insert into public.currency_denominations (value, kind, label, low_threshold, active) values
  (1000, 'bill', 'C$ 1000', 0, true),
  (500,  'bill', 'C$ 500',  0, true),
  (200,  'bill', 'C$ 200',  0, true),
  (100,  'bill', 'C$ 100',  0, true),
  (50,   'bill', 'C$ 50',   0, true),
  (20,   'bill', 'C$ 20',   5, true),
  (10,   'coin', 'C$ 10',   10, true),
  (5,    'coin', 'C$ 5',    10, true),
  (1,    'coin', 'C$ 1',    15, true),
  (0.50, 'coin', 'C$ 0.50', 10, true),
  (0.25, 'coin', 'C$ 0.25', 0, false),
  (0.10, 'coin', 'C$ 0.10', 0, false)
on conflict (value) do nothing;

insert into public.units (name, abbreviation, allows_decimal) values
  ('Unidad', 'und', false), ('Libra', 'lb', true), ('Kilogramo', 'kg', true), ('Metro', 'm', true),
  ('Pie', 'pie', true), ('Galón', 'gal', true), ('Litro', 'L', true), ('Caja', 'caja', false),
  ('Saco', 'saco', false), ('Rollo', 'rollo', false), ('Par', 'par', false), ('Juego', 'jgo', false)
on conflict do nothing;

insert into public.role_permissions (role, permission) values
  ('cashier', 'pos.sell'), ('cashier', 'cash.session'), ('cashier', 'cash.movements'), ('cashier', 'sales.return'),
  ('cashier', 'sales.reprint'), ('cashier', 'customers.manage'), ('cashier', 'quotes.manage'),
  ('warehouse', 'catalog.edit'), ('warehouse', 'inventory.adjust'), ('warehouse', 'inventory.count'),
  ('warehouse', 'purchases.manage'), ('warehouse', 'sales.reprint'),
  ('seller', 'pos.sell'), ('seller', 'quotes.manage'), ('seller', 'customers.manage'), ('seller', 'sales.reprint'),
  -- El administrador tiene todos los permisos; estas filas documentan el catálogo completo.
  ('admin', 'pos.sell'), ('admin', 'pos.edit_price'), ('admin', 'pos.discount_over_cap'), ('admin', 'pos.create_product'),
  ('admin', 'cash.session'), ('admin', 'cash.movements'), ('admin', 'cash.open_drawer_manual'),
  ('admin', 'sales.return'), ('admin', 'sales.void'), ('admin', 'sales.reprint'),
  ('admin', 'catalog.edit'), ('admin', 'catalog.edit_cost'), ('admin', 'inventory.adjust'), ('admin', 'inventory.count'),
  ('admin', 'purchases.manage'), ('admin', 'customers.manage'), ('admin', 'customers.credit'), ('admin', 'quotes.manage'),
  ('admin', 'reports.view'), ('admin', 'audit.view'), ('admin', 'users.manage'), ('admin', 'settings.manage')
on conflict do nothing;

-- Permisos de ejecución de las RPC (Supabase ya los concede a authenticated por defecto;
-- se declaran explícitos para la importación de ventas).
grant execute on function public.import_historical_sales(jsonb, boolean) to authenticated;


-- ===================== MÓDULO DE GASTOS (también en supabase/gastos.sql) =====================
create table if not exists public.expense_categories (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id),
  name text not null,
  color text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists expense_categories_name_uq on public.expense_categories(branch_id, lower(btrim(name)));

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id),
  category_id uuid references public.expense_categories(id),
  expense_date timestamptz not null default now(),
  description text not null,
  amount numeric(14,2) not null check (amount > 0),
  payment_method text not null default 'cash' check (payment_method in ('cash', 'card', 'transfer', 'other')),
  paid_from_register boolean not null default false,
  session_id uuid references public.cash_sessions(id),
  cash_movement_id bigint references public.cash_movements(id),
  supplier_id uuid references public.suppliers(id),
  payee text,
  reference text,
  notes text,
  status text not null default 'active' check (status in ('active', 'voided')),
  void_reason text,
  voided_at timestamptz,
  voided_by uuid references public.profiles(id),
  user_id uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists expenses_branch_date_idx on public.expenses(branch_id, expense_date desc);
create index if not exists expenses_category_idx on public.expenses(category_id);
create index if not exists expenses_session_idx on public.expenses(session_id) where session_id is not null;

-- Seguridad (RLS): lectura por sucursal; escritura solo con expenses.manage (las RPC hacen el resto)
alter table public.expense_categories enable row level security;
alter table public.expenses enable row level security;

drop policy if exists expense_categories_read on public.expense_categories;
create policy expense_categories_read on public.expense_categories for select to authenticated
  using (branch_id = public.current_branch_id());
drop policy if exists expense_categories_write on public.expense_categories;
create policy expense_categories_write on public.expense_categories for all to authenticated
  using (branch_id = public.current_branch_id() and public.has_permission('expenses.manage'))
  with check (branch_id = public.current_branch_id() and public.has_permission('expenses.manage'));

drop policy if exists expenses_read on public.expenses;
create policy expenses_read on public.expenses for select to authenticated
  using (branch_id = public.current_branch_id()
         and (public.has_permission('expenses.manage') or public.has_permission('reports.view')));

-- Permiso (documenta el catálogo; el admin ya lo tiene por rol)
insert into public.role_permissions (role, permission) values ('admin', 'expenses.manage')
on conflict do nothing;

-- Categorías iniciales para cada sucursal
insert into public.expense_categories (branch_id, name, color)
select b.id, c.name, c.color
from public.branches b
cross join (values
  ('Servicios básicos', '#2563eb'), ('Alquiler', '#7c3aed'), ('Salarios', '#059669'),
  ('Transporte y combustible', '#d97706'), ('Mantenimiento', '#0891b2'), ('Papelería y útiles', '#64748b'),
  ('Impuestos', '#dc2626'), ('Otros', '#475569')
) as c(name, color)
where not exists (
  select 1 from public.expense_categories e where e.branch_id = b.id and lower(btrim(e.name)) = lower(c.name)
);

-- ─── Registrar gasto ─────────────────────────────────────────────────────────────────
create or replace function public.register_expense(p_payload jsonb)
returns public.expenses
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('expenses.manage');
  v_id uuid := coalesce(nullif(p_payload->>'id', '')::uuid, gen_random_uuid());
  v_amount numeric := round(coalesce((p_payload->>'amount')::numeric, 0), 2);
  v_method text := coalesce(nullif(p_payload->>'payment_method', ''), 'cash');
  v_from_register boolean := coalesce((p_payload->>'paid_from_register')::boolean, false);
  v_session public.cash_sessions;
  v_mov public.cash_movements;
  v_row public.expenses;
begin
  perform public.rpc_write_begin();

  -- Idempotente: si el mismo gasto ya se registró (reintento sin conexión), se devuelve tal cual
  select * into v_row from public.expenses where id = v_id;
  if v_row.id is not null then return v_row; end if;

  if v_amount <= 0 then raise exception 'El monto del gasto debe ser mayor a cero'; end if;
  if coalesce(btrim(p_payload->>'description'), '') = '' then raise exception 'La descripción del gasto es obligatoria'; end if;
  if v_method not in ('cash', 'card', 'transfer', 'other') then raise exception 'Forma de pago inválida'; end if;
  if v_from_register and v_method <> 'cash' then raise exception 'Solo los gastos en efectivo pueden salir de la caja'; end if;

  if v_from_register then
    select * into v_session from public.cash_sessions
     where id = nullif(p_payload->>'session_id', '')::uuid for update;
    if v_session.id is null or v_session.status <> 'open' then
      raise exception 'La caja no está abierta: registre el gasto como «fuera de caja» o abra la caja';
    end if;
    if v_session.branch_id <> v_profile.branch_id then raise exception 'Caja de otra sucursal'; end if;
  end if;

  insert into public.expenses(id, branch_id, category_id, expense_date, description, amount, payment_method,
                              paid_from_register, session_id, supplier_id, payee, reference, notes, user_id)
  values (v_id, v_profile.branch_id, nullif(p_payload->>'category_id', '')::uuid,
          coalesce(nullif(p_payload->>'expense_date', '')::timestamptz, now()),
          btrim(p_payload->>'description'), v_amount, v_method, v_from_register,
          case when v_from_register then v_session.id end,
          nullif(p_payload->>'supplier_id', '')::uuid, nullif(btrim(p_payload->>'payee'), ''),
          nullif(btrim(p_payload->>'reference'), ''), nullif(btrim(p_payload->>'notes'), ''), v_profile.id)
  returning * into v_row;

  if v_from_register then
    insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
    values (v_session.id, v_session.branch_id, v_session.register_id, 'withdrawal', -v_amount, '[]'::jsonb,
            'Gasto: ' || v_row.description, v_profile.id)
    returning * into v_mov;
    update public.expenses set cash_movement_id = v_mov.id where id = v_row.id returning * into v_row;
  end if;

  perform public.write_audit('expense.create', 'expenses', v_row.id::text,
                             jsonb_build_object('amount', v_amount, 'method', v_method, 'from_register', v_from_register,
                                                'description', v_row.description),
                             case when v_from_register then v_session.register_id end);
  return v_row;
end $$;

-- ─── Anular gasto ───────────────────────────────────────────────────────────────────
create or replace function public.void_expense(p_expense_id uuid, p_reason text)
returns public.expenses
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('expenses.manage');
  v_row public.expenses;
  v_session public.cash_sessions;
begin
  perform public.rpc_write_begin();
  if coalesce(btrim(p_reason), '') = '' then raise exception 'Indique el motivo de la anulación'; end if;

  select * into v_row from public.expenses where id = p_expense_id for update;
  if v_row.id is null or v_row.branch_id <> v_profile.branch_id then raise exception 'Gasto no encontrado'; end if;
  if v_row.status = 'voided' then return v_row; end if;

  -- Si salió de una caja que sigue abierta, el efectivo vuelve a la caja
  if v_row.paid_from_register and v_row.session_id is not null then
    select * into v_session from public.cash_sessions where id = v_row.session_id for update;
    if v_session.status = 'open' then
      insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
      values (v_session.id, v_session.branch_id, v_session.register_id, 'deposit', v_row.amount, '[]'::jsonb,
              'Anulación de gasto: ' || v_row.description, v_profile.id);
    end if;
  end if;

  update public.expenses
     set status = 'voided', void_reason = btrim(p_reason), voided_at = now(), voided_by = v_profile.id
   where id = v_row.id
  returning * into v_row;

  perform public.write_audit('expense.void', 'expenses', v_row.id::text,
                             jsonb_build_object('amount', v_row.amount, 'reason', p_reason,
                                                'cash_returned', coalesce(v_session.status = 'open', false)),
                             v_session.register_id);
  return v_row;
end $$;

grant execute on function public.register_expense(jsonb) to authenticated;
grant execute on function public.void_expense(uuid, text) to authenticated;

-- ===================== EDITAR FECHA DE VENTA (también en supabase/editar_fecha_venta.sql) =====================
create or replace function public.update_sale_date(p_sale_id uuid, p_new_date timestamptz, p_reason text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission(null);
  v_sale public.sales;
begin
  if v_profile.role <> 'admin' then
    raise exception 'Solo el administrador puede cambiar la fecha de una venta' using errcode = '42501';
  end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'El motivo es obligatorio'; end if;
  if p_new_date is null then raise exception 'Fecha inválida'; end if;
  if p_new_date > now() + interval '5 minutes' then raise exception 'La fecha no puede ser futura'; end if;

  select * into v_sale from public.sales where id = p_sale_id and branch_id = v_profile.branch_id for update;
  if v_sale.id is null then raise exception 'Venta no encontrada'; end if;

  perform public.rpc_write_begin();
  update public.sales set created_at = p_new_date where id = v_sale.id;
  update public.sale_payments set created_at = p_new_date where sale_id = v_sale.id;

  perform public.write_audit('sales.date_changed', 'sales', v_sale.id::text,
    jsonb_build_object('folio', v_sale.folio, 'old_date', v_sale.created_at, 'new_date', p_new_date,
                       'reason', btrim(p_reason)),
    v_sale.register_id);

  return public.sale_document(v_sale.id);
end $$;

grant execute on function public.update_sale_date(uuid, timestamptz, text) to authenticated;


-- Para que la API vea las tablas y funciones nuevas de inmediato
notify pgrst, 'reload schema';


-- ===================== EDITAR / ELIMINAR COMPRA (también en supabase/editar_eliminar_compra.sql) =====================
create or replace function public.delete_purchase(p_purchase_id uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission(null);
  v_purchase public.purchases;
  r record;
  v_product public.products;
  v_is_new boolean;
  v_target numeric;
  v_delta numeric;
  v_note text;
  v_items jsonb;
  v_result jsonb := '[]'::jsonb;
  v_session public.cash_sessions;
  v_cash_returned boolean := false;
begin
  if v_profile.role <> 'admin' then
    raise exception 'Solo el administrador puede eliminar compras' using errcode = '42501';
  end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'Indique el motivo de la eliminación'; end if;

  select * into v_purchase from public.purchases
  where id = p_purchase_id and branch_id = v_profile.branch_id for update;
  if v_purchase.id is null then raise exception 'Compra no encontrada'; end if;

  perform public.rpc_write_begin();
  v_note := 'Compra eliminada ' || coalesce(nullif(v_purchase.invoice_number, ''), 's/n') || ': ' || btrim(p_reason);

  select coalesce(jsonb_agg(to_jsonb(pi) order by pi.id), '[]'::jsonb) into v_items
  from public.purchase_items pi where pi.purchase_id = v_purchase.id;

  for r in
    select pi.product_id,
           sum(pi.base_quantity) as qty,
           (array_agg(pi.previous_cost order by pi.id))[1] as previous_cost,
           (array_agg(pi.new_cost order by pi.id desc))[1] as new_cost
    from public.purchase_items pi
    where pi.purchase_id = v_purchase.id
    group by pi.product_id
  loop
    select * into v_product from public.products where id = r.product_id for update;
    continue when v_product.id is null;

    -- Producto nuevo de esta compra: sin movimientos de stock ni compras anteriores.
    v_is_new := not exists (
        select 1 from public.kardex_movements k
        where k.product_id = r.product_id and k.quantity <> 0
          and k.reference_id is distinct from v_purchase.id
          and k.created_at < v_purchase.created_at)
      and not exists (
        select 1 from public.purchase_items pi2 join public.purchases p2 on p2.id = pi2.purchase_id
        where pi2.product_id = r.product_id and p2.id <> v_purchase.id and p2.created_at < v_purchase.created_at);

    if v_is_new then
      v_target := 0;
    else
      v_target := greatest(v_product.stock - r.qty, least(v_product.stock, 0));
    end if;
    v_delta := round(v_target - v_product.stock, 3);
    if v_delta <> 0 then
      perform public.move_stock(r.product_id, v_delta, 'purchase', 'purchase_void', v_purchase.id, v_note, false);
    end if;

    -- Revertir costo si esta compra fue la última en cambiarlo
    if not v_is_new
       and r.previous_cost is distinct from r.new_cost
       and v_product.cost = r.new_cost
       and not exists (
         select 1 from public.purchase_items pi3 join public.purchases p3 on p3.id = pi3.purchase_id
         where pi3.product_id = r.product_id and p3.id <> v_purchase.id and p3.created_at > v_purchase.created_at) then
      update public.products set cost = r.previous_cost where id = r.product_id;
    end if;

    v_result := v_result || jsonb_build_object(
      'product_id', r.product_id, 'name', v_product.name, 'purchased', r.qty,
      'removed', -v_delta, 'stock_after', v_product.stock + v_delta,
      'is_new', v_is_new, 'clamped', (not v_is_new and -v_delta < r.qty));
  end loop;

  -- Compra pagada desde caja: si el turno sigue abierto, el efectivo vuelve a la caja
  if coalesce(v_purchase.paid_from_register, false) and v_purchase.session_id is not null and v_purchase.total > 0 then
    select * into v_session from public.cash_sessions where id = v_purchase.session_id for update;
    if v_session.status = 'open' then
      insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
      values (v_session.id, v_session.branch_id, v_session.register_id, 'deposit', v_purchase.total, '[]'::jsonb,
              'Compra eliminada' || coalesce(' #' || nullif(btrim(v_purchase.invoice_number), ''), ''), v_profile.id);
      v_cash_returned := true;
    end if;
  end if;

  delete from public.purchases where id = v_purchase.id; -- purchase_items en cascada

  perform public.write_audit('purchases.delete', 'purchases', v_purchase.id::text,
    jsonb_build_object('invoice', v_purchase.invoice_number, 'invoice_date', v_purchase.invoice_date,
                       'supplier_id', v_purchase.supplier_id, 'total', v_purchase.total,
                       'paid_from_register', coalesce(v_purchase.paid_from_register, false), 'cash_returned', v_cash_returned,
                       'reason', btrim(p_reason), 'items', v_items, 'stock', v_result),
    case when v_cash_returned then v_session.register_id end);

  return jsonb_build_object('deleted', true, 'products', v_result,
    'paid_from_register', coalesce(v_purchase.paid_from_register, false), 'cash_returned', v_cash_returned);
end $$;

create or replace function public.update_purchase(p_purchase_id uuid, p_payload jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission(null);
  v_purchase public.purchases;
  v_before jsonb;
  v_old_items jsonb;
  v_reason text := btrim(coalesce(p_payload->>'reason', ''));
  v_update_cost boolean := coalesce((p_payload->>'update_cost')::boolean, true);
  v_item jsonb;
  r record;
  v_product public.products;
  v_qty numeric; v_factor numeric; v_base_qty numeric; v_unit_cost numeric; v_base_cost numeric;
  v_line numeric; v_subtotal numeric := 0; v_new_cost numeric; v_prev_cost numeric; v_stock_before numeric;
  v_target numeric; v_delta numeric; v_note text;
  v_result jsonb := '[]'::jsonb;
  v_old_total numeric;
  v_cash_diff numeric := 0;
  v_cash_amount numeric := 0;      -- efecto neto en la caja: + depósito / − salida
  v_cash_skipped boolean := false; -- había que mover caja pero ese turno ya está cerrado
  v_was_reg boolean;
  v_now_reg boolean;
  v_session public.cash_sessions;
  v_mov public.cash_movements;
  v_ref text;
begin
  if v_profile.role <> 'admin' then
    raise exception 'Solo el administrador puede editar compras' using errcode = '42501';
  end if;
  if v_reason = '' then raise exception 'Indique el motivo de la corrección'; end if;
  if jsonb_array_length(coalesce(p_payload->'items', '[]'::jsonb)) = 0 then
    raise exception 'La compra debe tener al menos un artículo (para quitarla completa use Eliminar compra)';
  end if;

  select * into v_purchase from public.purchases
  where id = p_purchase_id and branch_id = v_profile.branch_id for update;
  if v_purchase.id is null then raise exception 'Compra no encontrada'; end if;
  v_before := to_jsonb(v_purchase);
  v_old_total := v_purchase.total;
  v_was_reg := coalesce(v_purchase.paid_from_register, false);
  v_now_reg := coalesce((p_payload->>'paid_from_register')::boolean, v_was_reg);
  if v_now_reg and not v_was_reg then
    select * into v_session from public.cash_sessions where id = nullif(p_payload->>'session_id', '')::uuid for update;
    if v_session.id is null or v_session.status <> 'open' or v_session.branch_id <> v_profile.branch_id then
      raise exception 'La caja no está abierta: deje la compra como «fuera de caja» o abra la caja';
    end if;
  end if;
  select coalesce(jsonb_agg(to_jsonb(pi) order by pi.id), '[]'::jsonb) into v_old_items
  from public.purchase_items pi where pi.purchase_id = v_purchase.id;

  perform public.rpc_write_begin();
  v_note := 'Compra corregida ' || coalesce(nullif(p_payload->>'invoice_number', ''), nullif(v_purchase.invoice_number, ''), 's/n')
            || ': ' || v_reason;

  -- Validar líneas nuevas
  for v_item in select * from jsonb_array_elements(p_payload->'items') loop
    select * into v_product from public.products
    where id = (v_item->>'product_id')::uuid and branch_id = v_profile.branch_id;
    if v_product.id is null then raise exception 'Producto no encontrado'; end if;
    if v_product.is_kit then raise exception 'Los kits no se compran (%)', v_product.name; end if;
    v_qty := (v_item->>'quantity')::numeric;
    v_factor := coalesce((v_item->>'factor')::numeric, 1);
    v_unit_cost := (v_item->>'unit_cost')::numeric;
    if v_qty is null or v_qty <= 0 or v_factor <= 0 or v_unit_cost is null or v_unit_cost < 0 then
      raise exception 'Datos inválidos en la línea de %', v_product.name;
    end if;
  end loop;

  -- Resumen por producto: cantidad anterior vs nueva
  create temp table if not exists _purchase_edit (
    product_id uuid primary key, old_qty numeric, new_qty numeric,
    old_prev_cost numeric, old_new_cost numeric, apply_cost boolean, run_cost numeric, run_stock numeric
  ) on commit drop;
  delete from _purchase_edit where true; -- Supabase exige WHERE en DELETE

  insert into _purchase_edit(product_id, old_qty, new_qty, old_prev_cost, old_new_cost)
  select pi.product_id, sum(pi.base_quantity), 0,
         (array_agg(pi.previous_cost order by pi.id))[1], (array_agg(pi.new_cost order by pi.id desc))[1]
  from public.purchase_items pi where pi.purchase_id = v_purchase.id group by pi.product_id;

  for v_item in select * from jsonb_array_elements(p_payload->'items') loop
    v_base_qty := round((v_item->>'quantity')::numeric * coalesce((v_item->>'factor')::numeric, 1), 3);
    insert into _purchase_edit(product_id, old_qty, new_qty) values ((v_item->>'product_id')::uuid, 0, v_base_qty)
    on conflict (product_id) do update set new_qty = _purchase_edit.new_qty + excluded.new_qty;
  end loop;

  -- Aplicar diferencias de stock y decidir si se recalcula el costo
  for r in select * from _purchase_edit loop
    select * into v_product from public.products where id = r.product_id for update;
    continue when v_product.id is null;
    v_delta := round(r.new_qty - r.old_qty, 3);
    if v_delta < 0 then
      v_target := greatest(v_product.stock + v_delta, least(v_product.stock, 0));
      v_delta := round(v_target - v_product.stock, 3);
    end if;
    if v_delta <> 0 then
      perform public.move_stock(r.product_id, v_delta, 'purchase', 'purchase_edit', v_purchase.id, v_note, false);
    end if;

    update _purchase_edit set
      apply_cost = v_update_cost
        and not exists (
          select 1 from public.purchase_items pi3 join public.purchases p3 on p3.id = pi3.purchase_id
          where pi3.product_id = r.product_id and p3.id <> v_purchase.id and p3.created_at > v_purchase.created_at)
        and (r.old_qty = 0 or v_product.cost = r.old_new_cost),
      run_cost = case when r.old_qty > 0 then r.old_prev_cost else v_product.cost end,
      run_stock = greatest(v_product.stock + v_delta - r.new_qty, 0)
    where product_id = r.product_id;

    if r.old_qty <> r.new_qty then
      v_result := v_result || jsonb_build_object('product_id', r.product_id, 'name', v_product.name,
        'old_qty', r.old_qty, 'new_qty', r.new_qty, 'stock_delta', v_delta,
        'clamped', (r.new_qty - r.old_qty) < 0 and v_delta > (r.new_qty - r.old_qty));
    end if;
  end loop;

  -- Reemplazar renglones
  delete from public.purchase_items where purchase_id = v_purchase.id;

  for v_item in select * from jsonb_array_elements(p_payload->'items') loop
    select * into v_product from public.products where id = (v_item->>'product_id')::uuid;
    select * into r from _purchase_edit where product_id = v_product.id;
    v_qty := (v_item->>'quantity')::numeric;
    v_factor := coalesce((v_item->>'factor')::numeric, 1);
    v_unit_cost := (v_item->>'unit_cost')::numeric;
    v_base_qty := round(v_qty * v_factor, 3);
    v_base_cost := round(v_unit_cost / v_factor, 4);
    v_line := round(v_qty * v_unit_cost, 2);
    v_prev_cost := r.run_cost;
    v_stock_before := r.run_stock;

    if not r.apply_cost then
      v_new_cost := v_product.cost;
    elsif v_purchase.cost_method = 'last' or v_stock_before + v_base_qty = 0 then
      v_new_cost := v_base_cost;
    else
      v_new_cost := round((v_stock_before * v_prev_cost + v_base_qty * v_base_cost) / (v_stock_before + v_base_qty), 4);
    end if;

    insert into public.purchase_items(purchase_id, product_id, unit_name, quantity, factor, base_quantity, unit_cost,
                                      base_unit_cost, total, previous_cost, new_cost)
    values (v_purchase.id, v_product.id, coalesce(nullif(v_item->>'unit_name', ''), 'Unidad'), v_qty, v_factor, v_base_qty,
            v_unit_cost, v_base_cost, v_line, v_prev_cost, v_new_cost);

    if r.apply_cost then
      update public.products set cost = v_new_cost where id = v_product.id;
    end if;
    update _purchase_edit set run_cost = v_new_cost, run_stock = v_stock_before + v_base_qty where product_id = v_product.id;
    v_subtotal := v_subtotal + v_line;
  end loop;

  -- Productos que se quitaron de la compra: revertir su costo si esta compra fue la última en cambiarlo
  for r in select * from _purchase_edit where new_qty = 0 and apply_cost and old_prev_cost is distinct from old_new_cost loop
    update public.products set cost = r.old_prev_cost where id = r.product_id;
  end loop;

  update public.purchases set
    supplier_id = nullif(p_payload->>'supplier_id', '')::uuid,
    invoice_number = nullif(btrim(coalesce(p_payload->>'invoice_number', '')), ''),
    invoice_date = coalesce(nullif(p_payload->>'invoice_date', '')::date, invoice_date),
    tax_total = round(coalesce((p_payload->>'tax_total')::numeric, tax_total), 2),
    notes = nullif(btrim(coalesce(p_payload->>'notes', '')), ''),
    subtotal = round(v_subtotal, 2),
    total = round(v_subtotal + coalesce((p_payload->>'tax_total')::numeric, tax_total), 2)
  where id = v_purchase.id
  returning * into v_purchase;

  -- Caja: diferencia del total y/o cambio del origen del pago
  v_cash_diff := round(v_purchase.total - v_old_total, 2);
  v_ref := coalesce(' #' || nullif(btrim(v_purchase.invoice_number), ''), '');
  if v_was_reg and v_now_reg then
    if v_cash_diff <> 0 then
      select * into v_session from public.cash_sessions where id = v_purchase.session_id for update;
      if v_session.id is not null and v_session.status = 'open' then
        insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
        values (v_session.id, v_session.branch_id, v_session.register_id,
                case when v_cash_diff > 0 then 'withdrawal' else 'deposit' end::public.cash_movement_type,
                -v_cash_diff, '[]'::jsonb, 'Corrección de compra' || v_ref, v_profile.id);
        v_cash_amount := -v_cash_diff;
      else
        v_cash_skipped := true;
      end if;
    end if;
  elsif v_now_reg and not v_was_reg then
    -- Fuera de caja → caja: sale el total del turno abierto (v_session validado arriba)
    if v_purchase.total > 0 then
      insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
      values (v_session.id, v_session.branch_id, v_session.register_id, 'withdrawal', -v_purchase.total, '[]'::jsonb,
              'Compra' || v_ref || ' (pagada desde caja)', v_profile.id)
      returning * into v_mov;
      v_cash_amount := -v_purchase.total;
    end if;
    update public.purchases set paid_from_register = true, session_id = v_session.id, cash_movement_id = v_mov.id
    where id = v_purchase.id returning * into v_purchase;
  elsif v_was_reg and not v_now_reg then
    -- Caja → fuera de caja: vuelve a la caja lo que salió, si ese turno sigue abierto
    if v_old_total > 0 then
      select * into v_session from public.cash_sessions where id = v_purchase.session_id for update;
      if v_session.id is not null and v_session.status = 'open' then
        insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
        values (v_session.id, v_session.branch_id, v_session.register_id, 'deposit', v_old_total, '[]'::jsonb,
                'Compra' || v_ref || ' pasada a fuera de caja', v_profile.id);
        v_cash_amount := v_old_total;
      else
        v_cash_skipped := true;
      end if;
    end if;
    update public.purchases set paid_from_register = false, session_id = null, cash_movement_id = null
    where id = v_purchase.id returning * into v_purchase;
  end if;

  perform public.write_audit('purchases.update', 'purchases', v_purchase.id::text,
    jsonb_build_object('invoice', v_purchase.invoice_number, 'reason', v_reason,
                       'before', v_before, 'old_items', v_old_items,
                       'after', to_jsonb(v_purchase), 'stock', v_result,
                       'paid_from_register_before', v_was_reg, 'paid_from_register_after', v_now_reg,
                       'cash_amount', v_cash_amount, 'cash_skipped', v_cash_skipped),
    case when v_cash_amount <> 0 then v_session.register_id end);

  return jsonb_build_object(
    'cash_amount', v_cash_amount,
    'cash_skipped', v_cash_skipped,
    'paid_from_register', v_now_reg,
    'purchase', to_jsonb(v_purchase),
    'items', (select coalesce(jsonb_agg(to_jsonb(pi) order by pi.id), '[]'::jsonb)
              from public.purchase_items pi where pi.purchase_id = v_purchase.id),
    'products', v_result);
end $$;

grant execute on function public.delete_purchase(uuid, text) to authenticated;
grant execute on function public.update_purchase(uuid, jsonb) to authenticated;

-- #####################################################################
-- Incluido desde supabase/20261220_pedidos_proveedor.sql
-- #####################################################################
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

-- #####################################################################
-- Incluido desde supabase/pedidos_sin_cantidad.sql
-- #####################################################################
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

-- #####################################################################
-- Incluido desde supabase/presentaciones_unidad.sql
-- #####################################################################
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

-- #####################################################################
-- Incluido desde supabase/correcciones_auditoria_1.sql
-- #####################################################################
-- =====================================================================
-- Ferretería El Cabo · CORRECCIONES DE LA AUDITORÍA · PASO 1
--
-- Correr COMPLETO en Supabase → SQL Editor, con la caja cerrada y ANTES de publicar la versión nueva
-- de la app. La versión actual de la app sigue funcionando después de correrlo.
--   * Es una sola transacción: si algo falla, no se aplica nada.
--   * No borra ventas, compras, productos ni clientes.
--   * Se puede repetir sin problema.
-- Al final muestra una tabla con lo aplicado y lo que quedó pendiente de revisar.
-- =====================================================================
begin;


-- =====================================================================
-- 0. Columnas de módulos ya existentes (por si faltaba correr presentaciones_unidad.sql)
-- =====================================================================
alter table public.product_presentations
  add column if not exists unit_id uuid references public.units(id) on delete set null,
  add column if not exists unit_qty numeric(14,4) check (unit_qty is null or unit_qty > 0);


-- =====================================================================
-- 1. Operaciones repetidas (C1): cada envío lleva un identificador único
-- =====================================================================
create table if not exists public.client_operations (
  client_uuid uuid primary key,
  kind text not null,
  result jsonb not null,
  user_id uuid,
  created_at timestamptz not null default now()
);
alter table public.client_operations enable row level security;
revoke all on public.client_operations from anon, authenticated;

-- Bloquea el identificador y devuelve el resultado anterior si la operación ya se guardó.
create or replace function public.op_begin(p_uuid uuid, p_kind text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_result jsonb;
begin
  if p_uuid is null then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_uuid::text, 0));
  select result || jsonb_build_object('duplicate', true) into v_result
  from public.client_operations where client_uuid = p_uuid and kind = p_kind;
  return v_result;
end $$;

create or replace function public.op_end(p_uuid uuid, p_kind text, p_result jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if p_uuid is not null then
    insert into public.client_operations(client_uuid, kind, result, user_id) values (p_uuid, p_kind, p_result, auth.uid());
  end if;
  return p_result;
end $$;
revoke execute on function public.op_begin(uuid, text) from public, anon, authenticated;
revoke execute on function public.op_end(uuid, text, jsonb) from public, anon, authenticated;


-- =====================================================================
-- 2. Caja: no puede salir más efectivo del que hay (M8)
-- =====================================================================
create or replace function public.session_cash(p_session_id uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(amount), 0) from public.cash_movements where session_id = p_session_id
$$;

create or replace function public.assert_session_cash(p_session_id uuid, p_amount numeric) returns void
language plpgsql security definer set search_path = public as $$
declare v_cash numeric := public.session_cash(p_session_id);
begin
  if p_amount > v_cash + 0.004 then
    raise exception 'No hay suficiente efectivo en la caja: disponible C$ %, solicitado C$ %', v_cash, p_amount using errcode = 'P0001';
  end if;
end $$;
revoke execute on function public.session_cash(uuid) from public, anon, authenticated;
revoke execute on function public.assert_session_cash(uuid, numeric) from public, anon, authenticated;

-- Los centavos que no existen como moneda se suman al monto, sin contarlos como piezas (A3).

create or replace function public.apply_drawer_breakdown(p_session public.cash_sessions, p_breakdown jsonb, p_sign int)
returns void
language plpgsql security definer set search_path = public as $$
declare
  e jsonb;
  v_value numeric;
  v_qty int;
  v_current int;
begin
  for e in select * from jsonb_array_elements(coalesce(p_breakdown, '[]'::jsonb)) loop
    v_value := (e->>'value')::numeric;
    v_qty := (e->>'qty')::int;
    if v_qty is null or v_qty < 0 then
      raise exception 'Cantidad inválida para la denominación C$ %', v_value;
    end if;
    continue when v_qty = 0;
    if not exists (select 1 from public.currency_denominations where value = v_value) then
      continue when v_value > 0 and v_value < 1;
      raise exception 'Denominación no registrada: C$ %', v_value;
    end if;
    insert into public.cash_drawer_denominations(session_id, branch_id, register_id, denomination, quantity)
    values (p_session.id, p_session.branch_id, p_session.register_id, v_value, 0)
    on conflict (session_id, denomination) do nothing;

    select quantity into v_current from public.cash_drawer_denominations
    where session_id = p_session.id and denomination = v_value for update;

    if v_current + p_sign * v_qty < 0 then
      raise exception 'No hay suficientes piezas de C$ % en gaveta (disponibles: %, requeridas: %)',
        v_value, v_current, v_qty using errcode = 'P0001';
    end if;

    update public.cash_drawer_denominations
    set quantity = quantity + p_sign * v_qty, updated_at = now()
    where session_id = p_session.id and denomination = v_value;
  end loop;
end $$;

drop function if exists public.register_cash_movement(uuid, text, jsonb, text);
drop function if exists public.register_cash_movement(uuid, text, jsonb, text, numeric);

create or replace function public.register_cash_movement(
  p_session_id uuid, p_type text, p_breakdown jsonb, p_reason text, p_amount numeric default null,
  p_client_uuid uuid default null
) returns public.cash_movements
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('cash.movements');
  v_session public.cash_sessions;
  v_pieces numeric := coalesce(public.breakdown_total(coalesce(p_breakdown, '[]'::jsonb)), 0);
  v_amount numeric;
  v_breakdown jsonb := coalesce(p_breakdown, '[]'::jsonb);
  v_row public.cash_movements;
  v_prev jsonb := public.op_begin(p_client_uuid, 'cash_movement');
begin
  if v_prev is not null then
    return jsonb_populate_record(null::public.cash_movements, v_prev);
  end if;
  if p_type not in ('deposit', 'withdrawal') then raise exception 'Tipo de movimiento inválido'; end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'El motivo es obligatorio'; end if;

  if v_pieces > 0 then
    v_amount := v_pieces;
  else
    v_amount := round(coalesce(p_amount, 0), 2);
    v_breakdown := '[]'::jsonb;
  end if;
  if v_amount <= 0 then raise exception 'Indique el monto del movimiento'; end if;

  select * into v_session from public.cash_sessions where id = p_session_id for update;
  if v_session.id is null or v_session.status <> 'open' then raise exception 'La sesión de caja no está abierta'; end if;
  if v_session.branch_id <> v_profile.branch_id then raise exception 'Sesión de otra sucursal'; end if;

  if p_type = 'withdrawal' then perform public.assert_session_cash(v_session.id, v_amount); end if;

  -- Solo se mueven piezas de la gaveta cuando el movimiento trae desglose
  if v_pieces > 0 then
    perform public.apply_drawer_breakdown(v_session, v_breakdown, case when p_type = 'deposit' then 1 else -1 end);
  end if;

  insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
  values (v_session.id, v_session.branch_id, v_session.register_id, p_type::public.cash_movement_type,
          case when p_type = 'deposit' then v_amount else -v_amount end, v_breakdown, p_reason, v_profile.id)
  returning * into v_row;

  perform public.write_audit('cash.' || p_type, 'cash_movements', v_row.id::text,
                             jsonb_build_object('amount', v_amount, 'reason', p_reason, 'breakdown', v_breakdown),
                             v_session.register_id);
  perform public.op_end(p_client_uuid, 'cash_movement', to_jsonb(v_row));
  return v_row;
end $$;

revoke execute on function public.register_cash_movement(uuid, text, jsonb, text, numeric, uuid) from public, anon;
grant execute on function public.register_cash_movement(uuid, text, jsonb, text, numeric, uuid) to authenticated;

create or replace function public.register_expense(p_payload jsonb)
returns public.expenses
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('expenses.manage');
  v_id uuid := coalesce(nullif(p_payload->>'id', '')::uuid, gen_random_uuid());
  v_amount numeric := round(coalesce((p_payload->>'amount')::numeric, 0), 2);
  v_method text := coalesce(nullif(p_payload->>'payment_method', ''), 'cash');
  v_from_register boolean := coalesce((p_payload->>'paid_from_register')::boolean, false);
  v_session public.cash_sessions;
  v_mov public.cash_movements;
  v_row public.expenses;
begin
  perform pg_advisory_xact_lock(hashtextextended(v_id::text, 0));
  perform public.rpc_write_begin();

  -- Idempotente: si el mismo gasto ya se registró (reintento sin conexión), se devuelve tal cual
  select * into v_row from public.expenses where id = v_id;
  if v_row.id is not null then return v_row; end if;

  if v_amount <= 0 then raise exception 'El monto del gasto debe ser mayor a cero'; end if;
  if coalesce(btrim(p_payload->>'description'), '') = '' then raise exception 'La descripción del gasto es obligatoria'; end if;
  if v_method not in ('cash', 'card', 'transfer', 'other') then raise exception 'Forma de pago inválida'; end if;
  if v_from_register and v_method <> 'cash' then raise exception 'Solo los gastos en efectivo pueden salir de la caja'; end if;

  if v_from_register then
    select * into v_session from public.cash_sessions
     where id = nullif(p_payload->>'session_id', '')::uuid for update;
    if v_session.id is null or v_session.status <> 'open' then
      raise exception 'La caja no está abierta: registre el gasto como «fuera de caja» o abra la caja';
    end if;
    if v_session.branch_id <> v_profile.branch_id then raise exception 'Caja de otra sucursal'; end if;
    perform public.assert_session_cash(v_session.id, v_amount);
  end if;

  insert into public.expenses(id, branch_id, category_id, expense_date, description, amount, payment_method,
                              paid_from_register, session_id, supplier_id, payee, reference, notes, user_id)
  values (v_id, v_profile.branch_id, nullif(p_payload->>'category_id', '')::uuid,
          coalesce(nullif(p_payload->>'expense_date', '')::timestamptz, now()),
          btrim(p_payload->>'description'), v_amount, v_method, v_from_register,
          case when v_from_register then v_session.id end,
          nullif(p_payload->>'supplier_id', '')::uuid, nullif(btrim(p_payload->>'payee'), ''),
          nullif(btrim(p_payload->>'reference'), ''), nullif(btrim(p_payload->>'notes'), ''), v_profile.id)
  returning * into v_row;

  if v_from_register then
    insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
    values (v_session.id, v_session.branch_id, v_session.register_id, 'withdrawal', -v_amount, '[]'::jsonb,
            'Gasto: ' || v_row.description, v_profile.id)
    returning * into v_mov;
    update public.expenses set cash_movement_id = v_mov.id where id = v_row.id returning * into v_row;
  end if;

  perform public.write_audit('expense.create', 'expenses', v_row.id::text,
                             jsonb_build_object('amount', v_amount, 'method', v_method, 'from_register', v_from_register,
                                                'description', v_row.description),
                             case when v_from_register then v_session.register_id end);
  return v_row;
end $$;

-- Anuladas fuera de los totales por método y devoluciones por medio de pago (M9).

create or replace function public.build_session_summary(p_session_id uuid, p_include_expected boolean)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_session public.cash_sessions;
  v_result jsonb;
begin
  select * into v_session from public.cash_sessions where id = p_session_id;
  if v_session.id is null then raise exception 'Sesión no encontrada'; end if;

  v_result := jsonb_build_object(
    'session', to_jsonb(v_session) - 'expected_cash' - 'difference' - 'summary',
    'register', (select to_jsonb(r) from public.cash_registers r where r.id = v_session.register_id),
    'opened_by_name', (select full_name from public.profiles where id = v_session.opened_by),
    'sales_count', (select count(*) from public.sales s where s.session_id = p_session_id and s.status <> 'voided'),
    'sales_total', (select coalesce(sum(s.total), 0) from public.sales s where s.session_id = p_session_id and s.status <> 'voided'),
    'tax_total', (select coalesce(sum(s.tax_total), 0) from public.sales s where s.session_id = p_session_id and s.status <> 'voided'),
    'discount_total', (select coalesce(sum(s.discount_total), 0) from public.sales s where s.session_id = p_session_id and s.status <> 'voided'),
    'by_method', (select coalesce(jsonb_object_agg(method, total), '{}'::jsonb) from (
                    select sp.method, sum(sp.amount) total from public.sale_payments sp
                    join public.sales s on s.id = sp.sale_id
                    where s.session_id = p_session_id and s.status <> 'voided' group by sp.method) m),
    'returns_total', (select coalesce(sum(r.amount), 0) from public.sale_returns r join public.sales s on s.id = r.sale_id
                      where r.session_id = p_session_id and not (r.is_void and s.session_id = p_session_id)),
    'returns_by_method', (select coalesce(jsonb_object_agg(refund_method, total), '{}'::jsonb) from (
                    select r.refund_method, sum(r.amount - r.applied_to_balance) total from public.sale_returns r
                    join public.sales s on s.id = r.sale_id
                    where r.session_id = p_session_id and not (r.is_void and s.session_id = p_session_id)
                    group by r.refund_method) rm),
    'credit_payments_total', (select coalesce(sum(c.amount), 0) from public.customer_credit_payments c where c.session_id = p_session_id),
    'movements', (select coalesce(jsonb_agg(jsonb_build_object('type', movement_type, 'amount', amount, 'reason', reason,
                    'created_at', created_at) order by created_at), '[]'::jsonb)
                  from public.cash_movements where session_id = p_session_id and movement_type in ('deposit', 'withdrawal')),
    'cash_by_type', (select coalesce(jsonb_object_agg(movement_type, total), '{}'::jsonb) from (
                    select movement_type, sum(amount) total from public.cash_movements
                    where session_id = p_session_id group by movement_type) t)
  );

  if p_include_expected then
    v_result := v_result || jsonb_build_object(
      'expected_cash', (select coalesce(sum(amount), 0) from public.cash_movements where session_id = p_session_id),
      'expected_drawer', (select coalesce(jsonb_agg(jsonb_build_object('value', denomination, 'qty', quantity)
                            order by denomination desc), '[]'::jsonb)
                          from public.cash_drawer_denominations where session_id = p_session_id)
    );
  end if;
  return v_result;
end $$;


-- =====================================================================
-- 3. Inventario: fracciones exactas (M10)
-- =====================================================================
drop view if exists public.v_reorder_list;
do $$
begin
  if (select numeric_scale from information_schema.columns
      where table_schema = 'public' and table_name = 'products' and column_name = 'stock') < 6 then
    alter table public.products alter column stock type numeric(16,6);
    alter table public.kardex_movements alter column quantity type numeric(16,6),
      alter column balance_before type numeric(16,6), alter column balance_after type numeric(16,6);
    alter table public.sale_items alter column base_quantity type numeric(16,6);
    alter table public.inventory_count_items alter column expected type numeric(16,6);
  end if;
end $$;

-- 0.1667 se interpreta como 1/6 exacto: seis metros de un tubo de 6 m descuentan 1 tubo completo.
create or replace function public.base_quantity(p_qty numeric, p_factor numeric) returns numeric
language sql immutable as $$
  select case
    when p_factor > 0 and p_factor < 1 and round(1 / round(1 / p_factor), 4) = p_factor
      then round(p_qty / round(1 / p_factor), 6)
    else round(p_qty * p_factor, 6) end
$$;

create or replace function public.move_stock(
  p_product_id uuid, p_delta numeric, p_type public.kardex_type,
  p_reference_type text, p_reference_id uuid, p_notes text, p_check_stock boolean default true
) returns public.kardex_movements
language plpgsql security definer set search_path = public as $$
declare
  v_product public.products;
  v_allow_negative boolean;
  v_row public.kardex_movements;
  v_delta numeric := p_delta;
begin
  perform public.rpc_write_begin();
  select * into v_product from public.products where id = p_product_id for update;
  if v_product.id is null then raise exception 'Producto no encontrado: %', p_product_id; end if;

  select allow_negative_stock into v_allow_negative from public.branches where id = v_product.branch_id;
  -- Residuo de redondeo de presentaciones fraccionadas: se vende lo que queda sin dejar negativo.
  if v_delta < 0 and v_product.stock > 0 and v_product.stock + v_delta >= -0.005 and v_product.stock + v_delta < 0.00005 then
    v_delta := -v_product.stock;
  end if;
  if p_check_stock and v_delta < 0 and not v_allow_negative and v_product.stock + v_delta < 0 then
    raise exception 'Stock insuficiente para "%": disponible %, requerido %',
      v_product.name, v_product.stock, -v_delta using errcode = 'P0001';
  end if;

  update public.products set stock = stock + v_delta where id = p_product_id;

  insert into public.kardex_movements(branch_id, product_id, movement_type, quantity, balance_before, balance_after,
                                      unit_cost, reference_type, reference_id, user_id, notes)
  values (v_product.branch_id, p_product_id, p_type, v_delta, v_product.stock, v_product.stock + v_delta,
          v_product.cost, p_reference_type, p_reference_id, auth.uid(), p_notes)
  returning * into v_row;
  return v_row;
end $$;


-- =====================================================================
-- 4. Costos y ganancias solo para quien tiene permiso (M2)
-- =====================================================================
create or replace function public.can_view_cost() returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_permission('reports.view') or public.has_permission('catalog.edit_cost')
      or public.has_permission('catalog.edit') or public.has_permission('purchases.manage')
$$;

create or replace function public.products_visible() returns setof public.products
language sql stable security definer set search_path = public as $$
  select (jsonb_populate_record(p, m.mask)).*
  from (select case when public.can_view_cost() then '{}'::jsonb else '{"cost":0}'::jsonb end as mask,
               public.current_branch_id() as branch_id offset 0) m
  join public.products p on p.branch_id = m.branch_id
$$;
create or replace function public.sales_visible() returns setof public.sales
language sql stable security definer set search_path = public as $$
  select (jsonb_populate_record(s, m.mask)).*
  from (select case when public.can_view_cost() then '{}'::jsonb else '{"cost_total":0,"profit_total":0}'::jsonb end as mask,
               public.current_branch_id() as branch_id offset 0) m
  join public.sales s on s.branch_id = m.branch_id
$$;
create or replace function public.sale_items_visible() returns setof public.sale_items
language sql stable security definer set search_path = public as $$
  select (jsonb_populate_record(i, m.mask)).*
  from (select case when public.can_view_cost() then '{}'::jsonb else '{"unit_cost":0,"cost_total":0}'::jsonb end as mask,
               public.current_branch_id() as branch_id offset 0) m
  join public.sales s on s.branch_id = m.branch_id
  join public.sale_items i on i.sale_id = s.id
$$;
create or replace function public.kardex_movements_visible() returns setof public.kardex_movements
language sql stable security definer set search_path = public as $$
  select (jsonb_populate_record(k, m.mask)).*
  from (select case when public.can_view_cost() then '{}'::jsonb else '{"unit_cost":0}'::jsonb end as mask,
               public.current_branch_id() as branch_id offset 0) m
  join public.kardex_movements k on k.branch_id = m.branch_id
$$;
revoke execute on function public.products_visible(), public.sales_visible(), public.sale_items_visible(),
  public.kardex_movements_visible() from public, anon;
grant execute on function public.products_visible(), public.sales_visible(), public.sale_items_visible(),
  public.kardex_movements_visible(), public.can_view_cost() to authenticated;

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

create or replace function public.sale_document(p_sale_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'sale', to_jsonb(s) || case when public.can_view_cost() then '{}'::jsonb else '{"cost_total":0,"profit_total":0}'::jsonb end,
    'items', (select coalesce(jsonb_agg(to_jsonb(i) || case when public.can_view_cost() then '{}'::jsonb else '{"unit_cost":0,"cost_total":0}'::jsonb end order by i.id), '[]'::jsonb) from public.sale_items i where i.sale_id = s.id),
    'payments', (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]'::jsonb) from public.sale_payments p where p.sale_id = s.id),
    'customer', (select to_jsonb(c) from public.customers c where c.id = s.customer_id),
    'cashier_name', (select full_name from public.profiles where id = s.user_id),
    'register', (select to_jsonb(r) from public.cash_registers r where r.id = s.register_id),
    'branch', (select to_jsonb(b) from public.branches b where b.id = s.branch_id)
  )
  from public.sales s
  where s.id = p_sale_id and s.branch_id = public.current_branch_id()
$$;


-- =====================================================================
-- 5. Ventas (C1, C2, M3, M6, M7, M10)
-- =====================================================================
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
  v_offline boolean := coalesce((p_payload->>'offline')::boolean, false);
  v_late boolean := false;
  v_when timestamptz := now();
  v_seller uuid := v_profile.id;
  v_quote_id uuid := nullif(p_payload->>'quote_id', '')::uuid;
  v_quote public.quotes;
  v_negative jsonb;
begin
  -- Idempotencia: una venta reenviada desde la cola offline no se duplica.
  if nullif(p_payload->>'client_uuid', '') is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_payload->>'client_uuid', 0));
    select id into v_existing from public.sales where client_uuid = (p_payload->>'client_uuid')::uuid;
    if v_existing is not null then
      return public.sale_document(v_existing) || jsonb_build_object('duplicate', true);
    end if;
  end if;

  select * into v_session from public.cash_sessions where id = (p_payload->>'session_id')::uuid for update;
  -- Venta hecha sin conexión cuyo turno ya se cerró: solo un administrador la registra, y el cierre se recalcula.
  if v_offline and v_session.status = 'closed' and v_session.closing_notes is distinct from 'IMPORTACION_VENTAS' then
    if v_profile.role <> 'admin' then
      raise exception 'El turno de esta venta ya está cerrado. Un administrador debe iniciar sesión en este equipo y pulsar Reintentar para registrarla.'
        using errcode = 'P0001';
    end if;
    v_late := true;
  end if;
  if v_session.id is null or (v_session.status <> 'open' and not v_late) then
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

  if v_offline then
    -- Fecha real de la venta (hasta 7 días atrás) y vendedor que la hizo.
    if nullif(p_payload->>'occurred_at', '') is not null
       and (p_payload->>'occurred_at')::timestamptz between now() - interval '7 days' and now() then
      v_when := (p_payload->>'occurred_at')::timestamptz;
    end if;
    if v_profile.role = 'admin' then
      select id into v_seller from public.profiles
      where id = nullif(p_payload->>'sold_by', '')::uuid and branch_id = v_session.branch_id;
      v_seller := coalesce(v_seller, v_profile.id);
    end if;
  end if;

  if v_quote_id is not null then
    select * into v_quote from public.quotes where id = v_quote_id and branch_id = v_session.branch_id for update;
    if v_quote.id is null or v_quote.status in ('converted', 'cancelled') then
      if not v_offline then
        raise exception 'La cotización % ya fue facturada o cancelada', coalesce('#' || v_quote.folio, '') using errcode = 'P0001';
      end if;
      v_quote_id := null; -- la mercadería ya se entregó: la venta entra sin enlazarse a la cotización
    end if;
  end if;

  perform public.rpc_write_begin();

  insert into public.sales(client_uuid, branch_id, register_id, session_id, customer_id, user_id, quote_id, notes, offline, created_at)
  values (nullif(p_payload->>'client_uuid', '')::uuid, v_session.branch_id, v_session.register_id, v_session.id,
          v_customer.id, v_seller, v_quote_id, p_payload->>'notes', v_offline, v_when)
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
    v_base_qty := public.base_quantity(v_qty, v_factor);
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

  if v_offline then
    select jsonb_agg(distinct jsonb_build_object('product', p.name, 'stock', p.stock)) into v_negative
    from public.kardex_movements k join public.products p on p.id = k.product_id
    where k.reference_type = 'sale' and k.reference_id = v_sale.id and p.stock < 0;
    perform public.write_audit(case when v_negative is null then 'pos.offline_sale' else 'pos.offline_oversell' end,
      'sales', v_sale.id::text,
      jsonb_build_object('folio', v_sale.folio, 'sold_at', v_when, 'uploaded_at', now(), 'late', v_late,
                         'negative_stock', coalesce(v_negative, '[]'::jsonb)), v_session.register_id);
  end if;

  -- Pagos
  for v_pay in select * from jsonb_array_elements(coalesce(p_payload->'payments', '[]'::jsonb)) loop
    if (v_pay->>'amount')::numeric <= 0 then continue; end if;
    insert into public.sale_payments(sale_id, method, amount, reference, created_at)
    values (v_sale.id, (v_pay->>'method')::public.payment_method, round((v_pay->>'amount')::numeric, 2), v_pay->>'reference', v_when);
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
    if not v_late then
      perform public.apply_drawer_breakdown(v_session, p_payload->'received_breakdown', 1);
      perform public.apply_drawer_breakdown(v_session, p_payload->'change_breakdown', -1);
    end if;
    insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, sale_id, user_id)
    values (v_session.id, v_session.branch_id, v_session.register_id, 'sale', v_received,
            coalesce(p_payload->'received_breakdown', '[]'::jsonb), 'Venta #' || v_sale.folio, v_sale.id, v_seller);
    if v_change > 0 then
      insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, sale_id, user_id)
      values (v_session.id, v_session.branch_id, v_session.register_id, 'change', -v_change,
              coalesce(p_payload->'change_breakdown', '[]'::jsonb), 'Vuelto venta #' || v_sale.folio, v_sale.id, v_seller);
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

  if v_late then
    update public.cash_sessions cs set
      expected_cash = x.expected, difference = cs.counted_cash - x.expected,
      summary = public.build_session_summary(cs.id, true) || jsonb_build_object(
        'counted_cash', cs.counted_cash, 'difference', cs.counted_cash - x.expected,
        'counted_drawer', coalesce(cs.closing_breakdown, '[]'::jsonb), 'closed_at', cs.closed_at)
    from (select public.session_cash(v_session.id) as expected) x
    where cs.id = v_session.id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('value', d.value, 'qty', cdd.quantity, 'threshold', d.low_threshold)
                  order by d.value), '[]'::jsonb)
  into v_low
  from public.cash_drawer_denominations cdd
  join public.currency_denominations d on d.value = cdd.denomination
  where cdd.session_id = v_session.id and d.active and d.low_threshold > 0 and cdd.quantity < d.low_threshold;

  return public.sale_document(v_sale.id) || jsonb_build_object('low_coins', v_low, 'duplicate', false);
end $$;

alter table public.branches add column if not exists return_max_days integer not null default 15 check (return_max_days >= 0);
alter table public.branches add column if not exists return_max_amount numeric(14,2) not null default 1000 check (return_max_amount >= 0);


-- =====================================================================
-- 6. Devoluciones (A4, B4, C1, M9)
-- =====================================================================
-- Límites para quien no puede anular ventas: plazo, monto y mismo medio de pago. El administrador no tiene límite.

create or replace function public.process_sale_return(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_is_void boolean := coalesce((p_payload->>'void')::boolean, false);
  v_profile public.profiles := public.require_permission(case when v_is_void then 'sales.void' else 'sales.return' end);
  v_sale public.sales;
  v_session public.cash_sessions;
  v_return public.sale_returns;
  v_item public.sale_items;
  v_product public.products;
  v_req jsonb;
  v_qty numeric;
  v_amount numeric;
  v_total numeric := 0;
  v_to_balance numeric := 0;
  v_refund numeric;
  v_method text := coalesce(p_payload->>'refund_method', 'store_credit');
  v_remaining numeric;
  v_op uuid := nullif(p_payload->>'client_uuid', '')::uuid;
  v_prev jsonb := public.op_begin(v_op, 'sale_return');
  v_lines int := 0;
  v_free boolean := public.has_permission('sales.void');
  v_branch public.branches;
  v_available numeric;
begin
  if v_prev is not null then return v_prev; end if;
  if coalesce(btrim(p_payload->>'reason'), '') = '' then raise exception 'El motivo es obligatorio'; end if;
  select * into v_sale from public.sales where id = (p_payload->>'sale_id')::uuid for update;
  if v_sale.id is null or v_sale.branch_id <> v_profile.branch_id then raise exception 'Venta no encontrada'; end if;
  if v_sale.status in ('returned', 'voided') then raise exception 'La venta ya fue devuelta o anulada'; end if;

  select * into v_branch from public.branches where id = v_sale.branch_id;
  if not v_free and v_sale.created_at < now() - make_interval(days => v_branch.return_max_days) then
    raise exception 'La venta tiene más de % días: pida a un administrador que registre la devolución', v_branch.return_max_days using errcode = '42501';
  end if;

  perform public.rpc_write_begin();

  insert into public.sale_returns(sale_id, branch_id, user_id, reason, is_void, refund_method)
  values (v_sale.id, v_sale.branch_id, v_profile.id, p_payload->>'reason', v_is_void, v_method)
  returning * into v_return;

  for v_item in
    select * from public.sale_items where sale_id = v_sale.id and quantity > returned_quantity order by id for update
  loop
    if v_is_void then
      v_qty := v_item.quantity - v_item.returned_quantity;
    else
      v_req := null;
      select e into v_req from jsonb_array_elements(coalesce(p_payload->'items', '[]'::jsonb)) e
      where (e->>'sale_item_id')::bigint = v_item.id;
      continue when v_req is null;
      v_qty := (v_req->>'quantity')::numeric;
      continue when v_qty is null or v_qty <= 0;
      if v_qty > v_item.quantity - v_item.returned_quantity then
        raise exception 'Cantidad a devolver de "%" supera lo vendido pendiente (%)', v_item.description,
          v_item.quantity - v_item.returned_quantity;
      end if;
    end if;

    v_amount := round(v_item.total * v_qty / v_item.quantity, 2);
    select * into v_product from public.products where id = v_item.product_id;
    perform public.move_sold_product(v_product, case when v_qty = v_item.quantity then v_item.base_quantity else public.base_quantity(v_qty, v_item.factor) end, 'return', v_sale.id, false);
    update public.sale_items set returned_quantity = returned_quantity + v_qty where id = v_item.id;
    insert into public.sale_return_items(return_id, sale_item_id, quantity, amount) values (v_return.id, v_item.id, v_qty, v_amount);
    v_total := v_total + v_amount;
    v_lines := v_lines + 1;
  end loop;

  if v_lines = 0 then raise exception 'No se indicaron artículos a devolver'; end if;

  -- Si la venta fue a crédito, la devolución primero reduce la deuda pendiente.
  if v_sale.balance_due > 0 then
    v_to_balance := least(v_total, v_sale.balance_due);
    update public.sales set balance_due = balance_due - v_to_balance where id = v_sale.id;
    update public.customers set balance = balance - v_to_balance where id = v_sale.customer_id;
  end if;
  v_refund := v_total - v_to_balance;

  if not v_free and v_refund > 0 then
    if v_refund > v_branch.return_max_amount then
      raise exception 'Las devoluciones de más de C$ % las debe registrar un administrador', v_branch.return_max_amount using errcode = '42501';
    end if;
    if v_method in ('cash', 'card', 'transfer') then
      select coalesce((select sum(amount) from public.sale_payments where sale_id = v_sale.id and method::text = v_method), 0)
           - coalesce((select sum(amount - applied_to_balance) from public.sale_returns
                       where sale_id = v_sale.id and refund_method = v_method and id <> v_return.id), 0)
      into v_available;
      if v_refund > greatest(v_available, 0) + (case when v_available > 0 then 1 else 0 end) then -- 1: redondeo del vuelto
        raise exception 'Esta venta no se pagó con ese medio (disponible para devolver: C$ %). Use el mismo medio de pago, una nota de crédito o pida autorización a un administrador',
          greatest(v_available, 0) using errcode = '42501';
      end if;
    end if;
  end if;

  if v_refund > 0 then
    if v_method = 'cash' then
      select * into v_session from public.cash_sessions where id = (p_payload->>'session_id')::uuid for update;
      if v_session.id is null or v_session.status <> 'open' then raise exception 'Se requiere un turno de caja abierto para reembolsar efectivo'; end if;
      if abs(public.breakdown_total(p_payload->'refund_breakdown') - v_refund) > 0.004 then
        raise exception 'El desglose de reembolso no suma C$ %', v_refund;
      end if;
      if v_session.branch_id <> v_sale.branch_id then raise exception 'Caja de otra sucursal'; end if;
      perform public.assert_session_cash(v_session.id, v_refund);
      perform public.apply_drawer_breakdown(v_session, p_payload->'refund_breakdown', -1);
      insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, sale_id, user_id)
      values (v_session.id, v_session.branch_id, v_session.register_id, 'refund', -v_refund, p_payload->'refund_breakdown',
              'Devolución venta #' || v_sale.folio, v_sale.id, v_profile.id);
    elsif v_method = 'store_credit' then
      if v_sale.customer_id is null then raise exception 'Asigne un cliente para emitir la nota de crédito'; end if;
      update public.customers set store_credit = store_credit + v_refund where id = v_sale.customer_id;
    elsif v_method not in ('transfer', 'card') then
      raise exception 'Método de reembolso inválido';
    end if;
  end if;

  -- Toda devolución queda ligada al turno abierto, aunque no salga efectivo.
  if v_session.id is null then
    select * into v_session from public.cash_sessions
    where status = 'open' and branch_id = v_sale.branch_id
    order by (id::text = coalesce(p_payload->>'session_id', '')) desc, (register_id = v_sale.register_id) desc limit 1;
  end if;

  select coalesce(sum(quantity - returned_quantity), 0) into v_remaining from public.sale_items where sale_id = v_sale.id;
  update public.sales set status = case
      when v_remaining = 0 and v_is_void then 'voided'::public.sale_status
      when v_remaining = 0 then 'returned'::public.sale_status
      else 'partially_returned'::public.sale_status end
  where id = v_sale.id;

  if v_is_void and v_remaining = 0 and v_sale.quote_id is not null then
    update public.quotes set status = 'open', converted_sale_id = null where id = v_sale.quote_id and converted_sale_id = v_sale.id;
  end if;

  update public.sale_returns set amount = v_total, applied_to_balance = v_to_balance,
    refund_breakdown = coalesce(p_payload->'refund_breakdown', '[]'::jsonb), session_id = v_session.id
  where id = v_return.id returning * into v_return;

  perform public.write_audit(case when v_is_void then 'sales.void' else 'sales.return' end, 'sales', v_sale.id::text,
    jsonb_build_object('folio', v_sale.folio, 'amount', v_total, 'refund_method', v_method, 'reason', p_payload->>'reason'),
    v_sale.register_id);

  return public.op_end(v_op, 'sale_return',
    jsonb_build_object('return', to_jsonb(v_return), 'refund', v_refund, 'applied_to_balance', v_to_balance));
end $$;


-- =====================================================================
-- 7. Compras (C1, M8, factura repetida)
-- =====================================================================
create or replace function public.invoice_key(p text) returns text
language sql immutable as $$
  select case when lower(btrim(coalesce(p, ''))) ~ '^(s/?n|n/?a|sin.*|[-0. ]*)$' then null else lower(btrim(p)) end
$$;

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
  v_op uuid := nullif(p_payload->>'client_uuid', '')::uuid;
  v_prev jsonb := public.op_begin(v_op, 'purchase');
begin
  if v_prev is not null then return v_prev; end if;
  if public.invoice_key(p_payload->>'invoice_number') is not null and exists (
    select 1 from public.purchases
    where branch_id = v_profile.branch_id and supplier_id = nullif(p_payload->>'supplier_id', '')::uuid
      and public.invoice_key(invoice_number) = public.invoice_key(p_payload->>'invoice_number')) then
    raise exception 'La factura % de este proveedor ya está registrada', btrim(p_payload->>'invoice_number') using errcode = 'P0001';
  end if;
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
    perform public.assert_session_cash(v_session.id, v_purchase.total);
    insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
    values (v_session.id, v_session.branch_id, v_session.register_id, 'withdrawal', -v_purchase.total, '[]'::jsonb,
            'Compra' || coalesce(' #' || nullif(btrim(v_purchase.invoice_number), ''), ''), v_profile.id)
    returning * into v_mov;
    update public.purchases set cash_movement_id = v_mov.id where id = v_purchase.id returning * into v_purchase;
  end if;

  perform public.write_audit('purchases.create', 'purchases', v_purchase.id::text,
    jsonb_build_object('invoice', v_purchase.invoice_number, 'total', v_purchase.total, 'from_register', v_from_register),
    case when v_from_register then v_session.register_id end);
  return public.op_end(v_op, 'purchase', jsonb_build_object('purchase', to_jsonb(v_purchase), 'margin_warnings', v_warnings));
end $$;

create or replace function public.update_purchase(p_purchase_id uuid, p_payload jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission(null);
  v_purchase public.purchases;
  v_before jsonb;
  v_old_items jsonb;
  v_reason text := btrim(coalesce(p_payload->>'reason', ''));
  v_update_cost boolean := coalesce((p_payload->>'update_cost')::boolean, true);
  v_item jsonb;
  r record;
  v_product public.products;
  v_qty numeric; v_factor numeric; v_base_qty numeric; v_unit_cost numeric; v_base_cost numeric;
  v_line numeric; v_subtotal numeric := 0; v_new_cost numeric; v_prev_cost numeric; v_stock_before numeric;
  v_target numeric; v_delta numeric; v_note text;
  v_result jsonb := '[]'::jsonb;
  v_old_total numeric;
  v_cash_diff numeric := 0;
  v_cash_amount numeric := 0;      -- efecto neto en la caja: + depósito / − salida
  v_cash_skipped boolean := false; -- había que mover caja pero ese turno ya está cerrado
  v_was_reg boolean;
  v_now_reg boolean;
  v_session public.cash_sessions;
  v_mov public.cash_movements;
  v_ref text;
begin
  if v_profile.role <> 'admin' then
    raise exception 'Solo el administrador puede editar compras' using errcode = '42501';
  end if;
  if v_reason = '' then raise exception 'Indique el motivo de la corrección'; end if;
  if jsonb_array_length(coalesce(p_payload->'items', '[]'::jsonb)) = 0 then
    raise exception 'La compra debe tener al menos un artículo (para quitarla completa use Eliminar compra)';
  end if;

  select * into v_purchase from public.purchases
  where id = p_purchase_id and branch_id = v_profile.branch_id for update;
  if v_purchase.id is null then raise exception 'Compra no encontrada'; end if;
  v_before := to_jsonb(v_purchase);
  v_old_total := v_purchase.total;
  v_was_reg := coalesce(v_purchase.paid_from_register, false);
  v_now_reg := coalesce((p_payload->>'paid_from_register')::boolean, v_was_reg);
  if v_now_reg and not v_was_reg then
    select * into v_session from public.cash_sessions where id = nullif(p_payload->>'session_id', '')::uuid for update;
    if v_session.id is null or v_session.status <> 'open' or v_session.branch_id <> v_profile.branch_id then
      raise exception 'La caja no está abierta: deje la compra como «fuera de caja» o abra la caja';
    end if;
  end if;
  select coalesce(jsonb_agg(to_jsonb(pi) order by pi.id), '[]'::jsonb) into v_old_items
  from public.purchase_items pi where pi.purchase_id = v_purchase.id;

  perform public.rpc_write_begin();
  v_note := 'Compra corregida ' || coalesce(nullif(p_payload->>'invoice_number', ''), nullif(v_purchase.invoice_number, ''), 's/n')
            || ': ' || v_reason;

  -- Validar líneas nuevas
  for v_item in select * from jsonb_array_elements(p_payload->'items') loop
    select * into v_product from public.products
    where id = (v_item->>'product_id')::uuid and branch_id = v_profile.branch_id;
    if v_product.id is null then raise exception 'Producto no encontrado'; end if;
    if v_product.is_kit then raise exception 'Los kits no se compran (%)', v_product.name; end if;
    v_qty := (v_item->>'quantity')::numeric;
    v_factor := coalesce((v_item->>'factor')::numeric, 1);
    v_unit_cost := (v_item->>'unit_cost')::numeric;
    if v_qty is null or v_qty <= 0 or v_factor <= 0 or v_unit_cost is null or v_unit_cost < 0 then
      raise exception 'Datos inválidos en la línea de %', v_product.name;
    end if;
  end loop;

  -- Resumen por producto: cantidad anterior vs nueva
  create temp table if not exists _purchase_edit (
    product_id uuid primary key, old_qty numeric, new_qty numeric,
    old_prev_cost numeric, old_new_cost numeric, apply_cost boolean, run_cost numeric, run_stock numeric
  ) on commit drop;
  delete from _purchase_edit where true; -- Supabase exige WHERE en DELETE

  insert into _purchase_edit(product_id, old_qty, new_qty, old_prev_cost, old_new_cost)
  select pi.product_id, sum(pi.base_quantity), 0,
         (array_agg(pi.previous_cost order by pi.id))[1], (array_agg(pi.new_cost order by pi.id desc))[1]
  from public.purchase_items pi where pi.purchase_id = v_purchase.id group by pi.product_id;

  for v_item in select * from jsonb_array_elements(p_payload->'items') loop
    v_base_qty := round((v_item->>'quantity')::numeric * coalesce((v_item->>'factor')::numeric, 1), 3);
    insert into _purchase_edit(product_id, old_qty, new_qty) values ((v_item->>'product_id')::uuid, 0, v_base_qty)
    on conflict (product_id) do update set new_qty = _purchase_edit.new_qty + excluded.new_qty;
  end loop;

  -- Aplicar diferencias de stock y decidir si se recalcula el costo
  for r in select * from _purchase_edit loop
    select * into v_product from public.products where id = r.product_id for update;
    continue when v_product.id is null;
    v_delta := round(r.new_qty - r.old_qty, 3);
    if v_delta < 0 then
      v_target := greatest(v_product.stock + v_delta, least(v_product.stock, 0));
      v_delta := round(v_target - v_product.stock, 3);
    end if;
    if v_delta <> 0 then
      perform public.move_stock(r.product_id, v_delta, 'purchase', 'purchase_edit', v_purchase.id, v_note, false);
    end if;

    update _purchase_edit set
      apply_cost = v_update_cost
        and not exists (
          select 1 from public.purchase_items pi3 join public.purchases p3 on p3.id = pi3.purchase_id
          where pi3.product_id = r.product_id and p3.id <> v_purchase.id and p3.created_at > v_purchase.created_at)
        and (r.old_qty = 0 or v_product.cost = r.old_new_cost),
      run_cost = case when r.old_qty > 0 then r.old_prev_cost else v_product.cost end,
      run_stock = greatest(v_product.stock + v_delta - r.new_qty, 0)
    where product_id = r.product_id;

    if r.old_qty <> r.new_qty then
      v_result := v_result || jsonb_build_object('product_id', r.product_id, 'name', v_product.name,
        'old_qty', r.old_qty, 'new_qty', r.new_qty, 'stock_delta', v_delta,
        'clamped', (r.new_qty - r.old_qty) < 0 and v_delta > (r.new_qty - r.old_qty));
    end if;
  end loop;

  -- Reemplazar renglones
  delete from public.purchase_items where purchase_id = v_purchase.id;

  for v_item in select * from jsonb_array_elements(p_payload->'items') loop
    select * into v_product from public.products where id = (v_item->>'product_id')::uuid;
    select * into r from _purchase_edit where product_id = v_product.id;
    v_qty := (v_item->>'quantity')::numeric;
    v_factor := coalesce((v_item->>'factor')::numeric, 1);
    v_unit_cost := (v_item->>'unit_cost')::numeric;
    v_base_qty := round(v_qty * v_factor, 3);
    v_base_cost := round(v_unit_cost / v_factor, 4);
    v_line := round(v_qty * v_unit_cost, 2);
    v_prev_cost := r.run_cost;
    v_stock_before := r.run_stock;

    if not r.apply_cost then
      v_new_cost := v_product.cost;
    elsif v_purchase.cost_method = 'last' or v_stock_before + v_base_qty = 0 then
      v_new_cost := v_base_cost;
    else
      v_new_cost := round((v_stock_before * v_prev_cost + v_base_qty * v_base_cost) / (v_stock_before + v_base_qty), 4);
    end if;

    insert into public.purchase_items(purchase_id, product_id, unit_name, quantity, factor, base_quantity, unit_cost,
                                      base_unit_cost, total, previous_cost, new_cost)
    values (v_purchase.id, v_product.id, coalesce(nullif(v_item->>'unit_name', ''), 'Unidad'), v_qty, v_factor, v_base_qty,
            v_unit_cost, v_base_cost, v_line, v_prev_cost, v_new_cost);

    if r.apply_cost then
      update public.products set cost = v_new_cost where id = v_product.id;
    end if;
    update _purchase_edit set run_cost = v_new_cost, run_stock = v_stock_before + v_base_qty where product_id = v_product.id;
    v_subtotal := v_subtotal + v_line;
  end loop;

  -- Productos que se quitaron de la compra: revertir su costo si esta compra fue la última en cambiarlo
  for r in select * from _purchase_edit where new_qty = 0 and apply_cost and old_prev_cost is distinct from old_new_cost loop
    update public.products set cost = r.old_prev_cost where id = r.product_id;
  end loop;

  update public.purchases set
    supplier_id = nullif(p_payload->>'supplier_id', '')::uuid,
    invoice_number = nullif(btrim(coalesce(p_payload->>'invoice_number', '')), ''),
    invoice_date = coalesce(nullif(p_payload->>'invoice_date', '')::date, invoice_date),
    tax_total = round(coalesce((p_payload->>'tax_total')::numeric, tax_total), 2),
    notes = nullif(btrim(coalesce(p_payload->>'notes', '')), ''),
    subtotal = round(v_subtotal, 2),
    total = round(v_subtotal + coalesce((p_payload->>'tax_total')::numeric, tax_total), 2)
  where id = v_purchase.id
  returning * into v_purchase;

  -- Caja: diferencia del total y/o cambio del origen del pago
  v_cash_diff := round(v_purchase.total - v_old_total, 2);
  v_ref := coalesce(' #' || nullif(btrim(v_purchase.invoice_number), ''), '');
  if v_was_reg and v_now_reg then
    if v_cash_diff <> 0 then
      select * into v_session from public.cash_sessions where id = v_purchase.session_id for update;
      if v_session.id is not null and v_session.status = 'open' then
        perform public.assert_session_cash(v_session.id, v_cash_diff);
        insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
        values (v_session.id, v_session.branch_id, v_session.register_id,
                case when v_cash_diff > 0 then 'withdrawal' else 'deposit' end::public.cash_movement_type,
                -v_cash_diff, '[]'::jsonb, 'Corrección de compra' || v_ref, v_profile.id);
        v_cash_amount := -v_cash_diff;
      else
        v_cash_skipped := true;
      end if;
    end if;
  elsif v_now_reg and not v_was_reg then
    -- Fuera de caja → caja: sale el total del turno abierto (v_session validado arriba)
    if v_purchase.total > 0 then
      perform public.assert_session_cash(v_session.id, v_purchase.total);
      insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
      values (v_session.id, v_session.branch_id, v_session.register_id, 'withdrawal', -v_purchase.total, '[]'::jsonb,
              'Compra' || v_ref || ' (pagada desde caja)', v_profile.id)
      returning * into v_mov;
      v_cash_amount := -v_purchase.total;
    end if;
    update public.purchases set paid_from_register = true, session_id = v_session.id, cash_movement_id = v_mov.id
    where id = v_purchase.id returning * into v_purchase;
  elsif v_was_reg and not v_now_reg then
    -- Caja → fuera de caja: vuelve a la caja lo que salió, si ese turno sigue abierto
    if v_old_total > 0 then
      select * into v_session from public.cash_sessions where id = v_purchase.session_id for update;
      if v_session.id is not null and v_session.status = 'open' then
        insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
        values (v_session.id, v_session.branch_id, v_session.register_id, 'deposit', v_old_total, '[]'::jsonb,
                'Compra' || v_ref || ' pasada a fuera de caja', v_profile.id);
        v_cash_amount := v_old_total;
      else
        v_cash_skipped := true;
      end if;
    end if;
    update public.purchases set paid_from_register = false, session_id = null, cash_movement_id = null
    where id = v_purchase.id returning * into v_purchase;
  end if;

  perform public.write_audit('purchases.update', 'purchases', v_purchase.id::text,
    jsonb_build_object('invoice', v_purchase.invoice_number, 'reason', v_reason,
                       'before', v_before, 'old_items', v_old_items,
                       'after', to_jsonb(v_purchase), 'stock', v_result,
                       'paid_from_register_before', v_was_reg, 'paid_from_register_after', v_now_reg,
                       'cash_amount', v_cash_amount, 'cash_skipped', v_cash_skipped),
    case when v_cash_amount <> 0 then v_session.register_id end);

  return jsonb_build_object(
    'cash_amount', v_cash_amount,
    'cash_skipped', v_cash_skipped,
    'paid_from_register', v_now_reg,
    'purchase', to_jsonb(v_purchase),
    'items', (select coalesce(jsonb_agg(to_jsonb(pi) order by pi.id), '[]'::jsonb)
              from public.purchase_items pi where pi.purchase_id = v_purchase.id),
    'products', v_result);
end $$;


-- =====================================================================
-- 8. Conteo físico: ajusta contra el stock del momento en que se contó (A5)
-- =====================================================================
alter table public.inventory_count_items add column if not exists counted_at timestamptz;

create or replace function public.tg_count_snapshot() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.counted is distinct from old.counted then
    if new.counted is null then
      new.counted_at := null;
    else
      select stock into new.expected from public.products where id = new.product_id;
      new.counted_at := now();
    end if;
  end if;
  return new;
end $$;
drop trigger if exists count_snapshot on public.inventory_count_items;
create trigger count_snapshot before update on public.inventory_count_items
for each row execute function public.tg_count_snapshot();

create or replace function public.apply_inventory_count(p_count_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('inventory.adjust');
  v_count public.inventory_counts;
  r record;
  v_adjusted int := 0;
  v_diff numeric;
begin
  select * into v_count from public.inventory_counts where id = p_count_id for update;
  if v_count.id is null or v_count.branch_id <> v_profile.branch_id then raise exception 'Conteo no encontrado'; end if;
  if v_count.status <> 'open' then raise exception 'El conteo ya fue aplicado o cancelado'; end if;

  for r in
    select ci.*, p.stock, p.name from public.inventory_count_items ci
    join public.products p on p.id = ci.product_id
    where ci.count_id = p_count_id and ci.counted is not null
    for update of p
  loop
    v_diff := r.counted - case when r.counted_at is null then r.stock else r.expected end;
    continue when abs(v_diff) < 0.001;
    if coalesce(btrim(r.reason), '') = '' and coalesce(btrim(v_count.notes), '') = '' then
      raise exception 'Falta el motivo del ajuste para "%"', r.name;
    end if;
    perform public.move_stock(r.product_id, v_diff, 'count', 'inventory_count', p_count_id,
                              coalesce(nullif(btrim(r.reason), ''), v_count.notes), false);
    v_adjusted := v_adjusted + 1;
  end loop;

  update public.inventory_counts set status = 'applied', applied_by = v_profile.id, applied_at = now() where id = p_count_id;
  perform public.write_audit('inventory.count_applied', 'inventory_counts', p_count_id::text,
    jsonb_build_object('name', v_count.name, 'adjusted_products', v_adjusted), null);
  return jsonb_build_object('adjusted', v_adjusted);
end $$;


-- =====================================================================
-- 9. Abonos: detalle por factura en su propia tabla
-- =====================================================================
create table if not exists public.credit_payment_allocations (
  payment_id uuid not null references public.customer_credit_payments(id) on delete cascade,
  sale_id uuid not null references public.sales(id),
  amount numeric(14,2) not null check (amount > 0),
  primary key (payment_id, sale_id)
);
create index if not exists credit_payment_allocations_sale_idx on public.credit_payment_allocations(sale_id);
alter table public.credit_payment_allocations enable row level security;
revoke insert, update, delete on public.credit_payment_allocations from anon, authenticated;
drop policy if exists credit_payment_allocations_read on public.credit_payment_allocations;
create policy credit_payment_allocations_read on public.credit_payment_allocations for select to authenticated
  using (exists (select 1 from public.customer_credit_payments c where c.id = payment_id and c.branch_id = public.current_branch_id()));
insert into public.credit_payment_allocations(payment_id, sale_id, amount)
select c.id, (a->>'sale_id')::uuid, (a->>'amount')::numeric
from public.customer_credit_payments c cross join lateral jsonb_array_elements(c.allocations) a
where (a->>'amount')::numeric > 0 and exists (select 1 from public.sales s where s.id = (a->>'sale_id')::uuid)
on conflict do nothing;

create or replace function public.register_credit_payment(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission('customers.manage');
  v_customer public.customers;
  v_session public.cash_sessions;
  v_amount numeric := round((p_payload->>'amount')::numeric, 2);
  v_method text := coalesce(p_payload->>'method', 'cash');
  v_left numeric;
  v_apply numeric;
  v_alloc jsonb := '[]'::jsonb;
  v_payment public.customer_credit_payments;
  s record;
  v_op uuid := nullif(p_payload->>'client_uuid', '')::uuid;
  v_prev jsonb := public.op_begin(v_op, 'credit_payment');
begin
  if v_prev is not null then return v_prev; end if;
  select * into v_customer from public.customers where id = (p_payload->>'customer_id')::uuid for update;
  if v_customer.id is null or v_customer.branch_id <> v_profile.branch_id then raise exception 'Cliente no encontrado'; end if;
  if v_amount is null or v_amount <= 0 then raise exception 'Monto inválido'; end if;
  if v_amount > v_customer.balance then raise exception 'El abono supera el saldo pendiente (C$ %)', v_customer.balance; end if;

  perform public.rpc_write_begin();
  v_left := v_amount;
  for s in
    select id, folio, balance_due from public.sales
    where customer_id = v_customer.id and balance_due > 0 and status <> 'voided'
      and (nullif(p_payload->>'sale_id', '') is null or id = (p_payload->>'sale_id')::uuid)
    order by created_at
    for update
  loop
    exit when v_left <= 0;
    v_apply := least(v_left, s.balance_due);
    update public.sales set balance_due = balance_due - v_apply where id = s.id;
    v_alloc := v_alloc || jsonb_build_object('sale_id', s.id, 'folio', s.folio, 'amount', v_apply);
    v_left := v_left - v_apply;
  end loop;
  if v_left > 0.004 then raise exception 'El abono supera el saldo de las facturas seleccionadas'; end if;

  update public.customers set balance = balance - v_amount where id = v_customer.id returning * into v_customer;

  if v_method = 'cash' then
    select * into v_session from public.cash_sessions where id = (p_payload->>'session_id')::uuid for update;
    if v_session.id is null or v_session.status <> 'open' then raise exception 'Se requiere un turno de caja abierto para abonos en efectivo'; end if;
    if abs(public.breakdown_total(p_payload->'received_breakdown') - public.breakdown_total(p_payload->'change_breakdown') - v_amount) > 0.004 then
      raise exception 'El efectivo recibido menos el vuelto no coincide con el abono';
    end if;
    perform public.apply_drawer_breakdown(v_session, p_payload->'received_breakdown', 1);
    perform public.apply_drawer_breakdown(v_session, p_payload->'change_breakdown', -1);
    insert into public.cash_movements(session_id, branch_id, register_id, movement_type, amount, breakdown, reason, user_id)
    values (v_session.id, v_session.branch_id, v_session.register_id, 'credit_payment', v_amount,
            coalesce(p_payload->'received_breakdown', '[]'::jsonb), 'Abono de ' || v_customer.name, v_profile.id);
  end if;

  insert into public.customer_credit_payments(customer_id, branch_id, session_id, user_id, amount, method, reference,
                                              received_breakdown, change_breakdown, allocations, balance_after)
  values (v_customer.id, v_customer.branch_id, v_session.id, v_profile.id, v_amount, v_method::public.payment_method,
          p_payload->>'reference', coalesce(p_payload->'received_breakdown', '[]'::jsonb),
          coalesce(p_payload->'change_breakdown', '[]'::jsonb), v_alloc, v_customer.balance)
  returning * into v_payment;

  insert into public.credit_payment_allocations(payment_id, sale_id, amount)
  select v_payment.id, (a->>'sale_id')::uuid, (a->>'amount')::numeric from jsonb_array_elements(v_alloc) a;

  return public.op_end(v_op, 'credit_payment', jsonb_build_object('payment', to_jsonb(v_payment), 'customer', to_jsonb(v_customer)));
end $$;


-- =====================================================================
-- 10. Producto: guardar todo o nada (M11) y auditar todos los precios (M4)
-- =====================================================================
create or replace function public.tg_products_before() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_extra text;
begin
  if tg_op = 'UPDATE' then
    if new.stock is distinct from old.stock and not public.is_rpc_write() then
      raise exception 'El stock solo se modifica mediante ventas, compras, ajustes o conteos (kardex)' using errcode = '42501';
    end if;
    if new.cost is distinct from old.cost and not public.is_rpc_write() and not public.has_permission('catalog.edit_cost') then
      raise exception 'Permiso requerido: catalog.edit_cost' using errcode = '42501';
    end if;
    if new.price2 is distinct from old.price2 or new.price3 is distinct from old.price3 then
      insert into public.audit_logs(branch_id, user_id, action, entity, entity_id, details)
      values (new.branch_id, auth.uid(), 'product.price_change', 'products', new.id::text,
              jsonb_build_object('name', new.name, 'old_price2', old.price2, 'new_price2', new.price2,
                                 'old_price3', old.price3, 'new_price3', new.price3));
    end if;
    if new.price is distinct from old.price then
      insert into public.audit_logs(branch_id, user_id, action, entity, entity_id, details)
      values (new.branch_id, auth.uid(), 'product.price_change', 'products', new.id::text,
              jsonb_build_object('name', new.name, 'old_price', old.price, 'new_price', new.price));
    end if;
    new.updated_at := now();
  else
    if new.cost > 0 and not public.has_permission('catalog.edit_cost') and not public.has_permission('catalog.edit') then
      new.cost := 0;
    end if;
    new.created_by := coalesce(new.created_by, auth.uid());
  end if;

  select concat_ws(' ', b.name, c.name, sc.name) into v_extra
  from (select 1) x
  left join public.brands b on b.id = new.brand_id
  left join public.categories c on c.id = new.category_id
  left join public.subcategories sc on sc.id = new.subcategory_id;

  new.search_text := public.normalize_search(concat_ws(' ', new.name, new.sku, new.barcode, new.specs, v_extra,
    (select string_agg(a.alias, ' ') from public.product_aliases a where a.product_id = new.id),
    (select string_agg(concat_ws(' ', pp.name, pp.barcode), ' ') from public.product_presentations pp where pp.product_id = new.id)));
  return new;
end $$;

create or replace function public.tg_presentation_price_audit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.price is distinct from old.price or new.factor is distinct from old.factor then
    insert into public.audit_logs(branch_id, user_id, action, entity, entity_id, details)
    select p.branch_id, auth.uid(), 'product.price_change', 'products', p.id::text,
           jsonb_build_object('name', p.name, 'presentation', new.name, 'old_price', old.price, 'new_price', new.price,
                              'old_factor', old.factor, 'new_factor', new.factor)
    from public.products p where p.id = new.product_id;
  end if;
  return new;
end $$;
drop trigger if exists presentation_price_audit on public.product_presentations;
create trigger presentation_price_audit after update on public.product_presentations
for each row execute function public.tg_presentation_price_audit();

create or replace function public.save_product(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles := public.require_permission(null);
  v_id uuid := nullif(p_payload->>'id', '')::uuid;
  v_new boolean := nullif(p_payload->>'id', '') is null;
  v_in public.products := jsonb_populate_record(null::public.products, p_payload->'product');
  v_row public.products;
  v_kit uuid;
  v_kept uuid[] := '{}';
  v_pid uuid;
  e jsonb;
  r record;
  i int := 0;
begin
  if not (public.has_permission('catalog.edit') or (v_new and public.has_permission('pos.create_product'))) then
    raise exception 'Permiso requerido: catalog.edit' using errcode = '42501';
  end if;
  if coalesce(btrim(v_in.name), '') = '' then raise exception 'El nombre del producto es obligatorio'; end if;

  if v_new then
    insert into public.products(branch_id, sku, barcode, name, specs, description, brand_id, category_id, subcategory_id,
      base_unit_id, cost, price, price2, price3, is_taxable, tax_rate, min_margin_pct, stock, min_stock, reorder_qty,
      allow_fraction, price_locked, is_kit, aisle, shelf, bin, preferred_supplier_id, active)
    values (v_profile.branch_id, v_in.sku, v_in.barcode, btrim(v_in.name), v_in.specs, v_in.description, v_in.brand_id,
      v_in.category_id, v_in.subcategory_id, v_in.base_unit_id, coalesce(v_in.cost, 0), coalesce(v_in.price, 0),
      coalesce(v_in.price2, 0), coalesce(v_in.price3, 0), coalesce(v_in.is_taxable, true), coalesce(v_in.tax_rate, 15),
      coalesce(v_in.min_margin_pct, 20), case when v_in.is_kit then 0 else coalesce(v_in.stock, 0) end,
      coalesce(v_in.min_stock, 0), coalesce(v_in.reorder_qty, 0), coalesce(v_in.allow_fraction, false),
      coalesce(v_in.price_locked, true), coalesce(v_in.is_kit, false), v_in.aisle, v_in.shelf, v_in.bin,
      v_in.preferred_supplier_id, coalesce(v_in.active, true))
    returning * into v_row;
  else
    select * into v_row from public.products where id = v_id and branch_id = v_profile.branch_id for update;
    if v_row.id is null then raise exception 'Producto no encontrado'; end if;
    update public.products set
      sku = v_in.sku, barcode = v_in.barcode, name = btrim(v_in.name), specs = v_in.specs, description = v_in.description,
      brand_id = v_in.brand_id, category_id = v_in.category_id, subcategory_id = v_in.subcategory_id,
      base_unit_id = v_in.base_unit_id,
      -- Solo cambia el costo si el usuario lo editó: no pisa el que dejó una compra mientras el formulario estaba abierto.
      cost = case when v_in.cost is null or v_in.cost = nullif(p_payload->>'original_cost', '')::numeric then cost else v_in.cost end,
      price = coalesce(v_in.price, 0), price2 = coalesce(v_in.price2, 0), price3 = coalesce(v_in.price3, 0),
      is_taxable = coalesce(v_in.is_taxable, is_taxable), tax_rate = coalesce(v_in.tax_rate, tax_rate),
      min_margin_pct = coalesce(v_in.min_margin_pct, min_margin_pct), min_stock = coalesce(v_in.min_stock, 0),
      reorder_qty = coalesce(v_in.reorder_qty, 0), allow_fraction = coalesce(v_in.allow_fraction, false),
      price_locked = coalesce(v_in.price_locked, true), is_kit = coalesce(v_in.is_kit, false),
      aisle = v_in.aisle, shelf = v_in.shelf, bin = v_in.bin, preferred_supplier_id = v_in.preferred_supplier_id,
      active = coalesce(v_in.active, true)
    where id = v_id returning * into v_row;
  end if;
  v_id := v_row.id;

  -- Presentaciones: quitar las eliminadas (si ya se vendieron, se desactivan) y guardar las demás.
  select coalesce(array_agg((x->>'id')::uuid), '{}') into v_kept
  from jsonb_array_elements(coalesce(p_payload->'presentations', '[]'::jsonb)) x
  where nullif(x->>'id', '') is not null
    and exists (select 1 from public.product_presentations pp where pp.id = (x->>'id')::uuid and pp.product_id = v_id and pp.active);
  for r in select id from public.product_presentations where product_id = v_id and active and not (id = any(v_kept)) loop
    begin
      delete from public.product_presentations where id = r.id;
    exception when foreign_key_violation then
      update public.product_presentations set active = false, barcode = null where id = r.id;
    end;
  end loop;
  for e in select * from jsonb_array_elements(coalesce(p_payload->'presentations', '[]'::jsonb)) loop
    i := i + 1;
    v_pid := nullif(e->>'id', '')::uuid;
    if v_pid is not null and v_pid = any(v_kept) then
      update public.product_presentations set name = btrim(e->>'name'), barcode = nullif(btrim(e->>'barcode'), ''),
        factor = (e->>'factor')::numeric, price = (e->>'price')::numeric, sort = i,
        unit_id = nullif(e->>'unit_id', '')::uuid, unit_qty = nullif(e->>'unit_qty', '')::numeric
      where id = v_pid;
    else
      insert into public.product_presentations(product_id, name, barcode, factor, price, sort, unit_id, unit_qty)
      values (v_id, btrim(e->>'name'), nullif(btrim(e->>'barcode'), ''), (e->>'factor')::numeric, (e->>'price')::numeric, i,
              nullif(e->>'unit_id', '')::uuid, nullif(e->>'unit_qty', '')::numeric);
    end if;
  end loop;

  delete from public.product_aliases where product_id = v_id;
  insert into public.product_aliases(product_id, alias)
  select distinct on (public.normalize_search(a)) v_id, btrim(a)
  from jsonb_array_elements_text(coalesce(p_payload->'aliases', '[]'::jsonb)) a where btrim(a) <> '';

  delete from public.product_relations where product_id = v_id;
  insert into public.product_relations(product_id, related_id, relation)
  select v_id, (x->>'related_id')::uuid, (x->>'relation')::public.relation_type
  from jsonb_array_elements(coalesce(p_payload->'relations', '[]'::jsonb)) x
  where nullif(x->>'related_id', '') is not null and (x->>'related_id')::uuid <> v_id
  on conflict do nothing;

  delete from public.product_kits where product_id = v_id;
  if v_row.is_kit and jsonb_array_length(coalesce(p_payload->'kit_components', '[]'::jsonb)) > 0 then
    insert into public.product_kits(product_id) values (v_id) returning id into v_kit;
    insert into public.product_kit_items(kit_id, component_id, quantity)
    select v_kit, (x->>'component_id')::uuid, (x->>'quantity')::numeric
    from jsonb_array_elements(p_payload->'kit_components') x
    where (x->>'component_id')::uuid <> v_id and (x->>'quantity')::numeric > 0;
  end if;

  select * into v_row from public.products where id = v_id;
  return to_jsonb(v_row);
end $$;
revoke execute on function public.save_product(jsonb) from public, anon;
grant execute on function public.save_product(jsonb) to authenticated;


-- =====================================================================
-- 11. Cotizaciones facturadas: no se pueden cambiar ni borrar (M6)
-- =====================================================================
create or replace function public.tg_quote_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'converted' and not public.is_rpc_write() and auth.uid() is not null
     and (tg_op = 'DELETE' or (to_jsonb(new) - 'customer_id' - 'converted_sale_id')
                           is distinct from (to_jsonb(old) - 'customer_id' - 'converted_sale_id')) then
    raise exception 'La cotización #% ya fue facturada y no se puede modificar', old.folio using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists quote_guard on public.quotes;
create trigger quote_guard before update or delete on public.quotes for each row execute function public.tg_quote_guard();

create or replace function public.tg_quote_items_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_rpc_write()
     and exists (select 1 from public.quotes q where q.status = 'converted'
                 and q.id = case when tg_op = 'INSERT' then new.quote_id else old.quote_id end) then
    if tg_op <> 'UPDATE' or (to_jsonb(new) - 'product_id' - 'presentation_id')
                            is distinct from (to_jsonb(old) - 'product_id' - 'presentation_id') then
      raise exception 'La cotización ya fue facturada y no se puede modificar' using errcode = '42501';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists quote_items_guard on public.quote_items;
create trigger quote_items_guard before insert or update or delete on public.quote_items
for each row execute function public.tg_quote_items_guard();


-- =====================================================================
-- 12. Ventas importadas con descuento (M12)
-- =====================================================================
create or replace function public.import_historical_sales(p_payload jsonb, p_deduct_stock boolean default false)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles;
  v_branch uuid := public.current_branch_id();
  v_register uuid;
  v_session uuid;
  v_sale public.sales;
  v_prod public.products;
  s jsonb;
  it jsonb;
  v_ref text;
  v_ts timestamptz;
  v_qty numeric; v_price numeric; v_disc numeric; v_gross numeric; v_line numeric;
  v_sub numeric; v_disc_tot numeric; v_cost numeric; v_total numeric;
  v_imported int := 0;
  v_skipped int := 0;
begin
  v_profile := public.require_permission('settings.manage');
  perform public.rpc_write_begin();

  select id into v_register from public.cash_registers where branch_id = v_branch order by created_at limit 1;
  if v_register is null then raise exception 'No hay caja registradora configurada'; end if;

  select id into v_session from public.cash_sessions
   where register_id = v_register and status = 'closed' and closing_notes = 'IMPORTACION_VENTAS' limit 1;
  if v_session is null then
    insert into public.cash_sessions(branch_id, register_id, opened_by, opened_at, status, closed_by, closed_at,
                                     expected_cash, counted_cash, difference, closing_notes)
    values (v_branch, v_register, v_profile.id, now(), 'closed', v_profile.id, now(), 0, 0, 0, 'IMPORTACION_VENTAS')
    returning id into v_session;
  end if;

  for s in select * from jsonb_array_elements(coalesce(p_payload, '[]'::jsonb)) loop
    v_ref := nullif(trim(s->>'ref'), '');
    if v_ref is not null and exists (select 1 from public.sales where notes = 'Importada: ' || v_ref) then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    v_ts := coalesce(nullif(s->>'date', '')::timestamptz, now());
    v_sub := 0; v_disc_tot := 0; v_cost := 0;

    insert into public.sales(branch_id, register_id, session_id, customer_id, user_id, status, notes, created_at)
    values (v_branch, v_register, v_session, nullif(s->>'customer_id', '')::uuid, v_profile.id, 'completed',
            'Importada: ' || coalesce(v_ref, 'sin referencia'), v_ts)
    returning * into v_sale;

    for it in select * from jsonb_array_elements(s->'items') loop
      select * into v_prod from public.products where id = (it->>'product_id')::uuid;
      if v_prod.id is null then raise exception 'Producto no encontrado en factura %', coalesce(v_ref, '?'); end if;
      v_qty := (it->>'quantity')::numeric;
      v_price := (it->>'unit_price')::numeric;
      v_disc := coalesce((it->>'discount')::numeric, 0);
      if v_qty <= 0 then raise exception 'Cantidad inválida en factura %', coalesce(v_ref, '?'); end if;
      v_gross := round(v_qty * v_price, 2);
      v_line := v_gross - v_disc;
      insert into public.sale_items(sale_id, product_id, description, specs, quantity, factor, base_quantity,
                                    unit_price, discount, tax_rate, tax_amount, subtotal, total, unit_cost, cost_total)
      values (v_sale.id, v_prod.id, v_prod.name, v_prod.specs, v_qty, 1, v_qty,
              v_price, v_disc, 0, 0, v_line, v_line, v_prod.cost, round(v_qty * v_prod.cost, 2));
      v_sub := v_sub + v_gross;
      v_disc_tot := v_disc_tot + v_disc;
      v_cost := v_cost + round(v_qty * v_prod.cost, 2);
      if p_deduct_stock and not v_prod.is_kit then
        perform public.move_stock(v_prod.id, -v_qty, 'sale', 'sale', v_sale.id, 'Venta importada ' || coalesce(v_ref, ''), false);
      end if;
    end loop;

    v_total := v_sub - v_disc_tot;
    insert into public.sale_payments(sale_id, method, amount, reference, created_at)
    values (v_sale.id, coalesce(nullif(s->>'method', ''), 'cash')::public.payment_method, v_total,
            nullif(s->>'payment_reference', ''), v_ts);
    update public.sales
       set subtotal = v_sub, discount_total = v_disc_tot, total = v_total, cost_total = v_cost,
           profit_total = v_total - v_cost
     where id = v_sale.id;
    v_imported := v_imported + 1;
  end loop;

  perform public.write_audit('sales.import', 'sales', null,
    jsonb_build_object('imported', v_imported, 'skipped', v_skipped, 'deduct_stock', p_deduct_stock));
  return jsonb_build_object('imported', v_imported, 'skipped', v_skipped);
end $$;

update public.sale_items i set subtotal = i.total - i.tax_amount
from public.sales s
where s.id = i.sale_id and s.notes like 'Importada:%' and i.discount > 0 and i.subtotal <> i.total - i.tax_amount;


-- =====================================================================
-- 13. Usuarios (M1, B5, B7)
-- =====================================================================
-- Solo el primer usuario de un proyecto vacío queda como administrador, aunque se vacíe la tabla de perfiles.

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_branch uuid;
  v_first boolean;
begin
  select id into v_branch from public.branches order by created_at limit 1;
  select not exists (select 1 from public.profiles)
     and not exists (select 1 from auth.users where id <> new.id) into v_first;
  insert into public.profiles(id, full_name, email, username, role, branch_id, active, max_discount_pct)
  values (new.id,
          coalesce(nullif(new.raw_user_meta_data->>'full_name', ''), split_part(new.email, '@', 1)),
          new.email,
          coalesce(nullif(new.raw_user_meta_data->>'username', ''), split_part(new.email, '@', 1)),
          case when v_first then 'admin'::public.app_role else 'cashier'::public.app_role end,
          v_branch, v_first, case when v_first then 100 else 5 end)
  on conflict (id) do update
    set email = coalesce(public.profiles.email, excluded.email),
        username = coalesce(public.profiles.username, excluded.username);
  return new;
end $$;

create or replace function public.tg_profiles_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.current_app_role() = 'admin' then return new; end if;
  if (new.role = 'admin' and old.role <> 'admin')
     or (old.role = 'admin' and to_jsonb(new) is distinct from to_jsonb(old)) then
    raise exception 'Solo un administrador puede asignar o modificar administradores' using errcode = '42501';
  end if;
  if new.id = auth.uid() and (new.role <> old.role or new.max_discount_pct <> old.max_discount_pct) then
    raise exception 'No puede cambiar su propio rol ni su tope de descuento' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists profiles_guard on public.profiles;
create trigger profiles_guard before update on public.profiles for each row execute function public.tg_profiles_guard();

drop policy if exists role_permissions_write on public.role_permissions;
create policy role_permissions_write on public.role_permissions for all to authenticated
  using (public.current_app_role() = 'admin') with check (public.current_app_role() = 'admin' and role <> 'admin');

create or replace function public.admin_manage_user(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_admin public.profiles := public.require_permission('users.manage');
  v_target public.profiles;
  v_user_id uuid := (p_payload->>'user_id')::uuid;
  v_role public.app_role := coalesce(nullif(p_payload->>'role', '')::public.app_role, 'cashier'::public.app_role);
  v_active boolean := coalesce((p_payload->>'active')::boolean, true);
  v_full_name text := btrim(coalesce(p_payload->>'full_name', ''));
  v_email text := lower(nullif(btrim(coalesce(p_payload->>'email', '')), ''));
  v_username text := lower(nullif(btrim(coalesce(p_payload->>'username', '')), ''));
  v_password text := nullif(p_payload->>'password', '');
  v_max_disc numeric := coalesce((p_payload->>'max_discount_pct')::numeric, 5);
  v_reg_id uuid := nullif(p_payload->>'default_register_id', '')::uuid;
  v_other_admins int;
begin
  select * into v_target from public.profiles where id = v_user_id for update;
  if v_target.id is null then raise exception 'Perfil de usuario no encontrado'; end if;
  if v_admin.role <> 'admin' and (v_target.role = 'admin' or v_role = 'admin') then
    raise exception 'Solo un administrador puede asignar o modificar administradores' using errcode = '42501';
  end if;

  if v_target.role = 'admin' and (not v_active or v_role <> 'admin') then
    select count(*) into v_other_admins from public.profiles
    where role = 'admin' and active and id <> v_user_id;
    if v_other_admins = 0 then
      raise exception 'Debe permanecer al menos un Administrador activo en el sistema';
    end if;
  end if;

  update public.profiles set
    full_name = case when v_full_name <> '' then v_full_name else full_name end,
    email = coalesce(v_email, email),
    username = coalesce(v_username, username),
    role = v_role,
    active = v_active,
    branch_id = coalesce(branch_id, v_admin.branch_id),
    default_register_id = coalesce(v_reg_id, default_register_id),
    max_discount_pct = greatest(0, least(100, v_max_disc))
  where id = v_user_id
  returning * into v_target;

  if v_email is not null then
    update auth.users set email = v_email, email_confirmed_at = coalesce(email_confirmed_at, now()), updated_at = now()
    where id = v_user_id and email is distinct from v_email;
  end if;

  if v_password is not null then
    if length(v_password) < 8 then
      raise exception 'La contraseña debe tener al menos 8 caracteres';
    end if;
    update auth.users
    set encrypted_password = extensions.crypt(v_password, extensions.gen_salt('bf')),
        email_confirmed_at = coalesce(email_confirmed_at, now()),
        updated_at = now()
    where id = v_user_id;
  end if;

  perform public.write_audit('users.manage', 'profiles', v_user_id::text,
    jsonb_build_object('full_name', v_target.full_name, 'role', v_target.role, 'active', v_target.active,
                       'password_changed', v_password is not null), null);

  return to_jsonb(v_target);
end $$;

-- Crea la cuenta desde el servidor, para poder apagar el registro público en Supabase.
create or replace function public.admin_create_user(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_admin public.profiles := public.require_permission('users.manage');
  v_id uuid := gen_random_uuid();
  v_email text := lower(btrim(coalesce(p_payload->>'email', '')));
  v_name text := btrim(coalesce(p_payload->>'full_name', ''));
  v_username text := lower(coalesce(nullif(btrim(p_payload->>'username'), ''), split_part(v_email, '@', 1)));
  v_password text := coalesce(p_payload->>'password', '');
begin
  if v_name = '' then raise exception 'El nombre completo es obligatorio'; end if;
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then raise exception 'El correo o usuario no es válido'; end if;
  if length(v_password) < 8 then raise exception 'La contraseña debe tener al menos 8 caracteres'; end if;
  if v_admin.role <> 'admin' and p_payload->>'role' = 'admin' then
    raise exception 'Solo un administrador puede asignar o modificar administradores' using errcode = '42501';
  end if;
  if exists (select 1 from auth.users where lower(email) = v_email)
     or exists (select 1 from public.profiles where lower(username) = v_username) then
    raise exception 'Ya existe un usuario con ese identificador';
  end if;

  insert into auth.users(instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                         raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                         confirmation_token, recovery_token, email_change_token_new, email_change)
  values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
          extensions.crypt(v_password, extensions.gen_salt('bf')), now(),
          '{"provider":"email","providers":["email"]}'::jsonb,
          jsonb_build_object('full_name', v_name, 'username', v_username), now(), now(), '', '', '', '');
  insert into auth.identities(id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), v_id::text, v_id,
          jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true, 'phone_verified', false),
          'email', now(), now(), now());

  -- El perfil lo crea el disparador on_auth_user_created; aquí se completa.
  return public.admin_manage_user((p_payload - 'password') || jsonb_build_object('user_id', v_id, 'email', v_email, 'username', v_username));
end $$;
revoke execute on function public.admin_create_user(jsonb) from public, anon;
grant execute on function public.admin_create_user(jsonb) to authenticated;


-- =====================================================================
-- 14. Contexto: avisa a la app que estas correcciones ya están instaladas
-- =====================================================================
create or replace function public.get_my_context() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_profile public.profiles;
  v_perms jsonb;
begin
  select * into v_profile from public.profiles where id = auth.uid();
  if v_profile.id is null then return null; end if;

  if v_profile.role = 'admin' then
    select coalesce(jsonb_agg(distinct permission), '[]'::jsonb) into v_perms from public.role_permissions;
  else
    select coalesce(jsonb_agg(permission), '[]'::jsonb) into v_perms
    from public.role_permissions where role = v_profile.role;
    if v_profile.role::text = 'seller' and jsonb_array_length(v_perms) = 0 then
      v_perms := '["pos.sell","quotes.manage","customers.manage","sales.reprint"]'::jsonb;
    end if;
  end if;

  return jsonb_build_object(
    'schema_version', 2,
    'profile', to_jsonb(v_profile),
    'branch', (select to_jsonb(b) from public.branches b where b.id = v_profile.branch_id),
    'permissions', v_perms,
    'registers', (select coalesce(jsonb_agg(to_jsonb(r) order by r.code), '[]'::jsonb)
                  from public.cash_registers r where r.branch_id = v_profile.branch_id and r.active),
    'denominations', (select coalesce(jsonb_agg(to_jsonb(d) order by d.value desc), '[]'::jsonb)
                      from public.currency_denominations d where d.active)
  );
end $$;


-- =====================================================================
-- 15. Llaves, índices y restricciones
-- =====================================================================
create index if not exists cash_movements_sale_id_fk_idx on public.cash_movements(sale_id);
create index if not exists cash_movements_user_id_fk_idx on public.cash_movements(user_id);
create index if not exists cash_sessions_register_id_fk_idx on public.cash_sessions(register_id);
create index if not exists customer_credit_payments_customer_id_fk_idx on public.customer_credit_payments(customer_id);
create index if not exists customer_credit_payments_session_id_fk_idx on public.customer_credit_payments(session_id);
create index if not exists kardex_movements_reference_id_fk_idx on public.kardex_movements(reference_id);
create index if not exists products_brand_id_fk_idx on public.products(brand_id);
create index if not exists products_subcategory_id_fk_idx on public.products(subcategory_id);
create index if not exists products_base_unit_id_fk_idx on public.products(base_unit_id);
create index if not exists products_preferred_supplier_id_fk_idx on public.products(preferred_supplier_id);
create index if not exists product_kit_items_component_id_fk_idx on public.product_kit_items(component_id);
create index if not exists product_relations_related_id_fk_idx on public.product_relations(related_id);
create index if not exists product_presentations_unit_id_fk_idx on public.product_presentations(unit_id);
create index if not exists purchases_supplier_id_fk_idx on public.purchases(supplier_id);
create index if not exists purchases_session_id_fk_idx on public.purchases(session_id);
create index if not exists purchases_branch_id_fk_idx on public.purchases(branch_id);
create index if not exists purchase_items_purchase_id_fk_idx on public.purchase_items(purchase_id);
create index if not exists purchase_items_product_id_fk_idx on public.purchase_items(product_id);
create index if not exists quotes_customer_id_fk_idx on public.quotes(customer_id);
create index if not exists quotes_converted_sale_id_fk_idx on public.quotes(converted_sale_id);
create index if not exists quote_items_quote_id_fk_idx on public.quote_items(quote_id);
create index if not exists quote_items_product_id_fk_idx on public.quote_items(product_id);
create index if not exists quote_items_presentation_id_fk_idx on public.quote_items(presentation_id);
create index if not exists sales_quote_id_fk_idx on public.sales(quote_id);
create index if not exists sales_user_id_fk_idx on public.sales(user_id);
create index if not exists sale_items_presentation_id_fk_idx on public.sale_items(presentation_id);
create index if not exists sale_returns_sale_id_fk_idx on public.sale_returns(sale_id);
create index if not exists sale_returns_session_id_fk_idx on public.sale_returns(session_id);
create index if not exists sale_return_items_return_id_fk_idx on public.sale_return_items(return_id);
create index if not exists sale_return_items_sale_item_id_fk_idx on public.sale_return_items(sale_item_id);
create index if not exists inventory_count_items_product_id_fk_idx on public.inventory_count_items(product_id);
create index if not exists expenses_supplier_id_fk_idx on public.expenses(supplier_id);

-- NOT VALID: rige para lo nuevo sin rechazar datos viejos; luego se intenta validar todo.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'cash_movements_sale_fk') then
    alter table public.cash_movements add constraint cash_movements_sale_fk
      foreign key (sale_id) references public.sales(id) on delete set null not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'quotes_converted_sale_fk') then
    alter table public.quotes add constraint quotes_converted_sale_fk
      foreign key (converted_sale_id) references public.sales(id) on delete set null not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'subcategories_id_category_uq') then
    alter table public.subcategories add constraint subcategories_id_category_uq unique (id, category_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'products_subcategory_match_fk') then
    alter table public.products add constraint products_subcategory_match_fk
      foreign key (subcategory_id, category_id) references public.subcategories(id, category_id)
      on update cascade deferrable initially deferred not valid;
  end if;
  begin alter table public.cash_movements validate constraint cash_movements_sale_fk; exception when others then null; end;
  begin alter table public.quotes validate constraint quotes_converted_sale_fk; exception when others then null; end;
  begin alter table public.products validate constraint products_subcategory_match_fk; exception when others then null; end;
  begin create unique index if not exists suppliers_name_uq on public.suppliers (lower(btrim(name)));
  exception when unique_violation then null; end;
  begin create unique index if not exists purchases_invoice_uq on public.purchases (branch_id, supplier_id, public.invoice_key(invoice_number))
      where supplier_id is not null and public.invoice_key(invoice_number) is not null;
  exception when unique_violation then null; end;
end $$;

commit;
notify pgrst, 'reload schema';

select * from (values
  ('Correcciones instaladas', 'LISTO', 'Ya puede publicar la versión nueva de la app'),
  ('Proveedores con nombre repetido',
    case when to_regclass('public.suppliers_name_uq') is null then 'REVISAR' else 'LISTO' end,
    coalesce((select string_agg(n, ', ') from (select min(name) || ' (' || count(*) || ')' n from public.suppliers group by lower(btrim(name)) having count(*) > 1) q), 'Sin repetidos')),
  ('Facturas de compra repetidas',
    case when to_regclass('public.purchases_invoice_uq') is null then 'REVISAR' else 'LISTO' end,
    coalesce((select string_agg(n, ', ') from (select min(p.invoice_number) || ' de ' || min(s.name) n from public.purchases p join public.suppliers s on s.id = p.supplier_id
              where public.invoice_key(p.invoice_number) is not null group by p.branch_id, p.supplier_id, public.invoice_key(p.invoice_number) having count(*) > 1) q), 'Sin repetidas')),
  ('Productos con subcategoría de otra categoría',
    case when (select convalidated from pg_constraint where conname = 'products_subcategory_match_fk') then 'LISTO' else 'REVISAR' end,
    (select count(*)::text || ' producto(s)' from public.products p join public.subcategories sc on sc.id = p.subcategory_id where p.category_id is not null and sc.category_id <> p.category_id)),
  ('Movimientos de caja o cotizaciones ligados a ventas que no existen',
    case when (select bool_and(convalidated) from pg_constraint where conname in ('cash_movements_sale_fk', 'quotes_converted_sale_fk')) then 'LISTO' else 'REVISAR' end, '')
) as t(revision, estado, detalle);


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
