import { expect, test } from 'vitest';
import { isInDateRange, makeDateRange, resolveDateRange } from './dateRange';

// Miércoles 17 de diciembre de 2026, 22:30 hora local
const now = new Date(2026, 11, 17, 22, 30);
const r = (p: Parameters<typeof makeDateRange>[0], from = '', to = '') => resolveDateRange(makeDateRange(p, from, to), now);

test('rangos predefinidos en días locales', () => {
  expect(r('all')).toMatchObject({ from: '', to: '', start: null, end: null });
  expect(r('today')).toMatchObject({ from: '2026-12-17', to: '2026-12-17' });
  expect(r('yesterday')).toMatchObject({ from: '2026-12-16', to: '2026-12-16' });
  expect(r('this_week')).toMatchObject({ from: '2026-12-14', to: '2026-12-20' });
  expect(r('last_week')).toMatchObject({ from: '2026-12-07', to: '2026-12-13' });
  expect(r('this_month')).toMatchObject({ from: '2026-12-01', to: '2026-12-31' });
  expect(r('last_month')).toMatchObject({ from: '2026-11-01', to: '2026-11-30' });
  expect(r('last_30')).toMatchObject({ from: '2026-11-18', to: '2026-12-17' });
  expect(r('this_year')).toMatchObject({ from: '2026-01-01', to: '2026-12-31' });
});

test('la semana empieza en lunes también si hoy es domingo', () => {
  const sunday = new Date(2026, 11, 20, 9, 0);
  expect(resolveDateRange(makeDateRange('this_week'), sunday)).toMatchObject({ from: '2026-12-14', to: '2026-12-20' });
});

test('mes pasado en enero cae en diciembre del año anterior', () => {
  const jan = new Date(2027, 0, 5);
  expect(resolveDateRange(makeDateRange('last_month'), jan)).toMatchObject({ from: '2026-12-01', to: '2026-12-31' });
});

test('personalizado: inclusivo, abierto y con fechas invertidas', () => {
  expect(r('custom', '2026-12-01', '2026-12-05')).toMatchObject({ from: '2026-12-01', to: '2026-12-05' });
  expect(r('custom', '2026-12-05', '2026-12-01')).toMatchObject({ from: '2026-12-01', to: '2026-12-05' });
  expect(r('custom', '2026-12-01', '')).toMatchObject({ from: '2026-12-01', to: '', end: null });
  expect(r('custom', '', '')).toMatchObject({ from: '', to: '', start: null });
});

test('isInDateRange usa fin exclusivo a medianoche local', () => {
  const range = r('today');
  expect(isInDateRange(new Date(2026, 11, 17, 0, 0).toISOString(), range)).toBe(true);
  expect(isInDateRange(new Date(2026, 11, 17, 23, 59).toISOString(), range)).toBe(true);
  expect(isInDateRange(new Date(2026, 11, 18, 0, 0).toISOString(), range)).toBe(false);
  expect(isInDateRange(null, range)).toBe(false);
  expect(isInDateRange(null, r('all'))).toBe(true);
});
