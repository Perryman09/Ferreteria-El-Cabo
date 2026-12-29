import { formatNumber, round2, toCents } from './money';

export interface BreakdownEntry {
  value: number;
  qty: number;
}
export type Breakdown = BreakdownEntry[];

/** Tasa por defecto (C$ por US$ 1) y tasa de las ventas anteriores a que se pudiera cambiar en Configuración. */
export const DEFAULT_USD_RATE = 36.6;
export const USD_RATE_MIN = 26;
export const USD_RATE_MAX = 49;
export const USD_FACES = [100, 50, 20, 10, 5, 2, 1] as const;

/** Córdobas que por su valor podrían confundirse con un billete de dólares (US$ 5 a tasa 40 = C$ 200). */
const CORDOBA_CENTS = new Set([1000, 500, 200, 100, 50, 20, 10, 5, 1, 0.5, 0.25, 0.1].map(toCents));

/** Valor en córdobas de un billete de dólares: así se guarda en la caja (US$ 20 = C$ 732.00 a 36.60). */
export function usdBillValue(usd: number, rate: number): number {
  return toCents(usd * rate) / 100;
}

/**
 * Billete de dólares al que corresponde un valor guardado, o null si es córdoba. Funciona con cualquier
 * tasa permitida: como el máximo no llega al doble del mínimo, un valor corresponde a un solo billete.
 */
export function usdFace(value: number): number | null {
  const cents = toCents(value);
  if (CORDOBA_CENTS.has(cents)) return null;
  return USD_FACES.find((usd) => cents >= toCents(usd * USD_RATE_MIN) && cents <= toCents(usd * USD_RATE_MAX)) ?? null;
}

export function isUsdValue(value: number): boolean {
  return usdFace(value) !== null;
}

/** Mensaje de error si la tasa no se puede usar, o null si es válida. */
export function usdRateError(rate: number): string | null {
  if (!Number.isFinite(rate) || rate < USD_RATE_MIN || rate > USD_RATE_MAX) {
    return `La tasa del dólar debe estar entre ${USD_RATE_MIN} y ${USD_RATE_MAX}.`;
  }
  if (USD_FACES.some((usd) => CORDOBA_CENTS.has(toCents(usd * rate)))) {
    return 'Con esa tasa US$ 5 vale igual que el billete de C$ 200. Use, por ejemplo, 39.99 o 40.01.';
  }
  return null;
}

/** Tasa escrita en un campo de texto, con hasta 4 decimales (NaN si no es un número). */
export function parseUsdRate(text: string): number {
  const clean = text.trim().replace(',', '.');
  return /^\d+(\.\d*)?$/.test(clean) ? Math.round(Number(clean) * 10000) / 10000 : NaN;
}

/** «C$ 36.60» o «C$ 36.6243»: conserva los decimales de la tasa. */
export function formatUsdRate(rate: number): string {
  const [int, dec = ''] = String(rate).split('.');
  return `C$ ${int}.${dec.padEnd(2, '0')}`;
}

/** Equivalente en dólares de un monto en córdobas. */
export function toUsd(cordobas: number, rate: number): number {
  return round2(cordobas / rate);
}

/** Monto en córdobas mostrado como su equivalente en dólares («US$ 20.00»). */
export function formatAsUsd(cordobas: number, rate: number): string {
  return `US$ ${formatNumber(toUsd(cordobas, rate))}`;
}

/** Total en dólares de los billetes de dólares que hay en un desglose guardado (0 si no hay). */
export function usdBillsTotal(breakdown: unknown): number {
  if (!Array.isArray(breakdown)) return 0;
  return (breakdown as Breakdown).reduce((sum, e) => sum + (usdFace(Number(e.value)) ?? 0) * Number(e.qty), 0);
}

/**
 * Cada billete de dólares conserva en la gaveta el valor con que entró. Al contarlos (cierre o retiro) se
 * les asigna ese valor, para que un cambio de tasa no aparezca como faltante o sobrante. Los que la gaveta
 * no tiene registrados quedan con el valor con que se contaron.
 */
