import { useEffect, useRef } from 'react';

export interface BarcodeScannerOptions {
  enabled?: boolean;
  /** Cantidad mínima de caracteres para considerar una lectura válida (EAN-8/13, UPC-A, Code 128/39, QR). */
  minLength?: number;
  /** Intervalo máximo entre teclas consecutivas de una ráfaga HID 3nStar (ms). */
  maxInterKeyMs?: number;
  /** Promedio máximo por carácter en toda la ráfaga (ms). */
  maxAvgKeyMs?: number;
  onScan: (barcode: string) => void;
}

interface KeySample {
  char: string;
  time: number;
}

function isEditableElement(el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLInputElement) {
    return !['button', 'checkbox', 'radio', 'submit', 'reset', 'file'].includes(el.type);
  }
  return el instanceof HTMLTextAreaElement || el.isContentEditable;
}

/**
 * Intercepta lecturas HID del escáner 3nStar (ráfaga rápida terminada en Enter) desde cualquier pantalla.
 * No interfiere con la escritura humana en inputs/textareas; si el foco estaba en un campo editable y se
 * detecta ráfaga de escáner, limpia los caracteres inyectados por el lector en ese campo.
 */
export function useGlobalBarcodeScanner({
  enabled = true,
  minLength = 4,
  // Algunos lectores o PCs lentas mandan 50–70 ms entre teclas; una persona escribiendo rara vez
  // mantiene menos de 80 ms por tecla en 4+ caracteres seguidos.
  maxInterKeyMs = 80,
  maxAvgKeyMs = 50,
  onScan,
}: BarcodeScannerOptions): void {
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    if (!enabled) return;

    let buffer: KeySample[] = [];
    let targetAtBurstStart: (HTMLInputElement | HTMLTextAreaElement) | null = null;
    let valueBeforeBurst = '';

    const reset = () => {
      buffer = [];
      targetAtBurstStart = null;
      valueBeforeBurst = '';
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) {
        reset();
        return;
      }

      if (e.key === 'Shift' || e.key === 'CapsLock' || e.key === 'NumLock') {
        return;
      }

      const now = performance.now();
      const prev = buffer[buffer.length - 1];

      if (prev && now - prev.time > maxInterKeyMs) {
        reset();
      }

      // Lectores configurados con Tab como sufijo: se trata igual que Enter si viene una ráfaga
      const isTerminator = e.key === 'Enter' || (e.key === 'Tab' && buffer.length >= minLength);
      if (isTerminator) {
        // Campo aislado (código de barras de producto): la lectura y su Enter pertenecen al campo,
        // que valida por su cuenta; el escáner global no interviene.
        if (e.target instanceof HTMLElement && e.target.closest('[data-scan-isolated="true"]')) {
          reset();
          return;
        }
        if (buffer.length >= minLength) {
          const totalElapsed = now - buffer[0].time;
          const avg = totalElapsed / buffer.length;
          if (avg <= maxAvgKeyMs) {
            const code = buffer.map((s) => s.char).join('').trim();
            const editable = isEditableElement(e.target) ? e.target : targetAtBurstStart;
            reset();
            if (!code) return;

            e.preventDefault();
            e.stopPropagation();

            // Si el cursor estaba en un input normal, revertimos el texto que volcó el lector HID.
            if (editable && (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement)) {
              const passthrough = editable.dataset.barcodePassthrough === 'true';
              if (!passthrough && editable.value.endsWith(code)) {
                const nextVal = valueBeforeBurst && editable.value === valueBeforeBurst + code
                  ? valueBeforeBurst
                  : editable.value.slice(0, editable.value.length - code.length);
                const proto = editable instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
                const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                if (setter) {
                  setter.call(editable, nextVal);
                  editable.dispatchEvent(new Event('input', { bubbles: true }));
                } else {
                  editable.value = nextVal;
                }
              }
            }

            onScanRef.current(code);
            return;
          }
        }
        reset();
        return;
      }

      if (e.key.length === 1) {
        if (buffer.length === 0 && isEditableElement(e.target) && (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
          targetAtBurstStart = e.target;
          valueBeforeBurst = e.target.value;
        }
        buffer.push({ char: e.key, time: now });
      } else if (e.key !== 'Unidentified') {
        reset();
      }
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
    };
  }, [enabled, minLength, maxInterKeyMs, maxAvgKeyMs]);
}
