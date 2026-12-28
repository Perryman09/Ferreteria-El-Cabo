import { describe, expect, it } from 'vitest';
import {
  USD_BILLS,
  breakdownTotal,
  denominationLabel,
  greedyCashBreakdown,
  formatAsUsd,
  isUsdValue,
  toUsd,
  usdBillsValue,
  mergeBreakdown,
  planChange,
} from './coinChange';

describe('planChange', () => {
  it('calcula el vuelto del ejemplo C$ 237 pagado con C$ 250', () => {
    const plan = planChange(13, [
      { value: 10, qty: 4 },
      { value: 5, qty: 3 },
      { value: 1, qty: 10 },
    ]);
    expect(plan.exact?.breakdown).toEqual([
      { value: 10, qty: 1 },
      { value: 1, qty: 3 },
    ]);
    expect(plan.exact?.pieces).toBe(4);
  });

  it('usa monedas de 1 cuando no hay de 10', () => {
    const plan = planChange(13, [
      { value: 5, qty: 2 },
      { value: 1, qty: 5 },
    ]);
    expect(plan.exact?.breakdown).toEqual([
      { value: 5, qty: 2 },
      { value: 1, qty: 3 },
    ]);
  });

  it('encuentra la solución que el algoritmo voraz pierde', () => {
    // Voraz: 25 + (falta 5) => falla. Óptimo: 10 + 10 + 10.
    const plan = planChange(30, [
      { value: 25, qty: 1 },
      { value: 10, qty: 3 },
    ]);
    expect(plan.exact?.breakdown).toEqual([{ value: 10, qty: 3 }]);
  });

  it('minimiza piezas físicas', () => {
    const plan = planChange(40, [
      { value: 20, qty: 2 },
      { value: 10, qty: 4 },
      { value: 5, qty: 8 },
    ]);
    expect(plan.exact?.pieces).toBe(2);
  });

  it('respeta centavos', () => {
    const plan = planChange(6.5, [
      { value: 5, qty: 1 },
      { value: 1, qty: 1 },
      { value: 0.5, qty: 2 },
    ]);
    expect(plan.exact?.breakdown).toEqual([
      { value: 5, qty: 1 },
      { value: 1, qty: 1 },
      { value: 0.5, qty: 1 },
    ]);
  });

  it('propone alternativas cuando no hay cambio exacto', () => {
    const plan = planChange(13, [
      { value: 10, qty: 1 },
      { value: 5, qty: 1 },
    ]);
    expect(plan.exact).toBeNull();
    expect(plan.below?.amount).toBe(10);
    expect(plan.above?.amount).toBe(15);
  });

  it('maneja montos grandes con muchas piezas en poco tiempo', () => {
    const start = performance.now();
    const plan = planChange(987.5, [
      { value: 500, qty: 3 },
      { value: 200, qty: 10 },
      { value: 100, qty: 20 },
      { value: 50, qty: 20 },
      { value: 20, qty: 50 },
      { value: 10, qty: 100 },
      { value: 5, qty: 100 },
      { value: 1, qty: 200 },
      { value: 0.5, qty: 100 },
    ]);
    expect(plan.exact && breakdownTotal(plan.exact.breakdown)).toBe(987.5);
    expect(performance.now() - start).toBeLessThan(150);
  });
});

describe('mergeBreakdown', () => {
  it('suma y resta piezas', () => {
    const r = mergeBreakdown([{ value: 10, qty: 2 }], [{ value: 10, qty: 1 }, { value: 5, qty: 1 }], 1);
    expect(r).toEqual([
      { value: 10, qty: 3 },
      { value: 5, qty: 1 },
    ]);
    expect(() => mergeBreakdown([{ value: 1, qty: 1 }], [{ value: 1, qty: 2 }], -1)).toThrow();
  });
});

describe('billetes de dólares', () => {
  it('convierte córdobas a dólares y separa los billetes de dólares recibidos', () => {
    expect(toUsd(732)).toBe(20);
    expect(toUsd(500)).toBe(13.66);
    expect(formatAsUsd(232)).toBe('US$ 6.34');
    expect(usdBillsValue([{ value: 732, qty: 1 }, { value: 100, qty: 2 }])).toBe(732);
    expect(usdBillsValue(null)).toBe(0);
  });

  const usd20 = 732;

  it('valen lo que indica la tasa de 36.60 y no chocan con billetes en córdobas', () => {
    expect(USD_BILLS.map((b) => b.value)).toEqual([3660, 1830, 732, 366, 183, 73.2, 36.6]);
    expect(denominationLabel(usd20)).toBe('US$ 20');
    expect(denominationLabel(500)).toBe('C$ 500');
  });

  it('nunca se usan al repartir un monto ni al sugerir vuelto', () => {
    const denoms = [1000, 500, 200, 100, 50, 20, 10, 5, 1, ...USD_BILLS.map((b) => b.value)].map((value) => ({ value }));
    const paid = greedyCashBreakdown(usd20, denoms);
    expect(breakdownTotal(paid)).toBe(usd20);
    expect(paid.some((e) => isUsdValue(e.value))).toBe(false);
    expect(planChange(usd20, [{ value: usd20, qty: 1 }]).exact).toBeNull();
  });
});
