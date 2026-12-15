import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Database,
  FileText,
  LayoutGrid,
  Lock,
  MapPin,
  PauseCircle,
  PlayCircle,
  Plus,
  ScanBarcode,
  Search,
  ShoppingCart,
  Trash2,
  Unlock,
  Vault,
  X,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { DenominationGrid, countsToBreakdown, emptyDenominationCounts } from '@/components/DenominationGrid';
import { ProductFormModal } from '@/components/ProductFormModal';
import { useApp } from '@/context/AppContext';
import { breakdownTotal, mergeBreakdown, planChange, type Breakdown } from '@/lib/coinChange';
import { formatMoney, formatQty, parseDecimal, round2 } from '@/lib/money';
import { computeMarginFromPrice, priceCartLine } from '@/lib/pricing';
import { getHardwareConfig, kickCashDrawer } from '@/services/hardwareService';
import {
  createQuote,
  logClientAuditEvent,
  processPosSale,
  seedDemoHardwareCatalog,
} from '@/services/posBackend';
import type { PaymentMethod } from '@/types/database';
import type { PosSalePayload } from '@/types/domain';

interface PaymentDraft {
  id: string;
  method: PaymentMethod;
  amount: number;
  reference: string;
}

const FRACTION_PRESETS: ReadonlyArray<readonly [string, number]> = [
  ['1/4', 0.25],
  ['1/2', 0.5],
  ['3/4', 0.75],
  ['1', 1],
];

const METHOD_NAMES: Record<PaymentMethod, string> = {
  cash: 'Efectivo',
  transfer: 'Transf.',
  card: 'Tarjeta',
  credit: 'Crédito',
  store_credit: 'Nota cr.',
};

const PAYMENT_TAB_OPTIONS: ReadonlyArray<{ value: PaymentMethod; label: string }> = [
  { value: 'cash', label: 'Efectivo' },
  { value: 'transfer', label: 'Transf.' },
  { value: 'card', label: 'Tarjeta' },
  { value: 'credit', label: 'Crédito' },
  { value: 'store_credit', label: 'Nota cr.' },
];

