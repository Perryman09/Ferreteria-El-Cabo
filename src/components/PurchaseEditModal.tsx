import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Plus, Save, Trash2 } from 'lucide-react';
import { LargeModal } from '@/components/ui/LargeModal';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { formatMoney, formatQty, round2, round3 } from '@/lib/money';
import { deletePurchase, updatePurchase, type PurchaseStockImpact } from '@/services/posBackend';
import { toErrorMessage } from '@/services/syncEngine';
import type { ProductRow, PurchaseItemRow, PurchaseRow, SupplierRow } from '@/types/database';

interface EditLine {
  key: string;
  product_id: string;
  unit_name: string;
  quantity: number;
  factor: number;
  unit_cost: number;
}

const num = (v: string) => {
  const n = Number(v.replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};

/* ------------------------------------------------------------------ */
/* Editar compra                                                       */
/* ------------------------------------------------------------------ */
export function PurchaseEditModal({
  purchase,
  items,
  products,
  suppliers,
  taxRate,
  openSessionId,
  onClose,
  onSaved,
}: {
  purchase: PurchaseRow | null;
  items: PurchaseItemRow[];
  products: ProductRow[];
  suppliers: SupplierRow[];
  taxRate: number;
  /** Turno de caja abierto (para pasar la compra a «efectivo de caja»). */
  openSessionId: string | null;
  onClose: () => void;
  onSaved: (msg: string, impacts: PurchaseStockImpact[]) => void;
}) {
  const [supplierId, setSupplierId] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState('');
  const [taxTotal, setTaxTotal] = useState(0);
  const [notes, setNotes] = useState('');
  const [updateCost, setUpdateCost] = useState(true);
  const [paySource, setPaySource] = useState<'external' | 'register'>('external');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<EditLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!purchase) return;
    setSupplierId(purchase.supplier_id ?? '');
    setInvoiceNumber(purchase.invoice_number ?? '');
    setInvoiceDate(purchase.invoice_date);
    setTaxTotal(purchase.tax_total);
    setNotes(purchase.notes ?? '');
    setUpdateCost(true);
    setPaySource(purchase.paid_from_register ? 'register' : 'external');
    setReason('');
    setError('');
    setLines(
      [...items]
        .sort((a, b) => a.id - b.id)
        .map((it) => ({
          key: String(it.id),
          product_id: it.product_id,
          unit_name: it.unit_name,
          quantity: it.quantity,
          factor: it.factor,
          unit_cost: it.unit_cost,
        })),
    );
  }, [purchase, items]);

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const addOptions = useMemo(
    () =>
      products
        .filter((p) => !p.is_kit && p.active)
        .map((p) => ({ value: p.id, label: `${p.name}${p.sku ? ` · ${p.sku}` : ''}` })),
    [products],
  );

  if (!purchase) return null;

  const oldQtyByProduct = new Map<string, number>();
  for (const it of items) oldQtyByProduct.set(it.product_id, round3((oldQtyByProduct.get(it.product_id) ?? 0) + it.base_quantity));
  const newQtyByProduct = new Map<string, number>();
  for (const l of lines) newQtyByProduct.set(l.product_id, round3((newQtyByProduct.get(l.product_id) ?? 0) + l.quantity * l.factor));

  const subtotal = round2(lines.reduce((a, l) => a + round2(l.quantity * l.unit_cost), 0));
  const total = round2(subtotal + taxTotal);

  const wasRegister = Boolean(purchase.paid_from_register);
  const totalDiff = round2(total - purchase.total);
  const payHint =
    paySource === 'register' && !wasRegister
      ? `Se registrará una salida de ${formatMoney(total)} en la caja abierta.`
      : paySource === 'external' && wasRegister
        ? `Se devolverán ${formatMoney(purchase.total)} a la caja como depósito (si el turno donde se pagó sigue abierto).`
        : paySource === 'register' && totalDiff !== 0
          ? `Pagada desde caja: la diferencia de ${formatMoney(Math.abs(totalDiff))} se registrará como ${totalDiff > 0 ? 'salida' : 'depósito'} (si el turno sigue abierto).`
          : paySource === 'register'
            ? 'Pagada con el efectivo de la caja.'
            : 'No afecta el efectivo de caja; sí cuenta en el Dashboard.';

  // Productos cuya reducción dejaría el stock en negativo (se tope en 0)
  const negativeRisk = [...oldQtyByProduct.keys(), ...newQtyByProduct.keys()].filter((pid, i, arr) => {
    if (arr.indexOf(pid) !== i) return false;
    const diff = round3((newQtyByProduct.get(pid) ?? 0) - (oldQtyByProduct.get(pid) ?? 0));
    const prod = productMap.get(pid);
    return diff < 0 && prod && prod.stock + diff < 0;
  });

  const patch = (key: string, p: Partial<EditLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));

  const addProduct = (productId: string) => {
    const prod = productMap.get(productId);
    if (!prod) return;
    setLines((ls) => [
      ...ls,
      { key: `new-${Date.now()}`, product_id: prod.id, unit_name: 'Unidad', quantity: 1, factor: 1, unit_cost: prod.cost },
    ]);
  };

  const handleSave = async () => {
    setError('');
    if (lines.length === 0) {
      setError('La compra debe tener al menos un producto. Para quitarla completa use «Eliminar compra».');
      return;
    }
    const bad = lines.find((l) => !(l.quantity > 0) || !(l.factor > 0) || l.unit_cost < 0);
    if (bad) {
      setError(`Revise cantidad, factor y costo de «${productMap.get(bad.product_id)?.name ?? 'producto'}».`);
      return;
    }
    if (!reason.trim()) {
      setError('Indique el motivo de la corrección.');
      return;
    }
    setBusy(true);
    try {
      const res = await updatePurchase(purchase.id, {
        supplier_id: supplierId || null,
        invoice_number: invoiceNumber,
        invoice_date: invoiceDate,
        tax_total: round2(taxTotal),
        notes,
        update_cost: updateCost,
        paid_from_register: paySource === 'register',
        session_id: openSessionId,
        reason,
        items: lines.map((l) => ({
          product_id: l.product_id,
          unit_name: l.unit_name.trim() || 'Unidad',
          quantity: l.quantity,
          factor: l.factor,
          unit_cost: l.unit_cost,
        })),
      });
      let msg = 'Compra corregida. Stock y costos actualizados.';
      if (res.cash_amount !== 0) {
        msg += ` Se registró ${res.cash_amount < 0 ? 'una salida' : 'un depósito'} de ${formatMoney(Math.abs(res.cash_amount))} en la caja.`;
      }
      if (res.cash_skipped) msg += ' El turno donde se pagó ya está cerrado: la caja no se ajustó.';
      onSaved(msg, res.products);
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <LargeModal
      open
      title={`Editar compra ${purchase.invoice_number ? `#${purchase.invoice_number}` : '(Sin número)'}`}
      subtitle="Los cambios de cantidad se aplican al stock (diferencia nueva − anterior) y quedan en el kardex."
      onClose={() => !busy && onClose()}
      maxWidth="max-w-5xl"
      footer={
        <>
          <div className="mr-auto space-x-4 text-base font-semibold tabular-nums">
            <span>Subtotal: {formatMoney(subtotal)}</span>
            <span>IVA: {formatMoney(taxTotal)}</span>
            <strong className="text-lg">Total: {formatMoney(total)}</strong>
          </div>
          <button type="button" className="btn text-sm font-semibold" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button type="button" className="btn btn-primary text-sm font-bold" onClick={() => void handleSave()} disabled={busy}>
            <Save size={15} /> {busy ? 'Guardando...' : 'Guardar cambios'}
          </button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="lg:col-span-2">
          <label className="mb-1 block text-sm font-bold">Proveedor</label>
          <SearchableSelect className="field-input text-sm" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">Compra directa / sin proveedor asignado</option>
            {suppliers
              .filter((s) => s.active || s.id === supplierId)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} {s.tax_id ? `(${s.tax_id})` : ''}
                </option>
              ))}
          </SearchableSelect>
        </div>
        <div>
          <label className="mb-1 block text-sm font-bold">N° Factura</label>
          <input className="field-input text-sm" value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} />
        </div>
        <div>
          <label className="mb-1 block text-sm font-bold">Fecha factura</label>
          <input
            type="date"
            className="field-input text-sm tabular-nums"
            value={invoiceDate}
            onChange={(e) => setInvoiceDate(e.target.value)}
          />
        </div>
        <div className="sm:col-span-2 lg:col-span-4">
          <label className="mb-1 block text-sm font-bold">Origen del pago</label>
          <select
            className="field-input text-sm font-semibold"
            value={paySource}
            onChange={(e) => setPaySource(e.target.value as 'external' | 'register')}
          >
            <option value="external">Fuera de caja (otros fondos)</option>
            <option value="register" disabled={!wasRegister && !openSessionId}>
              Efectivo de caja{!wasRegister && !openSessionId ? ' (caja cerrada)' : ''}
            </option>
          </select>
          <p className="mt-1 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>{payHint}</p>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
        <table className="data-table">
          <thead>
            <tr className="text-left">
              <th>Producto</th>
              <th>Unidad</th>
              <th className="text-right">Factor</th>
              <th className="text-right">Cantidad</th>
              <th className="text-right">Costo unit.</th>
              <th className="text-right">Total</th>
              <th className="text-right">Stock (antes → después)</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const prod = productMap.get(l.product_id);
              const diff = round3((newQtyByProduct.get(l.product_id) ?? 0) - (oldQtyByProduct.get(l.product_id) ?? 0));
              return (
                <tr key={l.key}>
                  <td className="font-semibold">{prod?.name ?? l.product_id}</td>
                  <td>
                    <input
                      className="field-input w-24 text-sm"
                      value={l.unit_name}
                      onChange={(e) => patch(l.key, { unit_name: e.target.value })}
                    />
                  </td>
                  <td className="text-right">
                    <input
                      inputMode="decimal"
                      className="field-input w-20 text-right text-sm tabular-nums"
                      value={l.factor}
                      onChange={(e) => patch(l.key, { factor: num(e.target.value) })}
                    />
                  </td>
                  <td className="text-right">
                    <input
                      inputMode="decimal"
                      className="field-input w-24 text-right text-sm font-semibold tabular-nums"
                      value={l.quantity}
                      onChange={(e) => patch(l.key, { quantity: num(e.target.value) })}
                    />
                  </td>
                  <td className="text-right">
                    <input
                      inputMode="decimal"
                      className="field-input w-28 text-right text-sm tabular-nums"
                      value={l.unit_cost}
                      onChange={(e) => patch(l.key, { unit_cost: num(e.target.value) })}
                    />
                  </td>
                  <td className="text-right font-bold tabular-nums">{formatMoney(round2(l.quantity * l.unit_cost))}</td>
                  <td className="text-right text-sm font-semibold tabular-nums">
                    {prod ? (
                      <span style={{ color: diff < 0 ? 'var(--danger-ink)' : diff > 0 ? 'var(--ok-ink)' : undefined }}>
                        {formatQty(prod.stock)} → {formatQty(Math.max(round3(prod.stock + diff), Math.min(prod.stock, 0)))}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="text-right">
                    <button
                      type="button"
                      className="btn min-h-0 p-2"
                      title="Quitar renglón"
                      aria-label="Quitar renglón"
                      onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                    >
                      <Trash2 size={15} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[260px] flex-1">
          <label className="mb-1 flex items-center gap-1 text-sm font-bold">
            <Plus size={14} /> Agregar producto a la compra
          </label>
          <SearchableSelect
            className="field-input text-sm"
            value=""
            options={addOptions}
            placeholder="Buscar producto..."
            onValueChange={(v) => v && addProduct(v)}
          />
        </div>
        <div>
          <label className="mb-1 block text-sm font-bold">IVA (C$)</label>
          <div className="flex gap-2">
            <input
              inputMode="decimal"
              className="field-input w-32 text-right text-sm tabular-nums"
              value={taxTotal}
              onChange={(e) => setTaxTotal(num(e.target.value))}
            />
            <button
              type="button"
              className="btn text-xs font-semibold"
              onClick={() => setTaxTotal(round2((subtotal * taxRate) / 100))}
              title="Recalcular IVA con la tasa de la sucursal"
            >
              Recalcular {taxRate}%
            </button>
          </div>
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm font-semibold">
        <input type="checkbox" checked={updateCost} onChange={(e) => setUpdateCost(e.target.checked)} />
        Recalcular el costo de los productos con los nuevos costos (solo si esta es su compra más reciente)
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-sm font-bold">Notas</label>
          <textarea className="field-input text-sm" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        <div>
          <label className="mb-1 block text-sm font-bold">Motivo de la corrección *</label>
          <textarea
            className="field-input text-sm"
            rows={2}
            placeholder="Ej. Cantidad mal digitada en la factura"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
      </div>

      {negativeRisk.length > 0 && (
        <div className="flex items-start gap-2 rounded-xl border px-3 py-2 text-sm font-semibold" style={{ borderColor: 'var(--warn-border)', backgroundColor: 'var(--warn-bg)', color: 'var(--warn-ink)' }}>
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <span>
            Parte de lo comprado ya se vendió en: {negativeRisk.map((pid) => productMap.get(pid)?.name ?? pid).join(', ')}. El stock
            quedará en 0 (no negativo).
          </span>
        </div>
      )}
      {error && (
        <div className="rounded-xl border px-3 py-2 text-sm font-bold" style={{ borderColor: 'var(--danger-border)', backgroundColor: 'var(--danger-bg)', color: 'var(--danger-ink)' }}>
          {error}
        </div>
      )}
    </LargeModal>
  );
}

/* ------------------------------------------------------------------ */
/* Eliminar compra                                                     */
/* ------------------------------------------------------------------ */
export function PurchaseDeleteModal({
  purchase,
  items,
  products,
  onClose,
  onDeleted,
}: {
  purchase: PurchaseRow | null;
  items: PurchaseItemRow[];
  products: ProductRow[];
  onClose: () => void;
  onDeleted: (msg: string, impacts: PurchaseStockImpact[]) => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setReason('');
    setError('');
  }, [purchase]);

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  if (!purchase) return null;

  const grouped = new Map<string, number>();
  for (const it of items) grouped.set(it.product_id, round3((grouped.get(it.product_id) ?? 0) + it.base_quantity));

  const handleDelete = async () => {
    setError('');
    if (!reason.trim()) {
      setError('Indique el motivo de la eliminación.');
      return;
    }
    setBusy(true);
    try {
      const res = await deletePurchase(purchase.id, reason);
      const clamped = res.products.filter((p) => p.clamped).length;
      let msg =
        clamped > 0
          ? `Compra eliminada. ${clamped} producto(s) quedaron en 0 porque ya se había vendido parte.`
          : 'Compra eliminada. El stock fue descontado.';
      if (res.paid_from_register) {
        msg += res.cash_returned
          ? ` Se devolvieron ${formatMoney(purchase.total)} a la caja.`
          : ' El turno donde se pagó ya está cerrado: la caja no se ajustó.';
      }
      onDeleted(msg, res.products);
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <LargeModal
      open
      title={`Eliminar compra ${purchase.invoice_number ? `#${purchase.invoice_number}` : '(Sin número)'}`}
      subtitle={`Fecha ${purchase.invoice_date} · Total ${formatMoney(purchase.total)}`}
      onClose={() => !busy && onClose()}
      maxWidth="max-w-3xl"
      footer={
        <>
          <button type="button" className="btn text-sm font-semibold" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-danger text-sm font-bold"
            onClick={() => void handleDelete()}
            disabled={busy}
          >
            <Trash2 size={15} /> {busy ? 'Eliminando...' : 'Eliminar compra'}
          </button>
        </>
      }
    >
      <div className="flex items-start gap-2 text-sm font-semibold" style={{ color: 'var(--warn-ink)' }}>
        <AlertTriangle size={16} className="mt-0.5 shrink-0" />
        <span>
          Esta acción no se puede deshacer. Los productos se descontarán del stock; los que se crearon con esta compra
          quedarán en 0. El stock nunca queda negativo y todo queda registrado en el kardex y la auditoría.
        </span>
      </div>
      {purchase.paid_from_register && (
        <p className="text-sm font-semibold">
          Esta compra se pagó desde caja: si ese turno sigue abierto, los {formatMoney(purchase.total)} vuelven a la caja como
          depósito. Si el turno ya cerró, la caja no se modifica.
        </p>
      )}

      <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
        <table className="data-table">
          <thead>
            <tr className="text-left">
              <th>Producto</th>
              <th className="text-right">Comprado</th>
              <th className="text-right">Stock actual</th>
              <th className="text-right">Stock después (aprox.)</th>
            </tr>
          </thead>
          <tbody>
            {[...grouped.entries()].map(([pid, qty]) => {
              const prod = productMap.get(pid);
              const after = prod ? Math.max(round3(prod.stock - qty), Math.min(prod.stock, 0)) : 0;
              return (
                <tr key={pid}>
                  <td className="font-semibold">{prod?.name ?? pid}</td>
                  <td className="text-right tabular-nums">{formatQty(qty)}</td>
                  <td className="text-right tabular-nums">{prod ? formatQty(prod.stock) : '—'}</td>
                  <td
                    className="text-right font-bold tabular-nums"
                    style={{ color: prod && prod.stock - qty < 0 ? 'var(--danger-ink)' : undefined }}
                  >
                    {formatQty(after)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div>
        <label className="mb-1 block text-sm font-bold">Motivo de la eliminación *</label>
        <textarea
          className="field-input text-sm"
          rows={2}
          placeholder="Ej. Compra registrada dos veces"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          autoFocus
        />
      </div>
      {error && (
        <div className="rounded-xl border px-3 py-2 text-sm font-bold" style={{ borderColor: 'var(--danger-border)', backgroundColor: 'var(--danger-bg)', color: 'var(--danger-ink)' }}>
          {error}
        </div>
      )}
    </LargeModal>
  );
}
