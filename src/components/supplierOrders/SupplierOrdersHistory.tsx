import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  MessageCircle,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { BentoCard } from '@/components/dashboard/BentoCard';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { ActionsMenu } from '@/components/ui/ActionsMenu';
import { LargeModal } from '@/components/ui/LargeModal';
import { useApp } from '@/context/AppContext';
import { formatQty } from '@/lib/money';
import {
  exportSupplierOrderPdf,
  exportSupplierOrderPdfFile,
  exportSupplierOrderXlsx,
  supplierOrderFolio,
  supplierOrderWhatsAppMessage,
  type SupplierOrderHeader,
} from '@/lib/supplierOrderExport';
import { deleteSupplierOrder, fetchSupplierOrders, setSupplierOrderStatus } from '@/services/posBackend';
import type { SupplierOrderItemRow, SupplierOrderRow } from '@/types/database';
import type { SupplierOrderDraft } from './SupplierOrderModal';

type StatusTab = 'all' | 'pending' | 'received';

interface SupplierOrdersHistoryProps {
  /** Cambia este valor para volver a cargar el historial. */
  reloadToken: number;
  canManage: boolean;
  onNew: () => void;
  onDuplicate: (draft: SupplierOrderDraft) => void;
}

function headerOf(o: SupplierOrderRow): SupplierOrderHeader {
  return { folio: o.folio, supplierName: o.supplier_name, orderDate: o.order_date, notes: o.notes };
}

