# Dirección Visual: Ferretería El Cabo (Draft Without Direction)

Estado: **draft without direction** (R-37). El propietario indicó que compartirá el logotipo y los colores oficiales de la ferretería; este archivo define las variables CSS base para sustituirlos sin reescribir componentes.

Design Read: Aplicación operativa de mostrador y bodega para cajeros, bodegueros y administradores ferreteros, en lenguaje industrial sobrio de alto contraste, dial `ENERGY 1 / RHYTHM 1 / MOTION 1`.

## Dials declarados

- `ENERGY: 1` (Calmo, centrado en lectura rápida de precios, existencias y vuelto).
- `RHYTHM: 1` (Retícula uniforme y predecible para operación con teclado en mostrador).
- `MOTION: 1` (Solo estados `:hover` y `:focus-visible`, sin animaciones en bucle).

## Decisiones documentadas en una línea (R-31 y Purpose-Gate)

- **Paleta y acento (`#9A3412` claro / `#B43B0A` oscuro, R-01, R-29):** Un solo acento terracota hierro marca exclusivamente la acción primaria de cada pantalla y supera contraste AA (`7.31:1` y `5.88:1` con texto blanco).
- **Tema claro y oscuro (`R-21`, `R-34`):** Ambos temas están habilitados mediante selector persistente porque el sistema se usa tanto en mostradores iluminados como en turnos nocturnos o bodegas.
- **Tipografía (`Segoe UI`, `system-ui`, `Arial`, R-06):** Fuente del sistema sin descarga externa para renderizar cifras tabulares en menos de `150 ms` y mantener coincidencia visual con el ticket térmico `Arial` de `80 mm` en negro puro `#000000`.
- **Distribución espacial (`65% / 35%` en POS, R-05):** El modo foco oculta la barra lateral para dedicar `65%` al buscador/carrito y `35%` al cobro/monedas sin desplazamiento horizontal desde `1366 x 768 px`.
- **Espaciado compacto en mostrador y táctil en móvil (`R-03`, `R-05`):** Altura densa de `40 px` en escritorio para ver más renglones sin desplazar y `44 px` mínimos en pantallas menores a `768 px` para pulsación con pulgar.
- **Bordes y radios (`4 px`, R-11, R-25):** Radio único corto de `4 px` y borde `#73716A` / `#8A8880` (`>= 4.8:1`) para delimitar campos en monitores con brillo alto sin formas tipo píldora.
- **Sombras (`R-12`):** Sin sombras en tarjetas de página; `shadow-sm` se reserva únicamente a notificaciones flotantes y a la hoja de papel térmico en vista previa para separarla del fondo gris.
- **Iconografía (`lucide-react`, R-04):** Requerida explícitamente por la especificación técnica del cliente; cada icono acompaña una etiqueta textual concreta de mostrador o inventario, sin glifos decorativos de IA.
- **Logotipo (`[LOGO]`, R-23):** Marcador textual explícito hasta recibir el activo gráfico oficial de Ferretería El Cabo.
