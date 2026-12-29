import { useEffect, useState } from 'react';
import { CheckCircle2, DollarSign } from 'lucide-react';
import { LargeModal } from '@/components/ui/LargeModal';
import { formatCost, formatMoney, round2, round6 } from '@/lib/money';
import { costFromTaxed, costWithTax as withTax, suggestPriceFromMargin } from '@/lib/pricing';
import { updateProductPricing } from '@/services/posBackend';
import type { ProductRow } from '@/types/database';

interface PriceEditModalProps {
  product: ProductRow | null;
  /** IVA del precio de compra (%). */
  purchaseTaxRate: number;
  canEditCost: boolean;
  onClose: () => void;
  onSaved: (message: string) => void | Promise<void>;
  onError: (message: string) => void;
}

const round4 = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 10000) / 10000;

/** Edición rápida de precios: compra (sin y con IVA), margen y venta. El margen es sobre la compra con IVA. */
export function PriceEditModal({ product, purchaseTaxRate, canEditCost, onClose, onSaved, onError }: PriceEditModalProps) {
  const [cost, setCost] = useState(0);
  const [price, setPrice] = useState(0);
  const [marginInput, setMarginInput] = useState('0');
  const [saving, setSaving] = useState(false);

  const taxFactor = 1 + purchaseTaxRate / 100;
  const costWithTax = withTax(cost, purchaseTaxRate);
  const marginOf = (c: number, p: number) => (p > 0 ? round2(((p - c * taxFactor) / p) * 100) : 0);

  useEffect(() => {
    if (!product) return;
    setCost(product.cost);
    setPrice(product.price);
    setMarginInput(String(marginOf(product.cost, product.price)));
    setSaving(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product]);

  if (!product) return null;

  const handleCost = (next: number) => {
    const c = Math.max(0, round6(next));
    setCost(c);
    setMarginInput(String(marginOf(c, price)));
  };

  const handlePrice = (next: number) => {
    const p = Math.max(0, round2(next));
    setPrice(p);
    setMarginInput(String(marginOf(cost, p)));
  };

  const handleMargin = (raw: string) => {
    setMarginInput(raw);
    const m = Number(raw);
    if (Number.isFinite(m) && m < 99.5 && costWithTax > 0) setPrice(suggestPriceFromMargin(costWithTax, m));
  };

  const margin = marginOf(cost, price);
  const profit = round2(price - costWithTax);
  const changed = round2(price) !== round2(product.price) || round6(cost) !== round6(product.cost);

  const save = async () => {
    setSaving(true);
    try {
      await updateProductPricing(product.id, {
        price,
        cost: canEditCost && round6(cost) !== round6(product.cost) ? cost : undefined,
      });
      await onSaved(`Precio de "${product.name}" actualizado a ${formatMoney(price)}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  };

  const tone = margin >= 0 ? 'ok' : 'danger';

  return (
    <LargeModal
      open
      title={
        <span className="inline-flex items-center gap-2">
          <DollarSign size={22} /> Editar precio
        </span>
      }
      subtitle={`${product.name}${product.sku ? ` · ${product.sku}` : ''}`}
      onClose={() => {
        if (!saving) onClose();
      }}
      maxWidth="max-w-3xl"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancelar
          </button>
          <button type="button" className="btn btn-charge" onClick={() => void save()} disabled={saving || !changed}>
            <CheckCircle2 size={16} /> {saving ? 'Guardando...' : 'Guardar precio'}
          </button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-sm font-bold">Precio de compra (sin IVA)</label>
          <input
            type="number"
            min={0}
            step="any"
            className="field-input text-right text-base font-semibold tabular-nums"
            value={round4(cost)}
            disabled={!canEditCost}
            onChange={(e) => handleCost(Number(e.target.value) || 0)}
          />
        </div>
        <div>
          <label className="mb-1 block text-sm font-bold">Precio de compra con IVA ({purchaseTaxRate}%)</label>
          <input
            type="number"
            min={0}
            step="any"
            className="field-input text-right text-base font-semibold tabular-nums"
            value={costWithTax}
            disabled={!canEditCost}
            onChange={(e) => handleCost(costFromTaxed(Number(e.target.value), purchaseTaxRate))}
          />
        </div>
        <div>
          <label className="mb-1 block text-sm font-bold">Margen de ganancia (%)</label>
          <input
            type="number"
            step="0.1"
            className="field-input text-right text-base font-bold tabular-nums"
            style={{
              color: `var(--${tone}-ink)`,
              backgroundColor: `var(--${tone}-bg)`,
              borderColor: `var(--${tone}-border)`,
            }}
            value={marginInput}
            onChange={(e) => handleMargin(e.target.value)}
          />
          <div className="mt-1 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
            Calculado sobre el precio de compra con IVA
          </div>
        </div>
        <div>
          <label className="mb-1 block text-sm font-bold">Precio de venta</label>
          <input
            type="number"
            min={0}
            step="0.01"
            autoFocus
            className="field-input text-right text-lg font-bold tabular-nums"
            value={price}
            onChange={(e) => handlePrice(Number(e.target.value) || 0)}
          />
          <div className="mt-1 text-xs font-bold tabular-nums" style={{ color: `var(--${tone}-ink)` }}>
            Ganancia por unidad: {formatMoney(profit)}
          </div>
        </div>
      </div>

      <div
        className="grid gap-2 rounded-xl border p-3 text-sm font-semibold tabular-nums sm:grid-cols-3"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
      >
        <div>
          <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Precio actual
          </div>
          {product.price > 0 ? formatMoney(product.price) : 'Sin precio'}
        </div>
        <div>
          <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Compra actual con IVA
          </div>
          {formatCost(withTax(product.cost, purchaseTaxRate))}
        </div>
        <div>
          <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Margen actual
          </div>
          {marginOf(product.cost, product.price)}%
        </div>
      </div>
      {!canEditCost && (
        <p className="text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
          Su perfil no puede modificar el precio de compra; solo el margen y el precio de venta.
        </p>
      )}
    </LargeModal>
  );
}
