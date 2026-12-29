import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  ArrowUpDown,
  BarChart3,
  Banknote,
  CheckCircle2,
  Coins,
  History,
  TrendingUp,
  FileSpreadsheet,
  Lock,
  RefreshCw,
  Repeat,
  ShieldCheck,
  Vault,
  Wallet,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { DateRangeFilter } from '@/components/ui/DateRangeFilter';
import { toLocalDayKey, isInDateRange, makeDateRange, resolveDateRange, type DateRangeValue } from '@/lib/dateRange';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { DenominationGrid, countsToBreakdown, emptyDenominationCounts } from '@/components/DenominationGrid';
import { CloseCashModal, ORDERED_METHODS, PAYMENT_METHOD_LABELS, computeCloseMetrics } from '@/components/CloseCashModal';
import { ExchangeBillsPanel } from '@/components/ExchangeBillsPanel';
import { useApp } from '@/context/AppContext';
import { breakdownTotal, denominationLabel, greedyCashBreakdown, isUsdValue, planChange, type Breakdown } from '@/lib/coinChange';
import { exportToPdf } from '@/lib/exportUtils';
import { formatMoney, round2 } from '@/lib/money';
import {
  fetchCashMovementsHistory,
  fetchCashSessionsHistory,
  fetchSessionCashPayments,
  filterSupportedDenominations,
  getCashSessionSummary,
  openCashSession,
  registerCashMovement,
} from '@/services/posBackend';
import type { CashMovementRow, CashSessionRow, PaymentMethod } from '@/types/database';
import type { CashSessionSummary } from '@/types/domain';
import { toErrorMessage } from '@/services/syncEngine';

