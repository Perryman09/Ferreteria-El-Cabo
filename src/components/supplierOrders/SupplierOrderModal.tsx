import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Eraser, FileSpreadsheet, ListPlus, MessageCircle, PackagePlus, Plus, Save, Trash2, X } from 'lucide-react';
import { AutocompleteSearch, type AutocompleteSuggestion } from '@/components/ui/AutocompleteSearch';
import { LargeModal } from '@/components/ui/LargeModal';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { useApp } from '@/context/AppContext';
import { formatQty } from '@/lib/money';
import { equivalenceLabel } from '@/lib/presentationUnit';
import {
  exportSupplierOrderPdf,
  exportSupplierOrderXlsx,
  shareSupplierOrderWhatsApp,
  type SupplierOrderLine,
} from '@/lib/supplierOrderExport';
import { createSupplierOrder, updateSupplierOrder, type SupplierOrderItemInput } from '@/services/posBackend';
import type { ProductPresentationRow, ProductRow } from '@/types/database';

/** Datos para precargar el formulario (p. ej. al duplicar un pedido del historial). */
export interface SupplierOrderDraft {
  supplierId: string | null;
  notes: string;
  quantities: Record<string, number>;
  /** Unidad elegida por producto del catálogo (nombre de la unidad o presentación). */
  units?: Record<string, string>;
  /** Productos nuevos (que no están en el catálogo), solo con descripción, cantidad y unidad. */
  newItems?: { description: string; quantity: number | null; unit?: string | null }[];
  /** Si viene, la ventana edita ese pedido en lugar de crear uno nuevo. */
  editing?: { id: string; folio: number | null; orderDate: string };
}

interface SupplierOrderModalProps {
  open: boolean;
  initial?: SupplierOrderDraft | null;
  onClose: () => void;
  onSaved: () => void;
}

type SaveAction = 'save' | 'pdf' | 'xlsx' | 'whatsapp';

/** Línea del pedido: producto del catálogo (productId) o producto nuevo escrito a mano (productId null). */
interface DraftLine {
  key: string;
  productId: string | null;
  description: string;
  qty: string;
  /** Unidad a pedir (texto que va al PDF/Excel), p. ej. «pza», «Caja x12». */
  unit: string;
}

const NEW_PRODUCT_KEY = '__nuevo__';
const MAX_SUGGESTIONS = 60;

/** Lista de productos para agregar desde la tabla: ninguna, agotados, stock bajo (en el mínimo) o ambos. */
type StockListMode = '' | 'out' | 'low' | 'both' | 'range';
const STOCK_LIST_TITLE: Record<Exclude<StockListMode, ''>, string> = {
  out: 'Productos agotados',
  low: 'Productos con stock bajo (en el mínimo o menos)',
  both: 'Productos agotados o con stock bajo',
  range: 'Productos en el rango de stock',
};

/** Borrador guardado en el navegador para no perder lo agregado si se cierra la ventana sin guardar. */
interface StoredDraft {
  supplierId: string;
  orderDate: string;
  notes: string;
  lines: Omit<DraftLine, 'key'>[];
}
const draftStorageKey = (branchId: string, editingId?: string | null) =>
  `pos:pedido-proveedor-borrador:${branchId}:${editingId ?? 'nuevo'}`;

function readStoredDraft(key: string): StoredDraft | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const d = JSON.parse(raw) as StoredDraft;
    return Array.isArray(d?.lines) ? d : null;
  } catch {
    return null;
  }
}

/** Cantidad sugerida al agregar desde la lista: la cantidad de reorden, o lo que falta para llegar al mínimo. */
function suggestedQty(p: ProductRow): string {
  if (p.reorder_qty > 0) return String(p.reorder_qty);
  if (p.min_stock > 0) return String(Math.max(1, Math.ceil(p.min_stock - Math.max(0, p.stock))));
  return '1';
}

const isLowStock = (p: ProductRow) => p.stock > 0 && p.min_stock > 0 && p.stock <= p.min_stock;

function parseQty(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number.parseFloat(raw.replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) / 1000 : 0;
}

let lineSeq = 0;
const nextKey = () => `l${(lineSeq += 1)}`;

