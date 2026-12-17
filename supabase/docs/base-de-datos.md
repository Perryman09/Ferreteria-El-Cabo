# Base de datos — Ferretería El Cabo (PostgreSQL / Supabase)

Motor: **PostgreSQL 15+** (el que usa Supabase). El esquema completo está en `supabase/schema_completo.sql`
(versión consolidada: ya incluye las antiguas migraciones de ventas sin IVA, equivalencias de proveedor e importación de ventas).

**Cambios de la versión consolidada (2026-12-17):**
- Cada función aparece una sola vez con su versión final (antes `process_pos_sale`, `get_my_context`, `has_permission` y `handle_new_user` se definían dos veces).
- Las columnas agregadas con `ALTER TABLE` (precios 2 y 3, descripción/estado de Marca y Categoría, email/usuario del perfil) quedaron dentro de su `CREATE TABLE`.
- El rol `seller` (vendedor) está en el tipo `app_role` desde el inicio y tiene sus permisos sembrados.
- Se eliminó `search_products`: el sistema busca en memoria y nunca la llamaba.
- Se agregó `import_historical_sales` (importar ventas desde CSV/Excel).
Se ejecuta de una sola vez sobre un proyecto nuevo y es re-ejecutable (`IF NOT EXISTS`, `CREATE OR REPLACE`).

## 1. Modelo entidad-relación

```mermaid
erDiagram
  branches ||--o{ cash_registers : "tiene"
  branches ||--o{ profiles : "emplea"
  cash_registers ||--o{ profiles : "caja por defecto"
  auth_users ||--|| profiles : "1 a 1"
  profiles }o--|| role_permissions : "rol define permisos"

  cash_registers ||--o{ cash_sessions : "turnos"
  profiles ||--o{ cash_sessions : "abre / cierra"
  cash_sessions ||--o{ cash_drawer_denominations : "gaveta"
  currency_denominations ||--o{ cash_drawer_denominations : "denominación"
  cash_sessions ||--o{ cash_movements : "movimientos"

  brands ||--o{ products : "marca"
  categories ||--o{ subcategories : "contiene"
  categories ||--o{ products : "categoría"
  subcategories ||--o{ products : "subcategoría"
  units ||--o{ products : "unidad base"
  suppliers ||--o{ products : "proveedor preferido"
  branches ||--o{ products : "catálogo por sucursal"
  products ||--o{ product_presentations : "presentaciones"
  products ||--o{ product_aliases : "sinónimos"
  products ||--o{ product_relations : "similares / complementos"
  products ||--o| product_kits : "es kit"
  product_kits ||--o{ product_kit_items : "componentes"
  products ||--o{ product_kit_items : "componente"
  suppliers ||--o{ supplier_product_codes : "nombra a su manera"
  products ||--o{ supplier_product_codes : "equivalencia"

  customers ||--o{ quotes : "cotiza"
  quotes ||--o{ quote_items : "líneas"
  customers ||--o{ sales : "compra"
  cash_sessions ||--o{ sales : "se cobra en"
  profiles ||--o{ sales : "vende"
  quotes ||--o| sales : "se convierte en"
  sales ||--o{ sale_items : "líneas"
  products ||--o{ sale_items : "se vende"
  sales ||--o{ sale_payments : "pagos"
  sales ||--o{ sale_returns : "devoluciones"
  sale_returns ||--o{ sale_return_items : "líneas devueltas"
  sale_items ||--o{ sale_return_items : "origen"
  customers ||--o{ customer_credit_payments : "abonos"

  suppliers ||--o{ purchases : "factura"
  purchases ||--o{ purchase_items : "líneas"
  products ||--o{ purchase_items : "se compra"
  products ||--o{ kardex_movements : "historial de stock"
  inventory_counts ||--o{ inventory_count_items : "conteo"
  products ||--o{ inventory_count_items : "contado"
  profiles ||--o{ audit_logs : "acciones"
```

## 2. Diccionario por módulo

