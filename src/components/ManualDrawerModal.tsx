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
      className="no-print fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(15, 15, 15, 0.65)' }}
      role="dialog"
      aria-modal="true"
      aria-label="Apertura manual auditada de gaveta CAJA 3"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded border p-4"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="mb-3 flex items-center justify-between border-b pb-2" style={{ borderColor: 'var(--divider)' }}>
          <div className="flex items-center gap-2">
            <LockOpen size={18} />
            <div>
              <h2 className="text-base font-bold">Abrir gaveta CAJA 3 (Alt + G)</h2>
              <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                {registerName} · Pin RJ11 #{drawerPin} · Acción registrada en bitácora
              </p>
            </div>
          </div>
          <button type="button" className="btn" onClick={onClose} aria-label="Cerrar">
            <X size={16} />
          </button>
        </div>

        {error && (
          <div
            className="mb-3 rounded border px-3 py-2 text-xs font-semibold"
            style={{ backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}
            role="alert"
          >
            {error}
          </div>
        )}

        <label className="mb-1 block text-xs font-semibold">Motivo obligatorio *</label>
        <input
          required
          autoFocus
          className="field-input mb-4"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Ej. Cambio de billete de C$ 500 o verificación de sencillo"
        />

        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" disabled={busy} className="btn btn-primary">
            {busy ? 'Enviando pulso...' : 'Registrar y abrir CAJA 3'}
          </button>
        </div>
      </form>
    </div>
  );
}
