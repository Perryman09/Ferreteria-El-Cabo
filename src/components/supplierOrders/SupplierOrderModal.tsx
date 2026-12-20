import { useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, MessageCircle, PackagePlus, Save, Search, Sparkles, X } from 'lucide-react';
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
import { createSupplierOrder, type SupplierOrderItemInput } from '@/services/posBackend';
import type { ProductRow } from '@/types/database';

/** Datos para precargar el formulario (p. ej. al duplicar un pedido del historial). */
export interface SupplierOrderDraft {
  supplierId: string | null;
  notes: string;
  quantities: Record<string, number>;
}

interface SupplierOrderModalProps {
  open: boolean;
  initial?: SupplierOrderDraft | null;
  onClose: () => void;
  onSaved: () => void;
}

type SaveAction = 'save' | 'pdf' | 'xlsx' | 'whatsapp';

function parseQty(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number.parseFloat(raw.replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) / 1000 : 0;
}

function suggestedQty(p: ProductRow): number {
  if (p.reorder_qty > 0) return p.reorder_qty;
  return Math.max(1, Math.ceil(p.min_stock - Math.max(0, p.stock)));
}

export function SupplierOrderModal({ open, initial, onClose, onSaved }: SupplierOrderModalProps) {
  const { ctx, catalog, notify } = useApp();

  const [includeLow, setIncludeLow] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [brandId, setBrandId] = useState('');
  const [filterSupplierId, setFilterSupplierId] = useState('');
  const [query, setQuery] = useState('');
  const [qty, setQty] = useState<Record<string, string>>({});
  // Productos agregados a mano desde el buscador (cualquier producto del catálogo, tenga o no stock)
  const [addedIds, setAddedIds] = useState<string[]>([]);
  const [addQuery, setAddQuery] = useState('');
  const [orderSupplierId, setOrderSupplierId] = useState('');
  const [orderDate, setOrderDate] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  // Reinicia el formulario cada vez que se abre
  useEffect(() => {
    if (!open) return;
    setIncludeLow(false);
    setCategoryId('');
    setBrandId('');
    setFilterSupplierId('');
    setQuery('');
    setAddedIds([]);
    setAddQuery('');
    setOrderDate(new Date().toLocaleDateString('en-CA'));
    setOrderSupplierId(initial?.supplierId ?? '');
    setNotes(initial?.notes ?? '');
    const q: Record<string, string> = {};
    for (const [pid, n] of Object.entries(initial?.quantities ?? {})) q[pid] = String(n);
    setQty(q);
  }, [open, initial]);

  const brandName = useMemo(() => new Map(catalog.brands.map((b) => [b.id, b.name])), [catalog.brands]);
  const categoryName = useMemo(() => new Map(catalog.categories.map((c) => [c.id, c.name])), [catalog.categories]);
  const unitName = useMemo(() => new Map(catalog.units.map((u) => [u.id, u.abbreviation || u.name])), [catalog.units]);
  const supplierName = useMemo(() => new Map(catalog.suppliers.map((s) => [s.id, s.name])), [catalog.suppliers]);

  const preloadedIds = useMemo(() => new Set(Object.keys(initial?.quantities ?? {})), [initial]);

  const addedSet = useMemo(() => new Set(addedIds), [addedIds]);

  // Candidatos: agotados (stock 0), opcionalmente stock bajo, los precargados al duplicar y los agregados a mano
  const candidates = useMemo(
    () =>
      catalog.products
        .filter((p) => p.active && !p.is_kit)
        .filter(
          (p) =>
            p.stock <= 0 ||
            (includeLow && p.min_stock > 0 && p.stock <= p.min_stock) ||
            preloadedIds.has(p.id) ||
            addedSet.has(p.id),
        )
        .sort((a, b) => a.name.localeCompare(b.name, 'es')),
    [catalog.products, includeLow, preloadedIds, addedSet],
  );

  // Sugerencias del buscador "Agregar producto": cualquier producto activo que aún no se haya agregado
  const addSuggestions = useMemo<AutocompleteSuggestion[]>(() => {
    const q = addQuery.trim().toLowerCase();
    if (!q) return [];
    return catalog.products
      .filter((p) => p.active && !p.is_kit && !addedSet.has(p.id))
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          (p.sku ?? '').toLowerCase().includes(q) ||
          (p.barcode ?? '').toLowerCase().includes(q),
      )
      .slice(0, 8)
      .map((p) => ({
        key: p.id,
        label: p.name,
        sublabel: [p.sku || p.barcode, p.brand_id ? brandName.get(p.brand_id) : null].filter(Boolean).join(' · ') || undefined,
        meta: `Stock: ${formatQty(p.stock)}`,
      }));
  }, [addQuery, catalog.products, addedSet, brandName]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return candidates.filter((p) => {
      // Los agregados a mano siempre se ven, sin importar los filtros
      if (addedSet.has(p.id)) return true;
      if (categoryId && p.category_id !== categoryId) return false;
      if (brandId && p.brand_id !== brandId) return false;
      if (filterSupplierId && p.preferred_supplier_id !== filterSupplierId) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.sku ?? '').toLowerCase().includes(q) ||
        (p.barcode ?? '').toLowerCase().includes(q)
      );
    });
  }, [candidates, categoryId, brandId, filterSupplierId, query, addedSet]);

  const visibleIds = useMemo(() => new Set(visible.map((p) => p.id)), [visible]);

  const toLine = (p: ProductRow, quantity: number): SupplierOrderItemInput => ({
    product_id: p.id,
    sku: p.sku || p.barcode || null,
    description: p.name,
    brand_name: p.brand_id ? brandName.get(p.brand_id) ?? null : null,
    category_name: p.category_id ? categoryName.get(p.category_id) ?? null : null,
    unit_name: p.base_unit_id ? unitName.get(p.base_unit_id) ?? null : null,
    quantity,
  });

  // Solo se incluyen los productos visibles con cantidad mayor a 0
  const orderLines = useMemo(
    () => visible.map((p) => toLine(p, parseQty(qty[p.id]))).filter((l) => l.quantity > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visible, qty, brandName, categoryName, unitName],
  );

  const hiddenWithQty = useMemo(
    () => candidates.filter((p) => !visibleIds.has(p.id) && parseQty(qty[p.id]) > 0).length,
    [candidates, visibleIds, qty],
  );

  if (!ctx) return null;

  const fillSuggested = () => {
    setQty((prev) => {
      const next = { ...prev };
      for (const p of visible) {
        if (parseQty(next[p.id]) <= 0) next[p.id] = String(suggestedQty(p));
      }
      return next;
    });
  };

  const clearVisible = () => {
    setQty((prev) => {
      const next = { ...prev };
      for (const p of visible) delete next[p.id];
      return next;
    });
  };

  const handleAddProduct = (sug: AutocompleteSuggestion) => {
    setAddedIds((prev) => (prev.includes(sug.key) ? prev : [...prev, sug.key]));
    setQty((prev) => (parseQty(prev[sug.key]) > 0 ? prev : { ...prev, [sug.key]: '1' }));
    setAddQuery('');
  };

  const removeAdded = (id: string) => {
    setAddedIds((prev) => prev.filter((x) => x !== id));
    setQty((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const handleFilterSupplier = (id: string) => {
    setFilterSupplierId(id);
    if (id) setOrderSupplierId(id);
  };

  const handleSave = async (action: SaveAction) => {
    if (orderLines.length === 0) {
      notify('Escriba la cantidad a pedir en al menos un producto.', 'warn');
      return;
    }
    setBusy(true);
    try {
      const supplier = orderSupplierId ? supplierName.get(orderSupplierId) ?? null : null;
      const { order, items } = await createSupplierOrder({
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
      const lines: SupplierOrderLine[] = items;
      if (action === 'pdf') exportSupplierOrderPdf(header, lines);
      if (action === 'xlsx') exportSupplierOrderXlsx(header, lines);
      notify(`Pedido a proveedor #${String(order.folio).padStart(5, '0')} guardado en el historial.`, 'ok');
      if (action === 'whatsapp') {
        const phone = orderSupplierId ? catalog.suppliers.find((s) => s.id === orderSupplierId)?.phone : null;
        const { result, fileName } = await shareSupplierOrderWhatsApp(ctx.branch.name, header, lines, phone);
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
      title="Pedido a proveedor"
      subtitle="Productos agotados para pedir; con «Agregar producto» puede sumar cualquier artículo del catálogo. Escriba la cantidad a pedir; los productos sin cantidad no se incluyen. No lleva costos ni precios."
      maxWidth="max-w-7xl"
      footer={
        <>
          <span className="mr-auto text-base font-semibold">
            {orderLines.length} producto(s) con cantidad
            {hiddenWithQty > 0 && (
              <span className="ml-2 text-sm font-semibold" style={{ color: 'var(--warn-ink)' }}>
                · {hiddenWithQty} con cantidad oculto(s) por los filtros (no se incluyen)
              </span>
            )}
          </span>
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
            <Save size={16} /> {busy ? 'Guardando...' : 'Guardar pedido'}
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

      {/* Agregar cualquier producto del catálogo */}
      <div className="flex flex-wrap items-end gap-3">
        <label className="block min-w-72 flex-1">
          <span className="mb-1 inline-flex items-center gap-1.5 text-sm font-semibold">
            <PackagePlus size={16} /> Agregar producto (cualquiera, tenga o no stock)
          </span>
          <AutocompleteSearch
            inputClassName="text-base font-medium"
            placeholder="Buscar por nombre, código o SKU y presionar Enter..."
            aria-label="Agregar producto al pedido"
            value={addQuery}
            onChange={setAddQuery}
            suggestions={addSuggestions}
            onSelect={handleAddProduct}
          />
        </label>
        {addedIds.length > 0 && (
          <span className="pb-2 text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            {addedIds.length} agregado(s) a mano
          </span>
        )}
      </div>

      {/* Filtros */}
      <div
        className="flex flex-wrap items-end gap-3 rounded-xl border p-3"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
      >
        <div className="relative min-w-56 flex-1">
          <Search
            size={16}
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
            style={{ color: 'var(--ink-subtle)' }}
          />
          <input
            className="field-input pl-9 text-sm font-medium"
            placeholder="Buscar producto o código..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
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
        <SearchableSelect
          className="field-input w-56 text-sm font-medium"
          value={filterSupplierId}
          onChange={(e) => handleFilterSupplier(e.target.value)}
        >
          <option value="">Todos los proveedores</option>
          {catalog.suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </SearchableSelect>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={includeLow} onChange={(e) => setIncludeLow(e.target.checked)} />
          Incluir stock bajo
        </label>
        <div className="ml-auto flex gap-2">
          <button
            type="button"
            className="btn text-sm font-semibold"
            disabled={visible.length === 0}
            onClick={fillSuggested}
            title="Llena las cantidades vacías con el pedido sugerido (reorden o mínimo)"
          >
            <Sparkles size={15} /> Rellenar sugeridos
          </button>
          <button type="button" className="btn text-sm font-semibold" disabled={visible.length === 0} onClick={clearVisible}>
            <X size={15} /> Limpiar cantidades
          </button>
        </div>
      </div>

      {/* Tabla */}
      {visible.length === 0 ? (
        <div className="rounded-xl border p-8 text-center text-base font-semibold" style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)' }}>
          No hay productos agotados con estos filtros. Use «Agregar producto» para pedir cualquier artículo.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
          <table className="data-table text-sm">
            <thead>
              <tr className="text-left">
                <th>Código / SKU</th>
                <th>Descripción</th>
                <th>Marca</th>
                <th>Categoría</th>
                <th className="text-right">Stock</th>
                <th className="text-right">Mínimo</th>
                <th className="w-40 text-right">Cantidad a pedir</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((p) => {
                const n = parseQty(qty[p.id]);
                return (
                  <tr key={p.id} style={n > 0 ? { backgroundColor: 'var(--ok-bg)' } : undefined}>
                    <td className="font-semibold tabular-nums">{p.sku || p.barcode || '—'}</td>
                    <td className="font-semibold">
                      {p.name}
                      {addedSet.has(p.id) && (
                        <button
                          type="button"
                          className="ml-2 inline-flex items-center gap-0.5 text-xs font-semibold underline"
                          style={{ color: 'var(--ink-muted)' }}
                          onClick={() => removeAdded(p.id)}
                          title="Quitar este producto del pedido"
                        >
                          <X size={12} /> Quitar
                        </button>
                      )}
                    </td>
                    <td className="font-medium">{p.brand_id ? brandName.get(p.brand_id) ?? '—' : '—'}</td>
                    <td className="font-medium">{p.category_id ? categoryName.get(p.category_id) ?? '—' : '—'}</td>
                    <td
                      className="text-right font-bold tabular-nums"
                      style={{
                        color:
                          p.stock <= 0
                            ? 'var(--danger-ink)'
                            : p.min_stock > 0 && p.stock <= p.min_stock
                              ? 'var(--warn-ink)'
                              : 'var(--ink)',
                      }}
                    >
                      {formatQty(p.stock)}
                    </td>
                    <td className="text-right font-medium tabular-nums">{formatQty(p.min_stock)}</td>
                    <td className="text-right">
                      <input
                        type="text"
                        inputMode="decimal"
                        className="field-input ml-auto w-32 text-right text-base font-bold tabular-nums"
                        placeholder="0"
                        aria-label={`Cantidad a pedir de ${p.name}`}
                        value={qty[p.id] ?? ''}
                        onChange={(e) => {
                          const v = e.target.value.replace(/[^0-9.,]/g, '');
                          setQty((prev) => ({ ...prev, [p.id]: v }));
                        }}
                      />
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
