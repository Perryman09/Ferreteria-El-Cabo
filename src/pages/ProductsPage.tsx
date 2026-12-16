import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Database,
  Download,
  Edit3,
  Eye,
  FileUp,
  LayoutGrid,
  List,
  Package,
  Plus,
  Search,
  Settings2,
  ShoppingCart,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ProductDetailModal } from '@/components/ProductDetailModal';
import { ProductFormModal } from '@/components/ProductFormModal';
import { ProductImportModal } from '@/components/ProductImportModal';
import { useApp } from '@/context/AppContext';
import { exportToCsv, exportToPdf, exportToXlsx, type ExportColumn } from '@/lib/exportUtils';
import { formatMoney, formatQty } from '@/lib/money';
import { computeMarginFromPrice } from '@/lib/pricing';
import type { CatalogItem } from '@/lib/search';
import { deleteProduct, seedDemoHardwareCatalog } from '@/services/posBackend';
import type { ProductRow } from '@/types/database';

type SortKey = 'code' | 'name' | 'category' | 'brand' | 'unit' | 'price1' | 'price2' | 'price3' | 'stock';
type SortDir = 'asc' | 'desc';

const BARCODE_LIKE = /^\d{6,18}$/;

function finalPriceOf(p: ProductRow, exTax: number): number {
  return computeMarginFromPrice(p.cost, exTax, p.is_taxable, p.tax_rate).finalPrice;
}

function sortValue(item: CatalogItem, key: SortKey): string | number {
  const p = item.product;
  switch (key) {
    case 'code':
      return (p.barcode ?? p.sku ?? '').toLowerCase();
    case 'name':
      return p.name.toLowerCase();
    case 'category':
      return (item.categoryName ?? '').toLowerCase();
    case 'brand':
      return (item.brandName ?? '').toLowerCase();
    case 'unit':
      return (item.unitAbbr ?? '').toLowerCase();
    case 'price1':
      return p.price;
    case 'price2':
      return p.price2 ?? 0;
    case 'price3':
      return p.price3 ?? 0;
    case 'stock':
      return p.stock;
  }
}

