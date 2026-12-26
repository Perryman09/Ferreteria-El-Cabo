import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Calendar,
  CalendarClock,
  Check,
  Eye,
  FileCheck2,
  FileDown,
  History,
  MessageCircle,
  Plus,
  PlusCircle,
  Printer,
  Receipt,
  Upload,
  RotateCcw,
  Search,
  Wallet,
  X,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { SaleDetailModal } from '@/components/SaleDetailModal';
import { ReturnDetailModal, type ReturnRecord } from '@/components/ReturnDetailModal';
import {
  downloadSaleInvoicePdf,
  shareSaleInvoiceWhatsApp,
  useSaleUnitResolver,
} from '@/components/ReceiptModal';
import { SalesImportModal } from '@/components/SalesImportModal';
import { ActionsMenu } from '@/components/ui/ActionsMenu';
import { AutocompleteSearch, type AutocompleteSuggestion } from '@/components/ui/AutocompleteSearch';
import { DateRangeFilter } from '@/components/ui/DateRangeFilter';
import { makeDateRange, resolveDateRange, type DateRangeValue } from '@/lib/dateRange';
import { DenominationGrid, countsToBreakdown, emptyDenominationCounts } from '@/components/DenominationGrid';
import { useApp } from '@/context/AppContext';
import { breakdownTotal, planChange } from '@/lib/coinChange';
import { formatMoney, formatQty, round2 } from '@/lib/money';
import {
  fetchSaleDocument,
  fetchSalesHistoryBundle,
  logClientAuditEvent,
  processSaleReturn,
  updateSaleDate,
  type SalesHistoryBundle,
} from '@/services/posBackend';
import type { PaymentMethod, SaleItemRow, SalePaymentRow } from '@/types/database';
import type { SaleDocument } from '@/types/domain';
import { toErrorMessage } from '@/services/syncEngine';
import { exportToCsv, exportToPdf, exportToXlsx, type ExportColumn } from '@/lib/exportUtils';
import { ExportMenu, amount2, exportStamp, localDateTime } from '@/components/ui/ExportMenu';
import type { SaleRow } from '@/types/database';

type SalesStatusFilter = 'all' | 'completed' | 'partially_returned' | 'returned' | 'voided' | 'credit';
type PaymentMethodFilter = 'all' | PaymentMethod;
type RefundMethodFilter = 'all' | 'store_credit' | 'cash' | 'transfer' | 'card' | 'credit_balance';

const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  cash: 'Efectivo',
  transfer: 'Transferencia',
  card: 'Tarjeta',
  credit: 'Crédito',
  store_credit: 'Nota crédito',
};

const REFUND_LABELS: Record<string, string> = {
  store_credit: 'Nota de crédito',
  cash: 'Efectivo',
  transfer: 'Transferencia',
  card: 'Tarjeta',
  credit_balance: 'Abono a deuda',
};

