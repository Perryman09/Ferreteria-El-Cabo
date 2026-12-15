import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Edit3, Plus, Trash2, Truck } from 'lucide-react';
import { ProductFormModal } from '@/components/ProductFormModal';
import { useApp } from '@/context/AppContext';
import { formatMoney, formatQty, round2, round3 } from '@/lib/money';
import { fetchPurchases, registerPurchase, saveSupplier } from '@/services/posBackend';
import type { ProductRow, PurchaseRow, SupplierRow } from '@/types/database';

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

  const [tab, setTab] = useState<'new' | 'history' | 'suppliers'>('new');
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
    <div className="mx-auto max-w-7xl space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3" style={{ borderColor: 'var(--divider)' }}>
        <div>
          <h1 className="text-xl font-bold">Compras, Conversión Mayorista y Proveedores</h1>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Conversión caja/saco/rollo a unidad detalle (RF-26), costo promedio ponderado y alertas de margen (RF-27)
          </p>
        </div>

        <div className="flex gap-2">
          <button type="button" className={`btn text-xs ${tab === 'new' ? 'btn-primary' : ''}`} onClick={() => setTab('new')}>
            <Truck size={14} /> Registrar compra
          </button>
          <button
            type="button"
            className={`btn text-xs ${tab === 'history' ? 'btn-primary' : ''}`}
            onClick={() => setTab('history')}
          >
            Historial ({purchases.length})
          </button>
          <button
            type="button"
            className={`btn text-xs ${tab === 'suppliers' ? 'btn-primary' : ''}`}
            onClick={() => setTab('suppliers')}
          >
            Proveedores ({catalog.suppliers.length})
          </button>
        </div>
      </div>

      {/* Alertas de reducción de margen bajo el mínimo esperado (RF-27) */}
      {marginWarnings.length > 0 && (
        <div
          className="space-y-2 rounded border p-3 text-xs"
          style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-ink)' }}
        >
          <div className="flex items-center gap-1.5 font-bold">
            <AlertTriangle size={15} /> El nuevo costo redujo el margen por debajo del mínimo esperado:
          </div>
          <div className="space-y-1">
            {marginWarnings.map((w) => (
              <div key={w.product_id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong>{w.name}</strong>: nuevo costo {formatMoney(w.new_cost)} · precio actual {formatMoney(w.price)} · margen{' '}
                  <strong>{w.margin_pct}%</strong> (mín. {w.min_margin_pct}%)
                </span>
                {hasPermission('catalog.edit') && (
                  <button
                    type="button"
                    className="btn py-0.5 text-xs"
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
        <form
          onSubmit={handleSubmitPurchase}
          className="space-y-4 rounded border p-4"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
        >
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

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                  <th className="p-2">Producto</th>
                  <th className="p-2">Unidad compra (caja/saco/rollo)</th>
                  <th className="p-2 text-right">Cant. comprada</th>
                  <th className="p-2 text-right">Factor a unidad base</th>
                  <th className="p-2 text-right">Costo por unidad compra</th>
                  <th className="p-2 text-right">Ingreso real y costo base</th>
                  <th className="w-9 p-2" />
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                {lines.map((line, idx) => {
                  const prod = catalog.products.find((p) => p.id === line.product_id);
                  const baseUnit = catalog.units.find((u) => u.id === prod?.base_unit_id);
                  const prodPres = catalog.presentations.filter((pr) => pr.product_id === line.product_id);
                  const baseQty = round3((line.quantity || 0) * (line.factor || 1));
                  const baseCost = line.factor > 0 ? (line.unit_cost || 0) / line.factor : 0;

                  return (
                    <tr key={line.id}>
                      <td className="p-2 align-top">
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
                          <div className="mt-1 flex flex-wrap gap-1">
                            {prodPres.map((pr) => (
                              <button
                                key={pr.id}
                                type="button"
                                className="rounded border px-1.5 py-0.5 text-[11px]"
                                style={{ borderColor: 'var(--border)' }}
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

                      <td className="p-2 align-top">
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

                      <td className="p-2 text-right align-top">
                        <input
                          type="number"
                          min={0.001}
                          step="0.001"
                          className="field-input w-24 text-right text-xs"
                          value={line.quantity}
                          onChange={(e) => {
                            const copy = [...lines];
                            copy[idx] = { ...line, quantity: Number(e.target.value) };
                            setLines(copy);
                          }}
                        />
                      </td>

                      <td className="p-2 text-right align-top">
                        <input
                          type="number"
                          min={0.0001}
                          step="0.0001"
                          className="field-input w-24 text-right text-xs"
                          value={line.factor}
                          onChange={(e) => {
                            const copy = [...lines];
                            copy[idx] = { ...line, factor: Number(e.target.value) };
                            setLines(copy);
                          }}
                        />
                      </td>

                      <td className="p-2 text-right align-top">
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          className="field-input w-28 text-right text-xs"
                          value={line.unit_cost}
                          onChange={(e) => {
                            const copy = [...lines];
                            copy[idx] = { ...line, unit_cost: Number(e.target.value) };
                            setLines(copy);
                          }}
                        />
                      </td>

                      <td className="p-2 text-right align-top">
                        <div className="font-bold">
                          +{formatQty(baseQty)} {baseUnit?.abbreviation ?? 'und'}
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          Costo base: {formatMoney(baseCost)} / {baseUnit?.abbreviation ?? 'und'}
                        </div>
                      </td>

                      <td className="p-2 align-top">
                        <button
                          type="button"
                          disabled={lines.length <= 1}
                          className="btn btn-danger px-2 py-1"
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

          <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3" style={{ borderColor: 'var(--divider)' }}>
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
                <label className="font-semibold">IVA factura (C$):</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  className="field-input h-8 w-28 text-right text-xs"
                  value={taxTotal}
                  onChange={(e) => setTaxTotal(Number(e.target.value))}
                />
              </div>
              <div className="text-sm font-bold">Total factura: {formatMoney(grandTotal)}</div>
              <button type="submit" disabled={busy} className="btn btn-primary text-xs">
                {busy ? 'Ingresando...' : 'Ingresar compra a inventario'}
              </button>
            </div>
          </div>
        </form>
      )}

      {tab === 'history' && (
        <div className="overflow-x-auto rounded border" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}>
          {purchases.length === 0 ? (
            <div className="p-6 text-sm">Aún no se han registrado facturas de compra.</div>
          ) : (
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                  <th className="p-2.5">Fecha</th>
                  <th className="p-2.5">Factura</th>
                  <th className="p-2.5">Proveedor</th>
                  <th className="p-2.5">Método costo</th>
                  <th className="p-2.5 text-right">Subtotal</th>
                  <th className="p-2.5 text-right">IVA</th>
                  <th className="p-2.5 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                {purchases.map((p) => (
                  <tr key={p.id}>
                    <td className="p-2.5">{p.invoice_date}</td>
                    <td className="p-2.5 font-bold">{p.invoice_number ?? 'Sin número'}</td>
                    <td className="p-2.5">
                      {catalog.suppliers.find((s) => s.id === p.supplier_id)?.name ?? 'Compra directa'}
                    </td>
                    <td className="p-2.5">{p.cost_method === 'average' ? 'Promedio ponderado' : 'Último costo'}</td>
                    <td className="p-2.5 text-right">{formatMoney(p.subtotal)}</td>
                    <td className="p-2.5 text-right">{formatMoney(p.tax_total)}</td>
                    <td className="p-2.5 text-right font-bold">{formatMoney(p.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'suppliers' && (
        <div className="grid gap-4 lg:grid-cols-12">
          <form
            onSubmit={handleSaveSupplier}
            className="space-y-2.5 rounded border p-4 lg:col-span-4"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <h2 className="text-sm font-bold">{supForm.id ? 'Editar proveedor' : 'Nuevo proveedor'}</h2>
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
            <div className="flex justify-end gap-2">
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

          <div
            className="overflow-x-auto rounded border lg:col-span-8"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--divider)' }}
          >
            {catalog.suppliers.length === 0 ? (
              <div className="p-6 text-sm">No hay proveedores registrados.</div>
            ) : (
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b text-left" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
                    <th className="p-2.5">Proveedor</th>
                    <th className="p-2.5">RUC</th>
                    <th className="p-2.5">Teléfono / Contacto</th>
                    <th className="p-2.5 text-right">Acción</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                  {catalog.suppliers.map((s) => (
                    <tr key={s.id}>
                      <td className="p-2.5 font-bold">{s.name}</td>
                      <td className="p-2.5">{s.tax_id ?? '-'}</td>
                      <td className="p-2.5">{[s.phone, s.contact_name].filter(Boolean).join(' · ') || '-'}</td>
                      <td className="p-2.5 text-right">
                        <button type="button" className="btn py-1 px-2 text-xs" onClick={() => setSupForm(s)}>
                          Editar
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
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
    </div>
  );
}
