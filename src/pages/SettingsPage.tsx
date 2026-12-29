import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  Building2,
  CheckCircle2,
  Cpu,
  Edit3,
  Eye,
  EyeOff,
  KeyRound,
  Palette,
  Plus,
  Power,
  Save,
  Search,
  ShieldCheck,
  Smartphone,
  UserCheck,
  UserCog,
  Users,
  Vault,
  X,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { OPEN_SCANNER_TEST_EVENT } from '@/components/ScannerTestModal';
import { OPEN_PHONE_LINK_EVENT } from '@/components/PhoneLinkHost';
import { HardwareSettingsModal } from '@/components/HardwareSettingsModal';
import { AppearanceSettings } from '@/components/AppearanceSettings';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs, type PillTabOption } from '@/components/dashboard/PillTabs';
import { useApp } from '@/context/AppContext';
import {
  createCashRegister,
  createSystemUser,
  fetchUsersAndPermissions,
  toggleRolePermission,
  updateBranchSettings,
  updateDenominationThreshold,
  updateSystemUser,
} from '@/services/posBackend';
import { DEFAULT_USD_RATE, USD_RATE_MAX, USD_RATE_MIN, formatUsdRate, isUsdValue, parseUsdRate, usdRateError } from '@/lib/coinChange';
import type { AppRole, ProfileRow } from '@/types/database';
import type { PermissionKey } from '@/types/domain';
import { ActionsMenu } from '@/components/ui/ActionsMenu';

type SettingsTab = 'users' | 'roles' | 'branch' | 'cash' | 'appearance';
type UserStatusFilter = 'all' | 'active' | 'inactive';
type UserRoleFilter = 'all' | AppRole;

const ROLE_LABELS: Record<AppRole, string> = {
  admin: 'Administrador',
  cashier: 'Cajero',
  seller: 'Vendedor',
  warehouse: 'Bodeguero',
};

const ROLE_DESCRIPTIONS: Record<AppRole, string> = {
  admin: 'Acceso total al sistema, configuración, reportes financieros, inventario y gestión de usuarios.',
  cashier: 'Cobro en Punto de Venta, apertura/cierre de turnos de caja, devoluciones, cotizaciones y clientes.',
  seller: 'Atención en mostrador, emisión de cotizaciones, registro de ventas y directorio de clientes.',
  warehouse: 'Administración de catálogo, ingresos de compras, proveedores, ajustes de Kardex y conteos físicos.',
};

const PERMISSION_MATRIX: ReadonlyArray<{ key: PermissionKey; label: string }> = [
  { key: 'pos.sell', label: 'Facturar en Punto de Venta' },
  { key: 'pos.create_product', label: 'Crear productos desde el POS' },
  { key: 'pos.edit_price', label: 'Desbloquear precio unitario en caja' },
  { key: 'pos.discount_over_cap', label: 'Aplicar descuento mayor al tope autorizado' },
  { key: 'cash.session', label: 'Abrir y cerrar turnos de caja' },
  { key: 'cash.movements', label: 'Registrar entradas y retiros de efectivo' },
  { key: 'cash.open_drawer_manual', label: 'Abrir gaveta CAJA 3 manualmente (Alt+G)' },
  { key: 'sales.return', label: 'Procesar devoluciones y notas de crédito' },
  { key: 'sales.void', label: 'Anular facturas completas' },
  { key: 'sales.reprint', label: 'Consultar ventas y reimprimir copias 80 mm' },
  { key: 'catalog.edit', label: 'Crear y editar catálogo, marcas y categorías' },
  { key: 'catalog.edit_cost', label: 'Ver y editar costos unitarios' },
  { key: 'inventory.adjust', label: 'Ajustar inventario y registrar mermas' },
  { key: 'inventory.count', label: 'Ejecutar conteos físicos de bodega' },
  { key: 'purchases.manage', label: 'Registrar compras y gestionar proveedores' },
  { key: 'customers.manage', label: 'Gestionar clientes y recibir abonos' },
  { key: 'quotes.manage', label: 'Emitir y convertir cotizaciones / proformas' },
  { key: 'reports.view', label: 'Ver reportes financieros y utilidad real' },
  { key: 'audit.view', label: 'Consultar bitácora de auditoría' },
  { key: 'users.manage', label: 'Gestionar usuarios y permisos del sistema' },
  { key: 'settings.manage', label: 'Modificar configuración de sucursal y cajas' },
  { key: 'expenses.manage', label: 'Registrar y anular gastos (salidas de caja)' },
];

