import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDownUp,
  CheckCircle2,
  ClipboardList,
  Download,
  Layers,
  Plus,
  Sliders,
  Truck,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs, type PillTabOption } from '@/components/dashboard/PillTabs';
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
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { SupplierOrderModal, type SupplierOrderDraft } from '@/components/supplierOrders/SupplierOrderModal';
import { SupplierOrdersHistory } from '@/components/supplierOrders/SupplierOrdersHistory';

type InventoryTab = 'kardex' | 'reorder' | 'orders' | 'adjust' | 'counts';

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
  const { ctx, catalog, searchIndex, hasPermission, refreshCatalog, notify } = useApp();
  const qtyAllowsDecimal = (id: string | null | undefined) => {
    const it = id ? searchIndex.getById(id) : null;
    return Boolean(it && (it.product.allow_fraction || it.unitAllowsDecimal));
  };

  // /inventory/orders (menú Compras › Pedidos a Proveedor) abre directo la pestaña de pedidos
  const location = useLocation();
  const [tab, setTab] = useState<InventoryTab>(() => (location.pathname === '/inventory/orders' ? 'orders' : 'kardex'));
  useEffect(() => {
    if (location.pathname === '/inventory/orders') setTab('orders');
  }, [location.pathname]);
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

  // Pedido a proveedor
  const [orderModalOpen, setOrderModalOpen] = useState(false);
  const [orderDraft, setOrderDraft] = useState<SupplierOrderDraft | null>(null);
  const [ordersReload, setOrdersReload] = useState(0);

  const canAdjust = hasPermission('inventory.adjust');
  const canCount = hasPermission('inventory.count');
  const canOrder = hasPermission('purchases.manage') || hasPermission('inventory.adjust');

  const openSupplierOrder = (draft: SupplierOrderDraft | null = null) => {
    setOrderDraft(draft);
    setOrderModalOpen(true);
  };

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

  const kpiStats = useMemo(() => {
    let costValuation = 0;
    let nonKitCount = 0;
    for (const p of catalog.products) {
      if (!p.is_kit && p.active) {
        nonKitCount += 1;
        costValuation += Math.max(0, p.stock) * p.cost;
      }
    }
    const inflows = kardexRows.filter((k) => k.quantity > 0).length;
    const outflows = kardexRows.filter((k) => k.quantity < 0).length;
    const reorderInvestment = reorderRows.reduce((acc, r) => acc + r.suggested_qty * r.cost, 0);
    const openCounts = counts.filter((c) => c.status === 'open').length;
    return { costValuation, nonKitCount, inflows, outflows, reorderInvestment, openCounts };
  }, [catalog.products, kardexRows, reorderRows, counts]);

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

  const tabOptions: PillTabOption<InventoryTab>[] = [
    { value: 'kardex', label: 'Kardex inmutable', icon: <ArrowDownUp size={13} />, count: kardexRows.length },
    { value: 'reorder', label: 'Punto de reorden', icon: <AlertTriangle size={13} />, count: reorderRows.length },
    { value: 'orders', label: 'Pedidos a proveedor', icon: <Truck size={13} /> },
    ...(canAdjust ? [{ value: 'adjust' as const, label: 'Ajuste / Merma', icon: <Sliders size={13} /> }] : []),
    ...(canCount
      ? [{ value: 'counts' as const, label: 'Conteo físico', icon: <ClipboardList size={13} />, count: counts.length }]
      : []),
  ];

  const activeCount = counts.find((c) => c.id === activeCountId) ?? null;
  const activeCountRows = countItems.filter((i) => i.count_id === activeCountId);

  return (
    <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Inventario, Kardex y Conteo Físico</h1>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
            Trazabilidad atómica por movimiento, lista de reposición por proveedor y arqueo físico de bodega
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {canOrder && (
            <button
              type="button"
              className="btn btn-charge px-4 py-2.5 text-sm font-bold"
              onClick={() => openSupplierOrder()}
            >
              <Truck size={17} strokeWidth={2.4} /> Pedido a proveedor
            </button>
          )}
          <PillTabs layoutId="inventory-module-tabs" value={tab} onChange={setTab} options={tabOptions} />
        </div>
      </div>

      {/* Franja ejecutiva Bento de 4 tarjetas */}
      <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        <BentoCard hero className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium" style={{ color: 'var(--hero-muted)' }}>
              Valorización en bodega (Costo)
            </span>
            <Layers size={15} style={{ color: 'var(--hero-muted)' }} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={kpiStats.costValuation} format="currency" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--hero-muted)' }}>
            {kpiStats.nonKitCount} SKUs inventariables activos
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Movimientos Kardex en vista</span>
            <ArrowDownUp size={15} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={kardexRows.length} format="integer" />
          </div>
          <div className="mt-2 flex items-center gap-2 text-[11px] tabular-nums">
            <span style={{ color: 'var(--ok-ink)' }}>+{kpiStats.inflows} entradas</span>
            <span style={{ color: 'var(--ink-muted)' }}>·</span>
            <span style={{ color: 'var(--danger-ink)' }}>-{kpiStats.outflows} salidas</span>
          </div>
        </BentoCard>

        <BentoCard
          className="flex flex-col justify-between p-4"
          onClick={() => setTab('reorder')}
        >
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Artículos en reorden (RF-29)</span>
            <AlertTriangle size={15} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={reorderRows.length} format="integer" />
          </div>
          <div className="mt-2 text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
            Reposición sugerida: {formatMoney(kpiStats.reorderInvestment)}
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Jornadas de conteo físico</span>
            <ClipboardList size={15} />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2 tabular-nums">
            <span className="text-2xl font-bold">{counts.length}</span>
            <span
              className="rounded-full border px-2 py-0.5 text-[11px] font-semibold"
              style={{
                backgroundColor: kpiStats.openCounts > 0 ? 'var(--warn-bg)' : 'var(--ok-bg)',
                borderColor: kpiStats.openCounts > 0 ? 'var(--warn-border)' : 'var(--ok-border)',
                color: kpiStats.openCounts > 0 ? 'var(--warn-ink)' : 'var(--ok-ink)',
              }}
            >
              {kpiStats.openCounts > 0 ? `${kpiStats.openCounts} abierto(s)` : 'Al día'}
            </span>
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            Auditoría con motivo por diferencia
          </div>
        </BentoCard>
      </div>

      {loading ? (
        <BentoCard largeRadius className="p-8 text-center text-sm" >
          <span style={{ color: 'var(--ink-muted)' }}>Cargando movimientos e indicadores de inventario...</span>
        </BentoCard>
      ) : (
        <>
          {tab === 'kardex' && (
            <div className="space-y-3">
              <BentoCard className="flex flex-wrap items-center justify-between gap-2 p-3.5">
                <SearchableSelect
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
                </SearchableSelect>

                <div className="flex flex-wrap gap-1.5">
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
              </BentoCard>

              {kardexRows.length === 0 ? (
                <BentoCard largeRadius className="p-8 text-center text-xs" >
                  <span style={{ color: 'var(--ink-muted)' }}>
                    No hay movimientos registrados en el Kardex para el filtro actual.
                  </span>
                </BentoCard>
              ) : (
                <BentoCard largeRadius className="overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="data-table">
                      <thead>
                        <tr className="text-left">
                          <th>Fecha y hora</th>
                          <th>Producto</th>
                          <th>Tipo</th>
                          <th className="text-right">Saldo ant.</th>
                          <th className="text-right">Movimiento</th>
                          <th className="text-right">Saldo nuevo</th>
                          <th className="text-right">Costo unit.</th>
                          <th>Observación</th>
                        </tr>
                      </thead>
                      <tbody>
                        {kardexRows.map((k) => {
                          const positive = k.quantity >= 0;
                          return (
                            <tr key={k.id}>
                              <td className="whitespace-nowrap tabular-nums">
                                {new Date(k.created_at).toLocaleString('es-NI')}
                              </td>
                              <td className="font-semibold">
                                {productMap.get(k.product_id)?.name ?? k.product_id}
                              </td>
                              <td>
                                <span
                                  className="inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium"
                                  style={{
                                    backgroundColor: positive ? 'var(--ok-bg)' : 'var(--surface-muted)',
                                    borderColor: positive ? 'var(--ok-border)' : 'var(--border)',
                                    color: positive ? 'var(--ok-ink)' : 'var(--ink)',
                                  }}
                                >
                                  {KARDEX_LABELS[k.movement_type] ?? k.movement_type}
                                </span>
                              </td>
                              <td className="text-right tabular-nums">{formatQty(k.balance_before)}</td>
                              <td
                                className="text-right font-bold tabular-nums"
                                style={{ color: positive ? 'var(--ok-ink)' : 'var(--danger-ink)' }}
                              >
                                {k.quantity > 0 ? `+${formatQty(k.quantity)}` : formatQty(k.quantity)}
                              </td>
                              <td className="text-right font-bold tabular-nums">{formatQty(k.balance_after)}</td>
                              <td className="text-right tabular-nums">{formatMoney(k.unit_cost)}</td>
                              <td style={{ color: 'var(--ink-muted)' }}>{k.notes ?? '-'}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </BentoCard>
              )}
            </div>
          )}

          {tab === 'reorder' && (
            <div className="space-y-3.5">
              <BentoCard className="flex flex-wrap items-center justify-between gap-2 p-3.5">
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
              </BentoCard>

              {reorderGrouped.length === 0 ? (
                <BentoCard largeRadius className="p-8 text-center text-xs">
                  <span style={{ color: 'var(--ink-muted)' }}>
                    Ningún artículo está por debajo de su stock mínimo en este momento.
                  </span>
                </BentoCard>
              ) : (
                reorderGrouped.map(([supplierName, items]) => (
                  <BentoCard key={supplierName} largeRadius className="overflow-hidden">
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 text-xs font-semibold"
                      style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--divider)' }}
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <AlertTriangle size={14} style={{ color: 'var(--warn-ink)' }} /> {supplierName}
                      </span>
                      <span className="tabular-nums">
                        Inversión estimada:{' '}
                        <strong>{formatMoney(items.reduce((a, i) => a + i.suggested_qty * i.cost, 0))}</strong>
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="data-table">
                        <thead>
                          <tr className="text-left">
                            <th>Producto</th>
                            <th className="text-right">Stock actual</th>
                            <th className="text-right">Mínimo</th>
                            <th className="text-right">Pedido sugerido</th>
                            <th className="text-right">Costo est.</th>
                          </tr>
                        </thead>
                        <tbody>
                          {items.map((r) => (
                            <tr key={r.product_id}>
                              <td className="font-semibold">{r.name}</td>
                              <td className="text-right font-semibold tabular-nums" style={{ color: 'var(--danger-ink)' }}>
                                {formatQty(r.stock)} {r.unit ?? ''}
                              </td>
                              <td className="text-right tabular-nums">{formatQty(r.min_stock)}</td>
                              <td className="text-right font-bold tabular-nums">{formatQty(r.suggested_qty)}</td>
                              <td className="text-right font-medium tabular-nums">
                                {formatMoney(r.suggested_qty * r.cost)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </BentoCard>
                ))
              )}
            </div>
          )}

          {tab === 'orders' && (
            <SupplierOrdersHistory
              reloadToken={ordersReload}
              canManage={canOrder}
              onNew={() => openSupplierOrder()}
              onDuplicate={(draft) => openSupplierOrder(draft)}
              onEdit={(draft) => openSupplierOrder(draft)}
            />
          )}

          {tab === 'adjust' && canAdjust && (
            <BentoCard largeRadius className="max-w-xl p-5">
              <form onSubmit={handleAdjust} className="space-y-3.5">
                <div>
                  <h2 className="text-base font-semibold">Ajuste manual de existencias o merma (RF-30)</h2>
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    Impacta existencias de inmediato y genera un asiento inmutable en el Kardex y bitácora.
                  </p>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold">Producto *</label>
                  <SearchableSelect
                    required
                    className="field-input text-xs"
                    value={adjProductId}
                    onChange={(e) => setAdjProductId(e.target.value)}
                  >
                    <option value="">Seleccione un producto...</option>
                    {catalog.products
                      .filter((p) => !p.is_kit && p.active)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} (Stock actual: {formatQty(p.stock)})
                        </option>
                      ))}
                  </SearchableSelect>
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
                      min={qtyAllowsDecimal(adjProductId) ? 0.001 : 1}
                      step={qtyAllowsDecimal(adjProductId) ? '0.001' : '1'}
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
            </BentoCard>
          )}

          {tab === 'counts' && canCount && (
            <div className="grid gap-4 lg:grid-cols-12">
              <div className="space-y-3 lg:col-span-4">
                <BentoCard className="p-4">
                  <form onSubmit={handleCreateCount} className="space-y-2.5">
                    <div className="text-sm font-semibold">Nuevo conteo físico cíclico / general</div>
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
                </BentoCard>

                <div className="space-y-2">
                  {counts.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setActiveCountId(c.id)}
                      className="bento-card flex w-full cursor-pointer items-center justify-between px-4 py-3 text-left text-xs transition-colors"
                      style={{
                        borderColor: c.id === activeCountId ? 'var(--accent)' : 'var(--border)',
                        backgroundColor: c.id === activeCountId ? 'var(--surface-muted)' : 'var(--surface)',
                      }}
                    >
                      <div>
                        <div className="font-semibold">{c.name}</div>
                        <div style={{ color: 'var(--ink-muted)' }}>
                          {new Date(c.created_at).toLocaleDateString('es-NI')}
                        </div>
                      </div>
                      <span
                        className="rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                        style={{
                          backgroundColor: c.status === 'applied' ? 'var(--ok-bg)' : 'var(--warn-bg)',
                          borderColor: c.status === 'applied' ? 'var(--ok-border)' : 'var(--warn-border)',
                          color: c.status === 'applied' ? 'var(--ok-ink)' : 'var(--warn-ink)',
                        }}
                      >
                        {c.status === 'applied' ? 'Aplicado' : 'Abierto'}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="lg:col-span-8">
                {!activeCount ? (
                  <BentoCard largeRadius className="p-8 text-center text-xs">
                    <span style={{ color: 'var(--ink-muted)' }}>
                      Cree o seleccione una jornada de conteo físico en la columna izquierda.
                    </span>
                  </BentoCard>
                ) : (
                  <BentoCard largeRadius className="overflow-hidden">
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3.5"
                      style={{ borderColor: 'var(--divider)' }}
                    >
                      <div>
                        <div className="text-sm font-semibold">{activeCount.name}</div>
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
                      <table className="data-table">
                        <thead>
                          <tr className="text-left">
                            <th>Producto</th>
                            <th className="text-right">Teórico</th>
                            <th className="text-right">Físico contado</th>
                            <th className="text-right">Diferencia</th>
                            <th>Motivo de diferencia</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeCountRows.map((row) => {
                            const prod = productMap.get(row.product_id);
                            const currentStock = prod?.stock ?? row.expected;
                            const diff = row.counted !== null ? round3(row.counted - currentStock) : 0;
                            const isOpen = activeCount.status === 'open';
                            return (
                              <tr key={row.id}>
                                <td className="font-semibold">{prod?.name ?? row.product_id}</td>
                                <td className="text-right tabular-nums">{formatQty(currentStock)}</td>
                                <td className="text-right">
                                  <input
                                    type="number"
                                    min={0}
                                    step={qtyAllowsDecimal(row.product_id) ? '0.001' : '1'}
                                    disabled={!isOpen}
                                    aria-label={`Conteo físico de ${prod?.name ?? 'producto'}`}
                                    className="h-8 w-24 rounded-lg border px-2 text-right text-xs font-semibold tabular-nums"
                                    style={{
                                      borderColor: 'var(--border)',
                                      backgroundColor: 'var(--surface)',
                                      color: 'var(--ink)',
                                    }}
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
                                  className="text-right font-bold tabular-nums"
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
                                <td>
                                  <input
                                    disabled={!isOpen}
                                    className="h-8 w-full rounded-lg border px-2.5 text-xs"
                                    style={{
                                      borderColor: 'var(--border)',
                                      backgroundColor: 'var(--surface)',
                                      color: 'var(--ink)',
                                    }}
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
                  </BentoCard>
                )}
              </div>
            </div>
          )}
        </>
      )}

      <SupplierOrderModal
        open={orderModalOpen}
        initial={orderDraft}
        onClose={() => setOrderModalOpen(false)}
        onSaved={() => {
          setOrderModalOpen(false);
          setOrdersReload((n) => n + 1);
          setTab('orders');
        }}
      />
    </BentoGrid>
  );
}
