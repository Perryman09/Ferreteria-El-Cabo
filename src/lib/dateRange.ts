/**
 * Rangos de fecha compartidos por los historiales (ventas, compras, caja y gastos).
 * Misma lógica de días locales que los filtros del Dashboard: los límites son
 * medianoche en hora local, nunca UTC, para que de noche no se brinque de día.
 */

export type DateRangePreset =
  | 'all'
  | 'today'
  | 'yesterday'
  | 'this_week'
  | 'last_week'
  | 'this_month'
  | 'last_month'
  | 'last_30'
  | 'this_year'
  | 'custom';

export interface DateRangeValue {
  preset: DateRangePreset;
  /** Solo para 'custom': fecha local aaaa-mm-dd (inclusive). */
  from: string;
  /** Solo para 'custom': fecha local aaaa-mm-dd (inclusive). */
  to: string;
}

export const DATE_RANGE_OPTIONS: { value: DateRangePreset; label: string }[] = [
  { value: 'all', label: 'Todas las fechas' },
  { value: 'today', label: 'Hoy' },
  { value: 'yesterday', label: 'Ayer' },
  { value: 'this_week', label: 'Esta semana' },
  { value: 'last_week', label: 'Semana pasada' },
  { value: 'this_month', label: 'Este mes' },
  { value: 'last_month', label: 'Mes pasado' },
  { value: 'last_30', label: 'Últimos 30 días' },
  { value: 'this_year', label: 'Este año' },
  { value: 'custom', label: 'Personalizado' },
];

const pad = (n: number) => String(n).padStart(2, '0');

/** Fecha local aaaa-mm-dd. */
export function toLocalDayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function addDays(d: Date, days: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
}

function parseDayKey(key: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
  const d = new Date(`${key}T00:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function makeDateRange(preset: DateRangePreset, from = '', to = ''): DateRangeValue {
  return { preset, from, to };
}

export interface ResolvedDateRange {
  /** Primer día incluido, aaaa-mm-dd ('' = sin límite). */
  from: string;
  /** Último día incluido, aaaa-mm-dd ('' = sin límite). */
  to: string;
  /** Inicio en hora local (null = sin límite). */
  start: Date | null;
  /** Fin exclusivo: medianoche del día siguiente a `to` (null = sin límite). */
  end: Date | null;
  /** Texto para encabezados y exportaciones. */
  label: string;
}

const fmtDay = (d: Date) => d.toLocaleDateString('es-NI');

/**
 * Convierte la opción elegida en días concretos. Las semanas empiezan en lunes.
 * `now` solo se pasa en pruebas.
 */
export function resolveDateRange(value: DateRangeValue, now: Date = new Date()): ResolvedDateRange {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let start: Date | null = null;
  let last: Date | null = null; // último día incluido
  const option = DATE_RANGE_OPTIONS.find((o) => o.value === value.preset);
  let label = option?.label ?? '';

  switch (value.preset) {
    case 'all':
      return { from: '', to: '', start: null, end: null, label: 'Todas las fechas' };
    case 'today':
      start = today;
      last = today;
      break;
    case 'yesterday':
      start = addDays(today, -1);
      last = start;
      break;
    case 'this_week': {
      const offset = (today.getDay() + 6) % 7; // lunes = 0
      start = addDays(today, -offset);
      last = addDays(start, 6);
      break;
    }
    case 'last_week': {
      const offset = (today.getDay() + 6) % 7;
      start = addDays(today, -offset - 7);
      last = addDays(start, 6);
      break;
    }
    case 'this_month':
      start = new Date(today.getFullYear(), today.getMonth(), 1);
      last = new Date(today.getFullYear(), today.getMonth() + 1, 0);
      break;
    case 'last_month':
      start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      last = new Date(today.getFullYear(), today.getMonth(), 0);
      break;
    case 'last_30':
      start = addDays(today, -29);
      last = today;
      break;
    case 'this_year':
      start = new Date(today.getFullYear(), 0, 1);
      last = new Date(today.getFullYear(), 11, 31);
      break;
    case 'custom': {
      const f = parseDayKey(value.from);
      const t = parseDayKey(value.to);
      // Si vienen invertidas se ordenan, igual que en el Dashboard.
      if (f && t && t < f) {
        start = t;
        last = f;
      } else {
        start = f;
        last = t;
      }
      if (!start && !last) return { from: '', to: '', start: null, end: null, label: 'Todas las fechas' };
      label = start && last ? `${fmtDay(start)} – ${fmtDay(last)}` : start ? `Desde ${fmtDay(start)}` : `Hasta ${fmtDay(last as Date)}`;
      break;
    }
  }

  return {
    from: start ? toLocalDayKey(start) : '',
    to: last ? toLocalDayKey(last) : '',
    start,
    end: last ? addDays(last, 1) : null,
    label,
  };
}

/** ¿La fecha/hora ISO cae dentro del rango (en días locales)? */
export function isInDateRange(iso: string | null | undefined, range: ResolvedDateRange): boolean {
  if (!range.start && !range.end) return true;
  if (!iso) return false;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return false;
  if (range.start && t < range.start.getTime()) return false;
  if (range.end && t >= range.end.getTime()) return false;
  return true;
}
