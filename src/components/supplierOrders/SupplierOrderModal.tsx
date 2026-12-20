import { useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, MessageCircle, PackageX, PackagePlus, Plus, Save, Trash2, X } from 'lucide-react';
import { AutocompleteSearch, type AutocompleteSuggestion } from '@/components/ui/AutocompleteSearch';
import { LargeModal } from '@/components/ui/LargeModal';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { useApp } from '@/context/AppContext';
import { formatQty } from '@/lib/money';
import {
  exportSupplierOrderPdf,
  exportSupplierOrderXlsx,
  shareSupplierOrderWhatsApp,
  type SupplierOrderLine,
} from '@/lib/supplierOrderExport';
import { createSupplierOrder, updateSupplierOrder, type SupplierOrderItemInput } from '@/services/posBackend';
import type { ProductRow } from '@/types/database';

/** Datos para precargar el formulario (p. ej. al duplicar un pedido del historial). */
export interface SupplierOrderDraft {
  supplierId: string | null;
  notes: string;
  quantities: Record<string, number>;
  /** Unidad elegida por producto del catálogo (nombre de la unidad o presentación). */
  units?: Record<string, string>;
  /** Productos nuevos (que no están en el catálogo), solo con descripción, cantidad y unidad. */
  newItems?: { description: string; quantity: number; unit?: string | null }[];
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

function parseQty(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number.parseFloat(raw.replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) / 1000 : 0;
}

let lineSeq = 0;
const nextKey = () => `l${(lineSeq += 1)}`;

export function SupplierOrderModal({ open, initial, onClose, onSaved }: SupplierOrderModalProps) {
  const { ctx, catalog, notify } = useApp();

  const [lines, setLines] = useState<DraftLine[]>([]);
  const [addQuery, setAddQuery] = useState('');
  // Tabla de productos agotados con botón «Agregar» en cada fila
  const [showOut, setShowOut] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [brandId, setBrandId] = useState('');
  const [orderSupplierId, setOrderSupplierId] = useState('');
  const [orderDate, setOrderDate] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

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
    const map = new Map<string, string[]>();
    for (const pr of catalog.presentations) {
      if (!pr.active) continue;
      const list = map.get(pr.product_id) ?? [];
      list.push(pr.name);
      map.set(pr.product_id, list);
    }
    return map;
  }, [catalog.presentations]);

  const baseUnitOf = (p: ProductRow) => (p.base_unit_id ? unitLabelById.get(p.base_unit_id) ?? '' : '');

  // Reinicia el formulario cada vez que se abre (vacío, o con lo del pedido duplicado)
  useEffect(() => {
    if (!open) return;
    setAddQuery('');
    setShowOut(false);
    setCategoryId('');
    setBrandId('');
    setOrderDate(initial?.editing?.orderDate ?? new Date().toLocaleDateString('en-CA'));
    setOrderSupplierId(initial?.supplierId ?? '');
    setNotes(initial?.notes ?? '');
    const preset: DraftLine[] = [];
    for (const [pid, n] of Object.entries(initial?.quantities ?? {})) {
      const p = productById.get(pid);
      if (p) preset.push({ key: nextKey(), productId: pid, description: p.name, qty: String(n), unit: initial?.units?.[pid] ?? baseUnitOf(p) });
    }
    for (const it of initial?.newItems ?? []) {
      preset.push({ key: nextKey(), productId: null, description: it.description, qty: String(it.quantity), unit: it.unit ?? '' });
    }
    setLines(preset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial]);

  const brandName = useMemo(() => new Map(catalog.brands.map((b) => [b.id, b.name])), [catalog.brands]);
  const categoryName = useMemo(() => new Map(catalog.categories.map((c) => [c.id, c.name])), [catalog.categories]);
  const supplierName = useMemo(() => new Map(catalog.suppliers.map((s) => [s.id, s.name])), [catalog.suppliers]);

  const addedProductIds = useMemo(
    () => new Set(lines.map((l) => l.productId).filter((id): id is string => Boolean(id))),
    [lines],
  );

  const hasFilter = Boolean(categoryId) || Boolean(brandId);

  const matchesFilters = (p: ProductRow, q: string) => {
    if (categoryId && p.category_id !== categoryId) return false;
    if (brandId && p.brand_id !== brandId) return false;
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      (p.sku ?? '').toLowerCase().includes(q) ||
      (p.barcode ?? '').toLowerCase().includes(q)
    );
  };

  // Productos agotados (stock 0) que aún no están en el pedido, con los filtros de Categoría, Marca y texto
  const outOfStock = useMemo(() => {
    const q = addQuery.trim().toLowerCase();
    return catalog.products
      .filter((p) => p.active && !p.is_kit && p.stock <= 0 && !addedProductIds.has(p.id) && matchesFilters(p, q))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog.products, addedProductIds, addQuery, categoryId, brandId]);

  // Sugerencias del buscador: con texto o con algún filtro (Categoría, Marca)
  const suggestions = useMemo<AutocompleteSuggestion[]>(() => {
    const q = addQuery.trim().toLowerCase();
    if (!q && !hasFilter) return [];
    const matches = catalog.products
      .filter((p) => p.active && !p.is_kit && !addedProductIds.has(p.id))
      .filter((p) => matchesFilters(p, q))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'))
      .slice(0, MAX_SUGGESTIONS)
      .map<AutocompleteSuggestion>((p) => ({
        key: p.id,
        label: p.name,
        sublabel:
          [p.brand_id ? brandName.get(p.brand_id) : null, p.category_id ? categoryName.get(p.category_id) : null]
            .filter(Boolean)
            .join(' · ') || undefined,
        meta: `Stock: ${formatQty(p.stock)}`,
      }));
    // Producto que no está en el catálogo: se agrega con el texto escrito
    if (q) {
      matches.push({
        key: NEW_PRODUCT_KEY,
        label: `Agregar «${addQuery.trim()}» como producto nuevo`,
        sublabel: 'No está en Productos; se pide solo con la descripción',
        icon: <PackagePlus size={15} />,
      });
    }
    return matches;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addQuery, hasFilter, catalog.products, addedProductIds, categoryId, brandId, brandName, categoryName]);

  const toItem = (l: DraftLine): SupplierOrderItemInput => {
    const p: ProductRow | undefined = l.productId ? productById.get(l.productId) : undefined;
    return {
      product_id: p ? p.id : null,
      sku: p ? p.sku || p.barcode || null : null,
      description: p ? p.name : l.description.trim(),
      brand_name: p?.brand_id ? brandName.get(p.brand_id) ?? null : null,
      category_name: p?.category_id ? categoryName.get(p.category_id) ?? null : null,
      unit_name: l.unit.trim() || null,
      quantity: parseQty(l.qty),
    };
  };

  const orderLines = lines.map(toItem).filter((l) => l.quantity > 0 && l.description);

  if (!ctx) return null;

  const handleSelect = (sug: AutocompleteSuggestion) => {
    if (sug.key === NEW_PRODUCT_KEY) {
      const description = addQuery.trim();
      if (!description) return;
      setLines((prev) => [...prev, { key: nextKey(), productId: null, description, qty: '1', unit: '' }]);
    } else {
      const p = productById.get(sug.key);
      if (!p) return;
      setLines((prev) => [...prev, { key: nextKey(), productId: p.id, description: p.name, qty: '1', unit: baseUnitOf(p) }]);
    }
    setAddQuery('');
  };

  const addProduct = (p: ProductRow) =>
    setLines((prev) =>
      prev.some((l) => l.productId === p.id)
        ? prev
        : [...prev, { key: nextKey(), productId: p.id, description: p.name, qty: '1', unit: baseUnitOf(p) }],
    );

  const updateLine = (key: string, patch: Partial<DraftLine>) =>
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const removeLine = (key: string) => setLines((prev) => prev.filter((l) => l.key !== key));

  const handleSave = async (action: SaveAction) => {
    if (orderLines.length === 0) {
      notify('Agregue al menos un producto con cantidad.', 'warn');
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
      subtitle="Busque y agregue los productos a pedir con su cantidad, o use «Ver agotados» para agregarlos desde la lista. También puede agregar un producto nuevo que no está en Productos. No lleva costos ni precios."
      maxWidth="max-w-6xl"
      footer={
        <>
          <span className="mr-auto text-base font-semibold">{orderLines.length} producto(s) con cantidad</span>
          <button type="button" className="btn text-sm font-semibold" onClick={onClose} disabled={busy}>
            <X size={16} /> Cancelar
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
            placeholder="Buscar por nombre, código o SKU, o escribir un producto nuevo..."
            aria-label="Agregar producto al pedido"
            value={addQuery}
            onChange={setAddQuery}
            suggestions={suggestions}
            onSelect={handleSelect}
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
        <button
          type="button"
          className={`btn text-sm font-bold ${showOut ? 'btn-primary' : ''}`}
          aria-pressed={showOut}
          onClick={() => setShowOut((v) => !v)}
        >
          <PackageX size={16} /> {showOut ? 'Ocultar agotados' : 'Ver agotados'}
        </button>
      </div>

      {/* Productos agotados para agregar uno por uno */}
      {showOut && (
        <div className="rounded-xl border" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between border-b px-3 py-2" style={{ borderColor: 'var(--border)' }}>
            <span className="text-base font-bold">Productos agotados ({outOfStock.length})</span>
            <span className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
              Se filtran con el buscador, la Categoría y la marca
            </span>
          </div>
          {outOfStock.length === 0 ? (
            <p className="p-4 text-center text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
              No hay productos agotados con estos filtros, o ya están todos en el pedido.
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
                    <th className="w-28" />
                  </tr>
                </thead>
                <tbody>
                  {outOfStock.map((p) => (
                    <tr key={p.id}>
                      <td className="font-semibold">{p.name}</td>
                      <td className="font-medium">{p.brand_id ? brandName.get(p.brand_id) ?? '—' : '—'}</td>
                      <td className="font-medium">{p.category_id ? categoryName.get(p.category_id) ?? '—' : '—'}</td>
                      <td className="text-right font-bold tabular-nums" style={{ color: 'var(--danger-ink)' }}>
                        {formatQty(p.stock)}
                      </td>
                      <td className="text-right">
                        <button type="button" className="btn btn-primary min-h-0 px-3 py-1 text-sm font-bold" onClick={() => addProduct(p)}>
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
                <th className="w-48">Unidad</th>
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
                      {p ? formatQty(p.stock) : '—'}
                    </td>
                    <td className="text-right">
                      <input
                        type="text"
                        inputMode="decimal"
                        className="field-input ml-auto w-32 text-right text-base font-bold tabular-nums"
                        placeholder="0"
                        aria-label={`Cantidad a pedir de ${l.description}`}
                        value={l.qty}
                        onChange={(e) => updateLine(l.key, { qty: e.target.value.replace(/[^0-9.,]/g, '') })}
                      />
                    </td>
                    <td>
                      <UnitSelect
                        value={l.unit}
                        base={p ? baseUnitOf(p) : ''}
                        presentations={p ? presentationsByProduct.get(p.id) ?? [] : []}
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

/** Unidad a pedir: la unidad base del producto, sus presentaciones (Caja, Rollo…) u otra unidad del catálogo. */
function UnitSelect({
  value,
  base,
  presentations,
  allUnits,
  label,
  onChange,
}: {
  value: string;
  base: string;
  presentations: string[];
  allUnits: string[];
  label: string;
  onChange: (unit: string) => void;
}) {
  const own = [...new Set([base, ...presentations].filter(Boolean))];
  const others = allUnits.filter((u) => !own.includes(u));
  // Si viene una unidad que ya no existe (p. ej. al duplicar), se conserva como opción
  const extra = value && !own.includes(value) && !others.includes(value) ? [value] : [];
  return (
    <select
      className="field-input w-44 text-sm font-semibold"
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
          {own.map((u) => (
            <option key={u} value={u}>
              {u === base ? `${u} (base)` : u}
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
