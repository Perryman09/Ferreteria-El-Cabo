import { useEffect, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Boxes,
  Cpu,
  FileText,
  History,
  LockOpen,
  LogOut,
  Menu,
  Moon,
  Package,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShoppingCart,
  Sun,
  Truck,
  Users,
  Vault,
  WifiOff,
  X,
} from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { useGlobalBarcodeScanner } from '@/hooks/useGlobalBarcodeScanner';
import { getHardwareConfig } from '@/services/hardwareService';
import type { BarcodeHit } from '@/lib/search';
import type { AppRole } from '@/types/database';
import type { PermissionKey } from '@/types/domain';
import { GlobalScannerModal } from './GlobalScannerModal';
import { HardwareSettingsModal } from './HardwareSettingsModal';
import { ManualDrawerModal } from './ManualDrawerModal';
import { ProductFormModal } from './ProductFormModal';
import { ReceiptModal } from './ReceiptModal';

interface NavEntry {
  to: string;
  label: string;
  icon: typeof ShoppingCart;
  permission?: PermissionKey;
}

const NAV_ITEMS: NavEntry[] = [
  { to: '/pos', label: 'Punto de Venta', icon: ShoppingCart, permission: 'pos.sell' },
  { to: '/cash', label: 'Control de Caja', icon: Vault, permission: 'cash.session' },
  { to: '/sales', label: 'Facturas y Devoluciones', icon: History, permission: 'sales.reprint' },
  { to: '/products', label: 'Catálogo de Productos', icon: Package },
  { to: '/inventory', label: 'Inventario y Kardex', icon: Boxes },
  { to: '/purchases', label: 'Compras y Proveedores', icon: Truck, permission: 'purchases.manage' },
  { to: '/customers', label: 'Clientes y Crédito', icon: Users, permission: 'customers.manage' },
  { to: '/quotes', label: 'Cotizaciones / Proformas', icon: FileText, permission: 'quotes.manage' },
  { to: '/reports', label: 'Reportes Financieros', icon: BarChart3, permission: 'reports.view' },
  { to: '/audit', label: 'Seguridad y Auditoría', icon: ShieldAlert, permission: 'audit.view' },
  { to: '/settings', label: 'Configuración y Roles', icon: Settings, permission: 'settings.manage' },
];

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
    isOnline,
    pendingSyncCount,
    isSyncing,
    syncNow,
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
  const [hardwareModalOpen, setHardwareModalOpen] = useState(false);
  const [scannedCode, setScannedCode] = useState<string | null>(null);
  const [quickCreateBarcode, setQuickCreateBarcode] = useState<string | null>(null);
  const [pendingLeaveTarget, setPendingLeaveTarget] = useState<string | null>(null);

  const visibleNav = NAV_ITEMS.filter((item) => !item.permission || hasPermission(item.permission));

  const requestNavigate = (to: string) => {
    setDrawerMenuOpen(false);
    setMobileMenuOpen(false);
    if (to === location.pathname) return;
    if (isPosFocus && cartLines.length > 0) {
      setPendingLeaveTarget(to);
      return;
    }
    navigate(to);
  };

  // Escáner global 3nStar HID en cualquier pantalla (RF-19)
  useGlobalBarcodeScanner({
    enabled: Boolean(ctx),
    onScan: (code) => {
      const hit = searchIndex.findByBarcode(code);
      if (isPosFocus && directPosScan && hit) {
        addProductToCart(hit.item.product.id, hit.presentation?.id ?? null, 1);
        notify(`Agregado: ${hit.item.product.name}`, 'ok');
        return;
      }
      setScannedCode(code);
    },
  });

  // Atajos globales: Alt + M (menú flotante en modo foco POS, RF-02) y Alt + G (gaveta manual CAJA 3, RF-14)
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
  const hwCfg = getHardwareConfig();

  const renderNavLinks = () => (
    <nav aria-label="Navegación principal" className="space-y-1">
      {visibleNav.map((item) => {
        const Icon = item.icon;
        const active = location.pathname === item.to;
        return (
          <button
            key={item.to}
            type="button"
            onClick={() => requestNavigate(item.to)}
            className="flex w-full items-center gap-2.5 rounded px-3 py-2 text-left text-sm font-semibold"
            style={{
              backgroundColor: active ? 'var(--accent)' : 'transparent',
              color: active ? 'var(--accent-ink)' : 'var(--ink)',
            }}
          >
            <Icon size={17} />
            <span className="truncate">{item.label}</span>
            {item.to === '/pos' && cartLines.length > 0 && (
              <span
                className="ml-auto rounded px-1.5 py-0.5 text-xs font-bold"
                style={{
                  backgroundColor: active ? 'rgba(0,0,0,0.25)' : 'var(--surface-muted)',
                  color: active ? 'var(--accent-ink)' : 'var(--ink)',
                }}
              >
                {cartLines.length}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );

  const renderSidebarFooter = () => (
    <div className="space-y-2 border-t pt-3 text-xs" style={{ borderColor: 'var(--divider)' }}>
      {ctx.registers.length > 1 && (
        <div>
          <label className="mb-1 block font-semibold">Punto de caja</label>
          <select
            className="field-input text-xs"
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
          <label className="mb-1 block font-semibold">Simular rol (RF-34)</label>
          <select
            className="field-input text-xs"
            value={ctx.profile.role}
            onChange={(e) => void changeLocalRole(e.target.value as AppRole)}
          >
            <option value="admin">Administrador</option>
            <option value="cashier">Cajero</option>
            <option value="warehouse">Bodeguero</option>
          </select>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          className="btn flex-1 text-xs"
          onClick={() => setHardwareModalOpen(true)}
          title="Configurar 3nStar RPT004 y gaveta CAJA 3"
        >
          <Cpu size={14} /> 3nStar
        </button>
        {hasPermission('cash.open_drawer_manual') && (
          <button
            type="button"
            className="btn flex-1 text-xs"
            onClick={() => setManualDrawerOpen(true)}
            title="Abrir gaveta CAJA 3 (Alt + G)"
          >
            <LockOpen size={14} /> CAJA 3
          </button>
        )}
        <button
          type="button"
          className="btn text-xs"
          onClick={toggleTheme}
          aria-label={theme === 'light' ? 'Cambiar a tema oscuro' : 'Cambiar a tema claro'}
        >
          {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
        </button>
      </div>

      <div className="flex items-center justify-between pt-1">
        <div className="min-w-0">
          <div className="truncate font-bold">{ctx.profile.full_name}</div>
          <div style={{ color: 'var(--ink-muted)' }}>
            Rol: {ctx.profile.role} · {activeSession ? 'Turno abierto' : 'Caja cerrada'}
          </div>
        </div>
        <button type="button" className="btn text-xs" onClick={() => void signOut()} aria-label="Cerrar sesión">
          <LogOut size={14} />
        </button>
      </div>
    </div>
  );

  return (
    <div className="no-print flex min-h-screen flex-col">
      {(!isOnline || pendingSyncCount > 0 || ctx.isLocalMode) && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1 text-xs font-semibold"
          style={{
            backgroundColor: !isOnline ? 'var(--warn-bg)' : 'var(--surface-muted)',
            color: !isOnline ? 'var(--warn-ink)' : 'var(--ink)',
            borderColor: 'var(--divider)',
          }}
        >
          <div className="flex items-center gap-2">
            {!isOnline && <WifiOff size={14} />}
            {ctx.isLocalMode ? (
              <span>
                Modo local en navegador (IndexedDB). Configure VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY para sincronizar con Supabase.
              </span>
            ) : !isOnline ? (
              <span>Sin internet: operando sobre cola local offline ({pendingSyncCount} pendiente(s)).</span>
            ) : (
              <span>{pendingSyncCount} operación(es) pendientes de sincronizar con Supabase.</span>
            )}
          </div>
          {!ctx.isLocalMode && pendingSyncCount > 0 && (
            <button type="button" disabled={!isOnline || isSyncing} className="btn py-0.5 text-xs" onClick={() => void syncNow()}>
              <RefreshCw size={12} />
              {isSyncing ? 'Sincronizando...' : 'Sincronizar ahora'}
            </button>
          )}
        </div>
      )}

      <div className="flex flex-1">
        {/* Barra lateral fija oculta automáticamente en el Modo Foco del POS (RF-02) */}
        {!isPosFocus && (
          <aside
            className="hidden w-64 shrink-0 flex-col justify-between border-r p-3 lg:flex"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
          >
            <div className="space-y-4">
              <div className="border-b pb-3" style={{ borderColor: 'var(--divider)' }}>
                <div className="text-xs font-bold" style={{ color: 'var(--ink-muted)' }}>
                  [LOGO]
                </div>
                <div className="text-base font-bold leading-tight">{ctx.branch.name}</div>
                <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  {selectedRegister ? `${selectedRegister.name} (${selectedRegister.code})` : 'Sin caja asignada'}
                </div>
              </div>
              {renderNavLinks()}
            </div>
            {renderSidebarFooter()}
          </aside>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          {/* Cabecera compacta: en móvil para todos los módulos; en escritorio solo cuando estamos en Modo Foco POS */}
          <header
            className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 ${isPosFocus ? '' : 'lg:hidden'}`}
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                className="btn px-2.5 py-1 text-xs"
                onClick={() => (isPosFocus ? setDrawerMenuOpen(true) : setMobileMenuOpen(true))}
                aria-label="Abrir menú de navegación (Alt + M)"
              >
                <Menu size={16} />
                <span>Menú</span>
                <span className="hidden sm:inline">(Alt+M)</span>
              </button>
              <span className="hidden truncate text-sm font-bold sm:inline">{ctx.branch.name}</span>
              {selectedRegister && (
                <span
                  className="hidden rounded border px-2 py-0.5 text-xs font-semibold sm:inline-block"
                  style={{
                    backgroundColor: activeSession ? 'var(--ok-bg)' : 'var(--warn-bg)',
                    color: activeSession ? 'var(--ok-ink)' : 'var(--warn-ink)',
                    borderColor: activeSession ? 'var(--ok-border)' : 'var(--warn-border)',
                  }}
                >
                  {selectedRegister.code}: {activeSession ? 'Turno abierto' : 'Caja cerrada'}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className="btn px-2.5 py-1 text-xs"
                onClick={() => setHardwareModalOpen(true)}
                title="Periféricos 3nStar y CAJA 3"
              >
                <Cpu size={14} />
                <span className="hidden md:inline">3nStar ({hwCfg.transport === 'none' ? 'Web' : hwCfg.transport})</span>
              </button>

              {hasPermission('cash.open_drawer_manual') && (
                <button
                  type="button"
                  className="btn px-2.5 py-1 text-xs"
                  onClick={() => setManualDrawerOpen(true)}
                  title="Apertura manual auditada de gaveta CAJA 3 (Alt + G)"
                >
                  <LockOpen size={14} />
                  <span className="hidden md:inline">CAJA 3 (Alt+G)</span>
                </button>
              )}

              <button
                type="button"
                className="btn px-2 py-1 text-xs"
                onClick={toggleTheme}
                aria-label={theme === 'light' ? 'Activar modo oscuro' : 'Activar modo claro'}
              >
                {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
              </button>

              {isPosFocus && (
                <button
                  type="button"
                  className="btn px-2 py-1 text-xs"
                  onClick={() => requestNavigate('/products')}
                >
                  <span>Salir</span>
                  <span className="hidden sm:inline">del POS</span>
                </button>
              )}
            </div>
          </header>

          <main className="min-w-0 flex-1">{children}</main>
        </div>
      </div>

      {/* Drawer flotante de navegación para Modo Foco POS y pantallas móviles (RF-02, RNF-11) */}
      {(drawerMenuOpen || mobileMenuOpen) && (
        <div
          className="fixed inset-0 z-50 flex"
          style={{ backgroundColor: 'rgba(15, 15, 15, 0.55)' }}
          role="dialog"
          aria-modal="true"
          aria-label="Menú de módulos"
        >
          <div
            className="flex h-full w-72 max-w-[85vw] flex-col justify-between border-r p-4"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <div className="space-y-4 overflow-y-auto">
              <div className="flex items-center justify-between border-b pb-2" style={{ borderColor: 'var(--divider)' }}>
                <div>
                  <div className="text-xs font-bold" style={{ color: 'var(--ink-muted)' }}>
                    [LOGO]
                  </div>
                  <div className="font-bold">{ctx.branch.name}</div>
                </div>
                <button
                  type="button"
                  className="btn px-2 py-1"
                  onClick={() => {
                    setDrawerMenuOpen(false);
                    setMobileMenuOpen(false);
                  }}
                  aria-label="Cerrar menú"
                >
                  <X size={16} />
                </button>
              </div>
              {renderNavLinks()}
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

      {/* Confirmación antes de salir del POS con carrito activo sin cobrar (RF-02) */}
      {pendingLeaveTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(15, 15, 15, 0.65)' }}
          role="dialog"
          aria-modal="true"
          aria-label="Confirmar salida del Punto de Venta"
        >
          <div
            className="w-full max-w-md rounded border p-4"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <h2 className="mb-1 text-base font-bold">Hay una venta en curso sin cobrar</h2>
            <p className="mb-4 text-sm" style={{ color: 'var(--ink-muted)' }}>
              El carrito conserva {cartLines.length} artículo(s) guardados localmente, pero aún no se ha emitido el cobro. ¿Desea salir del Punto de Venta?
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn" onClick={() => setPendingLeaveTarget(null)}>
                Seguir en el POS
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  const target = pendingLeaveTarget;
                  setPendingLeaveTarget(null);
                  navigate(target);
                }}
              >
                Salir conservando carrito
              </button>
            </div>
          </div>
        </div>
      )}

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

      <HardwareSettingsModal open={hardwareModalOpen} onClose={() => setHardwareModalOpen(false)} />

      <ReceiptModal doc={activeReceipt} autoPrint={receiptAutoPrint} onClose={closeReceipt} />

      {/* Notificaciones accesibles */}
      {notices.length > 0 && (
        <div className="fixed right-3 bottom-3 z-50 flex max-w-sm flex-col gap-2" role="status" aria-live="polite">
          {notices.map((n) => (
            <div
              key={n.id}
              className="flex items-start justify-between gap-2 rounded border px-3 py-2 text-xs font-semibold shadow-sm"
              style={{
                backgroundColor:
                  n.tone === 'danger'
                    ? 'var(--danger-bg)'
                    : n.tone === 'warn'
                      ? 'var(--warn-bg)'
                      : n.tone === 'ok'
                        ? 'var(--ok-bg)'
                        : 'var(--surface)',
                color:
                  n.tone === 'danger'
                    ? 'var(--danger-ink)'
                    : n.tone === 'warn'
                      ? 'var(--warn-ink)'
                      : n.tone === 'ok'
                        ? 'var(--ok-ink)'
                        : 'var(--ink)',
                borderColor:
                  n.tone === 'danger'
                    ? 'var(--danger-border)'
                    : n.tone === 'warn'
                      ? 'var(--warn-border)'
                      : n.tone === 'ok'
                        ? 'var(--ok-border)'
                        : 'var(--border)',
              }}
            >
              <span>{n.text}</span>
              <button type="button" onClick={() => dismissNotice(n.id)} aria-label="Descartar aviso">
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
