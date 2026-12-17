# Tarea: Ajustes de UI Global, Botón de Caja y Dashboard Ejecutivo

## Alcance estricto de archivos (NO recorrer el proyecto)
- **Lee y edita ÚNICAMENTE:**
  - `src/components/AppShell.tsx`
  - `src/index.css`
  - `src/pages/CashPage.tsx`
  - `src/pages/DashboardPage.tsx`
  - Archivos dentro de `src/components/dashboard/`
  - *(Puedes crear `src/components/CloseCashModal.tsx` si extraes el modal de cierre de caja para compartirlo).*
- **Prohibido:** No listes directorios raíz, no hagas búsquedas globales en el repositorio ni abras `posBackend.ts`, `SalesPage.tsx`, `PosPage.tsx`, `ProductsPage.tsx`, `PurchasesPage.tsx`, `CustomersPage.tsx` u otros módulos no listados arriba.

---

## 1. Barra Lateral Izquierda Global (`src/components/AppShell.tsx` y `src/index.css`)
- **Modo solo iconos auto-desplegable:** Haz que la barra lateral izquierda permanezca contraída por defecto mostrando **únicamente los iconos** de cada sección para dar el máximo ancho horizontal al contenido principal en todo el sistema. Al pasar el mouse encima (`hover`), debe desplegarse suavemente mostrando etiquetas y submenús, y volver a ocultarse a solo iconos al retirar el cursor.
- **Posición fija sin scroll:** Fija la barra lateral (`fixed` o `sticky top-0 h-screen`) para que quede completamente quieta y **no se mueva ni haga scroll** junto con el contenido al usar la rueda del mouse.

---

## 2. Botón Dinámico de Caja en la Barra Superior (`src/components/AppShell.tsx` y `src/pages/CashPage.tsx`)
- Agrega un botón en la barra superior de navegación conectado al estado actual de la caja (`AppContext`):
  - **Si la caja está cerrada:** el botón debe decir **"Abrir Caja"** y redirigir directamente a **Control de Caja** (`/cash`).
  - **Si la caja está abierta:** el botón debe decir **"Cerrar Caja"** y abrir **exactamente el mismo modal** que despliega el botón **"Revisar resumen y confirmar cierre"** en `CashPage.tsx`.
- Extrae o comparte ese modal en un componente reutilizable (`src/components/CloseCashModal.tsx`) para que pueda abrirse desde la barra superior en cualquier vista sin duplicar código ni alterar las reglas actuales de arqueo (sin monedas de `10` ni `0.50`).

---

## 3. Tarjetas KPI del Dashboard (`src/pages/DashboardPage.tsx` y `src/components/dashboard/`)
- **Limpieza visual:** Mantén la cuadrícula simétrica de **8 tarjetas (4 arriba y 4 abajo)**, eliminando el exceso de textos secundarios pequeños e innecesarios para que cada tarjeta muestre de forma directa, limpia y legible el dato principal.
- **Conservar botones existentes:** No elimines los botones o accesos rápidos que ya traen algunas tarjetas KPI.
- **Detalle por tarjeta:**
  1. **Ventas Facturadas:** Quita `Netas ... · IVA ...` y deja únicamente el total vendido en `C$` con el desglose limpio de **Contado vs. Crédito**.
  2. **Utilidad Bruta:** Muestra el monto de ganancia y **mantén visible el margen en porcentaje (`%`)**.
  3. **Balance Operativo (Flujo Neto):** Sustituye *Volumen y Ticket Prom.* por la diferencia neta entre ingresos cobrados por ventas y compras/egresos del período, indicando visualmente si es positivo o negativo.
  4. **Inventario Estancado:** Sustituye *Liquidez vs. Cartera* por el valor total al costo (`C$`) y cantidad de productos sin movimiento reciente (reutilizando la lógica de productos estancados ya existente en el dashboard).
  5. **Fila inferior (tarjetas 5 a 8):** Conserva **Capital en Inventario**, **Catálogo y Unidades**, **Reposición Crítica** (con borde o insignia destacada en ámbar/rojo cuando sea `> 0`) y **Compras y Egresos**, limpiando cualquier texto pequeño redundante.

---

## 4. Última Tabla del Dashboard
- Elimina la columna de ingresos sin IVA (`Ingresos s/IVA` o equivalente) y reemplázala por los **ingresos totales reales** (monto total facturado), titulando la columna simplemente **"Ingresos"** (sin mencionar IVA).

---

## 5. Reglas y Validación
- Conserva intactos los filtros dinámicos de **Categoría** y **Marca**, la tipografía legible de mostrador (pesos `medium`/`semibold` y alto contraste) y la terminología estricta (**Categoría**, nunca "Dpto" ni "Departamento", ni menciones visibles a "IVA").
- No abras navegadores automáticos.
- Ejecuta `npx tsc --noEmit` al finalizar para confirmar cero errores de TypeScript.