import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileDown, FileText, MessageCircle, Printer, X } from 'lucide-react';
import { exportToPdf, exportToPdfFile, type PdfExportParams } from '@/lib/exportUtils';
import { formatMoney, formatNumber, formatQty, round2 } from '@/lib/money';
import { triggerThermalPrint } from '@/services/hardwareService';
import type { PaymentMethod } from '@/types/database';
import type { SaleDocument } from '@/types/domain';
import { useApp } from '@/context/AppContext';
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

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

type SaleLine = SaleDocument['items'][number];
/** Devuelve la unidad vendida de una línea (abreviatura) o null si no se conoce. */
export type SaleUnitResolver = (item: SaleLine) => string | null;

/**
 * Unidad vendida por línea a partir del catálogo cargado (sin cambiar la BD): si se vendió una
 * presentación distinta a la unidad base se usa su nombre (p. ej. «Caja»); si no, la abreviatura de
 * la unidad base del producto (tabla units, p. ej. «und», «m», «lb»).
 */
export function useSaleUnitResolver(): SaleUnitResolver {
  const { catalog } = useApp();
  return useCallback(
    (item: SaleLine) => {
      if (item.presentation_id) {
        const pres = catalog.presentations.find((p) => p.id === item.presentation_id);
        if (pres && pres.factor !== 1) return pres.name;
      }
      const prod = catalog.products.find((p) => p.id === item.product_id);
      const unit = prod?.base_unit_id ? catalog.units.find((u) => u.id === prod.base_unit_id) : undefined;
      return unit?.abbreviation?.trim() || null;
    },
    [catalog],
  );
}

/** Cantidad con su unidad («3 m», «2.5 lb», «4 und»); sin unidad conocida, solo la cantidad. */
export function formatQtyWithUnit(item: SaleLine, unitOf?: SaleUnitResolver): string {
  const unit = unitOf?.(item);
  return unit ? `${formatQty(item.quantity)} ${unit}` : formatQty(item.quantity);
}

