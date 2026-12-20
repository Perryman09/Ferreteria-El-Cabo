import { Eye, Printer } from 'lucide-react';
import { formatMoney, formatQty } from '@/lib/money';
import { InfoCell, LargeModal } from './ui/LargeModal';

export interface ReturnDetailItem {
  description: string;
  quantity: number;
  amount: number;
}

/** Registro de devolución ya resuelto (con artículos) para mostrar su detalle. */
export interface ReturnRecord {
  id: string;
  sale_id: string;
  folio: number;
  customer_name: string;
  created_at: string;
  reason: string;
  is_void: boolean;
  refund_method: string;
  amount: number;
  applied_to_balance: number;
  items_summary: string;
  items: ReturnDetailItem[];
}

const REFUND_LABEL: Record<string, string> = {
  store_credit: 'Nota de crédito',
  cash: 'Efectivo',
  transfer: 'Transferencia',
  card: 'Tarjeta',
  credit_balance: 'Abono a crédito',
};

interface ReturnDetailModalProps {
  /** Una o varias devoluciones de la misma factura. */
  records: ReturnRecord[] | null;
  /** Total original de la venta (para mostrar devuelto y neto). */
  saleTotal?: number;
  onClose: () => void;
  onViewSale?: (saleId: string) => void;
  onReprint?: (saleId: string) => void;
}

/** Detalle de una devolución: productos, cantidades devueltas y monto reembolsado. */
export function ReturnDetailModal({ records, saleTotal, onClose, onViewSale, onReprint }: ReturnDetailModalProps) {
  if (!records || records.length === 0) return null;
  const first = records[0];
  const folio = `#${String(first.folio).padStart(6, '0')}`;
  const totalReturned = records.reduce((a, r) => a + r.amount, 0);
  const net = saleTotal !== undefined ? Math.max(0, saleTotal - totalReturned) : undefined;

  return (
    <LargeModal
      open
      onClose={onClose}
      maxWidth="max-w-4xl"
      title={records.length > 1 ? `Devoluciones de la factura ${folio}` : `Devolución · Factura ${folio}`}
      subtitle={`${first.customer_name} · ${records.length} operación(es)`}
      actions={
        <>
          {onViewSale && (
            <button type="button" className="btn font-semibold" onClick={() => onViewSale(first.sale_id)}>
              <Eye size={16} /> Ver venta
            </button>
          )}
          {onReprint && (
            <button type="button" className="btn font-semibold" onClick={() => onReprint(first.sale_id)}>
              <Printer size={16} /> Copia 80 mm
            </button>
          )}
        </>
      }
    >
      {saleTotal !== undefined && (
        <div className="grid gap-3 sm:grid-cols-3">
          <InfoCell label="Total original">
            <span className="tabular-nums">{formatMoney(saleTotal)}</span>
          </InfoCell>
          <InfoCell label="Devuelto">
            <span className="tabular-nums" style={{ color: 'var(--danger-ink)' }}>
              -{formatMoney(totalReturned)}
            </span>
          </InfoCell>
          <InfoCell label="Neto">
            <span className="text-lg font-extrabold tabular-nums">{formatMoney(net)}</span>
          </InfoCell>
        </div>
      )}

      {records.map((r) => (
        <div key={r.id} className="space-y-3 rounded-xl border p-4" style={{ borderColor: 'var(--border)' }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-flex rounded-full border px-2.5 py-0.5 text-sm font-bold"
                style={{
                  backgroundColor: r.is_void ? 'var(--danger-bg)' : 'var(--warn-bg)',
                  borderColor: r.is_void ? 'var(--danger-border)' : 'var(--warn-border)',
                  color: r.is_void ? 'var(--danger-ink)' : 'var(--warn-ink)',
                }}
              >
                {r.is_void ? 'Anulación' : 'Devolución'}
              </span>
              <span className="status-pill">{REFUND_LABEL[r.refund_method] ?? r.refund_method}</span>
            </div>
            <span className="text-sm font-semibold tabular-nums" style={{ color: 'var(--ink-muted)' }}>
              {new Date(r.created_at).toLocaleString('es-NI')}
            </span>
          </div>

          <InfoCell label="Motivo">{r.reason || '—'}</InfoCell>

          <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
            <table className="data-table w-full text-base">
              <thead>
                <tr className="text-left">
                  <th>Producto</th>
                  <th className="text-right">Cant. devuelta</th>
                  <th className="text-right">Monto</th>
                </tr>
              </thead>
              <tbody>
                {r.items.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="font-medium" style={{ color: 'var(--ink-muted)' }}>
                      {r.items_summary || 'Sin detalle de artículos'}
                    </td>
                  </tr>
                ) : (
                  r.items.map((it, idx) => (
                    <tr key={`${r.id}-${idx}`}>
                      <td className="font-semibold">{it.description}</td>
                      <td className="text-right font-semibold tabular-nums">{formatQty(it.quantity)}</td>
                      <td className="text-right font-bold tabular-nums">{formatMoney(it.amount)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="space-y-1 text-base tabular-nums">
            {r.applied_to_balance > 0 && (
              <div className="flex justify-between font-medium">
                <span>Abonado a deuda del cliente</span>
                <span className="font-semibold">{formatMoney(r.applied_to_balance)}</span>
              </div>
            )}
            <div className="flex justify-between border-t pt-1.5 text-lg font-extrabold" style={{ borderColor: 'var(--border)' }}>
              <span>Monto reembolsado</span>
              <span>{formatMoney(r.amount)}</span>
            </div>
          </div>
        </div>
      ))}
    </LargeModal>
  );
}
