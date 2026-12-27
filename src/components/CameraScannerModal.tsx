import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Flashlight, MapPin, Monitor, Plus, ScanLine, ShoppingCart, Smartphone, X } from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { ScanConfirmer, parseLinkUrl } from '@/lib/cameraScan';
import { formatMoney, formatQty } from '@/lib/money';
import { computeMarginFromPrice } from '@/lib/pricing';
import { isSupabaseConfigured } from '@/lib/supabase';
import { playNoticeSound } from '@/lib/sounds';
import { setCountedStock } from '@/services/posBackend';
import {
  connectToPc,
  getPhoneLink,
  setPhoneLink,
  type PhoneLinkStatus,
  type PhoneSender,
  type ScanOutcome,
} from '@/services/phoneScanLink';

interface CameraScannerModalProps {
  /** Abrir enviando a la PC (se llegó desde el QR de la PC). */
  startLinked: boolean;
  /** Texto del botón que manda el código a la pantalla actual, o null si no aplica. */
  screenAction: string | null;
  onUseInScreen: (code: string) => ScanOutcome;
  onCreateNew: (code: string) => void;
  onClose: () => void;
}

type Target = 'here' | 'pc';

/** Ancho máximo de la imagen que se analiza: suficiente para un EAN-13 y rápido en el celular. */
const MAX_FRAME_WIDTH = 1280;
const FRAME_PAUSE_MS = 70;

function cameraErrorText(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError') {
    return 'El celular no dio permiso para usar la cámara. En el iPhone: Ajustes › Apps › Safari › Cámara › Permitir. Luego cierre y vuelva a abrir el sistema.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Este equipo no tiene una cámara disponible.';
  if (name === 'NotReadableError') return 'Otra aplicación está usando la cámara. Ciérrela e intente de nuevo.';
  return `No se pudo iniciar la cámara. ${err instanceof Error ? err.message : ''}`.trim();
}

