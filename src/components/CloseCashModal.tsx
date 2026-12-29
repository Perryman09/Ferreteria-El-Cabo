import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, X } from 'lucide-react';
import { DenominationGrid, countsToBreakdown, emptyDenominationCounts } from '@/components/DenominationGrid';
import { useApp } from '@/context/AppContext';
import { breakdownTotal } from '@/lib/coinChange';
import { formatMoney, round2 } from '@/lib/money';
import {
  closeCashSessionBlind,
  filterSupportedDenominations,
  getCashSessionSummary,
} from '@/services/posBackend';
import type { PaymentMethod } from '@/types/database';
import type { CashSessionSummary } from '@/types/domain';
import { toErrorMessage } from '@/services/syncEngine';

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta (POS)',
  transfer: 'Transferencia bancaria',
  credit: 'Crédito',
  store_credit: 'Saldo a favor / Nota de crédito',
};

export const ORDERED_METHODS: PaymentMethod[] = ['cash', 'card', 'transfer', 'credit', 'store_credit'];

/** Métricas de cierre compartidas entre Control de Caja y el modal global de cierre. */
export function computeCloseMetrics(
  summary: CashSessionSummary | null,
  openingFallback: number,
  drawerTotal: number,
  countedCash: number,
) {
  const openingAmount = summary?.session.opening_amount ?? openingFallback;
  const salesTotal = summary?.sales_total ?? 0;
  const salesCount = summary?.sales_count ?? 0;
  const byMethod = summary?.by_method ?? {};
  const cashSales = byMethod.cash ?? 0;
  const movements = summary?.movements ?? [];
  const deposits = movements.filter((m) => m.type === 'deposit');
  const withdrawals = movements.filter((m) => m.type === 'withdrawal');
  const depositsTotal = round2(deposits.reduce((acc, m) => acc + Math.abs(m.amount), 0));
  const withdrawalsTotal = round2(withdrawals.reduce((acc, m) => acc + Math.abs(m.amount), 0));
  const expectedCash = round2(summary?.expected_cash ?? drawerTotal);
  const difference = round2(countedCash - expectedCash);

  return {
    openingAmount,
    salesTotal,
    salesCount,
    byMethod,
    cashSales,
    movements,
    deposits,
    withdrawals,
    depositsTotal,
    withdrawalsTotal,
    expectedCash,
    difference,
  };
}

interface CloseCashModalProps {
  open: boolean;
  onClose: () => void;
  /** Se ejecuta tras confirmar el cierre definitivo. */
  onClosed?: (result: CashSessionSummary) => void;
  /** Conteo ya capturado en Control de Caja. Si se omite, el modal incluye su propio conteo físico. */
  counts?: Record<string, number>;
  notes?: string;
  /** Resumen ya cargado; si se omite, el modal lo consulta al abrirse. */
  summary?: CashSessionSummary | null;
}

