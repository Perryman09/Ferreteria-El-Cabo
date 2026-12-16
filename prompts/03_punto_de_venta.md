# Módulo 3: Punto de Venta (POS), Cobro y Factura

Actualiza el módulo de **Punto de Venta (POS)** aplicando exactamente estas mejoras en interfaz y lógica de negocio:

1. **Buscador y Escáner:**
   - Mantén la opción de **"Escáner directo al carrito"** siempre activa por defecto al entrar al POS.
   - En los resultados desplegados de la barra de búsqueda, haz que **al hacer clic en cualquier parte de la fila o tarjeta del producto se agregue automáticamente al carrito**.
   - Haz que la **Categoría**, la **Marca** y las **Unidades** se vean mucho más visibles y resaltadas en cada resultado de búsqueda.

2. **Controles de Cantidad en el Carrito:**
   - Al lado del `textbox` de cantidad de cada ítem en el carrito, coloca un botón **`-` (menos)** y un botón **`+` (más)** para quitar o agregar unidades fácilmente (respetando si la unidad del producto admite decimales o solo números enteros).

3. **Cliente y Herramientas Superiores del POS:**
   - En el selector de **Cliente**, agrega un botón/opción de **"Agregar Cliente"** que abra un **modal** con su información (nombre, teléfono, RUC/cédula, dirección, etc.) y que al guardar lo deje seleccionado automáticamente en la venta actual.
   - En la barra superior del POS, agrega dos botones:
     - Una **Calculadora** funcional (modal o popover rápido).
     - Una opción que diga **"Cerrar Registro"**.

4. **Flujo de Cobro y Modal de "Procesar Venta":**
   - Quita las opciones/botones rápidos de denominación (billetes y monedas) de la pantalla de cobro.
   - Cambia el botón "Confirmar cobro" para que ahora diga **"Procesar Venta"**.
   - Al hacer clic en **"Procesar Venta"**, abre un **modal en grande** que contenga:
     - El resumen completo de la venta y el listado detallado de todos los productos que se van a vender.
     - Un `textbox` numérico etiquetado **"Efectivo recibido"** que acepte **únicamente números y punto decimal (`.`)**, bloqueando cualquier letra o símbolo inválido y formateando/colocando automáticamente el punto decimal según corresponda.
     - El indicador de **"Vuelto a entregar"** en tamaño grande y bien resaltado para máxima visibilidad.
     - **Lógica de Redondeo de Vuelto:** Elimina por completo la alerta o condición de *"sin piezas exactas en la gaveta"*. En su lugar, aplica lógica para que **el vuelto a entregar siempre se redondee a un número entero** (sin decimales).
     - Un botón de **"Cancelar Venta"** para cerrar/abortar el cobro sin registrar la venta.

5. **Confirmación Sonora y Visual:**
   - Al confirmar y procesar la venta, reproduce un **sonido** (audio de confirmación exitosa o sonido de error si falla) y muestra una **alerta visual positiva o negativa** indicando claramente si se realizó o no la venta.

6. **Ajustes en el Comprobante / Factura:**
   - Quita la **política de cambios**.
   - Quita el campo y cálculo de **IVA**.
   - Agrega los campos de **RUC** y **Teléfono** en la cabecera/datos de la factura.