function toLocalDateStr(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Tope de búsqueda de piezas para un reembolso en efectivo (C$ 50,000); el de los vueltos es C$ 2,000. */
const REFUND_SEARCH_CENTS = 5_000_000;

export function SalesPage() {
  const {
    ctx,
    customers,
    activeSession,
    drawer,
    selectedRegister,
    hasPermission,
    openReceipt,
    refreshCatalog,
    refreshCustomers,
    refreshSession,
    notify,
    searchIndex,
    catalog,
  } = useApp();
  const qtyAllowsDecimal = (id: string | null | undefined) => {
    const it = id ? searchIndex.getById(id) : null;
    return Boolean(it && (it.product.allow_fraction || it.unitAllowsDecimal));
  };

  const location = useLocation();
  const navigate = useNavigate();
  const isReturnsView = location.pathname === '/sales/returns';
  const [importOpen, setImportOpen] = useState(false);

  // «Ventas asociadas» desde Productos: filtra por producto y señala la tabla con una animación
  const [productFilter, setProductFilter] = useState<{ id: string; name: string } | null>(() => {
    const st = location.state as { productId?: string; productName?: string } | null;
    return st?.productId ? { id: st.productId, name: st.productName ?? 'Producto' } : null;
  });
  const [flashKey] = useState(() => (productFilter ? 1 : 0));
  const tableAnchorRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const st = window.history.state as { usr?: { productId?: string; productName?: string } } | null;
    if (st?.usr?.productId) {
      // Limpia el estado del historial para que al recargar no se repita el filtro
      window.history.replaceState({ ...st, usr: null }, '');
    }
  }, []);
  useEffect(() => {
    if (flashKey > 0) tableAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [flashKey]);

  const [bundle, setBundle] = useState<SalesHistoryBundle>({
    sales: [],
    saleItems: [],
    salePayments: [],
    returns: [],
    returnItems: [],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filtros de Historial de Ventas
  const [searchQuery, setSearchQuery] = useState('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(() => makeDateRange('all'));
  const { from: dateFrom, to: dateTo } = useMemo(() => resolveDateRange(dateRange), [dateRange]);
  const [statusFilter, setStatusFilter] = useState<SalesStatusFilter>('all');
  const [paymentFilter, setPaymentFilter] = useState<PaymentMethodFilter>('all');

  // Filtros de Devoluciones
  const [returnSearch, setReturnSearch] = useState('');
  const [returnInvoiceFilter, setReturnInvoiceFilter] = useState('');
  const [returnDateFrom, setReturnDateFrom] = useState('');
  const [returnDateTo, setReturnDateTo] = useState('');
  const [refundFilter, setRefundFilter] = useState<RefundMethodFilter>('all');

  // Selector de venta para iniciar devolución desde /sales/returns
  const [salePickerOpen, setSalePickerOpen] = useState(false);
  const [salePickerQuery, setSalePickerQuery] = useState('');

  const [saleDetail, setSaleDetail] = useState<SaleDocument | null>(null);
  const [saleDetailDateEdit, setSaleDetailDateEdit] = useState(false);
  const isAdmin = ctx?.profile.role === 'admin';
  // Detalle de devolución(es) de una factura
  const [returnDetail, setReturnDetail] = useState<{ records: ReturnRecord[]; saleTotal?: number } | null>(null);

  // Modal de ejecución de devolución
  const [returnDoc, setReturnDoc] = useState<SaleDocument | null>(null);
  const [returnQtys, setReturnQtys] = useState<Record<number, number>>({});
  const [returnReason, setReturnReason] = useState('');
  const [refundMethod, setRefundMethod] = useState<'store_credit' | 'cash' | 'transfer' | 'card'>('store_credit');
  const [refundCounts, setRefundCounts] = useState<Record<string, number>>({});
  const [isVoid, setIsVoid] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const denominations = useMemo(() => ctx?.denominations ?? [], [ctx]);

  const loadSalesBundle = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchSalesHistoryBundle(250);
      setBundle(data);
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSalesBundle();
  }, [loadSalesBundle]);

  const customerMap = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);

  const itemsBySaleId = useMemo(() => {
    const map = new Map<string, SaleItemRow[]>();
    for (const item of bundle.saleItems) {
      const list = map.get(item.sale_id);
      if (list) list.push(item);
      else map.set(item.sale_id, [item]);
    }
    return map;
  }, [bundle.saleItems]);

  const saleItemById = useMemo(() => new Map(bundle.saleItems.map((i) => [i.id, i])), [bundle.saleItems]);

  const paymentsBySaleId = useMemo(() => {
    const map = new Map<string, SalePaymentRow[]>();
    for (const pay of bundle.salePayments) {
      const list = map.get(pay.sale_id);
      if (list) list.push(pay);
      else map.set(pay.sale_id, [pay]);
    }
    return map;
  }, [bundle.salePayments]);

  const saleById = useMemo(() => new Map(bundle.sales.map((s) => [s.id, s])), [bundle.sales]);

  const filteredSales = useMemo(() => {
    const q = searchQuery.trim().toLowerCase().replace(/^#/, '');
    return bundle.sales.filter((s) => {
      if (productFilter && !(itemsBySaleId.get(s.id) ?? []).some((it) => it.product_id === productFilter.id)) return false;
      const localDate = toLocalDateStr(s.created_at);
      if (dateFrom && localDate < dateFrom) return false;
      if (dateTo && localDate > dateTo) return false;

      if (statusFilter === 'completed' && s.status !== 'completed') return false;
      if (statusFilter === 'partially_returned' && s.status !== 'partially_returned') return false;
      if (statusFilter === 'returned' && s.status !== 'returned') return false;
      if (statusFilter === 'voided' && s.status !== 'voided') return false;
      if (statusFilter === 'credit' && s.balance_due <= 0) return false;

      const payments = paymentsBySaleId.get(s.id) ?? [];
      if (paymentFilter !== 'all') {
        const matchesPayment =
          payments.some((p) => p.method === paymentFilter) ||
          (paymentFilter === 'credit' && s.is_credit) ||
          (paymentFilter === 'cash' && s.cash_received > 0 && payments.length === 0);
        if (!matchesPayment) return false;
      }

      if (!q) return true;

      const folioPadded = String(s.folio).padStart(6, '0');
      if (String(s.folio).includes(q) || folioPadded.includes(q)) return true;

      const cust = s.customer_id ? customerMap.get(s.customer_id) : undefined;
      if (cust && (cust.name.toLowerCase().includes(q) || (cust.tax_id ?? '').toLowerCase().includes(q))) {
        return true;
      }

      const items = itemsBySaleId.get(s.id) ?? [];
      if (items.some((it) => it.description.toLowerCase().includes(q) || (it.specs ?? '').toLowerCase().includes(q))) {
        return true;
      }

      return (s.notes ?? '').toLowerCase().includes(q);
    });
  }, [bundle.sales, searchQuery, dateFrom, dateTo, statusFilter, paymentFilter, paymentsBySaleId, customerMap, itemsBySaleId, productFilter]);

  // Sugerencias del buscador del historial: ventas que coinciden (clic = ver detalle)
  const salesSuggestions = useMemo<AutocompleteSuggestion[]>(() => {
    if (!searchQuery.trim()) return [];
    return filteredSales.slice(0, 8).map((s) => {
      const cust = s.customer_id ? customerMap.get(s.customer_id) : undefined;
      const items = itemsBySaleId.get(s.id) ?? [];
      return {
        key: s.id,
        label: `Factura #${String(s.folio).padStart(6, '0')} · ${cust?.name ?? 'Consumidor final'}`,
        sublabel: `${new Date(s.created_at).toLocaleString('es-NI')} · ${items.map((i) => i.description).join(', ')}`,
        meta: formatMoney(s.total),
        icon: <Receipt size={15} />,
      };
    });
  }, [searchQuery, filteredSales, customerMap, itemsBySaleId]);

  // Construcción unificada de registros de devolución
  const unifiedReturns = useMemo(() => {
    const returnItemsByReturnId = new Map<string, ReturnRecord['items']>();
    for (const ri of bundle.returnItems) {
      const sItem = saleItemById.get(ri.sale_item_id);
      const entry = {
        description: sItem?.description ?? `Artículo #${ri.sale_item_id}`,
        quantity: ri.quantity,
        amount: ri.amount,
      };
      const cur = returnItemsByReturnId.get(ri.return_id);
      if (cur) cur.push(entry);
      else returnItemsByReturnId.set(ri.return_id, [entry]);
    }

    const coveredSaleIds = new Set<string>();
    const rows: ReturnRecord[] = [];
    // Artículos devueltos de una venta según sale_items (respaldo cuando no hay sale_return_items)
    const returnedItemsOfSale = (saleId: string): ReturnRecord['items'] =>
      (itemsBySaleId.get(saleId) ?? [])
        .filter((x) => x.returned_quantity > 0)
        .map((x) => ({
          description: x.description,
          quantity: x.returned_quantity,
          amount: round2(x.quantity > 0 ? (x.total * x.returned_quantity) / x.quantity : 0),
        }));

    for (const ret of bundle.returns) {
      coveredSaleIds.add(ret.sale_id);
      const sale = saleById.get(ret.sale_id);
      const cust = sale?.customer_id ? customerMap.get(sale.customer_id) : undefined;
      const ownItems = returnItemsByReturnId.get(ret.id) ?? [];
      const rItems = ownItems.length > 0 ? ownItems : returnedItemsOfSale(ret.sale_id);
      const summary = rItems.map((x) => `${formatQty(x.quantity)}× ${x.description}`).join(', ') || 'Comprobante completo';

      rows.push({
        id: ret.id,
        sale_id: ret.sale_id,
        folio: sale?.folio ?? 0,
        customer_name: cust?.name ?? 'Consumidor final',
        created_at: ret.created_at,
        reason: ret.reason,
        is_void: ret.is_void,
        refund_method: ret.refund_method,
        amount: ret.amount,
        applied_to_balance: ret.applied_to_balance,
        items_summary: summary,
        items: rItems,
      });
    }

    // Respaldo para ventas devueltas/anuladas previas sin fila explícita en sale_returns
    for (const s of bundle.sales) {
      if (s.status === 'completed' || coveredSaleIds.has(s.id)) continue;
      const cust = s.customer_id ? customerMap.get(s.customer_id) : undefined;
      const sItems = returnedItemsOfSale(s.id);
      const calcAmt = round2(sItems.reduce((acc, i) => acc + i.amount, 0) || s.total);
      rows.push({
        id: `legacy-${s.id}`,
        sale_id: s.id,
        folio: s.folio,
        customer_name: cust?.name ?? 'Consumidor final',
        created_at: s.created_at,
        reason: s.status === 'voided' ? 'Anulación de factura' : 'Devolución registrada',
        is_void: s.status === 'voided',
        refund_method: s.customer_id ? 'store_credit' : 'cash',
        amount: calcAmt,
        applied_to_balance: 0,
        items_summary: sItems.map((x) => `${formatQty(x.quantity)}× ${x.description}`).join(', ') || 'Artículos de la venta',
        items: sItems,
      });
    }

    return rows.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, [bundle.returns, bundle.returnItems, bundle.sales, saleItemById, saleById, customerMap, itemsBySaleId]);

  const returnsBySaleId = useMemo(() => {
    const map = new Map<string, ReturnRecord[]>();
    for (const r of unifiedReturns) {
      const list = map.get(r.sale_id);
      if (list) list.push(r);
      else map.set(r.sale_id, [r]);
    }
    return map;
  }, [unifiedReturns]);

  /** Monto devuelto y neto de cada venta. En devolución total el neto es 0. */
  const returnInfoOf = useCallback(
    (s: SaleRow): { returned: number; net: number } => {
      const byItems = (itemsBySaleId.get(s.id) ?? []).reduce(
        (acc, i) => acc + (i.quantity > 0 ? (i.total * i.returned_quantity) / i.quantity : 0),
        0,
      );
      const byReturns = (returnsBySaleId.get(s.id) ?? [])
        .filter((r) => !r.id.startsWith('legacy-'))
        .reduce((acc, r) => acc + r.amount, 0);
      let returned = round2(Math.min(s.total, Math.max(byItems, byReturns)));
      if (s.status === 'returned') returned = s.total;
      return { returned, net: round2(Math.max(0, s.total - returned)) };
    },
    [itemsBySaleId, returnsBySaleId],
  );

  const openReturnDetailForSale = (saleId: string) => {
    const records = returnsBySaleId.get(saleId) ?? [];
    if (records.length === 0) {
      notify('Esta venta no tiene devoluciones registradas.', 'warn');
      return;
    }
    const sale = saleById.get(saleId);
    setSaleDetail(null);
    setReturnDetail({ records: [...records].reverse(), saleTotal: sale?.total });
  };

  const filteredReturns = useMemo(() => {
    const q = returnSearch.trim().toLowerCase();
    const invQ = returnInvoiceFilter.trim().toLowerCase().replace(/^#/, '');
    return unifiedReturns.filter((r) => {
      const localDate = toLocalDateStr(r.created_at);
      if (returnDateFrom && localDate < returnDateFrom) return false;
      if (returnDateTo && localDate > returnDateTo) return false;
      if (refundFilter !== 'all' && r.refund_method !== refundFilter) return false;

      const folioPadded = String(r.folio).padStart(6, '0');
      if (invQ && !String(r.folio).includes(invQ) && !folioPadded.includes(invQ)) return false;

      if (!q) return true;
      return (
        String(r.folio).includes(q) ||
        folioPadded.includes(q) ||
        r.customer_name.toLowerCase().includes(q) ||
        r.reason.toLowerCase().includes(q) ||
        r.items_summary.toLowerCase().includes(q)
      );
    });
  }, [unifiedReturns, returnSearch, returnInvoiceFilter, returnDateFrom, returnDateTo, refundFilter]);

  const eligibleSalesForReturn = useMemo(() => {
    const q = salePickerQuery.trim().toLowerCase().replace(/^#/, '');
    return bundle.sales
      .filter((s) => s.status !== 'returned' && s.status !== 'voided')
      .filter((s) => {
        if (!q) return true;
        const folioPadded = String(s.folio).padStart(6, '0');
        const cust = s.customer_id ? customerMap.get(s.customer_id) : undefined;
        const items = itemsBySaleId.get(s.id) ?? [];
        return (
          String(s.folio).includes(q) ||
          folioPadded.includes(q) ||
          (cust?.name.toLowerCase().includes(q) ?? false) ||
          items.some((i) => i.description.toLowerCase().includes(q))
        );
      })
      .slice(0, 30);
  }, [bundle.sales, salePickerQuery, customerMap, itemsBySaleId]);

  const kpiStats = useMemo(() => {
    const valid = filteredSales.filter((s) => s.status !== 'voided');
    // Facturación neta: resta lo devuelto (devolución total = 0)
    const billedTotal = round2(valid.reduce((acc, s) => acc + returnInfoOf(s).net, 0));
    const completedCount = filteredSales.filter((s) => s.status === 'completed').length;
    const avgTicket = valid.length > 0 ? billedTotal / valid.length : 0;
    const creditPending = valid.reduce((acc, s) => acc + s.balance_due, 0);
    const returnedOrVoided = filteredSales.filter((s) => s.status !== 'completed').length;
    return { billedTotal, completedCount, avgTicket, creditPending, returnedOrVoided };
  }, [filteredSales, returnInfoOf]);

  const returnKpis = useMemo(() => {
    const totalAmount = filteredReturns.reduce((acc, r) => acc + r.amount, 0);
    const totalCount = filteredReturns.length;
    const voidCount = filteredReturns.filter((r) => r.is_void).length;
    const creditNoteAmount = filteredReturns
      .filter((r) => r.refund_method === 'store_credit')
      .reduce((acc, r) => acc + r.amount, 0);
    return { totalAmount, totalCount, voidCount, creditNoteAmount };
  }, [filteredReturns]);

  const applyQuickDatePreset = (preset: 'today' | '7d' | 'month' | 'all') => {
    const now = new Date();
    const todayStr = toLocalDateStr(now.toISOString());
    if (preset === 'all') {
      if (isReturnsView) {
        setReturnDateFrom('');
        setReturnDateTo('');
      } else {
        setDateRange(makeDateRange('all'));
      }
      return;
    }
    let startStr = todayStr;
    if (preset === '7d') {
      const d = new Date(now);
      d.setDate(d.getDate() - 6);
      startStr = toLocalDateStr(d.toISOString());
    } else if (preset === 'month') {
      startStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    }
    if (isReturnsView) {
      setReturnDateFrom(startStr);
      setReturnDateTo(todayStr);
    } else {
      setDateRange(makeDateRange('custom', startStr, todayStr));
    }
  };

  // RF-10: Reimpresión histórica con leyenda COPIA / REIMPRESIÓN sin disparar pulso a CAJA 3.
  const handleReprint = async (saleId: string) => {
    try {
      const doc = await fetchSaleDocument(saleId);
      void logClientAuditEvent('sales.reprint', 'sales', saleId, { folio: doc.sale.folio }, selectedRegister?.id);
      openReceipt({ ...doc, isReprint: true }, false);
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    }
  };

  const unitOf = useSaleUnitResolver();

  /** Descarga la factura en PDF (misma estructura que cotizaciones). */
  const handleDownloadPdf = async (saleId: string) => {
    try {
      const doc = await fetchSaleDocument(saleId);
      downloadSaleInvoicePdf(doc, unitOf);
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    }
  };

  /** Envía la factura en PDF por WhatsApp, igual que en Cotizaciones. */
  const handleShareWhatsApp = async (saleId: string) => {
    try {
      const doc = await fetchSaleDocument(saleId);
      const res = await shareSaleInvoiceWhatsApp(doc, unitOf);
      if (res) notify(res.text, res.tone);
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    }
  };

  /* ---------------- Exportar historial (lo filtrado en pantalla) ---------------- */
  const saleStatusLabel = (st: string) =>
    st === 'completed' ? 'Completada' : st === 'partially_returned' ? 'Devuelta parcial' : st === 'returned' ? 'Devuelta' : 'Anulada';
  const salePaymentLabel = (sale: SaleRow) => {
    const m = [...new Set((paymentsBySaleId.get(sale.id) ?? []).map((p) => PAYMENT_LABELS[p.method] ?? p.method))];
    return m.length ? m.join(' + ') : sale.is_credit ? 'Crédito' : 'Efectivo';
  };
  const saleExportCols: ExportColumn<SaleRow>[] = [
    { header: 'Folio', value: (r) => String(r.folio).padStart(6, '0') },
    { header: 'Fecha', value: (r) => localDateTime(r.created_at) },
    { header: 'Cliente', value: (r) => (r.customer_id ? customerMap.get(r.customer_id)?.name : null) ?? 'Consumidor final' },
    { header: 'Artículos', value: (r) => (itemsBySaleId.get(r.id) ?? []).length },
    { header: 'Forma de pago', value: (r) => salePaymentLabel(r) },
    { header: 'Subtotal (C$)', value: (r) => amount2(r.subtotal) },
    { header: 'Descuento (C$)', value: (r) => amount2(r.discount_total) },
    { header: 'Total (C$)', value: (r) => amount2(r.total) },
    { header: 'Estado', value: (r) => saleStatusLabel(r.status) },
  ];
  /** Detalle con una fila por artículo, con las columnas de «Importar ventas» (se puede reimportar). */
  const exportSalesDetail = () => {
    const productById = new Map(catalog.products.map((p) => [p.id, p]));
    type DetailRow = { sale: SaleRow; item: SaleItemRow };
    const rows: DetailRow[] = filteredSales.flatMap((sale) => (itemsBySaleId.get(sale.id) ?? []).map((item) => ({ sale, item })));
    const pad = (n: number) => String(n).padStart(2, '0');
    const isoDay = (iso: string) => {
      const d = new Date(iso);
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    };
    const firstMethod = (sale: SaleRow) => {
      const m = (paymentsBySaleId.get(sale.id) ?? [])[0]?.method;
      return m === 'card' ? 'tarjeta' : m === 'transfer' ? 'transferencia' : 'efectivo';
    };
    const cols: ExportColumn<DetailRow>[] = [
      { header: 'factura', value: (r) => String(r.sale.folio).padStart(6, '0') },
      { header: 'fecha', value: (r) => isoDay(r.sale.created_at) },
      { header: 'cliente', value: (r) => (r.sale.customer_id ? customerMap.get(r.sale.customer_id)?.name : '') ?? '' },
      { header: 'forma_pago', value: (r) => firstMethod(r.sale) },
      { header: 'sku', value: (r) => productById.get(r.item.product_id)?.sku ?? '' },
      { header: 'codigo_barras', value: (r) => productById.get(r.item.product_id)?.barcode ?? '' },
      { header: 'producto', value: (r) => r.item.description },
      { header: 'cantidad', value: (r) => r.item.quantity },
      { header: 'precio', value: (r) => amount2(r.item.unit_price) },
      { header: 'descuento', value: (r) => amount2(r.item.discount) },
    ];
    exportToXlsx(`ventas_detalle_${exportStamp()}`, 'Detalle ventas', cols, rows);
  };
  const salesExportTotal = round2(filteredSales.filter((x) => x.status !== 'voided').reduce((a, x) => a + x.total, 0));

  const handlePreviewDrawer = async (saleId: string, withDateEdit = false) => {
    try {
      const doc = await fetchSaleDocument(saleId);
      if (!doc || !doc.sale) throw new Error('No se encontró el detalle de esta venta.');
      setReturnDetail(null);
      setSaleDetailDateEdit(withDateEdit);
      setSaleDetail(doc);
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    }
  };

  const handleOpenReturn = async (saleId: string) => {
    try {
      const doc = await fetchSaleDocument(saleId);
      setSalePickerOpen(false);
      setReturnDoc(doc);
      const initQtys: Record<number, number> = {};
      for (const item of doc.items) initQtys[item.id] = 0;
      setReturnQtys(initQtys);
      setReturnReason('');
      // Por defecto se devuelve en efectivo de la gaveta: casi no se hacen transferencias. Se puede cambiar.
      setRefundMethod('cash');
      setRefundCounts(emptyDenominationCounts(denominations));
      setIsVoid(false);
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    }
  };

  const returnTotal = useMemo(() => {
    if (!returnDoc) return 0;
    if (isVoid) {
      return round2(
        returnDoc.items.reduce((acc, it) => {
          const rem = it.quantity - it.returned_quantity;
          return acc + (rem > 0 ? (it.total * rem) / it.quantity : 0);
        }, 0),
      );
    }
    return round2(
      returnDoc.items.reduce((acc, it) => {
        const q = returnQtys[it.id] ?? 0;
        return acc + (q > 0 ? (it.total * q) / it.quantity : 0);
      }, 0),
    );
  }, [returnDoc, returnQtys, isVoid]);

  const cashRefundNeeded = useMemo(() => {
    if (!returnDoc || refundMethod !== 'cash') return 0;
    const appliedToDebt = Math.min(returnTotal, returnDoc.sale.balance_due);
    return round2(returnTotal - appliedToDebt);
  }, [returnDoc, refundMethod, returnTotal]);

  const autoFillRefundCoins = () => {
    if (cashRefundNeeded <= 0) return;
    const plan = planChange(Math.floor(cashRefundNeeded), drawer, REFUND_SEARCH_CENTS);
    if (!plan.exact) {
      notify('La gaveta actual no tiene combinación exacta para ese reembolso.', 'warn');
      return;
    }
    const next = emptyDenominationCounts(denominations);
    for (const b of plan.exact.breakdown) next[String(b.value)] = b.qty;
    setRefundCounts(next);
  };

  const handleSubmitReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnDoc) return;
    setSubmitting(true);
    try {
      let bd = countsToBreakdown(denominations, refundCounts);
      if (refundMethod === 'cash' && cashRefundNeeded > 0) {
        // Sin conteo manual, las piezas se calculan solas con lo que hay en la gaveta.
        const wholeRefund = Math.floor(cashRefundNeeded);
        if (bd.length === 0 && wholeRefund > 0) {
          const plan = planChange(wholeRefund, drawer, REFUND_SEARCH_CENTS);
          if (!plan.exact) {
            throw new Error(
              `La gaveta no tiene registradas las piezas exactas para devolver ${formatMoney(wholeRefund)}. Elija «Reembolso por transferencia» y registre un retiro por ese monto en Control de Caja.`,
            );
          }
          bd = plan.exact.breakdown;
        }
        // Los centavos no existen como moneda: se suman al monto sin contarlos como piezas.
        const cents = Math.round((cashRefundNeeded - wholeRefund) * 100);
        if (cents > 0 && Math.abs(breakdownTotal(bd) - wholeRefund) < 0.004) {
          bd = [...bd, { value: 0.01, qty: cents }];
        }
        if (Math.abs(breakdownTotal(bd) - cashRefundNeeded) > 0.004) {
          throw new Error(`El desglose de efectivo debe sumar ${formatMoney(cashRefundNeeded)}`);
        }
      }

      const res = await processSaleReturn({
        sale_id: returnDoc.sale.id,
        session_id: activeSession?.id,
        reason: returnReason,
        refund_method: refundMethod,
        refund_breakdown: refundMethod === 'cash' ? bd : [],
        void: isVoid,
        items: isVoid
          ? undefined
          : Object.entries(returnQtys)
              .filter(([, q]) => q > 0)
              .map(([id, quantity]) => ({ sale_item_id: Number(id), quantity })),
      });

      setReturnDoc(null);
      await Promise.all([loadSalesBundle(), refreshCatalog(), refreshCustomers(), refreshSession()]);
      notify(
        `Devolución aplicada. Reembolso/nota: ${formatMoney(res.refund)}${res.applied_to_balance > 0 ? ` · Abonado a deuda: ${formatMoney(res.applied_to_balance)}` : ''}`,
        'ok',
      );
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    } finally {
      setSubmitting(false);
    }
  };

  const hasActiveSalesFilters =
    Boolean(searchQuery.trim()) ||
    Boolean(dateFrom) ||
    Boolean(dateTo) ||
    statusFilter !== 'all' ||
    paymentFilter !== 'all';

  const hasActiveReturnFilters =
    Boolean(returnSearch.trim()) ||
    Boolean(returnInvoiceFilter.trim()) ||
    Boolean(returnDateFrom) ||
    Boolean(returnDateTo) ||
    refundFilter !== 'all';

  return (
    <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      {/* Encabezado contextual según submódulo */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            {isReturnsView ? 'Devoluciones y Notas de Crédito' : 'Historial de Ventas'}
          </h1>
          <p className="mt-0.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
            {isReturnsView
              ? 'Control de devoluciones parciales o totales vinculadas a facturas, con reingreso inmediato al Kardex'
              : 'Consulta de facturas emitidas, búsqueda por cliente o producto, reimpresión térmica 80 mm y devoluciones'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isReturnsView ? (
            <>
              <button type="button" className="btn text-sm" onClick={() => navigate('/sales')}>
                <History size={16} /> Historial de Ventas
              </button>
              {hasPermission('sales.return') && (
                <button
                  type="button"
                  className="btn btn-charge text-sm"
                  onClick={() => {
                    setSalePickerQuery('');
                    setSalePickerOpen(true);
                  }}
                >
                  <Plus size={17} strokeWidth={2.4} /> Registrar Devolución
                </button>
              )}
            </>
          ) : (
            <>
              <button type="button" className="btn text-sm" onClick={() => navigate('/sales/returns')}>
                <RotateCcw size={16} /> Ver Devoluciones ({unifiedReturns.length})
              </button>
              {hasPermission('settings.manage') && (
                <button type="button" className="btn text-sm" onClick={() => setImportOpen(true)}>
                  <Upload size={16} /> Importar ventas
                </button>
              )}
              <ExportMenu
                disabled={filteredSales.length === 0}
                options={[
                  {
                    label: 'Excel (una fila por venta)',
                    kind: 'xlsx',
                    onClick: () => exportToXlsx(`ventas_${exportStamp()}`, 'Ventas', saleExportCols, filteredSales),
                  },
                  { label: 'Excel detalle por artículo (para Importar ventas)', kind: 'xlsx', onClick: exportSalesDetail },
                  {
                    label: 'PDF resumen',
                    kind: 'pdf',
                    onClick: () =>
                      exportToPdf({
                        filename: `ventas_${exportStamp()}`,
                        title: 'Historial de Ventas',
                        subtitle: `${filteredSales.length} venta(s) · generado ${localDateTime(new Date().toISOString())}`,
                        columns: saleExportCols.filter((c) => c.header !== 'Subtotal (C$)' && c.header !== 'Artículos'),
                        rows: filteredSales,
                        bottomTotals: [{ label: 'Total vendido (sin anuladas)', value: formatMoney(salesExportTotal), bold: true }],
                      }),
                  },
                  { label: 'CSV', kind: 'csv', onClick: () => exportToCsv(`ventas_${exportStamp()}`, saleExportCols, filteredSales) },
                ]}
              />
              {hasPermission('pos.sell') && (
                <button type="button" className="btn btn-charge text-sm" onClick={() => navigate('/pos')}>
                  <PlusCircle size={17} strokeWidth={2.4} /> Agregar Venta
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* KPIs contextuales */}
      {isReturnsView ? (
        <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
          <BentoCard hero className="flex flex-col justify-between p-4">
            <div className="flex items-center justify-between text-sm">
              <span className="font-semibold" style={{ color: 'var(--hero-muted)' }}>
                Monto total devuelto en vista
              </span>
              <RotateCcw size={16} style={{ color: 'var(--hero-muted)' }} />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight">
              <AnimatedCounter value={returnKpis.totalAmount} format="currency" />
            </div>
            <div className="mt-2 text-xs font-medium" style={{ color: 'var(--hero-muted)' }}>
              {returnKpis.totalCount} operación(es) registradas
            </div>
          </BentoCard>

          <BentoCard className="flex flex-col justify-between p-4">
            <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
              <span>Notas de crédito emitidas</span>
              <Wallet size={16} />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight">
              <AnimatedCounter value={returnKpis.creditNoteAmount} format="currency" />
            </div>
            <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
              Saldo a favor aplicable en mostrador
            </div>
          </BentoCard>

          <BentoCard className="flex flex-col justify-between p-4">
            <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
              <span>Devoluciones parciales / cambios</span>
              <Receipt size={16} />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight">
              <AnimatedCounter value={Math.max(0, returnKpis.totalCount - returnKpis.voidCount)} format="integer" />
            </div>
            <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
              Reingreso verificado de existencias
            </div>
          </BentoCard>

          <BentoCard className="flex flex-col justify-between p-4">
            <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
              <span>Anulaciones completas</span>
              <FileCheck2 size={16} />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight">
              <AnimatedCounter value={returnKpis.voidCount} format="integer" />
            </div>
            <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
              Trazabilidad completa en auditoría
            </div>
          </BentoCard>
        </div>
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
          <BentoCard hero className="flex flex-col justify-between p-4">
            <div className="flex items-center justify-between text-sm">
              <span className="font-semibold" style={{ color: 'var(--hero-muted)' }}>
                Facturación neta en vista
              </span>
              <Receipt size={16} style={{ color: 'var(--hero-muted)' }} />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight">
              <AnimatedCounter value={kpiStats.billedTotal} format="currency" />
            </div>
            <div className="mt-2 text-xs font-medium tabular-nums" style={{ color: 'var(--hero-muted)' }}>
              Ticket promedio: {formatMoney(kpiStats.avgTicket)}
            </div>
          </BentoCard>

          <BentoCard className="flex flex-col justify-between p-4">
            <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
              <span>Comprobantes completados</span>
              <FileCheck2 size={16} />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight">
              <AnimatedCounter value={kpiStats.completedCount} format="integer" />
            </div>
            <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
              De {filteredSales.length} factura(s) filtradas
            </div>
          </BentoCard>

          <BentoCard className="flex flex-col justify-between p-4">
            <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
              <span>Devoluciones / Anulaciones</span>
              <RotateCcw size={16} />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight">
              <AnimatedCounter value={kpiStats.returnedOrVoided} format="integer" />
            </div>
            <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
              Con reingreso automático al Kardex
            </div>
          </BentoCard>
        </div>
      )}

      {/* Barra de búsqueda y filtros */}
      {isReturnsView ? (
        <BentoCard className="space-y-3 p-4">
          <div className="grid gap-3 md:grid-cols-12">
            <div className="relative md:col-span-4">
              <label className="mb-1 block text-xs font-bold">Buscar devolución</label>
              <div className="relative">
                <Search
                  size={16}
                  className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
                  style={{ color: 'var(--ink-subtle)' }}
                />
                <input
                  className="field-input pl-9 text-sm"
                  placeholder="Cliente, producto devuelto o motivo..."
                  value={returnSearch}
                  onChange={(e) => setReturnSearch(e.target.value)}
                />
              </div>
            </div>

            <div className="md:col-span-2">
              <label className="mb-1 block text-xs font-bold">N° Factura</label>
              <input
                className="field-input text-sm tabular-nums"
                placeholder="Ej. 000012"
                value={returnInvoiceFilter}
                onChange={(e) => setReturnInvoiceFilter(e.target.value)}
              />
            </div>

            <div className="md:col-span-2">
              <label className="mb-1 block text-xs font-bold">Desde</label>
              <input
                type="date"
                className="field-input text-sm tabular-nums"
                value={returnDateFrom}
                onChange={(e) => setReturnDateFrom(e.target.value)}
              />
            </div>

            <div className="md:col-span-2">
              <label className="mb-1 block text-xs font-bold">Hasta</label>
              <input
                type="date"
                className="field-input text-sm tabular-nums"
                value={returnDateTo}
                onChange={(e) => setReturnDateTo(e.target.value)}
              />
            </div>

            <div className="md:col-span-2">
              <label className="mb-1 block text-xs font-bold">Método reembolso</label>
              <select
                className="field-input text-sm"
                value={refundFilter}
                onChange={(e) => setRefundFilter(e.target.value as RefundMethodFilter)}
              >
                <option value="all">Todos</option>
                <option value="store_credit">Nota de crédito</option>
                <option value="cash">Efectivo</option>
                <option value="transfer">Transferencia</option>
                <option value="card">Tarjeta</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-xs font-bold" style={{ color: 'var(--ink-muted)' }}>
                <Calendar size={13} /> Rango rápido:
              </span>
              <button type="button" className="btn min-h-0 px-2.5 py-1 text-xs" onClick={() => applyQuickDatePreset('today')}>
                Hoy
              </button>
              <button type="button" className="btn min-h-0 px-2.5 py-1 text-xs" onClick={() => applyQuickDatePreset('7d')}>
                Últimos 7 días
              </button>
              <button type="button" className="btn min-h-0 px-2.5 py-1 text-xs" onClick={() => applyQuickDatePreset('month')}>
                Este mes
              </button>
            </div>

            {hasActiveReturnFilters && (
              <button
                type="button"
                className="btn min-h-0 px-3 py-1 text-xs"
                onClick={() => {
                  setReturnSearch('');
                  setReturnInvoiceFilter('');
                  setReturnDateFrom('');
                  setReturnDateTo('');
                  setRefundFilter('all');
                }}
              >
                <X size={13} /> Limpiar filtros
              </button>
            )}
          </div>
        </BentoCard>
      ) : (
        <BentoCard className="space-y-3 p-4">
          <div className="grid gap-3 md:grid-cols-12">
            <div className="md:col-span-4">
              <label className="mb-1 block text-xs font-bold">Buscar factura, cliente o producto</label>
              <AutocompleteSearch
                inputClassName="text-sm"
                placeholder="N° factura (#000123), nombre de cliente o artículo..."
                value={searchQuery}
                onChange={setSearchQuery}
                suggestions={salesSuggestions}
                onSelect={(sug) => void handlePreviewDrawer(sug.key)}
              />
            </div>

            <div className="md:col-span-4">
              <DateRangeFilter value={dateRange} onChange={setDateRange} />
            </div>

            <div className="md:col-span-2">
              <label className="mb-1 block text-xs font-bold">Estado</label>
              <select
                className="field-input text-sm"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as SalesStatusFilter)}
              >
                <option value="all">Todos los estados</option>
                <option value="completed">Completada</option>
                <option value="partially_returned">Devuelta parcial</option>
                <option value="returned">Devuelta total</option>
                <option value="voided">Anulada</option>
              </select>
            </div>

            <div className="md:col-span-2">
              <label className="mb-1 block text-xs font-bold">Método de pago</label>
              <select
                className="field-input text-sm"
                value={paymentFilter}
                onChange={(e) => setPaymentFilter(e.target.value as PaymentMethodFilter)}
              >
                <option value="all">Todos los métodos</option>
                <option value="cash">Efectivo</option>
                <option value="transfer">Transferencia</option>
                <option value="card">Tarjeta</option>
                <option value="store_credit">Nota de crédito</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span />

            {hasActiveSalesFilters && (
              <button
                type="button"
                className="btn min-h-0 px-3 py-1 text-xs"
                onClick={() => {
                  setSearchQuery('');
                  setDateRange(makeDateRange('all'));
                  setStatusFilter('all');
                  setPaymentFilter('all');
                }}
              >
                <X size={13} /> Limpiar filtros
              </button>
            )}
          </div>
        </BentoCard>
      )}

      {/* Tabla principal según submódulo */}
      {loading ? (
        <BentoCard largeRadius className="p-8 text-center text-sm font-medium">
          <span style={{ color: 'var(--ink-muted)' }}>Cargando registros operativos...</span>
        </BentoCard>
      ) : error ? (
        <div
          className="rounded-2xl border p-4 text-sm font-semibold"
          style={{ backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}
          role="alert"
        >
          No se pudo cargar la información: {error}
        </div>
      ) : isReturnsView ? (
        filteredReturns.length === 0 ? (
          <BentoCard largeRadius className="space-y-3 p-8 text-center">
            <p className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
              No hay devoluciones que coincidan con los filtros seleccionados.
            </p>
            {hasPermission('sales.return') && (
              <div>
                <button
                  type="button"
                  className="btn btn-primary text-sm"
                  onClick={() => {
                    setSalePickerQuery('');
                    setSalePickerOpen(true);
                  }}
                >
                  <Plus size={16} /> Registrar Devolución vinculada a venta
                </button>
              </div>
            )}
          </BentoCard>
        ) : (
          <BentoCard largeRadius className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr className="text-left">
                    <th>Factura</th>
                    <th>Fecha</th>
                    <th>Cliente</th>
                    <th>Artículos devueltos</th>
                    <th>Motivo</th>
                    <th>Tipo / Reembolso</th>
                    <th className="text-right">Monto</th>
                    <th className="text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredReturns.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <button
                          type="button"
                          onClick={() => setReturnDetail({ records: [r], saleTotal: saleById.get(r.sale_id)?.total })}
                          className="cursor-pointer border-0 bg-transparent p-0 font-bold tabular-nums hover:underline"
                          style={{ color: 'var(--ink)' }}
                          title="Ver detalle de la devolución"
                        >
                          #{String(r.folio).padStart(6, '0')}
                        </button>
                      </td>
                      <td className="tabular-nums">{new Date(r.created_at).toLocaleString('es-NI')}</td>
                      <td className="font-semibold">{r.customer_name}</td>
                      <td className="max-w-xs truncate font-medium">
                        <button
                          type="button"
                          onClick={() => setReturnDetail({ records: [r], saleTotal: saleById.get(r.sale_id)?.total })}
                          className="max-w-full cursor-pointer truncate border-0 bg-transparent p-0 text-left font-semibold hover:underline"
                          style={{ color: 'var(--ink)' }}
                          title={r.items_summary}
                        >
                          {r.items_summary}
                        </button>
                      </td>
                      <td className="max-w-xs truncate" title={r.reason}>
                        {r.reason}
                      </td>
                      <td>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className="inline-flex rounded-full border px-2.5 py-0.5 text-xs font-bold"
                            style={{
                              backgroundColor: r.is_void ? 'var(--danger-bg)' : 'var(--warn-bg)',
                              borderColor: r.is_void ? 'var(--danger-border)' : 'var(--warn-border)',
                              color: r.is_void ? 'var(--danger-ink)' : 'var(--warn-ink)',
                            }}
                          >
                            {r.is_void ? 'Anulación' : 'Devolución'}
                          </span>
                          <span className="status-pill">{REFUND_LABELS[r.refund_method] ?? r.refund_method}</span>
                        </div>
                      </td>
                      <td className="text-right font-bold tabular-nums">{formatMoney(r.amount)}</td>
                      <td className="text-right">
                        <ActionsMenu
                          items={[
                            {
                              label: 'Ver devolución',
                              icon: <RotateCcw size={15} />,
                              onClick: () => setReturnDetail({ records: [r], saleTotal: saleById.get(r.sale_id)?.total }),
                            },
                            { label: 'Ver venta', icon: <Eye size={15} />, onClick: () => void handlePreviewDrawer(r.sale_id) },
                            { label: 'Copia 80 mm', icon: <Printer size={15} />, onClick: () => void handleReprint(r.sale_id) },
                          ]}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </BentoCard>
        )
      ) : productFilter && filteredSales.length === 0 ? (
        <BentoCard largeRadius className="p-8 text-center text-sm font-medium">
          <span style={{ color: 'var(--ink-muted)' }}>
            «{productFilter.name}» todavía no tiene ventas registradas con los filtros actuales.
          </span>
          <div className="mt-3">
            <button type="button" className="btn text-sm" onClick={() => setProductFilter(null)}>
              <X size={14} /> Quitar filtro de producto
            </button>
          </div>
        </BentoCard>
      ) : filteredSales.length === 0 ? (
        <BentoCard largeRadius className="p-8 text-center text-sm font-medium">
          <span style={{ color: 'var(--ink-muted)' }}>
            No hay facturas que coincidan con la búsqueda o filtros seleccionados.
          </span>
        </BentoCard>
      ) : (
        <div
          key={`flash-${flashKey}`}
          className={`space-y-2 rounded-[1.6rem] ${flashKey > 0 ? 'flash-highlight' : ''}`}
          ref={tableAnchorRef}
        >
        {productFilter && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border-2 px-4 py-3"
            style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-ink)' }}
          >
            <span className="text-sm font-bold">
              Ventas asociadas a: <span style={{ color: 'var(--ink)' }}>{productFilter.name}</span> · {filteredSales.length} factura(s)
            </span>
            <button type="button" className="btn min-h-0 px-3 py-1.5 text-xs" onClick={() => setProductFilter(null)}>
              <X size={14} /> Quitar filtro
            </button>
          </motion.div>
        )}
        <BentoCard largeRadius className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr className="text-left">
                  <th>Factura</th>
                  <th>Fecha y hora</th>
                  <th>Cliente</th>
                  <th>Artículos</th>
                  <th>Pago</th>
                  <th>Estado</th>
                  <th className="text-right">Total</th>
                  <th className="text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {filteredSales.map((s) => {
                  const isOk = s.status === 'completed';
                  const isVoided = s.status === 'voided' || s.status === 'returned';
                  const cust = s.customer_id ? customerMap.get(s.customer_id) : undefined;
                  const sItems = itemsBySaleId.get(s.id) ?? [];
                  const sPayments = paymentsBySaleId.get(s.id) ?? [];
                  const methodsUsed = [...new Set(sPayments.map((p) => p.method))];
                  const { returned: returnedAmt, net: netAmt } = returnInfoOf(s);
                  const hasReturns = returnedAmt > 0 || (returnsBySaleId.get(s.id)?.length ?? 0) > 0;
                  const focusItem = productFilter ? sItems.find((it) => it.product_id === productFilter.id) : undefined;
                  const itemsPreview = focusItem
                    ? `${formatQty(focusItem.quantity)}× ${focusItem.description}${sItems.length > 1 ? ` (+${sItems.length - 1} más)` : ''}`
                    : sItems.length === 0
                      ? '-'
                      : sItems.length === 1
                        ? `${formatQty(sItems[0].quantity)}× ${sItems[0].description}`
                        : `${formatQty(sItems[0].quantity)}× ${sItems[0].description} (+${sItems.length - 1} más)`;

                  return (
                    <tr key={s.id}>
                      <td>
                        <button
                          type="button"
                          onClick={() => void handlePreviewDrawer(s.id)}
                          className="cursor-pointer border-0 bg-transparent p-0 font-bold tabular-nums hover:underline"
                          style={{ color: 'var(--ink)' }}
                        >
                          #{String(s.folio).padStart(6, '0')}
                        </button>
                        {s.offline && <span className="status-pill ml-1.5">Offline</span>}
                      </td>
                      <td className="tabular-nums">{new Date(s.created_at).toLocaleString('es-NI')}</td>
                      <td className="font-semibold">{cust?.name ?? 'Consumidor final'}</td>
                      <td className="max-w-[240px] truncate text-xs font-medium" title={sItems.map((i) => i.description).join(', ')}>
                        {itemsPreview}
                      </td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          {methodsUsed.length > 0 ? (
                            methodsUsed.map((m) => (
                              <span key={m} className="status-pill">
                                {PAYMENT_LABELS[m] ?? m}
                              </span>
                            ))
                          ) : (
                            <span className="status-pill">{s.is_credit ? 'Crédito' : 'Efectivo'}</span>
                          )}
                        </div>
                      </td>
                      <td>
                        <span
                          className="inline-flex rounded-full border px-2.5 py-0.5 text-xs font-bold"
                          style={{
                            backgroundColor: isOk
                              ? 'var(--ok-bg)'
                              : isVoided
                                ? 'var(--danger-bg)'
                                : 'var(--warn-bg)',
                            borderColor: isOk
                              ? 'var(--ok-border)'
                              : isVoided
                                ? 'var(--danger-border)'
                                : 'var(--warn-border)',
                            color: isOk
                              ? 'var(--ok-ink)'
                              : isVoided
                                ? 'var(--danger-ink)'
                                : 'var(--warn-ink)',
                          }}
                        >
                          {s.status === 'completed'
                            ? 'Completada'
                            : s.status === 'partially_returned'
                              ? 'Devuelta parcial'
                              : s.status === 'returned'
                                ? 'Devuelta'
                                : 'Anulada'}
                        </span>
                      </td>
                      <td className="text-right font-bold tabular-nums">
                        <div>{formatMoney(s.total)}</div>
                        {returnedAmt > 0 && s.status !== 'voided' && (
                          <button
                            type="button"
                            onClick={() => openReturnDetailForSale(s.id)}
                            className="mt-0.5 block w-full cursor-pointer border-0 bg-transparent p-0 text-right text-xs leading-tight hover:underline"
                            title="Ver detalle de la devolución"
                          >
                            <span className="block font-semibold" style={{ color: 'var(--danger-ink)' }}>
                              Devuelto: -{formatMoney(returnedAmt)}
                            </span>
                            <span className="block font-bold" style={{ color: 'var(--ink)' }}>
                              Neto: {formatMoney(netAmt)}
                            </span>
                          </button>
                        )}
                      </td>
                      <td className="text-right">
                        <ActionsMenu
                          items={[
                            { label: 'Ver', icon: <Eye size={15} />, onClick: () => void handlePreviewDrawer(s.id) },
                            {
                              label: 'Ver devolución',
                              icon: <RotateCcw size={15} />,
                              onClick: () => openReturnDetailForSale(s.id),
                              hidden: !hasReturns,
                            },
                            { label: 'Copia 80 mm', icon: <Printer size={15} />, onClick: () => void handleReprint(s.id) },
                            { label: 'Descargar PDF', icon: <FileDown size={15} />, onClick: () => void handleDownloadPdf(s.id) },
                            {
                              label: 'WhatsApp',
                              icon: <MessageCircle size={15} />,
                              onClick: () => void handleShareWhatsApp(s.id),
                            },
                            {
                              label: 'Cambiar fecha',
                              icon: <CalendarClock size={15} />,
                              onClick: () => void handlePreviewDrawer(s.id, true),
                              hidden: !isAdmin,
                            },
                            {
                              label: 'Devolución',
                              icon: <RotateCcw size={15} />,
                              onClick: () => void handleOpenReturn(s.id),
                              hidden: !hasPermission('sales.return') || s.status === 'returned' || s.status === 'voided',
                            },
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </BentoCard>
        </div>
      )}

      {/* Modal selector de venta para iniciar devolución desde la vista de Devoluciones */}
      {salePickerOpen && (
        <div
          className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Seleccionar factura para devolución"
        >
          <div className="modal-panel flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden">
            <div className="flex items-center justify-between border-b px-5 py-4" style={{ borderColor: 'var(--divider)' }}>
              <div>
                <h2 className="text-lg font-bold">Seleccionar Factura para Devolución</h2>
                <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                  Busque la venta por número de factura, nombre del cliente o producto vendido
                </p>
              </div>
              <button type="button" className="btn min-h-0 p-2" onClick={() => setSalePickerOpen(false)} aria-label="Cerrar">
                <X size={16} />
              </button>
            </div>

            <div className="space-y-3 overflow-y-auto p-5">
              <div className="relative">
                <Search
                  size={16}
                  className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
                  style={{ color: 'var(--ink-subtle)' }}
                />
                <input
                  autoFocus
                  className="field-input pl-9 text-sm"
                  placeholder="Escriba N° de factura (#000015), cliente o artículo..."
                  value={salePickerQuery}
                  onChange={(e) => setSalePickerQuery(e.target.value)}
                />
              </div>

              {eligibleSalesForReturn.length === 0 ? (
                <div className="rounded-xl border p-6 text-center text-sm font-medium" style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)' }}>
                  No se encontraron ventas elegibles para devolución con ese criterio.
                </div>
              ) : (
                <div className="overflow-hidden rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                  <table className="data-table">
                    <thead>
                      <tr className="text-left">
                        <th>Factura</th>
                        <th>Fecha</th>
                        <th>Cliente</th>
                        <th className="text-right">Total</th>
                        <th className="text-right">Acción</th>
                      </tr>
                    </thead>
                    <tbody>
                      {eligibleSalesForReturn.map((s) => {
                        const cust = s.customer_id ? customerMap.get(s.customer_id) : undefined;
                        return (
                          <tr key={s.id}>
                            <td className="font-bold tabular-nums">#{String(s.folio).padStart(6, '0')}</td>
                            <td className="tabular-nums">{new Date(s.created_at).toLocaleString('es-NI')}</td>
                            <td className="font-semibold">{cust?.name ?? 'Consumidor final'}</td>
                            <td className="text-right font-bold tabular-nums">{formatMoney(s.total)}</td>
                            <td className="text-right">
                              <button
                                type="button"
                                className="btn btn-primary min-h-0 px-3 py-1.5 text-xs"
                                onClick={() => void handleOpenReturn(s.id)}
                              >
                                <RotateCcw size={13} /> Seleccionar
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal de devolución parcial/total, nota de crédito o anulación (RF-09) */}
      {returnDoc && (
        <div
          className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Gestionar devolución o nota de crédito"
        >
          <form
            onSubmit={handleSubmitReturn}
            className="modal-panel flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between border-b px-5 py-4" style={{ borderColor: 'var(--divider)' }}>
              <div>
                <h2 className="text-lg font-bold">
                  Devolución / Nota de crédito · Factura #{String(returnDoc.sale.folio).padStart(6, '0')}
                </h2>
                <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                  Cliente: {returnDoc.customer?.name ?? 'Consumidor final'} · Reingresa existencias al Kardex automáticamente
                </p>
              </div>
              <button type="button" className="btn min-h-0 p-2" onClick={() => setReturnDoc(null)} aria-label="Cerrar">
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5 text-sm">
              {hasPermission('sales.void') && (
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={isVoid}
                  onClick={() => setIsVoid((v) => !v)}
                  className="flex w-full items-center gap-3 rounded-xl border-2 px-4 py-3 text-left transition-colors"
                  style={{
                    borderColor: isVoid ? 'var(--danger-ink)' : 'var(--border-strong)',
                    backgroundColor: isVoid ? 'var(--danger-bg)' : 'var(--surface)',
                    color: isVoid ? 'var(--danger-ink)' : 'var(--ink)',
                  }}
                >
                  <span
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border-2"
                    style={{
                      borderColor: isVoid ? 'var(--danger-ink)' : 'var(--border-strong)',
                      backgroundColor: isVoid ? 'var(--danger-ink)' : 'transparent',
                      color: '#ffffff',
                    }}
                  >
                    {isVoid && <Check size={16} strokeWidth={3} />}
                  </span>
                  <span>
                    <span className="block text-sm font-extrabold">Anular comprobante completo</span>
                    <span className="block text-xs font-medium" style={{ color: isVoid ? 'var(--danger-ink)' : 'var(--ink-muted)' }}>
                      {isVoid ? 'Marcado: se devolverán todos los artículos pendientes' : 'Desmarcado: devolución parcial por artículo'}
                    </span>
                  </span>
                </button>
              )}

              {!isVoid && (
                <div className="overflow-hidden rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                  <table className="data-table">
                    <thead>
                      <tr className="text-left">
                        <th>Artículo</th>
                        <th className="text-right">Pendiente</th>
                        <th className="text-right">Cant. a devolver</th>
                      </tr>
                    </thead>
                    <tbody>
                      {returnDoc.items.map((it) => {
                        const available = round2(it.quantity - it.returned_quantity);
                        return (
                          <tr key={it.id}>
                            <td className="font-semibold">{it.description}</td>
                            <td className="text-right tabular-nums">{formatQty(available)}</td>
                            <td className="text-right">
                              <input
                                type="number"
                                min={0}
                                max={available}
                                step={qtyAllowsDecimal(it.product_id) ? '0.001' : '1'}
                                disabled={available <= 0}
                                className="h-9 w-28 rounded-lg border px-2.5 text-right text-sm font-bold tabular-nums"
                                style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
                                value={returnQtys[it.id] ?? 0}
                                onChange={(e) =>
                                  setReturnQtys({
                                    ...returnQtys,
                                    [it.id]: Math.min(available, Math.max(0, Number(e.target.value))),
                                  })
                                }
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-bold">Motivo obligatorio *</label>
                  <input
                    required
                    className="field-input text-sm"
                    value={returnReason}
                    onChange={(e) => setReturnReason(e.target.value)}
                    placeholder="Ej. Cambio de medida dentro de los 15 días"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold">Destino del saldo ({formatMoney(returnTotal)})</label>
                  <select
                    className="field-input text-sm"
                    value={refundMethod}
                    onChange={(e) => setRefundMethod(e.target.value as typeof refundMethod)}
                  >
                    <option value="store_credit" disabled={!returnDoc.customer}>
                      Nota de crédito / Saldo a favor {returnDoc.customer ? `(${returnDoc.customer.name})` : '(requiere cliente)'}
                    </option>
                    <option value="transfer">Reembolso por transferencia</option>
                    <option value="card">Reversión a tarjeta</option>
                    <option value="cash">Efectivo de gaveta</option>
                  </select>
                </div>
              </div>

              {refundMethod === 'cash' && cashRefundNeeded > 0 && (
                <div className="space-y-2 rounded-xl border p-3.5" style={{ borderColor: 'var(--divider)' }}>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold">Piezas que salen de gaveta ({formatMoney(cashRefundNeeded)}) · opcional</span>
                    <button type="button" className="font-bold underline" onClick={autoFillRefundCoins}>
                      Calcular óptimo de gaveta
                    </button>
                  </div>
                  <DenominationGrid
                    denominations={denominations}
                    counts={refundCounts}
                    onChange={setRefundCounts}
                    availableInDrawer={drawer}
                    compact
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t px-5 py-4 text-sm" style={{ borderColor: 'var(--divider)' }}>
              <span className="font-bold tabular-nums">Total devolución: {formatMoney(returnTotal)}</span>
              <div className="flex gap-2">
                <button type="button" className="btn text-sm" onClick={() => setReturnDoc(null)}>
                  Cancelar
                </button>
                <button type="submit" disabled={submitting || returnTotal <= 0} className="btn btn-primary text-sm">
                  {submitting ? 'Procesando...' : 'Aplicar devolución'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      <SalesImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={() => void loadSalesBundle()}
      />

      <SaleDetailModal
        doc={saleDetail}
        startWithDateEdit={saleDetailDateEdit}
        onClose={() => {
          setSaleDetail(null);
          setSaleDetailDateEdit(false);
        }}
        returnedAmount={saleDetail && saleById.has(saleDetail.sale.id) ? returnInfoOf(saleDetail.sale).returned : undefined}
        onViewReturns={
          saleDetail && (returnsBySaleId.get(saleDetail.sale.id)?.length ?? 0) > 0
            ? (doc) => openReturnDetailForSale(doc.sale.id)
            : undefined
        }
        onReprint={(doc) => {
          void logClientAuditEvent('sales.reprint', 'sales', doc.sale.id, { folio: doc.sale.folio }, selectedRegister?.id);
          openReceipt({ ...doc, isReprint: true }, false);
        }}
        onReturn={
          hasPermission('sales.return')
            ? (doc) => {
                setSaleDetail(null);
                void handleOpenReturn(doc.sale.id);
              }
            : undefined
        }
        onChangeDate={
          isAdmin
            ? async (doc, newDateIso, reason) => {
                const updated = await updateSaleDate(doc.sale.id, newDateIso, reason);
                setSaleDetail(updated);
                notify('Fecha de la venta actualizada', 'ok');
                void loadSalesBundle();
              }
            : undefined
        }
      />

      <ReturnDetailModal
        records={returnDetail?.records ?? null}
        saleTotal={returnDetail?.saleTotal}
        onClose={() => setReturnDetail(null)}
        onViewSale={(saleId) => void handlePreviewDrawer(saleId)}
        onReprint={(saleId) => void handleReprint(saleId)}
      />
    </BentoGrid>
  );
}
