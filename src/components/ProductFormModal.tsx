import { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { computeMarginFromPrice, extractPriceExTaxFromFinal, suggestPriceFromMargin } from '@/lib/pricing';
import { formatMoney } from '@/lib/money';
import { createQuickTaxon, saveProductComplete, type UpsertProductInput } from '@/services/posBackend';
import type { ProductRow } from '@/types/database';
import type { CatalogBundle } from '@/types/domain';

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
  const [marginInput, setMarginInput] = useState<string>('0');
  const [isTaxable, setIsTaxable] = useState(true);
  const [taxRate, setTaxRate] = useState<number>(defaultTaxRate);
  const [minMarginPct, setMinMarginPct] = useState<number>(20);

  const [initialStock, setInitialStock] = useState<number>(0);
  const [minStock, setMinStock] = useState<number>(0);
  const [reorderQty, setReorderQty] = useState<number>(0);
  const [allowFraction, setAllowFraction] = useState(false);
  const [priceLocked, setPriceLocked] = useState(true);
  const [isKit, setIsKit] = useState(false);
  const [active, setActive] = useState(true);

  const [aisle, setAisle] = useState('');
  const [shelf, setShelf] = useState('');
  const [bin, setBin] = useState('');

  const [aliasesText, setAliasesText] = useState('');
  const [presentations, setPresentations] = useState<
    Array<{ id?: string; name: string; barcode: string; factor: number; price: number }>
  >([]);
  const [kitComponents, setKitComponents] = useState<Array<{ component_id: string; quantity: number }>>([]);
  const [relations, setRelations] = useState<Array<{ related_id: string; relation: 'similar' | 'complement' }>>([]);

  const [inlineKind, setInlineKind] = useState<InlineTaxonKind>(null);
  const [inlineName, setInlineName] = useState('');
  const [inlineAbbr, setInlineAbbr] = useState('');
  const [inlineDecimal, setInlineDecimal] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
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
      setBaseUnitId(editProduct.base_unit_id ?? catalog.units[0]?.id ?? '');
      setSupplierId(editProduct.preferred_supplier_id ?? '');
      setCost(editProduct.cost);
      setPrice(editProduct.price);
      setPrice2(editProduct.price2 ?? 0);
      setPrice3(editProduct.price3 ?? 0);
      const snap = computeMarginFromPrice(editProduct.cost, editProduct.price, editProduct.is_taxable, editProduct.tax_rate);
      setMarginInput(String(snap.marginPct));
      setIsTaxable(editProduct.is_taxable);
      setTaxRate(editProduct.tax_rate);
      setMinMarginPct(editProduct.min_margin_pct);
      setInitialStock(editProduct.stock);
      setMinStock(editProduct.min_stock);
      setReorderQty(editProduct.reorder_qty);
      setAllowFraction(editProduct.allow_fraction);
      setPriceLocked(editProduct.price_locked);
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
          .filter((p) => p.product_id === editProduct.id)
          .map((p) => ({ id: p.id, name: p.name, barcode: p.barcode ?? '', factor: p.factor, price: p.price })),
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
      setBaseUnitId(catalog.units[0]?.id ?? '');
      setSupplierId('');
      setCost(0);
      setPrice(0);
      setPrice2(0);
      setPrice3(0);
      setMarginInput('30');
      setIsTaxable(true);
      setTaxRate(defaultTaxRate);
      setMinMarginPct(20);
      setInitialStock(0);
      setMinStock(0);
      setReorderQty(0);
      setAllowFraction(false);
      setPriceLocked(true);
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
    () => computeMarginFromPrice(effectiveCost, price, isTaxable, taxRate),
    [effectiveCost, price, isTaxable, taxRate],
  );

  if (!open) return null;

  const handleCostChange = (nextCost: number) => {
    setCost(nextCost);
    const snap = computeMarginFromPrice(nextCost, price, isTaxable, taxRate);
    setMarginInput(String(snap.marginPct));
  };

  const handlePriceChange = (nextPrice: number) => {
    setPrice(nextPrice);
    const snap = computeMarginFromPrice(effectiveCost, nextPrice, isTaxable, taxRate);
    setMarginInput(String(snap.marginPct));
  };

  const handleMarginChange = (raw: string) => {
    setMarginInput(raw);
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && effectiveCost > 0 && parsed < 99.5) {
      setPrice(suggestPriceFromMargin(effectiveCost, parsed));
    }
  };

  const handleFinalPriceChange = (finalVal: number) => {
    const exTax = extractPriceExTaxFromFinal(finalVal, isTaxable, taxRate);
    handlePriceChange(exTax);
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const payload: UpsertProductInput = {
        id: editProduct?.id,
        branch_id: branchId,
        sku: sku || null,
        barcode: barcode || null,
        name,
        specs: specs || null,
        description: description || null,
        brand_id: brandId || null,
        category_id: categoryId || null,
        subcategory_id: subcategoryId || null,
        base_unit_id: baseUnitId || null,
        cost: effectiveCost,
        price,
        price2,
        price3,
        is_taxable: isTaxable,
        tax_rate: isTaxable ? taxRate : 0,
        min_margin_pct: minMarginPct,
        initial_stock: editProduct ? undefined : initialStock,
        min_stock: minStock,
        reorder_qty: reorderQty,
        allow_fraction: allowFraction,
        price_locked: priceLocked,
        is_kit: isKit,
        aisle: aisle || null,
        shelf: shelf || null,
        bin: bin || null,
        preferred_supplier_id: supplierId || null,
        active,
        presentations: presentations.map((p) => ({
          id: p.id,
          name: p.name,
          barcode: p.barcode || null,
          factor: p.factor,
          price: p.price,
        })),
        aliases: aliasesText
          .split(',')
          .map((a) => a.trim())
          .filter(Boolean),
        kitComponents,
        relations,
      };
      const saved = await saveProductComplete(payload);
      await onCatalogRefresh();
      onSaved(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
              Taxonomía en línea, margen reactivo, presentaciones, alias y combos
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
                placeholder="Ej. TOR-CLV-25"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-semibold">Sinónimos / jerga (separados por coma)</label>
              <input
                className="field-input"
                value={aliasesText}
                onChange={(e) => setAliasesText(e.target.value)}
                placeholder="teflón, cinta sellarosca, playo"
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

          <div
            className="rounded border p-3"
            style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}
          >
            <div className="mb-2 text-xs font-bold">Clasificación y unidad base (+ Agregar sin salir)</div>
            <div className="grid gap-3 sm:grid-cols-4">
              <div>
                <div className="mb-1 flex items-center justify-between text-xs font-semibold">
                  <span>Marca</span>
                  <button
                    type="button"
                    className="underline"
                    onClick={() => {
                      setInlineKind('brand');
                      setInlineName('');
                    }}
                  >
                    + Agregar
                  </button>
                </div>
                <select className="field-input" value={brandId} onChange={(e) => setBrandId(e.target.value)}>
                  <option value="">Sin marca</option>
                  {catalog.brands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-xs font-semibold">
                  <span>Categoría</span>
                  <button
                    type="button"
                    className="underline"
                    onClick={() => {
                      setInlineKind('category');
                      setInlineName('');
                    }}
                  >
                    + Agregar
                  </button>
                </div>
                <select
                  className="field-input"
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
                </select>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-xs font-semibold">
                  <span>Subcategoría</span>
                  <button
                    type="button"
                    className="underline disabled:opacity-40"
                    disabled={!categoryId}
                    onClick={() => {
                      setInlineKind('subcategory');
                      setInlineName('');
                    }}
                  >
                    + Agregar
                  </button>
                </div>
                <select
                  className="field-input"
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
                </select>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-xs font-semibold">
                  <span>Unidad base inventario</span>
                  <button
                    type="button"
                    className="underline"
                    onClick={() => {
                      setInlineKind('unit');
                      setInlineName('');
                      setInlineAbbr('');
                    }}
                  >
                    + Agregar
                  </button>
                </div>
                <select className="field-input" value={baseUnitId} onChange={(e) => setBaseUnitId(e.target.value)}>
                  {catalog.units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.abbreviation})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {inlineKind && (
              <div
                className="mt-3 flex flex-wrap items-end gap-2 rounded border p-2.5"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                <div className="min-w-[180px] flex-1">
                  <label className="mb-1 block text-sm font-semibold">
                    Nuevo registro ({inlineKind === 'brand' ? 'Marca' : inlineKind === 'category' ? 'Categoría' : inlineKind === 'subcategory' ? 'Subcategoría' : 'Unidad'})
                  </label>
                  <input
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
                    <label className="flex h-10 items-center gap-1.5 text-xs font-semibold">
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
                  Guardar en línea
                </button>
                <button type="button" className="btn" onClick={() => setInlineKind(null)}>
                  Cancelar
                </button>
              </div>
            )}
          </div>

          <div className="rounded border p-3" style={{ borderColor: 'var(--divider)' }}>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold">Precios, impuestos (IVA) y margen bidireccional</span>
              <div className="flex flex-wrap items-center gap-4 text-xs font-semibold">
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={isTaxable} onChange={(e) => setIsTaxable(e.target.checked)} />
                  Grava IVA ({taxRate}%)
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={allowFraction} onChange={(e) => setAllowFraction(e.target.checked)} />
                  Venta fraccionada (1/4, 1/2, 3/4)
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={priceLocked} onChange={(e) => setPriceLocked(e.target.checked)} />
                  Bloquear precio unitario al cajero
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={isKit} onChange={(e) => setIsKit(e.target.checked)} />
                  Es kit / combo ferretero
                </label>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-5">
              <div>
                <label className="mb-1 block text-sm font-semibold">Costo base (C$)</label>
                <input
                  type="number"
                  min={0}
                  step="0.0001"
                  disabled={!canEditCost || isKit}
                  className="field-input"
                  value={effectiveCost}
                  onChange={(e) => handleCostChange(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-semibold">Margen s/venta (%)</label>
                <input
                  type="number"
                  step="0.01"
                  className="field-input"
                  value={marginInput}
                  onChange={(e) => handleMarginChange(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-semibold">Precio 1 sin IVA (C$) *</label>
                <input
                  required
                  type="number"
                  min={0}
                  step="0.01"
                  className="field-input"
                  value={price}
                  onChange={(e) => handlePriceChange(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-semibold">Precio 1 final con IVA (C$)</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  className="field-input"
                  value={marginSnap.finalPrice}
                  onChange={(e) => handleFinalPriceChange(Number(e.target.value))}
                />
              </div>
              <div
                className="flex flex-col justify-center rounded border px-2.5 py-1.5 text-xs"
                style={{
                  backgroundColor: marginSnap.marginPct < minMarginPct && price > 0 ? 'var(--warn-bg)' : 'var(--surface-muted)',
                  borderColor: marginSnap.marginPct < minMarginPct && price > 0 ? 'var(--warn-border)' : 'var(--divider)',
                }}
              >
                <span className="font-semibold">Utilidad neta: {formatMoney(marginSnap.netProfit)}</span>
                <span>IVA: {formatMoney(marginSnap.taxAmount)}</span>
                <span>Recargo s/costo: {marginSnap.markupPct}%</span>
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            <div>
              <label className="mb-1 block text-sm font-semibold">Precio 2 sin IVA (C$)</label>
              <input
                type="number"
                min={0}
                step="0.01"
                className="field-input"
                value={price2}
                onChange={(e) => setPrice2(Number(e.target.value))}
              />
              <p className="mt-1 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                Con IVA: {formatMoney(computeMarginFromPrice(effectiveCost, price2, isTaxable, taxRate).finalPrice)}
              </p>
            </div>
            <div>
              <label className="mb-1 block text-sm font-semibold">Precio 3 sin IVA (C$)</label>
              <input
                type="number"
                min={0}
                step="0.01"
                className="field-input"
                value={price3}
                onChange={(e) => setPrice3(Number(e.target.value))}
              />
              <p className="mt-1 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                Con IVA: {formatMoney(computeMarginFromPrice(effectiveCost, price3, isTaxable, taxRate).finalPrice)}
              </p>
            </div>
          </div>

          {!isKit && (
            <div className="grid gap-3 sm:grid-cols-7">
              {!editProduct && (
                <div>
                  <label className="mb-1 block text-sm font-semibold">Stock inicial</label>
                  <input
                    type="number"
                    step="0.001"
                    className="field-input"
                    value={initialStock}
                    onChange={(e) => setInitialStock(Number(e.target.value))}
                  />
                </div>
              )}
              <div>
                <label className="mb-1 block text-sm font-semibold">Stock mínimo</label>
                <input
                  type="number"
                  min={0}
                  step="0.001"
                  className="field-input"
                  value={minStock}
                  onChange={(e) => setMinStock(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-semibold">Cant. reorden</label>
                <input
                  type="number"
                  min={0}
                  step="0.001"
                  className="field-input"
                  value={reorderQty}
                  onChange={(e) => setReorderQty(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-semibold">Pasillo</label>
                <input className="field-input" value={aisle} onChange={(e) => setAisle(e.target.value)} placeholder="P1" />
              </div>
              <div>
                <label className="mb-1 block text-sm font-semibold">Estante</label>
                <input className="field-input" value={shelf} onChange={(e) => setShelf(e.target.value)} placeholder="E2" />
              </div>
              <div>
                <label className="mb-1 block text-sm font-semibold">Gaveta</label>
                <input className="field-input" value={bin} onChange={(e) => setBin(e.target.value)} placeholder="G4" />
              </div>
              <div>
                <label className="mb-1 block text-sm font-semibold">Proveedor habitual</label>
                <select className="field-input" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                  <option value="">Ninguno</option>
                  {catalog.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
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
                      <select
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
                          .filter((p) => !p.is_kit && p.id !== editProduct?.id)
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} (Stock: {p.stock})
                            </option>
                          ))}
                      </select>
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

          <div className="rounded border p-3" style={{ borderColor: 'var(--divider)' }}>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-bold">
                Presentaciones adicionales de venta sobre el inventario base (RF-22)
              </span>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  setPresentations([...presentations, { name: '', barcode: '', factor: 1, price: price || 0 }])
                }
              >
                <Plus size={14} /> Nueva presentación
              </button>
            </div>
            {presentations.length === 0 ? (
              <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                Opcional: agregue Media libra (factor 0.5), Bolsa, Caja o Lance con su propio precio y código de barras.
              </p>
            ) : (
              <div className="space-y-2">
                {presentations.map((pr, idx) => (
                  <div key={idx} className="grid grid-cols-12 items-center gap-2">
                    <input
                      className="field-input col-span-4"
                      placeholder="Nombre (ej. Caja 25 lb)"
                      value={pr.name}
                      onChange={(e) => {
                        const copy = [...presentations];
                        copy[idx] = { ...pr, name: e.target.value };
                        setPresentations(copy);
                      }}
                    />
                    <input
                      type="number"
                      min={0.0001}
                      step="0.0001"
                      className="field-input col-span-2"
                      placeholder="Factor"
                      value={pr.factor}
                      onChange={(e) => {
                        const copy = [...presentations];
                        copy[idx] = { ...pr, factor: Number(e.target.value) };
                        setPresentations(copy);
                      }}
                    />
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      className="field-input col-span-2"
                      placeholder="Precio sin IVA"
                      value={pr.price}
                      onChange={(e) => {
                        const copy = [...presentations];
                        copy[idx] = { ...pr, price: Number(e.target.value) };
                        setPresentations(copy);
                      }}
                    />
                    <input
                      className="field-input col-span-3"
                      data-barcode-passthrough="true"
                      placeholder="Código barras (opcional)"
                      value={pr.barcode}
                      onChange={(e) => {
                        const copy = [...presentations];
                        copy[idx] = { ...pr, barcode: e.target.value };
                        setPresentations(copy);
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-danger col-span-1"
                      onClick={() => setPresentations(presentations.filter((_, i) => i !== idx))}
                      aria-label="Eliminar presentación"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded border p-3" style={{ borderColor: 'var(--divider)' }}>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-bold">Artículos similares o complementarios sugeridos (RF-24)</span>
              <button
                type="button"
                className="btn"
                onClick={() => setRelations([...relations, { related_id: '', relation: 'complement' }])}
              >
                <Plus size={14} /> Vincular artículo
              </button>
            </div>
            {relations.length > 0 && (
              <div className="space-y-2">
                {relations.map((rel, idx) => (
                  <div key={idx} className="grid grid-cols-12 items-center gap-2">
                    <select
                      className="field-input col-span-4"
                      value={rel.relation}
                      onChange={(e) => {
                        const copy = [...relations];
                        copy[idx] = { ...rel, relation: e.target.value as 'similar' | 'complement' };
                        setRelations(copy);
                      }}
                    >
                      <option value="complement">Complementario frecuente</option>
                      <option value="similar">Equivalente / sustituto</option>
                    </select>
                    <select
                      className="field-input col-span-7"
                      value={rel.related_id}
                      onChange={(e) => {
                        const copy = [...relations];
                        copy[idx] = { ...rel, related_id: e.target.value };
                        setRelations(copy);
                      }}
                    >
                      <option value="">Seleccione producto...</option>
                      {catalog.products
                        .filter((p) => p.id !== editProduct?.id)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      className="btn btn-danger col-span-1"
                      onClick={() => setRelations(relations.filter((_, i) => i !== idx))}
                      aria-label="Quitar relación"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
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
    </div>
  );
}
