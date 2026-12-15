import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUpRight,
  MapPin,
  Package,
  Printer,
  ShoppingCart,
  Truck,
  User,
  X,
} from 'lucide-react';
import { ReceiptPaper } from '@/components/ReceiptModal';
import { formatMoney, formatQty } from '@/lib/money';
import { computeMarginFromPrice } from '@/lib/pricing';
import type { CatalogItem } from '@/lib/search';
import type { CustomerRow, SaleRow } from '@/types/database';
import type { SaleDocument } from '@/types/domain';

export type DrawerSelection =
  | { kind: 'sale'; doc: SaleDocument }
  | {
      kind: 'product';
      item: CatalogItem;
      supplierName: string | null;
      soldUnitsInPeriod: number;
      revenueInPeriod: number;
      profitInPeriod: number;
    }
  | {
      kind: 'customer';
      customer: CustomerRow;
      creditSales: SaleRow[];
    }
  | null;

interface DetailDrawerProps {
  selection: DrawerSelection;
  onClose: () => void;
  onReprintSale: (doc: SaleDocument) => void;
  onSellProduct: (productId: string) => void;
  onGoToPurchases: () => void;
  onGoToCustomers: () => void;
  onOpenCustomerFromSale: (customerId: string) => void;
}

export function DetailDrawer({
  selection,
  onClose,
  onReprintSale,
  onSellProduct,
  onGoToPurchases,
  onGoToCustomers,
  onOpenCustomerFromSale,
}: DetailDrawerProps) {
  const open = Boolean(selection);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <AnimatePresence>
        {selection && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="no-print modal-backdrop fixed inset-0 z-50"
              />
            </Dialog.Overlay>

            <Dialog.Content asChild>
              <motion.aside
                initial={{ x: '100%' }}
                animate={{ x: 0 }}
                exit={{ x: '100%' }}
                transition={{ type: 'spring', stiffness: 380, damping: 36 }}
                className="no-print fixed top-0 right-0 z-50 flex h-full w-full max-w-lg flex-col border-l focus:outline-none"
                style={{
                  backgroundColor: 'var(--surface)',
                  borderColor: 'var(--border)',
                  boxShadow: 'var(--shadow-lg)',
                }}
              >
                <div
                  className="flex items-center justify-between border-b px-5 py-4"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <div>
                    <Dialog.Title className="text-base font-semibold">
                      {selection.kind === 'sale'
                        ? `Comprobante #${String(selection.doc.sale.folio).padStart(6, '0')}`
                        : selection.kind === 'product'
                          ? selection.item.product.name
                          : selection.customer.name}
                    </Dialog.Title>
                    <Dialog.Description className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                      {selection.kind === 'sale'
                        ? `${new Date(selection.doc.sale.created_at).toLocaleString('es-NI')} · ${selection.doc.register.name}`
                        : selection.kind === 'product'
                          ? [selection.item.brandName, selection.item.categoryName, selection.item.subcategoryName]
                              .filter(Boolean)
                              .join(' · ') || 'Ficha operativa de inventario'
                          : 'Resumen crediticio y estado de cuenta'}
                    </Dialog.Description>
                  </div>

                  <Dialog.Close asChild>
                    <button type="button" className="btn btn-ghost min-h-0 p-2" aria-label="Cerrar panel lateral">
                      <X size={16} />
                    </button>
                  </Dialog.Close>
                </div>

                <div className="flex-1 space-y-5 overflow-y-auto p-5 text-xs">
                  {selection.kind === 'sale' && (
                    <>
                      <div className="grid grid-cols-2 gap-3">
                        <div
                          className="rounded-xl border p-3 tabular-nums"
                          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                        >
                          <div style={{ color: 'var(--ink-muted)' }}>Total facturado</div>
                          <div className="mt-0.5 text-lg font-bold">{formatMoney(selection.doc.sale.total)}</div>
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            Utilidad: {formatMoney(selection.doc.sale.profit_total)}
                          </div>
                        </div>

                        <div
                          className="rounded-xl border p-3"
                          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                        >
                          <div style={{ color: 'var(--ink-muted)' }}>Cliente / Cajero</div>
                          {selection.doc.customer ? (
                            <button
                              type="button"
                              className="mt-0.5 inline-flex items-center gap-1 font-semibold hover:underline"
                              onClick={() => onOpenCustomerFromSale(selection.doc.customer!.id)}
                            >
                              <span>{selection.doc.customer.name}</span>
                              <ArrowUpRight size={12} />
                            </button>
                          ) : (
                            <div className="mt-0.5 font-semibold">Consumidor final</div>
                          )}
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            Atendió: {selection.doc.cashier_name}
                          </div>
                        </div>
                      </div>

                      <div
                        className="rounded-2xl border p-4"
                        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                      >
                        <div className="mb-2 text-[11px] font-semibold" style={{ color: 'var(--ink-muted)' }}>
                          Vista previa ticket térmico 80 mm (3nStar RPT004)
                        </div>
                        <div className="mx-auto w-fit rounded bg-white shadow-sm">
                          <ReceiptPaper doc={{ ...selection.doc, isReprint: true }} />
                        </div>
                      </div>
                    </>
                  )}

                  {selection.kind === 'product' && (() => {
                    const p = selection.item.product;
                    const snap = computeMarginFromPrice(p.cost, p.price, p.is_taxable, p.tax_rate);
                    const loc = [
                      p.aisle ? `Pasillo ${p.aisle}` : null,
                      p.shelf ? `Estante ${p.shelf}` : null,
                      p.bin ? `Gaveta ${p.bin}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ');
                    const isCritical = !p.is_kit && p.stock <= p.min_stock;

                    return (
                      <>
                        <div className="grid grid-cols-2 gap-3 tabular-nums">
                          <div
                            className="rounded-xl border p-3.5"
                            style={{
                              borderColor: isCritical ? 'var(--warn-border)' : 'var(--border)',
                              backgroundColor: isCritical ? 'var(--warn-bg)' : 'var(--surface-muted)',
                              color: isCritical ? 'var(--warn-ink)' : 'var(--ink)',
                            }}
                          >
                            <div className="text-[11px] opacity-80">Existencia disponible</div>
                            <div className="mt-0.5 text-lg font-bold">
                              {p.is_kit
                                ? 'Kit comercial'
                                : `${formatQty(p.stock)} ${selection.item.unitAbbr ?? 'und'}`}
                            </div>
                            {!p.is_kit && (
                              <div className="text-[11px] opacity-80">
                                Stock mínimo: {formatQty(p.min_stock)} · Reorden: {formatQty(p.reorder_qty)}
                              </div>
                            )}
                          </div>

                          <div
                            className="rounded-xl border p-3.5"
                            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                          >
                            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              Precio público {p.is_taxable ? `(IVA ${p.tax_rate}%)` : '(Exento)'}
                            </div>
                            <div className="mt-0.5 text-lg font-bold">{formatMoney(snap.finalPrice)}</div>
                            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              Costo: {formatMoney(p.cost)} · Margen: {snap.marginPct}%
                            </div>
                          </div>
                        </div>

                        <div className="rounded-xl border p-3.5 space-y-2" style={{ borderColor: 'var(--border)' }}>
                          <div className="font-semibold">Desempeño en el período filtrado</div>
                          <div className="grid grid-cols-3 gap-2 tabular-nums">
                            <div>
                              <div style={{ color: 'var(--ink-muted)' }}>Unidades</div>
                              <div className="text-sm font-bold">{formatQty(selection.soldUnitsInPeriod)}</div>
                            </div>
                            <div>
                              <div style={{ color: 'var(--ink-muted)' }}>Ingresos s/IVA</div>
                              <div className="text-sm font-bold">{formatMoney(selection.revenueInPeriod)}</div>
                            </div>
                            <div>
                              <div style={{ color: 'var(--ink-muted)' }}>Utilidad bruta</div>
                              <div className="text-sm font-bold">{formatMoney(selection.profitInPeriod)}</div>
                            </div>
                          </div>
                        </div>

                        <div className="rounded-xl border p-3.5 space-y-1.5" style={{ borderColor: 'var(--border)' }}>
                          <div className="flex items-center gap-1.5 font-semibold">
                            <Package size={14} /> Datos logísticos
                          </div>
                          <div style={{ color: 'var(--ink-muted)' }}>
                            SKU: <strong style={{ color: 'var(--ink)' }}>{p.sku ?? 'Sin SKU'}</strong> · Código:{' '}
                            <strong className="font-mono" style={{ color: 'var(--ink)' }}>
                              {p.barcode ?? 'Granel'}
                            </strong>
                          </div>
                          {loc && (
                            <div className="flex items-center gap-1" style={{ color: 'var(--ink-muted)' }}>
                              <MapPin size={12} /> {loc}
                            </div>
                          )}
                          <div style={{ color: 'var(--ink-muted)' }}>
                            Proveedor habitual:{' '}
                            <strong style={{ color: 'var(--ink)' }}>
                              {selection.supplierName ?? 'Sin asignar'}
                            </strong>
                          </div>
                          {selection.item.presentations.length > 0 && (
                            <div className="pt-1">
                              <div className="font-medium">Presentaciones vinculadas:</div>
                              <div className="mt-1 flex flex-wrap gap-1.5">
                                {selection.item.presentations.map((pr) => (
                                  <span key={pr.id} className="status-pill tabular-nums">
                                    {pr.name} (x{pr.factor}) · {formatMoney(pr.price)}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      </>
                    );
                  })()}

                  {selection.kind === 'customer' && (
                    <>
                      <div className="grid grid-cols-2 gap-3 tabular-nums">
                        <div
                          className="rounded-xl border p-3.5"
                          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                        >
                          <div style={{ color: 'var(--ink-muted)' }}>Saldo pendiente</div>
                          <div className="mt-0.5 text-lg font-bold">{formatMoney(selection.customer.balance)}</div>
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            Plazo: {selection.customer.credit_days} días
                          </div>
                        </div>

                        <div
                          className="rounded-xl border p-3.5"
                          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                        >
                          <div style={{ color: 'var(--ink-muted)' }}>Cupo disponible</div>
                          <div className="mt-0.5 text-lg font-bold">
                            {formatMoney(
                              Math.max(0, selection.customer.credit_limit - selection.customer.balance),
                            )}
                          </div>
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            Límite: {formatMoney(selection.customer.credit_limit)}
                          </div>
                        </div>
                      </div>

                      <div className="rounded-xl border p-3.5 space-y-1" style={{ borderColor: 'var(--border)' }}>
                        <div className="flex items-center gap-1.5 font-semibold">
                          <User size={14} /> Contacto
                        </div>
                        <div style={{ color: 'var(--ink-muted)' }}>
                          RUC / Cédula: {selection.customer.tax_id ?? 'No registrado'}
                        </div>
                        <div style={{ color: 'var(--ink-muted)' }}>
                          Teléfono: {selection.customer.phone ?? 'No registrado'}
                        </div>
                        {selection.customer.store_credit > 0 && (
                          <div className="font-semibold" style={{ color: 'var(--ok-ink)' }}>
                            Saldo a favor (Nota de crédito): {formatMoney(selection.customer.store_credit)}
                          </div>
                        )}
                      </div>

                      <div className="space-y-2">
                        <div className="font-semibold">
                          Facturas al crédito ({selection.creditSales.length})
                        </div>
                        {selection.creditSales.length === 0 ? (
                          <p style={{ color: 'var(--ink-muted)' }}>Sin facturas al crédito registradas.</p>
                        ) : (
                          <div className="overflow-hidden rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                            <table className="data-table">
                              <thead>
                                <tr className="text-left">
                                  <th>Folio</th>
                                  <th>Vence</th>
                                  <th className="text-right">Pendiente</th>
                                </tr>
                              </thead>
                              <tbody>
                                {selection.creditSales.slice(0, 12).map((s) => {
                                  const overdue = s.balance_due > 0 && s.due_date && s.due_date < today;
                                  return (
                                    <tr key={s.id}>
                                      <td className="font-semibold tabular-nums">
                                        #{String(s.folio).padStart(6, '0')}
                                      </td>
                                      <td style={{ color: overdue ? 'var(--danger-ink)' : undefined }}>
                                        {s.due_date ?? '-'}
                                        {overdue ? ' · Vencida' : ''}
                                      </td>
                                      <td className="text-right font-semibold tabular-nums">
                                        {formatMoney(s.balance_due)}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>

                <div
                  className="flex items-center justify-end gap-2 border-t px-5 py-3.5"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                >
                  <button type="button" className="btn text-xs" onClick={onClose}>
                    Cerrar
                  </button>

                  {selection.kind === 'sale' && (
                    <button
                      type="button"
                      className="btn btn-primary text-xs"
                      onClick={() => onReprintSale(selection.doc)}
                    >
                      <Printer size={14} /> Reimprimir copia 80 mm
                    </button>
                  )}

                  {selection.kind === 'product' && (
                    <>
                      {!selection.item.product.is_kit && (
                        <button type="button" className="btn text-xs" onClick={onGoToPurchases}>
                          <Truck size={14} /> Reponer stock
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={
                          !selection.item.product.is_kit && selection.item.product.stock <= 0
                        }
                        className="btn btn-charge text-xs"
                        onClick={() => onSellProduct(selection.item.product.id)}
                      >
                        <ShoppingCart size={14} /> Vender en POS
                      </button>
                    </>
                  )}

                  {selection.kind === 'customer' && (
                    <button type="button" className="btn btn-primary text-xs" onClick={onGoToCustomers}>
                      Gestionar abonos
                    </button>
                  )}
                </div>
              </motion.aside>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
