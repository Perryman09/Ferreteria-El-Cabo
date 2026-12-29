import { createClient } from '@supabase/supabase-js';
import { supabase, supabaseAnonKey, supabaseUrl, isSupabaseConfigured, isNetworkError, getCachedAuthUser } from '@/lib/supabase';
import { idbGet, idbSet, listOutbox, removeOutbox, type OutboxRecord } from '@/lib/offlineDb';
import {
  enqueueSync,
  getSnapshot,
  listSyncQueue,
  setSnapshot,
  setSnapshots,
  type SyncQueueItem,
} from '@/services/offlineStore';
import { ID_MAP_SNAPSHOT, getSyncState, pendingSessionOps, reportConnectivity, syncNow, toErrorMessage } from '@/services/syncEngine';
import { hasAuditSchema, hasUsdBills, readCosts, setSchemaVersion, setUsdBillsReady } from '@/lib/serverSchema';
import { toLocalDayKey } from '@/lib/dateRange';
import {
  DEFAULT_USD_RATE,
  USD_FACES,
  breakdownTotal,
  compactBreakdown,
  isUsdValue,
  lowCoinAlerts,
  mergeBreakdown,
  usdBillValue,
  usdRateError,
  type Breakdown,
} from '@/lib/coinChange';
import { round2, round3, round6 } from '@/lib/money';
import { normalizeSearch } from '@/lib/search';
import { priceCartLine, toBaseQuantity } from '@/lib/pricing';
import type {
  AppRole,
  AuditLogRow,
  BrandRow,
  CashMovementRow,
  CashRegisterRow,
  CashSessionRow,
  CategoryRow,
  CurrencyDenominationRow,
  CustomerCreditPaymentRow,
  CustomerRow,
  ExpenseCategoryRow,
  ExpensePaymentMethod,
  ExpenseRow,
  InventoryCountItemRow,
  InventoryCountRow,
  Json,
  KardexMovementRow,
  KardexType,
  PaymentMethod,
  ProductKitRow,
  ProductRow,
  ProfileRow,
  PurchaseItemRow,
  PurchaseRow,
  QuoteItemRow,
  QuoteRow,
  ReorderRow,
  ReportDeadStockRow,
  ReportReceivableRow,
  ReportRotationRow,
  ReportSalesRow,
  ReportValuationRow,
  SaleItemRow,
  SalePaymentRow,
  SaleReturnItemRow,
  SaleReturnRow,
  SaleRow,
  SubcategoryRow,
  SupplierOrderItemRow,
  SupplierOrderRow,
  SupplierOrderStatus,
  SupplierRow,
  SupplierProductCodeRow,
  UnitRow,
} from '@/types/database';
import type {
  AppContextData,
  CashSessionSummary,
  CatalogBundle,
  LocalStoreState,
  PermissionKey,
  PosSalePayload,
  SaleDocument,
} from '@/types/domain';

const LOCAL_STATE_KEY = 'local_store_v1';
const SNAPSHOT_CATALOG_KEY = 'snapshot_catalog_v1';
const LOCAL_MODE_FLAG = 'elcabo_local_mode';

const ALL_PERMISSIONS: PermissionKey[] = [
  'pos.sell',
  'pos.edit_price',
  'pos.discount_over_cap',
  'pos.create_product',
  'cash.session',
  'cash.movements',
  'cash.open_drawer_manual',
  'sales.return',
  'sales.void',
  'sales.reprint',
  'catalog.edit',
  'catalog.edit_cost',
  'inventory.adjust',
  'inventory.count',
  'purchases.manage',
  'customers.manage',
  'customers.credit',
  'quotes.manage',
  'reports.view',
  'audit.view',
  'users.manage',
  'settings.manage',
  'expenses.manage',
];

const DEFAULT_ROLE_PERMISSIONS: Record<AppRole, PermissionKey[]> = {
  admin: ALL_PERMISSIONS,
  cashier: [
    'pos.sell',
    'cash.session',
    'cash.movements',
    'sales.return',
    'sales.reprint',
    'customers.manage',
    'quotes.manage',
  ],
  seller: ['pos.sell', 'quotes.manage', 'customers.manage', 'sales.reprint'],
  warehouse: ['catalog.edit', 'inventory.adjust', 'inventory.count', 'purchases.manage', 'sales.reprint'],
};

const DEFAULT_DENOMINATIONS: CurrencyDenominationRow[] = [
  { value: 1000, kind: 'bill', label: 'C$ 1000', low_threshold: 0, active: true },
  { value: 500, kind: 'bill', label: 'C$ 500', low_threshold: 0, active: true },
  { value: 200, kind: 'bill', label: 'C$ 200', low_threshold: 0, active: true },
  { value: 100, kind: 'bill', label: 'C$ 100', low_threshold: 0, active: true },
  { value: 50, kind: 'bill', label: 'C$ 50', low_threshold: 0, active: true },
  { value: 20, kind: 'bill', label: 'C$ 20', low_threshold: 5, active: true },
  { value: 10, kind: 'bill', label: 'C$ 10', low_threshold: 5, active: true },
  { value: 5, kind: 'coin', label: 'C$ 5', low_threshold: 10, active: true },
  { value: 1, kind: 'coin', label: 'C$ 1', low_threshold: 15, active: true },
];

/** Billetes de dólares valorados en córdobas a la tasa indicada. */
function usdDenominations(rate: number): CurrencyDenominationRow[] {
  return USD_FACES.map((usd) => ({
    value: usdBillValue(usd, rate),
    kind: 'bill',
    label: `US$ ${usd}`,
    low_threshold: 0,
    active: true,
  }));
}

export function isSupportedDenomination(d: Pick<CurrencyDenominationRow, 'value' | 'kind'>): boolean {
  if (Math.abs(d.value - 0.5) < 0.001) return false;
  return true;
}

/** C$ 10 circula como billete: si la base lo tiene registrado como moneda, se trata como billete. */
function normalizeDenomination(d: CurrencyDenominationRow): CurrencyDenominationRow {
  if (Math.abs(d.value - 10) < 0.001 && d.kind !== 'bill') {
    return { ...d, kind: 'bill', label: 'C$ 10' };
  }
  return d;
}

/**
 * Córdobas vigentes primero y, al final, los billetes de dólares (si la base ya los tiene) a la tasa indicada.
 * Sin tasa se conservan los dólares que ya vienen en la lista.
 */
export function filterSupportedDenominations(list: CurrencyDenominationRow[], usdRate?: number): CurrencyDenominationRow[] {
  const supported = list.filter(isSupportedDenomination).map(normalizeDenomination);
  const cordobas = supported.filter((d) => !isUsdValue(d.value));
  if (!useLocalEngine() && !hasUsdBills()) return cordobas;
  const current = supported.filter((d) => isUsdValue(d.value));
  if (usdRate === undefined && current.length > 0) return [...cordobas, ...current];
  return [
    ...cordobas,
    ...usdDenominations(usdRate ?? DEFAULT_USD_RATE).map((usd) => supported.find((d) => Math.abs(d.value - usd.value) < 0.001) ?? usd),
  ];
}

export function amountToBreakdown(amount: number, denominations: CurrencyDenominationRow[]): Breakdown {
  const cleanAmount = round2(Math.max(0, amount));
  if (cleanAmount <= 0) return [];
  const candidateValues = [
    ...filterSupportedDenominations(denominations)
      .filter((d) => d.active && !isUsdValue(d.value))
      .map((d) => d.value),
    0.5,
    0.25,
    0.1,
  ];
  const uniqueDesc = [...new Set(candidateValues)].sort((a, b) => b - a);
  let remainingCents = Math.round(cleanAmount * 100);
  const out: Breakdown = [];

  for (const val of uniqueDesc) {
    const valCents = Math.round(val * 100);
    if (valCents <= 0 || remainingCents < valCents) continue;
    const qty = Math.floor(remainingCents / valCents);
    if (qty > 0) {
      out.push({ value: val, qty });
      remainingCents -= qty * valCents;
    }
  }
  return out;
}

export function isLocalEvaluationEnabled(): boolean {
  if (typeof localStorage === 'undefined') return false;
  // En producción con Supabase configurado nunca se entra al modo local (aunque haya quedado marcado antes).
  if (isSupabaseConfigured && !import.meta.env.DEV) return false;
  return localStorage.getItem(LOCAL_MODE_FLAG) === 'true';
}

export function setLocalEvaluationEnabled(enabled: boolean): void {
  if (typeof localStorage === 'undefined') return;
  if (enabled) localStorage.setItem(LOCAL_MODE_FLAG, 'true');
  else localStorage.removeItem(LOCAL_MODE_FLAG);
}

function useLocalEngine(): boolean {
  return !isSupabaseConfigured || isLocalEvaluationEnabled();
}

function uid(): string {
  return crypto.randomUUID();
}

// ================================================================================================
// Offline-first: copias locales (cache_snapshots) y cola de sincronización (sync_queue)
// ================================================================================================

const SNAP = {
  context: 'app_context',
  customers: 'customers',
  sales: 'sales',
  cashMovements: 'cash_movements',
  offlineSaleDocs: 'offline_sale_docs',
  dashboard: 'dashboard_dataset',
  session: (registerId: string) => `active_cash_session:${registerId}`,
} as const;

const CATALOG_PARTS = [
  'products',
  'categories',
  'brands',
  'units',
  'suppliers',
  'subcategories',
  'presentations',
  'aliases',
  'relations',
  'kits',
  'kitItems',
] as const satisfies ReadonlyArray<keyof CatalogBundle>;

type SessionSnapshot = { session: CashSessionRow | null; drawer: Breakdown };

/** Lee una copia local; si no existe, intenta la clave heredada del almacenamiento anterior. */
async function readSnap<T>(key: string, legacyKey?: string): Promise<T | undefined> {
  try {
    const fresh = await getSnapshot<T>(key);
    if (fresh !== undefined) return fresh;
  } catch {
    // IndexedDB no disponible: se intenta la clave heredada
  }
  return legacyKey ? idbGet<T>(legacyKey).catch(() => undefined) : undefined;
}

async function writeSnap<T>(key: string, data: T): Promise<void> {
  try {
    await setSnapshot(key, data);
  } catch {
    // Sin almacenamiento local la app sigue en línea; solo se pierde el respaldo offline.
  }
}

async function readCatalogSnapshot(): Promise<CatalogBundle | undefined> {
  const products = await readSnap<ProductRow[]>('products');
  if (!products) return idbGet<CatalogBundle>(SNAPSHOT_CATALOG_KEY).catch(() => undefined);
  const out = { products } as CatalogBundle;
  for (const part of CATALOG_PARTS) {
    if (part === 'products') continue;
    (out as unknown as Record<string, unknown>)[part] = (await readSnap<unknown[]>(part)) ?? [];
  }
  return out;
}

async function writeCatalogSnapshot(bundle: CatalogBundle): Promise<void> {
  const entries: Record<string, unknown> = {};
  for (const part of CATALOG_PARTS) entries[part] = bundle[part];
  try {
    await setSnapshots(entries);
  } catch {
    // ignorado: solo afecta el respaldo offline
  }
}

async function pendingQueue(): Promise<SyncQueueItem[]> {
  try {
    return (await listSyncQueue()).filter((i) => i.status !== 'failed' || i.entity !== 'audit_event');
  } catch {
    return [];
  }
}

/**
 * Aplica sobre datos frescos del servidor los cambios locales que aún no suben (estado de productos,
 * precios, códigos, stock descontado por ventas offline y sumado por compras offline).
 */
function applyPendingToCatalog(bundle: CatalogBundle, queue: SyncQueueItem[]): CatalogBundle {
  if (queue.length === 0) return bundle;
  const byId = new Map(bundle.products.map((p) => [p.id, p]));
  for (const item of queue) {
    if (item.entity === 'product_bulk_status') {
      for (const id of (item.payload.ids as string[]) ?? []) {
        const p = byId.get(id);
        if (p) p.active = Boolean(item.payload.active);
      }
    } else if (item.entity === 'product' && item.action === 'update') {
      const { id, ...patch } = item.payload as { id: string } & Partial<ProductRow>;
      const p = byId.get(id);
      if (p) Object.assign(p, patch);
    } else if (item.entity === 'sale' && item.action === 'create') {
      const payload = item.payload as unknown as PosSalePayload;
      for (const it of payload.items ?? []) {
        const p = byId.get(it.product_id);
        if (!p || p.is_kit) continue;
        const pres = it.presentation_id ? bundle.presentations.find((pp) => pp.id === it.presentation_id) : undefined;
        p.stock = round6(p.stock - toBaseQuantity(it.quantity, pres?.factor ?? 1));
      }
    } else if (item.entity === 'purchase' && item.action === 'create') {
      for (const it of (item.payload.items as Array<{ product_id: string; quantity: number; factor: number }>) ?? []) {
        const p = byId.get(it.product_id);
        if (p) p.stock = round6(p.stock + it.quantity * (it.factor || 1));
      }
    }
  }
  return bundle;
}

function applyPendingToCustomers(list: CustomerRow[], queue: SyncQueueItem[]): CustomerRow[] {
  const out = [...list];
  for (const item of queue) {
    if (item.entity !== 'customer') continue;
    const row = item.payload as unknown as CustomerRow;
    const idx = out.findIndex((c) => c.id === row.id);
    if (idx >= 0) out[idx] = { ...out[idx], ...row };
    else if (item.action === 'create') {
      out.push(Object.assign({ balance: 0, store_credit: 0, created_at: item.createdAt }, row) as CustomerRow);
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

/** Si hay operaciones de caja pendientes, la copia local manda sobre la respuesta del servidor. */
function hasPendingCashOps(queue: SyncQueueItem[], registerId: string, sessionId: string | null): boolean {
  return queue.some((i) => {
    if (i.entity === 'cash_session') return i.payload.registerId === registerId || i.payload.sessionId === sessionId;
    if (i.entity === 'sale' || i.entity === 'cash_movement') {
      const sid = String(i.payload.session_id ?? i.payload.sessionId ?? '');
      return sid.startsWith('offline-') || (sessionId !== null && sid === sessionId);
    }
    return false;
  });
}

/** Migra (una sola vez) la cola heredada `outbox` a la nueva `sync_queue`. */
export async function migrateLegacyOutbox(): Promise<number> {
  let legacy: OutboxRecord[] = [];
  try {
    legacy = await listOutbox();
  } catch {
    return 0;
  }
  let moved = 0;
  for (const rec of legacy) {
    const p = rec.payload;
    if (rec.type === 'open_cash_session') {
      await enqueueSync({
        entity: 'cash_session',
        action: 'create',
        tempLocalId: String(p.tempSessionId ?? '') || null,
        payload: { registerId: p.registerId, breakdown: p.breakdown },
        label: 'Apertura de caja (offline)',
      });
    } else if (rec.type === 'process_pos_sale') {
      await enqueueSync({
        entity: 'sale',
        action: 'create',
        tempLocalId: String(p.client_uuid ?? '') || null,
        payload: p,
        label: 'Venta POS (offline)',
      });
    } else if (rec.type === 'register_cash_movement') {
      await enqueueSync({ entity: 'cash_movement', action: 'create', payload: p, label: 'Movimiento de caja (offline)' });
    } else if (rec.type === 'log_client_event') {
      await enqueueSync({ entity: 'audit_event', action: 'create', payload: p, label: 'Evento de auditoría' });
    }
    await removeOutbox(rec.id);
    moved++;
  }
  return moved;
}

/** Fallo de red → la operación se resolverá en Modo local. Cualquier otro error se propaga. */
function handleRemoteFailure(err: unknown): void {
  if (isNetworkError(err)) {
    reportConnectivity(false);
    return;
  }
  throw err;
}

/** Traduce un id temporal (p. ej. turno abierto sin conexión) al id real si ya se sincronizó. */
async function resolveLocalId(id: string): Promise<string> {
  if (!id || !id.startsWith('offline-')) return id;
  const map = (await readSnap<Record<string, string>>(ID_MAP_SNAPSHOT)) ?? {};
  return map[id] ?? id;
}

function money(n: number): string {
  return `C$ ${round2(n).toFixed(2)}`;
}

function createInitialLocalState(): LocalStoreState {
  const now = new Date().toISOString();
  const branchId = '00000000-0000-4000-8000-000000000001';
  const regId = '00000000-0000-4000-8000-000000000011';

  const units: UnitRow[] = [
    { id: 'u-und', name: 'Unidad', abbreviation: 'und', allows_decimal: false, created_at: now },
    { id: 'u-lb', name: 'Libra', abbreviation: 'lb', allows_decimal: true, created_at: now },
    { id: 'u-kg', name: 'Kilogramo', abbreviation: 'kg', allows_decimal: true, created_at: now },
    { id: 'u-m', name: 'Metro', abbreviation: 'm', allows_decimal: true, created_at: now },
    { id: 'u-gal', name: 'Galón', abbreviation: 'gal', allows_decimal: true, created_at: now },
    { id: 'u-caja', name: 'Caja', abbreviation: 'caja', allows_decimal: false, created_at: now },
    { id: 'u-rollo', name: 'Rollo', abbreviation: 'rollo', allows_decimal: false, created_at: now },
    { id: 'u-saco', name: 'Saco', abbreviation: 'saco', allows_decimal: false, created_at: now },
  ];

  const profiles: ProfileRow[] = [
    {
      id: 'local-admin',
      full_name: 'Administrador Local',
      email: 'admin@elcabo.pos',
      username: 'admin',
      role: 'admin',
      branch_id: branchId,
      default_register_id: regId,
      max_discount_pct: 100,
      active: true,
      created_at: now,
    },
    {
      id: 'local-cashier',
      full_name: 'Cajero Mostrador',
      email: 'cajero@elcabo.pos',
      username: 'cajero',
      role: 'cashier',
      branch_id: branchId,
      default_register_id: regId,
      max_discount_pct: 5,
      active: true,
      created_at: now,
    },
    {
      id: 'local-seller',
      full_name: 'Vendedor Mostrador',
      email: 'vendedor@elcabo.pos',
      username: 'vendedor',
      role: 'seller',
      branch_id: branchId,
      default_register_id: regId,
      max_discount_pct: 5,
      active: true,
      created_at: now,
    },
    {
      id: 'local-warehouse',
      full_name: 'Encargado Bodega',
      email: 'bodega@elcabo.pos',
      username: 'bodega',
      role: 'warehouse',
      branch_id: branchId,
      default_register_id: regId,
      max_discount_pct: 0,
      active: true,
      created_at: now,
    },
  ];

  return {
    branch: {
      id: branchId,
      name: 'Ferretería El Cabo',
      legal_name: 'Ferretería El Cabo',
      address: null,
      phone: null,
      tax_id: null,
      receipt_footer:
        '15 días para cambios presentando este ticket. No se aceptan devoluciones de efectivo ni cambios en material cortado o eléctrico.',
      default_tax_rate: 15,
      allow_negative_stock: false,
      created_at: now,
    },
    registers: [
      {
        id: regId,
        branch_id: branchId,
        name: 'Caja 1 Mostrador',
        code: 'CAJA-01',
        drawer_pin: 2,
        active: true,
        created_at: now,
      },
    ],
    denominations: DEFAULT_DENOMINATIONS,
    profiles,
    activeRole: 'admin',
    rolePermissions: {
      admin: [...DEFAULT_ROLE_PERMISSIONS.admin],
      cashier: [...DEFAULT_ROLE_PERMISSIONS.cashier],
      seller: [...DEFAULT_ROLE_PERMISSIONS.seller],
      warehouse: [...DEFAULT_ROLE_PERMISSIONS.warehouse],
    },
    catalog: {
      products: [],
      brands: [],
      categories: [],
      subcategories: [],
      units,
      suppliers: [],
      presentations: [],
      aliases: [],
      relations: [],
      kits: [],
      kitItems: [],
    },
    customers: [],
    sessions: [],
    drawerBySession: {},
    cashMovements: [],
    sales: [],
    saleItems: [],
    salePayments: [],
    saleReturns: [],
    saleReturnItems: [],
    creditPayments: [],
    purchases: [],
    purchaseItems: [],
    kardex: [],
    quotes: [],
    quoteItems: [],
    counts: [],
    countItems: [],
    audits: [],
    counters: { folio: 0, quoteFolio: 0, seq: 1 },
  };
}

export async function getLocalState(): Promise<LocalStoreState> {
  const existing = await idbGet<LocalStoreState>(LOCAL_STATE_KEY);
  if (existing) {
    let dirty = false;
    const filtered = filterSupportedDenominations(
      existing.denominations ?? [],
      existing.branch.usd_rate ?? DEFAULT_USD_RATE,
    );
    if (!filtered.some((d) => Math.abs(d.value - 10) < 0.001)) {
      filtered.push({ value: 10, kind: 'bill', label: 'C$ 10', low_threshold: 5, active: true });
      filtered.sort((a, b) => b.value - a.value);
    }
    if (
      filtered.length !== (existing.denominations ?? []).length ||
      filtered.some((d, i) => d !== existing.denominations[i])
    ) {
      existing.denominations = filtered;
      dirty = true;
    }
    if (!existing.rolePermissions.seller) {
      existing.rolePermissions.seller = [...DEFAULT_ROLE_PERMISSIONS.seller];
      dirty = true;
    }
    if (!existing.saleReturns) {
      existing.saleReturns = [];
      dirty = true;
    }
    if (!existing.saleReturnItems) {
      existing.saleReturnItems = [];
      dirty = true;
    }
    if (dirty) {
      await idbSet(LOCAL_STATE_KEY, existing);
    }
    return existing;
  }
  const fresh = createInitialLocalState();
  await idbSet(LOCAL_STATE_KEY, fresh);
  return fresh;
}

async function saveLocalState(state: LocalStoreState): Promise<void> {
  await idbSet(LOCAL_STATE_KEY, state);
}

function activeLocalProfile(state: LocalStoreState): ProfileRow {
  return state.profiles.find((p) => p.role === state.activeRole) ?? state.profiles[0];
}

function localHasPerm(state: LocalStoreState, perm: PermissionKey): boolean {
  if (state.activeRole === 'admin') return true;
  return (state.rolePermissions[state.activeRole] ?? []).includes(perm);
}

function assertLocalPerm(state: LocalStoreState, perm: PermissionKey): ProfileRow {
  if (!localHasPerm(state, perm)) {
    throw new Error(`Permiso requerido: ${perm}`);
  }
  return activeLocalProfile(state);
}

function pushLocalAudit(
  state: LocalStoreState,
  action: string,
  entity: string | null,
  entityId: string | null,
  details: Record<string, unknown>,
  registerId: string | null = null,
): void {
  const profile = activeLocalProfile(state);
  state.audits.unshift({
    id: state.counters.seq++,
    branch_id: state.branch.id,
    register_id: registerId,
    user_id: profile.id,
    action,
    entity,
    entity_id: entityId,
    details: details as Json,
    created_at: new Date().toISOString(),
  });
}

export async function switchLocalRole(role: AppRole): Promise<void> {
  const state = await getLocalState();
  state.activeRole = role;
  await saveLocalState(state);
}

/** Carga opcional y explícita de artículos de prueba etiquetados [DEMO] cuando el usuario lo pide. */
export async function seedDemoHardwareCatalog(): Promise<void> {
  const state = await getLocalState();
  const now = new Date().toISOString();
  const branchId = state.branch.id;
  if (state.catalog.products.some((p) => p.sku?.startsWith('DEMO-'))) return;

  const truper: BrandRow = { id: uid(), name: 'Truper', description: null, active: true, created_at: now };
  const lanco: BrandRow = { id: uid(), name: 'Lanco', description: null, active: true, created_at: now };
  const durman: BrandRow = { id: uid(), name: 'Durman', description: null, active: true, created_at: now };
  state.catalog.brands.push(truper, lanco, durman);

  const catTorn: CategoryRow = { id: uid(), name: 'Tornillería y Clavos', description: null, active: true, created_at: now };
  const catPlom: CategoryRow = { id: uid(), name: 'Fontanería y PVC', description: null, active: true, created_at: now };
  const catHerr: CategoryRow = { id: uid(), name: 'Herramientas Manuales', description: null, active: true, created_at: now };
  state.catalog.categories.push(catTorn, catPlom, catHerr);

  const subClavos: SubcategoryRow = { id: uid(), category_id: catTorn.id, name: 'Clavos para madera', created_at: now };
  const subTubos: SubcategoryRow = { id: uid(), category_id: catPlom.id, name: 'Tubos y accesorios PVC', created_at: now };
  const subPinzas: SubcategoryRow = { id: uid(), category_id: catHerr.id, name: 'Alicates y llaves', created_at: now };
  state.catalog.subcategories.push(subClavos, subTubos, subPinzas);

  const sup1: SupplierRow = {
    id: uid(),
    name: 'Distribuidora Ferretera Central [DEMO]',
    tax_id: 'J0310000000000',
    phone: '2255-0000',
    email: null,
    contact_name: 'Ventas Mayoristas',
    address: 'Managua',
    active: true,
    created_at: now,
  };
  state.catalog.suppliers.push(sup1);

  const clavoId = uid();
  const teflonId = uid();
  const tuboId = uid();
  const pegamentoId = uid();
  const playoId = uid();
  const kitId = uid();

  const makeProd = (p: Partial<ProductRow> & { id: string; name: string }): ProductRow => ({
    branch_id: branchId,
    sku: null,
    barcode: null,
    specs: null,
    description: null,
    brand_id: null,
    category_id: null,
    subcategory_id: null,
    base_unit_id: 'u-und',
    cost: 0,
    price: 0,
    price2: 0,
    price3: 0,
    is_taxable: true,
    tax_rate: 15,
    min_margin_pct: 20,
    stock: 0,
    min_stock: 5,
    reorder_qty: 20,
    allow_fraction: false,
    price_locked: true,
    is_kit: false,
    aisle: 'A1',
    shelf: 'E1',
    bin: 'G1',
    preferred_supplier_id: sup1.id,
    active: true,
    search_text: '',
    created_by: 'local-admin',
    created_at: now,
    updated_at: now,
    ...p,
  });

  const demoProducts: ProductRow[] = [
    makeProd({
      id: clavoId,
      sku: 'DEMO-CLV-25',
      barcode: null,
      name: '[DEMO] Clavo de acero con cabeza 2 1/2"',
      specs: 'Bolsa 1 lb, calibre estándar',
      brand_id: truper.id,
      category_id: catTorn.id,
      subcategory_id: subClavos.id,
      base_unit_id: 'u-lb',
      cost: 13,
      price: 20,
      price2: 0,
      price3: 0,
      is_taxable: false,
      tax_rate: 0,
      stock: 48,
      min_stock: 15,
      allow_fraction: true,
      price_locked: true,
      aisle: 'P1',
      shelf: 'E2',
      bin: 'G4',
    }),
    makeProd({
      id: teflonId,
      sku: 'DEMO-TEF-12',
      barcode: '7501206612345',
      name: '[DEMO] Cinta teflón 1/2"',
      specs: 'Rollo 12 m alta densidad',
      brand_id: truper.id,
      category_id: catPlom.id,
      subcategory_id: subTubos.id,
      base_unit_id: 'u-und',
      cost: 8.5,
      price: 15,
      price2: 0,
      price3: 0,
      stock: 60,
      min_stock: 20,
    }),
    makeProd({
      id: tuboId,
      sku: 'DEMO-PVC-12',
      barcode: '7501206698765',
      name: '[DEMO] Tubo PVC SDR-26 1/2"',
      specs: 'Tramo potable, presión 160 PSI',
      brand_id: durman.id,
      category_id: catPlom.id,
      subcategory_id: subTubos.id,
      base_unit_id: 'u-m',
      cost: 16,
      price: 26,
      price2: 0,
      price3: 0,
      stock: 36,
      min_stock: 12,
      allow_fraction: true,
    }),
    makeProd({
      id: pegamentoId,
      sku: 'DEMO-PEG-PVC',
      barcode: '7501206654321',
      name: '[DEMO] Cemento solvente PVC 1/4 gal',
      specs: 'Secado rápido azul',
      brand_id: lanco.id,
      category_id: catPlom.id,
      subcategory_id: subTubos.id,
      base_unit_id: 'u-und',
      cost: 145,
      price: 220,
      price2: 0,
      price3: 0,
      stock: 4,
      min_stock: 6,
    }),
    makeProd({
      id: playoId,
      sku: 'DEMO-ALI-8',
      barcode: '7501206611111',
      name: '[DEMO] Alicate electricista profesional 8"',
      specs: 'Mango aislado 1000 V',
      brand_id: truper.id,
      category_id: catHerr.id,
      subcategory_id: subPinzas.id,
      base_unit_id: 'u-und',
      cost: 165,
      price: 260,
      price2: 0,
      price3: 0,
      stock: 10,
      min_stock: 4,
    }),
    makeProd({
      id: kitId,
      sku: 'DEMO-KIT-PVC',
      barcode: '7501206699999',
      name: '[DEMO] Kit reparación PVC 1/2"',
      specs: 'Incluye 3 m tubo PVC + 2 cintas teflón + 1 cemento PVC',
      brand_id: durman.id,
      category_id: catPlom.id,
      subcategory_id: subTubos.id,
      base_unit_id: 'u-und',
      cost: 0,
      price: 295,
      price2: 0,
      price3: 0,
      stock: 0,
      min_stock: 0,
      is_kit: true,
    }),
  ];

  for (const p of demoProducts) {
    p.search_text = normalizeSearch(`${p.name} ${p.sku ?? ''} ${p.barcode ?? ''} ${p.specs ?? ''}`);
    state.catalog.products.push(p);
    if (p.stock > 0) {
      state.kardex.unshift({
        id: state.counters.seq++,
        branch_id: branchId,
        product_id: p.id,
        movement_type: 'initial',
        quantity: p.stock,
        balance_before: 0,
        balance_after: p.stock,
        unit_cost: p.cost,
        reference_type: 'product',
        reference_id: null,
        user_id: 'local-admin',
        notes: 'Saldo inicial [DEMO]',
        created_at: now,
      });
    }
  }

  state.catalog.presentations.push(
    {
      id: uid(),
      product_id: clavoId,
      name: 'Media libra (1/2 lb)',
      barcode: null,
      factor: 0.5,
      price: 10,
      is_default: false,
      active: true,
      sort: 1,
      created_at: now,
    },
    {
      id: uid(),
      product_id: clavoId,
      name: 'Caja 25 lb',
      barcode: '7501206600025',
      factor: 25,
      price: 460,
      is_default: false,
      active: true,
      sort: 2,
      created_at: now,
    },
    {
      id: uid(),
      product_id: teflonId,
      name: 'Caja 10 rollos',
      barcode: '7501206612310',
      factor: 10,
      price: 135,
      is_default: false,
      active: true,
      sort: 1,
      created_at: now,
    },
    {
      id: uid(),
      product_id: tuboId,
      name: 'Lance completo 6 m',
      barcode: '7501206698706',
      factor: 6,
      price: 145,
      is_default: false,
      active: true,
      sort: 1,
      created_at: now,
    },
  );

  state.catalog.aliases.push(
    { id: uid(), product_id: teflonId, alias: 'cinta sellarosca', normalized: 'cinta sellarosca', created_at: now },
    { id: uid(), product_id: playoId, alias: 'playo', normalized: 'playo', created_at: now },
  );

  state.catalog.relations.push(
    { product_id: tuboId, related_id: pegamentoId, relation: 'complement' },
    { product_id: tuboId, related_id: teflonId, relation: 'complement' },
  );

  const kitRow: ProductKitRow = { id: uid(), product_id: kitId, notes: 'Combo fontanería', created_at: now };
  state.catalog.kits.push(kitRow);
  state.catalog.kitItems.push(
    { id: uid(), kit_id: kitRow.id, component_id: tuboId, quantity: 3 },
    { id: uid(), kit_id: kitRow.id, component_id: teflonId, quantity: 2 },
    { id: uid(), kit_id: kitRow.id, component_id: pegamentoId, quantity: 1 },
  );

  await saveLocalState(state);
}

export async function fetchAppContext(): Promise<AppContextData | null> {
  if (useLocalEngine()) {
    if (!isLocalEvaluationEnabled()) return null;
    const state = await getLocalState();
    const profile = activeLocalProfile(state);
    return {
      profile,
      branch: state.branch,
      permissions: state.activeRole === 'admin' ? ALL_PERMISSIONS : state.rolePermissions[state.activeRole],
      registers: state.registers.filter((r) => r.active),
      denominations: filterSupportedDenominations(
        state.denominations.filter((d) => d.active).sort((a, b) => b.value - a.value),
        state.branch.usd_rate ?? DEFAULT_USD_RATE,
      ),
      isLocalMode: true,
    };
  }

  const cachedContext = async (): Promise<AppContextData | null> => {
    // Sin internet: solo se opera en Modo local si hubo un inicio de sesión válido previo.
    if (!getCachedAuthUser()) return null;
    const cached = await readSnap<AppContextData>(SNAP.context, 'cached_context');
    return cached ? { ...cached, denominations: filterSupportedDenominations(cached.denominations ?? []) } : null;
  };

  let hasSession = false;
  try {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    hasSession = Boolean(sessionData.session);
    if (!hasSession) {
      // Un refresco de token fallido por falta de red NUNCA cierra la sesión: se usa la copia local.
      if (isNetworkError(sessionError) || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        reportConnectivity(false);
        return cachedContext();
      }
      return null;
    }
  } catch (err) {
    if (isNetworkError(err)) {
      reportConnectivity(false);
      return cachedContext();
    }
    throw err;
  }

  try {
    const [{ data, error }, usd] = await Promise.all([
      supabase.rpc('get_my_context'),
      supabase
        .from('currency_denominations')
        .select('value')
        .in('value', USD_FACES.map((usd) => usdBillValue(usd, DEFAULT_USD_RATE))),
    ]);
    if (error) throw error;
    if (!data || typeof data !== 'object') return null;
    if (!usd.error) setUsdBillsReady((usd.data ?? []).length === USD_FACES.length);
    const raw = data as unknown as Omit<AppContextData, 'isLocalMode'> & { schema_version?: number };
    setSchemaVersion(raw.schema_version);
    const ctx: AppContextData = {
      ...raw,
      denominations: filterSupportedDenominations(raw.denominations ?? [], raw.branch.usd_rate ?? DEFAULT_USD_RATE),
      isLocalMode: false,
    };
    await writeSnap(SNAP.context, ctx);
    reportConnectivity(true);
    return ctx;
  } catch (err) {
    if (isNetworkError(err)) {
      reportConnectivity(false);
      const cached = await cachedContext();
      if (cached) return cached;
    }
    throw err;
  }
}

/**
 * Lee TODAS las filas de una consulta en páginas de 1000 (Supabase devuelve como máximo 1000 por consulta;
 * sin esto, a partir del producto 1001 el catálogo y el escáner no los verían).
 */
async function fetchAllPages<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<{ data: T[]; error: unknown }> {
  const size = 1000;
  const all: T[] = [];
  for (let from = 0; ; from += size) {
    const { data, error } = await page(from, from + size - 1);
    if (error) return { data: all, error };
    all.push(...(data ?? []));
    if (!data || data.length < size) return { data: all, error: null };
  }
}

export async function fetchCatalogBundle(): Promise<CatalogBundle> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    return structuredClone(state.catalog);
  }

  try {
    const [products, brands, categories, subcategories, units, suppliers, presentations, aliases, relations, kits, kitItems] =
      await Promise.all([
        fetchAllPages((a, b) => readCosts('products').select('*').order('name').order('id').range(a, b)),
        supabase.from('brands').select('*').order('name'),
        supabase.from('categories').select('*').order('name'),
        supabase.from('subcategories').select('*').order('name'),
        supabase.from('units').select('*').order('name'),
        supabase.from('suppliers').select('*').order('name'),
        fetchAllPages((a, b) => supabase.from('product_presentations').select('*').order('sort').order('id').range(a, b)),
        fetchAllPages((a, b) => supabase.from('product_aliases').select('*').order('id').range(a, b)),
        fetchAllPages((a, b) => supabase.from('product_relations').select('*').order('product_id').order('related_id').order('relation').range(a, b)),
        supabase.from('product_kits').select('*'),
        fetchAllPages((a, b) => supabase.from('product_kit_items').select('*').order('id').range(a, b)),
      ]);

    for (const r of [products, brands, categories, subcategories, units, suppliers, presentations, aliases, relations, kits, kitItems]) {
      if (r.error) throw r.error;
    }

    const bundle: CatalogBundle = {
      products: products.data ?? [],
      brands: brands.data ?? [],
      categories: categories.data ?? [],
      subcategories: subcategories.data ?? [],
      units: units.data ?? [],
      suppliers: suppliers.data ?? [],
      presentations: presentations.data ?? [],
      aliases: aliases.data ?? [],
      relations: relations.data ?? [],
      kits: kits.data ?? [],
      kitItems: kitItems.data ?? [],
    };
    reportConnectivity(true);
    // Copia = servidor + cambios locales pendientes de subir (lectura transparente).
    const merged = applyPendingToCatalog(bundle, await pendingQueue());
    await writeCatalogSnapshot(merged);
    return merged;
  } catch (err) {
    if (isNetworkError(err)) {
      reportConnectivity(false);
      const cached = await readCatalogSnapshot();
      if (cached) return cached;
    }
    throw err;
  }
}

export async function fetchCustomers(): Promise<CustomerRow[]> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    return structuredClone(state.customers);
  }
  try {
    const { data, error } = await fetchAllPages<CustomerRow>((a, b) => supabase.from('customers').select('*').order('name').order('id').range(a, b));
    if (error) throw error;
    reportConnectivity(true);
    const merged = applyPendingToCustomers(data ?? [], await pendingQueue());
    await writeSnap(SNAP.customers, merged);
    return merged;
  } catch (err) {
    if (isNetworkError(err)) {
      reportConnectivity(false);
      return (await readSnap<CustomerRow[]>(SNAP.customers, 'cached_customers')) ?? [];
    }
    throw err;
  }
}

