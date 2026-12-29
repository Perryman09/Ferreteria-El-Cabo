import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, Download, RefreshCw, ShieldAlert, Vault } from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { useApp } from '@/context/AppContext';
import { exportToCsv, exportToXlsx, type ExportColumn } from '@/lib/exportUtils';
import { fetchAuditLogs } from '@/services/posBackend';
import type { AuditLogRow } from '@/types/database';
import { SearchableSelect } from '@/components/ui/SearchableSelect';

const ACTION_LABELS: Record<string, string> = {
  'cash.open_session': 'Apertura de turno de caja',
  'cash.close_session': 'Cierre de caja cuadrado',
  'cash.close_difference': 'Diferencia en cierre ciego Z',
  'cash.deposit': 'Entrada manual de efectivo',
  'cash.withdrawal': 'Retiro manual de efectivo',
  'cash.exchange': 'Cambio de billete en caja',
  'settings.usd_rate': 'Cambio de la tasa del dólar',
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
  'sales.date_changed': 'Cambio de fecha de una venta',
  'product.price_change': 'Cambio de precio de venta en catálogo',
  'purchases.create': 'Registro de factura de compra',
  'inventory.adjust': 'Ajuste manual / merma de inventario',
  'inventory.count_applied': 'Aplicación de conteo físico',
  'customer.credit_change': 'Cambio de cupo o plazo de crédito',
};

const SENSITIVE_ACTIONS = new Set([
  'cash.close_difference',
  'cash.drawer_manual_open',
  'pos.price_override',
  'pos.discount_over_cap',
  'pos.drawer_failed',
  'sales.void',
  'sales.date_changed',
  'sales.return',
  'inventory.adjust',
]);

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

  const stats = useMemo(() => {
    const cashEvents = logs.filter((l) => l.action.startsWith('cash.')).length;
    const sensitiveEvents = logs.filter((l) => SENSITIVE_ACTIONS.has(l.action)).length;
    return { cashEvents, sensitiveEvents };
  }, [logs]);

  const cols: ExportColumn<AuditLogRow>[] = [
    { header: 'Fecha y hora', value: (r) => new Date(r.created_at).toLocaleString('es-NI') },
    { header: 'Evento', value: (r) => ACTION_LABELS[r.action] ?? r.action },
    { header: 'Código', value: (r) => r.action },
    { header: 'Entidad', value: (r) => r.entity ?? '' },
    { header: 'Usuario ID', value: (r) => r.user_id ?? '' },
    { header: 'Detalles', value: (r) => JSON.stringify(r.details) },
  ];

  return (
    <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Bitácora Inmutable de Auditoría</h1>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
            Trazabilidad de anulaciones, cambios de precios, bajas de carrito, aperturas de CAJA 3 y arqueos Z
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <SearchableSelect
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
          </SearchableSelect>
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

      <div className="grid gap-3.5 sm:grid-cols-3">
        <BentoCard hero className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium" style={{ color: 'var(--hero-muted)' }}>
              Eventos registrados en bitácora
            </span>
            <ShieldAlert size={15} style={{ color: 'var(--hero-muted)' }} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={filtered.length} format="integer" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--hero-muted)' }}>
            Protegidos contra borrado o modificación (RNF-07)
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Operaciones de caja y gaveta CAJA 3</span>
            <Vault size={15} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={stats.cashEvents} format="integer" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            Turnos, entradas/retiros y pulsos RJ11
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Acciones sensibles supervisadas</span>
            <AlertCircle size={15} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={stats.sensitiveEvents} format="integer" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            Anulaciones, cambios de precio, diferencias Z y mermas
          </div>
        </BentoCard>
      </div>

      {loading ? (
        <BentoCard largeRadius className="p-8 text-center text-xs">
          <span style={{ color: 'var(--ink-muted)' }}>Cargando eventos de auditoría...</span>
        </BentoCard>
      ) : filtered.length === 0 ? (
        <BentoCard largeRadius className="p-8 text-center text-xs">
          <span style={{ color: 'var(--ink-muted)' }}>No hay eventos registrados para el filtro seleccionado.</span>
        </BentoCard>
      ) : (
        <BentoCard largeRadius className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr className="text-left">
                  <th>Fecha y hora</th>
                  <th>Acción auditada</th>
                  <th>Entidad</th>
                  <th>Usuario</th>
                  <th>Detalles</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((log) => {
                  const sensitive = SENSITIVE_ACTIONS.has(log.action);
                  return (
                    <tr key={log.id}>
                      <td className="whitespace-nowrap tabular-nums">
                        {new Date(log.created_at).toLocaleString('es-NI')}
                      </td>
                      <td>
                        <span
                          className="inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold"
                          style={{
                            backgroundColor: sensitive ? 'var(--warn-bg)' : 'var(--surface-muted)',
                            borderColor: sensitive ? 'var(--warn-border)' : 'var(--border)',
                            color: sensitive ? 'var(--warn-ink)' : 'var(--ink)',
                          }}
                        >
                          {ACTION_LABELS[log.action] ?? log.action}
                        </span>
                      </td>
                      <td>
                        <span className="status-pill">{log.entity ?? '-'}</span>
                      </td>
                      <td className="font-mono text-[11px]">{log.user_id?.slice(0, 12) ?? '-'}</td>
                      <td className="max-w-md truncate font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {JSON.stringify(log.details)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </BentoCard>
      )}
    </BentoGrid>
  );
}
