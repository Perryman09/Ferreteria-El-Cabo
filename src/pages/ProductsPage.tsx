import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Database, Download, Edit3, MapPin, Plus, Search, ShoppingCart } from 'lucide-react';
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
    notify,
  } = useApp();

  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [brandFilter, setBrandFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [subcategoryFilter, setSubcategoryFilter] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'in_stock' | 'low' | 'out' | 'kits'>('all');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ProductRow | null>(null);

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

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3" style={{ borderColor: 'var(--divider)' }}>
        <div>
          <h1 className="text-xl font-bold">Catálogo de Productos, Precios y Presentaciones</h1>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            {filteredItems.length} artículo(s) · Búsqueda por sinónimos y medidas normalizadas · Venta directa al POS
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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

      {/* Filtros responsivos */}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-6">
        <div className="relative sm:col-span-2">
          <Search
            size={15}
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"
            style={{ color: 'var(--ink-muted)' }}
          />
          <input
            className="field-input pl-8 text-xs"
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

      {filteredItems.length === 0 ? (
        <div className="rounded border p-6 text-center" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
          <p className="text-sm font-bold">No hay productos que mostrar</p>
          <p className="mt-1 text-xs" style={{ color: 'var(--ink-muted)' }}>
            {catalog.products.length === 0
              ? 'El catálogo aún está vacío. Registre su primer artículo ferretero para comenzar a operar.'
              : 'Ajuste o limpie los filtros de búsqueda para ver más artículos.'}
          </p>
          {catalog.products.length === 0 && (
            <div className="mt-3 flex flex-wrap justify-center gap-2">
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
        </div>
      ) : (
        <div className="overflow-x-auto rounded border" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                <th className="p-2.5">Artículo / Taxonomía</th>
                <th className="p-2.5">Códigos y ubicación</th>
                <th className="p-2.5 text-right">Existencia</th>
                {canViewCost && <th className="p-2.5 text-right">Costo / Margen</th>}
                <th className="p-2.5 text-right">Precio público</th>
                <th className="p-2.5 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
              {filteredItems.map((item) => {
                const p = item.product;
                const snap = computeMarginFromPrice(p.cost, p.price, p.is_taxable, p.tax_rate);
                const canSellThis = canSell && p.active && (p.is_kit || p.stock > 0 || ctx.branch.allow_negative_stock);
                const isLow = !p.is_kit && p.min_stock > 0 && p.stock <= p.min_stock;
                const loc = [p.aisle, p.shelf, p.bin].filter(Boolean).join('-');

                return (
                  <tr key={p.id}>
                    <td className="p-2.5 align-top">
                      <div className="font-bold">
                        {p.name}
                        {!p.active ? ' (Inactivo)' : ''}
                      </div>
                      <div style={{ color: 'var(--ink-muted)' }}>
                        {[item.brandName, item.categoryName, item.subcategoryName].filter(Boolean).join(' · ') ||
                          'Sin clasificar'}
                      </div>
                      {(item.presentations.length > 0 || p.allow_fraction || p.is_kit) && (
                        <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {p.is_kit ? 'Kit comercial · ' : ''}
                          {p.allow_fraction ? 'Fraccionable (1/4, 1/2, 3/4) · ' : ''}
                          {item.presentations.length > 0
                            ? `Presentaciones: ${item.presentations.map((pr) => pr.name).join(', ')}`
                            : ''}
                        </div>
                      )}
                    </td>

                    <td className="p-2.5 align-top">
                      <div>{p.sku ? `SKU: ${p.sku}` : 'Sin SKU'}</div>
                      <div className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {p.barcode ?? 'Granel / sin código'}
                      </div>
                      {loc && (
                        <div className="mt-0.5 inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          <MapPin size={11} /> {loc}
                        </div>
                      )}
                    </td>

                    <td className="p-2.5 text-right align-top">
                      {p.is_kit ? (
                        <span className="font-semibold">Combo</span>
                      ) : (
                        <>
                          <div className="font-bold">
                            {formatQty(p.stock)} {item.unitAbbr ?? 'und'}
                          </div>
                          {isLow && (
                            <div className="text-[11px] font-semibold" style={{ color: 'var(--warn-ink)' }}>
                              Reorden (mín. {formatQty(p.min_stock)})
                            </div>
                          )}
                        </>
                      )}
                    </td>

                    {canViewCost && (
                      <td className="p-2.5 text-right align-top">
                        <div>{formatMoney(p.cost)}</div>
                        <div style={{ color: 'var(--ink-muted)' }}>{snap.marginPct}% margen</div>
                      </td>
                    )}

                    <td className="p-2.5 text-right align-top">
                      <div className="font-bold">{formatMoney(snap.finalPrice)}</div>
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        s/IVA: {formatMoney(p.price)}
                      </div>
                    </td>

                    <td className="p-2.5 text-right align-top">
                      <div className="inline-flex flex-wrap justify-end gap-1.5">
                        {/* RF-03: botón Vender producto en artículos con stock > 0 */}
                        {canSellThis && (
                          <button
                            type="button"
                            className="btn btn-primary py-1 px-2 text-xs"
                            onClick={() => handleSellDirect(item)}
                          >
                            <ShoppingCart size={13} /> Vender producto
                          </button>
                        )}
                        {canEdit && (
                          <button
                            type="button"
                            className="btn py-1 px-2 text-xs"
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
    </div>
  );
}