async function readSessionSnapshot(registerId: string): Promise<SessionSnapshot | undefined> {
  return readSnap<SessionSnapshot>(SNAP.session(registerId), `cached_session_${registerId}`);
}

export async function fetchActiveCashSession(registerId: string): Promise<{ session: CashSessionRow | null; drawer: Breakdown }> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    const session = state.sessions.find((s) => s.register_id === registerId && s.status === 'open') ?? null;
    return {
      session: session ? structuredClone(session) : null,
      drawer: session ? structuredClone(state.drawerBySession[session.id] ?? []) : [],
    };
  }

  try {
    const { data: sessions, error } = await supabase
      .from('cash_sessions')
      .select('*')
      .eq('register_id', registerId)
      .eq('status', 'open')
      .limit(1);
    if (error) throw error;
    reportConnectivity(true);
    const session = sessions?.[0] ?? null;
    const queue = await pendingQueue();
    const cachedLocal = await readSessionSnapshot(registerId);
    // Con operaciones de caja aún en cola, la copia local (que ya las refleja) es la fuente de verdad.
    if (hasPendingCashOps(queue, registerId, session?.id ?? cachedLocal?.session?.id ?? null) && cachedLocal) {
      return cachedLocal;
    }
    if (!session) {
      await writeSnap(SNAP.session(registerId), { session: null, drawer: [] });
      return { session: null, drawer: [] };
    }
    const { data: denoms, error: dErr } = await supabase
      .from('cash_drawer_denominations')
      .select('*')
      .eq('session_id', session.id)
      .order('denomination', { ascending: false });
    if (dErr) throw dErr;
    const drawer: Breakdown = (denoms ?? []).map((d) => ({ value: Number(d.denomination), qty: d.quantity }));
    await writeSnap(SNAP.session(registerId), { session, drawer });
    return { session, drawer };
  } catch (err) {
    if (isNetworkError(err)) {
      reportConnectivity(false);
      return (await readSessionSnapshot(registerId)) ?? { session: null, drawer: [] };
    }
    throw err;
  }
}

export async function openCashSession(
  registerId: string,
  breakdown: Breakdown,
  directAmount?: number,
): Promise<{ session: CashSessionRow; drawer: Breakdown; queuedOffline: boolean }> {
  const hasDirectAmount = directAmount !== undefined && Number.isFinite(directAmount);
  if (hasDirectAmount && directAmount < 0) {
    throw new Error('El monto inicial no puede ser negativo.');
  }

  let clean = compactBreakdown(breakdown);
  let amount = hasDirectAmount ? round2(directAmount) : round2(breakdownTotal(clean));

  if (useLocalEngine()) {
    const state = await getLocalState();
    const profile = assertLocalPerm(state, 'cash.session');
    const reg = state.registers.find((r) => r.id === registerId && r.active);
    if (!reg) throw new Error('Caja no válida');
    if (state.sessions.some((s) => s.register_id === registerId && s.status === 'open')) {
      throw new Error(`La caja ${reg.name} ya tiene un turno abierto`);
    }
    if (hasDirectAmount) {
      clean = compactBreakdown(amountToBreakdown(amount, state.denominations));
    }
    const now = new Date().toISOString();
    const session: CashSessionRow = {
      id: uid(),
      branch_id: reg.branch_id,
      register_id: reg.id,
      opened_by: profile.id,
      opened_at: now,
      opening_amount: amount,
      opening_breakdown: clean as unknown as Json,
      status: 'open',
      closed_by: null,
      closed_at: null,
      expected_cash: null,
      counted_cash: null,
      difference: null,
      closing_breakdown: null,
      closing_notes: null,
      summary: null,
    };
    const initialDrawer: Breakdown = filterSupportedDenominations(state.denominations)
      .filter((d) => d.active)
      .map((d) => ({ value: d.value, qty: clean.find((c) => c.value === d.value)?.qty ?? 0 }));
    state.sessions.unshift(session);
    state.drawerBySession[session.id] = initialDrawer;
    state.cashMovements.push({
      id: state.counters.seq++,
      session_id: session.id,
      branch_id: reg.branch_id,
      register_id: reg.id,
      movement_type: 'opening',
      amount,
      breakdown: clean as unknown as Json,
      reason: hasDirectAmount ? 'Fondo inicial (monto directo)' : 'Fondo inicial',
      sale_id: null,
      user_id: profile.id,
      created_at: now,
    });
    pushLocalAudit(state, 'cash.open_session', 'cash_sessions', session.id, { amount, direct: hasDirectAmount }, reg.id);
    await saveLocalState(state);
    return { session, drawer: initialDrawer, queuedOffline: false };
  }

  if (hasDirectAmount) {
    const cachedCtx = await readSnap<AppContextData>(SNAP.context, 'cached_context');
    clean = compactBreakdown(amountToBreakdown(amount, cachedCtx?.denominations ?? DEFAULT_DENOMINATIONS));
    const decomposedTotal = round2(breakdownTotal(clean));
    if (Math.abs(decomposedTotal - amount) > 0.004) {
      throw new Error('Ingrese un monto de efectivo válido (en córdobas enteros o monedas válidas).');
    }
    amount = decomposedTotal;
  }

  try {
    const { data, error } = await supabase.rpc('open_cash_session', {
      p_register_id: registerId,
      p_breakdown: clean as unknown as Json,
    });
    if (error) throw error;
    const active = await fetchActiveCashSession(registerId);
    return { session: data, drawer: active.drawer, queuedOffline: false };
  } catch (err) {
    if (!isNetworkError(err)) throw err;
    reportConnectivity(false);
    const ctx = await readSnap<AppContextData>(SNAP.context, 'cached_context');
    if (!ctx) throw err;
    const tempId = `offline-${uid()}`;
    const now = new Date().toISOString();
    const session: CashSessionRow = {
      id: tempId,
      branch_id: ctx.branch.id,
      register_id: registerId,
      opened_by: ctx.profile.id,
      opened_at: now,
      opening_amount: amount,
      opening_breakdown: clean as unknown as Json,
      status: 'open',
      closed_by: null,
      closed_at: null,
      expected_cash: null,
      counted_cash: null,
      difference: null,
      closing_breakdown: null,
      closing_notes: null,
      summary: null,
    };
    const drawer: Breakdown = ctx.denominations.map((d) => ({
      value: d.value,
      qty: clean.find((c) => c.value === d.value)?.qty ?? 0,
    }));
    await writeSnap(SNAP.session(registerId), { session, drawer });
    await enqueueSync({
      entity: 'cash_session',
      action: 'create',
      tempLocalId: tempId,
      payload: { registerId, breakdown: clean },
      label: `Apertura de caja · fondo ${money(amount)}`,
    });
    return { session, drawer, queuedOffline: true };
  }
}

export async function registerCashMovement(
  sessionId: string,
  registerId: string,
  type: 'deposit' | 'withdrawal',
  breakdown: Breakdown,
  reason: string,
  directAmount = 0,
): Promise<{ drawer: Breakdown; queuedOffline: boolean }> {
  const clean = compactBreakdown(breakdown);
  const piecesTotal = round2(breakdownTotal(clean));
  // Sin desglose: se registra solo el monto, sin tocar las piezas de la gaveta.
  const amountOnly = piecesTotal <= 0;
  const amount = amountOnly ? round2(Math.max(0, Number(directAmount) || 0)) : piecesTotal;
  if (!reason.trim()) throw new Error('El motivo es obligatorio');
  if (amount <= 0) throw new Error('Indique el monto del movimiento');

  if (useLocalEngine()) {
    const state = await getLocalState();
    const profile = assertLocalPerm(state, 'cash.movements');
    const session = state.sessions.find((s) => s.id === sessionId && s.status === 'open');
    if (!session) throw new Error('La sesión de caja no está abierta');
    const nextDrawer = amountOnly
      ? state.drawerBySession[sessionId] ?? []
      : mergeBreakdown(state.drawerBySession[sessionId] ?? [], clean, type === 'deposit' ? 1 : -1);
    state.drawerBySession[sessionId] = nextDrawer;
    const movId = state.counters.seq++;
    state.cashMovements.push({
      id: movId,
      session_id: sessionId,
      branch_id: session.branch_id,
      register_id: session.register_id,
      movement_type: type,
      amount: type === 'deposit' ? amount : -amount,
      breakdown: clean as unknown as Json,
      reason: reason.trim(),
      sale_id: null,
      user_id: profile.id,
      created_at: new Date().toISOString(),
    });
    pushLocalAudit(state, `cash.${type}`, 'cash_movements', String(movId), { amount, reason: reason.trim(), breakdown: clean }, session.register_id);
    await saveLocalState(state);
    return { drawer: nextDrawer, queuedOffline: false };
  }

  sessionId = await resolveLocalId(sessionId);
  // Mismo identificador en el envío directo y en la cola: si la red se corta a medio camino no se registra dos veces.
  const clientUuid = uid();
  try {
    if (sessionId.startsWith('offline-')) throw new Error('offline: turno de caja pendiente de sincronizar');
    const { error } = await supabase.rpc('register_cash_movement', {
      p_session_id: sessionId,
      p_type: type,
      p_breakdown: clean as unknown as Json,
      p_reason: reason.trim(),
      ...(amountOnly ? { p_amount: amount } : {}),
      ...(hasAuditSchema() ? { p_client_uuid: clientUuid } : {}),
    });
    if (error) throw error;
    const active = await fetchActiveCashSession(registerId);
    return { drawer: active.drawer, queuedOffline: false };
  } catch (err) {
    if (!isNetworkError(err)) throw err;
    reportConnectivity(false);
    const cached = await readSessionSnapshot(registerId);
    if (!cached?.session) throw err;
    const nextDrawer = amountOnly ? cached.drawer : mergeBreakdown(cached.drawer, clean, type === 'deposit' ? 1 : -1);
    await writeSnap(SNAP.session(registerId), { session: cached.session, drawer: nextDrawer });
    await enqueueSync({
      entity: 'cash_movement',
      action: 'create',
      payload: { clientUuid, sessionId, type, breakdown: clean, reason: reason.trim(), ...(amountOnly ? { amount } : {}) },
      label: `${type === 'deposit' ? 'Ingreso' : 'Retiro'} de caja · ${money(amount)}`,
    });
    return { drawer: nextDrawer, queuedOffline: true };
  }
}

/**
 * Cambia billetes en caja: entran unas piezas y salen otras por el mismo valor. No es venta, entrada ni
 * retiro. Con dólares puede quedar una diferencia de centavos (< C$ 1), que se registra para que la caja cuadre.
 * `clientUuid` evita duplicar el cambio si se reintenta tras un corte de internet.
 */
export async function exchangeCashBills(
  sessionId: string,
  registerId: string,
  received: Breakdown,
  delivered: Breakdown,
  clientUuid: string,
): Promise<{ piecesMoved: boolean }> {
  const cleanIn = compactBreakdown(received);
  const cleanOut = compactBreakdown(delivered);
  const amountIn = round2(breakdownTotal(cleanIn));
  const amountOut = round2(breakdownTotal(cleanOut));
  const diff = round2(amountIn - amountOut);
  if (amountIn <= 0 || amountOut <= 0) throw new Error('Indique los billetes que recibe y los que entrega');
  if (Math.abs(diff) >= 1) throw new Error('Lo que recibe y lo que entrega deben valer lo mismo');

  if (useLocalEngine()) {
    const state = await getLocalState();
    const profile = assertLocalPerm(state, 'cash.movements');
    const session = state.sessions.find((s) => s.id === sessionId && s.status === 'open');
    if (!session) throw new Error('La sesión de caja no está abierta');
    let piecesMoved = true;
    try {
      const drawer = state.drawerBySession[sessionId] ?? [];
      state.drawerBySession[sessionId] = mergeBreakdown(mergeBreakdown(drawer, cleanOut, -1), cleanIn, 1);
    } catch {
      piecesMoved = false;
    }
    if (diff !== 0) {
      state.cashMovements.push({
        id: state.counters.seq++,
        session_id: sessionId,
        branch_id: session.branch_id,
        register_id: session.register_id,
        movement_type: diff > 0 ? 'deposit' : 'withdrawal',
        amount: diff,
        breakdown: [],
        reason: 'Redondeo por cambio de billete',
        sale_id: null,
        user_id: profile.id,
        created_at: new Date().toISOString(),
      });
    }
    pushLocalAudit(
      state,
      'cash.exchange',
      'cash_sessions',
      clientUuid,
      { amount: amountIn, received: cleanIn, delivered: cleanOut, rounding: diff, pieces_moved: piecesMoved },
      session.register_id,
    );
    await saveLocalState(state);
    return { piecesMoved };
  }

  const serverSessionId = await resolveLocalId(sessionId);
  if (
    serverSessionId.startsWith('offline-') ||
    hasPendingCashOps(await pendingQueue(), registerId, serverSessionId)
  ) {
    throw new Error('Hay operaciones de caja sin sincronizar. Sincronice antes de cambiar billetes.');
  }
  const { data, error } = await supabase.rpc('exchange_cash_bills', {
    p_session_id: serverSessionId,
    p_received: cleanIn as unknown as Json,
    p_delivered: cleanOut as unknown as Json,
    p_client_uuid: clientUuid,
  });
  if (error) {
    if (isNetworkError(error)) {
      reportConnectivity(false);
      throw new Error('Sin internet: no se pudo confirmar el cambio. Toque «Registrar cambio» otra vez; no se duplicará.');
    }
    if (error.code === 'PGRST202') {
      throw new Error('Falta correr cambio_dolares.sql en Supabase para poder cambiar billetes.');
    }
    throw error;
  }
  return { piecesMoved: (data as { pieces_moved?: boolean } | null)?.pieces_moved !== false };
}

function buildLocalSessionSummary(state: LocalStoreState, sessionId: string, includeExpected: boolean): CashSessionSummary {
  const session = state.sessions.find((s) => s.id === sessionId);
  if (!session) throw new Error('Sesión no encontrada');
  const register = state.registers.find((r) => r.id === session.register_id) ?? state.registers[0];
  const opener = state.profiles.find((p) => p.id === session.opened_by);
  const sales = state.sales.filter((s) => s.session_id === sessionId && s.status !== 'voided');
  const saleIds = new Set(sales.map((s) => s.id));
  const byMethod: Partial<Record<PaymentMethod, number>> = {};
  for (const pay of state.salePayments) {
    if (!saleIds.has(pay.sale_id)) continue;
    byMethod[pay.method] = round2((byMethod[pay.method] ?? 0) + pay.amount);
  }
  const sessionMovs = state.cashMovements.filter((m) => m.session_id === sessionId);
  const cashByType: Record<string, number> = {};
  for (const m of sessionMovs) {
    cashByType[m.movement_type] = round2((cashByType[m.movement_type] ?? 0) + m.amount);
  }

  const summary: CashSessionSummary = {
    session: {
      id: session.id,
      branch_id: session.branch_id,
      register_id: session.register_id,
      opened_by: session.opened_by,
      opened_at: session.opened_at,
      opening_amount: session.opening_amount,
      opening_breakdown: session.opening_breakdown,
      status: session.status,
      closed_by: session.closed_by,
      closed_at: session.closed_at,
      counted_cash: session.counted_cash,
      closing_breakdown: session.closing_breakdown,
      closing_notes: session.closing_notes,
    },
    register,
    opened_by_name: opener?.full_name ?? 'Usuario',
    sales_count: sales.length,
    sales_total: round2(sales.reduce((acc, s) => acc + s.total, 0)),
    tax_total: round2(sales.reduce((acc, s) => acc + s.tax_total, 0)),
    discount_total: round2(sales.reduce((acc, s) => acc + s.discount_total, 0)),
    by_method: byMethod,
    returns_total: round2(
      sessionMovs.filter((m) => m.movement_type === 'refund').reduce((acc, m) => acc + Math.abs(m.amount), 0),
    ),
    credit_payments_total: round2(
      state.creditPayments.filter((c) => c.session_id === sessionId).reduce((acc, c) => acc + c.amount, 0),
    ),
    movements: sessionMovs
      .filter((m) => m.movement_type === 'deposit' || m.movement_type === 'withdrawal')
      .map((m) => ({
        type: m.movement_type as 'deposit' | 'withdrawal',
        amount: m.amount,
        reason: m.reason,
        created_at: m.created_at,
      })),
    cash_by_type: cashByType,
  };

  if (includeExpected) {
    summary.expected_cash = round2(sessionMovs.reduce((acc, m) => acc + m.amount, 0));
    summary.expected_drawer = structuredClone(state.drawerBySession[sessionId] ?? []);
  }
  return summary;
}

/** Resumen aproximado del turno sin conexión: último resumen del servidor + ventas offline + gaveta local. */
async function buildOfflineSessionSummary(sessionId: string): Promise<CashSessionSummary> {
  const ctx = await readSnap<AppContextData>(SNAP.context, 'cached_context');
  if (!ctx) throw new Error('Sin conexión y sin datos locales del turno para calcular el resumen.');
  let sessionSnap: SessionSnapshot | undefined;
  for (const reg of ctx.registers) {
    const snap = await readSessionSnapshot(reg.id);
    if (snap?.session?.id === sessionId) {
      sessionSnap = snap;
      break;
    }
  }
  const session = sessionSnap?.session;
  if (!session) throw new Error('Sin conexión y sin datos locales del turno para calcular el resumen.');
  const register = ctx.registers.find((r) => r.id === session.register_id) ?? ctx.registers[0];
  const last = await readSnap<CashSessionSummary>(`cash_summary:${sessionId}`);
  const docs = Object.values((await readSnap<Record<string, SaleDocument>>(SNAP.offlineSaleDocs)) ?? {}).filter(
    (d) => d.sale.session_id === sessionId,
  );
  const byMethod: Partial<Record<PaymentMethod, number>> = { ...(last?.by_method ?? {}) };
  for (const d of docs) {
    for (const p of d.payments) byMethod[p.method] = round2((byMethod[p.method] ?? 0) + p.amount);
  }
  const { expected_cash: _e, difference: _d, summary: _s, ...sessionBase } = session;
  return {
    session: sessionBase,
    register,
    opened_by_name: last?.opened_by_name ?? ctx.profile.full_name,
    sales_count: (last?.sales_count ?? 0) + docs.length,
    sales_total: round2((last?.sales_total ?? 0) + docs.reduce((a, d) => a + d.sale.total, 0)),
    tax_total: round2((last?.tax_total ?? 0) + docs.reduce((a, d) => a + d.sale.tax_total, 0)),
    discount_total: round2((last?.discount_total ?? 0) + docs.reduce((a, d) => a + d.sale.discount_total, 0)),
    by_method: byMethod,
    returns_total: last?.returns_total ?? 0,
    credit_payments_total: last?.credit_payments_total ?? 0,
    movements: last?.movements ?? [],
    cash_by_type: last?.cash_by_type ?? {},
    // La gaveta local ya refleja ventas, vueltos y movimientos hechos sin conexión.
    expected_cash: round2(breakdownTotal(sessionSnap?.drawer ?? [])),
    expected_drawer: sessionSnap?.drawer ?? [],
  };
}

export async function getCashSessionSummary(sessionId: string): Promise<CashSessionSummary> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'cash.session');
    return buildLocalSessionSummary(state, sessionId, true);
  }
  let data: unknown;
  sessionId = await resolveLocalId(sessionId);
  try {
    if (sessionId.startsWith('offline-')) throw new Error('offline: turno abierto sin conexión');
    const res = await supabase.rpc('cash_session_summary', { p_session_id: sessionId });
    if (res.error) throw res.error;
    data = res.data;
    reportConnectivity(true);
  } catch (err) {
    if (!isNetworkError(err)) throw err;
    reportConnectivity(false);
    return buildOfflineSessionSummary(sessionId);
  }
  const summary = data as unknown as CashSessionSummary;
  await writeSnap(`cash_summary:${sessionId}`, summary);
  await writeSnap(SNAP.cashMovements, { sessionId, movements: summary.movements ?? [] });
  if (summary.expected_cash === undefined || summary.expected_cash === null) {
    const entries = Object.values(summary.cash_by_type ?? {});
    summary.expected_cash =
      entries.length > 0
        ? round2(entries.reduce((acc, val) => acc + Number(val ?? 0), 0))
        : round2(Number(summary.session?.opening_amount ?? 0));
  }
  return summary;
}

export async function closeCashSessionBlind(
  sessionId: string,
  countedBreakdown: Breakdown,
  notes: string,
): Promise<CashSessionSummary> {
  const clean = compactBreakdown(countedBreakdown);
  if (useLocalEngine()) {
    const state = await getLocalState();
    const profile = assertLocalPerm(state, 'cash.session');
    const session = state.sessions.find((s) => s.id === sessionId && s.status === 'open');
    if (!session) throw new Error('La sesión no está abierta');
    const base = buildLocalSessionSummary(state, sessionId, true);
    const expected = base.expected_cash ?? 0;
    const counted = round2(breakdownTotal(clean));
    const diff = round2(counted - expected);
    const now = new Date().toISOString();
    session.status = 'closed';
    session.closed_by = profile.id;
    session.closed_at = now;
    session.expected_cash = expected;
    session.counted_cash = counted;
    session.difference = diff;
    session.closing_breakdown = clean as unknown as Json;
    session.closing_notes = notes;
    const full: CashSessionSummary = {
      ...base,
      counted_cash: counted,
      difference: diff,
      counted_drawer: clean,
      closed_at: now,
    };
    session.summary = full as unknown as Json;
    pushLocalAudit(
      state,
      diff === 0 ? 'cash.close_session' : 'cash.close_difference',
      'cash_sessions',
      session.id,
      { expected, counted, difference: diff, notes },
      session.register_id,
    );
    await saveLocalState(state);
    return full;
  }

  sessionId = await resolveLocalId(sessionId);
  // No se cierra con operaciones del turno sin subir: quedarían fuera del cuadre y luego serían rechazadas.
  let waiting = await pendingSessionOps(sessionId);
  if (waiting.length > 0) {
    await syncNow();
    sessionId = await resolveLocalId(sessionId);
    waiting = await pendingSessionOps(sessionId);
    const blocker = waiting.find((i) => i.status === 'failed') ?? (getSyncState().online ? waiting[0] : undefined);
    if (blocker) {
      throw new Error(
        `No se puede cerrar la caja: hay ${waiting.length} operación(es) de este turno sin subir. ` +
          `«${blocker.label}»${blocker.lastError ? `: ${blocker.lastError}` : ''}. Abra el panel de sincronización y pulse Reintentar.`,
      );
    }
  }
  try {
    if (waiting.length > 0) throw new Error('offline: operaciones del turno pendientes de subir');
    if (sessionId.startsWith('offline-')) throw new Error('offline: turno abierto sin conexión');
    const { data, error } = await supabase.rpc('close_cash_session', {
      p_session_id: sessionId,
      p_counted: clean as unknown as Json,
      p_notes: notes,
    });
    if (error) throw error;
    reportConnectivity(true);
    return data as unknown as CashSessionSummary;
  } catch (err) {
    handleRemoteFailure(err);
  }

  // Modo local: se calcula el cuadre con la gaveta local y el cierre se encola para Supabase.
  const base = await buildOfflineSessionSummary(sessionId);
  const counted = round2(breakdownTotal(clean));
  const expected = base.expected_cash ?? 0;
  const now = new Date().toISOString();
  await enqueueSync({
    entity: 'cash_session',
    action: 'update',
    payload: { sessionId, registerId: base.session.register_id, counted: clean, notes },
    label: `Cierre de caja · contado ${money(counted)}`,
  });
  await writeSnap(SNAP.session(base.session.register_id), { session: null, drawer: [] });
  return {
    ...base,
    session: { ...base.session, status: 'closed', closed_at: now, counted_cash: counted, closing_notes: notes },
    counted_cash: counted,
    difference: round2(counted - expected),
    counted_drawer: clean,
    closed_at: now,
  };
}

