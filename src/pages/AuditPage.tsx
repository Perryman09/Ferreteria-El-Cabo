import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { exportToCsv, exportToXlsx, type ExportColumn } from '@/lib/exportUtils';
import { fetchAuditLogs } from '@/services/posBackend';
import type { AuditLogRow } from '@/types/database';

const ACTION_LABELS: Record<string, string> = {
  'cash.open_session': 'Apertura de turno de caja',
  'cash.close_session': 'Cierre de caja cuadrado',
  'cash.close_difference': 'Diferencia en cierre ciego Z',
  'cash.deposit': 'Entrada manual de efectivo',
  'cash.withdrawal': 'Retiro manual de efectivo',
  'cash.drawer_manual_open': 'Apertura manual de gaveta CAJA 3 (Alt+G)',
  'pos.item_removed': 'Eliminación de ítem del carrito POS',
  'pos.cart_cleared': 'Vaciado de carrito POS antes de cobrar',
  'pos.sale_held': 'Venta puesta en espera',
  'pos.price_override': 'Modificación manual de precio en POS',
  'pos.discount_over_cap': 'Descuento superior al tope en POS',
  'pos.drawer_failed': 'Fallo de disparo de gaveta CAJA 3',
  'sales.return': 'Devolución / nota de crédito',
  'sales.void': 'Anulación completa de factura',
  'sales.reprint': 'Reimpresión de copia histórica',
  'product.price_change': 'Cambio de precio de venta en catálogo',
  'purchases.create': 'Registro de factura de compra',
  'inventory.adjust': 'Ajuste manual / merma de inventario',
  'inventory.count_applied': 'Aplicación de conteo físico',
  'customer.credit_change': 'Cambio de cupo o plazo de crédito',
};

export function AuditPage() {
  const { notify } = useApp();
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionFilter, setActionFilter] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setLogs(await fetchAuditLogs(250));
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(
    () => (actionFilter ? logs.filter((l) => l.action === actionFilter) : logs),
    [logs, actionFilter],
  );

  const cols: ExportColumn<AuditLogRow>[] = [
    { header: 'Fecha y hora', value: (r) => new Date(r.created_at).toLocaleString('es-NI') },
    { header: 'Evento', value: (r) => ACTION_LABELS[r.action] ?? r.action },
    { header: 'Código', value: (r) => r.action },
    { header: 'Entidad', value: (r) => r.entity ?? '' },
    { header: 'Usuario ID', value: (r) => r.user_id ?? '' },
    { header: 'Detalles', value: (r) => JSON.stringify(r.details) },
  ];

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3" style={{ borderColor: 'var(--divider)' }}>
        <div>
          <h1 className="text-xl font-bold">Bitácora Inmutable de Auditoría (RF-35)</h1>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Registro protegido contra edición/borrado de anulaciones, cambios de precios, bajas de carrito, aperturas de CAJA 3 y arqueos Z
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <select
            className="field-input w-auto text-xs"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
          >
            <option value="">Todos los eventos ({logs.length})</option>
            {Object.entries(ACTION_LABELS).map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn text-xs"
            disabled={filtered.length === 0}
            onClick={() => exportToCsv('bitacora-auditoria-el-cabo', cols, filtered)}
          >
            <Download size={14} /> CSV
          </button>
          <button
            type="button"
            className="btn text-xs"
            disabled={filtered.length === 0}
            onClick={() => exportToXlsx('bitacora-auditoria-el-cabo', 'Auditoría', cols, filtered)}
          >
            <Download size={14} /> Excel
          </button>
          <button type="button" className="btn text-xs" onClick={() => void load()}>
            <RefreshCw size={14} /> Actualizar
          </button>
        </div>
      </div>

      {loading ? (
        <div className="rounded border p-6 text-sm" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
          Cargando eventos de auditoría...
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded border p-6 text-sm" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
          No hay eventos registrados para el filtro seleccionado.
        </div>
      ) : (
        <div className="overflow-x-auto rounded border" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                <th className="p-2.5">Fecha y hora</th>
                <th className="p-2.5">Acción auditada</th>
                <th className="p-2.5">Entidad</th>
                <th className="p-2.5">Usuario</th>
                <th className="p-2.5">Detalles</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
              {filtered.map((log) => (
                <tr key={log.id}>
                  <td className="p-2.5 whitespace-nowrap">{new Date(log.created_at).toLocaleString('es-NI')}</td>
                  <td className="p-2.5 font-bold">{ACTION_LABELS[log.action] ?? log.action}</td>
                  <td className="p-2.5">{log.entity ?? '-'}</td>
                  <td className="p-2.5 font-mono text-[11px]">{log.user_id?.slice(0, 12) ?? '-'}</td>
                  <td className="p-2.5 font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {JSON.stringify(log.details)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
