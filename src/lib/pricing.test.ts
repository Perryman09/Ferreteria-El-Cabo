import { describe, expect, it } from 'vitest';
import { toBaseQuantity } from './pricing';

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
