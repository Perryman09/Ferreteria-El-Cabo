import { useEffect, useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, DollarSign, Edit3, Eye, MapPin, Settings2, ShoppingCart, Truck, X } from 'lucide-react';
import { formatMoney, formatQty } from '@/lib/money';
import { computeMarginFromPrice } from '@/lib/pricing';
import type { CatalogItem } from '@/lib/search';
import { adjustInventoryStock } from '@/services/posBackend';
import type { ProductRow } from '@/types/database';
import { toErrorMessage } from '@/services/syncEngine';
import { useApp } from '@/context/AppContext';
import { equivalenceLabel } from '@/lib/presentationUnit';

/** IVA del precio de compra (Nicaragua 15 %). Regla: el costo de compra SÍ incluye IVA; la venta NO lleva IVA. */
export const PURCHASE_TAX_RATE = 15;

/** Costo de compra con IVA (misma fórmula en la tabla de Productos y en la ficha de detalle). */
export function purchaseCostWithTax(p: Pick<ProductRow, 'cost'>): number {
  const cost = Number.isFinite(p.cost) ? Math.max(0, p.cost) : 0;
  return Math.round(cost * (1 + PURCHASE_TAX_RATE / 100) * 100) / 100;
}

/**
 * Margen real del producto con sus datos actuales: (precio de venta sin IVA − costo con IVA) / precio.
 * Nunca devuelve NaN ni Infinity (sin precio → 0 %).
 */
export function productMarginSnapshot(p: Pick<ProductRow, 'cost' | 'price' | 'is_taxable' | 'tax_rate'>) {
  const snap = computeMarginFromPrice(purchaseCostWithTax(p), p.price, p.is_taxable, p.tax_rate);
  return {
    ...snap,
    /** false = costo desconocido (0): el margen no se muestra («Sin costo»). */
    hasCost: (Number(p.cost) || 0) > 0,
    marginPct: Number.isFinite(snap.marginPct) ? snap.marginPct : 0,
    netProfit: Number.isFinite(snap.netProfit) ? snap.netProfit : 0,
  };
}

interface ProductDetailModalProps {
  item: CatalogItem | null;
  supplierName: string | null;
  canEdit: boolean;
  canAdjust: boolean;
  canViewCost: boolean;
  canSell: boolean;
  /** Abre el panel de ajuste de existencias al mostrarse el modal. */
  startWithAdjust?: boolean;
  onClose: () => void;
  onEdit: (item: CatalogItem) => void;
  /** Botón «Editar precio» (abre la edición rápida de precios). */
  onEditPrice?: (item: CatalogItem) => void;
  onSell: (item: CatalogItem) => void;
  /** Se invoca tras registrar un ajuste (refrescar catálogo y notificar). */
  onAdjusted: (message: string) => Promise<void> | void;
  /** Botón «Ver producto» (abre la ficha en el catálogo). */
  onViewProduct?: (item: CatalogItem) => void;
  /** Botón «Comprar» (abre una nueva compra con el producto precargado). */
  onPurchase?: (item: CatalogItem) => void;
  /** Contenido adicional al inicio del cuerpo (p. ej. rendimiento en el período). */
  extraContent?: React.ReactNode;
}

function DataCell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border p-3" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface)' }}>
      <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--ink-muted)' }}>
        {label}
      </div>
      <div className="mt-1 text-base font-semibold break-words">{children}</div>
    </div>
  );
}

