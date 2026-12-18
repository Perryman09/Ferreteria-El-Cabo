import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Upload } from 'lucide-react';
import * as XLSX from 'xlsx';
import { sheetRowsKeepingCodes } from '@/lib/sheetRows';
import { useApp } from '@/context/AppContext';
import { formatMoney, round2 } from '@/lib/money';
import { normalizeSearch } from '@/lib/search';
import { importHistoricalSales, saveProductComplete, type ImportSaleInput } from '@/services/posBackend';
import {
  SUMMARY_PRODUCT_NAME,
  SUMMARY_PRODUCT_SKU,
  isGenericCustomer,
  isSummaryLineName,
  isTotalsRow,
  parseSaleDate as parseDate,
  toNum,
} from '@/lib/salesImportParse';
import { toErrorMessage } from '@/services/syncEngine';
import type { PaymentMethod } from '@/types/database';
import { LargeModal } from '@/components/ui/LargeModal';

interface SalesImportModalProps {
  open: boolean;
  onClose: () => void;
  /** Se llama tras importar para recargar el historial. */
  onImported: () => void;
}

type FieldKey =
  | 'factura'
  | 'fecha'
  | 'cliente'
  | 'forma_pago'
  | 'referencia_pago'
  | 'codigo_barras'
  | 'sku'
  | 'producto'
  | 'cantidad'
  | 'precio'
  | 'descuento'
  | 'total';

const FIELDS: Array<{ key: FieldKey; aliases: string[] }> = [
  { key: 'factura', aliases: ['factura', 'factura_no', 'numero_de_factura', 'no_de_factura', 'invoice', 'folio', 'nro_factura', 'numero_factura', 'no_factura', 'documento', 'venta', 'ticket'] },
  { key: 'fecha', aliases: ['fecha', 'date', 'fecha_venta', 'fecha_factura'] },
  { key: 'cliente', aliases: ['cliente', 'nombre_cliente', 'nombre_del_cliente', 'customer', 'ruc', 'cedula', 'ruc_cliente'] },
  { key: 'forma_pago', aliases: ['forma_pago', 'forma_de_pago', 'metodo_pago', 'metodo_de_pago', 'pago', 'tipo_pago', 'payment'] },
  { key: 'referencia_pago', aliases: ['referencia_pago', 'referencia', 'ref_pago', 'no_transferencia'] },
  { key: 'codigo_barras', aliases: ['codigo_barras', 'cod_barras', 'barcode', 'ean', 'codigo_de_barras'] },
  { key: 'sku', aliases: ['sku', 'codigo', 'cod', 'code', 'item', 'codigo_producto'] },
  { key: 'producto', aliases: ['producto', 'descripcion', 'nombre', 'articulo', 'detalle', 'nombre_producto'] },
  { key: 'cantidad', aliases: ['cantidad', 'cant', 'qty', 'unidades'] },
  { key: 'precio', aliases: ['precio', 'precio_unitario', 'p_unitario', 'pu', 'precio_venta', 'unit_price', 'valor_unitario'] },
  { key: 'descuento', aliases: ['descuento', 'desc', 'descuento_c$', 'descuento_cordobas', 'discount'] },
  // Total de la factura: para reportes que solo traen totales (sin detalle de productos)
  { key: 'total', aliases: ['total', 'total_pagado', 'total_venta', 'total_factura', 'monto_total', 'importe_total'] },
];

const MAX_ROWS = 3000;

/** Columnas de la plantilla (se muestran igual que en «Importar productos»). */
const SALES_COLUMNS: Array<{ key: string; required: boolean; description: string; example: string }> = [
  { key: 'factura', required: false, description: 'Número o referencia de la factura. Si falta, cada fila es una venta. No se duplica si se importa de nuevo.', example: 'F-1001' },
  { key: 'fecha', required: false, description: 'aaaa-mm-dd o dd/mm/aaaa. Vacío = hoy.', example: '2026-12-01' },
  { key: 'cliente', required: false, description: 'Nombre o RUC de un cliente registrado; si no existe, queda consumidor final.', example: 'Juan Pérez' },
  { key: 'forma_pago', required: false, description: 'efectivo, tarjeta o transferencia. Vacío = efectivo.', example: 'efectivo' },
  { key: 'sku', required: false, description: 'SKU del producto (prioridad 1 junto con código de barras).', example: 'TRU-16' },
  { key: 'codigo_barras', required: false, description: 'Código de barras del producto.', example: '7501206612345' },
  { key: 'producto', required: false, description: 'Nombre exacto del producto (si no hay SKU ni código de barras).', example: 'Martillo uña 16 oz' },
  { key: 'cantidad', required: true, description: 'Cantidad vendida (acepta «10.00 Unidad»).', example: '2' },
  { key: 'precio', required: false, description: 'Precio unitario final. Vacío = precio actual del producto.', example: '250' },
  { key: 'descuento', required: false, description: 'Descuento en C$ de la línea.', example: '0' },
  {
    key: 'total',
    required: false,
    description: 'Solo para ventas sin detalle (reporte de totales del sistema anterior): total de la factura. Se registra como «Venta migrada (sin detalle)».',
    example: '476.70',
  },
];

