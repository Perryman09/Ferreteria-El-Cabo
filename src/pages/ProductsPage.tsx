import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Database,
  DollarSign,
  Edit3,
  Eye,
  FileUp,
  LayoutGrid,
  List,
  Package,
  Plus,
  Receipt,
  Search,
  Settings2,
  ShoppingCart,
  Trash2,
  Truck,
  TrendingUp,
  Power,
  PowerOff,
  X,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import {
  PURCHASE_TAX_RATE,
  ProductDetailModal,
  productMarginSnapshot,
  purchaseCostWithTax,
} from '@/components/ProductDetailModal';
import { ProductFormModal } from '@/components/ProductFormModal';
import { ProductImportModal } from '@/components/ProductImportModal';
import { PriceEditModal } from '@/components/PriceEditModal';
import { useApp } from '@/context/AppContext';
import { exportToCsv, exportToPdf, exportToXlsx, type ExportColumn } from '@/lib/exportUtils';
import { ExportMenu, amount2, exportStamp } from '@/components/ui/ExportMenu';
import { formatCost, formatMoney, formatQty } from '@/lib/money';
import type { CatalogItem } from '@/lib/search';
import { deleteProduct, seedDemoHardwareCatalog, setProductsActive } from '@/services/posBackend';
import { toErrorMessage } from '@/services/syncEngine';
import type { ProductRow } from '@/types/database';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { ActionsMenu } from '@/components/ui/ActionsMenu';

type SortKey = 'code' | 'name' | 'category' | 'brand' | 'unit' | 'price1' | 'costTax' | 'margin' | 'stock';
type SortDir = 'asc' | 'desc';

const BARCODE_LIKE = /^\d{6,18}$/;


/** Producto dado de alta en los últimos 7 días. */
function isRecent(p: ProductRow): boolean {
  return Date.now() - new Date(p.created_at).getTime() < 7 * 24 * 60 * 60 * 1000;
}

