import type {
  BrandRow,
  CategoryRow,
  ProductAliasRow,
  ProductPresentationRow,
  ProductRelationRow,
  ProductRow,
  SubcategoryRow,
  UnitRow,
} from '@/types/database';

const FRACTIONS: ReadonlyArray<readonly [string, string]> = [
  ['15/16', '9375'],
  ['13/16', '8125'],
  ['11/16', '6875'],
  ['9/16', '5625'],
  ['7/16', '4375'],
  ['5/16', '3125'],
  ['3/16', '1875'],
  ['1/16', '0625'],
  ['7/8', '875'],
  ['5/8', '625'],
  ['3/8', '375'],
  ['1/8', '125'],
  ['3/4', '75'],
  ['1/4', '25'],
  ['1/2', '5'],
];

// Equivalencias de jerga ferretera y medidas nominales pulgada <-> milímetro para ampliar búsqueda local.
const SYNONYM_GROUPS: ReadonlyArray<ReadonlyArray<string>> = [
  ['teflon', 'sellarosca', 'cinta sellarosca'],
  ['playo', 'alicate', 'pinza'],
  ['perica', 'llave ajustable', 'cangreja'],
  ['espiche', 'chazo', 'taquete', 'anclaje'],
  ['breaker', 'termomagnetico', 'disyuntor'],
  ['gypsum', 'tabla yeso', 'panel yeso'],
  [' galletera', 'esmeriladora', 'pulidora'],
  ['pachon', 'tomacorriente', 'enchufe'],
  ['rodo', 'rodillo'],
  ['brocha', 'pincel'],
  ['0.25 in', '6 mm', '6.35 mm'],
  ['0.3125 in', '8 mm'],
  ['0.375 in', '9.5 mm', '10 mm'],
  ['0.5 in', '12 mm', '12.7 mm', '13 mm'],
  ['0.625 in', '16 mm'],
  ['0.75 in', '19 mm'],
  ['1 in', '25 mm', '25.4 mm'],
  ['1.5 in', '38 mm'],
  ['2 in', '50 mm'],
];

const DIACRITICS_FROM = 'áàäâãéèëêíìïîóòöôõúùüûñç”″';
const DIACRITICS_TO = 'aaaaaeeeeiiiiooooouuuunc""';

function stripChars(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const idx = DIACRITICS_FROM.indexOf(ch);
    out += idx >= 0 ? DIACRITICS_TO[idx] : ch;
  }
  return out;
}

