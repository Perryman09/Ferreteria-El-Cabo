import { Minus, Plus } from 'lucide-react';
import { formatMoney } from '@/lib/money';
import { breakdownTotal, type Breakdown } from '@/lib/coinChange';
import { isSupportedDenomination } from '@/services/posBackend';
import type { CurrencyDenominationRow } from '@/types/database';

interface DenominationGridProps {
  denominations: CurrencyDenominationRow[];
  counts: Record<string, number>;
  onChange: (next: Record<string, number>) => void;
  availableInDrawer?: Breakdown;
  compact?: boolean;
}

export function countsToBreakdown(
  denominations: CurrencyDenominationRow[],
  counts: Record<string, number>,
): Breakdown {
  return denominations
    .filter(isSupportedDenomination)
    .map((d) => ({ value: d.value, qty: Math.max(0, Math.floor(counts[String(d.value)] ?? 0)) }))
    .filter((e) => e.qty > 0);
}

export function emptyDenominationCounts(denominations: CurrencyDenominationRow[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of denominations.filter(isSupportedDenomination)) {
    out[String(d.value)] = 0;
  }
  return out;
}

export function DenominationGrid({
  denominations,
  counts,
  onChange,
  availableInDrawer,
  compact = false,
}: DenominationGridProps) {
  const validDenominations = denominations.filter(isSupportedDenomination);
  const breakdown = countsToBreakdown(validDenominations, counts);
  const total = breakdownTotal(breakdown);

  const setQty = (val: number, qty: number) => {
    const clean = Math.max(0, Math.floor(Number.isFinite(qty) ? qty : 0));
    onChange({ ...counts, [String(val)]: clean });
  };

  return (
    <div>
      <div className={`grid gap-2.5 ${compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4'}`}>
        {validDenominations.map((d) => {
          const key = String(d.value);
          const qty = counts[key] ?? 0;
          const avail = availableInDrawer?.find((a) => a.value === d.value)?.qty;
          const isLow = avail !== undefined && d.low_threshold > 0 && avail < d.low_threshold;

          return (
            <div
              key={key}
              className="flex flex-col justify-between gap-2.5 rounded-xl border p-3 transition-colors"
              style={{
                backgroundColor: qty > 0 ? 'var(--surface-muted)' : 'var(--surface)',
                borderColor: isLow ? 'var(--warn-border)' : qty > 0 ? 'var(--ink-muted)' : 'var(--border)',
              }}
            >
              <div className="flex items-baseline justify-between gap-1.5">
                <span className="text-sm font-bold tabular-nums" style={{ color: 'var(--ink)' }}>
                  {d.label}
                </span>
                <span className="text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                  {avail !== undefined ? `Disp: ${avail}` : d.kind === 'bill' ? 'Billete' : 'Moneda'}
                </span>
              </div>

              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border font-semibold transition-colors"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
                  onClick={() => setQty(d.value, qty - 1)}
                  aria-label={`Restar pieza de ${d.label}`}
                >
                  <Minus size={14} />
                </button>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={qty === 0 ? '' : qty}
                  placeholder="0"
                  onChange={(e) => setQty(d.value, e.target.value === '' ? 0 : Number(e.target.value))}
                  aria-label={`Cantidad de ${d.label}`}
                  className="h-8 w-16 rounded-lg border text-center text-sm font-bold tabular-nums"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
                />
                <button
                  type="button"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border font-semibold transition-colors"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
                  onClick={() => setQty(d.value, qty + 1)}
                  aria-label={`Sumar pieza de ${d.label}`}
                >
                  <Plus size={14} />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div
        className="mt-3 flex items-center justify-between rounded-xl border px-4 py-2.5 text-sm"
        style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--border)' }}
      >
        <span className="font-semibold" style={{ color: 'var(--ink)' }}>
          Total contado por denominación
        </span>
        <span className="text-base font-bold tabular-nums" style={{ color: 'var(--ink)' }}>
          {formatMoney(total)}
        </span>
      </div>
    </div>
  );
}
