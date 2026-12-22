import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { computeMarginFromPrice, suggestPriceFromMargin } from '@/lib/pricing';
import { defaultUnit as pickDefaultUnit } from '@/lib/defaultUnit';
import { formatMoney, formatQty, round2 } from '@/lib/money';
import { baseFactor, perBaseFromPerUnit, perUnitFromSaved } from '@/lib/presentationUnit';
import { createQuickTaxon, saveProductComplete, type UpsertProductInput } from '@/services/posBackend';
import type { ProductRow } from '@/types/database';
import type { CatalogBundle } from '@/types/domain';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import {
  BarcodeInUseDialog,
  barcodeOwnerMessage,
  findBarcodeOwner,
  findBarcodeOwnerRemote,
  type BarcodeOwner,
} from '@/components/BarcodeInUseDialog';

interface ProductFormModalProps {
  open: boolean;
  branchId: string;
  defaultTaxRate: number;
  catalog: CatalogBundle;
  canEditCost: boolean;
  editProduct?: ProductRow | null;
  prefillTerm?: string;
  /** 'modal' (por defecto, usado por POS/Compras) o 'page' (vista completa dentro del área principal). */
  variant?: 'modal' | 'page';
  onClose: () => void;
  onSaved: (product: ProductRow) => void;
  onCatalogRefresh: () => Promise<void>;
}

type InlineTaxonKind = 'brand' | 'category' | 'subcategory' | 'unit' | null;

/** IVA aplicado al precio de compra (Nicaragua 15 %). */
const PURCHASE_TAX_RATE = 15;
/** El margen de ganancia se calcula sobre el precio de compra con IVA. */
const withPurchaseTax = (cost: number) => round4((cost || 0) * (1 + PURCHASE_TAX_RATE / 100));

function round4(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 10000) / 10000;
}

/** Prefijo de 3 letras sin tildes a partir del nombre de la categoría (GEN si no hay). */
function skuPrefixFrom(text: string | undefined): string {
  const clean = (text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z]/g, '')
    .toUpperCase();
  return clean.slice(0, 3) || 'GEN';
}

