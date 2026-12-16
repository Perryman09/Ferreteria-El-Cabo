# Módulo 5: Ventas, Compras, Terceros (Proveedores/Clientes) y Usuarios

Implementa y completa los siguientes módulos y vistas del sistema:

1. **Submódulos de Ventas:**
   - **Historial de Ventas:** Agrega una **barra de búsqueda** (por número de factura, cliente o producto) y **filtros** (por rango de fechas, estado, método de pago).
   - **Cotizaciones:** Agrega la vista de listado de cotizaciones con un botón principal destacado de **"Agregar Cotización"** dentro de la sección, permitiendo crear cotizaciones con selección de cliente, productos, precios y convertirlas o imprimirlas.
   - **Devoluciones:** Agrega una **barra de búsqueda** y **filtros** por fecha/factura, además del flujo para registrar devoluciones vinculadas a ventas.
   - **Agregar Venta:** Asegúrate de que esta opción del menú lateral dirija correctamente al flujo de creación de venta.

2. **Módulo de Compras (Nuevo en Barra Lateral):**
   - Crea el módulo completo de **Compras** con toda su lógica de negocio:
     - Listado e historial de compras con búsqueda y filtros.
     - Formulario para registrar nueva compra seleccionando **Proveedor**, número de factura/referencia, fecha y productos.
     - Al guardar una compra, **incrementa automáticamente el stock** de los productos comprados y actualiza su costo si aplica.

3. **Directorio de Terceros (Desplegable en Barra Lateral):**
   - **Proveedores:** CRUD completo para registrar, editar, listar y buscar proveedores (nombre/empresa, RUC, teléfono, contacto, dirección).
   - **Clientes:** CRUD completo para administrar la base de datos de clientes (nombre, RUC/cédula, teléfono, dirección, historial).

4. **Gestión de Usuarios (Nuevo en Barra Lateral):**
   - Crea la vista de **Gestión de Usuarios** para listar, crear, editar y activar/desactivar usuarios del sistema, asignando nombre, usuario/correo, contraseña y rol/permisos (ej. Administrador, Cajero, Vendedor).