/** Réplica exacta de public.normalize_search en PostgreSQL. */
export function normalizeSearch(input: string | null | undefined): string {
  if (!input) return '';
  let s = stripChars(input.toLowerCase());
  s = s.replace(/(\d),(\d)/g, '$1.$2');
  for (const [frac, dec] of FRACTIONS) {
    const escaped = frac.replace('/', '\\/');
    s = s.replace(new RegExp(`(\\d+)[ -]+${escaped}(?![0-9])`, 'g'), `$1.${dec}`);
    s = s.replace(new RegExp(`(^|[^0-9.])${escaped}(?![0-9])`, 'g'), `$10.${dec}`);
  }
  s = s.replace(/(^|[^0-9])\.(\d)/g, '$10.$2');
  s = s.replace(/\s*(pulgadas|pulgada|pulg\.?|plg\.?|")/g, ' in ');
  s = s.replace(/\s*(milimetros|milimetro)/g, ' mm ');
  s = s.replace(/([0-9])([a-z])/g, '$1 $2');
  s = s.replace(/([a-z])([0-9])/g, '$1 $2');
  s = s.replace(/[^a-z0-9. ]/g, ' ');
  s = s.replace(/\.(\s|$)/g, '$1');
  s = s.replace(/\s+/g, ' ');
  return s.trim();
}

function expandWithSynonyms(normalized: string): string {
  let extra = normalized;
  for (const group of SYNONYM_GROUPS) {
    const cleanGroup = group.map((g) => g.trim());
    if (cleanGroup.some((term) => normalized.includes(term))) {
      extra += ' ' + cleanGroup.join(' ');
    }
  }
  return extra;
}

export interface CatalogItem {
  product: ProductRow;
  brandName: string | null;
  categoryName: string | null;
  subcategoryName: string | null;
  unitName: string | null;
  unitAbbr: string | null;
  unitAllowsDecimal: boolean;
  presentations: ProductPresentationRow[];
  aliases: ProductAliasRow[];
  indexedText: string;
}

export interface BarcodeHit {
  item: CatalogItem;
  presentation: ProductPresentationRow | null;
}

export interface SearchOutput {
  results: CatalogItem[];
  similar: CatalogItem[];
  complements: CatalogItem[];
}

/** Clave de comparación de códigos: solo para códigos numéricos, sin ceros a la izquierda. */
export function looseBarcodeKey(code: string | null | undefined): string | null {
  const c = (code ?? '').trim();
  if (!/^\d+$/.test(c)) return null;
  const stripped = c.replace(/^0+/, '');
  return stripped || null;
}

/** Clave solo con letras y números, sin ceros a la izquierda; null si queda muy corta. */
export function alnumKey(code: string | null | undefined): string | null {
  const k = (code ?? '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^0+(?=\d)/, '');
  return k.length >= 4 ? k : null;
}

export class ProductSearchIndex {
  private readonly items: CatalogItem[] = [];
  private readonly byId = new Map<string, CatalogItem>();
  private readonly byBarcode = new Map<string, BarcodeHit>();
  /** Respaldo: código sin ceros a la izquierda (Excel los quita: 013050071 → 13050071) y SKU. */
  private readonly byBarcodeLoose = new Map<string, BarcodeHit>();
  private readonly bySku = new Map<string, BarcodeHit>();
  /** Último respaldo: solo letras y números (lectores con teclado en otro idioma cambian «-», «/», «'»). */
  private readonly byAlnum = new Map<string, BarcodeHit>();
  private readonly relationsByProduct = new Map<string, ProductRelationRow[]>();

  constructor(params: {
    products: ProductRow[];
    brands: BrandRow[];
    categories: CategoryRow[];
    subcategories: SubcategoryRow[];
    units: UnitRow[];
    presentations: ProductPresentationRow[];
    aliases: ProductAliasRow[];
    relations: ProductRelationRow[];
  }) {
    const brands = new Map(params.brands.map((b) => [b.id, b.name]));
    const categories = new Map(params.categories.map((c) => [c.id, c.name]));
    const subcategories = new Map(params.subcategories.map((s) => [s.id, s.name]));
    const units = new Map(params.units.map((u) => [u.id, u]));

    const presByProduct = new Map<string, ProductPresentationRow[]>();
    for (const p of params.presentations) {
      if (!p.active) continue;
      const list = presByProduct.get(p.product_id) ?? [];
      list.push(p);
      presByProduct.set(p.product_id, list);
    }

    const aliasesByProduct = new Map<string, ProductAliasRow[]>();
    for (const a of params.aliases) {
      const list = aliasesByProduct.get(a.product_id) ?? [];
      list.push(a);
      aliasesByProduct.set(a.product_id, list);
    }

    for (const r of params.relations) {
      const list = this.relationsByProduct.get(r.product_id) ?? [];
      list.push(r);
      this.relationsByProduct.set(r.product_id, list);
    }

    for (const product of params.products) {
      const brandName = product.brand_id ? (brands.get(product.brand_id) ?? null) : null;
      const categoryName = product.category_id ? (categories.get(product.category_id) ?? null) : null;
      const subcategoryName = product.subcategory_id ? (subcategories.get(product.subcategory_id) ?? null) : null;
      const unit = product.base_unit_id ? units.get(product.base_unit_id) : undefined;
      const presentations = (presByProduct.get(product.id) ?? []).sort((a, b) => a.sort - b.sort || a.factor - b.factor);
      const aliases = aliasesByProduct.get(product.id) ?? [];

      const raw = [
        product.name,
        product.sku,
        product.barcode,
        product.specs,
        brandName,
        categoryName,
        subcategoryName,
        ...aliases.map((a) => a.alias),
        ...presentations.map((pr) => `${pr.name} ${pr.barcode ?? ''}`),
      ]
        .filter(Boolean)
        .join(' ');

      const indexedText = expandWithSynonyms(product.search_text ? `${product.search_text} ${normalizeSearch(raw)}` : normalizeSearch(raw));

      const item: CatalogItem = {
        product,
        brandName,
        categoryName,
        subcategoryName,
        unitName: unit?.name ?? null,
        unitAbbr: unit?.abbreviation ?? null,
        unitAllowsDecimal: unit?.allows_decimal ?? false,
        presentations,
        aliases,
        indexedText,
      };
      this.items.push(item);
      this.byId.set(product.id, item);

      if (product.active) {
        for (const code of [product.barcode, product.sku]) {
          const k = alnumKey(code);
          if (k && !this.byAlnum.has(k)) this.byAlnum.set(k, { item, presentation: null });
        }
      }
      if (product.active && product.barcode) {
        const hit = { item, presentation: null };
        this.byBarcode.set(product.barcode.trim().toLowerCase(), hit);
        const loose = looseBarcodeKey(product.barcode);
        if (loose && !this.byBarcodeLoose.has(loose)) this.byBarcodeLoose.set(loose, hit);
      }
      if (product.active && product.sku) {
        const key = product.sku.trim().toLowerCase();
        if (key && !this.bySku.has(key)) this.bySku.set(key, { item, presentation: null });
        const loose = looseBarcodeKey(product.sku);
        if (loose && !this.bySku.has(`~${loose}`)) this.bySku.set(`~${loose}`, { item, presentation: null });
      }
      if (product.active) {
        for (const pr of presentations) {
          if (pr.barcode) {
            const hit = { item, presentation: pr };
            this.byBarcode.set(pr.barcode.trim().toLowerCase(), hit);
            const loose = looseBarcodeKey(pr.barcode);
            if (loose && !this.byBarcodeLoose.has(loose)) this.byBarcodeLoose.set(loose, hit);
          }
        }
      }
    }
  }

  getAll(includeInactive = false): CatalogItem[] {
    return includeInactive ? this.items : this.items.filter((i) => i.product.active);
  }

  getById(id: string): CatalogItem | undefined {
    return this.byId.get(id);
  }

  /**
   * Busca por código escaneado: 1) código de barras exacto; 2) el mismo código ignorando ceros a la
   * izquierda (Excel convierte 013050071 en 13050071); 3) SKU exacto o sin ceros a la izquierda
   * (en el sistema anterior la etiqueta impresa llevaba el SKU).
   */
  findByBarcode(code: string): BarcodeHit | null {
    // Limpia lo que agregan algunos lectores: \r, \n, tabulaciones y caracteres de control
    // eslint-disable-next-line no-control-regex
    const clean = code.replace(/[\u0000-\u001f\u007f]/g, '').trim().toLowerCase();
    if (!clean) return null;
    const exact = this.byBarcode.get(clean);
    if (exact) return exact;
    const loose = looseBarcodeKey(clean);
    return (
      (loose ? this.byBarcodeLoose.get(loose) : undefined) ??
      this.bySku.get(clean) ??
      (loose ? this.bySku.get(`~${loose}`) : undefined) ??
      (alnumKey(clean) ? this.byAlnum.get(alnumKey(clean) as string) : undefined) ??
      null
    );
  }

  /** Producto DESACTIVADO que tiene ese código (para avisar en lugar de decir «no encontrado»). */
  findInactiveByBarcode(code: string): CatalogItem | null {
    // eslint-disable-next-line no-control-regex
    const clean = code.replace(/[\u0000-\u001f\u007f]/g, '').trim().toLowerCase();
    if (!clean) return null;
    const loose = looseBarcodeKey(clean);
    const alnum = alnumKey(clean);
    const same = (v: string | null | undefined) =>
      Boolean(v) &&
      ((v as string).trim().toLowerCase() === clean ||
        (loose !== null && looseBarcodeKey(v as string) === loose) ||
        (Boolean(alnum) && alnumKey(v as string) === alnum));
    return (
      this.items.find(
        (i) =>
          !i.product.active &&
          (same(i.product.barcode) || same(i.product.sku) || i.presentations.some((pr) => same(pr.barcode))),
      ) ?? null
    );
  }

  search(query: string, limit = 30, includeInactive = false): SearchOutput {
    const trimmed = query.trim();
    if (!trimmed) {
      return {
        results: this.getAll(includeInactive).slice(0, limit),
        similar: [],
        complements: [],
      };
    }

    const exactBarcode = this.findByBarcode(trimmed);
    const norm = normalizeSearch(trimmed);
    const tokens = norm.split(' ').filter(Boolean);
    const scored: Array<{ item: CatalogItem; score: number }> = [];

    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (!includeInactive && !item.product.active) continue;

      if (exactBarcode && exactBarcode.item.product.id === item.product.id) {
        scored.push({ item, score: 1000 });
        continue;
      }

      const skuMatch = item.product.sku && item.product.sku.toLowerCase() === trimmed.toLowerCase();
      if (skuMatch) {
        scored.push({ item, score: 950 });
        continue;
      }

      if (tokens.length === 0) continue;
      let matchedAll = true;
      for (let t = 0; t < tokens.length; t++) {
        if (!item.indexedText.includes(tokens[t])) {
          matchedAll = false;
          break;
        }
      }
      if (!matchedAll) continue;

      let score = 100;
      const normName = normalizeSearch(item.product.name);
      if (normName.startsWith(norm)) score += 120;
      else if (normName.includes(norm)) score += 70;
      if (item.product.stock > 0 || item.product.is_kit) score += 15;
      scored.push({ item, score });
    }

    scored.sort((a, b) => b.score - a.score || a.item.product.name.localeCompare(b.item.product.name));
    const results = scored.slice(0, limit).map((s) => s.item);
    const { similar, complements } = this.recommendationsFor(results);
    return { results, similar, complements };
  }

  recommendationsFor(results: CatalogItem[]): { similar: CatalogItem[]; complements: CatalogItem[] } {
    if (results.length === 0) return { similar: [], complements: [] };
    const resultIds = new Set(results.map((r) => r.product.id));
    const similarSet = new Map<string, CatalogItem>();
    const complementSet = new Map<string, CatalogItem>();

    for (const r of results.slice(0, 5)) {
      const rels = this.relationsByProduct.get(r.product.id) ?? [];
      for (const rel of rels) {
        const target = this.byId.get(rel.related_id);
        if (!target || !target.product.active || resultIds.has(target.product.id)) continue;
        if (rel.relation === 'similar') similarSet.set(target.product.id, target);
        else complementSet.set(target.product.id, target);
      }
    }

    // Si algún resultado principal está agotado, sugerir equivalentes con stock en la misma subcategoría/categoría.
    const primary = results[0];
    if (similarSet.size < 4 && primary && (primary.product.stock <= 0 || results.length <= 3)) {
      for (const candidate of this.items) {
        if (similarSet.size >= 4) break;
        if (!candidate.product.active || candidate.product.stock <= 0 || resultIds.has(candidate.product.id)) continue;
        const sameSub = primary.product.subcategory_id && candidate.product.subcategory_id === primary.product.subcategory_id;
        const sameCat = !primary.product.subcategory_id && primary.product.category_id && candidate.product.category_id === primary.product.category_id;
        if (sameSub || sameCat) similarSet.set(candidate.product.id, candidate);
      }
    }

    return {
      similar: [...similarSet.values()].slice(0, 4),
      complements: [...complementSet.values()].slice(0, 4),
    };
  }
}
