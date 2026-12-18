import { describe, expect, test } from 'vitest';
import { isGenericCustomer, isSummaryLineName, isTotalsRow, parseSaleDate, toNum } from './salesImportParse';

const local = (iso: string | null) => {
  const d = new Date(iso as string);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()];
};

describe('parseSaleDate', () => {
  test('aaaa-mm-dd sin hora queda el mismo día a las 12:00', () => {
    expect(local(parseSaleDate('2026-12-12'))).toEqual([2026, 12, 12, 12, 0]);
  });
  test('dd/mm/aaaa con hora AM/PM', () => {
    expect(local(parseSaleDate('17/12/2026 07:37 AM'))).toEqual([2026, 12, 17, 7, 37]);
    expect(local(parseSaleDate('16/12/2026 05:09 PM'))).toEqual([2026, 12, 16, 17, 9]);
    expect(local(parseSaleDate('16/12/2026 12:05 AM'))).toEqual([2026, 12, 16, 0, 5]);
  });
  test('Date en medianoche UTC no retrocede un día', () => {
    expect(local(parseSaleDate(new Date(Date.UTC(2026, 11, 12))))).toEqual([2026, 12, 12, 12, 0]);
  });
  test('fechas inválidas', () => {
    expect(parseSaleDate('31/02/2026')).toBeNull();
    expect(parseSaleDate('Total: (29 ventas)')).toBeNull();
  });
});

describe('montos y filas', () => {
  test('toNum con C$ y miles', () => {
    expect(toNum('C$ 8,062.20')).toBe(8062.2);
    expect(toNum('10.00 Unidad')).toBe(10);
    expect(toNum('2,5')).toBe(2.5);
    expect(toNum('')).toBeNaN();
  });
  test('fila de totales', () => {
    expect(isTotalsRow(['Total: (29 ventas del filtro)', 'C$ 8,062.20'])).toBe(true);
    expect(isTotalsRow(['0035', '17/12/2026', 'C$ 80.00'])).toBe(false);
  });
  test('cliente genérico y línea resumen', () => {
    expect(isGenericCustomer('Walk-In Customer')).toBe(true);
    expect(isGenericCustomer('Juan Pérez')).toBe(false);
    expect(isSummaryLineName('Venta migrada (2 artículos)')).toBe(true);
    expect(isSummaryLineName('Martillo')).toBe(false);
  });
});
