# Reglas Globales del Proyecto POS (Ferretería El Cabo)

## 1. Ahorro de Tokens y Archivos Ignorados
- **NO leas, indexes, listes ni busques** dentro de las siguientes rutas bajo ninguna circunstancia, salvo petición explícita:
  - `node_modules/`, `.git/`, `dist/`, `build/`, `.vercel/`, `coverage/`
  - `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`
  - Archivos `.log`, `.zip`, `.diff`, `.map` y minificados (`*.min.js`, `*.min.css`)
  - Archivos de entorno con credenciales (`.env`, `.env.local`, `.env.production`)
- Lee únicamente los archivos específicos del módulo en el que estamos trabajando; evita escanear todo el repositorio.
- Al editar código, modifica o muestra solo las secciones necesarias sin reescribir archivos completos que no cambiaron.

## 2. Diseño, Tipografía y Terminología
- **Tipografía Global:** Aumenta ligeramente el tamaño de fuente base (`font-size`) y aplica un peso tipográfico más marcado (`font-weight` medium/semibold según jerarquía) con mayor contraste en tablas, formularios, etiquetas, precios y botones para facilitar la lectura rápida en mostrador.
- **Terminología Estricta:** Nunca utilices la palabra "Dpto" ni "Departamento" en ninguna vista, etiqueta, filtro o columna; reemplázala siempre por **"Categoría"**.

## 3. Arquitectura y Preservación
- Respeta la estructura actual del proyecto, los modelos de datos, endpoints y lógica existente sin romper funcionalidades previas.
- Modifica únicamente los archivos necesarios para el módulo solicitado en el prompt actual; no refactorices código no relacionado.

## 4. Control de Ejecución y Validación
- **NO abras navegadores integrados ni herramientas de vista previa web** para hacer inspecciones visuales automáticas; las pruebas de interfaz se hacen manualmente.
- **NO ejecutes `npm run build` ni servidores de desarrollo** tras cada edición pequeña; aplica todos los cambios solicitados primero y deja que el usuario valide en su terminal.
- Si encuentras errores de tipado en los archivos que acabas de editar, corrígelos antes de finalizar el turno sin leer archivos ajenos al módulo.