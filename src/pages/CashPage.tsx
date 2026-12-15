import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  ArrowUpDown,
  BarChart3,
  Coins,
  EyeOff,
  FileSpreadsheet,
  ShieldCheck,
  Vault,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { DenominationGrid, countsToBreakdown, emptyDenominationCounts } from '@/components/DenominationGrid';
import { useApp } from '@/context/AppContext';
import { breakdownTotal } from '@/lib/coinChange';
import { exportToPdf } from '@/lib/exportUtils';
import { formatMoney } from '@/lib/money';
import {
  closeCashSessionBlind,
  getCashSessionSummary,
  openCashSession,
  registerCashMovement,
} from '@/services/posBackend';
import type { CashSessionSummary } from '@/types/domain';

type CashTab = 'drawer' | 'movement' | 'x_cut' | 'z_close';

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

  const denominations = ctx?.denominations ?? [];

  const [openCounts, setOpenCounts] = useState<Record<string, number>>(() => emptyDenominationCounts(denominations));
  const [movType, setMovType] = useState<'deposit' | 'withdrawal'>('deposit');
  const [movReason, setMovReason] = useState('');
  const [movCounts, setMovCounts] = useState<Record<string, number>>(() => emptyDenominationCounts(denominations));

  const [xSummary, setXSummary] = useState<CashSessionSummary | null>(null);
  const [zCounts, setZCounts] = useState<Record<string, number>>(() => emptyDenominationCounts(denominations));
  const [zNotes, setZNotes] = useState('');
  const [zResult, setZResult] = useState<CashSessionSummary | null>(null);

  const [tab, setTab] = useState<CashTab>('drawer');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setOpenCounts(emptyDenominationCounts(denominations));
    setMovCounts(emptyDenominationCounts(denominations));
    setZCounts(emptyDenominationCounts(denominations));
  }, [denominations]);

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
    const optimalDenoms = Math.max(0, denominations.length - lowCoins.length);
    return { billsTotal, coinsTotal, totalPieces, optimalDenoms };
  }, [denominations, drawer, lowCoins.length]);

  if (!ctx || !selectedRegister) return null;

  const handleOpenSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const bd = countsToBreakdown(denominations, openCounts);
      const res = await openCashSession(selectedRegister.id, bd);
      await refreshSession();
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

  const handleTabChange = (next: CashTab) => {
    if (next === 'x_cut' && activeSession) {
      void handleLoadXCut();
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

  const handleCloseZ = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession) return;
    setBusy(true);
    try {
      const bd = countsToBreakdown(denominations, zCounts);
      const result = await closeCashSessionBlind(activeSession.id, bd, zNotes);
      setZResult(result);
      await refreshSession();
      notify('Cierre ciego Z completado.', 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const exportZReportPdf = (sum: CashSessionSummary) => {
    exportToPdf({
      filename: `corte-Z-${sum.register.code}-${new Date().toISOString().slice(0, 10)}`,
      title: `Cierre Ciego Z · ${sum.register.name} (${sum.register.code})`,
      subtitle: `Cajero apertura: ${sum.opened_by_name} · Ventas emitidas: ${sum.sales_count}`,
      columns: [
        { header: 'Concepto', value: (r) => r.label },
        { header: 'Monto', value: (r) => r.value },
      ],
      rows: [
        { label: 'Fondo inicial', value: formatMoney(sum.session.opening_amount) },
        { label: 'Ventas totales del turno', value: formatMoney(sum.sales_total) },
        { label: 'IVA recaudado', value: formatMoney(sum.tax_total) },
        { label: 'Abonos de clientes', value: formatMoney(sum.credit_payments_total) },
        { label: 'Devoluciones en turno', value: formatMoney(sum.returns_total) },
        { label: 'Efectivo esperado en gaveta', value: formatMoney(sum.expected_cash ?? 0) },
        { label: 'Efectivo contado (arqueo ciego)', value: formatMoney(sum.counted_cash ?? 0) },
        { label: 'Diferencia (Sobrante / Faltante)', value: formatMoney(sum.difference ?? 0) },
      ],
      footerNote: sum.session.closing_notes ? `Observaciones: ${sum.session.closing_notes}` : undefined,
    });
  };

  const billsRatioPct =
    currentDrawerTotal > 0 ? Math.round((drawerStats.billsTotal / currentDrawerTotal) * 100) : 0;
  const healthyDenomPct =
    denominations.length > 0 ? Math.round((drawerStats.optimalDenoms / denominations.length) * 100) : 100;

  return (
    <BentoGrid className="mx-auto max-w-[1400px] space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Control de Caja y Gaveta CAJA 3</h1>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
            Apertura por denominación, inventario físico en tiempo real, entradas/retiros, Corte X y Arqueo Ciego Z
          </p>
        </div>
        {ctx.registers.length > 1 && (
          <select
            className="field-input w-auto text-xs font-medium"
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
      </div>

      {/* Franja ejecutiva Bento de 4 tarjetas */}
      <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        <BentoCard hero className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium" style={{ color: 'var(--hero-muted)' }}>
              Efectivo físico en gaveta
            </span>
            <span
              className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium"
              style={{
                borderColor: 'rgba(255,255,255,0.14)',
                backgroundColor: 'rgba(255,255,255,0.08)',
              }}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: activeSession ? '#10b981' : '#f59e0b' }}
              />
              {activeSession ? 'En turno' : 'Cerrada'}
            </span>
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={currentDrawerTotal} format="currency" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--hero-muted)' }}>
            {selectedRegister.name} ({selectedRegister.code}) · Pin RJ11 #{selectedRegister.drawer_pin}
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Fondo inicial del turno</span>
            <Vault size={15} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={activeSession?.opening_amount ?? 0} format="currency" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {activeSession
              ? `Abierto ${new Date(activeSession.opened_at).toLocaleString('es-NI')}`
              : 'Pendiente de apertura'}
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Composición Billetes / Monedas</span>
            <Coins size={15} />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2 tabular-nums">
            <span className="text-lg font-bold">{formatMoney(drawerStats.billsTotal)}</span>
            <span className="text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
              {formatMoney(drawerStats.coinsTotal)} mon.
            </span>
          </div>
          <div className="mt-2.5 space-y-1">
            <div
              className="flex h-1.5 w-full overflow-hidden rounded-full"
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
            <div className="flex justify-between text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
              <span>{billsRatioPct}% billetes</span>
              <span>{drawerStats.totalPieces} piezas totales</span>
            </div>
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Salud de sencillo (RF-13)</span>
            <ShieldCheck size={15} />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2 tabular-nums">
            <span className="text-2xl font-bold">
              {drawerStats.optimalDenoms}/{denominations.length}
            </span>
            <span
              className="rounded-full border px-2 py-0.5 text-[11px] font-semibold"
              style={{
                backgroundColor: lowCoins.length === 0 ? 'var(--ok-bg)' : 'var(--warn-bg)',
                borderColor: lowCoins.length === 0 ? 'var(--ok-border)' : 'var(--warn-border)',
                color: lowCoins.length === 0 ? 'var(--ok-ink)' : 'var(--warn-ink)',
              }}
            >
              {lowCoins.length === 0 ? 'Óptimo' : `${lowCoins.length} bajo mínimo`}
            </span>
          </div>
          <div className="mt-2.5">
            <div
              className="flex h-1.5 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--surface-muted)' }}
            >
              <div
                className="h-full transition-all"
                style={{
                  width: `${healthyDenomPct}%`,
                  backgroundColor: lowCoins.length === 0 ? 'var(--brand-emerald)' : 'var(--brand-amber)',
                }}
              />
            </div>
          </div>
        </BentoCard>
      </div>

      {zResult && (
        <BentoCard largeRadius className="space-y-3.5 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold">Resultado del Cierre Ciego Z · {zResult.register.name}</h2>
              <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                Cajero: {zResult.opened_by_name} · Facturas emitidas: {zResult.sales_count}
              </p>
            </div>
            <button type="button" className="btn text-xs" onClick={() => exportZReportPdf(zResult)}>
              <FileSpreadsheet size={14} /> Exportar Corte Z en PDF
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div
              className="rounded-2xl border p-3.5 tabular-nums"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
            >
              <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                Efectivo esperado por el sistema
              </div>
              <div className="mt-1 text-xl font-bold">
                <AnimatedCounter value={zResult.expected_cash ?? 0} format="currency" />
              </div>
            </div>
            <div
              className="rounded-2xl border p-3.5 tabular-nums"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
            >
              <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                Efectivo físico contado
              </div>
              <div className="mt-1 text-xl font-bold">
                <AnimatedCounter value={zResult.counted_cash ?? 0} format="currency" />
              </div>
            </div>
            <div
              className="rounded-2xl border p-3.5 tabular-nums"
              style={{
                backgroundColor: (zResult.difference ?? 0) === 0 ? 'var(--ok-bg)' : 'var(--warn-bg)',
                borderColor: (zResult.difference ?? 0) === 0 ? 'var(--ok-border)' : 'var(--warn-border)',
                color: (zResult.difference ?? 0) === 0 ? 'var(--ok-ink)' : 'var(--warn-ink)',
              }}
            >
              <div className="text-xs font-semibold">
                {(zResult.difference ?? 0) === 0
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
        <BentoCard largeRadius className="p-5">
          <form onSubmit={handleOpenSession} className="space-y-4">
            <div className="flex items-center gap-2.5">
              <div
                className="flex h-10 w-10 items-center justify-center rounded-xl"
                style={{ backgroundColor: 'var(--surface-muted)' }}
              >
                <Vault size={18} />
              </div>
              <div>
                <h2 className="text-base font-semibold">Apertura de turno en {selectedRegister.name} (RF-11)</h2>
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  Ingrese la cantidad física de billetes y monedas disponibles al iniciar el turno.
                </p>
              </div>
            </div>

            <DenominationGrid denominations={denominations} counts={openCounts} onChange={setOpenCounts} />

            <div className="flex justify-end">
              <button type="submit" disabled={busy} className="btn btn-primary">
                {busy ? 'Abriendo turno...' : 'Abrir turno de caja'}
              </button>
            </div>
          </form>
        </BentoCard>
      ) : (
        <div className="space-y-4">
          {lowCoins.length > 0 && (
            <div
              className="flex items-start gap-2.5 rounded-2xl border p-3.5 text-xs"
              style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-ink)' }}
            >
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <div>
                <div className="font-semibold">Denominaciones por debajo del mínimo configurado (RF-13)</div>
                <div className="mt-0.5">
                  {lowCoins.map((c) => `C$ ${c.value}: ${c.qty} disponibles (umbral ${c.threshold})`).join(' · ')}
                </div>
              </div>
            </div>
          )}

          <PillTabs
            layoutId="cash-module-tabs"
            value={tab}
            onChange={handleTabChange}
            options={[
              { value: 'drawer', label: 'Inventario en gaveta', icon: <Vault size={13} /> },
              { value: 'movement', label: 'Entrada / Retiro', icon: <ArrowUpDown size={13} /> },
              { value: 'x_cut', label: 'Corte parcial X', icon: <BarChart3 size={13} /> },
              { value: 'z_close', label: 'Cierre ciego Z', icon: <EyeOff size={13} /> },
            ]}
          />

          {tab === 'drawer' && (
            <BentoCard largeRadius className="overflow-hidden">
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-4"
                style={{ borderColor: 'var(--divider)' }}
              >
                <div>
                  <h2 className="text-sm font-semibold">Desglose de piezas en {selectedRegister.name}</h2>
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Cada cobro en efectivo suma los billetes recibidos y resta el vuelto entregado automáticamente
                  </p>
                </div>
                <button
                  type="button"
                  className="btn min-h-0 px-3 py-1.5 text-xs"
                  onClick={() => setTab('movement')}
                >
                  <ArrowDownCircle size={13} /> Reponer sencillo
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Denominación</th>
                      <th>Tipo</th>
                      <th className="text-right">Piezas disponibles</th>
                      <th className="text-right">Umbral mínimo</th>
                      <th>Estado</th>
                      <th className="text-right">Subtotal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {denominations.map((d) => {
                      const qty = drawer.find((x) => x.value === d.value)?.qty ?? 0;
                      const low = d.low_threshold > 0 && qty < d.low_threshold;
                      return (
                        <tr key={d.value}>
                          <td className="font-semibold tabular-nums">{d.label}</td>
                          <td>
                            <span className="status-pill">
                              {d.kind === 'bill' ? 'Billete' : 'Moneda'}
                            </span>
                          </td>
                          <td className="text-right font-semibold tabular-nums">{qty}</td>
                          <td className="text-right text-xs tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                            {d.low_threshold > 0 ? d.low_threshold : '-'}
                          </td>
                          <td>
                            <span
                              className="inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                              style={{
                                backgroundColor: low ? 'var(--warn-bg)' : 'var(--ok-bg)',
                                borderColor: low ? 'var(--warn-border)' : 'var(--ok-border)',
                                color: low ? 'var(--warn-ink)' : 'var(--ok-ink)',
                              }}
                            >
                              {low ? 'Bajo sencillo' : 'Óptimo'}
                            </span>
                          </td>
                          <td className="text-right font-bold tabular-nums">{formatMoney(d.value * qty)}</td>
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
                  <h2 className="text-base font-semibold">Registrar entrada o salida de efectivo (RF-15)</h2>
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Todo ingreso de sencillo o retiro hacia caja fuerte actualiza el inventario de piezas y queda auditado.
                  </p>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-semibold">Tipo de movimiento</label>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className={`btn flex-1 text-xs ${movType === 'deposit' ? 'btn-primary' : ''}`}
                        onClick={() => setMovType('deposit')}
                      >
                        <ArrowDownCircle size={14} /> Entrada (sencillo)
                      </button>
                      <button
                        type="button"
                        className={`btn flex-1 text-xs ${movType === 'withdrawal' ? 'btn-primary' : ''}`}
                        onClick={() => setMovType('withdrawal')}
                      >
                        <ArrowUpCircle size={14} /> Retiro / Gasto
                      </button>
                    </div>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-semibold">Motivo obligatorio *</label>
                    <input
                      required
                      className="field-input"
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
                  <button type="submit" disabled={busy} className="btn btn-primary">
                    {busy ? 'Guardando...' : 'Aplicar movimiento a gaveta'}
                  </button>
                </div>
              </form>
            </BentoCard>
          )}

          {tab === 'x_cut' && xSummary && (
            <BentoCard largeRadius className="space-y-4 p-5">
              <div>
                <h2 className="text-base font-semibold">Corte parcial X · Turno activo</h2>
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  Consulta operativa del turno sin cerrar la sesión de caja.
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-4">
                <div
                  className="rounded-2xl border p-3.5 tabular-nums"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                >
                  <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Facturas emitidas
                  </div>
                  <div className="mt-1 text-xl font-bold">
                    <AnimatedCounter value={xSummary.sales_count} format="integer" />
                  </div>
                </div>
                <div
                  className="rounded-2xl border p-3.5 tabular-nums"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                >
                  <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Ventas acumuladas
                  </div>
                  <div className="mt-1 text-xl font-bold">
                    <AnimatedCounter value={xSummary.sales_total} format="currency" />
                  </div>
                </div>
                <div
                  className="rounded-2xl border p-3.5 tabular-nums"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                >
                  <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Abonos cobrados
                  </div>
                  <div className="mt-1 text-xl font-bold">
                    <AnimatedCounter value={xSummary.credit_payments_total} format="currency" />
                  </div>
                </div>
                <div
                  className="rounded-2xl border p-3.5 tabular-nums"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                >
                  <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Efectivo esperado
                  </div>
                  <div className="mt-1 text-xl font-bold">
                    {xSummary.expected_cash !== undefined ? (
                      <AnimatedCounter value={xSummary.expected_cash} format="currency" />
                    ) : (
                      <span className="text-sm">Oculto (arqueo ciego)</span>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid gap-3 text-xs sm:grid-cols-2">
                <div className="rounded-2xl border p-4" style={{ borderColor: 'var(--border)' }}>
                  <div className="mb-2 font-semibold">Desglose por método de pago</div>
                  {Object.entries(xSummary.by_method).length === 0 ? (
                    <p style={{ color: 'var(--ink-muted)' }}>Sin ventas registradas en este turno.</p>
                  ) : (
                    Object.entries(xSummary.by_method).map(([m, val]) => (
                      <div key={m} className="flex justify-between border-b py-1.5 last:border-b-0" style={{ borderColor: 'var(--border)' }}>
                        <span className="uppercase" style={{ color: 'var(--ink-muted)' }}>{m}</span>
                        <span className="font-semibold tabular-nums">{formatMoney(val ?? 0)}</span>
                      </div>
                    ))
                  )}
                </div>

                <div className="rounded-2xl border p-4" style={{ borderColor: 'var(--border)' }}>
                  <div className="mb-2 font-semibold">Entradas y retiros manuales</div>
                  {xSummary.movements.length === 0 ? (
                    <p style={{ color: 'var(--ink-muted)' }}>Sin movimientos manuales en este turno.</p>
                  ) : (
                    xSummary.movements.map((m, idx) => (
                      <div key={idx} className="flex justify-between border-b py-1.5 last:border-b-0" style={{ borderColor: 'var(--border)' }}>
                        <span>{m.reason}</span>
                        <span className="font-semibold tabular-nums">{formatMoney(m.amount)}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </BentoCard>
          )}

          {tab === 'z_close' && (
            <BentoCard largeRadius className="p-5">
              <form onSubmit={handleCloseZ} className="space-y-4">
                <div className="flex items-start gap-2.5">
                  <div
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                    style={{ backgroundColor: 'var(--surface-muted)' }}
                  >
                    <EyeOff size={18} />
                  </div>
                  <div>
                    <h2 className="text-base font-semibold">Cierre de turno con Arqueo Ciego (Corte Z · RF-16)</h2>
                    <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                      Cuente físicamente los billetes y monedas en la gaveta CAJA 3 e ingréselos abajo. El saldo esperado del sistema y cualquier diferencia se revelarán únicamente después de confirmar el cierre.
                    </p>
                  </div>
                </div>

                <DenominationGrid denominations={denominations} counts={zCounts} onChange={setZCounts} />

                <div>
                  <label className="mb-1 block text-xs font-semibold">Observaciones del cierre</label>
                  <input
                    className="field-input"
                    value={zNotes}
                    onChange={(e) => setZNotes(e.target.value)}
                    placeholder="Opcional: vouchers entregados, billetes deteriorados, etc."
                  />
                </div>

                <div className="flex justify-end">
                  <button type="submit" disabled={busy} className="btn btn-primary">
                    {busy ? 'Cerrando turno...' : 'Confirmar arqueo ciego y cerrar turno (Corte Z)'}
                  </button>
                </div>
              </form>
            </BentoCard>
          )}
        </div>
      )}
    </BentoGrid>
  );
}
