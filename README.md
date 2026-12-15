# Ferretería El Cabo: Sistema POS, Caja CAJA 3 e Inventario

Sistema web Serverless construido con **React 18 + TypeScript estricto + Vite + Tailwind CSS**, conectado directamente a **Supabase (PostgreSQL + Auth + RLS + PL/pgSQL RPC)** y preparado para despliegue estático en **Vercel**.

## Requisitos de entorno

1. Cree un proyecto en Supabase y ejecute el archivo completo `supabase/schema.sql` en el **SQL Editor**.
2. Copie `.env.example` a `.env.local` y complete:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
3. El primer usuario registrado en la pantalla de acceso se activa automáticamente con el rol `admin`. Los siguientes usuarios quedan pendientes hasta que un administrador los habilite en **Configuración y Roles**.
4. Si aún no ha configurado las variables de Supabase, puede evaluar todos los módulos en el navegador mediante el botón **Operar en modo local del navegador (IndexedDB)**.

## Comandos

```bash
npm install
npm run dev
npm run typecheck
npm test
npm run build
```

## Despliegue en Vercel

Importe el repositorio en Vercel con `vercel.json` incluido en la raíz y configure `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` en **Project Settings > Environment Variables**.

## Periféricos en mostrador

- **Lector 3nStar HID:** configure sufijo `Enter` automático. El hook `useGlobalBarcodeScanner` intercepta ráfagas rápidas desde cualquier pantalla sin alterar la escritura manual en formularios.
- **Impresora térmica 3nStar RPT004 (80 mm):** el recibo se aísla fuera de `#root` con `@page { size: 80mm auto; margin: 0mm; }`, ancho útil `74 mm`, color `#000000` puro y avance inferior de `24 mm` para la cuchilla.
- **Gaveta de efectivo CAJA 3 (RJ11 Pin 2 / Pin 5):** configure el canal **Web Serial API** o **QZ Tray** desde el botón **3nStar** de la cabecera. El pulso binario ESC/POS se dispara al confirmar cobros en efectivo y con `Alt + G` (apertura manual auditada).
