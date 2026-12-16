import { useEffect, useState } from 'react';
import { LockOpen, X } from 'lucide-react';
import { kickCashDrawer, type DrawerPin } from '@/services/hardwareService';
import { logManualDrawerOpen } from '@/services/posBackend';

interface ManualDrawerModalProps {
  open: boolean;
  registerId: string;
  registerName: string;
  drawerPin: DrawerPin;
  onClose: () => void;
  onOpened: (message: string) => void;
}

export function ManualDrawerModal({
  open,
  registerId,
  registerName,
  drawerPin,
  onClose,
  onOpened,
}: ManualDrawerModalProps) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setReason('');
    setError(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      setError('Indique el motivo de la apertura manual.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await logManualDrawerOpen(registerId, reason.trim());
      const res = await kickCashDrawer(drawerPin);
      onOpened(
        res.ok
          ? `Pulso enviado a CAJA 3 (${res.transport}, ${res.elapsedMs} ms). Evento registrado en auditoría.`
          : `Apertura auditada en bitácora. Aviso de hardware: ${res.message ?? 'sin respuesta'}`,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="no-print modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Apertura manual auditada de gaveta CAJA 3"
    >
      <form onSubmit={handleSubmit} className="modal-panel w-full max-w-md p-6">
        <div className="mb-4 flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-2.5">
            <LockOpen size={20} />
            <div>
              <h2 className="text-lg font-bold" style={{ color: 'var(--ink)' }}>
                Abrir gaveta CAJA 3 (Alt + G)
              </h2>
              <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                {registerName} · Pin RJ11 #{drawerPin} · Acción registrada en bitácora
              </p>
            </div>
          </div>
          <button type="button" className="btn font-semibold" onClick={onClose} aria-label="Cerrar">
            <X size={17} />
          </button>
        </div>

        {error && (
          <div
            className="mb-3.5 rounded-lg border px-3.5 py-2.5 text-sm font-semibold"
            style={{ backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}
            role="alert"
          >
            {error}
          </div>
        )}

        <label className="mb-1.5 block text-sm font-semibold" style={{ color: 'var(--ink)' }}>
          Motivo obligatorio *
        </label>
        <input
          required
          autoFocus
          className="field-input mb-4 text-sm font-medium"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Ej. Cambio de billete de C$ 500 o verificación de sencillo"
        />

        <div className="flex justify-end gap-2.5">
          <button type="button" className="btn text-sm font-semibold" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" disabled={busy} className="btn btn-primary text-sm font-semibold">
            {busy ? 'Enviando pulso...' : 'Registrar y abrir CAJA 3'}
          </button>
        </div>
      </form>
    </div>
  );
}
