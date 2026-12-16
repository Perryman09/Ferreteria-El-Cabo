import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Banknote,
  CreditCard,
  Download,
  Edit3,
  FileText,
  Mail,
  MapPin,
  Phone,
  Plus,
  Power,
  Printer,
  Search,
  Trash2,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { DenominationGrid, countsToBreakdown, emptyDenominationCounts } from '@/components/DenominationGrid';
import { useApp } from '@/context/AppContext';
import { breakdownTotal, mergeBreakdown, planChange } from '@/lib/coinChange';
import { exportToPdf, exportToXlsx, type ExportColumn } from '@/lib/exportUtils';
import { formatMoney, round2 } from '@/lib/money';
import { kickCashDrawer } from '@/services/hardwareService';
import {
  deleteCustomer,
  fetchCustomerStatement,
  fetchSaleDocument,
  logClientAuditEvent,
  registerCustomerPayment,
  saveCustomer,
} from '@/services/posBackend';
import type { CustomerCreditPaymentRow, CustomerRow, QuoteRow, SaleRow } from '@/types/database';

type CustomerFilterTab = 'all' | 'debtors' | 'active' | 'inactive';
type HistoryTab = 'sales' | 'credit' | 'quotes';

const EMPTY_CUSTOMER_FORM: Partial<CustomerRow> & { name: string } = {
  name: '',
  tax_id: '',
  phone: '',
  email: '',
  address: '',
  credit_limit: 0,
  credit_days: 30,
  notes: '',
  active: true,
};