export async function logManualDrawerOpen(registerId: string, reason: string): Promise<void> {
  if (!reason.trim()) throw new Error('El motivo es obligatorio');
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'cash.open_drawer_manual');
    pushLocalAudit(state, 'cash.drawer_manual_open', 'cash_registers', registerId, { reason: reason.trim() }, registerId);
    await saveLocalState(state);
    return;
  }
  const { error } = await supabase.rpc('log_manual_drawer_open', {
    p_register_id: registerId,
    p_reason: reason.trim(),
  });
  if (error) throw error;
}

export async function logClientAuditEvent(
  action: 'pos.item_removed' | 'pos.cart_cleared' | 'pos.sale_held' | 'sales.reprint' | 'pos.drawer_failed' | 'pos.offline_sale',
  entity: string,
  entityId: string,
  details: Record<string, unknown>,
  registerId?: string,
): Promise<void> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    pushLocalAudit(state, action, entity, entityId, details, registerId ?? null);
    await saveLocalState(state);
    return;
  }
  try {
    const { error } = await supabase.rpc('log_client_event', {
      p_action: action,
      p_entity: entity,
      p_entity_id: entityId,
      p_details: details as Json,
      p_register_id: registerId,
    });
    if (error) throw error;
  } catch (err) {
    if (isNetworkError(err)) {
      await enqueueSync({
        entity: 'audit_event',
        action: 'create',
        payload: { action, entity, entityId, details, registerId },
        label: `Bitácora: ${action}`,
      }).catch(() => undefined);
    }
  }
}

function localProductCost(state: LocalStoreState, product: ProductRow): number {
  if (!product.is_kit) return product.cost;
  const kit = state.catalog.kits.find((k) => k.product_id === product.id);
  if (!kit) return 0;
  return state.catalog.kitItems
    .filter((ki) => ki.kit_id === kit.id)
    .reduce((sum, ki) => {
      const comp = state.catalog.products.find((p) => p.id === ki.component_id);
      return sum + (comp?.cost ?? 0) * ki.quantity;
    }, 0);
}

function localMoveStock(
  state: LocalStoreState,
  productId: string,
  delta: number,
  type: KardexType,
  refType: string | null,
  refId: string | null,
  notes: string | null,
  checkStock: boolean,
): KardexMovementRow {
  const product = state.catalog.products.find((p) => p.id === productId);
  if (!product) throw new Error('Producto no encontrado');
  // Residuo de redondeo de presentaciones fraccionadas: se lleva a cero exacto.
  if (delta < 0 && product.stock > 0 && product.stock + delta >= -0.005 && product.stock + delta < 0.00005) delta = -product.stock;
  if (checkStock && delta < 0 && !state.branch.allow_negative_stock && round6(product.stock + delta) < 0) {
    throw new Error(`Stock insuficiente para "${product.name}": disponible ${product.stock}, requerido ${-delta}`);
  }
  const before = product.stock;
  const after = round6(before + delta);
  product.stock = after;
  const mov: KardexMovementRow = {
    id: state.counters.seq++,
    branch_id: product.branch_id,
    product_id: product.id,
    movement_type: type,
    quantity: delta,
    balance_before: before,
    balance_after: after,
    unit_cost: product.cost,
    reference_type: refType,
    reference_id: refId,
    user_id: activeLocalProfile(state).id,
    notes,
    created_at: new Date().toISOString(),
  };
  state.kardex.unshift(mov);
  return mov;
}

function executeLocalPosSale(state: LocalStoreState, payload: PosSalePayload): SaleDocument {
  const profile = assertLocalPerm(state, 'pos.sell');
  const existing = state.sales.find((s) => s.client_uuid === payload.client_uuid);
  if (existing) {
    return { ...buildLocalSaleDoc(state, existing.id), duplicate: true };
  }

  const session = state.sessions.find((s) => s.id === payload.session_id && s.status === 'open');
  if (!session) throw new Error('No hay un turno de caja abierto. Abra caja antes de vender.');
  if (payload.items.length === 0) throw new Error('La venta no tiene artículos');

  const customer = payload.customer_id ? state.customers.find((c) => c.id === payload.customer_id) ?? null : null;
  if (payload.customer_id && !customer) throw new Error('Cliente no encontrado');

  const saleId = uid();
  const folio = ++state.counters.folio;
  const now = new Date().toISOString();
  const canEditPrice = localHasPerm(state, 'pos.edit_price');
  const canOverCap = localHasPerm(state, 'pos.discount_over_cap');

  let subtotal = 0;
  let discountTotal = 0;
  let taxTotal = 0;
  let costTotal = 0;

  const createdItems: SaleItemRow[] = [];
  for (const item of payload.items) {
    const product = state.catalog.products.find((p) => p.id === item.product_id && p.active);
    if (!product) throw new Error('Producto no disponible');
    const pres = item.presentation_id
      ? state.catalog.presentations.find((pp) => pp.id === item.presentation_id && pp.product_id === product.id && pp.active) ?? null
      : null;
    if (item.presentation_id && !pres) throw new Error(`Presentación no válida para ${product.name}`);

    const factor = pres ? pres.factor : 1;
    const listPrice = pres ? pres.price : product.price;
    const unit = state.catalog.units.find((u) => u.id === product.base_unit_id);
    if (item.quantity <= 0) throw new Error(`Cantidad inválida en ${product.name}`);
    if (!Number.isInteger(item.quantity) && !(product.allow_fraction || unit?.allows_decimal)) {
      throw new Error(`"${product.name}" no admite cantidades fraccionadas`);
    }

    if (item.unit_price !== listPrice) {
      if (!canEditPrice) throw new Error(`El precio de "${product.name}" está bloqueado (C$ ${listPrice})`);
      pushLocalAudit(
        state,
        'pos.price_override',
        'sales',
        saleId,
        { product: product.name, list_price: listPrice, sold_price: item.unit_price },
        session.register_id,
      );
    }

    const priced = priceCartLine({
      quantity: item.quantity,
      factor,
      unitPrice: item.unit_price,
      discountAmount: item.discount,
      isTaxable: product.is_taxable,
      taxRate: product.tax_rate,
      unitCostBase: localProductCost(state, product),
    });

    if (item.discount < 0 || item.discount > priced.gross) {
      throw new Error(`Descuento inválido en ${product.name}`);
    }
    if (priced.gross > 0 && (priced.discount / priced.gross) * 100 > profile.max_discount_pct + 0.001) {
      if (!canOverCap) {
        throw new Error(`El descuento en "${product.name}" supera su tope autorizado (${profile.max_discount_pct} %)`);
      }
      pushLocalAudit(
        state,
        'pos.discount_over_cap',
        'sales',
        saleId,
        { product: product.name, gross: priced.gross, discount: priced.discount },
        session.register_id,
      );
    }

    if (product.is_kit) {
      const kit = state.catalog.kits.find((k) => k.product_id === product.id);
      const comps = kit ? state.catalog.kitItems.filter((ki) => ki.kit_id === kit.id) : [];
      for (const comp of comps) {
        localMoveStock(
          state,
          comp.component_id,
          -round6(comp.quantity * priced.baseQuantity),
          'sale',
          'sale',
          saleId,
          `Kit: ${product.name}`,
          !payload.offline,
        );
      }
    } else {
      localMoveStock(state, product.id, -priced.baseQuantity, 'sale', 'sale', saleId, null, !payload.offline);
    }

    const row: SaleItemRow = {
      id: state.counters.seq++,
      sale_id: saleId,
      product_id: product.id,
      presentation_id: pres?.id ?? null,
      description: pres && pres.factor !== 1 ? `${product.name} (${pres.name})` : product.name,
      specs: product.specs,
      quantity: item.quantity,
      factor,
      base_quantity: priced.baseQuantity,
      unit_price: item.unit_price,
      discount: priced.discount,
      tax_rate: priced.taxRate,
      tax_amount: priced.taxAmount,
      subtotal: priced.subtotal,
      total: priced.total,
      unit_cost: localProductCost(state, product) * factor,
      cost_total: priced.costTotal,
      returned_quantity: 0,
    };
    createdItems.push(row);
    subtotal = round2(subtotal + priced.gross);
    discountTotal = round2(discountTotal + priced.discount);
    taxTotal = round2(taxTotal + priced.taxAmount);
    costTotal = round2(costTotal + priced.costTotal);
  }

  const total = round2(subtotal - discountTotal + taxTotal);
  const rounding = round2(payload.cash_rounding ?? 0);
  let paid = 0;
  let cash = 0;
  let credit = 0;
  let storeCredit = 0;

  const createdPayments: SalePaymentRow[] = [];
  for (const pay of payload.payments) {
    if (pay.amount <= 0) continue;
    const amt = round2(pay.amount);
    paid = round2(paid + amt);
    if (pay.method === 'cash') cash = round2(cash + amt);
    if (pay.method === 'credit') credit = round2(credit + amt);
    if (pay.method === 'store_credit') storeCredit = round2(storeCredit + amt);
    createdPayments.push({
      id: state.counters.seq++,
      sale_id: saleId,
      method: pay.method,
      amount: amt,
      reference: pay.reference ?? null,
      created_at: now,
    });
  }

  if (Math.abs(paid + rounding - total) > 0.004) {
    throw new Error(`Los pagos (C$ ${paid + rounding}) no coinciden con el total (C$ ${total})`);
  }

  const received = round2(breakdownTotal(payload.received_breakdown));
  const change = round2(breakdownTotal(payload.change_breakdown));

  if (cash > 0) {
    if (Math.abs(received - change - cash) > 0.004) {
      throw new Error(`Efectivo recibido (C$ ${received}) menos vuelto (C$ ${change}) no coincide con C$ ${cash}`);
    }
    try {
      const afterReceived = mergeBreakdown(state.drawerBySession[session.id] ?? [], payload.received_breakdown, 1);
      const afterChange = mergeBreakdown(afterReceived, payload.change_breakdown, -1);
      state.drawerBySession[session.id] = afterChange;
    } catch {
      // Si el cajero ingresó monto libre sin contar piezas exactas en gaveta, se registra la venta igualmente.
    }

    state.cashMovements.push({
      id: state.counters.seq++,
      session_id: session.id,
      branch_id: session.branch_id,
      register_id: session.register_id,
      movement_type: 'sale',
      amount: received,
      breakdown: payload.received_breakdown as unknown as Json,
      reason: `Venta #${folio}`,
      sale_id: saleId,
      user_id: profile.id,
      created_at: now,
    });
    if (change > 0) {
      state.cashMovements.push({
        id: state.counters.seq++,
        session_id: session.id,
        branch_id: session.branch_id,
        register_id: session.register_id,
        movement_type: 'change',
        amount: -change,
        breakdown: payload.change_breakdown as unknown as Json,
        reason: `Vuelto venta #${folio}`,
        sale_id: saleId,
        user_id: profile.id,
        created_at: now,
      });
    }
  }

  if ((credit > 0 || storeCredit > 0) && !customer) {
    throw new Error('Seleccione un cliente para crédito o saldo a favor');
  }

  let dueDate: string | null = null;
  if (credit > 0 && customer) {
    const today = toLocalDayKey(new Date());
    const overdue = state.sales
      .filter((s) => s.customer_id === customer.id && s.balance_due > 0 && s.due_date && s.due_date < today && s.status !== 'voided')
      .reduce((acc, s) => acc + s.balance_due, 0);
    if (overdue > 0) throw new Error(`Crédito bloqueado: ${customer.name} tiene C$ ${overdue.toFixed(2)} vencidos`);
    if (customer.credit_limit <= 0) throw new Error(`${customer.name} no tiene crédito autorizado`);
    if (round2(customer.balance + credit) > customer.credit_limit) {
      throw new Error(`Crédito excedido: disponible C$ ${(customer.credit_limit - customer.balance).toFixed(2)}`);
    }
    customer.balance = round2(customer.balance + credit);
    const d = new Date();
    d.setDate(d.getDate() + customer.credit_days);
    dueDate = toLocalDayKey(d);
  }

  if (storeCredit > 0 && customer) {
    if (customer.store_credit < storeCredit) throw new Error(`Saldo a favor insuficiente (C$ ${customer.store_credit})`);
    customer.store_credit = round2(customer.store_credit - storeCredit);
  }

  const saleRow: SaleRow = {
    id: saleId,
    folio,
    client_uuid: payload.client_uuid,
    branch_id: session.branch_id,
    register_id: session.register_id,
    session_id: session.id,
    customer_id: customer?.id ?? null,
    user_id: profile.id,
    status: 'completed',
    subtotal,
    discount_total: discountTotal,
    tax_total: taxTotal,
    total,
    cost_total: costTotal,
    profit_total: round2(subtotal - discountTotal - costTotal),
    cash_received: received,
    change_given: change,
    cash_rounding: rounding,
    received_breakdown: payload.received_breakdown as unknown as Json,
    change_breakdown: payload.change_breakdown as unknown as Json,
    usd_rate: payload.usd_rate ?? state.branch.usd_rate ?? DEFAULT_USD_RATE,
    is_credit: credit > 0,
    due_date: dueDate,
    balance_due: credit,
    quote_id: payload.quote_id ?? null,
    notes: payload.notes ?? null,
    offline: Boolean(payload.offline),
    created_at: now,
  };

  state.sales.unshift(saleRow);
  state.saleItems.push(...createdItems);
  state.salePayments.push(...createdPayments);

  if (payload.quote_id) {
    const q = state.quotes.find((qt) => qt.id === payload.quote_id);
    if (q) {
      q.status = 'converted';
      q.converted_sale_id = saleId;
    }
  }

  const lowCoins = lowCoinAlerts(state.drawerBySession[session.id] ?? [], state.denominations);
  return { ...buildLocalSaleDoc(state, saleId), low_coins: lowCoins, duplicate: false };
}

function buildLocalSaleDoc(state: LocalStoreState, saleId: string): SaleDocument {
  const sale = state.sales.find((s) => s.id === saleId);
  if (!sale) throw new Error('Venta no encontrada');
  const items = state.saleItems.filter((i) => i.sale_id === saleId);
  const payments = state.salePayments.filter((p) => p.sale_id === saleId);
  const customer = sale.customer_id ? state.customers.find((c) => c.id === sale.customer_id) ?? null : null;
  const cashier = state.profiles.find((p) => p.id === sale.user_id);
  const register = state.registers.find((r) => r.id === sale.register_id) ?? state.registers[0];
  return {
    sale: structuredClone(sale),
    items: structuredClone(items),
    payments: structuredClone(payments),
    customer: customer ? structuredClone(customer) : null,
    cashier_name: cashier?.full_name ?? 'Cajero',
    register: structuredClone(register),
    branch: structuredClone(state.branch),
  };
}

export type ImportSaleInput = {
  ref: string;
  date: string; // ISO
  customer_id: string | null;
  method: PaymentMethod;
  payment_reference?: string | null;
  items: { product_id: string; quantity: number; unit_price: number; discount: number }[];
};

/** Importa ventas históricas (no toca la caja real; el stock solo se descuenta si se pide). */
export async function importHistoricalSales(
  sales: ImportSaleInput[],
  opts: { deductStock: boolean },
): Promise<{ imported: number; skipped: number }> {
  if (sales.length === 0) return { imported: 0, skipped: 0 };
  if (useLocalEngine()) {
    const state = await getLocalState();
    const copy = structuredClone(state);
    const profile = assertLocalPerm(copy, 'settings.manage');
    const reg = copy.registers[0];
    if (!reg) throw new Error('No hay caja registradora configurada');
    let session = copy.sessions.find((s) => s.status === 'closed' && s.closing_notes === 'IMPORTACION_VENTAS');
    if (!session) {
      const nowIso = new Date().toISOString();
      session = {
        id: uid(),
        branch_id: copy.branch.id,
        register_id: reg.id,
        opened_by: profile.id,
        opened_at: nowIso,
        opening_amount: 0,
        opening_breakdown: [] as unknown as Json,
        status: 'closed',
        closed_by: profile.id,
        closed_at: nowIso,
        expected_cash: 0,
        counted_cash: 0,
        difference: 0,
        closing_breakdown: [] as unknown as Json,
        closing_notes: 'IMPORTACION_VENTAS',
        summary: null,
      };
      copy.sessions.push(session);
    }
    let imported = 0;
    let skipped = 0;
    for (const s of sales) {
      const note = `Importada: ${s.ref}`;
      if (copy.sales.some((x) => x.notes === note)) {
        skipped += 1;
        continue;
      }
      const saleId = uid();
      const folio = ++copy.counters.folio;
      const ts = s.date;
      let sub = 0;
      let discTot = 0;
      let cost = 0;
      for (const it of s.items) {
        const prod = copy.catalog.products.find((p) => p.id === it.product_id);
        if (!prod) throw new Error(`Producto no encontrado en la factura ${s.ref}`);
        if (!(it.quantity > 0)) throw new Error(`Cantidad inválida en la factura ${s.ref}`);
        const gross = round2(it.quantity * it.unit_price);
        const disc = round2(Math.min(it.discount || 0, gross));
        const lineCost = round2(it.quantity * localProductCost(copy, prod));
        copy.saleItems.push({
          id: copy.counters.seq++,
          sale_id: saleId,
          product_id: prod.id,
          presentation_id: null,
          description: prod.name,
          specs: prod.specs,
          quantity: it.quantity,
          factor: 1,
          base_quantity: it.quantity,
          unit_price: it.unit_price,
          discount: disc,
          tax_rate: 0,
          tax_amount: 0,
          subtotal: gross,
          total: round2(gross - disc),
          unit_cost: localProductCost(copy, prod),
          cost_total: lineCost,
          returned_quantity: 0,
        });
        sub = round2(sub + gross);
        discTot = round2(discTot + disc);
        cost = round2(cost + lineCost);
        if (opts.deductStock && !prod.is_kit) {
          localMoveStock(copy, prod.id, -it.quantity, 'sale', 'sale', saleId, `Venta importada ${s.ref}`, false);
        }
      }
      const total = round2(sub - discTot);
      copy.sales.push({
        id: saleId,
        folio,
        client_uuid: uid(),
        branch_id: copy.branch.id,
        register_id: reg.id,
        session_id: session.id,
        customer_id: s.customer_id,
        user_id: profile.id,
        status: 'completed',
        subtotal: sub,
        discount_total: discTot,
        tax_total: 0,
        total,
        cost_total: cost,
        profit_total: round2(total - cost),
        cash_received: 0,
        change_given: 0,
        cash_rounding: 0,
        received_breakdown: [] as unknown as Json,
        change_breakdown: [] as unknown as Json,
        is_credit: false,
        due_date: null,
        balance_due: 0,
        quote_id: null,
        notes: note,
        offline: false,
        created_at: ts,
      });
      copy.salePayments.push({
        id: copy.counters.seq++,
        sale_id: saleId,
        method: s.method,
        amount: total,
        reference: s.payment_reference ?? null,
        created_at: ts,
      });
      imported += 1;
    }
    copy.sales.sort((a, b) => b.created_at.localeCompare(a.created_at));
    pushLocalAudit(copy, 'sales.import', 'sales', null, { imported, skipped, deduct_stock: opts.deductStock });
    await saveLocalState(copy);
    return { imported, skipped };
  }
  const { data, error } = await supabase.rpc('import_historical_sales', {
    p_payload: sales as unknown as Json,
    p_deduct_stock: opts.deductStock,
  });
  if (error) throw error;
  const res = data as unknown as { imported: number; skipped: number };
  return { imported: res.imported ?? 0, skipped: res.skipped ?? 0 };
}

export async function processPosSale(
  payload: PosSalePayload,
  registerId: string,
): Promise<{ doc: SaleDocument; queuedOffline: boolean }> {
  // La ferretería no vende al crédito: se rechaza cualquier pago con método 'credit'.
  if (payload.payments.some((p) => p.method === 'credit' && p.amount > 0)) {
    throw new Error('Las ventas al crédito están deshabilitadas.');
  }
  if (useLocalEngine()) {
    const state = await getLocalState();
    const copy = structuredClone(state);
    const doc = executeLocalPosSale(copy, payload);
    await saveLocalState(copy);
    return { doc, queuedOffline: false };
  }

  payload = { ...payload, session_id: await resolveLocalId(payload.session_id) };
  try {
    // Turno abierto sin conexión que aún no sube: la venta se encola detrás de la apertura.
    if (payload.session_id.startsWith('offline-')) throw new Error('offline: turno de caja pendiente de sincronizar');
    const { data, error } = await supabase.rpc(payload.usd_rate ? 'process_pos_sale_usd' : 'process_pos_sale', {
      p_payload: payload as unknown as Json,
    });
    if (error) throw error;
    return { doc: data as unknown as SaleDocument, queuedOffline: false };
  } catch (err) {
    if (!isNetworkError(err)) throw err;

    // Respaldo offline RNF-03: descontamos stock y gaveta en la caché local y encolamos para Supabase.
    reportConnectivity(false);
    const ctx = await readSnap<AppContextData>(SNAP.context, 'cached_context');
    const cat = await readCatalogSnapshot();
    const sessCache = await readSessionSnapshot(registerId);
    const customers = (await readSnap<CustomerRow[]>(SNAP.customers, 'cached_customers')) ?? [];
    if (!ctx || !cat || !sessCache?.session) throw err;

    const now = new Date().toISOString();
    const offlinePayload: PosSalePayload = { ...payload, offline: true, occurred_at: now };
    const cashPay = offlinePayload.payments.filter((p) => p.method === 'cash').reduce((a, b) => a + b.amount, 0);
    let nextDrawer = sessCache.drawer;
    if (cashPay > 0) {
      try {
        nextDrawer = mergeBreakdown(
          mergeBreakdown(nextDrawer, offlinePayload.received_breakdown, 1),
          offlinePayload.change_breakdown,
          -1,
        );
      } catch {
        // Preservamos estado de gaveta en caché offline si el vuelto entero supera piezas exactas.
      }
    }

    let sub = 0;
    let disc = 0;
    let tax = 0;
    const saleId = offlinePayload.client_uuid;
    const items: SaleItemRow[] = offlinePayload.items.map((it, idx) => {
      const prod = cat.products.find((p) => p.id === it.product_id);
      if (!prod) throw new Error('Producto no encontrado en caché offline');
      const pres = it.presentation_id ? cat.presentations.find((pp) => pp.id === it.presentation_id) : undefined;
      const factor = pres?.factor ?? 1;
      const priced = priceCartLine({
        quantity: it.quantity,
        factor,
        unitPrice: it.unit_price,
        discountAmount: it.discount,
        isTaxable: prod.is_taxable,
        taxRate: prod.tax_rate,
        unitCostBase: prod.cost,
      });
      prod.stock = round6(prod.stock - priced.baseQuantity);
      sub = round2(sub + priced.gross);
      disc = round2(disc + priced.discount);
      tax = round2(tax + priced.taxAmount);
      return {
        id: idx + 1,
        sale_id: saleId,
        product_id: prod.id,
        presentation_id: pres?.id ?? null,
        description: pres && pres.factor !== 1 ? `${prod.name} (${pres.name})` : prod.name,
        specs: prod.specs,
        quantity: it.quantity,
        factor,
        base_quantity: priced.baseQuantity,
        unit_price: it.unit_price,
        discount: priced.discount,
        tax_rate: priced.taxRate,
        tax_amount: priced.taxAmount,
        subtotal: priced.subtotal,
        total: priced.total,
        unit_cost: prod.cost * factor,
        cost_total: priced.costTotal,
        returned_quantity: 0,
      };
    });

    await writeCatalogSnapshot(cat);
    await writeSnap(SNAP.session(registerId), { session: sessCache.session, drawer: nextDrawer });
    await enqueueSync({
      entity: 'sale',
      action: 'create',
      // La venta la crea el RPC (id y folio de Postgres): client_uuid sirve de id temporal e idempotencia.
      tempLocalId: offlinePayload.client_uuid,
      payload: offlinePayload as unknown as Record<string, unknown>,
      label: `Venta POS · ${money(round2(sub - disc + tax))}`,
    });

    const total = round2(sub - disc + tax);
    const register = ctx.registers.find((r) => r.id === registerId) ?? ctx.registers[0];
    const doc: SaleDocument = {
      sale: {
        id: saleId,
        folio: Math.floor(Date.now() / 1000) % 100000,
        client_uuid: offlinePayload.client_uuid,
        branch_id: ctx.branch.id,
        register_id: registerId,
        session_id: sessCache.session.id,
        customer_id: offlinePayload.customer_id ?? null,
        user_id: ctx.profile.id,
        status: 'completed',
        subtotal: sub,
        discount_total: disc,
        tax_total: tax,
        total,
        cost_total: 0,
        profit_total: 0,
        cash_received: round2(breakdownTotal(offlinePayload.received_breakdown)),
        change_given: round2(breakdownTotal(offlinePayload.change_breakdown)),
        cash_rounding: round2(offlinePayload.cash_rounding ?? 0),
        received_breakdown: offlinePayload.received_breakdown as unknown as Json,
        change_breakdown: offlinePayload.change_breakdown as unknown as Json,
        usd_rate: offlinePayload.usd_rate ?? null,
        is_credit: offlinePayload.payments.some((p) => p.method === 'credit'),
        due_date: null,
        balance_due: offlinePayload.payments.filter((p) => p.method === 'credit').reduce((a, b) => a + b.amount, 0),
        quote_id: offlinePayload.quote_id ?? null,
        notes: offlinePayload.notes ?? null,
        offline: true,
        created_at: now,
      },
      items,
      payments: offlinePayload.payments.map((p, idx) => ({
        id: idx + 1,
        sale_id: saleId,
        method: p.method,
        amount: p.amount,
        reference: p.reference ?? null,
        created_at: now,
      })),
      customer: offlinePayload.customer_id ? customers.find((c) => c.id === offlinePayload.customer_id) ?? null : null,
      cashier_name: ctx.profile.full_name,
      register,
      branch: ctx.branch,
      low_coins: lowCoinAlerts(nextDrawer, ctx.denominations),
    };
    // Documento local para reimpresión / PDF / historial mientras la venta no sube.
    const docs = (await readSnap<Record<string, SaleDocument>>(SNAP.offlineSaleDocs)) ?? {};
    docs[saleId] = doc;
    await writeSnap(SNAP.offlineSaleDocs, docs);
    return { doc, queuedOffline: true };
  }
}

/** Sube la cola offline a Supabase (delegado al motor de sincronización FIFO). */
export async function flushOfflineOutbox(): Promise<{ synced: number; remaining: number; lastError: string | null }> {
  if (useLocalEngine()) {
    return { synced: 0, remaining: 0, lastError: null };
  }
  const res = await syncNow({ refreshAuth: true });
  return { synced: res.synced, remaining: res.remaining, lastError: res.lastError };
}

export interface SalesHistoryBundle {
  sales: SaleRow[];
  saleItems: SaleItemRow[];
  salePayments: SalePaymentRow[];
  returns: SaleReturnRow[];
  returnItems: SaleReturnItemRow[];
}

export async function fetchSalesHistory(limit = 80): Promise<SaleRow[]> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    return structuredClone(state.sales.slice(0, limit));
  }
  const { data, error } = await readCosts('sales')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data ?? [];
}

export async function fetchSalesHistoryBundle(limit = 200): Promise<SalesHistoryBundle> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    const sales = structuredClone(state.sales.slice(0, limit));
    const saleIdSet = new Set(sales.map((s) => s.id));
    const saleItems = structuredClone(state.saleItems.filter((i) => saleIdSet.has(i.sale_id)));
    const salePayments = structuredClone(state.salePayments.filter((p) => saleIdSet.has(p.sale_id)));
    const returns = structuredClone((state.saleReturns ?? []).slice(0, limit));
    const retIdSet = new Set(returns.map((r) => r.id));
    const returnItems = structuredClone((state.saleReturnItems ?? []).filter((ri) => retIdSet.has(ri.return_id)));
    return { sales, saleItems, salePayments, returns, returnItems };
  }

  try {
    const bundle = await fetchRemoteSalesHistoryBundle(limit);
    reportConnectivity(true);
    await writeSnap(SNAP.sales, bundle);
    return withOfflineSales(bundle);
  } catch (err) {
    if (!isNetworkError(err)) throw err;
    reportConnectivity(false);
    const cached = (await readSnap<SalesHistoryBundle>(SNAP.sales)) ?? {
      sales: [],
      saleItems: [],
      salePayments: [],
      returns: [],
      returnItems: [],
    };
    return withOfflineSales(cached);
  }
}

