// Tipos de la base de datos Supabase (esquema `public`) escritos a partir de supabase/schema.sql.
// Con un proyecto enlazado, regenérelos con `npm run gen:types`; la forma es compatible con la salida
// de `supabase gen types typescript`, así que el resto del código no cambia.

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

type Table<R extends Record<string, unknown>, Req extends keyof R = never> = {
  Row: R;
  Insert: Partial<R> & Pick<R, Req>;
  Update: Partial<R>;
  Relationships: [];
};

export type AppRole = 'admin' | 'cashier' | 'warehouse' | 'seller';
export type PaymentMethod = 'cash' | 'transfer' | 'card' | 'credit' | 'store_credit';
export type SaleStatus = 'completed' | 'partially_returned' | 'returned' | 'voided';
export type SessionStatus = 'open' | 'closed';
export type CashMovementType = 'opening' | 'sale' | 'change' | 'deposit' | 'withdrawal' | 'refund' | 'credit_payment';
export type KardexType = 'initial' | 'sale' | 'purchase' | 'return' | 'adjustment_in' | 'adjustment_out' | 'shrinkage' | 'count';
export type QuoteStatus = 'open' | 'converted' | 'expired' | 'cancelled';
export type SupplierOrderStatus = 'pending' | 'received';
export type RelationType = 'similar' | 'complement';
export type DenominationKind = 'bill' | 'coin';
export type CountStatus = 'open' | 'applied' | 'cancelled';

export type BranchRow = {
  id: string;
  name: string;
  legal_name: string | null;
  address: string | null;
  phone: string | null;
  tax_id: string | null;
  receipt_footer: string;
  default_tax_rate: number;
  allow_negative_stock: boolean;
  /** Límites de devolución para quien no puede anular ventas (faltan en bases sin actualizar). */
  return_max_days?: number;
  return_max_amount?: number;
  /** Tasa general del dólar, C$ por US$ 1 (falta en bases sin tasa_dolar.sql). */
  usd_rate?: number;
  created_at: string;
};

export type CashRegisterRow = {
  id: string;
  branch_id: string;
  name: string;
  code: string;
  drawer_pin: 2 | 5;
  active: boolean;
  created_at: string;
};

export type ProfileRow = {
  id: string;
  full_name: string;
  email?: string | null;
  username?: string | null;
  role: AppRole;
  branch_id: string | null;
  default_register_id: string | null;
  max_discount_pct: number;
  active: boolean;
  created_at: string;
};

export type RolePermissionRow = { role: AppRole; permission: string };

export type CurrencyDenominationRow = {
  value: number;
  kind: DenominationKind;
  label: string;
  low_threshold: number;
  active: boolean;
};

export type CashSessionRow = {
  id: string;
  branch_id: string;
  register_id: string;
  opened_by: string;
  opened_at: string;
  opening_amount: number;
  opening_breakdown: Json;
  status: SessionStatus;
  closed_by: string | null;
  closed_at: string | null;
  expected_cash: number | null;
  counted_cash: number | null;
  difference: number | null;
  closing_breakdown: Json | null;
  closing_notes: string | null;
  summary: Json | null;
};

export type CashDrawerDenominationRow = {
  session_id: string;
  branch_id: string;
  register_id: string;
  denomination: number;
  quantity: number;
  updated_at: string;
};

export type CashMovementRow = {
  id: number;
  session_id: string;
  branch_id: string;
  register_id: string;
  movement_type: CashMovementType;
  amount: number;
  breakdown: Json;
  reason: string | null;
  sale_id: string | null;
  user_id: string | null;
  created_at: string;
};

export type BrandRow = { id: string; name: string; description: string | null; active: boolean; created_at: string };
export type CategoryRow = { id: string; name: string; description: string | null; active: boolean; created_at: string };
export type SubcategoryRow = { id: string; category_id: string; name: string; created_at: string };
export type UnitRow = { id: string; name: string; abbreviation: string; allows_decimal: boolean; created_at: string };

export type SupplierRow = {
  id: string;
  name: string;
  tax_id: string | null;
  phone: string | null;
  email: string | null;
  contact_name: string | null;
  address: string | null;
  active: boolean;
  created_at: string;
};

