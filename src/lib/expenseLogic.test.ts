import { expect, test } from 'vitest';
import { expenseTotals, filterExpenses, paysFromRegister, validateExpense } from './expenseLogic';
import type { ExpenseRow } from '@/types/database';

const row = (p: Partial<ExpenseRow>): ExpenseRow =>
  ({ id: 'x', category_id: null, description: 'Gasto', amount: 10, payment_method: 'cash', paid_from_register: false, status: 'active', payee: null, reference: null, notes: null, ...p }) as ExpenseRow;

test('validación del gasto', () => {
  const base = { description: 'Luz', amount: 100, payment_method: 'cash' as const, paid_from_register: false, hasOpenSession: false };
  expect(validateExpense(base)).toBeNull();
  expect(validateExpense({ ...base, description: ' ' })).toMatch(/descripción/);
  expect(validateExpense({ ...base, amount: 0 })).toMatch(/mayor a cero/);
  expect(validateExpense({ ...base, amount: 10.555 })).toMatch(/2 decimales/);
  expect(validateExpense({ ...base, paid_from_register: true })).toMatch(/No hay caja abierta/);
  expect(validateExpense({ ...base, paid_from_register: true, payment_method: 'card', hasOpenSession: true })).toMatch(/efectivo/);
  expect(validateExpense({ ...base, paid_from_register: true, hasOpenSession: true })).toBeNull();
});

test('pago en efectivo sale de la caja solo con caja abierta', () => {
  expect(paysFromRegister('cash', true, true)).toBe(true);
  expect(paysFromRegister('cash', true, false)).toBe(false);
  expect(paysFromRegister('transfer', true, true)).toBe(false);
});

test('totales excluyen anulados', () => {
  const t = expenseTotals([row({ amount: 100.1 }), row({ amount: 50, paid_from_register: true }), row({ amount: 999, status: 'voided' })]);
  expect(t).toEqual({ total: 150.1, count: 2, fromRegister: 50, voided: 1 });
});

test('filtros', () => {
  const rows = [
    row({ id: '1', description: 'Pago de luz', category_id: 'c1' }),
    row({ id: '2', description: 'Combustible', payment_method: 'card', category_id: 'c2' }),
    row({ id: '3', description: 'Agua', status: 'voided', category_id: 'c1' }),
  ];
  const name = (id: string | null) => (id === 'c1' ? 'Servicios básicos' : 'Transporte');
  const f = { query: '', categoryId: 'all', method: 'all' as const, status: 'all' as const };
  expect(filterExpenses(rows, { ...f, categoryId: 'c1' }, name).map((r) => r.id)).toEqual(['1', '3']);
  expect(filterExpenses(rows, { ...f, method: 'card' }, name).map((r) => r.id)).toEqual(['2']);
  expect(filterExpenses(rows, { ...f, status: 'active' }, name).map((r) => r.id)).toEqual(['1', '2']);
  expect(filterExpenses(rows, { ...f, query: 'servicios' }, name).map((r) => r.id)).toEqual(['1', '3']);
});
