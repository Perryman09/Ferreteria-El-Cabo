/** Lógica de lectura con cámara que no depende del navegador (se prueba con vitest). */

/** Lecturas iguales seguidas que se piden antes de aceptar un código (evita códigos leídos a medias). */
const CONFIRM_READS = 2;
/** El mismo código solo se vuelve a aceptar después de salir de la vista este tiempo (ms). */
const RELEASE_MS = 1200;
/** Mismo mínimo que el escáner USB (useGlobalBarcodeScanner). */
const MIN_LENGTH = 4;

/** Convierte la secuencia de cuadros leídos en escaneos únicos y confirmados. */
export class ScanConfirmer {
  private candidate = '';
  private reads = 0;
  private accepted = '';
  private acceptedSeenAt = 0;

  /** Recibe lo leído en un cuadro (null si no hubo código) y devuelve el código solo cuando es un escaneo nuevo. */
  feed(text: string | null, now: number): string | null {
    if (this.accepted && now - this.acceptedSeenAt > RELEASE_MS) this.accepted = '';
    const code = text?.trim() ?? '';
    if (code.length < MIN_LENGTH) return null;
    if (code === this.accepted) {
      this.acceptedSeenAt = now;
      return null;
    }
    if (code !== this.candidate) {
      this.candidate = code;
      this.reads = 1;
      return null;
    }
    this.reads += 1;
    if (this.reads < CONFIRM_READS) return null;
    this.accepted = code;
    this.acceptedSeenAt = now;
    this.candidate = '';
    this.reads = 0;
    return code;
  }
}

const LINK_HASH = /#escaner=([0-9a-f]{32})$/;

/** Dirección que lleva el QR de vinculación. La clave va después de «#» para que no viaje al servidor. */
export function buildLinkUrl(origin: string, linkId: string): string {
  return `${origin}/#escaner=${linkId}`;
}

/** Clave de vinculación contenida en un QR o en la dirección abierta; null si no es de este sistema. */
export function parseLinkUrl(text: string): string | null {
  return LINK_HASH.exec(text.trim())?.[1] ?? null;
}

export function newLinkId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
