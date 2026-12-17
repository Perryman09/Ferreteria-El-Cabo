import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { FileDown, Printer, X } from 'lucide-react';
import { exportToPdf } from '@/lib/exportUtils';
import { formatNumber, formatQty } from '@/lib/money';
import { triggerThermalPrint } from '@/services/hardwareService';
import type { PaymentMethod } from '@/types/database';
import type { SaleDocument } from '@/types/domain';
import { logoTicket as ticketLogo } from '@/assets/logos';

const METHOD_LABEL: Record<PaymentMethod, string> = {
  cash: 'Efectivo',
  transfer: 'Transferencia',
  card: 'Tarjeta',
  credit: 'Crédito cliente',
  store_credit: 'Nota de crédito',
};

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

/** Código de barras decorativo a partir del folio (solo visual). */
function folioBars(folio: string): string {
  return folio
    .split('')
    .map((ch) => {
      const n = ch.charCodeAt(0) % 4;
      return ['| ', '|| ', '| | ', '||| '][n];
    })
    .join('')
    .trim();
}

/**
 * Descarga la factura de venta en PDF (`factura_<numero>.pdf`) con la misma librería que cotizaciones
 * (jsPDF + autotable): encabezado Ferretería El Cabo, datos de venta/cliente, artículos con precio
 * unitario final (sin IVA) y bloque de totales alineado al final de la hoja.
 */
