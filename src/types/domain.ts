import type {
  AppRole,
  AuditLogRow,
  BranchRow,
  BrandRow,
  CashMovementRow,
  CashRegisterRow,
  CashSessionRow,
  CategoryRow,
  CurrencyDenominationRow,
  CustomerCreditPaymentRow,
  CustomerRow,
  InventoryCountItemRow,
  InventoryCountRow,
  KardexMovementRow,
  PaymentMethod,
  ProductAliasRow,
  ProductKitItemRow,
  ProductKitRow,
  ProductPresentationRow,
  ProductRelationRow,
  ProductRow,
  ProfileRow,
  PurchaseItemRow,
  PurchaseRow,
  QuoteItemRow,
  QuoteRow,
  ReorderRow,
  SaleItemRow,
  SalePaymentRow,
  SaleReturnItemRow,
  SaleReturnRow,
  SaleRow,
  SubcategoryRow,
  SupplierOrderItemRow,
  SupplierOrderRow,
  SupplierRow,
  SupplierProductCodeRow,
  UnitRow,
} from './database';
import type { Breakdown, LowCoinAlert } from '@/lib/coinChange';

export type PermissionKey =
  | 'pos.sell'
  | 'pos.edit_price'
  | 'pos.discount_over_cap'
  | 'pos.create_product'
  | 'cash.session'
  | 'cash.movements'
  | 'cash.open_drawer_manual'
  | 'sales.return'
  | 'sales.void'
  | 'sales.reprint'
  | 'catalog.edit'
  | 'catalog.edit_cost'
  | 'inventory.adjust'
  | 'inventory.count'
  | 'purchases.manage'
  | 'customers.manage'
  | 'customers.credit'
  | 'quotes.manage'
  | 'reports.view'
  | 'audit.view'
  | 'users.manage'
  | 'settings.manage'
  | 'expenses.manage';

export interface AppContextData {
  profile: ProfileRow;
  branch: BranchRow;
  permissions: PermissionKey[];
  registers: CashRegisterRow[];
  denominations: CurrencyDenominationRow[];
  isLocalMode: boolean;
}

export interface CatalogBundle {
  products: ProductRow[];
  brands: BrandRow[];
  categories: CategoryRow[];
  subcategories: SubcategoryRow[];
  units: UnitRow[];
  suppliers: SupplierRow[];
  presentations: ProductPresentationRow[];
  aliases: ProductAliasRow[];
  relations: ProductRelationRow[];
  kits: ProductKitRow[];
  kitItems: ProductKitItemRow[];
}

export interface CartLine {
  lineId: string;
  productId: string;
  presentationId: string | null;
  name: string;
  presentationName: string | null;
  specs: string | null;
  brandName: string | null;
  unitAbbr: string | null;
  quantity: number;
  factor: number;
  unitPrice: number;
  listPrice: number;
  unitCostBase: number;
  discountPct: number;
  discountAmount: number;
  isTaxable: boolean;
  taxRate: number;
  allowFraction: boolean;
  priceLocked: boolean;
  stockAvailable: number;
  isKit: boolean;
}

export interface HeldCart {
  id: string;
  label: string;
  customerId: string | null;
  customerName: string | null;
  quoteId: string | null;
  notes: string;
  globalDiscountPct: number;
  lines: CartLine[];
  pausedAt: string;
}

export interface PosSalePayload {
  client_uuid: string;
  session_id: string;
  customer_id?: string | null;
  quote_id?: string | null;
  notes?: string;
  offline?: boolean;
  /** Momento real de una venta hecha sin conexión. */
  occurred_at?: string;
  items: Array<{
    product_id: string;
    presentation_id?: string | null;
    quantity: number;
    unit_price: number;
    discount: number;
  }>;
  payments: Array<{
    method: PaymentMethod;
    amount: number;
    reference?: string;
  }>;
  received_breakdown: Breakdown;
  change_breakdown: Breakdown;
  cash_rounding?: number;
  /** Tasa del dólar usada en esta venta (solo si la base ya tiene supabase/tasa_dolar.sql). */
  usd_rate?: number;
}

export interface SaleDocument {
  sale: SaleRow;
  items: SaleItemRow[];
  payments: SalePaymentRow[];
  customer: CustomerRow | null;
  cashier_name: string;
  register: CashRegisterRow;
  branch: BranchRow;
  low_coins?: LowCoinAlert[];
  duplicate?: boolean;
  isReprint?: boolean;
}

export interface CashSessionSummary {
  session: Omit<CashSessionRow, 'expected_cash' | 'difference' | 'summary'>;
  register: CashRegisterRow;
  opened_by_name: string;
  sales_count: number;
  sales_total: number;
  tax_total: number;
  discount_total: number;
  by_method: Partial<Record<PaymentMethod, number>>;
  returns_total: number;
  returns_by_method?: Partial<Record<'cash' | 'card' | 'transfer' | 'store_credit', number>>;
  credit_payments_total: number;
  movements: Array<{ type: 'deposit' | 'withdrawal'; amount: number; reason: string | null; created_at: string }>;
  cash_by_type: Record<string, number>;
  expected_cash?: number;
  expected_drawer?: Breakdown;
  counted_cash?: number;
  difference?: number;
  counted_drawer?: Breakdown;
  closed_at?: string;
}

export interface LocalStoreState {
  branch: BranchRow;
  registers: CashRegisterRow[];
  denominations: CurrencyDenominationRow[];
  profiles: ProfileRow[];
  activeRole: AppRole;
  rolePermissions: Record<AppRole, PermissionKey[]>;
  catalog: CatalogBundle;
  customers: CustomerRow[];
  sessions: CashSessionRow[];
  drawerBySession: Record<string, Breakdown>;
  cashMovements: CashMovementRow[];
  sales: SaleRow[];
  saleItems: SaleItemRow[];
  salePayments: SalePaymentRow[];
  saleReturns?: SaleReturnRow[];
  saleReturnItems?: SaleReturnItemRow[];
  creditPayments: CustomerCreditPaymentRow[];
  purchases: PurchaseRow[];
  purchaseItems: PurchaseItemRow[];
  supplierCodes?: SupplierProductCodeRow[];
  kardex: KardexMovementRow[];
  quotes: QuoteRow[];
  quoteItems: QuoteItemRow[];
  supplierOrders?: SupplierOrderRow[];
  supplierOrderItems?: SupplierOrderItemRow[];
  counts: InventoryCountRow[];
  countItems: InventoryCountItemRow[];
  audits: AuditLogRow[];
  counters: {
    folio: number;
    quoteFolio: number;
    supplierOrderFolio?: number;
    seq: number;
  };
}

export type {
  ReorderRow,
  PurchaseRow,
  PurchaseItemRow,
  KardexMovementRow,
  QuoteRow,
  QuoteItemRow,
  InventoryCountRow,
  InventoryCountItemRow,
  AuditLogRow,
};
