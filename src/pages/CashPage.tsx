import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowDownCircle, ArrowUpCircle, EyeOff, FileSpreadsheet, Vault } from 'lucide-react';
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

  const [tab, setTab] = useState<'drawer' | 'movement' | 'x_cut' | 'z_close'>('drawer');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setOpenCounts(emptyDenominationCounts(denominations));
    setMovCounts(emptyDenominationCounts(denominations));
    setZCounts(emptyDenominationCounts(denominations));
  }, [denominations]);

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

  const currentDrawerTotal = breakdownTotal(drawer);

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3" style={{ borderColor: 'var(--divider)' }}>
        <div>
          <h1 className="text-xl font-bold">Control de Caja, Monedas y Gaveta CAJA 3</h1>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Apertura por denominación, saldo físico en tiempo real, movimientos, Corte X y Cierre Ciego Z
          </p>
        </div>
        {ctx.registers.length > 1 && (
          <select
            className="field-input w-auto text-sm"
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

      {zResult && (
        <div
          className="space-y-3 rounded border p-4"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold">Resultado del Cierre Ciego Z ({zResult.register.name})</h2>
            <button type="button" className="btn text-xs" onClick={() => exportZReportPdf(zResult)}>
              <FileSpreadsheet size={14} /> Exportar Corte Z en PDF
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded border p-3" style={{ borderColor: 'var(--divider)' }}>
              <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                Efectivo esperado por el sistema
              </div>
              <div className="text-lg font-bold">{formatMoney(zResult.expected_cash ?? 0)}</div>
            </div>
            <div className="rounded border p-3" style={{ borderColor: 'var(--divider)' }}>
              <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                Efectivo físico contado
              </div>
              <div className="text-lg font-bold">{formatMoney(zResult.counted_cash ?? 0)}</div>
            </div>
            <div
              className="rounded border p-3"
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
              <div className="text-lg font-bold">{formatMoney(zResult.difference ?? 0)}</div>
            </div>
          </div>
        </div>
      )}

      {!activeSession ? (
        <form
          onSubmit={handleOpenSession}
          className="space-y-4 rounded border p-4"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-2">
            <Vault size={18} />
            <div>
              <h2 className="text-base font-bold">Apertura de turno en {selectedRegister.name} (RF-11)</h2>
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
      ) : (
        <div className="space-y-4">
          {lowCoins.length > 0 && (
            <div
              className="flex items-start gap-2 rounded border p-3 text-xs"
              style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-ink)' }}
            >
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <div>
                <div className="font-bold">Denominaciones por debajo del mínimo configurado (RF-13)</div>
                <div>
                  {lowCoins.map((c) => `C$ ${c.value}: ${c.qty} disponibles (umbral ${c.threshold})`).join(' · ')}
                </div>
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={`btn ${tab === 'drawer' ? 'btn-primary' : ''}`}
              onClick={() => setTab('drawer')}
            >
              Inventario físico en gaveta
            </button>
            <button
              type="button"
              className={`btn ${tab === 'movement' ? 'btn-primary' : ''}`}
              onClick={() => setTab('movement')}
            >
              Entrada / Retiro con desglose (RF-15)
            </button>
            <button
              type="button"
              className={`btn ${tab === 'x_cut' ? 'btn-primary' : ''}`}
              onClick={() => void handleLoadXCut()}
            >
              Corte parcial X (RF-16)
            </button>
            <button
              type="button"
              className={`btn ${tab === 'z_close' ? 'btn-primary' : ''}`}
              onClick={() => setTab('z_close')}
            >
              Cierre ciego Z (RF-16)
            </button>
          </div>

          {tab === 'drawer' && (
            <div
              className="rounded border p-4"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold">Piezas disponibles en gaveta {selectedRegister.name}</h2>
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Apertura: {new Date(activeSession.opened_at).toLocaleString('es-NI')} · Fondo inicial:{' '}
                    {formatMoney(activeSession.opening_amount)}
                  </p>
                </div>
                <div className="text-right">
                  <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Efectivo actual por denominación
                  </div>
                  <div className="text-lg font-bold">{formatMoney(currentDrawerTotal)}</div>
                </div>
              </div>

              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b text-left text-xs" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                    <th className="p-2">Denominación</th>
                    <th className="p-2">Tipo</th>
                    <th className="p-2 text-right">Piezas en gaveta</th>
                    <th className="p-2 text-right">Umbral alerta</th>
                    <th className="p-2 text-right">Subtotal</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                  {denominations.map((d) => {
                    const qty = drawer.find((x) => x.value === d.value)?.qty ?? 0;
                    const low = d.low_threshold > 0 && qty < d.low_threshold;
                    return (
                      <tr key={d.value}>
                        <td className="p-2 font-bold">{d.label}</td>
                        <td className="p-2 text-xs">{d.kind === 'bill' ? 'Billete' : 'Moneda'}</td>
                        <td className="p-2 text-right font-semibold">
                          {qty}
                          {low ? ' (Bajo)' : ''}
                        </td>
                        <td className="p-2 text-right text-xs" style={{ color: 'var(--ink-muted)' }}>
                          {d.low_threshold > 0 ? d.low_threshold : '-'}
                        </td>
                        <td className="p-2 text-right font-bold">{formatMoney(d.value * qty)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'movement' && (
            <form
              onSubmit={handleMovement}
              className="space-y-3 rounded border p-4"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
            >
              <h2 className="text-base font-bold">Registrar entrada o salida de efectivo (RF-15)</h2>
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
          )}

          {tab === 'x_cut' && xSummary && (
            <div
              className="space-y-3 rounded border p-4"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
            >
              <h2 className="text-base font-bold">Corte parcial X (sin cerrar turno)</h2>
              <div className="grid gap-3 sm:grid-cols-4">
                <div className="rounded border p-3" style={{ borderColor: 'var(--divider)' }}>
                  <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Facturas emitidas
                  </div>
                  <div className="text-lg font-bold">{xSummary.sales_count}</div>
                </div>
                <div className="rounded border p-3" style={{ borderColor: 'var(--divider)' }}>
                  <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Ventas acumuladas
                  </div>
                  <div className="text-lg font-bold">{formatMoney(xSummary.sales_total)}</div>
                </div>
                <div className="rounded border p-3" style={{ borderColor: 'var(--divider)' }}>
                  <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Abonos cobrados
                  </div>
                  <div className="text-lg font-bold">{formatMoney(xSummary.credit_payments_total)}</div>
                </div>
                <div className="rounded border p-3" style={{ borderColor: 'var(--divider)' }}>
                  <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Efectivo esperado
                  </div>
                  <div className="text-lg font-bold">
                    {xSummary.expected_cash !== undefined ? formatMoney(xSummary.expected_cash) : 'Oculto (arqueo ciego)'}
                  </div>
                </div>
              </div>

              <div className="grid gap-3 text-xs sm:grid-cols-2">
                <div className="rounded border p-3" style={{ borderColor: 'var(--divider)' }}>
                  <div className="mb-1 font-bold">Desglose por método de pago</div>
                  {Object.entries(xSummary.by_method).length === 0 ? (
                    <p style={{ color: 'var(--ink-muted)' }}>Sin ventas registradas en este turno.</p>
                  ) : (
                    Object.entries(xSummary.by_method).map(([m, val]) => (
                      <div key={m} className="flex justify-between py-0.5">
                        <span className="uppercase">{m}</span>
                        <span className="font-semibold">{formatMoney(val ?? 0)}</span>
                      </div>
                    ))
                  )}
                </div>

                <div className="rounded border p-3" style={{ borderColor: 'var(--divider)' }}>
                  <div className="mb-1 font-bold">Entradas y retiros manuales</div>
                  {xSummary.movements.length === 0 ? (
                    <p style={{ color: 'var(--ink-muted)' }}>Sin movimientos manuales en este turno.</p>
                  ) : (
                    xSummary.movements.map((m, idx) => (
                      <div key={idx} className="flex justify-between py-0.5">
                        <span>{m.reason}</span>
                        <span className="font-semibold">{formatMoney(m.amount)}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'z_close' && (
            <form
              onSubmit={handleCloseZ}
              className="space-y-4 rounded border p-4"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-start gap-2">
                <EyeOff size={18} className="mt-0.5 shrink-0" />
                <div>
                  <h2 className="text-base font-bold">Cierre de turno con Arqueo Ciego (Corte Z · RF-16)</h2>
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Cuente físicamente los billetes y monedas en la gaveta CAJA 3 e ingréselos abajo. El saldo esperado del sistema y cualquier sobrante o faltante se revelarán únicamente después de confirmar el cierre.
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
          )}
        </div>
      )}
    </div>
  );
}
