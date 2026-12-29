import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  Award,
  Boxes,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  Delete,
  EyeOff,
  FileText,
  FolderTree,
  LayoutGrid,
  Lock,
  MapPin,
  Minus,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  Ruler,
  ScanBarcode,
  Search,
  ShoppingCart,
  Trash2,
  Unlock,
  UserPlus,
  Vault,
  X,
  XCircle,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { DenominationGrid, countsToBreakdown, emptyDenominationCounts } from '@/components/DenominationGrid';
import { ProductFormModal } from '@/components/ProductFormModal';
import { useApp } from '@/context/AppContext';
import {
  DEFAULT_USD_RATE,
  breakdownPieces,
  breakdownTotal,
  formatAsUsd,
  greedyCashBreakdown,
  mergeBreakdown,
  planChange,
  formatUsdRate,
  parseUsdRate,
  usdBillsTotal,
  usdRateError,
  type Breakdown,
} from '@/lib/coinChange';
import { formatMoney, formatNumber, formatQty, parseDecimal, round2, round3 } from '@/lib/money';
import { soldUnitLabel } from '@/lib/presentationUnit';
import { computeMarginFromPrice, priceCartLine } from '@/lib/pricing';
import { getHardwareConfig, kickCashDrawer } from '@/services/hardwareService';
import {
  closeCashSessionBlind,
  createQuote,
  filterSupportedDenominations,
  logClientAuditEvent,
  processPosSale,
  saveCustomer,
  seedDemoHardwareCatalog,
} from '@/services/posBackend';
import type { CustomerRow, PaymentMethod } from '@/types/database';
import type { CartLine, PosSalePayload } from '@/types/domain';
import { toErrorMessage } from '@/services/syncEngine';
import { SearchableSelect } from '@/components/ui/SearchableSelect';

interface PaymentDraft {
  id: string;
  method: PaymentMethod;
  amount: number;
  reference: string;
}

interface SaleFeedbackBanner {
  id: string;
  kind: 'success' | 'error';
  title: string;
  detail: string;
}

const FRACTION_PRESETS: ReadonlyArray<readonly [string, number]> = [
  ['1/4', 0.25],
  ['1/2', 0.5],
  ['3/4', 0.75],
  ['1', 1],
];

/** Menos de una unidad (1/4, 1/2, 3/4...): el precio se muestra y se edita por la fracción vendida. */
const isFractionalSale = (quantity: number) => quantity > 0 && quantity < 1;

const displayPrice = (unitPrice: number, quantity: number) =>
  isFractionalSale(quantity) ? round2(unitPrice * quantity) : unitPrice;

/** Inverso de displayPrice: el carrito y la base siempre guardan el precio por unidad completa. */
const toUnitPrice = (shownPrice: number, quantity: number) =>
  isFractionalSale(quantity) ? shownPrice / quantity : shownPrice;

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
  { value: 'store_credit', label: 'Nota cr.' },
];

/** Reproduce confirmación sonora positiva o negativa usando Web Audio API sin requerir archivos externos. */
function playPosFeedbackSound(kind: 'success' | 'error'): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const audioCtx = new AudioCtx();
    const now = audioCtx.currentTime;

    if (kind === 'success') {
      const notes = [587.33, 880, 1174.66]; // D5 - A5 - D6 acorde ascendente limpio
      notes.forEach((freq, idx) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.085);
        gain.gain.setValueAtTime(0.001, now + idx * 0.085);
        gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.085 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.085 + 0.2);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + idx * 0.085);
        osc.stop(now + idx * 0.085 + 0.22);
      });
    } else {
      const notes = [310, 215]; // Tono grave descendente de alerta/error
      notes.forEach((freq, idx) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, now + idx * 0.14);
        gain.gain.setValueAtTime(0.001, now + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.15, now + idx * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.18);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 0.2);
      });
    }

    window.setTimeout(() => {
      void audioCtx.close().catch(() => undefined);
    }, 800);
  } catch {
    // Ignorar si el navegador bloquea Web Audio.
  }
}

/** Sanitiza y formatea la entrada de "Efectivo recibido": solo números y un punto decimal (máx. 2 decimales). */
function sanitizeCashInput(raw: string): string {
  // Reemplaza coma por punto para colocar automáticamente el punto decimal si el teclado numérico envía coma
  const normalized = raw.replace(/,/g, '.');
  let cleaned = '';
  let hasDot = false;
  let decimals = 0;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch >= '0' && ch <= '9') {
      if (hasDot) {
        if (decimals < 2) {
          cleaned += ch;
          decimals++;
        }
      } else {
        cleaned += ch;
      }
    } else if (ch === '.' && !hasDot) {
      hasDot = true;
      cleaned = cleaned === '' ? '0.' : `${cleaned}.`;
    }
  }

  // Evita múltiples ceros a la izquierda como "005" -> "5", conservando "0."
  if (cleaned.length > 1 && cleaned.startsWith('0') && cleaned[1] !== '.') {
    cleaned = cleaned.replace(/^0+/, '') || '0';
  }
  return cleaned;
}

