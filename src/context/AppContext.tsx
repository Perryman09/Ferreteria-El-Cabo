import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { lowCoinAlerts, type Breakdown, type LowCoinAlert } from '@/lib/coinChange';
import { formatMoney as formatCordobas, round2, round3 } from '@/lib/money';
import { ProductSearchIndex } from '@/lib/search';
import { playNoticeSound } from '@/lib/sounds';
import {
  clearCachedAuthUser,
  getCachedAuthUser,
  isSupabaseConfigured,
  setCachedAuthUser,
  supabase,
} from '@/lib/supabase';
import {
  fetchActiveCashSession,
  fetchAppContext,
  fetchCatalogBundle,
  fetchCustomers,
  isLocalEvaluationEnabled,
  migrateLegacyOutbox,
  logClientAuditEvent,
  setLocalEvaluationEnabled,
  switchLocalRole,
} from '@/services/posBackend';
import {
  getSyncState,
  retryFailedSync,
  startSyncEngine,
  subscribeSync,
  syncNow as runSync,
  toErrorMessage,
  type SyncEngineState,
} from '@/services/syncEngine';
import type { AppRole, CashRegisterRow, CashSessionRow, CustomerRow, QuoteItemRow, QuoteRow } from '@/types/database';
import type {
  AppContextData,
  CartLine,
  CatalogBundle,
  HeldCart,
  PermissionKey,
  SaleDocument,
} from '@/types/domain';
import { syncThemeToMode, THEME_CHANGE_EVENT } from '@/lib/appTheme';

export interface ToastNotice {
  id: string;
  text: string;
  tone: 'info' | 'ok' | 'warn' | 'danger';
}

interface PersistedCartState {
  lines: CartLine[];
  customerId: string | null;
  quoteId: string | null;
  notes: string;
  globalDiscountPct: number;
  held: HeldCart[];
}

const CART_STORAGE_KEY = 'elcabo_pos_cart_v1';
const THEME_KEY = 'elcabo_theme_v1';
const REGISTER_KEY = 'elcabo_register_v1';

const EMPTY_CATALOG: CatalogBundle = {
  products: [],
  brands: [],
  categories: [],
  subcategories: [],
  units: [],
  suppliers: [],
  presentations: [],
  aliases: [],
  relations: [],
  kits: [],
  kitItems: [],
};

function loadPersistedCart(): PersistedCartState {
  try {
    const raw = localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return { lines: [], customerId: null, quoteId: null, notes: '', globalDiscountPct: 0, held: [] };
    const parsed = JSON.parse(raw) as Partial<PersistedCartState>;
    return {
      lines: Array.isArray(parsed.lines) ? parsed.lines : [],
      customerId: parsed.customerId ?? null,
      quoteId: parsed.quoteId ?? null,
      notes: parsed.notes ?? '',
      globalDiscountPct: Number(parsed.globalDiscountPct) || 0,
      held: Array.isArray(parsed.held) ? parsed.held : [],
    };
  } catch {
    return { lines: [], customerId: null, quoteId: null, notes: '', globalDiscountPct: 0, held: [] };
  }
}

interface AppStateValue {
  loading: boolean;
  authError: string | null;
  ctx: AppContextData | null;
  catalog: CatalogBundle;
  searchIndex: ProductSearchIndex;
  customers: CustomerRow[];
  selectedRegister: CashRegisterRow | null;
  selectRegister: (registerId: string) => void;
  activeSession: CashSessionRow | null;
  drawer: Breakdown;
  lowCoins: LowCoinAlert[];
  hasPermission: (perm: PermissionKey) => boolean;
  refreshAll: (opts?: { silent?: boolean }) => Promise<void>;
  refreshCatalog: () => Promise<void>;
  refreshCustomers: () => Promise<void>;
  refreshSession: () => Promise<void>;
  enterLocalMode: () => Promise<void>;
  changeLocalRole: (role: AppRole) => Promise<void>;
  signOut: () => Promise<void>;