export function ProductDetailModal({
  item,
  supplierName,
  canEdit,
  canAdjust,
  canViewCost,
  canSell,
  startWithAdjust = false,
  onClose,
  onEdit,
  onEditPrice,
  onSell,
  onAdjusted,
  onViewProduct,
  onPurchase,
  extraContent,
}: ProductDetailModalProps) {
  const { catalog } = useApp();
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [direction, setDirection] = useState<'in' | 'out'>('in');
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const productId = item?.product.id ?? null;

  useEffect(() => {
    setAdjustOpen(startWithAdjust && canAdjust);
    setDirection('in');
    setQty('');
    setReason('');
    setError(null);
  }, [productId, startWithAdjust, canAdjust]);

  useEffect(() => {
    if (!item) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [item, onClose]);

  if (!item) return null;

  const p = item.product;
  const snap1 = productMarginSnapshot(p);
  const loc = [p.aisle, p.shelf, p.bin].filter(Boolean).join('-');
  const isOut = !p.is_kit && p.stock <= 0;
  const isLow = !p.is_kit && p.stock > 0 && p.min_stock > 0 && p.stock <= p.min_stock;
  const allowsDecimal = item.unitAllowsDecimal;
  const canAdjustThis = canAdjust && !p.is_kit;
  const canSellThis = canSell && p.active;

  const handleAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const amount = Number(qty);
    if (!Number.isFinite(amount) || amount <= 0) {
      setError('Ingrese una cantidad mayor a cero.');
      return;
    }
    if (!allowsDecimal && !Number.isInteger(amount)) {
      setError(`La unidad ${item.unitAbbr ?? ''} no admite decimales.`);
      return;
    }
    if (!reason.trim()) {
      setError('El motivo es obligatorio.');
      return;
    }
    setBusy(true);
    try {
      await adjustInventoryStock(p.id, amount, direction === 'in' ? 'adjustment_in' : 'adjustment_out', reason.trim());
      await onAdjusted(
        `${direction === 'in' ? 'Entrada' : 'Salida'} de ${formatQty(amount)} ${item.unitAbbr ?? ''} registrada para "${p.name}".`,
      );
      setQty('');
      setReason('');
      setAdjustOpen(false);
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const stockColor = isOut ? 'var(--danger-ink)' : isLow ? 'var(--warn-ink)' : 'var(--ok-ink)';

  return (
    <div
      className="no-print modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-3"
      role="dialog"
      aria-modal="true"
      aria-label={`Detalle de ${p.name}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-panel flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden">
        <div
          className="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4"
          style={{ borderColor: 'var(--divider)' }}
        >
          <div className="min-w-0">
            <h2 className="text-2xl font-bold leading-tight">
              {p.name}
              {!p.active ? ' (Inactivo)' : ''}
            </h2>
            <p className="mt-1 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
              {[item.brandName, item.categoryName, item.subcategoryName].filter(Boolean).join(' · ') || 'Sin clasificar'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onViewProduct && (
              <button type="button" className="btn" onClick={() => onViewProduct(item)}>
                <Eye size={16} /> Ver producto
              </button>
            )}
            {onPurchase && (
              <button type="button" className="btn btn-primary" onClick={() => onPurchase(item)}>
                <Truck size={16} /> Comprar
              </button>
            )}
            {canSellThis && (
              <button type="button" className="btn btn-primary" onClick={() => onSell(item)}>
                <ShoppingCart size={16} /> Vender producto
              </button>
            )}
            {canEdit && (
              <button type="button" className="btn" onClick={() => onEdit(item)}>
                <Edit3 size={16} /> Editar Producto
              </button>
            )}
            {canEdit && onEditPrice && !item.product.is_kit && (
              <button type="button" className="btn" onClick={() => onEditPrice(item)}>
                <DollarSign size={16} /> Editar precio
              </button>
            )}
            {canAdjustThis && (
              <button type="button" className="btn" onClick={() => setAdjustOpen((v) => !v)} aria-expanded={adjustOpen}>
                <Settings2 size={16} /> Ajustar Existencias
              </button>
            )}
            <button type="button" className="btn" onClick={onClose} aria-label="Cerrar detalle">
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {extraContent}
          {adjustOpen && canAdjustThis && (
            <form
              onSubmit={handleAdjust}
              className="rounded-xl border p-4"
              style={{ borderColor: 'var(--accent)', backgroundColor: 'var(--surface-muted)' }}
            >
              <div className="mb-3 text-base font-bold">
                Ajustar existencias · Stock actual: {formatQty(p.stock)} {item.unitAbbr ?? ''}
              </div>
              <div className="grid gap-3 md:grid-cols-12">
                <div className="grid grid-cols-2 gap-2 md:col-span-5">
                  <button
                    type="button"
                    className={`btn text-base ${direction === 'in' ? 'btn-primary' : ''}`}
                    onClick={() => setDirection('in')}
                    aria-pressed={direction === 'in'}
                  >
                    <ArrowDownToLine size={18} /> Entrada de inventario
                  </button>
                  <button
                    type="button"
                    className={`btn text-base ${direction === 'out' ? 'btn-primary' : ''}`}
                    onClick={() => setDirection('out')}
                    aria-pressed={direction === 'out'}
                  >
                    <ArrowUpFromLine size={18} /> Salida de inventario
                  </button>
                </div>
                <div className="md:col-span-2">
                  <label className="mb-1 block text-sm font-semibold">
                    Cantidad ({item.unitAbbr ?? 'und'}) *
                  </label>
                  <input
                    required
                    type="number"
                    min={allowsDecimal ? 0.001 : 1}
                    step={allowsDecimal ? '0.001' : '1'}
                    className="field-input"
                    value={qty}
                    onChange={(e) => setQty(e.target.value)}
                  />
                  <p className="mt-1 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                    {allowsDecimal ? 'Admite decimales' : 'Solo cantidades enteras'}
                  </p>
                </div>
                <div className="md:col-span-5">
                  <label className="mb-1 block text-sm font-semibold">Motivo *</label>
                  <input
                    required
                    className="field-input"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Ej. Conteo físico, mercadería dañada, devolución a proveedor"
                  />
                </div>
              </div>
              {error && (
                <div
                  className="mt-3 rounded border px-3 py-2 text-sm font-semibold"
                  style={{ backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}
                  role="alert"
                >
                  {error}
                </div>
              )}
              <div className="mt-3 flex justify-end gap-2">
                <button type="button" className="btn" onClick={() => setAdjustOpen(false)}>
                  Cancelar
                </button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  {busy ? 'Registrando...' : direction === 'in' ? 'Registrar entrada' : 'Registrar salida'}
                </button>
              </div>
            </form>
          )}

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <DataCell label="Código de barras">{p.barcode ?? 'Granel / sin código'}</DataCell>
            <DataCell label="SKU">{p.sku ?? 'Sin SKU'}</DataCell>
            <DataCell label="Marca">{item.brandName ?? '—'}</DataCell>
            <DataCell label="Categoría">{item.categoryName ?? '—'}</DataCell>
            <DataCell label="Subcategoría">{item.subcategoryName ?? '—'}</DataCell>
            <DataCell label="Unidad">
              {item.unitName ?? '—'} {item.unitAbbr ? `(${item.unitAbbr})` : ''}
              <div className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                {allowsDecimal ? 'Admite decimales' : 'Solo enteros'}
              </div>
            </DataCell>
            <DataCell label="Existencia actual">
              {p.is_kit ? (
                'Kit / combo'
              ) : (
                <span style={{ color: stockColor }} className="text-xl font-bold tabular-nums">
                  {formatQty(p.stock)} {item.unitAbbr ?? 'und'}
                </span>
              )}
              {!p.is_kit && (
                <div className="text-xs font-semibold" style={{ color: stockColor }}>
                  {isOut ? 'Agotado' : isLow ? 'En punto de reorden' : 'Óptimo'}
                </div>
              )}
            </DataCell>
            <DataCell label="Stock mínimo">{formatQty(p.min_stock)}</DataCell>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            {[
              { label: 'Precio de venta', exTax: p.price, snap: snap1 },
              ...((p.price2 ?? 0) > 0 ? [{ label: 'Precio 2', exTax: p.price2, snap: productMarginSnapshot({ ...p, price: p.price2 }) }] : []),
              ...((p.price3 ?? 0) > 0 ? [{ label: 'Precio 3', exTax: p.price3, snap: productMarginSnapshot({ ...p, price: p.price3 }) }] : []),
            ].map((pr) => (
              <div
                key={pr.label}
                className="rounded-xl border p-4"
                style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}
              >
                <div className="text-sm font-bold uppercase tracking-wide" style={{ color: 'var(--ink-muted)' }}>
                  {pr.label}
                </div>
                <div className="mt-1 text-3xl font-bold tabular-nums">{formatMoney(pr.snap.finalPrice)}</div>
                {canViewCost && pr.exTax > 0 && !snap1.hasCost ? (
                  <div className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    Margen — · Sin costo registrado
                  </div>
                ) : canViewCost && pr.exTax > 0 ? (
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-sm font-semibold tabular-nums">
                    <span
                      className="inline-flex rounded-full border px-2 py-0.5 font-bold"
                      style={{
                        backgroundColor: pr.snap.marginPct >= 0 ? 'var(--ok-bg)' : 'var(--danger-bg)',
                        borderColor: pr.snap.marginPct >= 0 ? 'var(--ok-border)' : 'var(--danger-border)',
                        color: pr.snap.marginPct >= 0 ? 'var(--ok-ink)' : 'var(--danger-ink)',
                      }}
                    >
                      Margen {pr.snap.marginPct.toFixed(1)}%
                    </span>
                    <span style={{ color: pr.snap.netProfit >= 0 ? 'var(--ok-ink)' : 'var(--danger-ink)' }}>
                      Ganancia {formatMoney(pr.snap.netProfit)} por unidad
                    </span>
                  </div>
                ) : (
                  <div className="text-sm font-medium tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                    {canViewCost ? 'Sin precio de venta: margen 0 %' : 'Precio final (sin IVA)'}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {canViewCost && (
              <DataCell label="Precio de Compra (con IVA)">
                <span className="font-bold tabular-nums">{snap1.hasCost ? formatMoney(purchaseCostWithTax(p)) : 'Sin costo'}</span>
                <div className="text-xs font-medium tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  Sin IVA: {formatMoney(p.cost)}
                </div>
              </DataCell>
            )}
            <DataCell label="Proveedor habitual">{supplierName ?? '—'}</DataCell>
            <DataCell label="Ubicación">
              {loc ? (
                <span className="inline-flex items-center gap-1">
                  <MapPin size={14} /> {loc}
                </span>
              ) : (
                '—'
              )}
            </DataCell>
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            <DataCell label="Descripción">{p.description ?? 'Sin descripción'}</DataCell>
            <DataCell label="Especificación técnica">{p.specs ?? '—'}</DataCell>
          </div>

          {(item.presentations.length > 0 || item.aliases.length > 0) && (
            <div className="grid gap-3 lg:grid-cols-2">
              {item.presentations.length > 0 && (
                <DataCell label="Presentaciones de venta">
                  <div className="flex flex-wrap gap-1.5">
                    {item.presentations.map((pr) => (
                      <span key={pr.id} className="status-pill tabular-nums">
                        {pr.name} = {equivalenceLabel(pr, catalog.units, p.base_unit_id)} · {formatMoney(pr.price)}
                      </span>
                    ))}
                  </div>
                </DataCell>
              )}
              {item.aliases.length > 0 && (
                <DataCell label="Sinónimos / jerga">
                  <div className="flex flex-wrap gap-1.5">
                    {item.aliases.map((a) => (
                      <span key={a.id} className="status-pill">
                        {a.alias}
                      </span>
                    ))}
                  </div>
                </DataCell>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
