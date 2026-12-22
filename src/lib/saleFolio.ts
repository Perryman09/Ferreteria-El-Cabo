import type { SaleRow } from '@/types/database';

/** Venta hecha sin conexión que aún no sube: su número definitivo lo asigna la base al sincronizar. */
export function isProvisionalSale(sale: Pick<SaleRow, 'id' | 'client_uuid' | 'offline'>): boolean {
  return sale.offline && sale.id === sale.client_uuid;
}

export function saleFolioLabel(sale: Pick<SaleRow, 'id' | 'client_uuid' | 'offline' | 'folio'>, digits: number): string {
  const folio = String(sale.folio).padStart(digits, '0');
  return isProvisionalSale(sale) ? `PROVISIONAL-${folio}` : folio;
}
