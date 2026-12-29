import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { formatMoney } from '@/lib/money';
import { breakdownTotal, formatUsdRate, isUsdValue, usdFace, withDrawerUsdValues, type Breakdown } from '@/lib/coinChange';
import { isSupportedDenomination } from '@/services/posBackend';
import type { CurrencyDenominationRow } from '@/types/database';

interface DenominationGridProps {
  denominations: CurrencyDenominationRow[];
  counts: Record<string, number>;
  onChange: (next: Record<string, number>) => void;
  availableInDrawer?: Breakdown;
  /** Cierre o retiro: los dólares contados valen lo que valían al entrar a esta gaveta. */
  usdFromDrawer?: Breakdown;
  compact?: boolean;
  /** Muestra un campo para escribir directamente el monto total contado (se reparte en denominaciones). */
  showDirectTotal?: boolean;
}

/**
 * Reparte un monto en las denominaciones vigentes en córdobas (de mayor a menor). Devuelve el sobrante que no se
 * puede formar (p. ej. centavos: no hay monedas de 0.50).
 */
export function amountToDenominationCounts(
  amount: number,
  denominations: CurrencyDenominationRow[],
): { counts: Record<string, number>; remainder: number } {
  const counts = emptyDenominationCounts(denominations);
  let remaining = Math.round(Math.max(0, amount) * 100);
  const valid = denominations
    .filter(isSupportedDenomination)
    .filter((d) => d.active !== false && !isUsdValue(d.value))
    .sort((a, b) => b.value - a.value);
  for (const d of valid) {
    const cents = Math.round(d.value * 100);
    if (cents <= 0 || remaining < cents) continue;
    const qty = Math.floor(remaining / cents);
    counts[String(d.value)] = qty;
    remaining -= qty * cents;
  }
  return { counts, remainder: remaining / 100 };
}

/** Clave del conteo: los dólares van por billete y no por valor, para que cambiar la tasa no borre lo contado. */
function countKey(value: number): string {
  const usd = usdFace(value);
  return usd !== null ? `usd-${usd}` : String(value);
}

export function countsToBreakdown(
  denominations: CurrencyDenominationRow[],
  counts: Record<string, number>,
  usdFromDrawer?: Breakdown,
): Breakdown {
  const counted = denominations
    .filter(isSupportedDenomination)
    .map((d) => ({ value: d.value, qty: Math.max(0, Math.floor(counts[countKey(d.value)] ?? 0)) }))
    .filter((e) => e.qty > 0);
  return usdFromDrawer ? withDrawerUsdValues(counted, usdFromDrawer) : counted;
}

export function emptyDenominationCounts(denominations: CurrencyDenominationRow[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of denominations.filter(isSupportedDenomination)) {
    out[countKey(d.value)] = 0;
  }
  return out;
}

export function DenominationGrid({
  denominations,
  counts,
  onChange,
  availableInDrawer,
  usdFromDrawer,
  compact = false,
  showDirectTotal = false,
}: DenominationGridProps) {
  const validDenominations = denominations.filter(isSupportedDenomination);
  const breakdown = countsToBreakdown(validDenominations, counts, usdFromDrawer);
  const total = breakdownTotal(breakdown);
  const [directText, setDirectText] = useState('');
  const [directWarning, setDirectWarning] = useState<string | null>(null);

  const setQty = (val: number, qty: number) => {
    const clean = Math.max(0, Math.floor(Number.isFinite(qty) ? qty : 0));
    setDirectText('');
    setDirectWarning(null);
    onChange({ ...counts, [countKey(val)]: clean });
  };

  const applyDirectTotal = (raw: string) => {
    setDirectText(raw);
    const normalized = raw.replace(/[^\d.,]/g, '').replace(/,/g, '');
    if (!normalized) {
      setDirectWarning(null);
      onChange(emptyDenominationCounts(validDenominations));
      return;
    }
    const amount = Number(normalized);
    if (!Number.isFinite(amount) || amount < 0) {
      setDirectWarning('Escriba un monto válido en números.');
      return;
    }
    const { counts: next, remainder } = amountToDenominationCounts(amount, validDenominations);
    setDirectWarning(
      remainder > 0.004
        ? `C$ ${remainder.toFixed(2)} no se pueden formar con billetes/monedas vigentes (no hay monedas de 0.50); se cuentan C$ ${(amount - remainder).toFixed(2)}.`
        : null,
    );
    onChange(next);
  };

  const usdDenominations = validDenominations.filter((d) => isUsdValue(d.value));
  const usdRate = Math.max(0, ...usdDenominations.map((d) => d.value)) / 100; // el de US$ 100 conserva los 4 decimales
  const gridClass = `grid gap-2.5 ${compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4'}`;

  const renderCard = (d: CurrencyDenominationRow) => {
    const key = countKey(d.value);
    const qty = counts[key] ?? 0;
    const avail = isUsdValue(d.value)
      ? availableInDrawer?.reduce((sum, a) => sum + (usdFace(a.value) === usdFace(d.value) ? a.qty : 0), 0)
      : availableInDrawer?.find((a) => a.value === d.value)?.qty;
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
            {isUsdValue(d.value) ? `${formatMoney(d.value)}${avail !== undefined ? ` · Disp: ${avail}` : ''}` : avail !== undefined ? `Disp: ${avail}` : d.kind === 'bill' ? 'Billete' : 'Moneda'}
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
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            value={qty === 0 ? '' : String(qty)}
            placeholder="0"
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              const digits = e.target.value.replace(/\D/g, '');
              setQty(d.value, digits === '' ? 0 : Number(digits));
            }}
            aria-label={`Cantidad de ${d.label}`}
            className="h-9 w-20 rounded-lg border text-center text-base font-bold tabular-nums"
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
  };

  return (
    <div>
      {showDirectTotal && (
        <div
          className="mb-3 grid gap-2 rounded-xl border p-3 sm:grid-cols-12 sm:items-center"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
        >
          <label className="text-sm font-bold sm:col-span-5" style={{ color: 'var(--ink)' }} htmlFor="denom-direct-total">
            Monto total contado en caja (C$)
          </label>
          <input
            id="denom-direct-total"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="Ej. 4850"
            value={directText}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => applyDirectTotal(e.target.value)}
            className="field-input h-11 text-right text-lg font-bold tabular-nums sm:col-span-7"
            aria-describedby="denom-direct-help"
          />
          <p id="denom-direct-help" className="text-xs font-medium sm:col-span-12" style={{ color: 'var(--ink-muted)' }}>
            Escriba el total si prefiere no contar pieza por pieza: se reparte solo en las denominaciones de abajo y la
            diferencia del cuadre se recalcula. Si edita una denominación, este campo se limpia.
          </p>
          {directWarning && (
            <p className="text-xs font-bold sm:col-span-12" style={{ color: 'var(--warn-ink)' }}>
              {directWarning}
            </p>
          )}
        </div>
      )}
      <div className={gridClass}>{validDenominations.filter((d) => !isUsdValue(d.value)).map(renderCard)}</div>
      {usdDenominations.length > 0 && (
        <>
          <div className="mb-2 mt-3 flex items-baseline justify-between gap-2 text-sm font-bold" style={{ color: 'var(--ink)' }}>
            <span>Billetes de dólares</span>
            <span className="text-xs font-semibold tabular-nums" style={{ color: 'var(--ink-muted)' }}>
              US$ 1 = {formatUsdRate(usdRate)}
            </span>
          </div>
          <div className={gridClass}>{usdDenominations.map(renderCard)}</div>
        </>
      )}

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
