import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Ban,
  CheckCircle2,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  MessageCircle,
  Pencil,
  Plus,
  Printer,
  Search,
  ShoppingCart,
  Trash2,
  X,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { useApp } from '@/context/AppContext';
import { logoTicket as ticketLogo } from '@/assets/logos';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { exportToPdf, exportToPdfFile, exportToXlsx, type ExportColumn, type PdfExportParams } from '@/lib/exportUtils';
import { ExportMenu, amount2, exportStamp, localDateTime } from '@/components/ui/ExportMenu';
import { defaultUnit } from '@/lib/defaultUnit';
import { formatMoney, formatQty, round2 } from '@/lib/money';
import { toLocalDayKey } from '@/lib/dateRange';
import { equivalenceLabel } from '@/lib/presentationUnit';
import { priceCartLine } from '@/lib/pricing';
import { cancelQuote, createQuote, fetchQuoteById, fetchQuotes, quoteValidUntil, updateQuote } from '@/services/posBackend';
import type { QuoteItemRow, QuoteRow } from '@/types/database';
import { QuoteProductResults } from '@/components/QuoteProductResults';
import { EMPTY_QUOTE_FIELDS, quoteFingerprint, readQuoteDraft, writeQuoteDraft, type DraftQuoteLine } from '@/lib/quoteDraft';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { ActionsMenu } from '@/components/ui/ActionsMenu';

