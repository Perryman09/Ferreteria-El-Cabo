/** Utilidades de lectura para «Importar ventas» (sin dependencias de React, para poder probarlas). */

/** Extrae el primer número de un texto: «C$ 1,150.00» → 1150, «10.00 Unidad» → 10, «2,5» → 2.5. */
export function toNum(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  const raw = String(v ?? '').replace(/C\$/gi, '').trim();
  const m = raw.match(/-?\d[\d.,]*/);
  if (!m) return NaN;
  const s = m[0].replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.');
  return Number(s);
}

/**
 * Fecha (y hora si viene) como hora LOCAL del equipo, devuelta en ISO.
 * Acepta Date, «2026-12-12», «2026-12-12 14:30», «12/12/2026», «17/12/2026 07:37 AM».
 * Sin hora → 12:00 (así nunca cambia de día por la zona horaria).
 */
export function parseSaleDate(v: unknown): string | null {
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    // Fechas sin hora que vienen como medianoche UTC: se toma el día UTC para no retroceder un día
    const utcMidnight = v.getUTCHours() === 0 && v.getUTCMinutes() === 0 && v.getUTCSeconds() === 0;
    const d = utcMidnight
      ? new Date(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate(), 12, 0, 0)
      : v.getHours() === 0 && v.getMinutes() === 0
        ? new Date(v.getFullYear(), v.getMonth(), v.getDate(), 12, 0, 0)
        : v;
    return d.toISOString();
  }
  const s = String(v ?? '').trim();
  if (!s) return null;
  let y: number;
  let m: number;
  let d: number;
  let rest: string;
  let mt = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(.*)$/);
  if (mt) {
    y = +mt[1];
    m = +mt[2];
    d = +mt[3];
    rest = mt[4];
  } else {
    mt = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})(.*)$/);
    if (!mt) return null;
    d = +mt[1];
    m = +mt[2];
    y = +mt[3];
    rest = mt[4];
    if (y < 100) y += 2000;
  }
  let hh = 12;
  let mm = 0;
  const tm = rest.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap])?\.?\s*m?\.?/i);
  if (tm) {
    hh = +tm[1];
    mm = +tm[2];
    const ap = tm[3]?.toLowerCase();
    if (ap === 'p' && hh < 12) hh += 12;
    if (ap === 'a' && hh === 12) hh = 0;
    if (hh > 23 || mm > 59) return null;
  }
  const dt = new Date(y, m - 1, d, hh, mm, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return dt.toISOString();
}

/** Fila de totales al pie de un reporte («Total: (29 ventas del filtro)»). */
export function isTotalsRow(cells: unknown[]): boolean {
  return cells.some((c) => /^\s*total(es)?\s*[:(]/i.test(String(c ?? '')));
}

/** Clientes genéricos de otros sistemas que equivalen a «Consumidor final». */
export function isGenericCustomer(name: string): boolean {
  return /^(walk[\s-]?in( customer)?|consumidor final|cliente general|p[uú]blico general|cliente contado|contado|general)$/i.test(
    name.trim(),
  );
}

/** Línea sin detalle de productos («Venta migrada (2 artículos)», «Venta resumen»). */
export function isSummaryLineName(name: string): boolean {
  return /^venta (migrada|resumen|sin detalle)\b/i.test(name.trim());
}

/** SKU del producto genérico donde se registran las ventas sin detalle. */
export const SUMMARY_PRODUCT_SKU = 'MIG-VENTA';
export const SUMMARY_PRODUCT_NAME = 'Venta migrada (sin detalle)';
