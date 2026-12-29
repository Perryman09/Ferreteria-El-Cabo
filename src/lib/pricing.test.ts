import { describe, expect, it } from 'vitest';
import { costFromTaxed, costWithTax, toBaseQuantity } from './pricing';

describe('toBaseQuantity', () => {
  it('seis metros de un tubo de 6 m descuentan un tubo', () => {
    expect(toBaseQuantity(6, 0.1667)).toBe(1);
    expect(toBaseQuantity(1, 0.1667)).toBe(0.166667);
    expect(toBaseQuantity(3, 0.3333)).toBe(1);
  });
  it('respeta fracciones que no son 1/N y factores enteros', () => {
    expect(toBaseQuantity(2, 0.75)).toBe(1.5);
    expect(toBaseQuantity(3, 0.4)).toBe(1.2);
    expect(toBaseQuantity(2, 12)).toBe(24);
    expect(toBaseQuantity(1.5, 1)).toBe(1.5);
    expect(toBaseQuantity(1, 0)).toBe(0);
  });
});

describe('costo de compra con IVA', () => {
  const round4 = (n: number) => Math.round(n * 1e4) / 1e4;
  it('conserva el valor escrito con hasta 4 decimales', () => {
    expect(costWithTax(costFromTaxed(35.7678, 15), 15)).toBe(35.7678);
    for (let i = 1; i <= 200000; i += 7) expect(costWithTax(costFromTaxed(i / 1e4, 15), 15)).toBe(i / 1e4);
    for (let i = 9000000; i <= 9100000; i += 7) expect(costWithTax(costFromTaxed(i / 1e4, 15), 15)).toBe(i / 1e4);
  });
  it('los costos antiguos (4 decimales sin IVA) vuelven al centavo original', () => {
    for (let c = 1; c <= 200000; c += 3) expect(costWithTax(round4(c / 100 / 1.15), 15)).toBe(c / 100);
  });
  it('no altera costos escritos sin IVA', () => {
    expect(costWithTax(10.01, 15)).toBe(11.5115);
    expect(costWithTax(100, 15)).toBe(115);
    expect(costWithTax(0, 15)).toBe(0);
  });
});
