import type { QuoteRow } from '@/types/database';

export interface DraftQuoteLine {
  id: string;
  /** null si el producto ya no existe en el catálogo (cotizaciones anteriores). */
  productId: string | null;
  presentationId: string | null;
  description: string;
  quantity: number;
  factor: number;
  unitPrice: number;
  discount: number;
  taxRate: number;
  isTaxable: boolean;
}

export interface QuoteDraftFields {
  customerId: string;
  customerName: string;
  validDays: number;
  notes: string;
  lines: DraftQuoteLine[];
}

/** Cotización a medio escribir: se guarda en el equipo para no perderla al salir de la pantalla. */
export interface QuoteDraft extends QuoteDraftFields {
  /** Formulario a la vista al salir (al volver se muestra igual). */
  open: boolean;
  searchQ: string;
  editingQuote: QuoteRow | null;
  /** Contenido con que se abrió el formulario, para saber si hay cambios sin guardar. */
  baseline: string;
}

export const EMPTY_QUOTE_FIELDS: QuoteDraftFields = { customerId: '', customerName: '', validDays: 15, notes: '', lines: [] };

export function quoteFingerprint(f: QuoteDraftFields): string {
  return JSON.stringify([f.customerId, f.customerName.trim(), f.validDays, f.notes.trim(), f.lines]);
}

const keyOf = (userId: string) => `fec_quote_draft:${userId}`;

export function readQuoteDraft(userId: string | undefined): QuoteDraft | null {
  if (!userId) return null;
  try {
    const d = JSON.parse(localStorage.getItem(keyOf(userId)) ?? 'null') as QuoteDraft | null;
    return d && Array.isArray(d.lines) && typeof d.baseline === 'string' ? d : null;
  } catch {
    return null;
  }
}

/** Guarda el borrador, o lo borra si no hay cambios que conservar. */
export function writeQuoteDraft(userId: string | undefined, draft: QuoteDraft): void {
  if (!userId) return;
  try {
    if (quoteFingerprint(draft) === draft.baseline && !draft.searchQ.trim()) localStorage.removeItem(keyOf(userId));
    else localStorage.setItem(keyOf(userId), JSON.stringify(draft));
  } catch {
    // almacenamiento lleno o bloqueado: el formulario sigue funcionando en pantalla
  }
}
