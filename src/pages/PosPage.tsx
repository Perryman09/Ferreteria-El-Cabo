import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Database,
  FileText,
  Lock,
  PauseCircle,
  PlayCircle,
  Plus,
  Search,
  Trash2,
  Unlock,
  Vault,
  X,
} from 'lucide-react';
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
  transfer: 'Transferencia',
  card: 'Tarjeta',
  credit: 'Crédito',
  store_credit: 'Nota crédito',
};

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
  const [quickCreateOpen, setQuickCreateOpen] = useState(false);
  const [unlockedPrices, setUnlockedPrices] = useState<Record<string, boolean>>({});
  const [qtyDrafts, setQtyDrafts] = useState<Record<string, string>>({});

  const [payments, setPayments] = useState<PaymentDraft[]>([
    { id: 'primary', method: 'cash', amount: 0, reference: '' },
  ]);
  const [mixedMode, setMixedMode] = useState(false);
  const [receivedCounts, setReceivedCounts] = useState<Record<string, number>>({});
  const [showDenomGrid, setShowDenomGrid] = useState(false);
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

  // En modo pago único mantenemos sincronizado el monto con el total del carrito.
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
        notify(`Faltan ${formatMoney(cashPaymentAmount - receivedTotal)} en billetes/monedas recibidas.`, 'warn');
        setShowDenomGrid(true);
        return;
      }
      if (!effectiveChange.possible) {
        notify('La gaveta no tiene piezas suficientes para formar el vuelto exacto. Ajuste denominaciones.', 'danger');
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

      // RF-14: disparo automático a CAJA 3 siempre que la venta involucre efectivo, se imprima o no el ticket.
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
      setReceivedCounts(emptyDenominationCounts(denominations));
      setMixedMode(false);
      setUnlockedPrices({});
      setQtyDrafts({});

      await Promise.all([refreshCatalog(), refreshCustomers(), refreshSession()]);

      notify(
        queuedOffline
          ? `Venta #${doc.sale.folio} guardada en cola local offline.`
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

  // Atajos de teclado centrados en operación de mostrador (RNF-07)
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
      setQuery('');
      return;
    }
    if (searchOut.results.length === 1) {
      addProductToCart(searchOut.results[0].product.id, null, 1);
      setQuery('');
    }
  };

  return (
    <div className="flex min-h-[calc(100vh-45px)] w-full flex-col overflow-x-hidden lg:flex-row">
      {/* Área izquierda ~65%: buscador, recomendaciones, carritos en espera y tabla de venta (RF-02, RNF-10) */}
      <section
        className="flex min-w-0 flex-col border-b p-2.5 lg:w-[65%] lg:basis-[65%] lg:border-r lg:border-b-0"
        style={{ borderColor: 'var(--divider)' }}
      >
        {/* Carritos en espera (RF-08) y barra de atajos */}
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold" style={{ color: 'var(--ink-muted)' }}>
              Atajos: F2 Buscar · F6 Espera · F8 Efectivo · F9 Cobrar
            </span>
            <label className="ml-2 flex items-center gap-1 font-semibold">
              <input
                type="checkbox"
                checked={directPosScan}
                onChange={(e) => setDirectPosScan(e.target.checked)}
              />
              Escáner directo al carrito
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {heldCarts.map((h) => (
              <div
                key={h.id}
                className="flex items-center rounded border text-xs"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)' }}
              >
                <button
                  type="button"
                  className="flex items-center gap-1 px-2 py-1 font-semibold"
                  onClick={() => resumeHeldCart(h.id)}
                  title="Retomar esta venta en espera"
                >
                  <PlayCircle size={13} />
                  <span>
                    {h.label} ({h.lines.length})
                  </span>
                </button>
                <button
                  type="button"
                  className="border-l px-1.5 py-1"
                  style={{ borderColor: 'var(--divider)' }}
                  onClick={() => discardHeldCart(h.id)}
                  aria-label={`Descartar espera ${h.label}`}
                >
                  <X size={12} />
                </button>
              </div>
            ))}

            {cartLines.length > 0 && (
              <button type="button" className="btn py-1 text-xs" onClick={() => holdCurrentCart()}>
                <PauseCircle size={14} /> Poner en espera (F6)
              </button>
            )}
          </div>
        </div>

        {/* Buscador predictivo (<150 ms) con alta rápida RF-04 */}
        <div className="relative mb-2">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search
                size={16}
                className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"
                style={{ color: 'var(--ink-muted)' }}
              />
              <input
                ref={searchInputRef}
                className="field-input pl-8"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder='Buscar por nombre, SKU, código de barras, alias o medida (ej. teflón 1/2", clavo 2.5 in, 12 mm)...'
              />
              {query && (
                <button
                  type="button"
                  className="absolute top-1/2 right-2 -translate-y-1/2"
                  onClick={() => setQuery('')}
                  aria-label="Limpiar búsqueda"
                >
                  <X size={15} />
                </button>
              )}
            </div>
            {canQuickCreate && (
              <button
                type="button"
                className="btn shrink-0 text-xs"
                onClick={() => setQuickCreateOpen(true)}
                title="Registrar nuevo artículo sin salir del POS (RF-04)"
              >
                <Plus size={15} /> Nuevo artículo
              </button>
            )}
          </div>

          {query.trim() !== '' && (
            <div
              className="mt-1 max-h-60 overflow-y-auto rounded border p-2"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              {searchOut.results.length === 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                  <span>
                    Sin coincidencias para <strong>"{query}"</strong>.
                  </span>
                  {canQuickCreate ? (
                    <button
                      type="button"
                      className="btn btn-primary py-1 text-xs"
                      onClick={() => setQuickCreateOpen(true)}
                    >
                      <Plus size={14} /> Agregar producto "{query.trim()}"
                    </button>
                  ) : (
                    <span style={{ color: 'var(--ink-muted)' }}>Sin permiso para alta rápida desde POS.</span>
                  )}
                </div>
              ) : (
                <div className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                  {searchOut.results.slice(0, 10).map((item) => {
                    const p = item.product;
                    const snap = computeMarginFromPrice(p.cost, p.price, p.is_taxable, p.tax_rate);
                    const outOfStock = !p.is_kit && p.stock <= 0;
                    return (
                      <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-xs">
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-bold">
                            {p.name}{' '}
                            {item.brandName && (
                              <span className="font-normal" style={{ color: 'var(--ink-muted)' }}>
                                · {item.brandName}
                              </span>
                            )}
                          </div>
                          <div style={{ color: 'var(--ink-muted)' }}>
                            {p.sku ? `SKU ${p.sku} · ` : ''}
                            {p.is_kit
                              ? 'Kit ferretero'
                              : `Stock: ${formatQty(p.stock)} ${item.unitAbbr ?? 'und'}`}
                            {p.aisle ? ` · Ubicación ${p.aisle}${p.shelf ? `-${p.shelf}` : ''}` : ''}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={outOfStock && !ctx.branch.allow_negative_stock}
                            className="btn btn-primary py-1 text-xs"
                            onClick={() => {
                              addProductToCart(p.id, null, 1);
                              setQuery('');
                            }}
                          >
                            {item.unitAbbr ?? 'Base'} · {formatMoney(snap.finalPrice)}
                          </button>
                          {item.presentations.map((pr) => {
                            const prSnap = computeMarginFromPrice(p.cost * pr.factor, pr.price, p.is_taxable, p.tax_rate);
                            return (
                              <button
                                key={pr.id}
                                type="button"
                                disabled={outOfStock && !ctx.branch.allow_negative_stock}
                                className="btn py-1 text-xs"
                                onClick={() => {
                                  addProductToCart(p.id, pr.id, 1);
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
                <div className="mt-2 grid gap-2 border-t pt-2 text-xs sm:grid-cols-2" style={{ borderColor: 'var(--divider)' }}>
                  {searchOut.similar.length > 0 && (
                    <div>
                      <div className="mb-1 font-bold" style={{ color: 'var(--ink-muted)' }}>
                        Equivalentes con existencia (RF-24)
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {searchOut.similar.map((s) => (
                          <button
                            key={s.product.id}
                            type="button"
                            className="btn py-0.5 text-xs"
                            onClick={() => {
                              addProductToCart(s.product.id, null, 1);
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
                      <div className="mb-1 font-bold" style={{ color: 'var(--ink-muted)' }}>
                        Complementarios frecuentes (RF-24)
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {searchOut.complements.map((c) => (
                          <button
                            key={c.product.id}
                            type="button"
                            className="btn py-0.5 text-xs"
                            onClick={() => {
                              addProductToCart(c.product.id, null, 1);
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
        </div>

        {/* Tabla del carrito activo */}
        <div
          className="flex-1 overflow-y-auto rounded border"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
        >
          {pricedLines.length === 0 ? (
            <div className="flex h-full min-h-[260px] flex-col items-center justify-center p-6 text-center">
              <p className="text-sm font-bold">Carrito de mostrador vacío</p>
              <p className="mt-1 max-w-md text-xs" style={{ color: 'var(--ink-muted)' }}>
                Escanee un código con el lector 3nStar o presione F2 para buscar artículos por nombre, medida o sinónimo ferretero.
              </p>
              {catalog.products.length === 0 && (
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  {canQuickCreate && (
                    <button type="button" className="btn btn-primary text-xs" onClick={() => setQuickCreateOpen(true)}>
                      <Plus size={14} /> Registrar primer producto
                    </button>
                  )}
                  {ctx.isLocalMode && (
                    <button
                      type="button"
                      className="btn text-xs"
                      onClick={async () => {
                        await seedDemoHardwareCatalog();
                        await refreshCatalog();
                        notify('Artículos de prueba [DEMO] cargados en base local.', 'ok');
                      }}
                    >
                      <Database size={14} /> Cargar catálogo de prueba [DEMO]
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                  <th className="p-2 font-bold">Artículo / Presentación</th>
                  <th className="p-2 font-bold">Cantidad y fracciones</th>
                  <th className="p-2 text-right font-bold">P. Unit. (s/IVA)</th>
                  <th className="p-2 text-right font-bold">Desc. %</th>
                  <th className="p-2 text-right font-bold">Total línea</th>
                  <th className="w-9 p-2" aria-label="Quitar" />
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                {pricedLines.map(({ line, calc }) => {
                  const catItem = searchIndex.getById(line.productId);
                  const isPriceEditable = (!line.priceLocked || unlockedPrices[line.lineId]) && canEditPrice;
                  const draftQty = qtyDrafts[line.lineId];

                  return (
                    <tr key={line.lineId}>
                      <td className="p-2 align-top">
                        <div className="font-bold">{line.name}</div>
                        <div style={{ color: 'var(--ink-muted)' }}>
                          {line.isTaxable ? `IVA ${line.taxRate}%` : 'Exento'}
                          {!line.isKit && ` · Disp: ${formatQty(line.stockAvailable)} ${line.unitAbbr ?? 'und'}`}
                        </div>
                        {catItem && catItem.presentations.length > 0 && (
                          <select
                            aria-label={`Presentación de ${line.name}`}
                            className="mt-1 rounded border px-1.5 py-0.5 text-xs"
                            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
                            value={line.presentationId ?? ''}
                            onChange={(e) =>
                              updateCartLine(line.lineId, { presentationId: e.target.value || null })
                            }
                          >
                            <option value="">
                              Unidad base ({line.unitAbbr ?? 'und'} x1)
                            </option>
                            {catItem.presentations.map((pr) => (
                              <option key={pr.id} value={pr.id}>
                                {pr.name} (x{pr.factor})
                              </option>
                            ))}
                          </select>
                        )}
                      </td>

                      <td className="p-2 align-top">
                        <div className="flex flex-wrap items-center gap-1">
                          <input
                            type="text"
                            inputMode="decimal"
                            aria-label={`Cantidad de ${line.name}`}
                            className="h-8 w-20 rounded border px-2 text-right font-semibold"
                            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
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
                          <span style={{ color: 'var(--ink-muted)' }}>{line.unitAbbr ?? 'und'}</span>
                        </div>

                        {/* Botones rápidos de fracción RF-06 */}
                        {line.allowFraction && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {FRACTION_PRESETS.map(([label, val]) => (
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
                                className="rounded border px-1.5 py-0.5 text-[11px] font-bold"
                                style={{
                                  borderColor: line.quantity === val ? 'var(--accent)' : 'var(--border)',
                                  backgroundColor: line.quantity === val ? 'var(--accent)' : 'var(--surface)',
                                  color: line.quantity === val ? 'var(--accent-ink)' : 'var(--ink)',
                                }}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        )}
                      </td>

                      <td className="p-2 text-right align-top">
                        <div className="inline-flex items-center justify-end gap-1">
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            disabled={!isPriceEditable}
                            aria-label={`Precio unitario de ${line.name}`}
                            className="h-8 w-24 rounded border px-2 text-right font-semibold disabled:opacity-80"
                            style={{
                              borderColor: 'var(--border)',
                              backgroundColor: isPriceEditable ? 'var(--surface)' : 'var(--surface-muted)',
                              color: 'var(--ink)',
                            }}
                            value={line.unitPrice}
                            onChange={(e) => updateCartLine(line.lineId, { unitPrice: Number(e.target.value) })}
                          />
                          {canEditPrice ? (
                            <button
                              type="button"
                              className="rounded border p-1"
                              style={{ borderColor: 'var(--border)' }}
                              onClick={() =>
                                setUnlockedPrices((prev) => ({ ...prev, [line.lineId]: !prev[line.lineId] }))
                              }
                              title={isPriceEditable ? 'Bloquear precio' : 'Autorizar cambio de precio'}
                              aria-label="Alternar bloqueo de precio"
                            >
                              {isPriceEditable ? <Unlock size={12} /> : <Lock size={12} />}
                            </button>
                          ) : (
                            <span title="Precio bloqueado (RF-06)" aria-label="Precio bloqueado">
                              <Lock size={12} style={{ color: 'var(--ink-muted)' }} />
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="p-2 text-right align-top">
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step="0.5"
                          aria-label={`Descuento porcentual en ${line.name}`}
                          className="h-8 w-16 rounded border px-1.5 text-right font-semibold"
                          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
                          value={line.discountPct}
                          onChange={(e) => updateCartLine(line.lineId, { discountPct: Number(e.target.value) })}
                        />
                      </td>

                      <td className="p-2 text-right align-top">
                        <div className="font-bold">{formatMoney(calc.total)}</div>
                        <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          Sub: {formatMoney(calc.subtotal)}
                        </div>
                      </td>

                      <td className="p-2 text-right align-top">
                        <button
                          type="button"
                          className="rounded border p-1.5"
                          style={{ borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}
                          onClick={() => removeCartLine(line.lineId)}
                          aria-label={`Quitar ${line.name} del carrito`}
                        >
                          <Trash2 size={13} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Acciones rápidas debajo de la tabla */}
        {cartLines.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <label className="font-semibold">Desc. global (%):</label>
              <input
                type="number"
                min={0}
                max={100}
                step="0.5"
                className="h-8 w-20 rounded border px-2 font-semibold"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
                value={globalDiscountPct}
                onChange={(e) => setGlobalDiscountPct(Number(e.target.value))}
              />
              <input
                className="field-input h-8 max-w-xs py-1 text-xs"
                placeholder="Nota u orden de compra..."
                value={cartNotes}
                onChange={(e) => setCartNotes(e.target.value)}
              />
            </div>

            <div className="flex items-center gap-2">
              {hasPermission('quotes.manage') && (
                <button
                  type="button"
                  disabled={quoteSaving}
                  className="btn py-1 text-xs"
                  onClick={() => void handleSaveAsQuote()}
                >
                  <FileText size={14} /> Guardar cotización
                </button>
              )}
              <button type="button" className="btn btn-danger py-1 text-xs" onClick={() => clearCart(true)}>
                Vaciar carrito
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Panel derecho ~35%: cliente, métodos de pago, denominaciones físicas y vuelto óptimo (RF-02, RF-07, RF-12, RF-13) */}
      <aside
        ref={paymentSectionRef}
        className="flex min-w-0 flex-col justify-between p-2.5 lg:w-[35%] lg:basis-[35%]"
        style={{ backgroundColor: 'var(--surface)' }}
      >
        <div className="space-y-3">
          {!activeSession && (
            <div
              className="flex items-center justify-between gap-2 rounded border p-2.5 text-xs font-semibold"
              style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-ink)' }}
            >
              <span>Turno de caja cerrado. Debe abrir caja antes de facturar.</span>
              <button type="button" className="btn py-1 text-xs" onClick={() => navigate('/cash')}>
                <Vault size={14} /> Abrir caja
              </button>
            </div>
          )}

          {/* Alertas de bajo sencillo RF-13 */}
          {activeSession && lowCoins.length > 0 && (
            <div
              className="flex items-start gap-2 rounded border px-2.5 py-2 text-xs"
              style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-ink)' }}
            >
              <AlertTriangle size={15} className="mt-0.5 shrink-0" />
              <div>
                <div className="font-bold">Alerta de sencillo bajo en gaveta</div>
                <div>
                  {lowCoins.map((c) => `C$ ${c.value}: ${c.qty} pza(s) (mín. ${c.threshold})`).join(' · ')}
                </div>
              </div>
            </div>
          )}

          {/* Cliente */}
          <div>
            <div className="mb-1 flex items-center justify-between text-xs font-semibold">
              <label htmlFor="pos-customer">Cliente</label>
              {selectedCustomer && (
                <span style={{ color: 'var(--ink-muted)' }}>
                  Disp. crédito: {formatMoney(Math.max(0, selectedCustomer.credit_limit - selectedCustomer.balance))}
                  {selectedCustomer.store_credit > 0 ? ` · A favor: ${formatMoney(selectedCustomer.store_credit)}` : ''}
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
                    {c.name} {c.credit_limit > 0 ? `(Cupo C$ ${c.credit_limit})` : ''}
                  </option>
                ))}
            </select>
          </div>

          {/* Métodos de pago y pagos mixtos RF-07 */}
          <div className="rounded border p-2.5" style={{ borderColor: 'var(--divider)' }}>
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-bold">Método de pago</span>
              <button
                type="button"
                className="underline font-semibold"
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
                {mixedMode ? 'Usar método único' : '+ Pago combinado'}
              </button>
            </div>

            {!mixedMode ? (
              <div className="space-y-2">
                <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5 lg:grid-cols-3">
                  {(['cash', 'transfer', 'card', 'credit', 'store_credit'] as PaymentMethod[]).map((m) => {
                    const active = payments[0]?.method === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() =>
                          setPayments([{ id: 'primary', method: m, amount: totals.total, reference: '' }])
                        }
                        className="rounded border px-2 py-1.5 text-xs font-bold"
                        style={{
                          borderColor: active ? 'var(--accent)' : 'var(--border)',
                          backgroundColor: active ? 'var(--accent)' : 'var(--surface)',
                          color: active ? 'var(--accent-ink)' : 'var(--ink)',
                        }}
                      >
                        {METHOD_NAMES[m]}
                      </button>
                    );
                  })}
                </div>
                {payments[0] && (payments[0].method === 'transfer' || payments[0].method === 'card') && (
                  <input
                    className="field-input h-8 text-xs"
                    placeholder="Referencia bancaria / voucher POS"
                    value={payments[0].reference}
                    onChange={(e) => setPayments([{ ...payments[0], reference: e.target.value }])}
                  />
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {payments.map((p, idx) => (
                  <div key={p.id} className="grid grid-cols-12 items-center gap-1.5 text-xs">
                    <select
                      aria-label={`Método de pago ${idx + 1}`}
                      className="field-input col-span-5 h-8 py-1 text-xs"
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
                      className="field-input col-span-4 h-8 py-1 text-right text-xs font-semibold"
                      value={p.amount}
                      onChange={(e) => {
                        const copy = [...payments];
                        copy[idx] = { ...p, amount: Number(e.target.value) };
                        setPayments(copy);
                      }}
                    />
                    <input
                      className="field-input col-span-2 h-8 py-1 text-xs"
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
                      className="btn col-span-1 h-8 px-1"
                      onClick={() => setPayments(payments.filter((_, i) => i !== idx))}
                      aria-label="Eliminar línea de pago"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
                <div className="flex items-center justify-between text-xs">
                  <button
                    type="button"
                    className="underline font-semibold"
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
                    + Agregar otro método
                  </button>
                  <span style={{ color: 'var(--ink-muted)' }}>
                    Cubierto: {formatMoney(round2(cashPaymentAmount + nonCashSum))} / {formatMoney(totals.total)}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Recepción de billetes/monedas y cálculo óptimo de vuelto RF-12, RF-13 */}
          {cashPaymentAmount > 0 && (
            <div
              className="rounded border p-2.5 text-xs"
              style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}
            >
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-bold">Efectivo recibido ({formatMoney(cashPaymentAmount)} a cubrir)</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="underline font-semibold"
                    onClick={() => setReceivedCounts(emptyDenominationCounts(denominations))}
                  >
                    Limpiar
                  </button>
                  <button
                    type="button"
                    className="underline font-semibold"
                    onClick={() => setShowDenomGrid((v) => !v)}
                  >
                    {showDenomGrid ? 'Ocultar desglose' : 'Desglose completo (F8)'}
                  </button>
                </div>
              </div>

              <div className="mb-2 flex flex-wrap gap-1">
                <button type="button" className="btn py-1 text-xs" onClick={fillExactCashDenominations}>
                  Exacto
                </button>
                {[1000, 500, 200, 100, 50, 20, 10, 5, 1].map((val) => (
                  <button
                    key={val}
                    type="button"
                    className="btn py-1 px-2 text-xs"
                    onClick={() => addQuickBill(val)}
                  >
                    +{val}
                  </button>
                ))}
              </div>

              {showDenomGrid && (
                <div className="mb-2">
                  <DenominationGrid
                    denominations={denominations}
                    counts={receivedCounts}
                    onChange={setReceivedCounts}
                    availableInDrawer={drawer}
                    compact
                  />
                </div>
              )}

              <div
                className="space-y-1 rounded border p-2"
                style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
              >
                <div className="flex justify-between">
                  <span>Recibido del cliente:</span>
                  <span className="font-bold">{formatMoney(receivedTotal)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Vuelto requerido:</span>
                  <span className="font-bold">{formatMoney(rawChangeNeeded)}</span>
                </div>

                {rawChangeNeeded > 0 && changePlan.exact && (
                  <div
                    className="mt-1 rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--ok-bg)', borderColor: 'var(--ok-border)', color: 'var(--ok-ink)' }}
                  >
                    <div className="font-bold">
                      Entregar {changePlan.exact.pieces} pieza(s) de gaveta:
                    </div>
                    <div>
                      {changePlan.exact.breakdown
                        .map((b) => `${b.qty} × C$ ${b.value}`)
                        .join(' + ')}
                    </div>
                  </div>
                )}

                {rawChangeNeeded > 0 && !changePlan.exact && (
                  <div
                    className="mt-1 space-y-1.5 rounded border p-2"
                    style={{ backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}
                    role="alert"
                  >
                    <div className="font-bold">
                      No hay piezas físicas en gaveta para dar {formatMoney(rawChangeNeeded)} exactos.
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {changePlan.below && Math.abs(rawChangeNeeded - changePlan.below.amount) <= 1 && (
                        <button
                          type="button"
                          className={`btn py-0.5 text-xs ${roundingChoice === 'below' ? 'btn-primary' : ''}`}
                          onClick={() => setRoundingChoice('below')}
                        >
                          Dar {formatMoney(changePlan.below.amount)}
                        </button>
                      )}
                      {changePlan.above && Math.abs(changePlan.above.amount - rawChangeNeeded) <= 1 && (
                        <button
                          type="button"
                          className={`btn py-0.5 text-xs ${roundingChoice === 'above' ? 'btn-primary' : ''}`}
                          onClick={() => setRoundingChoice('above')}
                        >
                          Dar {formatMoney(changePlan.above.amount)}
                        </button>
                      )}
                    </div>
                    {effectiveChange.possible && effectiveChange.breakdown.length > 0 && (
                      <div
                        className="rounded border px-2 py-1"
                        style={{ backgroundColor: 'var(--ok-bg)', borderColor: 'var(--ok-border)', color: 'var(--ok-ink)' }}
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

        {/* Totales y confirmación de cobro */}
        <div className="mt-3 space-y-2 border-t pt-3" style={{ borderColor: 'var(--divider)' }}>
          <div className="space-y-1 text-xs">
            <div className="flex justify-between">
              <span style={{ color: 'var(--ink-muted)' }}>Subtotal sin IVA</span>
              <span>{formatMoney(totals.subtotal)}</span>
            </div>
            {totals.discount > 0 && (
              <div className="flex justify-between">
                <span style={{ color: 'var(--ink-muted)' }}>Descuento aplicado</span>
                <span>-{formatMoney(totals.discount)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span style={{ color: 'var(--ink-muted)' }}>IVA</span>
              <span>{formatMoney(totals.tax)}</span>
            </div>
            <div className="flex items-baseline justify-between border-t pt-1.5 text-lg font-bold" style={{ borderColor: 'var(--divider)' }}>
              <span>TOTAL A COBRAR</span>
              <span>{formatMoney(totals.total)}</span>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-semibold">
            <input
              type="checkbox"
              checked={printTicket}
              onChange={(e) => setPrintTicket(e.target.checked)}
            />
            Imprimir ticket térmico 80 mm al confirmar (CAJA 3 abre siempre en efectivo)
          </label>

          <button
            type="button"
            disabled={submitting || cartLines.length === 0}
            onClick={() => void handleConfirmSale()}
            className="btn btn-primary w-full py-2.5 text-base font-bold"
          >
            {submitting ? 'Procesando cobro...' : `Confirmar cobro ${formatMoney(totals.total)} (F9)`}
          </button>
        </div>
      </aside>

      {/* Modal de alta rápida desde el POS con código o nombre prellenado (RF-04) */}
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
          setTimeout(() => addProductToCart(product.id, null, 1), 60);
        }}
      />
    </div>
  );
}
