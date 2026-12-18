import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

// El navegador avisa una sola vez que se puede instalar; se guarda aunque la pantalla aún no haya cargado.
let deferred: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    listeners.forEach((fn) => fn());
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    listeners.forEach((fn) => fn());
  });
}

/** Botón «Instalar aplicación»: solo aparece cuando el navegador permite instalar y aún no está instalada. */
export function InstallAppButton() {
  const [canInstall, setCanInstall] = useState(Boolean(deferred));

  useEffect(() => {
    const update = () => setCanInstall(Boolean(deferred));
    listeners.add(update);
    update();
    return () => {
      listeners.delete(update);
    };
  }, []);

  const standalone = typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches;
  if (!canInstall || standalone) return null;

  const install = async () => {
    if (!deferred) return;
    await deferred.prompt();
    await deferred.userChoice.catch(() => undefined);
    deferred = null;
    setCanInstall(false);
  };

  return (
    <button
      type="button"
      className="btn hidden min-h-0 px-3 py-2 text-[13px] font-bold md:inline-flex"
      onClick={() => void install()}
      title="Instalar Ferretería El Cabo como aplicación en este equipo"
    >
      <Download size={16} strokeWidth={2.3} />
      <span>Instalar app</span>
    </button>
  );
}
