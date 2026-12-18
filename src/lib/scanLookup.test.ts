import { expect, test } from 'vitest';
import { ProductSearchIndex } from './search';
import type { ProductRow, ProductPresentationRow } from '@/types/database';

const prod = (id: string, name: string, sku: string | null, barcode: string | null) =>
  ({ id, name, sku, barcode, active: true, brand_id: null, category_id: null, subcategory_id: null, base_unit_id: null, search_text: null }) as unknown as ProductRow;

const index = new ProductSearchIndex({
  products: [
    prod('1', 'Grillete 3/16', '13050071', '013050071'),
    prod('2', 'Lija agua 1000', 'ABR-0030', null),
    prod('3', 'Brida sin fin', 'TU5706/AB-06/442', null),
    prod('4', 'Amarras 14', 'ELE-0035', '7501206683835'),
  ],
  brands: [],
  categories: [],
  subcategories: [],
  units: [],
  presentations: [{ id: 'p1', product_id: '4', name: 'Bolsa x100', barcode: '7501206683842', factor: 100, sort: 1, active: true } as unknown as ProductPresentationRow],
  aliases: [],
  relations: [],
});
const idOf = (code: string) => index.findByBarcode(code)?.item.product.id ?? null;

test('código exacto, con y sin ceros a la izquierda', () => {
  expect(idOf('013050071')).toBe('1');
  expect(idOf('13050071')).toBe('1');
  expect(idOf('0013050071')).toBe('1');
});

test('SKU, mayúsculas y caracteres de control', () => {
  expect(idOf('abr-0030')).toBe('2');
  expect(idOf(' ABR-0030\r\n')).toBe('2');
});

test('lector con teclado en otro idioma cambia símbolos', () => {
  expect(idOf("ABR'0030")).toBe('2');
  expect(idOf('TU5706-AB-06-442')).toBe('3');
});

test('presentación por su código', () => {
  const hit = index.findByBarcode('7501206683842');
  expect(hit?.item.product.id).toBe('4');
  expect(hit?.presentation?.name).toBe('Bolsa x100');
});

test('no encuentra códigos inexistentes', () => {
  expect(idOf('9999999')).toBeNull();
});

test('producto desactivado: no se encuentra al buscar ni escanear, pero se identifica para avisar', () => {
  const off = { ...prod('9', 'Broca vieja', 'BRO-0009', '0750999'), active: false } as ProductRow;
  const idx = new ProductSearchIndex({
    products: [off, prod('1', 'Broca nueva', 'BRO-0010', '0750111')],
    brands: [], categories: [], subcategories: [], units: [], presentations: [], aliases: [], relations: [],
  });
  expect(idx.findByBarcode('0750999')).toBeNull();
  expect(idx.search('broca').results.map((r) => r.product.id)).toEqual(['1']);
  expect(idx.getAll().map((r) => r.product.id)).toEqual(['1']);
  expect(idx.findInactiveByBarcode('750999')?.product.id).toBe('9');
  expect(idx.findInactiveByBarcode('bro-0009')?.product.id).toBe('9');
  expect(idx.findInactiveByBarcode('0750111')).toBeNull();
});