export function CustomersPage() {
  const {
    ctx,
    customers,
    activeSession,
    drawer,
    selectedRegister,
    hasPermission,
    openReceipt,
    refreshCustomers,
    refreshSession,
    notify,
  } = useApp();

  const [query, setQuery] = useState('');
  const [filterTab, setFilterTab] = useState<CustomerFilterTab>('all');
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<Partial<CustomerRow> & { name: string }>(EMPTY_CUSTOMER_FORM);

  const [selectedCustomer, setSelectedCustomer] = useState<CustomerRow | null>(null);
  const [historyTab, setHistoryTab] = useState<HistoryTab>('sales');
  const [statementSales, setStatementSales] = useState<SaleRow[]>([]);
  const [statementPayments, setStatementPayments] = useState<CustomerCreditPaymentRow[]>([]);
  const [statementQuotes, setStatementQuotes] = useState<QuoteRow[]>([]);
  const [loadingStatement, setLoadingStatement] = useState(false);

  const [payModalOpen, setPayModalOpen] = useState(false);
  const [paySaleId, setPaySaleId] = useState<string>('');
  const [payAmount, setPayAmount] = useState<number>(0);
  const [payMethod, setPayMethod] = useState<'cash' | 'transfer' | 'card'>('cash');
  const [payRef, setPayRef] = useState('');
  const [payCounts, setPayCounts] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);

  const denominations = useMemo(() => ctx?.denominations ?? [], [ctx]);
  const canAssignCredit = hasPermission('customers.credit');
  const canManageCustomers = hasPermission('customers.manage');

  const portfolioStats = useMemo(() => {
    const totalReceivable = customers.reduce((acc, c) => acc + c.balance, 0);
    const totalLimit = customers.reduce((acc, c) => acc + c.credit_limit, 0);
    const totalAvailable = customers.reduce((acc, c) => acc + Math.max(0, c.credit_limit - c.balance), 0);
    const totalStoreCredit = customers.reduce((acc, c) => acc + c.store_credit, 0);
    const activeDebtors = customers.filter((c) => c.balance > 0).length;
    const activeCount = customers.filter((c) => c.active).length;
    const utilizationPct = totalLimit > 0 ? Math.min(100, Math.round((totalReceivable / totalLimit) * 100)) : 0;
    return {
      totalReceivable,
      totalLimit,
      totalAvailable,
      totalStoreCredit,
      activeDebtors,
      activeCount,
      utilizationPct,
    };
  }, [customers]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return customers.filter((c) => {
      if (filterTab === 'debtors' && c.balance <= 0) return false;
      if (filterTab === 'active' && !c.active) return false;
      if (filterTab === 'inactive' && c.active) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        (c.tax_id ?? '').toLowerCase().includes(q) ||
        (c.phone ?? '').toLowerCase().includes(q) ||
        (c.email ?? '').toLowerCase().includes(q) ||
        (c.address ?? '').toLowerCase().includes(q)
      );
    });
  }, [customers, query, filterTab]);

  const loadStatement = useCallback(
    async (customer: CustomerRow) => {
      setSelectedCustomer(customer);
      setLoadingStatement(true);
      try {
        const res = await fetchCustomerStatement(customer.id);
        setStatementSales(res.sales);
        setStatementPayments(res.payments);
        setStatementQuotes(res.quotes);
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), 'danger');
      } finally {
        setLoadingStatement(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    if (selectedCustomer) {
      const updated = customers.find((c) => c.id === selectedCustomer.id);
      if (updated) setSelectedCustomer(updated);
    }
  }, [customers, selectedCustomer]);

  const creditSales = useMemo(
    () => statementSales.filter((s) => s.is_credit || s.balance_due > 0),
    [statementSales],
  );

  const customerTotalBought = useMemo(
    () => statementSales.filter((s) => s.status !== 'voided').reduce((acc, s) => acc + s.total, 0),
    [statementSales],
  );

  if (!ctx) return null;

  const receivedBd = countsToBreakdown(denominations, payCounts);
  const receivedCash = round2(breakdownTotal(receivedBd));
  const changeNeeded = payMethod === 'cash' ? Math.max(0, round2(receivedCash - payAmount)) : 0;
  const drawerPlusRec = (() => {
    try {
      return mergeBreakdown(drawer, receivedBd, 1);
    } catch {
      return drawer;
    }
  })();
  const changePlan = planChange(changeNeeded, drawerPlusRec);

  const handleSaveCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const saved = await saveCustomer(ctx.branch.id, form);
      await refreshCustomers();
      setFormOpen(false);
      if (selectedCustomer?.id === saved.id) {
        setSelectedCustomer(saved);
      }
      notify(`Cliente "${saved.name}" guardado correctamente.`, 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleActive = async (cust: CustomerRow) => {
    try {
      await saveCustomer(ctx.branch.id, { ...cust, active: !cust.active });
      await refreshCustomers();
      notify(`Cliente "${cust.name}" ${!cust.active ? 'activado' : 'desactivado'}.`, 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const handleDeleteCustomer = async (cust: CustomerRow) => {
    if (cust.balance > 0) {
      notify(`No se puede eliminar "${cust.name}" porque mantiene un saldo pendiente de ${formatMoney(cust.balance)}.`, 'warn');
      return;
    }
    if (!window.confirm(`¿Eliminar cliente "${cust.name}"? Si registra ventas o cotizaciones previas, se desactivará para preservar el historial.`)) {
      return;
    }
    try {
      const outcome = await deleteCustomer(cust.id);
      await refreshCustomers();
      if (selectedCustomer?.id === cust.id && outcome === 'deleted') {
        setSelectedCustomer(null);
      }
      notify(
        outcome === 'deleted'
          ? `Cliente "${cust.name}" eliminado.`
          : `Cliente "${cust.name}" desactivado por tener historial de operaciones.`,
        'ok',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const handleReprintCustomerSale = async (saleId: string) => {
    try {
      const doc = await fetchSaleDocument(saleId);
      void logClientAuditEvent('sales.reprint', 'sales', saleId, { folio: doc.sale.folio }, selectedRegister?.id);
      openReceipt({ ...doc, isReprint: true }, false);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const handleRegisterPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCustomer) return;
    if (payMethod === 'cash') {
      if (!activeSession) {
        notify('Abra un turno de caja antes de recibir abonos en efectivo.', 'warn');
        return;
      }
      if (receivedCash + 0.001 < payAmount) {
        notify('El efectivo recibido por denominación es menor al abono.', 'warn');
        return;
      }
      if (changeNeeded > 0 && !changePlan.exact) {
        notify('No hay piezas suficientes en gaveta para dar el vuelto exacto.', 'danger');
        return;
      }
    }

    setBusy(true);
    try {
      const res = await registerCustomerPayment({
        customer_id: selectedCustomer.id,
        sale_id: paySaleId || undefined,
        amount: payAmount,
        method: payMethod,
        reference: payRef || undefined,
        session_id: activeSession?.id,
        received_breakdown: payMethod === 'cash' ? receivedBd : [],
        change_breakdown: payMethod === 'cash' && changePlan.exact ? changePlan.exact.breakdown : [],
      });

      if (payMethod === 'cash' && selectedRegister) {
        await kickCashDrawer(selectedRegister.drawer_pin);
      }

      setPayModalOpen(false);
      await Promise.all([refreshCustomers(), refreshSession(), loadStatement(res.customer)]);

      exportToPdf({
        filename: `recibo-abono-${res.customer.name.replace(/\s+/g, '-')}-${res.payment.id.slice(0, 6)}`,
        title: 'Recibo Oficial de Abono a Cuenta',
        subtitle: `Cliente: ${res.customer.name} · Fecha: ${new Date(res.payment.created_at).toLocaleString('es-NI')}`,
        columns: [
          { header: 'Detalle', value: (r) => r.k },
          { header: 'Valor', value: (r) => r.v },
        ],
        rows: [
          { k: 'Monto abonado', v: formatMoney(res.payment.amount) },
          { k: 'Método de pago', v: res.payment.method.toUpperCase() },
          { k: 'Referencia', v: res.payment.reference ?? '-' },
          { k: 'Nuevo saldo pendiente', v: formatMoney(res.customer.balance) },
          {
            k: 'Cupo de crédito disponible',
            v: formatMoney(Math.max(0, res.customer.credit_limit - res.customer.balance)),
          },
        ],
      });

      notify(`Abono de ${formatMoney(res.payment.amount)} registrado y recibo generado.`, 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const statementCols: ExportColumn<SaleRow>[] = [
    { header: 'Folio', value: (r) => `#${String(r.folio).padStart(6, '0')}` },
    { header: 'Fecha', value: (r) => new Date(r.created_at).toLocaleDateString('es-NI') },
    { header: 'Tipo', value: (r) => (r.is_credit ? 'Crédito' : 'Contado') },
    { header: 'Vencimiento', value: (r) => r.due_date ?? '-' },
    { header: 'Total factura', value: (r) => r.total },
    { header: 'Saldo pendiente', value: (r) => r.balance_due },
  ];

  const today = new Date().toISOString().slice(0, 10);

  return (
    <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Directorio de Clientes, Crédito e Historial</h1>
          <p className="mt-0.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
            Gestión integral de clientes (RUC/cédula, teléfono, dirección, cupo de crédito, abonos e historial completo de compras)
          </p>
        </div>

        {canManageCustomers && (
          <button
            type="button"
            className="btn btn-charge px-4 py-2 text-sm font-bold"
            onClick={() => {
              setForm({ ...EMPTY_CUSTOMER_FORM });
              setFormOpen(true);
            }}
          >
            <Plus size={17} strokeWidth={2.5} /> Nuevo Cliente
          </button>
        )}
      </div>

      {/* KPIs de Cartera y Directorio */}
      <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        <BentoCard hero className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-sm">
            <span className="font-semibold" style={{ color: 'var(--hero-muted)' }}>
              Cartera total por cobrar
            </span>
            <Wallet size={16} style={{ color: 'var(--hero-muted)' }} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={portfolioStats.totalReceivable} format="currency" />
          </div>
          <div className="mt-2 text-xs font-medium" style={{ color: 'var(--hero-muted)' }}>
            {portfolioStats.activeDebtors} cliente(s) con saldo pendiente
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            <span>Cupo total disponible</span>
            <CreditCard size={16} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={portfolioStats.totalAvailable} format="currency" />
          </div>
          <div className="mt-2.5 space-y-1">
            <div className="h-2 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--surface-muted)' }}>
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${portfolioStats.utilizationPct}%`,
                  backgroundColor: portfolioStats.utilizationPct > 80 ? 'var(--brand-amber)' : 'var(--brand-blue)',
                }}
              />
            </div>
            <div className="text-xs font-medium tabular-nums" style={{ color: 'var(--ink-muted)' }}>
              Uso de línea: {portfolioStats.utilizationPct}% de {formatMoney(portfolioStats.totalLimit)}
            </div>
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            <span>Notas de crédito a favor</span>
            <Banknote size={16} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={portfolioStats.totalStoreCredit} format="currency" />
          </div>
          <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
            Redimibles en mostrador POS
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            <span>Directorio de clientes</span>
            <Users size={16} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={customers.length} format="integer" />
          </div>
          <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
            {portfolioStats.activeCount} activo(s) registrados
          </div>
        </BentoCard>
      </div>

      {/* Barra de búsqueda y filtros */}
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
              placeholder="Buscar por nombre, RUC/cédula, teléfono o dirección..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <PillTabs
            layoutId="customers-filter-tabs"
            size="sm"
            value={filterTab}
            onChange={setFilterTab}
            options={[
              { value: 'all', label: 'Todos', count: customers.length },
              { value: 'debtors', label: 'Con deuda', count: portfolioStats.activeDebtors },
              { value: 'active', label: 'Activos', count: portfolioStats.activeCount },
              { value: 'inactive', label: 'Inactivos', count: customers.length - portfolioStats.activeCount },
            ]}
          />
        </div>
      </BentoCard>

      <div className="grid gap-4 lg:grid-cols-12">
        <BentoCard largeRadius className="overflow-hidden lg:col-span-7">
          {filtered.length === 0 ? (
            <div className="space-y-3 p-8 text-center">
              <p className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                No se encontraron clientes con ese criterio.
              </p>
              {canManageCustomers && (
                <button
                  type="button"
                  className="btn btn-primary text-sm"
                  onClick={() => {
                    setForm({ ...EMPTY_CUSTOMER_FORM });
                    setFormOpen(true);
                  }}
                >
                  <Plus size={16} /> Registrar Cliente
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr className="text-left">
                    <th>Cliente / Identificación</th>
                    <th>Dirección</th>
                    <th className="text-right">Cupo / Plazo</th>
                    <th className="text-right">Deuda actual</th>
                    <th>Estado</th>
                    <th className="text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((c) => (
                    <tr
                      key={c.id}
                      style={{
                        backgroundColor: selectedCustomer?.id === c.id ? 'var(--surface-muted)' : undefined,
                      }}
                    >
                      <td>
                        <button
                          type="button"
                          onClick={() => void loadStatement(c)}
                          className="cursor-pointer border-0 bg-transparent p-0 text-left font-bold hover:underline"
                          style={{ color: 'var(--ink)' }}
                        >
                          {c.name}
                        </button>
                        <div className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                          {[c.tax_id ? `ID: ${c.tax_id}` : null, c.phone ? `Tel: ${c.phone}` : null].filter(Boolean).join(' · ') ||
                            'Sin RUC ni teléfono'}
                        </div>
                      </td>
                      <td className="max-w-[160px] truncate text-xs font-medium" title={c.address ?? ''}>
                        {c.address ?? '-'}
                      </td>
                      <td className="text-right tabular-nums">
                        <div className="font-semibold">{formatMoney(c.credit_limit)}</div>
                        <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                          {c.credit_days} días
                        </div>
                      </td>
                      <td
                        className="text-right font-bold tabular-nums"
                        style={{ color: c.balance > 0 ? 'var(--warn-ink)' : 'var(--ink)' }}
                      >
                        <div>{formatMoney(c.balance)}</div>
                        {c.store_credit > 0 && (
                          <div className="text-xs font-semibold" style={{ color: 'var(--ok-ink)' }}>
                            A favor: {formatMoney(c.store_credit)}
                          </div>
                        )}
                      </td>
                      <td>
                        <span
                          className="inline-flex rounded-full border px-2 py-0.5 text-xs font-bold"
                          style={{
                            backgroundColor: c.active ? 'var(--ok-bg)' : 'var(--surface-muted)',
                            borderColor: c.active ? 'var(--ok-border)' : 'var(--border-strong)',
                            color: c.active ? 'var(--ok-ink)' : 'var(--ink-muted)',
                          }}
                        >
                          {c.active ? 'Activo' : 'Inactivo'}
                        </span>
                      </td>
                      <td className="text-right">
                        <div className="inline-flex gap-1">
                          <button
                            type="button"
                            className="btn min-h-0 px-2.5 py-1.5 text-xs"
                            onClick={() => void loadStatement(c)}
                            title="Ver historial y estado de cuenta"
                          >
                            <FileText size={14} /> Historial
                          </button>
                          {canManageCustomers && (
                            <>
                              <button
                                type="button"
                                className="btn min-h-0 px-2 py-1.5 text-xs"
                                onClick={() => {
                                  setForm(c);
                                  setFormOpen(true);
                                }}
                                title="Editar cliente"
                              >
                                <Edit3 size={14} />
                              </button>
                              <button
                                type="button"
                                className="btn min-h-0 px-2 py-1.5 text-xs"
                                onClick={() => void handleToggleActive(c)}
                                title={c.active ? 'Desactivar cliente' : 'Activar cliente'}
                              >
                                <Power size={14} />
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger min-h-0 px-2 py-1.5 text-xs"
                                onClick={() => void handleDeleteCustomer(c)}
                                title="Eliminar cliente"
                              >
                                <Trash2 size={14} />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </BentoCard>

        {/* Panel derecho: Ficha e Historial completo del cliente */}
        <div className="lg:col-span-5">
          {!selectedCustomer ? (
            <BentoCard largeRadius className="flex h-full min-h-64 items-center justify-center p-6 text-center text-sm font-medium">
              <span style={{ color: 'var(--ink-muted)' }}>
                Seleccione un cliente en la tabla para consultar sus datos completos, historial de compras, cotizaciones y estado de cuenta.
              </span>
            </BentoCard>
          ) : (
            <BentoCard largeRadius className="space-y-4 p-5">
              <div
                className="flex flex-wrap items-start justify-between gap-2 border-b pb-3"
                style={{ borderColor: 'var(--divider)' }}
              >
                <div>
                  <h2 className="text-lg font-bold">{selectedCustomer.name}</h2>
                  <p className="text-xs font-semibold tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                    Total histórico comprado: <strong style={{ color: 'var(--ink)' }}>{formatMoney(customerTotalBought)}</strong> · Cupo disponible:{' '}
                    <strong style={{ color: 'var(--ok-ink)' }}>
                      {formatMoney(Math.max(0, selectedCustomer.credit_limit - selectedCustomer.balance))}
                    </strong>
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    className="btn min-h-0 px-2.5 py-1.5 text-xs"
                    disabled={statementSales.length === 0}
                    onClick={() =>
                      exportToXlsx(`historial-${selectedCustomer.name}`, 'HistorialCliente', statementCols, statementSales)
                    }
                  >
                    <Download size={14} /> Excel
                  </button>
                  {selectedCustomer.balance > 0 && canManageCustomers && (
                    <button
                      type="button"
                      className="btn btn-charge min-h-0 px-3 py-1.5 text-xs font-bold"
                      onClick={() => {
                        setPaySaleId('');
                        setPayAmount(selectedCustomer.balance);
                        setPayMethod('cash');
                        setPayRef('');
                        setPayCounts(emptyDenominationCounts(denominations));
                        setPayModalOpen(true);
                      }}
                    >
                      <Banknote size={14} /> Registrar Abono
                    </button>
                  )}
                </div>
              </div>

              {/* Resumen de ficha de contacto */}
              <div
                className="grid gap-2 rounded-xl border p-3 text-xs sm:grid-cols-2"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
              >
                <div>
                  <strong>RUC / Cédula:</strong> {selectedCustomer.tax_id ?? 'No registrado'}
                </div>
                <div className="flex items-center gap-1.5">
                  <Phone size={13} style={{ color: 'var(--ink-muted)' }} />
                  <span>{selectedCustomer.phone ?? 'Sin teléfono'}</span>
                </div>
                {selectedCustomer.email && (
                  <div className="flex items-center gap-1.5 sm:col-span-2">
                    <Mail size={13} style={{ color: 'var(--ink-muted)' }} />
                    <span>{selectedCustomer.email}</span>
                  </div>
                )}
                <div className="flex items-center gap-1.5 sm:col-span-2">
                  <MapPin size={13} style={{ color: 'var(--ink-muted)' }} />
                  <span>{selectedCustomer.address ?? 'Sin dirección registrada'}</span>
                </div>
                {selectedCustomer.notes && (
                  <div className="sm:col-span-2">
                    <strong>Notas:</strong> {selectedCustomer.notes}
                  </div>
                )}
              </div>

              <PillTabs
                layoutId="customer-history-tabs"
                size="sm"
                value={historyTab}
                onChange={setHistoryTab}
                options={[
                  { value: 'sales', label: 'Compras', count: statementSales.length },
                  { value: 'credit', label: 'Crédito y Abonos', count: creditSales.length },
                  { value: 'quotes', label: 'Cotizaciones', count: statementQuotes.length },
                ]}
              />

              {loadingStatement ? (
                <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                  Cargando historial del cliente...
                </p>
              ) : historyTab === 'sales' ? (
                <div>
                  {statementSales.length === 0 ? (
                    <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                      Este cliente aún no registra facturas de venta.
                    </p>
                  ) : (
                    <div className="max-h-72 overflow-y-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                      <table className="data-table">
                        <thead>
                          <tr className="text-left">
                            <th>Factura</th>
                            <th>Fecha</th>
                            <th>Condición</th>
                            <th className="text-right">Total</th>
                            <th className="text-right">Ticket</th>
                          </tr>
                        </thead>
                        <tbody>
                          {statementSales.map((s) => (
                            <tr key={s.id}>
                              <td className="font-bold tabular-nums">#{String(s.folio).padStart(6, '0')}</td>
                              <td className="tabular-nums">{new Date(s.created_at).toLocaleDateString('es-NI')}</td>
                              <td>
                                <span className="status-pill">{s.is_credit ? 'Crédito' : 'Contado'}</span>
                              </td>
                              <td className="text-right font-bold tabular-nums">{formatMoney(s.total)}</td>
                              <td className="text-right">
                                <button
                                  type="button"
                                  className="btn min-h-0 px-2 py-1 text-xs"
                                  onClick={() => void handleReprintCustomerSale(s.id)}
                                  title="Ver o reimprimir ticket"
                                >
                                  <Printer size={13} />
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ) : historyTab === 'credit' ? (
                <div className="space-y-3">
                  <div>
                    <div className="mb-1.5 text-xs font-bold">Facturas al crédito ({creditSales.length})</div>
                    {creditSales.length === 0 ? (
                      <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                        Este cliente no registra facturas al crédito.
                      </p>
                    ) : (
                      <div className="max-h-48 overflow-y-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                        <table className="data-table">
                          <thead>
                            <tr className="text-left">
                              <th>Factura</th>
                              <th>Vence</th>
                              <th className="text-right">Pendiente</th>
                            </tr>
                          </thead>
                          <tbody>
                            {creditSales.map((s) => {
                              const overdue = s.balance_due > 0 && s.due_date && s.due_date < today;
                              return (
                                <tr key={s.id}>
                                  <td className="font-bold tabular-nums">#{String(s.folio).padStart(6, '0')}</td>
                                  <td
                                    className="font-medium tabular-nums"
                                    style={{ color: overdue ? 'var(--danger-ink)' : undefined }}
                                  >
                                    {s.due_date ?? '-'}
                                    {overdue ? ' · Vencida' : ''}
                                  </td>
                                  <td className="text-right font-bold tabular-nums">{formatMoney(s.balance_due)}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="mb-1.5 text-xs font-bold">Abonos recibidos ({statementPayments.length})</div>
                    {statementPayments.length === 0 ? (
                      <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                        Sin abonos registrados aún.
                      </p>
                    ) : (
                      <div className="max-h-40 space-y-1.5 overflow-y-auto text-xs">
                        {statementPayments.map((p) => (
                          <div
                            key={p.id}
                            className="flex justify-between rounded-xl border px-3 py-2 font-medium tabular-nums"
                            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                          >
                            <span>
                              {new Date(p.created_at).toLocaleDateString('es-NI')} · {p.method.toUpperCase()}
                            </span>
                            <span className="font-bold" style={{ color: 'var(--ok-ink)' }}>
                              {formatMoney(p.amount)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div>
                  {statementQuotes.length === 0 ? (
                    <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                      No hay cotizaciones registradas para este cliente.
                    </p>
                  ) : (
                    <div className="max-h-64 overflow-y-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                      <table className="data-table">
                        <thead>
                          <tr className="text-left">
                            <th>Cotización</th>
                            <th>Vigencia</th>
                            <th>Estado</th>
                            <th className="text-right">Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {statementQuotes.map((q) => (
                            <tr key={q.id}>
                              <td className="font-bold tabular-nums">#{String(q.folio).padStart(5, '0')}</td>
                              <td className="tabular-nums">{q.valid_until}</td>
                              <td>
                                <span className="status-pill">
                                  {q.status === 'converted' ? 'Facturada' : q.status === 'cancelled' ? 'Cancelada' : 'Emitida'}
                                </span>
                              </td>
                              <td className="text-right font-bold tabular-nums">{formatMoney(q.total)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </BentoCard>
          )}
        </div>
      </div>

      {/* Modal crear/editar cliente */}
      {formOpen && (
        <div
          className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Formulario de cliente"
        >
          <form onSubmit={handleSaveCustomer} className="modal-panel w-full max-w-lg space-y-4 p-5">
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--divider)' }}>
              <h2 className="text-lg font-bold">{form.id ? 'Editar Cliente' : 'Registrar Nuevo Cliente'}</h2>
              <button type="button" className="btn min-h-0 p-2" onClick={() => setFormOpen(false)} aria-label="Cerrar">
                <X size={16} />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-bold">Nombre completo o razón social *</label>
                <input
                  required
                  className="field-input text-sm"
                  placeholder="Ej. Constructora del Norte S.A. / Juan Pérez"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold">RUC / Cédula</label>
                <input
                  className="field-input text-sm"
                  placeholder="Identificación fiscal o personal"
                  value={form.tax_id ?? ''}
                  onChange={(e) => setForm({ ...form, tax_id: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold">Teléfono / WhatsApp</label>
                <input
                  className="field-input text-sm"
                  placeholder="Ej. 8888-0000"
                  value={form.phone ?? ''}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-bold">Correo electrónico</label>
                <input
                  type="email"
                  className="field-input text-sm"
                  placeholder="cliente@correo.com"
                  value={form.email ?? ''}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-bold">Dirección</label>
                <input
                  className="field-input text-sm"
                  placeholder="Domicilio, barrio o dirección de entrega"
                  value={form.address ?? ''}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold">Límite de crédito (C$)</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={!canAssignCredit}
                  className="field-input text-sm tabular-nums"
                  value={form.credit_limit ?? 0}
                  onChange={(e) => setForm({ ...form, credit_limit: Number(e.target.value) })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold">Plazo de crédito (días)</label>
                <input
                  type="number"
                  min={0}
                  step={1}
                  disabled={!canAssignCredit}
                  className="field-input text-sm tabular-nums"
                  value={form.credit_days ?? 0}
                  onChange={(e) => setForm({ ...form, credit_days: Number(e.target.value) })}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-bold">Notas / Observaciones</label>
                <input
                  className="field-input text-sm"
                  placeholder="Preferencias, contacto de obra, observaciones..."
                  value={form.notes ?? ''}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
                  <input
                    type="checkbox"
                    checked={form.active ?? true}
                    onChange={(e) => setForm({ ...form, active: e.target.checked })}
                  />
                  Cliente activo en mostrador
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t pt-3" style={{ borderColor: 'var(--divider)' }}>
              <button type="button" className="btn text-sm" onClick={() => setFormOpen(false)}>
                Cancelar
              </button>
              <button type="submit" disabled={busy} className="btn btn-primary text-sm">
                {busy ? 'Guardando...' : 'Guardar Cliente'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal registrar abono RF-33 */}
      {payModalOpen && selectedCustomer && (
        <div
          className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Registrar abono de cliente"
        >
          <form
            onSubmit={handleRegisterPayment}
            className="modal-panel flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between border-b px-5 py-4" style={{ borderColor: 'var(--divider)' }}>
              <div>
                <h2 className="text-lg font-bold">Registrar Abono · {selectedCustomer.name}</h2>
                <p className="text-xs font-semibold tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  Saldo pendiente actual: {formatMoney(selectedCustomer.balance)}
                </p>
              </div>
              <button type="button" className="btn min-h-0 p-2" onClick={() => setPayModalOpen(false)} aria-label="Cerrar">
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5 text-sm">
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-bold">Aplicar a</label>
                  <select className="field-input text-sm" value={paySaleId} onChange={(e) => setPaySaleId(e.target.value)}>
                    <option value="">Facturas más antiguas (FIFO)</option>
                    {creditSales
                      .filter((s) => s.balance_due > 0)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          #{String(s.folio).padStart(6, '0')} ({formatMoney(s.balance_due)})
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold">Monto a abonar (C$) *</label>
                  <input
                    required
                    type="number"
                    min={0.01}
                    max={selectedCustomer.balance}
                    step="0.01"
                    className="field-input text-sm font-semibold tabular-nums"
                    value={payAmount}
                    onChange={(e) => setPayAmount(Number(e.target.value))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold">Método</label>
                  <select
                    className="field-input text-sm"
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value as typeof payMethod)}
                  >
                    <option value="cash">Efectivo</option>
                    <option value="transfer">Transferencia</option>
                    <option value="card">Tarjeta</option>
                  </select>
                </div>
              </div>

              {payMethod !== 'cash' && (
                <input
                  className="field-input text-sm"
                  placeholder="Referencia bancaria / comprobante"
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                />
              )}

              {payMethod === 'cash' && (
                <div className="space-y-2">
                  <div className="text-xs font-bold">Billetes y monedas recibidas</div>
                  <DenominationGrid
                    denominations={denominations}
                    counts={payCounts}
                    onChange={setPayCounts}
                    availableInDrawer={drawer}
                    compact
                  />
                  {changeNeeded > 0 && (
                    <div className="rounded-xl border p-2.5 text-xs tabular-nums" style={{ borderColor: 'var(--divider)' }}>
                      Vuelto a entregar: <strong>{formatMoney(changeNeeded)}</strong>
                      {changePlan.exact
                        ? ` (${changePlan.exact.breakdown.map((b) => `${b.qty}×C$${b.value}`).join(' + ')})`
                        : ' · Sin cambio exacto en gaveta'}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 border-t px-5 py-4 text-sm" style={{ borderColor: 'var(--divider)' }}>
              <button type="button" className="btn text-sm" onClick={() => setPayModalOpen(false)}>
                Cancelar
              </button>
              <button type="submit" disabled={busy} className="btn btn-primary text-sm">
                {busy ? 'Registrando...' : 'Confirmar abono y emitir recibo PDF'}
              </button>
            </div>
          </form>
        </div>
      )}
    </BentoGrid>
  );
}
