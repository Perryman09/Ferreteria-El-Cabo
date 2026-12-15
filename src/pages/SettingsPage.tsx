import { useCallback, useEffect, useState } from 'react';
import { Plus, Save, ShieldCheck } from 'lucide-react';
import { useApp } from '@/context/AppContext';
import {
  createCashRegister,
  fetchUsersAndPermissions,
  toggleRolePermission,
  updateBranchSettings,
  updateDenominationThreshold,
  updateUserProfile,
} from '@/services/posBackend';
import type { AppRole, ProfileRow } from '@/types/database';
import type { PermissionKey } from '@/types/domain';

const PERMISSION_MATRIX: ReadonlyArray<{ key: PermissionKey; label: string }> = [
  { key: 'pos.sell', label: 'Facturar en Punto de Venta' },
  { key: 'pos.create_product', label: 'Crear productos desde el POS (RF-04)' },
  { key: 'pos.edit_price', label: 'Desbloquear precio unitario en caja (RF-06)' },
  { key: 'pos.discount_over_cap', label: 'Aplicar descuento mayor al tope autorizado' },
  { key: 'cash.session', label: 'Abrir y cerrar turnos de caja' },
  { key: 'cash.movements', label: 'Registrar entradas y retiros de efectivo' },
  { key: 'cash.open_drawer_manual', label: 'Abrir gaveta CAJA 3 manualmente con Alt+G (RF-14)' },
  { key: 'sales.return', label: 'Procesar devoluciones y notas de crédito' },
  { key: 'sales.void', label: 'Anular facturas completas' },
  { key: 'sales.reprint', label: 'Reimprimir copias históricas (RF-10)' },
  { key: 'catalog.edit', label: 'Crear y editar catálogo de productos' },
  { key: 'catalog.edit_cost', label: 'Ver y editar costos unitarios' },
  { key: 'inventory.adjust', label: 'Ajustar inventario y registrar mermas' },
  { key: 'inventory.count', label: 'Ejecutar conteos físicos de bodega' },
  { key: 'purchases.manage', label: 'Registrar compras y proveedores' },
  { key: 'customers.manage', label: 'Gestionar clientes y recibir abonos' },
  { key: 'customers.credit', label: 'Autorizar límites y días de crédito (RF-32)' },
  { key: 'quotes.manage', label: 'Emitir cotizaciones / proformas' },
  { key: 'reports.view', label: 'Ver reportes financieros y utilidad real' },
  { key: 'audit.view', label: 'Consultar bitácora de auditoría' },
];