/** Escáner con la cámara del celular: consulta, venta y conteo en el mismo teléfono, o envío a la PC vinculada. */
export function CameraScannerModal({ startLinked, screenAction, onUseInScreen, onCreateNew, onClose }: CameraScannerModalProps) {
  const { searchIndex, addProductToCart, hasPermission, notify, refreshCatalog } = useApp();
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const senderRef = useRef<PhoneSender | null>(null);

  const [linkId, setLinkId] = useState<string | null>(getPhoneLink);
  const [target, setTarget] = useState<Target>(startLinked ? 'pc' : 'here');
  const [linkStatus, setLinkStatus] = useState<PhoneLinkStatus>('connecting');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  // Cambia al volver a la app: iOS apaga la cámara y la conexión cuando queda en segundo plano
  const [resumeKey, setResumeKey] = useState(0);
  const [torch, setTorch] = useState<boolean | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ScanOutcome | null>(null);
  const [counted, setCounted] = useState('');
  const [saving, setSaving] = useState(false);

  const canLink = isSupabaseConfigured;
  const toPc = canLink && target === 'pc';

  const handleCode = async (text: string) => {
    const link = parseLinkUrl(text);
    if (link) {
      if (!canLink) return;
      playNoticeSound('ok');
      setPhoneLink(link);
      setLinkId(link);
      setTarget('pc');
      setCode(null);
      setOutcome(null);
      return;
    }
    if (toPc) {
      if (!senderRef.current) return;
      setCode(text);
      setOutcome(null);
      const result = await senderRef.current.send(text);
      setCode((current) => {
        if (current === text) setOutcome(result);
        return current;
      });
      playNoticeSound(result.ok ? 'ok' : 'warn');
      return;
    }
    // Mientras se guarda un conteo no se cambia de producto
    if (saving) return;
    setCode(text);
    setCounted('');
    playNoticeSound(searchIndex.findByBarcode(text) ? 'ok' : 'warn');
  };
  const handleCodeRef = useRef(handleCode);
  handleCodeRef.current = handleCode;

  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) setResumeKey((k) => k + 1);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  // Cámara y lectura continua
  useEffect(() => {
    let cancelled = false;
    let stream: MediaStream | null = null;
    let timer = 0;
    setCameraError(null);
    setCameraReady(false);
    setTorch(null);

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('La cámara solo funciona al abrir el sistema por su dirección segura (https).');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        const video = videoRef.current;
        if (cancelled || !video) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const track = stream.getVideoTracks()[0];
        trackRef.current = track;
        const caps = track.getCapabilities?.() as { torch?: boolean } | undefined;
        if (caps?.torch) setTorch(false);
        video.srcObject = stream;
        await video.play();
      } catch (err) {
        if (!cancelled) setCameraError(cameraErrorText(err));
        return;
      }

      let reader: typeof import('@/services/barcodeReader');
      try {
        reader = await import('@/services/barcodeReader');
        await reader.prepareReader();
      } catch {
        if (!cancelled) setCameraError('No se pudo cargar el lector de códigos. Revise el internet y vuelva a abrir la cámara.');
        return;
      }
      if (cancelled) return;
      setCameraReady(true);

      const canvas = document.createElement('canvas');
      const g = canvas.getContext('2d', { willReadFrequently: true });
      const confirmer = new ScanConfirmer();
      const tick = async () => {
        const video = videoRef.current;
        if (cancelled || !video || !g) return;
        if (video.readyState >= 2 && video.videoWidth > 0 && video.clientWidth > 0) {
          // Analiza solo lo que se ve en pantalla (el video se recorta con object-cover)
          const scale = Math.max(video.clientWidth / video.videoWidth, video.clientHeight / video.videoHeight);
          const sw = video.clientWidth / scale;
          const sh = video.clientHeight / scale;
          const k = Math.min(1, MAX_FRAME_WIDTH / sw);
          canvas.width = Math.round(sw * k);
          canvas.height = Math.round(sh * k);
          g.drawImage(video, (video.videoWidth - sw) / 2, (video.videoHeight - sh) / 2, sw, sh, 0, 0, canvas.width, canvas.height);
          const text = await reader.readCenterCode(g.getImageData(0, 0, canvas.width, canvas.height)).catch(() => null);
          if (cancelled) return;
          const scanned = confirmer.feed(text, performance.now());
          if (scanned) void handleCodeRef.current(scanned);
        }
        timer = window.setTimeout(() => void tick(), FRAME_PAUSE_MS);
      };
      void tick();
    };
    void start();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      trackRef.current = null;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [resumeKey]);

  // Conexión con la PC vinculada
  useEffect(() => {
    if (!toPc || !linkId) return;
    setLinkStatus('connecting');
    const sender = connectToPc(linkId, setLinkStatus);
    senderRef.current = sender;
    return () => {
      senderRef.current = null;
      sender.close();
    };
  }, [toPc, linkId, resumeKey]);

  const toggleTorch = async () => {
    const next = !torch;
    try {
      await trackRef.current?.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorch(next);
    } catch {
      setTorch(null);
    }
  };

  const changeTarget = (next: Target) => {
    setTarget(next);
    setCode(null);
    setOutcome(null);
  };

  const hit = code && !toPc ? searchIndex.findByBarcode(code) : null;
  const inactive = code && !toPc && !hit ? searchIndex.findInactiveByBarcode(code) : null;
  const product = hit?.item.product;
  const price = product
    ? computeMarginFromPrice(product.cost, hit?.presentation ? hit.presentation.price : product.price, product.is_taxable, product.tax_rate)
        .finalPrice
    : 0;
  const unit = hit?.item.unitAbbr ?? 'und';
  const place = [
    product?.aisle && `Pasillo ${product.aisle}`,
    product?.shelf && `Estante ${product.shelf}`,
    product?.bin && `Gaveta ${product.bin}`,
  ].filter(Boolean);
  const canCount = Boolean(product && !product.is_kit && hasPermission('inventory.adjust'));

  const saveCount = async (e: FormEvent) => {
    e.preventDefault();
    if (!product || saving) return;
    const value = Number(counted.trim().replace(',', '.'));
    if (!counted.trim() || !Number.isFinite(value) || value < 0) {
      notify('Escriba la cantidad que contó.', 'warn');
      return;
    }
    if (!Number.isInteger(value) && !product.allow_fraction && !hit?.item.unitAllowsDecimal) {
      notify('Este producto se cuenta en unidades enteras.', 'warn');
      return;
    }
    setSaving(true);
    try {
      const { before, after } = await setCountedStock(product.id, value);
      setCounted('');
      notify(
        before === after
          ? `${product.name}: el conteo coincide (${formatQty(after)} ${unit}).`
          : `${product.name}: existencia corregida de ${formatQty(before)} a ${formatQty(after)} ${unit}.`,
        'ok',
      );
      await refreshCatalog();
    } catch (err) {
      const message = err && typeof err === 'object' && 'message' in err ? String(err.message) : String(err);
      notify(`No se confirmó el conteo. Revise la existencia antes de repetir. ${message}`, 'danger');
    } finally {
      setSaving(false);
    }
  };

  const linkLabel =
    linkStatus === 'online' ? 'PC conectada' : linkStatus === 'connecting' ? 'Conectando con la PC…' : 'La PC no responde';

  return (
    <div className="no-print modal-backdrop fixed inset-0 z-[60] flex justify-center" role="dialog" aria-modal="true" aria-label="Escanear con la cámara">
      <div
        className="flex h-full w-full max-w-xl flex-col gap-3 overflow-y-auto p-4"
        style={{
          backgroundColor: 'var(--surface)',
          paddingTop: 'calc(1rem + env(safe-area-inset-top))',
          paddingBottom: 'calc(1rem + env(safe-area-inset-bottom))',
        }}
      >
        <div className="flex items-center justify-between">
          <h2 className="inline-flex items-center gap-2 text-lg font-bold">
            <ScanLine size={20} /> Escanear
          </h2>
          <button type="button" className="btn" onClick={onClose} aria-label="Cerrar cámara">
            <X size={18} />
          </button>
        </div>

        {canLink && (
          <div className="grid shrink-0 grid-cols-2 gap-2">
            <button type="button" className={`btn ${toPc ? '' : 'btn-primary'}`} aria-pressed={!toPc} onClick={() => changeTarget('here')}>
              <Smartphone size={16} /> En este celular
            </button>
            <button type="button" className={`btn ${toPc ? 'btn-primary' : ''}`} aria-pressed={toPc} onClick={() => changeTarget('pc')}>
              <Monitor size={16} /> Enviar a la PC
            </button>
          </div>
        )}

        <div className="relative aspect-[4/3] w-full shrink-0 overflow-hidden rounded-xl" style={{ backgroundColor: '#000000' }}>
          <video ref={videoRef} className="h-full w-full object-cover" playsInline muted autoPlay />
          <div className="pointer-events-none absolute inset-x-[8%] top-1/2 h-0.5" style={{ backgroundColor: '#ef4444' }} />
          {torch !== null && (
            <button
              type="button"
              className={`btn absolute right-2 bottom-2 ${torch ? 'btn-primary' : ''}`}
              onClick={() => void toggleTorch()}
              aria-label={torch ? 'Apagar linterna' : 'Encender linterna'}
            >
              <Flashlight size={18} />
            </button>
          )}
          {(cameraError || !cameraReady) && (
            <div className="absolute inset-0 flex items-center justify-center p-5 text-center text-base font-semibold" style={{ color: '#ffffff', backgroundColor: 'rgba(0,0,0,0.65)' }}>
              {cameraError ?? 'Iniciando cámara…'}
            </div>
          )}
        </div>

        {toPc ? (
          <div className="space-y-3">
            {linkId ? (
              <>
                <div className="text-sm font-bold" role="status" style={{ color: linkStatus === 'offline' ? 'var(--danger-ink)' : linkStatus === 'online' ? 'var(--ok-ink)' : 'var(--ink-muted)' }}>
                  {linkLabel}
                </div>
                {linkStatus === 'offline' && (
                  <p className="text-sm font-medium">
                    Abra el sistema en la PC y déjelo a la vista. Si la desvinculó, apunte al nuevo código QR en Configuración ›
                    Vincular celular.
                  </p>
                )}
                {code ? (
                  <div
                    className="rounded-xl border p-3"
                    role="status"
                    style={
                      outcome
                        ? outcome.ok
                          ? { backgroundColor: 'var(--ok-bg)', borderColor: 'var(--ok-border)', color: 'var(--ok-ink)' }
                          : { backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-ink)' }
                        : { backgroundColor: 'var(--surface-muted)', borderColor: 'var(--border)' }
                    }
                  >
                    <div className="text-base font-bold">{outcome ? outcome.text : 'Enviando a la PC…'}</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold">{code}</div>
                  </div>
                ) : (
                  <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                    Apunte la línea roja al código. Para repetir un producto, retire la cámara y vuelva a apuntar.
                  </p>
                )}
              </>
            ) : (
              <p className="text-base font-semibold">
                En la PC entre a Configuración, toque «Vincular celular» y apunte esta cámara al código QR que aparece.
              </p>
            )}
          </div>
        ) : !code ? (
          <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
            Apunte la línea roja al código, a unos 15 cm y con buena luz.
          </p>
        ) : product && hit ? (
          <div className="space-y-3">
            <div>
              <div className="text-lg font-bold">
                {product.name}
                {hit.presentation ? ` (${hit.presentation.name})` : ''}
              </div>
              <div className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                {[hit.item.brandName, hit.item.categoryName, code].filter(Boolean).join(' · ')}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 rounded-xl border p-3" style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--divider)' }}>
              <div>
                <div className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                  Precio
                </div>
                <div className="text-2xl font-bold tabular-nums">{formatMoney(price)}</div>
              </div>
              <div>
                <div className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                  Existencia
                </div>
                <div className="text-2xl font-bold tabular-nums">
                  {product.is_kit ? 'Combo' : `${formatQty(product.stock)} ${unit}`}
                </div>
              </div>
              {place.length > 0 && (
                <div className="col-span-2 flex items-center gap-1 text-sm font-semibold">
                  <MapPin size={14} /> {place.join(' · ')}
                </div>
              )}
            </div>
            <div className="grid gap-2">
              {screenAction && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    onUseInScreen(code);
                    onClose();
                  }}
                >
                  <Plus size={16} /> {screenAction}
                </button>
              )}
              {hasPermission('pos.sell') && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    if (addProductToCart(product.id, hit.presentation?.id ?? null, 1)) {
                      notify(`Agregado a la venta de este celular: ${product.name}`, 'ok');
                    }
                  }}
                >
                  <ShoppingCart size={16} /> Agregar a la venta
                </button>
              )}
            </div>
            {canCount && (
              <form onSubmit={(e) => void saveCount(e)} className="space-y-1.5 border-t pt-3" style={{ borderColor: 'var(--divider)' }}>
                <label htmlFor="camera-count" className="block text-sm font-bold">
                  Contar existencia ({unit})
                </label>
                <div className="flex gap-2">
                  {/* 16px o más: con letra menor iOS acerca la pantalla al tocar el campo */}
                  <input
                    id="camera-count"
                    className="field-input min-w-0 flex-1 font-bold"
                    style={{ fontSize: '1.1rem' }}
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="Cantidad contada"
                    value={counted}
                    onChange={(e) => setCounted(e.target.value)}
                  />
                  <button type="submit" className="btn" disabled={saving || !counted.trim()}>
                    {saving ? 'Guardando…' : 'Guardar conteo'}
                  </button>
                </div>
                <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                  Cambia la existencia a lo que contó y lo anota en Kardex.
                </p>
              </form>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-base font-semibold">
              {inactive ? (
                <>Producto desactivado: {inactive.product.name}. Reactívelo en Productos para usarlo.</>
              ) : (
                <>
                  El código <span className="font-mono">{code}</span> no está registrado.
                </>
              )}
            </p>
            {!inactive && (hasPermission('catalog.edit') || hasPermission('pos.create_product')) && (
              <button type="button" className="btn btn-primary w-full" onClick={() => onCreateNew(code)}>
                <Plus size={16} /> Registrar producto con este código
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
