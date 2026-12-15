import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, Download, FileSpreadsheet, FileText, MessageCircle, Plus, ShoppingCart, Trash2 } from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { useApp } from '@/context/AppContext';
import { exportToPdf } from '@/lib/exportUtils';
import { formatMoney, formatQty, round2 } from '@/lib/money';
import { priceCartLine } from '@/lib/pricing';
import { createQuote, fetchQuotes } from '@/services/posBackend';
import type { QuoteItemRow, QuoteRow } from '@/types/database';

type QuoteFilterTab = 'all' | 'open' | 'converted';

interface DraftQuoteLine {
  id: string;
  productId: string;
  presentationId: string | null;
  description: string;
  quantity: number;
  factor: number;
  unitPrice: number;
  taxRate: number;
  isTaxable: boolean;
}

export function QuotesPage() {
  const { ctx, customers, searchIndex, loadQuoteIntoCart, notify } = useApp();
  const navigate = useNavigate();

  const [quotes, setQuotes] = useState<QuoteRow[]>([]);
  const [quoteItems, setQuoteItems] = useState<QuoteItemRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterTab, setFilterTab] = useState<QuoteFilterTab>('all');

  const [creating, setCreating] = useState(false);
  const [customerId, setCustomerId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [validDays, setValidDays] = useState(15);
  const [notes, setNotes] = useState('');
  const [searchQ, setSearchQ] = useState('');
  const [lines, setLines] = useState<DraftQuoteLine[]>([]);
  const [busy, setBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchQuotes();
      setQuotes(res.quotes);
      setQuoteItems(res.items);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const searchHits = useMemo(
    () => (searchQ.trim() ? searchIndex.search(searchQ, 8).results : []),
    [searchIndex, searchQ],
  );

  const filteredQuotes = useMemo(() => {
    if (filterTab === 'open') return quotes.filter((q) => q.status === 'open');
    if (filterTab === 'converted') return quotes.filter((q) => q.status === 'converted');
    return quotes;
  }, [quotes, filterTab]);

  const quoteStats = useMemo(() => {
    const openQuotes = quotes.filter((q) => q.status === 'open');
    const convertedQuotes = quotes.filter((q) => q.status === 'converted');
    const openAmount = openQuotes.reduce((acc, q) => acc + q.total, 0);
    const totalQuoted = quotes.reduce((acc, q) => acc + q.total, 0);
    const convRate = quotes.length > 0 ? (convertedQuotes.length / quotes.length) * 100 : 0;
    return {
      openCount: openQuotes.length,
      openAmount,
      convertedCount: convertedQuotes.length,
      totalQuoted,
      convRate,
    };
  }, [quotes]);

  if (!ctx) return null;

  const addDraftProduct = (productId: string) => {
    const item = searchIndex.getById(productId);
    if (!item) return;
    const p = item.product;
    setLines((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        productId: p.id,
        presentationId: null,
        description: p.name,
        quantity: 1,
        factor: 1,
        unitPrice: p.price,
        taxRate: p.tax_rate,
        isTaxable: p.is_taxable,
      },
    ]);
    setSearchQ('');
  };

  const handleSaveQuote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lines.length === 0) {
      notify('Agregue al menos un artículo a la proforma.', 'warn');
      return;
    }
    setBusy(true);
    try {
      const cust = customers.find((c) => c.id === customerId);
      const mapped = lines.map((l) => {
        const calc = priceCartLine({
          quantity: l.quantity,
          factor: l.factor,
          unitPrice: l.unitPrice,
          discountAmount: 0,
          isTaxable: l.isTaxable,
          taxRate: l.taxRate,
          unitCostBase: 0,
        });
        return {
          product_id: l.productId,
          presentation_id: l.presentationId,
          description: l.description,
          quantity: l.quantity,
          factor: l.factor,
          unit_price: l.unitPrice,
          discount: 0,
          tax_rate: calc.taxRate,
          tax_amount: calc.taxAmount,
          subtotal: calc.subtotal,
          total: calc.total,
        };
      });

      const { quote } = await createQuote({
        branch_id: ctx.branch.id,
        customer_id: customerId || null,
        customer_name: cust?.name ?? (customerName.trim() || 'Consumidor final'),
        valid_days: validDays,
        notes: notes.trim(),
        items: mapped,
      });

      setCreating(false);
      setLines([]);
      setCustomerId('');
      setCustomerName('');
      setNotes('');
      await loadData();
      notify(`Cotización #${quote.folio} emitida sin descontar stock.`, 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleExportPdf = (q: QuoteRow) => {
    const items = quoteItems.filter((i) => i.quote_id === q.id);
    exportToPdf({
      filename: `cotizacion-${String(q.folio).padStart(5, '0')}`,
      title: `Cotización / Proforma #${String(q.folio).padStart(5, '0')}`,
      subtitle: `Cliente: ${q.customer_name ?? 'Consumidor final'} · Vigente hasta: ${q.valid_until}`,
      columns: [
        { header: 'Descripción', value: (r) => r.description },
        { header: 'Cantidad', value: (r) => formatQty(r.quantity) },
        { header: 'Precio Unit.', value: (r) => formatMoney(r.unit_price) },
        { header: 'IVA', value: (r) => formatMoney(r.tax_amount) },
        { header: 'Total', value: (r) => formatMoney(r.total) },
      ],
      rows: items,
      footerNote: `Subtotal: ${formatMoney(q.subtotal - q.discount_total)} | IVA: ${formatMoney(q.tax_total)} | TOTAL: ${formatMoney(q.total)}. Precios sujetos a vigencia (${q.valid_days} días). No reserva ni descuenta inventario.`,
    });
  };

  const handleShareWhatsApp = (q: QuoteRow) => {
    const items = quoteItems.filter((i) => i.quote_id === q.id);
    const cust = q.customer_id ? customers.find((c) => c.id === q.customer_id) : undefined;
    const phone = (cust?.phone ?? '').replace(/\D/g, '');
    const textLines = [
      `*FERRETERÍA EL CABO*`,
      `Cotización #${String(q.folio).padStart(5, '0')}`,
      `Cliente: ${q.customer_name ?? 'Consumidor final'}`,
      `Vigente hasta: ${q.valid_until}`,
      ``,
      ...items.map((it) => `- ${formatQty(it.quantity)} x ${it.description}: ${formatMoney(it.total)}`),
      ``,
      `*TOTAL: ${formatMoney(q.total)}*`,
    ];
    const encoded = encodeURIComponent(textLines.join('\n'));
    const url = phone ? `https://wa.me/${phone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleConvertToSale = (q: QuoteRow) => {
    const items = quoteItems.filter((i) => i.quote_id === q.id);
    loadQuoteIntoCart(q, items);
    notify(`Cotización #${q.folio} cargada en el Punto de Venta.`, 'info');
    navigate('/pos');
  };

  const today = new Date().toISOString().slice(0, 10);

  return (
    <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Cotizaciones y Proformas</h1>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
            Vigencia en días sin descontar inventario · Exportables a PDF o WhatsApp · Convertibles a venta en un clic
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PillTabs
            layoutId="quotes-filter-tabs"
            size="sm"
            value={filterTab}
            onChange={setFilterTab}
            options={[
              { value: 'all', label: 'Todas', count: quotes.length },
              { value: 'open', label: 'Vigentes', count: quoteStats.openCount },
              { value: 'converted', label: 'Facturadas', count: quoteStats.convertedCount },
            ]}
          />
          <button type="button" className="btn btn-primary text-xs" onClick={() => setCreating((v) => !v)}>
            <Plus size={15} /> {creating ? 'Cerrar editor' : 'Nueva cotización'}
          </button>
        </div>
      </div>

      {/* Franja ejecutiva Bento de 3 tarjetas */}
      <div className="grid gap-3.5 sm:grid-cols-3">
        <BentoCard hero className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium" style={{ color: 'var(--hero-muted)' }}>
              Pipeline en proformas abiertas
            </span>
            <FileText size={15} style={{ color: 'var(--hero-muted)' }} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={quoteStats.openAmount} format="currency" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--hero-muted)' }}>
            {quoteStats.openCount} cotización(es) listas para convertir a venta
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Proformas convertidas a factura</span>
            <CheckCircle2 size={15} />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold tracking-tight">
              <AnimatedCounter value={quoteStats.convertedCount} format="integer" />
            </span>
            <span className="status-pill font-semibold tabular-nums">
              {quoteStats.convRate.toFixed(1)}% cierre
            </span>
          </div>
          <div className="mt-2.5">
            <div
              className="h-1.5 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--surface-muted)' }}
            >
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${Math.min(100, quoteStats.convRate)}%`,
                  backgroundColor: 'var(--brand-emerald)',
                }}
              />
            </div>
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ink-muted)' }}>
            <span>Volumen total cotizado</span>
            <FileSpreadsheet size={15} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={quoteStats.totalQuoted} format="currency" />
          </div>
          <div className="mt-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            Sin bloqueo ni descuento previo de stock (RF-35)
          </div>
        </BentoCard>
      </div>

      {creating && (
        <BentoCard largeRadius className="p-5">
          <form onSubmit={handleSaveQuote} className="space-y-4">
            <h2 className="text-base font-semibold">Emitir proforma formal</h2>
            <div className="grid gap-3 sm:grid-cols-4">
              <div>
                <label className="mb-1 block text-xs font-semibold">Cliente registrado</label>
                <select
                  className="field-input text-xs"
                  value={customerId}
                  onChange={(e) => {
                    setCustomerId(e.target.value);
                    const c = customers.find((x) => x.id === e.target.value);
                    if (c) setCustomerName(c.name);
                  }}
                >
                  <option value="">Cliente ocasional...</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Atención a (nombre)</label>
                <input
                  className="field-input text-xs"
                  placeholder="Nombre del solicitante"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Vigencia (días)</label>
                <input
                  type="number"
                  min={1}
                  max={90}
                  className="field-input text-xs tabular-nums"
                  value={validDays}
                  onChange={(e) => setValidDays(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Notas / Obra</label>
                <input
                  className="field-input text-xs"
                  placeholder="Ej. Entrega en mostrador"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
            </div>

            <div>
              <input
                className="field-input text-xs"
                placeholder="Buscar artículo en catálogo para agregar a la proforma..."
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
              />
              {searchHits.length > 0 && (
                <div
                  className="mt-1.5 flex flex-wrap gap-1.5 rounded-xl border p-2.5"
                  style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}
                >
                  {searchHits.map((h) => (
                    <button
                      key={h.product.id}
                      type="button"
                      className="btn min-h-0 px-2.5 py-1 text-xs tabular-nums"
                      onClick={() => addDraftProduct(h.product.id)}
                    >
                      + {h.product.name} ({formatMoney(h.product.price)})
                    </button>
                  ))}
                </div>
              )}
            </div>

            {lines.length > 0 && (
              <div className="overflow-hidden rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Descripción</th>
                      <th className="text-right">Cantidad</th>
                      <th className="text-right">P. Unit. s/IVA</th>
                      <th className="text-right">Total c/IVA</th>
                      <th className="w-10" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l, idx) => {
                      const sub = round2(l.quantity * l.unitPrice);
                      const tax = l.isTaxable ? round2((sub * l.taxRate) / 100) : 0;
                      return (
                        <tr key={l.id}>
                          <td className="font-semibold">{l.description}</td>
                          <td className="text-right">
                            <input
                              type="number"
                              min={0.001}
                              step="0.001"
                              className="field-input ml-auto h-8 w-24 text-right text-xs tabular-nums"
                              value={l.quantity}
                              onChange={(e) => {
                                const copy = [...lines];
                                copy[idx] = { ...l, quantity: Number(e.target.value) };
                                setLines(copy);
                              }}
                            />
                          </td>
                          <td className="text-right">
                            <input
                              type="number"
                              min={0}
                              step="0.01"
                              className="field-input ml-auto h-8 w-28 text-right text-xs tabular-nums"
                              value={l.unitPrice}
                              onChange={(e) => {
                                const copy = [...lines];
                                copy[idx] = { ...l, unitPrice: Number(e.target.value) };
                                setLines(copy);
                              }}
                            />
                          </td>
                          <td className="text-right font-bold tabular-nums">{formatMoney(sub + tax)}</td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-danger min-h-0 px-2 py-1"
                              onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                              aria-label="Quitar ítem"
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
            )}

            <div className="flex justify-end gap-2">
              <button type="button" className="btn text-xs" onClick={() => setCreating(false)}>
                Cancelar
              </button>
              <button type="submit" disabled={busy} className="btn btn-primary text-xs">
                {busy ? 'Guardando...' : 'Guardar cotización'}
              </button>
            </div>
          </form>
        </BentoCard>
      )}

      {loading ? (
        <BentoCard largeRadius className="p-8 text-center text-xs">
          <span style={{ color: 'var(--ink-muted)' }}>Cargando cotizaciones...</span>
        </BentoCard>
      ) : filteredQuotes.length === 0 ? (
        <BentoCard largeRadius className="p-8 text-center text-xs">
          <span style={{ color: 'var(--ink-muted)' }}>
            No hay cotizaciones en esta vista. Puede crearlas desde aquí o directamente desde el carrito del Punto de Venta.
          </span>
        </BentoCard>
      ) : (
        <BentoCard largeRadius className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr className="text-left">
                  <th>Folio</th>
                  <th>Cliente</th>
                  <th>Emitida</th>
                  <th>Vigencia</th>
                  <th>Estado</th>
                  <th className="text-right">Total</th>
                  <th className="text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {filteredQuotes.map((q) => {
                  const expired = q.status === 'open' && q.valid_until < today;
                  return (
                    <tr key={q.id}>
                      <td className="font-bold tabular-nums">#{String(q.folio).padStart(5, '0')}</td>
                      <td className="font-medium">{q.customer_name ?? 'Consumidor final'}</td>
                      <td className="tabular-nums">{new Date(q.created_at).toLocaleDateString('es-NI')}</td>
                      <td className="tabular-nums">{q.valid_until}</td>
                      <td>
                        <span
                          className="inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                          style={{
                            backgroundColor:
                              q.status === 'converted'
                                ? 'var(--ok-bg)'
                                : expired
                                  ? 'var(--warn-bg)'
                                  : 'var(--surface-muted)',
                            borderColor:
                              q.status === 'converted'
                                ? 'var(--ok-border)'
                                : expired
                                  ? 'var(--warn-border)'
                                  : 'var(--border)',
                            color:
                              q.status === 'converted'
                                ? 'var(--ok-ink)'
                                : expired
                                  ? 'var(--warn-ink)'
                                  : 'var(--ink)',
                          }}
                        >
                          {q.status === 'converted' ? 'Facturada' : expired ? 'Vencida' : 'Vigente'}
                        </span>
                      </td>
                      <td className="text-right font-bold tabular-nums">{formatMoney(q.total)}</td>
                      <td className="text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            className="btn min-h-0 px-2.5 py-1 text-xs"
                            onClick={() => handleExportPdf(q)}
                          >
                            <Download size={13} /> PDF
                          </button>
                          <button
                            type="button"
                            className="btn min-h-0 px-2.5 py-1 text-xs"
                            onClick={() => handleShareWhatsApp(q)}
                          >
                            <MessageCircle size={13} /> WhatsApp
                          </button>
                          {q.status === 'open' && (
                            <button
                              type="button"
                              className="btn btn-primary min-h-0 px-2.5 py-1 text-xs"
                              onClick={() => handleConvertToSale(q)}
                            >
                              <ShoppingCart size={13} /> Convertir a venta
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </BentoCard>
      )}
    </BentoGrid>
  );
}