type CashTab = 'drawer' | 'movement' | 'exchange' | 'x_cut' | 'z_close';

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
  // Monto total directo (sin obligar a llenar el desglose por denominaciones)
  const [movDirectAmount, setMovDirectAmount] = useState('');

  // Efectivo del turno: pagos en efectivo por venta y resumen (para tarjetas estimadas)
  const [sessionCashPayments, setSessionCashPayments] = useState<number[]>([]);
  const [liveSummary, setLiveSummary] = useState<CashSessionSummary | null>(null);

  // Historial de cierres / turnos de caja
  const [sessionHistory, setSessionHistory] = useState<CashSessionRow[]>([]);
  const [historyNames, setHistoryNames] = useState<Record<string, string>>({});
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [sessionRange, setSessionRange] = useState<DateRangeValue>(() => makeDateRange('all'));
  const sessionsFiltered = sessionRange.preset !== 'all';

  // Historial de entradas y retiros manuales de efectivo
  const [movHistory, setMovHistory] = useState<CashMovementRow[]>([]);
  const [movHistoryNames, setMovHistoryNames] = useState<Record<string, string>>({});
  const [movHistorySessions, setMovHistorySessions] = useState<Record<string, string>>({});
  const [movRange, setMovRange] = useState<DateRangeValue>(() => makeDateRange('last_30'));
  const { from: movHistoryFrom, to: movHistoryTo } = useMemo(() => resolveDateRange(movRange), [movRange]);
  const [movHistoryType, setMovHistoryType] = useState<'all' | 'deposit' | 'withdrawal'>('all');
  const [loadingMovHistory, setLoadingMovHistory] = useState(false);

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
        notify(toErrorMessage(err), 'danger');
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

  const loadSessionHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      // Sin filtro: los últimos 60 turnos. Con filtro de fecha se traen más para no cortar el rango.
      const res = await fetchCashSessionsHistory(sessionsFiltered ? 1000 : 60);
      setSessionHistory(res.sessions);
      setHistoryNames(res.names);
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    } finally {
      setLoadingHistory(false);
    }
  }, [notify, sessionsFiltered]);

  const visibleSessions = useMemo(() => {
    if (!sessionsFiltered) return sessionHistory;
    const range = resolveDateRange(sessionRange);
    return sessionHistory.filter((s) => isInDateRange(s.opened_at, range));
  }, [sessionHistory, sessionRange, sessionsFiltered]);

  useEffect(() => {
    void loadSessionHistory();
  }, [loadSessionHistory, activeSession?.id]);

  const loadMovHistory = useCallback(async () => {
    setLoadingMovHistory(true);
    try {
      const res = await fetchCashMovementsHistory({
        from: movHistoryFrom || undefined,
        to: movHistoryTo || undefined,
        type: movHistoryType,
      });
      setMovHistory(res.movements);
      setMovHistoryNames(res.names);
      setMovHistorySessions(res.sessionOpenedAt);
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    } finally {
      setLoadingMovHistory(false);
    }
  }, [notify, movHistoryFrom, movHistoryTo, movHistoryType]);

  // Recarga al cambiar filtros, al abrir/cerrar turno y tras cada movimiento (cambia la gaveta)
  useEffect(() => {
    void loadMovHistory();
  }, [loadMovHistory, activeSession?.id, drawer]);

  const movHistoryTotals = useMemo(() => {
    let deposits = 0;
    let withdrawals = 0;
    let depositsCount = 0;
    let withdrawalsCount = 0;
    for (const m of movHistory) {
      const abs = Math.abs(Number(m.amount));
      if (m.movement_type === 'deposit') {
        deposits += abs;
        depositsCount++;
      } else {
        withdrawals += abs;
        withdrawalsCount++;
      }
    }
    return {
      deposits: round2(deposits),
      withdrawals: round2(withdrawals),
      net: round2(deposits - withdrawals),
      depositsCount,
      withdrawalsCount,
    };
  }, [movHistory]);

  // Recalcula el efectivo del turno cada vez que cambia la gaveta (ventas, entradas, retiros)
  useEffect(() => {
    if (!activeSession) {
      setSessionCashPayments([]);
      setLiveSummary(null);
      return;
    }
    let cancelled = false;
    void Promise.all([fetchSessionCashPayments(activeSession.id), getCashSessionSummary(activeSession.id)])
      .then(([pays, sum]) => {
        if (cancelled) return;
        setSessionCashPayments(pays);
        setLiveSummary(sum);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeSession, drawer]);

  /**
   * Efectivo estimado en caja dividido en billetes y monedas. En cada pago en efectivo, las
   * decenas van a billetes (el billete más pequeño es C$ 10) y las unidades/fracciones a monedas.
   * Ej.: un pago de C$ 34 → C$ 30 en billetes y C$ 4 en monedas.
   */
  const cashEstimate = useMemo(() => {
    const splitAmount = (amount: number) => {
      const safe = Math.max(0, round2(amount));
      const bills = Math.floor(safe / 10) * 10;
      return { bills, coins: round2(safe - bills) };
    };
    const kindOf = (value: number) => denominations.find((d) => Math.abs(d.value - value) < 0.001)?.kind ?? (value >= 10 ? 'bill' : 'coin');
    const splitBreakdown = (bd: Breakdown) => {
      let bills = 0;
      let coins = 0;
      for (const e of bd) {
        if (kindOf(e.value) === 'bill') bills += e.value * e.qty;
        else coins += e.value * e.qty;
      }
      return { bills: round2(bills), coins: round2(coins) };
    };

    let bills = 0;
    let coins = 0;
    // Fondo inicial
    const openingBd = Array.isArray(activeSession?.opening_breakdown)
      ? (activeSession?.opening_breakdown as unknown as Breakdown)
      : [];
    const opening = openingBd.length > 0 ? splitBreakdown(openingBd) : splitAmount(activeSession?.opening_amount ?? 0);
    bills += opening.bills;
    coins += opening.coins;
    // Ventas en efectivo
    let salesCash = 0;
    for (const amount of sessionCashPayments) {
      const s = splitAmount(amount);
      bills += s.bills;
      coins += s.coins;
      salesCash += amount;
    }
    // Entradas y retiros manuales
    let deposits = 0;
    for (const m of liveSummary?.movements ?? []) {
      const s = splitAmount(Math.abs(m.amount));
      if (m.type === 'deposit') {
        bills += s.bills;
        coins += s.coins;
        deposits += Math.abs(m.amount);
      } else {
        bills -= s.bills;
        coins -= s.coins;
      }
    }
    return {
      bills: round2(Math.max(0, bills)),
      coins: round2(Math.max(0, coins)),
      cashIn: round2(salesCash + deposits),
      salesCash: round2(salesCash),
      deposits: round2(deposits),
    };
  }, [activeSession, sessionCashPayments, liveSummary, denominations]);

  // Los dólares no cuentan para la salud de sencillo
  const sencilloCount = denominations.filter((d) => !isUsdValue(d.value)).length;

  // Dólares que entraron con otra tasa: siguen en la gaveta con el valor que tenían ese momento
  const drawerRows = useMemo(
    () => [
      ...denominations,
      ...drawer
        .filter((d) => d.qty > 0 && isUsdValue(d.value) && !denominations.some((x) => x.value === d.value))
        .map((d) => ({ value: d.value, kind: 'bill' as const, label: denominationLabel(d.value), low_threshold: 0, active: true })),
    ],
    [denominations, drawer],
  );

  const drawerStats = useMemo(() => {
    let billsTotal = 0;
    let coinsTotal = 0;
    let totalPieces = 0;
    for (const d of drawerRows) {
      const qty = drawer.find((x) => x.value === d.value)?.qty ?? 0;
      totalPieces += qty;
      if (d.kind === 'bill') billsTotal += d.value * qty;
      else coinsTotal += d.value * qty;
    }
    const optimalDenoms = Math.max(0, sencilloCount - validLowCoins.length);
    return { billsTotal, coinsTotal, totalPieces, optimalDenoms };
  }, [drawerRows, drawer, sencilloCount, validLowCoins.length]);

  const openGridTotal = useMemo(
    () => breakdownTotal(countsToBreakdown(denominations, openCounts)),
    [denominations, openCounts],
  );

  const hasDirectOpening = directOpenAmount.trim() !== '';
  const parsedDirectOpening = hasDirectOpening ? Math.max(0, Number(directOpenAmount) || 0) : 0;
  const effectiveOpenAmount = hasDirectOpening ? round2(parsedDirectOpening) : openGridTotal;

  const countedCloseCash = useMemo(
    () => breakdownTotal(countsToBreakdown(denominations, zCounts, drawer)),
    [denominations, zCounts, drawer],
  );

  const closeMetrics = useMemo(
    () => computeCloseMetrics(closeSummary, activeSession?.opening_amount ?? 0, currentDrawerTotal, countedCloseCash),
    [closeSummary, activeSession, currentDrawerTotal, countedCloseCash],
  );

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
      notify(toErrorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession) return;
    setBusy(true);
    try {
      let bd = countsToBreakdown(denominations, movCounts, movType === 'withdrawal' ? drawer : undefined);
      const direct = round2(Math.max(0, Number(movDirectAmount) || 0));
      if (direct > 0) {
        // Monto directo: se intenta armar el desglose automáticamente; si no es posible
        // (caja sin denominaciones registradas o sin piezas exactas) se registra solo el monto.
        const isRegistered = (b: Breakdown) =>
          b.every((e) => denominations.some((d) => Math.abs(d.value - e.value) < 0.001));
        if (movType === 'deposit') {
          const auto = greedyCashBreakdown(direct, denominations);
          bd = isRegistered(auto) && Math.abs(breakdownTotal(auto) - direct) < 0.001 ? auto : [];
        } else {
          const plan = planChange(direct, drawer);
          bd = plan.exact ? plan.exact.breakdown : [];
        }
      }
      await registerCashMovement(activeSession.id, selectedRegister.id, movType, bd, movReason, direct);
      await refreshSession();
      setMovCounts(emptyDenominationCounts(denominations));
      setMovDirectAmount('');
      setMovReason('');
      setTab('drawer');
      notify('Movimiento de efectivo registrado.', 'ok');
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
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
      notify(toErrorMessage(err), 'danger');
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

  const exportZReportPdf = (sum: CashSessionSummary) => {
    const depositsSum = round2(
      sum.movements.filter((m) => m.type === 'deposit').reduce((acc, m) => acc + Math.abs(m.amount), 0),
    );
    const withdrawalsSum = round2(
      sum.movements.filter((m) => m.type === 'withdrawal').reduce((acc, m) => acc + Math.abs(m.amount), 0),
    );

    exportToPdf({
      filename: `cierre-caja-${sum.register.code}-${toLocalDayKey(new Date())}`,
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
        { label: 'Abonos de clientes en turno', value: formatMoney(sum.credit_payments_total) },
        { label: 'Devoluciones en turno', value: formatMoney(sum.returns_total) },
        { label: 'Entradas manuales de efectivo', value: formatMoney(depositsSum) },
        { label: 'Salidas / Retiros manuales de efectivo', value: formatMoney(withdrawalsSum) },
        { label: 'Total esperado en gaveta', value: formatMoney(sum.expected_cash ?? 0) },
        { label: 'Efectivo físico contado', value: formatMoney(sum.counted_cash ?? 0) },
        {
          label:
            Math.abs(sum.difference ?? 0) < 0.005
              ? 'Diferencia (Caja cuadrada)'
              : (sum.difference ?? 0) > 0
                ? 'Sobrante de caja'
                : 'Faltante de caja',
          value: formatMoney(Math.abs(sum.difference ?? 0)),
        },
      ],
      footerNote: sum.session.closing_notes ? `Observaciones: ${sum.session.closing_notes}` : undefined,
    });
  };

  const healthyDenomPct =
    sencilloCount > 0 ? Math.round((drawerStats.optimalDenoms / sencilloCount) * 100) : 100;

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

      {/* Franja ejecutiva Bento de tarjetas */}
      <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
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
            <span>Ingresos de efectivo a caja</span>
            <TrendingUp size={16} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight tabular-nums" style={{ color: 'var(--ok-ink)' }}>
            <AnimatedCounter value={cashEstimate.cashIn} format="currency" />
          </div>
          <div className="mt-2 text-xs font-medium tabular-nums" style={{ color: 'var(--ink-muted)' }}>
            Ventas {formatMoney(cashEstimate.salesCash)} · Entradas {formatMoney(cashEstimate.deposits)}
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            <span>Billetes estimado en caja</span>
            <Banknote size={16} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight tabular-nums" style={{ color: 'var(--ink)' }}>
            <AnimatedCounter value={cashEstimate.bills} format="currency" />
          </div>
          <div className="mt-2 text-xs font-medium tabular-nums" style={{ color: 'var(--ink-muted)' }}>
            Conteo físico en gaveta: {formatMoney(drawerStats.billsTotal)}
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            <span>Monedas estimado en caja</span>
            <Coins size={16} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight tabular-nums" style={{ color: 'var(--ink)' }}>
            <AnimatedCounter value={cashEstimate.coins} format="currency" />
          </div>
          <div className="mt-2 text-xs font-medium tabular-nums" style={{ color: 'var(--ink-muted)' }}>
            Conteo físico en gaveta: {formatMoney(drawerStats.coinsTotal)}
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            <span>Salud de sencillo (RF-13)</span>
            <ShieldCheck size={16} />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2 tabular-nums">
            <span className="text-2xl font-bold" style={{ color: 'var(--ink)' }}>
              {drawerStats.optimalDenoms}/{sencilloCount}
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
                <AnimatedCounter value={Math.abs(zResult.difference ?? 0)} format="currency" />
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
                    .map((c) => `${denominationLabel(c.value)}: ${c.qty} disponibles (umbral ${c.threshold})`)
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
              { value: 'exchange', label: 'Cambiar billete', icon: <Repeat size={14} /> },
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
                    {drawerRows.map((d) => {
                      const qty = drawer.find((x) => x.value === d.value)?.qty ?? 0;
                      const low = d.low_threshold > 0 && qty < d.low_threshold;
                      return (
                        <tr key={d.value}>
                          <td className="text-sm font-bold tabular-nums" style={{ color: 'var(--ink)' }}>
                            {d.label}
                            {isUsdValue(d.value) && (
                              <span className="ml-1.5 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                                = {formatMoney(d.value)}
                              </span>
                            )}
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

                <div
                  className="grid gap-3 rounded-xl border p-4 sm:grid-cols-12 sm:items-end"
                  style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--surface-muted)' }}
                >
                  <div className="sm:col-span-5">
                    <label className="mb-1.5 block text-sm font-bold" style={{ color: 'var(--ink)' }}>
                      {movType === 'deposit' ? 'Monto a reponer (C$)' : 'Monto a retirar (C$)'}
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="0.5"
                      inputMode="decimal"
                      className="field-input text-lg font-bold tabular-nums"
                      placeholder="0.00"
                      value={movDirectAmount}
                      onChange={(e) => setMovDirectAmount(e.target.value)}
                    />
                  </div>
                  <p className="text-sm font-medium sm:col-span-7" style={{ color: 'var(--ink-muted)' }}>
                    Escriba el monto total directamente; el desglose por denominaciones es opcional y se calcula solo.
                    Si prefiere indicar las piezas, deje este campo vacío y use la tabla de abajo.
                  </p>
                </div>

                {!movDirectAmount.trim() && (
                  <DenominationGrid
                    denominations={denominations}
                    counts={movCounts}
                    onChange={setMovCounts}
                    availableInDrawer={drawer}
                    usdFromDrawer={movType === 'withdrawal' ? drawer : undefined}
                  />
                )}

                <div className="flex justify-end">
                  <button type="submit" disabled={busy} className="btn btn-primary text-sm font-bold">
                    {busy ? 'Guardando...' : 'Aplicar movimiento a gaveta'}
                  </button>
                </div>
              </form>
            </BentoCard>
          )}

          {tab === 'exchange' && (
            <BentoCard largeRadius className="p-5">
              <ExchangeBillsPanel denominations={denominations} onCancel={() => setTab('drawer')} />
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
                        (method) =>
                          (method !== 'store_credit' && method !== 'credit') || (closeMetrics.byMethod[method] ?? 0) > 0,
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
                      {(['cash', 'card', 'transfer', 'store_credit'] as const)
                .filter((k) => (closeSummary?.returns_by_method?.[k] ?? 0) > 0)
                .map((k) => (
                  <div key={k} className="flex items-center justify-between pl-6 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    <span>{{ cash: 'En efectivo', card: 'A tarjeta', transfer: 'Por transferencia', store_credit: 'Nota de crédito' }[k]}</span>
                    <span className="tabular-nums">-{formatMoney(closeSummary?.returns_by_method?.[k] ?? 0)}</span>
                  </div>
                ))}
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

                  <DenominationGrid denominations={denominations} counts={zCounts} onChange={setZCounts} usdFromDrawer={drawer} showDirectTotal />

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
                        {isBalanced
                          ? formatMoney(0)
                          : `${isSurplus ? '+' : '−'}${formatMoney(Math.abs(closeMetrics.difference))}`}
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

      {/* Historial de entradas y retiros manuales de efectivo */}
      <BentoCard largeRadius className="overflow-hidden">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b px-5 py-4" style={{ borderColor: 'var(--border)' }}>
          <h2 className="form-section-title">
            <ArrowUpDown size={16} /> Historial de Entradas y Retiros de Caja
          </h2>
          <div className="flex flex-wrap items-end gap-2">
            <DateRangeFilter value={movRange} onChange={setMovRange} />
            <label className="flex flex-col gap-1 text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
              Tipo
              <select
                className="field-input w-40 text-base font-semibold"
                value={movHistoryType}
                onChange={(e) => setMovHistoryType(e.target.value as 'all' | 'deposit' | 'withdrawal')}
              >
                <option value="all">Todos</option>
                <option value="deposit">Entradas</option>
                <option value="withdrawal">Retiros</option>
              </select>
            </label>
            <button type="button" className="btn text-sm font-semibold" onClick={() => void loadMovHistory()} disabled={loadingMovHistory}>
              <RefreshCw size={15} /> Actualizar
            </button>
          </div>
        </div>

        {/* Totales del período filtrado */}
        <div className="grid grid-cols-2 gap-3 border-b px-5 py-4 md:grid-cols-4" style={{ borderColor: 'var(--border)' }}>
          <div>
            <p className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>Entradas</p>
            <p className="text-xl font-bold tabular-nums" style={{ color: 'var(--ok-ink)' }}>
              +{formatMoney(movHistoryTotals.deposits)}
            </p>
            <p className="text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>{movHistoryTotals.depositsCount} movimiento(s)</p>
          </div>
          <div>
            <p className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>Retiros</p>
            <p className="text-xl font-bold tabular-nums" style={{ color: 'var(--danger-ink)' }}>
              -{formatMoney(movHistoryTotals.withdrawals)}
            </p>
            <p className="text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>{movHistoryTotals.withdrawalsCount} movimiento(s)</p>
          </div>
          <div>
            <p className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>Balance neto</p>
            <p
              className="text-xl font-bold tabular-nums"
              style={{ color: movHistoryTotals.net >= 0 ? 'var(--ok-ink)' : 'var(--danger-ink)' }}
            >
              {movHistoryTotals.net >= 0 ? '+' : '-'}
              {formatMoney(Math.abs(movHistoryTotals.net))}
            </p>
          </div>
          <div>
            <p className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>Total de movimientos</p>
            <p className="text-xl font-bold tabular-nums">{movHistory.length}</p>
          </div>
        </div>

        {movHistory.length === 0 ? (
          <p className="p-6 text-center text-base font-medium" style={{ color: 'var(--ink-muted)' }}>
            {loadingMovHistory ? 'Cargando movimientos...' : 'No hay entradas ni retiros en el período seleccionado.'}
          </p>
        ) : (
          <div className="max-h-[480px] overflow-auto">
            <table className="data-table w-full text-base">
              <thead>
                <tr className="text-left">
                  <th>Fecha y hora</th>
                  <th>Tipo</th>
                  <th className="text-right">Monto</th>
                  <th>Motivo</th>
                  <th>Usuario</th>
                  <th>Sesión de caja</th>
                </tr>
              </thead>
              <tbody>
                {movHistory.map((m) => {
                  const isDeposit = m.movement_type === 'deposit';
                  const reg = ctx.registers.find((r) => r.id === m.register_id);
                  const openedAt = movHistorySessions[m.session_id];
                  return (
                    <tr key={m.id}>
                      <td className="tabular-nums font-medium">{new Date(m.created_at).toLocaleString('es-NI')}</td>
                      <td>
                        <span
                          className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-sm font-bold"
                          style={{
                            backgroundColor: isDeposit ? 'var(--ok-bg)' : 'var(--danger-bg)',
                            borderColor: isDeposit ? 'var(--ok-border)' : 'var(--danger-border)',
                            color: isDeposit ? 'var(--ok-ink)' : 'var(--danger-ink)',
                          }}
                        >
                          {isDeposit ? <ArrowDownCircle size={14} /> : <ArrowUpCircle size={14} />}
                          {isDeposit ? 'Entrada' : 'Retiro'}
                        </span>
                      </td>
                      <td
                        className="text-right font-bold tabular-nums"
                        style={{ color: isDeposit ? 'var(--ok-ink)' : 'var(--danger-ink)' }}
                      >
                        {isDeposit ? '+' : '-'}
                        {formatMoney(Math.abs(Number(m.amount)))}
                      </td>
                      <td className="font-medium">{m.reason || (isDeposit ? 'Ingreso manual' : 'Retiro manual')}</td>
                      <td className="font-semibold">{(m.user_id && movHistoryNames[m.user_id]) || '—'}</td>
                      <td className="text-sm font-medium">
                        {reg ? `${reg.name} (${reg.code})` : 'Caja'}
                        {openedAt ? ` · turno del ${new Date(openedAt).toLocaleString('es-NI')}` : ''}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </BentoCard>

      {/* Historial de cierres / turnos de caja */}
      <BentoCard largeRadius className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-4" style={{ borderColor: 'var(--border)' }}>
          <h2 className="form-section-title">
            <History size={16} /> Historial de Cierres / Turnos de Caja
          </h2>
          <div className="flex flex-wrap items-end gap-2">
            <DateRangeFilter value={sessionRange} onChange={setSessionRange} label="Apertura" />
            <button type="button" className="btn text-sm font-semibold" onClick={() => void loadSessionHistory()} disabled={loadingHistory}>
              <RefreshCw size={15} /> Actualizar
            </button>
          </div>
        </div>
        {visibleSessions.length === 0 ? (
          <p className="p-6 text-center text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
            {loadingHistory
              ? 'Cargando historial...'
              : sessionsFiltered
                ? 'No hay turnos de caja en el rango seleccionado.'
                : 'Aún no hay turnos de caja registrados.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table w-full text-sm">
              <thead>
                <tr className="text-left">
                  <th>Caja</th>
                  <th>Apertura</th>
                  <th>Cierre</th>
                  <th>Abrió / Cerró</th>
                  <th className="text-right">Fondo inicial</th>
                  <th className="text-right">Esperado</th>
                  <th className="text-right">Contado</th>
                  <th className="text-right">Diferencia</th>
                  <th>Estado</th>
                </tr>
              </thead>
              <tbody>
                {visibleSessions.map((s) => {
                  const reg = ctx.registers.find((r) => r.id === s.register_id);
                  const diff = s.difference ?? 0;
                  return (
                    <tr key={s.id}>
                      <td className="font-semibold">{reg ? `${reg.name} (${reg.code})` : '—'}</td>
                      <td className="tabular-nums">{new Date(s.opened_at).toLocaleString('es-NI')}</td>
                      <td className="tabular-nums">{s.closed_at ? new Date(s.closed_at).toLocaleString('es-NI') : '—'}</td>
                      <td>
                        {historyNames[s.opened_by] ?? '—'}
                        {s.closed_by ? ` / ${historyNames[s.closed_by] ?? '—'}` : ''}
                      </td>
                      <td className="text-right tabular-nums">{formatMoney(s.opening_amount)}</td>
                      <td className="text-right tabular-nums">{s.expected_cash !== null ? formatMoney(s.expected_cash) : '—'}</td>
                      <td className="text-right tabular-nums">{s.counted_cash !== null ? formatMoney(s.counted_cash) : '—'}</td>
                      <td
                        className="text-right font-bold tabular-nums"
                        style={{
                          color:
                            s.difference === null
                              ? undefined
                              : Math.abs(diff) < 0.005
                                ? 'var(--ok-ink)'
                                : diff > 0
                                  ? 'var(--warn-ink)'
                                  : 'var(--danger-ink)',
                        }}
                      >
                        {s.difference === null
                          ? '—'
                          : Math.abs(diff) < 0.005
                            ? 'Cuadrada'
                            : `${diff > 0 ? 'Sobrante' : 'Faltante'} ${formatMoney(Math.abs(diff))}`}
                      </td>
                      <td>
                        <span
                          className="inline-flex rounded-full border px-2.5 py-0.5 text-xs font-bold"
                          style={{
                            backgroundColor: s.status === 'open' ? 'var(--ok-bg)' : 'var(--surface-muted)',
                            borderColor: s.status === 'open' ? 'var(--ok-border)' : 'var(--border-strong)',
                            color: s.status === 'open' ? 'var(--ok-ink)' : 'var(--ink-muted)',
                          }}
                        >
                          {s.status === 'open' ? 'Abierto' : 'Cerrado'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </BentoCard>

      {/* Modal compartido de cierre definitivo (también se abre desde la barra superior) */}
      <CloseCashModal
        open={confirmCloseOpen}
        onClose={() => setConfirmCloseOpen(false)}
        counts={zCounts}
        notes={zNotes}
        summary={closeSummary}
        onClosed={(result) => {
          setZResult(result);
          setZCounts(emptyDenominationCounts(denominations));
          setZNotes('');
        }}
      />
    </BentoGrid>
  );
}