export function SettingsPage() {
  const { ctx, hasPermission, refreshAll, notify } = useApp();

  const [tab, setTab] = useState<'branch' | 'roles' | 'users' | 'cash'>('branch');
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [rolePerms, setRolePerms] = useState<Record<AppRole, PermissionKey[]>>({
    admin: [],
    cashier: [],
    warehouse: [],
  });

  const [branchForm, setBranchForm] = useState({
    name: '',
    legal_name: '',
    address: '',
    phone: '',
    tax_id: '',
    receipt_footer: '',
    default_tax_rate: 15,
    allow_negative_stock: false,
  });

  const [regName, setRegName] = useState('');
  const [regCode, setRegCode] = useState('');
  const [regPin, setRegPin] = useState<2 | 5>(2);
  const [busy, setBusy] = useState(false);

  const loadUsers = useCallback(async () => {
    try {
      const res = await fetchUsersAndPermissions();
      setProfiles(res.profiles);
      setRolePerms(res.rolePermissions);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    }
  }, [notify]);

  useEffect(() => {
    if (!ctx) return;
    setBranchForm({
      name: ctx.branch.name,
      legal_name: ctx.branch.legal_name ?? '',
      address: ctx.branch.address ?? '',
      phone: ctx.branch.phone ?? '',
      tax_id: ctx.branch.tax_id ?? '',
      receipt_footer: ctx.branch.receipt_footer,
      default_tax_rate: ctx.branch.default_tax_rate,
      allow_negative_stock: ctx.branch.allow_negative_stock,
    });
    void loadUsers();
  }, [ctx, loadUsers]);

  if (!ctx) return null;

  const canManageUsers = hasPermission('users.manage');

  const handleSaveBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await updateBranchSettings({
        name: branchForm.name.trim() || 'Ferretería El Cabo',
        legal_name: branchForm.legal_name.trim() || null,
        address: branchForm.address.trim() || null,
        phone: branchForm.phone.trim() || null,
        tax_id: branchForm.tax_id.trim() || null,
        receipt_footer: branchForm.receipt_footer.trim(),
        default_tax_rate: branchForm.default_tax_rate,
        allow_negative_stock: branchForm.allow_negative_stock,
      });
      await refreshAll();
      notify('Configuración de sucursal y pie de ticket actualizada.', 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePerm = async (role: 'cashier' | 'warehouse', perm: PermissionKey, enabled: boolean) => {
    try {
      await toggleRolePermission(role, perm, enabled);
      await loadUsers();
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const handleAddRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await createCashRegister({ name: regName, code: regCode, drawer_pin: regPin });
      setRegName('');
      setRegCode('');
      await refreshAll();
      notify('Punto de caja registrado (multi-caja RNF-13).', 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3" style={{ borderColor: 'var(--divider)' }}>
        <div>
          <h1 className="text-xl font-bold">Configuración, Multi-Caja y Permisos Granulares (RF-34)</h1>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Sucursal, pie térmico 80 mm, puntos de caja, umbrales de sencillo y matriz de permisos por rol
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={`btn text-xs ${tab === 'branch' ? 'btn-primary' : ''}`}
            onClick={() => setTab('branch')}
          >
            Sucursal y ticket
          </button>
          <button
            type="button"
            className={`btn text-xs ${tab === 'cash' ? 'btn-primary' : ''}`}
            onClick={() => setTab('cash')}
          >
            Multi-caja y sencillo
          </button>
          {canManageUsers && (
            <>
              <button
                type="button"
                className={`btn text-xs ${tab === 'roles' ? 'btn-primary' : ''}`}
                onClick={() => setTab('roles')}
              >
                <ShieldCheck size={14} /> Permisos por rol
              </button>
              <button
                type="button"
                className={`btn text-xs ${tab === 'users' ? 'btn-primary' : ''}`}
                onClick={() => setTab('users')}
              >
                Usuarios y topes
              </button>
            </>
          )}
        </div>
      </div>

      {tab === 'branch' && (
        <form
          onSubmit={handleSaveBranch}
          className="space-y-3 rounded border p-4"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold">Nombre comercial *</label>
              <input
                required
                className="field-input text-xs"
                value={branchForm.name}
                onChange={(e) => setBranchForm({ ...branchForm, name: e.target.value })}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Razón social</label>
              <input
                className="field-input text-xs"
                value={branchForm.legal_name}
                onChange={(e) => setBranchForm({ ...branchForm, legal_name: e.target.value })}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">RUC / Identificación fiscal</label>
              <input
                className="field-input text-xs"
                value={branchForm.tax_id}
                onChange={(e) => setBranchForm({ ...branchForm, tax_id: e.target.value })}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Teléfono para ticket</label>
              <input
                className="field-input text-xs"
                value={branchForm.phone}
                onChange={(e) => setBranchForm({ ...branchForm, phone: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-semibold">Dirección física</label>
              <input
                className="field-input text-xs"
                value={branchForm.address}
                onChange={(e) => setBranchForm({ ...branchForm, address: e.target.value })}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Tasa de IVA predeterminada (%)</label>
              <input
                type="number"
                min={0}
                step="0.01"
                className="field-input text-xs"
                value={branchForm.default_tax_rate}
                onChange={(e) => setBranchForm({ ...branchForm, default_tax_rate: Number(e.target.value) })}
              />
            </div>
            <div className="flex items-end pb-2">
              <label className="flex items-center gap-2 text-xs font-semibold">
                <input
                  type="checkbox"
                  checked={branchForm.allow_negative_stock}
                  onChange={(e) => setBranchForm({ ...branchForm, allow_negative_stock: e.target.checked })}
                />
                Permitir facturar con inventario negativo
              </label>
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-semibold">
                Política de cambios en pie de ticket térmico 80 mm (RF-18)
              </label>
              <textarea
                rows={2}
                className="field-input text-xs"
                value={branchForm.receipt_footer}
                onChange={(e) => setBranchForm({ ...branchForm, receipt_footer: e.target.value })}
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button type="submit" disabled={busy} className="btn btn-primary text-xs">
              <Save size={14} /> Guardar configuración
            </button>
          </div>
        </form>
      )}

      {tab === 'cash' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-3 rounded border p-4" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
            <h2 className="text-sm font-bold">Puntos de caja habilitados (RNF-13)</h2>
            <div className="space-y-1.5 text-xs">
              {ctx.registers.map((r) => (
                <div
                  key={r.id}
                  className="flex items-center justify-between rounded border px-3 py-2"
                  style={{ borderColor: 'var(--divider)' }}
                >
                  <span className="font-bold">
                    {r.name} ({r.code})
                  </span>
                  <span>CAJA 3 · Pin RJ11 #{r.drawer_pin}</span>
                </div>
              ))}
            </div>

            <form onSubmit={handleAddRegister} className="grid grid-cols-12 gap-2 border-t pt-3 text-xs" style={{ borderColor: 'var(--divider)' }}>
              <input
                required
                className="field-input col-span-5 text-xs"
                placeholder="Nombre (ej. Caja 2)"
                value={regName}
                onChange={(e) => setRegName(e.target.value)}
              />
              <input
                required
                className="field-input col-span-3 text-xs"
                placeholder="CAJA-02"
                value={regCode}
                onChange={(e) => setRegCode(e.target.value)}
              />
              <select
                className="field-input col-span-2 text-xs"
                value={regPin}
                onChange={(e) => setRegPin(Number(e.target.value) as 2 | 5)}
              >
                <option value={2}>Pin 2</option>
                <option value={5}>Pin 5</option>
              </select>
              <button type="submit" disabled={busy} className="btn btn-primary col-span-2 text-xs">
                <Plus size={14} />
              </button>
            </form>
          </div>

          <div className="space-y-3 rounded border p-4" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
            <h2 className="text-sm font-bold">Umbral mínimo de sencillo en gaveta (RF-13)</h2>
            <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
              Si las piezas caen debajo de este mínimo, el POS muestra una alerta visual de reposición.
            </p>
            <div className="space-y-1.5 text-xs">
              {ctx.denominations.map((d) => (
                <div key={d.value} className="flex items-center justify-between gap-2">
                  <span className="font-bold">{d.label}</span>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    aria-label={`Umbral mínimo para ${d.label}`}
                    className="field-input h-8 w-24 text-right text-xs"
                    defaultValue={d.low_threshold}
                    onBlur={async (e) => {
                      await updateDenominationThreshold(d.value, Number(e.target.value));
                      await refreshAll();
                      notify(`Umbral de ${d.label} actualizado.`, 'info');
                    }}
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'roles' && canManageUsers && (
        <div className="overflow-x-auto rounded border" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                <th className="p-2.5">Permiso operativo (RF-34)</th>
                <th className="p-2.5 text-center">Administrador</th>
                <th className="p-2.5 text-center">Cajero</th>
                <th className="p-2.5 text-center">Bodeguero</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
              {PERMISSION_MATRIX.map((p) => (
                <tr key={p.key}>
                  <td className="p-2.5 font-semibold">{p.label}</td>
                  <td className="p-2.5 text-center">Siempre</td>
                  <td className="p-2.5 text-center">
                    <input
                      type="checkbox"
                      aria-label={`${p.label} para Cajero`}
                      checked={rolePerms.cashier.includes(p.key)}
                      onChange={(e) => void handleTogglePerm('cashier', p.key, e.target.checked)}
                    />
                  </td>
                  <td className="p-2.5 text-center">
                    <input
                      type="checkbox"
                      aria-label={`${p.label} para Bodeguero`}
                      checked={rolePerms.warehouse.includes(p.key)}
                      onChange={(e) => void handleTogglePerm('warehouse', p.key, e.target.checked)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'users' && canManageUsers && (
        <div className="overflow-x-auto rounded border" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                <th className="p-2.5">Operador</th>
                <th className="p-2.5">Rol</th>
                <th className="p-2.5 text-right">Tope descuento (%)</th>
                <th className="p-2.5 text-center">Activo</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
              {profiles.map((pr) => (
                <tr key={pr.id}>
                  <td className="p-2.5 font-bold">{pr.full_name}</td>
                  <td className="p-2.5">
                    <select
                      className="field-input h-8 w-36 py-1 text-xs"
                      value={pr.role}
                      onChange={async (e) => {
                        await updateUserProfile(pr.id, {
                          full_name: pr.full_name,
                          role: e.target.value as AppRole,
                          active: pr.active,
                          max_discount_pct: pr.max_discount_pct,
                        });
                        await loadUsers();
                        await refreshAll();
                      }}
                    >
                      <option value="admin">Administrador</option>
                      <option value="cashier">Cajero</option>
                      <option value="warehouse">Bodeguero</option>
                    </select>
                  </td>
                  <td className="p-2.5 text-right">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.5"
                      className="field-input ml-auto h-8 w-24 text-right text-xs"
                      defaultValue={pr.max_discount_pct}
                      onBlur={async (e) => {
                        await updateUserProfile(pr.id, {
                          full_name: pr.full_name,
                          role: pr.role,
                          active: pr.active,
                          max_discount_pct: Number(e.target.value),
                        });
                        await loadUsers();
                        await refreshAll();
                        notify(`Tope de descuento actualizado para ${pr.full_name}.`, 'info');
                      }}
                    />
                  </td>
                  <td className="p-2.5 text-center">
                    <input
                      type="checkbox"
                      checked={pr.active}
                      onChange={async (e) => {
                        await updateUserProfile(pr.id, {
                          full_name: pr.full_name,
                          role: pr.role,
                          active: e.target.checked,
                          max_discount_pct: pr.max_discount_pct,
                        });
                        await loadUsers();
                      }}
                    />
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