export function SupplierOrdersHistory({ reloadToken, canManage, onNew, onDuplicate }: SupplierOrdersHistoryProps) {
  const { ctx, catalog, notify } = useApp();

  const [orders, setOrders] = useState<SupplierOrderRow[]>([]);
  const [orderItems, setOrderItems] = useState<SupplierOrderItemRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusTab, setStatusTab] = useState<StatusTab>('all');
  const [query, setQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [viewing, setViewing] = useState<SupplierOrderRow | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSupplierOrders();
      setOrders(res.orders);
      setOrderItems(res.items);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadData();
  }, [loadData, reloadToken]);

  const itemsByOrder = useMemo(() => {
    const map = new Map<string, SupplierOrderItemRow[]>();
    for (const it of orderItems) {
      const cur = map.get(it.order_id);
      if (cur) cur.push(it);
      else map.set(it.order_id, [it]);
    }
    return map;
  }, [orderItems]);

  const counts = useMemo(
    () => ({
      pending: orders.filter((o) => o.status === 'pending').length,
      received: orders.filter((o) => o.status === 'received').length,
    }),
    [orders],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^#/, '');
    return orders.filter((o) => {
      if (statusTab !== 'all' && o.status !== statusTab) return false;
      if (dateFrom && o.order_date < dateFrom) return false;
      if (dateTo && o.order_date > dateTo) return false;
      if (!q) return true;
      const items = itemsByOrder.get(o.id) ?? [];
      return (
        String(o.folio).includes(q) ||
        supplierOrderFolio(o.folio).includes(q) ||
        (o.supplier_name ?? '').toLowerCase().includes(q) ||
        (o.notes ?? '').toLowerCase().includes(q) ||
        items.some((i) => i.description.toLowerCase().includes(q) || (i.sku ?? '').toLowerCase().includes(q))
      );
    });
  }, [orders, statusTab, query, dateFrom, dateTo, itemsByOrder]);

  if (!ctx) return null;

  const handlePdf = (o: SupplierOrderRow) => exportSupplierOrderPdf(headerOf(o), itemsByOrder.get(o.id) ?? []);
  const handleXlsx = (o: SupplierOrderRow) => exportSupplierOrderXlsx(headerOf(o), itemsByOrder.get(o.id) ?? []);

  // WhatsApp: mismo flujo que Cotizaciones. Si el equipo permite compartir archivos se adjunta el PDF;
  // si no, se descarga el PDF y se abre el chat del proveedor para adjuntarlo.
  const handleWhatsApp = async (o: SupplierOrderRow) => {
    const supplier = o.supplier_id ? catalog.suppliers.find((s) => s.id === o.supplier_id) : undefined;
    const digits = (supplier?.phone ?? '').replace(/\D/g, '');
    const phone = digits.length === 8 ? `505${digits}` : digits;
    const folio = supplierOrderFolio(o.folio);
    const items = itemsByOrder.get(o.id) ?? [];
    const message = supplierOrderWhatsAppMessage(ctx.branch.name, headerOf(o), items);
    const file = exportSupplierOrderPdfFile(headerOf(o), items);

    if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: `Pedido a proveedor #${folio}`, text: message });
      } catch (err) {
        if (!(err instanceof DOMException && err.name === 'AbortError')) {
          notify('No se pudo compartir el PDF. Intente con el botón PDF.', 'danger');
        }
      }
      return;
    }

    const blobUrl = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = file.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);

    const text = `${message}\n\nLe adjunto el pedido en PDF.`;
    const encoded = encodeURIComponent(text);
    const url = phone ? `https://wa.me/${phone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
    window.open(url, '_blank', 'noopener,noreferrer');
    notify(`Se descargó ${file.name}. Adjúntelo en el chat de WhatsApp que se abrió.`, 'ok');
  };

  const handleToggleStatus = async (o: SupplierOrderRow) => {
    const next = o.status === 'pending' ? 'received' : 'pending';
    try {
      await setSupplierOrderStatus(o.id, next);
      await loadData();
      if (viewing?.id === o.id) setViewing(null);
      notify(
        `Pedido #${supplierOrderFolio(o.folio)} marcado como ${next === 'received' ? 'Recibido' : 'Pendiente'}.`,
        'ok',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const handleDuplicate = (o: SupplierOrderRow) => {
    const quantities: Record<string, number> = {};
    let skipped = 0;
    for (const it of itemsByOrder.get(o.id) ?? []) {
      if (it.product_id && catalog.products.some((p) => p.id === it.product_id)) {
        quantities[it.product_id] = (quantities[it.product_id] ?? 0) + it.quantity;
      } else {
        skipped += 1;
      }
    }
    if (skipped > 0) notify(`${skipped} producto(s) ya no existen en el catálogo y no se copiaron.`, 'warn');
    setViewing(null);
    onDuplicate({ supplierId: o.supplier_id, notes: o.notes ?? '', quantities });
  };

  const handleDelete = async (o: SupplierOrderRow) => {
    if (!window.confirm(`¿Eliminar el pedido a proveedor #${supplierOrderFolio(o.folio)}? Esta acción no se puede deshacer.`)) return;
    try {
      await deleteSupplierOrder(o.id);
      await loadData();
      if (viewing?.id === o.id) setViewing(null);
      notify(`Pedido #${supplierOrderFolio(o.folio)} eliminado.`, 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const statusPill = (o: SupplierOrderRow) => {
    const received = o.status === 'received';
    return (
      <span
        className="inline-flex rounded-full border px-2.5 py-0.5 text-sm font-bold"
        style={{
          backgroundColor: received ? 'var(--ok-bg)' : 'var(--warn-bg)',
          borderColor: received ? 'var(--ok-border)' : 'var(--warn-border)',
          color: received ? 'var(--ok-ink)' : 'var(--warn-ink)',
        }}
      >
        {received ? 'Recibido' : 'Pendiente'}
      </span>
    );
  };

  const viewingItems = viewing ? itemsByOrder.get(viewing.id) ?? [] : [];

  return (
    <div className="space-y-3">
      {/* Filtros */}
      <BentoCard className="flex flex-wrap items-center justify-between gap-3 p-3.5">
        <PillTabs
          layoutId="supplier-orders-status-tabs"
          size="sm"
          value={statusTab}
          onChange={setStatusTab}
          options={[
            { value: 'all', label: 'Todos', count: orders.length },
            { value: 'pending', label: 'Pendientes', count: counts.pending },
            { value: 'received', label: 'Recibidos', count: counts.received },
          ]}
        />
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-64">
            <Search
              size={16}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
              style={{ color: 'var(--ink-subtle)' }}
            />
            <input
              className="field-input pl-9 text-sm font-medium"
              placeholder="Buscar folio, proveedor o producto..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <input
            type="date"
            className="field-input w-40 text-sm font-medium tabular-nums"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            title="Fecha desde"
          />
          <input
            type="date"
            className="field-input w-40 text-sm font-medium tabular-nums"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            title="Fecha hasta"
          />
          {(query || dateFrom || dateTo || statusTab !== 'all') && (
            <button
              type="button"
              className="btn text-sm font-semibold"
              onClick={() => {
                setQuery('');
                setDateFrom('');
                setDateTo('');
                setStatusTab('all');
              }}
            >
              <X size={15} /> Limpiar
            </button>
          )}
          {canManage && (
            <button type="button" className="btn btn-charge text-sm font-bold" onClick={onNew}>
              <Plus size={16} /> Pedido a proveedor
            </button>
          )}
        </div>
      </BentoCard>

      {/* Tabla */}
      {loading ? (
        <BentoCard largeRadius className="p-8 text-center text-base font-semibold">
          <span style={{ color: 'var(--ink-muted)' }}>Cargando pedidos a proveedor...</span>
        </BentoCard>
      ) : filtered.length === 0 ? (
        <BentoCard largeRadius className="p-8 text-center text-base font-semibold">
          <span style={{ color: 'var(--ink-muted)' }}>No hay pedidos a proveedor en esta vista.</span>
        </BentoCard>
      ) : (
        <BentoCard largeRadius className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="data-table text-sm">
              <thead>
                <tr className="text-left">
                  <th>Folio</th>
                  <th>Proveedor</th>
                  <th>Artículos</th>
                  <th>Fecha</th>
                  <th>Estado</th>
                  <th>Nota</th>
                  <th className="text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((o) => {
                  const items = itemsByOrder.get(o.id) ?? [];
                  return (
                    <tr key={o.id}>
                      <td>
                        <button
                          type="button"
                          onClick={() => setViewing(o)}
                          className="cursor-pointer border-0 bg-transparent p-0 font-bold tabular-nums hover:underline"
                          style={{ color: 'var(--ink)' }}
                        >
                          #{supplierOrderFolio(o.folio)}
                        </button>
                      </td>
                      <td className="font-semibold">{o.supplier_name ?? 'Sin proveedor'}</td>
                      <td className="font-medium" style={{ color: 'var(--ink-muted)' }}>
                        {items.length} ítem(s)
                      </td>
                      <td className="font-medium tabular-nums">{o.order_date}</td>
                      <td>{statusPill(o)}</td>
                      <td className="max-w-64 truncate font-medium" title={o.notes ?? ''}>
                        {o.notes ?? '—'}
                      </td>
                      <td className="text-right">
                        <ActionsMenu
                          items={[
                            { label: 'Ver', icon: <Eye size={15} />, onClick: () => setViewing(o) },
                            { label: 'PDF', icon: <Download size={15} />, onClick: () => handlePdf(o) },
                            { label: 'Excel', icon: <FileSpreadsheet size={15} />, onClick: () => handleXlsx(o) },
                            { label: 'WhatsApp', icon: <MessageCircle size={15} />, onClick: () => void handleWhatsApp(o) },
                            {
                              label: o.status === 'pending' ? 'Marcar como recibido' : 'Marcar como pendiente',
                              icon: o.status === 'pending' ? <CheckCircle2 size={15} /> : <RotateCcw size={15} />,
                              onClick: () => void handleToggleStatus(o),
                              hidden: !canManage,
                            },
                            { label: 'Duplicar', icon: <Copy size={15} />, onClick: () => handleDuplicate(o), hidden: !canManage },
                            {
                              label: 'Eliminar',
                              icon: <Trash2 size={15} />,
                              onClick: () => void handleDelete(o),
                              hidden: !canManage,
                              danger: true,
                            },
                          ]}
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

      {/* Detalle del pedido */}
      <LargeModal
        open={viewing !== null}
        onClose={() => setViewing(null)}
        maxWidth="max-w-4xl"
        title={viewing ? `Pedido a proveedor #${supplierOrderFolio(viewing.folio)}` : ''}
        subtitle={
          viewing ? (
            <span className="inline-flex flex-wrap items-center gap-2">
              {viewing.supplier_name ?? 'Sin proveedor'} · Fecha: {viewing.order_date} · {statusPill(viewing)}
            </span>
          ) : undefined
        }
        footer={
          viewing ? (
            <>
              <button type="button" className="btn text-sm font-semibold" onClick={() => handlePdf(viewing)}>
                <Download size={15} /> PDF
              </button>
              <button type="button" className="btn text-sm font-semibold" onClick={() => handleXlsx(viewing)}>
                <FileSpreadsheet size={15} /> Excel
              </button>
              <button type="button" className="btn text-sm font-semibold" onClick={() => void handleWhatsApp(viewing)}>
                <MessageCircle size={15} /> WhatsApp
              </button>
              {canManage && (
                <>
                  <button type="button" className="btn text-sm font-semibold" onClick={() => handleDuplicate(viewing)}>
                    <Copy size={15} /> Duplicar
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary text-sm font-bold"
                    onClick={() => void handleToggleStatus(viewing)}
                  >
                    {viewing.status === 'pending' ? <CheckCircle2 size={15} /> : <RotateCcw size={15} />}
                    {viewing.status === 'pending' ? 'Marcar como recibido' : 'Marcar como pendiente'}
                  </button>
                </>
              )}
            </>
          ) : undefined
        }
      >
        {viewing && (
          <>
            {viewing.notes && (
              <div
                className="rounded-xl border px-3.5 py-2.5 text-sm font-medium"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
              >
                <strong>Nota:</strong> {viewing.notes}
              </div>
            )}
            <div className="overflow-hidden rounded-xl border" style={{ borderColor: 'var(--border)' }}>
              <table className="data-table text-sm">
                <thead>
                  <tr className="text-left">
                    <th>Código / SKU</th>
                    <th>Descripción</th>
                    <th>Marca</th>
                    <th>Categoría</th>
                    <th className="text-right">Cantidad a pedir</th>
                  </tr>
                </thead>
                <tbody>
                  {viewingItems.map((it) => (
                    <tr key={it.id}>
                      <td className="font-semibold tabular-nums">{it.sku ?? '—'}</td>
                      <td className="font-semibold">{it.description}</td>
                      <td className="font-medium">{it.brand_name ?? '—'}</td>
                      <td className="font-medium">{it.category_name ?? '—'}</td>
                      <td className="text-right text-base font-bold tabular-nums">
                        {formatQty(it.quantity)} {it.unit_name ?? ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </LargeModal>
    </div>
  );
}
