import { normalizeSearch } from '@/lib/search';
import type { UnitRow } from '@/types/database';

/**
 * Unidad preseleccionada para productos nuevos: siempre «Unidad» (und), sin importar el orden del
 * catálogo. Si no está registrada, la primera disponible.
 */
export function defaultUnit<U extends Pick<UnitRow, 'name' | 'abbreviation'>>(units: U[]): U | undefined {
  const is = (v: string | null | undefined, options: string[]) => options.includes(normalizeSearch(v ?? '').trim());
  return (
    units.find((u) => is(u.name, ['unidad', 'unidades'])) ??
    units.find((u) => is(u.abbreviation, ['und', 'unid', 'uni', 'u'])) ??
    units[0]
  );
}
