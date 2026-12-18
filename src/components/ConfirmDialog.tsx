import { useEffect, useState } from 'react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: React.ReactNode;
  confirmLabel?: string;
  /** Texto del botón seguro (cierra sin hacer nada). */
  cancelLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/* ── Confirmación con promesa (reemplaza window.confirm) ── */
interface AskOptions {
  title: string;
  message: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
}
let pushAsk: ((o: AskOptions & { resolve: (ok: boolean) => void }) => void) | null = null;

/** Muestra el modal del sistema y resuelve true si el usuario confirma. */
export function askConfirm(options: AskOptions): Promise<boolean> {
  return new Promise((resolve) => {
    if (!pushAsk) {
      resolve(window.confirm(typeof options.message === 'string' ? options.message : options.title));
      return;
    }
    pushAsk({ ...options, resolve });
  });
}

/** Se monta una vez (AppShell) para atender askConfirm desde cualquier pantalla. */
export function ConfirmHost() {
  const [req, setReq] = useState<(AskOptions & { resolve: (ok: boolean) => void }) | null>(null);
  useEffect(() => {
    pushAsk = (o) => setReq(o);
    return () => {
      pushAsk = null;
    };
  }, []);
  const close = (ok: boolean) => {
    req?.resolve(ok);
    setReq(null);
  };
  return (
    <ConfirmDialog
      open={Boolean(req)}
      title={req?.title ?? ''}
      message={req?.message ?? ''}
      confirmLabel={req?.confirmLabel ?? 'Confirmar'}
      cancelLabel={req?.cancelLabel ?? 'Volver'}
      onConfirm={() => close(true)}
      onCancel={() => close(false)}
    />
  );
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Eliminar',
  cancelLabel = 'Cancelar',
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    <div
      className="no-print modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-3"
      role="alertdialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        // Clic fuera del cuadro = volver (como Escape)
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="modal-panel w-full max-w-md p-5">
        <h2 className="text-lg font-bold">{title}</h2>
        <div className="mt-2 text-base font-medium" style={{ color: 'var(--ink-muted)' }}>
          {message}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn font-bold" onClick={onCancel} disabled={busy} autoFocus>
            {cancelLabel}
          </button>
          <button type="button" className="btn btn-danger" onClick={onConfirm} disabled={busy}>
            {busy ? 'Procesando...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