/** Datos comunes de la factura (PDF y vista digital), con la misma estructura que la cotización. */
function saleInvoiceData(doc: SaleDocument, unitOf?: SaleUnitResolver) {
  const { sale, items, payments, customer, cashier_name } = doc;
  const folioStr = String(sale.folio).padStart(5, '0');
  const dateStr = new Date(sale.created_at).toLocaleString('es-NI', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const customerName = customer?.name ?? 'Consumidor final';
  const paymentSummary = payments.map((p) => METHOD_LABEL[p.method] ?? p.method).join(' + ') || 'Efectivo';
  const subtotal = round2(sale.total + sale.discount_total);
  const lines = items.map((it) => ({
    description: it.description,
    quantity: it.quantity,
    qtyLabel: formatQtyWithUnit(it, unitOf),
    unitPrice: it.unit_price,
    discount: it.discount,
    importe: round2(it.quantity * it.unit_price),
  }));
  const footer = [
    `Atendió: ${cashier_name || '-'}`,
    `Pago: ${paymentSummary}`,
    sale.cash_received > 0
      ? `Efectivo recibido: ${formatMoney(sale.cash_received)} · Cambio: ${formatMoney(Math.round(sale.change_given))}`
      : '',
    'Precios finales sin IVA.',
    sale.status === 'voided' ? 'VENTA ANULADA.' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return { folioStr, dateStr, customerName, paymentSummary, subtotal, lines, footer };
}

type InvoiceLine = ReturnType<typeof saleInvoiceData>['lines'][number];

/** Parámetros del PDF de la factura: misma estructura que el PDF de cotizaciones (exportToPdf). */
export function buildSaleInvoicePdfParams(doc: SaleDocument, unitOf?: SaleUnitResolver): PdfExportParams<InvoiceLine> {
  const d = saleInvoiceData(doc, unitOf);
  return {
    filename: `factura_${d.folioStr}`,
    title: `Factura de Venta #${d.folioStr}${doc.isReprint ? ' (copia)' : ''}`,
    subtitle: `Cliente: ${d.customerName} · Fecha: ${d.dateStr}`,
    columns: [
      { header: 'Descripción', value: (r) => r.description },
      { header: 'Cantidad', value: (r) => r.qtyLabel },
      { header: 'Precio Unitario', value: (r) => formatMoney(r.unitPrice) },
      { header: 'Importe', value: (r) => formatMoney(r.importe) },
    ],
    rows: d.lines,
    bottomTotals: [
      { label: 'Subtotal', value: formatMoney(d.subtotal) },
      { label: 'Descuento', value: formatMoney(doc.sale.discount_total) },
      { label: 'TOTAL', value: formatMoney(doc.sale.total), bold: true },
    ],
    footerNote: d.footer,
  };
}

/** Descarga la factura de venta en PDF (`factura_<numero>.pdf`) con la estructura de cotizaciones. */
export function downloadSaleInvoicePdf(doc: SaleDocument, unitOf?: SaleUnitResolver): void {
  exportToPdf(buildSaleInvoicePdfParams(doc, unitOf));
}

/**
 * Envía la factura en PDF por WhatsApp, igual que las cotizaciones: si el equipo permite compartir
 * archivos (menú Compartir del sistema) se adjunta directamente; si no, se descarga el PDF y se abre
 * el chat del cliente para adjuntarlo. Devuelve un mensaje para mostrar al usuario (o null).
 */
export async function shareSaleInvoiceWhatsApp(
  doc: SaleDocument,
  unitOf?: SaleUnitResolver,
): Promise<{ text: string; tone: 'ok' | 'danger' } | null> {
  const d = saleInvoiceData(doc, unitOf);
  const digits = (doc.customer?.phone ?? '').replace(/\D/g, '');
  const phone = digits.length === 8 ? `505${digits}` : digits;
  const message = [
    `*${doc.branch.name.toUpperCase()}*`,
    `Factura de Venta #${d.folioStr}`,
    `Cliente: ${d.customerName}`,
    `Fecha: ${d.dateStr}`,
    `*TOTAL: ${formatMoney(doc.sale.total)}*`,
  ].join('\n');

  const file = exportToPdfFile(buildSaleInvoicePdfParams(doc, unitOf));

  if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: `Factura #${d.folioStr}`, text: message });
      return null;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return null;
      return { text: 'No se pudo compartir el PDF. Intente con el botón «Descargar PDF».', tone: 'danger' };
    }
  }

  // Respaldo: descargar el PDF y abrir el chat de WhatsApp para adjuntarlo
  const blobUrl = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);

  const encoded = encodeURIComponent(`${message}\n\nLe adjunto la factura en PDF.`);
  const url = phone ? `https://wa.me/${phone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
  window.open(url, '_blank', 'noopener,noreferrer');
  return { text: `Se descargó ${file.name}. Adjúntelo en el chat de WhatsApp que se abrió.`, tone: 'ok' };
}

/** Botón «Enviar por WhatsApp» compartido por el comprobante del POS y el detalle de venta. */
export function WhatsAppInvoiceButton({ doc }: { doc: SaleDocument }) {
  const unitOf = useSaleUnitResolver();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; tone: 'ok' | 'danger' } | null>(null);
  return (
    <>
      <button
        type="button"
        className="btn font-semibold"
        disabled={busy}
        style={{ backgroundColor: '#e7f8ee', borderColor: '#86d9a8', color: '#14783f' }}
        title="Enviar la factura en PDF por WhatsApp"
        onClick={async () => {
          setBusy(true);
          try {
            setFeedback(await shareSaleInvoiceWhatsApp(doc, unitOf));
          } finally {
            setBusy(false);
          }
        }}
      >
        <MessageCircle size={16} />
        WhatsApp
      </button>
      {feedback && (
        <span
          role="status"
          className="basis-full text-right text-xs font-semibold"
          style={{ color: feedback.tone === 'ok' ? 'var(--ok-ink)' : 'var(--danger-ink)' }}
        >
          {feedback.text}
        </span>
      )}
    </>
  );
}

/**
 * Factura digital (tamaño carta) en una ventana nueva, con la misma estructura visual que la
 * cotización impresa: encabezado del negocio, datos del documento, tabla, totales y nota.
 */
export function openSaleInvoiceDigital(doc: SaleDocument, unitOf?: SaleUnitResolver): boolean {
  const win = window.open('', '_blank', 'width=860,height=720');
  if (!win) return false;
  const { branch, customer, sale } = doc;
  const d = saleInvoiceData(doc, unitOf);
  const rowsHtml = d.lines
    .map(
      (it) => `
        <tr>
          <td>${escapeHtml(it.description)}</td>
          <td style="text-align:right;white-space:nowrap">${escapeHtml(it.qtyLabel)}</td>
          <td style="text-align:right">${escapeHtml(formatMoney(it.unitPrice))}</td>
          <td style="text-align:right">${escapeHtml(formatMoney(it.discount))}</td>
          <td style="text-align:right;font-weight:700">${escapeHtml(formatMoney(it.importe))}</td>
        </tr>`,
    )
    .join('');

  win.document.write(`<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <title>Factura #${d.folioStr} - ${escapeHtml(branch.name)}</title>
  <style>
    body { font-family: Inter, Arial, sans-serif; color: #0f172a; margin: 28px; font-size: 13px; }
    .header { display: flex; justify-content: space-between; border-bottom: 2px solid #0f172a; padding-bottom: 14px; margin-bottom: 18px; }
    h1 { margin: 0; font-size: 20px; }
    .meta { margin-bottom: 16px; display: grid; grid-template-columns: 1fr 1fr; gap: 8px; background: #f8fafc; padding: 12px; border-radius: 8px; border: 1px solid #cbd5e1; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; }
    th { background: #0f172a; color: #fff; padding: 8px 10px; text-align: left; font-size: 12px; }
    td { padding: 8px 10px; border-bottom: 1px solid #e2e8f0; }
    .totals { margin-top: 16px; margin-left: auto; width: 280px; }
    .totals div { display: flex; justify-content: space-between; padding: 4px 0; }
    .totals .grand { font-size: 16px; font-weight: 700; border-top: 2px solid #0f172a; padding-top: 8px; margin-top: 4px; }
    .note { margin-top: 22px; font-size: 11.5px; color: #475569; border-top: 1px dashed #cbd5e1; padding-top: 10px; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h1>${escapeHtml(branch.name)}</h1>
      ${branch.tax_id ? `<div>RUC: ${escapeHtml(branch.tax_id)}</div>` : ''}
      ${branch.phone ? `<div>Tel: ${escapeHtml(branch.phone)}</div>` : ''}
      ${branch.address ? `<div>${escapeHtml(branch.address)}</div>` : ''}
    </div>
    <div style="text-align:right">
      <div style="font-size:18px;font-weight:700">FACTURA #${d.folioStr}${doc.isReprint ? ' (COPIA)' : ''}</div>
      <div>Emitida: ${escapeHtml(d.dateStr)}</div>
      ${sale.status === 'voided' ? '<div><strong>VENTA ANULADA</strong></div>' : ''}
    </div>
  </div>
  <div class="meta">
    <div><strong>Cliente:</strong> ${escapeHtml(d.customerName)}</div>
    <div><strong>RUC / Cédula:</strong> ${escapeHtml(customer?.tax_id?.trim() || '-')}</div>
    <div><strong>Método de pago:</strong> ${escapeHtml(d.paymentSummary)}</div>
    <div><strong>Atendió:</strong> ${escapeHtml(doc.cashier_name || '-')}</div>
    ${sale.notes ? `<div style="grid-column:span 2"><strong>Notas / Referencia:</strong> ${escapeHtml(sale.notes)}</div>` : ''}
  </div>
  <table>
    <thead>
      <tr>
        <th>Producto / Descripción</th>
        <th style="text-align:right">Cant.</th>
        <th style="text-align:right">Precio Unitario</th>
        <th style="text-align:right">Desc.</th>
        <th style="text-align:right">Importe</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="totals">
    <div><span>Subtotal:</span><strong>${escapeHtml(formatMoney(d.subtotal))}</strong></div>
    <div><span>Descuento:</span><strong>-${escapeHtml(formatMoney(sale.discount_total))}</strong></div>
    <div class="grand"><span>TOTAL:</span><span>${escapeHtml(formatMoney(sale.total))}</span></div>
    ${
      sale.cash_received > 0
        ? `<div><span>Efectivo recibido:</span><strong>${escapeHtml(formatMoney(sale.cash_received))}</strong></div>
    <div><span>Cambio:</span><strong>${escapeHtml(formatMoney(Math.round(sale.change_given)))}</strong></div>`
        : ''
    }
  </div>
  <div class="note">
    Precios finales sin IVA. ${escapeHtml(branch.receipt_footer?.trim() || 'Conserve esta factura para cambios y garantías.')}
  </div>
  <script>window.onload = function() { window.print(); };</script>
</body>
</html>`);
  win.document.close();
  return true;
}

export function ReceiptPaper({ doc }: { doc: SaleDocument }) {
  const unitOf = useSaleUnitResolver();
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
                <td className="col-qty">
                  {formatQty(item.quantity)}
                  {unitOf(item) && <span className="receipt-qty-unit">{unitOf(item)}</span>}
                </td>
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
  const unitOf = useSaleUnitResolver();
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
            className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3"
            style={{ borderColor: 'var(--divider)' }}
          >
            <button type="button" className="btn" onClick={onClose}>
              Cerrar (Esc)
            </button>
            <button type="button" className="btn font-semibold" onClick={() => downloadSaleInvoicePdf(doc, unitOf)}>
              <FileDown size={16} />
              Descargar PDF
            </button>
            <button
              type="button"
              className="btn font-semibold"
              onClick={() => {
                if (!openSaleInvoiceDigital(doc, unitOf)) window.alert('Habilite las ventanas emergentes para ver la factura digital o use «Descargar PDF».');
              }}
            >
              <FileText size={16} />
              Factura digital
            </button>
            <WhatsAppInvoiceButton doc={doc} />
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
