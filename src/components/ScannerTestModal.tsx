import { useEffect, useRef, useState } from 'react';
import { ScanLine, X } from 'lucide-react';
import { useApp } from '@/context/AppContext';

/** Evento global para abrir el panel desde cualquier pantalla (Configuración o Ctrl+Alt+B). */
export const OPEN_SCANNER_TEST_EVENT = 'open-scanner-test';

interface KeyLog {
  key: string;
  delta: number;
}

interface Result {
  text: string;
  keys: KeyLog[];
  avg: number;
  max: number;
  terminator: string;
}

// Mismos límites que el escáner global (useGlobalBarcodeScanner)
const MAX_INTER_KEY_MS = 80;
const MAX_AVG_KEY_MS = 50;

/** Panel «Probar escáner»: muestra exactamente qué manda el lector y qué producto encuentra el sistema. */
export function ScannerTestModal() {
  const { searchIndex } = useApp();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const keysRef = useRef<KeyLog[]>([]);
  const lastRef = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const show = () => {
      setResult(null);
      keysRef.current = [];
      lastRef.current = null;
      setOpen(true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        show();
      }
    };
    window.addEventListener(OPEN_SCANNER_TEST_EVENT, show);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener(OPEN_SCANNER_TEST_EVENT, show);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 30);
  }, [open]);

  if (!open) return null;

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const now = performance.now();
    const delta = lastRef.current === null ? 0 : Math.round(now - lastRef.current);
    lastRef.current = now;
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      const keys = keysRef.current;
      const deltas = keys.slice(1).map((k) => k.delta);
      setResult({
        text: e.currentTarget.value,
        keys,
        avg: deltas.length ? Math.round(deltas.reduce((a, b) => a + b, 0) / deltas.length) : 0,
        max: deltas.length ? Math.max(...deltas) : 0,
        terminator: e.key,
      });
      keysRef.current = [];
      lastRef.current = null;
      e.currentTarget.value = '';
      return;
    }
    keysRef.current.push({ key: e.key, delta });
  };

  const hit = result ? searchIndex.findByBarcode(result.text) : null;
  const fastEnough = result ? result.max <= MAX_INTER_KEY_MS && result.avg <= MAX_AVG_KEY_MS : false;
  const shown = (c: string) => (c === ' ' ? '␠' : c.length === 1 && c.charCodeAt(0) < 32 ? `\\x${c.charCodeAt(0).toString(16)}` : c);

  return (
    <div className="modal-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="modal-panel w-full max-w-2xl space-y-4 p-5">
        <div className="flex items-center justify-between">
          <h2 className="inline-flex items-center gap-2 text-lg font-bold">
            <ScanLine size={20} /> Probar escáner
          </h2>
          <button type="button" className="btn min-h-0 px-2 py-1" onClick={() => setOpen(false)} aria-label="Cerrar">
            <X size={16} />
          </button>
        </div>
        <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
          Escanee un producto con el cursor en este campo. Se muestra exactamente lo que manda el lector y qué producto
          encuentra el sistema.
        </p>
        <input
          ref={inputRef}
          className="field-input text-lg font-bold"
          placeholder="Escanee aquí…"
          data-scan-isolated="true"
          data-barcode-passthrough="true"
          onKeyDown={onKeyDown}
          autoComplete="off"
        />
        {result && (
          <div className="space-y-3 text-sm">
            <div>
              <div className="font-bold">Texto recibido</div>
              <div className="mt-1 flex flex-wrap gap-1 font-mono">
                {[...result.text].map((c, i) => (
                  <span key={i} className="rounded border px-1.5 py-0.5" style={{ borderColor: 'var(--border)' }} title={`Código ${c.charCodeAt(0)}`}>
                    {shown(c)}
                    <span className="ml-1 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                      {c.charCodeAt(0)}
                    </span>
                  </span>
                ))}
                {result.text.length === 0 && <span>(vacío)</span>}
              </div>
              <div className="mt-1 font-medium" style={{ color: 'var(--ink-muted)' }}>
                {result.text.length} caracteres · terminó con {result.terminator} · teclas: {result.keys.map((k) => k.key).join(' ')}
              </div>
            </div>
            <div>
              <div className="font-bold">Velocidad</div>
              <div className="font-medium">
                Promedio {result.avg} ms entre teclas · máximo {result.max} ms ·{' '}
                {fastEnough ? (
                  <span style={{ color: 'var(--ok-ink)' }}>el sistema lo reconoce como escáner</span>
                ) : (
                  <span style={{ color: 'var(--danger-ink)' }}>
                    demasiado lento: fuera de un buscador el sistema no lo toma como escaneo (límite {MAX_INTER_KEY_MS} ms)
                  </span>
                )}
              </div>
            </div>
            <div>
              <div className="font-bold">Producto encontrado</div>
              {hit ? (
                <div className="font-semibold" style={{ color: 'var(--ok-ink)' }}>
                  {hit.item.product.name}
                  {hit.presentation ? ` · ${hit.presentation.name}` : ''} · SKU {hit.item.product.sku || '—'} · Código{' '}
                  {(hit.presentation?.barcode ?? hit.item.product.barcode) || '—'}
                </div>
              ) : (
                <div className="font-semibold" style={{ color: 'var(--danger-ink)' }}>
                  Ningún producto activo tiene este código (se probó exacto, sin ceros a la izquierda, por SKU y solo letras y
                  números). Revise que el código esté guardado en el producto.
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