/** Agrega al historial las ventas hechas sin conexión que aún no suben. */
async function withOfflineSales(bundle: SalesHistoryBundle): Promise<SalesHistoryBundle> {
  const docs = Object.values((await readSnap<Record<string, SaleDocument>>(SNAP.offlineSaleDocs)) ?? {});
  if (docs.length === 0) return bundle;
  const known = new Set(bundle.sales.map((s) => s.client_uuid ?? s.id));
  const extra = docs.filter((d) => !known.has(d.sale.client_uuid ?? d.sale.id));
  return {
    ...bundle,
    sales: [...extra.map((d) => d.sale), ...bundle.sales],
    saleItems: [...extra.flatMap((d) => d.items), ...bundle.saleItems],
    salePayments: [...extra.flatMap((d) => d.payments), ...bundle.salePayments],
  };
}

async function fetchRemoteSalesHistoryBundle(limit: number): Promise<SalesHistoryBundle> {
  const [salesRes, returnsRes] = await Promise.all([
    readCosts('sales').select('*').order('created_at', { ascending: false }).limit(limit),
    supabase.from('sale_returns').select('*').order('created_at', { ascending: false }).limit(limit),
  ]);
  if (salesRes.error) throw salesRes.error;
  if (returnsRes.error) throw returnsRes.error;

  const sales = salesRes.data ?? [];
  const returns = returnsRes.data ?? [];
  const saleIds = sales.map((s) => s.id);
  const returnIds = returns.map((r) => r.id);

  const [itemsRes, paymentsRes, retItemsRes] = await Promise.all([
    saleIds.length > 0
      ? fetchAllPages<SaleItemRow>((a, b) => readCosts('sale_items').select('*').in('sale_id', saleIds).order('id').range(a, b))
      : Promise.resolve({ data: [], error: null }),
    saleIds.length > 0 ? supabase.from('sale_payments').select('*').in('sale_id', saleIds) : Promise.resolve({ data: [], error: null }),
    returnIds.length > 0 ? supabase.from('sale_return_items').select('*').in('return_id', returnIds) : Promise.resolve({ data: [], error: null }),
  ]);
  if (itemsRes.error) throw itemsRes.error;
  if (paymentsRes.error) throw paymentsRes.error;
  if (retItemsRes.error) throw retItemsRes.error;

  return {
    sales,
    saleItems: itemsRes.data ?? [],
    salePayments: paymentsRes.data ?? [],
    returns,
    returnItems: retItemsRes.data ?? [],
  };
}

export async function fetchSaleDocument(saleId: string): Promise<SaleDocument> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    return buildLocalSaleDoc(state, saleId);
  }
  const docs = (await readSnap<Record<string, SaleDocument>>(SNAP.offlineSaleDocs)) ?? {};
  if (docs[saleId]) return structuredClone(docs[saleId]);
  try {
    const { data, error } = await supabase.rpc('sale_document', { p_sale_id: saleId });
    if (error) throw error;
    return data as unknown as SaleDocument;
  } catch (err) {
    if (isNetworkError(err)) {
      reportConnectivity(false);
      throw new Error('Sin conexión: el detalle de esta venta solo está disponible con internet.');
    }
    throw err;
  }
}

/**
 * Cambia la fecha de una venta ya registrada (solo administrador). Mueve la venta y sus pagos a la nueva
 * fecha para reportes, dashboard e historial; NO la cambia de sesión de caja (el cierre no se altera).
 */
export async function updateSaleDate(saleId: string, newDateIso: string, reason: string): Promise<SaleDocument> {
  const cleanReason = reason.trim();
  if (!cleanReason) throw new Error('El motivo es obligatorio');
  const newTs = new Date(newDateIso);
  if (Number.isNaN(newTs.getTime())) throw new Error('Fecha inválida');
  if (newTs.getTime() > Date.now() + 5 * 60_000) throw new Error('La fecha no puede ser futura');
  const iso = newTs.toISOString();
  if (useLocalEngine()) {
    const state = await getLocalState();
    const copy = structuredClone(state);
    if (copy.activeRole !== 'admin') throw new Error('Solo el administrador puede cambiar la fecha de una venta');
    const sale = copy.sales.find((s) => s.id === saleId);
    if (!sale) throw new Error('Venta no encontrada');
    const oldDate = sale.created_at;
    sale.created_at = iso;
    for (const p of copy.salePayments) if (p.sale_id === saleId) p.created_at = iso;
    copy.sales.sort((a, b) => b.created_at.localeCompare(a.created_at));
    pushLocalAudit(
      copy,
      'sales.date_changed',
      'sales',
      saleId,
      { folio: sale.folio, old_date: oldDate, new_date: iso, reason: cleanReason },
      sale.register_id,
    );
    await saveLocalState(copy);
    return buildLocalSaleDoc(copy, saleId);
  }
  const { data, error } = await supabase.rpc('update_sale_date', {
    p_sale_id: saleId,
    p_new_date: iso,
    p_reason: cleanReason,
  });
  if (error) throw error;
  return data as unknown as SaleDocument;
}

export async function processSaleReturn(params: {
  sale_id: string;
  session_id?: string;
  reason: string;
  refund_method: 'cash' | 'store_credit' | 'transfer' | 'card';
  refund_breakdown?: Breakdown;
  void?: boolean;
  items?: Array<{ sale_item_id: number; quantity: number }>;
  client_uuid?: string;
}): Promise<{ refund: number; applied_to_balance: number }> {
  if (!params.reason.trim()) throw new Error('El motivo es obligatorio');

  if (useLocalEngine()) {
    const state = await getLocalState();
    const copy = structuredClone(state);
    const profile = assertLocalPerm(copy, params.void ? 'sales.void' : 'sales.return');
    const sale = copy.sales.find((s) => s.id === params.sale_id);
    if (!sale) throw new Error('Venta no encontrada');
    if (sale.status === 'returned' || sale.status === 'voided') {
      throw new Error('La venta ya fue devuelta o anulada');
    }

    const saleItems = copy.saleItems.filter((i) => i.sale_id === sale.id && i.quantity > i.returned_quantity);
    let totalReturn = 0;
    const returnId = uid();
    const createdReturnItems: SaleReturnItemRow[] = [];

    for (const item of saleItems) {
      const qty = params.void
        ? round3(item.quantity - item.returned_quantity)
        : (params.items?.find((x) => x.sale_item_id === item.id)?.quantity ?? 0);
      if (qty <= 0) continue;
      if (qty > round3(item.quantity - item.returned_quantity)) {
        throw new Error(`Cantidad a devolver de "${item.description}" supera lo pendiente`);
      }
      const lineAmount = round2((item.total * qty) / item.quantity);
      const product = copy.catalog.products.find((p) => p.id === item.product_id);
      if (product) {
        const baseBack = qty === item.quantity ? item.base_quantity : toBaseQuantity(qty, item.factor);
        if (product.is_kit) {
          const kit = copy.catalog.kits.find((k) => k.product_id === product.id);
          const comps = kit ? copy.catalog.kitItems.filter((ki) => ki.kit_id === kit.id) : [];
          for (const comp of comps) {
            localMoveStock(copy, comp.component_id, round6(comp.quantity * baseBack), 'return', 'sale', sale.id, `Devolución kit ${product.name}`, false);
          }
        } else {
          localMoveStock(copy, product.id, baseBack, 'return', 'sale', sale.id, `Devolución venta #${sale.folio}`, false);
        }
      }
      item.returned_quantity = round3(item.returned_quantity + qty);
      createdReturnItems.push({
        id: copy.counters.seq++,
        return_id: returnId,
        sale_item_id: item.id,
        quantity: qty,
        amount: lineAmount,
      });
      totalReturn = round2(totalReturn + lineAmount);
    }

    if (createdReturnItems.length === 0) throw new Error('No se indicaron artículos a devolver');

    let appliedToBalance = 0;
    if (sale.balance_due > 0) {
      appliedToBalance = Math.min(totalReturn, sale.balance_due);
      sale.balance_due = round2(sale.balance_due - appliedToBalance);
      const cust = copy.customers.find((c) => c.id === sale.customer_id);
      if (cust) cust.balance = round2(cust.balance - appliedToBalance);
    }

    const refund = round2(totalReturn - appliedToBalance);
    // Toda devolución queda ligada al turno abierto, aunque no salga efectivo.
    let usedSessionId: string | null = copy.sessions.find((s) => s.id === params.session_id && s.status === 'open')?.id ?? null;
    if (refund > 0) {
      if (params.refund_method === 'cash') {
        const sess = copy.sessions.find((s) => s.id === params.session_id && s.status === 'open');
        if (!sess) throw new Error('Se requiere un turno de caja abierto para reembolsar efectivo');
        usedSessionId = sess.id;
        const bd = compactBreakdown(params.refund_breakdown ?? []);
        if (Math.abs(breakdownTotal(bd) - refund) > 0.004) {
          throw new Error(`El desglose de reembolso no suma C$ ${refund.toFixed(2)}`);
        }
        copy.drawerBySession[sess.id] = mergeBreakdown(copy.drawerBySession[sess.id] ?? [], bd, -1);
        copy.cashMovements.push({
          id: copy.counters.seq++,
          session_id: sess.id,
          branch_id: sess.branch_id,
          register_id: sess.register_id,
          movement_type: 'refund',
          amount: -refund,
          breakdown: bd as unknown as Json,
          reason: `Devolución venta #${sale.folio}`,
          sale_id: sale.id,
          user_id: profile.id,
          created_at: new Date().toISOString(),
        });
      } else if (params.refund_method === 'store_credit') {
        const cust = copy.customers.find((c) => c.id === sale.customer_id);
        if (!cust) throw new Error('La venta no tiene cliente asignado para emitir nota de crédito');
        cust.store_credit = round2(cust.store_credit + refund);
      }
    }

    const returnRow: SaleReturnRow = {
      id: returnId,
      sale_id: sale.id,
      branch_id: sale.branch_id,
      session_id: usedSessionId,
      user_id: profile.id,
      reason: params.reason.trim(),
      is_void: Boolean(params.void),
      refund_method: params.refund_method,
      amount: totalReturn,
      applied_to_balance: appliedToBalance,
      refund_breakdown: compactBreakdown(params.refund_breakdown ?? []) as unknown as Json,
      created_at: new Date().toISOString(),
    };
    copy.saleReturns = [returnRow, ...(copy.saleReturns ?? [])];
    copy.saleReturnItems = [...(copy.saleReturnItems ?? []), ...createdReturnItems];

    const remainingQty = copy.saleItems
      .filter((i) => i.sale_id === sale.id)
      .reduce((acc, i) => acc + (i.quantity - i.returned_quantity), 0);

    sale.status = remainingQty <= 0 ? (params.void ? 'voided' : 'returned') : 'partially_returned';
    pushLocalAudit(
      copy,
      params.void ? 'sales.void' : 'sales.return',
      'sales',
      sale.id,
      { folio: sale.folio, amount: totalReturn, refund_method: params.refund_method, reason: params.reason },
      sale.register_id,
    );
    await saveLocalState(copy);
    return { refund, applied_to_balance: appliedToBalance };
  }

  params = { ...params, client_uuid: params.client_uuid ?? uid() };
  try {
    const { data, error } = await supabase.rpc('process_sale_return', {
      p_payload: params as unknown as Json,
    });
    if (error) throw error;
    const res = data as unknown as { refund: number; applied_to_balance: number };
    return res;
  } catch (err) {
    handleRemoteFailure(err);
  }

  // Modo local: la anulación/devolución se encola y se aplica en Supabase al volver la señal.
  const docs = (await readSnap<Record<string, SaleDocument>>(SNAP.offlineSaleDocs)) ?? {};
  const local = docs[params.sale_id];
  let refund = 0;
  if (local) {
    refund = params.void
      ? local.sale.total
      : round2(
          (params.items ?? []).reduce((acc, it) => {
            const line = local.items.find((li) => li.id === it.sale_item_id);
            return acc + (line && line.quantity > 0 ? (line.total / line.quantity) * it.quantity : 0);
          }, 0),
        );
    local.sale.status = params.void ? 'voided' : 'partially_returned';
    await writeSnap(SNAP.offlineSaleDocs, docs);
  }
  await enqueueSync({
    entity: 'sale_void',
    action: 'create',
    payload: params as unknown as Record<string, unknown>,
    label: `${params.void ? 'Anulación' : 'Devolución'} de venta${local ? ` #${local.sale.folio}` : ''}`,
  });
  return { refund, applied_to_balance: 0 };
}

export async function createQuickTaxon(
  kind: 'brand' | 'category' | 'subcategory' | 'unit',
  payload: { name: string; category_id?: string; abbreviation?: string; allows_decimal?: boolean },
): Promise<{ id: string; name: string }> {
  const cleanName = payload.name.trim();
  if (!cleanName) throw new Error('El nombre es obligatorio');

  if (useLocalEngine()) {
    const state = await getLocalState();
    if (!localHasPerm(state, 'catalog.edit') && !localHasPerm(state, 'pos.create_product')) {
      throw new Error('Sin permiso para crear clasificadores');
    }
    const id = uid();
    const now = new Date().toISOString();
    if (kind === 'brand') state.catalog.brands.push({ id, name: cleanName, description: null, active: true, created_at: now });
    else if (kind === 'category') state.catalog.categories.push({ id, name: cleanName, description: null, active: true, created_at: now });
    else if (kind === 'subcategory') {
      if (!payload.category_id) throw new Error('Seleccione primero una categoría');
      state.catalog.subcategories.push({ id, category_id: payload.category_id, name: cleanName, created_at: now });
    } else {
      state.catalog.units.push({
        id,
        name: cleanName,
        abbreviation: (payload.abbreviation || cleanName.slice(0, 3)).trim(),
        allows_decimal: Boolean(payload.allows_decimal),
        created_at: now,
      });
    }
    await saveLocalState(state);
    return { id, name: cleanName };
  }

  if (kind === 'brand') {
    const { data, error } = await supabase.from('brands').insert({ name: cleanName }).select('*').single();
    if (error) throw error;
    return { id: data.id, name: data.name };
  }
  if (kind === 'category') {
    const { data, error } = await supabase.from('categories').insert({ name: cleanName }).select('*').single();
    if (error) throw error;
    return { id: data.id, name: data.name };
  }
  if (kind === 'subcategory') {
    if (!payload.category_id) throw new Error('Seleccione primero una categoría');
    const { data, error } = await supabase
      .from('subcategories')
      .insert({ name: cleanName, category_id: payload.category_id })
      .select('*')
      .single();
    if (error) throw error;
    return { id: data.id, name: data.name };
  }
  const { data, error } = await supabase
    .from('units')
    .insert({
      name: cleanName,
      abbreviation: (payload.abbreviation || cleanName.slice(0, 3)).trim(),
      allows_decimal: Boolean(payload.allows_decimal),
    })
    .select('*')
    .single();
  if (error) throw error;
  return { id: data.id, name: data.name };
}

export type TaxonKind = 'brand' | 'category' | 'unit';

export interface TaxonInput {
  id?: string;
  name: string;
  description?: string | null;
  active?: boolean;
  abbreviation?: string;
  allows_decimal?: boolean;
}

/** Módulo 2 · CRUD completo de Marca, Categoría y Unidades (crear / editar). */
export async function saveTaxon(kind: TaxonKind, input: TaxonInput): Promise<void> {
  const cleanName = input.name.trim();
  if (!cleanName) throw new Error('El nombre es obligatorio');
  const abbreviation = (input.abbreviation ?? '').trim();
  if (kind === 'unit' && !abbreviation) throw new Error('La abreviatura de la unidad es obligatoria');
  const description = input.description?.trim() || null;
  const active = input.active ?? true;

  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'catalog.edit');
    const list: Array<{ id: string; name: string }> =
      kind === 'brand' ? state.catalog.brands : kind === 'category' ? state.catalog.categories : state.catalog.units;
    if (list.some((x) => x.id !== input.id && x.name.trim().toLowerCase() === cleanName.toLowerCase())) {
      throw new Error(`Ya existe un registro llamado "${cleanName}"`);
    }
    const now = new Date().toISOString();
    if (kind === 'unit') {
      const existing = state.catalog.units.find((u) => u.id === input.id);
      if (input.id && !existing) throw new Error('Unidad no encontrada');
      if (existing) {
        existing.name = cleanName;
        existing.abbreviation = abbreviation;
        existing.allows_decimal = Boolean(input.allows_decimal);
      } else {
        state.catalog.units.push({
          id: uid(),
          name: cleanName,
          abbreviation,
          allows_decimal: Boolean(input.allows_decimal),
          created_at: now,
        });
      }
    } else {
      const target = kind === 'brand' ? state.catalog.brands : state.catalog.categories;
      const existing = target.find((x) => x.id === input.id);
      if (input.id && !existing) throw new Error('Registro no encontrado');
      if (existing) {
        existing.name = cleanName;
        existing.description = description;
        existing.active = active;
      } else {
        target.push({ id: uid(), name: cleanName, description, active, created_at: now });
      }
    }
    pushLocalAudit(state, `catalog.${kind}_save`, kind, input.id ?? null, { name: cleanName });
    await saveLocalState(state);
    return;
  }

  if (kind === 'unit') {
    const payload = { name: cleanName, abbreviation, allows_decimal: Boolean(input.allows_decimal) };
    const { error } = input.id
      ? await supabase.from('units').update(payload).eq('id', input.id)
      : await supabase.from('units').insert(payload);
    if (error) throw error;
    return;
  }
  const table = kind === 'brand' ? 'brands' : 'categories';
  const payload = { name: cleanName, description, active };
  const { error } = input.id
    ? await supabase.from(table).update(payload).eq('id', input.id)
    : await supabase.from(table).insert(payload);
  if (error) throw error;
}

/** Elimina Marca, Categoría o Unidad solo si ningún producto la utiliza. */
export async function deleteTaxon(kind: TaxonKind, id: string): Promise<void> {
  const column = kind === 'brand' ? 'brand_id' : kind === 'category' ? 'category_id' : 'base_unit_id';
  const label = kind === 'brand' ? 'La marca' : kind === 'category' ? 'La categoría' : 'La unidad';

  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'catalog.edit');
    const inUse = state.catalog.products.filter((p) => p[column] === id).length;
    if (inUse > 0) throw new Error(`${label} está en uso por ${inUse} producto(s). Reasígnelos o márquela como inactiva.`);
    if (kind === 'brand') state.catalog.brands = state.catalog.brands.filter((x) => x.id !== id);
    else if (kind === 'unit') state.catalog.units = state.catalog.units.filter((x) => x.id !== id);
    else {
      state.catalog.categories = state.catalog.categories.filter((x) => x.id !== id);
      state.catalog.subcategories = state.catalog.subcategories.filter((x) => x.category_id !== id);
    }
    pushLocalAudit(state, `catalog.${kind}_delete`, kind, id, {});
    await saveLocalState(state);
    return;
  }

  const { count, error: cErr } = await supabase
    .from('products')
    .select('id', { count: 'exact', head: true })
    .eq(column, id);
  if (cErr) throw cErr;
  if ((count ?? 0) > 0) throw new Error(`${label} está en uso por ${count} producto(s). Reasígnelos o márquela como inactiva.`);
  const table = kind === 'brand' ? 'brands' : kind === 'category' ? 'categories' : 'units';
  const { error } = await supabase.from(table).delete().eq('id', id);
  if (error) throw error;
}

/**
 * Elimina un producto. Si tiene historial (ventas, compras, kardex, conteos o kits) se desactiva
 * para conservar la trazabilidad. Devuelve el resultado aplicado.
 */
/** Edita solo los precios de un producto (precio de venta y, con permiso, el costo de compra sin IVA). */
export async function updateProductPricing(
  productId: string,
  input: { price: number; cost?: number },
): Promise<void> {
  const price = Math.max(0, Math.round((input.price || 0) * 100) / 100);
  const cost = input.cost === undefined ? undefined : Math.max(0, Number((input.cost || 0).toFixed(6)));
  if (useLocalEngine()) {
    const state = await getLocalState();
    const copy = structuredClone(state);
    assertLocalPerm(copy, 'catalog.edit');
    if (cost !== undefined) assertLocalPerm(copy, 'catalog.edit_cost');
    const prod = copy.catalog.products.find((p) => p.id === productId);
    if (!prod) throw new Error('Producto no encontrado');
    const before = { price: prod.price, cost: prod.cost };
    prod.price = price;
    if (cost !== undefined) prod.cost = cost;
    prod.updated_at = new Date().toISOString();
    pushLocalAudit(copy, 'products.price_update', 'products', prod.id, { before, after: { price: prod.price, cost: prod.cost } });
    await saveLocalState(copy);
    return;
  }
  const patch: { price: number; cost?: number } = { price };
  if (cost !== undefined) patch.cost = cost;
  await updateProductRemote(productId, patch, 'Precio');
}

/**
 * UPDATE de un producto con verificación de filas afectadas: si RLS bloquea el cambio, Supabase no
 * devuelve error sino 0 filas, así que se informa explícitamente. Sin red se encola en sync_queue.
 */
async function updateProductRemote(
  productId: string,
  patch: Partial<ProductRow>,
  what: string,
): Promise<{ queuedOffline: boolean }> {
  try {
    const { data, error } = await supabase.from('products').update(patch).eq('id', productId).select('id');
    if (error) throw error;
    if (!data || data.length === 0) {
      throw new Error('No se guardó el cambio: el producto no existe o tu usuario no tiene permiso «catalog.edit».');
    }
    reportConnectivity(true);
    return { queuedOffline: false };
  } catch (err) {
    handleRemoteFailure(err);
  }
  const cat = await readCatalogSnapshot();
  const prod = cat?.products.find((p) => p.id === productId);
  if (cat && prod) {
    Object.assign(prod, patch);
    await writeCatalogSnapshot(cat);
  }
  await enqueueSync({
    entity: 'product',
    action: 'update',
    payload: { id: productId, ...patch },
    label: `${what} · ${prod?.name ?? 'producto'}`,
  });
  return { queuedOffline: true };
}

/**
 * Activa o desactiva productos (columna real `products.active`). Una fila → acción individual;
 * varias → actualización masiva `.update({ active }).in('id', ids)`. Sin red se encola y se refleja
 * en la copia local para que la pantalla cambie al instante.
 */
export async function setProductsActive(
  productIds: string[],
  active: boolean,
): Promise<{ updated: number; queuedOffline: boolean }> {
  const ids = [...new Set(productIds.filter(Boolean))];
  if (ids.length === 0) throw new Error('Selecciona uno o más productos.');

  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'catalog.edit');
    const now = new Date().toISOString();
    let updated = 0;
    for (const p of state.catalog.products) {
      if (!ids.includes(p.id)) continue;
      p.active = active;
      p.updated_at = now;
      updated++;
    }
    pushLocalAudit(state, active ? 'product.activate' : 'product.deactivate', 'products', ids.join(','), { count: updated });
    await saveLocalState(state);
    return { updated, queuedOffline: false };
  }

  try {
    const { data, error } = await supabase.from('products').update({ active }).in('id', ids).select('id');
    if (error) throw error;
    const updated = data?.length ?? 0;
    if (updated === 0) {
      throw new Error(
        'Supabase no actualizó ningún producto: tu usuario no tiene permiso «catalog.edit» en esta sucursal o los productos ya no existen.',
      );
    }
    reportConnectivity(true);
    if (updated < ids.length) {
      throw new Error(`Solo se actualizaron ${updated} de ${ids.length} producto(s); revisa permisos o si fueron eliminados.`);
    }
    return { updated, queuedOffline: false };
  } catch (err) {
    handleRemoteFailure(err);
  }

  const cat = await readCatalogSnapshot();
  if (cat) {
    for (const p of cat.products) if (ids.includes(p.id)) p.active = active;
    await writeCatalogSnapshot(cat);
  }
  const verb = active ? 'Activar' : 'Desactivar';
  if (ids.length === 1) {
    const name = cat?.products.find((p) => p.id === ids[0])?.name ?? 'producto';
    await enqueueSync({ entity: 'product', action: 'update', payload: { id: ids[0], active }, label: `${verb} · ${name}` });
  } else {
    await enqueueSync({
      entity: 'product_bulk_status',
      action: 'update',
      payload: { ids, active },
      label: `${verb} ${ids.length} productos`,
    });
  }
  return { updated: ids.length, queuedOffline: true };
}

/** Guarda en el producto el código de barras ingresado o editado (p. ej. desde Nueva Compra). */
export async function updateProductBarcodes(
  entries: Array<{ productId: string; barcode: string | null }>,
): Promise<{ updated: number; queuedOffline: boolean; errors: string[] }> {
  let updated = 0;
  let queuedOffline = false;
  const errors: string[] = [];
  for (const entry of entries) {
    const barcode = entry.barcode?.trim() || null;
    if (useLocalEngine()) {
      const state = await getLocalState();
      const prod = state.catalog.products.find((p) => p.id === entry.productId);
      if (!prod) continue;
      if (barcode && state.catalog.products.some((p) => p.id !== prod.id && p.barcode === barcode)) {
        errors.push(`El código ${barcode} ya está asignado a otro producto.`);
        continue;
      }
      prod.barcode = barcode;
      prod.updated_at = new Date().toISOString();
      await saveLocalState(state);
      updated++;
      continue;
    }
    try {
      const res = await updateProductRemote(entry.productId, { barcode }, 'Código de barras');
      queuedOffline = queuedOffline || res.queuedOffline;
      updated++;
    } catch (err) {
      errors.push(toErrorMessage(err));
    }
  }
  return { updated, queuedOffline, errors };
}

export async function deleteProduct(productId: string): Promise<'deleted' | 'deactivated'> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'catalog.edit');
    const prod = state.catalog.products.find((p) => p.id === productId);
    if (!prod) throw new Error('Producto no encontrado');
    const hasHistory =
      state.saleItems.some((i) => i.product_id === productId) ||
      state.purchaseItems.some((i) => i.product_id === productId) ||
      state.kardex.some((k) => k.product_id === productId) ||
      state.countItems.some((i) => i.product_id === productId) ||
      state.catalog.kitItems.some((ki) => ki.component_id === productId);
    if (hasHistory) {
      prod.active = false;
      prod.updated_at = new Date().toISOString();
      pushLocalAudit(state, 'product.deactivate', 'products', productId, { name: prod.name, reason: 'tiene historial' });
      await saveLocalState(state);
      return 'deactivated';
    }
    const c = state.catalog;
    c.products = c.products.filter((p) => p.id !== productId);
    c.presentations = c.presentations.filter((x) => x.product_id !== productId);
    c.aliases = c.aliases.filter((x) => x.product_id !== productId);
    c.relations = c.relations.filter((x) => x.product_id !== productId && x.related_id !== productId);
    const kit = c.kits.find((k) => k.product_id === productId);
    if (kit) {
      c.kitItems = c.kitItems.filter((ki) => ki.kit_id !== kit.id);
      c.kits = c.kits.filter((k) => k.id !== kit.id);
    }
    pushLocalAudit(state, 'product.delete', 'products', productId, { name: prod.name });
    await saveLocalState(state);
    return 'deleted';
  }
  const { data, error } = await supabase.rpc('delete_product', { p_product_id: productId });
  if (error) throw error;
  return data === 'deactivated' ? 'deactivated' : 'deleted';
}
/** true si la BD aún no tiene unit_id/unit_qty en product_presentations (falta presentaciones_unidad.sql). */
export let presentationUnitColumnsMissing = false;
function isMissingPresentationUnitColumn(err: { code?: string; message?: string }): boolean {
  return err.code === 'PGRST204' || /unit_(id|qty)/i.test(err.message ?? '');
}

export interface UpsertProductInput {
  id?: string;
  branch_id: string;
  sku: string | null;
  barcode: string | null;
  name: string;
  specs: string | null;
  description: string | null;
  brand_id: string | null;
  category_id: string | null;
  subcategory_id: string | null;
  base_unit_id: string | null;
  cost: number;
  price: number;
  price2?: number;
  price3?: number;
  is_taxable: boolean;
  tax_rate: number;
  min_margin_pct: number;
  initial_stock?: number;
  min_stock: number;
  reorder_qty: number;
  allow_fraction: boolean;
  price_locked: boolean;
  is_kit: boolean;
  aisle: string | null;
  shelf: string | null;
  bin: string | null;
  preferred_supplier_id: string | null;
  active: boolean;
  presentations: Array<{
    id?: string;
    name: string;
    barcode: string | null;
    factor: number;
    price: number;
    /** Unidad en que se expresó la equivalencia y su cantidad (factor sigue en unidades base). */
    unit_id?: string | null;
    unit_qty?: number | null;
  }>;
  aliases: string[];
  /** Costo que tenía el producto al abrir el formulario: si no se editó, no se vuelve a escribir. */
  original_cost?: number | null;
  kitComponents: Array<{ component_id: string; quantity: number }>;
  relations: Array<{ related_id: string; relation: 'similar' | 'complement' }>;
}

/** Guarda en la base todo el producto en una sola transacción: o queda completo o no cambia nada. */
async function saveProductAtomic(input: UpsertProductInput, product: Record<string, unknown>): Promise<ProductRow> {
  const { data, error } = await supabase.rpc('save_product', {
    p_payload: {
      id: input.id ?? null,
      original_cost: input.original_cost ?? null,
      product: input.id ? product : { ...product, stock: input.is_kit ? 0 : round3(input.initial_stock ?? 0) },
      presentations: input.presentations.filter((p) => p.name.trim() && p.factor > 0),
      aliases: input.aliases,
      relations: input.relations,
      kit_components: input.kitComponents,
    } as unknown as Json,
  });
  if (error) throw error;
  return data as unknown as ProductRow;
}