function marginPctOf(p: ProductRow): number | null {
  // Margen de ganancia sobre el precio de compra con IVA (misma fórmula que la ficha de detalle).
  // Sin costo registrado (0) no hay margen que mostrar.
  const snap = productMarginSnapshot(p);
  return snap.hasCost ? snap.marginPct : null;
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
    case 'costTax':
      return purchaseCostWithTax(p);
    case 'margin':
      return marginPctOf(p) ?? Number.NEGATIVE_INFINITY;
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
  const [stockFilter, setStockFilter] = useState<
    'all' | 'in_stock' | 'low' | 'out' | 'range' | 'kits' | 'no_price'
  >('all');
  // Rango de stock (desde / hasta, inclusive) para la opción «Rango de stock»; vacío = sin límite
  const [stockFrom, setStockFrom] = useState('');
  const [stockTo, setStockTo] = useState('');
  // Recién agregados: por fecha de alta del producto
  const [recentFilter, setRecentFilter] = useState<'all' | 'today' | '7d' | '30d'>('all');
  // Selección múltiple para acciones masivas
  const [selectedProductIds, setSelectedProductIds] = useState<Set<string>>(() => new Set());
  const [bulkConfirm, setBulkConfirm] = useState<{ active: boolean; ids: string[] } | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  // La selección solo conserva productos activos que siguen existiendo en el catálogo
  useEffect(() => {
    setSelectedProductIds((prev) => {
      if (prev.size === 0) return prev;
      const existing = new Set(catalog.products.filter((p) => p.active).map((p) => p.id));
      const next = new Set([...prev].filter((id) => existing.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [catalog.products]);
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('table');
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir } | null>(null);

  // Formulario en vista completa (NO modal)
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ProductRow | null>(null);
  const [prefillBarcode, setPrefillBarcode] = useState('');

  const [detail, setDetail] = useState<{ id: string; adjust: boolean } | null>(null);

  // «Ver producto» desde el Dashboard: abre la ficha del producto al llegar
  const routeLocation = useLocation();
  const viewProductId = (routeLocation.state as { viewProductId?: string } | null)?.viewProductId ?? null;
  useEffect(() => {
    if (!viewProductId) return;
    setDetail({ id: viewProductId, adjust: false });
    window.history.replaceState({ ...window.history.state, usr: null }, '');
  }, [viewProductId]);
  const [importOpen, setImportOpen] = useState(false);
  const [toDelete, setToDelete] = useState<ProductRow | null>(null);
  const [priceEditing, setPriceEditing] = useState<ProductRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  const canEdit = hasPermission('catalog.edit');
  const canCreate = canEdit || hasPermission('pos.create_product');
  const canAdjust = hasPermission('inventory.adjust');
  const canViewCost = hasPermission('catalog.edit_cost') || hasPermission('reports.view');
  const canSell = hasPermission('pos.sell');
  const canPurchase = hasPermission('purchases.manage');

  const subcatsForCat = useMemo(
    () => catalog.subcategories.filter((s) => !categoryFilter || s.category_id === categoryFilter),
    [catalog.subcategories, categoryFilter],
  );

  const recentSince = useMemo(() => {
    if (recentFilter === 'all') return 0;
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    if (recentFilter === '7d') d.setDate(d.getDate() - 6);
    if (recentFilter === '30d') d.setDate(d.getDate() - 29);
    return d.getTime();
  }, [recentFilter]);

  const stockRange = useMemo(() => {
    const parse = (raw: string, fallback: number) => {
      // «1,000» = mil; «1,5» = uno y medio
      const n = Number.parseFloat(raw.replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.'));
      return Number.isFinite(n) ? n : fallback;
    };
    const from = parse(stockFrom, -Infinity);
    const to = parse(stockTo, Infinity);
    return { min: Math.min(from, to), max: Math.max(from, to) };
  }, [stockFrom, stockTo]);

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
      if (stockFilter === 'range' && (p.is_kit || p.stock < stockRange.min || p.stock > stockRange.max)) return false;
      if (stockFilter === 'kits' && !p.is_kit) return false;
      if (stockFilter === 'no_price' && p.price > 0) return false;
      if (recentFilter !== 'all' && new Date(p.created_at).getTime() < recentSince) return false;
      // Los productos desactivados (products.active = false) solo se conservan en la BD
      if (!p.active) return false;
      return true;
    });
  }, [searchIndex, query, brandFilter, categoryFilter, subcategoryFilter, stockFilter, stockRange, recentFilter, recentSince]);

  const sortedItems = useMemo(() => {
    if (!sort) {
      // Con «Recién agregados» se muestran primero los más nuevos
      return recentFilter === 'all'
        ? filteredItems
        : [...filteredItems].sort(
            (a, b) => new Date(b.product.created_at).getTime() - new Date(a.product.created_at).getTime(),
          );
    }
    const factor = sort.dir === 'asc' ? 1 : -1;
    return [...filteredItems].sort((a, b) => {
      const va = sortValue(a, sort.key);
      const vb = sortValue(b, sort.key);
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * factor;
      return String(va).localeCompare(String(vb), 'es') * factor;
    });
  }, [filteredItems, sort, recentFilter]);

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
      const snap = productMarginSnapshot(p);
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
      const inactive = searchIndex.findInactiveByBarcode(code);
      if (inactive) {
        // No se lista ni se ofrece crear un duplicado; con permiso se abre su ficha para reactivarlo
        if (canEdit) {
          setQuery('');
          openEditForm(inactive.product);
          notify(`Producto desactivado: ${inactive.product.name}. Para reactivarlo marque «Producto activo para venta» y guarde.`, 'warn');
        } else {
          notify(`Producto desactivado: ${inactive.product.name}.`, 'warn');
        }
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
    [searchIndex, canCreate, canEdit, notify, openNewForm, openEditForm],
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
          style={{ color: active ? 'var(--accent-text)' : 'var(--ink)' }}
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
    ...(canViewCost
      ? [
          { header: 'Precio de compra (C$)', value: (r: CatalogItem) => r.product.cost },
          { header: 'Precio de compra con IVA (C$)', value: (r: CatalogItem) => purchaseCostWithTax(r.product) },
        ]
      : []),
    { header: 'Precio de venta (C$)', value: (r) => r.product.price },
    { header: 'Precio 2 (C$)', value: (r) => (r.product.price2 > 0 ? r.product.price2 : '') },
    { header: 'Precio 3 (C$)', value: (r) => (r.product.price3 > 0 ? r.product.price3 : '') },
    ...(canViewCost ? [{ header: 'Margen %', value: (r: CatalogItem) => marginPctOf(r.product) ?? 'Sin costo' }] : []),
  ];

  /** Mismas columnas que la plantilla de «Importar productos» (se puede volver a importar). */
  const importCols: ExportColumn<CatalogItem>[] = [
    { header: 'nombre', value: (r) => r.product.name },
    { header: 'precio_venta', value: (r) => amount2(r.product.price) },
    { header: 'precio_2', value: (r) => (r.product.price2 > 0 ? amount2(r.product.price2) : '') },
    { header: 'precio_3', value: (r) => (r.product.price3 > 0 ? amount2(r.product.price3) : '') },
    { header: 'costo', value: (r) => amount2(r.product.cost) },
    { header: 'codigo_barras', value: (r) => r.product.barcode ?? '' },
    { header: 'sku', value: (r) => r.product.sku ?? '' },
    { header: 'categoria', value: (r) => r.categoryName ?? '' },
    { header: 'marca', value: (r) => r.brandName ?? '' },
    { header: 'unidad', value: (r) => r.unitAbbr ?? '' },
    { header: 'stock_inicial', value: (r) => (r.product.is_kit ? 0 : r.product.stock) },
    { header: 'stock_minimo', value: (r) => r.product.min_stock },
    { header: 'descripcion', value: (r) => r.product.description ?? '' },
  ];
  const priceListCols: ExportColumn<CatalogItem>[] = [
    { header: 'SKU', value: (r) => r.product.sku ?? '' },
    { header: 'Producto', value: (r) => r.product.name },
    { header: 'Marca', value: (r) => r.brandName ?? '' },
    { header: 'Categoría', value: (r) => r.categoryName ?? '' },
    { header: 'Unidad', value: (r) => r.unitAbbr ?? '' },
    { header: 'Precio (C$)', value: (r) => formatMoney(r.product.price) },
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
      notify(toErrorMessage(err), 'danger');
    } finally {
      setDeleting(false);
      setToDelete(null);
    }
  };

  const visibleIds = sortedItems.map((i) => i.product.id);
  const selectedVisibleCount = visibleIds.filter((id) => selectedProductIds.has(id)).length;
  const allVisibleSelected = visibleIds.length > 0 && selectedVisibleCount === visibleIds.length;
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected;
  const selectedProducts = catalog.products.filter((p) => selectedProductIds.has(p.id));
  const selectedActiveIds = selectedProducts.filter((p) => p.active).map((p) => p.id);
  const selectedInactiveIds = selectedProducts.filter((p) => !p.active).map((p) => p.id);

  const toggleSelected = (id: string, checked: boolean) => {
    setSelectedProductIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const toggleAllVisible = (checked: boolean) => {
    setSelectedProductIds((prev) => {
      const next = new Set(prev);
      for (const id of visibleIds) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const clearSelection = () => setSelectedProductIds(new Set());

  /** Activa/desactiva uno o varios productos y refleja el cambio en pantalla sin recargar. */
  const applyProductStatus = async (ids: string[], active: boolean) => {
    if (ids.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await setProductsActive(ids, active);
      await refreshCatalog();
      clearSelection();
      const verb = active ? 'activado(s)' : 'desactivado(s)';
      notify(
        res.queuedOffline
          ? `${res.updated} producto(s) ${verb} en Modo local; se sincronizará(n) al volver la señal.`
          : `${res.updated} producto(s) ${verb} correctamente.`,
        res.queuedOffline ? 'warn' : 'ok',
      );
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    } finally {
      setBulkBusy(false);
      setBulkConfirm(null);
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
    return (
      <ActionsMenu
        size={compact ? 'sm' : 'md'}
        items={[
          { label: 'Ver', icon: <Eye size={15} />, onClick: () => setDetail({ id: p.id, adjust: false }) },
          { label: 'Editar', icon: <Edit3 size={15} />, onClick: () => openEditForm(p), hidden: !canEdit },
          {
            label: 'Editar precio',
            icon: <DollarSign size={15} />,
            onClick: () => setPriceEditing(p),
            hidden: !canEdit || p.is_kit,
          },
          {
            label: 'Ajustar existencias',
            icon: <Settings2 size={15} />,
            onClick: () => setDetail({ id: p.id, adjust: true }),
            hidden: !canAdjust || p.is_kit,
          },
          { label: 'Vender', icon: <ShoppingCart size={15} />, onClick: () => handleSellDirect(item), hidden: !canSellThis },
          {
            label: 'Ventas asociadas',
            icon: <Receipt size={15} />,
            onClick: () => navigate('/sales', { state: { productId: p.id, productName: p.name } }),
            hidden: !hasPermission('sales.reprint'),
          },
          {
            label: 'Comprar',
            icon: <Truck size={15} />,
            onClick: () => navigate('/purchases/new', { state: { prefillProductId: p.id } }),
            hidden: !canPurchase || p.is_kit,
          },
          {
            label: 'Desactivar',
            icon: <PowerOff size={15} />,
            onClick: () => setBulkConfirm({ active: false, ids: [p.id] }),
            hidden: !canEdit || !p.active,
          },
          {
            label: 'Activar',
            icon: <Power size={15} />,
            onClick: () => void applyProductStatus([p.id], true),
            hidden: !canEdit || p.active,
          },
          { label: 'Eliminar', icon: <Trash2 size={15} />, onClick: () => setToDelete(p), hidden: !canEdit, danger: true },
        ]}
      />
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

          <ExportMenu
            disabled={filteredItems.length === 0}
            options={[
              {
                label: 'Excel catálogo',
                kind: 'xlsx',
                onClick: () => exportToXlsx(`productos_${exportStamp()}`, 'Catálogo', exportCols, sortedItems),
              },
              {
                label: 'Excel compatible con Importar productos',
                kind: 'xlsx',
                hidden: !canViewCost,
                onClick: () => exportToXlsx(`productos_importar_${exportStamp()}`, 'Productos', importCols, sortedItems),
              },
              {
                label: 'PDF catálogo',
                kind: 'pdf',
                onClick: () =>
                  exportToPdf({
                    filename: `productos_${exportStamp()}`,
                    title: 'Catálogo de Productos',
                    subtitle: `Total de artículos exportados: ${filteredItems.length}`,
                    columns: exportCols,
                    rows: sortedItems,
                  }),
              },
              {
                label: 'PDF lista de precios',
                kind: 'pdf',
                onClick: () =>
                  exportToPdf({
                    filename: `lista_precios_${exportStamp()}`,
                    title: 'Lista de Precios',
                    subtitle: `${filteredItems.length} artículo(s) · precios finales en C$`,
                    columns: priceListCols,
                    rows: sortedItems.filter((i) => i.product.active),
                  }),
              },
              { label: 'CSV', kind: 'csv', onClick: () => exportToCsv(`productos_${exportStamp()}`, exportCols, sortedItems) },
            ]}
          />
          {canEdit && (
            <>
              <button
                type="button"
                className="btn text-sm font-bold"
                disabled={selectedActiveIds.length === 0 || bulkBusy}
                title={
                  selectedProductIds.size === 0
                    ? 'Selecciona uno o más productos en la tabla'
                    : selectedActiveIds.length === 0
                      ? 'Los productos seleccionados ya están desactivados'
                      : `Desactivar ${selectedActiveIds.length} producto(s)`
                }
                style={
                  selectedActiveIds.length > 0
                    ? { backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }
                    : undefined
                }
                onClick={() => setBulkConfirm({ active: false, ids: selectedActiveIds })}
              >
                <PowerOff size={15} />
                {bulkBusy && bulkConfirm?.active === false
                  ? 'Desactivando…'
                  : `Desactivar productos${selectedActiveIds.length > 0 ? ` (${selectedActiveIds.length})` : ''}`}
              </button>
              {selectedInactiveIds.length > 0 && (
                <button
                  type="button"
                  className="btn text-sm font-bold"
                  disabled={bulkBusy}
                  style={{ backgroundColor: 'var(--ok-bg)', borderColor: 'var(--ok-border)', color: 'var(--ok-ink)' }}
                  onClick={() => void applyProductStatus(selectedInactiveIds, true)}
                >
                  <Power size={15} /> Activar productos ({selectedInactiveIds.length})
                </button>
              )}
              {selectedProductIds.size > 0 && (
                <button type="button" className="btn btn-ghost text-sm font-semibold" onClick={clearSelection}>
                  <X size={14} /> Limpiar selección ({selectedProductIds.size})
                </button>
              )}
            </>
          )}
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
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-8">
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
          <SearchableSelect className="field-input text-sm" value={brandFilter} onChange={(e) => setBrandFilter(e.target.value)}>
            <option value="">Todas las marcas</option>
            {catalog.brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </SearchableSelect>
          <SearchableSelect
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
          </SearchableSelect>
          <SearchableSelect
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
          </SearchableSelect>
          <select
            className="field-input text-sm"
            value={stockFilter}
            onChange={(e) => setStockFilter(e.target.value as typeof stockFilter)}
          >
            <option value="all">Todo estado de stock</option>
            <option value="in_stock">Con existencia (&gt; 0)</option>
            <option value="low">En punto de reorden</option>
            <option value="out">Agotados</option>
            <option value="range">Rango de stock…</option>
            <option value="kits">Kits / Combos</option>
            <option value="no_price">Sin precio de venta</option>
          </select>
          <select
            className="field-input text-sm"
            value={recentFilter}
            onChange={(e) => setRecentFilter(e.target.value as typeof recentFilter)}
            aria-label="Recién agregados"
          >
            <option value="all">Todos (cualquier fecha)</option>
            <option value="today">Recién agregados: hoy</option>
            <option value="7d">Recién agregados: últimos 7 días</option>
            <option value="30d">Recién agregados: últimos 30 días</option>
          </select>
        </div>
        {stockFilter === 'range' && (
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <label className="block">
              <span className="mb-1 block text-sm font-semibold">Stock desde</span>
              <input
                type="text"
                inputMode="decimal"
                className="field-input w-28 text-right text-base font-bold tabular-nums"
                placeholder="0"
                aria-label="Stock desde"
                value={stockFrom}
                onChange={(e) => setStockFrom(e.target.value.replace(/[^0-9.,-]/g, ''))}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold">hasta</span>
              <input
                type="text"
                inputMode="decimal"
                className="field-input w-28 text-right text-base font-bold tabular-nums"
                placeholder="10"
                aria-label="Stock hasta"
                value={stockTo}
                onChange={(e) => setStockTo(e.target.value.replace(/[^0-9.,-]/g, ''))}
              />
            </label>
          </div>
        )}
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
          {/* Tabla ajustada al ancho disponible: sin desplazamiento horizontal */}
          <div className="overflow-x-hidden">
            <table className="data-table w-full table-fixed text-sm [&_td]:px-2 [&_th]:px-2 [&_td]:break-words">
              <colgroup>
                <col style={{ width: '3%' }} />
                <col style={{ width: canViewCost ? '10%' : '12%' }} />
                <col style={{ width: canViewCost ? '16%' : '23%' }} />
                <col style={{ width: canViewCost ? '9%' : '12%' }} />
                <col style={{ width: canViewCost ? '8%' : '10%' }} />
                <col style={{ width: canViewCost ? '5%' : '6%' }} />
                {canViewCost && <col style={{ width: '10%' }} />}
                <col style={{ width: canViewCost ? '9%' : '10%' }} />
                {canViewCost && <col style={{ width: '7%' }} />}
                <col style={{ width: canViewCost ? '9%' : '10%' }} />
                <col style={{ width: canViewCost ? '7%' : '8%' }} />
                <col style={{ width: canViewCost ? '7%' : '6%' }} />
              </colgroup>
              <thead>
                <tr className="text-left">
                  <th className="text-center">
                    <input
                      type="checkbox"
                      className="h-4 w-4 cursor-pointer align-middle"
                      aria-label="Seleccionar todos los productos visibles"
                      title="Seleccionar / deseleccionar todos los visibles"
                      checked={allVisibleSelected}
                      ref={(el) => {
                        if (el) el.indeterminate = someVisibleSelected;
                      }}
                      onChange={(e) => toggleAllVisible(e.target.checked)}
                    />
                  </th>
                  {renderSortHeader('code', 'Código', false)}
                  {renderSortHeader('name', 'Nombre', false)}
                  {renderSortHeader('category', 'Categoría', false)}
                  {renderSortHeader('brand', 'Marca', false)}
                  {renderSortHeader('unit', 'Unidad', false)}
                  {canViewCost && renderSortHeader('costTax', 'Precio de Compra (con IVA)', true)}
                  {renderSortHeader('price1', 'Precio de Venta', true)}
                  {canViewCost && renderSortHeader('margin', 'Margen %', true)}
                  {renderSortHeader('stock', 'Stock', true)}
                  <th className="text-center">Estado</th>
                  <th className="text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {sortedItems.map((item) => {
                  const p = item.product;
                  const isOut = !p.is_kit && p.stock <= 0;
                  const isLow = !p.is_kit && p.stock > 0 && p.min_stock > 0 && p.stock <= p.min_stock;

                  const isSelected = selectedProductIds.has(p.id);

                  return (
                    <tr
                      key={p.id}
                      aria-selected={isSelected}
                      style={{
                        opacity: p.active ? 1 : 0.62,
                        backgroundColor: isSelected ? 'var(--surface-muted)' : undefined,
                        boxShadow: isSelected ? 'inset 3px 0 0 var(--accent)' : undefined,
                      }}
                    >
                      <td className="text-center align-top" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          className="mt-1 h-4 w-4 cursor-pointer"
                          aria-label={`Seleccionar ${p.name}`}
                          checked={isSelected}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => toggleSelected(p.id, e.target.checked)}
                        />
                      </td>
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
                        </button>
                        {(p.is_kit || p.allow_fraction || item.presentations.length > 0 || isRecent(p)) && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {isRecent(p) && (
                              <span
                                className="status-pill"
                                style={{ backgroundColor: 'var(--ok-bg)', borderColor: 'var(--ok-border)', color: 'var(--ok-ink)' }}
                              >
                                Nuevo
                              </span>
                            )}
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
                      {canViewCost && (
                        <td className="text-right align-top tabular-nums">
                          {p.cost > 0 ? (
                            <>
                              <div className="text-base font-semibold">{formatCost(purchaseCostWithTax(p))}</div>
                              <div className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                                Sin IVA: {formatCost(p.cost)}
                              </div>
                            </>
                          ) : (
                            <div className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                              Sin costo
                            </div>
                          )}
                        </td>
                      )}
                      <td className="text-right align-top text-base font-bold tabular-nums">
                        {p.price > 0 ? (
                          formatMoney(p.price)
                        ) : (
                          <span className="text-sm" style={{ color: 'var(--warn-ink)' }}>
                            Sin precio
                          </span>
                        )}
                      </td>
                      {canViewCost && (
                        <td className="text-right align-top tabular-nums">
                          {(() => {
                            const m = marginPctOf(p);
                            if (m === null) {
                              return (
                                <span
                                  className="inline-flex rounded-full border px-2 py-0.5 text-sm font-bold"
                                  style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--border)', color: 'var(--ink-muted)' }}
                                  title="Producto sin precio de compra registrado"
                                >
                                  Sin costo
                                </span>
                              );
                            }
                            return (
                              <span
                                className="inline-flex rounded-full border px-2 py-0.5 text-sm font-bold"
                                style={{
                                  backgroundColor: m >= 0 ? 'var(--ok-bg)' : 'var(--danger-bg)',
                                  borderColor: m >= 0 ? 'var(--ok-border)' : 'var(--danger-border)',
                                  color: m >= 0 ? 'var(--ok-ink)' : 'var(--danger-ink)',
                                }}
                              >
                                {m.toFixed(1)}%
                              </span>
                            );
                          })()}
                        </td>
                      )}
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
                      <td className="text-center align-top">
                        <span
                          className="inline-flex rounded-full border px-2 py-0.5 text-xs font-bold"
                          style={
                            p.active
                              ? { backgroundColor: 'var(--ok-bg)', borderColor: 'var(--ok-border)', color: 'var(--ok-ink)' }
                              : { backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }
                          }
                        >
                          {p.active ? 'Activo' : 'Desactivado'}
                        </span>
                      </td>
                      <td className="text-right align-top">{rowActions(item)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="border-t px-4 py-2 text-xs font-medium" style={{ borderColor: 'var(--divider)', color: 'var(--ink-muted)' }}>
            El precio de venta es final (sin IVA). El IVA solo aplica al precio de compra. Haga clic en un encabezado para ordenar de mayor a menor o viceversa.
          </p>
        </BentoCard>
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {sortedItems.map((item) => {
            const p = item.product;
            const snap = productMarginSnapshot(p);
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
                      <div className="text-lg font-bold">{formatMoney(p.price)}</div>
                      <div className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                        Precio de venta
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
        onEditPrice={(item) => {
          setDetail(null);
          setPriceEditing(item.product);
        }}
        onSell={handleSellDirect}
        onAdjusted={async (message) => {
          await refreshCatalog();
          notify(message, 'ok');
        }}
      />

      <PriceEditModal
        product={priceEditing}
        purchaseTaxRate={PURCHASE_TAX_RATE}
        canEditCost={hasPermission('catalog.edit_cost')}
        onClose={() => setPriceEditing(null)}
        onSaved={async (msg) => {
          setPriceEditing(null);
          await refreshCatalog();
          notify(msg, 'ok');
        }}
        onError={(msg) => notify(msg, 'danger')}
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
        open={Boolean(bulkConfirm)}
        title={bulkConfirm?.ids.length === 1 ? 'Desactivar producto' : 'Desactivar productos'}
        confirmLabel={bulkBusy ? 'Desactivando…' : `Desactivar ${bulkConfirm?.ids.length ?? 0} producto(s)`}
        message={
          <>
            Se desactivarán <strong>{bulkConfirm?.ids.length ?? 0} producto(s)</strong>. Dejarán de aparecer en el POS para
            nuevas ventas, pero se conservan su historial y su ficha. Puede reactivarlos cuando quiera.
          </>
        }
        busy={bulkBusy}
        onCancel={() => !bulkBusy && setBulkConfirm(null)}
        onConfirm={() => bulkConfirm && void applyProductStatus(bulkConfirm.ids, bulkConfirm.active)}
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
