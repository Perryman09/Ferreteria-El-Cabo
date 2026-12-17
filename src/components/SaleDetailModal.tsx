import { FileDown, FileText, Printer, RotateCcw } from 'lucide-react';
import { formatMoney, formatQty } from '@/lib/money';
import type { PaymentMethod } from '@/types/database';
import type { SaleDocument } from '@/types/domain';
import { InfoCell, LargeModal } from './ui/LargeModal';
import {
  ReceiptPaper,
  WhatsAppInvoiceButton,
  downloadSaleInvoicePdf,
  formatQtyWithUnit,
  openSaleInvoiceDigital,
  useSaleUnitResolver,
} from './ReceiptModal';

const METHOD_LABEL: Record<PaymentMethod, string> = {
  cash: 'Efectivo',
  transfer: 'Transferencia',
  card: 'Tarjeta',
  credit: 'Crédito',
  store_credit: 'Nota de crédito',
};

const STATUS_LABEL: Record<string, string> = {
  completed: 'Completada',
  partially_returned: 'Devuelta parcial',
  returned: 'Devuelta',
  voided: 'Anulada',
};

interface SaleDetailModalProps {
  doc: SaleDocument | null;
  onClose: () => void;
  onReprint?: (doc: SaleDocument) => void;
  /** Si se pasa, muestra el botón «Devolución». */
  onReturn?: (doc: SaleDocument) => void;
}

/** Modal grande con toda la información de una venta y la vista previa de la factura. */
export function SaleDetailModal({ doc, onClose, onReprint, onReturn }: SaleDetailModalProps) {
  const unitOf = useSaleUnitResolver();
  if (!doc) return null;
  const { sale, items, payments, customer, cashier_name, register } = doc;
  const folio = `#${String(sale.folio).padStart(6, '0')}`;
  const dateStr = new Date(sale.created_at).toLocaleString('es-NI', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  const canReturn = onReturn && sale.status !== 'returned' && sale.status !== 'voided';
  const itemsCount = items.reduce((a, it) => a + it.quantity, 0);

  return (
    <LargeModal
      open
      onClose={onClose}
      title={`Venta ${folio}`}
      subtitle={`${dateStr} · ${STATUS_LABEL[sale.status] ?? sale.status}`}
      actions={
        <>
          <button type="button" className="btn font-semibold" onClick={() => downloadSaleInvoicePdf(doc, unitOf)}>
            <FileDown size={16} /> Descargar PDF
          </button>
          <button
            type="button"
            className="btn font-semibold"
            onClick={() => {
              if (!openSaleInvoiceDigital(doc, unitOf)) window.alert('Habilite las ventanas emergentes para ver la factura digital o use «Descargar PDF».');
            }}
          >
            <FileText size={16} /> Factura digital
          </button>
          <WhatsAppInvoiceButton doc={doc} />
          {onReprint && (
            <button type="button" className="btn" onClick={() => onReprint(doc)}>
              <Printer size={16} /> Copia 80 mm
            </button>
          )}
          {canReturn && (
            <button type="button" className="btn" onClick={() => onReturn(doc)}>
              <RotateCcw size={16} /> Devolución
            </button>
          )}
        </>
      }
    >
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-8">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <InfoCell label="Cliente">{customer?.name ?? 'Consumidor final'}</InfoCell>
            <InfoCell label="RUC / Cédula">{customer?.tax_id?.trim() || '—'}</InfoCell>
            <InfoCell label="Teléfono">{customer?.phone?.trim() || '—'}</InfoCell>
            <InfoCell label="Vendedor / Cajero">{cashier_name || '—'}</InfoCell>
            <InfoCell label="Caja">
              {register.name} ({register.code})
            </InfoCell>
            <InfoCell label="Método de pago">
              {payments.length > 0 ? payments.map((p) => METHOD_LABEL[p.method] ?? p.method).join(' + ') : 'Efectivo'}
            </InfoCell>
          </div>

          <div>
            <h3 className="form-section-title mb-2">Productos ({formatQty(itemsCount)})</h3>
            <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
              <table className="data-table w-full text-sm">
                <thead>
                  <tr className="text-left">
                    <th>Producto</th>
                    <th className="text-right">Cantidad</th>
                    <th className="text-right">Precio de Venta</th>
                    <th className="text-right">Descuento</th>
                    <th className="text-right">Importe</th>
                    <th className="text-right">Devuelto</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((it) => (
                    <tr key={it.id}>
                      <td>
                        <div className="font-semibold">{it.description}</div>
                        {it.specs && (
                          <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                            {it.specs}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap text-right tabular-nums">{formatQtyWithUnit(it, unitOf)}</td>
                      <td className="text-right tabular-nums">{formatMoney(it.unit_price)}</td>
                      <td className="text-right tabular-nums">{it.discount > 0 ? formatMoney(it.discount) : '—'}</td>
                      <td className="text-right font-bold tabular-nums">{formatMoney(it.subtotal)}</td>
                      <td className="text-right tabular-nums">{it.returned_quantity > 0 ? formatQty(it.returned_quantity) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border p-4" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
              <h3 className="mb-2 text-sm font-bold uppercase tracking-wide" style={{ color: 'var(--ink-muted)' }}>
                Pagos
              </h3>
              <div className="space-y-1 text-sm">
                {payments.length === 0 && <div>Sin pagos registrados</div>}
                {payments.map((p) => (
                  <div key={p.id} className="flex justify-between gap-3">
                    <span className="font-semibold">
                      {METHOD_LABEL[p.method] ?? p.method}
                      {p.reference ? ` · Ref. ${p.reference}` : ''}
                    </span>
                    <span className="font-bold tabular-nums">{formatMoney(p.amount)}</span>
                  </div>
                ))}
                {sale.cash_received > 0 && (
                  <div className="flex justify-between gap-3" style={{ color: 'var(--ink-muted)' }}>
                    <span>Efectivo recibido · Cambio</span>
                    <span className="tabular-nums">
                      {formatMoney(sale.cash_received)} · {formatMoney(sale.change_given)}
                    </span>
                  </div>
                )}
              </div>
            </div>
            <div className="rounded-xl border p-4" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
              <h3 className="mb-2 text-sm font-bold uppercase tracking-wide" style={{ color: 'var(--ink-muted)' }}>
                Totales
              </h3>
              <div className="space-y-1 text-sm tabular-nums">
                <div className="flex justify-between">
                  <span>Subtotal</span>
                  <span className="font-semibold">{formatMoney(sale.subtotal)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Descuento</span>
                  <span className="font-semibold">{formatMoney(sale.discount_total)}</span>
                </div>
                <div className="flex justify-between border-t pt-1.5 text-lg font-extrabold" style={{ borderColor: 'var(--border)' }}>
                  <span>Total</span>
                  <span>{formatMoney(sale.total)}</span>
                </div>
              </div>
            </div>
          </div>
          {sale.notes && <InfoCell label="Notas">{sale.notes}</InfoCell>}
        </div>

        <div className="lg:col-span-4">
          <h3 className="form-section-title mb-2">Vista previa de factura</h3>
          <div
            className="flex justify-center overflow-x-auto rounded-xl border p-3"
            style={{ borderColor: 'var(--border)', backgroundColor: '#ffffff', color: '#000000' }}
          >
            <ReceiptPaper doc={doc} />
          </div>
        </div>
      </div>
    </LargeModal>
  );
}