export async function saveProductComplete(input: UpsertProductInput): Promise<ProductRow> {
  const cleanName = input.name.trim();
  if (!cleanName) throw new Error('El nombre del producto es obligatorio');

  if (useLocalEngine()) {
    const state = await getLocalState();
    const copy = structuredClone(state);
    if (input.id) {
      assertLocalPerm(copy, 'catalog.edit');
    } else if (!localHasPerm(copy, 'catalog.edit') && !localHasPerm(copy, 'pos.create_product')) {
      throw new Error('Sin permiso para crear productos');
    }

    const now = new Date().toISOString();
    const cleanBarcode = input.barcode?.trim() || null;
    if (cleanBarcode) {
      const clashProd = copy.catalog.products.find((p) => p.barcode === cleanBarcode && p.id !== input.id);
      const clashPres = copy.catalog.presentations.find((pp) => pp.barcode === cleanBarcode && pp.product_id !== input.id);
      if (clashProd || clashPres) throw new Error(`El código de barras ${cleanBarcode} ya está asignado`);
    }

    let product: ProductRow;
    if (input.id) {
      const existing = copy.catalog.products.find((p) => p.id === input.id);
      if (!existing) throw new Error('Producto no encontrado');
      if (existing.cost !== input.cost && !localHasPerm(copy, 'catalog.edit_cost')) {
        throw new Error('Permiso requerido: catalog.edit_cost');
      }
      if (existing.price !== input.price) {
        pushLocalAudit(copy, 'product.price_change', 'products', existing.id, {
          name: cleanName,
          old_price: existing.price,
          new_price: input.price,
        });
      }
      Object.assign(existing, {
        sku: input.sku?.trim() || null,
        barcode: cleanBarcode,
        name: cleanName,
        specs: input.specs?.trim() || null,
        description: input.description?.trim() || null,
        brand_id: input.brand_id,
        category_id: input.category_id,
        subcategory_id: input.subcategory_id,
        base_unit_id: input.base_unit_id,
        cost: input.cost,
        price: input.price,
        price2: input.price2 ?? 0,
        price3: input.price3 ?? 0,
        is_taxable: input.is_taxable,
        tax_rate: input.tax_rate,
        min_margin_pct: input.min_margin_pct,
        min_stock: input.min_stock,
        reorder_qty: input.reorder_qty,
        allow_fraction: input.allow_fraction,
        price_locked: input.price_locked,
        is_kit: input.is_kit,
        aisle: input.aisle?.trim() || null,
        shelf: input.shelf?.trim() || null,
        bin: input.bin?.trim() || null,
        preferred_supplier_id: input.preferred_supplier_id,
        active: input.active,
        updated_at: now,
      });
      product = existing;
    } else {
      const initStock = input.is_kit ? 0 : round3(input.initial_stock ?? 0);
      product = {
        id: uid(),
        branch_id: input.branch_id,
        sku: input.sku?.trim() || null,
        barcode: cleanBarcode,
        name: cleanName,
        specs: input.specs?.trim() || null,
        description: input.description?.trim() || null,
        brand_id: input.brand_id,
        category_id: input.category_id,
        subcategory_id: input.subcategory_id,
        base_unit_id: input.base_unit_id,
        cost: localHasPerm(copy, 'catalog.edit_cost') || localHasPerm(copy, 'catalog.edit') ? input.cost : 0,
        price: input.price,
        price2: input.price2 ?? 0,
        price3: input.price3 ?? 0,
        is_taxable: input.is_taxable,
        tax_rate: input.tax_rate,
        min_margin_pct: input.min_margin_pct,
        stock: initStock,
        min_stock: input.min_stock,
        reorder_qty: input.reorder_qty,
        allow_fraction: input.allow_fraction,
        price_locked: input.price_locked,
        is_kit: input.is_kit,
        aisle: input.aisle?.trim() || null,
        shelf: input.shelf?.trim() || null,
        bin: input.bin?.trim() || null,
        preferred_supplier_id: input.preferred_supplier_id,
        active: input.active,
        search_text: '',
        created_by: activeLocalProfile(copy).id,
        created_at: now,
        updated_at: now,
      };
      copy.catalog.products.push(product);
      if (initStock !== 0) {
        copy.kardex.unshift({
          id: copy.counters.seq++,
          branch_id: product.branch_id,
          product_id: product.id,
          movement_type: 'initial',
          quantity: initStock,
          balance_before: 0,
          balance_after: initStock,
          unit_cost: product.cost,
          reference_type: 'product',
          reference_id: null,
          user_id: activeLocalProfile(copy).id,
          notes: 'Saldo inicial',
          created_at: now,
        });
      }
    }

    copy.catalog.presentations = copy.catalog.presentations.filter((pp) => pp.product_id !== product.id);
    input.presentations.forEach((pr, idx) => {
      if (!pr.name.trim() || pr.factor <= 0) return;
      copy.catalog.presentations.push({
        id: pr.id ?? uid(),
        product_id: product.id,
        name: pr.name.trim(),
        barcode: pr.barcode?.trim() || null,
        factor: pr.factor,
        price: pr.price,
        is_default: false,
        active: true,
        sort: idx + 1,
        created_at: now,
        unit_id: pr.unit_id ?? null,
        unit_qty: pr.unit_qty ?? null,
      });
    });

    copy.catalog.aliases = copy.catalog.aliases.filter((a) => a.product_id !== product.id);
    const seenAliases = new Set<string>();
    for (const rawAlias of input.aliases) {
      const norm = normalizeSearch(rawAlias);
      if (!norm || seenAliases.has(norm)) continue;
      seenAliases.add(norm);
      copy.catalog.aliases.push({
        id: uid(),
        product_id: product.id,
        alias: rawAlias.trim(),
        normalized: norm,
        created_at: now,
      });
    }

    copy.catalog.relations = copy.catalog.relations.filter((r) => r.product_id !== product.id);
    for (const rel of input.relations) {
      if (rel.related_id && rel.related_id !== product.id) {
        copy.catalog.relations.push({
          product_id: product.id,
          related_id: rel.related_id,
          relation: rel.relation,
        });
      }
    }

    const existingKit = copy.catalog.kits.find((k) => k.product_id === product.id);
    if (existingKit) {
      copy.catalog.kitItems = copy.catalog.kitItems.filter((ki) => ki.kit_id !== existingKit.id);
      copy.catalog.kits = copy.catalog.kits.filter((k) => k.id !== existingKit.id);
    }
    if (product.is_kit) {
      const kitRow: ProductKitRow = { id: uid(), product_id: product.id, notes: null, created_at: now };
      copy.catalog.kits.push(kitRow);
      for (const kc of input.kitComponents) {
        if (kc.component_id && kc.component_id !== product.id && kc.quantity > 0) {
          copy.catalog.kitItems.push({
            id: uid(),
            kit_id: kitRow.id,
            component_id: kc.component_id,
            quantity: kc.quantity,
          });
        }
      }
    }

    product.search_text = normalizeSearch(
      [
        product.name,
        product.sku,
        product.barcode,
        product.specs,
        ...input.aliases,
        ...input.presentations.map((p) => `${p.name} ${p.barcode ?? ''}`),
      ]
        .filter(Boolean)
        .join(' '),
    );

    await saveLocalState(copy);
    return structuredClone(product);
  }

  const basePayload = {
    branch_id: input.branch_id,
    sku: input.sku?.trim() || null,
    barcode: input.barcode?.trim() || null,
    name: cleanName,
    specs: input.specs?.trim() || null,
    description: input.description?.trim() || null,
    brand_id: input.brand_id,
    category_id: input.category_id,
    subcategory_id: input.subcategory_id,
    base_unit_id: input.base_unit_id,
    cost: input.cost,
    price: input.price,
    price2: input.price2 ?? 0,
    price3: input.price3 ?? 0,
    is_taxable: input.is_taxable,
    tax_rate: input.tax_rate,
    min_margin_pct: input.min_margin_pct,
    min_stock: input.min_stock,
    reorder_qty: input.reorder_qty,
    allow_fraction: input.allow_fraction,
    price_locked: input.price_locked,
    is_kit: input.is_kit,
    aisle: input.aisle?.trim() || null,
    shelf: input.shelf?.trim() || null,
    bin: input.bin?.trim() || null,
    preferred_supplier_id: input.preferred_supplier_id,
    active: input.active,
  };

  if (hasAuditSchema()) return saveProductAtomic(input, basePayload);

  let saved: ProductRow;
  if (input.id) {
    const { data, error } = await supabase.from('products').update(basePayload).eq('id', input.id).select('*').single();
    if (error) throw error;
    saved = data;
  } else {
    const { data, error } = await supabase
      .from('products')
      .insert({ ...basePayload, stock: input.is_kit ? 0 : round3(input.initial_stock ?? 0) })
      .select('*')
      .single();
    if (error) throw error;
    saved = data;
  }

  // Presentaciones: se actualizan por id en vez de borrar y volver a crear todas.
  // Antes el borrado fallaba en silencio si alguna ya se había vendido (sale_items la referencia),
  // así que las eliminadas nunca se quitaban y las demás se duplicaban.
  const validPres = input.presentations.filter((p) => p.name.trim() && p.factor > 0);
  const { data: existingPres, error: existingPresErr } = await supabase
    .from('product_presentations')
    .select('id')
    .eq('product_id', saved.id)
    .eq('active', true);
  if (existingPresErr) throw existingPresErr;
  const existingIds = new Set((existingPres ?? []).map((r) => r.id as string));
  const keptIds = new Set(validPres.map((p) => p.id).filter((id): id is string => !!id && existingIds.has(id)));

  // 1) Quitar las que el usuario eliminó. Si ya tienen ventas no se pueden borrar: se desactivan
  //    (y se libera su código de barras) para conservar el historial de ventas.
  for (const id of existingIds) {
    if (keptIds.has(id)) continue;
    const { error } = await supabase.from('product_presentations').delete().eq('id', id);
    if (error) {
      if (error.code !== '23503') throw error;
      const { error: offErr } = await supabase
        .from('product_presentations')
        .update({ active: false, barcode: null })
        .eq('id', id);
      if (offErr) throw offErr;
    }
  }

  // 2) Actualizar las existentes y crear las nuevas.
  const presRows = validPres.map((pr, idx) => ({
    id: pr.id && keptIds.has(pr.id) ? pr.id : undefined,
    row: {
      product_id: saved.id,
      name: pr.name.trim(),
      barcode: pr.barcode?.trim() || null,
      factor: pr.factor,
      price: pr.price,
      sort: idx + 1,
      unit_id: pr.unit_id ?? null,
      unit_qty: pr.unit_qty ?? null,
    },
  }));
  const withoutUnit = <T extends { unit_id: unknown; unit_qty: unknown }>({ unit_id: _u, unit_qty: _q, ...rest }: T) => rest;
  for (const { id, row } of presRows) {
    if (!id) continue;
    let { error } = await supabase.from('product_presentations').update(row).eq('id', id);
    if (error && isMissingPresentationUnitColumn(error)) {
      presentationUnitColumnsMissing = true;
      ({ error } = await supabase.from('product_presentations').update(withoutUnit(row)).eq('id', id));
    }
    if (error) throw error;
  }
  const newRows = presRows.filter((r) => !r.id).map((r) => r.row);
  if (newRows.length > 0) {
    let { error } = await supabase.from('product_presentations').insert(newRows);
    if (error && isMissingPresentationUnitColumn(error)) {
      // Falta supabase/presentaciones_unidad.sql: se guarda sin la unidad elegida (el factor base sí queda)
      presentationUnitColumnsMissing = true;
      ({ error } = await supabase.from('product_presentations').insert(newRows.map(withoutUnit)));
    }
    if (error) throw error;
  }

  await supabase.from('product_aliases').delete().eq('product_id', saved.id);
  const uniqueAliases = [...new Set(input.aliases.map((a) => a.trim()).filter(Boolean))];
  if (uniqueAliases.length > 0) {
    const { error } = await supabase
      .from('product_aliases')
      .insert(uniqueAliases.map((alias) => ({ product_id: saved.id, alias })));
    if (error) throw error;
  }

  await supabase.from('product_relations').delete().eq('product_id', saved.id);
  const validRels = input.relations.filter((r) => r.related_id && r.related_id !== saved.id);
  if (validRels.length > 0) {
    const { error } = await supabase
      .from('product_relations')
      .insert(validRels.map((r) => ({ product_id: saved.id, related_id: r.related_id, relation: r.relation })));
    if (error) throw error;
  }

  await supabase.from('product_kits').delete().eq('product_id', saved.id);
  if (saved.is_kit && input.kitComponents.length > 0) {
    const { data: kit, error: kErr } = await supabase
      .from('product_kits')
      .insert({ product_id: saved.id })
      .select('*')
      .single();
    if (kErr) throw kErr;
    const { error: kiErr } = await supabase.from('product_kit_items').insert(
      input.kitComponents
        .filter((c) => c.component_id !== saved.id && c.quantity > 0)
        .map((c) => ({ kit_id: kit.id, component_id: c.component_id, quantity: c.quantity })),
    );
    if (kiErr) throw kiErr;
  }

  return saved;
}

export async function registerPurchase(params: {
  supplier_id: string | null;
  invoice_number: string;
  invoice_date: string;
  cost_method: 'average' | 'last';
  update_cost?: boolean;
  tax_total: number;
  notes: string;
  /** Origen del pago: true = sale del efectivo de la caja abierta; false = fuera de caja (otros fondos). */
  paid_from_register?: boolean;
  session_id?: string | null;
  items: Array<{ product_id: string; unit_name: string; quantity: number; factor: number; unit_cost: number }>;
}): Promise<{
  purchase: PurchaseRow;
  margin_warnings: Array<{ product_id: string; name: string; price: number; new_cost: number; margin_pct: number; min_margin_pct: number }>;
}> {
  const shouldUpdateCost = params.update_cost !== false;
  if (useLocalEngine()) {
    const state = await getLocalState();
    const copy = structuredClone(state);
    const profile = assertLocalPerm(copy, 'purchases.manage');
    if (params.items.length === 0) throw new Error('La compra no tiene artículos');
    const fromRegister = params.paid_from_register === true;
    const paySession = fromRegister
      ? copy.sessions.find((s) => s.id === params.session_id && s.status === 'open')
      : undefined;
    if (fromRegister && !paySession) {
      throw new Error('La caja no está abierta: registre la compra como «fuera de caja» o abra la caja');
    }
    const now = new Date().toISOString();
    const purchaseId = uid();
    let subtotal = 0;
    const warnings: Array<{ product_id: string; name: string; price: number; new_cost: number; margin_pct: number; min_margin_pct: number }> = [];

    for (const item of params.items) {
      const prod = copy.catalog.products.find((p) => p.id === item.product_id);
      if (!prod) throw new Error('Producto no encontrado');
      if (prod.is_kit) throw new Error(`Los kits no se compran (${prod.name})`);
      if (item.quantity <= 0 || item.factor <= 0 || item.unit_cost < 0) throw new Error(`Datos inválidos en ${prod.name}`);
      const baseQty = round3(item.quantity * item.factor);
      const baseCost = Number((item.unit_cost / item.factor).toFixed(6));
      const lineTotal = round2(item.quantity * item.unit_cost);
      const prevStock = Math.max(0, prod.stock);
      const newCost = !shouldUpdateCost
        ? prod.cost
        : params.cost_method === 'last' || prevStock + baseQty === 0
          ? baseCost
          : Number(((prevStock * prod.cost + baseQty * baseCost) / (prevStock + baseQty)).toFixed(6));

      copy.purchaseItems.push({
        id: copy.counters.seq++,
        purchase_id: purchaseId,
        product_id: prod.id,
        unit_name: item.unit_name || 'Unidad',
        quantity: item.quantity,
        factor: item.factor,
        base_quantity: baseQty,
        unit_cost: item.unit_cost,
        base_unit_cost: baseCost,
        total: lineTotal,
        previous_cost: prod.cost,
        new_cost: newCost,
      });

      if (shouldUpdateCost) {
        prod.cost = newCost;
      }
      localMoveStock(
        copy,
        prod.id,
        baseQty,
        'purchase',
        'purchase',
        purchaseId,
        `${params.invoice_number} (${item.quantity} ${item.unit_name} x${item.factor})`,
        false,
      );

      if (prod.price > 0) {
        const marginPct = round2(((prod.price - newCost) / prod.price) * 100);
        if (marginPct < prod.min_margin_pct) {
          warnings.push({
            product_id: prod.id,
            name: prod.name,
            price: prod.price,
            new_cost: newCost,
            margin_pct: marginPct,
            min_margin_pct: prod.min_margin_pct,
          });
        }
      }
      subtotal = round2(subtotal + lineTotal);
    }

    const purchase: PurchaseRow = {
      id: purchaseId,
      branch_id: copy.branch.id,
      supplier_id: params.supplier_id,
      invoice_number: params.invoice_number || null,
      invoice_date: params.invoice_date,
      cost_method: params.cost_method,
      subtotal,
      tax_total: round2(params.tax_total),
      total: round2(subtotal + params.tax_total),
      notes: params.notes || null,
      user_id: profile.id,
      created_at: now,
      paid_from_register: fromRegister,
      session_id: paySession?.id ?? null,
      cash_movement_id: null,
    };
    if (paySession && purchase.total > 0) {
      const movId = copy.counters.seq++;
      copy.cashMovements.push({
        id: movId,
        session_id: paySession.id,
        branch_id: paySession.branch_id,
        register_id: paySession.register_id,
        movement_type: 'withdrawal',
        amount: -purchase.total,
        breakdown: [] as unknown as Json,
        reason: `Compra${purchase.invoice_number ? ` #${purchase.invoice_number}` : ''}`,
        sale_id: null,
        user_id: profile.id,
        created_at: now,
      });
      purchase.cash_movement_id = movId;
    }
    copy.purchases.unshift(purchase);
    pushLocalAudit(copy, 'purchases.create', 'purchases', purchase.id, {
      invoice: purchase.invoice_number,
      total: purchase.total,
      update_cost: shouldUpdateCost,
    });
    await saveLocalState(copy);
    return { purchase, margin_warnings: warnings };
  }

  const remotePayload = { ...params, update_cost: shouldUpdateCost, client_uuid: uid() };
  try {
    const { data, error } = await supabase.rpc('process_purchase', {
      p_payload: remotePayload as unknown as Json,
    });
    if (error) throw error;
    reportConnectivity(true);
    return data as unknown as {
      purchase: PurchaseRow;
      margin_warnings: Array<{ product_id: string; name: string; price: number; new_cost: number; margin_pct: number; min_margin_pct: number }>;
    };
  } catch (err) {
    handleRemoteFailure(err);
  }

  // Modo local: se suma el stock en la copia local y la compra se encola (el RPC asigna el id real).
  const ctx = await readSnap<AppContextData>(SNAP.context, 'cached_context');
  const cat = await readCatalogSnapshot();
  if (cat) {
    for (const it of params.items) {
      const prod = cat.products.find((p) => p.id === it.product_id);
      if (prod) prod.stock = round6(prod.stock + it.quantity * (it.factor || 1));
    }
    await writeCatalogSnapshot(cat);
  }
  const subtotal = round2(params.items.reduce((a, it) => a + round2(it.quantity * it.unit_cost), 0));
  const tempId = `offline-${uid()}`;
  await enqueueSync({
    entity: 'purchase',
    action: 'create',
    tempLocalId: tempId,
    payload: remotePayload as unknown as Record<string, unknown>,
    label: `Compra ${params.invoice_number ? `#${params.invoice_number} ` : ''}· ${money(subtotal + params.tax_total)}`,
  });
  return {
    purchase: {
      id: tempId,
      branch_id: ctx?.branch.id ?? '',
      supplier_id: params.supplier_id,
      invoice_number: params.invoice_number || null,
      invoice_date: params.invoice_date,
      cost_method: params.cost_method,
      subtotal,
      tax_total: round2(params.tax_total),
      total: round2(subtotal + params.tax_total),
      notes: params.notes || null,
      user_id: ctx?.profile.id ?? '',
      created_at: new Date().toISOString(),
      paid_from_register: params.paid_from_register === true,
      session_id: params.paid_from_register ? (params.session_id ?? null) : null,
      cash_movement_id: null,
    },
    margin_warnings: [],
  };
}

export async function fetchPurchases(): Promise<PurchaseRow[]> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    return structuredClone(state.purchases);
  }
  const { data, error } = await supabase.from('purchases').select('*').order('created_at', { ascending: false }).limit(150);
  if (error) throw error;
  return data ?? [];
}

export async function fetchPurchasesBundle(limit = 200): Promise<{ purchases: PurchaseRow[]; items: PurchaseItemRow[] }> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    const purchases = structuredClone(state.purchases.slice(0, limit));
    const idSet = new Set(purchases.map((p) => p.id));
    const items = structuredClone(state.purchaseItems.filter((i) => idSet.has(i.purchase_id)));
    return { purchases, items };
  }
  const { data: purchasesData, error: pErr } = await supabase
    .from('purchases')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (pErr) throw pErr;
  const purchases = purchasesData ?? [];
  if (purchases.length === 0) return { purchases: [], items: [] };
  const ids = purchases.map((p) => p.id);
  const { data: itemsData, error: iErr } = await supabase.from('purchase_items').select('*').in('purchase_id', ids);
  if (iErr) throw iErr;
  return { purchases, items: itemsData ?? [] };
}

/* ------------------------------------------------------------------ */
/* Editar / eliminar compras (solo administrador)                      */
/* ------------------------------------------------------------------ */

export interface PurchaseStockImpact {
  product_id: string;
  name: string;
  /** Eliminar: cantidad comprada en base. */
  purchased?: number;
  /** Eliminar: cantidad realmente descontada del stock. */
  removed?: number;
  stock_after?: number;
  is_new?: boolean;
  /** Editar: cantidades base anterior/nueva y movimiento aplicado. */
  old_qty?: number;
  new_qty?: number;
  stock_delta?: number;
  /** true si no se pudo descontar todo porque el stock habría quedado negativo (se dejó en 0). */
  clamped: boolean;
}

export interface PurchaseEditPayload {
  supplier_id: string | null;
  invoice_number: string;
  invoice_date: string;
  tax_total: number;
  notes: string;
  update_cost: boolean;
  /** Origen del pago: true = efectivo de caja; false = fuera de caja. */
  paid_from_register: boolean;
  /** Turno abierto donde se registra la salida si la compra pasa de «fuera de caja» a «caja». */
  session_id: string | null;
  reason: string;
  items: Array<{ product_id: string; unit_name: string; quantity: number; factor: number; unit_cost: number }>;
}

/** Producto sin movimientos de stock ni compras antes de esta compra (se creó con ella). */
function localIsNewInPurchase(state: LocalStoreState, productId: string, purchase: PurchaseRow): boolean {
  const hasPriorKardex = state.kardex.some(
    (k) => k.product_id === productId && k.quantity !== 0 && k.reference_id !== purchase.id && k.created_at < purchase.created_at,
  );
  if (hasPriorKardex) return false;
  const priorIds = new Set(state.purchases.filter((p) => p.id !== purchase.id && p.created_at < purchase.created_at).map((p) => p.id));
  return !state.purchaseItems.some((i) => i.product_id === productId && priorIds.has(i.purchase_id));
}

function localHasLaterPurchase(state: LocalStoreState, productId: string, purchase: PurchaseRow): boolean {
  const laterIds = new Set(state.purchases.filter((p) => p.id !== purchase.id && p.created_at > purchase.created_at).map((p) => p.id));
  return state.purchaseItems.some((i) => i.product_id === productId && laterIds.has(i.purchase_id));
}

/** Movimiento de caja por eliminar/corregir una compra pagada desde caja (solo si ese turno sigue abierto). */
function localPurchaseCashMove(
  state: LocalStoreState,
  purchase: PurchaseRow,
  amount: number,
  reason: string,
  sessionId: string | null | undefined = purchase.paid_from_register ? purchase.session_id : null,
): number | null {
  if (!sessionId || amount === 0) return null;
  const session = state.sessions.find((x) => x.id === sessionId && x.status === 'open');
  if (!session) return null;
  const id = state.counters.seq++;
  state.cashMovements.push({
    id,
    session_id: session.id,
    branch_id: session.branch_id,
    register_id: session.register_id,
    movement_type: amount > 0 ? 'deposit' : 'withdrawal',
    amount: round2(amount),
    breakdown: [] as unknown as Json,
    reason: `${reason}${purchase.invoice_number ? ` #${purchase.invoice_number}` : ''}`,
    sale_id: null,
    user_id: activeLocalProfile(state).id,
    created_at: new Date().toISOString(),
  });
  return id;
}

function groupPurchaseItems(items: PurchaseItemRow[]) {
  const map = new Map<string, { qty: number; prevCost: number; newCost: number }>();
  for (const it of [...items].sort((a, b) => a.id - b.id)) {
    const cur = map.get(it.product_id);
    if (cur) {
      cur.qty = round3(cur.qty + it.base_quantity);
      cur.newCost = it.new_cost;
    } else {
      map.set(it.product_id, { qty: it.base_quantity, prevCost: it.previous_cost, newCost: it.new_cost });
    }
  }
  return map;
}

/**
 * Elimina una compra: descuenta del stock lo que ingresó (sin bajar de 0) y deja en 0 los productos
 * que se crearon con esa compra. Revierte el costo si esta compra fue la última en cambiarlo.
 */
export async function deletePurchase(
  purchaseId: string,
  reason: string,
): Promise<{ products: PurchaseStockImpact[]; paid_from_register: boolean; cash_returned: boolean }> {
  const cleanReason = reason.trim();
  if (!cleanReason) throw new Error('Indique el motivo de la eliminación');
  if (purchaseId.startsWith('offline-')) throw new Error('Esta compra aún no se ha sincronizado; espere a que suba al servidor.');
  if (useLocalEngine()) {
    const state = await getLocalState();
    const copy = structuredClone(state);
    if (copy.activeRole !== 'admin') throw new Error('Solo el administrador puede eliminar compras');
    const purchase = copy.purchases.find((p) => p.id === purchaseId);
    if (!purchase) throw new Error('Compra no encontrada');
    const items = copy.purchaseItems.filter((i) => i.purchase_id === purchaseId);
    const note = `Compra eliminada ${purchase.invoice_number || 's/n'}: ${cleanReason}`;
    const products: PurchaseStockImpact[] = [];
    for (const [productId, g] of groupPurchaseItems(items)) {
      const prod = copy.catalog.products.find((p) => p.id === productId);
      if (!prod) continue;
      const isNew = localIsNewInPurchase(copy, productId, purchase);
      const target = isNew ? 0 : Math.max(round3(prod.stock - g.qty), Math.min(prod.stock, 0));
      const delta = round3(target - prod.stock);
      if (delta !== 0) localMoveStock(copy, productId, delta, 'purchase', 'purchase_void', purchaseId, note, false);
      if (!isNew && g.prevCost !== g.newCost && prod.cost === g.newCost && !localHasLaterPurchase(copy, productId, purchase)) {
        prod.cost = g.prevCost;
      }
      products.push({
        product_id: productId,
        name: prod.name,
        purchased: g.qty,
        removed: -delta,
        stock_after: prod.stock,
        is_new: isNew,
        clamped: !isNew && -delta < g.qty,
      });
    }
    const cashReturned = purchase.total > 0 && localPurchaseCashMove(copy, purchase, purchase.total, 'Compra eliminada') !== null;
    copy.purchases = copy.purchases.filter((p) => p.id !== purchaseId);
    copy.purchaseItems = copy.purchaseItems.filter((i) => i.purchase_id !== purchaseId);
    pushLocalAudit(copy, 'purchases.delete', 'purchases', purchaseId, {
      invoice: purchase.invoice_number,
      invoice_date: purchase.invoice_date,
      supplier_id: purchase.supplier_id,
      total: purchase.total,
      paid_from_register: Boolean(purchase.paid_from_register),
      cash_returned: cashReturned,
      reason: cleanReason,
      items: items as unknown as Json,
      stock: products as unknown as Json,
    });
    await saveLocalState(copy);
    return { products, paid_from_register: Boolean(purchase.paid_from_register), cash_returned: cashReturned };
  }
  const { data, error } = await supabase.rpc('delete_purchase', { p_purchase_id: purchaseId, p_reason: cleanReason });
  if (error) throw error;
  const res = data as unknown as { products?: PurchaseStockImpact[]; paid_from_register?: boolean; cash_returned?: boolean };
  return {
    products: res?.products ?? [],
    paid_from_register: Boolean(res?.paid_from_register),
    cash_returned: Boolean(res?.cash_returned),
  };
}

