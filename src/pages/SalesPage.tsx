import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Eye, FileCheck2, Printer, Receipt, RotateCcw, Search, Wallet, X } from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { DetailDrawer, type DrawerSelection } from '@/components/dashboard/DetailDrawer';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { DenominationGrid, countsToBreakdown, emptyDenominationCounts } from '@/components/DenominationGrid';
import { useApp } from '@/context/AppContext';
import { breakdownTotal, planChange } from '@/lib/coinChange';
import { formatMoney, formatQty, round2 } from '@/lib/money';
import {
  fetchSaleDocument,
  fetchSalesHistory,
  logClientAuditEvent,
  processSaleReturn,
} from '@/services/posBackend';
import type { SaleRow } from '@/types/database';
import type { SaleDocument } from '@/types/domain';

type SalesFilterTab = 'all' | 'completed' | 'credit' | 'returned';

export function SalesPage() {
  const {
    ctx,
    activeSession,
    drawer,
    selectedRegister,
    hasPermission,
    addProductToCart,
    openReceipt,
    refreshCatalog,
    refreshCustomers,
    refreshSession,
    notify,
  } = useApp();

  const navigate = useNavigate();
  const [sales, setSales] = useState<SaleRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [statusTab, setStatusTab] = useState<SalesFilterTab>('all');
  const [drawerSelection, setDrawerSelection] = useState<DrawerSelection>(null);

  const [returnDoc, setReturnDoc] = useState<SaleDocument | null>(null);
  const [returnQtys, setReturnQtys] = useState<Record<number, number>>({});
  const [returnReason, setReturnReason] = useState('');
  const [refundMethod, setRefundMethod] = useState<'store_credit' | 'cash' | 'transfer' | 'card'>('store_credit');
  const [refundCounts, setRefundCounts] = useState<Record<string, number>>({});
  const [isVoid, setIsVoid] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const denominations = useMemo(() => ctx?.denominations ?? [], [ctx]);

  const loadSales = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchSalesHistory(120);
      setSales(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSales();
  }, [loadSales]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return sales.filter((s) => {
      if (statusTab === 'completed' && s.status !== 'completed') return false;
      if (statusTab === 'credit' && s.balance_due <= 0) return false;
      if (statusTab === 'returned' && s.status === 'completed') return false;
      if (!q) return true;
      return (
        String(s.folio).includes(q) ||
        s.created_at.toLowerCase().includes(q) ||
        (s.notes ?? '').toLowerCase().includes(q)
      );
    });
  }, [sales, filter, statusTab]);

  const kpiStats = useMemo(() => {
    const valid = filtered.filter((s) => s.status !== 'voided');
    const billedTotal = valid.reduce((acc, s) => acc + s.total, 0);
    const completedCount = filtered.filter((s) => s.status === 'completed').length;
    const avgTicket = valid.length > 0 ? billedTotal / valid.length : 0;
    const creditPending = valid.reduce((acc, s) => acc + s.balance_due, 0);
    const returnedOrVoided = filtered.filter((s) => s.status !== 'completed').length;
    return { billedTotal, completedCount, avgTicket, creditPending, returnedOrVoided };
  }, [filtered]);

  // RF-10: Reimpresión histórica con leyenda COPIA / REIMPRESIÓN sin disparar pulso a CAJA 3.
  const handleReprint = async (saleId: string) => {
    try {
      const doc = await fetchSaleDocument(saleId);
      void logClientAuditEvent('sales.reprint', 'sales', saleId, { folio: doc.sale.folio }, selectedRegister?.id);
      openReceipt({ ...doc, isReprint: true }, false);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const handlePreviewDrawer = async (saleId: string) => {
    try {
      const doc = await fetchSaleDocument(saleId);
      setDrawerSelection({ kind: 'sale', doc });
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const handleOpenReturn = async (saleId: string) => {
    try {
      const doc = await fetchSaleDocument(saleId);
      setReturnDoc(doc);
      const initQtys: Record<number, number> = {};
      for (const item of doc.items) initQtys[item.id] = 0;
      setReturnQtys(initQtys);
      setReturnReason('');
      setRefundMethod(doc.customer ? 'store_credit' : 'transfer');
      setRefundCounts(emptyDenominationCounts(denominations));
      setIsVoid(false);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const returnTotal = useMemo(() => {
    if (!returnDoc) return 0;
    if (isVoid) {
      return round2(
        returnDoc.items.reduce((acc, it) => {
          const rem = it.quantity - it.returned_quantity;
          return acc + (rem > 0 ? (it.total * rem) / it.quantity : 0);
        }, 0),
      );
    }
    return round2(
      returnDoc.items.reduce((acc, it) => {
        const q = returnQtys[it.id] ?? 0;
        return acc + (q > 0 ? (it.total * q) / it.quantity : 0);
      }, 0),
    );
  }, [returnDoc, returnQtys, isVoid]);

  const cashRefundNeeded = useMemo(() => {
    if (!returnDoc || refundMethod !== 'cash') return 0;
    const appliedToDebt = Math.min(returnTotal, returnDoc.sale.balance_due);
    return round2(returnTotal - appliedToDebt);
  }, [returnDoc, refundMethod, returnTotal]);

  const autoFillRefundCoins = () => {
    if (cashRefundNeeded <= 0) return;
    const plan = planChange(cashRefundNeeded, drawer);
    if (!plan.exact) {
      notify('La gaveta actual no tiene combinación exacta para ese reembolso.', 'warn');
      return;
    }
    const next = emptyDenominationCounts(denominations);
    for (const b of plan.exact.breakdown) next[String(b.value)] = b.qty;
    setRefundCounts(next);
  };

  const handleSubmitReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnDoc) return;
    setSubmitting(true);
    try {
      const bd = countsToBreakdown(denominations, refundCounts);
      if (refundMethod === 'cash' && cashRefundNeeded > 0) {
        if (Math.abs(breakdownTotal(bd) - cashRefundNeeded) > 0.004) {
          throw new Error(`El desglose de efectivo debe sumar ${formatMoney(cashRefundNeeded)}`);
        }
      }

      const res = await processSaleReturn({
        sale_id: returnDoc.sale.id,
        session_id: activeSession?.id,
        reason: returnReason,
        refund_method: refundMethod,
        refund_breakdown: refundMethod === 'cash' ? bd : [],
        void: isVoid,
        items: isVoid
          ? undefined
          : Object.entries(returnQtys)
              .filter(([, q]) => q > 0)
              .map(([id, quantity]) => ({ sale_item_id: Number(id), quantity })),
      });

      setReturnDoc(null);
      await Promise.all([loadSales(), refreshCatalog(), refreshCustomers(), refreshSession()]);
      notify(
        `Operación aplicada. Reembolso/nota: ${formatMoney(res.refund)}${res.applied_to_balance > 0 ? ` · Abonado a deuda: ${formatMoney(res.applied_to_balance)}` : ''}`,
        'ok',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Facturas, Reimpresión y Devoluciones</h1>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
            Reimpresión térmica 80 mm con leyenda COPIA / REIMPRESIÓN (sin abrir CAJA 3) y notas de crédito
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PillTabs
            layoutId="sales-status-tabs"
            size="sm"
            value={statusTab}
            onChange={setStatusTab}
            options={[
              { value: 'all', label: 'Todas', count: sales.length },
              { value: 'completed', label: 'Completadas' },
              { value: 'credit', label: 'Con saldo crédito' },
              { value: 'returned', label: 'Devueltas / Anuladas' },
            ]}
          />
          <div className="relative w-56">
            <Search
              size={15}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
              style={{ color: 'var(--ink-subtle)' }}
            />
            <input
              className="field-input pl-9 text-xs"
              placeholder="Buscar folio o fecha..."
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
        </div>
      </div>

      {/* Franja ejecutiva Bento de 4 tarjetas */}
      <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        <BentoCard hero className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium" style={{ color: 'var(--hero-muted)' }}>
              Facturación neta en vista
            </span>
            <Receipt size={15} style={{ color: 'var(--hero-muted)' }} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={kpiStats.billedTotal} format="currency" />
          </div>
          <div className="mt-2 text-[11px] tabular-nums" style={{ color: 'var(--hero-muted)' }}>
            Ticket promedio: {formatMoney(kpiStats.avgTicket)}
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Comprobantes completados</span>
            <FileCheck2 size={15} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={kpiStats.completedCount} format="integer" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            De {filtered.length} comprobante(s) filtrados
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Saldo al crédito pendiente</span>
            <Wallet size={15} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={kpiStats.creditPending} format="currency" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            Vinculado a cuentas de contratistas
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Devoluciones / Anulaciones</span>
            <RotateCcw size={15} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={kpiStats.returnedOrVoided} format="integer" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            Con reingreso automático al Kardex
          </div>
        </BentoCard>
      </div>

      {loading ? (
        <BentoCard largeRadius className="p-8 text-center text-xs">
          <span style={{ color: 'var(--ink-muted)' }}>Cargando historial de comprobantes emitidos...</span>
        </BentoCard>
      ) : error ? (
        <div
          className="rounded-2xl border p-4 text-xs font-medium"
          style={{ backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}
          role="alert"
        >
          No se pudo cargar el historial: {error}
        </div>
      ) : filtered.length === 0 ? (
        <BentoCard largeRadius className="p-8 text-center text-xs">
          <span style={{ color: 'var(--ink-muted)' }}>
            No hay facturas que coincidan con el filtro. Emita una venta en el Punto de Venta para consultarla aquí.
          </span>
        </BentoCard>
      ) : (
        <BentoCard largeRadius className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr className="text-left">
                  <th>Folio</th>
                  <th>Fecha y hora</th>
                  <th>Estado</th>
                  <th className="text-right">Subtotal</th>
                  <th className="text-right">IVA</th>
                  <th className="text-right">Total</th>
                  <th className="text-right">Saldo crédito</th>
                  <th className="text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((s) => {
                  const isOk = s.status === 'completed';
                  const isVoided = s.status === 'voided' || s.status === 'returned';
                  return (
                    <tr key={s.id}>
                      <td>
                        <button
                          type="button"
                          onClick={() => void handlePreviewDrawer(s.id)}
                          className="cursor-pointer border-0 bg-transparent p-0 font-bold tabular-nums hover:underline"
                          style={{ color: 'var(--ink)' }}
                        >
                          #{String(s.folio).padStart(6, '0')}
                        </button>
                        {s.offline && <span className="status-pill ml-1.5">Offline</span>}
                      </td>
                      <td className="tabular-nums">{new Date(s.created_at).toLocaleString('es-NI')}</td>
                      <td>
                        <span
                          className="inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                          style={{
                            backgroundColor: isOk
                              ? 'var(--ok-bg)'
                              : isVoided
                                ? 'var(--danger-bg)'
                                : 'var(--warn-bg)',
                            borderColor: isOk
                              ? 'var(--ok-border)'
                              : isVoided
                                ? 'var(--danger-border)'
                                : 'var(--warn-border)',
                            color: isOk
                              ? 'var(--ok-ink)'
                              : isVoided
                                ? 'var(--danger-ink)'
                                : 'var(--warn-ink)',
                          }}
                        >
                          {s.status === 'completed'
                            ? 'Completada'
                            : s.status === 'partially_returned'
                              ? 'Devuelta parcial'
                              : s.status === 'returned'
                                ? 'Devuelta'
                                : 'Anulada'}
                        </span>
                      </td>
                      <td className="text-right tabular-nums">{formatMoney(s.subtotal - s.discount_total)}</td>
                      <td className="text-right tabular-nums">{formatMoney(s.tax_total)}</td>
                      <td className="text-right font-bold tabular-nums">{formatMoney(s.total)}</td>
                      <td
                        className="text-right font-medium tabular-nums"
                        style={{ color: s.balance_due > 0 ? 'var(--warn-ink)' : 'var(--ink-muted)' }}
                      >
                        {s.balance_due > 0 ? formatMoney(s.balance_due) : '-'}
                      </td>
                      <td className="text-right">
                        <div className="inline-flex gap-1.5">
                          <button
                            type="button"
                            className="btn min-h-0 px-2 py-1 text-xs"
                            onClick={() => void handlePreviewDrawer(s.id)}
                            title="Vista previa del ticket"
                          >
                            <Eye size={13} />
                          </button>
                          <button
                            type="button"
                            className="btn min-h-0 px-2.5 py-1 text-xs"
                            onClick={() => void handleReprint(s.id)}
                          >
                            <Printer size={13} /> Copia 80 mm
                          </button>
                          {hasPermission('sales.return') && s.status !== 'returned' && s.status !== 'voided' && (
                            <button
                              type="button"
                              className="btn min-h-0 px-2.5 py-1 text-xs"
                              onClick={() => void handleOpenReturn(s.id)}
                            >
                              <RotateCcw size={13} /> Devolución
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </BentoCard>
      )}

      {/* Modal de devolución parcial/total, nota de crédito o anulación (RF-09) */}
      {returnDoc && (
        <div
          className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Gestionar devolución o nota de crédito"
        >
          <form
            onSubmit={handleSubmitReturn}
            className="modal-panel flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between border-b px-5 py-3.5" style={{ borderColor: 'var(--divider)' }}>
              <div>
                <h2 className="text-base font-semibold">
                  Devolución / Nota de crédito · Factura #{String(returnDoc.sale.folio).padStart(6, '0')}
                </h2>
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  Reingresa existencias al Kardex y registra saldo a favor o reembolso
                </p>
              </div>
              <button type="button" className="btn min-h-0 p-2" onClick={() => setReturnDoc(null)} aria-label="Cerrar">
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 space-y-3.5 overflow-y-auto p-5 text-xs">
              {hasPermission('sales.void') && (
                <label className="flex cursor-pointer items-center gap-2 font-semibold">
                  <input type="checkbox" checked={isVoid} onChange={(e) => setIsVoid(e.target.checked)} />
                  Anular comprobante completo (devuelve todos los artículos pendientes)
                </label>
              )}

              {!isVoid && (
                <div className="overflow-hidden rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                  <table className="data-table">
                    <thead>
                      <tr className="text-left">
                        <th>Artículo</th>
                        <th className="text-right">Pendiente</th>
                        <th className="text-right">Cant. a devolver</th>
                      </tr>
                    </thead>
                    <tbody>
                      {returnDoc.items.map((it) => {
                        const available = round2(it.quantity - it.returned_quantity);
                        return (
                          <tr key={it.id}>
                            <td className="font-semibold">{it.description}</td>
                            <td className="text-right tabular-nums">{formatQty(available)}</td>
                            <td className="text-right">
                              <input
                                type="number"
                                min={0}
                                max={available}
                                step="0.001"
                                disabled={available <= 0}
                                className="h-8 w-24 rounded-lg border px-2 text-right font-semibold tabular-nums"
                                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
                                value={returnQtys[it.id] ?? 0}
                                onChange={(e) =>
                                  setReturnQtys({
                                    ...returnQtys,
                                    [it.id]: Math.min(available, Math.max(0, Number(e.target.value))),
                                  })
                                }
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-semibold">Motivo obligatorio *</label>
                  <input
                    required
                    className="field-input text-xs"
                    value={returnReason}
                    onChange={(e) => setReturnReason(e.target.value)}
                    placeholder="Ej. Cambio de medida dentro de los 15 días"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold">Destino del saldo ({formatMoney(returnTotal)})</label>
                  <select
                    className="field-input text-xs"
                    value={refundMethod}
                    onChange={(e) => setRefundMethod(e.target.value as typeof refundMethod)}
                  >
                    <option value="store_credit" disabled={!returnDoc.customer}>
                      Nota de crédito / Saldo a favor {returnDoc.customer ? `(${returnDoc.customer.name})` : '(requiere cliente)'}
                    </option>
                    <option value="transfer">Reembolso por transferencia</option>
                    <option value="card">Reversión a tarjeta</option>
                    <option value="cash">Efectivo de gaveta (excepción autorizada)</option>
                  </select>
                </div>
              </div>

              {refundMethod === 'cash' && cashRefundNeeded > 0 && (
                <div className="space-y-2 rounded-xl border p-3" style={{ borderColor: 'var(--divider)' }}>
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">Piezas que salen de gaveta ({formatMoney(cashRefundNeeded)})</span>
                    <button type="button" className="font-semibold underline" onClick={autoFillRefundCoins}>
                      Calcular óptimo de gaveta
                    </button>
                  </div>
                  <DenominationGrid
                    denominations={denominations}
                    counts={refundCounts}
                    onChange={setRefundCounts}
                    availableInDrawer={drawer}
                    compact
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t px-5 py-3.5 text-xs" style={{ borderColor: 'var(--divider)' }}>
              <span className="font-bold tabular-nums">Total devolución: {formatMoney(returnTotal)}</span>
              <div className="flex gap-2">
                <button type="button" className="btn text-xs" onClick={() => setReturnDoc(null)}>
                  Cancelar
                </button>
                <button type="submit" disabled={submitting || returnTotal <= 0} className="btn btn-primary text-xs">
                  {submitting ? 'Procesando...' : 'Aplicar devolución'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      <DetailDrawer
        selection={drawerSelection}
        onClose={() => setDrawerSelection(null)}
        onReprintSale={(doc) => {
          void logClientAuditEvent('sales.reprint', 'sales', doc.sale.id, { folio: doc.sale.folio }, selectedRegister?.id);
          openReceipt({ ...doc, isReprint: true }, false);
        }}
        onSellProduct={(productId) => {
          if (addProductToCart(productId, null, 1)) {
            setDrawerSelection(null);
            navigate('/pos');
          }
        }}
        onGoToPurchases={() => {
          setDrawerSelection(null);
          navigate('/purchases');
        }}
        onGoToCustomers={() => {
          setDrawerSelection(null);
          navigate('/customers');
        }}
        onOpenCustomerFromSale={() => {
          setDrawerSelection(null);
          navigate('/customers');
        }}
      />
    </BentoGrid>
  );
}
