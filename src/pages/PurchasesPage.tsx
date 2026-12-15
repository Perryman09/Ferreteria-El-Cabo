import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Building2, Edit3, FileText, Plus, Trash2, Truck } from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { ProductFormModal } from '@/components/ProductFormModal';
import { useApp } from '@/context/AppContext';
import { formatMoney, formatQty, round2, round3 } from '@/lib/money';
import { fetchPurchases, registerPurchase, saveSupplier } from '@/services/posBackend';
import type { ProductRow, PurchaseRow, SupplierRow } from '@/types/database';

type PurchasesTab = 'new' | 'history' | 'suppliers';

interface PurchaseDraftLine {
  id: string;
  product_id: string;
  unit_name: string;
  quantity: number;
  factor: number;
  unit_cost: number;
}

export function PurchasesPage() {
  const { ctx, catalog, hasPermission, refreshCatalog, notify } = useApp();

  const [tab, setTab] = useState<PurchasesTab>('new');
  const [purchases, setPurchases] = useState<PurchaseRow[]>([]);

  const [supplierId, setSupplierId] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [costMethod, setCostMethod] = useState<'average' | 'last'>('average');
  const [taxTotal, setTaxTotal] = useState<number>(0);
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<PurchaseDraftLine[]>([
    { id: crypto.randomUUID(), product_id: '', unit_name: 'Caja', quantity: 1, factor: 1, unit_cost: 0 },
  ]);

  const [marginWarnings, setMarginWarnings] = useState<
    Array<{ product_id: string; name: string; price: number; new_cost: number; margin_pct: number; min_margin_pct: number }>
  >([]);
  const [editingProduct, setEditingProduct] = useState<ProductRow | null>(null);

  const [supForm, setSupForm] = useState<Partial<SupplierRow> & { name: string }>({
    name: '',
    tax_id: '',
    phone: '',
    contact_name: '',
    address: '',
  });
  const [busy, setBusy] = useState(false);

  const loadHistory = useCallback(async () => {
    try {
      const list = await fetchPurchases();
      setPurchases(list);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    }
  }, [notify]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const purchaseStats = useMemo(() => {
    const investedTotal = purchases.reduce((acc, p) => acc + p.total, 0);
    const taxSum = purchases.reduce((acc, p) => acc + p.tax_total, 0);
    const latestDate = purchases[0]?.invoice_date ?? null;
    return { investedTotal, taxSum, latestDate };
  }, [purchases]);

  if (!ctx) return null;

  const subtotal = round2(lines.reduce((acc, l) => acc + round2((l.quantity || 0) * (l.unit_cost || 0)), 0));
  const grandTotal = round2(subtotal + (taxTotal || 0));

  const handleSelectProduct = (idx: number, prodId: string) => {
    const prod = catalog.products.find((p) => p.id === prodId);
    const unit = catalog.units.find((u) => u.id === prod?.base_unit_id);
    const copy = [...lines];
    copy[idx] = {
      ...copy[idx],
      product_id: prodId,
      unit_name: unit?.name ?? 'Unidad',
      factor: 1,
      unit_cost: prod?.cost ?? 0,
    };
    setLines(copy);
  };

  const handleSubmitPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    const valid = lines.filter((l) => l.product_id && l.quantity > 0 && l.factor > 0);
    if (valid.length === 0) {
      notify('Agregue al menos un artículo válido a la factura de compra.', 'warn');
      return;
    }
    setBusy(true);
    try {
      const res = await registerPurchase({
        supplier_id: supplierId || null,
        invoice_number: invoiceNumber.trim(),
        invoice_date: invoiceDate,
        cost_method: costMethod,
        tax_total: taxTotal,
        notes: notes.trim(),
        items: valid.map((l) => ({
          product_id: l.product_id,
          unit_name: l.unit_name,
          quantity: l.quantity,
          factor: l.factor,
          unit_cost: l.unit_cost,
        })),
      });
      setMarginWarnings(res.margin_warnings);
      setInvoiceNumber('');
      setNotes('');
      setTaxTotal(0);
      setLines([{ id: crypto.randomUUID(), product_id: '', unit_name: 'Unidad', quantity: 1, factor: 1, unit_cost: 0 }]);
      await Promise.all([refreshCatalog(), loadHistory()]);
      notify(
        res.margin_warnings.length > 0
          ? `Compra registrada con ${res.margin_warnings.length} alerta(s) de margen reducido.`
          : `Compra registrada (${formatMoney(res.purchase.total)}). Inventario y costos actualizados.`,
        res.margin_warnings.length > 0 ? 'warn' : 'ok',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const saved = await saveSupplier(supForm);
      setSupForm({ name: '', tax_id: '', phone: '', contact_name: '', address: '' });
      await refreshCatalog();
      setSupplierId(saved.id);
      notify(`Proveedor "${saved.name}" guardado.`, 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Compras y Proveedores</h1>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
            Conversión caja/saco/rollo a unidad detalle, costo promedio ponderado y vigilancia de margen (RF-26/27)
          </p>
        </div>

        <PillTabs
          layoutId="purchases-module-tabs"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'new', label: 'Registrar compra', icon: <Truck size={13} /> },
            { value: 'history', label: 'Historial', icon: <FileText size={13} />, count: purchases.length },
            { value: 'suppliers', label: 'Proveedores', icon: <Building2 size={13} />, count: catalog.suppliers.length },
          ]}
        />
      </div>

      {/* Franja ejecutiva Bento de 3 tarjetas */}
      <div className="grid gap-3.5 sm:grid-cols-3">
        <BentoCard hero className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium" style={{ color: 'var(--hero-muted)' }}>
              Inversión acumulada en compras
            </span>
            <Truck size={15} style={{ color: 'var(--hero-muted)' }} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={purchaseStats.investedTotal} format="currency" />
          </div>
          <div className="mt-2 text-[11px] tabular-nums" style={{ color: 'var(--hero-muted)' }}>
            IVA soportado: {formatMoney(purchaseStats.taxSum)}
          </div>
        </BentoCard>

        <BentoCard
          className="flex flex-col justify-between p-4"
          onClick={() => setTab('history')}
        >
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Facturas ingresadas</span>
            <FileText size={15} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={purchases.length} format="integer" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {purchaseStats.latestDate ? `Última recepción: ${purchaseStats.latestDate}` : 'Sin recepciones previas'}
          </div>
        </BentoCard>

        <BentoCard
          className="flex flex-col justify-between p-4"
          onClick={() => setTab('suppliers')}
        >
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Proveedores registrados</span>
            <Building2 size={15} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={catalog.suppliers.length} format="integer" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            Vinculables a reposición automática RF-29
          </div>
        </BentoCard>
      </div>

      {/* Alertas de reducción de margen bajo el mínimo esperado (RF-27) */}
      {marginWarnings.length > 0 && (
        <div
          className="space-y-2 rounded-2xl border p-4 text-xs"
          style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-ink)' }}
        >
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle size={15} /> El nuevo costo redujo el margen por debajo del mínimo esperado:
          </div>
          <div className="space-y-1.5">
            {marginWarnings.map((w) => (
              <div key={w.product_id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong>{w.name}</strong>: nuevo costo {formatMoney(w.new_cost)} · precio actual {formatMoney(w.price)} · margen{' '}
                  <strong>{w.margin_pct}%</strong> (mín. {w.min_margin_pct}%)
                </span>
                {hasPermission('catalog.edit') && (
                  <button
                    type="button"
                    className="btn min-h-0 px-2.5 py-1 text-xs"
                    onClick={() => {
                      const prod = catalog.products.find((p) => p.id === w.product_id) ?? null;
                      setEditingProduct(prod);
                    }}
                  >
                    <Edit3 size={12} /> Ajustar precio de venta
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'new' && (
        <BentoCard largeRadius className="p-5">
          <form onSubmit={handleSubmitPurchase} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-4">
              <div>
                <label className="mb-1 block text-xs font-semibold">Proveedor</label>
                <select className="field-input text-xs" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                  <option value="">Compra directa / sin proveedor</option>
                  {catalog.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">N° Factura proveedor</label>
                <input
                  className="field-input text-xs"
                  placeholder="Ej. FAC-00482"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Fecha factura</label>
                <input
                  type="date"
                  className="field-input text-xs"
                  value={invoiceDate}
                  onChange={(e) => setInvoiceDate(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Cálculo de costo (RF-27)</label>
                <select
                  className="field-input text-xs"
                  value={costMethod}
                  onChange={(e) => setCostMethod(e.target.value as 'average' | 'last')}
                >
                  <option value="average">Costo promedio ponderado</option>
                  <option value="last">Último costo de compra</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
              <table className="data-table">
                <thead>
                  <tr className="text-left">
                    <th>Producto</th>
                    <th>Unidad compra (caja/saco/rollo)</th>
                    <th className="text-right">Cant. comprada</th>
                    <th className="text-right">Factor a unidad base</th>
                    <th className="text-right">Costo por unidad compra</th>
                    <th className="text-right">Ingreso real y costo base</th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, idx) => {
                    const prod = catalog.products.find((p) => p.id === line.product_id);
                    const baseUnit = catalog.units.find((u) => u.id === prod?.base_unit_id);
                    const prodPres = catalog.presentations.filter((pr) => pr.product_id === line.product_id);
                    const baseQty = round3((line.quantity || 0) * (line.factor || 1));
                    const baseCost = line.factor > 0 ? (line.unit_cost || 0) / line.factor : 0;

                    return (
                      <tr key={line.id}>
                        <td className="align-top">
                          <select
                            className="field-input text-xs"
                            value={line.product_id}
                            onChange={(e) => handleSelectProduct(idx, e.target.value)}
                          >
                            <option value="">Seleccione artículo...</option>
                            {catalog.products
                              .filter((p) => !p.is_kit)
                              .map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}
                                </option>
                              ))}
                          </select>
                          {prodPres.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {prodPres.map((pr) => (
                                <button
                                  key={pr.id}
                                  type="button"
                                  className="status-pill cursor-pointer hover:border-[var(--border-strong)]"
                                  onClick={() => {
                                    const copy = [...lines];
                                    copy[idx] = { ...line, unit_name: pr.name, factor: pr.factor };
                                    setLines(copy);
                                  }}
                                >
                                  Usar {pr.name} (x{pr.factor})
                                </button>
                              ))}
                            </div>
                          )}
                        </td>

                        <td className="align-top">
                          <input
                            className="field-input text-xs"
                            placeholder="Ej. Caja 25 lb / Rollo 100 m"
                            value={line.unit_name}
                            onChange={(e) => {
                              const copy = [...lines];
                              copy[idx] = { ...line, unit_name: e.target.value };
                              setLines(copy);
                            }}
                          />
                        </td>

                        <td className="text-right align-top">
                          <input
                            type="number"
                            min={0.001}
                            step="0.001"
                            className="field-input w-24 text-right text-xs tabular-nums"
                            value={line.quantity}
                            onChange={(e) => {
                              const copy = [...lines];
                              copy[idx] = { ...line, quantity: Number(e.target.value) };
                              setLines(copy);
                            }}
                          />
                        </td>

                        <td className="text-right align-top">
                          <input
                            type="number"
                            min={0.0001}
                            step="0.0001"
                            className="field-input w-24 text-right text-xs tabular-nums"
                            value={line.factor}
                            onChange={(e) => {
                              const copy = [...lines];
                              copy[idx] = { ...line, factor: Number(e.target.value) };
                              setLines(copy);
                            }}
                          />
                        </td>

                        <td className="text-right align-top">
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            className="field-input w-28 text-right text-xs tabular-nums"
                            value={line.unit_cost}
                            onChange={(e) => {
                              const copy = [...lines];
                              copy[idx] = { ...line, unit_cost: Number(e.target.value) };
                              setLines(copy);
                            }}
                          />
                        </td>

                        <td className="text-right align-top tabular-nums">
                          <div className="font-bold" style={{ color: 'var(--ok-ink)' }}>
                            +{formatQty(baseQty)} {baseUnit?.abbreviation ?? 'und'}
                          </div>
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            Costo base: {formatMoney(baseCost)} / {baseUnit?.abbreviation ?? 'und'}
                          </div>
                        </td>

                        <td className="align-top">
                          <button
                            type="button"
                            disabled={lines.length <= 1}
                            className="btn btn-danger min-h-0 px-2 py-1.5"
                            onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                            aria-label="Eliminar renglón"
                          >
                            <Trash2 size={13} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <button
                type="button"
                className="btn text-xs"
                onClick={() =>
                  setLines([
                    ...lines,
                    { id: crypto.randomUUID(), product_id: '', unit_name: 'Caja', quantity: 1, factor: 1, unit_cost: 0 },
                  ])
                }
              >
                <Plus size={14} /> Agregar renglón
              </button>

              <div className="flex flex-wrap items-center gap-3 text-xs">
                <div className="flex items-center gap-1.5">
                  <label className="font-medium" style={{ color: 'var(--ink-muted)' }}>
                    IVA factura (C$):
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    className="field-input h-9 w-28 text-right text-xs tabular-nums"
                    value={taxTotal}
                    onChange={(e) => setTaxTotal(Number(e.target.value))}
                  />
                </div>
                <div className="rounded-xl border px-3.5 py-2 text-sm font-bold tabular-nums" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}>
                  Total: {formatMoney(grandTotal)}
                </div>
                <button type="submit" disabled={busy} className="btn btn-charge text-xs">
                  {busy ? 'Ingresando...' : 'Ingresar compra a inventario'}
                </button>
              </div>
            </div>
          </form>
        </BentoCard>
      )}

      {tab === 'history' && (
        <BentoCard largeRadius className="overflow-hidden">
          {purchases.length === 0 ? (
            <div className="p-8 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
              Aún no se han registrado facturas de compra.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr className="text-left">
                    <th>Fecha</th>
                    <th>Factura</th>
                    <th>Proveedor</th>
                    <th>Método costo</th>
                    <th className="text-right">Subtotal</th>
                    <th className="text-right">IVA</th>
                    <th className="text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {purchases.map((p) => (
                    <tr key={p.id}>
                      <td className="tabular-nums">{p.invoice_date}</td>
                      <td className="font-semibold">{p.invoice_number ?? 'Sin número'}</td>
                      <td>
                        {catalog.suppliers.find((s) => s.id === p.supplier_id)?.name ?? 'Compra directa'}
                      </td>
                      <td>
                        <span className="status-pill">
                          {p.cost_method === 'average' ? 'Promedio ponderado' : 'Último costo'}
                        </span>
                      </td>
                      <td className="text-right tabular-nums">{formatMoney(p.subtotal)}</td>
                      <td className="text-right tabular-nums">{formatMoney(p.tax_total)}</td>
                      <td className="text-right font-bold tabular-nums">{formatMoney(p.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </BentoCard>
      )}

      {tab === 'suppliers' && (
        <div className="grid gap-4 lg:grid-cols-12">
          <BentoCard className="p-5 lg:col-span-4">
            <form onSubmit={handleSaveSupplier} className="space-y-3">
              <h2 className="text-sm font-semibold">{supForm.id ? 'Editar proveedor' : 'Nuevo proveedor'}</h2>
              <input
                required
                className="field-input text-xs"
                placeholder="Razón social / nombre *"
                value={supForm.name}
                onChange={(e) => setSupForm({ ...supForm, name: e.target.value })}
              />
              <input
                className="field-input text-xs"
                placeholder="RUC / identificación fiscal"
                value={supForm.tax_id ?? ''}
                onChange={(e) => setSupForm({ ...supForm, tax_id: e.target.value })}
              />
              <input
                className="field-input text-xs"
                placeholder="Teléfono"
                value={supForm.phone ?? ''}
                onChange={(e) => setSupForm({ ...supForm, phone: e.target.value })}
              />
              <input
                className="field-input text-xs"
                placeholder="Ejecutivo de contacto"
                value={supForm.contact_name ?? ''}
                onChange={(e) => setSupForm({ ...supForm, contact_name: e.target.value })}
              />
              <input
                className="field-input text-xs"
                placeholder="Dirección"
                value={supForm.address ?? ''}
                onChange={(e) => setSupForm({ ...supForm, address: e.target.value })}
              />
              <div className="flex justify-end gap-2 pt-1">
                {supForm.id && (
                  <button
                    type="button"
                    className="btn text-xs"
                    onClick={() => setSupForm({ name: '', tax_id: '', phone: '', contact_name: '', address: '' })}
                  >
                    Cancelar
                  </button>
                )}
                <button type="submit" disabled={busy} className="btn btn-primary text-xs">
                  Guardar proveedor
                </button>
              </div>
            </form>
          </BentoCard>

          <BentoCard largeRadius className="overflow-hidden lg:col-span-8">
            {catalog.suppliers.length === 0 ? (
              <div className="p-8 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
                No hay proveedores registrados.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Proveedor</th>
                      <th>RUC</th>
                      <th>Teléfono / Contacto</th>
                      <th className="text-right">Acción</th>
                    </tr>
                  </thead>
                  <tbody>
                    {catalog.suppliers.map((s) => (
                      <tr key={s.id}>
                        <td className="font-semibold">{s.name}</td>
                        <td className="tabular-nums">{s.tax_id ?? '-'}</td>
                        <td>{[s.phone, s.contact_name].filter(Boolean).join(' · ') || '-'}</td>
                        <td className="text-right">
                          <button
                            type="button"
                            className="btn min-h-0 px-2.5 py-1 text-xs"
                            onClick={() => setSupForm(s)}
                          >
                            Editar
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </BentoCard>
        </div>
      )}

      <ProductFormModal
        open={Boolean(editingProduct)}
        branchId={ctx.branch.id}
        defaultTaxRate={ctx.branch.default_tax_rate}
        catalog={catalog}
        canEditCost={hasPermission('catalog.edit_cost')}
        editProduct={editingProduct}
        onClose={() => setEditingProduct(null)}
        onCatalogRefresh={refreshCatalog}
        onSaved={() => {
          setEditingProduct(null);
          notify('Precio actualizado.', 'ok');
        }}
      />
    </BentoGrid>
  );
}
