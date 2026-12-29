import { expect, test } from 'vitest';
import { baseFactor, equivalenceLabel, perBaseFromPerUnit, perUnitFromSaved, soldUnitLabel } from './presentationUnit';

const units = [
  { id: 'und', abbreviation: 'und' },
  { id: 'm', abbreviation: 'm' },
  { id: 'kg', abbreviation: 'kg' },
];

test('factor en unidad base', () => {
  expect(baseFactor(12, 'und', 'und', 1)).toBe(12);
  expect(baseFactor(12, null, 'und', 5)).toBe(12);
  expect(baseFactor(100, 'm', null, 5)).toBe(100);
  // Rollo = 100 m; el producto se vende por «und» y 1 m = 1 und (cable por metro)
  expect(baseFactor(100, 'm', 'und', 1)).toBe(100);
  // Saco = 46 kg; inventario en lb (1 kg = 2.2046 lb)
  expect(baseFactor(46, 'kg', 'lb', 2.2046)).toBe(101.4116);
});

test('al editar se recupera la conversión', () => {
  expect(perUnitFromSaved(101.4116, 46, 'kg', 'lb')).toBe(2.2046);
  expect(perUnitFromSaved(12, 12, 'und', 'und')).toBe(1);
  expect(perUnitFromSaved(12, null, null, 'und')).toBe(1);
});

test('etiqueta de equivalencia', () => {
  expect(equivalenceLabel({ factor: 12, unit_id: 'und', unit_qty: 12 }, units, 'und')).toBe('12 und');
  expect(equivalenceLabel({ factor: 12 }, units, 'und')).toBe('12 und');
  expect(equivalenceLabel({ factor: 200, unit_id: 'm', unit_qty: 100 }, units, 'und')).toBe('100 m (200 und)');
  expect(equivalenceLabel({ factor: 3 }, units, null)).toBe('3 und');
});

test('presentación fraccionaria: tubo de 6 m vendido por metro', () => {
  // 1 tubo (base) = 6 m → 1 m descuenta 1/6 de tubo
  expect(baseFactor(1, 'm', 'und', 1 / 6)).toBe(0.1667);
  expect(baseFactor(3, 'm', 'und', 1 / 6)).toBe(0.5);
  // al editar: factor guardado 0.1667 para 1 m → vuelve a mostrar 1 tubo = 6 m
  const perUnit = perUnitFromSaved(0.1667, 1, 'm', 'und');
  expect(perUnit).toBe(0.1667);
  expect(perBaseFromPerUnit(perUnit)).toBe(6);
  expect(perBaseFromPerUnit(2.2046)).toBe(0.4536);
  expect(perBaseFromPerUnit(0)).toBe(0);
});

test('unidad junto a la cantidad vendida', () => {
  expect(soldUnitLabel({ name: 'Metro', unit_id: 'm', unit_qty: 1 }, units, 'und')).toBe('m');
  expect(soldUnitLabel({ name: 'Caja', unit_id: 'und', unit_qty: 12 }, units, 'und')).toBe('Caja');
  expect(soldUnitLabel({ name: 'Medio kilo', unit_id: 'kg', unit_qty: 0.5 }, units, 'und')).toBe('Medio kilo');
  expect(soldUnitLabel({ name: 'Caja', unit_id: null, unit_qty: null }, units, 'und')).toBe('Caja');
});
