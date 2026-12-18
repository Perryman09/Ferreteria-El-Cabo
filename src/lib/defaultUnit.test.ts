import { expect, test } from 'vitest';
import { defaultUnit } from './defaultUnit';

const caja = { name: 'Caja', abbreviation: 'caja' };
const und = { name: 'UNIDAD', abbreviation: 'und' };

test('siempre «Unidad», sin importar el orden ni las mayúsculas', () => {
  expect(defaultUnit([caja, und])).toBe(und);
  expect(defaultUnit([caja, { name: 'Pieza', abbreviation: 'UND' }])?.name).toBe('Pieza');
});

test('sin «Unidad» registrada usa la primera; sin unidades no falla', () => {
  expect(defaultUnit([caja])).toBe(caja);
  expect(defaultUnit([])).toBeUndefined();
});