/** Corrige una compra: encabezado y renglones. La diferencia de cantidades se refleja en el stock y el costo. */
export async function updatePurchase(
  purchaseId: string,
  payload: PurchaseEditPayload,
): Promise<{
  purchase: PurchaseRow;
  items: PurchaseItemRow[];
  products: PurchaseStockImpact[];
  paid_from_register: boolean;
  /** Efecto neto en la caja: + depósito / − salida (0 si no se movió). */
  cash_amount: number;
  /** Había que mover la caja pero el turno donde se pagó ya está cerrado. */
  cash_skipped: boolean;
}> {
  const reason = payload.reason.trim();
  if (!reason) throw new Error('Indique el motivo de la corrección');
  if (payload.items.length === 0) throw new Error('La compra debe tener al menos un artículo (para quitarla completa use Eliminar compra)');
  if (purchaseId.startsWith('offline-')) throw new Error('Esta compra aún no se ha sincronizado; espere a que suba al servidor.');
  if (useLocalEngine()) {
    const state = await getLocalState();
    const copy = structuredClone(state);
    if (copy.activeRole !== 'admin') throw new Error('Solo el administrador puede editar compras');
    const purchase = copy.purchases.find((p) => p.id === purchaseId);
    if (!purchase) throw new Error('Compra no encontrada');
    for (const it of payload.items) {
      const prod = copy.catalog.products.find((p) => p.id === it.product_id);
      if (!prod) throw new Error('Producto no encontrado');
      if (prod.is_kit) throw new Error(`Los kits no se compran (${prod.name})`);
      if (!(it.quantity > 0) || !(it.factor > 0) || !(it.unit_cost >= 0)) throw new Error(`Datos inválidos en la línea de ${prod.name}`);
    }
    const wasReg = Boolean(purchase.paid_from_register);
    const nowReg = payload.paid_from_register;
    if (nowReg && !wasReg && !copy.sessions.some((x) => x.id === payload.session_id && x.status === 'open')) {
      throw new Error('La caja no está abierta: deje la compra como «fuera de caja» o abra la caja');
    }
    const before = structuredClone(purchase);
    const oldItems = copy.purchaseItems.filter((i) => i.purchase_id === purchaseId);
    const oldGroups = groupPurchaseItems(oldItems);
    const newQty = new Map<string, number>();
    for (const it of payload.items) newQty.set(it.product_id, round3((newQty.get(it.product_id) ?? 0) + it.quantity * it.factor));
    const note = `Compra corregida ${payload.invoice_number || purchase.invoice_number || 's/n'}: ${reason}`;
    const run = new Map<string, { applyCost: boolean; cost: number; stock: number }>();
    const products: PurchaseStockImpact[] = [];
    for (const productId of new Set([...oldGroups.keys(), ...newQty.keys()])) {
      const prod = copy.catalog.products.find((p) => p.id === productId);
      if (!prod) continue;
      const old = oldGroups.get(productId);
      const oldQ = old?.qty ?? 0;
      const newQ = newQty.get(productId) ?? 0;
      const wanted = round3(newQ - oldQ);
      let delta = wanted;
      if (delta < 0) delta = round3(Math.max(prod.stock + delta, Math.min(prod.stock, 0)) - prod.stock);
      if (delta !== 0) localMoveStock(copy, productId, delta, 'purchase', 'purchase_edit', purchaseId, note, false);
      const applyCost =
        payload.update_cost && !localHasLaterPurchase(copy, productId, purchase) && (oldQ === 0 || prod.cost === old?.newCost);
      run.set(productId, {
        applyCost,
        cost: old ? old.prevCost : prod.cost,
        stock: Math.max(round3(prod.stock - newQ), 0),
      });
      if (newQ === 0 && applyCost && old && old.prevCost !== old.newCost) prod.cost = old.prevCost;
      if (oldQ !== newQ) {
        products.push({
          product_id: productId,
          name: prod.name,
          old_qty: oldQ,
          new_qty: newQ,
          stock_delta: delta,
          clamped: wanted < 0 && delta > wanted,
        });
      }
    }
    copy.purchaseItems = copy.purchaseItems.filter((i) => i.purchase_id !== purchaseId);
    let subtotal = 0;
    for (const it of payload.items) {
      const prod = copy.catalog.products.find((p) => p.id === it.product_id)!;
      const r = run.get(it.product_id)!;
      const baseQty = round3(it.quantity * it.factor);
      const baseCost = Number((it.unit_cost / it.factor).toFixed(6));
      const lineTotal = round2(it.quantity * it.unit_cost);
      const newCost = !r.applyCost
        ? prod.cost
        : purchase.cost_method === 'last' || r.stock + baseQty === 0
          ? baseCost
          : Number(((r.stock * r.cost + baseQty * baseCost) / (r.stock + baseQty)).toFixed(6));
      copy.purchaseItems.push({
        id: copy.counters.seq++,
        purchase_id: purchaseId,
        product_id: it.product_id,
        unit_name: it.unit_name || 'Unidad',
        quantity: it.quantity,
        factor: it.factor,
        base_quantity: baseQty,
        unit_cost: it.unit_cost,
        base_unit_cost: baseCost,
        total: lineTotal,
        previous_cost: r.cost,
        new_cost: newCost,
      });
      if (r.applyCost) prod.cost = newCost;
      r.cost = newCost;
      r.stock = round3(r.stock + baseQty);
      subtotal = round2(subtotal + lineTotal);
    }
    purchase.supplier_id = payload.supplier_id || null;
    purchase.invoice_number = payload.invoice_number.trim() || null;
    purchase.invoice_date = payload.invoice_date || purchase.invoice_date;
    purchase.tax_total = round2(payload.tax_total);
    purchase.notes = payload.notes.trim() || null;
    purchase.subtotal = subtotal;
    purchase.total = round2(subtotal + purchase.tax_total);
    const cashDiff = round2(purchase.total - before.total);
    let cashAmount = 0;
    let cashSkipped = false;
    if (wasReg && nowReg) {
      if (cashDiff !== 0) {
        if (localPurchaseCashMove(copy, purchase, -cashDiff, 'Corrección de compra') !== null) cashAmount = -cashDiff;
        else cashSkipped = true;
      }
    } else if (nowReg && !wasReg) {
      const movId = purchase.total > 0 ? localPurchaseCashMove(copy, purchase, -purchase.total, 'Compra pagada desde caja', payload.session_id) : null;
      if (movId !== null) cashAmount = -purchase.total;
      purchase.paid_from_register = true;
      purchase.session_id = payload.session_id;
      purchase.cash_movement_id = movId;
    } else if (wasReg && !nowReg) {
      if (before.total > 0) {
        if (localPurchaseCashMove(copy, purchase, before.total, 'Compra pasada a fuera de caja') !== null) cashAmount = before.total;
        else cashSkipped = true;
      }
      purchase.paid_from_register = false;
      purchase.session_id = null;
      purchase.cash_movement_id = null;
    }
    pushLocalAudit(copy, 'purchases.update', 'purchases', purchaseId, {
      paid_from_register_before: wasReg,
      paid_from_register_after: nowReg,
      cash_amount: cashAmount,
      cash_skipped: cashSkipped,
      invoice: purchase.invoice_number,
      reason,
      before: before as unknown as Json,
      old_items: oldItems as unknown as Json,
      after: purchase as unknown as Json,
      stock: products as unknown as Json,
    });
    await saveLocalState(copy);
    return {
      purchase: structuredClone(purchase),
      items: structuredClone(copy.purchaseItems.filter((i) => i.purchase_id === purchaseId)),
      products,
      paid_from_register: nowReg,
      cash_amount: cashAmount,
      cash_skipped: cashSkipped,
    };
  }
  const { data, error } = await supabase.rpc('update_purchase', {
    p_purchase_id: purchaseId,
    p_payload: { ...payload, reason } as unknown as Json,
  });
  if (error) throw error;
  const res = data as unknown as {
    purchase: PurchaseRow;
    items: PurchaseItemRow[];
    products?: PurchaseStockImpact[];
    paid_from_register?: boolean;
    cash_amount?: number;
    cash_skipped?: boolean;
  };
  return {
    purchase: res.purchase,
    items: res.items ?? [],
    products: res.products ?? [],
    paid_from_register: Boolean(res.paid_from_register),
    cash_amount: Number(res.cash_amount ?? 0),
    cash_skipped: Boolean(res.cash_skipped),
  };
}

/* ------------------------------------------------------------------ */
/* Equivalencias de productos por proveedor (importación de facturas)  */
/* ------------------------------------------------------------------ */

/** Normaliza un código o descripción de proveedor para compararlo (sin tildes, minúsculas, espacios simples). */
export function normalizeSupplierText(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9./"-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Clave de equivalencia: el código del proveedor si existe; si no, su descripción. */
export function supplierMatchKey(code: string | null | undefined, description: string | null | undefined): string {
  const c = normalizeSupplierText(code);
  if (c) return `c:${c}`;
  const d = normalizeSupplierText(description);
  return d ? `d:${d}` : '';
}

export async function fetchSupplierProductCodes(supplierId: string): Promise<SupplierProductCodeRow[]> {
  if (!supplierId) return [];
  if (useLocalEngine()) {
    const state = await getLocalState();
    return structuredClone((state.supplierCodes ?? []).filter((r) => r.supplier_id === supplierId));
  }
  const { data, error } = await supabase.from('supplier_product_codes').select('*').eq('supplier_id', supplierId);
  if (error) throw error;
  return data ?? [];
}

export interface SupplierProductCodeInput {
  supplier_id: string;
  product_id: string;
  supplier_code: string | null;
  supplier_description: string | null;
  unit_name: string | null;
  factor: number;
  last_cost: number | null;
}

/** Guarda (o actualiza) las equivalencias proveedor → producto. Una por proveedor y clave. */
export async function saveSupplierProductCodes(entries: SupplierProductCodeInput[]): Promise<void> {
  const now = new Date().toISOString();
  const rows = new Map<string, SupplierProductCodeInput & { match_key: string }>();
  for (const e of entries) {
    const match_key = supplierMatchKey(e.supplier_code, e.supplier_description);
    if (!e.supplier_id || !e.product_id || !match_key) continue;
    rows.set(`${e.supplier_id}|${match_key}`, { ...e, match_key, factor: e.factor > 0 ? e.factor : 1 });
  }
  if (rows.size === 0) return;

  if (useLocalEngine()) {
    const state = await getLocalState();
    const copy = structuredClone(state);
    if (!localHasPerm(copy, 'purchases.manage') && !localHasPerm(copy, 'catalog.edit')) {
      throw new Error('Permiso requerido para compras');
    }
    const list = copy.supplierCodes ?? [];
    for (const r of rows.values()) {
      const existing = list.find((x) => x.supplier_id === r.supplier_id && x.match_key === r.match_key);
      if (existing) {
        Object.assign(existing, { ...r, updated_at: now });
      } else {
        list.push({ id: uid(), ...r, created_at: now, updated_at: now });
      }
    }
    copy.supplierCodes = list;
    await saveLocalState(copy);
    return;
  }

  const { error } = await supabase
    .from('supplier_product_codes')
    .upsert(
      [...rows.values()].map((r) => ({ ...r, updated_at: now })),
      { onConflict: 'supplier_id,match_key' },
    );
  if (error) throw error;
}

export async function saveSupplier(input: Partial<SupplierRow> & { name: string }): Promise<SupplierRow> {
  if (!input.name.trim()) throw new Error('Nombre de proveedor obligatorio');
  if (useLocalEngine()) {
    const state = await getLocalState();
    if (!localHasPerm(state, 'purchases.manage') && !localHasPerm(state, 'catalog.edit')) {
      throw new Error('Permiso requerido para proveedores');
    }
    if (input.id) {
      const existing = state.catalog.suppliers.find((s) => s.id === input.id);
      if (!existing) throw new Error('Proveedor no encontrado');
      Object.assign(existing, {
        name: input.name.trim(),
        tax_id: input.tax_id?.trim() || null,
        phone: input.phone?.trim() || null,
        email: input.email?.trim() || null,
        contact_name: input.contact_name?.trim() || null,
        address: input.address?.trim() || null,
        active: input.active ?? true,
      });
      pushLocalAudit(state, 'supplier.update', 'suppliers', existing.id, { name: existing.name });
      await saveLocalState(state);
      return structuredClone(existing);
    }
    const sup: SupplierRow = {
      id: uid(),
      name: input.name.trim(),
      tax_id: input.tax_id?.trim() || null,
      phone: input.phone?.trim() || null,
      email: input.email?.trim() || null,
      contact_name: input.contact_name?.trim() || null,
      address: input.address?.trim() || null,
      active: input.active ?? true,
      created_at: new Date().toISOString(),
    };
    state.catalog.suppliers.push(sup);
    pushLocalAudit(state, 'supplier.create', 'suppliers', sup.id, { name: sup.name });
    await saveLocalState(state);
    return structuredClone(sup);
  }

  const payload = {
    name: input.name.trim(),
    tax_id: input.tax_id?.trim() || null,
    phone: input.phone?.trim() || null,
    email: input.email?.trim() || null,
    contact_name: input.contact_name?.trim() || null,
    address: input.address?.trim() || null,
    active: input.active ?? true,
  };
  if (input.id) {
    const { data, error } = await supabase.from('suppliers').update(payload).eq('id', input.id).select('*').single();
    if (error) throw error;
    return data;
  }
  const { data, error } = await supabase.from('suppliers').insert(payload).select('*').single();
  if (error) throw error;
  return data;
}

export async function deleteSupplier(supplierId: string): Promise<'deleted' | 'deactivated'> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    if (!localHasPerm(state, 'purchases.manage') && !localHasPerm(state, 'catalog.edit')) {
      throw new Error('Permiso requerido para proveedores');
    }
    const sup = state.catalog.suppliers.find((s) => s.id === supplierId);
    if (!sup) throw new Error('Proveedor no encontrado');
    const hasRefs =
      state.purchases.some((p) => p.supplier_id === supplierId) ||
      state.catalog.products.some((p) => p.preferred_supplier_id === supplierId);
    if (hasRefs) {
      sup.active = false;
      pushLocalAudit(state, 'supplier.deactivate', 'suppliers', supplierId, { name: sup.name });
      await saveLocalState(state);
      return 'deactivated';
    }
    state.catalog.suppliers = state.catalog.suppliers.filter((s) => s.id !== supplierId);
    pushLocalAudit(state, 'supplier.delete', 'suppliers', supplierId, { name: sup.name });
    await saveLocalState(state);
    return 'deleted';
  }

  const { data, error } = await supabase.rpc('delete_supplier', { p_supplier_id: supplierId });
  if (!error) {
    return data === 'deactivated' ? 'deactivated' : 'deleted';
  }

  // Respaldo compatible si la función RPC aún no ha sido aplicada en Supabase
  const [purCount, prodCount] = await Promise.all([
    supabase.from('purchases').select('id', { count: 'exact', head: true }).eq('supplier_id', supplierId),
    supabase.from('products').select('id', { count: 'exact', head: true }).eq('preferred_supplier_id', supplierId),
  ]);
  if ((purCount.count ?? 0) > 0 || (prodCount.count ?? 0) > 0) {
    const { error: uErr } = await supabase.from('suppliers').update({ active: false }).eq('id', supplierId);
    if (uErr) throw uErr;
    return 'deactivated';
  }
  const { error: dErr } = await supabase.from('suppliers').delete().eq('id', supplierId);
  if (dErr) throw dErr;
  return 'deleted';
}

export async function fetchKardex(productId?: string, limit = 150): Promise<KardexMovementRow[]> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    const filtered = productId ? state.kardex.filter((k) => k.product_id === productId) : state.kardex;
    return structuredClone(filtered.slice(0, limit));
  }
  let query = readCosts('kardex_movements').select('*').order('created_at', { ascending: false }).limit(limit);
  if (productId) query = query.eq('product_id', productId);
  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}

export async function adjustInventoryStock(
  productId: string,
  delta: number,
  type: 'adjustment_in' | 'adjustment_out' | 'shrinkage',
  reason: string,
): Promise<KardexMovementRow> {
  if (!reason.trim()) throw new Error('El motivo del ajuste es obligatorio');
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'inventory.adjust');
    const signed = type === 'adjustment_in' ? Math.abs(delta) : -Math.abs(delta);
    if (signed === 0) throw new Error('El ajuste no puede ser cero');
    const mov = localMoveStock(state, productId, signed, type, 'adjustment', null, reason.trim(), false);
    pushLocalAudit(state, 'inventory.adjust', 'products', productId, { delta: signed, type, reason: reason.trim() });
    await saveLocalState(state);
    return mov;
  }
  const signed = type === 'adjustment_in' ? Math.abs(delta) : -Math.abs(delta);
  const { data, error } = await supabase.rpc('adjust_inventory', {
    p_product_id: productId,
    p_delta: signed,
    p_type: type,
    p_reason: reason.trim(),
  });
  if (error) throw error;
  return data;
}

/** Conteo rápido de un producto: ajusta la existencia a lo contado, comparando contra el stock actual del servidor. */
export async function setCountedStock(productId: string, counted: number): Promise<{ before: number; after: number }> {
  if (!Number.isFinite(counted) || counted < 0) throw new Error('Escriba una cantidad contada válida');
  let before: number;
  if (useLocalEngine()) {
    const prod = (await getLocalState()).catalog.products.find((p) => p.id === productId);
    if (!prod) throw new Error('Producto no encontrado');
    before = prod.stock;
  } else {
    const { data, error } = await supabase.from('products').select('stock').eq('id', productId).single();
    if (error) throw error;
    before = data.stock;
  }
  const after = round3(counted);
  const delta = round3(after - before);
  if (delta !== 0) {
    await adjustInventoryStock(
      productId,
      delta,
      delta > 0 ? 'adjustment_in' : 'adjustment_out',
      `Conteo con celular: sistema ${round3(before)}, contado ${after}`,
    );
  }
  return { before, after };
}

export async function fetchReorderList(): Promise<ReorderRow[]> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    return state.catalog.products
      .filter((p) => p.active && !p.is_kit && p.min_stock > 0 && p.stock <= p.min_stock)
      .map((p) => {
        const sup = state.catalog.suppliers.find((s) => s.id === p.preferred_supplier_id);
        const unit = state.catalog.units.find((u) => u.id === p.base_unit_id);
        return {
          product_id: p.id,
          name: p.name,
          sku: p.sku,
          stock: p.stock,
          min_stock: p.min_stock,
          reorder_qty: p.reorder_qty,
          cost: p.cost,
          suggested_qty: Math.max(p.reorder_qty, round3(p.min_stock - p.stock)),
          supplier_id: p.preferred_supplier_id,
          supplier_name: sup?.name ?? null,
          unit: unit?.abbreviation ?? null,
          branch_id: p.branch_id,
        };
      });
  }
  const { data, error } = await supabase.from('v_reorder_list').select('*').order('supplier_name');
  if (error) throw error;
  return data ?? [];
}

export async function createInventoryCount(
  branchId: string,
  name: string,
  notes: string,
  productIds: string[],
): Promise<{ count: InventoryCountRow; items: InventoryCountItemRow[] }> {
  if (!name.trim()) throw new Error('Indique un nombre para el conteo');
  if (useLocalEngine()) {
    const state = await getLocalState();
    const profile = assertLocalPerm(state, 'inventory.count');
    const count: InventoryCountRow = {
      id: uid(),
      branch_id: branchId,
      name: name.trim(),
      status: 'open',
      notes: notes.trim() || null,
      created_by: profile.id,
      created_at: new Date().toISOString(),
      applied_by: null,
      applied_at: null,
    };
    const targets = state.catalog.products.filter((p) => p.active && !p.is_kit && (productIds.length === 0 || productIds.includes(p.id)));
    const items: InventoryCountItemRow[] = targets.map((p) => ({
      id: state.counters.seq++,
      count_id: count.id,
      product_id: p.id,
      expected: p.stock,
      counted: null,
      reason: null,
    }));
    state.counts.unshift(count);
    state.countItems.push(...items);
    await saveLocalState(state);
    return { count, items };
  }

  const { data: count, error } = await supabase
    .from('inventory_counts')
    .insert({ branch_id: branchId, name: name.trim(), notes: notes.trim() || null })
    .select('*')
    .single();
  if (error) throw error;

  const { data: prods, error: pErr } = await fetchAllPages((a, b) => {
    let prodQuery = supabase.from('products').select('id, stock').eq('active', true).eq('is_kit', false);
    if (productIds.length > 0) prodQuery = prodQuery.in('id', productIds);
    return prodQuery.order('id').range(a, b);
  });
  if (pErr) throw pErr;

  const { data: items, error: iErr } = await supabase
    .from('inventory_count_items')
    .insert((prods ?? []).map((p) => ({ count_id: count.id, product_id: p.id, expected: p.stock })))
    .select('*');
  if (iErr) throw iErr;
  return { count, items: items ?? [] };
}

export async function fetchInventoryCounts(): Promise<{ counts: InventoryCountRow[]; items: InventoryCountItemRow[] }> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    return { counts: structuredClone(state.counts), items: structuredClone(state.countItems) };
  }
  const counts = await supabase.from('inventory_counts').select('*').order('created_at', { ascending: false }).limit(25);
  if (counts.error) throw counts.error;
  const countIds = (counts.data ?? []).map((c) => c.id);
  const items = await fetchAllPages<InventoryCountItemRow>((a, b) =>
    supabase.from('inventory_count_items').select('*').in('count_id', countIds).order('id').range(a, b),
  );
  if (items.error) throw items.error;
  return { counts: counts.data ?? [], items: items.data ?? [] };
}

export async function updateCountItem(itemId: number, counted: number | null, reason: string | null): Promise<void> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'inventory.count');
    const row = state.countItems.find((i) => i.id === itemId);
    if (!row) throw new Error('Ítem no encontrado');
    // El ajuste se calcula contra el stock del momento en que se contó, no el de cuando se aplica.
    if (counted !== row.counted && counted !== null) {
      row.expected = state.catalog.products.find((p) => p.id === row.product_id)?.stock ?? row.expected;
    }
    row.counted = counted;
    row.reason = reason;
    await saveLocalState(state);
    return;
  }
  const { error } = await supabase.from('inventory_count_items').update({ counted, reason }).eq('id', itemId);
  if (error) throw error;
}

export async function applyInventoryCount(countId: string): Promise<number> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    const copy = structuredClone(state);
    const profile = assertLocalPerm(copy, 'inventory.adjust');
    const count = copy.counts.find((c) => c.id === countId);
    if (!count || count.status !== 'open') throw new Error('Conteo no disponible');
    let adjusted = 0;
    for (const item of copy.countItems.filter((i) => i.count_id === countId && i.counted !== null)) {
      const prod = copy.catalog.products.find((p) => p.id === item.product_id);
      if (!prod) continue;
      const diff = round3((item.counted ?? 0) - item.expected);
      if (diff === 0) continue;
      const reason = item.reason?.trim() || count.notes?.trim() || '';
      if (!reason) throw new Error(`Falta motivo del ajuste para "${prod.name}"`);
      localMoveStock(copy, prod.id, diff, 'count', 'inventory_count', countId, reason, false);
      adjusted++;
    }
    count.status = 'applied';
    count.applied_by = profile.id;
    count.applied_at = new Date().toISOString();
    pushLocalAudit(copy, 'inventory.count_applied', 'inventory_counts', countId, { name: count.name, adjusted });
    await saveLocalState(copy);
    return adjusted;
  }
  const { data, error } = await supabase.rpc('apply_inventory_count', { p_count_id: countId });
  if (error) throw error;
  return (data as unknown as { adjusted: number }).adjusted;
}

export async function saveCustomer(
  branchId: string,
  input: Partial<CustomerRow> & { name: string },
): Promise<CustomerRow> {
  if (!input.name.trim()) throw new Error('Nombre del cliente obligatorio');
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'customers.manage');
    if (input.id) {
      const existing = state.customers.find((c) => c.id === input.id);
      if (!existing) throw new Error('Cliente no encontrado');
      const limitChanged =
        (input.credit_limit !== undefined && input.credit_limit !== existing.credit_limit) ||
        (input.credit_days !== undefined && input.credit_days !== existing.credit_days);
      if (limitChanged) {
        assertLocalPerm(state, 'customers.credit');
        pushLocalAudit(state, 'customer.credit_change', 'customers', existing.id, {
          name: input.name,
          old_limit: existing.credit_limit,
          new_limit: input.credit_limit,
        });
      }
      Object.assign(existing, {
        name: input.name.trim(),
        tax_id: input.tax_id?.trim() || null,
        phone: input.phone?.trim() || null,
        email: input.email?.trim() || null,
        address: input.address?.trim() || null,
        credit_limit: input.credit_limit ?? existing.credit_limit,
        credit_days: input.credit_days ?? existing.credit_days,
        notes: input.notes?.trim() || null,
        active: input.active ?? true,
      });
      await saveLocalState(state);
      return structuredClone(existing);
    }

    if ((input.credit_limit ?? 0) > 0 || (input.credit_days ?? 0) > 0) {
      assertLocalPerm(state, 'customers.credit');
    }
    const cust: CustomerRow = {
      id: uid(),
      branch_id: branchId,
      name: input.name.trim(),
      tax_id: input.tax_id?.trim() || null,
      phone: input.phone?.trim() || null,
      email: input.email?.trim() || null,
      address: input.address?.trim() || null,
      credit_limit: input.credit_limit ?? 0,
      credit_days: input.credit_days ?? 0,
      balance: 0,
      store_credit: 0,
      notes: input.notes?.trim() || null,
      active: true,
      created_at: new Date().toISOString(),
    };
    state.customers.push(cust);
    await saveLocalState(state);
    return structuredClone(cust);
  }

  const payload = {
    branch_id: branchId,
    name: input.name.trim(),
    tax_id: input.tax_id?.trim() || null,
    phone: input.phone?.trim() || null,
    email: input.email?.trim() || null,
    address: input.address?.trim() || null,
    credit_limit: input.credit_limit ?? 0,
    credit_days: input.credit_days ?? 0,
    notes: input.notes?.trim() || null,
    active: input.active ?? true,
  };
  // customers.id es UUID: se genera en el cliente para poder crear sin conexión e insertar luego (idempotente).
  const newId = input.id ?? uid();
  try {
    if (input.id) {
      const { data, error } = await supabase.from('customers').update(payload).eq('id', input.id).select('*').single();
      if (error) throw error;
      reportConnectivity(true);
      return data;
    }
    const { data, error } = await supabase.from('customers').insert({ ...payload, id: newId }).select('*').single();
    if (error) throw error;
    reportConnectivity(true);
    return data;
  } catch (err) {
    handleRemoteFailure(err);
  }

  const list = (await readSnap<CustomerRow[]>(SNAP.customers, 'cached_customers')) ?? [];
  const existing = list.find((c) => c.id === newId);
  const row: CustomerRow = {
    balance: 0,
    store_credit: 0,
    created_at: new Date().toISOString(),
    ...(existing ?? {}),
    ...payload,
    id: newId,
  } as CustomerRow;
  await writeSnap(
    SNAP.customers,
    existing ? list.map((c) => (c.id === newId ? row : c)) : [...list, row],
  );
  await enqueueSync({
    entity: 'customer',
    action: input.id ? 'update' : 'create',
    payload: { ...payload, id: newId },
    label: `${input.id ? 'Editar' : 'Nuevo'} cliente · ${payload.name}`,
  });
  return row;
}

/** Identificador del abono cuyo envío falló por red: al reintentar el mismo abono no se cobra dos veces. */
const unconfirmedPayments = new Map<string, string>();

export async function registerCustomerPayment(params: {
  customer_id: string;
  sale_id?: string;
  amount: number;
  method: 'cash' | 'transfer' | 'card';
  reference?: string;
  session_id?: string;
  received_breakdown?: Breakdown;
  change_breakdown?: Breakdown;
}): Promise<{ payment: CustomerCreditPaymentRow; customer: CustomerRow }> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    const copy = structuredClone(state);
    const profile = assertLocalPerm(copy, 'customers.manage');
    const cust = copy.customers.find((c) => c.id === params.customer_id);
    if (!cust) throw new Error('Cliente no encontrado');
    const amt = round2(params.amount);
    if (amt <= 0 || amt > cust.balance) throw new Error(`Monto inválido (pendiente: C$ ${cust.balance.toFixed(2)})`);

    let left = amt;
    const allocations: Array<{ sale_id: string; folio: number; amount: number }> = [];
    const pendingSales = copy.sales
      .filter((s) => s.customer_id === cust.id && s.balance_due > 0 && s.status !== 'voided' && (!params.sale_id || s.id === params.sale_id))
      .sort((a, b) => a.created_at.localeCompare(b.created_at));

    for (const s of pendingSales) {
      if (left <= 0) break;
      const app = Math.min(left, s.balance_due);
      s.balance_due = round2(s.balance_due - app);
      allocations.push({ sale_id: s.id, folio: s.folio, amount: app });
      left = round2(left - app);
    }
    if (left > 0.004) throw new Error('El abono supera el saldo de las facturas seleccionadas');
    cust.balance = round2(cust.balance - amt);

    let session: CashSessionRow | undefined;
    if (params.method === 'cash') {
      session = copy.sessions.find((s) => s.id === params.session_id && s.status === 'open');
      if (!session) throw new Error('Se requiere turno de caja abierto para recibir abonos en efectivo');
      const rec = compactBreakdown(params.received_breakdown ?? []);
      const chg = compactBreakdown(params.change_breakdown ?? []);
      if (Math.abs(breakdownTotal(rec) - breakdownTotal(chg) - amt) > 0.004) {
        throw new Error('El efectivo recibido menos vuelto no coincide con el abono');
      }
      copy.drawerBySession[session.id] = mergeBreakdown(mergeBreakdown(copy.drawerBySession[session.id] ?? [], rec, 1), chg, -1);
      copy.cashMovements.push({
        id: copy.counters.seq++,
        session_id: session.id,
        branch_id: session.branch_id,
        register_id: session.register_id,
        movement_type: 'credit_payment',
        amount: amt,
        breakdown: rec as unknown as Json,
        reason: `Abono de ${cust.name}`,
        sale_id: null,
        user_id: profile.id,
        created_at: new Date().toISOString(),
      });
    }

    const payment: CustomerCreditPaymentRow = {
      id: uid(),
      customer_id: cust.id,
      branch_id: cust.branch_id,
      session_id: session?.id ?? null,
      user_id: profile.id,
      amount: amt,
      method: params.method,
      reference: params.reference ?? null,
      received_breakdown: (params.received_breakdown ?? []) as unknown as Json,
      change_breakdown: (params.change_breakdown ?? []) as unknown as Json,
      allocations: allocations as unknown as Json,
      balance_after: cust.balance,
      created_at: new Date().toISOString(),
    };
    copy.creditPayments.unshift(payment);
    await saveLocalState(copy);
    return { payment, customer: structuredClone(cust) };
  }

  const key = JSON.stringify(params);
  const clientUuid = unconfirmedPayments.get(key) ?? uid();
  const { data, error } = await supabase.rpc('register_credit_payment', {
    p_payload: { ...params, client_uuid: clientUuid } as unknown as Json,
  });
  if (error && isNetworkError(error)) unconfirmedPayments.set(key, clientUuid);
  else unconfirmedPayments.delete(key);
  if (error) throw error;
  return data as unknown as { payment: CustomerCreditPaymentRow; customer: CustomerRow };
}

