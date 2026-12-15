import { useCallback, useEffect, useMemo, useState } from 'react';
import { Printer, RotateCcw, Search, X } from 'lucide-react';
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

export function SalesPage() {
  const {
    ctx,
    activeSession,
    drawer,
    selectedRegister,
    hasPermission,
    openReceipt,
    refreshCatalog,
    refreshCustomers,
    refreshSession,
    notify,
  } = useApp();

  const [sales, setSales] = useState<SaleRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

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
    if (!q) return sales;
    return sales.filter(
      (s) =>
        String(s.folio).includes(q) ||
        s.created_at.toLowerCase().includes(q) ||
        (s.notes ?? '').toLowerCase().includes(q),
    );
  }, [sales, filter]);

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
    <div className="mx-auto max-w-6xl space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3" style={{ borderColor: 'var(--divider)' }}>
        <div>
          <h1 className="text-xl font-bold">Facturas Históricas, Reimpresión y Devoluciones</h1>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Reimpresión térmica con leyenda COPIA / REIMPRESIÓN (sin abrir CAJA 3) y notas de crédito / devoluciones
          </p>
        </div>
        <div className="relative w-64">
          <Search
            size={15}
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"
            style={{ color: 'var(--ink-muted)' }}
          />
          <input
            className="field-input pl-8 text-xs"
            placeholder="Buscar por folio o fecha..."
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
      </div>

      {loading ? (
        <div className="rounded border p-6 text-sm" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
          Cargando historial de comprobantes emitidos...
        </div>
      ) : error ? (
        <div
          className="rounded border p-4 text-sm"
          style={{ backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}
          role="alert"
        >
          No se pudo cargar el historial: {error}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded border p-6 text-sm" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
          No hay facturas que coincidan con el filtro. Emita una venta en el Punto de Venta para verla aquí.
        </div>
      ) : (
        <div className="overflow-x-auto rounded border" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                <th className="p-2.5">Folio</th>
                <th className="p-2.5">Fecha y hora</th>
                <th className="p-2.5">Estado</th>
                <th className="p-2.5 text-right">Subtotal</th>
                <th className="p-2.5 text-right">IVA</th>
                <th className="p-2.5 text-right">Total</th>
                <th className="p-2.5 text-right">Saldo crédito</th>
                <th className="p-2.5 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
              {filtered.map((s) => (
                <tr key={s.id}>
                  <td className="p-2.5 font-bold">
                    #{String(s.folio).padStart(6, '0')}
                    {s.offline ? ' (Offline)' : ''}
                  </td>
                  <td className="p-2.5">{new Date(s.created_at).toLocaleString('es-NI')}</td>
                  <td className="p-2.5 font-semibold">
                    {s.status === 'completed'
                      ? 'Completada'
                      : s.status === 'partially_returned'
                        ? 'Devuelta parcial'
                        : s.status === 'returned'
                          ? 'Devuelta'
                          : 'Anulada'}
                  </td>
                  <td className="p-2.5 text-right">{formatMoney(s.subtotal - s.discount_total)}</td>
                  <td className="p-2.5 text-right">{formatMoney(s.tax_total)}</td>
                  <td className="p-2.5 text-right font-bold">{formatMoney(s.total)}</td>
                  <td className="p-2.5 text-right">{s.balance_due > 0 ? formatMoney(s.balance_due) : '-'}</td>
                  <td className="p-2.5 text-right">
                    <div className="inline-flex gap-1.5">
                      <button
                        type="button"
                        className="btn py-1 px-2 text-xs"
                        onClick={() => void handleReprint(s.id)}
                      >
                        <Printer size={13} /> Copia 80 mm
                      </button>
                      {hasPermission('sales.return') && s.status !== 'returned' && s.status !== 'voided' && (
                        <button
                          type="button"
                          className="btn py-1 px-2 text-xs"
                          onClick={() => void handleOpenReturn(s.id)}
                        >
                          <RotateCcw size={13} /> Devolución
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Modal de devolución parcial/total, nota de crédito o anulación (RF-09) */}
      {returnDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(15, 15, 15, 0.65)' }}
          role="dialog"
          aria-modal="true"
          aria-label="Gestionar devolución o nota de crédito"
        >
          <form
            onSubmit={handleSubmitReturn}
            className="flex max-h-[92vh] w-full max-w-2xl flex-col rounded border"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <div className="flex items-center justify-between border-b px-4 py-3" style={{ borderColor: 'var(--divider)' }}>
              <div>
                <h2 className="text-base font-bold">
                  Devolución / Nota de crédito · Factura #{String(returnDoc.sale.folio).padStart(6, '0')}
                </h2>
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  Reingresa existencias al Kardex y registra saldo a favor o reembolso
                </p>
              </div>
              <button type="button" className="btn" onClick={() => setReturnDoc(null)} aria-label="Cerrar">
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
              {hasPermission('sales.void') && (
                <label className="flex items-center gap-2 font-semibold">
                  <input type="checkbox" checked={isVoid} onChange={(e) => setIsVoid(e.target.checked)} />
                  Anular comprobante completo (devuelve todos los artículos pendientes)
                </label>
              )}

              {!isVoid && (
                <table className="w-full border-collapse">
                  <thead>
                    <tr className="border-b text-left" style={{ borderColor: 'var(--divider)' }}>
                      <th className="py-1.5">Artículo</th>
                      <th className="py-1.5 text-right">Pendiente</th>
                      <th className="py-1.5 text-right">Cant. a devolver</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                    {returnDoc.items.map((it) => {
                      const available = round2(it.quantity - it.returned_quantity);
                      return (
                        <tr key={it.id}>
                          <td className="py-1.5 font-semibold">{it.description}</td>
                          <td className="py-1.5 text-right">{formatQty(available)}</td>
                          <td className="py-1.5 text-right">
                            <input
                              type="number"
                              min={0}
                              max={available}
                              step="0.001"
                              disabled={available <= 0}
                              className="h-8 w-24 rounded border px-2 text-right font-semibold"
                              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
                              value={returnQtys[it.id] ?? 0}
                              onChange={(e) =>
                                setReturnQtys({ ...returnQtys, [it.id]: Math.min(available, Math.max(0, Number(e.target.value))) })
                              }
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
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
                <div className="space-y-2 rounded border p-2.5" style={{ borderColor: 'var(--divider)' }}>
                  <div className="flex items-center justify-between">
                    <span className="font-bold">Piezas que salen de gaveta ({formatMoney(cashRefundNeeded)})</span>
                    <button type="button" className="underline font-semibold" onClick={autoFillRefundCoins}>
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

            <div className="flex items-center justify-between border-t px-4 py-3 text-xs" style={{ borderColor: 'var(--divider)' }}>
              <span className="font-bold">Total devolución: {formatMoney(returnTotal)}</span>
              <div className="flex gap-2">
                <button type="button" className="btn" onClick={() => setReturnDoc(null)}>
                  Cancelar
                </button>
                <button type="submit" disabled={submitting || returnTotal <= 0} className="btn btn-primary">
                  {submitting ? 'Procesando...' : 'Aplicar devolución'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
