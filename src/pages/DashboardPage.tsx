import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Boxes,
  Clock,
  Database,
  DollarSign,
  Download,
  Eye,
  Layers,
  Package,
  Receipt,
  RefreshCw,
  ShoppingCart,
  TrendingUp,
  Truck,
  Wallet,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid, DeltaBadge } from '@/components/dashboard/BentoCard';
import {
  CategoryPerformanceChart,
  MiniSparkline,
  PaymentDonutChart,
  ProfitLossChart,
  SemiGaugeChart,
  type CategoryBreakdownPoint,
  type PaymentBreakdownPoint,
  type TimeSeriesPoint,
} from '@/components/dashboard/DashboardCharts';
import { DetailDrawer, type DrawerSelection } from '@/components/dashboard/DetailDrawer';
import {
  FilterBar,
  type DashboardFilters,
  type DatePreset,
} from '@/components/dashboard/FilterBar';
import { PillTabs } from '@/components/dashboard/PillTabs';
import type { AutocompleteSuggestion } from '@/components/ui/AutocompleteSearch';
import { ProductDetailModal } from '@/components/ProductDetailModal';
import { ProductFormModal } from '@/components/ProductFormModal';
import { useApp } from '@/context/AppContext';
import { exportToCsv, type ExportColumn } from '@/lib/exportUtils';
import { formatMoney, formatQty, round2, round3 } from '@/lib/money';
import { toLocalDayKey } from '@/lib/dateRange';
import { normalizeSearch } from '@/lib/search';
import {
  fetchDashboardRawDataset,
  fetchSaleDocument,
  logClientAuditEvent,
  seedDemoOperationsHistory,
  type DashboardRawDataset,
} from '@/services/posBackend';
import type { PaymentMethod, ProductRow, SaleRow } from '@/types/database';

const GOAL_STORAGE_KEY = 'elcabo_dashboard_sales_goal_v1';

const PAYMENT_META: Record<PaymentMethod, { label: string; color: string }> = {
  cash: { label: 'Efectivo', color: '#10b981' },
  card: { label: 'Tarjeta POS', color: '#3b82f6' },
  transfer: { label: 'Transferencia', color: '#6366f1' },
  credit: { label: 'Crédito / Fiado', color: '#f59e0b' },
  store_credit: { label: 'Nota de crédito', color: '#8b5cf6' },
};

function startOfLocalDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

function computeDateWindow(
  preset: DatePreset,
  customFrom: string,
  customTo: string,
): {
  start: Date;
  end: Date;
  prevStart: Date;
  prevEnd: Date;
  granularity: 'hour' | 'day' | 'month';
  granularityLabel: string;
} {
  const now = new Date();
  const todayStart = startOfLocalDay(now);
  let start = todayStart;
  let end = new Date(todayStart.getTime() + 86_400_000);
  let granularity: 'hour' | 'day' | 'month' = 'day';
  let granularityLabel = 'Agrupado por día';

  if (preset === 'today') {
    start = todayStart;
    end = new Date(todayStart.getTime() + 86_400_000);
    granularity = 'hour';
    granularityLabel = 'Hoy por hora';
  } else if (preset === 'yesterday') {
    end = todayStart;
    start = new Date(todayStart.getTime() - 86_400_000);
    granularity = 'hour';
    granularityLabel = 'Ayer por hora';
  } else if (preset === '7d') {
    end = new Date(todayStart.getTime() + 86_400_000);
    start = new Date(end.getTime() - 7 * 86_400_000);
    granularity = 'day';
    granularityLabel = 'Últimos 7 días';
  } else if (preset === 'month') {
    start = new Date(now.getFullYear(), now.getMonth(), 1);
    end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    granularity = 'day';
    granularityLabel = 'Este mes por día';
  } else if (preset === 'prev_month') {
    start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    end = new Date(now.getFullYear(), now.getMonth(), 1);
    granularity = 'day';
    granularityLabel = 'Mes pasado por día';
  } else if (preset === 'year') {
    start = new Date(now.getFullYear(), 0, 1);
    end = new Date(now.getFullYear() + 1, 0, 1);
    granularity = 'month';
    granularityLabel = 'Este año por mes';
  } else {
    const parsedFrom = customFrom ? new Date(`${customFrom}T00:00:00`) : todayStart;
    const parsedTo = customTo ? new Date(`${customTo}T00:00:00`) : todayStart;
    start = Number.isNaN(parsedFrom.getTime()) ? todayStart : parsedFrom;
    const safeTo = Number.isNaN(parsedTo.getTime()) ? start : parsedTo;
    end = new Date(Math.max(start.getTime(), safeTo.getTime()) + 86_400_000);
    const spanDays = (end.getTime() - start.getTime()) / 86_400_000;
    if (spanDays <= 1.5) {
      granularity = 'hour';
      granularityLabel = 'Por hora';
    } else if (spanDays > 92) {
      granularity = 'month';
      granularityLabel = 'Por mes';
    }
  }

  const durationMs = Math.max(86_400_000, end.getTime() - start.getTime());
  const prevEnd = start;
  const prevStart = new Date(start.getTime() - durationMs);

  return { start, end, prevStart, prevEnd, granularity, granularityLabel };
}

function pctChange(current: number, previous: number): number | null {
  if (Math.abs(previous) < 0.005) return current > 0 ? null : 0;
  return ((current - previous) / Math.abs(previous)) * 100;
}

/** Fecha local (no UTC) en aaaa-mm-dd: de noche no se adelanta al día siguiente. */
const localDay = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// El Dashboard siempre abre en «Hoy» (los filtros no se guardan entre visitas).
const DEFAULT_FILTERS: DashboardFilters = {
  datePreset: 'today',
  customFrom: localDay(),
  customTo: localDay(),
  categoryIds: [],
  brandId: 'all',
  paymentFilter: 'all',
  registerId: 'all',
  sellerId: 'all',
  comparePrevious: true,
  includeVoidedAndReturns: false,
  searchQuery: '',
};

type OpsTableTab = 'top_products' | 'reorder' | 'stagnant' | 'recent_activity';

