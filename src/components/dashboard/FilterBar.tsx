import * as Switch from '@radix-ui/react-switch';
import { Calendar, FilterX, Search, X } from 'lucide-react';
import type { CashRegisterRow, CategoryRow, ProfileRow } from '@/types/database';
import { PillTabs } from './PillTabs';

export type DatePreset =
  | 'today'
  | 'yesterday'
  | '7d'
  | 'month'
  | 'prev_month'
  | 'year'
  | 'custom';

export type PaymentFilter = 'all' | 'cash' | 'card' | 'transfer' | 'credit';

export interface DashboardFilters {
  datePreset: DatePreset;
  customFrom: string;
  customTo: string;
  categoryIds: string[];
  paymentFilter: PaymentFilter;
  registerId: string;
  sellerId: string;
  comparePrevious: boolean;
  includeVoidedAndReturns: boolean;
  searchQuery: string;
}

interface FilterBarProps {
  filters: DashboardFilters;
  onChange: (patch: Partial<DashboardFilters>) => void;
  onReset: () => void;
  activeFilterCount: number;
  categories: CategoryRow[];
  registers: CashRegisterRow[];
  sellers: ProfileRow[];
  branchName: string;
  onSearchEnter?: (query: string) => void;
}

function RadixToggle({
  id,
  checked,
  onCheckedChange,
  label,
}: {
  id: string;
  checked: boolean;
  onCheckedChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label htmlFor={id} className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium select-none">
      <Switch.Root
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        className="relative h-5 w-9 shrink-0 cursor-pointer rounded-full border transition-colors focus-visible:outline-2"
        style={{
          backgroundColor: checked ? 'var(--accent)' : 'var(--surface-muted)',
          borderColor: checked ? 'var(--accent)' : 'var(--border-strong)',
        }}
      >
        <Switch.Thumb
          className="block h-3.5 w-3.5 rounded-full transition-transform duration-150"
          style={{
            backgroundColor: checked ? 'var(--accent-ink)' : 'var(--ink-muted)',
            transform: checked ? 'translateX(17px)' : 'translateX(2px)',
          }}
        />
      </Switch.Root>
      <span style={{ color: checked ? 'var(--ink)' : 'var(--ink-muted)' }}>{label}</span>
    </label>
  );
}

