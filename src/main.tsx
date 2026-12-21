import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';
import { installNumericInputGuard } from './lib/numericInputGuard';
import { initAppTheme } from './lib/appTheme';

// Tema y tipografía guardados en este equipo, antes de pintar la app
initAppTheme();
installNumericInputGuard();

// Service worker (solo en producción): permite instalar el sistema como aplicación.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