export function CloseCashModal({
  open,
  onClose,
  onClosed,
  counts,
  notes,
  summary: providedSummary,
}: CloseCashModalProps) {
  const { ctx, selectedRegister, activeSession, drawer, refreshSession, notify } = useApp();

  // Mismas denominaciones admitidas que Control de Caja (sin monedas retiradas).
  const denominations = useMemo(
    () => filterSupportedDenominations(ctx?.denominations ?? []),
    [ctx?.denominations],
  );

  const usesExternalCount = counts !== undefined;
  const [internalCounts, setInternalCounts] = useState<Record<string, number>>(() =>
    emptyDenominationCounts(denominations),
  );
  const [internalNotes, setInternalNotes] = useState('');
  const [loadedSummary, setLoadedSummary] = useState<CashSessionSummary | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [busy, setBusy] = useState(false);

  const effectiveCounts = counts ?? internalCounts;
  const effectiveNotes = usesExternalCount ? (notes ?? '') : internalNotes;
  const summary = providedSummary !== undefined ? providedSummary : loadedSummary;

  const loadSummary = useCallback(
    async (sessionId: string) => {
      setLoadingSummary(true);
      try {
        setLoadedSummary(await getCashSessionSummary(sessionId));
      } catch (err) {
        notify(toErrorMessage(err), 'danger');
      } finally {
        setLoadingSummary(false);
      }
    },
    [notify],
  );

  const activeSessionId = activeSession?.id ?? null;
  const needsOwnSummary = providedSummary === undefined;

  useEffect(() => {
    if (!open || !activeSessionId) return;
    if (!usesExternalCount) {
      setInternalCounts(emptyDenominationCounts(denominations));
      setInternalNotes('');
    }
    if (needsOwnSummary) void loadSummary(activeSessionId);
  }, [open, activeSessionId, usesExternalCount, needsOwnSummary, denominations, loadSummary]);

  const drawerTotal = useMemo(() => breakdownTotal(drawer), [drawer]);
  const countedCash = useMemo(
    () => breakdownTotal(countsToBreakdown(denominations, effectiveCounts, drawer)),
    [denominations, effectiveCounts, drawer],
  );

  const closeMetrics = useMemo(
    () => computeCloseMetrics(summary, activeSession?.opening_amount ?? 0, drawerTotal, countedCash),
    [summary, activeSession, drawerTotal, countedCash],
  );

  if (!open || !activeSession || !selectedRegister) return null;

  const isBalanced = Math.abs(closeMetrics.difference) < 0.005;
  const isSurplus = !isBalanced && closeMetrics.difference > 0;

  const handleConfirm = async () => {
    setBusy(true);
    try {
      const bd = countsToBreakdown(denominations, effectiveCounts, drawer);
      const result = await closeCashSessionBlind(activeSession.id, bd, effectiveNotes);
      await refreshSession();
      notify('Cierre de caja confirmado correctamente.', 'ok');
      onClosed?.(result);
      onClose();
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="no-print modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Confirmar cierre definitivo de caja"
    >
      <div className="modal-panel max-h-[90vh] w-full max-w-2xl overflow-y-auto p-6">
        <div
          className="mb-4 flex items-center justify-between border-b pb-3"
          style={{ borderColor: 'var(--border)' }}
        >
          <div>
            <h2 className="text-lg font-bold" style={{ color: 'var(--ink)' }}>
              Confirmar Cierre Definitivo · {selectedRegister.name}
            </h2>
            <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
              Verifique el resumen completo de las operaciones de hoy antes de cerrar el turno.
            </p>
          </div>
          <button
            type="button"
            className="btn min-h-0 p-2"
            onClick={() => onClose()}
            aria-label="Cerrar ventana"
          >
            <X size={17} />
          </button>
        </div>

        <div className="space-y-4 text-sm">
          {/* Conteo físico dentro del modal cuando se abre desde la barra superior */}
          {!usesExternalCount && (
            <div className="space-y-3 rounded-2xl border p-4" style={{ borderColor: 'var(--border)' }}>
              <div className="font-bold" style={{ color: 'var(--ink)' }}>
                Conteo de efectivo en gaveta
              </div>
              <DenominationGrid
                denominations={denominations}
                counts={internalCounts}
                onChange={setInternalCounts}
                usdFromDrawer={drawer}
                showDirectTotal
              />
              <div>
                <label className="mb-1.5 block text-sm font-bold" style={{ color: 'var(--ink)' }}>
                  Observaciones del cierre
                </label>
                <input
                  className="field-input text-sm font-medium"
                  value={internalNotes}
                  onChange={(e) => setInternalNotes(e.target.value)}
                  placeholder="Opcional: vouchers entregados, justificación de diferencia, billetes deteriorados, etc."
                />
              </div>
            </div>
          )}

          {/* 1. Apertura y Ventas del Día */}
          <div
            className="rounded-2xl border p-4 space-y-2.5"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
          >
            <div className="flex items-center justify-between font-bold" style={{ color: 'var(--ink)' }}>
              <span>Monto de apertura / Saldo inicial</span>
              <span className="tabular-nums">{formatMoney(closeMetrics.openingAmount)}</span>
            </div>
            <div
              className="border-t pt-2.5 space-y-1.5"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="flex items-center justify-between font-bold" style={{ color: 'var(--ink)' }}>
                <span>Total de ventas del día ({closeMetrics.salesCount})</span>
                <span className="tabular-nums">{formatMoney(closeMetrics.salesTotal)}</span>
              </div>
              {ORDERED_METHODS.filter(
                (m) => m === 'cash' || (closeMetrics.byMethod[m] ?? 0) > 0,
              ).map((method) => (
                <div
                  key={method}
                  className="flex items-center justify-between pl-3 text-xs font-semibold"
                  style={{ color: method === 'cash' ? 'var(--ink)' : 'var(--ink-muted)' }}
                >
                  <span>· {PAYMENT_METHOD_LABELS[method]}</span>
                  <span className="tabular-nums">{formatMoney(closeMetrics.byMethod[method] ?? 0)}</span>
                </div>
              ))}
              {(summary?.credit_payments_total ?? 0) > 0 && (
                <div
                  className="flex items-center justify-between pl-3 text-xs font-semibold"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <span>· Abonos de crédito recibidos</span>
                  <span className="tabular-nums">
                    {formatMoney(summary?.credit_payments_total ?? 0)}
                  </span>
                </div>
              )}
              {(summary?.returns_total ?? 0) > 0 && (
                <div
                  className="flex items-center justify-between pl-3 text-xs font-semibold"
                  style={{ color: 'var(--danger-ink)' }}
                >
                  <span>· Devoluciones en turno</span>
                  <span className="tabular-nums">-{formatMoney(summary?.returns_total ?? 0)}</span>
                </div>
              )}
              {(['cash', 'card', 'transfer', 'store_credit'] as const)
                .filter((k) => (summary?.returns_by_method?.[k] ?? 0) > 0)
                .map((k) => (
                  <div key={k} className="flex items-center justify-between pl-6 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    <span>{{ cash: 'En efectivo', card: 'A tarjeta', transfer: 'Por transferencia', store_credit: 'Nota de crédito' }[k]}</span>
                    <span className="tabular-nums">-{formatMoney(summary?.returns_by_method?.[k] ?? 0)}</span>
                  </div>
                ))}
            </div>
          </div>

          {/* 2. Entradas y Salidas Manuales */}
          <div className="rounded-2xl border p-4 space-y-2" style={{ borderColor: 'var(--border)' }}>
            <div className="font-bold" style={{ color: 'var(--ink)' }}>
              Entradas y salidas manuales de efectivo hoy
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs font-bold tabular-nums">
              <div
                className="rounded-xl border px-3 py-2"
                style={{
                  backgroundColor: 'var(--ok-bg)',
                  borderColor: 'var(--ok-border)',
                  color: 'var(--ok-ink)',
                }}
              >
                Entradas ({closeMetrics.deposits.length}): +{formatMoney(closeMetrics.depositsTotal)}
              </div>
              <div
                className="rounded-xl border px-3 py-2"
                style={{
                  backgroundColor: 'var(--warn-bg)',
                  borderColor: 'var(--warn-border)',
                  color: 'var(--warn-ink)',
                }}
              >
                Salidas ({closeMetrics.withdrawals.length}): -{formatMoney(closeMetrics.withdrawalsTotal)}
              </div>
            </div>
            {closeMetrics.movements.length > 0 && (
              <div className="max-h-32 space-y-1 overflow-y-auto pt-1 text-xs">
                {closeMetrics.movements.map((m, i) => (
                  <div key={i} className="flex justify-between font-medium">
                    <span className="truncate pr-2" style={{ color: 'var(--ink)' }}>
                      {m.type === 'deposit' ? 'Entrada' : 'Salida'}: {m.reason || 'Sin motivo'}
                    </span>
                    <span className="shrink-0 font-bold tabular-nums" style={{ color: 'var(--ink)' }}>
                      {m.type === 'deposit'
                        ? `+${formatMoney(Math.abs(m.amount))}`
                        : `-${formatMoney(Math.abs(m.amount))}`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 3. Esperado vs Contado y Diferencia */}
          <div className="grid gap-2.5 sm:grid-cols-3">
            <div
              className="rounded-xl border p-3.5 tabular-nums"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
            >
              <div className="text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Total esperado en gaveta
              </div>
              <div className="mt-1 text-lg font-bold" style={{ color: 'var(--ink)' }}>
                {formatMoney(closeMetrics.expectedCash)}
              </div>
            </div>
            <div
              className="rounded-xl border p-3.5 tabular-nums"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
            >
              <div className="text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Efectivo contado
              </div>
              <div className="mt-1 text-lg font-bold" style={{ color: 'var(--ink)' }}>
                {formatMoney(countedCash)}
              </div>
            </div>
            <div
              className="rounded-xl border p-3.5 tabular-nums"
              style={{
                backgroundColor: isBalanced
                  ? 'var(--ok-bg)'
                  : isSurplus
                    ? 'var(--warn-bg)'
                    : 'var(--danger-bg)',
                borderColor: isBalanced
                  ? 'var(--ok-border)'
                  : isSurplus
                    ? 'var(--warn-border)'
                    : 'var(--danger-border)',
                color: isBalanced
                  ? 'var(--ok-ink)'
                  : isSurplus
                    ? 'var(--warn-ink)'
                    : 'var(--danger-ink)',
              }}
            >
              <div className="text-xs font-bold">
                {isBalanced ? 'Caja cuadrada' : isSurplus ? 'Sobrante' : 'Faltante'}
              </div>
              <div className="mt-1 text-lg font-bold">
                {isBalanced
                  ? formatMoney(0)
                  : `${isSurplus ? '+' : '−'}${formatMoney(Math.abs(closeMetrics.difference))}`}
              </div>
            </div>
          </div>

          {effectiveNotes.trim() && (
            <div
              className="rounded-xl border px-3.5 py-2.5 text-xs font-medium"
              style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)' }}
            >
              <strong style={{ color: 'var(--ink)' }}>Observaciones:</strong> {effectiveNotes}
            </div>
          )}
        </div>

        <div className="mt-6 flex flex-wrap justify-end gap-2.5">
          <button
            type="button"
            disabled={busy}
            className="btn text-sm font-semibold"
            onClick={() => onClose()}
          >
            {usesExternalCount ? 'Volver al conteo' : 'Cancelar'}
          </button>
          <button
            type="button"
            disabled={busy || loadingSummary}
            onClick={() => void handleConfirm()}
            className="btn btn-primary text-sm font-bold"
          >
            <CheckCircle2 size={16} />
            {busy ? 'Cerrando caja...' : 'Confirmar cierre definitivo'}
          </button>
        </div>
      </div>
    </div>
  );
}
