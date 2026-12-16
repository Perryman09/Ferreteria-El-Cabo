# Guía Rápida de Ejecución en Google Antigravity (Ahorro Máximo de Tokens)

Extrae el contenido de este ZIP directamente en la **raíz de tu proyecto POS** para que quede así:

```text
tu-proyecto-pos/
├── .agent/
│   └── rules/
│       └── reglas-pos.md   <-- Antigravity la lee automáticamente en cada chat
└── prompts/
    ├── 01_diseno_y_navegacion.md
    ├── 02_catalogo_productos.md
    ├── 03_punto_de_venta.md
    ├── 04_control_de_caja.md
    ├── 05_ventas_compras_usuarios.md
    └── 06_dashboard_ejecutivo.md
```

*(Opcional: agrega `.agent/` y `prompts/` a tu `.gitignore` si no deseas subirlos a GitHub).*

---

## Orden Recomendado y Configuración por Módulo

Abre un **chat nuevo (`+`)** por cada archivo para evitar que el historial acumulado dispare los tokens:

| Orden | Archivo de Prompt | Modo Antigravity | Modelo Sugerido | Archivos a etiquetar con `@` |
| :--- | :--- | :--- | :--- | :--- |
| **1** | `01_diseno_y_navegacion.md` | **Fast** | Flash / Sonnet | `@App.tsx` `@Layout` `@Sidebar` `@Navbar` `@index.css` |
| **2** | `02_catalogo_productos.md` | **Planning** | Pro / Opus | `@Catalogo` `@Productos` `@Categorias` `@Marcas` |
| **3** | `03_punto_de_venta.md` | **Planning** | Pro / Opus | `@PuntoVenta` `@POS` `@ModalCobro` `@Factura` |
| **4** | `04_control_de_caja.md` | **Planning** | Pro / Opus | `@Caja` `@ControlCaja` `@Arqueo` |
| **5** | `05_ventas_compras_usuarios.md` | **Planning** | Pro / Opus | `@Ventas` `@Cotizaciones` `@Compras` `@Clientes` `@Proveedores` `@Usuarios` |
| **6** | `06_dashboard_ejecutivo.md` | **Fast** | Flash / Sonnet | `@Dashboard` `@Reportes` |

### Flujo de Trabajo en Cada Paso
1. Abre un chat limpio en Antigravity y selecciona el **Modo** y **Modelo** de la tabla.
2. Escribe `@` y selecciona los componentes exactos de ese módulo.
3. Copia y pega el contenido del archivo `.md` correspondiente.
4. Al terminar el agente, prueba en tu terminal (`npm run dev`).
5. Haz `git add . && git commit -m "feat: modulo X"` antes de pasar al siguiente chat.