export function downloadSaleInvoicePdf(doc: SaleDocument): void {
  const { sale, items, payments, customer, cashier_name, register, branch } = doc;
  const folio = String(sale.folio).padStart(6, '0');
  const dateStr = new Date(sale.created_at).toLocaleString('es-NI', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const money = (n: number) => `C$ ${formatNumber(n)}`;
  const clientLabel = customer
    ? `${customer.name}${customer.tax_id?.trim() ? ` · RUC/Céd.: ${customer.tax_id.trim()}` : ''}`
    : 'Consumidor final';
  const paymentSummary = payments.map((p) => METHOD_LABEL[p.method] ?? p.method).join(' + ') || 'Efectivo';
  const subtotal = sale.total + sale.discount_total;

  const totals: Array<{ label: string; value: string; bold?: boolean }> = [{ label: 'Subtotal', value: money(subtotal) }];
  if (sale.discount_total > 0) totals.push({ label: 'Descuento', value: `-${money(sale.discount_total)}` });
  totals.push({ label: 'TOTAL', value: money(sale.total), bold: true });
  if (sale.cash_received > 0) {
    totals.push({ label: 'Efectivo recibido', value: money(sale.cash_received) });
    totals.push({ label: 'Cambio', value: money(Math.round(sale.change_given)) });
  }
  if (sale.balance_due > 0) totals.push({ label: 'Saldo pendiente', value: money(sale.balance_due) });

  const footerParts = [
    `Atendió: ${cashier_name || '-'} · Caja: ${register?.name ?? '-'} · Pago: ${paymentSummary}`,
    branch?.tax_id?.trim() ? `RUC Ferretería El Cabo: ${branch.tax_id.trim()}` : '',
    'Precios finales sin IVA.',
    branch?.receipt_footer?.trim() ?? '',
    sale.status === 'voided' ? 'VENTA ANULADA' : '',
  ].filter(Boolean);

  exportToPdf({
    filename: `factura_${folio}`,
    title: `Factura de venta #${folio}${doc.isReprint ? ' (copia)' : ''}`,
    subtitle: `Fecha: ${dateStr} · Cliente: ${clientLabel}`,
    columns: [
      { header: 'Cant.', value: (it: SaleDocument['items'][number]) => formatQty(it.quantity) },
      {
        header: 'Descripción',
        value: (it: SaleDocument['items'][number]) =>
          [it.description, cleanSecondarySpecs(it.description, it.specs)].filter(Boolean).join(' - '),
      },
      { header: 'Precio unit. (sin IVA)', value: (it: SaleDocument['items'][number]) => money(it.unit_price) },
      {
        header: 'Descuento',
        value: (it: SaleDocument['items'][number]) => (it.discount > 0 ? `-${money(it.discount)}` : '-'),
      },
      { header: 'Total', value: (it: SaleDocument['items'][number]) => money(it.total) },
    ],
    rows: items,
    bottomTotals: totals,
    footerNote: footerParts.join('  ·  '),
  });
}

export function ReceiptPaper({ doc }: { doc: SaleDocument }) {
  const { sale, items, payments, customer, cashier_name, branch, isReprint } = doc;
  const dateStr = new Date(sale.created_at).toLocaleString('es-NI', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const folio = `VTA-${String(sale.folio).padStart(4, '0')}`;
  const paymentSummary = payments.map((p) => METHOD_LABEL[p.method] ?? p.method).join(' + ') || 'Efectivo';
  const subtotal = sale.total + sale.discount_total;
  const phone = branch.phone?.trim();

  return (
    <div className="receipt-printable">
      <img src={ticketLogo} alt="Ferretería El Cabo" className="receipt-logo" />
      {branch.legal_name && branch.legal_name.toUpperCase() !== 'FERRETERÍA EL CABO' && (
        <p className="receipt-subline">{branch.legal_name}</p>
      )}
      {branch.tax_id?.trim() && <p className="receipt-subline">RUC: {branch.tax_id.trim()}</p>}
      {branch.address && <p className="receipt-subline">{branch.address}</p>}
      <p className="receipt-subline">Nicaragua{phone ? ` · Tel: ${phone}` : ''}</p>

      {isReprint && <div className="receipt-reprint-banner">COPIA / REIMPRESIÓN</div>}

      <div className="receipt-double-rule" aria-hidden="true" />

      <div className="receipt-kv">
        <span>FOLIO:</span>
        <span className="receipt-folio">{folio}</span>
      </div>
      <div className="receipt-kv">
        <span>FECHA:</span>
        <span>{dateStr}</span>
      </div>
      {customer && (
        <>
          <div className="receipt-kv">
            <span>CLIENTE:</span>
            <span>{customer.name}</span>
          </div>
          {customer.tax_id?.trim() && (
            <div className="receipt-kv">
              <span>RUC / CÉDULA:</span>
              <span>{customer.tax_id.trim()}</span>
            </div>
          )}
          {customer.phone?.trim() && (
            <div className="receipt-kv">
              <span>TELÉFONO:</span>
              <span>{customer.phone.trim()}</span>
            </div>
          )}
        </>
      )}
      <div className="receipt-kv">
        <span>PAGO:</span>
        <span>{paymentSummary}</span>
      </div>
      <div className="receipt-kv">
        <span>ATENDIÓ:</span>
        <span>{cashier_name}</span>
      </div>

      <div className="receipt-short-rule" aria-hidden="true" />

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
            const lineGross = item.total + item.discount;
            return (
              <tr key={item.id} className="receipt-item-row">
                <td className="col-desc">
                  <span className="receipt-item-name">{item.description}</span>
                  {cleanSpecs && <span className="receipt-item-detail">{cleanSpecs}</span>}
                  {item.discount > 0 && (
                    <span className="receipt-item-detail">Descuento: -C$ {formatNumber(item.discount)}</span>
                  )}
                </td>
                <td className="col-qty">{formatQty(item.quantity)}</td>
                <td className="col-total">C$ {formatNumber(item.discount > 0 ? lineGross : item.total)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="receipt-short-rule" aria-hidden="true" />

      <div className="receipt-totals-row">
        <span>SUBTOTAL:</span>
        <span>C$ {formatNumber(subtotal)}</span>
      </div>
      {sale.discount_total > 0 && (
        <div className="receipt-totals-row">
          <span>DESCUENTO:</span>
          <span>-C$ {formatNumber(sale.discount_total)}</span>
        </div>
      )}

      <div className="receipt-grand-total">
        <span>TOTAL (C$):</span>
        <span>C$ {formatNumber(sale.total)}</span>
      </div>

      {payments.length > 1 &&
        payments.map((p) => (
          <div key={p.id} className="receipt-totals-row">
            <span>{(METHOD_LABEL[p.method] ?? p.method).toUpperCase()}:</span>
            <span>C$ {formatNumber(p.amount)}</span>
          </div>
        ))}

      {sale.cash_received > 0 && (
        <>
          <div className="receipt-totals-row">
            <span>EFECTIVO RECIBIDO:</span>
            <span>C$ {formatNumber(sale.cash_received)}</span>
          </div>
          <div className="receipt-totals-row">
            <span>CAMBIO:</span>
            <span>C$ {formatNumber(Math.round(sale.change_given))}</span>
          </div>
        </>
      )}

      {sale.balance_due > 0 && (
        <div className="receipt-totals-row">
          <span>SALDO PENDIENTE:</span>
          <span>C$ {formatNumber(sale.balance_due)}</span>
        </div>
      )}

      <div className="receipt-double-rule" aria-hidden="true" />

      <p className="receipt-thanks">¡Gracias por su compra en Ferretería El Cabo!</p>
      <p className="receipt-policy-title">{branch.receipt_footer?.trim() || 'Conserve este ticket para cambios y garantías.'}</p>
      <p className="receipt-bars" aria-hidden="true">
        {folioBars(folio)}
      </p>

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
        className="no-print modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
        aria-label="Comprobante térmico 80 mm"
      >
        <div className="modal-panel flex max-h-[92vh] w-full max-w-md flex-col overflow-hidden">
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
            <div className="mx-auto w-fit rounded-sm bg-white shadow-md">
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
            <button type="button" className="btn font-semibold" onClick={() => downloadSaleInvoicePdf(doc)}>
              <FileDown size={16} />
              Descargar PDF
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