| Módulo | Tablas | Qué guardan |
|---|---|---|
| Organización y seguridad | `branches`, `cash_registers`, `profiles`, `role_permissions` | Sucursal (datos fiscales y del ticket), puntos de caja, perfil de cada usuario (rol, tope de descuento, activo) y matriz rol → permiso. |
| Caja | `currency_denominations`, `cash_sessions`, `cash_drawer_denominations`, `cash_movements` | Billetes y monedas (C$), turno de caja con apertura/cierre/arqueo, estado actual de la gaveta por denominación y cada entrada o salida de efectivo. |
| Catálogo | `brands`, `categories`, `subcategories`, `units`, `products`, `product_presentations`, `product_aliases`, `product_relations`, `product_kits`, `product_kit_items` | Productos con su clasificación, presentaciones (caja, docena…), sinónimos de búsqueda, relaciones y kits. |
| Proveedores | `suppliers`, `supplier_product_codes` | Proveedores y la equivalencia «código/nombre del proveedor → producto del sistema» que usa la importación de facturas CSV. |
| Clientes | `customers`, `customer_credit_payments` | Clientes y abonos. |
| Ventas | `quotes`, `quote_items`, `sales`, `sale_items`, `sale_payments`, `sale_returns`, `sale_return_items` | Cotizaciones, ventas (sin IVA), líneas, pagos combinados y devoluciones. |
| Compras e inventario | `purchases`, `purchase_items`, `kardex_movements`, `inventory_counts`, `inventory_count_items` | Facturas de compra con IVA, kardex inmutable y conteos físicos. |
| Auditoría | `audit_logs` | Bitácora inmutable de acciones sensibles (cambios de precio, anulaciones, usuarios…). |

### Reglas de negocio que ya impone la base
- **Ventas sin IVA**: `process_pos_sale` usa tasa 0. El IVA solo existe en `purchases` / `purchase_items` (15 %).
- **Una sola caja abierta por punto de caja**: índice único parcial `cash_sessions_one_open_per_register`.
- **Stock solo por kardex**: el trigger `tg_products_before` impide cambiar `products.stock` salvo desde las funciones RPC; `kardex_movements` y `audit_logs` son inmutables (`tg_immutable`).
- **Costo protegido**: cambiar `products.cost` exige el permiso `catalog.edit_cost`.
- **Códigos únicos**: `(branch_id, sku)`, `(branch_id, barcode)` y código de barras único entre productos y presentaciones.
- **Nombres únicos sin importar mayúsculas** en marcas, categorías, unidades y subcategorías por categoría.
- **Todo movimiento operativo (venta, compra, devolución, cierre) se escribe por funciones RPC `SECURITY DEFINER`**; las tablas no exponen políticas de escritura directa.
- **RLS activado en todas las tablas**: lectura según rol y sucursal; escritura según permisos (`has_permission(...)`).

## 3. Análisis de normalización

| Forma normal | Estado | Detalle |
|---|---|---|
| **1FN** (valores atómicos, sin grupos repetidos) | Cumple, con una excepción documentada | Los listados multivaluados están en tablas hijas: sinónimos (`product_aliases`), presentaciones, relaciones, componentes de kit, líneas de venta/compra/cotización, pagos. La excepción son las columnas `jsonb` de **desglose de billetes** (`opening_breakdown`, `closing_breakdown`, `received_breakdown`, `change_breakdown`, `refund_breakdown`, `cash_movements.breakdown`, `allocations`, `summary`): son **fotografías de auditoría** que se escriben una vez por una RPC y no se filtran ni se unen. El estado vivo de la gaveta sí está normalizado en `cash_drawer_denominations`. |
| **2FN** (sin dependencias parciales de la clave) | Cumple | Todas las tablas usan clave sustituta (`uuid`/`identity`) o una clave compuesta donde cada atributo depende de la clave completa (`role_permissions`, `cash_drawer_denominations`, `product_relations`). |
| **3FN** (sin dependencias transitivas) | Cumple, con desnormalizaciones deliberadas | Los catálogos (`brands`, `categories`, `subcategories`, `units`, `suppliers`) están separados. Ver tabla de excepciones abajo. |
| **BCNF** | Cumple | Los únicos determinantes que no son clave primaria son claves candidatas con índice único (`sku`, `barcode`, `client_uuid`, `(supplier_id, match_key)`). |
| **4FN** (sin dependencias multivaluadas independientes) | Cumple | Sinónimos, presentaciones, relaciones y componentes son hechos independientes y cada uno vive en su tabla. |
| **5FN** | Cumple | No hay tablas que se puedan descomponer sin pérdida y volver a unir distinto. |

