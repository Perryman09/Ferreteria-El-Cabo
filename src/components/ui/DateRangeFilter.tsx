import { CalendarDays } from 'lucide-react';
import {
  DATE_RANGE_OPTIONS,
  resolveDateRange,
  type DateRangePreset,
  type DateRangeValue,
} from '@/lib/dateRange';

interface DateRangeFilterProps {
  value: DateRangeValue;
  onChange: (value: DateRangeValue) => void;
  /** Muestra la opción "Todas las fechas" (por defecto sí). */
  allowAll?: boolean;
  label?: string;
  className?: string;
}

/**
 * Filtro de fecha compartido por los historiales: un combobox con rangos
 * (Hoy, Ayer, Esta semana, …) y, en "Personalizado", los campos Desde / Hasta.
 */
export function DateRangeFilter({ value, onChange, allowAll = true, label = 'Fecha', className = '' }: DateRangeFilterProps) {
  const options = allowAll ? DATE_RANGE_OPTIONS : DATE_RANGE_OPTIONS.filter((o) => o.value !== 'all');
  const resolved = resolveDateRange(value);

  const handlePreset = (preset: DateRangePreset) => {
    if (preset === 'custom') {
      // Al pasar a Personalizado se parte del rango que estaba a la vista.
      const today = resolveDateRange({ preset: 'today', from: '', to: '' });
      onChange({ preset, from: value.from || resolved.from || today.from, to: value.to || resolved.to || today.to });
      return;
    }
    onChange({ preset, from: '', to: '' });
  };

  return (
    <div className={`flex flex-wrap items-end gap-2 ${className}`}>
      <label className="flex flex-col gap-1">
        <span className="inline-flex items-center gap-1 text-sm font-semibold" style={{ color: 'var(--ink)' }}>
          <CalendarDays size={14} style={{ color: 'var(--ink-muted)' }} /> {label}
        </span>
        <select
          aria-label={`${label}: rango`}
          className="field-input w-48 text-base font-semibold"
          value={value.preset}
          onChange={(e) => handlePreset(e.target.value as DateRangePreset)}
          title={value.preset !== 'custom' && value.preset !== 'all' ? `${resolved.from} a ${resolved.to}` : undefined}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>

      {value.preset === 'custom' && (
        <>
          <label className="flex flex-col gap-1">
            <span className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
              Desde
            </span>
            <input
              type="date"
              aria-label="Fecha desde"
              className="field-input w-44 text-base font-semibold tabular-nums"
              value={value.from}
              max={value.to || undefined}
              onChange={(e) => onChange({ ...value, from: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
              Hasta
            </span>
            <input
              type="date"
              aria-label="Fecha hasta"
              className="field-input w-44 text-base font-semibold tabular-nums"
              value={value.to}
              min={value.from || undefined}
              onChange={(e) => onChange({ ...value, to: e.target.value })}
            />
          </label>
        </>
      )}
    </div>
  );
}
