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

export interface PdfExportParams<T> {
  filename: string;
  title: string;
  subtitle?: string;
  columns: ExportColumn<T>[];
  rows: T[];
  footerNote?: string;
  /** Bloque de totales fijado al final de la hoja (pie de página). */
  bottomTotals?: Array<{ label: string; value: string; bold?: boolean }>;
  /** Tamaño de letra de la tabla (por defecto 8.5). */
  fontSize?: number;
  /**
   * Si se indica, cada hoja lleva como máximo esta cantidad de filas: las demás siguen en hojas nuevas
   * con el mismo encabezado y «Hoja X de Y» (todo en el mismo PDF).
   */
  rowsPerPage?: number;
  /** Escribe «Hoja X de Y» arriba a la derecha de cada hoja cuando el PDF tiene más de una. */
  pageNumbers?: boolean;
}

export function pdfFileName(filename: string): string {
  return filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
}

export function exportToPdf<T>(params: PdfExportParams<T>): void {
  buildPdfDoc(params).save(pdfFileName(params.filename));
}

/** Genera el mismo PDF que exportToPdf pero lo devuelve como archivo (para compartir). */
export function exportToPdfFile<T>(params: PdfExportParams<T>): File {
  const blob = buildPdfDoc(params).output('blob');
  return new File([blob], pdfFileName(params.filename), { type: 'application/pdf' });
}

function buildPdfDoc<T>(params: PdfExportParams<T>): jsPDF {
  const doc = new jsPDF({ orientation: params.columns.length > 6 ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
  const per = params.rowsPerPage && params.rowsPerPage > 0 ? Math.floor(params.rowsPerPage) : 0;
  const chunks: T[][] = [];
  if (per > 0) for (let i = 0; i < params.rows.length; i += per) chunks.push(params.rows.slice(i, i + per));
  if (chunks.length === 0) chunks.push(params.rows);

  let startY = 27;
  chunks.forEach((chunk, idx) => {
    if (idx > 0) doc.addPage();
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text('FERRETERÍA EL CABO', 14, 15);
    doc.setFontSize(11);
    doc.text(params.title, 14, 22);
    if (chunks.length > 1) {
      doc.setFontSize(10);
      doc.text(`Hoja ${idx + 1} de ${chunks.length}`, doc.internal.pageSize.getWidth() - 14, 15, { align: 'right' });
    }

    startY = 27;
    if (params.subtitle) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.text(params.subtitle, 14, 27);
      startY = 32;
    }

    autoTable(doc, {
      startY,
      head: [params.columns.map((c) => c.header)],
      body: chunk.map((r) => params.columns.map((c) => String(c.value(r) ?? ''))),
      styles: { fontSize: params.fontSize ?? 8.5, cellPadding: 2 },
      headStyles: { fillColor: [24, 24, 27], textColor: [255, 255, 255] },
      alternateRowStyles: { fillColor: [247, 247, 248] },
      // Las hojas que agrega la tabla al llenarse dejan espacio arriba para el número de hoja
      ...(params.pageNumbers ? { margin: { top: 22 } } : {}),
    });
  });

  if (params.pageNumbers && chunks.length === 1) {
    const total = doc.getNumberOfPages();
    if (total > 1) {
      for (let i = 1; i <= total; i++) {
        doc.setPage(i);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.text(`Hoja ${i} de ${total}`, doc.internal.pageSize.getWidth() - 14, 15, { align: 'right' });
        if (i > 1) {
          doc.setFontSize(11);
          doc.text(params.title, 14, 15);
        }
      }
      doc.setPage(total);
    }
  }

  if (params.bottomTotals && params.bottomTotals.length > 0) {
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? startY + 20;
    const noteLines = params.footerNote ? (doc.splitTextToSize(params.footerNote, pageW - 28) as string[]) : [];
    const noteH = noteLines.length * 4;
    const rowH = 7;
    const blockH = params.bottomTotals.length * rowH + 4;
    const blockTop = pageH - 12 - noteH - 4 - blockH;
    if (finalY + 6 > blockTop) doc.addPage();
    const x1 = pageW - 90;
    const x2 = pageW - 14;
    doc.setDrawColor(24, 24, 27);
    doc.setLineWidth(0.4);
    doc.line(x1, blockTop, x2, blockTop);
    params.bottomTotals.forEach((t, i) => {
      const y = blockTop + 6 + i * rowH;
      doc.setFont('helvetica', t.bold ? 'bold' : 'normal');
      doc.setFontSize(t.bold ? 13 : 10.5);
      doc.text(t.label, x1, y);
      doc.text(t.value, x2, y, { align: 'right' });
    });
    if (noteLines.length > 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.text(noteLines, 14, pageH - 12 - noteH + 3);
    }
    return doc;
  }

  if (params.footerNote) {
    const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? startY + 20;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text(params.footerNote, 14, Math.min(finalY + 8, doc.internal.pageSize.getHeight() - 12));
  }

  return doc;
}