export type ProductRow = {
  id: string;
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
  price2: number;
  price3: number;
  is_taxable: boolean;
  tax_rate: number;
  min_margin_pct: number;
  stock: number;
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
  search_text: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type ProductPresentationRow = {
  id: string;
  product_id: string;
  name: string;
  barcode: string | null;
  factor: number;
  price: number;
  is_default: boolean;
  active: boolean;
  sort: number;
  created_at: string;
  /** Unidad elegida para expresar la equivalencia (supabase/presentaciones_unidad.sql). */
  unit_id?: string | null;
  /** Cantidad en esa unidad (ej. Rollo = 100 m). factor sigue en unidades base. */
  unit_qty?: number | null;
};

/** Equivalencia «código/nombre del proveedor → producto del sistema» usada al importar facturas de compra. */
export type SupplierProductCodeRow = {
  id: string;
  supplier_id: string;
  product_id: string;
  /** Clave normalizada: «c:<código>» o «d:<descripción>». Única por proveedor. */
  match_key: string;
  supplier_code: string | null;
  supplier_description: string | null;
  unit_name: string | null;
  factor: number;
  last_cost: number | null;
  created_at: string;
  updated_at: string;
};
export type ProductAliasRow = { id: string; product_id: string; alias: string; normalized: string; created_at: string };
export type ProductRelationRow = { product_id: string; related_id: string; relation: RelationType };
export type ProductKitRow = { id: string; product_id: string; notes: string | null; created_at: string };
export type ProductKitItemRow = { id: string; kit_id: string; component_id: string; quantity: number };

export type CustomerRow = {
  id: string;
  branch_id: string;
  name: string;
  tax_id: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  credit_limit: number;
  credit_days: number;
  balance: number;
  store_credit: number;
  notes: string | null;
  active: boolean;
  created_at: string;
};

export type QuoteRow = {
  id: string;
  folio: number;
  branch_id: string;
  customer_id: string | null;
  customer_name: string | null;
  user_id: string | null;
  valid_days: number;
  valid_until: string;
  status: QuoteStatus;
  subtotal: number;
  discount_total: number;
  tax_total: number;
  total: number;
  notes: string | null;
  converted_sale_id: string | null;
  created_at: string;
};

export type SupplierOrderRow = {
  id: string;
  folio: number;
  branch_id: string;
  supplier_id: string | null;
  supplier_name: string | null;
  order_date: string;
  status: SupplierOrderStatus;
  notes: string | null;
  user_id: string | null;
  received_at: string | null;
  created_at: string;
};

export type SupplierOrderItemRow = {
  id: string;
  order_id: string;
  product_id: string | null;
  sku: string | null;
  description: string;
  brand_name: string | null;
  category_name: string | null;
  unit_name: string | null;
  /** null = se pide sin indicar cantidad (el proveedor la confirma). */
  quantity: number | null;
};

export type QuoteItemRow = {
  id: string;
  quote_id: string;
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
};

export type SaleRow = {
  id: string;
  folio: number;
  client_uuid: string | null;
  branch_id: string;
  register_id: string;
  session_id: string;
  customer_id: string | null;
  user_id: string;
  status: SaleStatus;
  subtotal: number;
  discount_total: number;
  tax_total: number;
  total: number;
  cost_total: number;
  profit_total: number;
  cash_received: number;
  change_given: number;
  cash_rounding: number;
  received_breakdown: Json;
  change_breakdown: Json;
  /** Tasa del dólar con que se hizo la venta (null en ventas anteriores a tasa_dolar.sql). */
  usd_rate?: number | null;
  is_credit: boolean;
  due_date: string | null;
  balance_due: number;
  quote_id: string | null;
  notes: string | null;
  offline: boolean;
  created_at: string;
};

export type SaleItemRow = {
  id: number;
  sale_id: string;
  product_id: string;
  presentation_id: string | null;
  description: string;
  specs: string | null;
  quantity: number;
  factor: number;
  base_quantity: number;
  unit_price: number;
  discount: number;
  tax_rate: number;
  tax_amount: number;
  subtotal: number;
  total: number;
  unit_cost: number;
  cost_total: number;
  returned_quantity: number;
};

export type SalePaymentRow = {
  id: number;
  sale_id: string;
  method: PaymentMethod;
  amount: number;
  reference: string | null;
  created_at: string;
};

export type SaleReturnRow = {
  id: string;
  sale_id: string;
  branch_id: string;
  session_id: string | null;
  user_id: string;
  reason: string;
  is_void: boolean;
  refund_method: 'cash' | 'store_credit' | 'transfer' | 'card' | 'credit_balance';
  amount: number;
  applied_to_balance: number;
  refund_breakdown: Json;
  created_at: string;
};

export type SaleReturnItemRow = { id: number; return_id: string; sale_item_id: number; quantity: number; amount: number };

export type CustomerCreditPaymentRow = {
  id: string;
  customer_id: string;
  branch_id: string;
  session_id: string | null;
  user_id: string;
  amount: number;
  method: 'cash' | 'transfer' | 'card';
  reference: string | null;
  received_breakdown: Json;
  change_breakdown: Json;
  allocations: Json;
  balance_after: number;
  created_at: string;
};

export type PurchaseRow = {
  id: string;
  branch_id: string;
  supplier_id: string | null;
  invoice_number: string | null;
  invoice_date: string;
  cost_method: 'average' | 'last';
  subtotal: number;
  tax_total: number;
  total: number;
  notes: string | null;
  user_id: string;
  created_at: string;
  /** true: se pagó con el efectivo de la caja (salida en el turno). false/ausente: fuera de caja. */
  paid_from_register?: boolean;
  session_id?: string | null;
  cash_movement_id?: number | null;
};

export type PurchaseItemRow = {
  id: number;
  purchase_id: string;
  product_id: string;
  unit_name: string;
  quantity: number;
  factor: number;
  base_quantity: number;
  unit_cost: number;
  base_unit_cost: number;
  total: number;
  previous_cost: number;
  new_cost: number;
};

export type KardexMovementRow = {
  id: number;
  branch_id: string;
  product_id: string;
  movement_type: KardexType;
  quantity: number;
  balance_before: number;
  balance_after: number;
  unit_cost: number;
  reference_type: string | null;
  reference_id: string | null;
  user_id: string | null;
  notes: string | null;
  created_at: string;
};

export type InventoryCountRow = {
  id: string;
  branch_id: string;
  name: string;
  status: CountStatus;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  applied_by: string | null;
  applied_at: string | null;
};

export type InventoryCountItemRow = {
  id: number;
  count_id: string;
  product_id: string;
  expected: number;
  counted: number | null;
  reason: string | null;
};

export type AuditLogRow = {
  id: number;
  branch_id: string | null;
  register_id: string | null;
  user_id: string | null;
  action: string;
  entity: string | null;
  entity_id: string | null;
  details: Json;
  created_at: string;
};

export type ReorderRow = {
  product_id: string;
  name: string;
  sku: string | null;
  stock: number;
  min_stock: number;
  reorder_qty: number;
  cost: number;
  suggested_qty: number;
  supplier_id: string | null;
  supplier_name: string | null;
  unit: string | null;
  branch_id: string;
};

export type ReportSalesRow = {
  group_key: string;
  group_name: string;
  quantity: number;
  sales: number;
  tax: number;
  cost: number;
  profit: number;
  tickets: number;
};
export type ReportValuationRow = { group_name: string; products: number; units: number; cost_value: number; retail_value: number };
export type ReportRotationRow = {
  product_id: string;
  name: string;
  sold: number;
  stock: number;
  rotation: number | null;
  days_of_stock: number | null;
};
export type ReportDeadStockRow = { product_id: string; name: string; stock: number; cost_value: number; last_movement: string | null };
export type ReportReceivableRow = {
  customer_id: string;
  customer_name: string;
  sale_id: string;
  folio: number;
  created_at: string;
  due_date: string | null;
  balance_due: number;
  days_overdue: number;
};

export type ExpenseCategoryRow = {
  id: string;
  branch_id: string;
  name: string;
  color: string | null;
  active: boolean;
  created_at: string;
};

export type ExpensePaymentMethod = 'cash' | 'card' | 'transfer' | 'other';

export type ExpenseRow = {
  id: string;
  branch_id: string;
  category_id: string | null;
  expense_date: string;
  description: string;
  amount: number;
  payment_method: ExpensePaymentMethod;
  paid_from_register: boolean;
  session_id: string | null;
  cash_movement_id: number | null;
  supplier_id: string | null;
  payee: string | null;
  reference: string | null;
  notes: string | null;
  status: 'active' | 'voided';
  void_reason: string | null;
  voided_at: string | null;
  voided_by: string | null;
  user_id: string | null;
  created_at: string;
};

export type Database = {
  __InternalSupabase: { PostgrestVersion: '12' };
  public: {
    Tables: {
      branches: Table<BranchRow, 'name'>;
      cash_registers: Table<CashRegisterRow, 'branch_id' | 'name' | 'code'>;
      profiles: Table<ProfileRow, 'id'>;
      role_permissions: Table<RolePermissionRow, 'role' | 'permission'>;
      currency_denominations: Table<CurrencyDenominationRow, 'value' | 'kind' | 'label'>;
      cash_sessions: Table<CashSessionRow, 'branch_id' | 'register_id' | 'opened_by'>;
      cash_drawer_denominations: Table<CashDrawerDenominationRow, 'session_id' | 'branch_id' | 'register_id' | 'denomination'>;
      cash_movements: Table<CashMovementRow, 'session_id' | 'branch_id' | 'register_id' | 'movement_type' | 'amount'>;
      brands: Table<BrandRow, 'name'>;
      categories: Table<CategoryRow, 'name'>;
      subcategories: Table<SubcategoryRow, 'category_id' | 'name'>;
      units: Table<UnitRow, 'name' | 'abbreviation'>;
      suppliers: Table<SupplierRow, 'name'>;
      expense_categories: Table<ExpenseCategoryRow, 'branch_id' | 'name'>;
      expenses: Table<ExpenseRow, 'branch_id' | 'description' | 'amount'>;
      products: Table<ProductRow, 'branch_id' | 'name'>;
      product_presentations: Table<ProductPresentationRow, 'product_id' | 'name'>;
      product_aliases: Table<ProductAliasRow, 'product_id' | 'alias'>;
      supplier_product_codes: Table<SupplierProductCodeRow, 'supplier_id' | 'product_id' | 'match_key'>;
      product_relations: Table<ProductRelationRow, 'product_id' | 'related_id' | 'relation'>;
      product_kits: Table<ProductKitRow, 'product_id'>;
      product_kit_items: Table<ProductKitItemRow, 'kit_id' | 'component_id' | 'quantity'>;
      customers: Table<CustomerRow, 'branch_id' | 'name'>;
      quotes: Table<QuoteRow, 'branch_id'>;
      quote_items: Table<QuoteItemRow, 'quote_id' | 'description' | 'quantity' | 'unit_price'>;
      supplier_orders: Table<SupplierOrderRow, 'branch_id'>;
      supplier_order_items: Table<SupplierOrderItemRow, 'order_id' | 'description' | 'quantity'>;
      sales: Table<SaleRow, 'branch_id' | 'register_id' | 'session_id' | 'user_id'>;
      sale_items: Table<SaleItemRow, 'sale_id' | 'product_id' | 'description' | 'quantity' | 'base_quantity' | 'unit_price' | 'subtotal' | 'total'>;
      sale_payments: Table<SalePaymentRow, 'sale_id' | 'method' | 'amount'>;
      sale_returns: Table<SaleReturnRow, 'sale_id' | 'branch_id' | 'user_id' | 'reason' | 'refund_method'>;
      sale_return_items: Table<SaleReturnItemRow, 'return_id' | 'sale_item_id' | 'quantity' | 'amount'>;
      customer_credit_payments: Table<CustomerCreditPaymentRow, 'customer_id' | 'branch_id' | 'user_id' | 'amount' | 'method'>;
      purchases: Table<PurchaseRow, 'branch_id' | 'user_id'>;
      purchase_items: Table<PurchaseItemRow, 'purchase_id' | 'product_id' | 'unit_name' | 'quantity' | 'base_quantity' | 'unit_cost' | 'base_unit_cost' | 'total'>;
      kardex_movements: Table<KardexMovementRow, 'branch_id' | 'product_id' | 'movement_type' | 'quantity' | 'balance_before' | 'balance_after'>;
      inventory_counts: Table<InventoryCountRow, 'branch_id' | 'name'>;
      inventory_count_items: Table<InventoryCountItemRow, 'count_id' | 'product_id'>;
      audit_logs: Table<AuditLogRow, 'action'>;
    };
    Views: {
      v_reorder_list: { Row: ReorderRow; Relationships: [] };
    };
    Functions: {
      get_my_context: { Args: never; Returns: Json };
      has_permission: { Args: { p_permission: string }; Returns: boolean };
      register_expense: { Args: { p_payload: Json }; Returns: ExpenseRow };
      void_expense: { Args: { p_expense_id: string; p_reason: string }; Returns: ExpenseRow };
      normalize_search: { Args: { p: string }; Returns: string };
      open_cash_session: { Args: { p_register_id: string; p_breakdown: Json }; Returns: CashSessionRow };
      register_cash_movement: {
        Args: { p_session_id: string; p_type: 'deposit' | 'withdrawal'; p_breakdown: Json; p_reason: string; p_amount?: number; p_client_uuid?: string };
        Returns: CashMovementRow;
      };
      exchange_cash_bills: {
        Args: { p_session_id: string; p_received: Json; p_delivered: Json; p_client_uuid: string };
        Returns: Json;
      };
      cash_session_summary: { Args: { p_session_id: string }; Returns: Json };
      close_cash_session: { Args: { p_session_id: string; p_counted: Json; p_notes: string }; Returns: Json };
      log_manual_drawer_open: { Args: { p_register_id: string; p_reason: string }; Returns: undefined };
      log_client_event: {
        Args: { p_action: string; p_entity: string; p_entity_id: string; p_details: Json; p_register_id?: string };
        Returns: undefined;
      };
      process_pos_sale_usd: { Args: { p_payload: Json }; Returns: Json };
      process_pos_sale: { Args: { p_payload: Json }; Returns: Json };
      sale_document: { Args: { p_sale_id: string }; Returns: Json };
      process_sale_return: { Args: { p_payload: Json }; Returns: Json };
      process_purchase: { Args: { p_payload: Json }; Returns: Json };
      adjust_inventory: {
        Args: { p_product_id: string; p_delta: number; p_type: 'adjustment_in' | 'adjustment_out' | 'shrinkage'; p_reason: string };
        Returns: KardexMovementRow;
      };
      delete_product: { Args: { p_product_id: string }; Returns: string };
      delete_supplier: { Args: { p_supplier_id: string }; Returns: string };
      delete_customer: { Args: { p_customer_id: string }; Returns: string };
      save_product: { Args: { p_payload: Json }; Returns: Json };
      admin_create_user: { Args: { p_payload: Json }; Returns: Json };
      admin_manage_user: { Args: { p_payload: Json }; Returns: Json };
      apply_inventory_count: { Args: { p_count_id: string }; Returns: Json };
      register_credit_payment: { Args: { p_payload: Json }; Returns: Json };
      search_products: { Args: { p_query: string; p_limit?: number }; Returns: ProductRow[] };
      report_sales: { Args: { p_from: string; p_to: string; p_group: string }; Returns: ReportSalesRow[] };
      report_inventory_valuation: { Args: { p_group: string }; Returns: ReportValuationRow[] };
      report_rotation: { Args: { p_from: string; p_to: string }; Returns: ReportRotationRow[] };
      report_dead_stock: { Args: { p_days: number }; Returns: ReportDeadStockRow[] };
      report_receivables: { Args: never; Returns: ReportReceivableRow[] };
      import_historical_sales: {
        Args: { p_payload: Json; p_deduct_stock?: boolean };
        Returns: Json;
      };
      update_sale_date: {
        Args: { p_sale_id: string; p_new_date: string; p_reason: string };
        Returns: Json;
      };
      delete_purchase: {
        Args: { p_purchase_id: string; p_reason: string };
        Returns: Json;
      };
      update_purchase: {
        Args: { p_purchase_id: string; p_payload: Json };
        Returns: Json;
      };
    };
    Enums: {
      app_role: AppRole;
      payment_method: PaymentMethod;
      sale_status: SaleStatus;
      session_status: SessionStatus;
      cash_movement_type: CashMovementType;
      kardex_type: KardexType;
      quote_status: QuoteStatus;
      relation_type: RelationType;
      denomination_kind: DenominationKind;
      count_status: CountStatus;
    };
    CompositeTypes: { [_ in never]: never };
  };
};