const METHOD_ALIASES: Array<{ method: PaymentMethod; words: string[] }> = [
  { method: 'cash', words: ['efectivo', 'cash', 'contado', 'cordobas', 'dolares'] },
  { method: 'card', words: ['tarjeta', 'card', 'pos', 'credito tarjeta', 'debito'] },
  { method: 'transfer', words: ['transferencia', 'transfer', 'deposito', 'banco', 'ach'] },
];

const METHOD_LABEL: Record<string, string> = { cash: 'Efectivo', card: 'Tarjeta', transfer: 'Transferencia' };

const normHeader = (h: string) =>
  h
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9$]+/g, '_')
    .replace(/^_+|_+$/g, '');

/** Todas las variantes de encabezado reconocidas (para ubicar la fila de encabezados). */
const ALL_ALIASES = new Set(FIELDS.flatMap((f) => f.aliases));

/**
 * Algunos sistemas exportan un título en la primera fila («Ventas - Ferretería…») y los encabezados
 * más abajo: se usa como encabezado la fila (de las primeras 15) con más columnas reconocidas.
 */
function findHeaderRow(sheet: XLSX.WorkSheet): number {
  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: true }).slice(0, 15);
  let best = 0;
  let bestHits = 0;
  grid.forEach((row, idx) => {
    const hits = row.filter((c) => ALL_ALIASES.has(normHeader(String(c ?? '')))).length;
    if (hits > bestHits) {
      best = idx;
      bestHits = hits;
    }
  });
  return best;
}

interface PreviewLine {
  rowNo: number;
  /** Venta sin detalle de productos: se registra con el producto genérico «Venta migrada (sin detalle)». */
  summary: boolean;
  productId: string | null;
  productName: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  error: string | null;
}

interface PreviewSale {
  ref: string;
  date: string | null;
  customerId: string | null;
  customerLabel: string;
  method: PaymentMethod;
  paymentRef: string | null;
  lines: PreviewLine[];
  errors: string[];
  total: number;
}

