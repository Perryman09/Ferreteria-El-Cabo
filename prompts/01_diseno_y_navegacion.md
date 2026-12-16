# Módulo 1: Diseño Global, Barra Superior y Barra Lateral

Aplica los siguientes cambios de interfaz global y navegación en los archivos etiquetados, respetando el estilo y arquitectura actual:

1. **Tipografía Global Más Grande y Resaltada:**
   - Aumenta ligeramente el tamaño de fuente base (`font-size`) en toda la aplicación.
   - Aplica un peso tipográfico más marcado (`font-weight` medium/semibold) y mejor contraste en textos generales, etiquetas, inputs, encabezados de tabla, celdas y botones para que toda la información sea más legible.

2. **Barra de Navegación Superior (Top Navbar):**
   - Agrega una barra superior visible en todo el sistema que muestre:
     - El **nombre del usuario** autenticado actualmente.
     - La **fecha de hoy** formateada de forma clara y legible.
     - Un botón destacado que diga **"Nueva Venta"** que redirija directamente al módulo de **Punto de Venta**.

3. **Reestructuración de la Barra Lateral Izquierda (Sidebar):**
   - Configura menús desplegables con flecha (acordeón) para organizar los módulos en el siguiente orden exacto:
     1. **Dashboard Ejecutivo**
     2. **Punto de Venta**
     3. **Ventas** *(renombra la opción anterior "Factura y devolución" a **"Ventas"** y hazla desplegable con flecha)*:
        - **Historial de Ventas**
        - **Cotizaciones**
        - **Devoluciones**
        - **Agregar Venta**
     4. **Catálogo de Productos** *(desplegable con flecha)*:
        - **Productos**
        - **Marca**
        - **Categoría**
        - **Unidades**
     5. **Compras** *(nueva opción en la barra lateral)*
     6. **Terceros / Directorio** *(desplegable con flecha)*:
        - **Proveedores**
        - **Clientes**
     7. **Control de Caja**
     8. **Gestión de Usuarios** *(nueva opción en la barra lateral)*
   - Si alguna ruta nueva aún no tiene su componente final creado, enlázala correctamente en el enrutador para que no genere errores 404.
