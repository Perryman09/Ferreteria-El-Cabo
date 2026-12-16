# Módulo 2: Catálogo de Productos, Marcas, Categorías y Unidades

Implementa la actualización completa del módulo de **Catálogo de Productos** y sus subsecciones:

1. **Submódulos del Catálogo (CRUD completo para cada uno):**
   - **Marca:** Vista/sección dedicada para registrar y gestionar marcas con toda su información (nombre, descripción/detalle, estado, etc.).
   - **Categoría:** Vista/sección dedicada para crear, editar y listar categorías (asegurando que no exista ninguna referencia a "Dpto").
   - **Unidades:** Vista/sección dedicada para crear y gestionar unidades de medida indicando: **nombre de la unidad**, **abreviatura** (ej. `und`, `kg`, `lb`, `mts`) y si **admite o no decimales** (booleano/switch).

2. **Vista Principal de Productos y Detección por Código de Barras:**
   - Agrega un botón grande y bien marcado que diga **"Agregar Nuevo Producto"**.
   - **Formulario en Vista Completa (NO Modal):** Al hacer clic en "Agregar Nuevo Producto", **no abras un modal**; renderiza el formulario en una **vista completa** dentro del área principal con todos los campos necesarios del producto, incluyendo **Precio 1, Precio 2 y Precio 3** (además de código de barras, nombre, descripción, categoría, marca, unidad, costo, stock inicial, stock mínimo, etc.).
   - **Lógica de Escaneo de Código de Barras en Catálogo:**
     - Al escanear o ingresar un código de barras en el buscador/escáner del catálogo:
       - Si el producto **ya está registrado**, abre directamente el **modal grande de descripción del producto**.
       - Si el producto **no existe**, redirige automáticamente a la vista completa de **Agregar Nuevo Producto** con el código de barras ya prellenado.

3. **Modal Grande de Descripción y Ajuste de Existencias:**
   - Al ver la información de un producto, abre un **modal grande** donde todos los datos del producto se muestren completos y en tamaño amplio.
   - Dentro de este modal incluye:
     - Botón para **Editar Producto**.
     - Botón **"Ajustar Existencias"**, que despliegue/habilite dos botones claros: **Entrada de inventario** y **Salida de inventario**, acompañados de un campo de **cantidad** (respetando si la unidad admite decimales) y un campo obligatorio de **Motivo**, actualizando el stock en la base de datos y registrando el movimiento.

4. **Importación Masiva de Productos:**
   - Agrega un botón **"Importar Productos"** que abra un **modal grande** explicando detalladamente la estructura y columnas obligatorias/opcionales que debe llevar el archivo (Excel/CSV) para importar productos correctamente, junto con el selector para cargar el archivo y procesar la importación.

5. **Tabla de Productos Mejorada:**
   - Distribuye toda la información del producto de manera ordenada y legible a lo ancho de toda la tabla (código, nombre, categoría, marca, unidad, Precio 1, Precio 2, Precio 3, stock y acciones).
   - **Ordenamiento por Columnas:** Permite hacer clic en los encabezados de columna aplicables (por ejemplo: **Stock**, Precios, Nombre, Categoría, Marca) para ordenar dinámicamente de **mayor a menor o viceversa** (ascendente / descendente) con indicador visual de orden.
   - **Columna Acciones:** Incluye botones directos para:
     - **Ver detalle** (abre el modal grande).
     - **Editar producto**.
     - **Ajustar existencias** (entrada/salida con motivo).
     - **Eliminar producto** (con confirmación previa).
