import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Link2, PackagePlus, Sparkles, Upload } from 'lucide-react';
import * as XLSX from 'xlsx';
import { sheetRowsKeepingCodes } from '@/lib/sheetRows';
import { useApp } from '@/context/AppContext';
import { defaultUnit as pickDefaultUnit } from '@/lib/defaultUnit';
import { formatMoney, formatQty, round2, round3 } from '@/lib/money';
import { normalizeSearch } from '@/lib/search';
import {
  fetchSupplierProductCodes,
  normalizeSupplierText,
  createQuickTaxon,
  saveProductComplete,
  saveSupplierProductCodes,
  supplierMatchKey,
} from '@/services/posBackend';
import type { ProductRow, SupplierProductCodeRow } from '@/types/database';
import { LargeModal } from '@/components/ui/LargeModal';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { detectBrandInText, taxonExists } from '@/lib/brandDetect';
import { ProductPickerModal } from '@/components/ProductPickerModal';
import {
  BarcodeInUseDialog,
  barcodeOwnerMessage,
  findBarcodeOwner,
  findBarcodeOwnerRemote,
  type BarcodeOwner,
} from '@/components/BarcodeInUseDialog';

/** Línea lista para agregarse al formulario de Nueva Compra. */
export interface ImportedPurchaseLine {
  /** Id del producto; para productos nuevos aún no creados es «pending:…» (se crean al registrar la compra). */
  product_id: string;
  /** Nombre del producto nuevo pendiente de crear. */
  pending_name?: string;
  /** Código de barras de la fila (productos nuevos). */
  barcode?: string;
  unit_name: string;
  quantity: number;
  factor: number;
  unit_cost: number;
}

interface PurchaseImportModalProps {
  open: boolean;
  initialSupplierId: string;
  initialInvoiceNumber?: string;
  initialInvoiceDate?: string;
  purchaseTaxRate: number;
  onClose: () => void;
  onImported: (result: {
    supplierId: string;
    invoiceNumber: string;
    invoiceDate: string;
    lines: ImportedPurchaseLine[];
    newProducts: number;
    /**
     * Crea en la BD los productos nuevos (con su marca y categoría) y guarda las equivalencias del proveedor.
     * Se llama SOLO al registrar la compra; si el usuario sale sin registrar, no se guarda nada.
     * Recibe los códigos de barras editados en Nueva Compra y devuelve «pending:…» → id real.
     */
    commitNew: (barcodes: Map<string, string>) => Promise<Map<string, string>>;
  }) => void;
}

type FieldKey = 'codigo' | 'descripcion' | 'codigo_barras' | 'marca' | 'categoria' | 'unidad' | 'cantidad' | 'costo' | 'total' | 'precio_venta';

const FIELDS: Array<{ key: FieldKey; label: string; required: boolean; aliases: string[] }> = [
  { key: 'codigo', label: 'Código del proveedor', required: false, aliases: ['codigo', 'cod', 'code', 'item', 'ref', 'referencia', 'sku', 'codigo_proveedor', 'cod_proveedor', 'codigo_articulo'] },
  { key: 'descripcion', label: 'Descripción', required: true, aliases: ['descripcion', 'producto', 'nombre', 'detalle', 'articulo', 'description', 'concepto', 'nombre_producto'] },
  { key: 'codigo_barras', label: 'Código de barras', required: false, aliases: ['codigo_barras', 'cod_barras', 'barcode', 'ean', 'upc', 'codigo_de_barras'] },
  { key: 'marca', label: 'Marca', required: false, aliases: ['marca', 'brand', 'fabricante'] },
  { key: 'categoria', label: 'Categoría', required: false, aliases: ['categoria', 'category', 'familia', 'linea', 'grupo', 'rubro'] },
  { key: 'unidad', label: 'Unidad', required: false, aliases: ['unidad', 'um', 'u_m', 'unidad_medida', 'presentacion', 'empaque'] },
  { key: 'cantidad', label: 'Cantidad', required: true, aliases: ['cantidad', 'cant', 'qty', 'unidades', 'cantidad_comprada'] },
  { key: 'costo', label: 'Costo unitario', required: false, aliases: ['costo', 'costo_unitario', 'precio', 'precio_unitario', 'p_unitario', 'valor_unitario', 'unit_cost', 'precio_unit', 'pu', 'costo_unit'] },
  { key: 'precio_venta', label: 'Precio de venta (productos nuevos)', required: false, aliases: ['precio_venta', 'precio_de_venta', 'pvp', 'precio_publico', 'precio_al_publico', 'venta'] },
  { key: 'total', label: 'Importe total de la línea', required: false, aliases: ['total', 'importe', 'subtotal', 'monto', 'valor_total', 'total_linea'] },
];

const MAX_ROWS = 1000;

type RowStatus = 'linked' | 'suggested' | 'new' | 'skip';
type MatchSource = 'equivalencia' | 'código de barras' | 'SKU' | 'nombre' | 'sugerencia' | 'manual' | 'nuevo';

interface ImportRow {
  rowNo: number;
  code: string;
  description: string;
  barcode: string;
  unitText: string;
  quantity: number;
  /** Costo por unidad del proveedor, sin IVA. */
  unitCost: number;
  status: RowStatus;
  source: MatchSource | null;
  productId: string;
  unitName: string;
  factor: number;
  remember: boolean;
  newName: string;
  newCategoryId: string;
  /** Marca y Categoría tal como vienen en el archivo (se crean si no existen). */
  brandText: string;
  categoryText: string;
  newUnitId: string;
  newPrice: number;
}