export function ProductsPage() {
  const {
    ctx,
    catalog,
    searchIndex,
    hasPermission,
    addProductToCart,
    refreshCatalog,
    notify,
  } = useApp();

  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [brandFilter, setBrandFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [subcategoryFilter, setSubcategoryFilter] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'in_stock' | 'low' | 'out' | 'kits'>('all');
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('table');
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir } | null>(null);

  // Formulario en vista completa (NO modal)
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ProductRow | null>(null);
  const [prefillBarcode, setPrefillBarcode] = useState('');

  const [detail, setDetail] = useState<{ id: string; adjust: boolean } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [toDelete, setToDelete] = useState<ProductRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  const canEdit = hasPermission('catalog.edit');
  const canCreate = canEdit || hasPermission('pos.create_product');
  const canAdjust = hasPermission('inventory.adjust');
  const canViewCost = hasPermission('catalog.edit_cost') || hasPermission('reports.view');
  const canSell = hasPermission('pos.sell');

  const subcatsForCat = useMemo(
    () => catalog.subcategories.filter((s) => !categoryFilter || s.category_id === categoryFilter),
    [catalog.subcategories, categoryFilter],
  );

  const filteredItems = useMemo(() => {
    const base = query.trim()
      ? searchIndex.search(query, 500, true).results
      : searchIndex.getAll(true);

    return base.filter((item) => {
      const p = item.product;
      if (brandFilter && p.brand_id !== brandFilter) return false;
      if (categoryFilter && p.category_id !== categoryFilter) return false;
      if (subcategoryFilter && p.subcategory_id !== subcategoryFilter) return false;
      if (stockFilter === 'in_stock' && (p.is_kit || p.stock <= 0)) return false;
      if (stockFilter === 'low' && (p.is_kit || p.min_stock <= 0 || p.stock > p.min_stock)) return false;
      if (stockFilter === 'out' && (p.is_kit || p.stock > 0)) return false;
      if (stockFilter === 'kits' && !p.is_kit) return false;
      return true;
    });
  }, [searchIndex, query, brandFilter, categoryFilter, subcategoryFilter, stockFilter]);

  const sortedItems = useMemo(() => {
    if (!sort) return filteredItems;
    const factor = sort.dir === 'asc' ? 1 : -1;
    return [...filteredItems].sort((a, b) => {
      const va = sortValue(a, sort.key);
      const vb = sortValue(b, sort.key);
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * factor;
      return String(va).localeCompare(String(vb), 'es') * factor;
    });
  }, [filteredItems, sort]);

  const metrics = useMemo(() => {
    let retailValue = 0;
    let costValue = 0;
    let marginSum = 0;
    let marginCount = 0;
    let optimalCount = 0;
    let lowCount = 0;
    let outCount = 0;
    let kitCount = 0;

    for (const item of filteredItems) {
      const p = item.product;
      const snap = computeMarginFromPrice(p.cost, p.price, p.is_taxable, p.tax_rate);
      if (p.is_kit) {
        kitCount += 1;
      } else {
        const safeStock = Math.max(0, p.stock);
        retailValue += safeStock * snap.finalPrice;
        costValue += safeStock * p.cost;
        if (p.stock <= 0) outCount += 1;
        else if (p.min_stock > 0 && p.stock <= p.min_stock) lowCount += 1;
        else optimalCount += 1;
      }
      if (p.price > 0) {
        marginSum += snap.marginPct;
        marginCount += 1;
      }
    }

    const avgMargin = marginCount > 0 ? marginSum / marginCount : 0;
    return {
      retailValue,
      costValue,
      avgMargin,
      optimalCount,
      lowCount,
      outCount,
      kitCount,
    };
  }, [filteredItems]);

  const openNewForm = useCallback((barcode = '') => {
    setEditing(null);
    setPrefillBarcode(barcode);
    setDetail(null);
    setFormOpen(true);
  }, []);

  const openEditForm = useCallback((p: ProductRow) => {
    setEditing(p);
    setPrefillBarcode('');
    setDetail(null);
    setFormOpen(true);
  }, []);

  /**
   * Lógica de escaneo/ingreso de código de barras en el catálogo:
   * existe → modal grande de descripción; no existe → vista completa de alta con el código prellenado.
   */
  const handleBarcode = useCallback(
    (raw: string, fromScanner: boolean) => {
      const code = raw.trim();
      if (!code) return;
      const hit = searchIndex.findByBarcode(code);
      if (hit) {
        setQuery('');
        setFormOpen(false);
        setDetail({ id: hit.item.product.id, adjust: false });
        return;
      }
      if (fromScanner || BARCODE_LIKE.test(code)) {
        if (!canCreate) {
          notify(`El código ${code} no está registrado y no tiene permiso para crear productos.`, 'warn');
          return;
        }
        setQuery('');
        notify(`Código ${code} no registrado: complete el alta del producto.`, 'info');
        openNewForm(code);
      }
    },
    [searchIndex, canCreate, notify, openNewForm],
  );

  useEffect(() => {
    const onScan = (e: Event) => {
      const code = (e as CustomEvent<string>).detail;
      if (typeof code === 'string') handleBarcode(code, true);
    };
    window.addEventListener('catalog:barcode-scan', onScan);
    return () => window.removeEventListener('catalog:barcode-scan', onScan);
  }, [handleBarcode]);

  const detailItem = useMemo(
    () => (detail ? (searchIndex.getById(detail.id) ?? null) : null),
    [detail, searchIndex],
  );

  if (!ctx) return null;

  const toggleSort = (key: SortKey) => {
    setSort((prev) => {
      if (!prev || prev.key !== key) return { key, dir: key === 'stock' || key.startsWith('price') ? 'desc' : 'asc' };
      if (prev.dir === 'desc' && (key === 'stock' || key.startsWith('price'))) return { key, dir: 'asc' };
      if (prev.dir === 'asc' && !(key === 'stock' || key.startsWith('price'))) return { key, dir: 'desc' };
      return null;
    });
  };

  const renderSortHeader = (k: SortKey, label: string, right = false) => {
    const active = sort?.key === k;
    return (
      <th
        key={k}
        className={right ? 'text-right' : ''}
        aria-sort={active ? (sort?.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
      >
        <button
          type="button"
          onClick={() => toggleSort(k)}
          className={`inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-sm font-bold ${right ? 'flex-row-reverse' : ''}`}
          style={{ color: active ? 'var(--accent)' : 'var(--ink)' }}
          title={`Ordenar por ${label}`}
        >
          {label}
          {active ? (
            sort?.dir === 'asc' ? <ArrowUp size={14} /> : <ArrowDown size={14} />
          ) : (
            <ArrowUpDown size={13} style={{ opacity: 0.45 }} />
          )}
        </button>
      </th>
    );
  };

  const exportCols: ExportColumn<CatalogItem>[] = [
    { header: 'SKU', value: (r) => r.product.sku ?? '' },
    { header: 'Código barras', value: (r) => r.product.barcode ?? '' },
    { header: 'Producto', value: (r) => r.product.name },
    { header: 'Marca', value: (r) => r.brandName ?? '' },
    { header: 'Categoría', value: (r) => r.categoryName ?? '' },
    { header: 'Unidad', value: (r) => r.unitAbbr ?? '' },
    { header: 'Stock', value: (r) => (r.product.is_kit ? 'KIT' : r.product.stock) },
    ...(canViewCost ? [{ header: 'Costo (C$)', value: (r: CatalogItem) => r.product.cost }] : []),
    { header: 'Precio 1 s/IVA (C$)', value: (r) => r.product.price },
    { header: 'Precio 2 s/IVA (C$)', value: (r) => r.product.price2 ?? 0 },
    { header: 'Precio 3 s/IVA (C$)', value: (r) => r.product.price3 ?? 0 },
    { header: 'Precio 1 con IVA (C$)', value: (r) => finalPriceOf(r.product, r.product.price) },
    { header: 'Precio 2 con IVA (C$)', value: (r) => finalPriceOf(r.product, r.product.price2 ?? 0) },
    { header: 'Precio 3 con IVA (C$)', value: (r) => finalPriceOf(r.product, r.product.price3 ?? 0) },
    {
      header: 'Ubicación',
      value: (r) => [r.product.aisle, r.product.shelf, r.product.bin].filter(Boolean).join('-'),
    },
  ];

  // RF-03: Venta directa desde catálogo hacia el carrito activo del POS
  const handleSellDirect = (item: CatalogItem) => {
    const ok = addProductToCart(item.product.id, null, 1);
    if (ok) {
      setDetail(null);
      navigate('/pos');
    }
  };

  const handleConfirmDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      const result = await deleteProduct(toDelete.id);
      await refreshCatalog();
      if (detail?.id === toDelete.id) setDetail(null);
      notify(
        result === 'deleted'
          ? `Producto "${toDelete.name}" eliminado.`
          : `"${toDelete.name}" tiene historial de movimientos: se desactivó para conservar el Kardex.`,
        result === 'deleted' ? 'ok' : 'warn',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err), 'danger');
    } finally {
      setDeleting(false);
      setToDelete(null);
    }
  };

  const supplierOf = (item: CatalogItem) =>
    catalog.suppliers.find((s) => s.id === item.product.preferred_supplier_id)?.name ?? null;

  const stockTotalNonKit = Math.max(1, metrics.optimalCount + metrics.lowCount + metrics.outCount);

  // ---------------------------------------------------------------------------------------------
  // Vista completa: Agregar / Editar producto (NO modal)
  // ---------------------------------------------------------------------------------------------
  if (formOpen) {
    return (
      <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
        <ProductFormModal
          open
          variant="page"
          branchId={ctx.branch.id}
          defaultTaxRate={ctx.branch.default_tax_rate}
          catalog={catalog}
          canEditCost={hasPermission('catalog.edit_cost')}
          editProduct={editing}
          prefillTerm={prefillBarcode}
          onClose={() => setFormOpen(false)}
          onCatalogRefresh={refreshCatalog}
          onSaved={(p) => {
            setFormOpen(false);
            notify(`Producto "${p.name}" guardado.`, 'ok');
          }}
        />
      </BentoGrid>
    );
  }

  const rowActions = (item: CatalogItem, compact = false) => {
    const p = item.product;
    const canSellThis = canSell && p.active && (p.is_kit || p.stock > 0 || ctx.branch.allow_negative_stock);
    const btn = 'btn min-h-0 px-2.5 py-1.5 text-sm';
    return (
      <div className={`inline-flex flex-wrap gap-1.5 ${compact ? '' : 'justify-end'}`}>
        <button
          type="button"
          className={btn}
          onClick={() => setDetail({ id: p.id, adjust: false })}
          title="Ver detalle"
          aria-label={`Ver detalle de ${p.name}`}
        >
          <Eye size={15} />
        </button>
        {canEdit && (
          <button
            type="button"
            className={btn}
            onClick={() => openEditForm(p)}
            title="Editar producto"
            aria-label={`Editar ${p.name}`}
          >
            <Edit3 size={15} />
          </button>
        )}
        {canAdjust && !p.is_kit && (
          <button
            type="button"
            className={btn}
            onClick={() => setDetail({ id: p.id, adjust: true })}
            title="Ajustar existencias (entrada / salida con motivo)"
            aria-label={`Ajustar existencias de ${p.name}`}
          >
            <Settings2 size={15} />
          </button>
        )}
        {canSellThis && (
          <button
            type="button"
            className="btn btn-primary min-h-0 px-2.5 py-1.5 text-sm"
            onClick={() => handleSellDirect(item)}
            title="Vender producto"
            aria-label={`Vender ${p.name}`}
          >
            <ShoppingCart size={15} />
          </button>
        )}
        {canEdit && (
          <button
            type="button"
            className="btn btn-danger min-h-0 px-2.5 py-1.5 text-sm"
            onClick={() => setToDelete(p)}
            title="Eliminar producto"
            aria-label={`Eliminar ${p.name}`}
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>
    );
  };

  return (
    <BentoGrid className="mx-auto max-w-[1600px] space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Catálogo Maestro de Productos</h1>
          <p className="mt-0.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
            Búsqueda sub-150 ms por sinónimos y medidas normalizadas · Escanee un código de barras para ver o registrar
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <PillTabs
            layoutId="catalog-view-mode"
            size="sm"
            value={viewMode}
            onChange={setViewMode}
            options={[
              { value: 'table', label: 'Tabla', icon: <List size={13} /> },
              { value: 'grid', label: 'Tarjetas', icon: <LayoutGrid size={13} /> },
            ]}
          />

          <button
            type="button"
            className="btn text-sm"
            disabled={filteredItems.length === 0}
            onClick={() => exportToCsv('catalogo-ferreteria-el-cabo', exportCols, sortedItems)}
          >
            <Download size={14} /> CSV
          </button>
          <button
            type="button"
            className="btn text-sm"
            disabled={filteredItems.length === 0}
            onClick={() => exportToXlsx('catalogo-ferreteria-el-cabo', 'Catálogo', exportCols, sortedItems)}
          >
            <Download size={14} /> Excel
          </button>
          <button
            type="button"
            className="btn text-sm"
            disabled={filteredItems.length === 0}
            onClick={() =>
              exportToPdf({
                filename: 'catalogo-ferreteria-el-cabo',
                title: 'Catálogo de Productos',
                subtitle: `Total de artículos exportados: ${filteredItems.length}`,
                columns: exportCols,
                rows: sortedItems,
              })
            }
          >
            <Download size={14} /> PDF
          </button>
          {canCreate && (
            <button type="button" className="btn text-sm" onClick={() => setImportOpen(true)}>
              <FileUp size={16} /> Importar Productos
            </button>
          )}
          {canCreate && (
            <button
              type="button"
              className="btn btn-primary min-h-[48px] px-6 text-base font-bold shadow-md"
              onClick={() => openNewForm()}
            >
              <Plus size={20} /> Agregar Nuevo Producto
            </button>
          )}
        </div>
      </div>

      {/* Franja ejecutiva Bento de 4 tarjetas */}
      <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        <BentoCard hero className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium" style={{ color: 'var(--hero-muted)' }}>
              Valor comercial inventario (PVP)
            </span>
            <Package size={15} style={{ color: 'var(--hero-muted)' }} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={metrics.retailValue} format="currency" />
          </div>
          <div className="mt-2 text-[11px] tabular-nums" style={{ color: 'var(--hero-muted)' }}>
            {canViewCost
              ? `Costo en bodega: ${formatMoney(metrics.costValue)}`
              : `${filteredItems.length} referencias activas en filtro`}
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Referencias en vista</span>
            <span className="status-pill tabular-nums">{catalog.categories.length} categoría(s)</span>
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={filteredItems.length} format="integer" />
          </div>
          <div className="mt-2 text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
            {metrics.kitCount} kit(s) · {catalog.presentations.length} presentaciones vinculadas
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Margen bruto promedio</span>
            <TrendingUp size={15} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            {canViewCost ? (
              <AnimatedCounter value={metrics.avgMargin} format="percent" decimals={1} />
            ) : (
              <span className="text-base">Restringido por rol</span>
            )}
          </div>
          {canViewCost && (
            <div className="mt-2.5">
              <div
                className="h-1.5 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: 'var(--surface-muted)' }}
              >
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    width: `${Math.min(100, Math.max(0, metrics.avgMargin))}%`,
                    backgroundColor: 'var(--brand-emerald)',
                  }}
                />
              </div>
            </div>
          )}
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Salud de existencias</span>
            <AlertTriangle size={15} />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2 tabular-nums">
            <span className="text-lg font-bold" style={{ color: 'var(--ok-ink)' }}>
              {metrics.optimalCount} óptimos
            </span>
            <span className="text-xs font-semibold" style={{ color: 'var(--warn-ink)' }}>
              {metrics.lowCount} bajos · {metrics.outCount} agot.
            </span>
          </div>
          <div className="mt-2.5">
            <div
              className="flex h-1.5 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--surface-muted)' }}
            >
              <div
                style={{
                  width: `${(metrics.optimalCount / stockTotalNonKit) * 100}%`,
                  backgroundColor: 'var(--brand-emerald)',
                }}
              />
              <div
                style={{
                  width: `${(metrics.lowCount / stockTotalNonKit) * 100}%`,
                  backgroundColor: 'var(--brand-amber)',
                }}
              />
              <div
                style={{
                  width: `${(metrics.outCount / stockTotalNonKit) * 100}%`,
                  backgroundColor: 'var(--brand-rose)',
                }}
              />
            </div>
          </div>
        </BentoCard>
      </div>

      {/* Barra de filtros Bento */}
      <BentoCard className="p-3.5">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-6">
          <div className="relative sm:col-span-2">
            <Search
              size={16}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
              style={{ color: 'var(--ink-subtle)' }}
            />
            <input
              className="field-input pl-9 text-sm"
              data-barcode-passthrough="true"
              placeholder='Escanee o escriba código de barras, nombre, SKU, jerga o medida (1/2", 12 mm)...'
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleBarcode(query, false);
                }
              }}
            />
          </div>
          <select className="field-input text-sm" value={brandFilter} onChange={(e) => setBrandFilter(e.target.value)}>
            <option value="">Todas las marcas</option>
            {catalog.brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <select
            className="field-input text-sm"
            value={categoryFilter}
            onChange={(e) => {
              setCategoryFilter(e.target.value);
              setSubcategoryFilter('');
            }}
          >
            <option value="">Todas las categorías</option>
            {catalog.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <select
            className="field-input text-sm"
            value={subcategoryFilter}
            disabled={!categoryFilter}
            onChange={(e) => setSubcategoryFilter(e.target.value)}
          >
            <option value="">Subcategorías</option>
            {subcatsForCat.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <select
            className="field-input text-sm"
            value={stockFilter}
            onChange={(e) => setStockFilter(e.target.value as typeof stockFilter)}
          >
            <option value="all">Todo estado de stock</option>
            <option value="in_stock">Con existencia (&gt; 0)</option>
            <option value="low">En punto de reorden</option>
            <option value="out">Agotados</option>
            <option value="kits">Kits / Combos</option>
          </select>
        </div>
      </BentoCard>

      {sortedItems.length === 0 ? (
        <BentoCard largeRadius className="p-8 text-center">
          <p className="text-base font-semibold">No hay productos que coincidan con el filtro</p>
          <p className="mt-1 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
            {catalog.products.length === 0
              ? 'El catálogo aún está vacío. Registre su primer artículo ferretero para comenzar a operar.'
              : 'Ajuste o limpie los filtros de búsqueda para explorar más referencias.'}
          </p>
          {catalog.products.length === 0 && (
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {canCreate && (
                <button type="button" className="btn btn-primary text-sm" onClick={() => openNewForm()}>
                  <Plus size={14} /> Crear primer producto
                </button>
              )}
              {ctx.isLocalMode && (
                <button
                  type="button"
                  className="btn text-sm"
                  onClick={async () => {
                    await seedDemoHardwareCatalog();
                    await refreshCatalog();
                    notify('Catálogo de ejemplo [DEMO] cargado.', 'ok');
                  }}
                >
                  <Database size={14} /> Cargar productos de ejemplo [DEMO]
                </button>
              )}
            </div>
          )}
        </BentoCard>
      ) : viewMode === 'table' ? (
        <BentoCard largeRadius className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="data-table w-full text-sm">
              <thead>
                <tr className="text-left">
                  {renderSortHeader('code', 'Código', false)}
                  {renderSortHeader('name', 'Nombre', false)}
                  {renderSortHeader('category', 'Categoría', false)}
                  {renderSortHeader('brand', 'Marca', false)}
                  {renderSortHeader('unit', 'Unidad', false)}
                  {renderSortHeader('price1', 'Precio 1', true)}
                  {renderSortHeader('price2', 'Precio 2', true)}
                  {renderSortHeader('price3', 'Precio 3', true)}
                  {renderSortHeader('stock', 'Stock', true)}
                  <th className="text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {sortedItems.map((item) => {
                  const p = item.product;
                  const isOut = !p.is_kit && p.stock <= 0;
                  const isLow = !p.is_kit && p.stock > 0 && p.min_stock > 0 && p.stock <= p.min_stock;

                  return (
                    <tr key={p.id}>
                      <td className="align-top">
                        <div className="font-mono text-sm font-semibold">{p.barcode ?? 'Sin código'}</div>
                        <div className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                          {p.sku ? `SKU: ${p.sku}` : 'Sin SKU'}
                        </div>
                      </td>
                      <td className="align-top">
                        <button
                          type="button"
                          onClick={() => setDetail({ id: p.id, adjust: false })}
                          className="cursor-pointer border-0 bg-transparent p-0 text-left text-base font-bold hover:underline"
                          style={{ color: 'var(--ink)' }}
                        >
                          {p.name}
                          {!p.active ? ' (Inactivo)' : ''}
                        </button>
                        {(p.is_kit || p.allow_fraction || item.presentations.length > 0) && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {p.is_kit && <span className="status-pill">Kit comercial</span>}
                            {p.allow_fraction && <span className="status-pill">Fraccionable</span>}
                            {item.presentations.map((pr) => (
                              <span key={pr.id} className="status-pill tabular-nums">
                                {pr.name} (x{pr.factor})
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="align-top font-semibold">{item.categoryName ?? '—'}</td>
                      <td className="align-top font-semibold">{item.brandName ?? '—'}</td>
                      <td className="align-top font-semibold">{item.unitAbbr ?? '—'}</td>
                      <td className="text-right align-top text-base font-bold tabular-nums">
                        {formatMoney(finalPriceOf(p, p.price))}
                      </td>
                      <td className="text-right align-top text-base font-semibold tabular-nums">
                        {(p.price2 ?? 0) > 0 ? formatMoney(finalPriceOf(p, p.price2)) : '—'}
                      </td>
                      <td className="text-right align-top text-base font-semibold tabular-nums">
                        {(p.price3 ?? 0) > 0 ? formatMoney(finalPriceOf(p, p.price3)) : '—'}
                      </td>
                      <td className="text-right align-top tabular-nums">
                        {p.is_kit ? (
                          <span className="status-pill font-semibold">Combo</span>
                        ) : (
                          <>
                            <div className="text-base font-bold">
                              {formatQty(p.stock)} {item.unitAbbr ?? 'und'}
                            </div>
                            <span
                              className="mt-0.5 inline-flex rounded-full border px-2 py-0.5 text-xs font-bold"
                              style={{
                                backgroundColor: isOut ? 'var(--danger-bg)' : isLow ? 'var(--warn-bg)' : 'var(--ok-bg)',
                                borderColor: isOut ? 'var(--danger-border)' : isLow ? 'var(--warn-border)' : 'var(--ok-border)',
                                color: isOut ? 'var(--danger-ink)' : isLow ? 'var(--warn-ink)' : 'var(--ok-ink)',
                              }}
                            >
                              {isOut ? 'Agotado' : isLow ? `Reorden (mín. ${formatQty(p.min_stock)})` : 'Óptimo'}
                            </span>
                          </>
                        )}
                      </td>
                      <td className="text-right align-top">{rowActions(item)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="border-t px-4 py-2 text-xs font-medium" style={{ borderColor: 'var(--divider)', color: 'var(--ink-muted)' }}>
            Precios mostrados con IVA incluido (si aplica). Haga clic en un encabezado para ordenar de mayor a menor o viceversa.
          </p>
        </BentoCard>
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {sortedItems.map((item) => {
            const p = item.product;
            const snap = computeMarginFromPrice(p.cost, p.price, p.is_taxable, p.tax_rate);
            const isOut = !p.is_kit && p.stock <= 0;
            const isLow = !p.is_kit && p.stock > 0 && p.min_stock > 0 && p.stock <= p.min_stock;
            const loc = [p.aisle, p.shelf, p.bin].filter(Boolean).join('-');

            return (
              <BentoCard key={p.id} className="flex flex-col justify-between p-4">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <span className="status-pill truncate">{item.categoryName ?? 'General'}</span>
                    <span
                      className="shrink-0 rounded-full border px-2 py-0.5 text-xs font-bold tabular-nums"
                      style={{
                        backgroundColor: p.is_kit
                          ? 'var(--surface-muted)'
                          : isOut
                            ? 'var(--danger-bg)'
                            : isLow
                              ? 'var(--warn-bg)'
                              : 'var(--ok-bg)',
                        borderColor: p.is_kit
                          ? 'var(--border)'
                          : isOut
                            ? 'var(--danger-border)'
                            : isLow
                              ? 'var(--warn-border)'
                              : 'var(--ok-border)',
                        color: p.is_kit
                          ? 'var(--ink)'
                          : isOut
                            ? 'var(--danger-ink)'
                            : isLow
                              ? 'var(--warn-ink)'
                              : 'var(--ok-ink)',
                      }}
                    >
                      {p.is_kit ? 'Kit' : isOut ? 'Agotado' : `${formatQty(p.stock)} ${item.unitAbbr ?? 'und'}`}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => setDetail({ id: p.id, adjust: false })}
                    className="mt-2.5 line-clamp-2 cursor-pointer border-0 bg-transparent p-0 text-left text-base font-bold leading-snug hover:underline"
                    style={{ color: 'var(--ink)' }}
                  >
                    {p.name}
                  </button>

                  <div className="mt-1 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                    {[item.brandName, p.sku].filter(Boolean).join(' · ') || 'Sin SKU'}
                    {loc ? ` · Ubic. ${loc}` : ''}
                  </div>
                </div>

                <div className="mt-4 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex items-baseline justify-between gap-2 tabular-nums">
                    <div>
                      <div className="text-lg font-bold">{formatMoney(snap.finalPrice)}</div>
                      <div className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                        P2 {(p.price2 ?? 0) > 0 ? formatMoney(finalPriceOf(p, p.price2)) : '—'} · P3{' '}
                        {(p.price3 ?? 0) > 0 ? formatMoney(finalPriceOf(p, p.price3)) : '—'}
                      </div>
                    </div>
                    {canViewCost && (
                      <span className="text-xs font-bold tabular-nums" style={{ color: 'var(--ok-ink)' }}>
                        {snap.marginPct}% mgn
                      </span>
                    )}
                  </div>

                  <div className="mt-3">{rowActions(item, true)}</div>
                </div>
              </BentoCard>
            );
          })}
        </div>
      )}

      <ProductDetailModal
        item={detailItem}
        supplierName={detailItem ? supplierOf(detailItem) : null}
        canEdit={canEdit}
        canAdjust={canAdjust}
        canViewCost={canViewCost}
        canSell={canSell}
        startWithAdjust={detail?.adjust ?? false}
        onClose={() => setDetail(null)}
        onEdit={(item) => openEditForm(item.product)}
        onSell={handleSellDirect}
        onAdjusted={async (message) => {
          await refreshCatalog();
          notify(message, 'ok');
        }}
      />

      <ProductImportModal
        open={importOpen}
        branchId={ctx.branch.id}
        defaultTaxRate={ctx.branch.default_tax_rate}
        catalog={catalog}
        onClose={() => setImportOpen(false)}
        onCatalogRefresh={refreshCatalog}
        onFinished={(summary, hadErrors) => notify(summary, hadErrors ? 'warn' : 'ok')}
      />

      <ConfirmDialog
        open={Boolean(toDelete)}
        title="Eliminar producto"
        message={
          <>
            ¿Seguro que desea eliminar <strong>{toDelete?.name}</strong>? Si el producto ya tiene ventas, compras o
            movimientos de Kardex, se desactivará para conservar el historial.
          </>
        }
        busy={deleting}
        onCancel={() => setToDelete(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </BentoGrid>
  );
}