  cartLines: CartLine[];
  cartCustomerId: string | null;
  setCartCustomerId: (id: string | null) => void;
  cartQuoteId: string | null;
  cartNotes: string;
  setCartNotes: (notes: string) => void;
  globalDiscountPct: number;
  setGlobalDiscountPct: (pct: number) => void;
  addProductToCart: (productId: string, presentationId?: string | null, qty?: number) => boolean;
  loadQuoteIntoCart: (quote: QuoteRow, items: QuoteItemRow[]) => void;
  updateCartLine: (
    lineId: string,
    patch: Partial<Pick<CartLine, 'quantity' | 'presentationId' | 'unitPrice' | 'discountPct' | 'discountAmount'>>,
  ) => void;
  /** Descuento global en córdobas: se reparte entre las líneas en proporción a su importe. */
  applyGlobalDiscountAmount: (amount: number) => void;
  removeCartLine: (lineId: string) => void;
  clearCart: (recordAudit?: boolean) => void;
  heldCarts: HeldCart[];
  holdCurrentCart: (label?: string) => void;
  resumeHeldCart: (heldId: string) => void;
  discardHeldCart: (heldId: string) => void;

  activeReceipt: SaleDocument | null;
  receiptAutoPrint: boolean;
  openReceipt: (doc: SaleDocument, autoPrint?: boolean) => void;
  closeReceipt: () => void;

  isOnline: boolean;
  pendingSyncCount: number;
  isSyncing: boolean;
  lastSyncError: string | null;
  syncNow: () => Promise<void>;
  /** Estado completo del motor de sincronización (pendientes, errores, última sincronización). */
  syncState: SyncEngineState;
  retrySync: () => Promise<void>;

  theme: 'light' | 'dark';
  toggleTheme: () => void;
  notices: ToastNotice[];
  notify: (text: string, tone?: ToastNotice['tone']) => void;
  dismissNotice: (id: string) => void;

  directPosScan: boolean;
  setDirectPosScan: (v: boolean) => void;
}