function normHeader(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** Convierte «1,234.50», «1.234,50», «C$ 85» o «85,5» en número. */
function parseNum(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  let s = String(value ?? '').replace(/[^\d.,-]/g, '').trim();
  if (!s) return NaN;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    s = /,\d{1,2}$/.test(s) && s.split(',').length === 2 ? s.replace(',', '.') : s.replace(/,/g, '');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

function skuPrefixFrom(text: string | undefined): string {
  const clean = (text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z]/g, '')
    .toUpperCase();
  return clean.slice(0, 3) || 'GEN';
}

const SOURCE_LABEL: Record<MatchSource, string> = {
  equivalencia: 'Equivalencia guardada',
  'código de barras': 'Por código de barras',
  SKU: 'Por SKU',
  nombre: 'Por nombre exacto',
  sugerencia: 'Sugerencia',
  manual: 'Vinculado a mano',
  nuevo: 'Producto nuevo',
};

/** Fecha local de hoy (aaaa-mm-dd). */
function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function PurchaseImportModal({
  open,
  initialSupplierId,
  initialInvoiceNumber = '',
  initialInvoiceDate,
  purchaseTaxRate,
  onClose,
  onImported,
}: PurchaseImportModalProps) {
  const { ctx, catalog, searchIndex, notify } = useApp();
  const [step, setStep] = useState<'file' | 'map' | 'review'>('file');
  const [supplierId, setSupplierId] = useState(initialSupplierId);
  const [invoiceNumber, setInvoiceNumber] = useState(initialInvoiceNumber);
  const [invoiceDate, setInvoiceDate] = useState(() => initialInvoiceDate || localToday());
  const [pickerRow, setPickerRow] = useState<number | null>(null);
  const [suggestWarnOpen, setSuggestWarnOpen] = useState(false);
  // Advertencia de código de barras ya registrado (fila nueva del paso 3)
  const [barcodeConflict, setBarcodeConflict] = useState<{ rowNo: number; owner: BarcodeOwner } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rawRows, setRawRows] = useState<Array<Record<string, unknown>>>([]);
  const [mapping, setMapping] = useState<Record<FieldKey, string>>({} as Record<FieldKey, string>);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | RowStatus>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setStep('file');
    setSupplierId(initialSupplierId);
    setInvoiceNumber(initialInvoiceNumber);
    setInvoiceDate(initialInvoiceDate || localToday());
    setPickerRow(null);
    setSuggestWarnOpen(false);
    setFile(null);
    setHeaders([]);
    setRawRows([]);
    setMapping({} as Record<FieldKey, string>);
    setRows([]);
    setStatusFilter('all');
    setBusy(false);
    setError(null);
  }, [open, initialSupplierId]);

  const defaultUnitId = pickDefaultUnit(catalog.units)?.id ?? '';
  const supplierName = catalog.suppliers.find((s) => s.id === supplierId)?.name ?? '';

  const counts = useMemo(() => {
    const c = { linked: 0, suggested: 0, new: 0, skip: 0 };
    for (const r of rows) c[r.status] += 1;
    return c;
  }, [rows]);

  // Los costos del archivo se toman sin IVA; el IVA se calcula siempre y se suma completo al final
  const subtotal = useMemo(
    () => round2(rows.filter((r) => r.status !== 'skip').reduce((acc, r) => acc + round2(r.quantity * r.unitCost), 0)),
    [rows],
  );
  const taxAmount = round2((subtotal * purchaseTaxRate) / 100);
  const withTax = (n: number) => round2(n * (1 + purchaseTaxRate / 100));

  if (!open || !ctx) return null;

  const downloadTemplate = () => {
    const csv =
      '\uFEFFcodigo,descripcion,codigo_barras,marca,categoria,unidad,cantidad,costo_unitario,precio_venta\n' +
      'TRU-16,"Martillo uña 16 oz mango fibra",7501206612345,Truper,Herramientas,und,6,185.50,260\n' +
      'PVC-12,"Tubo PVC 1/2"" SDR 26",,,Plomería,und,20,62,85\n';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'plantilla-factura-compra.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  /* ---------------- Paso 1: leer archivo ---------------- */
  const readFile = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const isCsv = file.name.toLowerCase().endsWith('.csv');
      const wb = isCsv
        ? XLSX.read(await file.text(), { type: 'string' })
        : XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      if (!sheet) throw new Error('El archivo no contiene hojas con datos.');
      const data = sheetRowsKeepingCodes(sheet);
      if (data.length === 0) throw new Error('El archivo no tiene filas.');
      if (data.length > MAX_ROWS) throw new Error(`El archivo excede el máximo de ${MAX_ROWS} líneas.`);
      const hdrs = Object.keys(data[0]);
      const auto = {} as Record<FieldKey, string>;
      const used = new Set<string>();
      for (const f of FIELDS) {
        const hit = hdrs.find((h) => !used.has(h) && f.aliases.includes(normHeader(h)));
        if (hit) {
          auto[f.key] = hit;
          used.add(hit);
        } else {
          auto[f.key] = '';
        }
      }
      setHeaders(hdrs);
      setRawRows(data);
      setMapping(auto);
      setStep('map');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- Paso 2: emparejar ---------------- */
  const productByNormName = () => {
    const map = new Map<string, ProductRow>();
    for (const p of catalog.products) {
      if (p.is_kit || !p.active) continue;
      const k = normalizeSearch(p.name);
      if (k && !map.has(k)) map.set(k, p);
    }
    for (const a of catalog.aliases) {
      const p = catalog.products.find((x) => x.id === a.product_id);
      const k = normalizeSearch(a.alias);
      if (p && p.active && !p.is_kit && k && !map.has(k)) map.set(k, p);
    }
    return map;
  };

  const baseUnitName = (p: ProductRow) => catalog.units.find((u) => u.id === p.base_unit_id)?.name ?? 'Unidad';

  /** Busca en las presentaciones del producto una que coincida con la unidad del archivo (caja, docena...). */
  const unitFromText = (p: ProductRow, unitText: string): { unitName: string; factor: number } => {
    const t = normalizeSupplierText(unitText);
    if (t) {
      const pres = catalog.presentations.find(
        (pr) => pr.product_id === p.id && pr.active && normalizeSupplierText(pr.name) === t,
      );
      if (pres) return { unitName: pres.name, factor: pres.factor };
    }
    return { unitName: baseUnitName(p), factor: 1 };
  };

  const buildRows = async () => {
    const missing = FIELDS.filter((f) => f.required && !mapping[f.key]).map((f) => f.label);
    if (missing.length > 0) {
      setError(`Indique la columna de: ${missing.join(', ')}.`);
      return;
    }
    if (!mapping.costo && !mapping.total) {
      setError('Indique la columna de Costo unitario o la de Importe total.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let codes: SupplierProductCodeRow[] = [];
      if (supplierId) {
        try {
          codes = await fetchSupplierProductCodes(supplierId);
        } catch {
          notify('No se pudieron leer las equivalencias del proveedor (¿falta ejecutar la migración?). Se emparejará sin ellas.', 'warn');
        }
      }
      const codeMap = new Map(codes.map((c) => [c.match_key, c]));
      const byName = productByNormName();
      const bySku = new Map(
        catalog.products.filter((p) => p.active && p.sku && !p.is_kit).map((p) => [(p.sku ?? '').trim().toLowerCase(), p]),
      );
      const text = (r: Record<string, unknown>, k: FieldKey) => (mapping[k] ? String(r[mapping[k]] ?? '').trim() : '');

      const built: ImportRow[] = [];
      rawRows.forEach((r, i) => {
        const description = text(r, 'descripcion');
        const code = text(r, 'codigo');
        if (!description && !code) return; // fila vacía o de totales
        const qty = parseNum(text(r, 'cantidad'));
        if (!Number.isFinite(qty) || qty <= 0) return; // encabezados repetidos, totales, notas
        let cost = mapping.costo ? parseNum(text(r, 'costo')) : NaN;
        if (!Number.isFinite(cost) && mapping.total) {
          const t = parseNum(text(r, 'total'));
          if (Number.isFinite(t)) cost = t / qty;
        }
        cost = Number.isFinite(cost) && cost > 0 ? Number(cost.toFixed(4)) : 0;
        const barcode = text(r, 'codigo_barras');
        const unitText = text(r, 'unidad');
        // Marca: la del archivo; si no viene, una marca registrada que aparezca en el nombre del producto
        const brandText = text(r, 'marca') || detectBrandInText(description || code, catalog.brands)?.name || '';
        const salePrice = mapping.precio_venta ? parseNum(text(r, 'precio_venta')) : NaN;
        const categoryText = text(r, 'categoria');

        const row: ImportRow = {
          rowNo: i + 2,
          code,
          description: description || code,
          barcode,
          unitText,
          quantity: round3(qty),
          unitCost: cost,
          status: 'new',
          source: 'nuevo',
          productId: '',
          unitName: '',
          factor: 1,
          remember: Boolean(supplierId),
          newName: description || code,
          newCategoryId:
            (categoryText && catalog.categories.find((c) => normalizeSupplierText(c.name) === normalizeSupplierText(categoryText))?.id) || '',
          brandText,
          categoryText,
          newUnitId: catalog.units.find((u) => normalizeSupplierText(u.name) === normalizeSupplierText(unitText) || normalizeSupplierText(u.abbreviation) === normalizeSupplierText(unitText))?.id ?? defaultUnitId,
          newPrice: Number.isFinite(salePrice) && salePrice > 0 ? round2(salePrice) : 0,
        };

        const link = (p: ProductRow, source: MatchSource, status: RowStatus, unit?: { unitName: string; factor: number }) => {
          const u = unit ?? unitFromText(p, unitText);
          row.productId = p.id;
          row.status = status;
          row.source = source;
          row.unitName = u.unitName;
          row.factor = u.factor;
        };

        // 1) Equivalencia guardada para este proveedor (por código y luego por descripción)
        const eq =
          (code && codeMap.get(supplierMatchKey(code, null))) || (description && codeMap.get(supplierMatchKey(null, description)));
        const eqProduct = eq ? catalog.products.find((p) => p.id === eq.product_id && p.active) : undefined;
        if (eq && eqProduct) {
          link(eqProduct, 'equivalencia', 'linked', { unitName: eq.unit_name || baseUnitName(eqProduct), factor: eq.factor || 1 });
          row.remember = true;
        } else {
          // 2) Código de barras (o el código del proveedor si es un código de barras)
          const bc = (barcode && searchIndex.findByBarcode(barcode)) || (code && searchIndex.findByBarcode(code)) || null;
          const sku = code ? bySku.get(code.toLowerCase()) : undefined;
          const exact = byName.get(normalizeSearch(description));
          if (bc && !bc.item.product.is_kit) {
            link(
              bc.item.product,
              'código de barras',
              'linked',
              bc.presentation ? { unitName: bc.presentation.name, factor: bc.presentation.factor } : undefined,
            );
          } else if (sku) {
            link(sku, 'SKU', 'linked');
          } else if (exact) {
            link(exact, 'nombre', 'linked');
          } else if (description) {
            // 3) Sugerencia por parecido: requiere confirmación
            const hit = searchIndex.search(description, 3).results.find((it) => !it.product.is_kit);
            if (hit) link(hit.product, 'sugerencia', 'suggested');
          }
        }
        built.push(row);
      });

      if (built.length === 0) throw new Error('No se encontraron líneas válidas (con descripción y cantidad mayor a cero).');
      setRows(built);
      setStep('review');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- Paso 3: revisar ---------------- */
  const patch = (rowNo: number, changes: Partial<ImportRow>) =>
    setRows((prev) => prev.map((r) => (r.rowNo === rowNo ? { ...r, ...changes } : r)));

  const linkTo = (row: ImportRow, productId: string) => {
    const p = catalog.products.find((x) => x.id === productId);
    if (!p) return;
    const u = unitFromText(p, row.unitText);
    patch(row.rowNo, {
      productId: p.id,
      status: 'linked',
      source: 'manual',
      unitName: u.unitName,
      factor: u.factor,
      remember: Boolean(supplierId),
    });
  };

  /** Conflicto del código de barras de una fila nueva: catálogo o otra fila nueva de esta factura. */
  const localBarcodeConflict = (rowNo: number, code: string, list: ImportRow[] = rows): BarcodeOwner | null => {
    const c = code.trim();
    if (!c) return null;
    const owner = findBarcodeOwner(catalog, c);
    if (owner) return owner;
    const other = list.find(
      (x) => x.rowNo !== rowNo && x.status === 'new' && x.barcode.trim().toLowerCase() === c.toLowerCase(),
    );
    if (other) {
      return { code: c, productId: null, productName: other.newName, sku: null, localLabel: `la fila ${other.rowNo} de esta factura (${other.newName || 'producto nuevo'})` };
    }
    return null;
  };

  /** Valida al perder foco o con el Enter del escáner; confirma en el servidor si hay conexión. */
  const validateRowBarcode = async (rowNo: number, code: string) => {
    const c = code.trim();
    if (!c) return;
    const local = localBarcodeConflict(rowNo, c);
    if (local) {
      setBarcodeConflict({ rowNo, owner: local });
      return;
    }
    const remote = await findBarcodeOwnerRemote(ctx.branch.id, c);
    if (remote) setBarcodeConflict({ rowNo, owner: remote });
  };

  const changeConflictCode = () => {
    if (!barcodeConflict) return;
    const { rowNo } = barcodeConflict;
    patch(rowNo, { barcode: '' });
    setBarcodeConflict(null);
    setTimeout(() => document.getElementById(`import-barcode-${rowNo}`)?.focus(), 30);
  };

  const linkConflictRow = () => {
    if (!barcodeConflict?.owner.productId) return;
    const row = rows.find((x) => x.rowNo === barcodeConflict.rowNo);
    if (row) linkTo({ ...row, barcode: '' }, barcodeConflict.owner.productId);
    setBarcodeConflict(null);
  };

  const confirmAllSuggestions = () =>
    setRows((prev) => prev.map((r) => (r.status === 'suggested' ? { ...r, status: 'linked', source: 'manual' } : r)));

  const finish = async (acceptSuggestions = false) => {
    if (counts.suggested > 0 && !acceptSuggestions) {
      setSuggestWarnOpen(true);
      return;
    }
    setSuggestWarnOpen(false);
    const working = acceptSuggestions
      ? rows.map((r) => (r.status === 'suggested' ? { ...r, status: 'linked' as const, source: 'manual' as const } : r))
      : rows;
    if (acceptSuggestions) setRows(working);
    const active = working.filter((r) => r.status !== 'skip');
    if (active.length === 0) {
      setError('No hay líneas para cargar.');
      return;
    }
    const badNew = active.find((r) => r.status === 'new' && (!r.newName.trim() || !r.newUnitId));
    if (badNew) {
      setError(`La fila ${badNew.rowNo} necesita nombre y unidad para crear el producto.`);
      return;
    }
    // No crear productos con un código de barras que ya está registrado o repetido en la factura
    for (const r of active) {
      if (r.status !== 'new' || !r.barcode.trim()) continue;
      const owner = localBarcodeConflict(r.rowNo, r.barcode, active);
      if (owner) {
        setError(`Fila ${r.rowNo}: ${barcodeOwnerMessage(owner)}`);
        setBarcodeConflict({ rowNo: r.rowNo, owner });
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      // Los productos nuevos NO se crean aquí: se crean al registrar la compra (commitNew).
      const nonce = Date.now().toString(36);
      const pendingIdOf = (r: ImportRow) => `pending:${nonce}:${normalizeSearch(r.newName)}`;
      const pendingIds = new Set(active.filter((r) => r.status === 'new').map(pendingIdOf));
      const lines: ImportedPurchaseLine[] = active.map((r) => ({
        product_id: r.status === 'new' ? pendingIdOf(r) : r.productId,
        pending_name: r.status === 'new' ? r.newName.trim() : undefined,
        barcode: r.status === 'new' ? r.barcode : undefined,
        unit_name: r.status === 'new' ? catalog.units.find((u) => u.id === r.newUnitId)?.name ?? 'Unidad' : r.unitName,
        quantity: r.quantity,
        factor: r.status === 'new' ? 1 : r.factor,
        unit_cost: r.unitCost,
      }));

      // Se conserva entre intentos: si el registro falla y se reintenta, no se duplican productos
      const idMap = new Map<string, string>();
      const commitNew = async (barcodes: Map<string, string>): Promise<Map<string, string>> => {
      // 1) Crear productos nuevos (una sola vez por nombre)
      const createdByName = new Map<string, string>();
      const usedSkus = new Set(catalog.products.map((p) => (p.sku ?? '').toUpperCase()));
      const nextSku = (categoryName: string | undefined) => {
        const prefix = skuPrefixFrom(categoryName);
        let n = catalog.products.filter((p) => (p.sku ?? '').toUpperCase().startsWith(`${prefix}-`)).length + 1;
        let candidate = `${prefix}-${String(n).padStart(4, '0')}`;
        while (usedSkus.has(candidate)) {
          n += 1;
          candidate = `${prefix}-${String(n).padStart(4, '0')}`;
        }
        usedSkus.add(candidate);
        return candidate;
      };
      // Marca y Categoría del archivo: se usan las existentes o se crean una sola vez
      const brandIds = new Map(catalog.brands.map((b) => [normalizeSupplierText(b.name), b.id]));
      const categoryIds = new Map(catalog.categories.map((c) => [normalizeSupplierText(c.name), c.id]));
      const resolveTaxon = async (kind: 'brand' | 'category', name: string): Promise<string | null> => {
        const clean = name.trim();
        if (!clean) return null;
        const map = kind === 'brand' ? brandIds : categoryIds;
        const key = normalizeSupplierText(clean);
        const found = map.get(key);
        if (found) return found;
        const createdTaxon = await createQuickTaxon(kind, { name: clean });
        map.set(key, createdTaxon.id);
        return createdTaxon.id;
      };
      const resolved = new Map<number, string>();
      let created = 0;
      for (const r of active) {
        if (r.status !== 'new') {
          resolved.set(r.rowNo, r.productId);
          continue;
        }
        // Filas quitadas en Nueva Compra antes de registrar: no se crea el producto
        if (!barcodes.has(pendingIdOf(r))) continue;
        const key = normalizeSearch(r.newName);
        const existingId = createdByName.get(key) ?? idMap.get(pendingIdOf(r));
        if (existingId) {
          resolved.set(r.rowNo, existingId);
          continue;
        }
        const unit = catalog.units.find((u) => u.id === r.newUnitId);
        const brandId = await resolveTaxon('brand', r.brandText);
        const categoryId = r.newCategoryId || (await resolveTaxon('category', r.categoryText));
        const saved = await saveProductComplete({
          branch_id: ctx.branch.id,
          sku: nextSku(r.categoryText || catalog.categories.find((c) => c.id === categoryId)?.name),
          barcode: (barcodes.get(pendingIdOf(r)) ?? r.barcode).trim() || null,
          name: r.newName.trim(),
          specs: null,
          description: null,
          brand_id: brandId,
          category_id: categoryId,
          subcategory_id: null,
          base_unit_id: r.newUnitId,
          cost: r.unitCost,
          price: r.newPrice > 0 ? round2(r.newPrice) : 0,
          is_taxable: true,
          tax_rate: ctx.branch.default_tax_rate,
          min_margin_pct: 20,
          initial_stock: 0,
          min_stock: 0,
          reorder_qty: 0,
          allow_fraction: Boolean(unit?.allows_decimal),
          price_locked: true,
          is_kit: false,
          aisle: null,
          shelf: null,
          bin: null,
          preferred_supplier_id: supplierId || null,
          active: true,
          presentations: [],
          aliases: [],
          kitComponents: [],
          relations: [],
        });
        createdByName.set(key, saved.id);
        resolved.set(r.rowNo, saved.id);
        idMap.set(pendingIdOf(r), saved.id);
        created += 1;
      }

      // 2) Guardar equivalencias del proveedor
      if (supplierId) {
        const entries = active
          .filter((r) => r.remember && resolved.get(r.rowNo))
          .map((r) => ({
            supplier_id: supplierId,
            product_id: resolved.get(r.rowNo) as string,
            supplier_code: r.code || null,
            supplier_description: r.description || null,
            unit_name: r.status === 'new' ? catalog.units.find((u) => u.id === r.newUnitId)?.name ?? null : r.unitName,
            factor: r.status === 'new' ? 1 : r.factor,
            last_cost: r.unitCost,
          }));
        try {
          await saveSupplierProductCodes(entries);
        } catch (err) {
          notify(
            `La compra se registró, pero no se guardaron las equivalencias del proveedor: ${err instanceof Error ? err.message : String(err)}`,
            'warn',
          );
        }
      }

      void created;
      return idMap;
      };

      onImported({ supplierId, invoiceNumber, invoiceDate, lines, newProducts: pendingIds.size, commitNew });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- Render ---------------- */
  const statusBadge = (r: ImportRow) => {
    const tone =
      r.status === 'linked'
        ? { bg: 'var(--ok-bg)', bd: 'var(--ok-border)', ink: 'var(--ok-ink)', label: 'Vinculado' }
        : r.status === 'suggested'
          ? { bg: 'var(--warn-bg)', bd: 'var(--warn-border)', ink: 'var(--warn-ink)', label: 'Sugerencia' }
          : r.status === 'new'
            ? { bg: 'var(--info-bg, var(--surface-muted))', bd: 'var(--border-strong)', ink: 'var(--ink)', label: 'Nuevo' }
            : { bg: 'var(--surface-muted)', bd: 'var(--border)', ink: 'var(--ink-muted)', label: 'Omitido' };
    return (
      <span
        className="inline-flex whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-bold"
        style={{ backgroundColor: tone.bg, borderColor: tone.bd, color: tone.ink }}
      >
        {tone.label}
      </span>
    );
  };

  const visibleRows = statusFilter === 'all' ? rows : rows.filter((r) => r.status === statusFilter);

  const footer =
    step === 'file' ? (
      <>
        <button type="button" className="btn" onClick={onClose} disabled={busy}>
          Cancelar
        </button>
        <button type="button" className="btn btn-primary" onClick={() => void readFile()} disabled={!file || busy}>
          <Upload size={16} /> {busy ? 'Leyendo...' : 'Leer archivo'}
        </button>
      </>
    ) : step === 'map' ? (
      <>
        <button type="button" className="btn" onClick={() => setStep('file')} disabled={busy}>
          Atrás
        </button>
        <button type="button" className="btn btn-primary" onClick={() => void buildRows()} disabled={busy}>
          <Sparkles size={16} /> {busy ? 'Emparejando...' : 'Emparejar productos'}
        </button>
      </>
    ) : (
      <>
        <div className="mr-auto text-sm font-bold tabular-nums">
          {rows.length - counts.skip} línea(s) · Subtotal {formatMoney(subtotal)} · IVA {purchaseTaxRate}% {formatMoney(taxAmount)} ·{' '}
          <span className="text-base">Total {formatMoney(round2(subtotal + taxAmount))}</span>
        </div>
        <label className="flex items-center gap-1.5 text-xs font-bold">
          N.º factura
          <input
            className="field-input w-28 py-1 text-sm"
            value={invoiceNumber}
            onChange={(e) => setInvoiceNumber(e.target.value)}
            placeholder="Opcional"
          />
        </label>
        <label className="flex items-center gap-1.5 text-xs font-bold">
          Fecha
          <input
            type="date"
            className="field-input w-36 py-1 text-sm"
            value={invoiceDate}
            onChange={(e) => setInvoiceDate(e.target.value)}
          />
        </label>
        <button type="button" className="btn" onClick={() => setStep('map')} disabled={busy}>
          Atrás
        </button>
        <button
          type="button"
          className="btn btn-charge"
          onClick={() => void finish()}
          disabled={busy}
          title="Crea los productos nuevos, registra la compra y suma el stock"
        >
          <CheckCircle2 size={16} /> {busy ? 'Guardando...' : 'Guardar compra'}
        </button>
      </>
    );

  return (
    <LargeModal
      open={open}
      title={
        <span className="inline-flex items-center gap-2">
          <FileSpreadsheet size={22} /> Importar factura de compra
        </span>
      }
      subtitle={
        step === 'file'
          ? 'Paso 1 de 3 · Elija el proveedor y el archivo CSV o Excel de la factura'
          : step === 'map'
            ? 'Paso 2 de 3 · Confirme qué columna del archivo corresponde a cada dato'
            : `Paso 3 de 3 · Revise el emparejamiento${supplierName ? ` con ${supplierName}` : ''}`
      }
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={footer}
      maxWidth="max-w-7xl"
    >
      {error && (
        <div
          className="flex items-start gap-2 rounded-xl border px-3 py-2 text-sm font-semibold"
          style={{ backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}
        >
          <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {error}
        </div>
      )}

      {step === 'file' && (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-sm font-bold">Proveedor</label>
              <SearchableSelect className="field-input text-sm" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                <option value="">Sin proveedor (no se guardan equivalencias)</option>
                {catalog.suppliers
                  .filter((s) => s.active || s.id === supplierId)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </SearchableSelect>
              <p className="mt-1 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                Con proveedor, el sistema recuerda cómo nombra cada producto y lo vincula solo en las próximas facturas.
              </p>
            </div>
            <div>
              <label className="mb-1 block text-sm font-bold">Archivo de la factura</label>
              <input
                type="file"
                accept=".csv,.xlsx,.xls"
                className="field-input text-sm"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </div>
            <p className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
              Los costos del archivo se toman <b>sin IVA</b>. El IVA ({purchaseTaxRate}%) se calcula siempre y se suma al total de la
              compra.
            </p>
          </div>
          <div className="space-y-2 rounded-xl border p-4 text-sm" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}>
            <div className="font-bold">¿Qué columnas necesita el archivo?</div>
            <ul className="list-disc space-y-1 pl-5 font-medium">
              <li>
                <b>Descripción</b> y <b>Cantidad</b> (obligatorias).
              </li>
              <li>
                <b>Costo unitario</b> o el <b>Importe total</b> de la línea.
              </li>
              <li>
                Opcionales: <b>Código del proveedor</b>, <b>Código de barras</b>, <b>Marca</b>, <b>Categoría</b>, <b>Unidad</b> (und, caja,
                docena…) y <b>Precio de venta</b>.
              </li>
              <li>
                Para productos nuevos se guarda todo: si la marca o la categoría no existen se crean automáticamente; si no viene
                la marca pero el nombre trae una ya registrada (ej. «… SURTEK»), se asigna sola.
              </li>
            </ul>
            <p className="font-medium" style={{ color: 'var(--ink-muted)' }}>
              Los nombres de las columnas no tienen que ser exactos: en el siguiente paso puede indicar cuál es cuál.
            </p>
            <button type="button" className="btn min-h-0 px-3 py-1.5 text-xs" onClick={downloadTemplate}>
              <Download size={14} /> Descargar plantilla CSV
            </button>
          </div>
        </div>
      )}

      {step === 'map' && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {FIELDS.map((f) => (
              <div key={f.key}>
                <label className="mb-1 block text-sm font-bold">
                  {f.label}
                  {f.required && <span style={{ color: 'var(--danger-ink)' }}> *</span>}
                </label>
                <select
                  className="field-input text-sm"
                  value={mapping[f.key] ?? ''}
                  onChange={(e) => setMapping((m) => ({ ...m, [f.key]: e.target.value }))}
                >
                  <option value="">— No viene en el archivo —</option>
                  {headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
          <div>
            <div className="mb-1 text-sm font-bold">Vista previa ({rawRows.length} filas en el archivo)</div>
            <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
              <table className="data-table">
                <thead>
                  <tr className="text-left">
                    {headers.map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rawRows.slice(0, 4).map((r, i) => (
                    <tr key={i}>
                      {headers.map((h) => (
                        <td key={h}>{String(r[h] ?? '')}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {step === 'review' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ['all', `Todas (${rows.length})`],
                ['linked', `Vinculadas (${counts.linked})`],
                ['suggested', `Sugerencias (${counts.suggested})`],
                ['new', `Nuevas (${counts.new})`],
                ['skip', `Omitidas (${counts.skip})`],
              ] as Array<['all' | RowStatus, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`btn min-h-0 px-3 py-1.5 text-xs ${statusFilter === key ? 'btn-primary' : ''}`}
                onClick={() => setStatusFilter(key)}
              >
                {label}
              </button>
            ))}
            {counts.suggested > 0 && (
              <button type="button" className="btn min-h-0 ml-auto px-3 py-1.5 text-xs" onClick={confirmAllSuggestions}>
                <CheckCircle2 size={14} /> Confirmar todas las sugerencias
              </button>
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
            <table className="data-table">
              <thead>
                <tr className="text-left">
                  <th>Fila</th>
                  <th>En la factura del proveedor</th>
                  <th className="text-right">Cantidad</th>
                  <th className="text-right">Costo (sin IVA)</th>
                  <th className="text-right">Costo con IVA</th>
                  <th>Estado</th>
                  <th style={{ minWidth: 340 }}>Producto en el sistema</th>
                  <th>Unidad de compra</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((r) => {
                  const prod = r.productId ? catalog.products.find((p) => p.id === r.productId) : undefined;
                  return (
                    <tr key={r.rowNo} style={{ opacity: r.status === 'skip' ? 0.55 : 1 }}>
                      <td className="tabular-nums">{r.rowNo}</td>
                      <td>
                        <div className="font-semibold">{r.description}</div>
                        <div className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                          {[
                            r.code && `Cód. ${r.code}`,
                            r.barcode && `Barras ${r.barcode}`,
                            r.brandText && `Marca ${r.brandText}`,
                            r.categoryText && `Categoría ${r.categoryText}`,
                            r.unitText && `Unidad ${r.unitText}`,
                          ]
                            .filter(Boolean)
                            .join(' · ') || '—'}
                        </div>
                      </td>
                      <td className="text-right">
                        <input
                          type="number"
                          min={0}
                          step="any"
                          className="field-input w-24 py-1 text-right text-sm tabular-nums"
                          value={r.quantity}
                          onChange={(e) => patch(r.rowNo, { quantity: round3(Number(e.target.value) || 0) })}
                        />
                      </td>
                      <td className="text-right">
                        <input
                          type="number"
                          min={0}
                          step="any"
                          className="field-input w-28 py-1 text-right text-sm tabular-nums"
                          value={r.unitCost}
                          onChange={(e) => patch(r.rowNo, { unitCost: Number(e.target.value) || 0 })}
                        />
                      </td>
                      <td className="text-right font-semibold tabular-nums">{formatMoney(withTax(r.unitCost))}</td>
                      <td>
                        {statusBadge(r)}
                        {r.source && r.status !== 'skip' && (
                          <div className="mt-1 text-[11px] font-semibold" style={{ color: 'var(--ink-muted)' }}>
                            {SOURCE_LABEL[r.source]}
                          </div>
                        )}
                      </td>
                      <td>
                        {r.status === 'skip' ? (
                          <span className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                            No se cargará esta línea
                          </span>
                        ) : r.status === 'new' ? (
                          <div className="space-y-1.5">
                            <div className="font-semibold">{r.newName}</div>
                            <div className="flex flex-wrap gap-2">
                              <label className="flex flex-wrap items-center gap-2 text-xs font-bold">
                                Marca
                                <input
                                  className="field-input w-36 py-1 text-sm"
                                  list="import-brand-options"
                                  placeholder="Sin marca"
                                  value={r.brandText}
                                  onChange={(e) => patch(r.rowNo, { brandText: e.target.value })}
                                />
                                {r.brandText.trim() && !taxonExists(r.brandText, catalog.brands) && (
                                  <span className="status-pill">Marca nueva</span>
                                )}
                              </label>
                              <label className="flex flex-wrap items-center gap-2 text-xs font-bold">
                                Categoría
                                <input
                                  className="field-input w-36 py-1 text-sm"
                                  list="import-category-options"
                                  placeholder="Sin categoría"
                                  value={r.categoryText}
                                  onChange={(e) => patch(r.rowNo, { categoryText: e.target.value, newCategoryId: '' })}
                                />
                                {r.categoryText.trim() && !taxonExists(r.categoryText, catalog.categories) && (
                                  <span className="status-pill">Categoría nueva</span>
                                )}
                              </label>
                            </div>
                            <label className="flex flex-wrap items-center gap-2 text-xs font-bold">
                              Código de barras
                              <input
                                className="field-input w-48 py-1 text-sm tabular-nums"
                                placeholder="Escanee o escriba"
                                autoComplete="off"
                                // Lectura aislada: el código del escáner queda solo en este campo y no abre
                                // el modal global de código de barras (exista o no el producto).
                                data-barcode-passthrough="true"
                                data-scan-isolated="true"
                                id={`import-barcode-${r.rowNo}`}
                                value={r.barcode}
                                onChange={(e) => patch(r.rowNo, { barcode: e.target.value.trim() })}
                                onBlur={(e) => void validateRowBarcode(r.rowNo, e.target.value)}
                                onKeyDown={(e) => {
                                  // El Enter automático del escáner no avanza ni envía el formulario;
                                  // se valida si el código ya está registrado.
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    void validateRowBarcode(r.rowNo, e.currentTarget.value);
                                  }
                                }}
                              />
                            </label>
                            <label className="flex flex-wrap items-center gap-2 text-xs font-bold">
                              Precio de venta
                              <input
                                type="number"
                                min={0}
                                step="any"
                                className="field-input w-28 py-1 text-right text-sm tabular-nums"
                                placeholder="Opcional"
                                value={r.newPrice || ''}
                                onChange={(e) => patch(r.rowNo, { newPrice: Number(e.target.value) || 0 })}
                              />
                              {r.newPrice > 0 && r.unitCost > 0 ? (
                                <span
                                  className="tabular-nums"
                                  style={{ color: r.newPrice > withTax(r.unitCost) ? 'var(--ok-ink)' : 'var(--danger-ink)' }}
                                >
                                  Margen {round2(((r.newPrice - withTax(r.unitCost)) / r.newPrice) * 100)}%
                                </span>
                              ) : (
                                <span style={{ color: 'var(--warn-ink)' }}>Quedará sin precio de venta</span>
                              )}
                            </label>
                          </div>
                        ) : prod ? (
                          <div>
                            <div className="font-semibold">{prod.name}</div>
                            <div className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                              {prod.sku ?? 'Sin SKU'} · Cód. barras {prod.barcode || '—'} · Stock {formatQty(prod.stock)} · Costo actual{' '}
                              {formatMoney(prod.cost)}
                            </div>
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        {r.status === 'linked' || r.status === 'suggested' ? (
                          <span className="text-sm font-semibold">
                            {r.factor === 1 ? r.unitName : `${r.unitName} (x${formatQty(r.factor)})`}
                          </span>
                        ) : (
                          <span className="text-sm" style={{ color: 'var(--ink-muted)' }}>
                            —
                          </span>
                        )}
                        {supplierId && r.status !== 'skip' && (
                          <label className="mt-1 flex items-center gap-1.5 text-[11px] font-semibold" title="Vincular automáticamente en próximas facturas de este proveedor">
                            <input
                              type="checkbox"
                              checked={r.remember}
                              onChange={(e) => patch(r.rowNo, { remember: e.target.checked })}
                            />
                            Recordar para este proveedor
                          </label>
                        )}
                      </td>
                      <td>
                        <div className="flex flex-col gap-1">
                          {r.status === 'suggested' && (
                            <button
                              type="button"
                              className="btn btn-primary min-h-0 px-2 py-1 text-xs"
                              onClick={() => patch(r.rowNo, { status: 'linked', source: 'manual' })}
                            >
                              <CheckCircle2 size={13} /> Confirmar
                            </button>
                          )}
                          {r.status !== 'skip' && (
                            <button
                              type="button"
                              className="btn min-h-0 px-2 py-1 text-xs"
                              onClick={() => setPickerRow(r.rowNo)}
                            >
                              <Link2 size={13} /> {r.status === 'new' ? 'Vincular a existente' : 'Cambiar'}
                            </button>
                          )}
                          {(r.status === 'linked' || r.status === 'suggested') && (
                            <button
                              type="button"
                              className="btn min-h-0 px-2 py-1 text-xs"
                              onClick={() => patch(r.rowNo, { status: 'new', source: 'nuevo', productId: '' })}
                            >
                              <PackagePlus size={13} /> Es nuevo
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn min-h-0 px-2 py-1 text-xs"
                            onClick={() =>
                              patch(
                                r.rowNo,
                                r.status === 'skip'
                                  ? { status: r.productId ? 'linked' : 'new', source: r.productId ? 'manual' : 'nuevo' }
                                  : { status: 'skip' },
                              )
                            }
                          >
                            {r.status === 'skip' ? 'Incluir' : 'Omitir'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <datalist id="import-brand-options">{catalog.brands.map((b) => <option key={b.id} value={b.name} />)}</datalist>
            <datalist id="import-category-options">{catalog.categories.map((c) => <option key={c.id} value={c.name} />)}</datalist>
          </div>
          {counts.new > 0 && (
            <p className="text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
              Los productos nuevos se crean con el costo de la factura y stock 0; la compra les suma la existencia. Los que queden sin
              precio de venta no se podrán vender en el POS hasta asignarlo en Productos.
            </p>
          )}
        </div>
      )}

      {suggestWarnOpen &&
        createPortal(
        <div
          className="modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-3"
          role="alertdialog"
          aria-modal="true"
          aria-label="Sugerencias sin confirmar"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSuggestWarnOpen(false);
          }}
        >
          <div className="modal-panel w-full max-w-md p-5">
            <div className="flex items-start gap-3">
              <span
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border"
                style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-ink)' }}
              >
                <AlertTriangle size={20} />
              </span>
              <div>
                <h3 className="text-lg font-bold">Hay {counts.suggested} sugerencia(s) sin confirmar</h3>
                <p className="mt-1 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                  El sistema encontró productos parecidos, pero no está seguro de que sean los mismos. Puede revisarlas una por una o
                  aceptarlas todas y cargar la compra.
                </p>
              </div>
            </div>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSuggestWarnOpen(false);
                  setStatusFilter('suggested');
                }}
              >
                Ver sugerencias
              </button>
              <button type="button" className="btn btn-charge" onClick={() => void finish(true)} disabled={busy}>
                <CheckCircle2 size={16} /> Aceptar todas y cargar
              </button>
            </div>
          </div>
        </div>,
          document.body,
        )}

      <BarcodeInUseDialog
        owner={barcodeConflict?.owner ?? null}
        onChangeCode={changeConflictCode}
        onLink={linkConflictRow}
        onClose={() => setBarcodeConflict(null)}
      />

      <ProductPickerModal
        open={pickerRow !== null}
        initialQuery={rows.find((x) => x.rowNo === pickerRow)?.description ?? ''}
        reference={(() => {
          const pr = rows.find((x) => x.rowNo === pickerRow);
          return pr ? [pr.code && `Cód. ${pr.code}`, pr.description].filter(Boolean).join(' · ') : undefined;
        })()}
        purchaseTaxRate={purchaseTaxRate}
        onClose={() => setPickerRow(null)}
        onPick={(productId) => {
          const pr = rows.find((x) => x.rowNo === pickerRow);
          if (pr) linkTo(pr, productId);
          setPickerRow(null);
        }}
      />
    </LargeModal>
  );
}
