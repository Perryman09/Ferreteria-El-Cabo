import { Minus, Plus } from 'lucide-react';
import { formatMoney } from '@/lib/money';
import { breakdownTotal, type Breakdown } from '@/lib/coinChange';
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
    .map((d) => ({ value: d.value, qty: Math.max(0, Math.floor(counts[String(d.value)] ?? 0)) }))
    .filter((e) => e.qty > 0);
}

export function emptyDenominationCounts(denominations: CurrencyDenominationRow[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of denominations) out[String(d.value)] = 0;
  return out;
}

export function DenominationGrid({
  denominations,
  counts,
  onChange,
  availableInDrawer,
  compact = false,
}: DenominationGridProps) {
  const breakdown = countsToBreakdown(denominations, counts);
  const total = breakdownTotal(breakdown);

  const setQty = (val: number, qty: number) => {
    const clean = Math.max(0, Math.floor(Number.isFinite(qty) ? qty : 0));
    onChange({ ...counts, [String(val)]: clean });
  };

  return (
    <div>
      <div className={`grid gap-1.5 ${compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'}`}>
        {denominations.map((d) => {
          const key = String(d.value);
          const qty = counts[key] ?? 0;
          const avail = availableInDrawer?.find((a) => a.value === d.value)?.qty;
          const isLow = avail !== undefined && d.low_threshold > 0 && avail < d.low_threshold;

          return (
            <div
              key={key}
              className="flex items-center justify-between gap-1 rounded border px-2 py-1.5"
              style={{
                backgroundColor: qty > 0 ? 'var(--surface-muted)' : 'var(--surface)',
                borderColor: isLow ? 'var(--warn-border)' : 'var(--divider)',
              }}
            >
              <div className="min-w-0">
                <div className="text-xs font-bold leading-tight">{d.label}</div>
                <div className="text-[11px] leading-tight" style={{ color: 'var(--ink-muted)' }}>
                  {d.kind === 'bill' ? 'Billete' : 'Moneda'}
                  {avail !== undefined ? ` · Gaveta: ${avail}` : ''}
                </div>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className="flex h-7 w-7 items-center justify-center rounded border text-xs font-bold"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)' }}
                  onClick={() => setQty(d.value, qty - 1)}
                  aria-label={`Restar pieza de ${d.label}`}
                >
                  <Minus size={12} />
                </button>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={qty === 0 ? '' : qty}
                  placeholder="0"
                  onChange={(e) => setQty(d.value, e.target.value === '' ? 0 : Number(e.target.value))}
                  aria-label={`Cantidad de ${d.label}`}
                  className="h-7 w-12 rounded border text-center text-xs font-semibold"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
                />
                <button
                  type="button"
                  className="flex h-7 w-7 items-center justify-center rounded border text-xs font-bold"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)' }}
                  onClick={() => setQty(d.value, qty + 1)}
                  aria-label={`Sumar pieza de ${d.label}`}
                >
                  <Plus size={12} />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div
        className="mt-2 flex items-center justify-between rounded border px-3 py-1.5 text-sm font-bold"
        style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--divider)' }}
      >
        <span>Total contado por denominación</span>
        <span>{formatMoney(total)}</span>
      </div>
    </div>
  );
}
