import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Package, Search, X } from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { equivalenceLabel } from '@/lib/presentationUnit';
import { formatCost, formatMoney, formatQty, round2 } from '@/lib/money';
import { costWithTax as withTax } from '@/lib/pricing';

interface ProductPickerModalProps {
  open: boolean;
  title?: string;
  /** Texto inicial de búsqueda (ej. la descripción del proveedor). */
  initialQuery?: string;
  /** Referencia mostrada arriba (lo que dice la factura). */
  reference?: string;
  purchaseTaxRate: number;
  onClose: () => void;
  onPick: (productId: string) => void;
}

/** Modal para buscar un producto existente y ver su información completa antes de elegirlo. */
export function ProductPickerModal({
  open,
  title = 'Vincular a producto existente',
  initialQuery = '',
  reference,
  purchaseTaxRate,
  onClose,
  onPick,
}: ProductPickerModalProps) {
  const { catalog, searchIndex } = useApp();
  const [query, setQuery] = useState(initialQuery);
  const [selectedId, setSelectedId] = useState<string>('');

  useEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    setSelectedId('');
  }, [open, initialQuery]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  const results = useMemo(() => {
    const q = query.trim();
    const items = q ? searchIndex.search(q, 40).results : searchIndex.getAll().slice(0, 40);
    return items.filter((it) => !it.product.is_kit);
  }, [query, searchIndex]);

  const current = (selectedId && searchIndex.getById(selectedId)) || results[0];

  if (!open) return null;

  const p = current?.product;
  const costWithTax = p ? withTax(p.cost, purchaseTaxRate) : 0;
  const margin = p && p.price > 0 ? round2(((p.price - costWithTax) / p.price) * 100) : null;
  const supplier = p?.preferred_supplier_id ? catalog.suppliers.find((s) => s.id === p.preferred_supplier_id)?.name : null;

  const Info = ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div className="rounded-lg border px-3 py-2" style={{ borderColor: 'var(--border)' }}>
      <div className="text-[11px] font-bold uppercase tracking-wide" style={{ color: 'var(--ink-muted)' }}>
        {label}
      </div>
      <div className="text-sm font-bold">{value || '—'}</div>
    </div>
  );

  return createPortal(
    <div
      className="modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-3"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-panel flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden">
        <div className="flex items-start justify-between gap-3 border-b px-5 py-4" style={{ borderColor: 'var(--divider)' }}>
          <div className="min-w-0">
            <h2 className="text-xl font-bold">{title}</h2>
            {reference && (
              <div className="mt-1 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                En la factura: <b style={{ color: 'var(--ink)' }}>{reference}</b>
              </div>
            )}
          </div>
          <button type="button" className="btn" onClick={onClose} aria-label="Cerrar">
            <X size={16} />
          </button>
        </div>

        <div className="grid min-h-0 flex-1 gap-0 md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          {/* Búsqueda y resultados */}
          <div className="flex min-h-0 flex-col border-r" style={{ borderColor: 'var(--divider)' }}>
            <div className="p-3">
              <div className="relative">
                <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2" style={{ color: 'var(--ink-muted)' }} />
                <input
                  autoFocus
                  className="field-input pl-9 text-sm"
                  placeholder="Nombre, SKU, código de barras, marca…"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setSelectedId('');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && current) {
                      e.preventDefault();
                      onPick(current.product.id);
                    }
                  }}
                />
              </div>
            </div>
            <div className="min-h-[260px] flex-1 overflow-y-auto px-3 pb-3">
              {results.length === 0 ? (
                <div className="py-10 text-center text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                  Sin resultados
                </div>
              ) : (
                <div className="space-y-1.5">
                  {results.map((it) => {
                    const active = current?.product.id === it.product.id;
                    return (
                      <button
                        key={it.product.id}
                        type="button"
                        className="flex w-full items-start gap-2 rounded-lg border px-3 py-2 text-left"
                        style={{
                          borderColor: active ? 'var(--brand-blue, var(--border-strong))' : 'var(--border)',
                          backgroundColor: active ? 'var(--surface-muted)' : undefined,
                        }}
                        onClick={() => setSelectedId(it.product.id)}
                        onDoubleClick={() => onPick(it.product.id)}
                      >
                        <Package size={15} className="mt-0.5 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-bold">
                            {it.product.name}
                            {it.brandName ? <span style={{ color: 'var(--ink-muted)' }}> · {it.brandName}</span> : null}
                          </div>
                          <div className="truncate text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                            {it.product.sku ?? 'Sin SKU'} · Stock {formatQty(it.product.stock)} {it.unitAbbr ?? 'und'}
                          </div>
                        </div>
                        <div className="text-sm font-bold tabular-nums">
                          {it.product.price > 0 ? formatMoney(it.product.price) : 'Sin precio'}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Información completa del producto */}
          <div className="min-h-0 overflow-y-auto p-4">
            {!current || !p ? (
              <div className="py-10 text-center text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Busque y seleccione un producto para ver su información
              </div>
            ) : (
              <div className="space-y-3">
                <div>
                  <div className="text-lg font-bold leading-tight">{p.name}</div>
                  {(p.specs || p.description) && (
                    <div className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                      {[p.specs, p.description].filter(Boolean).join(' · ')}
                    </div>
                  )}
                  {!p.active && (
                    <span
                      className="mt-1 inline-flex rounded-full border px-2.5 py-0.5 text-xs font-bold"
                      style={{ backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}
                    >
                      Inactivo
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2 lg:grid-cols-3">
                  <Info label="Marca" value={current.brandName} />
                  <Info label="Categoría" value={current.categoryName} />
                  <Info label="Subcategoría" value={current.subcategoryName} />
                  <Info label="SKU" value={p.sku} />
                  <Info label="Código de barras" value={p.barcode} />
                  <Info label="Unidad" value={current.unitName} />
                  <Info label="Stock actual" value={`${formatQty(p.stock)} ${current.unitAbbr ?? 'und'}`} />
                  <Info label="Stock mínimo" value={formatQty(p.min_stock)} />
                  <Info label="Proveedor preferido" value={supplier} />
                  <Info label="Costo (sin IVA)" value={formatCost(p.cost)} />
                  <Info label="Costo con IVA" value={formatCost(costWithTax)} />
                  <Info label="Precio de venta" value={p.price > 0 ? formatMoney(p.price) : 'Sin precio'} />
                  <Info
                    label="Margen"
                    value={
                      margin === null ? (
                        '—'
                      ) : (
                        <span style={{ color: margin >= 0 ? 'var(--ok-ink)' : 'var(--danger-ink)' }}>{margin}%</span>
                      )
                    }
                  />
                </div>
                {current.presentations.length > 0 && (
                  <div>
                    <div className="mb-1 text-sm font-bold">Presentaciones</div>
                    <div className="space-y-1">
                      {current.presentations.map((pr) => (
                        <div
                          key={pr.id}
                          className="flex justify-between rounded-lg border px-3 py-1.5 text-sm font-semibold"
                          style={{ borderColor: 'var(--border)' }}
                        >
                          <span>
                            {pr.name} = {equivalenceLabel(pr, catalog.units, current.product.base_unit_id)}
                            {pr.barcode ? ` · ${pr.barcode}` : ''}
                          </span>
                          <span className="tabular-nums">{formatMoney(pr.price)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t px-5 py-3" style={{ borderColor: 'var(--divider)' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className="btn btn-primary" disabled={!p} onClick={() => p && onPick(p.id)}>
            <CheckCircle2 size={16} /> Vincular este producto
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
