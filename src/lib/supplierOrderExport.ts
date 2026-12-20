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

const columns: ExportColumn<SupplierOrderLine>[] = [
  { header: 'Código / SKU', value: (r) => r.sku ?? '' },
  { header: 'Descripción', value: (r) => r.description },
  { header: 'Marca', value: (r) => r.brand_name ?? '' },
  { header: 'Categoría', value: (r) => r.category_name ?? '' },
  {
    header: 'Cantidad a pedir',
    value: (r) => `${formatQty(r.quantity)}${r.unit_name ? ` ${r.unit_name}` : ''}`,
  },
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
  matrix.push(['Código / SKU', 'Descripción', 'Marca', 'Categoría', 'Cantidad a pedir', 'Unidad']);
  for (const r of rows) {
    matrix.push([r.sku ?? '', r.description, r.brand_name ?? '', r.category_name ?? '', r.quantity, r.unit_name ?? '']);
  }

  const ws = XLSX.utils.aoa_to_sheet(matrix);
  ws['!cols'] = [0, 1, 2, 3, 4, 5].map((idx) => {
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