export function SupplierOrderModal({ open, initial, onClose, onSaved }: SupplierOrderModalProps) {
  const { ctx, catalog, searchIndex, notify } = useApp();

  const [lines, setLines] = useState<DraftLine[]>([]);
  const [addQuery, setAddQuery] = useState('');
  // Tabla de productos agotados / con stock bajo con botón «Agregar» en cada fila
  const [stockList, setStockList] = useState<StockListMode>('');
  // Rango de stock (desde / hasta, inclusive) para la opción «Rango de stock»; vacío = sin límite
  const [rangeFrom, setRangeFrom] = useState('');
  const [rangeTo, setRangeTo] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [brandId, setBrandId] = useState('');
  const [orderSupplierId, setOrderSupplierId] = useState('');
  const [orderDate, setOrderDate] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  // true cuando ya se cargó el formulario de esta apertura (evita guardar el borrador con datos viejos)
  const [hydrated, setHydrated] = useState(false);
  const [restoredDraft, setRestoredDraft] = useState(false);

  const editingId = initial?.editing?.id ?? null;
  const storageKey = ctx ? draftStorageKey(ctx.branch.id, editingId) : null;

  const productById = useMemo(() => new Map(catalog.products.map((p) => [p.id, p])), [catalog.products]);
  const unitLabelById = useMemo(
    () => new Map(catalog.units.map((u) => [u.id, u.abbreviation || u.name])),
    [catalog.units],
  );
  const allUnitLabels = useMemo(
    () => [...new Set(catalog.units.map((u) => u.abbreviation || u.name))].sort((a, b) => a.localeCompare(b, 'es')),
    [catalog.units],
  );
  const presentationsByProduct = useMemo(() => {
    const map = new Map<string, ProductPresentationRow[]>();
    for (const pr of catalog.presentations) {
      if (!pr.active) continue;
      const list = map.get(pr.product_id) ?? [];
      list.push(pr);
      map.set(pr.product_id, list);
    }
    for (const list of map.values()) list.sort((a, b) => a.sort - b.sort || a.factor - b.factor);
    return map;
  }, [catalog.presentations]);

  const baseUnitOf = (p: ProductRow) => (p.base_unit_id ? unitLabelById.get(p.base_unit_id) ?? '' : '');
  /** Stock con su unidad base, ej. «12 m» o «3 und». */
  const stockLabel = (p: ProductRow) => `${formatQty(p.stock)} ${baseUnitOf(p) || 'und'}`;

  /** Opciones de unidad del producto: base, presentaciones (con su equivalencia, ej. «Metro · 1 m (0.1667 und)») y sus unidades. */
  const unitOptionsOf = (p: ProductRow): UnitOption[] => {
    const base = baseUnitOf(p);
    const opts: UnitOption[] = base ? [{ value: base, label: `${base} (base)` }] : [];
    for (const pr of presentationsByProduct.get(p.id) ?? []) {
      opts.push({ value: pr.name, label: `${pr.name} · ${equivalenceLabel(pr, catalog.units, p.base_unit_id)}` });
      const unitAbbr = pr.unit_id ? unitLabelById.get(pr.unit_id) : undefined;
      if (unitAbbr) opts.push({ value: unitAbbr, label: unitAbbr });
    }
    const seen = new Set<string>();
    return opts.filter((o) => (seen.has(o.value) ? false : (seen.add(o.value), true)));
  };

  /** Equivalencia en unidad base de la cantidad pedida cuando la unidad es una presentación (ej. 12 m = 2 und). */
  const baseEquivalence = (p: ProductRow, unit: string, qty: number): string | null => {
    const pr = (presentationsByProduct.get(p.id) ?? []).find((x) => x.name === unit);
    if (!pr || !(qty > 0) || pr.factor === 1) return null;
    return `= ${formatQty(Math.round(qty * pr.factor * 10000) / 10000)} ${baseUnitOf(p) || 'und'}`;
  };

  // Al abrir: lo del pedido duplicado/en edición, o el borrador que quedó sin guardar
  useEffect(() => {
    if (!open) {
      setHydrated(false);
      return;
    }
    setAddQuery('');
    setStockList('');
    setCategoryId('');
    setBrandId('');
    const preset: DraftLine[] = [];
    for (const [pid, n] of Object.entries(initial?.quantities ?? {})) {
      const p = productById.get(pid);
      if (p) preset.push({ key: nextKey(), productId: pid, description: p.name, qty: n > 0 ? String(n) : '', unit: initial?.units?.[pid] ?? baseUnitOf(p) });
    }
    for (const it of initial?.newItems ?? []) {
      preset.push({ key: nextKey(), productId: null, description: it.description, qty: it.quantity && it.quantity > 0 ? String(it.quantity) : '', unit: it.unit ?? '' });
    }
    const isDuplicate = !initial?.editing && preset.length > 0;
    const stored = storageKey && !isDuplicate ? readStoredDraft(storageKey) : null;
    if (stored && (stored.lines.length > 0 || stored.notes || stored.supplierId)) {
      setOrderDate(stored.orderDate || initial?.editing?.orderDate || new Date().toLocaleDateString('en-CA'));
      setOrderSupplierId(stored.supplierId);
      setNotes(stored.notes);
      setLines(stored.lines.map((l) => ({ ...l, key: nextKey() })));
      setRestoredDraft(true);
    } else {
      setOrderDate(initial?.editing?.orderDate ?? new Date().toLocaleDateString('en-CA'));
      setOrderSupplierId(initial?.supplierId ?? '');
      setNotes(initial?.notes ?? '');
      setLines(preset);
      setRestoredDraft(false);
    }
    setHydrated(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial]);

  // Guarda el borrador en cada cambio mientras la ventana está abierta (se borra al guardar o al vaciar)
  useEffect(() => {
    if (!open || !hydrated || !storageKey) return;
    try {
      if (lines.length === 0 && !notes.trim() && !orderSupplierId) {
        localStorage.removeItem(storageKey);
        return;
      }
      const draft: StoredDraft = {
        supplierId: orderSupplierId,
        orderDate,
        notes,
        lines: lines.map(({ key: _key, ...rest }) => rest),
      };
      localStorage.setItem(storageKey, JSON.stringify(draft));
    } catch {
      // Almacenamiento lleno o bloqueado: el pedido sigue funcionando sin borrador
    }
  }, [open, hydrated, storageKey, lines, notes, orderSupplierId, orderDate]);

  const clearDraft = () => {
    if (!storageKey) return;
    try {
      localStorage.removeItem(storageKey);
    } catch {
      // sin acceso al almacenamiento
    }
  };

  const brandName = useMemo(() => new Map(catalog.brands.map((b) => [b.id, b.name])), [catalog.brands]);
  const categoryName = useMemo(() => new Map(catalog.categories.map((c) => [c.id, c.name])), [catalog.categories]);
  const supplierName = useMemo(() => new Map(catalog.suppliers.map((s) => [s.id, s.name])), [catalog.suppliers]);

  const addedProductIds = useMemo(
    () => new Set(lines.map((l) => l.productId).filter((id): id is string => Boolean(id))),
    [lines],
  );

  const hasFilter = Boolean(categoryId) || Boolean(brandId);
  const query = addQuery.trim();

  // Búsqueda igual a la del Punto de Venta: sin acentos, por palabras, código, SKU, alias y presentaciones
  const searchRank = useMemo(() => {
    if (!query) return null;
    const ids = searchIndex.search(query, 100000).results.map((r) => r.product.id);
    return new Map(ids.map((id, idx) => [id, idx]));
  }, [searchIndex, query]);

  const matchesFilters = (p: ProductRow) => {
    if (categoryId && p.category_id !== categoryId) return false;
    if (brandId && p.brand_id !== brandId) return false;
    return !searchRank || searchRank.has(p.id);
  };

  // Productos agotados y/o con stock bajo que aún no están en el pedido, con los filtros de Categoría, Marca y texto
  const stockListRows = useMemo(() => {
    if (!stockList) return [];
    // Texto vacío o inválido = sin límite por ese lado
    const toNum = (raw: string, fallback: number) => {
      const n = Number.parseFloat(raw.replace(',', '.'));
      return raw.trim() === '' || !Number.isFinite(n) ? fallback : n;
    };
    const from = toNum(rangeFrom, -Infinity);
    const to = toNum(rangeTo, Infinity);
    const inRange = (p: ProductRow) => p.stock >= Math.min(from, to) && p.stock <= Math.max(from, to);
    return catalog.products
      .filter(
        (p) =>
          p.active &&
          !p.is_kit &&
          !addedProductIds.has(p.id) &&
          (stockList === 'range'
            ? inRange(p)
            : stockList === 'out'
              ? p.stock <= 0
              : stockList === 'low'
                ? isLowStock(p)
                : p.stock <= 0 || isLowStock(p)) &&
          matchesFilters(p),
      )
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stockList, rangeFrom, rangeTo, catalog.products, addedProductIds, searchRank, categoryId, brandId]);

  const stockCounts = useMemo(() => {
    let out = 0;
    let low = 0;
    for (const p of catalog.products) {
      if (!p.active || p.is_kit) continue;
      if (p.stock <= 0) out += 1;
      else if (isLowStock(p)) low += 1;
    }
    return { out, low };
  }, [catalog.products]);

  // Sugerencias del buscador: con texto o con algún filtro (Categoría, Marca)
  const suggestions = useMemo<AutocompleteSuggestion[]>(() => {
    if (!query && !hasFilter) return [];
    const base = catalog.products.filter((p) => p.active && !p.is_kit && !addedProductIds.has(p.id) && matchesFilters(p));
    if (searchRank) base.sort((a, b) => (searchRank.get(a.id) ?? 0) - (searchRank.get(b.id) ?? 0));
    else base.sort((a, b) => a.name.localeCompare(b.name, 'es'));
    const matches = base.slice(0, MAX_SUGGESTIONS).map<AutocompleteSuggestion>((p) => ({
      key: p.id,
      label: p.name,
      sublabel:
        [p.barcode || p.sku, p.brand_id ? brandName.get(p.brand_id) : null, p.category_id ? categoryName.get(p.category_id) : null]
          .filter(Boolean)
          .join(' · ') || undefined,
      meta: `Stock: ${stockLabel(p)}`,
    }));
    // Producto que no está en el catálogo: se agrega con el texto escrito
    if (query) {
      matches.push({
        key: NEW_PRODUCT_KEY,
        label: `Agregar «${query}» como producto nuevo`,
        sublabel: 'No está en Productos; se pide solo con la descripción',
        icon: <PackagePlus size={15} />,
      });
    }
    return matches;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, hasFilter, catalog.products, addedProductIds, searchRank, categoryId, brandId, brandName, categoryName]);

  const toItem = (l: DraftLine): SupplierOrderItemInput => {
    const p: ProductRow | undefined = l.productId ? productById.get(l.productId) : undefined;
    return {
      product_id: p ? p.id : null,
      sku: p ? p.sku || p.barcode || null : null,
      description: p ? p.name : l.description.trim(),
      brand_name: p?.brand_id ? brandName.get(p.brand_id) ?? null : null,
      category_name: p?.category_id ? categoryName.get(p.category_id) ?? null : null,
      unit_name: l.unit.trim() || null,
      // Cantidad vacía = se pide sin cantidad (el proveedor la confirma)
      quantity: parseQty(l.qty) || null,
    };
  };

  const orderLines = lines.map(toItem).filter((l) => l.description);

  /** Agrega un producto del catálogo; si ya está en el pedido le suma la cantidad. */
  const addProduct = (p: ProductRow, opts: { qty?: string; unit?: string } = {}) => {
    const qty = opts.qty ?? '1';
    setLines((prev) => {
      const existing = prev.find((l) => l.productId === p.id && (!opts.unit || l.unit === opts.unit));
      if (existing) {
        const sum = Math.round((parseQty(existing.qty) + parseQty(qty)) * 1000) / 1000;
        return prev.map((l) => (l.key === existing.key ? { ...l, qty: String(sum || qty) } : l));
      }
      return [...prev, { key: nextKey(), productId: p.id, description: p.name, qty, unit: opts.unit ?? baseUnitOf(p) }];
    });
  };

  /** Código de barras (escaneado o escrito + Enter): agrega el producto, con su presentación si el código es de una. */
  const addByBarcode = (code: string): boolean => {
    const hit = searchIndex.findByBarcode(code);
    if (!hit || !hit.item.product.active) return false;
    const p = hit.item.product;
    if (p.is_kit) {
      notify(`${p.name} es un kit / combo: no se pide al proveedor.`, 'warn');
      return true;
    }
    addProduct(p, { unit: hit.presentation?.name });
    notify(`Agregado al pedido: ${p.name}${hit.presentation ? ` (${hit.presentation.name})` : ''}`, 'ok');
    setAddQuery('');
    return true;
  };
  const addByBarcodeRef = useRef(addByBarcode);
  addByBarcodeRef.current = addByBarcode;

  // Lecturas del escáner mientras la ventana está abierta (las reenvía AppShell): agregar directo al pedido
  useEffect(() => {
    if (!open) return;
    const onScan = (e: Event) => {
      const code = (e as CustomEvent<string>).detail;
      if (typeof code === 'string' && addByBarcodeRef.current(code)) e.preventDefault();
    };
    window.addEventListener('supplier-order:barcode-scan', onScan);
    return () => window.removeEventListener('supplier-order:barcode-scan', onScan);
  }, [open]);

  if (!ctx) return null;

  const handleSelect = (sug: AutocompleteSuggestion) => {
    if (sug.key === NEW_PRODUCT_KEY) {
      if (!query) return;
      // Si lo escrito es un código de barras registrado, se agrega ese producto en lugar de uno nuevo
      if (!/\s/.test(query) && query.length >= 4 && addByBarcode(query)) return;
      if (/^\d{6,}$/.test(query)) {
        notify(`No hay ningún producto con el código «${query}». Escriba la descripción para pedirlo como producto nuevo.`, 'warn');
        return;
      }
      setLines((prev) => [...prev, { key: nextKey(), productId: null, description: query, qty: '1', unit: '' }]);
    } else {
      const p = productById.get(sug.key);
      if (!p) return;
      const hit = query ? searchIndex.findByBarcode(query) : null;
      addProduct(p, { unit: hit && hit.item.product.id === p.id ? hit.presentation?.name : undefined });
    }
    setAddQuery('');
  };

  /** Enter en el buscador sin sugerencias abiertas: código escrito a mano. */
  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    if (query.length < 4 || /\s/.test(query)) return;
    e.preventDefault();
    if (!addByBarcode(query)) notify(`No hay ningún producto con el código «${query}».`, 'warn');
  };

  const addAllFromList = () => {
    for (const p of stockListRows) addProduct(p, { qty: suggestedQty(p) });
    notify(`${stockListRows.length} producto(s) agregados al pedido.`, 'ok');
  };

  const clearOrder = () => {
    setLines([]);
    setNotes('');
    setOrderSupplierId(initial?.supplierId ?? '');
    setRestoredDraft(false);
    clearDraft();
  };

  const updateLine = (key: string, patch: Partial<DraftLine>) =>
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const removeLine = (key: string) => setLines((prev) => prev.filter((l) => l.key !== key));

  const handleSave = async (action: SaveAction) => {
    if (orderLines.length === 0) {
      notify('Agregue al menos un producto al pedido.', 'warn');
      return;
    }
    setBusy(true);
    try {
      const supplier = orderSupplierId ? supplierName.get(orderSupplierId) ?? null : null;
      const editing = initial?.editing;
      const { order, items } = editing
        ? await updateSupplierOrder(editing.id, {
            supplier_id: orderSupplierId || null,
            supplier_name: supplier,
            order_date: orderDate,
            notes: notes.trim(),
            items: orderLines,
          })
        : await createSupplierOrder({
            branch_id: ctx.branch.id,
            user_id: ctx.profile.id,
            supplier_id: orderSupplierId || null,
            supplier_name: supplier,
            order_date: orderDate,
            notes: notes.trim(),
            items: orderLines,
          });
      const header = {
        folio: order.folio,
        supplierName: order.supplier_name,
        orderDate: order.order_date,
        notes: order.notes,
      };
      const saved: SupplierOrderLine[] = items;
      clearDraft();
      if (action === 'pdf') exportSupplierOrderPdf(header, saved);
      if (action === 'xlsx') exportSupplierOrderXlsx(header, saved);
      notify(
        `Pedido a proveedor #${String(order.folio).padStart(5, '0')} ${editing ? 'actualizado' : 'guardado en el historial'}.`,
        'ok',
      );
      if (action === 'whatsapp') {
        const phone = orderSupplierId ? catalog.suppliers.find((s) => s.id === orderSupplierId)?.phone : null;
        const { result, fileName } = await shareSupplierOrderWhatsApp(ctx.branch.name, header, saved, phone);
        if (result === 'downloaded') notify(`Se descargó ${fileName}. Adjúntelo en el chat de WhatsApp que se abrió.`, 'ok');
      }
      onSaved();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <LargeModal
      open={open}
      onClose={onClose}
      title={initial?.editing ? `Editar pedido a proveedor #${String(initial.editing.folio ?? '').padStart(5, '0')}` : 'Pedido a proveedor'}
      subtitle="Busque y agregue los productos a pedir con su cantidad, escanee su código de barras, o use «Mostrar» para agregarlos desde la lista de agotados o stock bajo. Lo agregado queda como borrador aunque cierre la ventana. No lleva costos ni precios."
      maxWidth="max-w-6xl"
      footer={
        <>
          <span className="mr-auto text-base font-semibold">{orderLines.length} producto(s)
            {orderLines.some((l) => l.quantity === null) && (
              <span className="ml-1 font-medium" style={{ color: 'var(--ink-muted)' }}>
                · {orderLines.filter((l) => l.quantity === null).length} sin cantidad
              </span>
            )}
          </span>
          <button
            type="button"
            className="btn text-sm font-semibold"
            onClick={clearOrder}
            disabled={busy || lines.length === 0}
            title="Quita todos los productos y borra el borrador guardado"
          >
            <Eraser size={16} /> Vaciar
          </button>
          <button
            type="button"
            className="btn text-sm font-semibold"
            onClick={onClose}
            disabled={busy}
            title="Cierra la ventana; lo agregado queda guardado como borrador"
          >
            <X size={16} /> Cerrar
          </button>
          <button
            type="button"
            className="btn text-sm font-semibold"
            disabled={busy || orderLines.length === 0}
            onClick={() => void handleSave('xlsx')}
          >
            <FileSpreadsheet size={16} /> Guardar y Excel
          </button>
          <button
            type="button"
            className="btn text-sm font-semibold"
            disabled={busy || orderLines.length === 0}
            onClick={() => void handleSave('pdf')}
          >
            <Download size={16} /> Guardar y PDF
          </button>
          <button
            type="button"
            className="btn text-sm font-semibold"
            disabled={busy || orderLines.length === 0}
            onClick={() => void handleSave('whatsapp')}
            title="Guarda el pedido y lo envía en PDF por WhatsApp al proveedor"
          >
            <MessageCircle size={16} /> Guardar y WhatsApp
          </button>
          <button
            type="button"
            className="btn btn-primary text-sm font-bold"
            disabled={busy || orderLines.length === 0}
            onClick={() => void handleSave('save')}
          >
            <Save size={16} /> {busy ? 'Guardando...' : initial?.editing ? 'Guardar cambios' : 'Guardar pedido'}
          </button>
        </>
      }
    >
      {restoredDraft && lines.length > 0 && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm font-semibold"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--warn-bg)', color: 'var(--warn-ink)' }}
        >
          Se recuperó el pedido que dejó sin guardar ({lines.length} producto(s)).
          <button type="button" className="btn ml-auto min-h-0 px-3 py-1 text-sm font-bold" onClick={clearOrder}>
            <Eraser size={14} /> Empezar de cero
          </button>
        </div>
      )}

      {/* Datos del pedido */}
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">Proveedor del pedido</span>
          <SearchableSelect
            className="field-input text-sm font-medium"
            value={orderSupplierId}
            onChange={(e) => setOrderSupplierId(e.target.value)}
          >
            <option value="">Sin proveedor</option>
            {catalog.suppliers
              .filter((s) => s.active || s.id === orderSupplierId)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </SearchableSelect>
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">Fecha</span>
          <input
            type="date"
            className="field-input text-sm font-medium tabular-nums"
            value={orderDate}
            onChange={(e) => setOrderDate(e.target.value)}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">Nota (opcional)</span>
          <input
            className="field-input text-sm font-medium"
            placeholder="Ej.: entregar el lunes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </label>
      </div>

      {/* Buscador para agregar productos, con filtros */}
      <div
        className="flex flex-wrap items-end gap-3 rounded-xl border p-3"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
      >
        <label className="block min-w-72 flex-1">
          <span className="mb-1 inline-flex items-center gap-1.5 text-sm font-semibold">
            <PackagePlus size={16} /> Agregar producto
          </span>
          <AutocompleteSearch
            inputClassName="text-base font-medium"
            placeholder="Buscar por nombre, código o SKU, escanear, o escribir un producto nuevo..."
            aria-label="Agregar producto al pedido"
            value={addQuery}
            onChange={setAddQuery}
            suggestions={suggestions}
            onSelect={handleSelect}
            onKeyDown={handleSearchKeyDown}
            minChars={0}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">Categoría</span>
          <SearchableSelect
            className="field-input w-52 text-sm font-medium"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
          >
            <option value="">Todas las Categorías</option>
            {catalog.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </SearchableSelect>
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">Marca</span>
          <SearchableSelect
            className="field-input w-48 text-sm font-medium"
            value={brandId}
            onChange={(e) => setBrandId(e.target.value)}
          >
            <option value="">Todas las marcas</option>
            {catalog.brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </SearchableSelect>
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">Mostrar</span>
          <select
            className="field-input w-60 text-sm font-semibold"
            aria-label="Mostrar lista de productos por stock"
            value={stockList}
            onChange={(e) => setStockList(e.target.value as StockListMode)}
          >
            <option value="">Sin lista</option>
            <option value="out">Agotados ({stockCounts.out})</option>
            <option value="low">Stock bajo ({stockCounts.low})</option>
            <option value="both">Agotados y stock bajo ({stockCounts.out + stockCounts.low})</option>
            <option value="range">Rango de stock…</option>
          </select>
        </label>
        {stockList === 'range' && (
          <div className="flex items-end gap-2">
            <label className="block">
              <span className="mb-1 block text-sm font-semibold">Stock desde</span>
              <input
                type="text"
                inputMode="decimal"
                className="field-input w-24 text-right text-base font-bold tabular-nums"
                placeholder="0"
                aria-label="Stock desde"
                value={rangeFrom}
                onChange={(e) => setRangeFrom(e.target.value.replace(/[^0-9.,-]/g, ''))}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold">hasta</span>
              <input
                type="text"
                inputMode="decimal"
                className="field-input w-24 text-right text-base font-bold tabular-nums"
                placeholder="10"
                aria-label="Stock hasta"
                value={rangeTo}
                onChange={(e) => setRangeTo(e.target.value.replace(/[^0-9.,-]/g, ''))}
              />
            </label>
          </div>
        )}
      </div>

      {/* Productos agotados / con stock bajo para agregar uno por uno o todos */}
      {stockList && (
        <div className="rounded-xl border" style={{ borderColor: 'var(--border)' }}>
          <div className="flex flex-wrap items-center gap-3 border-b px-3 py-2" style={{ borderColor: 'var(--border)' }}>
            <span className="text-base font-bold">
              {STOCK_LIST_TITLE[stockList]}
              {stockList === 'range' && (rangeFrom.trim() || rangeTo.trim())
                ? ` ${rangeFrom.trim() || '…'} a ${rangeTo.trim() || '…'}`
                : ''}{' '}
              ({stockListRows.length})
            </span>
            <span className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
              Se filtran con el buscador, la Categoría y la marca
            </span>
            <button
              type="button"
              className="btn btn-primary ml-auto min-h-0 px-3 py-1 text-sm font-bold"
              disabled={stockListRows.length === 0}
              onClick={addAllFromList}
              title="Agrega todos los de la lista con la cantidad sugerida"
            >
              <ListPlus size={15} /> Agregar todos
            </button>
          </div>
          {stockListRows.length === 0 ? (
            <p className="p-4 text-center text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
              No hay productos con estos filtros, o ya están todos en el pedido.
            </p>
          ) : (
            <div className="max-h-72 overflow-y-auto">
              <table className="data-table text-sm">
                <thead>
                  <tr className="text-left">
                    <th>Descripción</th>
                    <th>Marca</th>
                    <th>Categoría</th>
                    <th className="text-right">Stock</th>
                    <th className="text-right">Mínimo</th>
                    <th className="text-right">Sugerido</th>
                    <th className="w-28" />
                  </tr>
                </thead>
                <tbody>
                  {stockListRows.map((p) => (
                    <tr key={p.id}>
                      <td className="font-semibold">{p.name}</td>
                      <td className="font-medium">{p.brand_id ? brandName.get(p.brand_id) ?? '—' : '—'}</td>
                      <td className="font-medium">{p.category_id ? categoryName.get(p.category_id) ?? '—' : '—'}</td>
                      <td
                        className="text-right font-bold tabular-nums"
                        style={{ color: p.stock <= 0 ? 'var(--danger-ink)' : 'var(--warn-ink)' }}
                      >
                        {stockLabel(p)}
                      </td>
                      <td className="text-right font-semibold tabular-nums">{p.min_stock > 0 ? `${formatQty(p.min_stock)} ${baseUnitOf(p)}`.trim() : '—'}</td>
                      <td className="text-right font-bold tabular-nums">{suggestedQty(p)}</td>
                      <td className="text-right">
                        <button
                          type="button"
                          className="btn btn-primary min-h-0 px-3 py-1 text-sm font-bold"
                          onClick={() => addProduct(p, { qty: suggestedQty(p) })}
                        >
                          <Plus size={14} /> Agregar
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Productos del pedido */}
      {lines.length === 0 ? (
        <div className="rounded-xl border p-8 text-center text-base font-semibold" style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)' }}>
          Aún no hay productos en el pedido. Búsquelos arriba para agregarlos.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
          <table className="data-table text-sm">
            <thead>
              <tr className="text-left">
                <th>Descripción</th>
                <th className="text-right">Stock</th>
                <th className="w-40 text-right">Cantidad a pedir</th>
                <th className="w-60">Unidad</th>
                <th className="w-16" />
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => {
                const p = l.productId ? productById.get(l.productId) : undefined;
                return (
                  <tr key={l.key}>
                    <td className="font-semibold">
                      {p ? (
                        p.name
                      ) : (
                        <div className="flex items-center gap-2">
                          <span
                            className="shrink-0 rounded-md px-1.5 py-0.5 text-xs font-bold"
                            style={{ backgroundColor: 'var(--warn-bg)', color: 'var(--warn-ink)' }}
                          >
                            Nuevo
                          </span>
                          <input
                            className="field-input text-sm font-semibold"
                            aria-label="Descripción del producto nuevo"
                            value={l.description}
                            onChange={(e) => updateLine(l.key, { description: e.target.value })}
                          />
                        </div>
                      )}
                    </td>
                    <td
                      className="text-right font-bold tabular-nums"
                      style={{
                        color: !p
                          ? 'var(--ink-muted)'
                          : p.stock <= 0
                            ? 'var(--danger-ink)'
                            : p.min_stock > 0 && p.stock <= p.min_stock
                              ? 'var(--warn-ink)'
                              : 'var(--ink)',
                      }}
                    >
                      {p ? stockLabel(p) : '—'}
                    </td>
                    <td className="text-right">
                      <input
                        type="text"
                        inputMode="decimal"
                        className="field-input ml-auto w-32 text-right text-base font-bold tabular-nums"
                        placeholder="Sin cant."
                        title="Déjela vacía para pedir el producto sin indicar cantidad"
                        aria-label={`Cantidad a pedir de ${l.description}`}
                        value={l.qty}
                        onChange={(e) => updateLine(l.key, { qty: e.target.value.replace(/[^0-9.,]/g, '') })}
                      />
                      {p && baseEquivalence(p, l.unit, parseQty(l.qty)) && (
                        <div className="mt-0.5 text-xs font-semibold tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                          {baseEquivalence(p, l.unit, parseQty(l.qty))}
                        </div>
                      )}
                    </td>
                    <td>
                      <UnitSelect
                        value={l.unit}
                        own={p ? unitOptionsOf(p) : []}
                        allUnits={allUnitLabels}
                        label={l.description}
                        onChange={(unit) => updateLine(l.key, { unit })}
                      />
                    </td>
                    <td className="text-right">
                      <button
                        type="button"
                        className="btn min-h-0 px-2 py-1 text-sm"
                        aria-label={`Quitar ${l.description}`}
                        title="Quitar del pedido"
                        onClick={() => removeLine(l.key)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </LargeModal>
  );
}

interface UnitOption {
  value: string;
  label: string;
}

/**
 * Unidad a pedir: la unidad base del producto, sus presentaciones con su equivalencia
 * (Caja x12 · 12 und, Metro · 1 m (0.1667 und)) u otra unidad del catálogo.
 */
function UnitSelect({
  value,
  own,
  allUnits,
  label,
  onChange,
}: {
  value: string;
  own: UnitOption[];
  allUnits: string[];
  label: string;
  onChange: (unit: string) => void;
}) {
  const ownValues = own.map((o) => o.value);
  const others = allUnits.filter((u) => !ownValues.includes(u));
  // Si viene una unidad que ya no existe (p. ej. al duplicar), se conserva como opción
  const extra = value && !ownValues.includes(value) && !others.includes(value) ? [value] : [];
  return (
    <select
      className="field-input w-56 text-sm font-semibold"
      aria-label={`Unidad a pedir de ${label}`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">Sin unidad</option>
      {extra.map((u) => (
        <option key={u} value={u}>
          {u}
        </option>
      ))}
      {own.length > 0 && (
        <optgroup label="Del producto">
          {own.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </optgroup>
      )}
      {others.length > 0 && (
        <optgroup label="Otras unidades">
          {others.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}
