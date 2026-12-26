import { supabase } from './supabase';

const STORAGE_KEY = 'fec_schema_version';

/**
 * Versión de la base informada por get_my_context (2 = supabase/correcciones_auditoria_1.sql instalado).
 * Mientras valga 0, la app usa las llamadas anteriores y sigue funcionando con la base sin actualizar.
 */
let version = (() => {
  try {
    return Number(localStorage.getItem(STORAGE_KEY)) || 0;
  } catch {
    return 0;
  }
})();

export function setSchemaVersion(value: unknown): void {
  version = Number(value) || 0;
  try {
    localStorage.setItem(STORAGE_KEY, String(version));
  } catch {
    // almacenamiento bloqueado: se vuelve a leer al iniciar sesión
  }
}

export function hasAuditSchema(): boolean {
  return version >= 2;
}

const USD_KEY = 'fec_usd_bills';

/** Los billetes de dólares se muestran solo si la base ya los tiene (supabase/cambio_dolares.sql). */
export function setUsdBillsReady(ready: boolean): void {
  try {
    localStorage.setItem(USD_KEY, ready ? '1' : '0');
  } catch {
    // almacenamiento bloqueado: quedan ocultos
  }
}

export function hasUsdBills(): boolean {
  try {
    return localStorage.getItem(USD_KEY) === '1';
  } catch {
    return false;
  }
}

const fromTable = <T extends CostTable>(table: T) => supabase.from(table);

type CostTable = 'products' | 'sales' | 'sale_items' | 'kardex_movements';

/**
 * Lectura de tablas con costos o ganancias. Con la base actualizada pasa por la función *_visible,
 * que devuelve 0 en esas columnas a quien no tiene permiso. Para escribir se sigue usando supabase.from().
 */
export function readCosts<T extends CostTable>(table: T): ReturnType<typeof fromTable<T>> {
  if (!hasAuditSchema()) return fromTable(table);
  return supabase.rpc(`${table}_visible` as never, undefined as never, { get: true }) as unknown as ReturnType<typeof fromTable<T>>;
}