export async function deleteCustomer(customerId: string): Promise<'deleted' | 'deactivated'> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'customers.manage');
    const cust = state.customers.find((c) => c.id === customerId);
    if (!cust) throw new Error('Cliente no encontrado');
    if (cust.balance > 0) {
      throw new Error(`No se puede eliminar "${cust.name}" porque mantiene saldo de crédito pendiente (C$ ${cust.balance.toFixed(2)}).`);
    }
    const hasRefs =
      cust.store_credit > 0 ||
      state.sales.some((s) => s.customer_id === customerId) ||
      state.quotes.some((q) => q.customer_id === customerId) ||
      state.creditPayments.some((p) => p.customer_id === customerId);
    if (hasRefs) {
      cust.active = false;
      pushLocalAudit(state, 'customer.deactivate', 'customers', customerId, { name: cust.name });
      await saveLocalState(state);
      return 'deactivated';
    }
    state.customers = state.customers.filter((c) => c.id !== customerId);
    pushLocalAudit(state, 'customer.delete', 'customers', customerId, { name: cust.name });
    await saveLocalState(state);
    return 'deleted';
  }

  const { data, error } = await supabase.rpc('delete_customer', { p_customer_id: customerId });
  if (!error) {
    return data === 'deactivated' ? 'deactivated' : 'deleted';
  }
  if (error.code === 'P0001') throw error;

  const { data: cust, error: cErr } = await supabase.from('customers').select('*').eq('id', customerId).single();
  if (cErr) throw cErr;
  if (cust.balance > 0) {
    throw new Error(`No se puede eliminar "${cust.name}" porque mantiene saldo de crédito pendiente.`);
  }
  const [salesCount, quotesCount] = await Promise.all([
    supabase.from('sales').select('id', { count: 'exact', head: true }).eq('customer_id', customerId),
    supabase.from('quotes').select('id', { count: 'exact', head: true }).eq('customer_id', customerId),
  ]);
  if (cust.store_credit > 0 || (salesCount.count ?? 0) > 0 || (quotesCount.count ?? 0) > 0) {
    const { error: uErr } = await supabase.from('customers').update({ active: false }).eq('id', customerId);
    if (uErr) throw uErr;
    return 'deactivated';
  }
  const { error: dErr } = await supabase.from('customers').delete().eq('id', customerId);
  if (dErr) {
    const { error: uErr } = await supabase.from('customers').update({ active: false }).eq('id', customerId);
    if (uErr) throw uErr;
    return 'deactivated';
  }
  return 'deleted';
}

export async function fetchCustomerStatement(customerId: string): Promise<{
  sales: SaleRow[];
  payments: CustomerCreditPaymentRow[];
  quotes: QuoteRow[];
}> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    return {
      sales: structuredClone(state.sales.filter((s) => s.customer_id === customerId)),
      payments: structuredClone(state.creditPayments.filter((p) => p.customer_id === customerId)),
      quotes: structuredClone(state.quotes.filter((q) => q.customer_id === customerId)),
    };
  }
  const [sales, payments, quotes] = await Promise.all([
    readCosts('sales').select('*').eq('customer_id', customerId).order('created_at', { ascending: false }),
    supabase.from('customer_credit_payments').select('*').eq('customer_id', customerId).order('created_at', { ascending: false }),
    supabase.from('quotes').select('*').eq('customer_id', customerId).order('created_at', { ascending: false }),
  ]);
  if (sales.error) throw sales.error;
  if (payments.error) throw payments.error;
  if (quotes.error) throw quotes.error;
  return { sales: sales.data ?? [], payments: payments.data ?? [], quotes: quotes.data ?? [] };
}

export async function createQuote(params: {
  branch_id: string;
  customer_id: string | null;
  customer_name: string | null;
  valid_days: number;
  notes: string;
  items: Array<{
    product_id: string | null;
    presentation_id: string | null;
    description: string;
    quantity: number;
    factor: number;
    unit_price: number;
    discount: number;
    tax_rate: number;
    tax_amount: number;
    subtotal: number;
    total: number;
  }>;
}): Promise<{ quote: QuoteRow; items: QuoteItemRow[] }> {
  if (params.items.length === 0) throw new Error('La cotización no tiene artículos');
  const validUntil = new Date();
  validUntil.setDate(validUntil.getDate() + params.valid_days);
  const validUntilStr = toLocalDayKey(validUntil);
  const subtotal = round2(params.items.reduce((a, i) => a + round2(i.quantity * i.unit_price), 0));
  const discountTotal = round2(params.items.reduce((a, i) => a + i.discount, 0));
  const taxTotal = round2(params.items.reduce((a, i) => a + i.tax_amount, 0));
  const total = round2(subtotal - discountTotal + taxTotal);

  if (useLocalEngine()) {
    const state = await getLocalState();
    const profile = assertLocalPerm(state, 'quotes.manage');
    const quote: QuoteRow = {
      id: uid(),
      folio: ++state.counters.quoteFolio,
      branch_id: params.branch_id,
      customer_id: params.customer_id,
      customer_name: params.customer_name,
      user_id: profile.id,
      valid_days: params.valid_days,
      valid_until: validUntilStr,
      status: 'open',
      subtotal,
      discount_total: discountTotal,
      tax_total: taxTotal,
      total,
      notes: params.notes || null,
      converted_sale_id: null,
      created_at: new Date().toISOString(),
    };
    const items: QuoteItemRow[] = params.items.map((i) => ({ ...i, id: uid(), quote_id: quote.id }));
    state.quotes.unshift(quote);
    state.quoteItems.push(...items);
    await saveLocalState(state);
    return { quote, items };
  }

  const { data: quote, error } = await supabase
    .from('quotes')
    .insert({
      branch_id: params.branch_id,
      customer_id: params.customer_id,
      customer_name: params.customer_name,
      valid_days: params.valid_days,
      valid_until: validUntilStr,
      subtotal,
      discount_total: discountTotal,
      tax_total: taxTotal,
      total,
      notes: params.notes || null,
    })
    .select('*')
    .single();
  if (error) throw error;

  const { data: items, error: iErr } = await supabase
    .from('quote_items')
    .insert(params.items.map((i) => ({ ...i, quote_id: quote.id })))
    .select('*');
  if (iErr) throw iErr;
  return { quote, items: items ?? [] };
}

export async function fetchQuotes(): Promise<{ quotes: QuoteRow[]; items: QuoteItemRow[] }> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    return { quotes: structuredClone(state.quotes), items: structuredClone(state.quoteItems) };
  }
  const quotes = await supabase.from('quotes').select('*').order('created_at', { ascending: false }).limit(120);
  if (quotes.error) throw quotes.error;
  const quoteIds = (quotes.data ?? []).map((q) => q.id);
  const items = await fetchAllPages<QuoteItemRow>((a, b) =>
    supabase.from('quote_items').select('*').in('quote_id', quoteIds).order('id').range(a, b),
  );
  if (items.error) throw items.error;
  return { quotes: quotes.data ?? [], items: items.data ?? [] };
}

/** Lee una cotización con todas sus líneas directamente del servidor (para editarla con datos al día). */
export async function fetchQuoteById(quoteId: string): Promise<{ quote: QuoteRow; items: QuoteItemRow[] }> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    const quote = state.quotes.find((q) => q.id === quoteId);
    if (!quote) throw new Error('Cotización no encontrada');
    return structuredClone({ quote, items: state.quoteItems.filter((i) => i.quote_id === quoteId) });
  }
  const [quote, items] = await Promise.all([
    supabase.from('quotes').select('*').eq('id', quoteId).maybeSingle(),
    supabase.from('quote_items').select('*').eq('quote_id', quoteId),
  ]);
  if (quote.error) throw quote.error;
  if (items.error) throw items.error;
  if (!quote.data) throw new Error('Cotización no encontrada');
  return { quote: quote.data, items: items.data ?? [] };
}

/** Vencimiento de una cotización: los días de vigencia se cuentan desde su fecha de emisión. */
export function quoteValidUntil(createdAt: string, validDays: number): string {
  const d = new Date(createdAt);
  d.setDate(d.getDate() + validDays);
  return toLocalDayKey(d);
}

/**
 * Guarda los cambios sobre la misma cotización: conserva folio, fecha de emisión y autor.
 * Solo se pueden editar cotizaciones abiertas (ni facturadas ni canceladas).
 */
export async function updateQuote(
  quoteId: string,
  params: Omit<Parameters<typeof createQuote>[0], 'branch_id'>,
): Promise<QuoteRow> {
  if (params.items.length === 0) throw new Error('La cotización no tiene artículos');
  const notEditable = 'Solo se pueden editar cotizaciones abiertas; esta ya fue facturada o cancelada';
  const subtotal = round2(params.items.reduce((a, i) => a + round2(i.quantity * i.unit_price), 0));
  const discountTotal = round2(params.items.reduce((a, i) => a + i.discount, 0));
  const taxTotal = round2(params.items.reduce((a, i) => a + i.tax_amount, 0));
  const changesFor = (prev: QuoteRow) => ({
    customer_id: params.customer_id,
    customer_name: params.customer_name,
    valid_days: params.valid_days,
    valid_until:
      params.valid_days === prev.valid_days ? prev.valid_until : quoteValidUntil(prev.created_at, params.valid_days),
    subtotal,
    discount_total: discountTotal,
    tax_total: taxTotal,
    total: round2(subtotal - discountTotal + taxTotal),
    notes: params.notes || null,
  });

  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'quotes.manage');
    const q = state.quotes.find((x) => x.id === quoteId);
    if (!q) throw new Error('Cotización no encontrada');
    if (q.status !== 'open') throw new Error(notEditable);
    Object.assign(q, changesFor(q));
    state.quoteItems = state.quoteItems.filter((i) => i.quote_id !== quoteId);
    state.quoteItems.push(...params.items.map((i) => ({ ...i, id: uid(), quote_id: quoteId })));
    await saveLocalState(state);
    return structuredClone(q);
  }

  const { quote: prev } = await fetchQuoteById(quoteId);
  if (prev.status !== 'open') throw new Error(notEditable);

  // Las líneas nuevas se insertan antes de borrar las anteriores: si algo falla a medio camino
  // se deshace lo insertado y la cotización nunca queda sin artículos.
  const newIds = params.items.map(() => uid());
  const undoInsert = () => supabase.from('quote_items').delete().in('id', newIds);
  const { error: insErr } = await supabase
    .from('quote_items')
    .insert(params.items.map((i, idx) => ({ ...i, id: newIds[idx], quote_id: quoteId })));
  if (insErr) {
    await undoInsert();
    throw insErr;
  }

  const { data: updated, error: updErr } = await supabase
    .from('quotes')
    .update(changesFor(prev))
    .eq('id', quoteId)
    .eq('status', 'open')
    .select('*')
    .maybeSingle();
  if (updErr || !updated) {
    await undoInsert();
    throw updErr ?? new Error(notEditable);
  }

  const { error: delErr } = await supabase
    .from('quote_items')
    .delete()
    .eq('quote_id', quoteId)
    .not('id', 'in', `(${newIds.join(',')})`);
  if (delErr) {
    await undoInsert();
    await supabase
      .from('quotes')
      .update({
        customer_id: prev.customer_id,
        customer_name: prev.customer_name,
        valid_days: prev.valid_days,
        valid_until: prev.valid_until,
        subtotal: prev.subtotal,
        discount_total: prev.discount_total,
        tax_total: prev.tax_total,
        total: prev.total,
        notes: prev.notes,
      })
      .eq('id', quoteId);
    throw delErr;
  }
  return updated;
}

export async function cancelQuote(quoteId: string): Promise<void> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'quotes.manage');
    const q = state.quotes.find((x) => x.id === quoteId);
    if (!q) throw new Error('Cotización no encontrada');
    if (q.status === 'converted') throw new Error('No se puede cancelar una cotización ya facturada');
    q.status = 'cancelled';
    await saveLocalState(state);
    return;
  }
  const { data, error } = await supabase.from('quotes').update({ status: 'cancelled' }).eq('id', quoteId).neq('status', 'converted').select('id');
  if (error) throw error;
  if (!data || data.length === 0) throw new Error('No se puede cancelar: la cotización ya fue facturada o no tiene permiso');
}

// ---------------------------------------------------------------------
// Pedidos a proveedor (solo cantidades; nunca guarda ni expone costo/precio)
// ---------------------------------------------------------------------

export interface SupplierOrderItemInput {
  product_id: string | null;
  sku: string | null;
  description: string;
  brand_name: string | null;
  category_name: string | null;
  unit_name: string | null;
  /** null = sin cantidad (se pide el producto sin indicar cuántas unidades). */
  quantity: number | null;
}

/** Productos válidos del pedido: con cantidad mayor que 0 o sin cantidad (null). */
function validSupplierOrderItems(items: SupplierOrderItemInput[]): SupplierOrderItemInput[] {
  return items
    .filter((i) => i.description.trim() && (i.quantity === null || (Number.isFinite(i.quantity) && i.quantity > 0)))
    .map((i) => ({ ...i, quantity: i.quantity === null ? null : i.quantity }));
}

/** Mensaje claro si la base de datos aún no permite productos sin cantidad. */
function supplierItemsError(err: unknown, items: SupplierOrderItemInput[]): unknown {
  const msg = err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : '';
  if (items.some((i) => i.quantity === null) && /quantity|null value|check constraint/i.test(msg)) {
    return new Error(
      'La base de datos todavía no acepta productos sin cantidad. Ejecute en Supabase el script supabase/pedidos_sin_cantidad.sql y vuelva a guardar.',
    );
  }
  return err;
}

export async function fetchSupplierOrders(): Promise<{ orders: SupplierOrderRow[]; items: SupplierOrderItemRow[] }> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    return {
      orders: structuredClone(state.supplierOrders ?? []),
      items: structuredClone(state.supplierOrderItems ?? []),
    };
  }
  const { data: orders, error } = await supabase
    .from('supplier_orders')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) throw error;
  const ids = (orders ?? []).map((o) => o.id);
  if (ids.length === 0) return { orders: [], items: [] };
  const { data: items, error: iErr } = await supabase.from('supplier_order_items').select('*').in('order_id', ids);
  if (iErr) throw iErr;
  return { orders: orders ?? [], items: items ?? [] };
}

export async function createSupplierOrder(params: {
  branch_id: string;
  user_id: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  order_date: string;
  notes: string;
  items: SupplierOrderItemInput[];
}): Promise<{ order: SupplierOrderRow; items: SupplierOrderItemRow[] }> {
  const validItems = validSupplierOrderItems(params.items);
  if (validItems.length === 0) throw new Error('El pedido no tiene productos');

  if (useLocalEngine()) {
    const state = await getLocalState();
    const nextFolio = (state.counters.supplierOrderFolio ?? 0) + 1;
    state.counters.supplierOrderFolio = nextFolio;
    const order: SupplierOrderRow = {
      id: uid(),
      folio: nextFolio,
      branch_id: params.branch_id,
      supplier_id: params.supplier_id,
      supplier_name: params.supplier_name,
      order_date: params.order_date,
      status: 'pending',
      notes: params.notes || null,
      user_id: params.user_id,
      received_at: null,
      created_at: new Date().toISOString(),
    };
    const items: SupplierOrderItemRow[] = validItems.map((i) => ({ ...i, id: uid(), order_id: order.id }));
    state.supplierOrders = [order, ...(state.supplierOrders ?? [])];
    state.supplierOrderItems = [...(state.supplierOrderItems ?? []), ...items];
    await saveLocalState(state);
    return { order, items };
  }

  const { data: order, error } = await supabase
    .from('supplier_orders')
    .insert({
      branch_id: params.branch_id,
      user_id: params.user_id,
      supplier_id: params.supplier_id,
      supplier_name: params.supplier_name,
      order_date: params.order_date,
      notes: params.notes || null,
    })
    .select('*')
    .single();
  if (error) throw error;

  const { data: items, error: iErr } = await supabase
    .from('supplier_order_items')
    .insert(validItems.map((i) => ({ ...i, order_id: order.id })))
    .select('*');
  if (iErr) {
    // Evita dejar un pedido vacío si falla el detalle
    await supabase.from('supplier_orders').delete().eq('id', order.id);
    throw supplierItemsError(iErr, validItems);
  }
  return { order, items: items ?? [] };
}

/** Edita un pedido a proveedor: datos del encabezado y reemplaza todos sus productos. */
export async function updateSupplierOrder(
  orderId: string,
  params: {
    supplier_id: string | null;
    supplier_name: string | null;
    order_date: string;
    notes: string;
    items: SupplierOrderItemInput[];
  },
): Promise<{ order: SupplierOrderRow; items: SupplierOrderItemRow[] }> {
  const validItems = validSupplierOrderItems(params.items);
  if (validItems.length === 0) throw new Error('El pedido no tiene productos');
  const header = {
    supplier_id: params.supplier_id,
    supplier_name: params.supplier_name,
    order_date: params.order_date,
    notes: params.notes || null,
  };

  if (useLocalEngine()) {
    const state = await getLocalState();
    const order = (state.supplierOrders ?? []).find((x) => x.id === orderId);
    if (!order) throw new Error('Pedido no encontrado');
    Object.assign(order, header);
    const items: SupplierOrderItemRow[] = validItems.map((i) => ({ ...i, id: uid(), order_id: orderId }));
    state.supplierOrderItems = [...(state.supplierOrderItems ?? []).filter((x) => x.order_id !== orderId), ...items];
    await saveLocalState(state);
    return { order, items };
  }

  // Respaldo de los productos actuales por si falla el reemplazo
  const { data: oldItems, error: oErr } = await supabase.from('supplier_order_items').select('*').eq('order_id', orderId);
  if (oErr) throw oErr;

  const { data: order, error } = await supabase.from('supplier_orders').update(header).eq('id', orderId).select('*').single();
  if (error) throw error;

  const { error: dErr } = await supabase.from('supplier_order_items').delete().eq('order_id', orderId);
  if (dErr) throw dErr;

  const { data: items, error: iErr } = await supabase
    .from('supplier_order_items')
    .insert(validItems.map((i) => ({ ...i, order_id: orderId })))
    .select('*');
  if (iErr) {
    if (oldItems && oldItems.length > 0) await supabase.from('supplier_order_items').insert(oldItems);
    throw supplierItemsError(iErr, validItems);
  }
  return { order, items: items ?? [] };
}

export async function setSupplierOrderStatus(orderId: string, status: SupplierOrderStatus): Promise<void> {
  const receivedAt = status === 'received' ? new Date().toISOString() : null;
  if (useLocalEngine()) {
    const state = await getLocalState();
    const o = (state.supplierOrders ?? []).find((x) => x.id === orderId);
    if (!o) throw new Error('Pedido no encontrado');
    o.status = status;
    o.received_at = receivedAt;
    await saveLocalState(state);
    return;
  }
  const { error } = await supabase
    .from('supplier_orders')
    .update({ status, received_at: receivedAt })
    .eq('id', orderId);
  if (error) throw error;
}

export async function deleteSupplierOrder(orderId: string): Promise<void> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    state.supplierOrders = (state.supplierOrders ?? []).filter((x) => x.id !== orderId);
    state.supplierOrderItems = (state.supplierOrderItems ?? []).filter((x) => x.order_id !== orderId);
    await saveLocalState(state);
    return;
  }
  // Los artículos se eliminan en cascada (on delete cascade)
  const { error } = await supabase.from('supplier_orders').delete().eq('id', orderId);
  if (error) throw error;
}

export async function fetchAuditLogs(limit = 150): Promise<AuditLogRow[]> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'audit.view');
    return structuredClone(state.audits.slice(0, limit));
  }
  const { data, error } = await supabase
    .from('audit_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data ?? [];
}

export async function fetchSalesReport(fromIso: string, toIso: string, groupBy: string): Promise<ReportSalesRow[]> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'reports.view');
    const validSales = state.sales.filter(
      (s) => s.status !== 'voided' && s.created_at >= fromIso && s.created_at < toIso,
    );
    const saleMap = new Map(validSales.map((s) => [s.id, s]));
    const buckets = new Map<string, { name: string; qty: number; sales: number; tax: number; cost: number; profit: number; tickets: Set<string> }>();

    for (const item of state.saleItems) {
      const sale = saleMap.get(item.sale_id);
      if (!sale) continue;
      const effQty = item.quantity - item.returned_quantity;
      if (effQty <= 0) continue;
      const ratio = effQty / item.quantity;
      const prod = state.catalog.products.find((p) => p.id === item.product_id);
      let key = sale.created_at.slice(0, 10);
      let name = key;
      if (groupBy === 'brand') {
        const b = state.catalog.brands.find((x) => x.id === prod?.brand_id);
        key = b?.id ?? '-';
        name = b?.name ?? 'Sin marca';
      } else if (groupBy === 'category') {
        const c = state.catalog.categories.find((x) => x.id === prod?.category_id);
        key = c?.id ?? '-';
        name = c?.name ?? 'Sin categoría';
      } else if (groupBy === 'subcategory') {
        const c = state.catalog.categories.find((x) => x.id === prod?.category_id);
        const sc = state.catalog.subcategories.find((x) => x.id === prod?.subcategory_id);
        key = sc?.id ?? '-';
        name = c && sc ? `${c.name} / ${sc.name}` : 'Sin subcategoría';
      } else if (groupBy === 'product') {
        key = prod?.id ?? item.product_id;
        name = prod?.name ?? item.description;
      }
      const cur = buckets.get(key) ?? { name, qty: 0, sales: 0, tax: 0, cost: 0, profit: 0, tickets: new Set() };
      cur.qty = round3(cur.qty + effQty);
      cur.sales = round2(cur.sales + item.subtotal * ratio);
      cur.tax = round2(cur.tax + item.tax_amount * ratio);
      cur.cost = round2(cur.cost + item.cost_total * ratio);
      cur.profit = round2(cur.profit + (item.subtotal - item.cost_total) * ratio);
      cur.tickets.add(sale.id);
      buckets.set(key, cur);
    }

    return [...buckets.entries()]
      .map(([group_key, v]) => ({
        group_key,
        group_name: v.name,
        quantity: v.qty,
        sales: v.sales,
        tax: v.tax,
        cost: v.cost,
        profit: v.profit,
        tickets: v.tickets.size,
      }))
      .sort((a, b) => b.sales - a.sales);
  }

  const { data, error } = await supabase.rpc('report_sales', {
    p_from: fromIso,
    p_to: toIso,
    p_group: groupBy,
  });
  if (error) throw error;
  return data ?? [];
}

export async function fetchValuationReport(groupBy: string): Promise<ReportValuationRow[]> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'reports.view');
    const buckets = new Map<string, ReportValuationRow>();
    for (const p of state.catalog.products.filter((x) => x.active && !x.is_kit)) {
      let name = 'Sin categoría';
      if (groupBy === 'brand') name = state.catalog.brands.find((b) => b.id === p.brand_id)?.name ?? 'Sin marca';
      else if (groupBy === 'subcategory') {
        const c = state.catalog.categories.find((x) => x.id === p.category_id);
        const sc = state.catalog.subcategories.find((x) => x.id === p.subcategory_id);
        name = c && sc ? `${c.name} / ${sc.name}` : 'Sin subcategoría';
      } else {
        name = state.catalog.categories.find((c) => c.id === p.category_id)?.name ?? 'Sin categoría';
      }
      const stock = Math.max(0, p.stock);
      const cur = buckets.get(name) ?? { group_name: name, products: 0, units: 0, cost_value: 0, retail_value: 0 };
      cur.products += 1;
      cur.units = round3(cur.units + stock);
      cur.cost_value = round2(cur.cost_value + stock * p.cost);
      cur.retail_value = round2(cur.retail_value + stock * p.price);
      buckets.set(name, cur);
    }
    return [...buckets.values()].sort((a, b) => b.cost_value - a.cost_value);
  }
  const { data, error } = await supabase.rpc('report_inventory_valuation', { p_group: groupBy });
  if (error) throw error;
  return data ?? [];
}

export async function fetchRotationReport(fromIso: string, toIso: string): Promise<ReportRotationRow[]> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'reports.view');
    const days = Math.max(1, (new Date(toIso).getTime() - new Date(fromIso).getTime()) / 86_400_000);
    return state.catalog.products
      .filter((p) => p.active && !p.is_kit)
      .map((p) => {
        const movs = state.kardex.filter((k) => k.product_id === p.id && k.created_at >= fromIso && k.created_at < toIso);
        const sold = movs.filter((m) => m.movement_type === 'sale').reduce((a, m) => a + Math.abs(m.quantity), 0);
        const ret = movs.filter((m) => m.movement_type === 'return').reduce((a, m) => a + m.quantity, 0);
        const netSold = round3(sold - ret);
        return {
          product_id: p.id,
          name: p.name,
          sold: netSold,
          stock: p.stock,
          rotation: p.stock > 0 ? round2(sold / p.stock) : null,
          days_of_stock: sold > 0 ? Number((p.stock / (sold / days)).toFixed(1)) : null,
        };
      })
      .sort((a, b) => b.sold - a.sold);
  }
  const { data, error } = await supabase.rpc('report_rotation', { p_from: fromIso, p_to: toIso });
  if (error) throw error;
  return data ?? [];
}

export async function fetchDeadStockReport(days: number): Promise<ReportDeadStockRow[]> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'reports.view');
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    return state.catalog.products
      .filter((p) => {
        if (!p.active || p.is_kit || p.stock <= 0) return false;
        return !state.kardex.some((k) => k.product_id === p.id && k.movement_type === 'sale' && k.created_at >= cutoff);
      })
      .map((p) => {
        const lastSale = state.kardex.find((k) => k.product_id === p.id && k.movement_type === 'sale');
        return {
          product_id: p.id,
          name: p.name,
          stock: p.stock,
          cost_value: round2(p.stock * p.cost),
          last_movement: lastSale?.created_at ?? null,
        };
      })
      .sort((a, b) => b.cost_value - a.cost_value);
  }
  const { data, error } = await supabase.rpc('report_dead_stock', { p_days: days });
  if (error) throw error;
  return data ?? [];
}

export async function fetchReceivablesReport(): Promise<ReportReceivableRow[]> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'customers.manage');
    const today = Date.now();
    return state.sales
      .filter((s) => s.balance_due > 0 && s.status !== 'voided')
      .map((s) => {
        const cust = state.customers.find((c) => c.id === s.customer_id);
        const overdue = s.due_date ? Math.max(0, Math.floor((today - new Date(s.due_date).getTime()) / 86_400_000)) : 0;
        return {
          customer_id: s.customer_id ?? '',
          customer_name: cust?.name ?? 'Cliente',
          sale_id: s.id,
          folio: s.folio,
          created_at: s.created_at,
          due_date: s.due_date,
          balance_due: s.balance_due,
          days_overdue: overdue,
        };
      });
  }
  const { data, error } = await supabase.rpc('report_receivables');
  if (error) throw error;
  return data ?? [];
}

function parseUserIdentifier(identifier: string): { email: string; username: string } {
  const clean = identifier.trim().toLowerCase();
  if (!clean) throw new Error('El usuario o correo electrónico es obligatorio');
  if (clean.includes('@')) {
    const [localPart] = clean.split('@');
    return { email: clean, username: localPart || clean };
  }
  const normalizedUser = clean.replace(/\s+/g, '.');
  return { email: `${normalizedUser}@elcabo.pos`, username: normalizedUser };
}

export interface CreateSystemUserInput {
  full_name: string;
  identifier: string;
  password: string;
  role: AppRole;
  max_discount_pct: number;
  default_register_id: string | null;
  active: boolean;
}

export interface UpdateSystemUserInput {
  full_name: string;
  identifier?: string;
  password?: string;
  role: AppRole;
  max_discount_pct: number;
  default_register_id?: string | null;
  active: boolean;
}

export async function fetchUsersAndPermissions(): Promise<{
  profiles: ProfileRow[];
  rolePermissions: Record<AppRole, PermissionKey[]>;
}> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    return {
      profiles: structuredClone(state.profiles),
      rolePermissions: {
        admin: [...ALL_PERMISSIONS],
        cashier: [...(state.rolePermissions.cashier ?? DEFAULT_ROLE_PERMISSIONS.cashier)],
        seller: [...(state.rolePermissions.seller ?? DEFAULT_ROLE_PERMISSIONS.seller)],
        warehouse: [...(state.rolePermissions.warehouse ?? DEFAULT_ROLE_PERMISSIONS.warehouse)],
      },
    };
  }
  const [prof, perms, sess] = await Promise.all([
    supabase.from('profiles').select('*').order('created_at'),
    supabase.from('role_permissions').select('*'),
    supabase.auth.getSession(),
  ]);
  if (prof.error) throw prof.error;
  if (perms.error) throw perms.error;
  const map: Record<AppRole, PermissionKey[]> = {
    admin: ALL_PERMISSIONS,
    cashier: [],
    seller: [],
    warehouse: [],
  };
  let sawSellerRows = false;
  for (const row of perms.data ?? []) {
    if (row.role === 'seller') sawSellerRows = true;
    if (row.role !== 'admin' && map[row.role]) {
      map[row.role].push(row.permission as PermissionKey);
    }
  }
  if (!sawSellerRows) {
    map.seller = [...DEFAULT_ROLE_PERMISSIONS.seller];
  }

  const currentUser = sess.data.session?.user;
  const profiles = (prof.data ?? []).map((p) => {
    if (currentUser && p.id === currentUser.id && !p.email) {
      return {
        ...p,
        email: currentUser.email ?? null,
        username: p.username ?? (currentUser.email ? currentUser.email.split('@')[0] : null),
      };
    }
    return p;
  });

  return { profiles, rolePermissions: map };
}