export function SalesImportModal({ open, onClose, onImported }: SalesImportModalProps) {
  const { ctx, catalog, customers, notify, refreshCatalog } = useApp();
  const [fileState, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sales, setSales] = useState<PreviewSale[] | null>(null);
  const [deductStock, setDeductStock] = useState(false);

  const reset = () => {
    setFile(null);
    setSales(null);
    setError(null);
    setDeductStock(false);
  };
  const close = () => {
    reset();
    onClose();
  };

  const downloadTemplate = () => {
    const csv =
      '\uFEFFfactura,fecha,cliente,forma_pago,sku,codigo_barras,producto,cantidad,precio,descuento\n' +
      'F-1001,2026-12-01,,efectivo,TRU-16,7501206612345,Martillo uña 16 oz,2,250,0\n' +
      'F-1001,2026-12-01,,efectivo,PVC-12,,Tubo PVC 1/2,5,85,10\n' +
      'F-1002,2026-12-02,Juan Pérez,transferencia,,,Cemento gris 42.5 kg,10,320,0\n';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'plantilla-ventas.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const readFile = async (picked?: File) => {
    const file = picked ?? fileState;
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const isCsv = file.name.toLowerCase().endsWith('.csv');
      const wb = isCsv
        ? // raw: los valores quedan como texto (fechas sin desfase de zona horaria, facturas «0002» con ceros)
          XLSX.read(await file.text(), { type: 'string', raw: true })
        : XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      if (!sheet) throw new Error('El archivo no contiene hojas con datos.');
      const headerRow = findHeaderRow(sheet);
      const data = sheetRowsKeepingCodes(sheet, { range: headerRow })
        // Filas totalmente vacías (separadores, pies de página) se ignoran
        .filter((r) => Object.values(r).some((v) => String(v ?? '').trim() !== ''))
        // Fila de totales al pie del reporte («Total: (29 ventas del filtro)»)
        .filter((r) => !isTotalsRow(Object.values(r)));
      if (data.length === 0) throw new Error('El archivo no tiene filas.');
      if (data.length > MAX_ROWS) throw new Error(`El archivo excede el máximo de ${MAX_ROWS} líneas.`);

      const hdrs = Object.keys(data[0]);
      const col = {} as Record<FieldKey, string>;
      const used = new Set<string>();
      for (const f of FIELDS) {
        const hit = hdrs.find((h) => !used.has(h) && f.aliases.includes(normHeader(h)));
        col[f.key] = hit ?? '';
        if (hit) used.add(hit);
      }
      if (!col.cantidad && !col.total) {
        throw new Error(
          `Falta la columna "cantidad". Columnas encontradas: ${hdrs.filter((h) => !h.startsWith('__EMPTY')).join(', ') || '(ninguna)'}. ` +
            'El archivo debe tener una fila por producto vendido (use «Descargar plantilla CSV»).',
        );
      }
      if (!col.producto && !col.sku && !col.codigo_barras && !col.total) {
        throw new Error('Falta una columna para identificar el producto (producto, sku o codigo_barras) o el total de la factura.');
      }
      // Reporte con solo totales por factura (sin columnas de producto): todas las ventas son resumen
      const summaryFile = !col.producto && !col.sku && !col.codigo_barras;

      const products = catalog.products.filter((p) => p.active && !p.is_kit);
      const byBarcode = new Map<string, (typeof products)[number]>();
      const bySku = new Map<string, (typeof products)[number]>();
      const byName = new Map<string, (typeof products)[number]>();
      for (const p of products) {
        if (p.barcode) byBarcode.set(p.barcode.trim().toLowerCase(), p);
        if (p.sku) bySku.set(p.sku.trim().toLowerCase(), p);
        const k = normalizeSearch(p.name);
        if (k && !byName.has(k)) byName.set(k, p);
      }
      const custByName = new Map<string, string>();
      const custByTax = new Map<string, string>();
      for (const c of customers) {
        if (!c.active) continue;
        custByName.set(normalizeSearch(c.name), c.id);
        if (c.tax_id) custByTax.set(c.tax_id.trim().toLowerCase(), c.id);
      }

      const get = (row: Record<string, unknown>, k: FieldKey) => (col[k] ? row[col[k]] : '');
      const groups = new Map<string, PreviewSale>();

      data.forEach((row, i) => {
        // Número de fila real del Excel (sheet_to_json guarda __rowNum__ en base 0)
        const rowNo = ((row as { __rowNum__?: number }).__rowNum__ ?? i + headerRow + 1) + 1;
        const refRaw = String(get(row, 'factura') ?? '').trim();
        const ref = refRaw || `FILA-${rowNo}`;
        let sale = groups.get(ref);
        if (!sale) {
          const dateRaw = get(row, 'fecha');
          const date = parseDate(dateRaw) ?? (String(dateRaw ?? '').trim() === '' ? new Date().toISOString() : null);
          const custRaw = String(get(row, 'cliente') ?? '').trim();
          let customerId: string | null = null;
          let customerLabel = 'Consumidor final';
          const errs: string[] = [];
          if (custRaw && !isGenericCustomer(custRaw)) {
            customerId = custByTax.get(custRaw.toLowerCase()) ?? custByName.get(normalizeSearch(custRaw)) ?? null;
            customerLabel = customerId ? custRaw : `${custRaw} (no registrado → consumidor final)`;
          }
          const payRaw = normalizeSearch(String(get(row, 'forma_pago') ?? ''));
          let method: PaymentMethod = 'cash';
          if (payRaw) {
            const hit = METHOD_ALIASES.find((m) => m.words.some((w) => payRaw.includes(w)));
            if (hit) method = hit.method;
            else errs.push(`Forma de pago no reconocida: "${String(get(row, 'forma_pago'))}"`);
          }
          if (!date) errs.push(`Fecha inválida: "${String(dateRaw)}"`);
          const payRef = String(get(row, 'referencia_pago') ?? '').trim();
          sale = {
            ref,
            date,
            customerId,
            customerLabel,
            method,
            paymentRef: payRef || null,
            lines: [],
            errors: errs,
            total: 0,
          };
          groups.set(ref, sale);
        }

        const bc = String(get(row, 'codigo_barras') ?? '').trim().toLowerCase();
        const sku = String(get(row, 'sku') ?? '').trim().toLowerCase();
        const name = String(get(row, 'producto') ?? '').trim();
        const prod =
          (bc && byBarcode.get(bc)) ||
          (sku && bySku.get(sku)) ||
          (name && byName.get(normalizeSearch(name))) ||
          null;
        const qty = toNum(get(row, 'cantidad'));
        const priceRaw = toNum(get(row, 'precio'));
        const discRaw = toNum(get(row, 'descuento'));
        const totalRaw = toNum(get(row, 'total'));
        // Venta sin detalle: archivo de totales, o línea «Venta migrada…» sin SKU ni código de barras
        if (!prod && !bc && !sku && (summaryFile || isSummaryLineName(name))) {
          const amount = !Number.isNaN(totalRaw)
            ? round2(totalRaw)
            : !Number.isNaN(priceRaw)
              ? round2(priceRaw * (qty > 0 ? qty : 1))
              : NaN;
          const disc = Number.isNaN(discRaw) ? 0 : round2(Math.max(0, discRaw));
          let err: string | null = null;
          if (!(amount > 0)) err = 'Total de la factura inválido';
          else if (disc > amount) err = 'El descuento supera el total';
          sale.lines.push({
            rowNo,
            summary: true,
            productId: null,
            productName: `${SUMMARY_PRODUCT_NAME}${name ? ` · ${name}` : ''}`,
            quantity: 1,
            unitPrice: amount > 0 ? amount : 0,
            discount: disc,
            error: err,
          });
          if (!err) sale.total = round2(sale.total + amount - disc);
          return;
        }
        let lineErr: string | null = null;
        if (!prod) lineErr = `Producto no encontrado: "${name || sku || bc || '—'}"`;
        else if (!(qty > 0)) lineErr = 'Cantidad inválida';
        else if (!Number.isNaN(priceRaw) && priceRaw < 0) lineErr = 'Precio inválido';
        const unitPrice = prod ? (Number.isNaN(priceRaw) ? prod.price : round2(priceRaw)) : 0;
        const gross = round2((qty > 0 ? qty : 0) * unitPrice);
        const discount = Number.isNaN(discRaw) ? 0 : round2(Math.max(0, discRaw));
        if (!lineErr && discount > gross) lineErr = 'El descuento supera el importe de la línea';
        sale.lines.push({
          rowNo,
          summary: false,
          productId: prod?.id ?? null,
          productName: prod?.name ?? (name || sku || bc || '—'),
          quantity: qty > 0 ? qty : 0,
          unitPrice,
          discount,
          error: lineErr,
        });
        if (!lineErr) sale.total = round2(sale.total + gross - discount);
      });

      const list = [...groups.values()];
      for (const s of list) {
        const bad = s.lines.filter((l) => l.error);
        if (bad.length > 0) s.errors.push(...bad.map((l) => `Fila ${l.rowNo}: ${l.error}`));
      }
      setSales(list);
    } catch (err) {
      setError(toErrorMessage(err, 'No se pudo leer el archivo.'));
    } finally {
      setBusy(false);
    }
  };

  const valid = useMemo(() => (sales ?? []).filter((s) => s.errors.length === 0 && s.lines.length > 0), [sales]);
  const invalid = useMemo(() => (sales ?? []).filter((s) => s.errors.length > 0), [sales]);
  const validTotal = useMemo(() => valid.reduce((a, s) => round2(a + s.total), 0), [valid]);

  /** Busca (o crea, inactivo, sin stock ni costo) el producto genérico de las ventas sin detalle. */
  const ensureSummaryProduct = async (): Promise<string> => {
    const existing = catalog.products.find((p) => (p.sku ?? '').toUpperCase() === SUMMARY_PRODUCT_SKU);
    if (existing) return existing.id;
    if (!ctx) throw new Error('No hay sucursal activa.');
    const unit =
      catalog.units.find((u) => /^(und|u|unid|unidad)$/i.test(u.abbreviation ?? '') || /^unidad/i.test(u.name)) ?? catalog.units[0];
    if (!unit) throw new Error('No hay unidades de medida registradas; cree la unidad «Unidad» antes de importar.');
    const saved = await saveProductComplete({
      branch_id: ctx.branch.id,
      sku: SUMMARY_PRODUCT_SKU,
      barcode: null,
      name: SUMMARY_PRODUCT_NAME,
      specs: null,
      description: 'Ventas importadas del sistema anterior que solo traen el total de la factura. No se vende en el POS.',
      brand_id: null,
      category_id: null,
      subcategory_id: null,
      base_unit_id: unit.id,
      cost: 0,
      price: 0,
      is_taxable: false,
      tax_rate: 0,
      min_margin_pct: 0,
      initial_stock: 0,
      min_stock: 0,
      reorder_qty: 0,
      allow_fraction: false,
      price_locked: true,
      is_kit: false,
      aisle: null,
      shelf: null,
      bin: null,
      preferred_supplier_id: null,
      active: false,
      presentations: [],
      aliases: [],
      kitComponents: [],
      relations: [],
    });
    await refreshCatalog();
    return saved.id;
  };

  const doImport = async () => {
    if (valid.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      // Ventas sin detalle: se usan con un producto genérico inactivo (no aparece en el POS) y nunca
      // descuentan stock.
      let summaryProductId: string | null = null;
      if (valid.some((s) => s.lines.some((l) => l.summary))) {
        summaryProductId = await ensureSummaryProduct();
      }
      const toPayload = (s: PreviewSale): ImportSaleInput => ({
        ref: s.ref,
        date: s.date as string,
        customer_id: s.customerId,
        method: s.method,
        payment_reference: s.paymentRef,
        items: s.lines.map((l) => ({
          product_id: (l.summary ? summaryProductId : l.productId) as string,
          quantity: l.quantity,
          unit_price: l.unitPrice,
          discount: l.discount,
        })),
      });
      const summarySales = valid.filter((s) => s.lines.some((l) => l.summary));
      const detailSales = valid.filter((s) => !s.lines.some((l) => l.summary));
      const res = { imported: 0, skipped: 0 };
      if (summarySales.length > 0) {
        const r = await importHistoricalSales(summarySales.map(toPayload), { deductStock: false });
        res.imported += r.imported;
        res.skipped += r.skipped;
      }
      if (detailSales.length > 0) {
        const r = await importHistoricalSales(detailSales.map(toPayload), { deductStock });
        res.imported += r.imported;
        res.skipped += r.skipped;
      }
      notify(
        res.skipped > 0
          ? `${res.imported} ventas importadas; ${res.skipped} ya existían y se omitieron.`
          : `${res.imported} ventas importadas correctamente.`,
        'ok',
      );
      if (deductStock) await refreshCatalog();
      onImported();
      close();
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const msg = toErrorMessage(err, 'No se pudieron importar las ventas.');
      // RPC inexistente en Supabase (script de importación no aplicado)
      if (code === 'PGRST202' || /could not find the function|import_historical_sales/i.test(msg)) {
        setError(
          'La función de importación de ventas (import_historical_sales) no está instalada en la base de datos. ' +
            'Hay que aplicarla desde el SQL Editor de Supabase.',
        );
      } else {
        setError(`No se importó ninguna venta: ${msg}`);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <LargeModal
      open={open}
      onClose={close}
      maxWidth="max-w-5xl"
      title={
        <span className="inline-flex items-center gap-2">
          <FileSpreadsheet size={22} /> Importar ventas
        </span>
      }
      subtitle="Una fila por producto vendido; las filas con la misma factura forman una sola venta."
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            {sales ? `${valid.length} ventas listas · ${formatMoney(validTotal)}${invalid.length ? ` · ${invalid.length} con errores (se omiten)` : ''}` : ''}
          </p>
          <div className="flex gap-2">
            <button type="button" className="btn" onClick={close}>
              Cancelar
            </button>
            {sales ? (
              <>
                <button type="button" className="btn" onClick={reset} disabled={busy}>
                  Cambiar archivo
                </button>
                <button type="button" className="btn btn-charge" onClick={doImport} disabled={busy || valid.length === 0}>
                  <CheckCircle2 size={16} /> Importar {valid.length} ventas
                </button>
              </>
            ) : (
              <button type="button" className="btn btn-charge" onClick={() => void readFile()} disabled={!fileState || busy}>
                <Upload size={16} /> {busy ? 'Leyendo…' : 'Leer archivo'}
              </button>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-4 p-1">
        {error && (
          <div className="flex items-start gap-2 rounded-lg border p-3 text-sm font-semibold" style={{ backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}>
            <AlertTriangle size={18} className="mt-0.5 shrink-0" /> {error}
          </div>
        )}

        {!sales ? (
          <div className="space-y-4">
            <div className="rounded-xl border p-4 text-sm font-medium" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
              <p className="text-base font-bold">Cómo preparar el archivo</p>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                <li>Una <strong>fila por producto vendido</strong>; las filas con la misma <strong>factura</strong> forman una sola venta.</li>
                <li>Se lee la <strong>primera hoja</strong>; los encabezados pueden estar en cualquiera de las primeras filas (sin importar mayúsculas ni tildes). Máximo {MAX_ROWS} filas.</li>
                <li>Antes de guardar verá una vista previa con el resultado de cada venta.</li>
              </ul>
            </div>

            <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--divider)' }}>
              <table className="data-table">
                <thead>
                  <tr className="text-left">
                    <th>Columna</th>
                    <th>Tipo</th>
                    <th>Descripción</th>
                    <th>Ejemplo</th>
                  </tr>
                </thead>
                <tbody>
                  {SALES_COLUMNS.map((c) => (
                    <tr key={c.key}>
                      <td className="font-mono font-bold">{c.key}</td>
                      <td>
                        <span
                          className="inline-flex rounded-full border px-2 py-0.5 text-xs font-bold"
                          style={{
                            backgroundColor: c.required ? 'var(--warn-bg)' : 'var(--surface-muted)',
                            borderColor: c.required ? 'var(--warn-border)' : 'var(--border)',
                            color: c.required ? 'var(--warn-ink)' : 'var(--ink)',
                          }}
                        >
                          {c.required ? 'Obligatoria' : 'Opcional'}
                        </span>
                      </td>
                      <td>{c.description}</td>
                      <td className="font-mono text-xs">{c.example}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button type="button" className="btn" onClick={downloadTemplate}>
                <Download size={16} /> Descargar plantilla CSV
              </button>
              <label className="btn cursor-pointer">
                <FileSpreadsheet size={16} /> {fileState ? fileState.name : 'Seleccionar archivo Excel / CSV'}
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  disabled={busy}
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    e.target.value = '';
                    setFile(f);
                    setError(null);
                    if (f) void readFile(f);
                  }}
                />
              </label>
              {busy && <span className="text-sm font-semibold">Leyendo archivo…</span>}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm font-semibold" style={{ borderColor: 'var(--border)' }}>
              <input
                type="checkbox"
                className="mt-1"
                checked={deductStock}
                onChange={(e) => setDeductStock(e.target.checked)}
              />
              <span>
                Descontar del inventario las cantidades vendidas
                <span className="block text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                  Déjelo apagado si el stock actual ya refleja estas ventas (lo normal al cargar historial).
                </span>
              </span>
            </label>

            <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
              <table className="w-full text-sm">
                <thead className="text-left text-xs font-bold uppercase tracking-wide" style={{ backgroundColor: 'var(--surface-muted)' }}>
                  <tr>
                    <th className="px-3 py-2">Factura</th>
                    <th className="px-3 py-2">Fecha</th>
                    <th className="px-3 py-2">Cliente</th>
                    <th className="px-3 py-2">Pago</th>
                    <th className="px-3 py-2 text-right">Líneas</th>
                    <th className="px-3 py-2 text-right">Total</th>
                    <th className="px-3 py-2">Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {sales.map((s) => (
                    <tr key={s.ref} className="border-t align-top" style={{ borderColor: 'var(--border)' }}>
                      <td className="px-3 py-2 font-bold">{s.ref}</td>
                      <td className="px-3 py-2">{s.date ? new Date(s.date).toLocaleDateString('es-NI') : '—'}</td>
                      <td className="px-3 py-2">{s.customerLabel}</td>
                      <td className="px-3 py-2">{METHOD_LABEL[s.method] ?? s.method}</td>
                      <td className="px-3 py-2 text-right">{s.lines.length}</td>
                      <td className="px-3 py-2 text-right font-bold">{formatMoney(s.total)}</td>
                      <td className="px-3 py-2">
                        {s.errors.length === 0 ? (
                          <span className="inline-flex items-center gap-1 font-bold" style={{ color: 'var(--ok-ink)' }}>
                            <CheckCircle2 size={14} /> Lista
                          </span>
                        ) : (
                          <ul className="space-y-0.5 font-semibold" style={{ color: 'var(--danger-ink)' }}>
                            {s.errors.slice(0, 3).map((e, i) => (
                              <li key={i}>{e}</li>
                            ))}
                            {s.errors.length > 3 && <li>… y {s.errors.length - 3} más</li>}
                          </ul>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </LargeModal>
  );
}
