import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ClipboardList, Download, Plus, Sliders } from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { exportToCsv, exportToPdf, exportToXlsx, type ExportColumn } from '@/lib/exportUtils';
import { formatMoney, formatQty, round3 } from '@/lib/money';
import {
  adjustInventoryStock,
  applyInventoryCount,
  createInventoryCount,
  fetchInventoryCounts,
  fetchKardex,
  fetchReorderList,
  updateCountItem,
} from '@/services/posBackend';
import type {
  InventoryCountItemRow,
  InventoryCountRow,
  KardexMovementRow,
  KardexType,
  ReorderRow,
} from '@/types/database';

const KARDEX_LABELS: Record<KardexType, string> = {
  initial: 'Saldo inicial',
  sale: 'Venta POS',
  purchase: 'Compra proveedor',
  return: 'Devolución cliente',
  adjustment_in: 'Ajuste entrada',
  adjustment_out: 'Ajuste salida',
  shrinkage: 'Merma / avería',
  count: 'Conteo físico',
};

export function InventoryPage() {
  const { ctx, catalog, hasPermission, refreshCatalog, notify } = useApp();

  const [tab, setTab] = useState<'kardex' | 'reorder' | 'adjust' | 'counts'>('kardex');
  const [selectedProductId, setSelectedProductId] = useState('');
  const [kardexRows, setKardexRows] = useState<KardexMovementRow[]>([]);
  const [reorderRows, setReorderRows] = useState<ReorderRow[]>([]);
  const [counts, setCounts] = useState<InventoryCountRow[]>([]);
  const [countItems, setCountItems] = useState<InventoryCountItemRow[]>([]);
  const [activeCountId, setActiveCountId] = useState<string>('');
  const [loading, setLoading] = useState(true);

  const [adjProductId, setAdjProductId] = useState('');
  const [adjType, setAdjType] = useState<'adjustment_in' | 'adjustment_out' | 'shrinkage'>('adjustment_in');
  const [adjQty, setAdjQty] = useState<number>(1);
  const [adjReason, setAdjReason] = useState('');

  const [newCountName, setNewCountName] = useState('');
  const [newCountNotes, setNewCountNotes] = useState('');
  const [busy, setBusy] = useState(false);

  const canAdjust = hasPermission('inventory.adjust');
  const canCount = hasPermission('inventory.count');

  const productMap = useMemo(() => new Map(catalog.products.map((p) => [p.id, p])), [catalog.products]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [k, r, c] = await Promise.all([
        fetchKardex(selectedProductId || undefined, 250),
        fetchReorderList(),
        fetchInventoryCounts(),
      ]);
      setKardexRows(k);
      setReorderRows(r);
      setCounts(c.counts);
      setCountItems(c.items);
      if (!activeCountId && c.counts[0]) setActiveCountId(c.counts[0].id);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setLoading(false);
    }
  }, [selectedProductId, activeCountId, notify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (!ctx) return null;

  const kardexCols: ExportColumn<KardexMovementRow>[] = [
    { header: 'Fecha y hora', value: (r) => new Date(r.created_at).toLocaleString('es-NI') },
    { header: 'Producto', value: (r) => productMap.get(r.product_id)?.name ?? r.product_id },
    { header: 'Movimiento', value: (r) => KARDEX_LABELS[r.movement_type] ?? r.movement_type },
    { header: 'Saldo anterior', value: (r) => r.balance_before },
    { header: 'Cantidad', value: (r) => r.quantity },
    { header: 'Saldo nuevo', value: (r) => r.balance_after },
    { header: 'Costo unit. (C$)', value: (r) => r.unit_cost },
    { header: 'Detalle / Motivo', value: (r) => r.notes ?? '' },
  ];

  const reorderCols: ExportColumn<ReorderRow>[] = [
    { header: 'Proveedor habitual', value: (r) => r.supplier_name ?? 'Sin proveedor asignado' },
    { header: 'SKU', value: (r) => r.sku ?? '' },
    { header: 'Producto', value: (r) => r.name },
    { header: 'Stock actual', value: (r) => `${r.stock} ${r.unit ?? ''}` },
    { header: 'Stock mínimo', value: (r) => r.min_stock },
    { header: 'Pedido sugerido', value: (r) => r.suggested_qty },
    { header: 'Costo ref. (C$)', value: (r) => r.cost },
    { header: 'Subtotal est. (C$)', value: (r) => Number((r.suggested_qty * r.cost).toFixed(2)) },
  ];

  const handleAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjProductId) return;
    setBusy(true);
    try {
      await adjustInventoryStock(adjProductId, adjQty, adjType, adjReason);
      setAdjReason('');
      setAdjQty(1);
      await Promise.all([refreshCatalog(), loadData()]);
      notify('Ajuste registrado en Kardex y auditoría.', 'ok');
      setTab('kardex');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCount = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { count } = await createInventoryCount(ctx.branch.id, newCountName, newCountNotes, []);
      setNewCountName('');
      setNewCountNotes('');
      await loadData();
      setActiveCountId(count.id);
      notify(`Conteo físico "${count.name}" abierto.`, 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyCount = async (countId: string) => {
    setBusy(true);
    try {
      const adjusted = await applyInventoryCount(countId);
      await Promise.all([refreshCatalog(), loadData()]);
      notify(`Conteo aplicado: ${adjusted} artículo(s) ajustados en Kardex.`, 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const reorderGrouped = useMemo(() => {
    const groups = new Map<string, ReorderRow[]>();
    for (const r of reorderRows) {
      const key = r.supplier_name ?? 'Sin proveedor habitual';
      const list = groups.get(key) ?? [];
      list.push(r);
      groups.set(key, list);
    }
    return [...groups.entries()];
  }, [reorderRows]);

  const activeCount = counts.find((c) => c.id === activeCountId) ?? null;
  const activeCountRows = countItems.filter((i) => i.count_id === activeCountId);

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3" style={{ borderColor: 'var(--divider)' }}>
        <div>
          <h1 className="text-xl font-bold">Inventario, Kardex Inmutable y Conteo Físico</h1>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Trazabilidad por movimiento (RF-28), lista de reposición por proveedor (RF-29) y arqueo físico de bodega (RF-30)
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={`btn text-xs ${tab === 'kardex' ? 'btn-primary' : ''}`}
            onClick={() => setTab('kardex')}
          >
            Kardex (RF-28)
          </button>
          <button
            type="button"
            className={`btn text-xs ${tab === 'reorder' ? 'btn-primary' : ''}`}
            onClick={() => setTab('reorder')}
          >
            Punto de reorden ({reorderRows.length})
          </button>
          {canAdjust && (
            <button
              type="button"
              className={`btn text-xs ${tab === 'adjust' ? 'btn-primary' : ''}`}
              onClick={() => setTab('adjust')}
            >
              <Sliders size={14} /> Ajuste / Merma
            </button>
          )}
          {canCount && (
            <button
              type="button"
              className={`btn text-xs ${tab === 'counts' ? 'btn-primary' : ''}`}
              onClick={() => setTab('counts')}
            >
              <ClipboardList size={14} /> Conteo físico
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="rounded border p-6 text-sm" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
          Cargando movimientos e indicadores de inventario...
        </div>
      ) : (
        <>
          {tab === 'kardex' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <select
                  className="field-input max-w-sm text-xs"
                  value={selectedProductId}
                  onChange={(e) => setSelectedProductId(e.target.value)}
                >
                  <option value="">Todos los productos (últimos 250 movimientos)</option>
                  {catalog.products
                    .filter((p) => !p.is_kit)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} (Stock actual: {formatQty(p.stock)})
                      </option>
                    ))}
                </select>

                <div className="flex gap-1.5">
                  <button
                    type="button"
                    className="btn text-xs"
                    disabled={kardexRows.length === 0}
                    onClick={() => exportToCsv('kardex-el-cabo', kardexCols, kardexRows)}
                  >
                    <Download size={14} /> CSV
                  </button>
                  <button
                    type="button"
                    className="btn text-xs"
                    disabled={kardexRows.length === 0}
                    onClick={() => exportToXlsx('kardex-el-cabo', 'Kardex', kardexCols, kardexRows)}
                  >
                    <Download size={14} /> Excel
                  </button>
                  <button
                    type="button"
                    className="btn text-xs"
                    disabled={kardexRows.length === 0}
                    onClick={() =>
                      exportToPdf({
                        filename: 'kardex-el-cabo',
                        title: 'Historial Kardex de Inventario',
                        columns: kardexCols,
                        rows: kardexRows,
                      })
                    }
                  >
                    <Download size={14} /> PDF
                  </button>
                </div>
              </div>

              {kardexRows.length === 0 ? (
                <div className="rounded border p-6 text-sm" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
                  No hay movimientos registrados en el Kardex para el filtro actual.
                </div>
              ) : (
                <div className="overflow-x-auto rounded border" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                        <th className="p-2.5">Fecha y hora</th>
                        <th className="p-2.5">Producto</th>
                        <th className="p-2.5">Tipo</th>
                        <th className="p-2.5 text-right">Saldo ant.</th>
                        <th className="p-2.5 text-right">Movimiento</th>
                        <th className="p-2.5 text-right">Saldo nuevo</th>
                        <th className="p-2.5 text-right">Costo unit.</th>
                        <th className="p-2.5">Observación</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                      {kardexRows.map((k) => (
                        <tr key={k.id}>
                          <td className="p-2.5 whitespace-nowrap">{new Date(k.created_at).toLocaleString('es-NI')}</td>
                          <td className="p-2.5 font-bold">{productMap.get(k.product_id)?.name ?? k.product_id}</td>
                          <td className="p-2.5">{KARDEX_LABELS[k.movement_type] ?? k.movement_type}</td>
                          <td className="p-2.5 text-right">{formatQty(k.balance_before)}</td>
                          <td
                            className="p-2.5 text-right font-bold"
                            style={{ color: k.quantity >= 0 ? 'var(--ok-ink)' : 'var(--danger-ink)' }}
                          >
                            {k.quantity > 0 ? `+${formatQty(k.quantity)}` : formatQty(k.quantity)}
                          </td>
                          <td className="p-2.5 text-right font-bold">{formatQty(k.balance_after)}</td>
                          <td className="p-2.5 text-right">{formatMoney(k.unit_cost)}</td>
                          <td className="p-2.5" style={{ color: 'var(--ink-muted)' }}>
                            {k.notes ?? '-'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {tab === 'reorder' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  Artículos con stock menor o igual a su mínimo configurado, agrupados por proveedor habitual (RF-29).
                </p>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    className="btn text-xs"
                    disabled={reorderRows.length === 0}
                    onClick={() => exportToXlsx('lista-reposicion-el-cabo', 'Reposición', reorderCols, reorderRows)}
                  >
                    <Download size={14} /> Excel reposición
                  </button>
                  <button
                    type="button"
                    className="btn text-xs"
                    disabled={reorderRows.length === 0}
                    onClick={() =>
                      exportToPdf({
                        filename: 'lista-reposicion-el-cabo',
                        title: 'Lista de Reposición por Punto de Reorden',
                        columns: reorderCols,
                        rows: reorderRows,
                      })
                    }
                  >
                    <Download size={14} /> PDF reposición
                  </button>
                </div>
              </div>

              {reorderGrouped.length === 0 ? (
                <div className="rounded border p-6 text-sm" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
                  Ningún artículo está por debajo de su stock mínimo en este momento.
                </div>
              ) : (
                reorderGrouped.map(([supplierName, items]) => (
                  <div
                    key={supplierName}
                    className="rounded border"
                    style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
                  >
                    <div
                      className="flex items-center justify-between border-b px-3 py-2 text-xs font-bold"
                      style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--divider)' }}
                    >
                      <span className="flex items-center gap-1.5">
                        <AlertTriangle size={14} /> {supplierName}
                      </span>
                      <span>
                        Inversión estimada:{' '}
                        {formatMoney(items.reduce((a, i) => a + i.suggested_qty * i.cost, 0))}
                      </span>
                    </div>
                    <table className="w-full border-collapse text-xs">
                      <thead>
                        <tr className="border-b text-left" style={{ borderColor: 'var(--divider)' }}>
                          <th className="p-2">Producto</th>
                          <th className="p-2 text-right">Stock actual</th>
                          <th className="p-2 text-right">Mínimo</th>
                          <th className="p-2 text-right">Pedido sugerido</th>
                          <th className="p-2 text-right">Costo est.</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                        {items.map((r) => (
                          <tr key={r.product_id}>
                            <td className="p-2 font-bold">{r.name}</td>
                            <td className="p-2 text-right font-semibold" style={{ color: 'var(--danger-ink)' }}>
                              {formatQty(r.stock)} {r.unit ?? ''}
                            </td>
                            <td className="p-2 text-right">{formatQty(r.min_stock)}</td>
                            <td className="p-2 text-right font-bold">{formatQty(r.suggested_qty)}</td>
                            <td className="p-2 text-right">{formatMoney(r.suggested_qty * r.cost)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'adjust' && canAdjust && (
            <form
              onSubmit={handleAdjust}
              className="max-w-xl space-y-3 rounded border p-4"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <h2 className="text-base font-bold">Ajuste manual de existencias o merma (RF-30)</h2>
              <div>
                <label className="mb-1 block text-xs font-semibold">Producto *</label>
                <select
                  required
                  className="field-input text-xs"
                  value={adjProductId}
                  onChange={(e) => setAdjProductId(e.target.value)}
                >
                  <option value="">Seleccione un producto...</option>
                  {catalog.products
                    .filter((p) => !p.is_kit)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} (Stock actual: {formatQty(p.stock)})
                      </option>
                    ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold">Tipo de movimiento</label>
                  <select
                    className="field-input text-xs"
                    value={adjType}
                    onChange={(e) => setAdjType(e.target.value as typeof adjType)}
                  >
                    <option value="adjustment_in">Entrada por ajuste (+)</option>
                    <option value="adjustment_out">Salida por ajuste (-)</option>
                    <option value="shrinkage">Baja por merma o daño (-)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold">Cantidad en unidad base *</label>
                  <input
                    required
                    type="number"
                    min={0.001}
                    step="0.001"
                    className="field-input text-xs"
                    value={adjQty}
                    onChange={(e) => setAdjQty(Number(e.target.value))}
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Motivo obligatorio *</label>
                <input
                  required
                  className="field-input text-xs"
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  placeholder="Ej. Bolsa rota en bodega / Sobrante detectado en recepción"
                />
              </div>
              <div className="flex justify-end">
                <button type="submit" disabled={busy} className="btn btn-primary text-xs">
                  {busy ? 'Aplicando...' : 'Registrar ajuste en Kardex'}
                </button>
              </div>
            </form>
          )}

          {tab === 'counts' && canCount && (
            <div className="grid gap-4 lg:grid-cols-12">
              <div className="space-y-3 lg:col-span-4">
                <form
                  onSubmit={handleCreateCount}
                  className="space-y-2.5 rounded border p-3"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <div className="text-sm font-bold">Nuevo conteo físico cíclico / general</div>
                  <input
                    required
                    className="field-input text-xs"
                    placeholder="Nombre (ej. Conteo Tornillería Dic)"
                    value={newCountName}
                    onChange={(e) => setNewCountName(e.target.value)}
                  />
                  <input
                    className="field-input text-xs"
                    placeholder="Motivo general del arqueo de bodega"
                    value={newCountNotes}
                    onChange={(e) => setNewCountNotes(e.target.value)}
                  />
                  <button type="submit" disabled={busy} className="btn btn-primary w-full text-xs">
                    <Plus size={14} /> Iniciar jornada de conteo
                  </button>
                </form>

                <div className="space-y-1.5">
                  {counts.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setActiveCountId(c.id)}
                      className="flex w-full items-center justify-between rounded border px-3 py-2 text-left text-xs"
                      style={{
                        backgroundColor: c.id === activeCountId ? 'var(--surface-muted)' : 'var(--surface)',
                        borderColor: c.id === activeCountId ? 'var(--accent)' : 'var(--divider)',
                      }}
                    >
                      <div>
                        <div className="font-bold">{c.name}</div>
                        <div style={{ color: 'var(--ink-muted)' }}>
                          {new Date(c.created_at).toLocaleDateString('es-NI')}
                        </div>
                      </div>
                      <span className="font-semibold">{c.status === 'applied' ? 'Aplicado' : 'Abierto'}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="lg:col-span-8">
                {!activeCount ? (
                  <div className="rounded border p-6 text-sm" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
                    Cree o seleccione una jornada de conteo físico a la izquierda.
                  </div>
                ) : (
                  <div className="rounded border" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b p-3" style={{ borderColor: 'var(--divider)' }}>
                      <div>
                        <div className="text-sm font-bold">{activeCount.name}</div>
                        <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                          Compare stock teórico vs conteo físico; toda diferencia exige motivo antes de aplicar.
                        </div>
                      </div>
                      {activeCount.status === 'open' && canAdjust && (
                        <button
                          type="button"
                          disabled={busy}
                          className="btn btn-primary text-xs"
                          onClick={() => void handleApplyCount(activeCount.id)}
                        >
                          <CheckCircle2 size={14} /> Aplicar diferencias a Kardex
                        </button>
                      )}
                    </div>

                    <div className="max-h-[60vh] overflow-y-auto">
                      <table className="w-full border-collapse text-xs">
                        <thead>
                          <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                            <th className="p-2">Producto</th>
                            <th className="p-2 text-right">Teórico</th>
                            <th className="p-2 text-right">Físico contado</th>
                            <th className="p-2 text-right">Diferencia</th>
                            <th className="p-2">Motivo de diferencia</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                          {activeCountRows.map((row) => {
                            const prod = productMap.get(row.product_id);
                            const currentStock = prod?.stock ?? row.expected;
                            const diff = row.counted !== null ? round3(row.counted - currentStock) : 0;
                            const isOpen = activeCount.status === 'open';
                            return (
                              <tr key={row.id}>
                                <td className="p-2 font-semibold">{prod?.name ?? row.product_id}</td>
                                <td className="p-2 text-right">{formatQty(currentStock)}</td>
                                <td className="p-2 text-right">
                                  <input
                                    type="number"
                                    step="0.001"
                                    disabled={!isOpen}
                                    aria-label={`Conteo físico de ${prod?.name ?? 'producto'}`}
                                    className="h-7 w-24 rounded border px-2 text-right font-semibold"
                                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
                                    value={row.counted ?? ''}
                                    placeholder="-"
                                    onChange={(e) => {
                                      const val = e.target.value === '' ? null : Number(e.target.value);
                                      setCountItems((prev) =>
                                        prev.map((x) => (x.id === row.id ? { ...x, counted: val } : x)),
                                      );
                                      void updateCountItem(row.id, val, row.reason);
                                    }}
                                  />
                                </td>
                                <td
                                  className="p-2 text-right font-bold"
                                  style={{
                                    color:
                                      diff === 0
                                        ? 'var(--ink-muted)'
                                        : diff > 0
                                          ? 'var(--ok-ink)'
                                          : 'var(--danger-ink)',
                                  }}
                                >
                                  {row.counted === null ? '-' : diff > 0 ? `+${formatQty(diff)}` : formatQty(diff)}
                                </td>
                                <td className="p-2">
                                  <input
                                    disabled={!isOpen}
                                    className="h-7 w-full rounded border px-2 text-xs"
                                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
                                    placeholder={diff !== 0 ? 'Motivo obligatorio *' : 'Opcional'}
                                    value={row.reason ?? ''}
                                    onChange={(e) => {
                                      const reason = e.target.value;
                                      setCountItems((prev) =>
                                        prev.map((x) => (x.id === row.id ? { ...x, reason } : x)),
                                      );
                                    }}
                                    onBlur={(e) => void updateCountItem(row.id, row.counted, e.target.value || null)}
                                  />
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
