# Módulo 4: Control de Caja

Implementa las siguientes mejoras en el módulo de **Control de Caja**:

1. **Acceso Directo a Cerrar Caja:**
   - Asegúrate de que el botón/opción **"Cerrar Caja"** aparezca visible y accesible directamente en la vista de inicio de Control de Caja cuando exista una caja abierta.

2. **Apertura de Caja Simplificada (Opcional):**
   - En la apertura de caja, agrega un `textbox` numérico **opcional** donde se pueda ingresar directamente el **efectivo total inicial sin desglosar por denominaciones** (permitiendo abrir caja ya sea con el monto total directo o mediante el conteo detallado).

3. **Ajuste de Denominaciones:**
   - Elimina las **monedas de 10** (no existen) y elimina la **denominación de 0.50** de todas las tablas/listas de conteo de efectivo en apertura y cierre de caja.

4. **Resumen Detallado al Cerrar Caja:**
   - Al hacer clic en **"Cerrar Caja"**, despliega un **resumen completo de todo lo que se hizo hoy** antes de confirmar el cierre definitivo, detallando:
     - Monto de apertura / saldo inicial.
     - Total de ventas del día (desglosado por método de pago / efectivo).
     - Entradas y salidas manuales de efectivo realizadas hoy.
     - Total esperado en gaveta vs. efectivo contado y diferencia (sobrante/faltante).
