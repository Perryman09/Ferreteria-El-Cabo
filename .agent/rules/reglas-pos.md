# Reglas Globales del Proyecto POS (Google Antigravity)

## 1. Diseño, Tipografía y Terminología
- **Tipografía Global:** Aumenta ligeramente el tamaño de fuente base (`font-size`) y aplica un peso tipográfico más marcado (`font-weight` medium/semibold según jerarquía) con mayor contraste en tablas, formularios, etiquetas, precios y botones para facilitar la lectura rápida en mostrador.
- **Terminología Estricta:** Nunca utilices la palabra "Dpto" ni "Departamento" en ninguna vista, etiqueta, filtro o columna; reemplázala siempre por **"Categoría"**.

## 2. Arquitectura y Preservación
- Respeta la estructura actual del proyecto, los modelos de datos, endpoints y lógica existente sin romper funcionalidades previas.
- Modifica únicamente los archivos necesarios para el módulo solicitado en el prompt actual; no refactorices código no relacionado.

## 3. Control de Consumo de Tokens y Ejecución
- **NO abras el navegador integrado (Browser Subagent)** ni realices inspecciones visuales automáticas; las pruebas de interfaz se hacen manualmente.
- **NO ejecutes `npm run build` ni servidores de desarrollo** tras cada edición pequeña; aplica todos los cambios solicitados primero y deja que el usuario valide en su terminal.
- Si encuentras errores de tipado en los archivos que acabas de editar, corrígelos antes de finalizar el turno sin leer archivos ajenos al módulo.
