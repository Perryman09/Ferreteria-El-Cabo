import { useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface LargeModalProps {
  open: boolean;
  title: ReactNode;
  subtitle?: ReactNode;
  /** Botones de acción en la cabecera. */
  actions?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  maxWidth?: string;
  'aria-label'?: string;
}

/** Modal grande reutilizable (detalle de venta, cliente, proveedor, producto…). */
export function LargeModal({
  open,
  title,
  subtitle,
  actions,
  onClose,
  children,
  footer,
  maxWidth = 'max-w-6xl',
  'aria-label': ariaLabel,
}: LargeModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="no-print modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-3"
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel ?? (typeof title === 'string' ? title : undefined)}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`modal-panel flex max-h-[94vh] w-full ${maxWidth} flex-col overflow-hidden`}>
        <div className="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4" style={{ borderColor: 'var(--divider)' }}>
          <div className="min-w-0">
            <h2 className="text-2xl font-bold leading-tight">{title}</h2>
            {subtitle && (
              <div className="mt-1 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                {subtitle}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {actions}
            <button type="button" className="btn" onClick={onClose} aria-label="Cerrar">
              <X size={16} />
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t px-5 py-3" style={{ borderColor: 'var(--divider)' }}>
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

/** Celda de dato con etiqueta para los modales de detalle. */
export function InfoCell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border p-3" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface)' }}>
      <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--ink-muted)' }}>
        {label}
      </div>
      <div className="mt-1 text-base font-semibold break-words">{children}</div>
    </div>
  );
}
