import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Smartphone, X } from 'lucide-react';
import { encode } from 'uqr';
import { useApp } from '@/context/AppContext';
import { isSupabaseConfigured } from '@/lib/supabase';
import { buildLinkUrl, newLinkId } from '@/lib/cameraScan';
import { getPcLink, receiveScans, setPcLink, type ScanOutcome } from '@/services/phoneScanLink';

/** Evento global para abrir «Vincular celular» (botón en Configuración). */
export const OPEN_PHONE_LINK_EVENT = 'open-phone-link';

/** Lado PC del escáner del celular: recibe los códigos en cualquier pantalla y muestra el QR para vincular. */
export function PhoneLinkHost({ onScan }: { onScan: (code: string) => ScanOutcome }) {
  const { notify } = useApp();
  const [linkId, setLinkId] = useState<string | null>(getPcLink);
  const [open, setOpen] = useState(false);
  const [phoneSeen, setPhoneSeen] = useState(false);
  const [online, setOnline] = useState(false);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    const show = () => {
      if (!isSupabaseConfigured) {
        notify('No se puede vincular el celular: a esta copia del sistema le falta la configuración de Supabase.', 'warn');
        return;
      }
      setLinkId((prev) => {
        const id = prev ?? newLinkId();
        setPcLink(id);
        return id;
      });
      setOpen(true);
    };
    window.addEventListener(OPEN_PHONE_LINK_EVENT, show);
    return () => window.removeEventListener(OPEN_PHONE_LINK_EVENT, show);
  }, [notify]);

  useEffect(() => {
    if (!linkId || !isSupabaseConfigured) return;
    setPhoneSeen(false);
    setOnline(false);
    return receiveScans(linkId, (code) => onScanRef.current(code), () => setPhoneSeen(true), setOnline);
  }, [linkId]);

  const qr = useMemo(() => {
    if (!linkId) return null;
    const { data, size } = encode(buildLinkUrl(window.location.origin, linkId), { ecc: 'M', border: 3 });
    const path = data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('');
    return { path, size };
  }, [linkId]);

  if (!open || !qr) return null;

  return (
    <div className="no-print modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Vincular celular">
      <div className="modal-panel max-h-full w-full max-w-md space-y-4 overflow-y-auto p-5">
        <div className="flex items-center justify-between">
          <h2 className="inline-flex items-center gap-2 text-lg font-bold">
            <Smartphone size={20} /> Vincular celular
          </h2>
          <button type="button" className="btn min-h-0 px-2 py-1" onClick={() => setOpen(false)} aria-label="Cerrar">
            <X size={16} />
          </button>
        </div>
        <ol className="list-decimal space-y-1 pl-5 text-sm font-medium">
          <li>En el celular, abra el sistema con su usuario.</li>
          <li>
            Toque <strong>Escanear</strong> y apunte a este código.
          </li>
          <li>Deje el sistema a la vista en esta PC: lo que escanee aparecerá aquí.</li>
        </ol>
        {/* Siempre negro sobre blanco para que la cámara lo lea también en tema oscuro */}
        <svg
          viewBox={`0 0 ${qr.size} ${qr.size}`}
          className="mx-auto block w-64 max-w-full rounded-lg"
          style={{ backgroundColor: '#ffffff' }}
          shapeRendering="crispEdges"
          role="img"
          aria-label="Código QR para vincular el celular"
        >
          <path d={qr.path} fill="#000000" />
        </svg>
        <div
          className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-bold"
          style={
            phoneSeen
              ? { backgroundColor: 'var(--ok-bg)', borderColor: 'var(--ok-border)', color: 'var(--ok-ink)' }
              : { backgroundColor: 'var(--surface-muted)', borderColor: 'var(--border)' }
          }
          role="status"
        >
          {phoneSeen && <CheckCircle2 size={16} />}
          {phoneSeen
            ? 'Celular vinculado. Ya puede cerrar esta ventana.'
            : online
              ? 'Esperando al celular…'
              : 'Conectando… Revise el internet si no cambia.'}
        </div>
        <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
          La vinculación queda guardada en esta PC y en el celular. Para cortar el acceso de un celular, desvincúlelo.
        </p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className="btn"
            onClick={() => {
              setPcLink(null);
              setLinkId(null);
              setOpen(false);
            }}
          >
            Desvincular
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setOpen(false)}>
            Listo
          </button>
        </div>
      </div>
    </div>
  );
}