type QuoteFilterTab = 'all' | 'open' | 'converted' | 'inactive';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function QuotesPage() {
  const { ctx, catalog, customers, searchIndex, hasPermission, loadQuoteIntoCart, cartQuoteId, notify } = useApp();
  const fallbackUnitAbbr = useMemo(
    () => defaultUnit(catalog.units)?.abbreviation?.trim() || 'und',
    [catalog.units],
  );
  const resolveQuoteUnit = useCallback(
    (productId: string | null | undefined, presentationId: string | null | undefined): string => {
      if (presentationId) {
        const pres = catalog.presentations.find((p) => p.id === presentationId);
        if (pres) {
          if (pres.factor !== 1) return pres.name.trim() || fallbackUnitAbbr;
          if (pres.unit_id) {
            const presUnit = catalog.units.find((u) => u.id === pres.unit_id);
            if (presUnit?.abbreviation?.trim()) return presUnit.abbreviation.trim();
          }
          if (pres.name.trim()) return pres.name.trim();
        }
      }
      const prod = productId ? catalog.products.find((p) => p.id === productId) : undefined;
      const unit = prod?.base_unit_id ? catalog.units.find((u) => u.id === prod.base_unit_id) : undefined;
      return unit?.abbreviation?.trim() || fallbackUnitAbbr;
    },
    [catalog.presentations, catalog.products, catalog.units, fallbackUnitAbbr],
  );
  const quoteUnitOf = useCallback(
    (it: Pick<QuoteItemRow, 'product_id' | 'presentation_id'>): string =>
      resolveQuoteUnit(it.product_id, it.presentation_id),
    [resolveQuoteUnit],
  );
  const formatQuoteQty = useCallback(
    (it: Pick<QuoteItemRow, 'quantity' | 'product_id' | 'presentation_id'>): string =>
      `${formatQty(it.quantity)} ${quoteUnitOf(it)}`,
    [quoteUnitOf],
  );
  const qtyAllowsDecimal = (id: string | null | undefined, presentationId?: string | null) => {
    if (presentationId) {
      const pres = catalog.presentations.find((p) => p.id === presentationId);
      const presUnit = pres?.unit_id ? catalog.units.find((u) => u.id === pres.unit_id) : undefined;
      if (presUnit?.allows_decimal) return true;
    }
    const it = id ? searchIndex.getById(id) : null;
    return Boolean(it && (it.product.allow_fraction || it.unitAllowsDecimal));
  };
  const navigate = useNavigate();

  const [quotes, setQuotes] = useState<QuoteRow[]>([]);
  const [quoteItems, setQuoteItems] = useState<QuoteItemRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterTab, setFilterTab] = useState<QuoteFilterTab>('all');
  const [query, setQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // Borrador guardado en el equipo: salir de la pantalla, recargar o cerrar el formulario no borra lo escrito.
  const userId = ctx?.profile.id;
  const [saved] = useState(() => readQuoteDraft(userId));
  const [creating, setCreating] = useState(saved?.open ?? false);
  /** Cotización que se está editando en el formulario; null = cotización nueva. */
  const [editingQuote, setEditingQuote] = useState<QuoteRow | null>(saved?.editingQuote ?? null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const [customerId, setCustomerId] = useState(saved?.customerId ?? '');
  const [customerName, setCustomerName] = useState(saved?.customerName ?? '');
  const [validDays, setValidDays] = useState(saved?.validDays ?? EMPTY_QUOTE_FIELDS.validDays);
  const [notes, setNotes] = useState(saved?.notes ?? '');
  const [searchQ, setSearchQ] = useState(saved?.searchQ ?? '');
  const [lines, setLines] = useState<DraftQuoteLine[]>(saved?.lines ?? []);
  const [baseline, setBaseline] = useState(saved?.baseline ?? quoteFingerprint(EMPTY_QUOTE_FIELDS));
  const hasDraft = quoteFingerprint({ customerId, customerName, validDays, notes, lines }) !== baseline;
  const [discardOpen, setDiscardOpen] = useState(false);

  useEffect(() => {
    writeQuoteDraft(userId, { open: creating, searchQ, editingQuote, baseline, customerId, customerName, validDays, notes, lines });
  }, [userId, creating, searchQ, editingQuote, baseline, customerId, customerName, validDays, notes, lines]);
  const [busy, setBusy] = useState(false);

  const [viewingQuote, setViewingQuote] = useState<QuoteRow | null>(null);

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

  // Al abrir una cotización para editar, lleva la vista al formulario
  useEffect(() => {
    if (editingQuote) formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [editingQuote]);

  const today = toLocalDayKey(new Date());

  const itemsByQuoteId = useMemo(() => {
    const map = new Map<string, QuoteItemRow[]>();
    for (const item of quoteItems) {
      const cur = map.get(item.quote_id);
      if (cur) cur.push(item);
      else map.set(item.quote_id, [item]);
    }
    return map;
  }, [quoteItems]);

  // Misma búsqueda que el Punto de Venta: solo productos activos, con equivalentes y complementarios.
  const searchOut = useMemo(() => searchIndex.search(searchQ, 24, false), [searchIndex, searchQ]);

  const quoteStats = useMemo(() => {
    const openQuotes = quotes.filter((q) => q.status === 'open' && q.valid_until >= today);
    const convertedQuotes = quotes.filter((q) => q.status === 'converted');
    const inactiveQuotes = quotes.filter(
      (q) => q.status === 'cancelled' || q.status === 'expired' || (q.status === 'open' && q.valid_until < today),
    );
    const openAmount = openQuotes.reduce((acc, q) => acc + q.total, 0);
    const totalQuoted = quotes.filter((q) => q.status !== 'cancelled').reduce((acc, q) => acc + q.total, 0);
    const convRate = quotes.length > 0 ? (convertedQuotes.length / quotes.length) * 100 : 0;
    return {
      openCount: openQuotes.length,
      openAmount,
      convertedCount: convertedQuotes.length,
      inactiveCount: inactiveQuotes.length,
      totalQuoted,
      convRate,
    };
  }, [quotes, today]);

  const filteredQuotes = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^#/, '');
    return quotes.filter((row) => {
      const isExpired = row.status === 'open' && row.valid_until < today;
      if (filterTab === 'open' && (row.status !== 'open' || isExpired)) return false;
      if (filterTab === 'converted' && row.status !== 'converted') return false;
      if (filterTab === 'inactive' && row.status !== 'cancelled' && row.status !== 'expired' && !isExpired) return false;

      const createdDate = row.created_at.slice(0, 10);
      if (dateFrom && createdDate < dateFrom) return false;
      if (dateTo && createdDate > dateTo) return false;

      if (!q) return true;
      const folioPadded = String(row.folio).padStart(5, '0');
      const items = itemsByQuoteId.get(row.id) ?? [];
      return (
        String(row.folio).includes(q) ||
        folioPadded.includes(q) ||
        (row.customer_name ?? '').toLowerCase().includes(q) ||
        (row.notes ?? '').toLowerCase().includes(q) ||
        items.some((i) => i.description.toLowerCase().includes(q))
      );
    });
  }, [quotes, filterTab, query, dateFrom, dateTo, today, itemsByQuoteId]);

  const draftTotals = useMemo(() => {
    let subtotal = 0;
    let discountTotal = 0;
    let taxTotal = 0;
    for (const l of lines) {
      const calc = priceCartLine({
        quantity: l.quantity,
        factor: l.factor,
        unitPrice: l.unitPrice,
        discountAmount: l.discount,
        isTaxable: l.isTaxable,
        taxRate: l.taxRate,
        unitCostBase: 0,
      });
      subtotal = round2(subtotal + calc.gross);
      discountTotal = round2(discountTotal + calc.discount);
      taxTotal = round2(taxTotal + calc.taxAmount);
    }
    return {
      subtotal,
      discountTotal,
      netSubtotal: round2(subtotal - discountTotal),
      taxTotal,
      total: round2(subtotal - discountTotal + taxTotal),
    };
  }, [lines]);

  if (!ctx) return null;

  const canManageQuotes = hasPermission('quotes.manage');

  const resetEditor = () => {
    setCreating(false);
    setEditingQuote(null);
    setCustomerId('');
    setCustomerName('');
    setValidDays(EMPTY_QUOTE_FIELDS.validDays);
    setNotes('');
    setSearchQ('');
    setLines([]);
    setBaseline(quoteFingerprint(EMPTY_QUOTE_FIELDS));
  };

  /** Cierra el formulario; si hay algo escrito queda como borrador para continuarlo después. */
  const closeEditor = () => {
    if (!hasDraft) {
      resetEditor();
      return;
    }
    setCreating(false);
    notify('Cotización guardada como borrador. Toque «Continuar Cotización» para seguir.', 'info');
  };

  const openEditQuote = async (q: QuoteRow) => {
    if (busy) return;
    if (hasDraft && editingQuote?.id === q.id) {
      setViewingQuote(null);
      setCreating(true);
      return;
    }
    if (hasDraft) {
      notify('Tiene una cotización sin terminar. Guárdela o descártela antes de editar otra.', 'warn');
      setViewingQuote(null);
      setCreating(true);
      formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    setBusy(true);
    try {
      const { quote, items } = await fetchQuoteById(q.id);
      if (quote.status !== 'open') {
        notify('Esta cotización ya fue facturada o cancelada y no se puede editar.', 'warn');
        await loadData();
        return;
      }
      const fields = {
        customerId: quote.customer_id ?? '',
        customerName: quote.customer_name ?? '',
        validDays: quote.valid_days,
        notes: quote.notes ?? '',
        lines: items.map((it) => ({
          id: it.id,
          productId: it.product_id,
          presentationId: it.presentation_id,
          description: it.description,
          quantity: Number(it.quantity),
          factor: Number(it.factor),
          unitPrice: Number(it.unit_price),
          discount: Number(it.discount),
          taxRate: Number(it.tax_rate),
          isTaxable: Number(it.tax_rate) > 0,
        })),
      };
      setCustomerId(fields.customerId);
      setCustomerName(fields.customerName);
      setValidDays(fields.validDays);
      setNotes(fields.notes);
      setLines(fields.lines);
      setSearchQ('');
      setBaseline(quoteFingerprint(fields));
      setViewingQuote(null);
      setEditingQuote(quote);
      setCreating(true);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const addDraftProduct = (productId: string, presentationId: string | null) => {
    const item = searchIndex.getById(productId);
    if (!item) return;
    const p = item.product;
    const pres = presentationId ? item.presentations.find((x) => x.id === presentationId) : undefined;
    setLines((prev) => {
      const existingIdx = prev.findIndex((x) => x.productId === p.id && x.presentationId === (pres?.id ?? null));
      if (existingIdx >= 0) {
        const copy = [...prev];
        copy[existingIdx] = { ...copy[existingIdx], quantity: round2(copy[existingIdx].quantity + 1) };
        return copy;
      }
      return [
        ...prev,
        {
          id: crypto.randomUUID(),
          productId: p.id,
          presentationId: pres?.id ?? null,
          description: pres ? `${p.name} (${pres.name})` : p.name,
          quantity: 1,
          factor: pres?.factor ?? 1,
          unitPrice: pres?.price ?? p.price,
          discount: 0,
          taxRate: p.tax_rate,
          isTaxable: p.is_taxable,
        },
      ];
    });
    setSearchQ('');
  };

  const handleSaveQuote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lines.length === 0) {
      notify('Agregue al menos un producto a la cotización.', 'warn');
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
          discountAmount: l.discount,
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
          discount: calc.discount,
          tax_rate: calc.taxRate,
          tax_amount: calc.taxAmount,
          subtotal: calc.subtotal,
          total: calc.total,
        };
      });

      const data = {
        customer_id: customerId || null,
        customer_name: cust?.name ?? (customerName.trim() || 'Consumidor final'),
        valid_days: validDays,
        notes: notes.trim(),
        items: mapped,
      };
      const quote = editingQuote
        ? await updateQuote(editingQuote.id, data)
        : (await createQuote({ branch_id: ctx.branch.id, ...data })).quote;

      resetEditor();
      await loadData();
      const folio = String(quote.folio).padStart(5, '0');
      if (!editingQuote) {
        notify(`Cotización #${folio} registrada correctamente.`, 'ok');
      } else if (cartQuoteId === quote.id) {
        notify(`Cotización #${folio} actualizada. El Punto de Venta aún tiene la versión anterior: use «Convertir a venta» de nuevo.`, 'warn');
      } else {
        notify(`Cotización #${folio} actualizada correctamente.`, 'ok');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handlePrintQuote = (q: QuoteRow) => {
    const items = itemsByQuoteId.get(q.id) ?? [];
    const folioStr = String(q.folio).padStart(5, '0');
    const win = window.open('', '_blank', 'width=860,height=720');
    if (!win) {
      notify('Habilite las ventanas emergentes para imprimir la cotización o utilice el botón PDF.', 'warn');
      return;
    }
    // Unidad del producto junto a la cantidad, igual que en el ticket de venta
    const qtyUnitHtml = (it: QuoteItemRow): string =>
      `<span class="qty-unit"> ${escapeHtml(quoteUnitOf(it))}</span>`;
    const rowsHtml = items
      .map(
        (it) => `
        <tr>
          <td>${escapeHtml(it.description)}</td>
          <td style="text-align:right;white-space:nowrap">${escapeHtml(formatQty(it.quantity))}${qtyUnitHtml(it)}</td>
          <td style="text-align:right">${escapeHtml(formatMoney(it.unit_price))}</td>
          <td style="text-align:right;font-weight:700">${escapeHtml(formatMoney(it.subtotal))}</td>
        </tr>`,
      )
      .join('');

    win.document.write(`<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <title>Cotización #${folioStr} - ${escapeHtml(ctx.branch.name)}</title>
  <style>
    /* Misma letra y tamaño que el ticket de venta (80 mm, Arial, negro puro, peso 600) */
    @page { size: 80mm auto; margin: 0mm; }
    html, body { background: #fff; width: 80mm; margin: 0; }
    *, *::before, *::after { box-sizing: border-box; }
    /* Ocupa todo el ancho de la hoja de 80 mm */
    body { font-family: Arial, "Segoe UI", Roboto, sans-serif; color: #000; -webkit-text-fill-color: #000; padding: 2mm 0.5mm 3mm 0.5mm; font-size: 13px; line-height: 1.42; font-weight: 600; }
    /* Encabezado centrado como en el ticket de venta: logo, nombre, datos y título */
    .header { text-align: center; border-bottom: 2px solid #000; padding-bottom: 8px; margin-bottom: 10px; font-size: 12px; }
    .logo { display: block; width: 46mm; height: auto; margin: 0 auto 2mm auto; }
    .doc-title { font-size: 17px; font-weight: 900; white-space: nowrap; margin-top: 6px; }
    h1 { margin: 0; font-size: 17px; font-weight: 900; }
    .meta { margin-bottom: 10px; display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding: 6px 0; font-size: 12.5px; }
    table { width: 100%; border-collapse: collapse; margin-top: 6px; }
    th { color: #000; padding: 3px 2px; text-align: left; font-size: 12.5px; font-weight: 800; border-bottom: 1.5px solid #000; }
    td { padding: 4px 2px; border-bottom: 1px dotted #000; font-size: 13px; font-weight: 600; vertical-align: top; word-break: break-word; }
    td:first-child { font-size: 13.5px; font-weight: 700; }
    .qty-unit { font-size: 11.5px; font-weight: 600; }
    .totals { margin-top: 10px; margin-left: auto; width: 100%; }
    .totals div { display: flex; justify-content: space-between; padding: 3px 0; font-size: 13px; font-weight: 700; }
    .totals .grand { font-size: 18px; font-weight: 800; border-top: 2px solid #000; padding-top: 4px; margin-top: 4px; }
    .note { margin-top: 12px; font-size: 11.5px; font-weight: 700; color: #000; border-top: 1px dashed #000; padding-top: 6px; }
  </style>
</head>
<body>
  <div class="header">
    <img src="${ticketLogo}" alt="" class="logo" />
    <h1>${escapeHtml(ctx.branch.name)}</h1>
    ${ctx.branch.tax_id ? `<div>RUC: ${escapeHtml(ctx.branch.tax_id)}</div>` : ''}
    ${ctx.branch.phone ? `<div>Tel: ${escapeHtml(ctx.branch.phone)}</div>` : ''}
    ${ctx.branch.address ? `<div>${escapeHtml(ctx.branch.address)}</div>` : ''}
    <div class="doc-title">COTIZACIÓN #${folioStr}</div>
    <div>Emitida: ${escapeHtml(new Date(q.created_at).toLocaleDateString('es-NI'))}</div>
  </div>
  <div class="meta">
    <div><strong>Cliente:</strong> ${escapeHtml(q.customer_name ?? 'Consumidor final')}</div>
    ${q.notes ? `<div style="grid-column:span 2"><strong>Notas / Referencia:</strong> ${escapeHtml(q.notes)}</div>` : ''}
  </div>
  <table>
    <thead>
      <tr>
        <th>Producto / Descripción</th>
        <th style="text-align:right">Cant.</th>
        <th style="text-align:right">Precio Unitario</th>
        <th style="text-align:right">Importe</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="totals">
    <div><span>Subtotal:</span><strong>${escapeHtml(formatMoney(q.subtotal))}</strong></div>
    <div><span>Descuento:</span><strong>-${escapeHtml(formatMoney(q.discount_total))}</strong></div>
    <div class="grand"><span>TOTAL:</span><span>${escapeHtml(formatMoney(q.subtotal - q.discount_total))}</span></div>
  </div>
  <div class="note">
    Documento informativo sujeto a disponibilidad de existencias al momento de facturar.
  </div>
</body>
</html>`);
    win.onload = () => win.print();
    win.document.close();
  };

  const buildQuotePdfParams = (q: QuoteRow): PdfExportParams<QuoteItemRow> => {
    const items = itemsByQuoteId.get(q.id) ?? [];
    return {
      filename: `cotizacion-${String(q.folio).padStart(5, '0')}`,
      title: `Cotización / Proforma #${String(q.folio).padStart(5, '0')}`,
      subtitle: `Cliente: ${q.customer_name ?? 'Consumidor final'} · Vigente hasta: ${q.valid_until}`,
      columns: [
        { header: 'Descripción', value: (r) => r.description },
        { header: 'Cantidad', value: (r) => formatQuoteQty(r) },
        { header: 'Precio Unitario', value: (r) => formatMoney(r.unit_price) },
        { header: 'Importe', value: (r) => formatMoney(round2(r.quantity * r.unit_price)) },
      ],
      rows: items,
      bottomTotals: [
        { label: 'Subtotal', value: formatMoney(q.subtotal) },
        { label: 'Descuento', value: formatMoney(q.discount_total) },
        { label: 'TOTAL', value: formatMoney(q.subtotal - q.discount_total), bold: true },
      ],
      footerNote: `Precios finales sujetos a vigencia (${q.valid_days} días, hasta ${q.valid_until}). No reserva ni descuenta inventario.`,
    };
  };

  /* ---------------- Exportar listado (lo filtrado en pantalla) ---------------- */
  const quoteStatusLabel = (q: QuoteRow) => {
    if (q.status === 'converted') return 'Facturada';
    if (q.status === 'cancelled') return 'Cancelada';
    const today = toLocalDayKey(new Date());
    return q.valid_until < today ? 'Vencida' : 'Vigente';
  };
  const quoteExportCols: ExportColumn<QuoteRow>[] = [
    { header: 'Folio', value: (q) => String(q.folio).padStart(5, '0') },
    { header: 'Emitida', value: (q) => localDateTime(q.created_at) },
    { header: 'Cliente', value: (q) => q.customer_name ?? 'Consumidor final' },
    { header: 'Vigente hasta', value: (q) => q.valid_until },
    { header: 'Artículos', value: (q) => (itemsByQuoteId.get(q.id) ?? []).length },
    { header: 'Subtotal (C$)', value: (q) => amount2(q.subtotal) },
    { header: 'Descuento (C$)', value: (q) => amount2(q.discount_total) },
    { header: 'Total (C$)', value: (q) => amount2(q.subtotal - q.discount_total) },
    { header: 'Estado', value: (q) => quoteStatusLabel(q) },
  ];
  const exportQuotesDetail = () => {
    type DetailRow = { q: QuoteRow; it: QuoteItemRow };
    const rows: DetailRow[] = filteredQuotes.flatMap((q) => (itemsByQuoteId.get(q.id) ?? []).map((it) => ({ q, it })));
    const cols: ExportColumn<DetailRow>[] = [
      { header: 'Folio', value: (r) => String(r.q.folio).padStart(5, '0') },
      { header: 'Emitida', value: (r) => localDateTime(r.q.created_at) },
      { header: 'Cliente', value: (r) => r.q.customer_name ?? 'Consumidor final' },
      { header: 'Descripción', value: (r) => r.it.description },
      { header: 'Cantidad', value: (r) => r.it.quantity },
      { header: 'Unidad', value: (r) => quoteUnitOf(r.it) },
      { header: 'Precio unitario (C$)', value: (r) => amount2(r.it.unit_price) },
      { header: 'Descuento (C$)', value: (r) => amount2(r.it.discount) },
      { header: 'Importe (C$)', value: (r) => amount2(r.it.subtotal) },
      { header: 'Estado', value: (r) => quoteStatusLabel(r.q) },
    ];
    exportToXlsx(`cotizaciones_detalle_${exportStamp()}`, 'Detalle cotizaciones', cols, rows);
  };

  const handleExportPdf = (q: QuoteRow) => {
    exportToPdf(buildQuotePdfParams(q));
  };

  // WhatsApp: se envía la cotización como PDF. Si el equipo permite compartir archivos
  // (menú Compartir del sistema), se adjunta directamente; si no, se descarga el PDF y se abre
  // el chat del cliente para adjuntarlo.
  const handleShareWhatsApp = async (q: QuoteRow) => {
    const cust = q.customer_id ? customers.find((c) => c.id === q.customer_id) : undefined;
    const digits = (cust?.phone ?? '').replace(/\D/g, '');
    const phone = digits.length === 8 ? `505${digits}` : digits;
    const folio = String(q.folio).padStart(5, '0');
    const message = [
      `*${ctx.branch.name.toUpperCase()}*`,
      `Cotización #${folio}`,
      `Cliente: ${q.customer_name ?? 'Consumidor final'}`,
      `Vigente hasta: ${q.valid_until}`,
      `*TOTAL: ${formatMoney(round2(q.subtotal - q.discount_total))}*`,
    ].join('\n');

    const params = buildQuotePdfParams(q);
    const file = exportToPdfFile(params);

    if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: `Cotización #${folio}`, text: message });
      } catch (err) {
        if (!(err instanceof DOMException && err.name === 'AbortError')) {
          notify('No se pudo compartir el PDF. Intente con el botón PDF.', 'danger');
        }
      }
      return;
    }

    // Respaldo: descargar el PDF y abrir el chat de WhatsApp para adjuntarlo
    const blobUrl = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = file.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);

    const text = `${message}\n\nLe adjunto la cotización en PDF.`;
    const encoded = encodeURIComponent(text);
    const url = phone ? `https://wa.me/${phone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
    window.open(url, '_blank', 'noopener,noreferrer');
    notify(`Se descargó ${file.name}. Adjúntelo en el chat de WhatsApp que se abrió.`, 'ok');
  };

  const handleConvertToSale = (q: QuoteRow) => {
    const items = itemsByQuoteId.get(q.id) ?? [];
    loadQuoteIntoCart(q, items);
    notify(`Cotización #${String(q.folio).padStart(5, '0')} cargada en el Punto de Venta.`, 'info');
    navigate('/pos');
  };

  const [cancelTarget, setCancelTarget] = useState<QuoteRow | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);

  // Abre el modal de confirmación (en lugar del aviso del navegador)
  const handleCancelQuote = (q: QuoteRow) => setCancelTarget(q);

  const confirmCancelQuote = async () => {
    const q = cancelTarget;
    if (!q) return;
    setCancelBusy(true);
    try {
      await cancelQuote(q.id);
      await loadData();
      if (viewingQuote?.id === q.id) setViewingQuote(null);
      notify(`Cotización #${String(q.folio).padStart(5, '0')} cancelada.`, 'info');
      setCancelTarget(null);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setCancelBusy(false);
    }
  };

  return (
    <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      {/* Encabezado con botón principal destacado "Agregar Cotización" */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Cotizaciones y Proformas</h1>
          <p className="mt-0.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
            Emisión de proformas con selección de cliente, productos y niveles de precio · Impresión directa, PDF y conversión a venta
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {canManageQuotes && (
            <button
              type="button"
              className="btn btn-charge px-4 py-2.5 text-sm font-bold"
              onClick={() => (creating ? closeEditor() : setCreating(true))}
            >
              {creating ? <X size={17} strokeWidth={2.4} /> : <Plus size={17} strokeWidth={2.5} />}
              <span>{creating ? 'Cerrar Formulario' : hasDraft ? 'Continuar Cotización' : 'Agregar Cotización'}</span>
            </button>
          )}
        </div>
      </div>

      {/* KPIs de Cotizaciones */}
      <div className="grid gap-3.5 sm:grid-cols-3">
        <BentoCard hero className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-sm">
            <span className="font-semibold" style={{ color: 'var(--hero-muted)' }}>
              Pipeline en cotizaciones vigentes
            </span>
            <FileText size={16} style={{ color: 'var(--hero-muted)' }} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={quoteStats.openAmount} format="currency" />
          </div>
          <div className="mt-2 text-xs font-medium" style={{ color: 'var(--hero-muted)' }}>
            {quoteStats.openCount} cotización(es) listas para convertir a venta
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            <span>Proformas convertidas a factura</span>
            <CheckCircle2 size={16} />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold tracking-tight">
              <AnimatedCounter value={quoteStats.convertedCount} format="integer" />
            </span>
            <span className="status-pill font-bold tabular-nums">{quoteStats.convRate.toFixed(1)}% cierre</span>
          </div>
          <div className="mt-2.5">
            <div className="h-2 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--surface-muted)' }}>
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
          <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            <span>Volumen total cotizado</span>
            <FileSpreadsheet size={16} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={quoteStats.totalQuoted} format="currency" />
          </div>
          <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
            Sin reserva ni descuento previo de inventario
          </div>
        </BentoCard>
      </div>

      {/* Formulario de creación / edición de cotización */}
      {creating && (
        <BentoCard largeRadius className="border-2 p-5" style={{ borderColor: 'var(--border-strong)' }}>
          <form ref={formRef} onSubmit={handleSaveQuote} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3" style={{ borderColor: 'var(--divider)' }}>
              <div>
                <h2 className="text-lg font-bold">
                  {editingQuote
                    ? `Editar Cotización #${String(editingQuote.folio).padStart(5, '0')}`
                    : 'Nueva Cotización / Proforma'}
                </h2>
                <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                  Seleccione el cliente, agregue productos del catálogo y ajuste precios o presentaciones según corresponda
                </p>
              </div>
              <button type="button" className="btn min-h-0 px-3 py-1.5 text-xs" onClick={closeEditor}>
                <X size={14} /> Cerrar
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-4">
              <div>
                <label className="mb-1 block text-xs font-bold">Cliente registrado</label>
                <SearchableSelect
                  className="field-input text-sm"
                  value={customerId}
                  onChange={(e) => {
                    setCustomerId(e.target.value);
                    const c = customers.find((x) => x.id === e.target.value);
                    if (c) setCustomerName(c.name);
                  }}
                >
                  <option value="">Cliente ocasional / mostrador...</option>
                  {customers
                    .filter((c) => c.active || c.id === customerId)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} {c.tax_id ? `(${c.tax_id})` : ''}
                      </option>
                    ))}
                </SearchableSelect>
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold">Atención a (nombre en documento)</label>
                <input
                  className="field-input text-sm"
                  placeholder="Nombre del cliente o empresa"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold">Vigencia (días)</label>
                <input
                  type="number"
                  min={1}
                  max={180}
                  className="field-input text-sm tabular-nums"
                  value={validDays}
                  onChange={(e) => setValidDays(Math.max(1, Number(e.target.value)))}
                />
                {editingQuote && (
                  <p className="mt-1 text-xs font-semibold tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                    Desde su emisión · vence{' '}
                    {validDays === editingQuote.valid_days
                      ? editingQuote.valid_until
                      : quoteValidUntil(editingQuote.created_at, validDays)}
                  </p>
                )}
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold">Notas / Proyecto / Obra</label>
                <input
                  className="field-input text-sm"
                  placeholder="Ej. Obra Residencial Norte"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold">Agregar productos a la cotización</label>
              <div className="relative">
                <Search
                  size={16}
                  className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
                  style={{ color: 'var(--ink-subtle)' }}
                />
                <input
                  className="field-input pl-9 text-sm"
                  placeholder="Buscar producto por nombre, SKU, código de barras o medida..."
                  value={searchQ}
                  onChange={(e) => setSearchQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault(); // Enter agrega el producto; no guarda la cotización
                    if (searchOut.results.length === 1) addDraftProduct(searchOut.results[0].product.id, null);
                  }}
                />
              </div>
              {searchQ.trim() !== '' && (
                <div className="mt-2">
                  <QuoteProductResults query={searchQ} results={searchOut} onAdd={addDraftProduct} />
                </div>
              )}
            </div>

            {lines.length > 0 ? (
              <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Producto / Presentación</th>
                      <th>Nivel de precio</th>
                      <th className="text-right">Cantidad</th>
                      <th className="text-right">Precio Unitario</th>
                      <th className="text-right">Descuento (C$)</th>
                      <th className="text-right">Importe</th>
                      <th className="w-10" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l, idx) => {
                      const prod = catalog.products.find((p) => p.id === l.productId);
                      const prodPres = catalog.presentations.filter((pr) => pr.product_id === l.productId && (pr.active || pr.id === l.presentationId));
                      const baseUnit = prod?.base_unit_id ? catalog.units.find((u) => u.id === prod.base_unit_id) : undefined;
                      const baseUnitAbbr = baseUnit?.abbreviation?.trim() || fallbackUnitAbbr;
                      const lineUnit = resolveQuoteUnit(l.productId, l.presentationId);
                      const allowDec = qtyAllowsDecimal(l.productId, l.presentationId);
                      const calc = priceCartLine({
                        quantity: l.quantity,
                        factor: l.factor,
                        unitPrice: l.unitPrice,
                        discountAmount: l.discount,
                        isTaxable: l.isTaxable,
                        taxRate: l.taxRate,
                        unitCostBase: 0,
                      });

                      return (
                        <tr key={l.id}>
                          <td>
                            <div className="font-bold">{l.description}</div>
                            {prodPres.length > 0 ? (
                              <select
                                className="field-input mt-1 h-8 py-1 text-xs font-semibold"
                                value={l.presentationId ?? ''}
                                onChange={(e) => {
                                  const nextPres = prodPres.find((pr) => pr.id === e.target.value) ?? null;
                                  const copy = [...lines];
                                  copy[idx] = {
                                    ...l,
                                    presentationId: nextPres?.id ?? null,
                                    factor: nextPres ? nextPres.factor : 1,
                                    unitPrice: nextPres ? nextPres.price : (prod?.price ?? l.unitPrice),
                                    description:
                                      nextPres && prod
                                        ? `${prod.name} (${nextPres.name})`
                                        : (prod?.name ?? l.description),
                                  };
                                  setLines(copy);
                                }}
                              >
                                <option value="">
                                  Unidad base ({baseUnitAbbr}) — {formatMoney(prod?.price ?? l.unitPrice)}
                                </option>
                                {prodPres.map((pr) => (
                                  <option key={pr.id} value={pr.id}>
                                    {pr.name} ({equivalenceLabel(pr, catalog.units, prod?.base_unit_id ?? null)}) — {formatMoney(pr.price)}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <div className="mt-0.5 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                                Unidad: {baseUnit?.name ? `${baseUnit.name} (${baseUnitAbbr})` : lineUnit}
                              </div>
                            )}
                          </td>

                          <td>
                            {prod && !l.presentationId ? (
                              <div className="flex flex-wrap gap-1">
                                <button
                                  type="button"
                                  className="status-pill cursor-pointer"
                                  style={{
                                    borderColor: l.unitPrice === prod.price ? 'var(--accent)' : undefined,
                                    fontWeight: l.unitPrice === prod.price ? 700 : 600,
                                  }}
                                  onClick={() => {
                                    const copy = [...lines];
                                    copy[idx] = { ...l, unitPrice: prod.price };
                                    setLines(copy);
                                  }}
                                >
                                  P1: {formatMoney(prod.price)}
                                </button>
                                {prod.price2 > 0 && (
                                  <button
                                    type="button"
                                    className="status-pill cursor-pointer"
                                    style={{
                                      borderColor: l.unitPrice === prod.price2 ? 'var(--accent)' : undefined,
                                      fontWeight: l.unitPrice === prod.price2 ? 700 : 600,
                                    }}
                                    onClick={() => {
                                      const copy = [...lines];
                                      copy[idx] = { ...l, unitPrice: prod.price2 };
                                      setLines(copy);
                                    }}
                                  >
                                    P2: {formatMoney(prod.price2)}
                                  </button>
                                )}
                                {prod.price3 > 0 && (
                                  <button
                                    type="button"
                                    className="status-pill cursor-pointer"
                                    style={{
                                      borderColor: l.unitPrice === prod.price3 ? 'var(--accent)' : undefined,
                                      fontWeight: l.unitPrice === prod.price3 ? 700 : 600,
                                    }}
                                    onClick={() => {
                                      const copy = [...lines];
                                      copy[idx] = { ...l, unitPrice: prod.price3 };
                                      setLines(copy);
                                    }}
                                  >
                                    P3: {formatMoney(prod.price3)}
                                  </button>
                                )}
                              </div>
                            ) : (
                              <span className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                                Presentación
                              </span>
                            )}
                          </td>

                          <td className="text-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <input
                                type="number"
                                min={allowDec ? 0.001 : 1}
                                step={allowDec ? '0.001' : '1'}
                                className="field-input h-9 w-24 text-right text-sm font-semibold tabular-nums"
                                value={l.quantity}
                                onChange={(e) => {
                                  const copy = [...lines];
                                  const n = Number(e.target.value);
                                  copy[idx] = { ...l, quantity: allowDec ? Math.max(0.001, n) : Math.max(1, Math.round(n)) };
                                  setLines(copy);
                                }}
                              />
                              <span className="min-w-8 text-left text-xs font-bold" style={{ color: 'var(--ink-muted)' }}>
                                {lineUnit}
                              </span>
                            </div>
                          </td>

                          <td className="text-right">
                            <input
                              type="number"
                              min={0}
                              step="0.01"
                              className="field-input ml-auto h-9 w-28 text-right text-sm font-semibold tabular-nums"
                              value={l.unitPrice}
                              onChange={(e) => {
                                const copy = [...lines];
                                copy[idx] = { ...l, unitPrice: Math.max(0, Number(e.target.value)) };
                                setLines(copy);
                              }}
                            />
                          </td>

                          <td className="text-right">
                            <input
                              type="number"
                              min={0}
                              max={calc.gross}
                              step="0.01"
                              className="field-input ml-auto h-9 w-24 text-right text-sm tabular-nums"
                              value={l.discount}
                              onChange={(e) => {
                                const copy = [...lines];
                                copy[idx] = { ...l, discount: Math.max(0, Number(e.target.value)) };
                                setLines(copy);
                              }}
                            />
                          </td>

                          <td className="text-right font-bold tabular-nums">{formatMoney(calc.total)}</td>

                          <td>
                            <button
                              type="button"
                              className="btn btn-danger min-h-0 px-2 py-1.5"
                              onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                              aria-label="Quitar ítem"
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div
                className="rounded-xl border border-dashed p-6 text-center text-sm font-medium"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
              >
                Busque y seleccione productos arriba para armar la cotización.
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-3" style={{ borderColor: 'var(--divider)' }}>
              <div className="flex flex-wrap items-center gap-4 text-sm tabular-nums">
                <span>
                  Subtotal: <strong>{formatMoney(draftTotals.netSubtotal)}</strong>
                </span>
                <span className="text-base font-bold">Total: {formatMoney(draftTotals.total)}</span>
              </div>

              <div className="flex gap-2">
                <button type="button" className="btn text-sm" onClick={() => (hasDraft ? setDiscardOpen(true) : resetEditor())}>
                  {hasDraft ? 'Descartar' : 'Cancelar'}
                </button>
                <button type="submit" disabled={busy || lines.length === 0} className="btn btn-charge text-sm">
                  {busy ? 'Guardando...' : editingQuote ? 'Guardar Cambios' : 'Guardar Cotización'}
                </button>
              </div>
            </div>
          </form>
        </BentoCard>
      )}

      {/* Barra de filtros y búsqueda del listado de cotizaciones */}
      <BentoCard className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <PillTabs
            layoutId="quotes-filter-tabs"
            size="sm"
            value={filterTab}
            onChange={setFilterTab}
            options={[
              { value: 'all', label: 'Todas', count: quotes.length },
              { value: 'open', label: 'Vigentes', count: quoteStats.openCount },
              { value: 'converted', label: 'Facturadas', count: quoteStats.convertedCount },
              { value: 'inactive', label: 'Vencidas / Canceladas', count: quoteStats.inactiveCount },
            ]}
          />

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-64">
              <Search
                size={15}
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
                style={{ color: 'var(--ink-subtle)' }}
              />
              <input
                className="field-input pl-9 text-sm"
                placeholder="Buscar folio, cliente o producto..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <input
              type="date"
              className="field-input w-38 text-xs tabular-nums"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              title="Emitida desde"
            />
            <input
              type="date"
              className="field-input w-38 text-xs tabular-nums"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              title="Emitida hasta"
            />
            <ExportMenu
              disabled={filteredQuotes.length === 0}
              options={[
                {
                  label: 'Excel (una fila por cotización)',
                  kind: 'xlsx',
                  onClick: () => exportToXlsx(`cotizaciones_${exportStamp()}`, 'Cotizaciones', quoteExportCols, filteredQuotes),
                },
                { label: 'Excel detalle por artículo', kind: 'xlsx', onClick: exportQuotesDetail },
                {
                  label: 'PDF resumen',
                  kind: 'pdf',
                  onClick: () =>
                    exportToPdf({
                      filename: `cotizaciones_${exportStamp()}`,
                      title: 'Listado de Cotizaciones',
                      subtitle: `${filteredQuotes.length} cotización(es)`,
                      columns: quoteExportCols.filter((c) => c.header !== 'Subtotal (C$)' && c.header !== 'Artículos'),
                      rows: filteredQuotes,
                    }),
                },
              ]}
            />
            {(query || dateFrom || dateTo || filterTab !== 'all') && (
              <button
                type="button"
                className="btn min-h-0 px-2.5 py-2 text-xs"
                onClick={() => {
                  setQuery('');
                  setDateFrom('');
                  setDateTo('');
                  setFilterTab('all');
                }}
              >
                <X size={14} /> Limpiar
              </button>
            )}
          </div>
        </div>
      </BentoCard>

      {/* Tabla listado de cotizaciones */}
      {loading ? (
        <BentoCard largeRadius className="p-8 text-center text-sm font-medium">
          <span style={{ color: 'var(--ink-muted)' }}>Cargando cotizaciones...</span>
        </BentoCard>
      ) : filteredQuotes.length === 0 ? (
        <BentoCard largeRadius className="space-y-3 p-8 text-center">
          <p className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            No hay cotizaciones registradas en esta vista.
          </p>
          {canManageQuotes && !creating && (
            <div>
              <button type="button" className="btn btn-charge text-sm font-bold" onClick={() => setCreating(true)}>
                <Plus size={16} /> Agregar Cotización
              </button>
            </div>
          )}
        </BentoCard>
      ) : (
        <BentoCard largeRadius className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr className="text-left">
                  <th>Folio</th>
                  <th>Cliente</th>
                  <th>Artículos</th>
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
                  const items = itemsByQuoteId.get(q.id) ?? [];
                  return (
                    <tr key={q.id}>
                      <td>
                        <button
                          type="button"
                          onClick={() => setViewingQuote(q)}
                          className="cursor-pointer border-0 bg-transparent p-0 font-bold tabular-nums hover:underline"
                          style={{ color: 'var(--ink)' }}
                        >
                          #{String(q.folio).padStart(5, '0')}
                        </button>
                      </td>
                      <td className="font-semibold">{q.customer_name ?? 'Consumidor final'}</td>
                      <td className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                        {items.length} ítem(s)
                      </td>
                      <td className="tabular-nums">{new Date(q.created_at).toLocaleDateString('es-NI')}</td>
                      <td className="tabular-nums">{q.valid_until}</td>
                      <td>
                        <span
                          className="inline-flex rounded-full border px-2.5 py-0.5 text-xs font-bold"
                          style={{
                            backgroundColor:
                              q.status === 'converted'
                                ? 'var(--ok-bg)'
                                : q.status === 'cancelled'
                                  ? 'var(--danger-bg)'
                                  : expired
                                    ? 'var(--warn-bg)'
                                    : 'var(--surface-muted)',
                            borderColor:
                              q.status === 'converted'
                                ? 'var(--ok-border)'
                                : q.status === 'cancelled'
                                  ? 'var(--danger-border)'
                                  : expired
                                    ? 'var(--warn-border)'
                                    : 'var(--border-strong)',
                            color:
                              q.status === 'converted'
                                ? 'var(--ok-ink)'
                                : q.status === 'cancelled'
                                  ? 'var(--danger-ink)'
                                  : expired
                                    ? 'var(--warn-ink)'
                                    : 'var(--ink)',
                          }}
                        >
                          {q.status === 'converted'
                            ? 'Facturada'
                            : q.status === 'cancelled'
                              ? 'Cancelada'
                              : expired
                                ? 'Vencida'
                                : 'Vigente'}
                        </span>
                      </td>
                      <td className="text-right font-bold tabular-nums">{formatMoney(q.total)}</td>
                      <td className="text-right">
                        <ActionsMenu
                          items={[
                            { label: 'Ver', icon: <Eye size={15} />, onClick: () => setViewingQuote(q) },
                            {
                              label: 'Editar',
                              icon: <Pencil size={15} />,
                              onClick: () => void openEditQuote(q),
                              hidden: q.status !== 'open' || !canManageQuotes,
                            },
                            { label: 'Imprimir', icon: <Printer size={15} />, onClick: () => handlePrintQuote(q) },
                            { label: 'PDF', icon: <Download size={15} />, onClick: () => handleExportPdf(q) },
                            { label: 'WhatsApp', icon: <MessageCircle size={15} />, onClick: () => void handleShareWhatsApp(q) },
                            {
                              label: 'Convertir a venta',
                              icon: <ShoppingCart size={15} />,
                              onClick: () => handleConvertToSale(q),
                              hidden: q.status !== 'open',
                            },
                            {
                              label: 'Cancelar cotización',
                              icon: <Ban size={15} />,
                              onClick: () => void handleCancelQuote(q),
                              hidden: q.status !== 'open' || !canManageQuotes,
                              danger: true,
                            },
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </BentoCard>
      )}

      {/* Modal de vista detallada de cotización */}
      {viewingQuote && (
        <div
          className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Detalle de cotización"
        >
          <div className="modal-panel flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden">
            <div className="flex items-center justify-between border-b px-5 py-4" style={{ borderColor: 'var(--divider)' }}>
              <div>
                <h2 className="text-lg font-bold">
                  Cotización #{String(viewingQuote.folio).padStart(5, '0')} · {viewingQuote.customer_name ?? 'Consumidor final'}
                </h2>
                <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                  Emitida: {new Date(viewingQuote.created_at).toLocaleString('es-NI')} · Vigente hasta: {viewingQuote.valid_until}
                </p>
              </div>
              <button type="button" className="btn min-h-0 p-2" onClick={() => setViewingQuote(null)} aria-label="Cerrar">
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-5 text-sm">
              {viewingQuote.notes && (
                <div className="rounded-xl border px-3.5 py-2.5 text-xs font-medium" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}>
                  <strong>Notas:</strong> {viewingQuote.notes}
                </div>
              )}

              <div className="overflow-hidden rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Descripción</th>
                      <th className="text-right">Cant.</th>
                      <th className="text-right">Precio Unitario</th>
                      <th className="text-right">Importe</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(itemsByQuoteId.get(viewingQuote.id) ?? []).map((it) => (
                      <tr key={it.id}>
                        <td className="font-semibold">{it.description}</td>
                        <td className="whitespace-nowrap text-right font-semibold tabular-nums">{formatQuoteQty(it)}</td>
                        <td className="text-right tabular-nums">{formatMoney(it.unit_price)}</td>
                        <td className="text-right font-bold tabular-nums">{formatMoney(it.subtotal)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-4 text-sm" style={{ borderColor: 'var(--divider)' }}>
              <div className="font-bold tabular-nums">Total Cotizado: {formatMoney(viewingQuote.total)}</div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn text-xs" onClick={() => handlePrintQuote(viewingQuote)}>
                  <Printer size={14} /> Imprimir
                </button>
                <button type="button" className="btn text-xs" onClick={() => handleExportPdf(viewingQuote)}>
                  <Download size={14} /> PDF
                </button>
                {viewingQuote.status === 'open' && (
                  <button
                    type="button"
                    className="btn btn-primary text-xs"
                    onClick={() => {
                      const target = viewingQuote;
                      setViewingQuote(null);
                      handleConvertToSale(target);
                    }}
                  >
                    <ShoppingCart size={14} /> Convertir a venta
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={discardOpen}
        title="Descartar cotización sin guardar"
        message="Se borrará lo que escribió en el formulario. Las cotizaciones ya guardadas no cambian."
        confirmLabel="Descartar"
        cancelLabel="Seguir editando"
        onConfirm={() => {
          setDiscardOpen(false);
          resetEditor();
        }}
        onCancel={() => setDiscardOpen(false)}
      />

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title={cancelTarget ? `Cancelar cotización #${String(cancelTarget.folio).padStart(5, '0')}` : 'Cancelar cotización'}
        message={
          cancelTarget ? (
            <>
              ¿Desea cancelar la cotización <b>#{String(cancelTarget.folio).padStart(5, '0')}</b>
              {cancelTarget.customer_name ? ` de ${cancelTarget.customer_name}` : ''}? Ya no se podrá convertir en venta.
            </>
          ) : null
        }
        confirmLabel="Cancelar cotización"
        cancelLabel="Volver"
        busy={cancelBusy}
        onConfirm={() => void confirmCancelQuote()}
        onCancel={() => setCancelTarget(null)}
      />
    </BentoGrid>
  );
}
