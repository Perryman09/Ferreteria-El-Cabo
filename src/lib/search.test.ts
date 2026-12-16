import { describe, expect, it } from 'vitest';
import { normalizeSearch, ProductSearchIndex } from './search';
import type { ProductRow } from '@/types/database';

function makeProduct(partial: Partial<ProductRow> & { id: string; name: string }): ProductRow {
  return {
    branch_id: 'b1',
    sku: null,
    barcode: null,
    specs: null,
    description: null,
    brand_id: null,
    category_id: null,
    subcategory_id: null,
    base_unit_id: null,
    cost: 10,
    price: 20,
    price2: 0,
    price3: 0,
    is_taxable: true,
    tax_rate: 15,
    min_margin_pct: 20,
    stock: 10,
    min_stock: 2,
    reorder_qty: 5,
    allow_fraction: false,
    price_locked: true,
    is_kit: false,
    aisle: null,
    shelf: null,
    bin: null,
    preferred_supplier_id: null,
    active: true,
    search_text: '',
    created_by: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...partial,
  };
}

describe('normalizeSearch', () => {
  it('iguala la salida de public.normalize_search en PostgreSQL', () => {
    expect(normalizeSearch('Tubo PVC 1 1/2" x 3/4 pulg 12MM Llave Allen 5/16')).toBe(
      'tubo pvc 1.5 in x 0.75 in 12 mm llave allen 0.3125',
    );
  });

  it('encuentra productos por jerga ferretera y equivalencia 1/2" <-> 0.5 in <-> 12 mm', () => {
    const idx = new ProductSearchIndex({
      products: [
        makeProduct({ id: 'p1', name: 'Cinta teflón 1/2"', barcode: '75010001' }),
        makeProduct({ id: 'p2', name: 'Alicate electricista 8"', barcode: '75010002' }),
      ],
      brands: [],
      categories: [],
      subcategories: [],
      units: [],
      presentations: [],
      aliases: [],
      relations: [],
    });

    expect(idx.search('cinta sellarosca 0.5 in').results[0]?.product.id).toBe('p1');
    expect(idx.search('teflon 12 mm').results[0]?.product.id).toBe('p1');
    expect(idx.search('playo 8"').results[0]?.product.id).toBe('p2');
  });

  it('responde en menos de 150 ms con 15,000 SKUs (RNF-01)', () => {
    const products: ProductRow[] = [];
    for (let i = 0; i < 15_000; i++) {
      products.push(
        makeProduct({
          id: `p-${i}`,
          sku: `SKU-${i}`,
          barcode: `750000${String(i).padStart(6, '0')}`,
          name: `Tornillo hexagonal grado 5 ${i % 2 === 0 ? '1/2"' : '3/4"'} lote ${i}`,
          search_text: `tornillo hexagonal grado 5 ${i % 2 === 0 ? '0.5 in' : '0.75 in'} lote ${i}`,
        }),
      );
    }

    const index = new ProductSearchIndex({
      products,
      brands: [],
      categories: [],
      subcategories: [],
      units: [],
      presentations: [],
      aliases: [],
      relations: [],
    });

    const t0 = performance.now();
    const hit = index.findByBarcode('750000014999');
    const barcodeMs = performance.now() - t0;
    expect(hit?.item.product.id).toBe('p-14999');
    expect(barcodeMs).toBeLessThan(150);

    const t1 = performance.now();
    const res = index.search('tornillo 12 mm lote 1499', 25);
    const searchMs = performance.now() - t1;
    expect(res.results.length).toBeGreaterThan(0);
    expect(searchMs).toBeLessThan(150);
  });
});