export function FilterBar({
  filters,
  onChange,
  onReset,
  activeFilterCount,
  categories,
  registers,
  sellers,
  branchName,
  onSearchEnter,
}: FilterBarProps) {
  const toggleCategory = (catId: string) => {
    const exists = filters.categoryIds.includes(catId);
    const next = exists
      ? filters.categoryIds.filter((id) => id !== catId)
      : [...filters.categoryIds, catId];
    onChange({ categoryIds: next });
  };

  return (
    <div
      className="sticky top-0 z-30 border-b px-4 py-3 backdrop-blur-md lg:px-6"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--bg) 88%, transparent)',
        borderColor: 'var(--border)',
      }}
    >
      <div className="mx-auto max-w-[1440px] space-y-2.5">
        {/* Fila 1: Rango de fechas (PillTabs con layoutId), Buscador instantáneo y Limpiar filtros */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <PillTabs
              layoutId="dash-date-range"
              size="sm"
              value={filters.datePreset}
              onChange={(datePreset) => onChange({ datePreset })}
              options={[
                { value: 'today', label: 'Hoy' },
                { value: 'yesterday', label: 'Ayer' },
                { value: '7d', label: 'Últimos 7 días' },
                { value: 'month', label: 'Este Mes' },
                { value: 'prev_month', label: 'Mes Pasado' },
                { value: 'year', label: 'Este Año' },
                { value: 'custom', label: 'Personalizado', icon: <Calendar size={12} /> },
              ]}
            />

            {filters.datePreset === 'custom' && (
              <div className="flex items-center gap-1.5 text-xs">
                <input
                  type="date"
                  aria-label="Fecha desde"
                  className="field-input min-h-0 w-34 py-1 text-xs"
                  value={filters.customFrom}
                  onChange={(e) => onChange({ customFrom: e.target.value })}
                />
                <span style={{ color: 'var(--ink-muted)' }}>a</span>
                <input
                  type="date"
                  aria-label="Fecha hasta"
                  className="field-input min-h-0 w-34 py-1 text-xs"
                  value={filters.customTo}
                  onChange={(e) => onChange({ customTo: e.target.value })}
                />
              </div>
            )}
          </div>

          <div className="flex flex-1 flex-wrap items-center justify-end gap-2 min-w-[260px]">
            <div className="relative w-full max-w-xs">
              <Search
                size={14}
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
                style={{ color: 'var(--ink-subtle)' }}
              />
              <input
                className="field-input min-h-0 h-9 pr-8 pl-9 text-xs"
                value={filters.searchQuery}
                onChange={(e) => onChange({ searchQuery: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && filters.searchQuery.trim() && onSearchEnter) {
                    e.preventDefault();
                    onSearchEnter(filters.searchQuery.trim());
                  }
                }}
                placeholder="Buscar SKU, producto, #folio, cliente o código 3nStar..."
              />
              {filters.searchQuery && (
                <button
                  type="button"
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 opacity-60 hover:opacity-100"
                  onClick={() => onChange({ searchQuery: '' })}
                  aria-label="Limpiar búsqueda"
                >
                  <X size={13} />
                </button>
              )}
            </div>

            {activeFilterCount > 0 && (
              <button
                type="button"
                className="btn min-h-0 h-8.5 px-2.5 py-1 text-xs"
                onClick={onReset}
              >
                <FilterX size={13} />
                <span>Limpiar filtros</span>
                <span
                  className="rounded-full px-1.5 py-0.2 text-[10px] font-bold tabular-nums"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' }}
                >
                  {activeFilterCount}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Fila 2: Método de pago, Caja / Vendedor / Sucursal e Interruptores rápidos */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <PillTabs
              layoutId="dash-payment-filter"
              size="sm"
              value={filters.paymentFilter}
              onChange={(paymentFilter) => onChange({ paymentFilter })}
              options={[
                { value: 'all', label: 'Todos los pagos' },
                { value: 'cash', label: 'Efectivo' },
                { value: 'card', label: 'Tarjeta' },
                { value: 'transfer', label: 'Transferencia' },
                { value: 'credit', label: 'Crédito / Fiado' },
              ]}
            />

            <select
              aria-label="Filtrar por caja"
              className="field-input min-h-0 h-8 w-auto py-1 text-xs"
              value={filters.registerId}
              onChange={(e) => onChange({ registerId: e.target.value })}
            >
              <option value="all">{branchName} · Todas las cajas</option>
              {registers.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.code})
                </option>
              ))}
            </select>

            <select
              aria-label="Filtrar por vendedor o cajero"
              className="field-input min-h-0 h-8 w-auto py-1 text-xs"
              value={filters.sellerId}
              onChange={(e) => onChange({ sellerId: e.target.value })}
            >
              <option value="all">Todos los vendedores</option>
              {sellers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.full_name} ({s.role})
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <RadixToggle
              id="sw-compare-prev"
              checked={filters.comparePrevious}
              onCheckedChange={(comparePrevious) => onChange({ comparePrevious })}
              label="Comparar con período anterior"
            />
            <RadixToggle
              id="sw-include-voided"
              checked={filters.includeVoidedAndReturns}
              onCheckedChange={(includeVoidedAndReturns) => onChange({ includeVoidedAndReturns })}
              label="Incluir anuladas / devoluciones"
            />
          </div>
        </div>

        {/* Fila 3: Píldoras dinámicas multiselección por Categoría / Departamento real */}
        {categories.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <span className="mr-1 text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              Departamentos:
            </span>
            <button
              type="button"
              onClick={() => onChange({ categoryIds: [] })}
              className="rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors"
              style={{
                backgroundColor: filters.categoryIds.length === 0 ? 'var(--accent)' : 'var(--surface)',
                borderColor: filters.categoryIds.length === 0 ? 'var(--accent)' : 'var(--border)',
                color: filters.categoryIds.length === 0 ? 'var(--accent-ink)' : 'var(--ink-muted)',
              }}
            >
              Todas
            </button>
            {categories.map((cat) => {
              const selected = filters.categoryIds.includes(cat.id);
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => toggleCategory(cat.id)}
                  className="rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors"
                  style={{
                    backgroundColor: selected ? 'var(--accent)' : 'var(--surface)',
                    borderColor: selected ? 'var(--accent)' : 'var(--border)',
                    color: selected ? 'var(--accent-ink)' : 'var(--ink-muted)',
                  }}
                >
                  {cat.name}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
