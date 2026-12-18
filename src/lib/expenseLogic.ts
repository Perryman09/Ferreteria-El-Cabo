import { round2 } from '@/lib/money';
import type { ExpensePaymentMethod, ExpenseRow } from '@/types/database';

export const EXPENSE_METHOD_LABEL: Record<ExpensePaymentMethod, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  transfer: 'Transferencia',
  other: 'Otro',
};

/** Valida el formulario de gasto; devuelve el mensaje de error o null. */
export function validateExpense(input: {
  description: string;
  amount: number;
  payment_method: ExpensePaymentMethod;
  paid_from_register: boolean;
  hasOpenSession: boolean;
}): string | null {
  if (!input.description.trim()) return 'Escriba la descripción del gasto.';
  if (!Number.isFinite(input.amount) || input.amount <= 0) return 'El monto debe ser mayor a cero.';
  if (round2(input.amount) !== input.amount && Math.abs(round2(input.amount) - input.amount) > 1e-9)
    return 'El monto admite como máximo 2 decimales.';
  if (input.paid_from_register && input.payment_method !== 'cash') return 'Solo los gastos en efectivo pueden salir de la caja.';
  if (input.paid_from_register && !input.hasOpenSession)
    return 'No hay caja abierta: desmarque «Sale de la caja» o abra la caja primero.';
  return null;
}

/** ¿El gasto sale de la caja? Solo efectivo con caja abierta y la opción marcada. */
export function paysFromRegister(method: ExpensePaymentMethod, wantsRegister: boolean, hasOpenSession: boolean): boolean {
  return method === 'cash' && wantsRegister && hasOpenSession;
}

export interface ExpenseFilter {
  query: string;
  categoryId: string;
  method: 'all' | ExpensePaymentMethod;
  status: 'all' | 'active' | 'voided';
}

export function filterExpenses(rows: ExpenseRow[], f: ExpenseFilter, categoryName: (id: string | null) => string): ExpenseRow[] {
  const q = f.query.trim().toLowerCase();
  return rows.filter((r) => {
    if (f.categoryId !== 'all' && (r.category_id ?? '') !== f.categoryId) return false;
    if (f.method !== 'all' && r.payment_method !== f.method) return false;
    if (f.status !== 'all' && r.status !== f.status) return false;
    if (!q) return true;
    return [r.description, r.payee, r.reference, r.notes, categoryName(r.category_id)]
      .filter(Boolean)
      .some((t) => String(t).toLowerCase().includes(q));
  });
}

/** Totales: solo gastos activos (los anulados no suman). */
export function expenseTotals(rows: ExpenseRow[]): { total: number; count: number; fromRegister: number; voided: number } {
  let total = 0;
  let count = 0;
  let fromRegister = 0;
  let voided = 0;
  for (const r of rows) {
    if (r.status === 'voided') {
      voided += 1;
      continue;
    }
    total = round2(total + r.amount);
    count += 1;
    if (r.paid_from_register) fromRegister = round2(fromRegister + r.amount);
  }
  return { total, count, fromRegister, voided };
}