const AppStateContext = createContext<AppStateValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [ctx, setCtx] = useState<AppContextData | null>(null);
  const [catalog, setCatalog] = useState<CatalogBundle>(EMPTY_CATALOG);
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [selectedRegisterId, setSelectedRegisterId] = useState<string>(() => localStorage.getItem(REGISTER_KEY) ?? '');
  const [activeSession, setActiveSession] = useState<CashSessionRow | null>(null);
  const [drawer, setDrawer] = useState<Breakdown>([]);

  const initialCart = useMemo(() => loadPersistedCart(), []);
  const [cartLines, setCartLines] = useState<CartLine[]>(initialCart.lines);
  const [cartCustomerId, setCartCustomerId] = useState<string | null>(initialCart.customerId);
  const [cartQuoteId, setCartQuoteId] = useState<string | null>(initialCart.quoteId);
  const [cartNotes, setCartNotes] = useState<string>(initialCart.notes);
  const [globalDiscountPct, setGlobalDiscountPct] = useState<number>(initialCart.globalDiscountPct);
  const [heldCarts, setHeldCarts] = useState<HeldCart[]>(initialCart.held);

  const [activeReceipt, setActiveReceipt] = useState<SaleDocument | null>(null);
  const [receiptAutoPrint, setReceiptAutoPrint] = useState(false);

  const [syncState, setSyncState] = useState<SyncEngineState>(() => getSyncState());
  const isOnline = syncState.online;
  const pendingSyncCount = syncState.pending + syncState.failed;
  const isSyncing = syncState.syncing;
  const lastSyncError = syncState.lastError;
  /** Solo un clic explícito en «Cerrar sesión» cierra la sesión. */
  const explicitSignOutRef = useRef(false);
  const ctxRef = useRef<AppContextData | null>(null);

  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light',
  );
  const [notices, setNotices] = useState<ToastNotice[]>([]);
  const [directPosScan, setDirectPosScan] = useState(true);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_KEY, theme);
    // Si el tema de Apariencia es de otro modo (claro/oscuro), se pasa a Claro u Oscuro
    syncThemeToMode(theme);
  }, [theme]);

  // Al elegir un tema en Configuración › Apariencia se sincroniza el modo claro/oscuro
  useEffect(() => {
    const onThemeChange = (e: Event) => {
      const mode = (e as CustomEvent<'light' | 'dark'>).detail;
      if (mode === 'light' || mode === 'dark') setTheme(mode);
    };
    window.addEventListener(THEME_CHANGE_EVENT, onThemeChange);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange);
  }, []);

  useEffect(() => {
    const payload: PersistedCartState = {
      lines: cartLines,
      customerId: cartCustomerId,
      quoteId: cartQuoteId,
      notes: cartNotes,
      globalDiscountPct,
      held: heldCarts,
    };
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(payload));
  }, [cartLines, cartCustomerId, cartQuoteId, cartNotes, globalDiscountPct, heldCarts]);

  const notify = useCallback((text: string, tone: ToastNotice['tone'] = 'info') => {
    const id = crypto.randomUUID();
    setNotices((prev) => [...prev.slice(-3), { id, text, tone }]);
    playNoticeSound(tone);
    // Los errores quedan más tiempo en pantalla
    window.setTimeout(() => {
      setNotices((prev) => prev.filter((n) => n.id !== id));
    }, tone === 'danger' ? 9000 : tone === 'warn' ? 7000 : 5500);
  }, []);

  const dismissNotice = useCallback((id: string) => {
    setNotices((prev) => prev.filter((n) => n.id !== id));
  }, []);

  const searchIndex = useMemo(
    () =>
      new ProductSearchIndex({
        products: catalog.products,
        brands: catalog.brands,
        categories: catalog.categories,
        subcategories: catalog.subcategories,
        units: catalog.units,
        presentations: catalog.presentations,
        aliases: catalog.aliases,
        relations: catalog.relations,
      }),
    [catalog],
  );

  const selectedRegister = useMemo(() => {
    if (!ctx || ctx.registers.length === 0) return null;
    return (
      ctx.registers.find((r) => r.id === selectedRegisterId) ??
      ctx.registers.find((r) => r.id === ctx.profile.default_register_id) ??
      ctx.registers[0]
    );
  }, [ctx, selectedRegisterId]);

  const selectRegister = useCallback((registerId: string) => {
    setSelectedRegisterId(registerId);
    localStorage.setItem(REGISTER_KEY, registerId);
  }, []);

  useEffect(() => subscribeSync(setSyncState), []);

  const refreshCatalog = useCallback(async () => {
    const bundle = await fetchCatalogBundle();
    setCatalog(bundle);
  }, []);

  const refreshCustomers = useCallback(async () => {
    const list = await fetchCustomers();
    setCustomers(list);
  }, []);

  const refreshSession = useCallback(async () => {
    if (!selectedRegister) {
      setActiveSession(null);
      setDrawer([]);
      return;
    }
    const { session, drawer: d } = await fetchActiveCashSession(selectedRegister.id);
    setActiveSession(session);
    setDrawer(d);
  }, [selectedRegister]);

  const refreshAll = useCallback(async (opts: { silent?: boolean } = {}) => {
    if (!opts.silent) setLoading(true);
    setAuthError(null);
    try {
      const appCtx = await fetchAppContext();
      // Sin red y sin contexto (p. ej. error transitorio): se conserva el contexto en memoria.
      if (!appCtx && ctxRef.current && !explicitSignOutRef.current && !navigator.onLine) return;
      setCtx(appCtx);
      ctxRef.current = appCtx;
      if (appCtx) {
        if (!appCtx.isLocalMode) {
          setCachedAuthUser({
            id: appCtx.profile.id,
            email: appCtx.profile.email ?? null,
            full_name: appCtx.profile.full_name,
            role: appCtx.profile.role,
            cachedAt: new Date().toISOString(),
          });
        }
        if (!appCtx.profile.active) {
          setAuthError('Su cuenta está pendiente de activación por un administrador.');
        } else {
          const [cat, custs] = await Promise.all([fetchCatalogBundle(), fetchCustomers()]);
          setCatalog(cat);
          setCustomers(custs);
        }
      }
    } catch (err) {
      setAuthError(toErrorMessage(err));
    } finally {
      if (!opts.silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
    if (isSupabaseConfigured && !isLocalEvaluationEnabled()) {
      const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED') return;
        if (event === 'SIGNED_OUT') {
          if (explicitSignOutRef.current) return;
          // Un fallo de refresco de token por falta de red NUNCA cierra la sesión en pantalla.
          if (!navigator.onLine && getCachedAuthUser()) return;
          void refreshAll({ silent: Boolean(ctxRef.current) });
          return;
        }
        if (event === 'SIGNED_IN' && session && ctxRef.current?.profile.id === session.user.id) {
          // Revalidación al volver el foco: refresco silencioso, sin pantalla de carga.
          return;
        }
        void refreshAll();
      });
      return () => sub.subscription.unsubscribe();
    }
    return undefined;
  }, [refreshAll]);

  useEffect(() => {
    if (ctx && ctx.profile.active && selectedRegister) {
      void refreshSession();
    }
  }, [ctx, selectedRegister, refreshSession]);

  // Al vaciar la cola se refrescan los datos principales desde Supabase.
  const refreshAfterSyncRef = useRef<() => Promise<void>>(async () => undefined);
  refreshAfterSyncRef.current = async () => {
    await Promise.all([refreshCatalog(), refreshCustomers(), refreshSession()]).catch(() => undefined);
  };

  useEffect(() => {
    if (!isSupabaseConfigured || isLocalEvaluationEnabled()) return undefined;
    let stop: (() => void) | null = null;
    let cancelled = false;
    void migrateLegacyOutbox()
      .catch(() => 0)
      .finally(() => {
        if (cancelled) return;
        stop = startSyncEngine(async (res) => {
          notify(`${res.synced} operación(es) hechas sin conexión se sincronizaron con Supabase.`, 'ok');
          await refreshAfterSyncRef.current();
        });
      });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [notify]);

  // Al recuperar la señal también se revalida el contexto (perfil/permisos) sin pantalla de carga.
  useEffect(() => {
    const onOnline = () => {
      if (ctxRef.current && !ctxRef.current.isLocalMode) void refreshAll({ silent: true });
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [refreshAll]);

  const syncNow = useCallback(async () => {
    const res = await runSync({ refreshAuth: true });
    if (res.failed > 0 && res.lastError) notify(`Sincronización con errores: ${res.lastError}`, 'danger');
    else if (res.synced === 0 && res.remaining > 0 && !navigator.onLine) {
      notify('Sin conexión: las operaciones siguen guardadas en el equipo.', 'warn');
    }
  }, [notify]);

  const retrySync = useCallback(async () => {
    const res = await retryFailedSync();
    if (res.failed > 0 && res.lastError) notify(`Aún hay operaciones con error: ${res.lastError}`, 'danger');
  }, [notify]);

  const hasPermission = useCallback(
    (perm: PermissionKey) => {
      if (!ctx || !ctx.profile.active) return false;
      if (ctx.profile.role === 'admin') return true;
      return ctx.permissions.includes(perm);
    },
    [ctx],
  );

  const enterLocalMode = useCallback(async () => {
    setLocalEvaluationEnabled(true);
    await refreshAll();
  }, [refreshAll]);

  const changeLocalRole = useCallback(
    async (role: AppRole) => {
      await switchLocalRole(role);
      await refreshAll();
      notify(`Rol activo en modo local: ${role}`, 'info');
    },
    [refreshAll, notify],
  );

  const signOut = useCallback(async () => {
    explicitSignOutRef.current = true;
    clearCachedAuthUser();
    if (isLocalEvaluationEnabled()) {
      setLocalEvaluationEnabled(false);
      setCtx(null);
      ctxRef.current = null;
      explicitSignOutRef.current = false;
      return;
    }
    if (isSupabaseConfigured) {
      let failed = false;
      try {
        const { error } = await supabase.auth.signOut();
        failed = Boolean(error);
      } catch {
        failed = true;
      }
      if (failed) {
        // Sin red Supabase no borra la sesión guardada: se elimina localmente para respetar el cierre.
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith('sb-') && key.endsWith('-auth-token')) localStorage.removeItem(key);
        }
      }
    }
    setCtx(null);
    ctxRef.current = null;
    explicitSignOutRef.current = false;
  }, []);

  const calcUnitCostBase = useCallback(
    (productId: string): number => {
      const prod = catalog.products.find((p) => p.id === productId);
      if (!prod) return 0;
      if (!prod.is_kit) return prod.cost;
      const kit = catalog.kits.find((k) => k.product_id === prod.id);
      if (!kit) return 0;
      return catalog.kitItems
        .filter((ki) => ki.kit_id === kit.id)
        .reduce((sum, ki) => {
          const comp = catalog.products.find((p) => p.id === ki.component_id);
          return sum + (comp?.cost ?? 0) * ki.quantity;
        }, 0);
    },
    [catalog],
  );

  const addProductToCart = useCallback(
    (productId: string, presentationId: string | null = null, qty = 1): boolean => {
      const catItem = searchIndex.getById(productId);
      if (!catItem || !catItem.product.active) {
        notify('Producto no disponible.', 'warn');
        return false;
      }
      const { product } = catItem;
      const pres = presentationId
        ? catItem.presentations.find((p) => p.id === presentationId) ?? null
        : null;
      const factor = pres ? pres.factor : 1;
      const listPrice = pres ? pres.price : product.price;
      const allowFrac = product.allow_fraction || catItem.unitAllowsDecimal;

      if (!(listPrice > 0)) {
        notify(`"${product.name}" no tiene precio de venta. Asígnelo en Productos antes de venderlo.`, 'warn');
        return false;
      }

      if (!product.is_kit && product.stock <= 0 && !ctx?.branch.allow_negative_stock) {
        notify(`"${product.name}" no tiene stock disponible.`, 'warn');
        return false;
      }

      // Bloquea que el carrito supere el stock disponible (en unidades base, sumando presentaciones)
      if (!product.is_kit && !ctx?.branch.allow_negative_stock) {
        const usedBase = cartLines
          .filter((l) => l.productId === product.id)
          .reduce((acc, l) => acc + l.quantity * l.factor, 0);
        if (round3(usedBase + qty * factor) > product.stock + 0.0005) {
          notify(`Stock insuficiente de "${product.name}": disponible ${round3(product.stock)}.`, 'warn');
          return false;
        }
      }

      setCartLines((prev) => {
        const existingIdx = prev.findIndex(
          (l) => l.productId === product.id && l.presentationId === (pres?.id ?? null),
        );
        if (existingIdx >= 0) {
          const cur = prev[existingIdx];
          const nextQty = round3(cur.quantity + qty);
          const gross = round2(nextQty * cur.unitPrice);
          const discAmt = Math.min(gross, cur.discountAmount);
          const copy = [...prev];
          copy[existingIdx] = {
            ...cur,
            quantity: nextQty,
            discountAmount: discAmt,
            discountPct: gross > 0 ? Math.round((discAmt / gross) * 1000000) / 10000 : 0,
            stockAvailable: product.stock,
          };
          return copy;
        }
        const gross = round2(qty * listPrice);
        const discPct = globalDiscountPct;
        const discAmt = round2((gross * discPct) / 100);
        const newLine: CartLine = {
          lineId: crypto.randomUUID(),
          productId: product.id,
          presentationId: pres?.id ?? null,
          name: product.name,
          presentationName: pres?.name ?? null,
          specs: product.specs,
          brandName: catItem.brandName,
          unitAbbr: catItem.unitAbbr,
          quantity: qty,
          factor,
          unitPrice: listPrice,
          listPrice,
          unitCostBase: calcUnitCostBase(product.id),
          discountPct: discPct,
          discountAmount: discAmt,
          isTaxable: product.is_taxable,
          taxRate: product.tax_rate,
          allowFraction: allowFrac,
          priceLocked: product.price_locked,
          stockAvailable: product.stock,
          isKit: product.is_kit,
        };
        return [...prev, newLine];
      });
      return true;
    },
    [searchIndex, ctx, globalDiscountPct, calcUnitCostBase, notify, cartLines],
  );

  const loadQuoteIntoCart = useCallback(
    (quote: QuoteRow, items: QuoteItemRow[]) => {
      const nextLines: CartLine[] = [];
      for (const qi of items) {
        if (!qi.product_id) continue;
        const catItem = searchIndex.getById(qi.product_id);
        if (!catItem) continue;
        const { product } = catItem;
        const pres = qi.presentation_id
          ? catItem.presentations.find((p) => p.id === qi.presentation_id) ?? null
          : null;
        const gross = round2(qi.quantity * qi.unit_price);
        const discPct = gross > 0 ? round2((qi.discount / gross) * 100) : 0;
        nextLines.push({
          lineId: crypto.randomUUID(),
          productId: product.id,
          presentationId: pres?.id ?? null,
          name: product.name,
          presentationName: pres?.name ?? null,
          specs: product.specs,
          brandName: catItem.brandName,
          unitAbbr: catItem.unitAbbr,
          quantity: qi.quantity,
          factor: pres ? pres.factor : 1,
          unitPrice: qi.unit_price,
          listPrice: pres ? pres.price : product.price,
          unitCostBase: calcUnitCostBase(product.id),
          discountPct: discPct,
          discountAmount: qi.discount,
          isTaxable: product.is_taxable,
          taxRate: product.tax_rate,
          allowFraction: product.allow_fraction || catItem.unitAllowsDecimal,
          priceLocked: product.price_locked,
          stockAvailable: product.stock,
          isKit: product.is_kit,
        });
      }
      setCartLines(nextLines);
      setCartCustomerId(quote.customer_id);
      setCartQuoteId(quote.id);
      setCartNotes(quote.notes ?? `Cotización #${quote.folio}`);
      setGlobalDiscountPct(0);
    },
    [searchIndex, calcUnitCostBase],
  );

  const updateCartLine = useCallback(
    (
      lineId: string,
      patch: Partial<Pick<CartLine, 'quantity' | 'presentationId' | 'unitPrice' | 'discountPct' | 'discountAmount'>>,
    ) => {
      const maxCap = ctx?.profile.max_discount_pct ?? 5;
      const canOverCap = hasPermission('pos.discount_over_cap');
      const canEditPrice = hasPermission('pos.edit_price');

      setCartLines((prev) =>
        prev.map((line) => {
          if (line.lineId !== lineId) return line;
          const catItem = searchIndex.getById(line.productId);
          let factor = line.factor;
          let listPrice = line.listPrice;
          let unitPrice = line.unitPrice;
          let presId = line.presentationId;
          let presName = line.presentationName;

          if (patch.presentationId !== undefined && catItem) {
            const pres = patch.presentationId
              ? catItem.presentations.find((p) => p.id === patch.presentationId) ?? null
              : null;
            presId = pres?.id ?? null;
            presName = pres?.name ?? null;
            factor = pres ? pres.factor : 1;
            listPrice = pres ? pres.price : catItem.product.price;
            unitPrice = listPrice;
          }

          if (patch.unitPrice !== undefined) {
            if (line.priceLocked && !canEditPrice) {
              notify('Precio unitario bloqueado para este perfil.', 'warn');
            } else if (!canEditPrice) {
              notify('No tiene permiso para modificar precios unitarios.', 'warn');
            } else {
              unitPrice = Math.max(0, round2(patch.unitPrice));
            }
          }

          let quantity = line.quantity;
          if (patch.quantity !== undefined && Number.isFinite(patch.quantity) && patch.quantity > 0) {
            quantity = line.allowFraction ? round3(patch.quantity) : Math.max(1, Math.round(patch.quantity));
          }

          // Tope por stock disponible: no se permite superar la existencia del producto
          const stockProduct = catItem?.product;
          if (stockProduct && !stockProduct.is_kit && !ctx?.branch.allow_negative_stock) {
            const usedByOthers = prev
              .filter((l) => l.productId === line.productId && l.lineId !== line.lineId)
              .reduce((acc, l) => acc + l.quantity * l.factor, 0);
            const availableBase = Math.max(0, stockProduct.stock - usedByOthers);
            const maxQty = line.allowFraction
              ? Math.floor((availableBase / factor) * 1000) / 1000
              : Math.floor(availableBase / factor + 1e-9);
            if (quantity > maxQty) {
              notify(`Stock insuficiente de "${line.name}": máximo ${maxQty}.`, 'warn');
              quantity = maxQty > 0 ? maxQty : Math.min(line.quantity, quantity);
            }
          }

          // El descuento se maneja en córdobas: el monto manda y el % se deriva de él
          const gross = round2(quantity * unitPrice);
          let discountAmount = line.discountAmount;
          const discountTouched = patch.discountAmount !== undefined || patch.discountPct !== undefined;
          if (patch.discountAmount !== undefined && Number.isFinite(patch.discountAmount)) {
            discountAmount = round2(Math.max(0, patch.discountAmount));
          } else if (patch.discountPct !== undefined && Number.isFinite(patch.discountPct)) {
            discountAmount = round2((gross * Math.max(0, Math.min(100, patch.discountPct))) / 100);
          }
          if (discountAmount > gross) {
            if (discountTouched) notify('El descuento no puede ser mayor que el importe de la línea.', 'warn');
            discountAmount = gross;
          }
          let discountPct = gross > 0 ? Math.round((discountAmount / gross) * 1000000) / 10000 : 0;
          if (discountPct > maxCap + 0.0001 && !canOverCap) {
            if (discountTouched) {
              notify(`Tope máximo de descuento autorizado: ${maxCap}% (${formatCordobas(round2((gross * maxCap) / 100))})`, 'warn');
            }
            discountAmount = round2((gross * maxCap) / 100);
            discountPct = maxCap;
          }

          return {
            ...line,
            presentationId: presId,
            presentationName: presName,
            factor,
            listPrice,
            unitPrice,
            quantity,
            discountPct,
            discountAmount,
          };
        }),
      );
    },
    [ctx, hasPermission, searchIndex, notify],
  );

  const applyGlobalDiscount = useCallback(
    (pct: number) => {
      const maxCap = ctx?.profile.max_discount_pct ?? 5;
      const canOverCap = hasPermission('pos.discount_over_cap');
      const clamped = Math.max(0, Math.min(100, round2(pct || 0)));
      const allowed = clamped > maxCap && !canOverCap ? maxCap : clamped;
      if (clamped > maxCap && !canOverCap) {
        notify(`Descuento ajustado a su tope autorizado (${maxCap}%).`, 'warn');
      }
      setGlobalDiscountPct(allowed);
      setCartLines((prev) =>
        prev.map((l) => {
          const gross = round2(l.quantity * l.unitPrice);
          return { ...l, discountPct: allowed, discountAmount: round2((gross * allowed) / 100) };
        }),
      );
    },
    [ctx, hasPermission, notify],
  );

  const applyGlobalDiscountAmount = useCallback(
    (amount: number) => {
      const maxCap = ctx?.profile.max_discount_pct ?? 5;
      const canOverCap = hasPermission('pos.discount_over_cap');
      const grossTotal = round2(cartLines.reduce((acc, l) => acc + round2(l.quantity * l.unitPrice), 0));
      if (grossTotal <= 0) return;
      let target = Math.max(0, Math.min(grossTotal, round2(amount || 0)));
      if (amount > grossTotal) notify('El descuento no puede ser mayor que el total.', 'warn');
      const maxAllowed = round2((grossTotal * maxCap) / 100);
      if (target > maxAllowed && !canOverCap) {
        notify(`Descuento ajustado a su tope autorizado (${maxCap}% = ${formatCordobas(maxAllowed)}).`, 'warn');
        target = maxAllowed;
      }
      setGlobalDiscountPct(0);
      setCartLines((prev) => {
        let remaining = target;
        return prev.map((l, idx) => {
          const g = round2(l.quantity * l.unitPrice);
          const share = idx === prev.length - 1 ? remaining : round2((target * g) / grossTotal);
          const amt = Math.max(0, Math.min(g, share));
          remaining = round2(remaining - amt);
          return { ...l, discountAmount: amt, discountPct: g > 0 ? Math.round((amt / g) * 1000000) / 10000 : 0 };
        });
      });
    },
    [ctx, hasPermission, notify, cartLines],
  );

  const removeCartLine = useCallback(
    (lineId: string) => {
      setCartLines((prev) => {
        const target = prev.find((l) => l.lineId === lineId);
        if (target) {
          void logClientAuditEvent(
            'pos.item_removed',
            'products',
            target.productId,
            { name: target.name, quantity: target.quantity, unit_price: target.unitPrice },
            selectedRegister?.id,
          );
        }
        return prev.filter((l) => l.lineId !== lineId);
      });
    },
    [selectedRegister],
  );

  const clearCart = useCallback(
    (recordAudit = false) => {
      if (recordAudit && cartLines.length > 0) {
        void logClientAuditEvent(
          'pos.cart_cleared',
          'pos_cart',
          'active',
          { items_count: cartLines.length },
          selectedRegister?.id,
        );
      }
      setCartLines([]);
      setCartCustomerId(null);
      setCartQuoteId(null);
      setCartNotes('');
      setGlobalDiscountPct(0);
    },
    [cartLines.length, selectedRegister],
  );

  const holdCurrentCart = useCallback(
    (label?: string) => {
      if (cartLines.length === 0) return;
      const customerName = cartCustomerId
        ? customers.find((c) => c.id === cartCustomerId)?.name ?? null
        : null;
      const held: HeldCart = {
        id: crypto.randomUUID(),
        label: label?.trim() || customerName || `Espera #${heldCarts.length + 1}`,
        customerId: cartCustomerId,
        customerName,
        quoteId: cartQuoteId,
        notes: cartNotes,
        globalDiscountPct,
        lines: cartLines,
        pausedAt: new Date().toISOString(),
      };
      setHeldCarts((prev) => [...prev, held]);
      void logClientAuditEvent(
        'pos.sale_held',
        'pos_cart',
        held.id,
        { label: held.label, items: cartLines.length },
        selectedRegister?.id,
      );
      clearCart(false);
      notify(`Venta puesta en espera: ${held.label}`, 'info');
    },
    [cartLines, cartCustomerId, cartQuoteId, cartNotes, globalDiscountPct, heldCarts.length, customers, selectedRegister, clearCart, notify],
  );

  const resumeHeldCart = useCallback(
    (heldId: string) => {
      const target = heldCarts.find((h) => h.id === heldId);
      if (!target) return;
      if (cartLines.length > 0) {
        const currentCustomer = cartCustomerId
          ? customers.find((c) => c.id === cartCustomerId)?.name ?? null
          : null;
        const autoHeld: HeldCart = {
          id: crypto.randomUUID(),
          label: currentCustomer || `Espera #${heldCarts.length + 1}`,
          customerId: cartCustomerId,
          customerName: currentCustomer,
          quoteId: cartQuoteId,
          notes: cartNotes,
          globalDiscountPct,
          lines: cartLines,
          pausedAt: new Date().toISOString(),
        };
        setHeldCarts((prev) => [...prev.filter((h) => h.id !== heldId), autoHeld]);
      } else {
        setHeldCarts((prev) => prev.filter((h) => h.id !== heldId));
      }
      setCartLines(target.lines);
      setCartCustomerId(target.customerId);
      setCartQuoteId(target.quoteId);
      setCartNotes(target.notes);
      setGlobalDiscountPct(target.globalDiscountPct);
    },
    [heldCarts, cartLines, cartCustomerId, cartQuoteId, cartNotes, globalDiscountPct, customers],
  );

  const discardHeldCart = useCallback((heldId: string) => {
    setHeldCarts((prev) => prev.filter((h) => h.id !== heldId));
  }, []);

  const openReceipt = useCallback((doc: SaleDocument, autoPrint = false) => {
    setActiveReceipt(doc);
    setReceiptAutoPrint(autoPrint);
  }, []);

  const closeReceipt = useCallback(() => {
    setActiveReceipt(null);
    setReceiptAutoPrint(false);
  }, []);

  const lowCoins = useMemo(
    () => (ctx && activeSession ? lowCoinAlerts(drawer, ctx.denominations) : []),
    [ctx, activeSession, drawer],
  );

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === 'light' ? 'dark' : 'light'));
  }, []);

  const value: AppStateValue = {
    loading,
    authError,
    ctx,
    catalog,
    searchIndex,
    customers,
    selectedRegister,
    selectRegister,
    activeSession,
    drawer,
    lowCoins,
    hasPermission,
    refreshAll,
    refreshCatalog,
    refreshCustomers,
    refreshSession,
    enterLocalMode,
    changeLocalRole,
    signOut,
    cartLines,
    cartCustomerId,
    setCartCustomerId,
    cartQuoteId,
    cartNotes,
    setCartNotes,
    globalDiscountPct,
    setGlobalDiscountPct: applyGlobalDiscount,
    applyGlobalDiscountAmount,
    addProductToCart,
    loadQuoteIntoCart,
    updateCartLine,
    removeCartLine,
    clearCart,
    heldCarts,
    holdCurrentCart,
    resumeHeldCart,
    discardHeldCart,
    activeReceipt,
    receiptAutoPrint,
    openReceipt,
    closeReceipt,
    isOnline,
    pendingSyncCount,
    isSyncing,
    lastSyncError,
    syncNow,
    syncState,
    retrySync,
    theme,
    toggleTheme,
    notices,
    notify,
    dismissNotice,
    directPosScan,
    setDirectPosScan,
  };

  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>;
}

export function useApp(): AppStateValue {
  const ctx = useContext(AppStateContext);
  if (!ctx) throw new Error('useApp debe usarse dentro de AppProvider');
  return ctx;
}
