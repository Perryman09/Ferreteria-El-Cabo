import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Archive,
  BarChart3,
  Download,
  Layers,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { useApp } from '@/context/AppContext';
import { exportToCsv, exportToPdf, exportToXlsx, type ExportColumn } from '@/lib/exportUtils';
import { formatMoney, formatQty, round2 } from '@/lib/money';
import {
  fetchDeadStockReport,
  fetchReceivablesReport,
  fetchRotationReport,
  fetchSalesReport,
  fetchValuationReport,
} from '@/services/posBackend';
import type {
  ReportDeadStockRow,
  ReportReceivableRow,
  ReportRotationRow,
  ReportSalesRow,
  ReportValuationRow,
} from '@/types/database';

type ReportTab = 'sales' | 'valuation' | 'rotation' | 'dead_stock' | 'receivables';

export function ReportsPage() {
  const { notify } = useApp();

  const [tab, setTab] = useState<ReportTab>('sales');
  const [fromDate, setFromDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return d.toISOString().slice(0, 10);
  });
  const [toDate, setToDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [groupBy, setGroupBy] = useState<'day' | 'brand' | 'category' | 'subcategory' | 'product'>('category');
  const [deadDays, setDeadDays] = useState(60);

  const [salesRows, setSalesRows] = useState<ReportSalesRow[]>([]);
  const [valRows, setValRows] = useState<ReportValuationRow[]>([]);
  const [rotRows, setRotRows] = useState<ReportRotationRow[]>([]);
  const [deadRows, setDeadRows] = useState<ReportDeadStockRow[]>([]);
  const [recRows, setRecRows] = useState<ReportReceivableRow[]>([]);
  const [loading, setLoading] = useState(true);

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const fromIso = `${fromDate}T00:00:00.000Z`;
      const toEnd = new Date(`${toDate}T00:00:00.000Z`);
      toEnd.setUTCDate(toEnd.getUTCDate() + 1);
      const toIso = toEnd.toISOString();

      if (tab === 'sales') {
        setSalesRows(await fetchSalesReport(fromIso, toIso, groupBy));
      } else if (tab === 'valuation') {
        const valGroup = groupBy === 'brand' || groupBy === 'subcategory' ? groupBy : 'category';
        setValRows(await fetchValuationReport(valGroup));
      } else if (tab === 'rotation') {
        setRotRows(await fetchRotationReport(fromIso, toIso));
      } else if (tab === 'dead_stock') {
        setDeadRows(await fetchDeadStockReport(deadDays));
      } else {
        setRecRows(await fetchReceivablesReport());
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setLoading(false);
    }
  }, [tab, fromDate, toDate, groupBy, deadDays, notify]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const salesCols: ExportColumn<ReportSalesRow>[] = [
    { header: 'Agrupación', value: (r) => r.group_name },
    { header: 'Tickets', value: (r) => r.tickets },
    { header: 'Unidades', value: (r) => r.quantity },
    { header: 'Ventas s/IVA (C$)', value: (r) => r.sales },
    { header: 'IVA (C$)', value: (r) => r.tax },
    { header: 'Costo (C$)', value: (r) => r.cost },
    { header: 'Utilidad bruta (C$)', value: (r) => r.profit },
    { header: 'Margen %', value: (r) => (r.sales > 0 ? round2((r.profit / r.sales) * 100) : 0) },
  ];

  const valCols: ExportColumn<ReportValuationRow>[] = [
    { header: 'Agrupación', value: (r) => r.group_name },
    { header: 'SKUs', value: (r) => r.products },
    { header: 'Unidades físicas', value: (r) => r.units },
    { header: 'Valor a costo (C$)', value: (r) => r.cost_value },
    { header: 'Valor a precio venta (C$)', value: (r) => r.retail_value },
  ];

  const rotCols: ExportColumn<ReportRotationRow>[] = [
    { header: 'Producto', value: (r) => r.name },
    { header: 'Unidades vendidas', value: (r) => r.sold },
    { header: 'Stock actual', value: (r) => r.stock },
    { header: 'Índice rotación', value: (r) => r.rotation ?? '-' },
    { header: 'Días de stock', value: (r) => r.days_of_stock ?? '-' },
  ];

  const deadCols: ExportColumn<ReportDeadStockRow>[] = [
    { header: 'Producto', value: (r) => r.name },
    { header: 'Stock inmovilizado', value: (r) => r.stock },
    { header: 'Capital a costo (C$)', value: (r) => r.cost_value },
    {
      header: 'Última venta',
      value: (r) => (r.last_movement ? new Date(r.last_movement).toLocaleDateString('es-NI') : 'Nunca'),
    },
  ];

  const recCols: ExportColumn<ReportReceivableRow>[] = [
    { header: 'Cliente', value: (r) => r.customer_name },
    { header: 'Folio', value: (r) => `#${String(r.folio).padStart(6, '0')}` },
    { header: 'Emisión', value: (r) => new Date(r.created_at).toLocaleDateString('es-NI') },
    { header: 'Vencimiento', value: (r) => r.due_date ?? '-' },
    { header: 'Días mora', value: (r) => r.days_overdue },
    { header: 'Saldo pendiente (C$)', value: (r) => r.balance_due },
  ];

  const handleExport = (format: 'csv' | 'xlsx' | 'pdf') => {
    const run = <T,>(name: string, title: string, cols: ExportColumn<T>[], rows: T[]) => {
      if (format === 'csv') exportToCsv(name, cols, rows);
      else if (format === 'xlsx') exportToXlsx(name, title.slice(0, 28), cols, rows);
      else exportToPdf({ filename: name, title, subtitle: `Rango: ${fromDate} a ${toDate}`, columns: cols, rows });
    };
    if (tab === 'sales') run('reporte-ventas-utilidad', 'Ventas y Utilidad Bruta Real', salesCols, salesRows);
    if (tab === 'valuation') run('inventario-valorizado', 'Inventario Valorizado', valCols, valRows);
    if (tab === 'rotation') run('rotacion-productos', 'Rotación de Productos', rotCols, rotRows);
    if (tab === 'dead_stock') run('articulos-sin-movimiento', `Sin Movimiento (${deadDays} días)`, deadCols, deadRows);
    if (tab === 'receivables') run('cartera-por-cobrar', 'Cartera y Cuentas Vencidas', recCols, recRows);
  };

  const summaryCards = useMemo(() => {
    if (tab === 'sales') {
      const salesSum = round2(salesRows.reduce((a, r) => a + Number(r.sales), 0));
      const profitSum = round2(salesRows.reduce((a, r) => a + Number(r.profit), 0));
      const marginPct = salesSum > 0 ? (profitSum / salesSum) * 100 : 0;
      return {
        heroLabel: 'Ventas netas sin IVA',
        heroVal: salesSum,
        heroFmt: 'currency' as const,
        c2Label: 'Utilidad bruta real',
        c2Val: profitSum,
        c2Fmt: 'currency' as const,
        c3Label: 'Margen ponderado',
        c3Val: marginPct,
        c3Fmt: 'percent' as const,
      };
    }
    if (tab === 'valuation') {
      const retailSum = round2(valRows.reduce((a, r) => a + Number(r.retail_value), 0));
      const costSum = round2(valRows.reduce((a, r) => a + Number(r.cost_value), 0));
      const skuSum = valRows.reduce((a, r) => a + Number(r.products), 0);
      return {
        heroLabel: 'Valor comercial inventario (PVP)',
        heroVal: retailSum,
        heroFmt: 'currency' as const,
        c2Label: 'Capital invertido a costo',
        c2Val: costSum,
        c2Fmt: 'currency' as const,
        c3Label: 'SKUs valorizados',
        c3Val: skuSum,
        c3Fmt: 'integer' as const,
      };
    }
    if (tab === 'rotation') {
      const soldSum = round2(rotRows.reduce((a, r) => a + Number(r.sold), 0));
      const stockSum = round2(rotRows.reduce((a, r) => a + Number(r.stock), 0));
      return {
        heroLabel: 'Unidades desplazadas en período',
        heroVal: soldSum,
        heroFmt: 'decimal' as const,
        c2Label: 'Existencia actual combinada',
        c2Val: stockSum,
        c2Fmt: 'decimal' as const,
        c3Label: 'Referencias analizadas',
        c3Val: rotRows.length,
        c3Fmt: 'integer' as const,
      };
    }
    if (tab === 'dead_stock') {
      const frozenCost = round2(deadRows.reduce((a, r) => a + Number(r.cost_value), 0));
      return {
        heroLabel: 'Capital inmovilizado a costo',
        heroVal: frozenCost,
        heroFmt: 'currency' as const,
        c2Label: 'SKUs sin movimiento',
        c2Val: deadRows.length,
        c2Fmt: 'integer' as const,
        c3Label: 'Ventana de inactividad (días)',
        c3Val: deadDays,
        c3Fmt: 'integer' as const,
      };
    }
    const recSum = round2(recRows.reduce((a, r) => a + Number(r.balance_due), 0));
    const overdueCount = recRows.filter((r) => r.days_overdue > 0).length;
    return {
      heroLabel: 'Cartera pendiente total',
      heroVal: recSum,
      heroFmt: 'currency' as const,
      c2Label: 'Facturas vencidas en mora',
      c2Val: overdueCount,
      c2Fmt: 'integer' as const,
      c3Label: 'Documentos abiertos',
      c3Val: recRows.length,
      c3Fmt: 'integer' as const,
    };
  }, [tab, salesRows, valRows, rotRows, deadRows, deadDays, recRows]);

  return (
    <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Reportes Operativos y Financieros</h1>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
            Ventas, utilidad bruta real, rotación, inventario valorizado, capital inmovilizado y cartera vencida
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button type="button" className="btn text-xs" onClick={() => handleExport('csv')}>
            <Download size={14} /> CSV
          </button>
          <button type="button" className="btn text-xs" onClick={() => handleExport('xlsx')}>
            <Download size={14} /> Excel
          </button>
          <button type="button" className="btn text-xs" onClick={() => handleExport('pdf')}>
            <Download size={14} /> PDF
          </button>
          <button type="button" className="btn text-xs" onClick={() => void loadReport()}>
            <RefreshCw size={14} /> Actualizar
          </button>
        </div>
      </div>

      <PillTabs
        layoutId="reports-module-tabs"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'sales', label: 'Ventas y utilidad bruta', icon: <BarChart3 size={13} /> },
          { value: 'valuation', label: 'Inventario valorizado', icon: <Layers size={13} /> },
          { value: 'rotation', label: 'Rotación de productos', icon: <Activity size={13} /> },
          { value: 'dead_stock', label: 'Sin movimiento', icon: <Archive size={13} /> },
          { value: 'receivables', label: 'Cartera vencida', icon: <Wallet size={13} /> },
        ]}
      />

      {/* Franja ejecutiva dinámica Bento de 3 tarjetas */}
      <div className="grid gap-3.5 sm:grid-cols-3">
        <BentoCard hero className="flex flex-col justify-between p-4">
          <div className="text-xs font-medium" style={{ color: 'var(--hero-muted)' }}>
            {summaryCards.heroLabel}
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={summaryCards.heroVal} format={summaryCards.heroFmt} />
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            {summaryCards.c2Label}
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={summaryCards.c2Val} format={summaryCards.c2Fmt} />
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            {summaryCards.c3Label}
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={summaryCards.c3Val} format={summaryCards.c3Fmt} />
          </div>
        </BentoCard>
      </div>

      {/* Controles de fechas y agrupación */}
      {(tab === 'sales' || tab === 'rotation' || tab === 'valuation' || tab === 'dead_stock') && (
        <BentoCard className="flex flex-wrap items-end gap-3 p-4 text-xs">
          {(tab === 'sales' || tab === 'rotation') && (
            <>
              <div>
                <label className="mb-1 block font-semibold">Desde</label>
                <input
                  type="date"
                  className="field-input text-xs"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold">Hasta</label>
                <input
                  type="date"
                  className="field-input text-xs"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                />
              </div>
            </>
          )}

          {(tab === 'sales' || tab === 'valuation') && (
            <div>
              <label className="mb-1 block font-semibold">Agrupar por</label>
              <select
                className="field-input text-xs"
                value={groupBy}
                onChange={(e) => setGroupBy(e.target.value as typeof groupBy)}
              >
                <option value="category">Categoría</option>
                <option value="subcategory">Subcategoría</option>
                <option value="brand">Marca</option>
                {tab === 'sales' && <option value="product">Producto</option>}
                {tab === 'sales' && <option value="day">Día</option>}
              </select>
            </div>
          )}

          {tab === 'dead_stock' && (
            <div>
              <label className="mb-1 block font-semibold">Días sin ninguna venta</label>
              <select
                className="field-input text-xs"
                value={deadDays}
                onChange={(e) => setDeadDays(Number(e.target.value))}
              >
                <option value={30}>30 días</option>
                <option value={60}>60 días</option>
                <option value={90}>90 días</option>
                <option value={180}>180 días</option>
              </select>
            </div>
          )}
        </BentoCard>
      )}

      {loading ? (
        <BentoCard largeRadius className="p-8 text-center text-xs">
          <span style={{ color: 'var(--ink-muted)' }}>Calculando reporte ejecutivo...</span>
        </BentoCard>
      ) : (
        <BentoCard largeRadius className="overflow-hidden">
          <div className="overflow-x-auto">
            {tab === 'sales' &&
              (salesRows.length === 0 ? (
                <div className="p-8 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
                  No hay ventas registradas en el período seleccionado.
                </div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Agrupación</th>
                      <th className="text-right">Tickets</th>
                      <th className="text-right">Unidades</th>
                      <th className="text-right">Ventas s/IVA</th>
                      <th className="text-right">IVA</th>
                      <th className="text-right">Costo real</th>
                      <th className="text-right">Utilidad bruta</th>
                      <th className="text-right">Margen</th>
                    </tr>
                  </thead>
                  <tbody>
                    {salesRows.map((r) => (
                      <tr key={r.group_key}>
                        <td className="font-semibold">{r.group_name}</td>
                        <td className="text-right tabular-nums">{r.tickets}</td>
                        <td className="text-right tabular-nums">{formatQty(Number(r.quantity))}</td>
                        <td className="text-right font-semibold tabular-nums">{formatMoney(Number(r.sales))}</td>
                        <td className="text-right tabular-nums">{formatMoney(Number(r.tax))}</td>
                        <td className="text-right tabular-nums">{formatMoney(Number(r.cost))}</td>
                        <td className="text-right font-bold tabular-nums" style={{ color: 'var(--ok-ink)' }}>
                          {formatMoney(Number(r.profit))}
                        </td>
                        <td className="text-right font-semibold tabular-nums">
                          {Number(r.sales) > 0 ? `${round2((Number(r.profit) / Number(r.sales)) * 100)}%` : '0%'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}

            {tab === 'valuation' &&
              (valRows.length === 0 ? (
                <div className="p-8 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
                  El catálogo no tiene existencias valorizables todavía.
                </div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Grupo</th>
                      <th className="text-right">SKUs</th>
                      <th className="text-right">Unidades físicas</th>
                      <th className="text-right">Valor a costo</th>
                      <th className="text-right">Valor a precio venta</th>
                    </tr>
                  </thead>
                  <tbody>
                    {valRows.map((r) => (
                      <tr key={r.group_name}>
                        <td className="font-semibold">{r.group_name}</td>
                        <td className="text-right tabular-nums">{r.products}</td>
                        <td className="text-right tabular-nums">{formatQty(Number(r.units))}</td>
                        <td className="text-right font-bold tabular-nums">{formatMoney(Number(r.cost_value))}</td>
                        <td className="text-right font-semibold tabular-nums">{formatMoney(Number(r.retail_value))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}

            {tab === 'rotation' &&
              (rotRows.length === 0 ? (
                <div className="p-8 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
                  Sin datos de rotación disponibles.
                </div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Producto</th>
                      <th className="text-right">Vendido en rango</th>
                      <th className="text-right">Stock actual</th>
                      <th className="text-right">Índice rotación</th>
                      <th className="text-right">Cobertura est. (días)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rotRows.map((r) => (
                      <tr key={r.product_id}>
                        <td className="font-semibold">{r.name}</td>
                        <td className="text-right font-semibold tabular-nums">{formatQty(Number(r.sold))}</td>
                        <td className="text-right tabular-nums">{formatQty(Number(r.stock))}</td>
                        <td className="text-right tabular-nums">{r.rotation ?? '-'}</td>
                        <td className="text-right tabular-nums">{r.days_of_stock ?? '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}

            {tab === 'dead_stock' &&
              (deadRows.length === 0 ? (
                <div className="p-8 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
                  No hay artículos con stock estancado para el umbral elegido.
                </div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Producto</th>
                      <th className="text-right">Stock inmovilizado</th>
                      <th className="text-right">Capital a costo</th>
                      <th>Última venta</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deadRows.map((r) => (
                      <tr key={r.product_id}>
                        <td className="font-semibold">{r.name}</td>
                        <td className="text-right tabular-nums">{formatQty(Number(r.stock))}</td>
                        <td className="text-right font-bold tabular-nums">{formatMoney(Number(r.cost_value))}</td>
                        <td className="tabular-nums">
                          {r.last_movement ? new Date(r.last_movement).toLocaleDateString('es-NI') : 'Sin ventas'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}

            {tab === 'receivables' &&
              (recRows.length === 0 ? (
                <div className="p-8 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
                  No existen cuentas por cobrar pendientes en este momento.
                </div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Cliente</th>
                      <th>Folio</th>
                      <th>Emisión</th>
                      <th>Vencimiento</th>
                      <th className="text-right">Días mora</th>
                      <th className="text-right">Saldo pendiente</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recRows.map((r) => (
                      <tr key={r.sale_id}>
                        <td className="font-semibold">{r.customer_name}</td>
                        <td className="tabular-nums">#{String(r.folio).padStart(6, '0')}</td>
                        <td className="tabular-nums">{new Date(r.created_at).toLocaleDateString('es-NI')}</td>
                        <td className="tabular-nums">{r.due_date ?? '-'}</td>
                        <td
                          className="text-right font-bold tabular-nums"
                          style={{ color: r.days_overdue > 0 ? 'var(--danger-ink)' : undefined }}
                        >
                          {r.days_overdue}
                        </td>
                        <td className="text-right font-bold tabular-nums">{formatMoney(Number(r.balance_due))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}
          </div>
        </BentoCard>
      )}
    </BentoGrid>
  );
}