### Desnormalizaciones deliberadas (y por qué se mantienen)

| Dónde | Dato repetido | Por qué se queda así |
|---|---|---|
| `sale_items.description`, `unit_price`, `unit_cost`, `tax_rate` | Copia del producto al momento de vender | **Inmutabilidad histórica**: si mañana cambia el precio o el nombre, la venta de ayer no puede cambiar. Es el patrón estándar de facturación. |
| `purchase_items.unit_name`, `previous_cost`, `new_cost` | Unidad y costos al momento de comprar | Misma razón; permite auditar cómo evolucionó el costo. |
| `sales.subtotal`, `discount_total`, `total`, `cost_total`, `profit_total` | Agregados de `sale_items` | Los reportes y el dashboard leen miles de ventas; recalcularlos en cada consulta es lento. Los escribe solo la RPC, en la misma transacción que las líneas. |
| `products.stock` | Saldo derivable de `kardex_movements` | Lectura inmediata en el POS. Solo se modifica con el kardex (trigger lo impide si no), y cada movimiento guarda `balance_before/after` para reconciliar. |
| `customers.balance`, `store_credit` | Saldos derivables de ventas, abonos y notas de crédito | Igual que el stock: se modifican solo desde RPC. (La lógica de crédito a clientes quedó fuera de uso en la interfaz.) |
| `products.category_id` junto a `subcategory_id` | La subcategoría ya implica la categoría | Simplifica filtros y reportes. El formulario siempre elige la categoría primero y la subcategoría depende de ella. |
| `products.search_text` | Texto derivado (nombre, SKU, marca, sinónimos…) | Índice trigram para búsqueda rápida; lo mantienen triggers (`tg_products_before`, `tg_refresh_product_search`). |

### Mejoras opcionales (no aplicadas, para no romper la aplicación)
Estas serían más «puras» en teoría, pero obligarían a reescribir funciones RPC y pantallas, así que conviene hacerlas solo si hace falta:
1. Normalizar los desgloses `jsonb` de efectivo a tablas hijas (`cash_movement_denominations`, etc.).
2. Mover `aisle/shelf/bin` a una tabla `locations` (la pantalla de producto ya no usa esos campos).
3. Retirar `products.is_taxable` / `tax_rate` y `sale_items.tax_*`, que ya no se usan porque las ventas no llevan IVA.
4. Agregar una restricción compuesta para garantizar que la subcategoría pertenezca a la categoría del producto.

## 4. Seguridad en la base
- **Auth**: Supabase Auth (`auth.users`) + tabla `profiles` (1 a 1). El **primer usuario registrado queda como administrador activo**; los demás nacen inactivos hasta que un administrador los activa (`admin_manage_user`).
- **RLS** en todas las tablas y funciones `has_permission()` / `current_branch_id()` para decidir qué ve y qué escribe cada rol.
- **Permisos** definidos en `role_permissions` (`pos.sell`, `catalog.edit`, `catalog.edit_cost`, `purchases.manage`, `users.manage`, `settings.manage`, etc.).
- **Bitácora** inmutable en `audit_logs` (cambios de precio de producto, de límites de crédito, usuarios).
- Recomendado en producción: después de crear al administrador, **desactivar el registro público** en Supabase (Authentication → Providers → Email → «Allow new users to sign up») y crear al resto del personal desde *Gestión de Usuarios*.
