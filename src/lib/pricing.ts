import { round2, round6 } from './money';

/**
 * Regla de negocio: las ventas y cotizaciones NO llevan IVA; el precio de venta es final.
 * El IVA solo se usa en Compras (precio de compra con IVA). Se conservan los parámetros
 * isTaxable/taxRate para no romper las firmas existentes, pero la tasa efectiva de venta es 0.
 */
export function salesTaxRate(_isTaxable: boolean, _taxRate: number): number {
  return 0;
}

export interface MarginSnapshot {
  cost: number;
  priceExTax: number;
  taxRate: number;
  taxAmount: number;
  finalPrice: number;
  netProfit: number;
  /** Margen sobre precio de venta sin impuesto: (precio - costo) / precio * 100 */
  marginPct: number;
  /** Recargo sobre costo: (precio - costo) / costo * 100 */
  markupPct: number;
}

export function computeMarginFromPrice(cost: number, priceExTax: number, isTaxable: boolean, taxRate: number): MarginSnapshot {
  const safeCost = Math.max(0, cost || 0);
  const safePrice = Math.max(0, round2(priceExTax || 0));
  const effectiveTax = salesTaxRate(isTaxable, taxRate);
  const taxAmount = round2((safePrice * effectiveTax) / 100);
  const finalPrice = round2(safePrice + taxAmount);
  const netProfit = round2(safePrice - safeCost);
  const marginPct = safePrice > 0 ? round2(((safePrice - safeCost) / safePrice) * 100) : 0;
  const markupPct = safeCost > 0 ? round2(((safePrice - safeCost) / safeCost) * 100) : 0;
  return { cost: safeCost, priceExTax: safePrice, taxRate: effectiveTax, taxAmount, finalPrice, netProfit, marginPct, markupPct };
}

/** Calcula el precio sin impuesto sugerido para lograr un margen sobre venta (% < 100). */
export function suggestPriceFromMargin(cost: number, targetMarginPct: number): number {
  const safeCost = Math.max(0, cost || 0);
  if (safeCost <= 0) return 0;
  const clamped = Math.min(99.5, Math.max(-500, targetMarginPct || 0));
  return round2(safeCost / (1 - clamped / 100));
}

export function extractPriceExTaxFromFinal(finalPrice: number, isTaxable: boolean, taxRate: number): number {
  const safeFinal = Math.max(0, finalPrice || 0);
  const effectiveTax = salesTaxRate(isTaxable, taxRate);
  return round2(safeFinal / (1 + effectiveTax / 100));
}

export interface PricedLineInput {
  quantity: number;
  factor: number;
  unitPrice: number;
  discountAmount: number;
  isTaxable: boolean;
  taxRate: number;
  unitCostBase: number;
}

export interface PricedLineResult {
  gross: number;
  discount: number;
  subtotal: number;
  taxRate: number;
  taxAmount: number;
  total: number;
  baseQuantity: number;
  costTotal: number;
  profit: number;
}

/**
 * Unidades base que descuenta una línea. Un factor como 0.1667 es 1/6 redondeado: se usa la fracción exacta
 * para que seis metros de un tubo de 6 m descuenten un tubo completo (igual que base_quantity en la base).
 */
export function toBaseQuantity(quantity: number, factor: number): number {
  if (factor > 0 && factor < 1) {
    const parts = Math.round(1 / factor);
    if (Math.abs(Math.round(1e4 / parts) / 1e4 - factor) < 1e-9) return round6(quantity / parts);
  }
  return round6(quantity * factor);
}

/** Replica con exactitud el cálculo por línea de process_pos_sale en PostgreSQL (ventas sin IVA). */
export function priceCartLine(line: PricedLineInput): PricedLineResult {
  const gross = round2(line.quantity * line.unitPrice);
  const discount = Math.min(gross, Math.max(0, round2(line.discountAmount)));
  const subtotal = round2(gross - discount);
  const taxRate = salesTaxRate(line.isTaxable, line.taxRate);
  const taxAmount = round2((subtotal * taxRate) / 100);
  const total = round2(subtotal + taxAmount);
  const baseQuantity = toBaseQuantity(line.quantity, line.factor);
  const unitCost = line.unitCostBase * line.factor;
  const costTotal = round2(unitCost * line.quantity);
  const profit = round2(subtotal - costTotal);
  return { gross, discount, subtotal, taxRate, taxAmount, total, baseQuantity, costTotal, profit };
}
