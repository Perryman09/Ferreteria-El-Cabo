import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X } from 'lucide-react';
import { formatNumber, formatQty } from '@/lib/money';
import { triggerThermalPrint } from '@/services/hardwareService';
import type { PaymentMethod } from '@/types/database';
import type { SaleDocument } from '@/types/domain';

const METHOD_LABEL: Record<PaymentMethod, string> = {
  cash: 'Efectivo',
  transfer: 'Transferencia',
  card: 'Tarjeta',
  credit: 'Crédito cliente',
  store_credit: 'Nota de crédito',
};

const DEFAULT_POLICY =
  '15 días para cambios presentando este ticket. No se aceptan devoluciones de efectivo ni cambios en material cortado o eléctrico.';

/** Evita duplicar en la línea secundaria especificaciones o marcas que ya aparecen en el título principal (RF-18). */
function cleanSecondarySpecs(title: string, specs: string | null): string | null {
  if (!specs) return null;
  const lowerTitle = title.toLowerCase();
  const parts = specs
    .split(/[,;|/]+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !lowerTitle.includes(p.toLowerCase()));
  return parts.length > 0 ? parts.join(', ') : null;
}

export function ReceiptPaper({ doc }: { doc: SaleDocument }) {
  const { sale, items, payments, customer, cashier_name, register, branch, isReprint } = doc;
  const dateStr = new Date(sale.created_at).toLocaleString('es-NI', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  const paymentSummary = payments.map((p) => METHOD_LABEL[p.method] ?? p.method).join(' + ') || 'Efectivo';
  const footerPolicy = branch.receipt_footer?.trim() || DEFAULT_POLICY;

  return (
    <div className="receipt-printable">
      <p className="receipt-brand">FERRETERÍA EL CABO</p>
      {branch.legal_name && branch.legal_name.toUpperCase() !== 'FERRETERÍA EL CABO' && (
        <p className="receipt-subline">{branch.legal_name}</p>
      )}
      {branch.tax_id && <p className="receipt-subline">RUC: {branch.tax_id}</p>}
      {branch.address && <p className="receipt-subline">{branch.address}</p>}
      {branch.phone && <p className="receipt-subline">Tel: {branch.phone}</p>}

      {isReprint && <div className="receipt-reprint-banner">COPIA / REIMPRESIÓN</div>}

      <hr className="receipt-rule" />

      <p className="receipt-meta">
        FOLIO: <span className="receipt-folio">#{String(sale.folio).padStart(6, '0')}</span> ({register.code})
      </p>
      <p className="receipt-meta">FECHA: {dateStr}</p>
      <p className="receipt-meta">CLIENTE: {customer?.name ?? 'Consumidor final'}</p>
      <p className="receipt-meta">PAGO: {paymentSummary}</p>
      <p className="receipt-meta">CAJERO: {cashier_name}</p>
      {sale.is_credit && sale.due_date && <p className="receipt-meta">VENCE: {sale.due_date}</p>}

      <hr className="receipt-rule" />

      <table className="receipt-table">
        <thead>
          <tr>
            <th className="col-desc">DESCRIPCIÓN</th>
            <th className="col-qty">CANT</th>
            <th className="col-total">TOTAL</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const cleanSpecs = cleanSecondarySpecs(item.description, item.specs);
            return (
              <tr key={item.id}>
                <td className="col-desc">
                  <span className="receipt-item-name">{item.description}</span>
                  {cleanSpecs && <span className="receipt-item-detail">{cleanSpecs}</span>}
                  <span className="receipt-item-detail">
                    P.U. C$ {formatNumber(item.unit_price)}
                    {item.discount > 0 ? ` (-${formatNumber(item.discount)})` : ''}
                  </span>
                </td>
                <td className="col-qty">{formatQty(item.quantity)}</td>
                <td className="col-total">{formatNumber(item.subtotal)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <hr className="receipt-rule" />

      <div className="receipt-totals-row">
        <span>SUBTOTAL</span>
        <span>C$ {formatNumber(sale.subtotal - sale.discount_total)}</span>
      </div>
      {sale.discount_total > 0 && (
        <div className="receipt-totals-row">
          <span>DESCUENTO</span>
          <span>-C$ {formatNumber(sale.discount_total)}</span>
        </div>
      )}
      <div className="receipt-totals-row">
        <span>IVA</span>
        <span>C$ {formatNumber(sale.tax_total)}</span>
      </div>

      <div className="receipt-grand-total">
        <span>TOTAL (C$)</span>
        <span>C$ {formatNumber(sale.total)}</span>
      </div>

      {payments.length > 1 &&
        payments.map((p) => (
          <div key={p.id} className="receipt-totals-row">
            <span>{METHOD_LABEL[p.method].toUpperCase()}</span>
            <span>C$ {formatNumber(p.amount)}</span>
          </div>
        ))}

      {sale.cash_received > 0 && (
        <>
          <div className="receipt-totals-row">
            <span>EFECTIVO RECIBIDO</span>
            <span>C$ {formatNumber(sale.cash_received)}</span>
          </div>
          <div className="receipt-totals-row">
            <span>CAMBIO</span>
            <span>C$ {formatNumber(sale.change_given)}</span>
          </div>
        </>
      )}

      {sale.balance_due > 0 && (
        <div className="receipt-totals-row">
          <span>SALDO PENDIENTE</span>
          <span>C$ {formatNumber(sale.balance_due)}</span>
        </div>
      )}

      <hr className="receipt-rule" />

      <p className="receipt-policy-title">POLÍTICA DE CAMBIOS</p>
      <p className="receipt-policy-text">{footerPolicy}</p>
      <p className="receipt-thanks">Gracias por su compra en Ferretería El Cabo</p>

      <div className="receipt-cut-spacer" aria-hidden="true" />
    </div>
  );
}

interface ReceiptModalProps {
  doc: SaleDocument | null;
  autoPrint?: boolean;
  onClose: () => void;
}

export function ReceiptModal({ doc, autoPrint = false, onClose }: ReceiptModalProps) {
  useEffect(() => {
    if (!doc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doc, onClose]);

  useEffect(() => {
    if (doc && autoPrint) {
      const id = window.setTimeout(() => triggerThermalPrint(), 80);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [doc, autoPrint]);

  if (!doc) return null;

  return (
    <>
      {createPortal(
        <div id="printable-receipt">
          <ReceiptPaper doc={doc} />
        </div>,
        document.body,
      )}

      <div
        className="no-print fixed inset-0 z-50 flex items-center justify-center p-4"
        style={{ backgroundColor: 'rgba(15, 15, 15, 0.65)' }}
        role="dialog"
        aria-modal="true"
        aria-label="Comprobante térmico 80 mm"
      >
        <div
          className="flex max-h-[92vh] w-full max-w-md flex-col rounded border"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <div
            className="flex items-center justify-between border-b px-4 py-3"
            style={{ borderColor: 'var(--divider)' }}
          >
            <div>
              <h2 className="text-base font-bold">
                Ticket #{String(doc.sale.folio).padStart(6, '0')}
                {doc.isReprint ? ' (Copia / Reimpresión)' : ''}
              </h2>
              <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                Formato 80 mm calibrado para 3nStar RPT004 (74 mm útiles)
              </p>
            </div>
            <button type="button" className="btn" onClick={onClose} aria-label="Cerrar vista de ticket">
              <X size={16} />
            </button>
          </div>

          <div
            className="flex-1 overflow-y-auto p-4"
            style={{ backgroundColor: 'var(--surface-muted)' }}
          >
            <div className="mx-auto w-fit border border-black bg-white shadow-sm">
              <ReceiptPaper doc={doc} />
            </div>
          </div>

          <div
            className="flex items-center justify-end gap-2 border-t px-4 py-3"
            style={{ borderColor: 'var(--divider)' }}
          >
            <button type="button" className="btn" onClick={onClose}>
              Cerrar (Esc)
            </button>
            <button type="button" className="btn btn-primary" onClick={triggerThermalPrint}>
              <Printer size={16} />
              Imprimir en 3nStar 80 mm
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
