import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Database,
  Download,
  Edit3,
  Eye,
  LayoutGrid,
  List,
  MapPin,
  Package,
  Plus,
  Search,
  ShoppingCart,
  TrendingUp,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { DetailDrawer, type DrawerSelection } from '@/components/dashboard/DetailDrawer';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { ProductFormModal } from '@/components/ProductFormModal';
import { useApp } from '@/context/AppContext';
import { exportToCsv, exportToPdf, exportToXlsx, type ExportColumn } from '@/lib/exportUtils';
import { formatMoney, formatQty } from '@/lib/money';
import { computeMarginFromPrice } from '@/lib/pricing';
import type { CatalogItem } from '@/lib/search';
import { seedDemoHardwareCatalog } from '@/services/posBackend';
import type { ProductRow } from '@/types/database';

export function ProductsPage() {
  const {
    ctx,
    catalog,
    searchIndex,
    hasPermission,
    addProductToCart,
    refreshCatalog,
    openReceipt,
    notify,
  } = useApp();

  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [brandFilter, setBrandFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [subcategoryFilter, setSubcategoryFilter] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'in_stock' | 'low' | 'out' | 'kits'>('all');
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('table');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ProductRow | null>(null);
  const [drawerSelection, setDrawerSelection] = useState<DrawerSelection>(null);

  const canEdit = hasPermission('catalog.edit');
  const canCreate = canEdit || hasPermission('pos.create_product');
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

  if (!ctx) return null;

  const exportCols: ExportColumn<CatalogItem>[] = [
    { header: 'SKU', value: (r) => r.product.sku ?? '' },
    { header: 'Código barras', value: (r) => r.product.barcode ?? '' },
    { header: 'Producto', value: (r) => r.product.name },
    { header: 'Marca', value: (r) => r.brandName ?? '' },
    { header: 'Categoría', value: (r) => r.categoryName ?? '' },
    { header: 'Unidad', value: (r) => r.unitAbbr ?? '' },
    { header: 'Stock', value: (r) => (r.product.is_kit ? 'KIT' : r.product.stock) },
    ...(canViewCost ? [{ header: 'Costo (C$)', value: (r: CatalogItem) => r.product.cost }] : []),
    { header: 'Precio s/IVA (C$)', value: (r) => r.product.price },
    {
      header: 'Precio Público (C$)',
      value: (r) =>
        computeMarginFromPrice(r.product.cost, r.product.price, r.product.is_taxable, r.product.tax_rate).finalPrice,
    },
    {
      header: 'Ubicación',
      value: (r) => [r.product.aisle, r.product.shelf, r.product.bin].filter(Boolean).join('-'),
    },
  ];

  // RF-03: Venta directa desde catálogo hacia el carrito activo del POS
  const handleSellDirect = (item: CatalogItem) => {
    const ok = addProductToCart(item.product.id, null, 1);
    if (ok) {
      navigate('/pos');
    }
  };

  const openProductDrawer = (item: CatalogItem) => {
    const sup = catalog.suppliers.find((s) => s.id === item.product.preferred_supplier_id)?.name ?? null;
    setDrawerSelection({
      kind: 'product',
      item,
      supplierName: sup,
      soldUnitsInPeriod: 0,
      revenueInPeriod: 0,
      profitInPeriod: 0,
    });
  };

  const stockTotalNonKit = Math.max(1, metrics.optimalCount + metrics.lowCount + metrics.outCount);

  return (
    <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Catálogo Maestro de Productos</h1>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
            Búsqueda sub-150 ms por sinónimos y medidas normalizadas · Presentaciones y kits · Venta directa al POS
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
            className="btn text-xs"
            disabled={filteredItems.length === 0}
            onClick={() => exportToCsv('catalogo-ferreteria-el-cabo', exportCols, filteredItems)}
          >
            <Download size={14} /> CSV
          </button>
          <button
            type="button"
            className="btn text-xs"
            disabled={filteredItems.length === 0}
            onClick={() => exportToXlsx('catalogo-ferreteria-el-cabo', 'Catálogo', exportCols, filteredItems)}
          >
            <Download size={14} /> Excel
          </button>
          <button
            type="button"
            className="btn text-xs"
            disabled={filteredItems.length === 0}
            onClick={() =>
              exportToPdf({
                filename: 'catalogo-ferreteria-el-cabo',
                title: 'Catálogo de Productos',
                subtitle: `Total de artículos exportados: ${filteredItems.length}`,
                columns: exportCols,
                rows: filteredItems,
              })
            }
          >
            <Download size={14} /> PDF
          </button>
          {canCreate && (
            <button
              type="button"
              className="btn btn-primary text-xs"
              onClick={() => {
                setEditing(null);
                setModalOpen(true);
              }}
            >
              <Plus size={15} /> Nuevo producto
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
            <span className="status-pill tabular-nums">{catalog.categories.length} depto(s)</span>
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
              size={15}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
              style={{ color: 'var(--ink-subtle)' }}
            />
            <input
              className="field-input pl-9 text-xs"
              placeholder='Buscar nombre, SKU, código, jerga o medida (1/2", 12 mm)...'
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <select className="field-input text-xs" value={brandFilter} onChange={(e) => setBrandFilter(e.target.value)}>
            <option value="">Todas las marcas</option>
            {catalog.brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <select
            className="field-input text-xs"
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
            className="field-input text-xs"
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
            className="field-input text-xs"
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

      {filteredItems.length === 0 ? (
        <BentoCard largeRadius className="p-8 text-center">
          <p className="text-sm font-semibold">No hay productos que coincidan con el filtro</p>
          <p className="mt-1 text-xs" style={{ color: 'var(--ink-muted)' }}>
            {catalog.products.length === 0
              ? 'El catálogo aún está vacío. Registre su primer artículo ferretero para comenzar a operar.'
              : 'Ajuste o limpie los filtros de búsqueda para explorar más referencias.'}
          </p>
          {catalog.products.length === 0 && (
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {canCreate && (
                <button
                  type="button"
                  className="btn btn-primary text-xs"
                  onClick={() => {
                    setEditing(null);
                    setModalOpen(true);
                  }}
                >
                  <Plus size={14} /> Crear primer producto
                </button>
              )}
              {ctx.isLocalMode && (
                <button
                  type="button"
                  className="btn text-xs"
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
            <table className="data-table">
              <thead>
                <tr className="text-left">
                  <th>Artículo / Taxonomía</th>
                  <th>Códigos y ubicación</th>
                  <th className="text-right">Existencia</th>
                  {canViewCost && <th className="text-right">Costo / Margen</th>}
                  <th className="text-right">Precio público</th>
                  <th className="text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.map((item) => {
                  const p = item.product;
                  const snap = computeMarginFromPrice(p.cost, p.price, p.is_taxable, p.tax_rate);
                  const canSellThis =
                    canSell && p.active && (p.is_kit || p.stock > 0 || ctx.branch.allow_negative_stock);
                  const isOut = !p.is_kit && p.stock <= 0;
                  const isLow = !p.is_kit && p.stock > 0 && p.min_stock > 0 && p.stock <= p.min_stock;
                  const loc = [p.aisle, p.shelf, p.bin].filter(Boolean).join('-');

                  return (
                    <tr key={p.id}>
                      <td className="align-top">
                        <button
                          type="button"
                          onClick={() => openProductDrawer(item)}
                          className="cursor-pointer border-0 bg-transparent p-0 text-left font-semibold hover:underline"
                          style={{ color: 'var(--ink)' }}
                        >
                          {p.name}
                          {!p.active ? ' (Inactivo)' : ''}
                        </button>
                        <div className="mt-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
                          {[item.brandName, item.categoryName, item.subcategoryName].filter(Boolean).join(' · ') ||
                            'Sin clasificar'}
                        </div>
                        {(item.presentations.length > 0 || p.allow_fraction || p.is_kit) && (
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

                      <td className="align-top">
                        <div className="font-medium">{p.sku ? `SKU: ${p.sku}` : 'Sin SKU'}</div>
                        <div className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {p.barcode ?? 'Granel / sin código'}
                        </div>
                        {loc && (
                          <div
                            className="mt-0.5 inline-flex items-center gap-1 text-[11px]"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            <MapPin size={11} /> {loc}
                          </div>
                        )}
                      </td>

                      <td className="text-right align-top tabular-nums">
                        {p.is_kit ? (
                          <span className="status-pill font-semibold">Combo</span>
                        ) : (
                          <>
                            <div className="font-bold">
                              {formatQty(p.stock)} {item.unitAbbr ?? 'und'}
                            </div>
                            <span
                              className="mt-0.5 inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold"
                              style={{
                                backgroundColor: isOut
                                  ? 'var(--danger-bg)'
                                  : isLow
                                    ? 'var(--warn-bg)'
                                    : 'var(--ok-bg)',
                                borderColor: isOut
                                  ? 'var(--danger-border)'
                                  : isLow
                                    ? 'var(--warn-border)'
                                    : 'var(--ok-border)',
                                color: isOut
                                  ? 'var(--danger-ink)'
                                  : isLow
                                    ? 'var(--warn-ink)'
                                    : 'var(--ok-ink)',
                              }}
                            >
                              {isOut ? 'Agotado' : isLow ? `Reorden (mín. ${formatQty(p.min_stock)})` : 'Óptimo'}
                            </span>
                          </>
                        )}
                      </td>

                      {canViewCost && (
                        <td className="text-right align-top tabular-nums">
                          <div className="font-medium">{formatMoney(p.cost)}</div>
                          <div className="text-[11px]" style={{ color: 'var(--ok-ink)' }}>
                            {snap.marginPct}% margen
                          </div>
                        </td>
                      )}

                      <td className="text-right align-top tabular-nums">
                        <div className="font-bold">{formatMoney(snap.finalPrice)}</div>
                        <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          s/IVA: {formatMoney(p.price)}
                        </div>
                      </td>

                      <td className="text-right align-top">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            className="btn min-h-0 px-2 py-1 text-xs"
                            onClick={() => openProductDrawer(item)}
                            title="Ficha rápida"
                          >
                            <Eye size={13} />
                          </button>
                          {canSellThis && (
                            <button
                              type="button"
                              className="btn btn-primary min-h-0 px-2.5 py-1 text-xs"
                              onClick={() => handleSellDirect(item)}
                            >
                              <ShoppingCart size={13} /> Vender producto
                            </button>
                          )}
                          {canEdit && (
                            <button
                              type="button"
                              className="btn min-h-0 px-2.5 py-1 text-xs"
                              onClick={() => {
                                setEditing(p);
                                setModalOpen(true);
                              }}
                            >
                              <Edit3 size={13} /> Editar
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </BentoCard>
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filteredItems.map((item) => {
            const p = item.product;
            const snap = computeMarginFromPrice(p.cost, p.price, p.is_taxable, p.tax_rate);
            const canSellThis =
              canSell && p.active && (p.is_kit || p.stock > 0 || ctx.branch.allow_negative_stock);
            const isOut = !p.is_kit && p.stock <= 0;
            const isLow = !p.is_kit && p.stock > 0 && p.min_stock > 0 && p.stock <= p.min_stock;
            const loc = [p.aisle, p.shelf, p.bin].filter(Boolean).join('-');

            return (
              <BentoCard key={p.id} className="flex flex-col justify-between p-4">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <span className="status-pill truncate">
                      {item.categoryName ?? 'General'}
                    </span>
                    <span
                      className="shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold tabular-nums"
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
                      {p.is_kit
                        ? 'Kit'
                        : isOut
                          ? 'Agotado'
                          : `${formatQty(p.stock)} ${item.unitAbbr ?? 'und'}`}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => openProductDrawer(item)}
                    className="mt-2.5 line-clamp-2 cursor-pointer border-0 bg-transparent p-0 text-left text-sm font-semibold leading-snug hover:underline"
                    style={{ color: 'var(--ink)' }}
                  >
                    {p.name}
                  </button>

                  <div className="mt-1 text-xs" style={{ color: 'var(--ink-muted)' }}>
                    {[item.brandName, p.sku].filter(Boolean).join(' · ') || 'Sin SKU'}
                    {loc ? ` · Ubic. ${loc}` : ''}
                  </div>
                </div>

                <div className="mt-4 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex items-baseline justify-between gap-2 tabular-nums">
                    <div>
                      <div className="text-base font-bold">{formatMoney(snap.finalPrice)}</div>
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        s/IVA {formatMoney(p.price)}
                      </div>
                    </div>
                    {canViewCost && (
                      <span className="text-[11px] font-semibold tabular-nums" style={{ color: 'var(--ok-ink)' }}>
                        {snap.marginPct}% mgn
                      </span>
                    )}
                  </div>

                  <div className="mt-3 flex items-center gap-1.5">
                    {canSellThis && (
                      <button
                        type="button"
                        className="btn btn-primary min-h-0 flex-1 py-1.5 text-xs"
                        onClick={() => handleSellDirect(item)}
                      >
                        <ShoppingCart size={13} /> Vender
                      </button>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        className="btn min-h-0 px-2.5 py-1.5 text-xs"
                        onClick={() => {
                          setEditing(p);
                          setModalOpen(true);
                        }}
                      >
                        <Edit3 size={13} />
                      </button>
                    )}
                  </div>
                </div>
              </BentoCard>
            );
          })}
        </div>
      )}

      <ProductFormModal
        open={modalOpen}
        branchId={ctx.branch.id}
        defaultTaxRate={ctx.branch.default_tax_rate}
        catalog={catalog}
        canEditCost={hasPermission('catalog.edit_cost')}
        editProduct={editing}
        onClose={() => setModalOpen(false)}
        onCatalogRefresh={refreshCatalog}
        onSaved={(p) => {
          setModalOpen(false);
          notify(`Producto "${p.name}" guardado.`, 'ok');
        }}
      />

      <DetailDrawer
        selection={drawerSelection}
        onClose={() => setDrawerSelection(null)}
        onReprintSale={(doc) => openReceipt(doc, false)}
        onSellProduct={(productId) => {
          const ok = addProductToCart(productId, null, 1);
          if (ok) {
            setDrawerSelection(null);
            navigate('/pos');
          }
        }}
        onGoToPurchases={() => {
          setDrawerSelection(null);
          navigate('/purchases');
        }}
        onGoToCustomers={() => {
          setDrawerSelection(null);
          navigate('/customers');
        }}
        onOpenCustomerFromSale={() => undefined}
      />
    </BentoGrid>
  );
}
