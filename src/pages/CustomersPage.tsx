import { useCallback, useEffect, useMemo, useState } from 'react';
import { Banknote, CreditCard, Download, Edit3, FileText, Plus, Search, Users, Wallet, X } from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { DenominationGrid, countsToBreakdown, emptyDenominationCounts } from '@/components/DenominationGrid';
import { useApp } from '@/context/AppContext';
import { breakdownTotal, mergeBreakdown, planChange } from '@/lib/coinChange';
import { exportToPdf, exportToXlsx, type ExportColumn } from '@/lib/exportUtils';
import { formatMoney, round2 } from '@/lib/money';
import { kickCashDrawer } from '@/services/hardwareService';
import {
  fetchCustomerStatement,
  registerCustomerPayment,
  saveCustomer,
} from '@/services/posBackend';
import type { CustomerCreditPaymentRow, CustomerRow, SaleRow } from '@/types/database';

export function CustomersPage() {
  const {
    ctx,
    customers,
    activeSession,
    drawer,
    selectedRegister,
    hasPermission,
    refreshCustomers,
    refreshSession,
    notify,
  } = useApp();

  const [query, setQuery] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<Partial<CustomerRow> & { name: string }>({
    name: '',
    tax_id: '',
    phone: '',
    email: '',
    address: '',
    credit_limit: 0,
    credit_days: 30,
    notes: '',
  });

  const [selectedCustomer, setSelectedCustomer] = useState<CustomerRow | null>(null);
  const [statementSales, setStatementSales] = useState<SaleRow[]>([]);
  const [statementPayments, setStatementPayments] = useState<CustomerCreditPaymentRow[]>([]);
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

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.tax_id ?? '').toLowerCase().includes(q) ||
        (c.phone ?? '').toLowerCase().includes(q),
    );
  }, [customers, query]);

  const portfolioStats = useMemo(() => {
    const totalReceivable = customers.reduce((acc, c) => acc + c.balance, 0);
    const totalLimit = customers.reduce((acc, c) => acc + c.credit_limit, 0);
    const totalAvailable = customers.reduce((acc, c) => acc + Math.max(0, c.credit_limit - c.balance), 0);
    const totalStoreCredit = customers.reduce((acc, c) => acc + c.store_credit, 0);
    const activeDebtors = customers.filter((c) => c.balance > 0).length;
    const utilizationPct = totalLimit > 0 ? Math.min(100, Math.round((totalReceivable / totalLimit) * 100)) : 0;
    return { totalReceivable, totalLimit, totalAvailable, totalStoreCredit, activeDebtors, utilizationPct };
  }, [customers]);

  const loadStatement = useCallback(
    async (customer: CustomerRow) => {
      setSelectedCustomer(customer);
      setLoadingStatement(true);
      try {
        const res = await fetchCustomerStatement(customer.id);
        setStatementSales(res.sales);
        setStatementPayments(res.payments);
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
      notify(`Cliente "${saved.name}" guardado.`, 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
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
    { header: 'Vencimiento', value: (r) => r.due_date ?? '-' },
    { header: 'Total factura', value: (r) => r.total },
    { header: 'Saldo pendiente', value: (r) => r.balance_due },
  ];

  const today = new Date().toISOString().slice(0, 10);

  return (
    <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Clientes, Crédito y Estado de Cuenta</h1>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
            Límites y plazos de crédito con bloqueo por mora, abonos parciales/totales y recibos formales en PDF
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-60">
            <Search
              size={15}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
              style={{ color: 'var(--ink-subtle)' }}
            />
            <input
              className="field-input pl-9 text-xs"
              placeholder="Buscar cliente, RUC o teléfono..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="btn btn-primary text-xs"
            onClick={() => {
              setForm({
                name: '',
                tax_id: '',
                phone: '',
                email: '',
                address: '',
                credit_limit: 0,
                credit_days: 30,
                notes: '',
              });
              setFormOpen(true);
            }}
          >
            <Plus size={15} /> Nuevo cliente
          </button>
        </div>
      </div>

      {/* Franja ejecutiva Bento de 4 tarjetas */}
      <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        <BentoCard hero className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium" style={{ color: 'var(--hero-muted)' }}>
              Cartera total por cobrar
            </span>
            <Wallet size={15} style={{ color: 'var(--hero-muted)' }} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={portfolioStats.totalReceivable} format="currency" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--hero-muted)' }}>
            {portfolioStats.activeDebtors} cuenta(s) con saldo activo
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Cupo total disponible</span>
            <CreditCard size={15} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={portfolioStats.totalAvailable} format="currency" />
          </div>
          <div className="mt-2.5 space-y-1">
            <div
              className="h-1.5 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--surface-muted)' }}
            >
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${portfolioStats.utilizationPct}%`,
                  backgroundColor:
                    portfolioStats.utilizationPct > 80 ? 'var(--brand-amber)' : 'var(--brand-blue)',
                }}
              />
            </div>
            <div className="text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
              Uso de línea: {portfolioStats.utilizationPct}% de {formatMoney(portfolioStats.totalLimit)}
            </div>
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Notas de crédito a favor</span>
            <Banknote size={15} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={portfolioStats.totalStoreCredit} format="currency" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            Redimibles en mostrador POS
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Directorio de clientes</span>
            <Users size={15} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={customers.length} format="integer" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            Contratistas, maestros de obra y frecuentes
          </div>
        </BentoCard>
      </div>

      <div className="grid gap-4 lg:grid-cols-12">
        <BentoCard largeRadius className="overflow-hidden lg:col-span-7">
          {filtered.length === 0 ? (
            <div className="p-8 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
              No hay clientes registrados. Cree contratistas o clientes frecuentes para habilitar crédito o notas de crédito.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr className="text-left">
                    <th>Cliente</th>
                    <th className="text-right">Cupo / Plazo</th>
                    <th className="text-right">Deuda actual</th>
                    <th className="text-right">Nota crédito</th>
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
                          className="cursor-pointer border-0 bg-transparent p-0 text-left font-semibold hover:underline"
                          style={{ color: 'var(--ink)' }}
                        >
                          {c.name}
                        </button>
                        <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                          {[c.tax_id, c.phone].filter(Boolean).join(' · ') || 'Sin datos de contacto'}
                        </div>
                      </td>
                      <td className="text-right tabular-nums">
                        <div className="font-medium">{formatMoney(c.credit_limit)}</div>
                        <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {c.credit_days} días
                        </div>
                      </td>
                      <td
                        className="text-right font-bold tabular-nums"
                        style={{ color: c.balance > 0 ? 'var(--warn-ink)' : 'var(--ink)' }}
                      >
                        {formatMoney(c.balance)}
                      </td>
                      <td
                        className="text-right font-medium tabular-nums"
                        style={{ color: c.store_credit > 0 ? 'var(--ok-ink)' : 'var(--ink-muted)' }}
                      >
                        {c.store_credit > 0 ? formatMoney(c.store_credit) : '-'}
                      </td>
                      <td className="text-right">
                        <div className="inline-flex gap-1.5">
                          <button
                            type="button"
                            className="btn min-h-0 px-2.5 py-1 text-xs"
                            onClick={() => void loadStatement(c)}
                          >
                            <FileText size={13} /> Cuenta
                          </button>
                          <button
                            type="button"
                            className="btn min-h-0 px-2 py-1 text-xs"
                            onClick={() => {
                              setForm(c);
                              setFormOpen(true);
                            }}
                          >
                            <Edit3 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </BentoCard>

        <div className="lg:col-span-5">
          {!selectedCustomer ? (
            <BentoCard largeRadius className="flex h-full min-h-56 items-center justify-center p-6 text-center text-xs">
              <span style={{ color: 'var(--ink-muted)' }}>
                Seleccione un cliente en la tabla para consultar su estado de cuenta, facturas por vencer y registrar abonos.
              </span>
            </BentoCard>
          ) : (
            <BentoCard largeRadius className="space-y-4 p-5">
              <div
                className="flex flex-wrap items-start justify-between gap-2 border-b pb-3"
                style={{ borderColor: 'var(--divider)' }}
              >
                <div>
                  <h2 className="text-base font-semibold">{selectedCustomer.name}</h2>
                  <p className="text-xs tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                    Cupo disponible:{' '}
                    <strong style={{ color: 'var(--ok-ink)' }}>
                      {formatMoney(Math.max(0, selectedCustomer.credit_limit - selectedCustomer.balance))}
                    </strong>{' '}
                    de {formatMoney(selectedCustomer.credit_limit)}
                  </p>
                </div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    className="btn min-h-0 px-2.5 py-1.5 text-xs"
                    disabled={statementSales.length === 0}
                    onClick={() =>
                      exportToXlsx(`estado-cuenta-${selectedCustomer.name}`, 'EstadoCuenta', statementCols, statementSales)
                    }
                  >
                    <Download size={13} /> Excel
                  </button>
                  {selectedCustomer.balance > 0 && (
                    <button
                      type="button"
                      className="btn btn-charge min-h-0 px-3 py-1.5 text-xs"
                      onClick={() => {
                        setPaySaleId('');
                        setPayAmount(selectedCustomer.balance);
                        setPayMethod('cash');
                        setPayRef('');
                        setPayCounts(emptyDenominationCounts(denominations));
                        setPayModalOpen(true);
                      }}
                    >
                      <Banknote size={14} /> Registrar abono
                    </button>
                  )}
                </div>
              </div>

              {loadingStatement ? (
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  Cargando estado de cuenta...
                </p>
              ) : (
                <>
                  <div>
                    <div className="mb-1.5 text-xs font-semibold">Facturas al crédito ({statementSales.length})</div>
                    {statementSales.length === 0 ? (
                      <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                        Este cliente no registra facturas al crédito.
                      </p>
                    ) : (
                      <div className="max-h-56 overflow-y-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                        <table className="data-table">
                          <thead>
                            <tr className="text-left">
                              <th>Folio</th>
                              <th>Vence</th>
                              <th className="text-right">Pendiente</th>
                            </tr>
                          </thead>
                          <tbody>
                            {statementSales.map((s) => {
                              const overdue = s.balance_due > 0 && s.due_date && s.due_date < today;
                              return (
                                <tr key={s.id}>
                                  <td className="font-semibold tabular-nums">#{String(s.folio).padStart(6, '0')}</td>
                                  <td
                                    className="tabular-nums"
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
                    <div className="mb-1.5 text-xs font-semibold">Abonos recibidos ({statementPayments.length})</div>
                    {statementPayments.length === 0 ? (
                      <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                        Sin abonos registrados aún.
                      </p>
                    ) : (
                      <div className="max-h-40 space-y-1.5 overflow-y-auto text-xs">
                        {statementPayments.map((p) => (
                          <div
                            key={p.id}
                            className="flex justify-between rounded-xl border px-3 py-2 tabular-nums"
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
                </>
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
          <form onSubmit={handleSaveCustomer} className="modal-panel w-full max-w-lg space-y-3.5 p-5">
            <div className="flex items-center justify-between border-b pb-2.5" style={{ borderColor: 'var(--divider)' }}>
              <h2 className="text-base font-semibold">{form.id ? 'Editar cliente' : 'Registrar cliente'}</h2>
              <button type="button" className="btn min-h-0 p-2" onClick={() => setFormOpen(false)} aria-label="Cerrar">
                <X size={16} />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold">Nombre o razón social *</label>
                <input
                  required
                  className="field-input text-xs"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">RUC / Cédula</label>
                <input
                  className="field-input text-xs"
                  value={form.tax_id ?? ''}
                  onChange={(e) => setForm({ ...form, tax_id: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Teléfono / WhatsApp</label>
                <input
                  className="field-input text-xs"
                  value={form.phone ?? ''}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Límite de crédito (C$)</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={!canAssignCredit}
                  className="field-input text-xs"
                  value={form.credit_limit ?? 0}
                  onChange={(e) => setForm({ ...form, credit_limit: Number(e.target.value) })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Plazo de crédito (días)</label>
                <input
                  type="number"
                  min={0}
                  step={1}
                  disabled={!canAssignCredit}
                  className="field-input text-xs"
                  value={form.credit_days ?? 0}
                  onChange={(e) => setForm({ ...form, credit_days: Number(e.target.value) })}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold">Dirección</label>
                <input
                  className="field-input text-xs"
                  value={form.address ?? ''}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="btn text-xs" onClick={() => setFormOpen(false)}>
                Cancelar
              </button>
              <button type="submit" disabled={busy} className="btn btn-primary text-xs">
                {busy ? 'Guardando...' : 'Guardar cliente'}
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
            <div className="flex items-center justify-between border-b px-5 py-3.5" style={{ borderColor: 'var(--divider)' }}>
              <div>
                <h2 className="text-base font-semibold">Registrar abono · {selectedCustomer.name}</h2>
                <p className="text-xs tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  Saldo pendiente actual: {formatMoney(selectedCustomer.balance)}
                </p>
              </div>
              <button type="button" className="btn min-h-0 p-2" onClick={() => setPayModalOpen(false)} aria-label="Cerrar">
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 space-y-3.5 overflow-y-auto p-5 text-xs">
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block font-semibold">Aplicar a</label>
                  <select className="field-input text-xs" value={paySaleId} onChange={(e) => setPaySaleId(e.target.value)}>
                    <option value="">Facturas más antiguas (FIFO)</option>
                    {statementSales
                      .filter((s) => s.balance_due > 0)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          #{String(s.folio).padStart(6, '0')} ({formatMoney(s.balance_due)})
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-semibold">Monto a abonar (C$) *</label>
                  <input
                    required
                    type="number"
                    min={0.01}
                    max={selectedCustomer.balance}
                    step="0.01"
                    className="field-input text-xs tabular-nums"
                    value={payAmount}
                    onChange={(e) => setPayAmount(Number(e.target.value))}
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold">Método</label>
                  <select
                    className="field-input text-xs"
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
                  className="field-input text-xs"
                  placeholder="Referencia bancaria / comprobante"
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                />
              )}

              {payMethod === 'cash' && (
                <div className="space-y-2">
                  <div className="font-semibold">Billetes y monedas recibidas</div>
                  <DenominationGrid
                    denominations={denominations}
                    counts={payCounts}
                    onChange={setPayCounts}
                    availableInDrawer={drawer}
                    compact
                  />
                  {changeNeeded > 0 && (
                    <div className="rounded-xl border p-2.5 tabular-nums" style={{ borderColor: 'var(--divider)' }}>
                      Vuelto a entregar: <strong>{formatMoney(changeNeeded)}</strong>
                      {changePlan.exact
                        ? ` (${changePlan.exact.breakdown.map((b) => `${b.qty}×C$${b.value}`).join(' + ')})`
                        : ' · Sin cambio exacto en gaveta'}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 border-t px-5 py-3.5 text-xs" style={{ borderColor: 'var(--divider)' }}>
              <button type="button" className="btn text-xs" onClick={() => setPayModalOpen(false)}>
                Cancelar
              </button>
              <button type="submit" disabled={busy} className="btn btn-primary text-xs">
                {busy ? 'Registrando...' : 'Confirmar abono y emitir recibo PDF'}
              </button>
            </div>
          </form>
        </div>
      )}
    </BentoGrid>
  );
}
