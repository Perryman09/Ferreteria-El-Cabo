import { useEffect } from 'react';
import { Barcode, MapPin, Plus, ShoppingCart, X } from 'lucide-react';
import { formatMoney, formatQty } from '@/lib/money';
import { computeMarginFromPrice } from '@/lib/pricing';
import type { BarcodeHit } from '@/lib/search';

interface GlobalScannerModalProps {
  scannedCode: string | null;
  hit: BarcodeHit | null;
  canCreateProduct: boolean;
  onClose: () => void;
  onSell: (hit: BarcodeHit) => void;
  onCreateNew: (barcode: string) => void;
}

export function GlobalScannerModal({
  scannedCode,
  hit,
  canCreateProduct,
  onClose,
  onSell,
  onCreateNew,
}: GlobalScannerModalProps) {
  useEffect(() => {
    if (!scannedCode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [scannedCode, onClose]);

  if (!scannedCode) return null;

  const product = hit?.item.product;
  const pres = hit?.presentation;
  const unitPrice = pres ? pres.price : (product?.price ?? 0);
  const pricing = product
    ? computeMarginFromPrice(product.cost, unitPrice, product.is_taxable, product.tax_rate)
    : null;
  const locationParts = [
    product?.aisle ? `Pasillo ${product.aisle}` : null,
    product?.shelf ? `Estante ${product.shelf}` : null,
    product?.bin ? `Gaveta ${product.bin}` : null,
  ].filter(Boolean);

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(15, 15, 15, 0.65)' }}
      role="dialog"
      aria-modal="true"
      aria-label="Lectura de código de barras 3nStar"
    >
      <div
        className="w-full max-w-lg rounded border p-4"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="mb-3 flex items-center justify-between border-b pb-2" style={{ borderColor: 'var(--divider)' }}>
          <div className="flex items-center gap-2">
            <Barcode size={18} />
            <div>
              <h2 className="text-base font-bold">Lectura de escáner 3nStar</h2>
              <p className="text-xs font-mono" style={{ color: 'var(--ink-muted)' }}>
                Código: {scannedCode}
              </p>
            </div>
          </div>
          <button type="button" className="btn" onClick={onClose} aria-label="Cerrar lectura">
            <X size={16} />
          </button>
        </div>

        {hit && product && pricing ? (
          <div className="space-y-3">
            <div>
              <div className="text-lg font-bold">
                {product.name}
                {pres ? ` (${pres.name})` : ''}
              </div>
              <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                {[hit.item.brandName, hit.item.categoryName, hit.item.subcategoryName].filter(Boolean).join(' · ') ||
                  'Sin clasificación'}
              </div>
            </div>

            <div
              className="grid grid-cols-2 gap-3 rounded border p-3"
              style={{ backgroundColor: 'var(--surface-muted)', borderColor: 'var(--divider)' }}
            >
              <div>
                <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  Precio público {product.is_taxable ? `(IVA ${product.tax_rate}% incl.)` : '(Exento)'}
                </div>
                <div className="text-lg font-bold">{formatMoney(pricing.finalPrice)}</div>
                <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  Sin IVA: {formatMoney(unitPrice)}
                </div>
              </div>
              <div>
                <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  Existencia disponible
                </div>
                <div className="text-lg font-bold">
                  {product.is_kit ? 'Kit / Combo' : `${formatQty(product.stock)} ${hit.item.unitAbbr ?? 'und'}`}
                </div>
                {locationParts.length > 0 && (
                  <div className="mt-0.5 flex items-center gap-1 text-xs" style={{ color: 'var(--ink-muted)' }}>
                    <MapPin size={12} />
                    {locationParts.join(' · ')}
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button type="button" className="btn" onClick={onClose}>
                Cerrar
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!product.is_kit && product.stock <= 0}
                onClick={() => onSell(hit)}
              >
                <ShoppingCart size={16} />
                Vender producto
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm">
              El código <strong className="font-mono">{scannedCode}</strong> no está registrado en el catálogo.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button type="button" className="btn" onClick={onClose}>
                Cerrar
              </button>
              {canCreateProduct ? (
                <button type="button" className="btn btn-primary" onClick={() => onCreateNew(scannedCode)}>
                  <Plus size={16} />
                  Agregar producto con este código
                </button>
              ) : (
                <span className="text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                  Solicite a un usuario autorizado registrar el artículo.
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
