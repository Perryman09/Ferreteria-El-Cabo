import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

export interface ExportColumn<T> {
  header: string;
  value: (row: T) => string | number | null | undefined;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function exportToCsv<T>(filename: string, columns: ExportColumn<T>[], rows: T[]): void {
  const escapeCell = (v: string | number | null | undefined): string => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    if (/[",\n\r;]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };

  const lines = [
    columns.map((c) => escapeCell(c.header)).join(','),
    ...rows.map((r) => columns.map((c) => escapeCell(c.value(r))).join(',')),
  ];
  // BOM UTF-8 para que Excel muestre acentos y símbolo C$ sin corrupción.
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  downloadBlob(blob, filename.endsWith('.csv') ? filename : `${filename}.csv`);
}

export function exportToXlsx<T>(filename: string, sheetName: string, columns: ExportColumn<T>[], rows: T[]): void {
  const matrix = [
    columns.map((c) => c.header),
    ...rows.map((r) => columns.map((c) => c.value(r) ?? '')),
  ];
  const ws = XLSX.utils.aoa_to_sheet(matrix);
  ws['!cols'] = columns.map((col, idx) => {
    const maxLen = matrix.reduce((acc, row) => Math.max(acc, String(row[idx] ?? '').length), col.header.length);
    return { wch: Math.min(44, Math.max(10, maxLen + 2)) };
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  XLSX.writeFile(wb, filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`);
}

export function exportToPdf<T>(params: {
  filename: string;
  title: string;
  subtitle?: string;
  columns: ExportColumn<T>[];
  rows: T[];
  footerNote?: string;
}): void {
  const doc = new jsPDF({ orientation: params.columns.length > 6 ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text('FERRETERÍA EL CABO', 14, 15);
  doc.setFontSize(11);
  doc.text(params.title, 14, 22);

  let startY = 27;
  if (params.subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(params.subtitle, 14, 27);
    startY = 32;
  }

  autoTable(doc, {
    startY,
    head: [params.columns.map((c) => c.header)],
    body: params.rows.map((r) => params.columns.map((c) => String(c.value(r) ?? ''))),
    styles: { fontSize: 8.5, cellPadding: 2 },
    headStyles: { fillColor: [24, 24, 27], textColor: [255, 255, 255] },
    alternateRowStyles: { fillColor: [247, 247, 248] },
  });

  if (params.footerNote) {
    const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? startY + 20;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text(params.footerNote, 14, Math.min(finalY + 8, doc.internal.pageSize.getHeight() - 12));
  }

  doc.save(params.filename.endsWith('.pdf') ? params.filename : `${params.filename}.pdf`);
}