interface UserModalForm {
  id?: string;
  full_name: string;
  identifier: string;
  password: string;
  role: AppRole;
  max_discount_pct: number;
  default_register_id: string;
  active: boolean;
}

export function SettingsPage() {
  const { ctx, hasPermission, refreshAll, notify } = useApp();
  const location = useLocation();
  const isUsersRoute = location.pathname === '/users';

  const [tab, setTab] = useState<SettingsTab>(isUsersRoute ? 'users' : 'branch');
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [rolePerms, setRolePerms] = useState<Record<AppRole, PermissionKey[]>>({
    admin: [],
    cashier: [],
    seller: [],
    warehouse: [],
  });

  // Filtros de Gestión de Usuarios
  const [userQuery, setUserQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<UserStatusFilter>('all');
  const [roleFilter, setRoleFilter] = useState<UserRoleFilter>('all');

  // Modal Crear / Editar Usuario
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [userForm, setUserForm] = useState<UserModalForm>({
    full_name: '',
    identifier: '',
    password: '',
    role: 'cashier',
    max_discount_pct: 5,
    default_register_id: '',
    active: true,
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
    return_max_days: 15,
    return_max_amount: 1000,
    usd_rate: '',
  });

  const [regName, setRegName] = useState('');
  const [regCode, setRegCode] = useState('');
  const [regPin, setRegPin] = useState<2 | 5>(2);
  const [busy, setBusy] = useState(false);
  const [hardwareModalOpen, setHardwareModalOpen] = useState(false);

  useEffect(() => {
    setTab(isUsersRoute ? 'users' : 'branch');
  }, [isUsersRoute]);

  const loadUsers = useCallback(async () => {
    setLoadingUsers(true);
    try {
      const res = await fetchUsersAndPermissions();
      setProfiles(res.profiles);
      setRolePerms(res.rolePermissions);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setLoadingUsers(false);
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
      return_max_days: ctx.branch.return_max_days ?? 15,
      return_max_amount: ctx.branch.return_max_amount ?? 1000,
      usd_rate: String(ctx.branch.usd_rate ?? DEFAULT_USD_RATE),
    });
    void loadUsers();
  }, [ctx, loadUsers]);

  const userStats = useMemo(() => {
    const total = profiles.length;
    const active = profiles.filter((p) => p.active).length;
    const admins = profiles.filter((p) => p.role === 'admin').length;
    const frontDesk = profiles.filter((p) => p.role === 'cashier' || p.role === 'seller').length;
    return { total, active, admins, frontDesk };
  }, [profiles]);

  const filteredProfiles = useMemo(() => {
    const q = userQuery.trim().toLowerCase();
    return profiles.filter((p) => {
      if (statusFilter === 'active' && !p.active) return false;
      if (statusFilter === 'inactive' && p.active) return false;
      if (roleFilter !== 'all' && p.role !== roleFilter) return false;
      if (!q) return true;
      return (
        p.full_name.toLowerCase().includes(q) ||
        (p.email ?? '').toLowerCase().includes(q) ||
        (p.username ?? '').toLowerCase().includes(q) ||
        ROLE_LABELS[p.role].toLowerCase().includes(q)
      );
    });
  }, [profiles, userQuery, statusFilter, roleFilter]);

  if (!ctx) return null;

  const canManageUsers = hasPermission('users.manage') || hasPermission('settings.manage');
  const canManageSettings = hasPermission('settings.manage');

  const openCreateUserModal = () => {
    setShowPassword(false);
    setUserForm({
      full_name: '',
      identifier: '',
      password: '',
      role: 'cashier',
      max_discount_pct: 5,
      default_register_id: ctx.registers[0]?.id ?? '',
      active: true,
    });
    setUserModalOpen(true);
  };

  const openEditUserModal = (pr: ProfileRow) => {
    setShowPassword(false);
    setUserForm({
      id: pr.id,
      full_name: pr.full_name,
      identifier: pr.email ?? pr.username ?? '',
      password: '',
      role: pr.role,
      max_discount_pct: pr.max_discount_pct,
      default_register_id: pr.default_register_id ?? ctx.registers[0]?.id ?? '',
      active: pr.active,
    });
    setUserModalOpen(true);
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      if (userForm.id) {
        await updateSystemUser(userForm.id, {
          full_name: userForm.full_name,
          identifier: userForm.identifier,
          password: userForm.password,
          role: userForm.role,
          max_discount_pct: userForm.max_discount_pct,
          default_register_id: userForm.default_register_id || null,
          active: userForm.active,
        });
        notify(`Usuario "${userForm.full_name.trim()}" actualizado correctamente.`, 'ok');
      } else {
        const created = await createSystemUser({
          full_name: userForm.full_name,
          identifier: userForm.identifier,
          password: userForm.password,
          role: userForm.role,
          max_discount_pct: userForm.max_discount_pct,
          default_register_id: userForm.default_register_id || null,
          active: userForm.active,
        });
        notify(`Usuario "${created.full_name}" creado con rol ${ROLE_LABELS[created.role]}.`, 'ok');
      }
      setUserModalOpen(false);
      await loadUsers();
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickToggleActive = async (pr: ProfileRow) => {
    try {
      await updateSystemUser(pr.id, {
        full_name: pr.full_name,
        role: pr.role,
        max_discount_pct: pr.max_discount_pct,
        default_register_id: pr.default_register_id,
        active: !pr.active,
      });
      await loadUsers();
      if (pr.id === ctx.profile.id) await refreshAll();
      notify(`Usuario "${pr.full_name}" ${!pr.active ? 'activado' : 'desactivado'}.`, 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const usdRateEditable = ctx.isLocalMode || ctx.branch.usd_rate !== undefined;
  const usdRateProblem = usdRateError(parseUsdRate(branchForm.usd_rate));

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
        return_max_days: Math.max(0, Math.round(branchForm.return_max_days || 0)),
        return_max_amount: Math.max(0, branchForm.return_max_amount || 0),
        ...(usdRateEditable ? { usd_rate: parseUsdRate(branchForm.usd_rate) } : {}),
      });
      await refreshAll();
      notify('Configuración de sucursal y pie de ticket actualizada.', 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePerm = async (role: Exclude<AppRole, 'admin'>, perm: PermissionKey, enabled: boolean) => {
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
      notify('Punto de caja registrado.', 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const tabOptions: PillTabOption<SettingsTab>[] = [
    ...(canManageUsers
      ? [
          { value: 'users' as const, label: 'Usuarios del Sistema', icon: <Users size={14} />, count: profiles.length },
          { value: 'roles' as const, label: 'Roles y Permisos', icon: <ShieldCheck size={14} /> },
        ]
      : []),
    ...(canManageSettings
      ? [
          { value: 'branch' as const, label: 'Sucursal y Ticket 80 mm', icon: <Building2 size={14} /> },
          { value: 'cash' as const, label: 'Multi-Caja y Sencillo', icon: <Vault size={14} />, count: ctx.registers.length },
        ]
      : []),
    // Apariencia: cada usuario puede elegir el tema de su equipo
    ...(!isUsersRoute ? [{ value: 'appearance' as const, label: 'Apariencia', icon: <Palette size={14} /> }] : []),
  ];

  const selectedRolePermsPreview =
    userForm.role === 'admin'
      ? PERMISSION_MATRIX
      : PERMISSION_MATRIX.filter((p) => (rolePerms[userForm.role] ?? []).includes(p.key));

  return (
    <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            {isUsersRoute ? 'Gestión de Usuarios y Permisos' : 'Configuración, Usuarios y Multi-Caja'}
          </h1>
          <p className="mt-0.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
            {isUsersRoute
              ? 'Administración de cuentas del personal, credenciales de acceso, activación y matriz de permisos por rol'
              : 'Datos fiscales de sucursal, puntos de caja RJ11, umbrales de sencillo y control de accesos'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            className="btn px-3 py-2 text-sm font-bold"
            onClick={() => window.dispatchEvent(new Event(OPEN_SCANNER_TEST_EVENT))}
            title="Ver qué manda el lector de códigos y qué producto encuentra (atajo Ctrl+Alt+B)"
          >
            Probar escáner
          </button>
          <button
            type="button"
            className="btn px-3 py-2 text-sm font-bold"
            onClick={() => window.dispatchEvent(new Event(OPEN_PHONE_LINK_EVENT))}
            title="Mandar a esta PC lo que escanee con la cámara del celular"
          >
            <Smartphone size={16} /> Vincular celular
          </button>
          <button
            type="button"
            className="btn px-3 py-2 text-sm font-bold"
            onClick={() => setHardwareModalOpen(true)}
            title="Configurar impresora 3nStar RPT004 y gaveta de dinero"
          >
            <Cpu size={16} /> Impresora y gaveta
          </button>
          {tabOptions.length > 1 && (
            <PillTabs layoutId="settings-users-tabs" value={tab} onChange={setTab} options={tabOptions} />
          )}
          {canManageUsers && (tab === 'users' || tab === 'roles') && (
            <button type="button" className="btn btn-charge px-4 py-2 text-sm font-bold" onClick={openCreateUserModal}>
              <Plus size={17} strokeWidth={2.5} /> Nuevo Usuario
            </button>
          )}
        </div>
      </div>

      {/* =====================================================================
          SECCIÓN: GESTIÓN DE USUARIOS
          ===================================================================== */}
      {tab === 'users' && canManageUsers && (
        <>
          <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
            <BentoCard hero className="flex flex-col justify-between p-4">
              <div className="flex items-center justify-between text-sm">
                <span className="font-semibold" style={{ color: 'var(--hero-muted)' }}>
                  Usuarios registrados
                </span>
                <Users size={16} style={{ color: 'var(--hero-muted)' }} />
              </div>
              <div className="mt-2 text-2xl font-bold tracking-tight">
                <AnimatedCounter value={userStats.total} format="integer" />
              </div>
              <div className="mt-2 text-xs font-medium" style={{ color: 'var(--hero-muted)' }}>
                Cuentas configuradas en esta sucursal
              </div>
            </BentoCard>

            <BentoCard className="flex flex-col justify-between p-4">
              <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                <span>Cuentas activas</span>
                <UserCheck size={16} />
              </div>
              <div className="mt-2 text-2xl font-bold tracking-tight">
                <AnimatedCounter value={userStats.active} format="integer" />
              </div>
              <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                {userStats.total - userStats.active} cuenta(s) inactivas
              </div>
            </BentoCard>

            <BentoCard className="flex flex-col justify-between p-4">
              <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                <span>Administradores</span>
                <ShieldCheck size={16} />
              </div>
              <div className="mt-2 text-2xl font-bold tracking-tight">
                <AnimatedCounter value={userStats.admins} format="integer" />
              </div>
              <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                Control total y auditoría
              </div>
            </BentoCard>

            <BentoCard className="flex flex-col justify-between p-4">
              <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                <span>Cajeros y Vendedores</span>
                <UserCog size={16} />
              </div>
              <div className="mt-2 text-2xl font-bold tracking-tight">
                <AnimatedCounter value={userStats.frontDesk} format="integer" />
              </div>
              <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                Personal operativo de mostrador
              </div>
            </BentoCard>
          </div>

          {/* Barra de búsqueda y filtros de usuarios */}
          <BentoCard className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative min-w-[260px] flex-1 max-w-md">
                <Search
                  size={16}
                  className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
                  style={{ color: 'var(--ink-subtle)' }}
                />
                <input
                  className="field-input pl-9 text-sm"
                  placeholder="Buscar por nombre, usuario, correo o rol..."
                  value={userQuery}
                  onChange={(e) => setUserQuery(e.target.value)}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  className="field-input w-44 text-sm"
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value as UserRoleFilter)}
                >
                  <option value="all">Todos los roles</option>
                  <option value="admin">Administrador</option>
                  <option value="cashier">Cajero</option>
                  <option value="seller">Vendedor</option>
                  <option value="warehouse">Bodeguero</option>
                </select>

                <PillTabs
                  layoutId="users-status-filter"
                  size="sm"
                  value={statusFilter}
                  onChange={setStatusFilter}
                  options={[
                    { value: 'all', label: 'Todos', count: profiles.length },
                    { value: 'active', label: 'Activos', count: userStats.active },
                    { value: 'inactive', label: 'Inactivos', count: profiles.length - userStats.active },
                  ]}
                />
              </div>
            </div>
          </BentoCard>

          <BentoCard largeRadius className="overflow-hidden">
            {loadingUsers ? (
              <div className="p-8 text-center text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                Cargando directorio de usuarios...
              </div>
            ) : filteredProfiles.length === 0 ? (
              <div className="space-y-3 p-8 text-center">
                <p className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                  No se encontraron usuarios con los filtros seleccionados.
                </p>
                <button type="button" className="btn btn-primary text-sm" onClick={openCreateUserModal}>
                  <Plus size={16} /> Crear Usuario
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Nombre del Usuario</th>
                      <th>Usuario / Correo</th>
                      <th>Rol y Permisos</th>
                      <th>Caja predeterminada</th>
                      <th className="text-right">Tope descuento</th>
                      <th>Estado</th>
                      <th className="text-right">Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredProfiles.map((pr) => {
                      const assignedReg = ctx.registers.find((r) => r.id === pr.default_register_id);
                      const permCount =
                        pr.role === 'admin' ? PERMISSION_MATRIX.length : (rolePerms[pr.role]?.length ?? 0);
                      const displayIdentifier = pr.email || pr.username || 'Cuenta vinculada';

                      return (
                        <tr key={pr.id}>
                          <td>
                            <div className="flex items-center gap-2">
                              <span className="font-bold">{pr.full_name}</span>
                              {pr.id === ctx.profile.id && <span className="status-pill">Sesión actual</span>}
                            </div>
                            <div className="text-xs font-medium tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                              Alta: {new Date(pr.created_at).toLocaleDateString('es-NI')}
                            </div>
                          </td>
                          <td className="font-medium">
                            <div>{displayIdentifier}</div>
                            {pr.username && pr.email && pr.username !== pr.email && (
                              <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                                Usuario: @{pr.username}
                              </div>
                            )}
                          </td>
                          <td>
                            <div className="font-bold">{ROLE_LABELS[pr.role] ?? pr.role}</div>
                            <button
                              type="button"
                              onClick={() => setTab('roles')}
                              className="cursor-pointer border-0 bg-transparent p-0 text-xs font-semibold hover:underline"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              {permCount} permiso(s) habilitados →
                            </button>
                          </td>
                          <td className="text-sm font-medium">
                            {assignedReg ? `${assignedReg.name} (${assignedReg.code})` : 'Sin asignar'}
                          </td>
                          <td className="text-right font-bold tabular-nums">{pr.max_discount_pct}%</td>
                          <td>
                            <span
                              className="inline-flex rounded-full border px-2.5 py-0.5 text-xs font-bold"
                              style={{
                                backgroundColor: pr.active ? 'var(--ok-bg)' : 'var(--danger-bg)',
                                borderColor: pr.active ? 'var(--ok-border)' : 'var(--danger-border)',
                                color: pr.active ? 'var(--ok-ink)' : 'var(--danger-ink)',
                              }}
                            >
                              {pr.active ? 'Activo' : 'Inactivo'}
                            </span>
                          </td>
                          <td className="text-right">
                            <ActionsMenu
                              items={[
                                { label: 'Editar', icon: <Edit3 size={15} />, onClick: () => openEditUserModal(pr) },
                                {
                                  label: pr.active ? 'Desactivar' : 'Activar',
                                  icon: <Power size={15} />,
                                  onClick: () => void handleQuickToggleActive(pr),
                                  danger: pr.active,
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
            )}
          </BentoCard>
        </>
      )}

      {/* =====================================================================
          SECCIÓN: MATRIZ DE ROLES Y PERMISOS
          ===================================================================== */}
      {tab === 'roles' && canManageUsers && (
        <BentoCard largeRadius className="overflow-hidden">
          <div className="border-b px-5 py-4" style={{ borderColor: 'var(--divider)' }}>
            <h2 className="text-lg font-bold">Matriz de Permisos por Rol</h2>
            <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
              Active o desactive capacidades operativas para Cajeros, Vendedores y Bodegueros. Los cambios aplican de inmediato.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr className="text-left">
                  <th>Permiso operativo</th>
                  <th className="text-center">Administrador</th>
                  <th className="text-center">Cajero</th>
                  <th className="text-center">Vendedor</th>
                  <th className="text-center">Bodeguero</th>
                </tr>
              </thead>
              <tbody>
                {PERMISSION_MATRIX.map((p) => (
                  <tr key={p.key}>
                    <td className="font-semibold">{p.label}</td>
                    <td className="text-center">
                      <span className="status-pill">Siempre</span>
                    </td>
                    <td className="text-center">
                      <input
                        type="checkbox"
                        className="h-4 w-4 cursor-pointer"
                        aria-label={`${p.label} para Cajero`}
                        checked={(rolePerms.cashier ?? []).includes(p.key)}
                        onChange={(e) => void handleTogglePerm('cashier', p.key, e.target.checked)}
                      />
                    </td>
                    <td className="text-center">
                      <input
                        type="checkbox"
                        className="h-4 w-4 cursor-pointer"
                        aria-label={`${p.label} para Vendedor`}
                        checked={(rolePerms.seller ?? []).includes(p.key)}
                        onChange={(e) => void handleTogglePerm('seller', p.key, e.target.checked)}
                      />
                    </td>
                    <td className="text-center">
                      <input
                        type="checkbox"
                        className="h-4 w-4 cursor-pointer"
                        aria-label={`${p.label} para Bodeguero`}
                        checked={(rolePerms.warehouse ?? []).includes(p.key)}
                        onChange={(e) => void handleTogglePerm('warehouse', p.key, e.target.checked)}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </BentoCard>
      )}

      {/* =====================================================================
          SECCIÓN: SUCURSAL Y TICKET 80 MM
          ===================================================================== */}
      {tab === 'appearance' && <AppearanceSettings />}

      {tab === 'branch' && canManageSettings && (
        <BentoCard largeRadius className="p-6">
          <form onSubmit={handleSaveBranch} className="space-y-4">
            <div className="grid gap-3.5 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-bold">Nombre comercial *</label>
                <input
                  required
                  className="field-input text-sm"
                  value={branchForm.name}
                  onChange={(e) => setBranchForm({ ...branchForm, name: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold">Razón social</label>
                <input
                  className="field-input text-sm"
                  value={branchForm.legal_name}
                  onChange={(e) => setBranchForm({ ...branchForm, legal_name: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold">RUC / Identificación fiscal</label>
                <input
                  className="field-input text-sm"
                  value={branchForm.tax_id}
                  onChange={(e) => setBranchForm({ ...branchForm, tax_id: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold">Teléfono para ticket</label>
                <input
                  className="field-input text-sm"
                  value={branchForm.phone}
                  inputMode="numeric"
                  maxLength={8}
                  pattern="\d{8}"
                  title="Número de teléfono de 8 dígitos"
                  onChange={(e) => setBranchForm({ ...branchForm, phone: e.target.value.replace(/\D/g, '').slice(0, 8) })}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-bold">Dirección física</label>
                <input
                  className="field-input text-sm"
                  value={branchForm.address}
                  onChange={(e) => setBranchForm({ ...branchForm, address: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold">Tasa de IVA en compras (%)</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  className="field-input text-sm tabular-nums"
                  value={branchForm.default_tax_rate}
                  onChange={(e) => setBranchForm({ ...branchForm, default_tax_rate: Number(e.target.value) })}
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-bold" htmlFor="branch-usd-rate">
                  Tasa de cambio del dólar (C$ por US$ 1)
                </label>
                <input
                  id="branch-usd-rate"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  className="field-input text-sm font-bold tabular-nums"
                  value={branchForm.usd_rate}
                  disabled={!usdRateEditable}
                  onChange={(e) => setBranchForm({ ...branchForm, usd_rate: e.target.value })}
                  aria-describedby="branch-usd-rate-help"
                />
                <p
                  id="branch-usd-rate-help"
                  className="mt-1 text-xs font-semibold"
                  style={{ color: usdRateProblem ? 'var(--danger-ink)' : 'var(--ink-muted)' }}
                >
                  {!usdRateEditable
                    ? 'Para cambiarla, corra primero tasa_dolar.sql en Supabase.'
                    : usdRateProblem ??
                      `De ${USD_RATE_MIN} a ${USD_RATE_MAX}. Vale para lo nuevo: las ventas hechas y los dólares que ya están en caja conservan su tasa. Actual: ${formatUsdRate(ctx.branch.usd_rate ?? DEFAULT_USD_RATE)}.`}
                </p>
              </div>
              <div className="flex items-end pb-2">
                <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
                  <input
                    type="checkbox"
                    checked={branchForm.allow_negative_stock}
                    onChange={(e) => setBranchForm({ ...branchForm, allow_negative_stock: e.target.checked })}
                  />
                  Permitir facturar con inventario negativo
                </label>
              </div>
              {ctx.branch.return_max_days !== undefined && (
                <>
                  <div>
                    <label className="mb-1 block text-sm font-bold">Días máximos para devolver (sin administrador)</label>
                    <input
                      type="number"
                      min={0}
                      step="1"
                      className="field-input text-sm font-semibold tabular-nums"
                      value={branchForm.return_max_days}
                      onChange={(e) => setBranchForm({ ...branchForm, return_max_days: Number(e.target.value) })}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-bold">Monto máximo por devolución (sin administrador, C$)</label>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      className="field-input text-sm font-semibold tabular-nums"
                      value={branchForm.return_max_amount}
                      onChange={(e) => setBranchForm({ ...branchForm, return_max_amount: Number(e.target.value) })}
                    />
                  </div>
                </>
              )}
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-bold">Política de cambios en pie de ticket térmico 80 mm</label>
                <textarea
                  rows={2}
                  className="field-input text-sm"
                  value={branchForm.receipt_footer}
                  onChange={(e) => setBranchForm({ ...branchForm, receipt_footer: e.target.value })}
                />
              </div>
            </div>

            <div className="flex justify-end">
              <button type="submit" disabled={busy} className="btn btn-primary text-sm">
                <Save size={15} /> Guardar Configuración
              </button>
            </div>
          </form>
        </BentoCard>
      )}

      {/* =====================================================================
          SECCIÓN: MULTI-CAJA Y SENCILLO
          ===================================================================== */}
      {tab === 'cash' && canManageSettings && (
        <div className="grid gap-4 lg:grid-cols-2">
          <BentoCard largeRadius className="space-y-4 p-5">
            <div>
              <h2 className="text-base font-bold">Puntos de caja habilitados</h2>
              <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                Cada estación opera con su propia gaveta CAJA 3 y sesión independiente.
              </p>
            </div>

            <div className="space-y-2 text-sm">
              {ctx.registers.map((r) => (
                <div
                  key={r.id}
                  className="flex items-center justify-between rounded-xl border px-3.5 py-2.5"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                >
                  <span className="font-bold">
                    {r.name} ({r.code})
                  </span>
                  <span className="status-pill">CAJA 3 · Pin RJ11 #{r.drawer_pin}</span>
                </div>
              ))}
            </div>

            <form
              onSubmit={handleAddRegister}
              className="grid grid-cols-12 gap-2 border-t pt-4 text-sm"
              style={{ borderColor: 'var(--divider)' }}
            >
              <input
                required
                className="field-input col-span-5 text-sm"
                placeholder="Nombre (ej. Caja 2)"
                value={regName}
                onChange={(e) => setRegName(e.target.value)}
              />
              <input
                required
                className="field-input col-span-3 text-sm"
                placeholder="CAJA-02"
                value={regCode}
                onChange={(e) => setRegCode(e.target.value)}
              />
              <select
                className="field-input col-span-2 text-sm"
                value={regPin}
                onChange={(e) => setRegPin(Number(e.target.value) as 2 | 5)}
              >
                <option value={2}>Pin 2</option>
                <option value={5}>Pin 5</option>
              </select>
              <button type="submit" disabled={busy} className="btn btn-primary col-span-2 text-sm">
                <Plus size={15} />
              </button>
            </form>
          </BentoCard>

          <BentoCard largeRadius className="space-y-3.5 p-5">
            <div>
              <h2 className="text-base font-bold">Umbral mínimo de sencillo en gaveta</h2>
              <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                Si las piezas caen debajo de este mínimo, el POS muestra una alerta visual de reposición.
              </p>
            </div>
            <div className="grid gap-2 text-sm sm:grid-cols-2">
              {ctx.denominations.filter((d) => !isUsdValue(d.value)).map((d) => (
                <div
                  key={d.value}
                  className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <span className="font-bold tabular-nums">{d.label}</span>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    aria-label={`Umbral mínimo para ${d.label}`}
                    className="field-input h-9 w-22 text-right text-sm font-semibold tabular-nums"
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
          </BentoCard>
        </div>
      )}

      <HardwareSettingsModal open={hardwareModalOpen} onClose={() => setHardwareModalOpen(false)} />

      {/* =====================================================================
          MODAL: CREAR / EDITAR USUARIO DEL SISTEMA
          ===================================================================== */}
      {userModalOpen && (
        <div
          className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={userForm.id ? 'Editar usuario del sistema' : 'Crear usuario del sistema'}
        >
          <form
            onSubmit={handleSaveUser}
            className="modal-panel flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between border-b px-5 py-4" style={{ borderColor: 'var(--divider)' }}>
              <div>
                <h2 className="text-lg font-bold">{userForm.id ? 'Editar Usuario del Sistema' : 'Registrar Nuevo Usuario'}</h2>
                <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                  Asigne nombre completo, credenciales de acceso, rol operativo y permisos
                </p>
              </div>
              <button type="button" className="btn min-h-0 p-2" onClick={() => setUserModalOpen(false)} aria-label="Cerrar">
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5 text-sm">
              <div className="grid gap-3.5 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-bold">Nombre completo *</label>
                  <input
                    required
                    className="field-input text-sm"
                    placeholder="Ej. María Fernanda López"
                    value={userForm.full_name}
                    onChange={(e) => setUserForm({ ...userForm, full_name: e.target.value })}
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold">Usuario o correo electrónico *</label>
                  <input
                    required={!userForm.id}
                    className="field-input text-sm"
                    placeholder="Ej. mlopez o mlopez@ferreteria.com"
                    value={userForm.identifier}
                    onChange={(e) => setUserForm({ ...userForm, identifier: e.target.value })}
                  />
                  {userForm.identifier.trim() && !userForm.identifier.includes('@') && (
                    <span className="mt-1 block text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                      Correo acceso: {userForm.identifier.trim().toLowerCase().replace(/\s+/g, '.')}@elcabo.pos
                    </span>
                  )}
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold">
                    {userForm.id ? 'Nueva contraseña (opcional)' : 'Contraseña de acceso *'}
                  </label>
                  <div className="relative">
                    <KeyRound
                      size={15}
                      className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
                      style={{ color: 'var(--ink-subtle)' }}
                    />
                    <input
                      required={!userForm.id}
                      minLength={8}
                      type={showPassword ? 'text' : 'password'}
                      className="field-input pr-10 pl-9 text-sm"
                      placeholder={userForm.id ? 'Dejar vacío para no cambiar' : 'Mínimo 8 caracteres'}
                      value={userForm.password}
                      onChange={(e) => setUserForm({ ...userForm, password: e.target.value })}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer border-0 bg-transparent p-1"
                      style={{ color: 'var(--ink-muted)' }}
                      aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                    >
                      {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold">Rol del usuario *</label>
                  <select
                    className="field-input text-sm font-semibold"
                    value={userForm.role}
                    onChange={(e) => {
                      const nextRole = e.target.value as AppRole;
                      setUserForm({
                        ...userForm,
                        role: nextRole,
                        max_discount_pct: nextRole === 'admin' ? 100 : nextRole === 'warehouse' ? 0 : 5,
                      });
                    }}
                  >
                    <option value="admin">Administrador</option>
                    <option value="cashier">Cajero</option>
                    <option value="seller">Vendedor</option>
                    <option value="warehouse">Bodeguero</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold">Tope máximo de descuento (%)</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    className="field-input text-sm font-semibold tabular-nums"
                    value={userForm.max_discount_pct}
                    onChange={(e) => setUserForm({ ...userForm, max_discount_pct: Number(e.target.value) })}
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-bold">Punto de caja asignado</label>
                  <select
                    className="field-input text-sm"
                    value={userForm.default_register_id}
                    onChange={(e) => setUserForm({ ...userForm, default_register_id: e.target.value })}
                  >
                    <option value="">Sin caja predeterminada</option>
                    {ctx.registers.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.code})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="flex cursor-pointer items-center gap-2 text-sm font-bold">
                    <input
                      type="checkbox"
                      checked={userForm.active}
                      onChange={(e) => setUserForm({ ...userForm, active: e.target.checked })}
                    />
                    Cuenta activa (habilitada para iniciar sesión)
                  </label>
                </div>
              </div>

              {/* Resumen de permisos efectivos del rol seleccionado */}
              <div
                className="space-y-2 rounded-xl border p-3.5"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold">Permisos asignados al rol {ROLE_LABELS[userForm.role]}</span>
                  <span className="status-pill">{selectedRolePermsPreview.length} activos</span>
                </div>
                <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                  {ROLE_DESCRIPTIONS[userForm.role]}
                </p>
                <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto pt-1">
                  {selectedRolePermsPreview.map((perm) => (
                    <span key={perm.key} className="status-pill text-[11px]">
                      <CheckCircle2 size={11} /> {perm.label}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t px-5 py-4 text-sm" style={{ borderColor: 'var(--divider)' }}>
              <button type="button" className="btn text-sm" onClick={() => setUserModalOpen(false)}>
                Cancelar
              </button>
              <button type="submit" disabled={busy} className="btn btn-charge text-sm font-bold">
                {busy ? 'Guardando...' : userForm.id ? 'Guardar Cambios' : 'Crear Usuario'}
              </button>
            </div>
          </form>
        </div>
      )}
    </BentoGrid>
  );
}
