// Aritmética monetaria en centavos enteros. PostgreSQL redondea numeric "half away from zero";
// estas funciones replican ese comportamiento para que el total del POS coincida con process_pos_sale.

const EPS = 1e-7;

export function toCents(amount: number): number {
  return amount >= 0 ? Math.round(amount * 100 + EPS) : -Math.round(-amount * 100 + EPS);
}

export function fromCents(cents: number): number {
  return cents / 100;
}

export function round2(amount: number): number {
  return fromCents(toCents(amount));
}

export function round3(qty: number): number {
  return qty >= 0 ? Math.round(qty * 1000 + EPS) / 1000 : -Math.round(-qty * 1000 + EPS) / 1000;
}

/** Precisión del inventario en la base (numeric con 6 decimales). */
export function round6(qty: number): number {
  return qty >= 0 ? Math.round(qty * 1e6 + EPS) / 1e6 : -Math.round(-qty * 1e6 + EPS) / 1e6;
}

const currencyFmt = new Intl.NumberFormat('es-NI', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const costFmt = new Intl.NumberFormat('es-NI', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const qtyFmt = new Intl.NumberFormat('es-NI', { maximumFractionDigits: 3 });

export function formatMoney(amount: number | null | undefined): string {
  return `C$ ${currencyFmt.format(amount ?? 0)}`;
}

/** Costo de compra: muestra hasta 4 decimales (35.7678) sin recortarlos a centavos. */
export function formatCost(amount: number | null | undefined): string {
  return `C$ ${costFmt.format(amount ?? 0)}`;
}

export function formatNumber(amount: number | null | undefined): string {
  return currencyFmt.format(amount ?? 0);
}

export function formatQty(qty: number | null | undefined): string {
  return qtyFmt.format(qty ?? 0);
}

/** Convierte texto de un input ("1,5", "1/2", "0.75") en número. Devuelve NaN si no es válido. */
export function parseDecimal(input: string): number {
  const s = input.trim().replace(',', '.');
  if (s === '') return NaN;
  const mixed = /^(\d+)\s+(\d+)\/(\d+)$/.exec(s);
  if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  const frac = /^(\d+)\/(\d+)$/.exec(s);
  if (frac) return Number(frac[2]) === 0 ? NaN : Number(frac[1]) / Number(frac[2]);
  return /^-?\d*(\.\d+)?$/.test(s) ? Number(s) : NaN;
}
