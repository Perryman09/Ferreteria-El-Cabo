import * as XLSX from 'xlsx';

/**
 * Lee la hoja como sheet_to_json (valores crudos) pero conserva los ceros a la izquierda de los
 * códigos: si Excel guardó un código como número (13050071) y el formato de la celda lo muestra
 * con ceros (013050071), se usa el texto mostrado. Los demás números (precios, cantidades) no cambian.
 */
export function sheetRowsKeepingCodes(
  sheet: XLSX.WorkSheet,
  opts: { range?: number } = {},
): Array<Record<string, unknown>> {
  const raw = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '', raw: true, range: opts.range });
  const shown = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '', raw: false, range: opts.range });
  raw.forEach((row, i) => {
    const fmt = shown[i];
    if (!fmt) return;
    for (const key of Object.keys(row)) {
      const v = row[key];
      const w = String(fmt[key] ?? '').trim();
      if (typeof v === 'number' && /^0\d+$/.test(w)) row[key] = w;
    }
  });
  return raw;
}
