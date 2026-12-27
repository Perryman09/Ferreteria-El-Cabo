import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { logoMain } from '@/assets/logos';
import { CameraScannerModal } from '@/components/CameraScannerModal';
import { PhoneLinkHost } from '@/components/PhoneLinkHost';
import { ScannerTestModal } from '@/components/ScannerTestModal';
import { ConfirmHost } from '@/components/ConfirmDialog';
import { getLeaveGuard, setLeaveGuard } from '@/lib/leaveGuard';
import { parseLinkUrl } from '@/lib/cameraScan';
import { setPhoneLink, type ScanOutcome } from '@/services/phoneScanLink';
import {
  AlertTriangle,
  Award,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  Contact,
  FileText,
  FolderTree,
  History,
  Info,
  LayoutDashboard,
  Lock,
  LockOpen,
  LogOut,
  Menu,
  Moon,
  Package,
  PlusCircle,
  Receipt,
  RefreshCw,
  RotateCcw,
  Ruler,
  ScanLine,
  Settings,
  ShoppingCart,
  Sun,
  Truck,
  User,
  UserCog,
  Users,
  Vault,
  Wallet,
  Tags,
  Wifi,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { useGlobalBarcodeScanner } from '@/hooks/useGlobalBarcodeScanner';
import type { SyncEngineState } from '@/services/syncEngine';
import type { BarcodeHit } from '@/lib/search';
import type { AppRole } from '@/types/database';
import type { PermissionKey } from '@/types/domain';
import { GlobalScannerModal } from './GlobalScannerModal';
import { CloseCashModal } from './CloseCashModal';
import { ManualDrawerModal } from './ManualDrawerModal';
import { ProductFormModal } from './ProductFormModal';
import { ReceiptModal } from './ReceiptModal';

interface NavChildEntry {
  to: string;
  label: string;
  icon: typeof ShoppingCart;
  permission?: PermissionKey;
  matchActive?: boolean;
}

interface NavLeafItem {
  kind: 'link';
  id: string;
  to: string;
  label: string;
  icon: typeof ShoppingCart;
  permission?: PermissionKey;
}

interface NavGroupItem {
  kind: 'group';
  id: string;
  label: string;
  icon: typeof ShoppingCart;
  children: NavChildEntry[];
}

type NavNode = NavLeafItem | NavGroupItem;

const NAV_ITEMS: NavNode[] = [
  {
    kind: 'link',
    id: 'dashboard',
    to: '/dashboard',
    label: 'Dashboard Ejecutivo',
    icon: LayoutDashboard,
  },
  {
    kind: 'link',
    id: 'pos',
    to: '/pos',
    label: 'Punto de Venta',
    icon: ShoppingCart,
    permission: 'pos.sell',
  },
  {
    kind: 'group',
    id: 'sales-group',
    label: 'Ventas',
    icon: Receipt,
    children: [
      { to: '/sales', label: 'Historial de Ventas', icon: History, permission: 'sales.reprint' },
      { to: '/quotes', label: 'Cotizaciones', icon: FileText, permission: 'quotes.manage' },
      { to: '/sales/returns', label: 'Devoluciones', icon: RotateCcw, permission: 'sales.reprint' },
      { to: '/pos', label: 'Agregar Venta', icon: PlusCircle, permission: 'pos.sell', matchActive: false },
    ],
  },
  {
    kind: 'group',
    id: 'catalog-group',
    label: 'Catálogo de Productos',
    icon: Package,
    children: [
      { to: '/products', label: 'Productos', icon: Package },
      { to: '/catalog/brands', label: 'Marca', icon: Award },
      { to: '/catalog/categories', label: 'Categoría', icon: FolderTree },
      { to: '/catalog/units', label: 'Unidades', icon: Ruler },
    ],
  },
  {
    kind: 'group',
    id: 'purchases-group',
    label: 'Compras',
    icon: Truck,
    children: [
      { to: '/purchases/new', label: 'Nueva Compra', icon: PlusCircle, permission: 'purchases.manage' },
      { to: '/purchases', label: 'Historial de Compras', icon: History, permission: 'purchases.manage' },
      { to: '/inventory/orders', label: 'Pedidos a Proveedor', icon: Truck, permission: 'purchases.manage' },
    ],
  },
  {
    kind: 'group',
    id: 'expenses-group',
    label: 'Gastos',
    icon: Wallet,
    children: [
      { to: '/expenses/new', label: 'Registrar Gasto', icon: PlusCircle, permission: 'expenses.manage' },
      { to: '/expenses', label: 'Historial de Gastos', icon: History, permission: 'expenses.manage' },
      { to: '/expenses/categories', label: 'Categorías de Gasto', icon: Tags, permission: 'expenses.manage' },
    ],
  },
  {
    kind: 'group',
    id: 'directory-group',
    label: 'Terceros / Directorio',
    icon: Contact,
    children: [
      { to: '/suppliers', label: 'Proveedores', icon: Building2, permission: 'purchases.manage' },
      { to: '/customers', label: 'Clientes', icon: Users, permission: 'customers.manage' },
    ],
  },
  {
    kind: 'link',
    id: 'cash',
    to: '/cash',
    label: 'Control de Caja',
    icon: Vault,
    permission: 'cash.session',
  },
  {
    kind: 'link',
    id: 'users',
    to: '/users',
    label: 'Gestión de Usuarios',
    icon: UserCog,
    permission: 'users.manage',
  },
  {
    kind: 'link',
    id: 'settings',
    to: '/settings',
    label: 'Configuración',
    icon: Settings,
    permission: 'settings.manage',
  },
];

function formatTodayLabel(date: Date): string {
  const formatted = new Intl.DateTimeFormat('es-ES', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(date);
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

export function AppShell({ children }: { children: ReactNode }) {
  const {
    ctx,
    catalog,
    searchIndex,
    selectedRegister,
    selectRegister,
    activeSession,
    cartLines,
    hasPermission,
    addProductToCart,
    refreshCatalog,
    changeLocalRole,
    signOut,
    activeReceipt,
    receiptAutoPrint,
    closeReceipt,
    syncState,
    syncNow,
    retrySync,
    theme,
    toggleTheme,
    notices,
    notify,
    dismissNotice,
    directPosScan,
  } = useApp();

  const location = useLocation();
  const navigate = useNavigate();
  const isPosFocus = location.pathname === '/pos';

  const [drawerMenuOpen, setDrawerMenuOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [manualDrawerOpen, setManualDrawerOpen] = useState(false);
  const [scannedCode, setScannedCode] = useState<string | null>(null);
  const [quickCreateBarcode, setQuickCreateBarcode] = useState<string | null>(null);
  const [pendingLeaveTarget, setPendingLeaveTarget] = useState<string | null>(null);
  const [closeCashOpen, setCloseCashOpen] = useState(false);
  // Si el celular abrió la dirección del QR de la PC, la cámara arranca ya vinculada
  const [openedLink] = useState(() => parseLinkUrl(window.location.hash));
  const [cameraOpen, setCameraOpen] = useState(Boolean(openedLink));
  useEffect(() => {
    if (openedLink) setPhoneLink(openedLink);
  }, [openedLink]);
  const headerRef = useRef<HTMLElement | null>(null);
  // Posición de desplazamiento de la barra lateral desplegada: se guarda mientras el usuario
  // navega por ella y se restaura al volver a desplegarla, para que no salte al inicio
  const railScrollRef = useRef<HTMLDivElement | null>(null);
  const railScrollTopRef = useRef(0);
  const saveRailScroll = () => {
    const el = railScrollRef.current;
    if (el && el.parentElement?.matches(':hover, :has(:focus-visible)')) {
      railScrollTopRef.current = el.scrollTop;
    }
  };
  const restoreRailScroll = () => {
    requestAnimationFrame(() => {
      const el = railScrollRef.current;
      if (el) el.scrollTop = railScrollTopRef.current;
    });
  };

  // Publica la altura real de la barra superior para paneles fijos (p. ej. cobro del POS)
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const apply = () =>
      document.documentElement.style.setProperty('--app-header-h', `${Math.round(el.getBoundingClientRect().height)}px`);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ctx]);
  // La sesión permanece abierta hasta que el usuario pulse «Cerrar sesión» (sin cierre por inactividad).

  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const item of NAV_ITEMS) {
      if (item.kind === 'group') {
        const hasActiveChild = item.children.some(
          (child) => child.matchActive !== false && location.pathname === child.to,
        );
        if (hasActiveChild) initial[item.id] = true;
      }
    }
    return initial;
  });

  useEffect(() => {
    for (const item of NAV_ITEMS) {
      if (item.kind === 'group') {
        const hasActiveChild = item.children.some(
          (child) => child.matchActive !== false && location.pathname === child.to,
        );
        if (hasActiveChild) {
          setOpenGroups((prev) => (prev[item.id] ? prev : { ...prev, [item.id]: true }));
        }
      }
    }
  }, [location.pathname]);

  const toggleGroup = (groupId: string) => {
    setOpenGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const todayLabel = useMemo(() => formatTodayLabel(new Date()), []);

  const visibleNav: NavNode[] = NAV_ITEMS.reduce<NavNode[]>((acc, item) => {
    if (item.kind === 'link') {
      if (!item.permission || hasPermission(item.permission)) {
        acc.push(item);
      }
      return acc;
    }
    const visibleChildren = item.children.filter(
      (child) => !child.permission || hasPermission(child.permission),
    );
    if (visibleChildren.length > 0) {
      acc.push({ ...item, children: visibleChildren });
    }
    return acc;
  }, []);

  // Aviso de salida registrado por la página actual (p. ej. compra sin guardar)
  const leaveGuard = pendingLeaveTarget ? getLeaveGuard() : null;

  const requestNavigate = (to: string) => {
    setDrawerMenuOpen(false);
    setMobileMenuOpen(false);
    if (to === location.pathname) return;
    if ((isPosFocus && cartLines.length > 0) || getLeaveGuard()) {
      setPendingLeaveTarget(to);
      return;
    }
    navigate(to);
  };

  /** Qué hace el sistema con un código, venga del lector USB o de la cámara del celular (`fromPhone`). */
  const handleScannedCode = (code: string, fromPhone = false): ScanOutcome => {
    // Campo de código de barras aislado (p. ej. fila de Nueva Compra): la lectura queda solo en ese campo.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.closest('[data-scan-isolated="true"]')) {
      // El lector USB ya escribió el código ahí; el del celular hay que escribirlo.
      if (fromPhone && focused instanceof HTMLInputElement) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(focused, code);
        focused.dispatchEvent(new Event('input', { bubbles: true }));
        return { ok: true, text: `Código ${code} escrito en el campo seleccionado de la PC` };
      }
      return { ok: false, text: 'El cursor de la PC está en un campo que no acepta el código' };
    }
    const hit = searchIndex.findByBarcode(code);
    const name = hit?.item.product.name ?? `Código ${code}`;
    // Catálogo de productos: la propia página decide (detalle si existe, alta si no existe).
    if (location.pathname === '/products') {
      window.dispatchEvent(new CustomEvent<string>('catalog:barcode-scan', { detail: code }));
      return { ok: Boolean(hit), text: hit ? `${name}: abierto en Productos` : `${name} no está registrado` };
    }
    // Nueva Compra: si el código existe, la página lo agrega directo a la compra (sin modal de detalle).
    if (location.pathname === '/purchases/new') {
      const handled = !window.dispatchEvent(
        new CustomEvent<string>('purchases:barcode-scan', { detail: code, cancelable: true }),
      );
      if (handled) return { ok: true, text: `Agregado a la compra: ${name}` };
    }
    // Pedido a proveedor abierto: si el código existe, la ventana lo agrega directo al pedido.
    if (
      !window.dispatchEvent(new CustomEvent<string>('supplier-order:barcode-scan', { detail: code, cancelable: true }))
    ) {
      return { ok: true, text: `Agregado al pedido: ${name}` };
    }
    if (isPosFocus && directPosScan && hit) {
      // Solo confirmar «Agregado» si realmente se agregó (si supera el stock, queda solo la advertencia)
      if (addProductToCart(hit.item.product.id, hit.presentation?.id ?? null, 1)) {
        notify(`Agregado: ${name}`, 'ok');
        return { ok: true, text: `Agregado a la venta: ${name}` };
      }
      return { ok: false, text: `No se agregó ${name}. Vea el aviso en la PC (existencia o precio).` };
    }
    const inactive = hit ? null : searchIndex.findInactiveByBarcode(code);
    if (inactive) {
      const text = `Producto desactivado: ${inactive.product.name}. Escanéelo en Productos para reactivarlo y poder usarlo.`;
      notify(text, 'warn');
      return { ok: false, text };
    }
    setScannedCode(code);
    return { ok: Boolean(hit), text: hit ? `${name}: abierto en la PC` : `${name} no está registrado` };
  };

  useGlobalBarcodeScanner({
    enabled: Boolean(ctx),
    onScan: (code) => {
      handleScannedCode(code);
    },
  });

  // Código escrito a mano en un buscador que no existe: mostrar el aviso «no registrado» del escáner.
  useEffect(() => {
    const onShowCode = (e: Event) => {
      const code = (e as CustomEvent<string>).detail;
      if (typeof code === 'string' && code.trim()) setScannedCode(code.trim());
    };
    window.addEventListener('scanner:show-code', onShowCode);
    return () => window.removeEventListener('scanner:show-code', onShowCode);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && (e.key === 'm' || e.key === 'M')) {
        e.preventDefault();
        if (isPosFocus) setDrawerMenuOpen((v) => !v);
        else setMobileMenuOpen((v) => !v);
      }
      if (e.altKey && (e.key === 'g' || e.key === 'G')) {
        e.preventDefault();
        if (!hasPermission('cash.open_drawer_manual')) {
          notify('No tiene permiso para abrir la gaveta CAJA 3 manualmente.', 'warn');
          return;
        }
        setManualDrawerOpen(true);
      }
      if (e.key === 'Escape') {
        setDrawerMenuOpen(false);
        setMobileMenuOpen(false);
        setPendingLeaveTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isPosFocus, hasPermission, notify]);

  if (!ctx) return null;

  const scannedHit: BarcodeHit | null = scannedCode ? searchIndex.findByBarcode(scannedCode) : null;

  const renderBrandHeader = () => (
    <div className="flex items-center gap-2.5">
      <img src={logoMain} alt="Ferretería El Cabo" className="h-10 w-10 shrink-0 rounded-lg object-cover" />
      <div className="rail-label min-w-0">
        <div className="truncate text-[15px] font-bold leading-tight">{ctx.branch.name}</div>
        <div className="truncate text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
          {selectedRegister ? `${selectedRegister.name} · ${selectedRegister.code}` : 'Sin caja asignada'}
        </div>
      </div>
    </div>
  );

  const renderNavLinks = (pillGroup = 'sidebar-nav') => (
    <nav aria-label="Navegación principal" className="space-y-1">
      {visibleNav.map((item) => {
        if (item.kind === 'link') {
          const Icon = item.icon;
          const active = location.pathname === item.to;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => requestNavigate(item.to)}
              className="relative flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[14px] transition-colors"
              style={{
                color: active ? 'var(--accent-ink)' : 'var(--ink)',
                fontWeight: active ? 700 : 600,
              }}
            >
              {active && (
                <motion.span
                  layoutId={pillGroup}
                  transition={{ type: 'spring', stiffness: 440, damping: 36 }}
                  className="absolute inset-0 rounded-lg"
                  style={{ backgroundColor: 'var(--accent)' }}
                />
              )}
              <span className="relative z-10 flex w-full items-center gap-2.5">
                <Icon size={17} strokeWidth={active ? 2.3 : 2} />
                <span className="rail-label truncate">{item.label}</span>
                {item.to === '/pos' && cartLines.length > 0 && (
                  <span
                    className="rail-label ml-auto rounded-full px-1.5 py-0.5 text-xs font-bold tabular-nums"
                    style={{
                      backgroundColor: active ? 'rgba(128,128,128,0.28)' : 'var(--surface-muted)',
                      color: active ? 'var(--accent-ink)' : 'var(--ink)',
                    }}
                  >
                    {cartLines.length}
                  </span>
                )}
              </span>
            </button>
          );
        }

        const GroupIcon = item.icon;
        const isOpen = Boolean(openGroups[item.id]);
        const hasActiveChild = item.children.some(
          (child) => child.matchActive !== false && location.pathname === child.to,
        );

        return (
          <div key={item.id} className="space-y-0.5">
            <button
              type="button"
              onClick={() => toggleGroup(item.id)}
              aria-expanded={isOpen}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[14px] transition-colors"
              style={{
                backgroundColor: hasActiveChild && !isOpen ? 'var(--surface-muted)' : 'transparent',
                color: 'var(--ink)',
                fontWeight: hasActiveChild ? 700 : 600,
              }}
            >
              <GroupIcon size={17} strokeWidth={hasActiveChild ? 2.3 : 2} />
              <span className="rail-label min-w-0 flex-1 truncate">{item.label}</span>
              <ChevronDown
                size={16}
                strokeWidth={2.2}
                className={`rail-label shrink-0 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
                style={{ color: 'var(--ink-muted)' }}
              />
            </button>

            {isOpen && (
              <div
                className="rail-collapsible ml-4 space-y-0.5 border-l-2 pl-2.5"
                style={{ borderColor: 'var(--border-strong)' }}
              >
                {item.children.map((child) => {
                  const ChildIcon = child.icon;
                  const childActive = child.matchActive !== false && location.pathname === child.to;
                  return (
                    <button
                      key={`${item.id}-${child.label}`}
                      type="button"
                      onClick={() => requestNavigate(child.to)}
                      className="relative flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] transition-colors"
                      style={{
                        backgroundColor: childActive ? 'var(--accent)' : 'transparent',
                        color: childActive ? 'var(--accent-ink)' : 'var(--ink-muted)',
                        fontWeight: childActive ? 700 : 600,
                      }}
                    >
                      <ChildIcon size={15} strokeWidth={childActive ? 2.3 : 1.95} />
                      <span className="truncate">{child.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );

  const renderSidebarFooter = () => (
    <div className="rail-collapsible space-y-2.5 border-t pt-3 text-xs" style={{ borderColor: 'var(--divider)' }}>
      {ctx.registers.length > 1 && (
        <div>
          <label className="mb-1 block text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            Punto de caja
          </label>
          <select
            className="field-input py-1.5 text-xs"
            value={selectedRegister?.id ?? ''}
            onChange={(e) => selectRegister(e.target.value)}
          >
            {ctx.registers.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} ({r.code})
              </option>
            ))}
          </select>
        </div>
      )}

      {ctx.isLocalMode && (
        <div>
          <label className="mb-1 block text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            Perfil activo (Modo Local)
          </label>
          <select
            className="field-input py-1.5 text-xs"
            value={ctx.profile.role}
            onChange={(e) => void changeLocalRole(e.target.value as AppRole)}
          >
            <option value="admin">Administrador</option>
            <option value="cashier">Cajero</option>
            <option value="seller">Vendedor</option>
            <option value="warehouse">Bodeguero</option>
          </select>
        </div>
      )}

      <div className="flex gap-1.5">
        <button
          type="button"
          className="btn px-2.5 py-1.5 text-xs"
          onClick={toggleTheme}
          aria-label={theme === 'light' ? 'Cambiar a tema oscuro' : 'Cambiar a tema claro'}
        >
          {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
        </button>
      </div>

      <div
        className="flex items-center justify-between rounded-xl px-2.5 py-2"
        style={{ backgroundColor: 'var(--surface-muted)' }}
      >
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold">{ctx.profile.full_name}</div>
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {ctx.profile.role === 'admin'
              ? 'Administrador'
              : ctx.profile.role === 'cashier'
                ? 'Cajero'
                : ctx.profile.role === 'seller'
                  ? 'Vendedor'
                  : 'Bodeguero'}{' '}
            · {activeSession ? 'Turno abierto' : 'Caja cerrada'}
          </div>
        </div>
        <button
          type="button"
          className="btn btn-ghost min-h-0 p-1.5"
          onClick={() => void signOut()}
          aria-label="Cerrar sesión"
        >
          <LogOut size={14} />
        </button>
      </div>
    </div>
  );

  return (
    <div className="no-print flex min-h-screen flex-col">
      <div className="flex flex-1">
        {/* Barra lateral fija fuera del Modo Foco del POS (RF-02) */}
        {/* Riel de solo iconos fijo: se despliega al pasar el mouse y no se desplaza con el contenido */}
        {!isPosFocus && (
          <div className="sidebar-rail-spacer hidden shrink-0 lg:block" aria-hidden="true" />
        )}
        {!isPosFocus && (
          <aside
            className="sidebar-rail fixed top-0 left-0 z-40 hidden h-screen flex-col justify-between border-r p-3.5 lg:flex"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
            onMouseEnter={restoreRailScroll}
          >
            <div
              ref={railScrollRef}
              onScroll={saveRailScroll}
              className="sidebar-rail-scroll min-h-0 flex-1 space-y-3.5"
            >
              <div className="px-1 pt-0.5">{renderBrandHeader()}</div>
              {renderNavLinks('sidebar-fixed')}
            </div>
            {renderSidebarFooter()}
          </aside>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          {/* Barra superior global visible en todo el sistema */}
          <header
            ref={headerRef}
            className={`app-topbar sticky top-0 z-30 flex items-center justify-between gap-3 border-b px-4 py-2.5 ${
              isPosFocus ? 'flex-nowrap' : 'flex-wrap'
            }`}
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
          >
            <div className={`flex min-w-0 items-center gap-2.5 ${isPosFocus ? 'flex-1 overflow-hidden' : ''}`}>
              <button
                type="button"
                className={`btn min-h-0 px-2.5 py-1.5 text-xs ${isPosFocus ? '' : 'lg:hidden'}`}
                onClick={() => (isPosFocus ? setDrawerMenuOpen(true) : setMobileMenuOpen(true))}
                aria-label="Abrir menú de navegación (Alt + M)"
              >
                <Menu size={16} />
                <span>Menú</span>
                <span className={`kbd-hint hidden ${isPosFocus ? '' : 'sm:inline-flex'}`}>Alt+M</span>
              </button>

              <div className={`hidden items-center gap-2 sm:flex ${isPosFocus ? '' : 'lg:hidden'}`}>
                <img src={logoMain} alt="Ferretería El Cabo" className="h-8 w-8 rounded-md object-cover" />
                <span className="truncate text-sm font-bold">{ctx.branch.name}</span>
              </div>

              <div
                className="flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-1 text-xs font-semibold sm:text-[13px]"
                style={{ backgroundColor: 'var(--surface-muted)', color: 'var(--ink)' }}
              >
                <Calendar size={15} className="shrink-0" style={{ color: 'var(--ink-muted)' }} />
                <span className="truncate">{todayLabel}</span>
              </div>

              {selectedRegister && (
                <span
                  className="status-pill hidden xl:inline-flex"
                  style={{
                    backgroundColor: activeSession ? 'var(--ok-bg)' : 'var(--warn-bg)',
                    color: activeSession ? 'var(--ok-ink)' : 'var(--warn-ink)',
                    borderColor: activeSession ? 'var(--ok-border)' : 'var(--warn-border)',
                  }}
                >
                  <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'currentColor' }} />
                  {selectedRegister.code} · {activeSession ? 'Turno abierto' : 'Caja cerrada'}
                </span>
              )}

              {ctx.isLocalMode && (
                <span className="status-pill hidden 2xl:inline-flex" title="Operando sobre base local IndexedDB">
                  Modo Local · {ctx.profile.role}
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {!ctx.isLocalMode && (
                <SyncStatusIndicator
                  state={syncState}
                  onSync={() => void syncNow()}
                  onRetry={() => void retrySync()}
                />
              )}
              {selectedRegister && hasPermission('cash.session') && (
                <button
                  type="button"
                  className="btn min-h-0 px-3.5 py-2 text-[13px] font-bold"
                  style={
                    activeSession
                      ? { backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }
                      : { backgroundColor: 'var(--ok-bg)', borderColor: 'var(--ok-border)', color: 'var(--ok-ink)' }
                  }
                  onClick={() => (activeSession ? setCloseCashOpen(true) : requestNavigate('/cash'))}
                  title={activeSession ? 'Revisar resumen y confirmar cierre de caja' : 'Ir a Control de Caja para abrir turno'}
                >
                  {activeSession ? <Lock size={16} strokeWidth={2.3} /> : <LockOpen size={16} strokeWidth={2.3} />}
                  <span>{activeSession ? 'Cerrar Caja' : 'Abrir Caja'}</span>
                </button>
              )}

              {hasPermission('pos.sell') && !isPosFocus && (
                <button
                  type="button"
                  className="btn btn-charge min-h-0 px-3.5 py-2 text-[13px]"
                  onClick={() => requestNavigate('/pos')}
                >
                  <PlusCircle size={16} strokeWidth={2.3} />
                  <span>Nueva Venta</span>
                </button>
              )}

              <div
                className="flex items-center gap-2 rounded-lg border px-2.5 py-1.5 sm:px-3"
                style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--border)' }}
              >
                <User size={15} className="shrink-0" style={{ color: 'var(--ink-muted)' }} />
                <span className="max-w-[140px] truncate text-[13px] font-bold sm:max-w-[190px]" style={{ color: 'var(--ink)' }}>
                  {ctx.profile.full_name}
                </span>
              </div>

              <button
                type="button"
                className={`btn min-h-0 px-2 py-1.5 text-xs ${isPosFocus ? '' : 'lg:hidden'}`}
                onClick={toggleTheme}
                aria-label={theme === 'light' ? 'Activar modo oscuro' : 'Activar modo claro'}
              >
                {theme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
              </button>

              {isPosFocus && (
                <button
                  type="button"
                  className="btn min-h-0 px-3.5 py-2 text-[13px] font-bold"
                  style={{ backgroundColor: '#dc2626', borderColor: '#dc2626', color: '#ffffff' }}
                  onClick={() => requestNavigate('/dashboard')}
                  title="Salir del Punto de Venta"
                >
                  <LogOut size={15} strokeWidth={2.3} />
                  <span>Salir</span>
                </button>
              )}
            </div>
          </header>

          <main className="min-w-0 flex-1">{children}</main>
        </div>
      </div>

      {/* Menú lateral flotante (Alt + M) */}
      {(drawerMenuOpen || mobileMenuOpen) && (
        <div
          className="modal-backdrop fixed inset-0 z-50 flex"
          role="dialog"
          aria-modal="true"
          aria-label="Menú de módulos"
        >
          <div
            className="app-nav-drawer flex h-full w-72 max-w-[85vw] flex-col justify-between border-r p-4"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)', boxShadow: 'var(--shadow-lg)' }}
          >
            <div className="space-y-4 overflow-y-auto">
              <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--divider)' }}>
                {renderBrandHeader()}
                <button
                  type="button"
                  className="btn btn-ghost min-h-0 p-1.5"
                  onClick={() => {
                    setDrawerMenuOpen(false);
                    setMobileMenuOpen(false);
                  }}
                  aria-label="Cerrar menú"
                >
                  <X size={16} />
                </button>
              </div>
              {renderNavLinks('sidebar-drawer')}
            </div>
            {renderSidebarFooter()}
          </div>
          <button
            type="button"
            className="flex-1 cursor-default"
            aria-label="Cerrar menú flotante"
            onClick={() => {
              setDrawerMenuOpen(false);
              setMobileMenuOpen(false);
            }}
          />
        </div>
      )}

      {/* Confirmación al salir del POS con carrito sin cobrar (RF-02) */}
      {pendingLeaveTarget && (
        <div
          className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirmar salida del Punto de Venta"
        >
          <div className="modal-panel w-full max-w-md p-5">
            <h2 className="text-base font-semibold">{leaveGuard ? leaveGuard.title : 'Venta en curso sin cobrar'}</h2>
            <p className="mt-1.5 mb-5 text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
              {leaveGuard
                ? leaveGuard.message
                : `El carrito conserva ${cartLines.length} artículo(s) guardados localmente. ¿Desea cambiar de módulo ahora?`}
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn text-xs" onClick={() => setPendingLeaveTarget(null)}>
                {leaveGuard ? 'Seguir editando' : 'Seguir en el POS'}
              </button>
              <button
                type="button"
                className="btn btn-primary text-xs"
                onClick={() => {
                  const target = pendingLeaveTarget;
                  setPendingLeaveTarget(null);
                  setLeaveGuard(null);
                  navigate(target);
                }}
              >
                {leaveGuard ? 'Salir y descartar' : 'Cambiar de módulo'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ScannerTestModal />
      {!ctx.isLocalMode && <PhoneLinkHost onScan={(code) => handleScannedCode(code, true)} />}

      {/* Escanear con la cámara: solo en pantallas de celular o tableta */}
      <button
        type="button"
        className="btn btn-primary fixed left-4 z-20 rounded-full px-5 py-3 text-base font-bold shadow-xl lg:hidden"
        style={{ bottom: 'calc(1rem + env(safe-area-inset-bottom))' }}
        onClick={() => setCameraOpen(true)}
      >
        <ScanLine size={20} strokeWidth={2.4} /> Escanear
      </button>
      {cameraOpen && (
        <CameraScannerModal
          startLinked={Boolean(openedLink)}
          screenAction={
            location.pathname === '/purchases/new' || location.pathname === '/inventory/orders'
              ? 'Usar en esta pantalla'
              : null
          }
          onUseInScreen={(code) => handleScannedCode(code)}
          onCreateNew={(code) => {
            setCameraOpen(false);
            setQuickCreateBarcode(code);
          }}
          onClose={() => setCameraOpen(false)}
        />
      )}
      <ConfirmHost />

      <GlobalScannerModal
        scannedCode={scannedCode}
        hit={scannedHit}
        canCreateProduct={hasPermission('catalog.edit') || hasPermission('pos.create_product')}
        onClose={() => setScannedCode(null)}
        onSell={(hit) => {
          const ok = addProductToCart(hit.item.product.id, hit.presentation?.id ?? null, 1);
          setScannedCode(null);
          if (ok && !isPosFocus) navigate('/pos');
        }}
        onCreateNew={(barcode) => {
          setScannedCode(null);
          setQuickCreateBarcode(barcode);
        }}
      />

      <ProductFormModal
        open={Boolean(quickCreateBarcode)}
        branchId={ctx.branch.id}
        defaultTaxRate={ctx.branch.default_tax_rate}
        catalog={catalog}
        canEditCost={hasPermission('catalog.edit_cost') || hasPermission('catalog.edit')}
        prefillTerm={quickCreateBarcode ?? ''}
        onClose={() => setQuickCreateBarcode(null)}
        onCatalogRefresh={refreshCatalog}
        onSaved={(product) => {
          setQuickCreateBarcode(null);
          notify(`Producto "${product.name}" registrado.`, 'ok');
          if (isPosFocus) {
            setTimeout(() => addProductToCart(product.id, null, 1), 60);
          }
        }}
      />

      {selectedRegister && (
        <ManualDrawerModal
          open={manualDrawerOpen}
          registerId={selectedRegister.id}
          registerName={selectedRegister.name}
          drawerPin={selectedRegister.drawer_pin}
          onClose={() => setManualDrawerOpen(false)}
          onOpened={(msg) => notify(msg, 'info')}
        />
      )}

      <CloseCashModal open={closeCashOpen} onClose={() => setCloseCashOpen(false)} />


      <ReceiptModal doc={activeReceipt} autoPrint={receiptAutoPrint} onClose={closeReceipt} />

      {/* Avisos del sistema: más visibles, con ícono, barra de tiempo y sonido según el tipo */}
      <div className="no-print fixed right-4 bottom-4 z-[70] flex w-[min(26rem,calc(100vw-2rem))] flex-col gap-2.5" role="status" aria-live="polite">
        <AnimatePresence initial={false}>
          {notices.map((n) => {
            const tone = n.tone === 'info' ? null : n.tone;
            const Icon = n.tone === 'danger' ? XCircle : n.tone === 'warn' ? AlertTriangle : n.tone === 'ok' ? CheckCircle2 : Info;
            const title = n.tone === 'danger' ? 'Error' : n.tone === 'warn' ? 'Atención' : n.tone === 'ok' ? 'Hecho' : 'Aviso';
            const duration = n.tone === 'danger' ? 9 : n.tone === 'warn' ? 7 : 5.5;
            return (
              <motion.div
                key={n.id}
                layout
                initial={{ opacity: 0, x: 60, scale: 0.95 }}
                animate={{ opacity: 1, x: 0, scale: 1 }}
                exit={{ opacity: 0, x: 60, scale: 0.95 }}
                transition={{ type: 'spring', stiffness: 420, damping: 30 }}
                className="relative overflow-hidden rounded-2xl border-2 pl-4 pr-3 py-3"
                style={{
                  boxShadow: '0 12px 32px rgba(0,0,0,0.22)',
                  backgroundColor: tone ? `var(--${tone}-bg)` : 'var(--surface)',
                  color: tone ? `var(--${tone}-ink)` : 'var(--ink)',
                  borderColor: tone ? `var(--${tone}-border)` : 'var(--border-strong)',
                }}
              >
                <span
                  className="absolute inset-y-0 left-0 w-1.5"
                  style={{ backgroundColor: tone ? `var(--${tone}-ink)` : 'var(--ink-muted)' }}
                  aria-hidden="true"
                />
                <div className="flex items-start gap-3">
                  <Icon size={24} className="mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-extrabold uppercase tracking-wide">{title}</div>
                    <div className="text-[15px] font-semibold leading-snug" style={{ color: 'var(--ink)' }}>
                      {n.text}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="rounded-lg p-1 opacity-70 hover:opacity-100"
                    onClick={() => dismissNotice(n.id)}
                    aria-label="Descartar aviso"
                  >
                    <X size={16} />
                  </button>
                </div>
                <motion.span
                  className="absolute bottom-0 left-0 h-1"
                  style={{ backgroundColor: tone ? `var(--${tone}-ink)` : 'var(--ink-muted)', opacity: 0.5 }}
                  initial={{ width: '100%' }}
                  animate={{ width: '0%' }}
                  transition={{ duration, ease: 'linear' }}
                  aria-hidden="true"
                />
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------
// Indicador de conexión y sincronización (barra superior)
// ------------------------------------------------------------------------------------------------

interface SyncStatusIndicatorProps {
  state: SyncEngineState;
  onSync: () => void;
  onRetry: () => void;
}

const SYNC_ENTITY_LABEL: Record<string, string> = {
  sale: 'Venta',
  cash_session: 'Caja',
  cash_movement: 'Movimiento de caja',
  customer: 'Cliente',
  product: 'Producto',
  product_bulk_status: 'Productos',
  purchase: 'Compra',
  sale_void: 'Anulación / devolución',
  audit_event: 'Bitácora',
};

function SyncStatusIndicator({ state, onSync, onRetry }: SyncStatusIndicatorProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const total = state.pending + state.failed;
  const tone: 'ok' | 'warn' | 'info' | 'danger' = state.syncing
    ? 'info'
    : state.failed > 0
      ? 'danger'
      : !state.online || state.pending > 0
        ? 'warn'
        : 'ok';
  const label = state.syncing
    ? `Sincronizando ${total}...`
    : state.failed > 0
      ? `${state.failed} con error`
      : !state.online || state.pending > 0
        ? `Modo local · ${state.pending} pendiente(s)`
        : 'En línea';
  const palette = {
    ok: { bg: 'var(--ok-bg)', border: 'var(--ok-border)', ink: 'var(--ok-ink)' },
    warn: { bg: 'var(--warn-bg)', border: 'var(--warn-border)', ink: 'var(--warn-ink)' },
    danger: { bg: 'var(--danger-bg)', border: 'var(--danger-border)', ink: 'var(--danger-ink)' },
    info: { bg: '#e0edff', border: '#93c5fd', ink: '#1d4ed8' },
  }[tone];
  const lastSync = state.lastSyncAt
    ? new Date(state.lastSyncAt).toLocaleString('es-NI', { dateStyle: 'short', timeStyle: 'short' })
    : 'Aún no se ha sincronizado';

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        className="inline-flex min-h-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[13px] font-bold"
        style={{ backgroundColor: palette.bg, borderColor: palette.border, color: palette.ink }}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`Estado de conexión: ${label}`}
        title="Estado de conexión y sincronización"
      >
        {state.syncing ? (
          <RefreshCw size={14} className="animate-spin" style={{ animationDuration: '1.6s' }} />
        ) : tone === 'danger' ? (
          <AlertTriangle size={14} />
        ) : tone === 'warn' ? (
          <WifiOff size={14} />
        ) : (
          <Wifi size={14} />
        )}
        <span className="whitespace-nowrap">{label}</span>
      </button>

      {open && (
        <div
          className="absolute right-0 z-50 mt-2 w-[340px] max-w-[92vw] rounded-xl border p-3.5 shadow-xl"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--ink)' }}
          role="dialog"
          aria-label="Panel de sincronización"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-bold">
              {state.online ? 'Conectado a Supabase' : 'Sin conexión · Modo local'}
            </span>
            <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: palette.ink }} aria-hidden="true" />
          </div>
          <p className="mt-1 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
            Última sincronización: {lastSync}
          </p>
          {!state.online && (
            <p className="mt-2 rounded-lg px-2.5 py-1.5 text-xs font-semibold" style={{ backgroundColor: 'var(--warn-bg)', color: 'var(--warn-ink)' }}>
              Puede seguir vendiendo: las operaciones se guardan en este equipo y se suben solas al volver la señal.
            </p>
          )}

          <div className="mt-3 max-h-64 space-y-1.5 overflow-y-auto">
            {state.items.length === 0 ? (
              <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                No hay operaciones pendientes.
              </p>
            ) : (
              state.items.map((it) => (
                <div
                  key={it.queueId}
                  className="rounded-lg border px-2.5 py-1.5 text-xs"
                  style={{
                    borderColor: it.status === 'failed' ? 'var(--danger-border)' : 'var(--border)',
                    backgroundColor: it.status === 'failed' ? 'var(--danger-bg)' : 'var(--surface-muted)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold">{it.label || SYNC_ENTITY_LABEL[it.entity] || it.entity}</span>
                    <span
                      className="shrink-0 font-semibold"
                      style={{ color: it.status === 'failed' ? 'var(--danger-ink)' : 'var(--ink-muted)' }}
                    >
                      {it.status === 'failed' ? 'Error' : it.status === 'syncing' ? 'Subiendo…' : 'Pendiente'}
                    </span>
                  </div>
                  <div className="font-medium" style={{ color: 'var(--ink-muted)' }}>
                    {SYNC_ENTITY_LABEL[it.entity] ?? it.entity} ·{' '}
                    {new Date(it.createdAt).toLocaleTimeString('es-NI', { hour: '2-digit', minute: '2-digit' })}
                  </div>
                  {it.lastError && (
                    <div className="mt-0.5 font-semibold" style={{ color: 'var(--danger-ink)' }}>
                      {it.lastError}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="mt-3 flex justify-end gap-2">
            {state.failed > 0 && (
              <button type="button" className="btn min-h-0 px-3 py-1.5 text-xs font-bold" disabled={state.syncing} onClick={onRetry}>
                <RotateCcw size={13} /> Reintentar
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary min-h-0 px-3 py-1.5 text-xs font-bold"
              disabled={state.syncing}
              onClick={onSync}
            >
              <RefreshCw size={13} className={state.syncing ? 'animate-spin' : ''} />
              {state.syncing ? 'Sincronizando…' : 'Sincronizar ahora'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