export async function createSystemUser(input: CreateSystemUserInput): Promise<ProfileRow> {
  const cleanName = input.full_name.trim();
  if (!cleanName) throw new Error('El nombre completo es obligatorio');
  const { email, username } = parseUserIdentifier(input.identifier);
  if (!input.password || input.password.length < 8) {
    throw new Error('La contraseña debe tener al menos 8 caracteres');
  }

  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'users.manage');
    const duplicate = state.profiles.some(
      (p) =>
        (p.email && p.email.toLowerCase() === email) ||
        (p.username && p.username.toLowerCase() === username),
    );
    if (duplicate) {
      throw new Error(`Ya existe un usuario con el identificador "${input.identifier.trim()}"`);
    }
    const created: ProfileRow = {
      id: uid(),
      full_name: cleanName,
      email,
      username,
      role: input.role,
      branch_id: state.branch.id,
      default_register_id: input.default_register_id || state.registers[0]?.id || null,
      max_discount_pct: Math.max(0, Math.min(100, round2(input.max_discount_pct))),
      active: input.active,
      created_at: new Date().toISOString(),
    };
    state.profiles.push(created);
    pushLocalAudit(state, 'users.create', 'profiles', created.id, {
      full_name: created.full_name,
      email,
      role: created.role,
      active: created.active,
    });
    await saveLocalState(state);
    return structuredClone(created);
  }

  // Con la base actualizada la cuenta se crea en el servidor y el registro público puede quedar apagado.
  if (hasAuditSchema()) {
    const { data, error } = await supabase.rpc('admin_create_user', {
      p_payload: {
        full_name: cleanName,
        email,
        username,
        password: input.password,
        role: input.role,
        max_discount_pct: Math.max(0, Math.min(100, round2(input.max_discount_pct))),
        default_register_id: input.default_register_id || null,
        active: input.active,
      } as unknown as Json,
    });
    if (error) throw error;
    return data as unknown as ProfileRow;
  }

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('Configuración de Supabase no disponible');
  }

  // Cliente aislado sin persistencia para registrar la cuenta en auth.users sin cerrar la sesión actual del Administrador.
  const isolatedAuthClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: 'elcabo_isolated_user_signup',
    },
  });

  const { data: signUpData, error: signUpErr } = await isolatedAuthClient.auth.signUp({
    email,
    password: input.password,
    options: {
      data: {
        full_name: cleanName,
        username,
      },
    },
  });
  if (signUpErr) throw signUpErr;
  if (!signUpData.user) {
    throw new Error('No se pudo crear la cuenta de autenticación en Supabase.');
  }

  await updateSystemUser(signUpData.user.id, {
    full_name: cleanName,
    identifier: email,
    role: input.role,
    max_discount_pct: input.max_discount_pct,
    default_register_id: input.default_register_id,
    active: input.active,
  });

  const { data: refreshed, error: fErr } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', signUpData.user.id)
    .single();
  if (fErr) {
    return {
      id: signUpData.user.id,
      full_name: cleanName,
      email,
      username,
      role: input.role,
      branch_id: null,
      default_register_id: input.default_register_id,
      max_discount_pct: input.max_discount_pct,
      active: input.active,
      created_at: new Date().toISOString(),
    };
  }
  return refreshed;
}

export async function updateSystemUser(userId: string, patch: UpdateSystemUserInput): Promise<void> {
  const cleanName = patch.full_name.trim();
  if (!cleanName) throw new Error('El nombre del usuario es obligatorio');
  const parsedId = patch.identifier?.trim() ? parseUserIdentifier(patch.identifier) : null;
  if (patch.password && patch.password.trim().length > 0 && patch.password.trim().length < 8) {
    throw new Error('La nueva contraseña debe tener al menos 8 caracteres');
  }

  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'users.manage');
    const p = state.profiles.find((x) => x.id === userId);
    if (!p) throw new Error('Perfil no encontrado');

    if (p.role === 'admin' && (!patch.active || patch.role !== 'admin')) {
      const otherAdmins = state.profiles.filter((x) => x.id !== userId && x.role === 'admin' && x.active).length;
      if (otherAdmins === 0) {
        throw new Error('Debe permanecer al menos un Administrador activo en el sistema.');
      }
    }

    if (parsedId) {
      const clash = state.profiles.some(
        (x) =>
          x.id !== userId &&
          ((x.email && x.email.toLowerCase() === parsedId.email) ||
            (x.username && x.username.toLowerCase() === parsedId.username)),
      );
      if (clash) throw new Error(`El identificador "${patch.identifier?.trim()}" ya está asignado a otro usuario.`);
    }

    Object.assign(p, {
      full_name: cleanName,
      ...(parsedId ? { email: parsedId.email, username: parsedId.username } : {}),
      role: patch.role,
      active: patch.active,
      max_discount_pct: Math.max(0, Math.min(100, round2(patch.max_discount_pct))),
      ...(patch.default_register_id !== undefined ? { default_register_id: patch.default_register_id } : {}),
    });
    pushLocalAudit(state, 'users.update', 'profiles', userId, {
      full_name: p.full_name,
      role: p.role,
      active: p.active,
      password_changed: Boolean(patch.password?.trim()),
    });
    await saveLocalState(state);
    return;
  }

  const rpcPayload = {
    user_id: userId,
    full_name: cleanName,
    email: parsedId?.email ?? null,
    username: parsedId?.username ?? null,
    password: patch.password?.trim() || null,
    role: patch.role,
    active: patch.active,
    max_discount_pct: Math.max(0, Math.min(100, round2(patch.max_discount_pct))),
    default_register_id: patch.default_register_id ?? null,
  };

  const { error: rpcErr } = await supabase.rpc('admin_manage_user', {
    p_payload: rpcPayload as unknown as Json,
  });
  if (!rpcErr) return;

  // Si la RPC devolvió un error de negocio explícito (ej. último administrador activo), propagarlo directamente.
  const isMissingRpc =
    rpcErr.code === 'PGRST202' ||
    rpcErr.code === '42883' ||
    /admin_manage_user|schema cache/i.test(rpcErr.message);
  if (!isMissingRpc) throw rpcErr;

  // Respaldo directo sobre `profiles` si la migración SQL de Módulo 5 aún no se ha corrido en Supabase.
  const fallbackRole: AppRole = patch.role === 'seller' ? 'cashier' : patch.role;
  const basePatch = {
    full_name: cleanName,
    role: fallbackRole,
    active: patch.active,
    max_discount_pct: Math.max(0, Math.min(100, round2(patch.max_discount_pct))),
    ...(patch.default_register_id !== undefined ? { default_register_id: patch.default_register_id } : {}),
  };
  const { error } = await supabase.from('profiles').update(basePatch).eq('id', userId);
  if (error) throw error;
}

export async function updateUserProfile(
  userId: string,
  patch: Pick<ProfileRow, 'role' | 'active' | 'max_discount_pct' | 'full_name'>,
): Promise<void> {
  await updateSystemUser(userId, patch);
}

export async function toggleRolePermission(
  role: Exclude<AppRole, 'admin'>,
  permission: PermissionKey,
  enabled: boolean,
): Promise<void> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'users.manage');
    const cur = new Set(state.rolePermissions[role] ?? []);
    if (enabled) cur.add(permission);
    else cur.delete(permission);
    state.rolePermissions[role] = [...cur];
    await saveLocalState(state);
    return;
  }
  if (enabled) {
    const { error } = await supabase.from('role_permissions').insert({ role, permission });
    if (error) throw error;
  } else {
    const { error } = await supabase.from('role_permissions').delete().eq('role', role).eq('permission', permission);
    if (error) throw error;
  }
}

export async function updateBranchSettings(patch: {
  name: string;
  legal_name: string | null;
  address: string | null;
  phone: string | null;
  tax_id: string | null;
  receipt_footer: string;
  default_tax_rate: number;
  allow_negative_stock: boolean;
  return_max_days?: number;
  return_max_amount?: number;
  usd_rate?: number;
}): Promise<void> {
  const rateError = patch.usd_rate === undefined ? null : usdRateError(patch.usd_rate);
  if (rateError) throw new Error(rateError);
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'settings.manage');
    Object.assign(state.branch, patch);
    await saveLocalState(state);
    return;
  }
  const ctx = await fetchAppContext();
  if (!ctx) throw new Error('Sesión no activa');
  if (!hasAuditSchema()) {
    const { return_max_days: _d, return_max_amount: _a, ...rest } = patch;
    patch = rest;
  }
  const { error } = await supabase.from('branches').update(patch).eq('id', ctx.branch.id);
  if (error) throw error;
}

export async function updateDenominationThreshold(value: number, lowThreshold: number): Promise<void> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'settings.manage');
    const d = state.denominations.find((x) => x.value === value);
    if (d) d.low_threshold = Math.max(0, Math.floor(lowThreshold));
    await saveLocalState(state);
    return;
  }
  const { error } = await supabase
    .from('currency_denominations')
    .update({ low_threshold: Math.max(0, Math.floor(lowThreshold)) })
    .eq('value', value);
  if (error) throw error;
}

export async function createCashRegister(input: { name: string; code: string; drawer_pin: 2 | 5 }): Promise<CashRegisterRow> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    assertLocalPerm(state, 'settings.manage');
    const reg: CashRegisterRow = {
      id: uid(),
      branch_id: state.branch.id,
      name: input.name.trim(),
      code: input.code.trim().toUpperCase(),
      drawer_pin: input.drawer_pin,
      active: true,
      created_at: new Date().toISOString(),
    };
    state.registers.push(reg);
    await saveLocalState(state);
    return reg;
  }
  const ctx = await fetchAppContext();
  if (!ctx) throw new Error('Sesión no activa');
  const { data, error } = await supabase
    .from('cash_registers')
    .insert({
      branch_id: ctx.branch.id,
      name: input.name.trim(),
      code: input.code.trim().toUpperCase(),
      drawer_pin: input.drawer_pin,
    })
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

export interface DashboardRawDataset {
  sales: SaleRow[];
  saleItems: SaleItemRow[];
  salePayments: SalePaymentRow[];
  purchases: PurchaseRow[];
  cashMovements: CashMovementRow[];
  profiles: ProfileRow[];
}

export async function fetchDashboardRawDataset(): Promise<DashboardRawDataset> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    return {
      sales: structuredClone(state.sales),
      saleItems: structuredClone(state.saleItems),
      salePayments: structuredClone(state.salePayments),
      purchases: structuredClone(state.purchases),
      cashMovements: structuredClone(state.cashMovements),
      profiles: structuredClone(state.profiles),
    };
  }

  try {
    const [sales, saleItems, salePayments, purchases, cashMovements, profiles] = await Promise.all([
      // Todo el historial por páginas: con un tope fijo los totales de períodos viejos salían incompletos.
      fetchAllPages<SaleRow>((a, b) => readCosts('sales').select('*').order('created_at', { ascending: false }).order('id').range(a, b)),
      fetchAllPages<SaleItemRow>((a, b) => readCosts('sale_items').select('*').order('id').range(a, b)),
      fetchAllPages<SalePaymentRow>((a, b) => supabase.from('sale_payments').select('*').order('id').range(a, b)),
      fetchAllPages<PurchaseRow>((a, b) => supabase.from('purchases').select('*').order('created_at', { ascending: false }).order('id').range(a, b)),
      fetchAllPages<CashMovementRow>((a, b) => supabase.from('cash_movements').select('*').order('id', { ascending: false }).range(a, b)),
      supabase.from('profiles').select('*').order('full_name'),
    ]);

    for (const r of [sales, saleItems, salePayments, purchases, cashMovements, profiles]) {
      if (r.error) throw r.error;
    }

    const dataset: DashboardRawDataset = {
      sales: sales.data ?? [],
      saleItems: saleItems.data ?? [],
      salePayments: salePayments.data ?? [],
      purchases: purchases.data ?? [],
      cashMovements: cashMovements.data ?? [],
      profiles: profiles.data ?? [],
    };
    await writeSnap(SNAP.dashboard, dataset);
    return dataset;
  } catch (err) {
    if (isNetworkError(err)) {
      const cached = await readSnap<DashboardRawDataset>(SNAP.dashboard, 'cached_dashboard_dataset');
      if (cached) return cached;
    }
    throw err;
  }
}

/** Genera operaciones de muestra [DEMO] distribuidas en 35 días únicamente en Modo Local cuando el usuario lo solicita. */
export async function seedDemoOperationsHistory(): Promise<void> {
  if (!useLocalEngine()) return;
  await seedDemoHardwareCatalog();
  const state = await getLocalState();
  if (state.sales.length >= 10) return;

  const now = new Date();
  const branchId = state.branch.id;
  const reg = state.registers[0];
  const sup = state.catalog.suppliers[0];

  // Añadir categorías adicionales y casos de stock agotado / baja rotación para probar todos los bloques del Dashboard.
  let catElec = state.catalog.categories.find((c) => c.name.includes('Electricidad'));
  if (!catElec) {
    catElec = { id: uid(), name: 'Electricidad e Iluminación', description: null, active: true, created_at: now.toISOString() };
    state.catalog.categories.push(catElec);
  }
  let catPint = state.catalog.categories.find((c) => c.name.includes('Pinturas'));
  if (!catPint) {
    catPint = { id: uid(), name: 'Pinturas y Acabados', description: null, active: true, created_at: now.toISOString() };
    state.catalog.categories.push(catPint);
  }

  if (!state.catalog.products.some((p) => p.sku === 'DEMO-ELC-BRK20')) {
    const oldDate = new Date(now.getTime() - 95 * 86_400_000).toISOString();
    state.catalog.products.push(
      {
        id: uid(),
        branch_id: branchId,
        sku: 'DEMO-ELC-BRK20',
        barcode: '7501206677020',
        name: '[DEMO] Breaker termomagnético 1x20A',
        specs: 'Riel enchufable 120/240V',
        description: null,
        brand_id: state.catalog.brands[0]?.id ?? null,
        category_id: catElec.id,
        subcategory_id: null,
        base_unit_id: 'u-und',
        cost: 95,
        price: 155,
        price2: 0,
        price3: 0,
        is_taxable: true,
        tax_rate: 15,
        min_margin_pct: 25,
        stock: 0,
        min_stock: 10,
        reorder_qty: 24,
        allow_fraction: false,
        price_locked: true,
        is_kit: false,
        aisle: 'E1',
        shelf: 'N2',
        bin: 'B1',
        preferred_supplier_id: sup?.id ?? null,
        active: true,
        search_text: 'demo breaker termomagnetico 1x20a demo elc brk20',
        created_by: 'local-admin',
        created_at: oldDate,
        updated_at: oldDate,
      },
      {
        id: uid(),
        branch_id: branchId,
        sku: 'DEMO-PNT-ESM1G',
        barcode: '7501206688100',
        name: '[DEMO] Esmalte anticorrosivo negro 1 gal',
        specs: 'Acabado brillante industrial',
        description: null,
        brand_id: state.catalog.brands[1]?.id ?? null,
        category_id: catPint.id,
        subcategory_id: null,
        base_unit_id: 'u-gal',
        cost: 410,
        price: 620,
        price2: 0,
        price3: 0,
        is_taxable: true,
        tax_rate: 15,
        min_margin_pct: 22,
        stock: 9,
        min_stock: 4,
        reorder_qty: 12,
        allow_fraction: false,
        price_locked: true,
        is_kit: false,
        aisle: 'P3',
        shelf: 'N1',
        bin: 'A2',
        preferred_supplier_id: sup?.id ?? null,
        active: true,
        search_text: 'demo esmalte anticorrosivo negro 1 gal',
        created_by: 'local-admin',
        created_at: oldDate,
        updated_at: oldDate,
      },
      {
        id: uid(),
        branch_id: branchId,
        sku: 'DEMO-EST-90D',
        barcode: '7501206688999',
        name: '[DEMO] Barniz marino poliuretano 1 gal',
        specs: 'Alta resistencia UV',
        description: null,
        brand_id: state.catalog.brands[1]?.id ?? null,
        category_id: catPint.id,
        subcategory_id: null,
        base_unit_id: 'u-gal',
        cost: 540,
        price: 790,
        price2: 0,
        price3: 0,
        is_taxable: true,
        tax_rate: 15,
        min_margin_pct: 25,
        stock: 7,
        min_stock: 2,
        reorder_qty: 6,
        allow_fraction: false,
        price_locked: true,
        is_kit: false,
        aisle: 'P3',
        shelf: 'N3',
        bin: 'A5',
        preferred_supplier_id: sup?.id ?? null,
        active: true,
        search_text: 'demo barniz marino poliuretano 1 gal',
        created_by: 'local-admin',
        created_at: oldDate,
        updated_at: oldDate,
      },
    );
  }

  let contractor = state.customers[0];
  if (!contractor) {
    contractor = {
      id: uid(),
      branch_id: branchId,
      name: '[DEMO] Constructora del Pacífico S.A.',
      tax_id: 'J0310000441122',
      phone: '8888-1122',
      email: null,
      address: 'Carretera Norte km 5',
      credit_limit: 15000,
      credit_days: 30,
      balance: 0,
      store_credit: 0,
      notes: null,
      active: true,
      created_at: now.toISOString(),
    };
    state.customers.push(contractor);
  }

  let session = state.sessions[0];
  if (!session) {
    session = {
      id: uid(),
      branch_id: branchId,
      register_id: reg.id,
      opened_by: 'local-admin',
      opened_at: now.toISOString(),
      opening_amount: 1500,
      opening_breakdown: [{ value: 500, qty: 2 }, { value: 100, qty: 4 }, { value: 20, qty: 5 }] as unknown as Json,
      status: 'open',
      closed_by: null,
      closed_at: null,
      expected_cash: null,
      counted_cash: null,
      difference: null,
      closing_breakdown: null,
      closing_notes: null,
      summary: null,
    };
    state.sessions.push(session);
  }

  const sellable = state.catalog.products.filter(
    (p) => !p.is_kit && p.sku !== 'DEMO-EST-90D' && p.price > 0,
  );

  // Sembrar 18 ventas realistas entre hoy (distintas horas), ayer, últimos 7 días y mes anterior
  const offsetsHours = [
    -0.4, -1.6, -3.2, -5.1, // Hoy
    -23, -27, // Ayer
    -49, -74, -98, -125, -148, // Últimos 7 días
    -240, -340, -480, // Este mes / mes pasado
    -680, -760, -840, // Período previo de comparación
  ];

  const methods: PaymentMethod[] = ['cash', 'cash', 'card', 'transfer', 'cash'];

  offsetsHours.forEach((h, idx) => {
    const ts = new Date(now.getTime() + h * 3_600_000);
    const tsIso = ts.toISOString();
    const saleId = uid();
    const folio = ++state.counters.folio;
    const method = methods[idx % methods.length];
    const cashierId = idx % 2 === 0 ? 'local-admin' : 'local-cashier';

    const p1 = sellable[idx % sellable.length];
    const p2 = sellable[(idx + 2) % sellable.length];
    const chosen = p1.id === p2.id ? [p1] : [p1, p2];

    let sub = 0;
    let tax = 0;
    let cost = 0;

    for (const prod of chosen) {
      const qty = prod.allow_fraction && idx % 3 === 0 ? 2.5 : (idx % 4) + 1;
      const lineSub = round2(qty * prod.price);
      const lineTax = 0; // Ventas sin IVA
      const lineCost = round2(qty * prod.cost);
      sub = round2(sub + lineSub);
      tax = round2(tax + lineTax);
      cost = round2(cost + lineCost);

      state.saleItems.push({
        id: state.counters.seq++,
        sale_id: saleId,
        product_id: prod.id,
        presentation_id: null,
        description: prod.name,
        specs: prod.specs,
        quantity: qty,
        factor: 1,
        base_quantity: qty,
        unit_price: prod.price,
        discount: 0,
        tax_rate: 0,
        tax_amount: lineTax,
        subtotal: lineSub,
        total: round2(lineSub + lineTax),
        unit_cost: prod.cost,
        cost_total: lineCost,
        returned_quantity: 0,
      });
    }

    const total = round2(sub + tax);
    const isCredit = method === 'credit';
    const due = new Date(ts.getTime() + (idx === 4 ? -3 : 20) * 86_400_000).toISOString().slice(0, 10);

    if (isCredit) {
      contractor.balance = round2(contractor.balance + total);
    }

    state.sales.push({
      id: saleId,
      folio,
      client_uuid: uid(),
      branch_id: branchId,
      register_id: reg.id,
      session_id: session.id,
      customer_id: isCredit || idx % 3 === 0 ? contractor.id : null,
      user_id: cashierId,
      status: 'completed',
      subtotal: sub,
      discount_total: 0,
      tax_total: tax,
      total,
      cost_total: cost,
      profit_total: round2(sub - cost),
      cash_received: method === 'cash' ? total : 0,
      change_given: 0,
      cash_rounding: 0,
      received_breakdown: [] as unknown as Json,
      change_breakdown: [] as unknown as Json,
      is_credit: isCredit,
      due_date: isCredit ? due : null,
      balance_due: isCredit ? total : 0,
      quote_id: null,
      notes: null,
      offline: false,
      created_at: tsIso,
    });

    state.salePayments.push({
      id: state.counters.seq++,
      sale_id: saleId,
      method,
      amount: total,
      reference: method === 'transfer' ? `TRF-${100 + idx}` : method === 'card' ? `POS-${400 + idx}` : null,
      created_at: tsIso,
    });
  });

  state.sales.sort((a, b) => b.created_at.localeCompare(a.created_at));

  if (state.purchases.length === 0 && sup) {
    const purDate1 = new Date(now.getTime() - 2 * 86_400_000).toISOString();
    const purDate2 = new Date(now.getTime() - 12 * 86_400_000).toISOString();
    state.purchases.push(
      {
        id: uid(),
        branch_id: branchId,
        supplier_id: sup.id,
        invoice_number: 'DEMO-FAC-1042',
        invoice_date: purDate1.slice(0, 10),
        cost_method: 'average',
        subtotal: 3450,
        tax_total: 517.5,
        total: 3967.5,
        notes: 'Reposición quincenal [DEMO]',
        user_id: 'local-admin',
        created_at: purDate1,
      },
      {
        id: uid(),
        branch_id: branchId,
        supplier_id: sup.id,
        invoice_number: 'DEMO-FAC-0988',
        invoice_date: purDate2.slice(0, 10),
        cost_method: 'average',
        subtotal: 2800,
        tax_total: 420,
        total: 3220,
        notes: 'Ingreso tubería y solventes [DEMO]',
        user_id: 'local-admin',
        created_at: purDate2,
      },
    );
  }

  await saveLocalState(state);
}

/** Historial de cierres / turnos de caja (más recientes primero) con nombres de usuario. */
export async function fetchCashSessionsHistory(
  limit = 60,
): Promise<{ sessions: CashSessionRow[]; names: Record<string, string> }> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    const sessions = structuredClone(
      [...state.sessions].sort((a, b) => (a.opened_at < b.opened_at ? 1 : -1)).slice(0, limit),
    );
    const names: Record<string, string> = {};
    for (const pr of state.profiles) names[pr.id] = pr.full_name;
    return { sessions, names };
  }
  const [sessRes, profRes] = await Promise.all([
    supabase.from('cash_sessions').select('*').order('opened_at', { ascending: false }).limit(limit),
    supabase.from('profiles').select('id, full_name'),
  ]);
  if (sessRes.error) throw sessRes.error;
  if (profRes.error) throw profRes.error;
  const names: Record<string, string> = {};
  for (const pr of profRes.data ?? []) names[pr.id] = pr.full_name;
  return { sessions: sessRes.data ?? [], names };
}

/**
 * Historial de entradas y retiros manuales de efectivo (cash_movements deposit/withdrawal),
 * más recientes primero, con nombres de usuario y fecha de apertura del turno.
 * `from` / `to` son fechas locales YYYY-MM-DD (inclusive).
 */
export async function fetchCashMovementsHistory(filters: {
  from?: string;
  to?: string;
  type?: 'deposit' | 'withdrawal' | 'all';
  limit?: number;
}): Promise<{
  movements: CashMovementRow[];
  names: Record<string, string>;
  sessionOpenedAt: Record<string, string>;
}> {
  const limit = filters.limit ?? 1000;
  const fromIso = filters.from ? new Date(`${filters.from}T00:00:00`).toISOString() : null;
  const toIso = filters.to ? new Date(`${filters.to}T23:59:59.999`).toISOString() : null;
  const types: ('deposit' | 'withdrawal')[] =
    !filters.type || filters.type === 'all' ? ['deposit', 'withdrawal'] : [filters.type];

  if (useLocalEngine()) {
    const state = await getLocalState();
    const movements = structuredClone(
      state.cashMovements
        .filter(
          (m) =>
            (types as string[]).includes(m.movement_type) &&
            (!fromIso || m.created_at >= fromIso) &&
            (!toIso || m.created_at <= toIso),
        )
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
        .slice(0, limit),
    );
    const names: Record<string, string> = {};
    for (const pr of state.profiles) names[pr.id] = pr.full_name;
    const sessionOpenedAt: Record<string, string> = {};
    for (const s of state.sessions) sessionOpenedAt[s.id] = s.opened_at;
    return { movements, names, sessionOpenedAt };
  }

  let query = supabase
    .from('cash_movements')
    .select('*')
    .in('movement_type', types)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (fromIso) query = query.gte('created_at', fromIso);
  if (toIso) query = query.lte('created_at', toIso);

  const [movRes, profRes] = await Promise.all([query, supabase.from('profiles').select('id, full_name')]);
  if (movRes.error) throw movRes.error;
  if (profRes.error) throw profRes.error;
  const movements = (movRes.data ?? []) as CashMovementRow[];
  const names: Record<string, string> = {};
  for (const pr of profRes.data ?? []) names[pr.id] = pr.full_name;

  const sessionOpenedAt: Record<string, string> = {};
  const sessionIds = [...new Set(movements.map((m) => m.session_id))];
  if (sessionIds.length > 0) {
    const { data: sess, error: sErr } = await supabase
      .from('cash_sessions')
      .select('id, opened_at')
      .in('id', sessionIds);
    if (sErr) throw sErr;
    for (const s of sess ?? []) sessionOpenedAt[s.id] = s.opened_at;
  }
  return { movements, names, sessionOpenedAt };
}

/** Montos cobrados en efectivo (por pago) dentro de un turno, para estimar billetes vs. monedas. */
export async function fetchSessionCashPayments(sessionId: string): Promise<number[]> {
  if (useLocalEngine()) {
    const state = await getLocalState();
    const saleIds = new Set(
      state.sales.filter((s) => s.session_id === sessionId && s.status !== 'voided').map((s) => s.id),
    );
    return state.salePayments.filter((p) => p.method === 'cash' && saleIds.has(p.sale_id)).map((p) => Number(p.amount));
  }
  const { data: sales, error } = await supabase
    .from('sales')
    .select('id')
    .eq('session_id', sessionId)
    .neq('status', 'voided');
  if (error) throw error;
  const ids = (sales ?? []).map((s) => s.id);
  if (ids.length === 0) return [];
  const { data: pays, error: pErr } = await supabase
    .from('sale_payments')
    .select('amount')
    .eq('method', 'cash')
    .in('sale_id', ids);
  if (pErr) throw pErr;
  return (pays ?? []).map((p) => Number(p.amount));
}

/* ─────────────────────────── Gastos ─────────────────────────── */

/** Mensaje claro cuando falta aplicar supabase/gastos.sql (tabla o función inexistente). */
function expensesSetupError(err: unknown): Error | null {
  const e = err as { code?: string; message?: string } | null;
  const msg = e?.message ?? '';
  if (
    e?.code === '42P01' ||
    e?.code === 'PGRST205' ||
    e?.code === 'PGRST202' ||
    /expense(s|_categories)|register_expense|void_expense/i.test(msg) && /not find|does not exist|schema cache/i.test(msg)
  ) {
    return new Error(
      'El módulo de Gastos todavía no está instalado en la base de datos. Corra el archivo supabase/gastos.sql en el SQL Editor de Supabase.',
    );
  }
  return null;
}

function assertOnlineExpenses(): void {
  if (useLocalEngine()) throw new Error('El módulo de Gastos requiere conexión con la base de datos (no está disponible en modo local).');
}

export async function fetchExpenseCategories(): Promise<ExpenseCategoryRow[]> {
  assertOnlineExpenses();
  const { data, error } = await supabase.from('expense_categories').select('*').order('name');
  if (error) throw expensesSetupError(error) ?? error;
  return data ?? [];
}

export async function saveExpenseCategory(input: {
  id?: string;
  branch_id: string;
  name: string;
  color?: string | null;
  active?: boolean;
}): Promise<ExpenseCategoryRow> {
  assertOnlineExpenses();
  const name = input.name.trim();
  if (!name) throw new Error('El nombre de la categoría es obligatorio');
  const payload = { name, color: input.color ?? null, active: input.active ?? true };
  const q = input.id
    ? supabase.from('expense_categories').update(payload).eq('id', input.id).select('*').single()
    : supabase.from('expense_categories').insert({ ...payload, branch_id: input.branch_id }).select('*').single();
  const { data, error } = await q;
  if (error) {
    if ((error as { code?: string }).code === '23505') throw new Error(`Ya existe una categoría de gasto llamada «${name}».`);
    throw expensesSetupError(error) ?? error;
  }
  return data as ExpenseCategoryRow;
}

/** Gastos entre dos fechas (ISO, fin exclusivo), más recientes primero. */
export async function fetchExpenses(fromIso: string, toIso: string): Promise<ExpenseRow[]> {
  assertOnlineExpenses();
  const all: ExpenseRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('expenses')
      .select('*')
      .gte('expense_date', fromIso)
      .lt('expense_date', toIso)
      .order('expense_date', { ascending: false })
      .order('id')
      .range(from, from + 999);
    if (error) throw expensesSetupError(error) ?? error;
    all.push(...((data ?? []) as ExpenseRow[]));
    if (!data || data.length < 1000) return all;
  }
}

export interface RegisterExpenseInput {
  id: string;
  category_id: string | null;
  expense_date: string;
  description: string;
  amount: number;
  payment_method: ExpensePaymentMethod;
  paid_from_register: boolean;
  session_id: string | null;
  supplier_id: string | null;
  payee: string | null;
  reference: string | null;
  notes: string | null;
}

export async function registerExpense(input: RegisterExpenseInput): Promise<ExpenseRow> {
  assertOnlineExpenses();
  const { data, error } = await supabase.rpc('register_expense', { p_payload: input as unknown as Json });
  if (error) throw expensesSetupError(error) ?? error;
  return data as ExpenseRow;
}

export async function voidExpense(expenseId: string, reason: string): Promise<ExpenseRow> {
  assertOnlineExpenses();
  const { data, error } = await supabase.rpc('void_expense', { p_expense_id: expenseId, p_reason: reason });
  if (error) throw expensesSetupError(error) ?? error;
  return data as ExpenseRow;
}
