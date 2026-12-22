import { useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Edit3, Check } from 'lucide-react';
import { formatMoney, round2 } from '@/lib/money';
import { AnimatedCounter } from './AnimatedCounter';
import { PillTabs } from './PillTabs';

export interface TimeSeriesPoint {
  bucket: string;
  label: string;
  revenue: number;
  cost: number;
  profit: number;
  tickets: number;
}

export interface CategoryBreakdownPoint {
  id: string;
  name: string;
  revenue: number;
  profit: number;
  marginPct: number;
  units: number;
}

export interface PaymentBreakdownPoint {
  method: string;
  label: string;
  amount: number;
  sharePct: number;
  color: string;
}

function compactCurrency(value: number): string {
  if (Math.abs(value) >= 1_000_000) return `C$${(value / 1_000_000).toFixed(1)}M`;
  if (Math.abs(value) >= 1_000) return `C$${(value / 1_000).toFixed(1)}k`;
  return `C$${Math.round(value)}`;
}

export function MiniSparkline({
  data,
  color = '#34d399',
}: {
  data: TimeSeriesPoint[];
  color?: string;
}) {
  const hasPoints = data.some((d) => d.revenue > 0);
  if (!hasPoints) return null;

  return (
    <div className="h-11 w-24 shrink-0">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 2, right: 0, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="heroSparkFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={color} stopOpacity={0.42} />
              <stop offset="95%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <Area
            type="monotone"
            dataKey="revenue"
            stroke={color}
            strokeWidth={2}
            fill="url(#heroSparkFill)"
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function ProfitLossChart({
  data,
  granularityLabel,
  showProfit,
}: {
  showProfit: boolean;
  data: TimeSeriesPoint[];
  granularityLabel: string;
}) {
  const hasActivity = data.some((d) => d.revenue > 0 || d.cost > 0);
  // Margen de ganancia (%) por periodo para la línea del eje derecho
  const chartData = data.map((d) => ({
    ...d,
    marginPct: d.revenue > 0 ? round2((d.profit / d.revenue) * 100) : 0,
  }));

  return (
    <div className="flex h-full flex-col justify-between">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">{showProfit ? 'Ventas, Ganancia y Margen de Ganancia' : 'Ventas'}</h2>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Estado de resultados operativo ({granularityLabel})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: 'var(--chart-revenue)' }} />
            Ventas
          </span>
          {showProfit && (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: 'var(--chart-profit)' }} />
                Ganancia (utilidad bruta)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3.5 rounded" style={{ backgroundColor: 'var(--brand-amber)' }} />
                Margen %
              </span>
            </>
          )}
        </div>
      </div>

      {!hasActivity ? (
        <div
          className="flex h-64 flex-col items-center justify-center rounded-2xl border border-dashed p-6 text-center text-xs"
          style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)' }}
        >
          <p className="font-medium" style={{ color: 'var(--ink)' }}>
            Sin facturación registrada en este intervalo
          </p>
          <p className="mt-1 max-w-xs">
            Cambie el rango de fechas en la barra superior o registre ventas en el Punto de Venta para visualizar la curva P&amp;L.
          </p>
        </div>
      ) : (
        <div className="h-68 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={chartData} margin={{ top: 8, right: 0, left: -12, bottom: 0 }}>
              <defs>
                <linearGradient id="profitFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--chart-profit)" stopOpacity={0.26} />
                  <stop offset="95%" stopColor="var(--chart-profit)" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--chart-grid)" />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 11, fill: 'var(--ink-subtle)' }}
              />
              <YAxis
                yAxisId="money"
                tickFormatter={compactCurrency}
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 11, fill: 'var(--ink-subtle)' }}
              />
              <YAxis
                yAxisId="pct"
                orientation="right"
                tickFormatter={(v: number) => `${v}%`}
                tickLine={false}
                axisLine={false}
                width={42}
                tick={{ fontSize: 11, fill: 'var(--ink-subtle)' }}
              />
              <Tooltip
                cursor={{ fill: 'var(--surface-muted)', opacity: 0.55 }}
                content={({ active, payload, label }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const row = payload[0]?.payload as TimeSeriesPoint | undefined;
                  if (!row) return null;
                  const margin = row.revenue > 0 ? round2((row.profit / row.revenue) * 100) : 0;
                  return (
                    <div
                      className="rounded-xl border p-3 text-xs tabular-nums"
                      style={{
                        backgroundColor: 'var(--surface)',
                        borderColor: 'var(--border)',
                        boxShadow: 'var(--shadow-lg)',
                      }}
                    >
                      <div className="mb-1.5 font-semibold">
                        {label} · {row.tickets} ticket(s)
                      </div>
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-4">
                          <span style={{ color: 'var(--ink-muted)' }}>Ventas:</span>
                          <span className="font-semibold">{formatMoney(row.revenue)}</span>
                        </div>
                        {showProfit && (
                          <>
                            <div className="flex items-center justify-between gap-4 font-semibold" style={{ color: 'var(--ok-ink)' }}>
                              <span>Ganancia:</span>
                              <span>{formatMoney(row.profit)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-4 font-semibold">
                              <span style={{ color: 'var(--ink-muted)' }}>Margen de ganancia:</span>
                              <span>{margin}%</span>
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  );
                }}
              />
              <Bar yAxisId="money" dataKey="revenue" name="Ventas" fill="var(--chart-revenue)" radius={[5, 5, 0, 0]} maxBarSize={30} />
              <Area
                hide={!showProfit}
                yAxisId="money"
                type="monotone"
                dataKey="profit"
                name="Ganancia"
                stroke="var(--chart-profit)"
                strokeWidth={2.2}
                fill="url(#profitFill)"
              />
              <Line
                hide={!showProfit}
                yAxisId="pct"
                type="monotone"
                dataKey="marginPct"
                name="Margen %"
                stroke="var(--brand-amber)"
                strokeWidth={2}
                dot={{ r: 2.5 }}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

export function SemiGaugeChart({
  healthySkus,
  lowSkus,
  outSkus,
  periodSalesTotal,
  periodGoal,
  onUpdateGoal,
}: {
  healthySkus: number;
  lowSkus: number;
  outSkus: number;
  periodSalesTotal: number;
  periodGoal: number;
  onUpdateGoal: (next: number) => void;
}) {
  const [mode, setMode] = useState<'inventory' | 'goal'>('inventory');
  const [editingGoal, setEditingGoal] = useState(false);
  const [goalDraft, setGoalDraft] = useState(String(periodGoal));

  const totalSkus = healthySkus + lowSkus + outSkus;
  const healthPct = totalSkus > 0 ? Math.min(100, Math.max(0, round2((healthySkus / totalSkus) * 100))) : 0;
  const goalPct = periodGoal > 0 ? Math.min(100, Math.max(0, round2((periodSalesTotal / periodGoal) * 100))) : 0;

  const activePct = mode === 'inventory' ? healthPct : goalPct;
  const gaugeData = [
    { name: 'Progreso', value: activePct },
    { name: 'Restante', value: Math.max(0, 100 - activePct) },
  ];

  const primaryColor =
    activePct >= 75 ? 'var(--brand-emerald)' : activePct >= 45 ? 'var(--brand-amber)' : 'var(--brand-rose)';

  return (
    <div className="flex h-full flex-col justify-between">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">
            {mode === 'inventory' ? 'Salud del Inventario' : 'Meta de Ventas'}
          </h2>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            {mode === 'inventory'
              ? 'Disponibilidad óptima sobre catálogo'
              : 'Avance facturado frente a objetivo'}
          </p>
        </div>

        <PillTabs
          layoutId="dashboard-gauge-mode"
          size="sm"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'inventory', label: 'Stock' },
            { value: 'goal', label: 'Meta' },
          ]}
        />
      </div>

      <div className="relative mx-auto my-2 h-40 w-full max-w-[250px]">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={gaugeData}
              dataKey="value"
              cx="50%"
              cy="82%"
              startAngle={180}
              endAngle={0}
              innerRadius="72%"
              outerRadius="98%"
              paddingAngle={0}
              cornerRadius={8}
              stroke="none"
            >
              <Cell fill={primaryColor} />
              <Cell fill="var(--surface-muted)" />
            </Pie>
          </PieChart>
        </ResponsiveContainer>

        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex flex-col items-center text-center">
          <div className="text-2xl font-bold tracking-tight">
            <AnimatedCounter value={activePct} format="percent" decimals={1} />
          </div>
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {mode === 'inventory'
              ? `${healthySkus} de ${totalSkus} SKUs óptimos`
              : `${formatMoney(periodSalesTotal)} / ${formatMoney(periodGoal)}`}
          </div>
        </div>
      </div>

      {mode === 'inventory' ? (
        <div className="grid grid-cols-3 gap-2 text-center text-xs tabular-nums">
          <div className="rounded-xl p-2" style={{ backgroundColor: 'var(--surface-muted)' }}>
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              Óptimos
            </div>
            <div className="font-bold" style={{ color: 'var(--ok-ink)' }}>
              {healthySkus}
            </div>
          </div>
          <div className="rounded-xl p-2" style={{ backgroundColor: 'var(--surface-muted)' }}>
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              Bajo mín.
            </div>
            <div className="font-bold" style={{ color: 'var(--warn-ink)' }}>
              {lowSkus}
            </div>
          </div>
          <div className="rounded-xl p-2" style={{ backgroundColor: 'var(--surface-muted)' }}>
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              Agotados
            </div>
            <div className="font-bold" style={{ color: 'var(--danger-ink)' }}>
              {outSkus}
            </div>
          </div>
        </div>
      ) : (
        <div
          className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs tabular-nums"
          style={{ backgroundColor: 'var(--surface-muted)' }}
        >
          {editingGoal ? (
            <div className="flex w-full items-center gap-1.5">
              <input
                type="number"
                min={100}
                step={500}
                className="field-input h-7 py-0.5 text-right text-xs font-semibold"
                value={goalDraft}
                onChange={(e) => setGoalDraft(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-primary min-h-0 px-2 py-1 text-xs"
                onClick={() => {
                  const num = Number(goalDraft);
                  if (Number.isFinite(num) && num > 0) onUpdateGoal(num);
                  setEditingGoal(false);
                }}
                aria-label="Guardar meta"
              >
                <Check size={13} />
              </button>
            </div>
          ) : (
            <>
              <span style={{ color: 'var(--ink-muted)' }}>
                Meta configurada: <strong style={{ color: 'var(--ink)' }}>{formatMoney(periodGoal)}</strong>
              </span>
              <button
                type="button"
                className="inline-flex items-center gap-1 font-medium hover:underline"
                onClick={() => {
                  setGoalDraft(String(periodGoal));
                  setEditingGoal(true);
                }}
              >
                <Edit3 size={12} /> Ajustar
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function CategoryPerformanceChart({
  data,
  onSelectCategory,
  showProfit,
}: {
  showProfit: boolean;
  data: CategoryBreakdownPoint[];
  onSelectCategory: (categoryId: string) => void;
}) {
  const maxRevenue = Math.max(1, ...data.map((d) => d.revenue));

  return (
    <div className="flex h-full flex-col justify-between">
      <div className="mb-3">
        <h2 className="text-sm font-semibold">{showProfit ? 'Ventas y Margen por Categoría' : 'Ventas por Categoría'}</h2>
        <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          Ingresos netos y rentabilidad real por categoría ferretera
        </p>
      </div>

      {data.length === 0 ? (
        <div
          className="flex h-48 items-center justify-center rounded-2xl border border-dashed p-4 text-center text-xs"
          style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)' }}
        >
          Sin ventas por categoría en el período filtrado.
        </div>
      ) : (
        <div className="space-y-3">
          {data.slice(0, 6).map((cat) => {
            const widthPct = Math.max(4, Math.round((cat.revenue / maxRevenue) * 100));
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => cat.id !== 'uncategorized' && onSelectCategory(cat.id)}
                className="block w-full rounded-xl p-2 text-left transition-colors hover:bg-[var(--surface-muted)]"
              >
                <div className="mb-1 flex items-baseline justify-between gap-2 text-xs tabular-nums">
                  <span className="truncate font-semibold">{cat.name}</span>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-semibold">{formatMoney(cat.revenue)}</span>
                    {showProfit && (
                      <span
                        className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{ backgroundColor: 'var(--ok-bg)', color: 'var(--ok-ink)' }}
                      >
                        {cat.marginPct.toFixed(1)}% mg
                      </span>
                    )}
                  </div>
                </div>
                <div
                  className="h-2 w-full overflow-hidden rounded-full"
                  style={{ backgroundColor: 'var(--surface-muted)' }}
                >
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{
                      width: `${widthPct}%`,
                      backgroundColor: 'var(--chart-revenue)',
                    }}
                  />
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function PaymentDonutChart({
  data,
  totalAmount,
}: {
  data: PaymentBreakdownPoint[];
  totalAmount: number;
}) {
  return (
    <div className="flex h-full flex-col justify-between">
      <div className="mb-2">
        <h2 className="text-sm font-semibold">Desglose por Método de Pago</h2>
        <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          Proporción de cobros en efectivo, tarjeta, transferencia y nota de crédito
        </p>
      </div>

      {data.length === 0 || totalAmount <= 0 ? (
        <div
          className="flex h-48 items-center justify-center rounded-2xl border border-dashed p-4 text-center text-xs"
          style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)' }}
        >
          Sin pagos registrados en el período filtrado.
        </div>
      ) : (
        <div className="grid items-center gap-3 sm:grid-cols-12">
          <div className="relative h-44 sm:col-span-6">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={data}
                  dataKey="amount"
                  nameKey="label"
                  cx="50%"
                  cy="50%"
                  innerRadius="62%"
                  outerRadius="88%"
                  paddingAngle={3}
                  cornerRadius={5}
                  stroke="none"
                >
                  {data.map((entry) => (
                    <Cell key={entry.method} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || !payload[0]) return null;
                    const p = payload[0].payload as PaymentBreakdownPoint;
                    return (
                      <div
                        className="rounded-xl border px-3 py-2 text-xs tabular-nums"
                        style={{
                          backgroundColor: 'var(--surface)',
                          borderColor: 'var(--border)',
                          boxShadow: 'var(--shadow-lg)',
                        }}
                      >
                        <div className="font-semibold">{p.label}</div>
                        <div>
                          {formatMoney(p.amount)} ({p.sharePct.toFixed(1)}%)
                        </div>
                      </div>
                    );
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
              <span className="text-[10px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                Total pagos
              </span>
              <span className="text-xs font-bold tabular-nums">{compactCurrency(totalAmount)}</span>
            </div>
          </div>

          <div className="space-y-2 text-xs tabular-nums sm:col-span-6">
            {data.map((d) => (
              <div key={d.method} className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 truncate">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: d.color }} />
                  <span className="truncate font-medium">{d.label}</span>
                </span>
                <span className="shrink-0 font-semibold">
                  {d.sharePct.toFixed(1)}%
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export interface TopProductPoint {
  productId: string;
  name: string;
  units: number;
  sales: number;
}

/** Gráfico de barras horizontales con el Top de productos más vendidos (período y filtros activos). */
export function TopProductsChart({
  data,
  onSelectProduct,
  limit = 10,
}: {
  data: TopProductPoint[];
  onSelectProduct?: (productId: string) => void;
  limit?: number;
}) {
  const [metric, setMetric] = useState<'sales' | 'units'>('sales');
  const rows = [...data]
    .sort((a, b) => b[metric] - a[metric])
    .slice(0, limit)
    .map((r) => ({ ...r, shortName: r.name.length > 34 ? `${r.name.slice(0, 32)}…` : r.name }));

  return (
    <div className="flex h-full flex-col">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">Productos Más Vendidos</h2>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Top {limit} del período y filtros activos · clic en una barra para ver el producto
          </p>
        </div>
        <PillTabs
          layoutId="top-products-metric"
          value={metric}
          onChange={setMetric}
          options={[
            { value: 'sales', label: 'Ventas C$' },
            { value: 'units', label: 'Unidades' },
          ]}
        />
      </div>

      {rows.length === 0 ? (
        <div
          className="flex h-48 items-center justify-center rounded-2xl border border-dashed p-6 text-center text-xs"
          style={{ borderColor: 'var(--border)', color: 'var(--ink-muted)' }}
        >
          No hay productos vendidos con los filtros seleccionados.
        </div>
      ) : (
        <div className="w-full" style={{ height: Math.max(220, rows.length * 34 + 30) }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 24, left: 8, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="var(--chart-grid)" />
              <XAxis
                type="number"
                tickFormatter={metric === 'sales' ? compactCurrency : undefined}
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 11, fill: 'var(--ink-subtle)' }}
              />
              <YAxis
                type="category"
                dataKey="shortName"
                width={220}
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 12, fill: 'var(--ink)', fontWeight: 600 }}
              />
              <Tooltip
                cursor={{ fill: 'var(--surface-muted)', opacity: 0.55 }}
                content={({ active, payload }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const row = payload[0]?.payload as TopProductPoint | undefined;
                  if (!row) return null;
                  return (
                    <div
                      className="rounded-xl border p-3 text-xs tabular-nums"
                      style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-lg)' }}
                    >
                      <div className="mb-1 font-semibold">{row.name}</div>
                      <div>Ventas: <strong>{formatMoney(row.sales)}</strong></div>
                      <div>Unidades: <strong>{round2(row.units)}</strong></div>
                    </div>
                  );
                }}
              />
              <Bar
                dataKey={metric}
                name={metric === 'sales' ? 'Ventas' : 'Unidades'}
                fill="var(--chart-revenue)"
                radius={[0, 6, 6, 0]}
                maxBarSize={22}
                cursor={onSelectProduct ? 'pointer' : undefined}
                onClick={(entry: unknown) => {
                  const id = (entry as { productId?: string; payload?: { productId?: string } })?.productId
                    ?? (entry as { payload?: { productId?: string } })?.payload?.productId;
                  if (id && onSelectProduct) onSelectProduct(id);
                }}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