export function ProductFormModal({
  open,
  branchId,
  defaultTaxRate,
  catalog,
  canEditCost,
  editProduct,
  prefillTerm = '',
  variant = 'modal',
  onClose,
  onSaved,
  onCatalogRefresh,
}: ProductFormModalProps) {
  const looksLikeBarcode = /^\d{6,18}$/.test(prefillTerm.trim());

  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [specs, setSpecs] = useState('');
  const [description, setDescription] = useState('');
  const [brandId, setBrandId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [subcategoryId, setSubcategoryId] = useState('');
  const [baseUnitId, setBaseUnitId] = useState('');
  const [supplierId, setSupplierId] = useState('');

  const [cost, setCost] = useState<number>(0);
  const [price, setPrice] = useState<number>(0);
  const [price2, setPrice2] = useState<number>(0);
  const [price3, setPrice3] = useState<number>(0);
  /** Precios adicionales visibles (0 = solo Precio 1, 1 = +Precio 2, 2 = +Precio 3). */
  const [extraPrices, setExtraPrices] = useState(0);
  const [marginInput, setMarginInput] = useState<string>('0');
  const [isTaxable, setIsTaxable] = useState(true);
  const [taxRate, setTaxRate] = useState<number>(defaultTaxRate);
  const [minMarginPct, setMinMarginPct] = useState<number>(20);

  const [initialStock, setInitialStock] = useState<number>(0);
  const [minStock, setMinStock] = useState<number>(0);
  const [reorderQty, setReorderQty] = useState<number>(0);
  const [allowFraction, setAllowFraction] = useState(false);
  const [isKit, setIsKit] = useState(false);
  const [active, setActive] = useState(true);

  const [aisle, setAisle] = useState('');
  const [shelf, setShelf] = useState('');
  const [bin, setBin] = useState('');

  const [aliasesText, setAliasesText] = useState('');
  const [presentations, setPresentations] = useState<
    Array<{
      id?: string;
      name: string;
      barcode: string;
      /** Cantidad en la unidad elegida (ej. 100 si Rollo = 100 m). */
      qty: number;
      /** Unidad elegida para la equivalencia ('' = unidad base del producto). */
      unitId: string;
      /** Cuántas unidades base vale 1 de la unidad elegida (solo si no es la base). */
      perUnit: number;
      /** Inverso de perUnit: cuántas unidades elegidas trae 1 unidad base (ej. 1 tubo = 6 m). */
      perBase: number;
      price: number;
    }>
  >([]);
  const [kitComponents, setKitComponents] = useState<Array<{ component_id: string; quantity: number }>>([]);
  const [relations, setRelations] = useState<Array<{ related_id: string; relation: 'similar' | 'complement' }>>([]);

  const [inlineKind, setInlineKind] = useState<InlineTaxonKind>(null);
  const [inlineName, setInlineName] = useState('');
  const [inlineAbbr, setInlineAbbr] = useState('');
  const [inlineDecimal, setInlineDecimal] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Advertencia de código de barras ya registrado: 'main' = código principal, número = presentación
  const [barcodeConflict, setBarcodeConflict] = useState<{ target: 'main' | number; owner: BarcodeOwner } | null>(null);

  // El formulario se llena una sola vez por apertura (o al cambiar de producto). Si el catálogo se
  // recarga con el formulario abierto (p. ej. al crear una marca, categoría o unidad) no se borra lo escrito.
  const loadedFormKey = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      loadedFormKey.current = null;
      return;
    }
    const formKey = editProduct ? `edit:${editProduct.id}` : `new:${prefillTerm}`;
    if (loadedFormKey.current === formKey) return;
    loadedFormKey.current = formKey;
    setError(null);
    setInlineKind(null);
    if (editProduct) {
      setName(editProduct.name);
      setSku(editProduct.sku ?? '');
      setBarcode(editProduct.barcode ?? '');
      setSpecs(editProduct.specs ?? '');
      setDescription(editProduct.description ?? '');
      setBrandId(editProduct.brand_id ?? '');
      setCategoryId(editProduct.category_id ?? '');
      setSubcategoryId(editProduct.subcategory_id ?? '');
      setBaseUnitId(editProduct.base_unit_id ?? pickDefaultUnit(catalog.units)?.id ?? '');
      setSupplierId(editProduct.preferred_supplier_id ?? '');
      setCost(editProduct.cost);
      setPrice(editProduct.price);
      setPrice2(editProduct.price2 ?? 0);
      setPrice3(editProduct.price3 ?? 0);
      setExtraPrices((editProduct.price3 ?? 0) > 0 ? 2 : (editProduct.price2 ?? 0) > 0 ? 1 : 0);
      const snap = computeMarginFromPrice(withPurchaseTax(editProduct.cost), editProduct.price, editProduct.is_taxable, editProduct.tax_rate);
      // Sin costo registrado no hay margen real (evita mostrar 100 %)
      setMarginInput(editProduct.cost > 0 ? String(snap.marginPct) : '');
      setIsTaxable(editProduct.is_taxable);
      setTaxRate(editProduct.tax_rate);
      setMinMarginPct(editProduct.min_margin_pct);
      setInitialStock(editProduct.stock);
      setMinStock(editProduct.min_stock);
      setReorderQty(editProduct.reorder_qty);
      setAllowFraction(editProduct.allow_fraction);
      setIsKit(editProduct.is_kit);
      setActive(editProduct.active);
      setAisle(editProduct.aisle ?? '');
      setShelf(editProduct.shelf ?? '');
      setBin(editProduct.bin ?? '');

      setAliasesText(
        catalog.aliases
          .filter((a) => a.product_id === editProduct.id)
          .map((a) => a.alias)
          .join(', '),
      );
      setPresentations(
        catalog.presentations
          .filter((p) => p.product_id === editProduct.id && p.active)
          .map((p) => {
            const unitId = p.unit_id && p.unit_id !== editProduct.base_unit_id ? p.unit_id : '';
            return {
              id: p.id,
              name: p.name,
              barcode: p.barcode ?? '',
              qty: unitId && p.unit_qty ? p.unit_qty : p.factor,
              unitId,
              perUnit: unitId ? perUnitFromSaved(p.factor, p.unit_qty, unitId, editProduct.base_unit_id) : 1,
              perBase: unitId ? perBaseFromPerUnit(perUnitFromSaved(p.factor, p.unit_qty, unitId, editProduct.base_unit_id)) : 1,
              price: p.price,
            };
          }),
      );
      const kit = catalog.kits.find((k) => k.product_id === editProduct.id);
      setKitComponents(
        kit
          ? catalog.kitItems
              .filter((ki) => ki.kit_id === kit.id)
              .map((ki) => ({ component_id: ki.component_id, quantity: ki.quantity }))
          : [],
      );
      setRelations(
        catalog.relations
          .filter((r) => r.product_id === editProduct.id)
          .map((r) => ({ related_id: r.related_id, relation: r.relation })),
      );
    } else {
      setName(looksLikeBarcode ? '' : prefillTerm.trim());
      setSku('');
      setBarcode(looksLikeBarcode ? prefillTerm.trim() : '');
      setSpecs('');
      setDescription('');
      setBrandId('');
      setCategoryId('');
      setSubcategoryId('');
      setBaseUnitId(pickDefaultUnit(catalog.units)?.id ?? '');
      setSupplierId('');
      setCost(0);
      setPrice(0);
      setPrice2(0);
      setPrice3(0);
      setExtraPrices(0);
      setMarginInput('30');
      setIsTaxable(true);
      setTaxRate(defaultTaxRate);
      setMinMarginPct(20);
      setInitialStock(0);
      setMinStock(0);
      setReorderQty(0);
      setAllowFraction(false);
      setIsKit(false);
      setActive(true);
      setAisle('');
      setShelf('');
      setBin('');
      setAliasesText('');
      setPresentations([]);
      setKitComponents([]);
      setRelations([]);
    }
  }, [open, editProduct, prefillTerm, looksLikeBarcode, catalog, defaultTaxRate]);

  // Si el formulario se abrió antes de que cargaran las unidades, se asigna «Unidad» al llegar
  useEffect(() => {
    if (open) setBaseUnitId((prev) => prev || pickDefaultUnit(catalog.units)?.id || '');
  }, [open, catalog.units]);

  useEffect(() => {
    if (!open || variant === 'page') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, variant]);

  const filteredSubcategories = useMemo(
    () => catalog.subcategories.filter((s) => s.category_id === categoryId),
    [catalog.subcategories, categoryId],
  );

  const effectiveCost = useMemo(() => {
    if (!isKit) return cost;
    return kitComponents.reduce((acc, kc) => {
      const comp = catalog.products.find((p) => p.id === kc.component_id);
      return acc + (comp?.cost ?? 0) * kc.quantity;
    }, 0);
  }, [isKit, cost, kitComponents, catalog.products]);

  const marginSnap = useMemo(
    () => computeMarginFromPrice(withPurchaseTax(effectiveCost), price, isTaxable, taxRate),
    [effectiveCost, price, isTaxable, taxRate],
  );

  const selectedUnit = useMemo(
    () => catalog.units.find((u) => u.id === baseUnitId) ?? null,
    [catalog.units, baseUnitId],
  );
  const stockAllowsDecimal = Boolean(selectedUnit?.allows_decimal) || allowFraction;

  // SKU automático: prefijo de la categoría + consecutivo libre (ej. HER-0007)
  const suggestedSku = useMemo(() => {
    const prefix = skuPrefixFrom(catalog.categories.find((c) => c.id === categoryId)?.name);
    const used = new Set(catalog.products.map((p) => (p.sku ?? '').toUpperCase()));
    let n = catalog.products.filter((p) => (p.sku ?? '').toUpperCase().startsWith(`${prefix}-`)).length + 1;
    let candidate = `${prefix}-${String(n).padStart(4, '0')}`;
    while (used.has(candidate)) {
      n += 1;
      candidate = `${prefix}-${String(n).padStart(4, '0')}`;
    }
    return candidate;
  }, [catalog.categories, catalog.products, categoryId]);

  if (!open) return null;

  const normalizeStockQty = (n: number) => {
    const safe = Number.isFinite(n) ? Math.max(0, n) : 0;
    return stockAllowsDecimal ? Math.round(safe * 1000) / 1000 : Math.round(safe);
  };

  const renderAddTaxonButton = (kind: Exclude<InlineTaxonKind, null>, label: string, disabled = false) => (
    <button
      type="button"
      className="btn btn-primary h-10 w-10 shrink-0 justify-center p-0"
      disabled={disabled}
      title={label}
      aria-label={label}
      onClick={() => {
        setInlineKind(kind);
        setInlineName('');
        setInlineAbbr('');
        setInlineDecimal(false);
      }}
    >
      <Plus size={18} strokeWidth={2.5} />
    </button>
  );

  const handleCostChange = (nextCost: number) => {
    setCost(nextCost);
    const snap = computeMarginFromPrice(withPurchaseTax(nextCost), price, isTaxable, taxRate);
    setMarginInput(nextCost > 0 ? String(snap.marginPct) : '');
  };

  const handlePriceChange = (nextPrice: number) => {
    setPrice(nextPrice);
    const snap = computeMarginFromPrice(withPurchaseTax(effectiveCost), nextPrice, isTaxable, taxRate);
    setMarginInput(effectiveCost > 0 ? String(snap.marginPct) : '');
  };

  const handleMarginChange = (raw: string) => {
    setMarginInput(raw);
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && effectiveCost > 0 && parsed < 99.5) {
      setPrice(suggestPriceFromMargin(withPurchaseTax(effectiveCost), parsed));
    }
  };

  const handleCreateInlineTaxon = async () => {
    if (!inlineKind) return;
    try {
      setError(null);
      const created = await createQuickTaxon(inlineKind, {
        name: inlineName,
        category_id: categoryId || undefined,
        abbreviation: inlineAbbr || undefined,
        allows_decimal: inlineDecimal,
      });
      await onCatalogRefresh();
      if (inlineKind === 'brand') setBrandId(created.id);
      if (inlineKind === 'category') {
        setCategoryId(created.id);
        setSubcategoryId('');
      }
      if (inlineKind === 'subcategory') setSubcategoryId(created.id);
      if (inlineKind === 'unit') setBaseUnitId(created.id);
      setInlineKind(null);
      setInlineName('');
      setInlineAbbr('');
      setInlineDecimal(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  /** Conflicto local: catálogo (excluye el propio producto) u otro código del mismo formulario. */
  const localBarcodeConflict = (target: 'main' | number, code: string): BarcodeOwner | null => {
    const c = code.trim();
    if (!c) return null;
    const owner = findBarcodeOwner(catalog, c, editProduct?.id ?? null);
    if (owner) return owner;
    const lc = c.toLowerCase();
    if (target !== 'main' && barcode.trim().toLowerCase() === lc) {
      return { code: c, productId: null, productName: name, sku: null, localLabel: 'el código principal de este producto' };
    }
    const dupIdx = presentations.findIndex((p, i) => i !== target && p.barcode.trim().toLowerCase() === lc);
    if (dupIdx >= 0) {
      return {
        code: c,
        productId: null,
        productName: name,
        sku: null,
        localLabel: `la presentación «${presentations[dupIdx].name || `#${dupIdx + 1}`}» de este producto`,
      };
    }
    return null;
  };

  /** Valida al perder foco o con el Enter del escáner; confirma en el servidor si hay conexión. */
  const validateBarcode = async (target: 'main' | number, code: string) => {
    const c = code.trim();
    if (!c) return;
    const local = localBarcodeConflict(target, c);
    if (local) {
      setBarcodeConflict({ target, owner: local });
      return;
    }
    const remote = await findBarcodeOwnerRemote(branchId, c, editProduct?.id ?? null);
    if (remote) setBarcodeConflict({ target, owner: remote });
  };

  const changeConflictCode = () => {
    if (!barcodeConflict) return;
    const { target } = barcodeConflict;
    if (target === 'main') setBarcode('');
    else setPresentations((prev) => prev.map((p, i) => (i === target ? { ...p, barcode: '' } : p)));
    setBarcodeConflict(null);
    const id = target === 'main' ? 'product-barcode-main' : `product-barcode-pres-${target}`;
    setTimeout(() => document.getElementById(id)?.focus(), 30);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // No guardar con un código de barras ya registrado en otro producto
    const targets: Array<{ target: 'main' | number; code: string }> = [
      { target: 'main' as const, code: barcode },
      ...presentations.map((p, i) => ({ target: i, code: p.barcode })),
    ].filter((t) => t.code.trim());
    for (const t of targets) {
      const owner = localBarcodeConflict(t.target, t.code);
      if (owner) {
        setError(barcodeOwnerMessage(owner));
        setBarcodeConflict({ target: t.target, owner });
        return;
      }
    }
    setSaving(true);
    setError(null);
    for (const t of targets) {
      const owner = await findBarcodeOwnerRemote(branchId, t.code, editProduct?.id ?? null);
      if (owner) {
        setSaving(false);
        setError(barcodeOwnerMessage(owner));
        setBarcodeConflict({ target: t.target, owner });
        return;
      }
    }
    try {
      const payload: UpsertProductInput = {
        id: editProduct?.id,
        branch_id: branchId,
        sku: sku.trim() || suggestedSku,
        barcode: barcode || null,
        name,
        specs: specs || null,
        description: description || null,
        brand_id: brandId || null,
        category_id: categoryId || null,
        subcategory_id: subcategoryId || null,
        base_unit_id: baseUnitId || null,
        cost: effectiveCost,
        original_cost: editProduct?.cost ?? null,
        price,
        price2,
        price3,
        is_taxable: isTaxable,
        tax_rate: isTaxable ? taxRate : 0,
        min_margin_pct: minMarginPct,
        initial_stock: editProduct ? undefined : normalizeStockQty(initialStock),
        min_stock: normalizeStockQty(minStock),
        reorder_qty: reorderQty,
        allow_fraction: allowFraction,
        price_locked: true,
        is_kit: isKit,
        aisle: aisle || null,
        shelf: shelf || null,
        bin: bin || null,
        preferred_supplier_id: supplierId || null,
        active,
        presentations: presentations.map((p) => {
          const unitId = p.unitId && p.unitId !== baseUnitId ? p.unitId : baseUnitId || null;
          return {
            id: p.id,
            name: p.name,
            barcode: p.barcode || null,
            factor: baseFactor(p.qty, unitId, baseUnitId || null, p.perUnit),
            price: p.price,
            unit_id: unitId,
            unit_qty: p.qty,
          };
        }),
        aliases: aliasesText
          .split(',')
          .map((a) => a.trim())
          .filter(Boolean),
        kitComponents,
        relations,
      };
      const badConv = presentations.find((p) => p.unitId && p.unitId !== baseUnitId && baseUnitId && !(p.perUnit > 0));
      if (badConv)
        throw new Error(
          `Indique la conversión de la presentación «${badConv.name || 'sin nombre'}» (ej. 1 tubo = 6 m) para saber cuánto descuenta del inventario.`,
        );
      const saved = await saveProductComplete(payload);
      await onCatalogRefresh();
      onSaved(saved);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const errCode = (err as { code?: string } | null)?.code;
      if (errCode === '23505' || /duplicate|duplicad|ya existe|unique/i.test(msg)) {
        // Conflicto de unicidad del servidor: indicar el producto que ya usa el código
        const owner = targets.map((t) => findBarcodeOwner(catalog, t.code, editProduct?.id ?? null)).find(Boolean);
        setError(owner ? barcodeOwnerMessage(owner) : `Código de barras o SKU ya registrado en otro producto. ${msg}`);
      } else {
        setError(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  const isPage = variant === 'page';
  const wrapperProps = isPage
    ? { className: 'no-print w-full' }
    : {
        className: 'no-print modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-3',
        role: 'dialog' as const,
        'aria-modal': true as const,
        'aria-label': editProduct ? 'Editar producto' : 'Registrar producto',
      };

  return (
    <div {...wrapperProps}>
      <form
        onSubmit={handleSubmit}
        className={
          isPage
            ? 'modal-panel flex w-full flex-col'
            : 'modal-panel flex max-h-[94vh] w-full max-w-4xl flex-col overflow-hidden'
        }
      >
        <div
          className="flex items-center justify-between border-b px-4 py-3"
          style={{ borderColor: 'var(--divider)' }}
        >
          <div>
            <h2 className="text-lg font-bold">
              {editProduct ? `Editar: ${editProduct.name}` : isPage ? 'Agregar Nuevo Producto' : 'Nuevo producto ferretero'}
            </h2>
            <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
              Datos generales, clasificación, precios, stock y presentaciones
            </p>
          </div>
          <button type="button" className="btn" onClick={onClose} aria-label="Cerrar formulario">
            <X size={16} /> {isPage ? 'Volver al listado' : null}
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-4">
          {error && (
            <div
              className="rounded border px-3 py-2 text-sm font-medium"
              style={{ backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}
              role="alert"
            >
              {error}
            </div>
          )}

          {/* ─── Datos generales ─── */}
          <section className="space-y-3">
            <h3 className="form-section-title">Datos generales</h3>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-sm font-semibold">Nombre comercial *</label>
                <input
                  required
                  className="field-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder='Ej. Clavo de acero con cabeza 2 1/2"'
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-semibold">Especificación técnica</label>
                <input
                  className="field-input"
                  value={specs}
                  onChange={(e) => setSpecs(e.target.value)}
                  placeholder="Calibre, presión, acabado"
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-semibold">Código de barras (EAN/UPC/128)</label>
                <input
                  className="field-input"
                  data-barcode-passthrough="true"
                  data-scan-isolated="true"
                  autoComplete="off"
                  id="product-barcode-main"
                  onBlur={(e) => void validateBarcode('main', e.target.value)}
                  onKeyDown={(e) => {
                    // El Enter del escáner no envía el formulario; valida si el código ya está registrado
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      void validateBarcode('main', e.currentTarget.value);
                    }
                  }}
                  value={barcode}
                  onChange={(e) => setBarcode(e.target.value)}
                  placeholder="Dejar vacío para granel"
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-semibold">SKU interno</label>
                <input
                  className="field-input"
                  value={sku}
                  onChange={(e) => setSku(e.target.value)}
                  placeholder={`Automático: ${suggestedSku}`}
                />
              </div>
              <div className="sm:col-span-3">
                <label className="mb-1 block text-sm font-semibold">Descripción del producto</label>
                <textarea
                  className="field-input min-h-[72px]"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Detalle, usos, características adicionales"
                />
              </div>
            </div>
          </section>

          {/* ─── Clasificación del producto ─── */}
          <section className="space-y-3">
            <h3 className="form-section-title">Clasificación del producto</h3>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="mb-1 block text-sm font-semibold">Marca</label>
                <div className="flex gap-1.5">
                  <SearchableSelect className="field-input min-w-0 flex-1" value={brandId} onChange={(e) => setBrandId(e.target.value)}>
                    <option value="">Sin marca</option>
                    {catalog.brands.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </SearchableSelect>
                  {renderAddTaxonButton('brand', 'Agregar marca')}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-sm font-semibold">Categoría</label>
                <div className="flex gap-1.5">
                  <SearchableSelect
                    className="field-input min-w-0 flex-1"
                    value={categoryId}
                    onChange={(e) => {
                      setCategoryId(e.target.value);
                      setSubcategoryId('');
                    }}
                  >
                    <option value="">Sin categoría</option>
                    {catalog.categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </SearchableSelect>
                  {renderAddTaxonButton('category', 'Agregar categoría')}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-sm font-semibold">Subcategoría</label>
                <div className="flex gap-1.5">
                  <SearchableSelect
                    className="field-input min-w-0 flex-1"
                    value={subcategoryId}
                    disabled={!categoryId}
                    onChange={(e) => setSubcategoryId(e.target.value)}
                  >
                    <option value="">{categoryId ? 'Sin subcategoría' : 'Elija categoría'}</option>
                    {filteredSubcategories.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </SearchableSelect>
                  {renderAddTaxonButton('subcategory', 'Agregar subcategoría', !categoryId)}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-sm font-semibold">Unidad de medida</label>
                <div className="flex gap-1.5">
                  <SearchableSelect className="field-input min-w-0 flex-1" value={baseUnitId} onChange={(e) => setBaseUnitId(e.target.value)}>
                    {catalog.units.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.abbreviation})
                      </option>
                    ))}
                  </SearchableSelect>
                  {renderAddTaxonButton('unit', 'Agregar unidad')}
                </div>
              </div>
            </div>

            {inlineKind && (
              <div
                className="flex flex-wrap items-end gap-2 rounded-xl border p-3"
                style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--border)' }}
              >
                <div className="min-w-[180px] flex-1">
                  <label className="mb-1 block text-sm font-semibold">
                    Nueva {inlineKind === 'brand' ? 'marca' : inlineKind === 'category' ? 'categoría' : inlineKind === 'subcategory' ? 'subcategoría' : 'unidad'}
                  </label>
                  <input
                    autoFocus
                    className="field-input"
                    value={inlineName}
                    onChange={(e) => setInlineName(e.target.value)}
                    placeholder="Nombre"
                  />
                </div>
                {inlineKind === 'unit' && (
                  <>
                    <div className="w-24">
                      <label className="mb-1 block text-sm font-semibold">Abrev.</label>
                      <input
                        className="field-input"
                        value={inlineAbbr}
                        onChange={(e) => setInlineAbbr(e.target.value)}
                        placeholder="lb, m"
                      />
                    </div>
                    <label className="flex h-10 items-center gap-1.5 text-sm font-semibold">
                      <input
                        type="checkbox"
                        checked={inlineDecimal}
                        onChange={(e) => setInlineDecimal(e.target.checked)}
                      />
                      Admite decimales
                    </label>
                  </>
                )}
                <button type="button" className="btn btn-primary" onClick={handleCreateInlineTaxon}>
                  Guardar
                </button>
                <button type="button" className="btn" onClick={() => setInlineKind(null)}>
                  Cancelar
                </button>
              </div>
            )}
          </section>

          {/* ─── Precios ─── */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="form-section-title">Precios</h3>
              <div className="flex flex-wrap items-center gap-4 text-sm font-semibold">
                <label className="flex items-center gap-1.5" title="Siempre activo: el cajero no puede cambiar el precio">
                  <input type="checkbox" checked readOnly disabled />
                  Bloquear precio al cajero
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={isKit} onChange={(e) => setIsKit(e.target.checked)} />
                  Es kit / combo
                </label>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="mb-1 block text-sm font-semibold">Precio de Compra (C$)</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={!canEditCost || isKit}
                  className="field-input"
                  value={round2(effectiveCost)}
                  onChange={(e) => handleCostChange(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-semibold">Precio de Compra con IVA (C$)</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={!canEditCost || isKit}
                  className="field-input"
                  value={round2(effectiveCost * (1 + PURCHASE_TAX_RATE / 100))}
                  onChange={(e) => handleCostChange(round4(Number(e.target.value) / (1 + PURCHASE_TAX_RATE / 100)))}
                />
                <p className="mt-1 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                  IVA {PURCHASE_TAX_RATE}% calculado automáticamente
                </p>
              </div>
              <div>
                <label className="mb-1 block text-sm font-semibold">Margen (%)</label>
                <input
                  type="number"
                  step="0.01"
                  className="field-input font-bold"
                  placeholder={effectiveCost > 0 ? undefined : 'Sin costo'}
                  disabled={effectiveCost <= 0}
                  title={effectiveCost > 0 ? undefined : 'Ingrese el precio de compra para calcular el margen'}
                  style={
                    effectiveCost > 0
                      ? {
                          color: marginSnap.marginPct >= 0 ? 'var(--ok-ink)' : 'var(--danger-ink)',
                          backgroundColor: marginSnap.marginPct >= 0 ? 'var(--ok-bg)' : 'var(--danger-bg)',
                          borderColor: marginSnap.marginPct >= 0 ? 'var(--ok-border)' : 'var(--danger-border)',
                        }
                      : undefined
                  }
                  value={marginInput}
                  onChange={(e) => handleMarginChange(e.target.value)}
                />
                {effectiveCost > 0 ? (
                  <p
                    className="mt-1 text-xs font-semibold"
                    style={{ color: marginSnap.netProfit >= 0 ? 'var(--ok-ink)' : 'var(--danger-ink)' }}
                  >
                    Ganancia: {formatMoney(marginSnap.netProfit)}
                  </p>
                ) : (
                  <p className="mt-1 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    Sin costo registrado: el margen no se calcula.
                  </p>
                )}
              </div>
              <div>
                <label className="mb-1 block text-sm font-semibold">Precio de Venta (C$) *</label>
                <input
                  required
                  type="number"
                  min={0}
                  step="0.01"
                  className="field-input font-bold"
                  value={price}
                  onChange={(e) => handlePriceChange(Number(e.target.value))}
                />
              </div>
            </div>

            {/* Precios adicionales (Precio 2 y Precio 3) */}
            {extraPrices > 0 && (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {([
                  { n: 2, value: price2, set: setPrice2 },
                  { n: 3, value: price3, set: setPrice3 },
                ] as const)
                  .slice(0, extraPrices)
                  .map(({ n, value, set }) => {
                    const snap = computeMarginFromPrice(withPurchaseTax(effectiveCost), value, isTaxable, taxRate);
                    return (
                      <div key={n}>
                        <div className="mb-1 flex items-center justify-between gap-2">
                          <label className="block text-sm font-semibold">Precio {n} (C$)</label>
                          <button
                            type="button"
                            className="text-xs font-bold"
                            style={{ color: 'var(--danger-ink)' }}
                            onClick={() => {
                              if (n === 2) {
                                // Al quitar el Precio 2, el Precio 3 pasa a ser el 2
                                setPrice2(extraPrices === 2 ? price3 : 0);
                                setPrice3(0);
                              } else setPrice3(0);
                              setExtraPrices(extraPrices - 1);
                            }}
                            aria-label={`Quitar precio ${n}`}
                          >
                            Quitar
                          </button>
                        </div>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          className="field-input font-bold"
                          value={value}
                          onChange={(e) => set(Number(e.target.value))}
                        />
                        {value > 0 && effectiveCost > 0 ? (
                          <p
                            className="mt-1 text-xs font-semibold"
                            style={{ color: snap.marginPct >= 0 ? 'var(--ok-ink)' : 'var(--danger-ink)' }}
                          >
                            Margen {round2(snap.marginPct)}% · Ganancia {formatMoney(snap.netProfit)}
                          </p>
                        ) : (
                          <p className="mt-1 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                            {effectiveCost > 0 ? 'Ingrese el precio.' : 'Sin costo: el margen no se calcula.'}
                          </p>
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
            {extraPrices < 2 && (
              <button type="button" className="btn font-bold" onClick={() => setExtraPrices(extraPrices + 1)}>
                <Plus size={15} /> Agregar precio ({extraPrices === 0 ? 'Precio 2' : 'Precio 3'})
              </button>
            )}
          </section>

          {/* ─── Stock ─── */}
          {!isKit && (
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="form-section-title">Stock</h3>
                <label className="flex items-center gap-1.5 text-sm font-semibold">
                  <input type="checkbox" checked={allowFraction} onChange={(e) => setAllowFraction(e.target.checked)} />
                  Venta fraccionada (1/4, 1/2, 3/4)
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                {!editProduct && (
                  <div>
                    <label className="mb-1 block text-sm font-semibold">
                      Stock inicial ({selectedUnit?.abbreviation ?? 'und'})
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={stockAllowsDecimal ? '0.001' : '1'}
                      className="field-input"
                      value={initialStock}
                      onChange={(e) => setInitialStock(normalizeStockQty(Number(e.target.value)))}
                    />
                  </div>
                )}
                <div>
                  <label className="mb-1 block text-sm font-semibold">
                    Stock mínimo ({selectedUnit?.abbreviation ?? 'und'})
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={stockAllowsDecimal ? '0.001' : '1'}
                    className="field-input"
                    value={minStock}
                    onChange={(e) => setMinStock(normalizeStockQty(Number(e.target.value)))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-semibold">Proveedor habitual</label>
                  <SearchableSelect className="field-input" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                    <option value="">Ninguno</option>
                    {catalog.suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </SearchableSelect>
                </div>
              </div>
              <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                {stockAllowsDecimal
                  ? 'Esta unidad admite decimales en el stock.'
                  : 'Esta unidad solo admite cantidades enteras en el stock.'}
              </p>
            </section>
          )}

          {isKit && (
            <div className="rounded border p-3" style={{ borderColor: 'var(--divider)' }}>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-bold">Componentes del kit (descuentan inventario al venderse)</span>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setKitComponents([...kitComponents, { component_id: '', quantity: 1 }])}
                >
                  <Plus size={14} /> Agregar componente
                </button>
              </div>
              {kitComponents.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  Agregue los productos individuales que conforman este paquete comercial.
                </p>
              ) : (
                <div className="space-y-2">
                  {kitComponents.map((kc, idx) => (
                    <div key={idx} className="grid grid-cols-12 items-center gap-2">
                      <SearchableSelect
                        className="field-input col-span-8"
                        value={kc.component_id}
                        onChange={(e) => {
                          const copy = [...kitComponents];
                          copy[idx] = { ...kc, component_id: e.target.value };
                          setKitComponents(copy);
                        }}
                      >
                        <option value="">Seleccione producto...</option>
                        {catalog.products
                          .filter((p) => !p.is_kit && p.id !== editProduct?.id && (p.active || p.id === kc.component_id))
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} (Stock: {p.stock})
                            </option>
                          ))}
                      </SearchableSelect>
                      <input
                        type="number"
                        min={0.001}
                        step="0.001"
                        className="field-input col-span-3"
                        value={kc.quantity}
                        onChange={(e) => {
                          const copy = [...kitComponents];
                          copy[idx] = { ...kc, quantity: Number(e.target.value) };
                          setKitComponents(copy);
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-danger col-span-1"
                        onClick={() => setKitComponents(kitComponents.filter((_, i) => i !== idx))}
                        aria-label="Quitar componente"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ─── Presentaciones ─── */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="form-section-title">Presentaciones de venta</h3>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  setPresentations([...presentations, { name: '', barcode: '', qty: 1, unitId: '', perUnit: 1, perBase: 1, price: price || 0 }])
                }
              >
                <Plus size={15} /> Nueva presentación
              </button>
            </div>
            {presentations.length === 0 ? (
              <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                Opcional: agregue Media libra (equivale a 0.5 lb), Caja (12 und), Rollo (100 m) o Saco (46 kg) con su propio precio y
                código de barras.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                <table className="data-table w-full text-sm">
                  <thead>
                    <tr className="text-left">
                      <th>Nombre</th>
                      <th>Equivale a</th>
                      <th className="text-right">Precio de Venta</th>
                      <th>Código de barras</th>
                      <th className="w-12" />
                    </tr>
                  </thead>
                  <tbody>
                    {presentations.map((pr, idx) => (
                      <tr key={pr.id ?? idx}>
                        <td>
                          <input
                            className="field-input min-w-[160px]"
                            placeholder="Ej. Caja 25 lb"
                            aria-label="Nombre de la presentación"
                            value={pr.name}
                            onChange={(e) => {
                              const copy = [...presentations];
                              copy[idx] = { ...pr, name: e.target.value };
                              setPresentations(copy);
                            }}
                          />
                        </td>
                        <td>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <input
                              type="number"
                              min={0.0001}
                              step="0.0001"
                              className="field-input w-24 text-right font-semibold"
                              aria-label="Cantidad a la que equivale la presentación"
                              value={pr.qty}
                              onChange={(e) => {
                                const copy = [...presentations];
                                copy[idx] = { ...pr, qty: Number(e.target.value) };
                                setPresentations(copy);
                              }}
                            />
                            <select
                              className="field-input w-28 font-semibold"
                              aria-label="Unidad de la equivalencia"
                              value={pr.unitId || baseUnitId}
                              onChange={(e) => {
                                const copy = [...presentations];
                                const v = e.target.value === baseUnitId ? '' : e.target.value;
                                // Al pasar a otra unidad la conversión queda vacía para obligar a indicarla
                                // (antes quedaba en 1 y un «1 m» descontaba un tubo completo).
                                const keep = v && pr.unitId;
                                copy[idx] = { ...pr, unitId: v, perUnit: v ? (keep ? pr.perUnit : 0) : 1, perBase: v ? (keep ? pr.perBase : 0) : 1 };
                                setPresentations(copy);
                              }}
                            >
                              {!baseUnitId && <option value="">und</option>}
                              {catalog.units.map((u) => (
                                <option key={u.id} value={u.id}>
                                  {u.abbreviation}
                                  {u.id === baseUnitId ? ' (base)' : ''}
                                </option>
                              ))}
                            </select>
                          </div>
                          {pr.unitId && baseUnitId && pr.unitId !== baseUnitId && (() => {
                            const unitAbbr = catalog.units.find((u) => u.id === pr.unitId)?.abbreviation ?? '';
                            const baseAbbr = selectedUnit?.abbreviation ?? 'und';
                            const missing = !(pr.perUnit > 0);
                            return (
                              <div className="mt-1.5 space-y-1 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  1 {baseAbbr} (base) trae
                                  <input
                                    type="number"
                                    min={0.0001}
                                    step="any"
                                    className="field-input w-20 py-1 text-right text-xs"
                                    aria-label="Cuántas unidades de la presentación trae 1 unidad base"
                                    placeholder="ej. 6"
                                    value={pr.perBase || ''}
                                    onChange={(e) => {
                                      const n = Number(e.target.value);
                                      const copy = [...presentations];
                                      copy[idx] = { ...pr, perBase: n, perUnit: n > 0 ? 1 / n : 0 };
                                      setPresentations(copy);
                                    }}
                                  />
                                  {unitAbbr}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  o bien 1 {unitAbbr} =
                                  <input
                                    type="number"
                                    min={0.0001}
                                    step="any"
                                    className="field-input w-20 py-1 text-right text-xs"
                                    aria-label="Conversión a la unidad base"
                                    value={pr.perUnit ? Math.round(pr.perUnit * 10000) / 10000 : ''}
                                    onChange={(e) => {
                                      const n = Number(e.target.value);
                                      const copy = [...presentations];
                                      copy[idx] = { ...pr, perUnit: n, perBase: perBaseFromPerUnit(n) };
                                      setPresentations(copy);
                                    }}
                                  />
                                  {baseAbbr}
                                </div>
                                <div style={missing ? { color: 'var(--danger, #b91c1c)' } : undefined}>
                                  {missing
                                    ? `Indique la conversión (ej. 1 tubo = 6 m)`
                                    : `Descuenta ${formatQty(baseFactor(pr.qty, pr.unitId, baseUnitId, pr.perUnit))} ${baseAbbr} por cada venta`}
                                </div>
                              </div>
                            );
                          })()}
                        </td>
                        <td>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            className="field-input ml-auto w-28 text-right font-semibold"
                            aria-label="Precio de venta de la presentación"
                            value={pr.price}
                            onChange={(e) => {
                              const copy = [...presentations];
                              copy[idx] = { ...pr, price: Number(e.target.value) };
                              setPresentations(copy);
                            }}
                          />
                        </td>
                        <td>
                          <input
                            className="field-input min-w-[150px]"
                            data-barcode-passthrough="true"
                            data-scan-isolated="true"
                            autoComplete="off"
                            id={`product-barcode-pres-${idx}`}
                            onBlur={(e) => void validateBarcode(idx, e.target.value)}
                            onKeyDown={(e) => {
                              // El Enter del escáner no envía el formulario; valida si el código ya está registrado
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                e.stopPropagation();
                                void validateBarcode(idx, e.currentTarget.value);
                              }
                            }}
                            placeholder="Opcional"
                            aria-label="Código de barras de la presentación"
                            value={pr.barcode}
                            onChange={(e) => {
                              const copy = [...presentations];
                              copy[idx] = { ...pr, barcode: e.target.value };
                              setPresentations(copy);
                            }}
                          />
                        </td>
                        <td className="text-right">
                          <button
                            type="button"
                            className="btn btn-danger min-h-0 px-2 py-1.5"
                            onClick={() => setPresentations(presentations.filter((_, i) => i !== idx))}
                            aria-label="Eliminar presentación"
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>

        <div
          className="flex items-center justify-between border-t px-4 py-3"
          style={{ borderColor: 'var(--divider)' }}
        >
          <label className="flex items-center gap-2 text-xs font-semibold">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            Producto activo para venta
          </label>
          <div className="flex items-center gap-2">
            <button type="button" className="btn" onClick={onClose}>
              Cancelar
            </button>
            <button type="submit" disabled={saving} className="btn btn-primary">
              {saving ? 'Guardando...' : editProduct ? 'Guardar cambios' : 'Guardar producto'}
            </button>
          </div>
        </div>
      </form>
      <BarcodeInUseDialog
        owner={barcodeConflict?.owner ?? null}
        onChangeCode={changeConflictCode}
        onClose={() => setBarcodeConflict(null)}
      />
    </div>
  );
}
