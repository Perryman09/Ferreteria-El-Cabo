import * as XLSX from 'xlsx';
import { exportToPdf, exportToPdfFile, type ExportColumn, type PdfExportParams } from '@/lib/exportUtils';
import { formatQty } from '@/lib/money';

/** Línea exportable de un pedido a proveedor. Nunca lleva costo ni precio. */
export interface SupplierOrderLine {
  sku: string | null;
  description: string;
  brand_name: string | null;
  category_name: string | null;
  unit_name: string | null;
  quantity: number;
}

export interface SupplierOrderHeader {
  folio?: number | null;
  supplierName: string | null;
  orderDate: string;
  notes: string | null;
}

export function supplierOrderFolio(folio: number | null | undefined): string {
  return folio ? String(folio).padStart(5, '0') : '';
}

function fileBase(header: SupplierOrderHeader): string {
  const folio = supplierOrderFolio(header.folio);
  const supplier = (header.supplierName ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 30);
  return ['pedido-proveedor', folio, supplier, header.orderDate].filter(Boolean).join('-');
}

const qtyLabel = (r: SupplierOrderLine) => `${formatQty(r.quantity)}${r.unit_name ? ` ${r.unit_name}` : ''}`;

// Los archivos para el proveedor solo llevan la cantidad a pedir y la descripción.
const columns: ExportColumn<SupplierOrderLine>[] = [
  { header: 'Cantidad a pedir', value: qtyLabel },
  { header: 'Descripción', value: (r) => r.description },
];

function onlyWithQty(lines: SupplierOrderLine[]): SupplierOrderLine[] {
  return lines.filter((l) => Number.isFinite(l.quantity) && l.quantity > 0);
}

export function buildSupplierOrderPdfParams(
  header: SupplierOrderHeader,
  lines: SupplierOrderLine[],
): PdfExportParams<SupplierOrderLine> {
  const rows = onlyWithQty(lines);
  const folio = supplierOrderFolio(header.folio);
  const totalUnits = rows.reduce((acc, r) => acc + r.quantity, 0);
  return {
    filename: fileBase(header),
    title: folio ? `Pedido a proveedor #${folio}` : 'Pedido a proveedor',
    subtitle: `Proveedor: ${header.supplierName || 'Sin proveedor'} · Fecha: ${header.orderDate} · ${rows.length} producto(s) · ${formatQty(totalUnits)} unidad(es)`,
    columns,
    rows,
    fontSize: 10,
    footerNote: header.notes ? `Nota: ${header.notes}` : undefined,
  };
}

export function exportSupplierOrderPdf(header: SupplierOrderHeader, lines: SupplierOrderLine[]): void {
  exportToPdf(buildSupplierOrderPdfParams(header, lines));
}

export function exportSupplierOrderPdfFile(header: SupplierOrderHeader, lines: SupplierOrderLine[]): File {
  return exportToPdfFile(buildSupplierOrderPdfParams(header, lines));
}

export function exportSupplierOrderXlsx(header: SupplierOrderHeader, lines: SupplierOrderLine[]): void {
  const rows = onlyWithQty(lines);
  const folio = supplierOrderFolio(header.folio);
  const matrix: (string | number)[][] = [
    ['FERRETERÍA EL CABO'],
    [folio ? `Pedido a proveedor #${folio}` : 'Pedido a proveedor'],
    ['Proveedor', header.supplierName || 'Sin proveedor'],
    ['Fecha', header.orderDate],
  ];
  if (header.notes) matrix.push(['Nota', header.notes]);
  matrix.push([]);
  const headerRowIdx = matrix.length;
  matrix.push(['Cantidad a pedir', 'Descripción']);
  for (const r of rows) {
    matrix.push([qtyLabel(r), r.description]);
  }

  const ws = XLSX.utils.aoa_to_sheet(matrix);
  ws['!cols'] = [0, 1].map((idx) => {
    const maxLen = matrix
      .slice(headerRowIdx)
      .reduce((acc, row) => Math.max(acc, String(row[idx] ?? '').length), 8);
    return { wch: Math.min(50, maxLen + 2) };
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Pedido');
  XLSX.writeFile(wb, `${fileBase(header)}.xlsx`);
}

/** Mensaje de WhatsApp con el mismo formato que las cotizaciones (sin montos). */
export function supplierOrderWhatsAppMessage(branchName: string, header: SupplierOrderHeader, lines: SupplierOrderLine[]): string {
  const rows = onlyWithQty(lines);
  const folio = supplierOrderFolio(header.folio);
  return [
    `*${branchName.toUpperCase()}*`,
    folio ? `Pedido a proveedor #${folio}` : 'Pedido a proveedor',
    `Proveedor: ${header.supplierName || 'Sin proveedor'}`,
    `Fecha: ${header.orderDate}`,
    `*PRODUCTOS: ${rows.length}*`,
  ].join('\n');
}

/** Teléfono del proveedor en formato de wa.me: 8 dígitos (Nicaragua) se prefijan con 505. */
export function supplierWhatsAppPhone(raw: string | null | undefined): string {
  const digits = (raw ?? '').replace(/\D/g, '');
  return digits.length === 8 ? `505${digits}` : digits;
}

export type SupplierOrderShareResult = 'shared' | 'cancelled' | 'downloaded';

/** Teléfono o tableta: ahí sí se comparte el PDF con la hoja de compartir del sistema. */
export function isMobileDevice(): boolean {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

/**
 * En computadora, abre la pestaña de WhatsApp en el mismo clic (antes de guardar),
 * porque el navegador bloquea las ventanas que se abren después de esperar al servidor.
 */
export function openWhatsAppPlaceholder(): Window | null {
  if (isMobileDevice()) return null;
  const win = window.open('', '_blank');
  if (win) win.opener = null;
  return win;
}

/**
 * Envía el pedido por WhatsApp.
 * - Teléfono/tableta: se adjunta el PDF con la hoja de compartir (si el equipo lo permite).
 * - Computadora (o si lo anterior falla): se descarga el PDF y se abre el chat del proveedor
 *   con el mensaje listo, para adjuntar el archivo.
 */
export async function shareSupplierOrderWhatsApp(
  branchName: string,
  header: SupplierOrderHeader,
  lines: SupplierOrderLine[],
  supplierPhone: string | null | undefined,
  preOpened: Window | null = null,
): Promise<{ result: SupplierOrderShareResult; fileName: string }> {
  const message = supplierOrderWhatsAppMessage(branchName, header, lines);
  const file = exportSupplierOrderPdfFile(header, lines);

  if (isMobileDevice() && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
    try {
      const folio = supplierOrderFolio(header.folio);
      await navigator.share({ files: [file], title: folio ? `Pedido a proveedor #${folio}` : 'Pedido a proveedor', text: message });
      return { result: 'shared', fileName: file.name };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return { result: 'cancelled', fileName: file.name };
      // Otro error (p. ej. el navegador no lo permitió): se sigue con la descarga.
    }
  }

  const blobUrl = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);

  const phone = supplierWhatsAppPhone(supplierPhone);
  const encoded = encodeURIComponent(`${message}\n\nLe adjunto el pedido en PDF.`);
  const url = phone ? `https://wa.me/${phone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
  if (preOpened && !preOpened.closed) preOpened.location.href = url;
  else window.open(url, '_blank', 'noopener,noreferrer');
  return { result: 'downloaded', fileName: file.name };
}
