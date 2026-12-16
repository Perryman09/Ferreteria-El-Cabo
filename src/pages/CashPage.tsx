import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  ArrowUpDown,
  BarChart3,
  CheckCircle2,
  Coins,
  FileSpreadsheet,
  Lock,
  RefreshCw,
  ShieldCheck,
  Vault,
  Wallet,
  X,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { DenominationGrid, countsToBreakdown, emptyDenominationCounts } from '@/components/DenominationGrid';
import { useApp } from '@/context/AppContext';
import { breakdownTotal } from '@/lib/coinChange';
import { exportToPdf } from '@/lib/exportUtils';
import { formatMoney, round2 } from '@/lib/money';
import {
  closeCashSessionBlind,
  filterSupportedDenominations,
  getCashSessionSummary,
  openCashSession,
  registerCashMovement,
} from '@/services/posBackend';
import type { PaymentMethod } from '@/types/database';
import type { CashSessionSummary } from '@/types/domain';

type CashTab = 'drawer' | 'movement' | 'x_cut' | 'z_close';

const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta (POS)',
  transfer: 'Transferencia bancaria',
  credit: 'Crédito',
  store_credit: 'Saldo a favor / Nota de crédito',
};

const ORDERED_METHODS: PaymentMethod[] = ['cash', 'card', 'transfer', 'credit', 'store_credit'];

