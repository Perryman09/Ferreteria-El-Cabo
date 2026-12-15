import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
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

  const totalSalesSum = round2(salesRows.reduce((a, r) => a + Number(r.sales), 0));
  const totalProfitSum = round2(salesRows.reduce((a, r) => a + Number(r.profit), 0));

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3" style={{ borderColor: 'var(--divider)' }}>
        <div>
          <h1 className="text-xl font-bold">Reportes Operativos y Financieros (RF-36)</h1>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Ventas, utilidad bruta real, rotación, inventario valorizado, artículos sin movimiento y cartera vencida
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

      <div className="flex flex-wrap gap-2">
        {(
          [
            ['sales', 'Ventas y utilidad bruta'],
            ['valuation', 'Inventario valorizado'],
            ['rotation', 'Rotación de productos'],
            ['dead_stock', 'Sin movimiento'],
            ['receivables', 'Cartera vencida'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`btn text-xs ${tab === key ? 'btn-primary' : ''}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Controles de fechas y agrupación */}
      <div className="flex flex-wrap items-end gap-3 rounded border p-3 text-xs" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
        {(tab === 'sales' || tab === 'rotation') && (
          <>
            <div>
              <label className="mb-1 block font-semibold">Desde</label>
              <input type="date" className="field-input text-xs" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block font-semibold">Hasta</label>
              <input type="date" className="field-input text-xs" value={toDate} onChange={(e) => setToDate(e.target.value)} />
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

        {tab === 'sales' && salesRows.length > 0 && (
          <div className="ml-auto flex gap-4 text-right">
            <div>
              <div style={{ color: 'var(--ink-muted)' }}>Ventas netas (s/IVA)</div>
              <div className="text-base font-bold">{formatMoney(totalSalesSum)}</div>
            </div>
            <div>
              <div style={{ color: 'var(--ink-muted)' }}>Utilidad bruta real</div>
              <div className="text-base font-bold">{formatMoney(totalProfitSum)}</div>
            </div>
          </div>
        )}
      </div>

      {loading ? (
        <div className="rounded border p-6 text-sm" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
          Calculando reporte...
        </div>
      ) : (
        <div className="overflow-x-auto rounded border" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
          {tab === 'sales' &&
            (salesRows.length === 0 ? (
              <div className="p-6 text-sm">No hay ventas registradas en el período seleccionado.</div>
            ) : (
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                    <th className="p-2.5">Agrupación</th>
                    <th className="p-2.5 text-right">Tickets</th>
                    <th className="p-2.5 text-right">Unidades</th>
                    <th className="p-2.5 text-right">Ventas s/IVA</th>
                    <th className="p-2.5 text-right">IVA</th>
                    <th className="p-2.5 text-right">Costo real</th>
                    <th className="p-2.5 text-right">Utilidad bruta</th>
                    <th className="p-2.5 text-right">Margen</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                  {salesRows.map((r) => (
                    <tr key={r.group_key}>
                      <td className="p-2.5 font-bold">{r.group_name}</td>
                      <td className="p-2.5 text-right">{r.tickets}</td>
                      <td className="p-2.5 text-right">{formatQty(Number(r.quantity))}</td>
                      <td className="p-2.5 text-right font-semibold">{formatMoney(Number(r.sales))}</td>
                      <td className="p-2.5 text-right">{formatMoney(Number(r.tax))}</td>
                      <td className="p-2.5 text-right">{formatMoney(Number(r.cost))}</td>
                      <td className="p-2.5 text-right font-bold">{formatMoney(Number(r.profit))}</td>
                      <td className="p-2.5 text-right">
                        {Number(r.sales) > 0 ? `${round2((Number(r.profit) / Number(r.sales)) * 100)}%` : '0%'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}

          {tab === 'valuation' &&
            (valRows.length === 0 ? (
              <div className="p-6 text-sm">El catálogo no tiene existencias valorizables todavía.</div>
            ) : (
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                    <th className="p-2.5">Grupo</th>
                    <th className="p-2.5 text-right">SKUs</th>
                    <th className="p-2.5 text-right">Unidades físicas</th>
                    <th className="p-2.5 text-right">Valor a costo</th>
                    <th className="p-2.5 text-right">Valor a precio venta</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                  {valRows.map((r) => (
                    <tr key={r.group_name}>
                      <td className="p-2.5 font-bold">{r.group_name}</td>
                      <td className="p-2.5 text-right">{r.products}</td>
                      <td className="p-2.5 text-right">{formatQty(Number(r.units))}</td>
                      <td className="p-2.5 text-right font-bold">{formatMoney(Number(r.cost_value))}</td>
                      <td className="p-2.5 text-right">{formatMoney(Number(r.retail_value))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}

          {tab === 'rotation' &&
            (rotRows.length === 0 ? (
              <div className="p-6 text-sm">Sin datos de rotación disponibles.</div>
            ) : (
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                    <th className="p-2.5">Producto</th>
                    <th className="p-2.5 text-right">Vendido en rango</th>
                    <th className="p-2.5 text-right">Stock actual</th>
                    <th className="p-2.5 text-right">Índice rotación</th>
                    <th className="p-2.5 text-right">Cobertura est. (días)</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                  {rotRows.map((r) => (
                    <tr key={r.product_id}>
                      <td className="p-2.5 font-bold">{r.name}</td>
                      <td className="p-2.5 text-right font-semibold">{formatQty(Number(r.sold))}</td>
                      <td className="p-2.5 text-right">{formatQty(Number(r.stock))}</td>
                      <td className="p-2.5 text-right">{r.rotation ?? '-'}</td>
                      <td className="p-2.5 text-right">{r.days_of_stock ?? '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}

          {tab === 'dead_stock' &&
            (deadRows.length === 0 ? (
              <div className="p-6 text-sm">No hay artículos con stock estancado para el umbral elegido.</div>
            ) : (
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                    <th className="p-2.5">Producto</th>
                    <th className="p-2.5 text-right">Stock inmovilizado</th>
                    <th className="p-2.5 text-right">Capital a costo</th>
                    <th className="p-2.5">Última venta</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                  {deadRows.map((r) => (
                    <tr key={r.product_id}>
                      <td className="p-2.5 font-bold">{r.name}</td>
                      <td className="p-2.5 text-right">{formatQty(Number(r.stock))}</td>
                      <td className="p-2.5 text-right font-bold">{formatMoney(Number(r.cost_value))}</td>
                      <td className="p-2.5">
                        {r.last_movement ? new Date(r.last_movement).toLocaleDateString('es-NI') : 'Sin ventas'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}

          {tab === 'receivables' &&
            (recRows.length === 0 ? (
              <div className="p-6 text-sm">No existen cuentas por cobrar pendientes en este momento.</div>
            ) : (
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                    <th className="p-2.5">Cliente</th>
                    <th className="p-2.5">Folio</th>
                    <th className="p-2.5">Emisión</th>
                    <th className="p-2.5">Vencimiento</th>
                    <th className="p-2.5 text-right">Días mora</th>
                    <th className="p-2.5 text-right">Saldo pendiente</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                  {recRows.map((r) => (
                    <tr key={r.sale_id}>
                      <td className="p-2.5 font-bold">{r.customer_name}</td>
                      <td className="p-2.5">#{String(r.folio).padStart(6, '0')}</td>
                      <td className="p-2.5">{new Date(r.created_at).toLocaleDateString('es-NI')}</td>
                      <td className="p-2.5">{r.due_date ?? '-'}</td>
                      <td
                        className="p-2.5 text-right font-bold"
                        style={{ color: r.days_overdue > 0 ? 'var(--danger-ink)' : undefined }}
                      >
                        {r.days_overdue}
                      </td>
                      <td className="p-2.5 text-right font-bold">{formatMoney(Number(r.balance_due))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
        </div>
      )}
    </div>
  );
}