export function DashboardPage() {
  const {
    ctx,
    catalog,
    searchIndex,
    customers,
    selectedRegister,
    addProductToCart,
    refreshCatalog,
    refreshCustomers,
    openReceipt,
    notify,
    hasPermission,
  } = useApp();

  const navigate = useNavigate();
  const tablesSectionRef = useRef<HTMLDivElement | null>(null);

  const [dataset, setDataset] = useState<DashboardRawDataset>({
    sales: [],
    saleItems: [],
    salePayments: [],
    purchases: [],
    cashMovements: [],
    profiles: [],
  });
  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);

  const [filters, setFilters] = useState<DashboardFilters>(() => ({ ...DEFAULT_FILTERS, customFrom: localDay(), customTo: localDay() }));
  const [opsTab, setOpsTab] = useState<OpsTableTab>('top_products');
  // Mismo criterio que can_view_cost() en la base: sin permiso los costos llegan en 0 y no se muestran.
  const canViewCost =
    hasPermission('reports.view') || hasPermission('catalog.edit_cost') || hasPermission('catalog.edit') || hasPermission('purchases.manage');
  const [topRankBy, setTopRankBy] = useState<'revenue' | 'profit' | 'units'>('revenue');
  const [reorderSubFilter, setReorderSubFilter] = useState<'all' | 'out' | 'low'>('all');
  const [stagnantDays, setStagnantDays] = useState<'30' | '60' | '90'>('30');
  const [drawerSelection, setDrawerSelection] = useState<DrawerSelection>(null);
  // Modal grande de producto (reemplaza la barra lateral para productos)
  const [productModalId, setProductModalId] = useState<string | null>(null);
  const [editingProduct, setEditingProduct] = useState<ProductRow | null>(null);

  const [customGoal, setCustomGoal] = useState<number>(() => {
    const saved = Number(localStorage.getItem(GOAL_STORAGE_KEY));
    return Number.isFinite(saved) && saved > 0 ? saved : 0;
  });

  const loadDataset = useCallback(async () => {
    setLoading(true);
    try {
      const raw = await fetchDashboardRawDataset();
      setDataset(raw);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadDataset();
  }, [loadDataset]);

  const updateFilters = useCallback((patch: Partial<DashboardFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
  }, []);

  const resetFilters = useCallback(() => {
    setFilters(DEFAULT_FILTERS);
  }, []);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (filters.datePreset !== DEFAULT_FILTERS.datePreset) count++;
    if (filters.categoryIds.length > 0) count += filters.categoryIds.length;
    if (filters.brandId !== 'all') count++;
    if (filters.paymentFilter !== 'all') count++;
    if (filters.registerId !== 'all') count++;
    if (filters.sellerId !== 'all') count++;
    if (filters.includeVoidedAndReturns) count++;
    if (filters.searchQuery.trim()) count++;
    return count;
  }, [filters]);

  const productById = useMemo(
    () => new Map(catalog.products.map((p) => [p.id, p])),
    [catalog.products],
  );
  const categoryById = useMemo(
    () => new Map(catalog.categories.map((c) => [c.id, c.name])),
    [catalog.categories],
  );
  const supplierById = useMemo(
    () => new Map(catalog.suppliers.map((s) => [s.id, s.name])),
    [catalog.suppliers],
  );
  const customerById = useMemo(
    () => new Map(customers.map((c) => [c.id, c])),
    [customers],
  );
  const profileById = useMemo(
    () => new Map(dataset.profiles.map((p) => [p.id, p.full_name])),
    [dataset.profiles],
  );

  // Índices relacionales para cruce instantáneo O(1)
  const itemsBySaleId = useMemo(() => {
    const map = new Map<string, typeof dataset.saleItems>();
    for (const item of dataset.saleItems) {
      const list = map.get(item.sale_id);
      if (list) list.push(item);
      else map.set(item.sale_id, [item]);
    }
    return map;
  }, [dataset.saleItems]);

  const paymentsBySaleId = useMemo(() => {
    const map = new Map<string, typeof dataset.salePayments>();
    for (const pay of dataset.salePayments) {
      const list = map.get(pay.sale_id);
      if (list) list.push(pay);
      else map.set(pay.sale_id, [pay]);
    }
    return map;
  }, [dataset.salePayments]);

  const dateWindow = useMemo(
    () => computeDateWindow(filters.datePreset, filters.customFrom, filters.customTo),
    [filters.datePreset, filters.customFrom, filters.customTo],
  );

  // Motor analítico principal reactivo a todos los filtros globales
  const analytics = useMemo(() => {
    const catSet = filters.categoryIds.length > 0 ? new Set(filters.categoryIds) : null;
    const brandFilter = filters.brandId !== 'all' ? filters.brandId : null;
    const normQuery = normalizeSearch(filters.searchQuery);
    const rawQ = filters.searchQuery.trim().toLowerCase();

    const matchesProductFilter = (productId: string, fallbackDesc?: string): boolean => {
      const prod = productById.get(productId);
      if (catSet && (!prod?.category_id || !catSet.has(prod.category_id))) return false;
      if (brandFilter && prod?.brand_id !== brandFilter) return false;
      if (!rawQ) return true;
      const catItem = searchIndex.getById(productId);
      if (catItem && normQuery && catItem.indexedText.includes(normQuery)) return true;
      if (prod?.sku?.toLowerCase().includes(rawQ)) return true;
      if (prod?.barcode?.toLowerCase().includes(rawQ)) return true;
      if (fallbackDesc && fallbackDesc.toLowerCase().includes(rawQ)) return true;
      return false;
    };

    const matchesSaleHeader = (sale: SaleRow): boolean => {
      if (!filters.includeVoidedAndReturns && sale.status === 'voided') return false;
      if (filters.registerId !== 'all' && sale.register_id !== filters.registerId) return false;
      if (filters.sellerId !== 'all' && sale.user_id !== filters.sellerId) return false;

      if (filters.paymentFilter !== 'all') {
        const pays = paymentsBySaleId.get(sale.id) ?? [];
        if (filters.paymentFilter === 'credit') {
          if (!sale.is_credit && !pays.some((p) => p.method === 'credit')) return false;
        } else if (!pays.some((p) => p.method === filters.paymentFilter)) {
          return false;
        }
      }
      return true;
    };

    const evaluatePeriod = (startMs: number, endMs: number) => {
      let grossSales = 0;
      let netSalesExTax = 0;
      let billedTotal = 0;
      let discountTotal = 0;
      let taxTotal = 0;
      let costTotal = 0;
      let profitTotal = 0;
      let unitsSold = 0;
      let ticketsCount = 0;
      let cashCollected = 0;

      const matchedSales: SaleRow[] = [];
      const byProduct = new Map<
        string,
        {
          productId: string;
          units: number;
          revenue: number;
          billed: number;
          cost: number;
          profit: number;
        }
      >();
      const byCategory = new Map<string, { name: string; revenue: number; profit: number; units: number }>();
      const byPayment = new Map<PaymentMethod, number>();

      for (const sale of dataset.sales) {
        const t = new Date(sale.created_at).getTime();
        if (t < startMs || t >= endMs) continue;
        if (!matchesSaleHeader(sale)) continue;

        const folioMatch =
          rawQ !== '' &&
          (String(sale.folio).includes(rawQ.replace('#', '')) ||
            (sale.customer_id && customerById.get(sale.customer_id)?.name.toLowerCase().includes(rawQ)));

        const saleItems = itemsBySaleId.get(sale.id) ?? [];
        const matchingItems = saleItems.filter(
          (it) => folioMatch || matchesProductFilter(it.product_id, it.description),
        );
        if (matchingItems.length === 0 && (catSet || brandFilter || rawQ !== '')) continue;

        let saleRelevantBilled = 0;
        let saleContributed = false;

        for (const it of matchingItems) {
          const effQty = filters.includeVoidedAndReturns
            ? it.quantity
            : Math.max(0, round3(it.quantity - it.returned_quantity));
          if (effQty <= 0) continue;
          const ratio = it.quantity > 0 ? effQty / it.quantity : 0;

          const lineNet = round2(it.subtotal * ratio);
          const lineDisc = round2(it.discount * ratio);
          const lineGross = round2(lineNet + lineDisc);
          const lineTax = round2(it.tax_amount * ratio);
          const lineTotal = round2(it.total * ratio);
          const lineCost = round2(it.cost_total * ratio);
          const lineProfit = round2(lineNet - lineCost);

          grossSales = round2(grossSales + lineGross);
          netSalesExTax = round2(netSalesExTax + lineNet);
          discountTotal = round2(discountTotal + lineDisc);
          taxTotal = round2(taxTotal + lineTax);
          billedTotal = round2(billedTotal + lineTotal);
          costTotal = round2(costTotal + lineCost);
          profitTotal = round2(profitTotal + lineProfit);
          unitsSold = round3(unitsSold + effQty);
          saleRelevantBilled = round2(saleRelevantBilled + lineTotal);
          saleContributed = true;

          const curProd = byProduct.get(it.product_id) ?? {
            productId: it.product_id,
            units: 0,
            revenue: 0,
            billed: 0,
            cost: 0,
            profit: 0,
          };
          curProd.units = round3(curProd.units + effQty);
          curProd.revenue = round2(curProd.revenue + lineNet);
          curProd.billed = round2(curProd.billed + lineTotal);
          curProd.cost = round2(curProd.cost + lineCost);
          curProd.profit = round2(curProd.profit + lineProfit);
          byProduct.set(it.product_id, curProd);

          const prod = productById.get(it.product_id);
          const catId = prod?.category_id ?? 'uncategorized';
          const catName = prod?.category_id ? (categoryById.get(prod.category_id) ?? 'Sin categoría') : 'Sin categoría';
          const curCat = byCategory.get(catId) ?? { name: catName, revenue: 0, profit: 0, units: 0 };
          curCat.revenue = round2(curCat.revenue + lineNet);
          curCat.profit = round2(curCat.profit + lineProfit);
          curCat.units = round3(curCat.units + effQty);
          byCategory.set(catId, curCat);
        }

        if (!saleContributed) continue;
        ticketsCount++;
        matchedSales.push(sale);

        const shareOfSale = sale.total > 0 ? Math.min(1, saleRelevantBilled / sale.total) : 1;
        const pays = paymentsBySaleId.get(sale.id) ?? [];
        for (const p of pays) {
          if (filters.paymentFilter !== 'all' && p.method !== filters.paymentFilter) continue;
          const alloc = round2(p.amount * shareOfSale);
          byPayment.set(p.method, round2((byPayment.get(p.method) ?? 0) + alloc));
          if (p.method === 'cash' || p.method === 'card' || p.method === 'transfer') {
            cashCollected = round2(cashCollected + alloc);
          }
        }
      }

      // Compras y egresos del período
      let purchasesTotal = 0;
      let purchasesCount = 0;
      // Solo las compras pagadas con el efectivo de la caja restan en el Balance Operativo
      let cashPurchasesTotal = 0;
      for (const pur of dataset.purchases) {
        const t = new Date(pur.created_at).getTime();
        if (t >= startMs && t < endMs) {
          purchasesTotal = round2(purchasesTotal + pur.total);
          purchasesCount++;
          if (pur.paid_from_register) cashPurchasesTotal = round2(cashPurchasesTotal + pur.total);
        }
      }

      // Las compras pagadas desde la caja generan una salida de efectivo; ya cuentan en «Compras»,
      // así que esa salida no se suma otra vez en egresos.
      const purchaseMovementIds = new Set<number>();
      for (const pur of dataset.purchases) {
        if (pur.cash_movement_id != null) purchaseMovementIds.add(pur.cash_movement_id);
      }
      let cashOutflows = 0;
      for (const mov of dataset.cashMovements) {
        if (mov.movement_type !== 'withdrawal') continue;
        if (purchaseMovementIds.has(mov.id)) continue;
        if (filters.registerId !== 'all' && mov.register_id !== filters.registerId) continue;
        const t = new Date(mov.created_at).getTime();
        if (t >= startMs && t < endMs) {
          cashOutflows = round2(cashOutflows + Math.abs(mov.amount));
        }
      }

      return {
        grossSales,
        netSalesExTax,
        billedTotal,
        discountTotal,
        taxTotal,
        costTotal,
        profitTotal,
        marginPct: netSalesExTax > 0 ? round2((profitTotal / netSalesExTax) * 100) : 0,
        unitsSold,
        ticketsCount,
        avgTicket: ticketsCount > 0 ? round2(billedTotal / ticketsCount) : 0,
        avgUnitsPerTicket: ticketsCount > 0 ? round2(unitsSold / ticketsCount) : 0,
        cashCollected,
        purchasesTotal,
        purchasesCount,
        cashPurchasesTotal,
        cashOutflows,
        totalOutflows: round2(purchasesTotal + cashOutflows),
        matchedSales,
        byProduct,
        byCategory,
        byPayment,
      };
    };

    const current = evaluatePeriod(dateWindow.start.getTime(), dateWindow.end.getTime());
    const previous = evaluatePeriod(dateWindow.prevStart.getTime(), dateWindow.prevEnd.getTime());

    // Serie temporal P&L (hora / día / mes)
    const bucketsMap = new Map<string, TimeSeriesPoint>();
    const monthNames = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

    if (dateWindow.granularity === 'hour') {
      for (let h = 6; h <= 21; h++) {
        const key = String(h).padStart(2, '0');
        bucketsMap.set(key, { bucket: key, label: `${key}:00`, revenue: 0, cost: 0, profit: 0, tickets: 0 });
      }
    } else if (dateWindow.granularity === 'month') {
      for (let m = 0; m < 12; m++) {
        const key = String(m).padStart(2, '0');
        bucketsMap.set(key, { bucket: key, label: monthNames[m], revenue: 0, cost: 0, profit: 0, tickets: 0 });
      }
    } else {
      const cursor = new Date(dateWindow.start);
      while (cursor < dateWindow.end) {
        const key = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`;
        const label = `${cursor.getDate()} ${monthNames[cursor.getMonth()]}`;
        bucketsMap.set(key, { bucket: key, label, revenue: 0, cost: 0, profit: 0, tickets: 0 });
        cursor.setDate(cursor.getDate() + 1);
      }
    }

    for (const sale of current.matchedSales) {
      const d = new Date(sale.created_at);
      const key =
        dateWindow.granularity === 'hour'
          ? String(d.getHours()).padStart(2, '0')
          : dateWindow.granularity === 'month'
            ? String(d.getMonth()).padStart(2, '0')
            : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

      if (!bucketsMap.has(key)) {
        bucketsMap.set(key, {
          bucket: key,
          label: dateWindow.granularity === 'hour' ? `${key}:00` : key,
          revenue: 0,
          cost: 0,
          profit: 0,
          tickets: 0,
        });
      }
      const b = bucketsMap.get(key)!;
      const items = itemsBySaleId.get(sale.id) ?? [];
      let contributed = false;
      for (const it of items) {
        if (!matchesProductFilter(it.product_id, it.description)) continue;
        const effQty = filters.includeVoidedAndReturns
          ? it.quantity
          : Math.max(0, round3(it.quantity - it.returned_quantity));
        if (effQty <= 0) continue;
        const ratio = it.quantity > 0 ? effQty / it.quantity : 0;
        const net = round2(it.subtotal * ratio);
        const cost = round2(it.cost_total * ratio);
        b.revenue = round2(b.revenue + net);
        b.cost = round2(b.cost + cost);
        b.profit = round2(b.profit + (net - cost));
        contributed = true;
      }
      if (contributed) b.tickets += 1;
    }

    const timeSeries = [...bucketsMap.values()].sort((a, b) => a.bucket.localeCompare(b.bucket));

    // Categorías ordenadas por ingresos
    const categorySeries: CategoryBreakdownPoint[] = [...current.byCategory.entries()]
      .map(([id, v]) => ({
        id,
        name: v.name,
        revenue: v.revenue,
        profit: v.profit,
        marginPct: v.revenue > 0 ? round2((v.profit / v.revenue) * 100) : 0,
        units: v.units,
      }))
      .sort((a, b) => b.revenue - a.revenue);

    // Donut de métodos de pago
    const payTotal = [...current.byPayment.values()].reduce((a, b) => a + b, 0);
    const paymentSeries: PaymentBreakdownPoint[] = [...current.byPayment.entries()]
      .filter(([, amt]) => amt > 0)
      .map(([method, amount]) => ({
        method,
        label: PAYMENT_META[method]?.label ?? method,
        amount,
        sharePct: payTotal > 0 ? (amount / payTotal) * 100 : 0,
        color: PAYMENT_META[method]?.color ?? '#64748b',
      }))
      .sort((a, b) => b.amount - a.amount);

    // Salud de inventario y valorización filtrada por categoría / búsqueda
    let inventoryCostValue = 0;
    let inventoryRetailValue = 0;
    let activeSkusCount = 0;
    let totalPhysicalUnits = 0;
    let healthySkus = 0;
    let lowStockSkus = 0;
    let outOfStockSkus = 0;

    const filteredCatalogProducts = catalog.products.filter(
      (p) => p.active && matchesProductFilter(p.id, p.name),
    );

    const urgentReorderRows: Array<{
      productId: string;
      sku: string;
      name: string;
      categoryName: string;
      stock: number;
      minStock: number;
      suggestedOrder: number;
      cost: number;
      supplierName: string;
      isOut: boolean;
    }> = [];

    for (const p of filteredCatalogProducts) {
      activeSkusCount++;
      if (p.is_kit) continue;
      const safeStock = Math.max(0, p.stock);
      totalPhysicalUnits = round3(totalPhysicalUnits + safeStock);
      inventoryCostValue = round2(inventoryCostValue + safeStock * p.cost);
      inventoryRetailValue = round2(inventoryRetailValue + safeStock * p.price);

      if (p.stock <= 0) {
        outOfStockSkus++;
        urgentReorderRows.push({
          productId: p.id,
          sku: p.sku ?? '-',
          name: p.name,
          categoryName: p.category_id ? (categoryById.get(p.category_id) ?? 'Sin categoría') : 'Sin categoría',
          stock: p.stock,
          minStock: p.min_stock,
          suggestedOrder: Math.max(p.reorder_qty || 10, p.min_stock),
          cost: p.cost,
          supplierName: p.preferred_supplier_id ? (supplierById.get(p.preferred_supplier_id) ?? 'Sin proveedor') : 'Sin proveedor',
          isOut: true,
        });
      } else if (p.min_stock > 0 && p.stock <= p.min_stock) {
        lowStockSkus++;
        urgentReorderRows.push({
          productId: p.id,
          sku: p.sku ?? '-',
          name: p.name,
          categoryName: p.category_id ? (categoryById.get(p.category_id) ?? 'Sin categoría') : 'Sin categoría',
          stock: p.stock,
          minStock: p.min_stock,
          suggestedOrder: Math.max(p.reorder_qty, round3(p.min_stock - p.stock)),
          cost: p.cost,
          supplierName: p.preferred_supplier_id ? (supplierById.get(p.preferred_supplier_id) ?? 'Sin proveedor') : 'Sin proveedor',
          isOut: false,
        });
      } else {
        healthySkus++;
      }
    }

    urgentReorderRows.sort((a, b) => Number(b.isOut) - Number(a.isOut) || a.stock - b.stock);

    // Cuentas por cobrar globales activas/vencidas
    const todayStr = toLocalDayKey(new Date());
    let receivablesActive = 0;
    let receivablesOverdue = 0;
    let overdueInvoicesCount = 0;
    for (const s of dataset.sales) {
      if (s.status === 'voided' || s.balance_due <= 0) continue;
      if (filters.registerId !== 'all' && s.register_id !== filters.registerId) continue;
      receivablesActive = round2(receivablesActive + s.balance_due);
      if (s.due_date && s.due_date < todayStr) {
        receivablesOverdue = round2(receivablesOverdue + s.balance_due);
        overdueInvoicesCount++;
      }
    }

    // Ranking Top Productos
    const topProducts = [...current.byProduct.values()]
      .map((row) => {
        const prod = productById.get(row.productId);
        return {
          productId: row.productId,
          sku: prod?.sku ?? '-',
          name: prod?.name ?? 'Producto',
          categoryName: prod?.category_id ? (categoryById.get(prod.category_id) ?? 'Sin categoría') : 'Sin categoría',
          units: row.units,
          revenue: row.revenue,
          billed: row.billed,
          profit: row.profit,
          marginPct: row.revenue > 0 ? round2((row.profit / row.revenue) * 100) : 0,
          stock: prod?.is_kit ? -1 : (prod?.stock ?? 0),
          isKit: prod?.is_kit ?? false,
        };
      })
      .sort((a, b) =>
        topRankBy === 'profit'
          ? b.profit - a.profit
          : topRankBy === 'units'
            ? b.units - a.units
            : b.billed - a.billed,
      );

    // Productos estancados (sin ventas en 30/60/90 días)
    const lastSaleByProduct = new Map<string, string>();
    for (const s of dataset.sales) {
      if (s.status === 'voided') continue;
      const items = itemsBySaleId.get(s.id) ?? [];
      for (const it of items) {
        const prev = lastSaleByProduct.get(it.product_id);
        if (!prev || s.created_at > prev) lastSaleByProduct.set(it.product_id, s.created_at);
      }
    }

    const cutoffMs = Date.now() - Number(stagnantDays) * 86_400_000;
    const stagnantProducts = filteredCatalogProducts
      .filter((p) => {
        if (p.is_kit || p.stock <= 0) return false;
        const lastIso = lastSaleByProduct.get(p.id);
        if (!lastIso) return true;
        return new Date(lastIso).getTime() < cutoffMs;
      })
      .map((p) => {
        const lastIso = lastSaleByProduct.get(p.id) ?? null;
        const daysIdle = lastIso
          ? Math.floor((Date.now() - new Date(lastIso).getTime()) / 86_400_000)
          : Math.floor((Date.now() - new Date(p.created_at).getTime()) / 86_400_000);
        return {
          productId: p.id,
          sku: p.sku ?? '-',
          name: p.name,
          categoryName: p.category_id ? (categoryById.get(p.category_id) ?? 'Sin categoría') : 'Sin categoría',
          stock: p.stock,
          tiedCapital: round2(p.stock * p.cost),
          lastSaleAt: lastIso,
          daysIdle,
        };
      })
      .sort((a, b) => b.tiedCapital - a.tiedCapital);

    return {
      current,
      previous,
      deltas: {
        billed: pctChange(current.billedTotal, previous.billedTotal),
        profit: pctChange(current.profitTotal, previous.profitTotal),
        tickets: pctChange(current.ticketsCount, previous.ticketsCount),
        cashCollected: pctChange(current.cashCollected, previous.cashCollected),
        outflows: pctChange(current.totalOutflows, previous.totalOutflows),
      },
      timeSeries,
      categorySeries,
      paymentSeries,
      payTotal,
      inventoryCostValue,
      inventoryRetailValue,
      activeSkusCount,
      totalPhysicalUnits,
      healthySkus,
      lowStockSkus,
      outOfStockSkus,
      receivablesActive,
      receivablesOverdue,
      overdueInvoicesCount,
      topProducts,
      urgentReorderRows,
      stagnantProducts,
    };
  }, [
    dataset,
    filters,
    dateWindow,
    catalog.products,
    productById,
    categoryById,
    supplierById,
    customerById,
    itemsBySaleId,
    paymentsBySaleId,
    searchIndex,
    topRankBy,
    stagnantDays,
  ]);

  const effectiveGoal = useMemo(() => {
    if (customGoal > 0) return customGoal;
    if (analytics.previous.billedTotal > 0) return round2(analytics.previous.billedTotal * 1.15);
    return 25000;
  }, [customGoal, analytics.previous.billedTotal]);

  // Desglose de ventas facturadas: efectivo vs. tarjeta / transferencia
  const salesSplit = useMemo(() => {
    const cash = round2(analytics.current.byPayment.get('cash') ?? 0);
    return { cash, other: round2(Math.max(0, analytics.current.billedTotal - cash)) };
  }, [analytics.current.byPayment, analytics.current.billedTotal]);

  // Flujo neto del período: ingresos cobrados por ventas menos compras y egresos
  // Balance Operativo: cobrado − compras pagadas desde caja − retiros (las compras fuera de caja no restan)
  const operatingBalance = round2(
    analytics.current.cashCollected - analytics.current.cashPurchasesTotal - analytics.current.cashOutflows,
  );

  const stagnantTotals = useMemo(
    () => ({
      count: analytics.stagnantProducts.length,
      capital: round2(analytics.stagnantProducts.reduce((acc, p) => acc + p.tiedCapital, 0)),
    }),
    [analytics.stagnantProducts],
  );

  const handleUpdateGoal = (next: number) => {
    setCustomGoal(next);
    localStorage.setItem(GOAL_STORAGE_KEY, String(next));
    notify(`Meta del período actualizada a ${formatMoney(next)}.`, 'ok');
  };

  const openProductDrawer = useCallback(
    (productId: string) => {
      if (!searchIndex.getById(productId)) return;
      setProductModalId(productId);
    },
    [searchIndex],
  );

  const productModalItem = productModalId ? (searchIndex.getById(productModalId) ?? null) : null;
  const productModalPerf = productModalId ? analytics.current.byProduct.get(productModalId) : undefined;

  const openSaleDrawer = useCallback(
    async (saleId: string) => {
      try {
        const doc = await fetchSaleDocument(saleId);
        setDrawerSelection({ kind: 'sale', doc });
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), 'danger');
      }
    },
    [notify],
  );

  const openCustomerDrawer = useCallback(
    (customerId: string) => {
      const cust = customerById.get(customerId);
      if (!cust) return;
      const creditSales = dataset.sales.filter((s) => s.customer_id === customerId && s.is_credit);
      setDrawerSelection({ kind: 'customer', customer: cust, creditSales });
    },
    [customerById, dataset.sales],
  );

  // Sugerencias del buscador superior: productos (como el POS) y folios de venta
  const dashboardSuggestions = useMemo<AutocompleteSuggestion[]>(() => {
    const q = filters.searchQuery.trim();
    if (!q) return [];
    const out: AutocompleteSuggestion[] = [];
    const folio = Number(q.replace('#', ''));
    if (Number.isInteger(folio) && folio > 0) {
      const sale = dataset.sales.find((s) => s.folio === folio);
      if (sale) {
        out.push({
          key: `s:${sale.id}`,
          label: `Venta #${String(sale.folio).padStart(5, '0')}`,
          sublabel: new Date(sale.created_at).toLocaleString('es-NI'),
          meta: formatMoney(sale.total),
          icon: <Receipt size={15} />,
        });
      }
    }
    for (const item of searchIndex.search(q, 8).results) {
      out.push({
        key: `p:${item.product.id}`,
        label: item.product.name,
        sublabel: [item.product.sku, item.categoryName, item.brandName].filter(Boolean).join(' · '),
        meta: formatMoney(item.product.price),
        icon: <Package size={15} />,
      });
    }
    return out.slice(0, 8);
  }, [filters.searchQuery, dataset.sales, searchIndex]);

  const handleInstantSearchEnter = (q: string) => {
    const hit = searchIndex.findByBarcode(q);
    if (hit) {
      openProductDrawer(hit.item.product.id);
      return;
    }
    const cleanFolio = Number(q.replace('#', ''));
    if (Number.isInteger(cleanFolio) && cleanFolio > 0) {
      const matchedSale = dataset.sales.find((s) => s.folio === cleanFolio);
      if (matchedSale) {
        void openSaleDrawer(matchedSale.id);
      }
    }
  };

  const handleExportActiveTableCsv = () => {
    if (opsTab === 'top_products') {
      type TopCols = ExportColumn<(typeof analytics.topProducts)[number]>[];
      const cols: TopCols = [
        { header: 'SKU', value: (r) => r.sku },
        { header: 'Producto', value: (r) => r.name },
        { header: 'Categoría', value: (r) => r.categoryName },
        { header: 'Unidades vendidas', value: (r) => r.units },
        { header: 'Ingresos (C$)', value: (r) => r.billed },
        ...(canViewCost
          ? ([
              { header: 'Utilidad (C$)', value: (r) => r.profit },
              { header: 'Margen %', value: (r) => r.marginPct },
            ] as TopCols)
          : []),
        { header: 'Stock actual', value: (r) => (r.isKit ? 'KIT' : r.stock) },
      ];
      exportToCsv('dashboard-top-productos', cols, analytics.topProducts);
    } else if (opsTab === 'reorder') {
      const cols: ExportColumn<(typeof analytics.urgentReorderRows)[number]>[] = [
        { header: 'SKU', value: (r) => r.sku },
        { header: 'Producto', value: (r) => r.name },
        { header: 'Categoría', value: (r) => r.categoryName },
        { header: 'Stock actual', value: (r) => r.stock },
        { header: 'Stock mínimo', value: (r) => r.minStock },
        { header: 'Pedido sugerido', value: (r) => r.suggestedOrder },
        { header: 'Último costo (C$)', value: (r) => (canViewCost ? r.cost : '') },
        { header: 'Proveedor', value: (r) => r.supplierName },
      ];
      exportToCsv('dashboard-reposicion-urgente', cols, filteredReorderRows);
    } else if (opsTab === 'stagnant') {
      const cols: ExportColumn<(typeof analytics.stagnantProducts)[number]>[] = [
        { header: 'SKU', value: (r) => r.sku },
        { header: 'Producto', value: (r) => r.name },
        { header: 'Categoría', value: (r) => r.categoryName },
        { header: 'Stock actual', value: (r) => r.stock },
        { header: 'Capital inmovilizado (C$)', value: (r) => (canViewCost ? r.tiedCapital : '') },
        { header: 'Días sin venta', value: (r) => r.daysIdle },
      ];
      exportToCsv(`dashboard-baja-rotacion-${stagnantDays}d`, cols, analytics.stagnantProducts);
    } else {
      const cols: ExportColumn<SaleRow>[] = [
        { header: 'Folio', value: (r) => `#${String(r.folio).padStart(6, '0')}` },
        { header: 'Fecha y hora', value: (r) => new Date(r.created_at).toLocaleString('es-NI') },
        { header: 'Cliente', value: (r) => (r.customer_id ? customerById.get(r.customer_id)?.name : 'Consumidor final') },
        { header: 'Cajero', value: (r) => profileById.get(r.user_id) ?? 'Operador' },
        { header: 'Estado', value: (r) => r.status },
        { header: 'Total (C$)', value: (r) => r.total },
      ];
      exportToCsv('dashboard-actividad-reciente', cols, analytics.current.matchedSales.slice(0, 80));
    }
  };

  const filteredReorderRows = useMemo(() => {
    if (reorderSubFilter === 'out') return analytics.urgentReorderRows.filter((r) => r.isOut);
    if (reorderSubFilter === 'low') return analytics.urgentReorderRows.filter((r) => !r.isOut);
    return analytics.urgentReorderRows;
  }, [analytics.urgentReorderRows, reorderSubFilter]);

  if (!ctx) return null;

  return (
    <div className="min-h-screen pb-10">
      {/* Barra Global Sticky de Filtros Dinámicos */}
      <FilterBar
        filters={filters}
        onChange={updateFilters}
        onReset={resetFilters}
        activeFilterCount={activeFilterCount}
        categories={catalog.categories}
        brands={catalog.brands}
        registers={ctx.registers}
        sellers={dataset.profiles}
        branchName={ctx.branch.name}
        onSearchEnter={handleInstantSearchEnter}
        searchSuggestions={dashboardSuggestions}
        onSelectSuggestion={(s) => {
          if (s.key.startsWith('p:')) openProductDrawer(s.key.slice(2));
          else if (s.key.startsWith('s:')) void openSaleDrawer(s.key.slice(2));
          updateFilters({ searchQuery: '' });
        }}
      />

      <div className="mx-auto max-w-[1440px] space-y-6 px-4 pt-5 lg:px-6">
        {/* Encabezado ejecutivo con acciones rápidas */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight sm:text-2xl">
              Centro Ejecutivo y Operativo · {ctx.branch.name}
            </h1>
            <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
              Rentabilidad en tiempo real, flujo de efectivo, salud de inventario e inteligencia de reposición
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {ctx.isLocalMode && dataset.sales.length < 10 && (
              <button
                type="button"
                disabled={seeding}
                className="btn text-xs"
                onClick={async () => {
                  setSeeding(true);
                  try {
                    await seedDemoOperationsHistory();
                    await Promise.all([refreshCatalog(), refreshCustomers(), loadDataset()]);
                    notify('Historial operativo [DEMO] cargado para pruebas analíticas.', 'ok');
                  } finally {
                    setSeeding(false);
                  }
                }}
              >
                <Database size={14} />
                {seeding ? 'Generando...' : 'Cargar historial analítico [DEMO]'}
              </button>
            )}

            <button
              type="button"
              className="btn text-xs"
              onClick={() => void loadDataset()}
              disabled={loading}
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              <span>Actualizar</span>
            </button>

            <button
              type="button"
              className="btn btn-charge text-xs"
              onClick={() => navigate('/pos')}
            >
              <ShoppingCart size={14} />
              <span>Ir al Punto de Venta</span>
            </button>
          </div>
        </div>

        {/* BLOQUE A: KPIs financieros principales (4 tarjetas) */}
        <BentoGrid className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {/* 1. Ventas Facturadas: total con desglose Efectivo vs. Tarjeta / Transf. */}
          <BentoCard hero className="relative flex flex-col justify-between overflow-hidden p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold" style={{ color: 'var(--hero-muted)' }}>
                Ventas Facturadas
              </span>
              <div
                className="flex h-8 w-8 items-center justify-center rounded-lg"
                style={{ backgroundColor: 'rgba(255,255,255,0.1)', color: '#34d399' }}
              >
                <DollarSign size={16} />
              </div>
            </div>

            <div className="my-3 flex items-end justify-between gap-2">
              <div className="text-[30px] leading-none font-bold tracking-tight">
                <AnimatedCounter value={analytics.current.billedTotal} format="currency" />
              </div>
              <MiniSparkline data={analytics.timeSeries} color="#34d399" />
            </div>

            <div
              className="grid grid-cols-2 gap-2 border-t pt-3 text-sm font-semibold tabular-nums"
              style={{ borderColor: 'rgba(255,255,255,0.1)' }}
            >
              <div>
                <div style={{ color: 'var(--hero-muted)' }}>Efectivo</div>
                <div className="text-white">{formatMoney(salesSplit.cash)}</div>
              </div>
              <div className="text-right">
                <div style={{ color: 'var(--hero-muted)' }}>Tarjeta / Transf.</div>
                <div className="text-white">{formatMoney(salesSplit.other)}</div>
              </div>
            </div>
          </BentoCard>

          {/* 2. Utilidad Bruta con margen % */}
          {canViewCost && <BentoCard className="flex flex-col justify-between p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Utilidad Bruta
              </span>
              <TrendingUp size={17} style={{ color: 'var(--brand-emerald)' }} />
            </div>

            <div className="my-3 text-[30px] leading-none font-bold tracking-tight">
              <AnimatedCounter value={analytics.current.profitTotal} format="currency" />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span
                className="rounded-full px-3 py-1 text-sm font-bold tabular-nums"
                style={{ backgroundColor: 'var(--ok-bg)', color: 'var(--ok-ink)' }}
              >
                <AnimatedCounter value={analytics.current.marginPct} format="percent" decimals={1} /> margen
              </span>
              {filters.comparePrevious && <DeltaBadge deltaPct={analytics.deltas.profit} />}
            </div>
          </BentoCard>}

          {/* 3. Balance Operativo (Flujo Neto): cobrado por ventas − compras y egresos */}
          <BentoCard
            className="flex flex-col justify-between p-5"
            style={{ borderColor: operatingBalance >= 0 ? 'var(--ok-border)' : 'var(--danger-border)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Balance Operativo
              </span>
              <Wallet size={17} style={{ color: operatingBalance >= 0 ? 'var(--ok-ink)' : 'var(--danger-ink)' }} />
            </div>

            <div
              className="my-3 text-[30px] leading-none font-bold tracking-tight"
              style={{ color: operatingBalance >= 0 ? 'var(--ok-ink)' : 'var(--danger-ink)' }}
            >
              {operatingBalance > 0 ? '+' : ''}
              <AnimatedCounter value={operatingBalance} format="currency" />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span
                className="rounded-full px-3 py-1 text-sm font-bold"
                style={{
                  backgroundColor: operatingBalance >= 0 ? 'var(--ok-bg)' : 'var(--danger-bg)',
                  color: operatingBalance >= 0 ? 'var(--ok-ink)' : 'var(--danger-ink)',
                }}
              >
                {operatingBalance >= 0 ? 'Flujo positivo' : 'Flujo negativo'}
              </span>
            </div>
            {/* Desglose: de dónde sale el balance (cobrado − compras − retiros de caja) */}
            <div className="mt-3 space-y-0.5 text-xs font-semibold tabular-nums" style={{ color: 'var(--ink-muted)' }}>
              <div className="flex justify-between gap-2">
                <span>Cobrado en ventas</span>
                <span style={{ color: 'var(--ok-ink)' }}>+{formatMoney(analytics.current.cashCollected)}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Compras pagadas desde caja</span>
                <span style={{ color: 'var(--danger-ink)' }}>−{formatMoney(analytics.current.cashPurchasesTotal)}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Retiros de caja</span>
                <span style={{ color: 'var(--danger-ink)' }}>−{formatMoney(analytics.current.cashOutflows)}</span>
              </div>
              {analytics.current.purchasesTotal > analytics.current.cashPurchasesTotal && (
                <div className="flex justify-between gap-2 font-medium">
                  <span>Compras fuera de caja (no restan)</span>
                  <span>{formatMoney(round2(analytics.current.purchasesTotal - analytics.current.cashPurchasesTotal))}</span>
                </div>
              )}
            </div>
          </BentoCard>

          {/* 4. Inventario Estancado: capital al costo sin movimiento reciente */}
          <BentoCard
            className="flex flex-col justify-between p-5"
            onClick={() => {
              setOpsTab('stagnant');
              tablesSectionRef.current?.scrollIntoView({ behavior: 'smooth' });
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Inventario Estancado
              </span>
              <Clock size={17} style={{ color: 'var(--brand-amber)' }} />
            </div>

            <div className="my-3 text-[30px] leading-none font-bold tracking-tight">
              <AnimatedCounter value={stagnantTotals.capital} format="currency" />
            </div>

            <div className="flex items-center justify-between gap-2 text-sm font-semibold">
              <span style={{ color: 'var(--ink)' }}>
                {stagnantTotals.count} producto(s) · +{stagnantDays} días
              </span>
              <span className="inline-flex items-center gap-0.5" style={{ color: 'var(--ink-muted)' }}>
                Ver <ArrowUpRight size={13} />
              </span>
            </div>
          </BentoCard>
        </BentoGrid>

        {/* BLOQUE B: Inventario y compras (4 tarjetas) */}
        <BentoGrid className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {/* 5. Capital en Inventario */}
          <BentoCard className="flex flex-col justify-between p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Capital en Inventario
              </span>
              <Boxes size={17} style={{ color: 'var(--ink-subtle)' }} />
            </div>
            <div className="mt-3 text-2xl font-bold tracking-tight">
              {canViewCost ? <AnimatedCounter value={analytics.inventoryCostValue} format="currency" /> : '—'}
            </div>
          </BentoCard>

          {/* 6. Catálogo y Unidades */}
          <BentoCard className="flex flex-col justify-between p-5" onClick={() => navigate('/products')}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Catálogo y Unidades
              </span>
              <Layers size={17} style={{ color: 'var(--brand-indigo)' }} />
            </div>
            <div className="mt-3 flex items-end justify-between gap-2">
              <div>
                <div className="text-2xl font-bold tracking-tight">
                  <AnimatedCounter value={analytics.activeSkusCount} format="integer" suffix=" SKUs" />
                </div>
                <div className="mt-1 text-sm font-semibold tabular-nums" style={{ color: 'var(--ink)' }}>
                  {formatQty(analytics.totalPhysicalUnits)} unidades
                </div>
              </div>
              <span className="inline-flex items-center gap-0.5 text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Catálogo <ArrowUpRight size={13} />
              </span>
            </div>
          </BentoCard>

          {/* 7. Reposición Crítica (destacada cuando hay alertas) */}
          {(() => {
            const alerts = analytics.lowStockSkus + analytics.outOfStockSkus;
            const tone = analytics.outOfStockSkus > 0 ? 'danger' : alerts > 0 ? 'warn' : 'ok';
            return (
              <BentoCard
                className="flex flex-col justify-between p-5"
                style={
                  tone === 'ok'
                    ? undefined
                    : { borderColor: `var(--${tone}-border)`, borderWidth: 2, backgroundColor: `var(--${tone}-bg)` }
                }
                onClick={() => {
                  setOpsTab('reorder');
                  tablesSectionRef.current?.scrollIntoView({ behavior: 'smooth' });
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="text-sm font-semibold"
                    style={{ color: tone === 'ok' ? 'var(--ink-muted)' : `var(--${tone}-ink)` }}
                  >
                    Reposición Crítica
                  </span>
                  <AlertTriangle
                    size={17}
                    style={{ color: tone === 'ok' ? 'var(--brand-emerald)' : `var(--${tone}-ink)` }}
                  />
                </div>
                <div className="mt-3 flex items-end justify-between gap-2">
                  <div
                    className="text-2xl font-bold tracking-tight"
                    style={{ color: tone === 'ok' ? 'var(--ink)' : `var(--${tone}-ink)` }}
                  >
                    <AnimatedCounter value={alerts} format="integer" suffix=" alertas" />
                  </div>
                  {alerts > 0 && (
                    <span className="text-sm font-bold tabular-nums">
                      <span style={{ color: 'var(--warn-ink)' }}>{analytics.lowStockSkus} bajo</span>
                      {' · '}
                      <span style={{ color: 'var(--danger-ink)' }}>{analytics.outOfStockSkus} agot.</span>
                    </span>
                  )}
                </div>
              </BentoCard>
            );
          })()}

          {/* 8. Compras y Egresos del período */}
          <BentoCard className="flex flex-col justify-between p-5" onClick={() => navigate('/purchases')}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Compras y Egresos
              </span>
              <Truck size={17} style={{ color: 'var(--brand-rose)' }} />
            </div>
            <div className="mt-3 flex items-end justify-between gap-2">
              <div className="text-2xl font-bold tracking-tight">
                <AnimatedCounter value={analytics.current.totalOutflows} format="currency" />
              </div>
              <span className="inline-flex items-center gap-0.5 text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Registrar <ArrowUpRight size={13} />
              </span>
            </div>
          </BentoCard>
        </BentoGrid>

        {/* BLOQUE C: Analítica Visual Interactiva (Recharts Bento Grid) */}
        <BentoGrid className="grid gap-4 lg:grid-cols-12">
          <BentoCard largeRadius className="p-5 lg:col-span-8">
            <ProfitLossChart
              showProfit={canViewCost}
              data={analytics.timeSeries}
              granularityLabel={dateWindow.granularityLabel}
            />
          </BentoCard>

          <BentoCard largeRadius className="p-5 lg:col-span-4">
            <SemiGaugeChart
              healthySkus={analytics.healthySkus}
              lowSkus={analytics.lowStockSkus}
              outSkus={analytics.outOfStockSkus}
              periodSalesTotal={analytics.current.billedTotal}
              periodGoal={effectiveGoal}
              onUpdateGoal={handleUpdateGoal}
            />
          </BentoCard>

          <BentoCard largeRadius className="p-5 lg:col-span-7">
            <CategoryPerformanceChart
              showProfit={canViewCost}
              data={analytics.categorySeries}
              onSelectCategory={(categoryId) => {
                const already = filters.categoryIds.length === 1 && filters.categoryIds[0] === categoryId;
                updateFilters({ categoryIds: already ? [] : [categoryId] });
              }}
            />
          </BentoCard>

          <BentoCard largeRadius className="p-5 lg:col-span-5">
            <PaymentDonutChart
              data={analytics.paymentSeries}
              totalAmount={analytics.payTotal}
            />
          </BentoCard>

        </BentoGrid>

        {/* BLOQUE D: Tablas Operativas e Inteligencia de Negocio */}
        <div ref={tablesSectionRef}>
          <BentoCard largeRadius className="overflow-hidden">
            <div
              className="flex flex-wrap items-center justify-between gap-3 border-b p-4 lg:px-5"
              style={{ borderColor: 'var(--border)' }}
            >
              <PillTabs
                layoutId="dash-ops-table-tabs"
                value={opsTab}
                onChange={setOpsTab}
                options={[
                  {
                    value: 'top_products',
                    label: 'Top Productos y Rentabilidad',
                    icon: <TrendingUp size={13} />,
                    count: analytics.topProducts.length,
                  },
                  {
                    value: 'reorder',
                    label: 'Reposición Urgente',
                    icon: <AlertTriangle size={13} />,
                    count: analytics.urgentReorderRows.length,
                  },
                  {
                    value: 'stagnant',
                    label: 'Productos Estancados',
                    icon: <Clock size={13} />,
                    count: analytics.stagnantProducts.length,
                  },
                  {
                    value: 'recent_activity',
                    label: 'Actividad Reciente',
                    icon: <Activity size={13} />,
                    count: analytics.current.matchedSales.length,
                  },
                ]}
              />

              <div className="flex flex-wrap items-center gap-2">
                {opsTab === 'top_products' && (
                  <PillTabs
                    layoutId="dash-top-sub"
                    size="sm"
                    value={topRankBy}
                    onChange={setTopRankBy}
                    options={[
                      { value: 'revenue', label: 'Más Ingresos' },
                      ...(canViewCost ? [{ value: 'profit' as const, label: 'Más Utilidad' }] : []),
                      { value: 'units', label: 'Más Unidades' },
                    ]}
                  />
                )}

                {opsTab === 'reorder' && (
                  <PillTabs
                    layoutId="dash-reorder-sub"
                    size="sm"
                    value={reorderSubFilter}
                    onChange={setReorderSubFilter}
                    options={[
                      { value: 'all', label: 'Todos' },
                      { value: 'out', label: 'Agotados (0)' },
                      { value: 'low', label: 'Bajo mínimo' },
                    ]}
                  />
                )}

                {opsTab === 'stagnant' && (
                  <PillTabs
                    layoutId="dash-stagnant-sub"
                    size="sm"
                    value={stagnantDays}
                    onChange={setStagnantDays}
                    options={[
                      { value: '30', label: 'Sin venta 30d' },
                      { value: '60', label: 'Sin venta 60d' },
                      { value: '90', label: 'Sin venta 90d' },
                    ]}
                  />
                )}

                <button
                  type="button"
                  className="btn min-h-0 px-3 py-1.5 text-xs"
                  onClick={handleExportActiveTableCsv}
                >
                  <Download size={13} /> Exportar CSV
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              {/* 1. Top Productos Más Vendidos y Más Rentables */}
              {opsTab === 'top_products' &&
                (analytics.topProducts.length === 0 ? (
                  <div className="p-8 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
                    No se registran artículos vendidos bajo los filtros seleccionados.
                  </div>
                ) : (
                  <table className="data-table">
                    <thead>
                      <tr className="text-left">
                        <th>#</th>
                        <th>SKU</th>
                        <th>Producto</th>
                        <th>Categoría</th>
                        <th className="text-right">Unidades</th>
                        <th className="text-right">Ingresos</th>
                        {canViewCost && <th className="text-right">Utilidad</th>}
                        {canViewCost && <th className="text-right">Margen %</th>}
                        <th className="text-right">Stock actual</th>
                      </tr>
                    </thead>
                    <tbody>
                      {analytics.topProducts.slice(0, 20).map((row, idx) => (
                        <tr
                          key={row.productId}
                          className="cursor-pointer"
                          onClick={() => openProductDrawer(row.productId)}
                        >
                          <td className="font-semibold tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                            {idx + 1}
                          </td>
                          <td className="font-mono text-xs">{row.sku}</td>
                          <td className="font-semibold">{row.name}</td>
                          <td style={{ color: 'var(--ink-muted)' }}>{row.categoryName}</td>
                          <td className="text-right font-medium tabular-nums">{formatQty(row.units)}</td>
                          <td className="text-right font-semibold tabular-nums">{formatMoney(row.billed)}</td>
                          {canViewCost && <td
                            className="text-right font-semibold tabular-nums"
                            style={{ color: 'var(--ok-ink)' }}
                          >
                            {formatMoney(row.profit)}
                          </td>}
                          {canViewCost && <td className="text-right tabular-nums">
                            <span
                              className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                              style={{ backgroundColor: 'var(--ok-bg)', color: 'var(--ok-ink)' }}
                            >
                              {row.marginPct.toFixed(1)}%
                            </span>
                          </td>}
                          <td className="text-right font-medium tabular-nums">
                            {row.isKit ? 'Kit' : formatQty(row.stock)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ))}

              {/* 2. Monitor de Reposición Urgente */}
              {opsTab === 'reorder' &&
                (filteredReorderRows.length === 0 ? (
                  <div className="p-8 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Inventario saludable: ningún artículo requiere reposición urgente con los filtros actuales.
                  </div>
                ) : (
                  <table className="data-table">
                    <thead>
                      <tr className="text-left">
                        <th>Estado</th>
                        <th>SKU</th>
                        <th>Producto</th>
                        <th>Proveedor habitual</th>
                        <th className="text-right">Stock actual</th>
                        <th className="text-right">Stock mín.</th>
                        <th className="text-right">Último costo</th>
                        <th className="text-right">Inversión sugerida</th>
                        <th className="text-right">Acción rápida</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredReorderRows.map((row) => (
                        <tr
                          key={row.productId}
                          className="cursor-pointer"
                          onClick={() => openProductDrawer(row.productId)}
                        >
                          <td>
                            <span
                              className="rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                              style={{
                                backgroundColor: row.isOut ? 'var(--danger-bg)' : 'var(--warn-bg)',
                                borderColor: row.isOut ? 'var(--danger-border)' : 'var(--warn-border)',
                                color: row.isOut ? 'var(--danger-ink)' : 'var(--warn-ink)',
                              }}
                            >
                              {row.isOut ? 'Agotado (0)' : 'Bajo mínimo'}
                            </span>
                          </td>
                          <td className="font-mono text-xs">{row.sku}</td>
                          <td className="font-semibold">{row.name}</td>
                          <td style={{ color: 'var(--ink-muted)' }}>{row.supplierName}</td>
                          <td
                            className="text-right font-bold tabular-nums"
                            style={{ color: row.isOut ? 'var(--danger-ink)' : 'var(--warn-ink)' }}
                          >
                            {formatQty(row.stock)}
                          </td>
                          <td className="text-right tabular-nums">{formatQty(row.minStock)}</td>
                          <td className="text-right tabular-nums">{canViewCost ? formatMoney(row.cost) : '—'}</td>
                          <td className="text-right font-semibold tabular-nums">
                            {canViewCost && formatMoney(row.suggestedOrder * row.cost)} ({formatQty(row.suggestedOrder)} u.)
                          </td>
                          <td
                            className="text-right"
                            onClick={(e) => {
                              e.stopPropagation();
                            }}
                          >
                            <button
                              type="button"
                              className="btn min-h-0 px-2.5 py-1 text-xs"
                              onClick={() => navigate('/purchases')}
                            >
                              <Truck size={12} /> Comprar
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ))}

              {/* 3. Productos Estancados (Baja Rotación) */}
              {opsTab === 'stagnant' &&
                (analytics.stagnantProducts.length === 0 ? (
                  <div className="p-8 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Sin artículos estancados para el umbral de {stagnantDays} días.
                  </div>
                ) : (
                  <table className="data-table">
                    <thead>
                      <tr className="text-left">
                        <th>SKU</th>
                        <th>Producto</th>
                        <th>Categoría</th>
                        <th className="text-right">Existencia actual</th>
                        <th className="text-right">Capital inmovilizado</th>
                        <th className="text-right">Días sin rotación</th>
                        <th>Última venta</th>
                      </tr>
                    </thead>
                    <tbody>
                      {analytics.stagnantProducts.slice(0, 30).map((row) => (
                        <tr
                          key={row.productId}
                          className="cursor-pointer"
                          onClick={() => openProductDrawer(row.productId)}
                        >
                          <td className="font-mono text-xs">{row.sku}</td>
                          <td className="font-semibold">{row.name}</td>
                          <td style={{ color: 'var(--ink-muted)' }}>{row.categoryName}</td>
                          <td className="text-right tabular-nums">{formatQty(row.stock)}</td>
                          <td className="text-right font-semibold tabular-nums">
                            {canViewCost ? formatMoney(row.tiedCapital) : '—'}
                          </td>
                          <td className="text-right font-semibold tabular-nums" style={{ color: 'var(--warn-ink)' }}>
                            {row.daysIdle} días
                          </td>
                          <td style={{ color: 'var(--ink-muted)' }}>
                            {row.lastSaleAt
                              ? new Date(row.lastSaleAt).toLocaleDateString('es-NI')
                              : 'Sin ventas registradas'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ))}

              {/* 4. Actividad Reciente (Últimas Ventas y Movimientos) */}
              {opsTab === 'recent_activity' &&
                (analytics.current.matchedSales.length === 0 ? (
                  <div className="p-8 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
                    No hay facturas emitidas en el período y filtros activos.
                  </div>
                ) : (
                  <table className="data-table">
                    <thead>
                      <tr className="text-left">
                        <th># Factura</th>
                        <th>Fecha y hora</th>
                        <th>Cliente</th>
                        <th>Cajero</th>
                        <th>Método de pago</th>
                        <th className="text-right">Total</th>
                        <th className="text-right">Comprobante</th>
                      </tr>
                    </thead>
                    <tbody>
                      {analytics.current.matchedSales.slice(0, 25).map((sale) => {
                        const cust = sale.customer_id ? customerById.get(sale.customer_id) : undefined;
                        const pays = paymentsBySaleId.get(sale.id) ?? [];
                        const paySummary =
                          pays.map((p) => PAYMENT_META[p.method]?.label ?? p.method).join(' + ') || 'Efectivo';

                        return (
                          <tr
                            key={sale.id}
                            className="cursor-pointer"
                            onClick={() => void openSaleDrawer(sale.id)}
                          >
                            <td className="font-semibold tabular-nums">
                              #{String(sale.folio).padStart(6, '0')}
                            </td>
                            <td className="whitespace-nowrap" style={{ color: 'var(--ink-muted)' }}>
                              {new Date(sale.created_at).toLocaleString('es-NI', {
                                month: 'short',
                                day: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </td>
                            <td
                              onClick={(e) => {
                                if (cust) {
                                  e.stopPropagation();
                                  openCustomerDrawer(cust.id);
                                }
                              }}
                            >
                              {cust ? (
                                <span className="font-medium underline-offset-2 hover:underline">
                                  {cust.name}
                                </span>
                              ) : (
                                <span style={{ color: 'var(--ink-muted)' }}>Consumidor final</span>
                              )}
                            </td>
                            <td>{profileById.get(sale.user_id) ?? 'Operador'}</td>
                            <td>
                              <span className="status-pill">{paySummary}</span>
                            </td>
                            <td className="text-right font-bold tabular-nums">
                              {formatMoney(sale.total)}
                            </td>
                            <td
                              className="text-right"
                              onClick={(e) => {
                                e.stopPropagation();
                                void openSaleDrawer(sale.id);
                              }}
                            >
                              <button type="button" className="btn min-h-0 px-2.5 py-1 text-xs">
                                <Eye size={13} /> Ver recibo
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ))}
            </div>
          </BentoCard>
        </div>
      </div>

      {/* Modal grande de producto: Ver producto, Editar producto y Comprar */}
      <ProductDetailModal
        item={productModalItem}
        supplierName={
          productModalItem?.product.preferred_supplier_id
            ? (supplierById.get(productModalItem.product.preferred_supplier_id) ?? null)
            : null
        }
        canEdit={hasPermission('catalog.edit')}
        canAdjust={hasPermission('inventory.adjust')}
        canViewCost={canViewCost}
        canSell={hasPermission('pos.sell')}
        onClose={() => setProductModalId(null)}
        onViewProduct={(item) => {
          setProductModalId(null);
          navigate('/products', { state: { viewProductId: item.product.id } });
        }}
        onEdit={(item) => {
          setProductModalId(null);
          setEditingProduct(item.product);
        }}
        onPurchase={
          hasPermission('purchases.manage')
            ? (item) => {
                setProductModalId(null);
                navigate('/purchases/new', { state: { prefillProductId: item.product.id } });
              }
            : undefined
        }
        onSell={(item) => {
          const ok = addProductToCart(item.product.id, null, 1);
          setProductModalId(null);
          if (ok) navigate('/pos');
        }}
        onAdjusted={async (message) => {
          await refreshCatalog();
          notify(message, 'ok');
        }}
        extraContent={
          <div className="grid gap-3 sm:grid-cols-3">
            {[
              { label: 'Unidades vendidas (período)', value: formatQty(productModalPerf?.units ?? 0) },
              { label: 'Ventas (período)', value: formatMoney(productModalPerf?.billed ?? productModalPerf?.revenue ?? 0) },
              ...(canViewCost ? [{ label: 'Ganancia (período)', value: formatMoney(productModalPerf?.profit ?? 0) }] : []),
            ].map((c) => (
              <div
                key={c.label}
                className="rounded-xl border p-3"
                style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}
              >
                <div className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--ink-muted)' }}>
                  {c.label}
                </div>
                <div className="mt-1 text-2xl font-bold tabular-nums">{c.value}</div>
              </div>
            ))}
          </div>
        }
      />

      <ProductFormModal
        open={Boolean(editingProduct)}
        branchId={ctx.branch.id}
        defaultTaxRate={ctx.branch.default_tax_rate}
        catalog={catalog}
        canEditCost={hasPermission('catalog.edit_cost') || hasPermission('catalog.edit')}
        editProduct={editingProduct}
        onClose={() => setEditingProduct(null)}
        onCatalogRefresh={refreshCatalog}
        onSaved={(product) => {
          setEditingProduct(null);
          notify(`Producto "${product.name}" actualizado.`, 'ok');
        }}
      />

      {/* Drawer lateral deslizable para Ventas y Clientes */}
      <DetailDrawer
        canViewCost={canViewCost}
        selection={drawerSelection}
        onClose={() => setDrawerSelection(null)}
        onReprintSale={(doc) => {
          void logClientAuditEvent(
            'sales.reprint',
            'sales',
            doc.sale.id,
            { folio: doc.sale.folio },
            selectedRegister?.id,
          );
          setDrawerSelection(null);
          openReceipt({ ...doc, isReprint: true }, false);
        }}
        onSellProduct={(productId) => {
          const ok = addProductToCart(productId, null, 1);
          setDrawerSelection(null);
          if (ok) navigate('/pos');
        }}
        onGoToPurchases={() => {
          setDrawerSelection(null);
          navigate('/purchases');
        }}
        onGoToCustomers={() => {
          setDrawerSelection(null);
          navigate('/customers');
        }}
        onOpenCustomerFromSale={(customerId) => openCustomerDrawer(customerId)}
      />
    </div>
  );
}