export function PosPage() {
  const {
    ctx,
    catalog,
    searchIndex,
    customers,
    selectedRegister,
    activeSession,
    drawer,
    lowCoins,
    hasPermission,
    cartLines,
    cartCustomerId,
    setCartCustomerId,
    cartQuoteId,
    cartNotes,
    setCartNotes,
    globalDiscountPct,
    setGlobalDiscountPct,
    addProductToCart,
    updateCartLine,
    removeCartLine,
    clearCart,
    heldCarts,
    holdCurrentCart,
    resumeHeldCart,
    discardHeldCart,
    refreshCatalog,
    refreshCustomers,
    refreshSession,
    openReceipt,
    notify,
    directPosScan,
    setDirectPosScan,
  } = useApp();

  const navigate = useNavigate();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const paymentSectionRef = useRef<HTMLDivElement | null>(null);

  const [query, setQuery] = useState('');
  const [leftView, setLeftView] = useState<'cart' | 'catalog'>('cart');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');
  const [quickCreateOpen, setQuickCreateOpen] = useState(false);
  const [unlockedPrices, setUnlockedPrices] = useState<Record<string, boolean>>({});
  const [qtyDrafts, setQtyDrafts] = useState<Record<string, string>>({});

  const [payments, setPayments] = useState<PaymentDraft[]>([
    { id: 'primary', method: 'cash', amount: 0, reference: '' },
  ]);
  const [mixedMode, setMixedMode] = useState(false);
  const [receivedCounts, setReceivedCounts] = useState<Record<string, number>>({});
  const [showDenomGrid, setShowDenomGrid] = useState(false);
  const [showLowCoinsDetail, setShowLowCoinsDetail] = useState(false);
  const [roundingChoice, setRoundingChoice] = useState<'none' | 'above' | 'below'>('none');
  const [printTicket, setPrintTicket] = useState<boolean>(() => getHardwareConfig().autoPrintReceipt);
  const [submitting, setSubmitting] = useState(false);
  const [quoteSaving, setQuoteSaving] = useState(false);

  const denominations = useMemo(() => ctx?.denominations ?? [], [ctx]);

  useEffect(() => {
    if (denominations.length > 0 && Object.keys(receivedCounts).length === 0) {
      setReceivedCounts(emptyDenominationCounts(denominations));
    }
  }, [denominations, receivedCounts]);

  const searchOut = useMemo(() => searchIndex.search(query, 24), [searchIndex, query]);

  const quickCatalogItems = useMemo(() => {
    const allActive = catalog.products
      .filter((p) => p.active)
      .map((p) => searchIndex.getById(p.id))
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    const filtered =
      selectedCategoryId === 'all'
        ? allActive
        : allActive.filter((item) => item.product.category_id === selectedCategoryId);
    return filtered.slice(0, 24);
  }, [catalog.products, searchIndex, selectedCategoryId]);

  const activeCategories = useMemo(
    () => catalog.categories,
    [catalog.categories],
  );

  const pricedLines = useMemo(
    () =>
      cartLines.map((line) => ({
        line,
        calc: priceCartLine({
          quantity: line.quantity,
          factor: line.factor,
          unitPrice: line.unitPrice,
          discountAmount: line.discountAmount,
          isTaxable: line.isTaxable,
          taxRate: line.taxRate,
          unitCostBase: line.unitCostBase,
        }),
      })),
    [cartLines],
  );

  const totals = useMemo(() => {
    let gross = 0;
    let discount = 0;
    let subtotal = 0;
    let tax = 0;
    for (const p of pricedLines) {
      gross = round2(gross + p.calc.gross);
      discount = round2(discount + p.calc.discount);
      subtotal = round2(subtotal + p.calc.subtotal);
      tax = round2(tax + p.calc.taxAmount);
    }
    return {
      gross,
      discount,
      subtotal,
      tax,
      total: round2(subtotal + tax),
    };
  }, [pricedLines]);

  useEffect(() => {
    if (!mixedMode) {
      setPayments((prev) => {
        const first = prev[0] ?? { id: 'primary', method: 'cash' as PaymentMethod, amount: totals.total, reference: '' };
        if (first.amount === totals.total && prev.length === 1) return prev;
        return [{ ...first, amount: totals.total }];
      });
    }
  }, [totals.total, mixedMode]);

  const selectedCustomer = useMemo(
    () => (cartCustomerId ? customers.find((c) => c.id === cartCustomerId) ?? null : null),
    [customers, cartCustomerId],
  );

  const cashPaymentAmount = useMemo(
    () => round2(payments.filter((p) => p.method === 'cash').reduce((a, p) => a + (Number(p.amount) || 0), 0)),
    [payments],
  );

  const nonCashSum = useMemo(
    () => round2(payments.filter((p) => p.method !== 'cash').reduce((a, p) => a + (Number(p.amount) || 0), 0)),
    [payments],
  );

  const receivedBreakdown: Breakdown = useMemo(
    () => countsToBreakdown(denominations, receivedCounts),
    [denominations, receivedCounts],
  );
  const receivedTotal = useMemo(() => round2(breakdownTotal(receivedBreakdown)), [receivedBreakdown]);

  const drawerPlusReceived = useMemo(() => {
    try {
      return mergeBreakdown(drawer, receivedBreakdown, 1);
    } catch {
      return drawer;
    }
  }, [drawer, receivedBreakdown]);

  const rawChangeNeeded = useMemo(
    () => (cashPaymentAmount > 0 ? Math.max(0, round2(receivedTotal - cashPaymentAmount)) : 0),
    [cashPaymentAmount, receivedTotal],
  );

  const changePlan = useMemo(
    () => planChange(rawChangeNeeded, drawerPlusReceived),
    [rawChangeNeeded, drawerPlusReceived],
  );

  useEffect(() => {
    setRoundingChoice('none');
  }, [rawChangeNeeded, receivedTotal]);

  const effectiveChange = useMemo(() => {
    if (cashPaymentAmount <= 0 || rawChangeNeeded <= 0) {
      return { breakdown: [] as Breakdown, amount: 0, rounding: 0, possible: true };
    }
    if (changePlan.exact) {
      return { breakdown: changePlan.exact.breakdown, amount: changePlan.exact.amount, rounding: 0, possible: true };
    }
    if (roundingChoice === 'above' && changePlan.above && Math.abs(changePlan.above.amount - rawChangeNeeded) <= 1) {
      const diff = round2(changePlan.above.amount - rawChangeNeeded);
      return { breakdown: changePlan.above.breakdown, amount: changePlan.above.amount, rounding: diff, possible: true };
    }
    if (roundingChoice === 'below' && changePlan.below && Math.abs(rawChangeNeeded - changePlan.below.amount) <= 1) {
      const diff = round2(changePlan.below.amount - rawChangeNeeded);
      return { breakdown: changePlan.below.breakdown, amount: changePlan.below.amount, rounding: diff, possible: true };
    }
    return { breakdown: [] as Breakdown, amount: 0, rounding: 0, possible: false };
  }, [cashPaymentAmount, rawChangeNeeded, changePlan, roundingChoice]);

  const addQuickBill = (billValue: number) => {
    const key = String(billValue);
    setReceivedCounts((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
  };

  const fillExactCashDenominations = () => {
    if (cashPaymentAmount <= 0) return;
    let remaining = round2(cashPaymentAmount);
    const next = emptyDenominationCounts(denominations);
    const sorted = [...denominations].sort((a, b) => b.value - a.value);
    for (const d of sorted) {
      if (remaining <= 0) break;
      const qty = Math.floor(round2(remaining / d.value) + 1e-6);
      if (qty > 0) {
        next[String(d.value)] = qty;
        remaining = round2(remaining - qty * d.value);
      }
    }
    setReceivedCounts(next);
  };

  const handleConfirmSale = async () => {
    if (!ctx || !selectedRegister) return;
    if (cartLines.length === 0) {
      notify('Agregue al menos un artículo al carrito.', 'warn');
      return;
    }
    if (!activeSession) {
      notify('Abra primero el turno de caja con su fondo por denominación.', 'warn');
      navigate('/cash');
      return;
    }

    const activePayments = payments.filter((p) => p.amount > 0);
    if (activePayments.length === 0) {
      notify('Indique el método y monto de pago.', 'warn');
      return;
    }

    if (cashPaymentAmount > 0) {
      if (receivedTotal + 0.001 < cashPaymentAmount) {
        notify(`Faltan ${formatMoney(cashPaymentAmount - receivedTotal)} en efectivo recibido.`, 'warn');
        setShowDenomGrid(true);
        return;
      }
      if (!effectiveChange.possible) {
        notify('La gaveta no tiene piezas suficientes para formar el vuelto exacto.', 'danger');
        setShowDenomGrid(true);
        return;
      }
    }

    const adjustedCashPay = cashPaymentAmount > 0 ? round2(receivedTotal - effectiveChange.amount) : 0;
    const finalPayments = activePayments.map((p) =>
      p.method === 'cash'
        ? { method: p.method, amount: adjustedCashPay, reference: p.reference || undefined }
        : { method: p.method, amount: round2(p.amount), reference: p.reference || undefined },
    );

    const sumPaid = round2(finalPayments.reduce((a, p) => a + p.amount, 0));
    if (Math.abs(sumPaid + effectiveChange.rounding - totals.total) > 0.004) {
      notify(
        `La suma de pagos (${formatMoney(sumPaid)}) no coincide con el total (${formatMoney(totals.total)}).`,
        'warn',
      );
      return;
    }

    const creditUsed = finalPayments.some((p) => p.method === 'credit' || p.method === 'store_credit');
    if (creditUsed && !selectedCustomer) {
      notify('Seleccione un cliente para cobrar al crédito o usar nota de crédito.', 'warn');
      return;
    }

    setSubmitting(true);
    try {
      const payload: PosSalePayload = {
        client_uuid: crypto.randomUUID(),
        session_id: activeSession.id,
        customer_id: cartCustomerId,
        quote_id: cartQuoteId,
        notes: cartNotes.trim() || undefined,
        items: cartLines.map((l) => ({
          product_id: l.productId,
          presentation_id: l.presentationId,
          quantity: l.quantity,
          unit_price: l.unitPrice,
          discount: l.discountAmount,
        })),
        payments: finalPayments,
        received_breakdown: cashPaymentAmount > 0 ? receivedBreakdown : [],
        change_breakdown: cashPaymentAmount > 0 ? effectiveChange.breakdown : [],
        cash_rounding: effectiveChange.rounding,
      };

      const { doc, queuedOffline } = await processPosSale(payload, selectedRegister.id);

      if (cashPaymentAmount > 0) {
        const kick = await kickCashDrawer(selectedRegister.drawer_pin);
        if (!kick.ok && getHardwareConfig().transport !== 'none') {
          void logClientAuditEvent(
            'pos.drawer_failed',
            'sales',
            doc.sale.id,
            { folio: doc.sale.folio, message: kick.message },
            selectedRegister.id,
          );
          notify(`Venta registrada, pero CAJA 3 reportó: ${kick.message}`, 'warn');
        }
      }

      clearCart(false);
      setLeftView('cart');
      setReceivedCounts(emptyDenominationCounts(denominations));
      setMixedMode(false);
      setUnlockedPrices({});
      setQtyDrafts({});

      await Promise.all([refreshCatalog(), refreshCustomers(), refreshSession()]);

      notify(
        queuedOffline
          ? `Venta #${doc.sale.folio} guardada en cola offline.`
          : `Venta #${doc.sale.folio} registrada (${formatMoney(doc.sale.total)}).`,
        'ok',
      );
      openReceipt(doc, printTicket);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveAsQuote = async () => {
    if (!ctx || cartLines.length === 0) return;
    setQuoteSaving(true);
    try {
      const { quote } = await createQuote({
        branch_id: ctx.branch.id,
        customer_id: cartCustomerId,
        customer_name: selectedCustomer?.name ?? 'Consumidor final',
        valid_days: 15,
        notes: cartNotes,
        items: pricedLines.map(({ line, calc }) => ({
          product_id: line.productId,
          presentation_id: line.presentationId,
          description: line.presentationName ? `${line.name} (${line.presentationName})` : line.name,
          quantity: line.quantity,
          factor: line.factor,
          unit_price: line.unitPrice,
          discount: calc.discount,
          tax_rate: calc.taxRate,
          tax_amount: calc.taxAmount,
          subtotal: calc.subtotal,
          total: calc.total,
        })),
      });
      notify(`Cotización #${quote.folio} creada sin descontar inventario.`, 'ok');
      navigate('/quotes');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setQuoteSaving(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === 'F6') {
        e.preventDefault();
        holdCurrentCart();
      } else if (e.key === 'F8') {
        e.preventDefault();
        setShowDenomGrid((v) => !v);
        paymentSectionRef.current?.scrollIntoView({ behavior: 'smooth' });
      } else if (e.key === 'F9' || (e.ctrlKey && e.key === 'Enter')) {
        e.preventDefault();
        if (!submitting) void handleConfirmSale();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  if (!ctx) return null;

  const canQuickCreate = hasPermission('pos.create_product') || hasPermission('catalog.edit');
  const canEditPrice = hasPermission('pos.edit_price');

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    const trimmed = query.trim();
    if (!trimmed) return;
    e.preventDefault();
    const barcodeHit = searchIndex.findByBarcode(trimmed);
    if (barcodeHit) {
      addProductToCart(barcodeHit.item.product.id, barcodeHit.presentation?.id ?? null, 1);
      setLeftView('cart');
      setQuery('');
      return;
    }
    if (searchOut.results.length === 1) {
      addProductToCart(searchOut.results[0].product.id, null, 1);
      setLeftView('cart');
      setQuery('');
    }
  };

  const showQuickCatalog = cartLines.length === 0 || leftView === 'catalog';

  const renderQuickCatalogGrid = () => (
    <div className="flex flex-1 flex-col overflow-hidden">
      {/* Encabezado compacto de estado de lector y filtro por departamentos */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
      >
        <div className="flex items-center gap-2 text-xs">
          <span
            className="inline-flex h-6 w-6 items-center justify-center rounded-lg"
            style={{ backgroundColor: 'var(--ok-bg)', color: 'var(--ok-ink)' }}
          >
            <ScanBarcode size={14} />
          </span>
          <span className="font-semibold">Catálogo táctil rápido</span>
          <span className="hidden sm:inline" style={{ color: 'var(--ink-muted)' }}>
            · Lector 3nStar activo o toque un artículo para agregar
          </span>
        </div>

        {cartLines.length > 0 && (
          <button
            type="button"
            className="btn btn-primary min-h-0 px-3 py-1 text-xs tabular-nums"
            onClick={() => setLeftView('cart')}
          >
            <ShoppingCart size={13} />
            <span>
              Ver carrito ({cartLines.length}) · {formatMoney(totals.total)}
            </span>
          </button>
        )}
      </div>

      {activeCategories.length > 0 && (
        <div
          className="flex items-center gap-1.5 overflow-x-auto border-b px-4 py-2"
          style={{ borderColor: 'var(--border)' }}
        >
          <button
            type="button"
            onClick={() => setSelectedCategoryId('all')}
            className="shrink-0 cursor-pointer rounded-full border px-3 py-1 text-[11px] font-medium transition-colors"
            style={{
              backgroundColor: selectedCategoryId === 'all' ? 'var(--accent)' : 'var(--surface)',
              borderColor: selectedCategoryId === 'all' ? 'var(--accent)' : 'var(--border)',
              color: selectedCategoryId === 'all' ? 'var(--accent-ink)' : 'var(--ink-muted)',
            }}
          >
            Todos ({catalog.products.filter((p) => p.active).length})
          </button>
          {activeCategories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setSelectedCategoryId(cat.id)}
              className="shrink-0 cursor-pointer rounded-full border px-3 py-1 text-[11px] font-medium transition-colors"
              style={{
                backgroundColor: selectedCategoryId === cat.id ? 'var(--accent)' : 'var(--surface)',
                borderColor: selectedCategoryId === cat.id ? 'var(--accent)' : 'var(--border)',
                color: selectedCategoryId === cat.id ? 'var(--accent-ink)' : 'var(--ink-muted)',
              }}
            >
              {cat.name}
            </button>
          ))}
        </div>
      )}

      {catalog.products.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <div
            className="mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl"
            style={{ backgroundColor: 'var(--surface-muted)', color: 'var(--ink-muted)' }}
          >
            <ScanBarcode size={22} strokeWidth={1.75} />
          </div>
          <h2 className="text-sm font-semibold">Catálogo vacío · Listo para iniciar</h2>
          <p className="mt-1 max-w-sm text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
            Cree su primer artículo ferretero o cargue el catálogo demostrativo para probar facturación y gaveta CAJA 3.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            {canQuickCreate && (
              <button
                type="button"
                className="btn btn-primary text-xs"
                onClick={() => setQuickCreateOpen(true)}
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
                  notify('Artículos de prueba [DEMO] cargados.', 'ok');
                }}
              >
                <Database size={14} /> Cargar catálogo de prueba [DEMO]
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-3.5">
          <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
            {quickCatalogItems.map((item) => {
              const p = item.product;
              const snap = computeMarginFromPrice(p.cost, p.price, p.is_taxable, p.tax_rate);
              const outOfStock = !p.is_kit && p.stock <= 0;
              const lowStock = !p.is_kit && p.stock > 0 && p.stock <= p.min_stock;
              const blocked = outOfStock && !ctx.branch.allow_negative_stock;
              const inCartQty = cartLines
                .filter((l) => l.productId === p.id)
                .reduce((acc, l) => acc + l.quantity * l.factor, 0);

              return (
                <motion.div
                  key={p.id}
                  whileHover={blocked ? undefined : { y: -2 }}
                  className="flex flex-col justify-between rounded-2xl border p-3 transition-colors"
                  style={{
                    backgroundColor: 'var(--surface)',
                    borderColor: inCartQty > 0 ? 'var(--brand-emerald)' : 'var(--border)',
                    boxShadow: 'var(--shadow-xs)',
                  }}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className="truncate rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{ backgroundColor: 'var(--surface-muted)', color: 'var(--ink-muted)' }}
                      >
                        {item.categoryName ?? 'General'}
                      </span>
                      <span
                        className="shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold tabular-nums"
                        style={{
                          backgroundColor: p.is_kit
                            ? 'var(--surface-muted)'
                            : outOfStock
                              ? 'var(--danger-bg)'
                              : lowStock
                                ? 'var(--warn-bg)'
                                : 'var(--ok-bg)',
                          borderColor: p.is_kit
                            ? 'var(--border)'
                            : outOfStock
                              ? 'var(--danger-border)'
                              : lowStock
                                ? 'var(--warn-border)'
                                : 'var(--ok-border)',
                          color: p.is_kit
                            ? 'var(--ink)'
                            : outOfStock
                              ? 'var(--danger-ink)'
                              : lowStock
                                ? 'var(--warn-ink)'
                                : 'var(--ok-ink)',
                        }}
                      >
                        {p.is_kit
                          ? 'Kit'
                          : outOfStock
                            ? 'Agotado'
                            : `${formatQty(p.stock)} ${item.unitAbbr ?? 'und'}`}
                      </span>
                    </div>

                    <div className="mt-2 line-clamp-2 text-xs font-semibold leading-snug">
                      {p.name}
                    </div>

                    <div
                      className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {p.sku && <span className="font-mono">{p.sku}</span>}
                      {p.aisle && (
                        <span className="inline-flex items-center gap-0.5">
                          <MapPin size={10} /> P-{p.aisle}
                          {p.shelf ? `/${p.shelf}` : ''}
                        </span>
                      )}
                      {inCartQty > 0 && (
                        <span className="font-semibold" style={{ color: 'var(--ok-ink)' }}>
                          · En carrito: {formatQty(inCartQty)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5 border-t pt-2.5" style={{ borderColor: 'var(--border)' }}>
                    <div className="tabular-nums">
                      <div className="text-sm font-bold">{formatMoney(snap.finalPrice)}</div>
                      <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                        por {item.unitAbbr ?? 'und'} {p.is_taxable ? 'c/IVA' : 'Exento'}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        disabled={blocked}
                        onClick={() => addProductToCart(p.id, null, 1)}
                        className="btn btn-primary min-h-0 px-2.5 py-1.5 text-[11px]"
                      >
                        <Plus size={12} /> {item.unitAbbr ?? 'Und'}
                      </button>
                      {item.presentations.slice(0, 1).map((pr) => (
                        <button
                          key={pr.id}
                          type="button"
                          disabled={blocked}
                          onClick={() => addProductToCart(p.id, pr.id, 1)}
                          className="btn min-h-0 px-2 py-1.5 text-[11px] tabular-nums"
                          title={`${pr.name} (x${pr.factor})`}
                        >
                          +{pr.name}
                        </button>
                      ))}
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <BentoGrid className="flex min-h-[calc(100vh-49px)] w-full flex-col overflow-x-hidden lg:flex-row">
      {/* Área izquierda ~65%: barra comando, búsqueda predictiva, catálogo táctil y carrito */}
      <section className="flex min-w-0 flex-col gap-3 p-3.5 lg:w-[65%] lg:basis-[65%] lg:p-4">
        {/* Buscador y alta rápida */}
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search
              size={16}
              className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2"
              style={{ color: 'var(--ink-subtle)' }}
            />
            <input
              ref={searchInputRef}
              className="field-input h-11 rounded-xl pr-14 pl-10 text-sm"
              style={{ boxShadow: 'var(--shadow-xs)' }}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder='Buscar producto, código, alias o medida (ej. teflón 1/2", clavo 2.5 in, 12 mm)...'
            />
            {query ? (
              <button
                type="button"
                className="absolute top-1/2 right-3 -translate-y-1/2 rounded p-0.5 opacity-60 hover:opacity-100"
                onClick={() => setQuery('')}
                aria-label="Limpiar búsqueda"
              >
                <X size={15} />
              </button>
            ) : (
              <span className="kbd-hint pointer-events-none absolute top-1/2 right-3 -translate-y-1/2">
                F2
              </span>
            )}
          </div>

          {canQuickCreate && (
            <button
              type="button"
              className="btn h-11 shrink-0 rounded-xl px-3.5 text-xs"
              onClick={() => setQuickCreateOpen(true)}
              title="Registrar nuevo artículo sin salir del POS"
            >
              <Plus size={15} />
              <span>Nuevo artículo</span>
            </button>
          )}
        </div>

        {/* Barra de modos (Carrito vs Catálogo táctil), escáner directo y ventas en espera */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            {cartLines.length > 0 && (
              <PillTabs
                layoutId="pos-left-workspace"
                size="sm"
                value={leftView}
                onChange={setLeftView}
                options={[
                  {
                    value: 'cart',
                    label: 'Carrito activo',
                    icon: <ShoppingCart size={12} />,
                    count: cartLines.length,
                  },
                  {
                    value: 'catalog',
                    label: 'Catálogo táctil',
                    icon: <LayoutGrid size={12} />,
                  },
                ]}
              />
            )}

            <label
              className="inline-flex cursor-pointer items-center gap-1.5 font-medium"
              style={{ color: 'var(--ink-muted)' }}
            >
              <input
                type="checkbox"
                className="rounded"
                checked={directPosScan}
                onChange={(e) => setDirectPosScan(e.target.checked)}
              />
              <span>Escáner directo al carrito</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {heldCarts.map((h) => (
              <div
                key={h.id}
                className="bento-card inline-flex items-center overflow-hidden rounded-full text-xs"
              >
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 px-3 py-1 font-medium hover:opacity-80"
                  onClick={() => {
                    resumeHeldCart(h.id);
                    setLeftView('cart');
                  }}
                  title="Retomar venta en espera"
                >
                  <PlayCircle size={13} />
                  <span>
                    {h.label} ({h.lines.length})
                  </span>
                </button>
                <button
                  type="button"
                  className="border-l px-2 py-1 opacity-60 hover:opacity-100"
                  style={{ borderColor: 'var(--divider)' }}
                  onClick={() => discardHeldCart(h.id)}
                  aria-label={`Descartar espera ${h.label}`}
                >
                  <X size={12} />
                </button>
              </div>
            ))}

            {cartLines.length > 0 && (
              <button
                type="button"
                className="btn min-h-0 px-2.5 py-1 text-xs"
                onClick={() => holdCurrentCart()}
              >
                <PauseCircle size={13} />
                <span>Poner en espera</span>
                <span className="kbd-hint">F6</span>
              </button>
            )}
          </div>
        </div>

        {/* Resultados predictivos y sugerencias RF-24 */}
        {query.trim() !== '' && (
          <div className="bento-card max-h-64 overflow-y-auto p-2.5">
            {searchOut.results.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-2.5 text-xs">
                <span style={{ color: 'var(--ink-muted)' }}>
                  Sin resultados para <strong style={{ color: 'var(--ink)' }}>"{query}"</strong>
                </span>
                {canQuickCreate ? (
                  <button
                    type="button"
                    className="btn btn-primary min-h-0 py-1.5 text-xs"
                    onClick={() => setQuickCreateOpen(true)}
                  >
                    <Plus size={14} /> Agregar "{query.trim()}"
                  </button>
                ) : (
                  <span style={{ color: 'var(--ink-muted)' }}>Solicite alta a un perfil autorizado.</span>
                )}
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                {searchOut.results.slice(0, 10).map((item) => {
                  const p = item.product;
                  const snap = computeMarginFromPrice(p.cost, p.price, p.is_taxable, p.tax_rate);
                  const outOfStock = !p.is_kit && p.stock <= 0;
                  return (
                    <div
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-2 py-2 text-xs transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-semibold">
                          {p.name}
                          {item.brandName && (
                            <span className="ml-1.5 font-normal" style={{ color: 'var(--ink-muted)' }}>
                              · {item.brandName}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {p.sku ? `${p.sku} · ` : ''}
                          {p.is_kit
                            ? 'Kit comercial'
                            : `Stock: ${formatQty(p.stock)} ${item.unitAbbr ?? 'und'}`}
                          {p.aisle ? ` · Pasillo ${p.aisle}${p.shelf ? `-${p.shelf}` : ''}` : ''}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={outOfStock && !ctx.branch.allow_negative_stock}
                          className="btn btn-primary min-h-0 px-2.5 py-1.5 text-xs tabular-nums"
                          onClick={() => {
                            addProductToCart(p.id, null, 1);
                            setLeftView('cart');
                            setQuery('');
                          }}
                        >
                          {item.unitAbbr ?? 'Base'} · {formatMoney(snap.finalPrice)}
                        </button>
                        {item.presentations.map((pr) => {
                          const prSnap = computeMarginFromPrice(
                            p.cost * pr.factor,
                            pr.price,
                            p.is_taxable,
                            p.tax_rate,
                          );
                          return (
                            <button
                              key={pr.id}
                              type="button"
                              disabled={outOfStock && !ctx.branch.allow_negative_stock}
                              className="btn min-h-0 px-2.5 py-1.5 text-xs tabular-nums"
                              onClick={() => {
                                addProductToCart(p.id, pr.id, 1);
                                setLeftView('cart');
                                setQuery('');
                              }}
                            >
                              {pr.name} · {formatMoney(prSnap.finalPrice)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {(searchOut.similar.length > 0 || searchOut.complements.length > 0) && (
              <div
                className="mt-2 grid gap-2 border-t pt-2.5 text-xs sm:grid-cols-2"
                style={{ borderColor: 'var(--divider)' }}
              >
                {searchOut.similar.length > 0 && (
                  <div>
                    <div className="mb-1.5 text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                      Equivalentes disponibles
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {searchOut.similar.map((s) => (
                        <button
                          key={s.product.id}
                          type="button"
                          className="btn min-h-0 px-2 py-1 text-[11px]"
                          onClick={() => {
                            addProductToCart(s.product.id, null, 1);
                            setLeftView('cart');
                            setQuery('');
                          }}
                        >
                          + {s.product.name} ({formatMoney(s.product.price)})
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {searchOut.complements.length > 0 && (
                  <div>
                    <div className="mb-1.5 text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                      Complementarios frecuentes
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {searchOut.complements.map((c) => (
                        <button
                          key={c.product.id}
                          type="button"
                          className="btn min-h-0 px-2 py-1 text-[11px]"
                          onClick={() => {
                            addProductToCart(c.product.id, null, 1);
                            setLeftView('cart');
                            setQuery('');
                          }}
                        >
                          + {c.product.name} ({formatMoney(c.product.price)})
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Contenedor principal Bento: Catálogo táctil o Carrito activo */}
        <BentoCard largeRadius className="flex flex-1 flex-col overflow-hidden">
          {showQuickCatalog ? (
            renderQuickCatalogGrid()
          ) : (
            <>
              <div className="flex-1 overflow-y-auto">
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Artículo</th>
                      <th>Cantidad</th>
                      <th className="text-right">P. Unit. (s/IVA)</th>
                      <th className="text-right">Desc. %</th>
                      <th className="text-right">Importe</th>
                      <th className="w-10" aria-label="Quitar" />
                    </tr>
                  </thead>
                  <tbody>
                    {pricedLines.map(({ line, calc }) => {
                      const catItem = searchIndex.getById(line.productId);
                      const isPriceEditable = (!line.priceLocked || unlockedPrices[line.lineId]) && canEditPrice;
                      const draftQty = qtyDrafts[line.lineId];

                      return (
                        <tr key={line.lineId}>
                          <td className="align-top">
                            <div className="font-semibold leading-snug">{line.name}</div>
                            <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              {line.isTaxable ? `IVA ${line.taxRate}%` : 'Exento'}
                              {!line.isKit && ` · Disp: ${formatQty(line.stockAvailable)} ${line.unitAbbr ?? 'und'}`}
                            </div>
                            {catItem && catItem.presentations.length > 0 && (
                              <select
                                aria-label={`Presentación de ${line.name}`}
                                className="mt-1.5 rounded-lg border px-2 py-1 text-xs"
                                style={{
                                  borderColor: 'var(--border)',
                                  backgroundColor: 'var(--surface)',
                                  color: 'var(--ink)',
                                }}
                                value={line.presentationId ?? ''}
                                onChange={(e) =>
                                  updateCartLine(line.lineId, { presentationId: e.target.value || null })
                                }
                              >
                                <option value="">Unidad base ({line.unitAbbr ?? 'und'} x1)</option>
                                {catItem.presentations.map((pr) => (
                                  <option key={pr.id} value={pr.id}>
                                    {pr.name} (x{pr.factor})
                                  </option>
                                ))}
                              </select>
                            )}
                          </td>

                          <td className="align-top">
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                inputMode="decimal"
                                aria-label={`Cantidad de ${line.name}`}
                                className="h-8 w-20 rounded-lg border px-2.5 text-right text-xs font-semibold tabular-nums"
                                style={{
                                  borderColor: 'var(--border)',
                                  backgroundColor: 'var(--surface)',
                                  color: 'var(--ink)',
                                }}
                                value={draftQty !== undefined ? draftQty : String(line.quantity)}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  setQtyDrafts((prev) => ({ ...prev, [line.lineId]: raw }));
                                  const num = parseDecimal(raw);
                                  if (Number.isFinite(num) && num > 0) {
                                    updateCartLine(line.lineId, { quantity: num });
                                  }
                                }}
                                onBlur={() =>
                                  setQtyDrafts((prev) => {
                                    const copy = { ...prev };
                                    delete copy[line.lineId];
                                    return copy;
                                  })
                                }
                              />
                              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                {line.unitAbbr ?? 'und'}
                              </span>
                            </div>

                            {line.allowFraction && (
                              <div
                                className="mt-1.5 inline-flex rounded-lg p-0.5"
                                style={{ backgroundColor: 'var(--surface-muted)' }}
                              >
                                {FRACTION_PRESETS.map(([label, val]) => {
                                  const selected = line.quantity === val;
                                  return (
                                    <button
                                      key={label}
                                      type="button"
                                      onClick={() => {
                                        setQtyDrafts((prev) => {
                                          const copy = { ...prev };
                                          delete copy[line.lineId];
                                          return copy;
                                        });
                                        updateCartLine(line.lineId, { quantity: val });
                                      }}
                                      className="rounded-md px-2 py-0.5 text-[11px] font-semibold transition-colors"
                                      style={{
                                        backgroundColor: selected ? 'var(--accent)' : 'transparent',
                                        color: selected ? 'var(--accent-ink)' : 'var(--ink-muted)',
                                      }}
                                    >
                                      {label}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </td>

                          <td className="text-right align-top">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <input
                                type="number"
                                min={0}
                                step="0.01"
                                disabled={!isPriceEditable}
                                aria-label={`Precio unitario de ${line.name}`}
                                className="h-8 w-24 rounded-lg border px-2.5 text-right text-xs font-semibold tabular-nums"
                                style={{
                                  borderColor: isPriceEditable ? 'var(--border)' : 'var(--divider)',
                                  backgroundColor: isPriceEditable ? 'var(--surface)' : 'var(--surface-muted)',
                                  color: 'var(--ink)',
                                }}
                                value={line.unitPrice}
                                onChange={(e) =>
                                  updateCartLine(line.lineId, { unitPrice: Number(e.target.value) })
                                }
                              />
                              {canEditPrice ? (
                                <button
                                  type="button"
                                  className="rounded-md p-1 opacity-70 hover:opacity-100"
                                  onClick={() =>
                                    setUnlockedPrices((prev) => ({
                                      ...prev,
                                      [line.lineId]: !prev[line.lineId],
                                    }))
                                  }
                                  title={isPriceEditable ? 'Bloquear precio' : 'Autorizar cambio de precio'}
                                  aria-label="Alternar bloqueo de precio"
                                >
                                  {isPriceEditable ? <Unlock size={13} /> : <Lock size={13} />}
                                </button>
                              ) : (
                                <span title="Precio unitario bloqueado" aria-label="Precio bloqueado">
                                  <Lock size={12} style={{ color: 'var(--ink-subtle)' }} />
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="text-right align-top">
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step="0.5"
                              aria-label={`Descuento porcentual en ${line.name}`}
                              className="h-8 w-16 rounded-lg border px-2 text-right text-xs font-medium tabular-nums"
                              style={{
                                borderColor: 'var(--border)',
                                backgroundColor: 'var(--surface)',
                                color: 'var(--ink)',
                              }}
                              value={line.discountPct}
                              onChange={(e) =>
                                updateCartLine(line.lineId, { discountPct: Number(e.target.value) })
                              }
                            />
                          </td>

                          <td className="text-right align-top tabular-nums">
                            <div className="font-semibold">{formatMoney(calc.total)}</div>
                            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              s/IVA {formatMoney(calc.subtotal)}
                            </div>
                          </td>

                          <td className="text-right align-top">
                            <button
                              type="button"
                              className="rounded-lg p-1.5 opacity-60 transition-opacity hover:opacity-100"
                              style={{ color: 'var(--danger-ink)' }}
                              onClick={() => removeCartLine(line.lineId)}
                              aria-label={`Quitar ${line.name} del carrito`}
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Pie limpio dentro de la tarjeta del carrito */}
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-t px-3.5 py-2.5 text-xs"
                style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <label className="font-medium" style={{ color: 'var(--ink-muted)' }}>
                    Desc. global %
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    className="field-input h-8 w-18 py-1 text-right text-xs font-semibold"
                    value={globalDiscountPct}
                    onChange={(e) => setGlobalDiscountPct(Number(e.target.value))}
                  />
                  <input
                    className="field-input h-8 w-52 py-1 text-xs"
                    placeholder="Nota u orden de compra..."
                    value={cartNotes}
                    onChange={(e) => setCartNotes(e.target.value)}
                  />
                </div>

                <div className="flex items-center gap-1.5">
                  {hasPermission('quotes.manage') && (
                    <button
                      type="button"
                      disabled={quoteSaving}
                      className="btn min-h-0 px-2.5 py-1.5 text-xs"
                      onClick={() => void handleSaveAsQuote()}
                    >
                      <FileText size={13} /> Guardar cotización
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-danger min-h-0 px-2.5 py-1.5 text-xs"
                    onClick={() => clearCart(true)}
                  >
                    Vaciar
                  </button>
                </div>
              </div>
            </>
          )}
        </BentoCard>
      </section>

      {/* Panel derecho ~35%: Tarjeta Hero de cobro, cliente, métodos de pago, denominaciones y confirmación */}
      <aside
        ref={paymentSectionRef}
        className="flex min-w-0 flex-col justify-between border-t p-3.5 lg:w-[35%] lg:basis-[35%] lg:border-t-0 lg:border-l lg:p-4"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
      >
        <div className="space-y-3">
          {/* Tarjeta Hero Fintech: Visor de Total a Cobrar */}
          <BentoCard hero className="p-4">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold tracking-wider uppercase" style={{ color: 'var(--hero-muted)' }}>
                Total a cobrar
              </span>
              <span
                className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium tabular-nums"
                style={{
                  borderColor: 'rgba(255,255,255,0.14)',
                  backgroundColor: 'rgba(255,255,255,0.07)',
                  color: 'var(--hero-ink)',
                }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: activeSession ? '#10b981' : '#f59e0b' }}
                />
                {selectedRegister?.code ?? 'CAJA'} · {cartLines.length} {cartLines.length === 1 ? 'línea' : 'líneas'}
              </span>
            </div>

            <div className="mt-1.5 text-3xl font-bold tracking-tight">
              <AnimatedCounter value={totals.total} format="currency" />
            </div>

            <div
              className="mt-3 grid grid-cols-3 gap-2 border-t pt-2.5 text-[11px] tabular-nums"
              style={{ borderColor: 'rgba(255,255,255,0.1)' }}
            >
              <div>
                <div style={{ color: 'var(--hero-muted)' }}>Subtotal s/IVA</div>
                <div className="font-semibold">{formatMoney(totals.subtotal)}</div>
              </div>
              <div>
                <div style={{ color: 'var(--hero-muted)' }}>Descuento</div>
                <div className="font-semibold">
                  {totals.discount > 0 ? `-${formatMoney(totals.discount)}` : 'C$ 0.00'}
                </div>
              </div>
              <div className="text-right">
                <div style={{ color: 'var(--hero-muted)' }}>IVA</div>
                <div className="font-semibold">{formatMoney(totals.tax)}</div>
              </div>
            </div>
          </BentoCard>

          {!activeSession && (
            <div
              className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs font-medium"
              style={{
                backgroundColor: 'var(--warn-bg)',
                borderColor: 'var(--warn-border)',
                color: 'var(--warn-ink)',
              }}
            >
              <span>Turno cerrado. Abra caja para facturar.</span>
              <button
                type="button"
                className="btn min-h-0 px-2.5 py-1 text-xs"
                onClick={() => navigate('/cash')}
              >
                <Vault size={13} /> Abrir caja
              </button>
            </div>
          )}

          {/* Alerta compacta y desplegable de bajo sencillo (RF-13) */}
          {activeSession && lowCoins.length > 0 && (
            <div
              className="rounded-xl border px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--warn-bg)',
                borderColor: 'var(--warn-border)',
                color: 'var(--warn-ink)',
              }}
            >
              <button
                type="button"
                className="flex w-full items-center justify-between gap-2 text-left font-medium"
                onClick={() => setShowLowCoinsDetail((v) => !v)}
              >
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle size={14} className="shrink-0" />
                  <span>Sencillo bajo en {lowCoins.length} denominación(es)</span>
                </span>
                {showLowCoinsDetail ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
              {showLowCoinsDetail && (
                <div className="mt-1.5 border-t pt-1.5 text-[11px] leading-relaxed" style={{ borderColor: 'var(--warn-border)' }}>
                  {lowCoins.map((c) => `C$ ${c.value}: ${c.qty} pza(s) (mín. ${c.threshold})`).join(' · ')}
                </div>
              )}
            </div>
          )}

          {/* Selector de cliente */}
          <div>
            <div className="mb-1 flex items-center justify-between text-xs">
              <label htmlFor="pos-customer" className="font-medium" style={{ color: 'var(--ink-muted)' }}>
                Cliente
              </label>
              {selectedCustomer && (
                <span className="text-[11px] font-medium tabular-nums" style={{ color: 'var(--ok-ink)' }}>
                  Cupo disp: {formatMoney(Math.max(0, selectedCustomer.credit_limit - selectedCustomer.balance))}
                  {selectedCustomer.store_credit > 0
                    ? ` · A favor: ${formatMoney(selectedCustomer.store_credit)}`
                    : ''}
                </span>
              )}
            </div>
            <select
              id="pos-customer"
              className="field-input text-xs"
              value={cartCustomerId ?? ''}
              onChange={(e) => setCartCustomerId(e.target.value || null)}
            >
              <option value="">Consumidor final (contado)</option>
              {customers
                .filter((c) => c.active)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} {c.credit_limit > 0 ? `· Cupo C$ ${c.credit_limit}` : ''}
                  </option>
                ))}
            </select>
          </div>

          {/* Método de pago segmentado con Motion layoutId y pagos mixtos RF-07 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium" style={{ color: 'var(--ink-muted)' }}>
                Método de pago
              </span>
              <button
                type="button"
                className="text-xs font-semibold hover:underline"
                style={{ color: 'var(--ink)' }}
                onClick={() => {
                  if (!mixedMode) {
                    setMixedMode(true);
                    setPayments([
                      { id: crypto.randomUUID(), method: 'cash', amount: totals.total, reference: '' },
                      { id: crypto.randomUUID(), method: 'transfer', amount: 0, reference: '' },
                    ]);
                  } else {
                    setMixedMode(false);
                    setPayments([{ id: 'primary', method: 'cash', amount: totals.total, reference: '' }]);
                  }
                }}
              >
                {mixedMode ? 'Pago único' : '+ Pago combinado'}
              </button>
            </div>

            {!mixedMode ? (
              <div className="space-y-2">
                <PillTabs
                  layoutId="pos-pay-method"
                  size="sm"
                  className="grid w-full grid-cols-5"
                  value={payments[0]?.method ?? 'cash'}
                  onChange={(m) =>
                    setPayments([{ id: 'primary', method: m, amount: totals.total, reference: '' }])
                  }
                  options={PAYMENT_TAB_OPTIONS}
                />
                {payments[0] && (payments[0].method === 'transfer' || payments[0].method === 'card') && (
                  <input
                    className="field-input h-9 text-xs"
                    placeholder="Referencia bancaria o voucher POS..."
                    value={payments[0].reference}
                    onChange={(e) => setPayments([{ ...payments[0], reference: e.target.value }])}
                  />
                )}
              </div>
            ) : (
              <div
                className="space-y-2 rounded-xl border p-2.5"
                style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}
              >
                {payments.map((p, idx) => (
                  <div key={p.id} className="grid grid-cols-12 items-center gap-1.5 text-xs">
                    <select
                      aria-label={`Método de pago ${idx + 1}`}
                      className="field-input col-span-5 min-h-0 py-1.5 text-xs"
                      value={p.method}
                      onChange={(e) => {
                        const copy = [...payments];
                        copy[idx] = { ...p, method: e.target.value as PaymentMethod };
                        setPayments(copy);
                      }}
                    >
                      {(['cash', 'transfer', 'card', 'credit', 'store_credit'] as PaymentMethod[]).map((m) => (
                        <option key={m} value={m}>
                          {METHOD_NAMES[m]}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      aria-label={`Monto de pago ${idx + 1}`}
                      className="field-input col-span-4 min-h-0 py-1.5 text-right text-xs font-semibold tabular-nums"
                      value={p.amount}
                      onChange={(e) => {
                        const copy = [...payments];
                        copy[idx] = { ...p, amount: Number(e.target.value) };
                        setPayments(copy);
                      }}
                    />
                    <input
                      className="field-input col-span-2 min-h-0 py-1.5 text-xs"
                      placeholder="Ref."
                      value={p.reference}
                      onChange={(e) => {
                        const copy = [...payments];
                        copy[idx] = { ...p, reference: e.target.value };
                        setPayments(copy);
                      }}
                    />
                    <button
                      type="button"
                      disabled={payments.length <= 1}
                      className="btn btn-ghost col-span-1 min-h-0 p-1"
                      onClick={() => setPayments(payments.filter((_, i) => i !== idx))}
                      aria-label="Eliminar línea de pago"
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
                <div className="flex items-center justify-between pt-0.5 text-[11px]">
                  <button
                    type="button"
                    className="font-medium hover:underline"
                    onClick={() =>
                      setPayments([
                        ...payments,
                        {
                          id: crypto.randomUUID(),
                          method: 'transfer',
                          amount: Math.max(0, round2(totals.total - cashPaymentAmount - nonCashSum)),
                          reference: '',
                        },
                      ])
                    }
                  >
                    + Agregar método
                  </button>
                  <span className="tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                    Cubierto: {formatMoney(round2(cashPaymentAmount + nonCashSum))} / {formatMoney(totals.total)}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Efectivo recibido y vuelto óptimo RF-12 */}
          {cashPaymentAmount > 0 && (
            <div
              className="space-y-2 rounded-2xl border p-3 text-xs"
              style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium" style={{ color: 'var(--ink-muted)' }}>
                  Efectivo recibido
                </span>
                <div className="flex items-center gap-2.5">
                  {receivedTotal > 0 && (
                    <button
                      type="button"
                      className="text-[11px] font-medium hover:underline"
                      style={{ color: 'var(--ink-muted)' }}
                      onClick={() => setReceivedCounts(emptyDenominationCounts(denominations))}
                    >
                      Reiniciar
                    </button>
                  )}
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline"
                    onClick={() => setShowDenomGrid((v) => !v)}
                  >
                    <span>{showDenomGrid ? 'Ocultar piezas' : 'Desglose'}</span>
                    <span className="kbd-hint">F8</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-5 gap-1.5">
                <button
                  type="button"
                  className="btn btn-primary min-h-0 px-2 py-1.5 text-xs font-semibold"
                  onClick={fillExactCashDenominations}
                >
                  Exacto
                </button>
                {[1000, 500, 200, 100, 50, 20, 10, 5, 1].map((val) => (
                  <button
                    key={val}
                    type="button"
                    className="btn min-h-0 px-2 py-1.5 text-xs font-medium tabular-nums"
                    onClick={() => addQuickBill(val)}
                  >
                    +{val}
                  </button>
                ))}
              </div>

              {showDenomGrid && (
                <DenominationGrid
                  denominations={denominations}
                  counts={receivedCounts}
                  onChange={setReceivedCounts}
                  availableInDrawer={drawer}
                  compact
                />
              )}

              <div
                className="space-y-1.5 rounded-xl border p-2.5 tabular-nums"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
              >
                <div className="flex justify-between">
                  <span style={{ color: 'var(--ink-muted)' }}>Recibido</span>
                  <span className="font-semibold">{formatMoney(receivedTotal)}</span>
                </div>
                <div className="flex justify-between">
                  <span style={{ color: 'var(--ink-muted)' }}>Vuelto a entregar</span>
                  <span className="font-bold" style={{ color: rawChangeNeeded > 0 ? 'var(--ok-ink)' : 'var(--ink)' }}>
                    {formatMoney(rawChangeNeeded)}
                  </span>
                </div>

                {rawChangeNeeded > 0 && changePlan.exact && (
                  <div
                    className="mt-1 rounded-lg border px-2.5 py-1.5 text-[11px]"
                    style={{
                      backgroundColor: 'var(--ok-bg)',
                      borderColor: 'var(--ok-border)',
                      color: 'var(--ok-ink)',
                    }}
                  >
                    <div className="font-semibold">
                      Entregar {changePlan.exact.pieces} pieza(s):
                    </div>
                    <div>
                      {changePlan.exact.breakdown.map((b) => `${b.qty} × C$ ${b.value}`).join(' + ')}
                    </div>
                  </div>
                )}

                {rawChangeNeeded > 0 && !changePlan.exact && (
                  <div
                    className="mt-1 space-y-1.5 rounded-lg border p-2 text-[11px]"
                    style={{
                      backgroundColor: 'var(--danger-bg)',
                      borderColor: 'var(--danger-border)',
                      color: 'var(--danger-ink)',
                    }}
                    role="alert"
                  >
                    <div className="font-semibold">
                      Sin piezas exactas en gaveta para {formatMoney(rawChangeNeeded)}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {changePlan.below && Math.abs(rawChangeNeeded - changePlan.below.amount) <= 1 && (
                        <button
                          type="button"
                          className={`btn min-h-0 px-2 py-1 text-[11px] ${roundingChoice === 'below' ? 'btn-primary' : ''}`}
                          onClick={() => setRoundingChoice('below')}
                        >
                          Dar {formatMoney(changePlan.below.amount)}
                        </button>
                      )}
                      {changePlan.above && Math.abs(changePlan.above.amount - rawChangeNeeded) <= 1 && (
                        <button
                          type="button"
                          className={`btn min-h-0 px-2 py-1 text-[11px] ${roundingChoice === 'above' ? 'btn-primary' : ''}`}
                          onClick={() => setRoundingChoice('above')}
                        >
                          Dar {formatMoney(changePlan.above.amount)}
                        </button>
                      )}
                    </div>
                    {effectiveChange.possible && effectiveChange.breakdown.length > 0 && (
                      <div
                        className="rounded-md border px-2 py-1"
                        style={{
                          backgroundColor: 'var(--ok-bg)',
                          borderColor: 'var(--ok-border)',
                          color: 'var(--ok-ink)',
                        }}
                      >
                        Seleccionado: {formatMoney(effectiveChange.amount)} (
                        {effectiveChange.breakdown.map((b) => `${b.qty} × C$ ${b.value}`).join(' + ')})
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Botón ejecutivo de cobro */}
        <div className="mt-3 space-y-2.5 border-t pt-3" style={{ borderColor: 'var(--divider)' }}>
          <label className="flex cursor-pointer items-center gap-2 text-xs" style={{ color: 'var(--ink-muted)' }}>
            <input
              type="checkbox"
              className="rounded"
              checked={printTicket}
              onChange={(e) => setPrintTicket(e.target.checked)}
            />
            <span>Imprimir ticket 80 mm al confirmar (CAJA 3 abre en efectivo)</span>
          </label>

          <button
            type="button"
            disabled={submitting || cartLines.length === 0}
            onClick={() => void handleConfirmSale()}
            className="btn btn-charge h-12 w-full justify-between rounded-xl px-4 text-sm"
          >
            <span>{submitting ? 'Procesando cobro...' : `Confirmar cobro · ${formatMoney(totals.total)}`}</span>
            <span
              className="rounded-md px-2 py-0.5 font-mono text-xs"
              style={{ backgroundColor: 'rgba(0,0,0,0.18)' }}
            >
              F9
            </span>
          </button>
        </div>
      </aside>

      <ProductFormModal
        open={quickCreateOpen}
        branchId={ctx.branch.id}
        defaultTaxRate={ctx.branch.default_tax_rate}
        catalog={catalog}
        canEditCost={hasPermission('catalog.edit_cost') || hasPermission('catalog.edit')}
        prefillTerm={query}
        onClose={() => setQuickCreateOpen(false)}
        onCatalogRefresh={refreshCatalog}
        onSaved={(product) => {
          setQuickCreateOpen(false);
          setQuery('');
          notify(`"${product.name}" creado y añadido a la venta.`, 'ok');
          setTimeout(() => {
            addProductToCart(product.id, null, 1);
            setLeftView('cart');
          }, 60);
        }}
      />
    </BentoGrid>
  );
}