export function withDrawerUsdValues(counted: Breakdown, drawer: Breakdown): Breakdown {
  const out: Breakdown = [];
  for (const entry of counted) {
    const face = usdFace(entry.value);
    let left = entry.qty;
    if (face !== null) {
      const registered = drawer
        .filter((d) => d.qty > 0 && usdFace(d.value) === face)
        .sort((a, b) => b.value - a.value);
      for (const d of registered) {
        const qty = Math.min(left, d.qty);
        if (qty > 0) out.push({ value: d.value, qty });
        left -= qty;
      }
    }
    if (left > 0) out.push({ value: entry.value, qty: left });
  }
  return mergeBreakdown([], out, 1);
}

export function denominationLabel(value: number): string {
  const usd = usdFace(value);
  return usd !== null ? `US$ ${usd}` : `C$ ${value}`;
}

export interface ChangeResult {
  breakdown: Breakdown;
  amount: number;
  pieces: number;
}

export interface ChangePlan {
  /** Monto de vuelto solicitado. */
  target: number;
  /** Combinación exacta con la menor cantidad de piezas, o null si las piezas disponibles no lo permiten. */
  exact: ChangeResult | null;
  /** Mejor combinación posible por debajo del vuelto exacto (el cliente recibe menos). */
  below: ChangeResult | null;
  /** Mejor combinación posible por encima del vuelto exacto (la ferretería absorbe la diferencia). */
  above: ChangeResult | null;
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

export function breakdownTotal(breakdown: Breakdown): number {
  return breakdown.reduce((sum, e) => sum + toCents(e.value) * e.qty, 0) / 100;
}

export function breakdownPieces(breakdown: Breakdown): number {
  return breakdown.reduce((sum, e) => sum + e.qty, 0);
}

/** Suma o resta desgloses por denominación. Nunca deja cantidades negativas sin avisar: lanza error. */
export function mergeBreakdown(base: Breakdown, delta: Breakdown, sign: 1 | -1): Breakdown {
  const map = new Map<number, number>();
  for (const e of base) map.set(toCents(e.value), (map.get(toCents(e.value)) ?? 0) + e.qty);
  for (const e of delta) {
    const key = toCents(e.value);
    const next = (map.get(key) ?? 0) + sign * e.qty;
    if (next < 0) throw new Error(`No hay suficientes piezas de ${denominationLabel(e.value)}`);
    map.set(key, next);
  }
  return [...map.entries()]
    .map(([cents, qty]) => ({ value: cents / 100, qty }))
    .sort((a, b) => b.value - a.value);
}

export function compactBreakdown(breakdown: Breakdown): Breakdown {
  return breakdown.filter((e) => e.qty > 0).sort((a, b) => b.value - a.value);
}

/**
 * Vuelto óptimo con piezas limitadas (bounded coin change).
 *
 * Programación dinámica 0/1 sobre "paquetes" obtenidos por descomposición binaria de cada
 * denominación (1, 2, 4, ... piezas), en unidades del MCD de las denominaciones para reducir la tabla.
 * Minimiza la cantidad de piezas físicas y encuentra soluciones que un algoritmo voraz pierde cuando
 * falta una denominación intermedia (p. ej. 30 con piezas de 25, 10 y 10 y 10, sin monedas de 5).
 * Nunca propone dólares: solo salen de la caja si el cajero los cuenta a mano.
 */
export function planChange(target: number, available: Breakdown, maxSearchCents = 200_000): ChangePlan {
  const targetCents = toCents(target);
  const plan: ChangePlan = { target, exact: null, below: null, above: null };
  if (targetCents <= 0) {
    plan.exact = { breakdown: [], amount: 0, pieces: 0 };
    return plan;
  }

  const denoms = available
    .map((e) => ({ cents: toCents(e.value), qty: Math.max(0, Math.floor(e.qty)) }))
    .filter((e) => e.cents > 0 && e.qty > 0 && !isUsdValue(e.cents / 100));
  if (denoms.length === 0) return plan;

  const unit = denoms.reduce((g, d) => gcd(g, d.cents), denoms[0].cents);
  const totalAvailable = denoms.reduce((s, d) => s + d.cents * d.qty, 0);
  // Se busca hasta un poco más del vuelto para poder ofrecer la alternativa "por encima".
  const largest = Math.max(...denoms.map((d) => d.cents));
  const limitCents = Math.min(totalAvailable, targetCents + largest, maxSearchCents);
  const size = Math.floor(limitCents / unit);

  // Paquetes: [valor en unidades, piezas, índice de denominación]
  const packs: Array<[number, number, number]> = [];
  denoms.forEach((d, idx) => {
    let remaining = d.qty;
    let k = 1;
    while (remaining > 0) {
      const take = Math.min(k, remaining);
      const value = (d.cents / unit) * take;
      if (value <= size) packs.push([value, take, idx]);
      remaining -= take;
      k *= 2;
    }
  });

  const INF = 0x3fffffff;
  const dp = new Int32Array(size + 1).fill(INF);
  dp[0] = 0;
  const taken = new Uint8Array(packs.length * (size + 1));

  packs.forEach(([value, pieces], p) => {
    const row = p * (size + 1);
    for (let a = size; a >= value; a--) {
      const prev = dp[a - value];
      if (prev !== INF && prev + pieces < dp[a]) {
        dp[a] = prev + pieces;
        taken[row + a] = 1;
      }
    }
  });

  const rebuild = (amountUnits: number): ChangeResult => {
    const counts = new Array<number>(denoms.length).fill(0);
    let a = amountUnits;
    for (let p = packs.length - 1; p >= 0 && a > 0; p--) {
      if (taken[p * (size + 1) + a]) {
        const [value, pieces, idx] = packs[p];
        counts[idx] += pieces;
        a -= value;
      }
    }
    const breakdown = compactBreakdown(denoms.map((d, i) => ({ value: d.cents / 100, qty: counts[i] })));
    return { breakdown, amount: (amountUnits * unit) / 100, pieces: dp[amountUnits] };
  };

  if (targetCents % unit === 0 && targetCents / unit <= size && dp[targetCents / unit] !== INF) {
    plan.exact = rebuild(targetCents / unit);
    return plan;
  }

  const t = Math.min(Math.floor(targetCents / unit), size);
  for (let a = t; a >= 0; a--) {
    if (dp[a] !== INF && a * unit < targetCents) {
      plan.below = rebuild(a);
      break;
    }
  }
  for (let a = Math.ceil(targetCents / unit); a <= size; a++) {
    if (dp[a] !== INF && a * unit > targetCents) {
      plan.above = rebuild(a);
      break;
    }
  }
  return plan;
}

/**
 * Desglosa un monto de efectivo libre en denominaciones estándar (voraz descendente)
 * para construir `received_breakdown` o `change_breakdown` compatibles con el RPC de ventas.
 * Un monto escrito a mano se reparte solo en córdobas, nunca en dólares.
 */
export function greedyCashBreakdown(
  amount: number,
  denominations: ReadonlyArray<{ value: number; active?: boolean }>,
  available?: Breakdown,
): Breakdown {
  let remainingCents = Math.max(0, toCents(amount));
  if (remainingCents === 0) return [];

  const availMap = new Map<number, number>();
  if (available) {
    for (const e of available) {
      availMap.set(toCents(e.value), (availMap.get(toCents(e.value)) ?? 0) + Math.max(0, Math.floor(e.qty)));
    }
  }

  const denomCents = Array.from(
    new Set(
      denominations
        .filter((d) => d.active !== false && d.value > 0 && !isUsdValue(d.value))
        .map((d) => toCents(d.value))
        .concat([100, 1]),
    ),
  )
    .filter((c) => c > 0)
    .sort((a, b) => b - a);

  const out: Breakdown = [];
  for (const cents of denomCents) {
    if (remainingCents <= 0) break;
    let qty = Math.floor(remainingCents / cents);
    if (available) {
      const maxAvail = availMap.get(cents) ?? 0;
      qty = Math.min(qty, maxAvail);
    }
    if (qty > 0) {
      out.push({ value: cents / 100, qty });
      remainingCents -= qty * cents;
    }
  }
  return compactBreakdown(out);
}

export interface LowCoinAlert {
  value: number;
  qty: number;
  threshold: number;
}

export function lowCoinAlerts(drawer: Breakdown, thresholds: Array<{ value: number; low_threshold: number; active: boolean }>): LowCoinAlert[] {
  return thresholds
    .filter((t) => t.active && t.low_threshold > 0)
    .map((t) => ({
      value: t.value,
      threshold: t.low_threshold,
      qty: drawer.find((d) => toCents(d.value) === toCents(t.value))?.qty ?? 0,
    }))
    .filter((a) => a.qty < a.threshold)
    .sort((a, b) => a.value - b.value);
}
