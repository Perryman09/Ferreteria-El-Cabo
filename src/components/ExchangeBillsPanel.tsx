import { useMemo, useState } from 'react';
import { ArrowDownCircle, ArrowUpCircle, Eraser, Repeat, X } from 'lucide-react';
import { DenominationGrid, countsToBreakdown } from '@/components/DenominationGrid';
import { useApp } from '@/context/AppContext';
import { breakdownTotal, mergeBreakdown, planChange } from '@/lib/coinChange';
import { formatMoney, round2 } from '@/lib/money';
import { exchangeCashBills } from '@/services/posBackend';
import { toErrorMessage } from '@/services/syncEngine';
import type { CurrencyDenominationRow } from '@/types/database';

/** Cambiar un billete por otros del mismo valor (o dólares por córdobas) sin alterar el total de la caja. */
export function ExchangeBillsPanel({
  denominations,
  onCancel,
}: {
  denominations: CurrencyDenominationRow[];
  /** Sale de la pestaña sin registrar nada. */
  onCancel: () => void;
}) {
  const { activeSession, selectedRegister, drawer, refreshSession, notify } = useApp();
  const [inCounts, setInCounts] = useState<Record<string, number>>({});
  const [outCounts, setOutCounts] = useState<Record<string, number>>({});
  // El mismo identificador se conserva al reintentar, para que el servidor no repita el cambio
  const [operationId, setOperationId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);

  const received = useMemo(() => countsToBreakdown(denominations, inCounts), [denominations, inCounts]);
  const delivered = useMemo(() => countsToBreakdown(denominations, outCounts), [denominations, outCounts]);
  const totalIn = round2(breakdownTotal(received));
  const totalOut = round2(breakdownTotal(delivered));
  const diff = round2(totalIn - totalOut);
  // Con dólares hay centavos que no se pueden entregar: se acepta una diferencia menor a C$ 1
  const matches = totalIn > 0 && totalOut > 0 && Math.abs(diff) < 1;

  const missingInDrawer = useMemo(() => {
    try {
      mergeBreakdown(drawer, delivered, -1);
      return false;
    } catch {
      return true;
    }
  }, [drawer, delivered]);

  if (!activeSession || !selectedRegister) return null;

  const edit = (setter: typeof setInCounts) => (next: Record<string, number>) => {
    setter(next);
    setOperationId(crypto.randomUUID());
  };

  const clear = () => {
    setInCounts({});
    setOutCounts({});
    setOperationId(crypto.randomUUID());
  };

  const suggest = () => {
    const available = drawer.filter((d) => !received.some((r) => r.value === d.value));
    const target = Math.round(totalIn);
    const plan = planChange(target, available, (target + 1000) * 100);
    if (!plan.exact) {
      notify('La gaveta no tiene registradas piezas para armar ese cambio. Cuéntelas a mano.', 'warn');
      return;
    }
    edit(setOutCounts)(Object.fromEntries(plan.exact.breakdown.map((b) => [String(b.value), b.qty])));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!matches) return;
    setBusy(true);
    try {
      const { piecesMoved } = await exchangeCashBills(
        activeSession.id,
        selectedRegister.id,
        received,
        delivered,
        operationId,
      );
      clear();
      notify(
        piecesMoved
          ? 'Cambio de billete registrado.'
          : 'Cambio registrado en Auditoría, sin mover piezas: la gaveta no las tenía registradas.',
        piecesMoved ? 'ok' : 'warn',
      );
      await refreshSession();
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const status = (() => {
    if (totalIn <= 0) return { text: 'Cuente primero lo que recibe.', color: 'var(--ink-muted)' };
    if (totalOut <= 0) return { text: `Debe entregar ${formatMoney(totalIn)}.`, color: 'var(--ink-muted)' };
    if (!matches) {
      return {
        text: diff > 0 ? `No cuadra: falta entregar ${formatMoney(diff)}.` : `No cuadra: entrega ${formatMoney(-diff)} de más.`,
        color: 'var(--danger-ink)',
      };
    }
    if (missingInDrawer) {
      return {
        text: 'El monto cuadra, pero la gaveta no tiene registradas esas piezas. Quedará en Auditoría sin mover piezas.',
        color: 'var(--warn-ink)',
      };
    }
    return {
      text: diff === 0 ? 'El cambio cuadra.' : `El cambio cuadra, con ${formatMoney(Math.abs(diff))} de redondeo.`,
      color: 'var(--ok-ink)',
    };
  })();

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <h2 className="text-lg font-bold" style={{ color: 'var(--ink)' }}>
          Cambiar billete
        </h2>
        <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
          Cambie un billete por otros más pequeños, o dólares por córdobas. No cuenta como venta, entrada ni retiro.
        </p>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <section className="rounded-2xl border p-4" style={{ borderColor: 'var(--border)' }}>
          <h3 className="mb-3 flex items-center gap-2 text-base font-bold" style={{ color: 'var(--ink)' }}>
            <ArrowDownCircle size={17} /> Recibe (entra a la caja)
          </h3>
          <DenominationGrid denominations={denominations} counts={inCounts} onChange={edit(setInCounts)} compact />
        </section>
        <section className="rounded-2xl border p-4" style={{ borderColor: 'var(--border)' }}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-base font-bold" style={{ color: 'var(--ink)' }}>
              <ArrowUpCircle size={17} /> Entrega (sale de la caja)
            </h3>
            <button
              type="button"
              className="btn min-h-0 px-3 py-1.5 text-sm font-bold"
              disabled={busy || totalIn <= 0}
              onClick={suggest}
            >
              Sugerir billetes
            </button>
          </div>
          <DenominationGrid
            denominations={denominations}
            counts={outCounts}
            onChange={edit(setOutCounts)}
            availableInDrawer={drawer}
            compact
          />
        </section>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-bold" role="status" style={{ color: status.color }}>
          {status.text}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy} className="btn text-sm font-bold" onClick={onCancel}>
            <X size={15} /> Cancelar
          </button>
          <button
            type="button"
            disabled={busy || (totalIn <= 0 && totalOut <= 0)}
            className="btn text-sm font-bold"
            onClick={clear}
          >
            <Eraser size={15} /> Limpiar
          </button>
          <button type="submit" disabled={busy || !matches} className="btn btn-primary text-sm font-bold">
            <Repeat size={15} /> {busy ? 'Guardando...' : 'Registrar cambio'}
          </button>
        </div>
      </div>
    </form>
  );
}