export function CashPage() {
  const {
    ctx,
    selectedRegister,
    selectRegister,
    activeSession,
    drawer,
    lowCoins,
    refreshSession,
    notify,
  } = useApp();

  const denominations = useMemo(
    () => filterSupportedDenominations(ctx?.denominations ?? []),
    [ctx?.denominations],
  );

  const validLowCoins = useMemo(
    () => lowCoins.filter((c) => denominations.some((d) => Math.abs(d.value - c.value) < 0.001)),
    [lowCoins, denominations],
  );

  const [openCounts, setOpenCounts] = useState<Record<string, number>>(() =>
    emptyDenominationCounts(denominations),
  );
  const [directOpenAmount, setDirectOpenAmount] = useState('');

  const [movType, setMovType] = useState<'deposit' | 'withdrawal'>('deposit');
  const [movReason, setMovReason] = useState('');
  const [movCounts, setMovCounts] = useState<Record<string, number>>(() =>
    emptyDenominationCounts(denominations),
  );

  const [xSummary, setXSummary] = useState<CashSessionSummary | null>(null);
  const [closeSummary, setCloseSummary] = useState<CashSessionSummary | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);

  const [zCounts, setZCounts] = useState<Record<string, number>>(() =>
    emptyDenominationCounts(denominations),
  );
  const [zNotes, setZNotes] = useState('');
  const [zResult, setZResult] = useState<CashSessionSummary | null>(null);

  const [tab, setTab] = useState<CashTab>('drawer');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setOpenCounts(emptyDenominationCounts(denominations));
    setMovCounts(emptyDenominationCounts(denominations));
    setZCounts(emptyDenominationCounts(denominations));
  }, [denominations]);

  const loadCloseSummary = useCallback(
    async (sessionId: string) => {
      setLoadingSummary(true);
      try {
        const sum = await getCashSessionSummary(sessionId);
        setCloseSummary(sum);
        return sum;
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), 'danger');
        return null;
      } finally {
        setLoadingSummary(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    if (!activeSession) {
      setCloseSummary(null);
      setConfirmCloseOpen(false);
      setTab('drawer');
      return;
    }
    if (tab === 'z_close') {
      void loadCloseSummary(activeSession.id);
    }
  }, [activeSession, tab, loadCloseSummary]);

  const currentDrawerTotal = useMemo(() => breakdownTotal(drawer), [drawer]);

  const drawerStats = useMemo(() => {
    let billsTotal = 0;
    let coinsTotal = 0;
    let totalPieces = 0;
    for (const d of denominations) {
      const qty = drawer.find((x) => x.value === d.value)?.qty ?? 0;
      totalPieces += qty;
      if (d.kind === 'bill') billsTotal += d.value * qty;
      else coinsTotal += d.value * qty;
    }
    const optimalDenoms = Math.max(0, denominations.length - validLowCoins.length);
    return { billsTotal, coinsTotal, totalPieces, optimalDenoms };
  }, [denominations, drawer, validLowCoins.length]);

  const openGridTotal = useMemo(
    () => breakdownTotal(countsToBreakdown(denominations, openCounts)),
    [denominations, openCounts],
  );

  const hasDirectOpening = directOpenAmount.trim() !== '';
  const parsedDirectOpening = hasDirectOpening ? Math.max(0, Number(directOpenAmount) || 0) : 0;
  const effectiveOpenAmount = hasDirectOpening ? round2(parsedDirectOpening) : openGridTotal;

  const countedCloseCash = useMemo(
    () => breakdownTotal(countsToBreakdown(denominations, zCounts)),
    [denominations, zCounts],
  );

  const closeMetrics = useMemo(() => {
    const openingAmount = closeSummary?.session.opening_amount ?? activeSession?.opening_amount ?? 0;
    const salesTotal = closeSummary?.sales_total ?? 0;
    const salesCount = closeSummary?.sales_count ?? 0;
    const byMethod = closeSummary?.by_method ?? {};
    const cashSales = byMethod.cash ?? 0;
    const movements = closeSummary?.movements ?? [];
    const deposits = movements.filter((m) => m.type === 'deposit');
    const withdrawals = movements.filter((m) => m.type === 'withdrawal');
    const depositsTotal = round2(deposits.reduce((acc, m) => acc + Math.abs(m.amount), 0));
    const withdrawalsTotal = round2(withdrawals.reduce((acc, m) => acc + Math.abs(m.amount), 0));
    const expectedCash = round2(closeSummary?.expected_cash ?? currentDrawerTotal);
    const difference = round2(countedCloseCash - expectedCash);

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
  }, [closeSummary, activeSession, currentDrawerTotal, countedCloseCash]);

  if (!ctx || !selectedRegister) return null;

  const handleDirectOpenChange = (raw: string) => {
    setDirectOpenAmount(raw);
    if (raw.trim() !== '') {
      setOpenCounts(emptyDenominationCounts(denominations));
    }
  };

  const handleOpenCountsChange = (next: Record<string, number>) => {
    if (directOpenAmount !== '') {
      setDirectOpenAmount('');
    }
    setOpenCounts(next);
  };

  const handleOpenSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (hasDirectOpening) {
      const numericVal = Number(directOpenAmount);
      if (!Number.isFinite(numericVal) || numericVal < 0) {
        notify('Ingrese un monto inicial válido mayor o igual a cero.', 'danger');
        return;
      }
    }

    setBusy(true);
    try {
      const bd = countsToBreakdown(denominations, openCounts);
      const res = hasDirectOpening
        ? await openCashSession(selectedRegister.id, [], round2(Number(directOpenAmount)))
        : await openCashSession(selectedRegister.id, bd);
      await refreshSession();
      setDirectOpenAmount('');
      setOpenCounts(emptyDenominationCounts(denominations));
      setZResult(null);
      notify(
        res.queuedOffline
          ? 'Turno abierto en cola local offline.'
          : `Turno abierto en ${selectedRegister.name} con ${formatMoney(res.session.opening_amount)}.`,
        'ok',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession) return;
    setBusy(true);
    try {
      const bd = countsToBreakdown(denominations, movCounts);
      await registerCashMovement(activeSession.id, selectedRegister.id, movType, bd, movReason);
      await refreshSession();
      setMovCounts(emptyDenominationCounts(denominations));
      setMovReason('');
      setTab('drawer');
      notify('Movimiento de efectivo registrado.', 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleGoToCloseCash = async () => {
    if (!activeSession) return;
    setTab('z_close');
    await loadCloseSummary(activeSession.id);
  };

  const handleTabChange = (next: CashTab) => {
    if (next === 'x_cut' && activeSession) {
      void handleLoadXCut();
      return;
    }
    if (next === 'z_close' && activeSession) {
      void handleGoToCloseCash();
      return;
    }
    setTab(next);
  };

  const handleLoadXCut = async () => {
    if (!activeSession) return;
    setBusy(true);
    try {
      const sum = await getCashSessionSummary(activeSession.id);
      setXSummary(sum);
      setTab('x_cut');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handlePrepareCloseConfirmation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession) return;
    const latest = await loadCloseSummary(activeSession.id);
    if (latest) {
      setConfirmCloseOpen(true);
    }
  };

  const handleConfirmDefinitiveClose = async () => {
    if (!activeSession) return;
    setBusy(true);
    try {
      const bd = countsToBreakdown(denominations, zCounts);
      const result = await closeCashSessionBlind(activeSession.id, bd, zNotes);
      setConfirmCloseOpen(false);
      setZResult(result);
      setZCounts(emptyDenominationCounts(denominations));
      setZNotes('');
      await refreshSession();
      notify('Cierre de caja confirmado correctamente.', 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const exportZReportPdf = (sum: CashSessionSummary) => {
    const depositsSum = round2(
      sum.movements.filter((m) => m.type === 'deposit').reduce((acc, m) => acc + Math.abs(m.amount), 0),
    );
    const withdrawalsSum = round2(
      sum.movements.filter((m) => m.type === 'withdrawal').reduce((acc, m) => acc + Math.abs(m.amount), 0),
    );

    exportToPdf({
      filename: `cierre-caja-${sum.register.code}-${new Date().toISOString().slice(0, 10)}`,
      title: `Cierre de Caja (Corte Z) · ${sum.register.name} (${sum.register.code})`,
      subtitle: `Cajero apertura: ${sum.opened_by_name} · Ventas emitidas: ${sum.sales_count}`,
      columns: [
        { header: 'Concepto', value: (r) => r.label },
        { header: 'Monto', value: (r) => r.value },
      ],
      rows: [
        { label: 'Monto de apertura / Saldo inicial', value: formatMoney(sum.session.opening_amount) },
        { label: 'Total ventas del día', value: formatMoney(sum.sales_total) },
        { label: '  · Ventas en Efectivo', value: formatMoney(sum.by_method.cash ?? 0) },
        { label: '  · Ventas con Tarjeta', value: formatMoney(sum.by_method.card ?? 0) },
        { label: '  · Ventas por Transferencia', value: formatMoney(sum.by_method.transfer ?? 0) },
        { label: '  · Ventas al Crédito', value: formatMoney(sum.by_method.credit ?? 0) },
        { label: 'IVA recaudado', value: formatMoney(sum.tax_total) },
        { label: 'Abonos de clientes en turno', value: formatMoney(sum.credit_payments_total) },
        { label: 'Devoluciones en turno', value: formatMoney(sum.returns_total) },
        { label: 'Entradas manuales de efectivo', value: formatMoney(depositsSum) },
        { label: 'Salidas / Retiros manuales de efectivo', value: formatMoney(withdrawalsSum) },
        { label: 'Total esperado en gaveta', value: formatMoney(sum.expected_cash ?? 0) },
        { label: 'Efectivo físico contado', value: formatMoney(sum.counted_cash ?? 0) },
        { label: 'Diferencia (Sobrante / Faltante)', value: formatMoney(sum.difference ?? 0) },
      ],
      footerNote: sum.session.closing_notes ? `Observaciones: ${sum.session.closing_notes}` : undefined,
    });
  };

  const billsRatioPct =
    currentDrawerTotal > 0 ? Math.round((drawerStats.billsTotal / currentDrawerTotal) * 100) : 0;
  const healthyDenomPct =
    denominations.length > 0 ? Math.round((drawerStats.optimalDenoms / denominations.length) * 100) : 100;

  const isBalanced = Math.abs(closeMetrics.difference) < 0.005;
  const isSurplus = !isBalanced && closeMetrics.difference > 0;

  return (
    <BentoGrid className="mx-auto max-w-[1400px] space-y-4 p-4 lg:p-6">
      {/* Encabezado principal con acceso directo a Cerrar Caja */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight" style={{ color: 'var(--ink)' }}>
            Control de Caja y Gaveta CAJA 3
          </h1>
          <p className="mt-0.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
            Apertura rápida o por denominación, control de efectivo en tiempo real, entradas/salidas y cierre detallado
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {ctx.registers.length > 1 && (
            <select
              className="field-input w-auto text-sm font-semibold"
              value={selectedRegister.id}
              onChange={(e) => selectRegister(e.target.value)}
            >
              {ctx.registers.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.code})
                </option>
              ))}
            </select>
          )}

          {activeSession && (
            <button
              type="button"
              onClick={() => void handleGoToCloseCash()}
              className="btn text-sm font-bold shadow-sm"
              style={{
                backgroundColor: tab === 'z_close' ? 'var(--ink)' : 'var(--danger-bg)',
                borderColor: tab === 'z_close' ? 'var(--ink)' : 'var(--danger-border)',
                color: tab === 'z_close' ? 'var(--surface)' : 'var(--danger-ink)',
              }}
            >
              <Lock size={15} />
              Cerrar Caja
            </button>
          )}
        </div>
      </div>

      {/* Franja ejecutiva Bento de 4 tarjetas */}
      <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        <BentoCard hero className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-semibold" style={{ color: 'var(--hero-muted)' }}>
              Efectivo físico en gaveta
            </span>
            <span
              className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold"
              style={{
                borderColor: 'rgba(255,255,255,0.18)',
                backgroundColor: 'rgba(255,255,255,0.1)',
              }}
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: activeSession ? '#10b981' : '#f59e0b' }}
              />
              {activeSession ? 'Caja abierta' : 'Cerrada'}
            </span>
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight tabular-nums">
            <AnimatedCounter value={currentDrawerTotal} format="currency" />
          </div>
          <div className="mt-2 text-xs font-medium" style={{ color: 'var(--hero-muted)' }}>
            {selectedRegister.name} ({selectedRegister.code}) · Pin RJ11 #{selectedRegister.drawer_pin}
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            <span>Fondo inicial del turno</span>
            <Vault size={16} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight tabular-nums" style={{ color: 'var(--ink)' }}>
            <AnimatedCounter value={activeSession?.opening_amount ?? 0} format="currency" />
          </div>
          <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
            {activeSession
              ? `Abierto ${new Date(activeSession.opened_at).toLocaleString('es-NI')}`
              : 'Pendiente de apertura'}
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            <span>Composición Billetes / Monedas</span>
            <Coins size={16} />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2 tabular-nums">
            <span className="text-xl font-bold" style={{ color: 'var(--ink)' }}>
              {formatMoney(drawerStats.billsTotal)}
            </span>
            <span className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
              {formatMoney(drawerStats.coinsTotal)} mon.
            </span>
          </div>
          <div className="mt-2.5 space-y-1">
            <div
              className="flex h-2 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--surface-muted)' }}
            >
              <div
                className="h-full transition-all"
                style={{ width: `${billsRatioPct}%`, backgroundColor: 'var(--brand-blue)' }}
              />
              <div
                className="h-full transition-all"
                style={{ width: `${100 - billsRatioPct}%`, backgroundColor: 'var(--brand-indigo)' }}
              />
            </div>
            <div className="flex justify-between text-xs font-medium tabular-nums" style={{ color: 'var(--ink-muted)' }}>
              <span>{billsRatioPct}% billetes</span>
              <span>{drawerStats.totalPieces} piezas totales</span>
            </div>
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            <span>Salud de sencillo (RF-13)</span>
            <ShieldCheck size={16} />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2 tabular-nums">
            <span className="text-2xl font-bold" style={{ color: 'var(--ink)' }}>
              {drawerStats.optimalDenoms}/{denominations.length}
            </span>
            <span
              className="rounded-full border px-2.5 py-0.5 text-xs font-bold"
              style={{
                backgroundColor: validLowCoins.length === 0 ? 'var(--ok-bg)' : 'var(--warn-bg)',
                borderColor: validLowCoins.length === 0 ? 'var(--ok-border)' : 'var(--warn-border)',
                color: validLowCoins.length === 0 ? 'var(--ok-ink)' : 'var(--warn-ink)',
              }}
            >
              {validLowCoins.length === 0 ? 'Óptimo' : `${validLowCoins.length} bajo mínimo`}
            </span>
          </div>
          <div className="mt-2.5">
            <div
              className="flex h-2 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--surface-muted)' }}
            >
              <div
                className="h-full transition-all"
                style={{
                  width: `${healthyDenomPct}%`,
                  backgroundColor: validLowCoins.length === 0 ? 'var(--brand-emerald)' : 'var(--brand-amber)',
                }}
              />
            </div>
          </div>
        </BentoCard>
      </div>

      {/* Resultado tras cerrar caja */}
      {zResult && (
        <BentoCard largeRadius className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-bold" style={{ color: 'var(--ink)' }}>
                Resumen del Cierre de Caja · {zResult.register.name}
              </h2>
              <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                Cajero: {zResult.opened_by_name} · Facturas emitidas: {zResult.sales_count} · Ventas totales:{' '}
                {formatMoney(zResult.sales_total)}
              </p>
            </div>
            <button type="button" className="btn text-sm font-semibold" onClick={() => exportZReportPdf(zResult)}>
              <FileSpreadsheet size={15} /> Exportar Cierre en PDF
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-4">
            <div
              className="rounded-2xl border p-4 tabular-nums"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
            >
              <div className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Saldo inicial
              </div>
              <div className="mt-1 text-xl font-bold" style={{ color: 'var(--ink)' }}>
                <AnimatedCounter value={zResult.session.opening_amount} format="currency" />
              </div>
            </div>
            <div
              className="rounded-2xl border p-4 tabular-nums"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
            >
              <div className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Efectivo esperado en gaveta
              </div>
              <div className="mt-1 text-xl font-bold" style={{ color: 'var(--ink)' }}>
                <AnimatedCounter value={zResult.expected_cash ?? 0} format="currency" />
              </div>
            </div>
            <div
              className="rounded-2xl border p-4 tabular-nums"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
            >
              <div className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Efectivo físico contado
              </div>
              <div className="mt-1 text-xl font-bold" style={{ color: 'var(--ink)' }}>
                <AnimatedCounter value={zResult.counted_cash ?? 0} format="currency" />
              </div>
            </div>
            <div
              className="rounded-2xl border p-4 tabular-nums"
              style={{
                backgroundColor:
                  Math.abs(zResult.difference ?? 0) < 0.005
                    ? 'var(--ok-bg)'
                    : (zResult.difference ?? 0) > 0
                      ? 'var(--warn-bg)'
                      : 'var(--danger-bg)',
                borderColor:
                  Math.abs(zResult.difference ?? 0) < 0.005
                    ? 'var(--ok-border)'
                    : (zResult.difference ?? 0) > 0
                      ? 'var(--warn-border)'
                      : 'var(--danger-border)',
                color:
                  Math.abs(zResult.difference ?? 0) < 0.005
                    ? 'var(--ok-ink)'
                    : (zResult.difference ?? 0) > 0
                      ? 'var(--warn-ink)'
                      : 'var(--danger-ink)',
              }}
            >
              <div className="text-sm font-bold">
                {Math.abs(zResult.difference ?? 0) < 0.005
                  ? 'Caja cuadrada'
                  : (zResult.difference ?? 0) > 0
                    ? 'Sobrante de caja'
                    : 'Faltante de caja'}
              </div>
              <div className="mt-1 text-xl font-bold">
                <AnimatedCounter value={zResult.difference ?? 0} format="currency" />
              </div>
            </div>
          </div>
        </BentoCard>
      )}

      {!activeSession ? (
        <BentoCard largeRadius className="p-5 lg:p-6">
          <form onSubmit={handleOpenSession} className="space-y-5">
            <div className="flex items-center gap-3">
              <div
                className="flex h-11 w-11 items-center justify-center rounded-xl"
                style={{ backgroundColor: 'var(--surface-muted)' }}
              >
                <Vault size={20} />
              </div>
              <div>
                <h2 className="text-lg font-bold" style={{ color: 'var(--ink)' }}>
                  Apertura de turno en {selectedRegister.name}
                </h2>
                <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                  Puede ingresar el efectivo total inicial directamente o realizar el conteo detallado por denominaciones.
                </p>
              </div>
            </div>

            {/* Opción simplificada: Textbox numérico opcional para monto total directo */}
            <div
              className="rounded-2xl border p-4"
              style={{
                backgroundColor: hasDirectOpening ? 'var(--surface-muted)' : 'var(--surface)',
                borderColor: hasDirectOpening ? 'var(--ink-muted)' : 'var(--border)',
              }}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-0.5">
                  <label
                    htmlFor="direct-opening-cash"
                    className="flex items-center gap-2 text-sm font-bold"
                    style={{ color: 'var(--ink)' }}
                  >
                    <Wallet size={16} />
                    Efectivo total inicial directo (Opcional — sin desglosar)
                  </label>
                  <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                    Escriba aquí el saldo inicial total si desea abrir caja rápido sin contar pieza por pieza.
                  </p>
                </div>

                {hasDirectOpening && (
                  <button
                    type="button"
                    className="btn min-h-0 px-3 py-1.5 text-xs font-semibold"
                    onClick={() => setDirectOpenAmount('')}
                  >
                    Limpiar y usar desglose
                  </button>
                )}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-3">
                <div className="relative w-full sm:max-w-xs">
                  <span
                    className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    C$
                  </span>
                  <input
                    id="direct-opening-cash"
                    type="number"
                    min={0}
                    step="any"
                    inputMode="decimal"
                    value={directOpenAmount}
                    onChange={(e) => handleDirectOpenChange(e.target.value)}
                    placeholder="Ej. 1500.00 (opcional)"
                    className="field-input pl-10 text-base font-bold tabular-nums"
                  />
                </div>
                {hasDirectOpening && (
                  <span
                    className="rounded-full border px-3 py-1 text-xs font-bold tabular-nums"
                    style={{
                      backgroundColor: 'var(--ok-bg)',
                      borderColor: 'var(--ok-border)',
                      color: 'var(--ok-ink)',
                    }}
                  >
                    Apertura directa activa: {formatMoney(effectiveOpenAmount)}
                  </span>
                )}
              </div>
            </div>

            {/* Conteo detallado por denominación */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold" style={{ color: 'var(--ink)' }}>
                  Conteo detallado por denominaciones {hasDirectOpening ? '(inactivo al usar monto directo)' : ''}
                </span>
                <span className="text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                  Billetes y monedas vigentes en caja
                </span>
              </div>
              <DenominationGrid
                denominations={denominations}
                counts={openCounts}
                onChange={handleOpenCountsChange}
              />
            </div>

            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3"
              style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--border)' }}
            >
              <div>
                <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--ink-muted)' }}>
                  {hasDirectOpening ? 'Modalidad: Monto total directo' : 'Modalidad: Conteo por denominaciones'}
                </div>
                <div className="text-lg font-bold tabular-nums" style={{ color: 'var(--ink)' }}>
                  Saldo inicial a registrar: {formatMoney(effectiveOpenAmount)}
                </div>
              </div>

              <button type="submit" disabled={busy} className="btn btn-primary text-sm font-bold">
                {busy ? 'Abriendo turno...' : 'Abrir turno de caja'}
              </button>
            </div>
          </form>
        </BentoCard>
      ) : (
        <div className="space-y-4">
          {validLowCoins.length > 0 && (
            <div
              className="flex items-start gap-2.5 rounded-2xl border p-4 text-sm"
              style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-ink)' }}
            >
              <AlertTriangle size={18} className="mt-0.5 shrink-0" />
              <div>
                <div className="font-bold">Denominaciones por debajo del mínimo configurado (RF-13)</div>
                <div className="mt-0.5 font-medium">
                  {validLowCoins
                    .map((c) => `C$ ${c.value}: ${c.qty} disponibles (umbral ${c.threshold})`)
                    .join(' · ')}
                </div>
              </div>
            </div>
          )}

          <PillTabs
            layoutId="cash-module-tabs"
            value={tab}
            onChange={handleTabChange}
            options={[
              { value: 'drawer', label: 'Inventario en gaveta', icon: <Vault size={14} /> },
              { value: 'movement', label: 'Entrada / Retiro', icon: <ArrowUpDown size={14} /> },
              { value: 'x_cut', label: 'Corte parcial X', icon: <BarChart3 size={14} /> },
              { value: 'z_close', label: 'Cerrar Caja', icon: <Lock size={14} /> },
            ]}
          />

          {tab === 'drawer' && (
            <BentoCard largeRadius className="overflow-hidden">
              <div
                className="flex flex-wrap items-center justify-between gap-2.5 border-b px-5 py-4"
                style={{ borderColor: 'var(--border)' }}
              >
                <div>
                  <h2 className="text-base font-bold" style={{ color: 'var(--ink)' }}>
                    Desglose de piezas en {selectedRegister.name}
                  </h2>
                  <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                    Cada cobro en efectivo suma los billetes recibidos y resta el vuelto entregado automáticamente
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn min-h-0 px-3.5 py-2 text-sm font-semibold"
                    onClick={() => setTab('movement')}
                  >
                    <ArrowDownCircle size={15} /> Reponer sencillo
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary min-h-0 px-3.5 py-2 text-sm font-bold"
                    onClick={() => void handleGoToCloseCash()}
                  >
                    <Lock size={15} /> Cerrar Caja
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="data-table text-sm">
                  <thead>
                    <tr className="text-left">
                      <th className="font-bold">Denominación</th>
                      <th className="font-bold">Tipo</th>
                      <th className="text-right font-bold">Piezas disponibles</th>
                      <th className="text-right font-bold">Umbral mínimo</th>
                      <th className="font-bold">Estado</th>
                      <th className="text-right font-bold">Subtotal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {denominations.map((d) => {
                      const qty = drawer.find((x) => x.value === d.value)?.qty ?? 0;
                      const low = d.low_threshold > 0 && qty < d.low_threshold;
                      return (
                        <tr key={d.value}>
                          <td className="text-sm font-bold tabular-nums" style={{ color: 'var(--ink)' }}>
                            {d.label}
                          </td>
                          <td>
                            <span className="status-pill text-xs font-semibold">
                              {d.kind === 'bill' ? 'Billete' : 'Moneda'}
                            </span>
                          </td>
                          <td className="text-right text-sm font-bold tabular-nums" style={{ color: 'var(--ink)' }}>
                            {qty}
                          </td>
                          <td className="text-right text-sm font-medium tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                            {d.low_threshold > 0 ? d.low_threshold : '-'}
                          </td>
                          <td>
                            <span
                              className="inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-bold"
                              style={{
                                backgroundColor: low ? 'var(--warn-bg)' : 'var(--ok-bg)',
                                borderColor: low ? 'var(--warn-border)' : 'var(--ok-border)',
                                color: low ? 'var(--warn-ink)' : 'var(--ok-ink)',
                              }}
                            >
                              {low ? 'Bajo sencillo' : 'Óptimo'}
                            </span>
                          </td>
                          <td className="text-right text-sm font-bold tabular-nums" style={{ color: 'var(--ink)' }}>
                            {formatMoney(d.value * qty)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </BentoCard>
          )}

          {tab === 'movement' && (
            <BentoCard largeRadius className="p-5">
              <form onSubmit={handleMovement} className="space-y-4">
                <div>
                  <h2 className="text-lg font-bold" style={{ color: 'var(--ink)' }}>
                    Registrar entrada o salida de efectivo (RF-15)
                  </h2>
                  <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                    Todo ingreso de sencillo o retiro hacia caja fuerte actualiza el inventario de piezas y queda auditado.
                  </p>
                </div>

                <div className="grid gap-3.5 sm:grid-cols-3">
                  <div>
                    <label className="mb-1.5 block text-sm font-bold" style={{ color: 'var(--ink)' }}>
                      Tipo de movimiento
                    </label>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className={`btn flex-1 text-sm font-semibold ${movType === 'deposit' ? 'btn-primary' : ''}`}
                        onClick={() => setMovType('deposit')}
                      >
                        <ArrowDownCircle size={15} /> Entrada (sencillo)
                      </button>
                      <button
                        type="button"
                        className={`btn flex-1 text-sm font-semibold ${movType === 'withdrawal' ? 'btn-primary' : ''}`}
                        onClick={() => setMovType('withdrawal')}
                      >
                        <ArrowUpCircle size={15} /> Retiro / Gasto
                      </button>
                    </div>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1.5 block text-sm font-bold" style={{ color: 'var(--ink)' }}>
                      Motivo obligatorio *
                    </label>
                    <input
                      required
                      className="field-input text-sm font-medium"
                      value={movReason}
                      onChange={(e) => setMovReason(e.target.value)}
                      placeholder="Ej. Reposición de monedas de C$ 1 y C$ 5 / Retiro parcial a caja fuerte"
                    />
                  </div>
                </div>

                <DenominationGrid
                  denominations={denominations}
                  counts={movCounts}
                  onChange={setMovCounts}
                  availableInDrawer={drawer}
                />

                <div className="flex justify-end">
                  <button type="submit" disabled={busy} className="btn btn-primary text-sm font-bold">
                    {busy ? 'Guardando...' : 'Aplicar movimiento a gaveta'}
                  </button>
                </div>
              </form>
            </BentoCard>
          )}

          {tab === 'x_cut' && xSummary && (
            <BentoCard largeRadius className="space-y-4 p-5">
              <div>
                <h2 className="text-lg font-bold" style={{ color: 'var(--ink)' }}>
                  Corte parcial X · Turno activo
                </h2>
                <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                  Consulta operativa del turno sin cerrar la sesión de caja.
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-4">
                <div
                  className="rounded-2xl border p-4 tabular-nums"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                >
                  <div className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    Facturas emitidas
                  </div>
                  <div className="mt-1 text-xl font-bold" style={{ color: 'var(--ink)' }}>
                    <AnimatedCounter value={xSummary.sales_count} format="integer" />
                  </div>
                </div>
                <div
                  className="rounded-2xl border p-4 tabular-nums"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                >
                  <div className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    Ventas acumuladas
                  </div>
                  <div className="mt-1 text-xl font-bold" style={{ color: 'var(--ink)' }}>
                    <AnimatedCounter value={xSummary.sales_total} format="currency" />
                  </div>
                </div>
                <div
                  className="rounded-2xl border p-4 tabular-nums"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                >
                  <div className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    Abonos cobrados
                  </div>
                  <div className="mt-1 text-xl font-bold" style={{ color: 'var(--ink)' }}>
                    <AnimatedCounter value={xSummary.credit_payments_total} format="currency" />
                  </div>
                </div>
                <div
                  className="rounded-2xl border p-4 tabular-nums"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                >
                  <div className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    Efectivo esperado
                  </div>
                  <div className="mt-1 text-xl font-bold" style={{ color: 'var(--ink)' }}>
                    <AnimatedCounter value={xSummary.expected_cash ?? 0} format="currency" />
                  </div>
                </div>
              </div>

              <div className="grid gap-3.5 text-sm sm:grid-cols-2">
                <div className="rounded-2xl border p-4" style={{ borderColor: 'var(--border)' }}>
                  <div className="mb-2.5 font-bold" style={{ color: 'var(--ink)' }}>
                    Desglose por método de pago
                  </div>
                  {Object.entries(xSummary.by_method).length === 0 ? (
                    <p className="font-medium" style={{ color: 'var(--ink-muted)' }}>
                      Sin ventas registradas en este turno.
                    </p>
                  ) : (
                    Object.entries(xSummary.by_method).map(([m, val]) => (
                      <div
                        key={m}
                        className="flex justify-between border-b py-2 last:border-b-0"
                        style={{ borderColor: 'var(--border)' }}
                      >
                        <span className="font-semibold" style={{ color: 'var(--ink)' }}>
                          {PAYMENT_METHOD_LABELS[m as PaymentMethod] ?? m}
                        </span>
                        <span className="font-bold tabular-nums" style={{ color: 'var(--ink)' }}>
                          {formatMoney(val ?? 0)}
                        </span>
                      </div>
                    ))
                  )}
                </div>

                <div className="rounded-2xl border p-4" style={{ borderColor: 'var(--border)' }}>
                  <div className="mb-2.5 font-bold" style={{ color: 'var(--ink)' }}>
                    Entradas y retiros manuales
                  </div>
                  {xSummary.movements.length === 0 ? (
                    <p className="font-medium" style={{ color: 'var(--ink-muted)' }}>
                      Sin movimientos manuales en este turno.
                    </p>
                  ) : (
                    xSummary.movements.map((m, idx) => (
                      <div
                        key={idx}
                        className="flex justify-between border-b py-2 last:border-b-0"
                        style={{ borderColor: 'var(--border)' }}
                      >
                        <span className="font-medium" style={{ color: 'var(--ink)' }}>
                          {m.reason || (m.type === 'deposit' ? 'Entrada manual' : 'Salida manual')}
                        </span>
                        <span className="font-bold tabular-nums" style={{ color: 'var(--ink)' }}>
                          {m.amount >= 0 ? `+${formatMoney(m.amount)}` : formatMoney(m.amount)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </BentoCard>
          )}

          {tab === 'z_close' && (
            <div className="space-y-4">
              {/* Resumen detallado del día previo al cierre definitivo */}
              <BentoCard largeRadius className="space-y-4 p-5 lg:p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
                      style={{ backgroundColor: 'var(--surface-muted)' }}
                    >
                      <BarChart3 size={20} />
                    </div>
                    <div>
                      <h2 className="text-lg font-bold" style={{ color: 'var(--ink)' }}>
                        Resumen de Operaciones del Día · {selectedRegister.name}
                      </h2>
                      <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                        Revise todo lo realizado hoy antes de confirmar el cierre definitivo de caja.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={loadingSummary}
                    onClick={() => void loadCloseSummary(activeSession.id)}
                    className="btn min-h-0 px-3.5 py-2 text-sm font-semibold"
                  >
                    <RefreshCw size={14} className={loadingSummary ? 'animate-spin' : ''} />
                    {loadingSummary ? 'Actualizando...' : 'Actualizar resumen'}
                  </button>
                </div>

                {/* 4 KPIs clave del resumen de cierre */}
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div
                    className="rounded-2xl border p-4 tabular-nums"
                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                  >
                    <div className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--ink-muted)' }}>
                      Monto de apertura / Saldo inicial
                    </div>
                    <div className="mt-1.5 text-xl font-bold" style={{ color: 'var(--ink)' }}>
                      {formatMoney(closeMetrics.openingAmount)}
                    </div>
                    <div className="mt-1 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                      {closeSummary?.opened_by_name ? `Cajero: ${closeSummary.opened_by_name}` : 'Inicio de turno'}
                    </div>
                  </div>

                  <div
                    className="rounded-2xl border p-4 tabular-nums"
                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                  >
                    <div className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--ink-muted)' }}>
                      Total de ventas del día
                    </div>
                    <div className="mt-1.5 text-xl font-bold" style={{ color: 'var(--ink)' }}>
                      {formatMoney(closeMetrics.salesTotal)}
                    </div>
                    <div className="mt-1 text-xs font-semibold" style={{ color: 'var(--ink)' }}>
                      {closeMetrics.salesCount} venta(s) · Efectivo: {formatMoney(closeMetrics.cashSales)}
                    </div>
                  </div>

                  <div
                    className="rounded-2xl border p-4 tabular-nums"
                    style={{ borderColor: 'var(--ok-border)', backgroundColor: 'var(--ok-bg)' }}
                  >
                    <div className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--ok-ink)' }}>
                      Entradas manuales hoy
                    </div>
                    <div className="mt-1.5 text-xl font-bold" style={{ color: 'var(--ok-ink)' }}>
                      +{formatMoney(closeMetrics.depositsTotal)}
                    </div>
                    <div className="mt-1 text-xs font-semibold" style={{ color: 'var(--ok-ink)' }}>
                      {closeMetrics.deposits.length} ingreso(s) de efectivo
                    </div>
                  </div>

                  <div
                    className="rounded-2xl border p-4 tabular-nums"
                    style={{ borderColor: 'var(--warn-border)', backgroundColor: 'var(--warn-bg)' }}
                  >
                    <div className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--warn-ink)' }}>
                      Salidas / Retiros manuales hoy
                    </div>
                    <div className="mt-1.5 text-xl font-bold" style={{ color: 'var(--warn-ink)' }}>
                      -{formatMoney(closeMetrics.withdrawalsTotal)}
                    </div>
                    <div className="mt-1 text-xs font-semibold" style={{ color: 'var(--warn-ink)' }}>
                      {closeMetrics.withdrawals.length} salida(s) / gasto(s)
                    </div>
                  </div>
                </div>

                {/* Desglose detallado de ventas por método y movimientos manuales */}
                <div className="grid gap-4 lg:grid-cols-2">
                  <div className="rounded-2xl border p-4" style={{ borderColor: 'var(--border)' }}>
                    <div className="mb-3 flex items-center justify-between">
                      <h3 className="text-sm font-bold" style={{ color: 'var(--ink)' }}>
                        Ventas del día desglosadas por método de pago
                      </h3>
                      <span className="text-xs font-semibold tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                        {closeMetrics.salesCount} factura(s)
                      </span>
                    </div>

                    <div className="space-y-1.5 text-sm">
                      {ORDERED_METHODS.filter(
                        (method) => method !== 'store_credit' || (closeMetrics.byMethod[method] ?? 0) > 0,
                      ).map((method) => {
                        const val = closeMetrics.byMethod[method] ?? 0;
                        const isCash = method === 'cash';
                        return (
                          <div
                            key={method}
                            className="flex items-center justify-between rounded-xl px-3 py-2"
                            style={{
                              backgroundColor: isCash ? 'var(--surface-muted)' : 'transparent',
                            }}
                          >
                            <span className={isCash ? 'font-bold' : 'font-medium'} style={{ color: 'var(--ink)' }}>
                              {PAYMENT_METHOD_LABELS[method]}
                            </span>
                            <span className="font-bold tabular-nums" style={{ color: 'var(--ink)' }}>
                              {formatMoney(val)}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    <div
                      className="mt-3 space-y-1 border-t pt-3 text-sm"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <div className="flex items-center justify-between font-bold" style={{ color: 'var(--ink)' }}>
                        <span>Total ventas del día</span>
                        <span className="tabular-nums">{formatMoney(closeMetrics.salesTotal)}</span>
                      </div>
                      {(closeSummary?.credit_payments_total ?? 0) > 0 && (
                        <div
                          className="flex items-center justify-between text-xs font-semibold"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <span>Abonos de clientes cobrados hoy</span>
                          <span className="tabular-nums">
                            {formatMoney(closeSummary?.credit_payments_total ?? 0)}
                          </span>
                        </div>
                      )}
                      {(closeSummary?.returns_total ?? 0) > 0 && (
                        <div
                          className="flex items-center justify-between text-xs font-semibold"
                          style={{ color: 'var(--danger-ink)' }}
                        >
                          <span>Devoluciones registradas hoy</span>
                          <span className="tabular-nums">-{formatMoney(closeSummary?.returns_total ?? 0)}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="rounded-2xl border p-4" style={{ borderColor: 'var(--border)' }}>
                    <div className="mb-3 flex items-center justify-between">
                      <h3 className="text-sm font-bold" style={{ color: 'var(--ink)' }}>
                        Entradas y salidas manuales de efectivo hoy
                      </h3>
                      <span className="text-xs font-semibold tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                        {closeMetrics.movements.length} movimiento(s)
                      </span>
                    </div>

                    {closeMetrics.movements.length === 0 ? (
                      <div
                        className="rounded-xl border px-3.5 py-6 text-center text-sm font-medium"
                        style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)' }}
                      >
                        No se registraron entradas ni salidas manuales de efectivo hoy.
                      </div>
                    ) : (
                      <div className="max-h-52 space-y-2 overflow-y-auto pr-1 text-sm">
                        {closeMetrics.movements.map((m, idx) => {
                          const isDeposit = m.type === 'deposit';
                          return (
                            <div
                              key={idx}
                              className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2"
                              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)' }}
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span
                                    className="rounded-full border px-2 py-0.5 text-xs font-bold"
                                    style={{
                                      backgroundColor: isDeposit ? 'var(--ok-bg)' : 'var(--danger-bg)',
                                      borderColor: isDeposit ? 'var(--ok-border)' : 'var(--danger-border)',
                                      color: isDeposit ? 'var(--ok-ink)' : 'var(--danger-ink)',
                                    }}
                                  >
                                    {isDeposit ? 'Entrada' : 'Salida'}
                                  </span>
                                  <span className="text-xs font-semibold tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                                    {new Date(m.created_at).toLocaleTimeString('es-NI', {
                                      hour: '2-digit',
                                      minute: '2-digit',
                                    })}
                                  </span>
                                </div>
                                <div className="mt-1 truncate font-semibold" style={{ color: 'var(--ink)' }}>
                                  {m.reason || (isDeposit ? 'Ingreso manual' : 'Retiro manual')}
                                </div>
                              </div>
                              <span
                                className="shrink-0 font-bold tabular-nums"
                                style={{ color: isDeposit ? 'var(--ok-ink)' : 'var(--danger-ink)' }}
                              >
                                {isDeposit
                                  ? `+${formatMoney(Math.abs(m.amount))}`
                                  : `-${formatMoney(Math.abs(m.amount))}`}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div
                      className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs font-bold tabular-nums"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <span style={{ color: 'var(--ok-ink)' }}>
                        Entradas: +{formatMoney(closeMetrics.depositsTotal)}
                      </span>
                      <span style={{ color: 'var(--danger-ink)' }}>
                        Salidas: -{formatMoney(closeMetrics.withdrawalsTotal)}
                      </span>
                      <span style={{ color: 'var(--ink)' }}>
                        Balance manual: {formatMoney(closeMetrics.depositsTotal - closeMetrics.withdrawalsTotal)}
                      </span>
                    </div>
                  </div>
                </div>
              </BentoCard>

              {/* Conteo físico y cuadre esperado vs contado */}
              <BentoCard largeRadius className="p-5 lg:p-6">
                <form onSubmit={handlePrepareCloseConfirmation} className="space-y-5">
                  <div className="flex items-start gap-3">
                    <div
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
                      style={{ backgroundColor: 'var(--surface-muted)' }}
                    >
                      <Lock size={20} />
                    </div>
                    <div>
                      <h2 className="text-lg font-bold" style={{ color: 'var(--ink)' }}>
                        Conteo de Efectivo y Cuadre de Cierre (Corte Z)
                      </h2>
                      <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                        Ingrese los billetes y monedas contados físicamente en gaveta para verificar diferencias antes de confirmar.
                      </p>
                    </div>
                  </div>

                  <DenominationGrid denominations={denominations} counts={zCounts} onChange={setZCounts} />

                  {/* Comparativa en vivo: Total esperado vs Efectivo contado vs Diferencia */}
                  <div className="grid gap-3.5 sm:grid-cols-3">
                    <div
                      className="rounded-2xl border p-4 tabular-nums"
                      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                    >
                      <div className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                        Total esperado en gaveta
                      </div>
                      <div className="mt-1 text-2xl font-bold" style={{ color: 'var(--ink)' }}>
                        {formatMoney(closeMetrics.expectedCash)}
                      </div>
                      <div className="mt-1 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                        Apertura + efectivo neto + movimientos
                      </div>
                    </div>

                    <div
                      className="rounded-2xl border p-4 tabular-nums"
                      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                    >
                      <div className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                        Efectivo físico contado
                      </div>
                      <div className="mt-1 text-2xl font-bold" style={{ color: 'var(--ink)' }}>
                        {formatMoney(countedCloseCash)}
                      </div>
                      <div className="mt-1 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                        Según desglose ingresado arriba
                      </div>
                    </div>

                    <div
                      className="rounded-2xl border p-4 tabular-nums"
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
                      <div className="text-sm font-bold">
                        {isBalanced
                          ? 'Diferencia: Caja cuadrada'
                          : isSurplus
                            ? 'Diferencia: Sobrante en caja'
                            : 'Diferencia: Faltante en caja'}
                      </div>
                      <div className="mt-1 text-2xl font-bold">
                        {closeMetrics.difference > 0
                          ? `+${formatMoney(closeMetrics.difference)}`
                          : formatMoney(closeMetrics.difference)}
                      </div>
                      <div className="mt-1 text-xs font-semibold">
                        {isBalanced
                          ? 'El conteo coincide con el saldo esperado'
                          : isSurplus
                            ? 'Efectivo contado supera lo esperado'
                            : 'Efectivo contado menor a lo esperado'}
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-sm font-bold" style={{ color: 'var(--ink)' }}>
                      Observaciones del cierre
                    </label>
                    <input
                      className="field-input text-sm font-medium"
                      value={zNotes}
                      onChange={(e) => setZNotes(e.target.value)}
                      placeholder="Opcional: vouchers entregados, justificación de diferencia, billetes deteriorados, etc."
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-3">
                    <button
                      type="button"
                      className="btn text-sm font-semibold"
                      onClick={() => setTab('drawer')}
                    >
                      Volver a gaveta
                    </button>
                    <button type="submit" disabled={busy || loadingSummary} className="btn btn-primary text-sm font-bold">
                      <CheckCircle2 size={16} />
                      Revisar resumen y confirmar cierre
                    </button>
                  </div>
                </form>
              </BentoCard>
            </div>
          )}
        </div>
      )}

      {/* Modal de confirmación final con el resumen completo del día */}
      {confirmCloseOpen && activeSession && (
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
                onClick={() => setConfirmCloseOpen(false)}
                aria-label="Cerrar ventana"
              >
                <X size={17} />
              </button>
            </div>

            <div className="space-y-4 text-sm">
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
                  {(closeSummary?.credit_payments_total ?? 0) > 0 && (
                    <div
                      className="flex items-center justify-between pl-3 text-xs font-semibold"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      <span>· Abonos de crédito recibidos</span>
                      <span className="tabular-nums">
                        {formatMoney(closeSummary?.credit_payments_total ?? 0)}
                      </span>
                    </div>
                  )}
                  {(closeSummary?.returns_total ?? 0) > 0 && (
                    <div
                      className="flex items-center justify-between pl-3 text-xs font-semibold"
                      style={{ color: 'var(--danger-ink)' }}
                    >
                      <span>· Devoluciones en turno</span>
                      <span className="tabular-nums">-{formatMoney(closeSummary?.returns_total ?? 0)}</span>
                    </div>
                  )}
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
                    {formatMoney(countedCloseCash)}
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
                    {closeMetrics.difference > 0
                      ? `+${formatMoney(closeMetrics.difference)}`
                      : formatMoney(closeMetrics.difference)}
                  </div>
                </div>
              </div>

              {zNotes.trim() && (
                <div
                  className="rounded-xl border px-3.5 py-2.5 text-xs font-medium"
                  style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)' }}
                >
                  <strong style={{ color: 'var(--ink)' }}>Observaciones:</strong> {zNotes}
                </div>
              )}
            </div>

            <div className="mt-6 flex flex-wrap justify-end gap-2.5">
              <button
                type="button"
                disabled={busy}
                className="btn text-sm font-semibold"
                onClick={() => setConfirmCloseOpen(false)}
              >
                Volver al conteo
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmDefinitiveClose()}
                className="btn btn-primary text-sm font-bold"
              >
                <CheckCircle2 size={16} />
                {busy ? 'Cerrando caja...' : 'Confirmar cierre definitivo'}
              </button>
            </div>
          </div>
        </div>
      )}
    </BentoGrid>
  );
}
