import { Award, Boxes, FolderTree, MapPin, Ruler } from 'lucide-react';
import { formatMoney, formatQty } from '@/lib/money';
import type { ProductSearchIndex } from '@/lib/search';

/**
 * Resultados de búsqueda de productos en Cotizaciones, con la misma presentación que el Punto de Venta.
 * A diferencia de la venta, un producto agotado sí se puede cotizar.
 */
export function QuoteProductResults({
  query,
  results,
  onAdd,
}: {
  query: string;
  results: ReturnType<ProductSearchIndex['search']>;
  onAdd: (productId: string, presentationId: string | null) => void;
}) {
  return (
    <div className="bento-card max-h-80 overflow-y-auto p-2.5">
      {results.results.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-3 text-xs">
          <span style={{ color: 'var(--ink-muted)' }}>
            Sin resultados para <strong style={{ color: 'var(--ink)' }}>"{query}"</strong>
          </span>
        </div>
      ) : (
        <div className="space-y-1.5">
          {results.results.slice(0, 12).map((item) => {
            const p = item.product;
            const outOfStock = !p.is_kit && p.stock <= 0;

            const handleSelectRow = () => onAdd(p.id, null);

            return (
              <div
                key={p.id}
                role="button"
                tabIndex={0}
                onClick={handleSelectRow}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return; // el botón de una presentación maneja su propia tecla
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleSelectRow();
                  }
                }}
                className="flex cursor-pointer flex-wrap items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-xs transition-all hover:shadow-sm"
                style={{
                  borderColor: 'var(--border)',
                  backgroundColor: 'var(--surface)',
                }}
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold leading-snug" style={{ color: 'var(--ink)' }}>
                      {p.name}
                    </span>
                    {p.sku && (
                      <span
                        className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold"
                        style={{ backgroundColor: 'var(--surface-muted)', color: 'var(--ink-muted)' }}
                      >
                        {p.sku}
                      </span>
                    )}
                  </div>

                  {/* Categoría, Marca y Unidad con un mismo color; el stock va en un indicador aparte */}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <span className="inline-flex items-center gap-1 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                      <FolderTree size={12} /> {item.categoryName ?? 'General'}
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                      <Award size={12} /> {item.brandName ?? 'Genérica'}
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                      <Ruler size={12} /> {item.unitName ?? item.unitAbbr ?? 'Unidad'}
                    </span>
                    {!p.is_kit && (
                      <span
                        className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-extrabold tabular-nums"
                        style={{
                          backgroundColor: outOfStock ? 'var(--danger-bg)' : p.stock <= p.min_stock ? 'var(--warn-bg)' : 'var(--ok-bg)',
                          borderColor: outOfStock ? 'var(--danger-border)' : p.stock <= p.min_stock ? 'var(--warn-border)' : 'var(--ok-border)',
                          color: outOfStock ? 'var(--danger-ink)' : p.stock <= p.min_stock ? 'var(--warn-ink)' : 'var(--ok-ink)',
                        }}
                      >
                        <Boxes size={12} />
                        {outOfStock ? 'Agotado' : `Stock: ${formatQty(p.stock)} ${item.unitAbbr ?? 'und'}`}
                      </span>
                    )}

                    {p.aisle && (
                      <span
                        className="inline-flex items-center gap-1 text-[11px] font-semibold"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        <MapPin size={11} /> Pasillo {p.aisle}
                        {p.shelf ? `-${p.shelf}` : ''}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="text-right tabular-nums">
                    <div className="text-base font-extrabold" style={{ color: 'var(--ink)' }}>
                      {formatMoney(p.price)}
                    </div>
                    <div className="text-xs font-semibold" style={{ color: 'var(--ok-ink)' }}>
                      Clic para agregar ({item.unitAbbr ?? 'Base'})
                    </div>
                  </div>

                  {item.presentations.map((pr) => {
                    return (
                      <button
                        key={pr.id}
                        type="button"
                        className="btn min-h-0 px-2.5 py-1.5 text-xs font-bold tabular-nums"
                        onClick={(e) => {
                          e.stopPropagation();
                          onAdd(p.id, pr.id);
                        }}
                      >
                        +{pr.name} · {formatMoney(pr.price)}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {(results.similar.length > 0 || results.complements.length > 0) && (
        <div
          className="mt-2.5 grid gap-2 border-t pt-2.5 text-xs sm:grid-cols-2"
          style={{ borderColor: 'var(--divider)' }}
        >
          {results.similar.length > 0 && (
            <div>
              <div className="mb-1.5 text-[11px] font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Equivalentes disponibles
              </div>
              <div className="flex flex-wrap gap-1">
                {results.similar.map((s) => (
                  <button
                    key={s.product.id}
                    type="button"
                    className="btn min-h-0 px-2.5 py-1 text-xs"
                    onClick={() => {
                      onAdd(s.product.id, null);
                    }}
                  >
                    + {s.product.name} ({formatMoney(s.product.price)})
                  </button>
                ))}
              </div>
            </div>
          )}
          {results.complements.length > 0 && (
            <div>
              <div className="mb-1.5 text-[11px] font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Complementarios frecuentes
              </div>
              <div className="flex flex-wrap gap-1">
                {results.complements.map((c) => (
                  <button
                    key={c.product.id}
                    type="button"
                    className="btn min-h-0 px-2.5 py-1 text-xs"
                    onClick={() => {
                      onAdd(c.product.id, null);
                    }}
                  >
                    + {c.product.name} ({formatMoney(c.product.price)})
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
