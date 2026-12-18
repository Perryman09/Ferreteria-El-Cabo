import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import type { CatalogBundle } from '@/types/domain';
import { looseBarcodeKey } from '@/lib/search';

/** Dueño de un código de barras ya registrado (producto y, si aplica, presentación). */
export interface BarcodeOwner {
  code: string;
  productId: string | null;
  productName: string;
  sku: string | null;
  /** Presentación / unidad alterna que tiene el código (si no es el código principal). */
  presentationName?: string | null;
  /** Conflicto dentro del mismo documento (otra fila u otra presentación del formulario). */
  localLabel?: string | null;
  /** El dueño del código está desactivado (no se ve en las listas, pero conserva su código). */
  inactive?: boolean;
}

const norm = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
/** Igualdad de códigos: exacta o, si son numéricos, ignorando ceros a la izquierda. */
const sameCode = (a: string | null | undefined, b: string): boolean => {
  if (!a) return false;
  if (norm(a) === norm(b)) return true;
  const la = looseBarcodeKey(a);
  return la !== null && la === looseBarcodeKey(b);
};

/**
 * Busca en el catálogo cargado (funciona en Modo Local) qué producto ya usa el código:
 * código principal del producto o código de una presentación. `excludeProductId` omite el propio
 * producto al editar.
 */
export function findBarcodeOwner(
  catalog: CatalogBundle,
  code: string,
  excludeProductId?: string | null,
): BarcodeOwner | null {
  const c = norm(code);
  if (!c) return null;
  const prod = catalog.products.find((p) => p.id !== excludeProductId && sameCode(p.barcode, c));
  if (prod) return { code: code.trim(), productId: prod.id, productName: prod.name, sku: prod.sku ?? null, inactive: !prod.active };
  const pres = catalog.presentations.find((p) => p.product_id !== excludeProductId && sameCode(p.barcode, c));
  if (pres) {
    const owner = catalog.products.find((p) => p.id === pres.product_id);
    return {
      code: code.trim(),
      productId: pres.product_id,
      productName: owner?.name ?? 'Producto',
      sku: owner?.sku ?? null,
      presentationName: pres.name,
      inactive: owner ? !owner.active : false,
    };
  }
  return null;
}

/**
 * Confirmación en el servidor (si hay conexión) para detectar códigos registrados después de la
 * última carga del catálogo. Ante cualquier fallo de red devuelve null y se usa solo el catálogo local.
 */
export async function findBarcodeOwnerRemote(
  branchId: string,
  code: string,
  excludeProductId?: string | null,
): Promise<BarcodeOwner | null> {
  const c = code.trim();
  if (!c || (typeof navigator !== 'undefined' && navigator.onLine === false)) return null;
  try {
    const { data: prods } = await supabase
      .from('products')
      .select('id, name, sku, active')
      .eq('branch_id', branchId)
      .eq('barcode', c)
      .limit(3);
    const prod = (prods ?? []).find((p) => p.id !== excludeProductId);
    if (prod) return { code: c, productId: prod.id, productName: prod.name, sku: prod.sku ?? null, inactive: !prod.active };

    const { data: pres } = await supabase
      .from('product_presentations')
      .select('product_id, name')
      .eq('barcode', c)
      .limit(3);
    const hit = (pres ?? []).find((p) => p.product_id !== excludeProductId);
    if (hit) {
      const { data: owner } = await supabase
        .from('products')
        .select('id, name, sku, branch_id, active')
        .eq('id', hit.product_id)
        .maybeSingle();
      if (owner && owner.branch_id === branchId) {
        return { code: c, productId: owner.id, productName: owner.name, sku: owner.sku ?? null, presentationName: hit.name, inactive: !owner.active };
      }
    }
  } catch {
    /* sin conexión: se confía en el catálogo local */
  }
  return null;
}

/** Texto legible del conflicto, también para errores 23505 del servidor. */
export function barcodeOwnerMessage(owner: BarcodeOwner): string {
  if (owner.localLabel) return `El código de barras ${owner.code} ya se usa en ${owner.localLabel}.`;
  const pres = owner.presentationName ? ` (presentación «${owner.presentationName}»)` : '';
  const sku = owner.sku ? ` · SKU ${owner.sku}` : '';
  return `El código de barras ${owner.code} ya está asociado al producto${owner.inactive ? ' DESACTIVADO' : ''}: ${owner.productName}${pres}${sku}.${
    owner.inactive ? ' Para reactivarlo, escanee o escriba ese código en Productos.' : ''
  }`;
}

interface BarcodeInUseDialogProps {
  owner: BarcodeOwner | null;
  /** Limpia el campo y vuelve a enfocarlo. */
  onChangeCode: () => void;
  /** Opcional: vincular la línea al producto que ya tiene el código. */
  onLink?: () => void;
  onClose: () => void;
}

/** Modal de advertencia: código de barras ya registrado. */
export function BarcodeInUseDialog({ owner, onChangeCode, onLink, onClose }: BarcodeInUseDialogProps) {
  useEffect(() => {
    if (!owner) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [owner, onClose]);

  if (!owner) return null;

  return createPortal(
    <div
      className="no-print modal-backdrop fixed inset-0 z-[80] flex items-center justify-center p-3"
      role="alertdialog"
      aria-modal="true"
      aria-label="Código de barras ya registrado"
    >
      <div className="modal-panel w-full max-w-md p-5">
        <div className="flex items-start gap-3">
          <AlertTriangle size={26} className="mt-0.5 shrink-0" style={{ color: 'var(--warn-ink, #b45309)' }} />
          <div>
            <h2 className="text-lg font-bold">Código de barras ya registrado</h2>
            <p className="mt-2 text-base font-semibold">{barcodeOwnerMessage(owner)}</p>
            <p className="mt-1 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
              Un mismo código no puede pertenecer a dos productos. Use otro código
              {onLink && owner.productId && !owner.inactive ? ' o vincule esta línea a ese producto' : ''}.
            </p>
          </div>
        </div>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          {onLink && owner.productId && !owner.inactive && (
            <button type="button" className="btn font-semibold" onClick={onLink}>
              Vincular a ese producto
            </button>
          )}
          <button type="button" className="btn btn-primary font-semibold" onClick={onChangeCode} autoFocus>
            Cambiar código
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
