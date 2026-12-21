import { formatQty } from '@/lib/money';
import type { ProductPresentationRow, UnitRow } from '@/types/database';

const r4 = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Factor en unidades BASE (lo que descuenta del inventario) a partir de la equivalencia elegida.
 * - Unidad elegida = base (o sin base): factor = cantidad.
 * - Otra unidad: factor = cantidad × (cuántas unidades base vale 1 de la unidad elegida).
 */
export function baseFactor(qty: number, unitId: string | null, baseUnitId: string | null, perUnitInBase: number): number {
  if (!unitId || !baseUnitId || unitId === baseUnitId) return r4(qty);
  return r4(qty * perUnitInBase);
}

/** Inverso al editar: cuántas unidades base vale 1 de la unidad elegida (1 si es la base). */
export function perUnitFromSaved(factor: number, unitQty: number | null | undefined, unitId: string | null, baseUnitId: string | null): number {
  if (!unitId || !baseUnitId || unitId === baseUnitId || !unitQty) return 1;
  return r4(factor / unitQty);
}

/**
 * Inverso de la conversión: cuántas unidades elegidas caben en 1 unidad base (ej. 1 tubo = 6 m).
 * Como el factor se guarda con 4 decimales (1/6 → 0.1667), se limpia el ruido de redondeo
 * para que al editar vuelva a mostrar «6» y no «5.9988».
 */
export function perBaseFromPerUnit(perUnit: number): number {
  if (!(perUnit > 0)) return 0;
  const inv = 1 / perUnit;
  for (const d of [0, 1, 2, 3]) {
    const f = 10 ** d;
    const rounded = Math.round(inv * f) / f;
    if (Math.abs(rounded - inv) / inv < 0.0005) return rounded;
  }
  return r4(inv);
}

/** Texto «12 und» / «100 m» de la equivalencia de una presentación. */
export function equivalenceLabel(
  pr: Pick<ProductPresentationRow, 'factor' | 'unit_id' | 'unit_qty'>,
  units: Pick<UnitRow, 'id' | 'abbreviation'>[],
  baseUnitId: string | null,
): string {
  const unit = pr.unit_id ? units.find((u) => u.id === pr.unit_id) : undefined;
  const base = baseUnitId ? units.find((u) => u.id === baseUnitId) : undefined;
  if (unit && pr.unit_qty && unit.id !== baseUnitId) {
    return `${formatQty(pr.unit_qty)} ${unit.abbreviation}${base ? ` (${formatQty(pr.factor)} ${base.abbreviation})` : ''}`;
  }
  return `${formatQty(pr.factor)} ${(unit ?? base)?.abbreviation ?? 'und'}`;
}
