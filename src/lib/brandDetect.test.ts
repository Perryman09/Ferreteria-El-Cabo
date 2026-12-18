import { expect, test } from 'vitest';
import { detectBrandInText, taxonExists, taxonKey } from './brandDetect';

const brands = [{ name: 'Surtek' }, { name: 'Truper' }, { name: 'Pretul' }, { name: 'AB' }];

test('normaliza marcas', () => {
  expect(taxonKey('  TRÚPER ')).toBe('truper');
  expect(taxonExists('truper', brands)).toBe(true);
  expect(taxonExists('Lanco', brands)).toBe(false);
});

test('detecta la marca dentro del nombre del producto', () => {
  expect(detectBrandInText('ALICATE ELECTRICISTA 8" 968 SURTEK', brands)?.name).toBe('Surtek');
  expect(detectBrandInText('LIJA AL AGUA #1000 TRUPER LIAG-1000', brands)?.name).toBe('Truper');
  expect(detectBrandInText('TUBO PVC 1/2', brands)).toBeNull();
  // no confunde partes de palabras ni marcas muy cortas
  expect(detectBrandInText('SURTEKA ABRAZADERA', brands)).toBeNull();
});
