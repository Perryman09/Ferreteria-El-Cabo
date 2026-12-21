-- =====================================================================================
-- LIMPIEZA DE DATOS DE PRUEBA — Ferretería El Cabo
-- Borra TODOS los movimientos y TODO el catálogo. Irreversible: hacer respaldo antes (PASO 0).
-- Ejecutar en Supabase → SQL Editor, paso por paso.
--
-- SE CONSERVAN (no se tocan):
--   auth.users, public.profiles, public.role_permissions                   (usuarios y permisos)
--   public.branches, public.cash_registers, public.currency_denominations   (configuración)
--
-- FKs verificadas contra supabase/schema_completo.sql:
--   · Las tablas conservadas solo referencian entre sí (cash_registers → branches;
--     profiles → auth.users, branches, cash_registers). Ninguna apunta a un producto, cliente,
--     proveedor ni a otra tabla que se borra, así que no hay que poner nada en NULL.
--   · Las tablas que se borran referencian a profiles (user_id, opened_by, created_by...) y a
--     branches; vaciarlas NO afecta a esas tablas.
-- Se usa UN solo TRUNCATE con la lista explícita (PostgreSQL resuelve el orden de FKs dentro
-- del mismo comando) y SIN CASCADE: si existiera una tabla no listada que dependa de estas,
-- da error y no borra nada. RESTART IDENTITY reinicia folios y consecutivos en 1.
-- =====================================================================================

-- PASO 0 · RESPALDO (obligatorio antes de borrar)
--   Opción A: Supabase Dashboard → Database → Backups (descargar el último respaldo).
--   Opción B (PC con PostgreSQL instalado):
--     pg_dump "<cadena de conexión de Supabase>" --data-only --schema=public -f respaldo_antes_limpieza.sql
--   Opción C: Table Editor → cada tabla → Export to CSV.

-- PASO 1 · CONTEO PREVIO (solo lectura)
select 'cash_sessions' t, count(*) from public.cash_sessions
union all select 'cash_drawer_denominations', count(*) from public.cash_drawer_denominations
union all select 'cash_movements', count(*) from public.cash_movements
union all select 'quotes', count(*) from public.quotes
union all select 'quote_items', count(*) from public.quote_items
union all select 'sales', count(*) from public.sales
union all select 'sale_items', count(*) from public.sale_items
union all select 'sale_payments', count(*) from public.sale_payments
union all select 'sale_returns', count(*) from public.sale_returns
union all select 'sale_return_items', count(*) from public.sale_return_items
union all select 'customer_credit_payments', count(*) from public.customer_credit_payments
union all select 'purchases', count(*) from public.purchases
union all select 'purchase_items', count(*) from public.purchase_items
union all select 'kardex_movements', count(*) from public.kardex_movements
union all select 'inventory_counts', count(*) from public.inventory_counts
union all select 'inventory_count_items', count(*) from public.inventory_count_items
union all select 'audit_logs', count(*) from public.audit_logs
union all select 'customers', count(*) from public.customers
union all select 'products', count(*) from public.products
union all select 'product_presentations', count(*) from public.product_presentations
union all select 'product_aliases', count(*) from public.product_aliases
union all select 'product_relations', count(*) from public.product_relations
union all select 'product_kits', count(*) from public.product_kits
union all select 'product_kit_items', count(*) from public.product_kit_items
union all select 'supplier_product_codes', count(*) from public.supplier_product_codes
union all select 'suppliers', count(*) from public.suppliers
union all select 'brands', count(*) from public.brands
union all select 'categories', count(*) from public.categories
union all select 'subcategories', count(*) from public.subcategories
union all select 'units', count(*) from public.units
union all select 'profiles (se conserva)', count(*) from public.profiles
union all select 'role_permissions (se conserva)', count(*) from public.role_permissions
union all select 'branches (se conserva)', count(*) from public.branches
union all select 'cash_registers (se conserva)', count(*) from public.cash_registers
union all select 'currency_denominations (se conserva)', count(*) from public.currency_denominations;

-- PASO 2 · BORRAR MOVIMIENTOS Y CATÁLOGO (una sola transacción)
begin;

truncate table
  -- Ventas y devoluciones
  public.sale_return_items,
  public.sale_returns,
  public.sale_payments,
  public.sale_items,
  public.sales,
  -- Crédito y clientes
  public.customer_credit_payments,
  public.customers,
  -- Cotizaciones
  public.quote_items,
  public.quotes,
  -- Compras
  public.purchase_items,
  public.purchases,
  -- Inventario
  public.kardex_movements,
  public.inventory_count_items,
  public.inventory_counts,
  -- Caja
  public.cash_movements,
  public.cash_drawer_denominations,
  public.cash_sessions,
  -- Auditoría
  public.audit_logs,
  -- Catálogo
  public.supplier_product_codes,
  public.product_kit_items,
  public.product_kits,
  public.product_relations,
  public.product_aliases,
  public.product_presentations,
  public.products,
  public.suppliers,
  public.subcategories,
  public.categories,
  public.brands,
  public.units
restart identity;

commit;

-- PASO 3 · VERIFICACIÓN: repetir el PASO 1. Todo debe quedar en 0 salvo las filas «(se conserva)».
