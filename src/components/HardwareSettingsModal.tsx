import { useEffect, useState } from 'react';
import { Cpu, Printer, Usb, X } from 'lucide-react';
import {
  getHardwareConfig,
  isWebSerialSupported,
  kickCashDrawer,
  listQzPrinters,
  pairWebSerialPort,
  saveHardwareConfig,
  type DrawerPin,
  type DrawerTransport,
  type HardwareConfig,
} from '@/services/hardwareService';

interface HardwareSettingsModalProps {
  open: boolean;
  onClose: () => void;
}

export function HardwareSettingsModal({ open, onClose }: HardwareSettingsModalProps) {
  const [cfg, setCfg] = useState<HardwareConfig>(() => getHardwareConfig());
  const [printers, setPrinters] = useState<string[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCfg(getHardwareConfig());
    setStatusMsg(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const update = (patch: Partial<HardwareConfig>) => {
    const next = saveHardwareConfig(patch);
    setCfg(next);
  };

  const handlePairSerial = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      await pairWebSerialPort(cfg.baudRate);
      setCfg(getHardwareConfig());
      setStatusMsg('Puerto WebSerial vinculado para 3nStar RPT004 / CAJA 3.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleFindQz = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const list = await listQzPrinters();
      setPrinters(list);
      setStatusMsg(list.length > 0 ? `${list.length} impresora(s) detectadas en QZ Tray.` : 'QZ Tray activo sin impresoras.');
    } catch (err) {
      setStatusMsg(`No se pudo conectar a QZ Tray: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleTestPulse = async () => {
    setBusy(true);
    setStatusMsg(null);
    const res = await kickCashDrawer(cfg.pin);
    setBusy(false);
    setStatusMsg(
      res.ok
        ? `Pulso ESC/POS enviado por ${res.transport} (Pin ${cfg.pin}) en ${res.elapsedMs} ms.`
        : `Aviso: ${res.message ?? 'falló el disparo'}`,
    );
  };

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(15, 15, 15, 0.65)' }}
      role="dialog"
      aria-modal="true"
      aria-label="Configuración de periféricos 3nStar y CAJA 3"
    >
      <div
        className="w-full max-w-lg rounded border p-4"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="mb-3 flex items-center justify-between border-b pb-2" style={{ borderColor: 'var(--divider)' }}>
          <div className="flex items-center gap-2">
            <Cpu size={18} />
            <div>
              <h2 className="text-base font-bold">Periféricos de mostrador (3nStar + CAJA 3)</h2>
              <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                Impresora térmica 3nStar RPT004 (80 mm) y pulso RJ11 ESC/POS
              </p>
            </div>
          </div>
          <button type="button" className="btn" onClick={onClose} aria-label="Cerrar">
            <X size={16} />
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-semibold">Canal de disparo para gaveta CAJA 3</label>
            <select
              className="field-input"
              value={cfg.transport}
              onChange={(e) => update({ transport: e.target.value as DrawerTransport })}
            >
              <option value="none">Sin disparo directo (solo impresión de navegador)</option>
              <option value="webserial">Web Serial API (USB/COM directo a 3nStar)</option>
              <option value="qz">QZ Tray (servicio local para impresora Windows/USB)</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold">Pin RJ11 Drawer Kick</label>
              <select
                className="field-input"
                value={cfg.pin}
                onChange={(e) => update({ pin: Number(e.target.value) as DrawerPin })}
              >
                <option value={2}>Pin 2 (0x00 estándar CAJA 3)</option>
                <option value={5}>Pin 5 (0x01 alternativo)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Velocidad serial (baudios)</label>
              <select
                className="field-input"
                value={cfg.baudRate}
                onChange={(e) => update({ baudRate: Number(e.target.value) as HardwareConfig['baudRate'] })}
              >
                <option value={9600}>9600</option>
                <option value={19200}>19200</option>
                <option value={38400}>38400</option>
                <option value={115200}>115200</option>
              </select>
            </div>
          </div>

          {cfg.transport === 'webserial' && (
            <div className="rounded border p-3" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
              <div className="mb-2 text-xs">
                {isWebSerialSupported()
                  ? 'Vincule el puerto COM/USB de la impresora 3nStar RPT004 para enviar el comando binario ESC p.'
                  : 'Este navegador no expone navigator.serial. Use Chrome/Edge o cambie al canal QZ Tray.'}
              </div>
              <button
                type="button"
                disabled={!isWebSerialSupported() || busy}
                className="btn"
                onClick={handlePairSerial}
              >
                <Usb size={15} /> Vincular puerto serial
              </button>
            </div>
          )}

          {cfg.transport === 'qz' && (
            <div className="space-y-2 rounded border p-3" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
              <label className="block text-xs font-semibold">Nombre de impresora en Windows / CUPS</label>
              <div className="flex gap-2">
                <input
                  className="field-input"
                  value={cfg.qzPrinterName}
                  onChange={(e) => update({ qzPrinterName: e.target.value })}
                  placeholder="3nStar RPT004"
                />
                <button type="button" disabled={busy} className="btn" onClick={handleFindQz}>
                  <Printer size={15} /> Buscar
                </button>
              </div>
              {printers.length > 0 && (
                <select
                  className="field-input"
                  value={cfg.qzPrinterName}
                  onChange={(e) => update({ qzPrinterName: e.target.value })}
                >
                  {printers.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          <label className="flex items-center gap-2 text-xs font-semibold">
            <input
              type="checkbox"
              checked={cfg.autoPrintReceipt}
              onChange={(e) => update({ autoPrintReceipt: e.target.checked })}
            />
            Abrir diálogo de impresión 80 mm automáticamente al confirmar cobro
          </label>

          {statusMsg && (
            <div
              className="rounded border px-3 py-2 text-xs font-medium"
              style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--border)' }}
            >
              {statusMsg}
            </div>
          )}

          <div className="flex items-center justify-between border-t pt-3" style={{ borderColor: 'var(--divider)' }}>
            <button type="button" disabled={busy} className="btn" onClick={handleTestPulse}>
              Probar pulso ESC/POS
            </button>
            <button type="button" className="btn btn-primary" onClick={onClose}>
              Listo
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