/** Mensaje claro cuando la gaveta no tiene piezas para entregar el vuelto. */
function changeShortageMessage(change: number, missing: number): string {
  const base = `No hay suficiente efectivo o sencillo disponible en la gaveta para entregar el vuelto de C$ ${change.toFixed(2)}.`;
  const gap = missing > 0 && missing < change ? ` Faltan C$ ${missing.toFixed(2)} en billetes o monedas.` : '';
  return `${base}${gap} Ingresa un monto menor, usa pago combinado o repón sencillo en caja.`;
}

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
    applyGlobalDiscountAmount,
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
  const cashInputRef = useRef<HTMLInputElement | null>(null);

  const [query, setQuery] = useState('');
  // Descuento global en córdobas (se aplica al salir del campo o con Enter)
  const [globalDiscountDraft, setGlobalDiscountDraft] = useState('');
  const cartDiscountTotal = round2(cartLines.reduce((acc, l) => acc + (l.discountAmount || 0), 0));
  const commitGlobalDiscount = () => {
    if (globalDiscountDraft.trim() === '') return;
    applyGlobalDiscountAmount(Number(globalDiscountDraft) || 0);
    setGlobalDiscountDraft('');
  };
  const [leftView, setLeftView] = useState<'cart' | 'catalog'>('cart');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');
  const [quickCreateOpen, setQuickCreateOpen] = useState(false);
  const [unlockedPrices, setUnlockedPrices] = useState<Record<string, boolean>>({});
  const [qtyDrafts, setQtyDrafts] = useState<Record<string, string>>({});

  const [payments, setPayments] = useState<PaymentDraft[]>([
    { id: 'primary', method: 'cash', amount: 0, reference: '' },
  ]);
  const [mixedMode, setMixedMode] = useState(false);
  const [showLowCoinsDetail, setShowLowCoinsDetail] = useState(false);
  const [printTicket, setPrintTicket] = useState<boolean>(() => getHardwareConfig().autoPrintReceipt);
  const [submitting, setSubmitting] = useState(false);
  const [quoteSaving, setQuoteSaving] = useState(false);

  // Modal de Procesar Venta
  const [processModalOpen, setProcessModalOpen] = useState(false);
  const [cashReceivedInput, setCashReceivedInput] = useState('');
  // Conteo opcional de los billetes y monedas que entrega el cliente
  const [showReceivedDenoms, setShowReceivedDenoms] = useState(false);
  const [receivedCounts, setReceivedCounts] = useState<Record<string, number>>({});
  // Conteo opcional de los billetes y monedas que se entregan de vuelto
  const [showChangeDenoms, setShowChangeDenoms] = useState(false);
  const [changeCounts, setChangeCounts] = useState<Record<string, number>>({});

  // Alerta visual destacada de confirmación positiva o negativa
  const [saleBanner, setSaleBanner] = useState<SaleFeedbackBanner | null>(null);

  // Modal Agregar Cliente rápido
  const [customerModalOpen, setCustomerModalOpen] = useState(false);
  const [customerSaving, setCustomerSaving] = useState(false);
  const [customerForm, setCustomerForm] = useState<Partial<CustomerRow> & { name: string }>({
    name: '',
    tax_id: '',
    phone: '',
    email: '',
    address: '',
    credit_limit: 0,
    credit_days: 30,
    notes: '',
  });

  // Calculadora funcional rápida
  const [calcOpen, setCalcOpen] = useState(false);
  const [calcDisplay, setCalcDisplay] = useState('0');
  const [calcPrev, setCalcPrev] = useState<number | null>(null);
  const [calcOp, setCalcOp] = useState<'+' | '-' | '×' | '÷' | null>(null);
  const [calcWaitingNext, setCalcWaitingNext] = useState(false);

  // Modal Cerrar Registro (Corte Z directo o ir a Control de Caja)
  const [closeRegisterModalOpen, setCloseRegisterModalOpen] = useState(false);
  const [zCounts, setZCounts] = useState<Record<string, number>>({});
  const [zNotes, setZNotes] = useState('');
  const [closingRegister, setClosingRegister] = useState(false);

  // Garantiza que "Escáner directo al carrito" esté siempre activo por defecto al entrar al POS
  useEffect(() => {
    setDirectPosScan(true);
  }, [setDirectPosScan]);

  const denominations = useMemo(() => ctx?.denominations ?? [], [ctx]);

  // Tasa del dólar: la general viene de Configuración y aquí se puede ajustar solo para la venta en curso
  const generalUsdRate = ctx?.branch.usd_rate ?? DEFAULT_USD_RATE;
  const usdRateEditable = Boolean(ctx && (ctx.isLocalMode || ctx.branch.usd_rate !== undefined));
  const [saleRateInput, setSaleRateInput] = useState<string | null>(null);
  const saleRateProblem = saleRateInput === null ? null : usdRateError(parseUsdRate(saleRateInput));
  const usdRate = saleRateInput === null || saleRateProblem ? generalUsdRate : parseUsdRate(saleRateInput);
  const saleDenominations = useMemo(() => filterSupportedDenominations(denominations, usdRate), [denominations, usdRate]);

  useEffect(() => {
    if (denominations.length > 0 && Object.keys(zCounts).length === 0) {
      setZCounts(emptyDenominationCounts(denominations));
    }
  }, [denominations, zCounts]);

  const triggerSaleFeedback = useCallback((kind: 'success' | 'error', title: string, detail: string) => {
    playPosFeedbackSound(kind);
    const id = crypto.randomUUID();
    setSaleBanner({ id, kind, title, detail });
    window.setTimeout(() => {
      setSaleBanner((prev) => (prev?.id === id ? null : prev));
    }, 7000);
  }, []);

  // Solo productos activos: los desactivados se ocultan para nuevas ventas (el historial no cambia).
  const searchOut = useMemo(() => searchIndex.search(query, 24, false), [searchIndex, query]);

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

  const activeCategories = useMemo(() => catalog.categories, [catalog.categories]);

  /** Unidad junto a la cantidad: la de la presentación elegida o, sin presentación, la del producto. */
  const lineUnitLabel = (line: CartLine) => {
    const item = searchIndex.getById(line.productId);
    const pres = line.presentationId
      ? item?.presentations.find((p) => p.id === line.presentationId)
      : undefined;
    if (!pres) return line.presentationName ?? line.unitAbbr ?? 'und';
    return soldUnitLabel(pres, catalog.units, item?.product.base_unit_id ?? null);
  };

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
        const first = prev[0] ?? {
          id: 'primary',
          method: 'cash' as PaymentMethod,
          amount: totals.total,
          reference: '',
        };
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

  // Efectivo recibido desde el textbox numérico del modal Procesar Venta
  const cashReceivedAmount = useMemo(() => {
    if (!cashReceivedInput.trim()) return 0;
    const parsed = Number(cashReceivedInput);
    return Number.isFinite(parsed) && parsed >= 0 ? round2(parsed) : 0;
  }, [cashReceivedInput]);

  const receivedCountBreakdown = useMemo(
    () => countsToBreakdown(saleDenominations, receivedCounts),
    [saleDenominations, receivedCounts],
  );

  const handleReceivedCountsChange = (next: Record<string, number>) => {
    setReceivedCounts(next);
    setChangeCounts({});
    const total = breakdownTotal(countsToBreakdown(saleDenominations, next));
    setCashReceivedInput(total > 0 ? total.toFixed(2) : '');
  };

  // Con billetes de dólares ya contados, el efectivo recibido se recalcula a la nueva tasa
  const handleSaleRateChange = (text: string | null) => {
    setSaleRateInput(text);
    setChangeCounts({});
    const nextRate = text === null ? generalUsdRate : parseUsdRate(text);
    if (usdRateError(nextRate) || usdBillsTotal(receivedCountBreakdown) === 0) return;
    const total = breakdownTotal(countsToBreakdown(filterSupportedDenominations(denominations, nextRate), receivedCounts));
    setCashReceivedInput(total.toFixed(2));
  };

  // Vuelto exacto sin redondear y vuelto redondeado SIEMPRE a número entero (sin decimales)
  const rawChangeAmount = useMemo(
    () => (cashPaymentAmount > 0 ? Math.max(0, round2(cashReceivedAmount - cashPaymentAmount)) : 0),
    [cashPaymentAmount, cashReceivedAmount],
  );

  const integerChangeToDeliver = useMemo(
    () => (cashPaymentAmount > 0 && cashReceivedAmount >= cashPaymentAmount ? Math.round(rawChangeAmount) : 0),
    [cashPaymentAmount, cashReceivedAmount, rawChangeAmount],
  );

  const changeCountBreakdown = useMemo(
    () => countsToBreakdown(saleDenominations, changeCounts),
    [saleDenominations, changeCounts],
  );
  const changeCountTotal = breakdownTotal(changeCountBreakdown);
  // Si se contó el vuelto, debe sumar exactamente lo que hay que entregar.
  const changeCountMismatch =
    changeCountBreakdown.length > 0 && Math.abs(changeCountTotal - integerChangeToDeliver) > 0.001;

  // La gaveta (más lo que entrega el cliente) tiene que tener registradas las piezas contadas.
  const changeCountMissingInDrawer = useMemo(() => {
    if (!ctx || ctx.isLocalMode || changeCountBreakdown.length === 0) return false;
    const received =
      receivedCountBreakdown.length > 0 && Math.abs(breakdownTotal(receivedCountBreakdown) - cashReceivedAmount) < 0.001
        ? receivedCountBreakdown
        : greedyCashBreakdown(cashReceivedAmount, denominations);
    try {
      mergeBreakdown(mergeBreakdown(drawer, received, 1), changeCountBreakdown, -1);
      return false;
    } catch {
      return true;
    }
  }, [ctx, changeCountBreakdown, receivedCountBreakdown, cashReceivedAmount, denominations, drawer]);

  // Diferencia de redondeo entre el vuelto entero entregado y el vuelto decimal exacto (máx ±0.50, aceptado por RPC)
  const integerCashRounding = useMemo(
    () => (cashPaymentAmount > 0 && cashReceivedAmount >= cashPaymentAmount ? round2(integerChangeToDeliver - rawChangeAmount) : 0),
    [cashPaymentAmount, cashReceivedAmount, integerChangeToDeliver, rawChangeAmount],
  );

  const handleStepCartQty = (lineId: string, currentQty: number, allowFraction: boolean, direction: -1 | 1) => {
    const step = 1;
    let nextQty: number;
    if (allowFraction) {
      nextQty = round3(currentQty + direction * step);
      if (nextQty <= 0) {
        nextQty = direction < 0 && currentQty > 0.25 ? round3(Math.max(0.25, currentQty - 0.25)) : 0.25;
      }
    } else {
      const baseInt = Math.round(currentQty);
      nextQty = Math.max(1, baseInt + direction * step);
    }
    setQtyDrafts((prev) => {
      const copy = { ...prev };
      delete copy[lineId];
      return copy;
    });
    updateCartLine(lineId, { quantity: nextQty });
  };

  const handleOpenProcessSaleModal = () => {
    if (!ctx || !selectedRegister) return;
    if (cartLines.length === 0) {
      notify('Agregue al menos un artículo al carrito.', 'warn');
      return;
    }
    if (!activeSession) {
      notify('Abra primero el turno de caja antes de procesar una venta.', 'warn');
      navigate('/cash');
      return;
    }

    const inactiveInCart = cartLines.filter((l) => {
      const prod = catalog.products.find((p) => p.id === l.productId);
      return prod ? !prod.active : false;
    });
    if (inactiveInCart.length > 0) {
      notify(
        `Quite del carrito los productos desactivados: ${inactiveInCart.map((l) => l.name).join(', ')}.`,
        'warn',
      );
      return;
    }

    const activePayments = payments.filter((p) => p.amount > 0);
    if (activePayments.length === 0) {
      notify('Indique el método y monto de pago.', 'warn');
      return;
    }

    const sumConfigured = round2(activePayments.reduce((a, p) => a + round2(p.amount), 0));
    if (Math.abs(sumConfigured - totals.total) > 0.004) {
      notify(
        `La suma de pagos (${formatMoney(sumConfigured)}) no coincide con el total (${formatMoney(totals.total)}).`,
        'warn',
      );
      return;
    }

    if (activePayments.some((p) => p.method === 'credit')) {
      notify('Las ventas al crédito están deshabilitadas. Elija otro método de pago.', 'warn');
      return;
    }

    const storeCreditUsed = activePayments.some((p) => p.method === 'store_credit');
    if (storeCreditUsed && !selectedCustomer) {
      notify('Seleccione o agregue un cliente para usar nota de crédito.', 'warn');
      return;
    }

    setCashReceivedInput(cashPaymentAmount > 0 ? cashPaymentAmount.toFixed(2) : '');
    setReceivedCounts({});
    setSaleRateInput(null);
    setShowReceivedDenoms(false);
    setChangeCounts({});
    setShowChangeDenoms(false);
    setProcessModalOpen(true);
    window.setTimeout(() => {
      cashInputRef.current?.focus();
      cashInputRef.current?.select();
    }, 60);
  };

  const handleExecuteSale = async () => {
    if (!ctx || !selectedRegister || !activeSession) return;
    if (cartLines.length === 0) return;

    const activePayments = payments.filter((p) => p.amount > 0);
    if (activePayments.length === 0) {
      triggerSaleFeedback('error', 'Venta no procesada', 'Indique un método y monto de pago válido.');
      return;
    }

    if (cashPaymentAmount > 0 && cashReceivedAmount + 0.001 < cashPaymentAmount) {
      const missing = round2(cashPaymentAmount - cashReceivedAmount);
      const msg = `Efectivo insuficiente: faltan ${formatMoney(missing)} para cubrir el monto en efectivo.`;
      triggerSaleFeedback('error', 'Efectivo recibido insuficiente', msg);
      notify(msg, 'danger');
      cashInputRef.current?.focus();
      return;
    }

    if (saleRateProblem) {
      triggerSaleFeedback('error', 'Tasa del dólar no válida', saleRateProblem);
      notify(saleRateProblem, 'warn');
      return;
    }

    // Construimos desglose compatible con la arquitectura y el RPC de Supabase sin bloquear por piezas en gaveta
    if (cashPaymentAmount > 0 && changeCountMismatch) {
      const msg = `El vuelto contado (C$ ${changeCountTotal}) no cuadra con el vuelto a entregar (C$ ${integerChangeToDeliver}). Corrija el conteo o bórrelo.`;
      triggerSaleFeedback('error', 'El vuelto no cuadra', msg);
      notify(msg, 'warn');
      return;
    }

    // Si el cajero contó las piezas recibidas se registran esas; si solo escribió el monto, se reparte automáticamente.
    const hasReceivedCount =
      receivedCountBreakdown.length > 0 &&
      Math.abs(breakdownTotal(receivedCountBreakdown) - cashReceivedAmount) < 0.001;
    let receivedBd: Breakdown = [];
    if (cashPaymentAmount > 0) {
      receivedBd = hasReceivedCount
        ? receivedCountBreakdown
        : greedyCashBreakdown(cashReceivedAmount, denominations);
    }

    let changeBd: Breakdown = [];
    let effectiveChangeAmount = 0;
    let effectiveRounding = 0;
    // Lo que de verdad entregó el cliente, para la factura, aunque en la gaveta solo se registre el neto.
    const receivedOnTicket = receivedBd;
    let savedNetOnly = false;

    if (cashPaymentAmount > 0) {
      effectiveChangeAmount = integerChangeToDeliver;
      effectiveRounding = integerCashRounding;

      if (integerChangeToDeliver > 0) {
        if (ctx.isLocalMode) {
          changeBd = changeCountBreakdown.length > 0
            ? changeCountBreakdown
            : greedyCashBreakdown(integerChangeToDeliver, denominations);
        } else {
          // En modo Supabase intentamos armar el vuelto entero con las piezas disponibles en gaveta + recibido
          let mergedDrawer: Breakdown = drawer;
          try {
            mergedDrawer = mergeBreakdown(drawer, receivedBd, 1);
          } catch {
            mergedDrawer = drawer;
          }
          const planned = planChange(integerChangeToDeliver, mergedDrawer);
          if (changeCountBreakdown.length > 0 && !changeCountMissingInDrawer) {
            changeBd = changeCountBreakdown;
          } else if (changeCountBreakdown.length === 0 && planned.exact) {
            changeBd = planned.exact.breakdown;
          } else if (usdRate !== generalUsdRate && usdBillsTotal(receivedBd) > 0) {
            // Dólares a una tasa distinta de la general: deben quedar en la gaveta con ese valor para que el cierre
            // cuadre. El vuelto se registra solo como monto (centavos), sin descontar piezas que no están registradas.
            changeBd = [{ value: 0.01, qty: Math.round(integerChangeToDeliver * 100) }];
          } else {
            // Caja abierta sin desglose de denominaciones (o sin sencillo registrado): no se bloquea la venta.
            // Se registra solo el efectivo neto (recibido - vuelto) como ingreso, sin descontar piezas de la gaveta.
            receivedBd = greedyCashBreakdown(round2(cashReceivedAmount - integerChangeToDeliver), denominations);
            changeBd = [];
            savedNetOnly = true;
          }
        }
      }
    }

    const adjustedCashPay =
      cashPaymentAmount > 0 ? round2(cashReceivedAmount - effectiveChangeAmount) : 0;

    let cashAssigned = false;
    const finalPayments = activePayments.map((p) => {
      if (p.method === 'cash') {
        if (!cashAssigned) {
          cashAssigned = true;
          return { method: p.method, amount: adjustedCashPay, reference: p.reference || undefined };
        }
        return { method: p.method, amount: 0, reference: p.reference || undefined };
      }
      return { method: p.method, amount: round2(p.amount), reference: p.reference || undefined };
    }).filter((p) => p.amount > 0);

    const sumPaid = round2(finalPayments.reduce((a, p) => a + p.amount, 0));
    if (Math.abs(sumPaid + effectiveRounding - totals.total) > 0.004) {
      const msg = `La suma de pagos (${formatMoney(sumPaid)}) no coincide con el total (${formatMoney(totals.total)}).`;
      triggerSaleFeedback('error', 'Diferencia en montos de pago', msg);
      notify(msg, 'warn');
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
        received_breakdown: receivedBd,
        change_breakdown: changeBd,
        cash_rounding: effectiveRounding,
        ...(usdRateEditable ? { usd_rate: usdRate } : {}),
      };

      const { doc, queuedOffline } = await processPosSale(payload, selectedRegister.id);

      // La gaveta se abre sin detener el ticket.
      if (cashPaymentAmount > 0) {
        void kickCashDrawer(selectedRegister.drawer_pin).then((kick) => {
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
        });
      }

      setProcessModalOpen(false);
      setCashReceivedInput('');
      clearCart(false);
      setLeftView('cart');
      setMixedMode(false);
      setUnlockedPrices({});
      setQtyDrafts({});

      // La venta ya está guardada: stock, clientes y gaveta se actualizan en segundo plano.
      void Promise.all([refreshCatalog(), refreshCustomers(), refreshSession()]).catch(() => {
        notify('Venta guardada, pero no se pudo actualizar la pantalla. Recargue antes de seguir.', 'warn');
      });

      const okTitle = queuedOffline
        ? `Venta guardada sin conexión (número provisional ${doc.sale.folio})`
        : `¡Venta #${doc.sale.folio} procesada con éxito!`;
      const okDetail =
        cashPaymentAmount > 0
          ? `Total cobrado: ${formatMoney(doc.sale.total)} · Vuelto entregado: C$ ${integerChangeToDeliver}`
          : `Total cobrado: ${formatMoney(doc.sale.total)}`;

      triggerSaleFeedback('success', okTitle, okDetail);
      notify(`${okTitle} (${formatMoney(doc.sale.total)}).`, 'ok');
      openReceipt(
        savedNetOnly
          ? {
              ...doc,
              sale: {
                ...doc.sale,
                cash_received: cashReceivedAmount,
                change_given: integerChangeToDeliver,
                received_breakdown: receivedOnTicket as unknown as typeof doc.sale.received_breakdown,
              },
            }
          : doc,
        printTicket,
      );
    } catch (err) {
      const raw = toErrorMessage(err, 'No se pudo procesar la venta. Intente de nuevo.');
      // El servidor valida piezas de la gaveta: se traduce a un mensaje claro con el vuelto pendiente.
      const errMsg = /no hay suficientes piezas/i.test(raw)
        ? changeShortageMessage(integerChangeToDeliver, integerChangeToDeliver)
        : raw;
      triggerSaleFeedback('error', 'No se pudo procesar la venta', errMsg);
      notify(errMsg, 'danger');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveNewCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ctx) return;
    if (!customerForm.name.trim()) {
      notify('Ingrese el nombre del cliente.', 'warn');
      return;
    }
    setCustomerSaving(true);
    try {
      const saved = await saveCustomer(ctx.branch.id, customerForm);
      await refreshCustomers();
      setCartCustomerId(saved.id);
      setCustomerModalOpen(false);
      setCustomerForm({
        name: '',
        tax_id: '',
        phone: '',
        email: '',
        address: '',
        credit_limit: 0,
        credit_days: 30,
        notes: '',
      });
      notify(`Cliente "${saved.name}" registrado y seleccionado en la venta.`, 'ok');
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    } finally {
      setCustomerSaving(false);
    }
  };

  const handleCloseRegisterConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession) return;
    setClosingRegister(true);
    try {
      const bd = countsToBreakdown(denominations, zCounts, drawer);
      const summary = await closeCashSessionBlind(activeSession.id, bd, zNotes);
      await refreshSession();
      setCloseRegisterModalOpen(false);
      setZNotes('');
      setZCounts(emptyDenominationCounts(denominations));
      notify(
        `Registro cerrado correctamente (Contado: ${formatMoney(summary.counted_cash ?? 0)} · Dif: ${formatMoney(summary.difference ?? 0)}).`,
        'ok',
      );
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    } finally {
      setClosingRegister(false);
    }
  };

  // Lógica de la Calculadora rápida
  const calcInputDigit = (digit: string) => {
    if (calcWaitingNext) {
      setCalcDisplay(digit === '.' ? '0.' : digit);
      setCalcWaitingNext(false);
      return;
    }
    if (digit === '.') {
      if (!calcDisplay.includes('.')) setCalcDisplay(`${calcDisplay}.`);
      return;
    }
    setCalcDisplay(calcDisplay === '0' ? digit : `${calcDisplay}${digit}`);
  };

  const calcCompute = (a: number, b: number, op: '+' | '-' | '×' | '÷'): number => {
    if (op === '+') return round2(a + b);
    if (op === '-') return round2(a - b);
    if (op === '×') return round2(a * b);
    if (op === '÷') return b === 0 ? 0 : round2(a / b);
    return b;
  };

  const calcChooseOp = (nextOp: '+' | '-' | '×' | '÷') => {
    const inputVal = Number(calcDisplay) || 0;
    if (calcPrev === null) {
      setCalcPrev(inputVal);
    } else if (calcOp && !calcWaitingNext) {
      const result = calcCompute(calcPrev, inputVal, calcOp);
      setCalcPrev(result);
      setCalcDisplay(String(result));
    }
    setCalcOp(nextOp);
    setCalcWaitingNext(true);
  };

  const calcEquals = () => {
    if (calcPrev === null || !calcOp) return;
    const inputVal = Number(calcDisplay) || 0;
    const result = calcCompute(calcPrev, inputVal, calcOp);
    setCalcDisplay(String(result));
    setCalcPrev(null);
    setCalcOp(null);
    setCalcWaitingNext(true);
  };

  const calcClear = () => {
    setCalcDisplay('0');
    setCalcPrev(null);
    setCalcOp(null);
    setCalcWaitingNext(false);
  };

  const calcBackspace = () => {
    if (calcWaitingNext) return;
    setCalcDisplay((prev) => (prev.length <= 1 ? '0' : prev.slice(0, -1)));
  };

  // Teclado físico en la calculadora: 0-9 . , + - * / Enter(=) Backspace Escape(C / cerrar)
  const calcKeyRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  calcKeyRef.current = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const k = e.key;
    let handled = true;
    if (/^[0-9]$/.test(k)) calcInputDigit(k);
    else if (k === '.' || k === ',' || k === 'Decimal') calcInputDigit('.');
    else if (k === '+') calcChooseOp('+');
    else if (k === '-') calcChooseOp('-');
    else if (k === '*' || k === 'x' || k === 'X') calcChooseOp('×');
    else if (k === '/') calcChooseOp('÷');
    else if (k === 'Enter' || k === '=') calcEquals();
    else if (k === 'Backspace') calcBackspace();
    else if (k === 'Delete') calcClear();
    else if (k === 'Escape') {
      const isClear = calcDisplay === '0' && calcPrev === null && calcOp === null;
      if (isClear) setCalcOpen(false);
      else calcClear();
    } else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  useEffect(() => {
    if (!calcOpen) return;
    const onKey = (e: KeyboardEvent) => calcKeyRef.current(e);
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [calcOpen]);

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
      notify(toErrorMessage(err), 'danger');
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
      } else if (e.key === 'F9' || (e.ctrlKey && e.key === 'Enter')) {
        e.preventDefault();
        if (submitting) return;
        if (processModalOpen) {
          void handleExecuteSale();
        } else {
          handleOpenProcessSaleModal();
        }
      } else if (e.key === 'Escape' && processModalOpen && !submitting) {
        e.preventDefault();
        setProcessModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  if (!ctx) return null;

  const canQuickCreate = hasPermission('pos.create_product') || hasPermission('catalog.edit');
  const canEditPrice = hasPermission('pos.edit_price');
  const canManageCustomers = hasPermission('customers.manage') || hasPermission('pos.sell');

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
    const inactive = searchIndex.findInactiveByBarcode(trimmed);
    if (inactive) {
      notify(`Producto desactivado: ${inactive.product.name}. Escanéelo en Productos para reactivarlo y poder venderlo.`, 'warn');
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
      {/* Encabezado compacto de estado de lector y filtro por categorías */}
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
          <span className="font-semibold">Catálogo táctil por Categoría</span>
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
            className="shrink-0 cursor-pointer rounded-full border px-3 py-1 text-xs font-semibold transition-colors"
            style={{
              backgroundColor: selectedCategoryId === 'all' ? 'var(--accent)' : 'var(--surface)',
              borderColor: selectedCategoryId === 'all' ? 'var(--accent)' : 'var(--border)',
              color: selectedCategoryId === 'all' ? 'var(--accent-ink)' : 'var(--ink-muted)',
            }}
          >
            Todas las Categorías ({catalog.products.filter((p) => p.active).length})
          </button>
          {activeCategories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setSelectedCategoryId(cat.id)}
              className="shrink-0 cursor-pointer rounded-full border px-3 py-1 text-xs font-semibold transition-colors"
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
                  onClick={() => {
                    if (!blocked) addProductToCart(p.id, null, 1);
                  }}
                  className={`flex flex-col justify-between rounded-2xl border p-3 transition-colors ${blocked ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer'}`}
                  style={{
                    backgroundColor: 'var(--surface)',
                    borderColor: inCartQty > 0 ? 'var(--brand-emerald)' : 'var(--border)',
                    boxShadow: 'var(--shadow-xs)',
                  }}
                >
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span
                        className="inline-flex items-center gap-1 truncate rounded-md border px-2 py-0.5 text-[11px] font-bold"
                        style={{
                          backgroundColor: 'var(--surface-muted)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--ink)',
                        }}
                      >
                        <FolderTree size={11} />
                        {item.categoryName ?? 'Sin Categoría'}
                      </span>
                      <span
                        className="shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-bold tabular-nums"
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

                    <div className="mt-2 line-clamp-2 text-[13px] font-bold leading-snug">{p.name}</div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                      {item.brandName && (
                        <span
                          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-semibold"
                          style={{ backgroundColor: 'var(--surface-muted)', color: 'var(--ink)' }}
                        >
                          <Award size={10} />
                          {item.brandName}
                        </span>
                      )}
                      <span
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-semibold"
                        style={{ backgroundColor: 'var(--surface-muted)', color: 'var(--ink)' }}
                      >
                        <Ruler size={10} />
                        {item.unitName ?? item.unitAbbr ?? 'Unidad'}
                      </span>
                      {p.aisle && (
                        <span
                          className="inline-flex items-center gap-0.5 font-medium"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <MapPin size={10} /> P-{p.aisle}
                          {p.shelf ? `/${p.shelf}` : ''}
                        </span>
                      )}
                      {inCartQty > 0 && (
                        <span className="font-bold" style={{ color: 'var(--ok-ink)' }}>
                          · En carrito: {formatQty(inCartQty)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div
                    className="mt-3 flex flex-wrap items-center justify-between gap-1.5 border-t pt-2.5"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <div className="tabular-nums">
                      <div className="text-sm font-bold">{formatMoney(snap.finalPrice)}</div>
                      <div className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                        por {item.unitAbbr ?? 'und'}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        disabled={blocked}
                        onClick={(e) => {
                          e.stopPropagation();
                          addProductToCart(p.id, null, 1);
                        }}
                        className="btn btn-primary min-h-0 px-2.5 py-1.5 text-xs"
                      >
                        <Plus size={13} /> {item.unitAbbr ?? 'Und'}
                      </button>
                      {item.presentations.slice(0, 1).map((pr) => (
                        <button
                          key={pr.id}
                          type="button"
                          disabled={blocked}
                          onClick={(e) => {
                            e.stopPropagation();
                            addProductToCart(p.id, pr.id, 1);
                          }}
                          className="btn min-h-0 px-2 py-1.5 text-xs tabular-nums"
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
    <BentoGrid className="pos-layout flex min-h-[calc(100vh-49px)] w-full flex-col overflow-x-clip lg:flex-row">
      {/* Área izquierda ~65%: herramientas superiores, buscador, catálogo táctil y carrito */}
      <section className="pos-work-area flex min-w-0 flex-col gap-3 p-3.5 lg:w-[65%] lg:basis-[65%] lg:p-4">
        {/* Alerta visual destacada positiva o negativa al procesar una venta */}
        {saleBanner && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-2xl border-2 px-4 py-3 text-sm font-semibold"
            style={{
              backgroundColor: saleBanner.kind === 'success' ? 'var(--ok-bg)' : 'var(--danger-bg)',
              borderColor: saleBanner.kind === 'success' ? 'var(--ok-border)' : 'var(--danger-border)',
              color: saleBanner.kind === 'success' ? 'var(--ok-ink)' : 'var(--danger-ink)',
            }}
          >
            <div className="flex items-center gap-3">
              {saleBanner.kind === 'success' ? (
                <CheckCircle2 size={22} className="shrink-0" />
              ) : (
                <XCircle size={22} className="shrink-0" />
              )}
              <div>
                <div className="text-sm font-bold">{saleBanner.title}</div>
                <div className="text-xs font-medium opacity-90">{saleBanner.detail}</div>
              </div>
            </div>
            <button
              type="button"
              className="rounded-lg p-1 opacity-75 hover:opacity-100"
              onClick={() => setSaleBanner(null)}
              aria-label="Cerrar alerta de venta"
            >
              <X size={16} />
            </button>
          </div>
        )}

        {/* Barra superior del POS: Buscador + Nuevo artículo + Calculadora */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[240px] flex-1">
            <Search
              size={17}
              className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2"
              style={{ color: 'var(--ink-subtle)' }}
            />
            <input
              ref={searchInputRef}
              className="field-input h-11 rounded-xl pr-14 pl-10 text-sm font-semibold"
              style={{ boxShadow: 'var(--shadow-xs)' }}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder='Buscar producto, código, Categoría, Marca o medida (ej. teflón 1/2", clavo 2.5 in)...'
            />
            {query ? (
              <button
                type="button"
                className="absolute top-1/2 right-3 -translate-y-1/2 rounded p-0.5 opacity-60 hover:opacity-100"
                onClick={() => setQuery('')}
                aria-label="Limpiar búsqueda"
              >
                <X size={16} />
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
              className="btn h-11 shrink-0 rounded-xl px-3.5 text-xs font-semibold"
              onClick={() => setQuickCreateOpen(true)}
              title="Registrar nuevo artículo sin salir del POS"
            >
              <Plus size={15} />
              <span>Nuevo artículo</span>
            </button>
          )}

          <button
            type="button"
            className="btn h-11 shrink-0 rounded-xl px-3.5 text-xs font-semibold"
            onClick={() => setCalcOpen(true)}
            title="Abrir calculadora rápida de mostrador"
          >
            <Calculator size={16} />
            <span>Calculadora</span>
          </button>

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
                    icon: <ShoppingCart size={13} />,
                    count: cartLines.length,
                  },
                  {
                    value: 'catalog',
                    label: 'Catálogo táctil',
                    icon: <LayoutGrid size={13} />,
                  },
                ]}
              />
            )}

            <label
              className="inline-flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1 font-semibold"
              style={{
                borderColor: directPosScan ? 'var(--ok-border)' : 'var(--border)',
                backgroundColor: directPosScan ? 'var(--ok-bg)' : 'var(--surface)',
                color: directPosScan ? 'var(--ok-ink)' : 'var(--ink-muted)',
              }}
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
                  className="inline-flex items-center gap-1.5 px-3 py-1 font-semibold hover:opacity-80"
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

        {/* Resultados desplegados de la barra de búsqueda: clic en toda la fila/tarjeta y Categoría/Marca/Unidades muy visibles */}
        {query.trim() !== '' && (
          <div className="bento-card max-h-80 overflow-y-auto p-2.5">
            {searchOut.results.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-3 text-xs">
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
              <div className="space-y-1.5">
                {searchOut.results.slice(0, 12).map((item) => {
                  const p = item.product;
                  const snap = computeMarginFromPrice(p.cost, p.price, p.is_taxable, p.tax_rate);
                  const outOfStock = !p.is_kit && p.stock <= 0;
                  const blocked = outOfStock && !ctx.branch.allow_negative_stock;

                  const handleSelectRow = () => {
                    if (blocked) {
                      notify(`"${p.name}" está agotado.`, 'warn');
                      return;
                    }
                    const added = addProductToCart(p.id, null, 1);
                    if (added) {
                      setLeftView('cart');
                      setQuery('');
                    }
                  };

                  return (
                    <div
                      key={p.id}
                      role="button"
                      tabIndex={blocked ? -1 : 0}
                      onClick={handleSelectRow}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleSelectRow();
                        }
                      }}
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-xs transition-all ${
                        blocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:shadow-sm'
                      }`}
                      style={{
                        borderColor: 'var(--border)',
                        backgroundColor: 'var(--surface)',
                      }}
                    >
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold leading-snug" style={{ color: 'var(--ink)' }}>
                            {p.name}
                          </span>
                          {p.sku && (
                            <span
                              className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold"
                              style={{ backgroundColor: 'var(--surface-muted)', color: 'var(--ink-muted)' }}
                            >
                              {p.sku}
                            </span>
                          )}
                        </div>

                        {/* Categoría, Marca y Unidad con un mismo color; el stock va en un indicador aparte */}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                          <span className="inline-flex items-center gap-1 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                            <FolderTree size={12} /> {item.categoryName ?? 'General'}
                          </span>
                          <span className="inline-flex items-center gap-1 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                            <Award size={12} /> {item.brandName ?? 'Genérica'}
                          </span>
                          <span className="inline-flex items-center gap-1 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                            <Ruler size={12} /> {item.unitName ?? item.unitAbbr ?? 'Unidad'}
                          </span>
                          {!p.is_kit && (
                            <span
                              className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-extrabold tabular-nums"
                              style={{
                                backgroundColor: outOfStock ? 'var(--danger-bg)' : p.stock <= p.min_stock ? 'var(--warn-bg)' : 'var(--ok-bg)',
                                borderColor: outOfStock ? 'var(--danger-border)' : p.stock <= p.min_stock ? 'var(--warn-border)' : 'var(--ok-border)',
                                color: outOfStock ? 'var(--danger-ink)' : p.stock <= p.min_stock ? 'var(--warn-ink)' : 'var(--ok-ink)',
                              }}
                            >
                              <Boxes size={12} />
                              {outOfStock ? 'Agotado' : `Stock: ${formatQty(p.stock)} ${item.unitAbbr ?? 'und'}`}
                            </span>
                          )}

                          {p.aisle && (
                            <span
                              className="inline-flex items-center gap-1 text-[11px] font-semibold"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              <MapPin size={11} /> Pasillo {p.aisle}
                              {p.shelf ? `-${p.shelf}` : ''}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <div className="text-right tabular-nums">
                          <div className="text-base font-extrabold" style={{ color: 'var(--ink)' }}>
                            {formatMoney(snap.finalPrice)}
                          </div>
                          <div className="text-[11px] font-semibold" style={{ color: 'var(--ok-ink)' }}>
                            Clic para agregar ({item.unitAbbr ?? 'Base'})
                          </div>
                        </div>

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
                              disabled={blocked}
                              className="btn min-h-0 px-2.5 py-1.5 text-xs font-bold tabular-nums"
                              onClick={(e) => {
                                e.stopPropagation();
                                addProductToCart(p.id, pr.id, 1);
                                setLeftView('cart');
                                setQuery('');
                              }}
                            >
                              +{pr.name} · {formatMoney(prSnap.finalPrice)}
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
                className="mt-2.5 grid gap-2 border-t pt-2.5 text-xs sm:grid-cols-2"
                style={{ borderColor: 'var(--divider)' }}
              >
                {searchOut.similar.length > 0 && (
                  <div>
                    <div className="mb-1.5 text-[11px] font-semibold" style={{ color: 'var(--ink-muted)' }}>
                      Equivalentes disponibles
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {searchOut.similar.map((s) => (
                        <button
                          key={s.product.id}
                          type="button"
                          className="btn min-h-0 px-2.5 py-1 text-xs"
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
                    <div className="mb-1.5 text-[11px] font-semibold" style={{ color: 'var(--ink-muted)' }}>
                      Complementarios frecuentes
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {searchOut.complements.map((c) => (
                        <button
                          key={c.product.id}
                          type="button"
                          className="btn min-h-0 px-2.5 py-1 text-xs"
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
                      <th className="text-right">Precio de Venta</th>
                      <th className="text-right">Desc. C$</th>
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
                            <div className="text-sm font-bold leading-snug">{line.name}</div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
                              {catItem?.categoryName && (
                                <span className="font-semibold">{catItem.categoryName}</span>
                              )}
                              {line.brandName && <span>· {line.brandName}</span>}
                              {!line.isKit && (
                                <span>
                                  · Disp: {formatQty(line.stockAvailable)} {line.unitAbbr ?? 'und'}
                                </span>
                              )}
                            </div>
                            {catItem && catItem.presentations.length > 0 && (
                              <select
                                aria-label={`Presentación de ${line.name}`}
                                className="mt-1.5 rounded-lg border px-2 py-1 text-xs font-semibold"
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

                          {/* Controles de Cantidad con botones - y + respetando enteros o decimales */}
                          <td className="align-top">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                aria-label={`Disminuir cantidad de ${line.name}`}
                                disabled={!line.allowFraction && line.quantity <= 1}
                                onClick={() =>
                                  handleStepCartQty(line.lineId, line.quantity, line.allowFraction, -1)
                                }
                                className="btn min-h-0 h-9 w-9 shrink-0 rounded-lg p-0 font-bold"
                                title="Quitar unidad"
                              >
                                <Minus size={15} strokeWidth={2.5} />
                              </button>

                              <input
                                type="text"
                                inputMode={line.allowFraction ? 'decimal' : 'numeric'}
                                aria-label={`Cantidad de ${line.name}`}
                                className="h-9 w-20 rounded-lg border px-2.5 text-center text-sm font-bold tabular-nums"
                                style={{
                                  borderColor: 'var(--border-strong)',
                                  backgroundColor: 'var(--surface)',
                                  color: 'var(--ink)',
                                }}
                                value={draftQty !== undefined ? draftQty : String(line.quantity)}
                                onChange={(e) => {
                                  const raw = line.allowFraction
                                    ? e.target.value
                                    : e.target.value.replace(/[^\d]/g, '');
                                  setQtyDrafts((prev) => ({ ...prev, [line.lineId]: raw }));
                                  const num = line.allowFraction ? parseDecimal(raw) : parseInt(raw, 10);
                                  if (Number.isFinite(num) && num > 0) {
                                    updateCartLine(line.lineId, {
                                      quantity: line.allowFraction ? round3(num) : Math.max(1, Math.round(num)),
                                    });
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

                              <button
                                type="button"
                                aria-label={`Aumentar cantidad de ${line.name}`}
                                onClick={() =>
                                  handleStepCartQty(line.lineId, line.quantity, line.allowFraction, 1)
                                }
                                className="btn min-h-0 h-9 w-9 shrink-0 rounded-lg p-0 font-bold"
                                title="Agregar unidad"
                              >
                                <Plus size={15} strokeWidth={2.5} />
                              </button>

                              <span
                                className="ml-0.5 max-w-28 break-words text-xs font-semibold"
                                style={{ color: 'var(--ink-muted)' }}
                              >
                                {lineUnitLabel(line)}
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
                                aria-label={`Precio de venta de ${line.name}`}
                                className="h-9 w-24 rounded-lg border px-2.5 text-right text-xs font-bold tabular-nums"
                                style={{
                                  borderColor: isPriceEditable ? 'var(--border-strong)' : 'var(--divider)',
                                  backgroundColor: isPriceEditable ? 'var(--surface)' : 'var(--surface-muted)',
                                  color: 'var(--ink)',
                                }}
                                value={displayPrice(line.unitPrice, line.quantity)}
                                onChange={(e) =>
                                  updateCartLine(line.lineId, {
                                    unitPrice: toUnitPrice(Number(e.target.value), line.quantity),
                                  })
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
                              step="0.01"
                              aria-label={`Descuento en córdobas en ${line.name}`}
                              className="h-9 w-20 rounded-lg border px-2 text-right text-xs font-bold tabular-nums"
                              style={{
                                borderColor: 'var(--border-strong)',
                                backgroundColor: 'var(--surface)',
                                color: 'var(--ink)',
                              }}
                              value={line.discountAmount || ''}
                              placeholder="0"
                              onChange={(e) =>
                                updateCartLine(line.lineId, { discountAmount: Number(e.target.value) || 0 })
                              }
                            />
                          </td>

                          <td className="text-right align-top tabular-nums">
                            <div className="text-sm font-bold">{formatMoney(calc.total)}</div>
                          </td>

                          <td className="text-right align-top">
                            <button
                              type="button"
                              className="rounded-lg p-1.5 opacity-60 transition-opacity hover:opacity-100"
                              style={{ color: 'var(--danger-ink)' }}
                              onClick={() => removeCartLine(line.lineId)}
                              aria-label={`Quitar ${line.name} del carrito`}
                            >
                              <Trash2 size={15} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Pie dentro de la tarjeta del carrito */}
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-t px-3.5 py-2.5 text-xs"
                style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <label className="font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    Desc. global C$
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    className="field-input h-8 w-24 py-1 text-right text-xs font-bold"
                    title="Se reparte entre los artículos según su importe (Enter para aplicar)"
                    placeholder={cartDiscountTotal > 0 ? String(cartDiscountTotal) : '0'}
                    value={globalDiscountDraft}
                    onChange={(e) => setGlobalDiscountDraft(e.target.value)}
                    onBlur={commitGlobalDiscount}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitGlobalDiscount();
                      }
                    }}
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
                    className="btn min-h-0 px-3.5 py-1.5 text-sm font-extrabold"
                    style={{
                      backgroundColor: '#dc2626',
                      borderColor: '#b91c1c',
                      color: '#ffffff',
                      boxShadow: '0 4px 12px -3px rgba(220, 38, 38, 0.45)',
                    }}
                    onClick={() => clearCart(true)}
                    title="Vaciar todo el carrito"
                  >
                    <Trash2 size={15} /> Vaciar
                  </button>
                </div>
              </div>
            </>
          )}
        </BentoCard>
      </section>

      {/* Panel derecho ~35%: Tarjeta Hero de cobro, cliente con Agregar Cliente, métodos de pago y botón Procesar Venta */}
      <aside
        ref={paymentSectionRef}
        className="pos-pay-panel flex min-w-0 flex-col justify-between border-t p-3.5 lg:w-[35%] lg:basis-[35%] lg:border-t-0 lg:border-l lg:p-4"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
      >
        {/* Contenido del cobro: si crece (p. ej. Pago combinado) se desplaza por dentro y el
            botón Procesar Venta queda siempre fijo y visible al pie del panel */}
        <div className="pos-pay-content min-h-0 flex-1 space-y-3.5">
          {/* Tarjeta Hero Fintech: Visor de Total a Cobrar */}
          <BentoCard hero className="p-4">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-bold tracking-wider uppercase" style={{ color: 'var(--hero-muted)' }}>
                Total a cobrar
              </span>
              <span
                className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-semibold tabular-nums"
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
                {selectedRegister?.code ?? 'CAJA'} · {cartLines.length}{' '}
                {cartLines.length === 1 ? 'línea' : 'líneas'}
              </span>
            </div>

            <div className="mt-1.5 text-3xl font-extrabold tracking-tight">
              <AnimatedCounter value={totals.total} format="currency" />
            </div>

            <div
              className="mt-3 grid grid-cols-2 gap-2 border-t pt-2.5 text-xs tabular-nums"
              style={{ borderColor: 'rgba(255,255,255,0.1)' }}
            >
              <div>
                <div style={{ color: 'var(--hero-muted)' }}>Importe bruto</div>
                <div className="font-bold">{formatMoney(totals.total + totals.discount)}</div>
              </div>
              <div className="text-right">
                <div style={{ color: 'var(--hero-muted)' }}>Descuento</div>
                <div className="font-bold">
                  {totals.discount > 0 ? `-${formatMoney(totals.discount)}` : 'C$ 0.00'}
                </div>
              </div>
            </div>
          </BentoCard>

          {!activeSession && (
            <div
              className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs font-semibold"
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
                className="flex w-full items-center justify-between gap-2 text-left font-semibold"
                onClick={() => setShowLowCoinsDetail((v) => !v)}
              >
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle size={14} className="shrink-0" />
                  <span>Sencillo bajo en {lowCoins.length} denominación(es)</span>
                </span>
                {showLowCoinsDetail ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
              {showLowCoinsDetail && (
                <div
                  className="mt-1.5 border-t pt-1.5 text-[11px] leading-relaxed"
                  style={{ borderColor: 'var(--warn-border)' }}
                >
                  {lowCoins.map((c) => `C$ ${c.value}: ${c.qty} pza(s) (mín. ${c.threshold})`).join(' · ')}
                </div>
              )}
            </div>
          )}

          {/* Selector de cliente con opción/botón de "Agregar Cliente" */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="pos-customer" className="font-bold" style={{ color: 'var(--ink)' }}>
                Cliente
              </label>
              {canManageCustomers && (
                <button
                  type="button"
                  className="btn min-h-0 px-2.5 py-1 text-xs font-bold"
                  onClick={() => setCustomerModalOpen(true)}
                >
                  <UserPlus size={13} />
                  <span>Agregar Cliente</span>
                </button>
              )}
            </div>

            <SearchableSelect
              id="pos-customer"
              className="text-sm font-semibold"
              clearable
              placeholder="Buscar cliente por nombre o RUC…"
              value={cartCustomerId ?? ''}
              onChange={(e) => {
                if (e.target.value === '__add_new__') {
                  setCustomerModalOpen(true);
                  return;
                }
                setCartCustomerId(e.target.value || null);
              }}
            >
              <option value="">Consumidor final (contado)</option>
              {customers
                .filter((c) => c.active)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.tax_id ? ` · RUC/Céd: ${c.tax_id}` : ''}
                  </option>
                ))}
              {canManageCustomers && <option value="__add_new__">+ Agregar Cliente...</option>}
            </SearchableSelect>

            {selectedCustomer && (
              <div
                className="flex flex-wrap items-center justify-between gap-1.5 rounded-xl border px-3 py-2 text-[11px]"
                style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--border)' }}
              >
                <div className="font-semibold">
                  {selectedCustomer.tax_id ? `RUC: ${selectedCustomer.tax_id}` : 'Sin RUC'}
                  {selectedCustomer.phone ? ` · Tel: ${selectedCustomer.phone}` : ''}
                </div>
                <div className="font-bold tabular-nums" style={{ color: 'var(--ok-ink)' }}>
                  {selectedCustomer.store_credit > 0 ? `A favor: ${formatMoney(selectedCustomer.store_credit)}` : ''}
                </div>
                <button
                  type="button"
                  className="btn btn-danger min-h-0 px-2.5 py-1 text-xs font-bold"
                  onClick={() => setCartCustomerId(null)}
                  title="Quitar el cliente de esta venta (no lo elimina del directorio)"
                >
                  <X size={13} /> Quitar cliente
                </button>
              </div>
            )}
          </div>

          {/* Método de pago segmentado y pagos combinados (sin botones rápidos de denominación en esta pantalla) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold" style={{ color: 'var(--ink)' }}>
                Método de pago
              </span>
              <button
                type="button"
                className="text-xs font-bold hover:underline"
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
                      className="field-input col-span-5 min-h-0 py-1.5 text-xs font-semibold"
                      value={p.method}
                      onChange={(e) => {
                        const copy = [...payments];
                        copy[idx] = { ...p, method: e.target.value as PaymentMethod };
                        setPayments(copy);
                      }}
                    >
                      {(['cash', 'transfer', 'card', 'store_credit'] as PaymentMethod[]).map((m) => (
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
                      className="field-input col-span-4 min-h-0 py-1.5 text-right text-xs font-bold tabular-nums"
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
                    className="font-semibold hover:underline"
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
                  <span className="font-semibold tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                    Cubierto: {formatMoney(round2(cashPaymentAmount + nonCashSum))} / {formatMoney(totals.total)}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Botón ejecutivo: "Procesar Venta" */}
        <div className="mt-3 shrink-0 space-y-2.5 border-t pt-3" style={{ borderColor: 'var(--divider)' }}>
          <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
            <input
              type="checkbox"
              className="rounded"
              checked={printTicket}
              onChange={(e) => setPrintTicket(e.target.checked)}
            />
            <span>Imprimir comprobante 80 mm al confirmar</span>
          </label>

          <button
            type="button"
            disabled={submitting || cartLines.length === 0}
            onClick={handleOpenProcessSaleModal}
            className="btn btn-charge h-13 w-full justify-between rounded-xl px-4 text-base font-extrabold"
          >
            <span>Procesar Venta · {formatMoney(totals.total)}</span>
            <span
              className="rounded-md px-2 py-0.5 font-mono text-xs"
              style={{ backgroundColor: 'rgba(0,0,0,0.18)' }}
            >
              F9
            </span>
          </button>
        </div>
      </aside>

      {/* MODAL EN GRANDE: "Procesar Venta" */}
      {processModalOpen && (
        <div
          className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-label="Procesar Venta"
        >
          <div className="modal-panel flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden">
            {/* Cabecera del modal */}
            <div
              className="flex items-center justify-between border-b px-5 py-4"
              style={{ borderColor: 'var(--divider)' }}
            >
              <div>
                <h2 className="text-lg font-extrabold tracking-tight">Procesar Venta</h2>
                <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                  Cliente: <strong style={{ color: 'var(--ink)' }}>{selectedCustomer?.name ?? 'Consumidor final'}</strong>
                  {selectedCustomer?.tax_id ? ` · RUC: ${selectedCustomer.tax_id}` : ''}
                  {' · '}Caja: <strong style={{ color: 'var(--ink)' }}>{selectedRegister?.name}</strong>
                </p>
              </div>
              <button
                type="button"
                disabled={submitting}
                className="btn min-h-0 p-2"
                onClick={() => setProcessModalOpen(false)}
                aria-label="Cerrar modal"
              >
                <X size={18} />
              </button>
            </div>

            {/* Cuerpo dividido: listado detallado de productos + panel de efectivo recibido y vuelto entero */}
            <div className="grid flex-1 gap-5 overflow-y-auto p-5 lg:grid-cols-12">
              {/* Listado detallado de todos los productos a vender */}
              <div className="flex flex-col lg:col-span-7">
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-sm font-bold">
                    Detalle de productos a vender ({pricedLines.length}{' '}
                    {pricedLines.length === 1 ? 'artículo' : 'artículos'})
                  </h3>
                  <span className="text-xs font-semibold tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                    Unidades totales: {formatQty(cartLines.reduce((acc, l) => acc + l.quantity, 0))}
                  </span>
                </div>

                <div
                  className="max-h-[46vh] flex-1 overflow-y-auto rounded-2xl border"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <table className="data-table text-xs">
                    <thead>
                      <tr className="text-left">
                        <th>Producto</th>
                        <th className="text-right">Cant.</th>
                        <th className="text-right">Precio de Venta</th>
                        <th className="text-right">Subtotal</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pricedLines.map(({ line, calc }) => (
                        <tr key={line.lineId}>
                          <td>
                            <div className="font-bold" style={{ color: 'var(--ink)' }}>
                              {line.name}
                            </div>
                            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              {line.presentationName ? `${line.presentationName} (x${line.factor})` : line.unitAbbr ?? 'und'}
                              {line.discountAmount > 0 ? ` · Desc. ${formatMoney(line.discountAmount)}` : ''}
                            </div>
                          </td>
                          <td className="text-right font-bold tabular-nums">
                            {formatQty(line.quantity)} {lineUnitLabel(line)}
                          </td>
                          <td className="text-right font-semibold tabular-nums">
                            {formatMoney(displayPrice(line.unitPrice, line.quantity))}
                          </td>
                          <td className="text-right font-extrabold tabular-nums">
                            {formatMoney(calc.total)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Resumen completo de la venta */}
                <div
                  className="mt-3 space-y-1.5 rounded-2xl border p-4 text-xs tabular-nums"
                  style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--border)' }}
                >
                  <div className="flex justify-between font-semibold">
                    <span style={{ color: 'var(--ink-muted)' }}>Importe de artículos</span>
                    <span>{formatMoney(totals.total + totals.discount)}</span>
                  </div>
                  {totals.discount > 0 && (
                    <div className="flex justify-between font-semibold" style={{ color: 'var(--ok-ink)' }}>
                      <span>Descuento aplicado</span>
                      <span>-{formatMoney(totals.discount)}</span>
                    </div>
                  )}
                  <div className="flex justify-between font-semibold">
                    <span style={{ color: 'var(--ink-muted)' }}>Método(s) de pago</span>
                    <span>
                      {payments
                        .filter((p) => p.amount > 0)
                        .map((p) => `${METHOD_NAMES[p.method]} (${formatMoney(p.amount)})`)
                        .join(' + ')}
                    </span>
                  </div>
                  <div
                    className="flex items-baseline justify-between border-t pt-2 text-base font-extrabold"
                    style={{ borderColor: 'var(--border-strong)' }}
                  >
                    <span>TOTAL DE LA VENTA</span>
                    <span className="text-xl">{formatMoney(totals.total)}</span>
                  </div>
                </div>
              </div>

              {/* Columna derecha del modal: Efectivo recibido y Vuelto a entregar redondeado a entero */}
              <div className="flex flex-col justify-between space-y-4 lg:col-span-5">
                <div className="space-y-4">
                  <div
                    className="rounded-2xl border p-4 tabular-nums"
                    style={{ backgroundImage: 'var(--hero-bg)', color: 'var(--hero-ink)', borderColor: 'var(--hero-border)' }}
                  >
                    <div className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--hero-muted)' }}>
                      Total a pagar
                    </div>
                    <div className="mt-1 text-3xl font-extrabold">{formatMoney(totals.total)}</div>
                    <div
                      className="mt-3 flex flex-wrap items-end justify-between gap-3 border-t pt-3"
                      style={{ borderColor: 'color-mix(in srgb, var(--hero-ink) 16%, transparent)' }}
                    >
                      <div>
                        <div className="text-xs font-semibold" style={{ color: 'var(--hero-muted)' }}>
                          En dólares
                        </div>
                        <div className="mt-0.5 text-xl font-extrabold">{formatAsUsd(totals.total, usdRate)}</div>
                      </div>
                      <div className="text-right">
                        <label
                          htmlFor={usdRateEditable ? 'pos-usd-rate' : undefined}
                          className="block text-xs font-semibold"
                          style={{ color: 'var(--hero-muted)' }}
                        >
                          Tasa del dólar
                        </label>
                        {usdRateEditable ? (
                          <div
                            className="mt-1 inline-flex h-10 items-center gap-1.5 rounded-xl border px-3 text-base font-bold focus-within:ring-2 focus-within:ring-current"
                            style={{
                              backgroundColor: 'color-mix(in srgb, var(--hero-ink) 10%, transparent)',
                              borderColor: saleRateProblem ? '#fca5a5' : 'color-mix(in srgb, var(--hero-ink) 28%, transparent)',
                            }}
                          >
                            <span aria-hidden="true">C$</span>
                            <input
                              id="pos-usd-rate"
                              type="text"
                              inputMode="decimal"
                              autoComplete="off"
                              disabled={submitting}
                              value={saleRateInput ?? formatUsdRate(generalUsdRate).replace('C$ ', '')}
                              onFocus={(e) => e.currentTarget.select()}
                              onChange={(e) => handleSaleRateChange(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') e.preventDefault();
                              }}
                              aria-invalid={Boolean(saleRateProblem)}
                              aria-describedby={saleRateInput !== null ? 'pos-usd-rate-help' : undefined}
                              className="w-20 border-0 bg-transparent p-0 text-right text-base font-bold tabular-nums outline-none"
                              style={{ color: 'var(--hero-ink)' }}
                            />
                            <Pencil size={14} aria-hidden="true" style={{ color: 'var(--hero-muted)' }} />
                          </div>
                        ) : (
                          <div className="mt-0.5 text-base font-bold">{formatUsdRate(usdRate)}</div>
                        )}
                      </div>
                    </div>
                    {usdRateEditable && saleRateInput !== null && (
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
                        <span id="pos-usd-rate-help" style={{ color: saleRateProblem ? '#fca5a5' : 'var(--hero-ink)' }}>
                          {saleRateProblem ?? 'Tasa solo para esta venta'}
                        </span>
                        <button
                          type="button"
                          disabled={submitting}
                          className="rounded-lg px-1 py-1 font-bold underline underline-offset-4"
                          style={{ color: 'var(--hero-ink)' }}
                          onClick={() => handleSaleRateChange(null)}
                        >
                          Volver a {formatUsdRate(generalUsdRate)}
                        </button>
                      </div>
                    )}
                    {cashPaymentAmount > 0 && cashPaymentAmount !== totals.total && (
                      <div className="mt-1 text-xs font-semibold" style={{ color: 'var(--hero-muted)' }}>
                        Porción en efectivo: {formatMoney(cashPaymentAmount)}
                      </div>
                    )}
                  </div>

                  {cashPaymentAmount > 0 ? (
                    <>
                      <div>
                        <label
                          htmlFor="pos-cash-received-input"
                          className="mb-1.5 block text-sm font-extrabold"
                          style={{ color: 'var(--ink)' }}
                        >
                          Efectivo recibido (C$)
                        </label>
                        <input
                          ref={cashInputRef}
                          id="pos-cash-received-input"
                          type="text"
                          inputMode="decimal"
                          autoComplete="off"
                          placeholder="0.00"
                          value={cashReceivedInput}
                          onKeyDown={(e) => {
                            if (e.ctrlKey || e.metaKey || e.altKey) return;
                            const allowedControl = [
                              'Backspace',
                              'Delete',
                              'Tab',
                              'ArrowLeft',
                              'ArrowRight',
                              'Home',
                              'End',
                              'Enter',
                              'Escape',
                            ];
                            if (allowedControl.includes(e.key)) {
                              if (e.key === 'Enter' && !submitting) {
                                e.preventDefault();
                                void handleExecuteSale();
                              }
                              return;
                            }
                            if (e.key === '.' || e.key === ',') {
                              if (cashReceivedInput.includes('.')) {
                                e.preventDefault();
                              }
                              return;
                            }
                            if (!/^\d$/.test(e.key)) {
                              e.preventDefault();
                            }
                          }}
                          onChange={(e) => {
                            setCashReceivedInput(sanitizeCashInput(e.target.value));
                            setReceivedCounts({});
                            setChangeCounts({});
                          }}
                          onBlur={() => {
                            if (cashReceivedInput && !cashReceivedInput.endsWith('.')) {
                              const num = Number(cashReceivedInput);
                              if (Number.isFinite(num) && num >= 0) {
                                setCashReceivedInput(num.toFixed(2));
                              }
                            } else if (cashReceivedInput.endsWith('.')) {
                              setCashReceivedInput(`${cashReceivedInput}00`);
                            }
                          }}
                          className="field-input h-14 rounded-xl px-4 text-right text-2xl font-extrabold tabular-nums"
                          style={{ borderColor: 'var(--border-strong)' }}
                        />
                        {cashReceivedAmount > 0 && (
                          <p className="mt-1.5 text-right text-sm font-bold tabular-nums" style={{ color: 'var(--ink)' }}>
                            Recibido en dólares: {formatAsUsd(cashReceivedAmount, usdRate)}
                            {usdBillsTotal(receivedCountBreakdown) > 0
                              ? ` · Billetes: US$ ${usdBillsTotal(receivedCountBreakdown).toFixed(2)}`
                              : ''}
                          </p>
                        )}
                        {cashReceivedAmount + 0.001 < cashPaymentAmount && (
                          <p className="mt-1.5 text-xs font-bold" style={{ color: 'var(--danger-ink)' }}>
                            Faltan {formatMoney(round2(cashPaymentAmount - cashReceivedAmount))} para cubrir el monto en efectivo.
                          </p>
                        )}
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => setShowReceivedDenoms((v) => !v)}
                          aria-expanded={showReceivedDenoms}
                          aria-controls="pos-received-denominations"
                          className="btn mt-2.5 w-full rounded-xl text-sm font-bold"
                        >
                          {showReceivedDenoms ? <Minus size={16} /> : <Plus size={16} />}
                          <span>
                            {showReceivedDenoms ? 'Ocultar denominaciones' : 'Agregar denominación'}
                            {receivedCountBreakdown.length > 0
                              ? ` (${breakdownPieces(receivedCountBreakdown)} ${
                                  breakdownPieces(receivedCountBreakdown) === 1 ? 'pieza' : 'piezas'
                                })`
                              : ''}
                          </span>
                        </button>
                        {showReceivedDenoms && (
                          <div id="pos-received-denominations" className="mt-2.5 max-h-72 overflow-y-auto pr-1">
                            <DenominationGrid
                              denominations={saleDenominations}
                              counts={receivedCounts}
                              onChange={handleReceivedCountsChange}
                              compact
                            />
                          </div>
                        )}
                      </div>

                      {/* Indicador de Vuelto a entregar en tamaño grande, resaltado y redondeado a número entero */}
                      <div
                        className="rounded-2xl border-2 p-5 text-center tabular-nums"
                        style={{
                          backgroundColor:
                            cashReceivedAmount + 0.001 >= cashPaymentAmount ? 'var(--ok-bg)' : 'var(--surface-muted)',
                          borderColor:
                            cashReceivedAmount + 0.001 >= cashPaymentAmount ? 'var(--ok-border)' : 'var(--border)',
                        }}
                      >
                        <div
                          className="text-xs font-extrabold tracking-wider uppercase"
                          style={{
                            color:
                              cashReceivedAmount + 0.001 >= cashPaymentAmount ? 'var(--ok-ink)' : 'var(--ink-muted)',
                          }}
                        >
                          Vuelto a entregar
                        </div>
                        <div
                          className="mt-1.5 text-4xl font-black tracking-tight sm:text-5xl"
                          style={{
                            color:
                              cashReceivedAmount + 0.001 >= cashPaymentAmount ? 'var(--ok-ink)' : 'var(--ink-muted)',
                          }}
                        >
                          C$ {new Intl.NumberFormat('es-NI', { maximumFractionDigits: 0 }).format(integerChangeToDeliver)}
                        </div>
                        <div className="mt-1.5 text-sm font-bold" style={{ color: 'var(--ink)' }}>
                          Vuelto en dólares: {formatAsUsd(integerChangeToDeliver, usdRate)}
                        </div>
                        <div className="mt-1.5 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                          Vuelto redondeado automáticamente a número entero
                        </div>
                      </div>

                      {(integerChangeToDeliver > 0 || changeCountBreakdown.length > 0) && (
                        <div>
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => setShowChangeDenoms((v) => !v)}
                            aria-expanded={showChangeDenoms}
                            aria-controls="pos-change-denominations"
                            className="btn w-full rounded-xl text-sm font-bold"
                          >
                            {showChangeDenoms ? <Minus size={16} /> : <Plus size={16} />}
                            <span>
                              {showChangeDenoms ? 'Ocultar denominaciones del vuelto' : 'Agregar denominación del vuelto (opcional)'}
                            </span>
                          </button>
                          {showChangeDenoms && (
                            <div id="pos-change-denominations" className="mt-2.5 max-h-72 overflow-y-auto pr-1">
                              <DenominationGrid
                                denominations={saleDenominations}
                                counts={changeCounts}
                                onChange={setChangeCounts}
                                compact
                              />
                            </div>
                          )}
                          {changeCountBreakdown.length > 0 && (
                            <div className="mt-2 flex items-center justify-between gap-2">
                              <p
                                className="text-sm font-bold"
                                style={{
                                  color: changeCountMismatch
                                    ? 'var(--danger-ink)'
                                    : changeCountMissingInDrawer
                                      ? 'var(--warn-ink)'
                                      : 'var(--ok-ink)',
                                }}
                              >
                                {changeCountMismatch
                                  ? changeCountTotal < integerChangeToDeliver
                                    ? `No cuadra: faltan C$ ${round2(integerChangeToDeliver - changeCountTotal)} del vuelto.`
                                    : `No cuadra: sobran C$ ${round2(changeCountTotal - integerChangeToDeliver)} del vuelto.`
                                  : changeCountMissingInDrawer
                                    ? 'El monto cuadra, pero la gaveta no tiene registradas esas piezas. Se guardará solo el efectivo neto.'
                                    : 'El vuelto cuadra con la caja.'}
                              </p>
                              <button type="button" className="btn text-xs font-bold" onClick={() => setChangeCounts({})}>
                                Borrar conteo
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  ) : (
                    <div
                      className="rounded-2xl border p-4 text-xs font-semibold"
                      style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--border)' }}
                    >
                      Esta venta no incluye pago en efectivo. Verifique la referencia o cliente antes de confirmar.
                    </div>
                  )}
                </div>

                {/* Acciones finales: Cancelar Venta y Confirmar Venta */}
                <div className="flex flex-col-reverse gap-2.5 pt-2 sm:flex-row">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      setProcessModalOpen(false);
                      setCashReceivedInput('');
                    }}
                    className="btn btn-danger h-12 flex-1 rounded-xl text-sm font-bold"
                  >
                    <X size={16} />
                    <span>Cancelar Venta</span>
                  </button>

                  <button
                    type="button"
                    disabled={
                      submitting ||
                      (cashPaymentAmount > 0 && (cashReceivedAmount + 0.001 < cashPaymentAmount || changeCountMismatch))
                    }
                    onClick={() => void handleExecuteSale()}
                    className="btn btn-charge h-12 flex-1 rounded-xl text-sm font-extrabold"
                  >
                    <CheckCircle2 size={17} />
                    <span>{submitting ? 'Registrando...' : 'Confirmar y Facturar'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Agregar Cliente desde el POS */}
      {customerModalOpen && (
        <div
          className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Agregar Cliente"
        >
          <form onSubmit={handleSaveNewCustomer} className="modal-panel w-full max-w-lg space-y-4 p-5">
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--divider)' }}>
              <div className="flex items-center gap-2">
                <UserPlus size={18} />
                <h2 className="text-base font-bold">Agregar Cliente</h2>
              </div>
              <button
                type="button"
                className="btn min-h-0 p-1.5"
                onClick={() => setCustomerModalOpen(false)}
                aria-label="Cerrar modal de cliente"
              >
                <X size={16} />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-bold">Nombre completo o razón social *</label>
                <input
                  required
                  autoFocus
                  className="field-input text-xs font-semibold"
                  placeholder="Ej. Constructora del Norte S.A. / Juan Pérez"
                  value={customerForm.name}
                  onChange={(e) => setCustomerForm({ ...customerForm, name: e.target.value })}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold">RUC / Cédula</label>
                <input
                  className="field-input text-xs font-semibold"
                  placeholder="Ej. J0310000000000"
                  value={customerForm.tax_id ?? ''}
                  onChange={(e) => setCustomerForm({ ...customerForm, tax_id: e.target.value })}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold">Teléfono</label>
                <input
                  className="field-input text-xs font-semibold"
                  placeholder="Ej. 88880000"
                  value={customerForm.phone ?? ''}
                  inputMode="numeric"
                  maxLength={8}
                  pattern="\d{8}"
                  title="Número de teléfono de 8 dígitos"
                  onChange={(e) => setCustomerForm({ ...customerForm, phone: e.target.value.replace(/\D/g, '').slice(0, 8) })}
                />
              </div>

              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-bold">Correo electrónico</label>
                <input
                  type="email"
                  className="field-input text-xs font-semibold"
                  placeholder="Opcional"
                  value={customerForm.email ?? ''}
                  onChange={(e) => setCustomerForm({ ...customerForm, email: e.target.value })}
                />
              </div>

              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-bold">Dirección</label>
                <input
                  className="field-input text-xs font-semibold"
                  placeholder="Dirección del cliente o proyecto..."
                  value={customerForm.address ?? ''}
                  onChange={(e) => setCustomerForm({ ...customerForm, address: e.target.value })}
                />
              </div>

              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-bold">Notas / Observaciones</label>
                <input
                  className="field-input text-xs font-semibold"
                  placeholder="Opcional..."
                  value={customerForm.notes ?? ''}
                  onChange={(e) => setCustomerForm({ ...customerForm, notes: e.target.value })}
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t pt-3" style={{ borderColor: 'var(--divider)' }}>
              <button
                type="button"
                disabled={customerSaving}
                className="btn text-xs"
                onClick={() => setCustomerModalOpen(false)}
              >
                Cancelar
              </button>
              <button type="submit" disabled={customerSaving} className="btn btn-primary text-xs">
                {customerSaving ? 'Guardando...' : 'Guardar y seleccionar cliente'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Calculadora funcional rápida */}
      {calcOpen && (
        <div
          className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Calculadora"
        >
          <div className="modal-panel w-full max-w-xs space-y-3 p-4">
            <div className="flex items-center justify-between border-b pb-2.5" style={{ borderColor: 'var(--divider)' }}>
              <div className="flex items-center gap-2 text-sm font-bold">
                <Calculator size={16} />
                <span>Calculadora Rápida</span>
              </div>
              <button
                type="button"
                className="btn min-h-0 p-1.5"
                onClick={() => setCalcOpen(false)}
                aria-label="Cerrar calculadora"
              >
                <X size={15} />
              </button>
            </div>

            <div
              className="rounded-xl border px-3.5 py-3 text-right tabular-nums"
              style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--border-strong)' }}
            >
              <div className="h-4 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                {calcPrev !== null && calcOp ? `${formatNumber(calcPrev)} ${calcOp}` : ''}
              </div>
              <div className="truncate text-2xl font-extrabold">{calcDisplay}</div>
            </div>

            <div className="grid grid-cols-4 gap-1.5">
              <button type="button" className="btn btn-danger col-span-2 text-xs font-bold" onClick={calcClear}>
                C (Limpiar)
              </button>
              <button type="button" className="btn text-xs font-bold" onClick={calcBackspace} title="Borrar dígito">
                <Delete size={15} />
              </button>
              <button type="button" className="btn text-sm font-extrabold" onClick={() => calcChooseOp('÷')}>
                ÷
              </button>

              {['7', '8', '9'].map((d) => (
                <button key={d} type="button" className="btn text-sm font-bold" onClick={() => calcInputDigit(d)}>
                  {d}
                </button>
              ))}
              <button type="button" className="btn text-sm font-extrabold" onClick={() => calcChooseOp('×')}>
                ×
              </button>

              {['4', '5', '6'].map((d) => (
                <button key={d} type="button" className="btn text-sm font-bold" onClick={() => calcInputDigit(d)}>
                  {d}
                </button>
              ))}
              <button type="button" className="btn text-sm font-extrabold" onClick={() => calcChooseOp('-')}>
                −
              </button>

              {['1', '2', '3'].map((d) => (
                <button key={d} type="button" className="btn text-sm font-bold" onClick={() => calcInputDigit(d)}>
                  {d}
                </button>
              ))}
              <button type="button" className="btn text-sm font-extrabold" onClick={() => calcChooseOp('+')}>
                +
              </button>

              <button type="button" className="btn col-span-2 text-sm font-bold" onClick={() => calcInputDigit('0')}>
                0
              </button>
              <button type="button" className="btn text-sm font-bold" onClick={() => calcInputDigit('.')}>
                .
              </button>
              <button type="button" className="btn btn-primary text-sm font-extrabold" onClick={calcEquals}>
                =
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Cerrar Registro (Arqueo Ciego Corte Z directo desde el POS) */}
      {closeRegisterModalOpen && activeSession && (
        <div
          className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Cerrar Registro"
        >
          <form
            onSubmit={handleCloseRegisterConfirm}
            className="modal-panel flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between border-b px-5 py-3.5" style={{ borderColor: 'var(--divider)' }}>
              <div className="flex items-center gap-2.5">
                <EyeOff size={18} />
                <div>
                  <h2 className="text-base font-bold">
                    Cerrar Registro · {selectedRegister?.name} ({selectedRegister?.code})
                  </h2>
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Ingrese el conteo físico de efectivo en gaveta para ejecutar el cierre de turno (Corte Z).
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="btn min-h-0 p-1.5"
                onClick={() => setCloseRegisterModalOpen(false)}
                aria-label="Cerrar ventana"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              <DenominationGrid denominations={denominations} counts={zCounts} onChange={setZCounts} usdFromDrawer={drawer} compact />

              <div>
                <label className="mb-1 block text-xs font-bold">Observaciones de cierre</label>
                <input
                  className="field-input text-xs"
                  placeholder="Opcional: notas del turno, vouchers entregados, etc."
                  value={zNotes}
                  onChange={(e) => setZNotes(e.target.value)}
                />
              </div>
            </div>

            <div
              className="flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3.5"
              style={{ borderColor: 'var(--divider)' }}
            >
              <button
                type="button"
                className="btn text-xs"
                onClick={() => {
                  setCloseRegisterModalOpen(false);
                  navigate('/cash');
                }}
              >
                Ir a Control de Caja completo
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={closingRegister}
                  className="btn text-xs"
                  onClick={() => setCloseRegisterModalOpen(false)}
                >
                  Cancelar
                </button>
                <button type="submit" disabled={closingRegister} className="btn btn-danger text-xs font-bold">
                  {closingRegister ? 'Cerrando registro...' : 'Confirmar y Cerrar Registro'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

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
