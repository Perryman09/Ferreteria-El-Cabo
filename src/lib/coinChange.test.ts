import { describe, expect, it } from 'vitest';
import { breakdownTotal, mergeBreakdown, planChange } from './coinChange';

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
