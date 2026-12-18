import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AlertTriangle, Ban, Eye, Plus, Save, Wallet } from 'lucide-react';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { ActionsMenu } from '@/components/ui/ActionsMenu';
import { ExportMenu, amount2, exportStamp } from '@/components/ui/ExportMenu';
import { LargeModal } from '@/components/ui/LargeModal';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { useApp } from '@/context/AppContext';
import { EXPENSE_METHOD_LABEL, expenseTotals, filterExpenses, paysFromRegister, validateExpense, type ExpenseFilter } from '@/lib/expenseLogic';
import { exportToPdf, exportToXlsx, type ExportColumn } from '@/lib/exportUtils';
import { formatMoney } from '@/lib/money';
import {
  fetchExpenseCategories,
  fetchExpenses,
  registerExpense,
  saveExpenseCategory,
  voidExpense,
} from '@/services/posBackend';
import { toErrorMessage } from '@/services/syncEngine';
import type { ExpenseCategoryRow, ExpensePaymentMethod, ExpenseRow } from '@/types/database';

type Tab = 'new' | 'history' | 'categories';
type RangePreset = 'today' | '7d' | 'month' | 'custom';

const PAGE_SIZE = 50;

const pad = (n: number) => String(n).padStart(2, '0');
const localDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localDateTime = (d = new Date()) => `${localDay(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Rango [desde, hasta) en hora local, como ISO. */
function rangeOf(preset: RangePreset, from: string, to: string): { fromIso: string; toIso: string; label: string } {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date(start.getTime() + 86_400_000);
  if (preset === 'today') return { fromIso: start.toISOString(), toIso: end.toISOString(), label: 'Hoy' };
  if (preset === '7d') {
    return { fromIso: new Date(start.getTime() - 6 * 86_400_000).toISOString(), toIso: end.toISOString(), label: 'Últimos 7 días' };
  }
  if (preset === 'month') {
    const m = new Date(start.getFullYear(), start.getMonth(), 1);
    return { fromIso: m.toISOString(), toIso: end.toISOString(), label: 'Este mes' };
  }
  const f = new Date(`${from}T00:00:00`);
  const t = new Date(`${to}T00:00:00`);
  return {
    fromIso: f.toISOString(),
    toIso: new Date(t.getTime() + 86_400_000).toISOString(),
    label: `${f.toLocaleDateString('es-NI')} – ${t.toLocaleDateString('es-NI')}`,
  };
}

const EMPTY_FORM = () => ({
  expense_date: localDateTime(),
  category_id: '',
  description: '',
  amount: '',
  payment_method: 'cash' as ExpensePaymentMethod,
  fromRegister: true,
  supplier_id: '',
  payee: '',
  reference: '',
  notes: '',
});

export function ExpensesPage() {
  const { ctx, catalog, activeSession, selectedRegister, notify, hasPermission } = useApp();
  const location = useLocation();
  const navigate = useNavigate();
  const tab: Tab = location.pathname.endsWith('/new')
    ? 'new'
    : location.pathname.endsWith('/categories')
      ? 'categories'
      : 'history';

  const [categories, setCategories] = useState<ExpenseCategoryRow[]>([]);
  const [expenses, setExpenses] = useState<ExpenseRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Historial
  const [preset, setPreset] = useState<RangePreset>('today');
  const [customFrom, setCustomFrom] = useState(localDay());
  const [customTo, setCustomTo] = useState(localDay());
  const [filter, setFilter] = useState<ExpenseFilter>({ query: '', categoryId: 'all', method: 'all', status: 'all' });
  const [page, setPage] = useState(1);
  const [viewing, setViewing] = useState<ExpenseRow | null>(null);
  const [voiding, setVoiding] = useState<ExpenseRow | null>(null);
  const [voidReason, setVoidReason] = useState('');

  // Registrar
  const [form, setForm] = useState(EMPTY_FORM);

  // Categorías
  const [catForm, setCatForm] = useState<{ id?: string; name: string; color: string; active: boolean } | null>(null);

  const range = useMemo(() => rangeOf(preset, customFrom, customTo), [preset, customFrom, customTo]);
  const canManage = hasPermission('expenses.manage');

  const loadCategories = useCallback(async () => {
    try {
      setCategories(await fetchExpenseCategories());
      setSetupError(null);
    } catch (err) {
      setSetupError(toErrorMessage(err));
    }
  }, []);

  const loadExpenses = useCallback(async () => {
    setLoading(true);
    try {
      setExpenses(await fetchExpenses(range.fromIso, range.toIso));
      setSetupError(null);
    } catch (err) {
      setSetupError(toErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [range.fromIso, range.toIso]);

  useEffect(() => {
    void loadCategories();
  }, [loadCategories]);
  useEffect(() => {
    if (tab === 'history') void loadExpenses();
  }, [tab, loadExpenses]);
  useEffect(() => setPage(1), [filter, range.fromIso, range.toIso]);

  const categoryName = useCallback(
    (id: string | null) => (id ? categories.find((c) => c.id === id)?.name ?? '—' : 'Sin categoría'),
    [categories],
  );
  const supplierName = (id: string | null) => (id ? catalog.suppliers.find((s) => s.id === id)?.name ?? '' : '');
  const payeeOf = (r: ExpenseRow) => supplierName(r.supplier_id) || r.payee || '—';

  const filtered = useMemo(() => filterExpenses(expenses, filter, categoryName), [expenses, filter, categoryName]);
  const totals = useMemo(() => expenseTotals(filtered), [filtered]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const totalsByCategory = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of filtered) {
      if (r.status === 'voided') continue;
      const k = categoryName(r.category_id);
      m.set(k, Math.round(((m.get(k) ?? 0) + r.amount) * 100) / 100);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [filtered, categoryName]);

  if (!ctx) return null;

  const hasOpenSession = Boolean(activeSession && activeSession.status === 'open');
  const activeCategories = categories.filter((c) => c.active);

  const submitExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const amount = Number(form.amount);
    const fromRegister = paysFromRegister(form.payment_method, form.fromRegister, hasOpenSession);
    const err = validateExpense({
      description: form.description,
      amount,
      payment_method: form.payment_method,
      paid_from_register: form.payment_method === 'cash' && form.fromRegister,
      hasOpenSession,
    });
    if (err) {
      notify(err, 'warn');
      return;
    }
    setBusy(true);
    try {
      const saved = await registerExpense({
        id: crypto.randomUUID(),
        category_id: form.category_id || null,
        expense_date: new Date(form.expense_date).toISOString(),
        description: form.description.trim(),
        amount,
        payment_method: form.payment_method,
        paid_from_register: fromRegister,
        session_id: fromRegister ? activeSession?.id ?? null : null,
        supplier_id: form.supplier_id || null,
        payee: form.payee.trim() || null,
        reference: form.reference.trim() || null,
        notes: form.notes.trim() || null,
      });
      notify(
        saved.paid_from_register
          ? `Gasto registrado (${formatMoney(saved.amount)}): salió de la caja ${selectedRegister?.code ?? ''}.`
          : `Gasto registrado (${formatMoney(saved.amount)}) fuera de caja.`,
        'ok',
      );
      setForm(EMPTY_FORM());
    } catch (err2) {
      notify(toErrorMessage(err2), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const confirmVoid = async () => {
    if (!voiding) return;
    if (!voidReason.trim()) {
      notify('Indique el motivo de la anulación.', 'warn');
      return;
    }
    setBusy(true);
    try {
      const res = await voidExpense(voiding.id, voidReason.trim());
      setExpenses((prev) => prev.map((x) => (x.id === res.id ? res : x)));
      notify(
        voiding.paid_from_register
          ? 'Gasto anulado. Si la caja sigue abierta, el efectivo volvió a la caja.'
          : 'Gasto anulado.',
        'ok',
      );
      setVoiding(null);
      setVoidReason('');
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const saveCategory = async () => {
    if (!catForm) return;
    setBusy(true);
    try {
      await saveExpenseCategory({ id: catForm.id, branch_id: ctx.branch.id, name: catForm.name, color: catForm.color || null, active: catForm.active });
      notify(catForm.id ? 'Categoría actualizada.' : 'Categoría creada.', 'ok');
      setCatForm(null);
      await loadCategories();
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const exportCols: ExportColumn<ExpenseRow>[] = [
    { header: 'Fecha', value: (r) => new Date(r.expense_date).toLocaleString('es-NI') },
    { header: 'Categoría', value: (r) => categoryName(r.category_id) },
    { header: 'Descripción', value: (r) => r.description },
    { header: 'Beneficiario', value: (r) => payeeOf(r) },
    { header: 'Comprobante', value: (r) => r.reference ?? '' },
    { header: 'Forma de pago', value: (r) => EXPENSE_METHOD_LABEL[r.payment_method] },
    { header: 'Origen', value: (r) => (r.paid_from_register ? 'Caja' : 'Fuera de caja') },
    { header: 'Estado', value: (r) => (r.status === 'voided' ? 'Anulado' : 'Activo') },
    { header: 'Monto', value: (r) => amount2(r.amount) },
  ];

  const tabBtn = (t: Tab, label: string, to: string) => (
    <button
      type="button"
      className={`btn min-h-0 px-3.5 py-2 text-sm font-bold ${tab === t ? 'btn-primary' : ''}`}
      onClick={() => navigate(to)}
    >
      {label}
    </button>
  );

  return (
    <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="inline-flex items-center gap-2 text-2xl font-bold tracking-tight">
            <Wallet size={24} /> Gastos
          </h1>
          <p className="mt-0.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
            Registro de gastos del negocio; los pagados en efectivo desde la caja se descuentan del efectivo esperado.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {tabBtn('new', 'Registrar Gasto', '/expenses/new')}
          {tabBtn('history', 'Historial de Gastos', '/expenses')}
          {tabBtn('categories', 'Categorías de Gasto', '/expenses/categories')}
        </div>
      </div>

      {setupError && (
        <div
          className="flex items-start gap-2 rounded-xl border p-4 text-sm font-semibold"
          style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-ink)' }}
        >
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <span>{setupError}</span>
        </div>
      )}

      {!canManage && (
        <div className="rounded-xl border p-4 text-sm font-semibold" style={{ borderColor: 'var(--border)' }}>
          Su usuario no tiene el permiso «Registrar y anular gastos».
        </div>
      )}

      {/* ─────────── Registrar gasto ─────────── */}
      {tab === 'new' && canManage && (
        <BentoCard className="p-5">
          <form onSubmit={submitExpense} className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            <label className="space-y-1 text-sm font-bold">
              Fecha y hora
              <input
                type="datetime-local"
                className="field-input"
                value={form.expense_date}
                onChange={(e) => setForm((f) => ({ ...f, expense_date: e.target.value }))}
                required
              />
            </label>
            <label className="space-y-1 text-sm font-bold">
              Categoría
              <SearchableSelect
                value={form.category_id}
                onValueChange={(v) => setForm((f) => ({ ...f, category_id: v }))}
                className="field-input"
                placeholder="Seleccione una categoría"
              >
                <option value="">Sin categoría</option>
                {activeCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </SearchableSelect>
            </label>
            <label className="space-y-1 text-sm font-bold">
              Monto (C$)
              <input
                type="number"
                min={0}
                step="0.01"
                className="field-input text-right text-lg font-bold tabular-nums"
                value={form.amount}
                onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
                placeholder="0.00"
                required
              />
            </label>
            <label className="space-y-1 text-sm font-bold md:col-span-2 lg:col-span-3">
              Descripción
              <input
                className="field-input"
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                placeholder="Ej.: Pago de energía eléctrica de diciembre"
                required
              />
            </label>
            <label className="space-y-1 text-sm font-bold">
              Forma de pago
              <select
                className="field-input"
                value={form.payment_method}
                onChange={(e) => setForm((f) => ({ ...f, payment_method: e.target.value as ExpensePaymentMethod }))}
              >
                {(Object.keys(EXPENSE_METHOD_LABEL) as ExpensePaymentMethod[]).map((m) => (
                  <option key={m} value={m}>
                    {EXPENSE_METHOD_LABEL[m]}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-sm font-bold">
              Proveedor (opcional)
              <SearchableSelect
                value={form.supplier_id}
                onValueChange={(v) => setForm((f) => ({ ...f, supplier_id: v }))}
                className="field-input"
                placeholder="Buscar proveedor"
              >
                <option value="">— Ninguno —</option>
                {catalog.suppliers
                  .filter((s) => s.active)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </SearchableSelect>
            </label>
            <label className="space-y-1 text-sm font-bold">
              Beneficiario (si no es proveedor)
              <input
                className="field-input"
                value={form.payee}
                onChange={(e) => setForm((f) => ({ ...f, payee: e.target.value }))}
                placeholder="Ej.: ENEL, Claro, Juan Pérez"
              />
            </label>
            <label className="space-y-1 text-sm font-bold">
              N.º comprobante / factura
              <input
                className="field-input"
                value={form.reference}
                onChange={(e) => setForm((f) => ({ ...f, reference: e.target.value }))}
                placeholder="Opcional"
              />
            </label>
            <label className="space-y-1 text-sm font-bold md:col-span-2">
              Notas
              <input
                className="field-input"
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                placeholder="Opcional"
              />
            </label>

            {form.payment_method === 'cash' && (
              <div
                className="rounded-xl border p-3 text-sm font-semibold md:col-span-2 lg:col-span-3"
                style={{
                  borderColor: hasOpenSession ? 'var(--ok-border)' : 'var(--warn-border)',
                  backgroundColor: hasOpenSession ? 'var(--ok-bg)' : 'var(--warn-bg)',
                  color: hasOpenSession ? 'var(--ok-ink)' : 'var(--warn-ink)',
                }}
              >
                {hasOpenSession ? (
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={form.fromRegister}
                      onChange={(e) => setForm((f) => ({ ...f, fromRegister: e.target.checked }))}
                    />
                    Sale de la caja {selectedRegister?.code ?? ''} (turno abierto): se registra como salida de efectivo y se descuenta del
                    efectivo esperado al cerrar caja.
                  </label>
                ) : (
                  <span>No hay caja abierta: el gasto se registrará fuera de caja (no afecta el cuadre).</span>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 md:col-span-2 lg:col-span-3">
              <button type="button" className="btn" onClick={() => setForm(EMPTY_FORM())} disabled={busy}>
                Limpiar
              </button>
              <button type="submit" className="btn btn-charge" disabled={busy}>
                <Save size={16} /> {busy ? 'Guardando…' : 'Registrar gasto'}
              </button>
            </div>
          </form>
        </BentoCard>
      )}

      {/* ─────────── Historial ─────────── */}
      {tab === 'history' && canManage && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <BentoCard className="p-4">
              <div className="text-sm font-bold" style={{ color: 'var(--ink-muted)' }}>
                Total de gastos · {range.label}
              </div>
              <div className="text-2xl font-bold tabular-nums">{formatMoney(totals.total)}</div>
              <div className="text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                {totals.count} gasto(s){totals.voided ? ` · ${totals.voided} anulado(s)` : ''}
              </div>
            </BentoCard>
            <BentoCard className="p-4">
              <div className="text-sm font-bold" style={{ color: 'var(--ink-muted)' }}>
                Pagado desde la caja
              </div>
              <div className="text-2xl font-bold tabular-nums">{formatMoney(totals.fromRegister)}</div>
              <div className="text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Fuera de caja: {formatMoney(Math.round((totals.total - totals.fromRegister) * 100) / 100)}
              </div>
            </BentoCard>
            <BentoCard className="p-4">
              <div className="text-sm font-bold" style={{ color: 'var(--ink-muted)' }}>
                Por categoría
              </div>
              <div className="mt-1 space-y-0.5 text-sm font-semibold">
                {totalsByCategory.slice(0, 4).map(([name, amt]) => (
                  <div key={name} className="flex justify-between gap-2">
                    <span className="truncate">{name}</span>
                    <span className="tabular-nums">{formatMoney(amt)}</span>
                  </div>
                ))}
                {totalsByCategory.length === 0 && <span style={{ color: 'var(--ink-muted)' }}>—</span>}
              </div>
            </BentoCard>
          </div>

          <BentoCard className="space-y-3 p-4">
            <div className="flex flex-wrap items-end gap-2">
              <input
                className="field-input w-64"
                placeholder="Buscar descripción, beneficiario, comprobante…"
                value={filter.query}
                onChange={(e) => setFilter((f) => ({ ...f, query: e.target.value }))}
              />
              <select className="field-input w-40" value={preset} onChange={(e) => setPreset(e.target.value as RangePreset)}>
                <option value="today">Hoy</option>
                <option value="7d">Últimos 7 días</option>
                <option value="month">Este mes</option>
                <option value="custom">Rango personalizado</option>
              </select>
              {preset === 'custom' && (
                <>
                  <input type="date" className="field-input w-40" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
                  <input type="date" className="field-input w-40" value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
                </>
              )}
              <select
                className="field-input w-48"
                value={filter.categoryId}
                onChange={(e) => setFilter((f) => ({ ...f, categoryId: e.target.value }))}
              >
                <option value="all">Todas las categorías</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <select
                className="field-input w-40"
                value={filter.method}
                onChange={(e) => setFilter((f) => ({ ...f, method: e.target.value as ExpenseFilter['method'] }))}
              >
                <option value="all">Toda forma de pago</option>
                {(Object.keys(EXPENSE_METHOD_LABEL) as ExpensePaymentMethod[]).map((m) => (
                  <option key={m} value={m}>
                    {EXPENSE_METHOD_LABEL[m]}
                  </option>
                ))}
              </select>
              <select
                className="field-input w-36"
                value={filter.status}
                onChange={(e) => setFilter((f) => ({ ...f, status: e.target.value as ExpenseFilter['status'] }))}
              >
                <option value="all">Todos</option>
                <option value="active">Activos</option>
                <option value="voided">Anulados</option>
              </select>
              <div className="ml-auto flex gap-2">
                <ExportMenu
                  disabled={filtered.length === 0}
                  options={[
                    {
                      label: 'Excel',
                      kind: 'xlsx',
                      onClick: () => exportToXlsx(`gastos_${exportStamp()}`, 'Gastos', exportCols, filtered),
                    },
                    {
                      label: 'PDF',
                      kind: 'pdf',
                      onClick: () =>
                        exportToPdf({
                          filename: `gastos_${exportStamp()}`,
                          title: 'Reporte de Gastos',
                          subtitle: `${range.label} · ${totals.count} gasto(s)`,
                          columns: exportCols.filter((c) => c.header !== 'Comprobante' && c.header !== 'Origen'),
                          rows: filtered,
                          bottomTotals: [{ label: 'TOTAL GASTOS', value: formatMoney(totals.total), bold: true }],
                        }),
                    },
                  ]}
                />
                <button type="button" className="btn btn-charge" onClick={() => navigate('/expenses/new')}>
                  <Plus size={16} /> Registrar gasto
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="data-table w-full text-sm">
                <thead>
                  <tr>
                    <th className="text-left">Fecha</th>
                    <th className="text-left">Categoría</th>
                    <th className="text-left">Descripción</th>
                    <th className="text-left">Beneficiario</th>
                    <th className="text-left">Pago</th>
                    <th className="text-right">Monto</th>
                    <th className="text-left">Estado</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((r) => (
                    <tr key={r.id} style={{ opacity: r.status === 'voided' ? 0.6 : 1 }}>
                      <td className="whitespace-nowrap">{new Date(r.expense_date).toLocaleString('es-NI', { dateStyle: 'short', timeStyle: 'short' })}</td>
                      <td>{categoryName(r.category_id)}</td>
                      <td className="font-semibold">{r.description}</td>
                      <td>{payeeOf(r)}</td>
                      <td>
                        {EXPENSE_METHOD_LABEL[r.payment_method]}
                        {r.paid_from_register && (
                          <span className="ml-1 text-xs font-bold" style={{ color: 'var(--ink-muted)' }}>
                            · Caja
                          </span>
                        )}
                      </td>
                      <td className="text-right font-bold tabular-nums" style={{ textDecoration: r.status === 'voided' ? 'line-through' : undefined }}>
                        {formatMoney(r.amount)}
                      </td>
                      <td>
                        <span className="status-pill">{r.status === 'voided' ? 'Anulado' : 'Activo'}</span>
                      </td>
                      <td className="text-right">
                        <ActionsMenu
                          items={[
                            { label: 'Ver detalle', icon: <Eye size={15} />, onClick: () => setViewing(r) },
                            {
                              label: 'Anular gasto',
                              icon: <Ban size={15} />,
                              danger: true,
                              hidden: r.status === 'voided',
                              onClick: () => {
                                setVoiding(r);
                                setVoidReason('');
                              },
                            },
                          ]}
                        />
                      </td>
                    </tr>
                  ))}
                  {pageRows.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-8 text-center font-semibold" style={{ color: 'var(--ink-muted)' }}>
                        {loading ? 'Cargando…' : 'No hay gastos con estos filtros.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {pages > 1 && (
              <div className="flex items-center justify-end gap-2 text-sm font-semibold">
                <button type="button" className="btn min-h-0 px-3 py-1.5" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  Anterior
                </button>
                <span>
                  Página {page} de {pages}
                </span>
                <button type="button" className="btn min-h-0 px-3 py-1.5" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                  Siguiente
                </button>
              </div>
            )}
          </BentoCard>
        </>
      )}

      {/* ─────────── Categorías ─────────── */}
      {tab === 'categories' && canManage && (
        <BentoCard className="space-y-3 p-4">
          <div className="flex justify-end">
            <button type="button" className="btn btn-charge" onClick={() => setCatForm({ name: '', color: '#475569', active: true })}>
              <Plus size={16} /> Nueva categoría
            </button>
          </div>
          <table className="data-table w-full text-sm">
            <thead>
              <tr>
                <th className="text-left">Categoría</th>
                <th className="text-left">Estado</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {categories.map((c) => (
                <tr key={c.id}>
                  <td className="font-semibold">
                    <span className="mr-2 inline-block h-3 w-3 rounded-full align-middle" style={{ backgroundColor: c.color ?? '#94a3b8' }} />
                    {c.name}
                  </td>
                  <td>
                    <span className="status-pill">{c.active ? 'Activa' : 'Inactiva'}</span>
                  </td>
                  <td className="text-right">
                    <button
                      type="button"
                      className="btn min-h-0 px-3 py-1.5 text-xs"
                      onClick={() => setCatForm({ id: c.id, name: c.name, color: c.color ?? '#475569', active: c.active })}
                    >
                      Editar
                    </button>
                  </td>
                </tr>
              ))}
              {categories.length === 0 && (
                <tr>
                  <td colSpan={3} className="py-8 text-center font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    No hay categorías de gasto.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </BentoCard>
      )}

      {/* Detalle */}
      <LargeModal
        open={Boolean(viewing)}
        onClose={() => setViewing(null)}
        maxWidth="max-w-lg"
        title="Detalle del gasto"
        footer={
          <div className="flex justify-end">
            <button type="button" className="btn" onClick={() => setViewing(null)}>
              Cerrar
            </button>
          </div>
        }
      >
        {viewing && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="font-bold">Fecha</dt>
            <dd>{new Date(viewing.expense_date).toLocaleString('es-NI')}</dd>
            <dt className="font-bold">Categoría</dt>
            <dd>{categoryName(viewing.category_id)}</dd>
            <dt className="font-bold">Descripción</dt>
            <dd>{viewing.description}</dd>
            <dt className="font-bold">Monto</dt>
            <dd className="font-bold">{formatMoney(viewing.amount)}</dd>
            <dt className="font-bold">Forma de pago</dt>
            <dd>
              {EXPENSE_METHOD_LABEL[viewing.payment_method]} · {viewing.paid_from_register ? 'salió de la caja' : 'fuera de caja'}
            </dd>
            <dt className="font-bold">Beneficiario</dt>
            <dd>{payeeOf(viewing)}</dd>
            <dt className="font-bold">Comprobante</dt>
            <dd>{viewing.reference || '—'}</dd>
            <dt className="font-bold">Notas</dt>
            <dd>{viewing.notes || '—'}</dd>
            <dt className="font-bold">Estado</dt>
            <dd>
              {viewing.status === 'voided'
                ? `Anulado el ${viewing.voided_at ? new Date(viewing.voided_at).toLocaleString('es-NI') : ''} · ${viewing.void_reason ?? ''}`
                : 'Activo'}
            </dd>
          </dl>
        )}
      </LargeModal>

      {/* Anular */}
      <LargeModal
        open={Boolean(voiding)}
        onClose={() => setVoiding(null)}
        maxWidth="max-w-md"
        title="Anular gasto"
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => setVoiding(null)} disabled={busy}>
              Cancelar
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void confirmVoid()} disabled={busy}>
              <Ban size={16} /> Anular
            </button>
          </div>
        }
      >
        {voiding && (
          <div className="space-y-3 text-sm">
            <p className="font-semibold">
              {voiding.description} · {formatMoney(voiding.amount)}
            </p>
            {voiding.paid_from_register && (
              <p className="font-medium" style={{ color: 'var(--ink-muted)' }}>
                Salió de la caja: si ese turno sigue abierto, el efectivo vuelve a la caja. Si ya se cerró, solo se marca como anulado.
              </p>
            )}
            <label className="block space-y-1 font-bold">
              Motivo
              <input className="field-input" value={voidReason} onChange={(e) => setVoidReason(e.target.value)} autoFocus />
            </label>
          </div>
        )}
      </LargeModal>

      {/* Categoría */}
      <LargeModal
        open={Boolean(catForm)}
        onClose={() => setCatForm(null)}
        maxWidth="max-w-md"
        title={catForm?.id ? 'Editar categoría de gasto' : 'Nueva categoría de gasto'}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => setCatForm(null)} disabled={busy}>
              Cancelar
            </button>
            <button type="button" className="btn btn-charge" onClick={() => void saveCategory()} disabled={busy}>
              <Save size={16} /> Guardar
            </button>
          </div>
        }
      >
        {catForm && (
          <div className="space-y-3 text-sm">
            <label className="block space-y-1 font-bold">
              Nombre
              <input
                className="field-input"
                value={catForm.name}
                onChange={(e) => setCatForm((f) => (f ? { ...f, name: e.target.value } : f))}
                autoFocus
              />
            </label>
            <label className="flex items-center gap-2 font-bold">
              Color
              <input type="color" value={catForm.color} onChange={(e) => setCatForm((f) => (f ? { ...f, color: e.target.value } : f))} />
            </label>
            <label className="flex items-center gap-2 font-bold">
              <input type="checkbox" checked={catForm.active} onChange={(e) => setCatForm((f) => (f ? { ...f, active: e.target.checked } : f))} />
              Activa
            </label>
          </div>
        )}
      </LargeModal>
    </BentoGrid>
  );
}
