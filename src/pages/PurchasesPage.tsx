import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  FileText,
  Package,
  Plus,
  Power,
  Search,
  ShoppingBag,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import { AnimatedCounter } from '@/components/dashboard/AnimatedCounter';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { PillTabs } from '@/components/dashboard/PillTabs';
import { ProductFormModal } from '@/components/ProductFormModal';
import { setLeaveGuard } from '@/lib/leaveGuard';
import { PurchaseImportModal, type ImportedPurchaseLine } from '@/components/PurchaseImportModal';
import { useApp } from '@/context/AppContext';
import { askConfirm } from '@/components/ConfirmDialog';
import { exportToPdf, exportToXlsx, type ExportColumn } from '@/lib/exportUtils';
import { ExportMenu, amount2, exportStamp, localDateTime } from '@/components/ui/ExportMenu';
import { formatMoney, formatQty, round2, round3 } from '@/lib/money';
import {
  deleteSupplier,
  fetchPurchasesBundle,
  registerPurchase,
  saveSupplier,
  updateProductBarcodes,
} from '@/services/posBackend';
import type { ProductPresentationRow, ProductRow, PurchaseItemRow, PurchaseRow, SupplierRow } from '@/types/database';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { ActionsMenu } from '@/components/ui/ActionsMenu';
import { AutocompleteSearch, type AutocompleteSuggestion } from '@/components/ui/AutocompleteSearch';
import { InfoCell, LargeModal } from '@/components/ui/LargeModal';
import { PurchaseDeleteModal, PurchaseEditModal } from '@/components/PurchaseEditModal';
import { toErrorMessage } from '@/services/syncEngine';

type PurchasesViewTab = 'history' | 'new';
type SupplierStatusFilter = 'all' | 'active' | 'inactive';

interface PurchaseDraftLine {
  id: string;
  product_id: string;
  unit_name: string;
  quantity: number;
  factor: number;
  unit_cost: number;
  /** Código de barras de la fila: se precarga del producto y, si se edita, se guarda al registrar la compra. */
  barcode: string;
  /** Producto nuevo de «Importar Factura» que aún no existe: se crea al registrar la compra. */
  pending_name?: string;
}

const EMPTY_SUPPLIER_FORM: Partial<SupplierRow> & { name: string } = {
  name: '',
  tax_id: '',
  phone: '',
  email: '',
  contact_name: '',
  address: '',
  active: true,
};

export function PurchasesPage() {
  const { ctx, catalog, searchIndex, hasPermission, refreshCatalog, notify, activeSession } = useApp();
  const hasOpenSession = Boolean(activeSession && activeSession.status === 'open');
  const qtyAllowsDecimal = (id: string | null | undefined) => {
    const it = id ? searchIndex.getById(id) : null;
    return Boolean(it && (it.product.allow_fraction || it.unitAllowsDecimal));
  };
  const location = useLocation();
  const navigate = useNavigate();
  const isSuppliersRoute = location.pathname === '/suppliers';

  // La pestaña sigue la ruta: /purchases/new = Nueva Compra, /purchases = Historial (submenú de la barra lateral)
  const tab: PurchasesViewTab = location.pathname === '/purchases/new' ? 'new' : 'history';
  const goTab = (next: PurchasesViewTab) => navigate(next === 'new' ? '/purchases/new' : '/purchases');
  const [purchases, setPurchases] = useState<PurchaseRow[]>([]);
  const [purchaseItems, setPurchaseItems] = useState<PurchaseItemRow[]>([]);
  const [loading, setLoading] = useState(true);

  // Filtros de Historial de Compras
  const [purchaseQuery, setPurchaseQuery] = useState('');
  const [filterSupplierId, setFilterSupplierId] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [methodFilter, setMethodFilter] = useState<'all' | 'average' | 'last'>('all');
  const [viewingPurchase, setViewingPurchase] = useState<PurchaseRow | null>(null);
  const [editingPurchase, setEditingPurchase] = useState<PurchaseRow | null>(null);
  const [deletingPurchase, setDeletingPurchase] = useState<PurchaseRow | null>(null);
  const isAdmin = ctx?.profile.role === 'admin';

  // Formulario de Nueva Compra
  const [supplierId, setSupplierId] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [updateCost, setUpdateCost] = useState(true);
  const [costMethod, setCostMethod] = useState<'average' | 'last'>('average');
  const [notes, setNotes] = useState('');
  // Origen del pago: 'register' = sale del efectivo de la caja abierta; 'external' = otros fondos (no toca la caja)
  const [paySource, setPaySource] = useState<'external' | 'register'>('external');
  const [productSearchQ, setProductSearchQ] = useState('');
  // Los productos se agregan con el buscador rápido o importando la factura
  const [lines, setLines] = useState<PurchaseDraftLine[]>([]);

  const [marginWarnings, setMarginWarnings] = useState<
    Array<{ product_id: string; name: string; price: number; new_cost: number; margin_pct: number; min_margin_pct: number }>
  >([]);
  const [editingProduct, setEditingProduct] = useState<ProductRow | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  // Creadores de productos nuevos importados (se ejecutan solo al registrar la compra)
  const pendingCommitsRef = useRef<Array<(barcodes: Map<string, string>) => Promise<Map<string, string>>>>([]);

  // CRUD de Proveedores
  const [supplierQuery, setSupplierQuery] = useState('');
  const [supplierStatus, setSupplierStatus] = useState<SupplierStatusFilter>('all');
  const [supplierModalOpen, setSupplierModalOpen] = useState(false);
  const [supForm, setSupForm] = useState<Partial<SupplierRow> & { name: string }>(EMPTY_SUPPLIER_FORM);
  const [viewingSupplier, setViewingSupplier] = useState<SupplierRow | null>(null);
  const [busy, setBusy] = useState(false);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchPurchasesBundle(250);
      setPurchases(res.purchases);
      setPurchaseItems(res.items);
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  // Aviso al salir con una compra sin guardar (menú lateral, cerrar pestaña o recargar).
  // Salir no guarda nada: los productos nuevos importados solo se crean al registrar la compra.
  const hasDraft = lines.some((l) => l.product_id);
  useEffect(() => {
    if (!hasDraft) {
      setLeaveGuard(null);
      return;
    }
    setLeaveGuard({
      title: 'Tienes una compra sin guardar',
      message: '¿Salir y descartarla? No se guardará la compra ni se crearán los productos nuevos de la factura.',
    });
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      setLeaveGuard(null);
    };
  }, [hasDraft]);

  // Precarga de producto al llegar desde el Dashboard («Comprar»)
  const prefillProductId = (location.state as { prefillProductId?: string } | null)?.prefillProductId ?? null;
  useEffect(() => {
    if (!prefillProductId) return;
    const prod = catalog.products.find((p) => p.id === prefillProductId);
    if (prod) {
      const unit = catalog.units.find((u) => u.id === prod.base_unit_id);
      setLines((prev) => {
        if (prev.some((l) => l.product_id === prod.id)) return prev;
        const newLine: PurchaseDraftLine = {
          id: crypto.randomUUID(),
          product_id: prod.id,
          unit_name: unit?.name ?? 'Unidad',
          quantity: 1,
          factor: 1,
          unit_cost: prod.cost,
          barcode: prod.barcode ?? '',
        };
        const emptyIdx = prev.findIndex((l) => !l.product_id);
        if (emptyIdx >= 0) {
          const copy = [...prev];
          copy[emptyIdx] = newLine;
          return copy;
        }
        return [...prev, newLine];
      });
      if (prod.preferred_supplier_id) setSupplierId((cur) => cur || prod.preferred_supplier_id || '');
    }
    navigate(location.pathname, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillProductId]);

  const supplierMap = useMemo(() => new Map(catalog.suppliers.map((s) => [s.id, s])), [catalog.suppliers]);
  const productMap = useMemo(() => new Map(catalog.products.map((p) => [p.id, p])), [catalog.products]);

  const itemsByPurchaseId = useMemo(() => {
    const map = new Map<string, PurchaseItemRow[]>();
    for (const item of purchaseItems) {
      const list = map.get(item.purchase_id);
      if (list) list.push(item);
      else map.set(item.purchase_id, [item]);
    }
    return map;
  }, [purchaseItems]);

  const filteredPurchases = useMemo(() => {
    const q = purchaseQuery.trim().toLowerCase();
    return purchases.filter((p) => {
      if (dateFrom && p.invoice_date < dateFrom) return false;
      if (dateTo && p.invoice_date > dateTo) return false;
      if (methodFilter !== 'all' && p.cost_method !== methodFilter) return false;
      if (filterSupplierId === 'direct' && p.supplier_id !== null) return false;
      if (filterSupplierId !== 'all' && filterSupplierId !== 'direct' && p.supplier_id !== filterSupplierId) return false;

      if (!q) return true;
      const supName = p.supplier_id ? (supplierMap.get(p.supplier_id)?.name ?? '') : 'compra directa';
      const pItems = itemsByPurchaseId.get(p.id) ?? [];
      const matchesProduct = pItems.some((it) => {
        const prod = productMap.get(it.product_id);
        return (
          (prod?.name.toLowerCase().includes(q) ?? false) ||
          (prod?.sku?.toLowerCase().includes(q) ?? false) ||
          (prod?.barcode?.toLowerCase().includes(q) ?? false)
        );
      });

      return (
        (p.invoice_number ?? '').toLowerCase().includes(q) ||
        supName.toLowerCase().includes(q) ||
        (p.notes ?? '').toLowerCase().includes(q) ||
        matchesProduct
      );
    });
  }, [purchases, purchaseQuery, dateFrom, dateTo, methodFilter, filterSupplierId, supplierMap, itemsByPurchaseId, productMap]);

  const purchaseStats = useMemo(() => {
    const investedTotal = filteredPurchases.reduce((acc, p) => acc + p.total, 0);
    const taxSum = filteredPurchases.reduce((acc, p) => acc + p.tax_total, 0);
    const latestDate = purchases[0]?.invoice_date ?? null;
    return { investedTotal, taxSum, latestDate };
  }, [filteredPurchases, purchases]);

  const filteredSuppliers = useMemo(() => {
    const q = supplierQuery.trim().toLowerCase();
    return catalog.suppliers.filter((s) => {
      if (supplierStatus === 'active' && !s.active) return false;
      if (supplierStatus === 'inactive' && s.active) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        (s.tax_id ?? '').toLowerCase().includes(q) ||
        (s.phone ?? '').toLowerCase().includes(q) ||
        (s.contact_name ?? '').toLowerCase().includes(q) ||
        (s.email ?? '').toLowerCase().includes(q) ||
        (s.address ?? '').toLowerCase().includes(q)
      );
    });
  }, [catalog.suppliers, supplierQuery, supplierStatus]);

  const supplierPurchaseStats = useMemo(() => {
    const map = new Map<string, { count: number; total: number; lastDate: string | null }>();
    for (const p of purchases) {
      if (!p.supplier_id) continue;
      const cur = map.get(p.supplier_id) ?? { count: 0, total: 0, lastDate: null };
      cur.count += 1;
      cur.total = round2(cur.total + p.total);
      if (!cur.lastDate || p.invoice_date > cur.lastDate) cur.lastDate = p.invoice_date;
      map.set(p.supplier_id, cur);
    }
    return map;
  }, [purchases]);

  const purchaseTaxRate = ctx?.branch.default_tax_rate || 15;

  const productSuggestion = (prod: ProductRow): AutocompleteSuggestion => ({
    key: prod.id,
    label: prod.name,
    sublabel: `${prod.sku ?? 'Sin SKU'} · Stock: ${formatQty(prod.stock)} · Costo: ${formatMoney(prod.cost)}`,
    meta: formatMoney(prod.price),
    icon: <Package size={15} />,
  });

  /** Precio de venta de la unidad de compra (presentación si coincide, o precio base × factor). */
  const salePriceFor = (productId: string, unitName: string, factor: number, basePrice: number): number => {
    const pres = catalog.presentations.find(
      (pr) => pr.product_id === productId && pr.name === unitName && pr.factor === factor,
    );
    return pres ? pres.price : round2(basePrice * (factor || 1));
  };

  const productSearchHits = useMemo(() => {
    if (!productSearchQ.trim()) return [];
    return searchIndex
      .search(productSearchQ, 8)
      .results.filter((r) => !r.product.is_kit);
  }, [searchIndex, productSearchQ]);

  if (!ctx) return null;

  const subtotal = round2(lines.reduce((acc, l) => acc + round2((l.quantity || 0) * (l.unit_cost || 0)), 0));
  const computedTax = round2((subtotal * purchaseTaxRate) / 100);
  // El IVA de la factura siempre se calcula sobre el subtotal (se suma completo al final)
  const effectiveTax = computedTax;
  const grandTotal = round2(subtotal + effectiveTax);

  /** Deja el formulario de Nueva Compra en blanco. */
  const resetPurchaseForm = () => {
    setSupplierId('');
    setInvoiceNumber('');
    setInvoiceDate(new Date().toISOString().slice(0, 10));
    setNotes('');
    setProductSearchQ('');
    setLines([]);
  };

  const handleClearPurchase = async () => {
    if (
      lines.length > 0 &&
      !(await askConfirm({
        title: 'Limpiar formulario',
        message: '¿Limpiar el formulario? Se quitarán todos los productos agregados.',
        confirmLabel: 'Limpiar',
      }))
    )
      return;
    resetPurchaseForm();
  };

  const handleCancelPurchase = async () => {
    if (
      lines.length > 0 &&
      !(await askConfirm({
        title: 'Cancelar compra',
        message: '¿Cancelar esta compra? No se guardará nada.',
        confirmLabel: 'Cancelar compra',
      }))
    )
      return;
    resetPurchaseForm();
    goTab('history');
  };

  const handleQuickAddProductToPurchase = (prodId: string, presentation?: ProductPresentationRow | null) => {
    const prod = catalog.products.find((p) => p.id === prodId);
    if (!prod) return;
    const unit = catalog.units.find((u) => u.id === prod.base_unit_id);
    const factor = presentation?.factor || 1;
    const unitName = presentation ? presentation.name : (unit?.name ?? 'Unidad');
    setLines((prev) => {
      const existingIdx = prev.findIndex(
        (l) => l.product_id === prodId && l.factor === factor && (!presentation || l.unit_name === unitName),
      );
      if (existingIdx >= 0) {
        const copy = [...prev];
        copy[existingIdx] = { ...copy[existingIdx], quantity: round3(copy[existingIdx].quantity + 1) };
        return copy;
      }
      const emptyIdx = prev.findIndex((l) => !l.product_id);
      const newLine: PurchaseDraftLine = {
        id: crypto.randomUUID(),
        product_id: prodId,
        unit_name: unitName,
        quantity: 1,
        factor,
        unit_cost: round2(prod.cost * factor),
        barcode: prod.barcode ?? '',
      };
      if (emptyIdx >= 0) {
        const copy = [...prev];
        copy[emptyIdx] = newLine;
        return copy;
      }
      return [...prev, newLine];
    });
    setProductSearchQ('');
  };

  /**
   * Código de barras leído o escrito en Nueva Compra: si coincide exactamente con un producto activo, se agrega
   * directo a la compra. Devuelve false si no se encontró (el aviso «no registrado» lo muestra el escáner global).
   */
  const addPurchaseProductByBarcode = (code: string): boolean => {
    const hit = searchIndex.findByBarcode(code);
    if (!hit || !hit.item.product.active) return false;
    const prod = hit.item.product;
    if (prod.is_kit) {
      notify(`${prod.name} es un kit / combo: no se registra en compras.`, 'warn');
      return true;
    }
    handleQuickAddProductToPurchase(prod.id, hit.presentation);
    notify(`Agregado a la compra: ${prod.name}${hit.presentation ? ` (${hit.presentation.name})` : ''}`, 'ok');
    return true;
  };
  const addByBarcodeRef = useRef(addPurchaseProductByBarcode);
  addByBarcodeRef.current = addPurchaseProductByBarcode;

  // Lecturas del escáner 3nStar en Nueva Compra (las reenvía AppShell): agregar sin abrir el modal de detalle.
  useEffect(() => {
    if (tab !== 'new') return;
    const onScan = (e: Event) => {
      const code = (e as CustomEvent<string>).detail;
      if (typeof code === 'string' && addByBarcodeRef.current(code)) e.preventDefault();
    };
    window.addEventListener('purchases:barcode-scan', onScan);
    return () => window.removeEventListener('purchases:barcode-scan', onScan);
  }, [tab]);

  /** Enter en el buscador sin sugerencias: código escrito a mano que no coincide con nada. */
  const handleProductSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    const code = productSearchQ.trim();
    if (code.length < 4 || /\s/.test(code)) return;
    e.preventDefault();
    if (addPurchaseProductByBarcode(code)) return;
    const inactive = searchIndex.findInactiveByBarcode(code);
    if (inactive) {
      notify(`Producto desactivado: ${inactive.product.name}. Escanéelo en Productos para reactivarlo y poder usarlo.`, 'warn');
      return;
    }
    setProductSearchQ('');
    window.dispatchEvent(new CustomEvent<string>('scanner:show-code', { detail: code }));
  };

  /** Agrega las líneas importadas desde la factura CSV/Excel (reemplaza las filas vacías). */
  const handleImportedLines = async (result: {
    supplierId: string;
    invoiceNumber: string;
    invoiceDate: string;
    lines: ImportedPurchaseLine[];
    newProducts: number;
    commitNew: (barcodes: Map<string, string>) => Promise<Map<string, string>>;
  }) => {
    pendingCommitsRef.current.push(result.commitNew);
    const imported: PurchaseDraftLine[] = result.lines.map((l) => ({
      id: crypto.randomUUID(),
      ...l,
      barcode: l.barcode ?? catalog.products.find((p) => p.id === l.product_id)?.barcode ?? '',
    }));
    const draft = [...lines.filter((l) => l.product_id), ...imported];
    if (result.supplierId) setSupplierId(result.supplierId);
    setInvoiceNumber(result.invoiceNumber);
    setInvoiceDate(result.invoiceDate);
    setLines(draft);
    setImportOpen(false);
    // «Guardar compra» desde Importar Factura: se registra de una vez (productos nuevos + compra + stock)
    const ok = await savePurchase(draft, {
      supplierId: result.supplierId || supplierId,
      invoiceNumber: result.invoiceNumber,
      invoiceDate: result.invoiceDate,
    });
    if (!ok) {
      notify('La compra no se guardó: las líneas quedaron en Nueva Compra para corregir y registrar.', 'warn');
    }
  };

  const startPurchaseForSupplier = (sup: SupplierRow) => {
    setViewingSupplier(null);
    setSupplierId(sup.id);
    navigate('/purchases/new');
  };

  const handleSubmitPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    await savePurchase(lines, { supplierId, invoiceNumber, invoiceDate });
  };

  /** Registra la compra (crea antes los productos nuevos importados). Usado por Nueva Compra e Importar Factura. */
  const savePurchase = async (
    draft: PurchaseDraftLine[],
    header: { supplierId: string; invoiceNumber: string; invoiceDate: string },
  ): Promise<boolean> => {
    let valid = draft.filter((l) => l.product_id && l.quantity > 0 && l.factor > 0);
    if (valid.length === 0) {
      notify('Agregue al menos un producto válido con cantidad mayor a cero.', 'warn');
      return false;
    }
    const sub = round2(valid.reduce((acc, l) => acc + round2((l.quantity || 0) * (l.unit_cost || 0)), 0));
    const taxTotal = round2((sub * purchaseTaxRate) / 100);
    const fromRegister = paySource === 'register';
    if (fromRegister && !hasOpenSession) {
      notify('No hay caja abierta: abra la caja o elija «Fuera de caja» como origen del pago.', 'warn');
      return false;
    }
    setBusy(true);
    try {
      // Productos nuevos de «Importar Factura»: se crean ahora, justo antes de registrar la compra
      const pendingLines = valid.filter((l) => l.product_id.startsWith('pending:'));
      if (pendingLines.length > 0) {
        const barcodes = new Map(pendingLines.map((l) => [l.product_id, l.barcode]));
        const idMap = new Map<string, string>();
        for (const commit of pendingCommitsRef.current) {
          for (const [k, v] of await commit(barcodes)) idMap.set(k, v);
        }
        const missing = pendingLines.find((l) => !idMap.has(l.product_id));
        if (missing) throw new Error(`No se pudo crear el producto «${missing.pending_name ?? ''}».`);
        const remap = (l: PurchaseDraftLine): PurchaseDraftLine =>
          l.product_id.startsWith('pending:')
            ? { ...l, product_id: idMap.get(l.product_id) ?? l.product_id, pending_name: undefined }
            : l;
        valid = valid.map(remap);
        // Si el registro falla después, las filas ya apuntan a los productos creados (no se duplican)
        setLines((prev) => prev.map(remap));
        pendingCommitsRef.current = [];
        await refreshCatalog();
      }
      const res = await registerPurchase({
        supplier_id: header.supplierId || null,
        invoice_number: header.invoiceNumber.trim(),
        invoice_date: header.invoiceDate,
        cost_method: costMethod,
        update_cost: updateCost,
        tax_total: taxTotal,
        notes: notes.trim(),
        paid_from_register: fromRegister,
        session_id: fromRegister ? (activeSession?.id ?? null) : null,
        items: valid.map((l) => ({
          product_id: l.product_id,
          unit_name: l.unit_name,
          quantity: l.quantity,
          factor: l.factor,
          unit_cost: l.unit_cost,
        })),
      });
      setMarginWarnings(res.margin_warnings);

      // Persiste en el producto el código de barras ingresado o editado en la fila
      const barcodeChanges = new Map<string, string | null>();
      for (const l of valid) {
        const prod = catalog.products.find((p) => p.id === l.product_id);
        const next = l.barcode.trim() || null;
        if (prod && next !== (prod.barcode?.trim() || null)) barcodeChanges.set(l.product_id, next);
      }
      if (barcodeChanges.size > 0) {
        const bc = await updateProductBarcodes(
          [...barcodeChanges.entries()].map(([productId, barcode]) => ({ productId, barcode })),
        );
        if (bc.errors.length > 0) notify(`Códigos de barras no guardados: ${bc.errors.join(' · ')}`, 'warn');
        else if (bc.updated > 0) notify(`${bc.updated} código(s) de barras actualizados en Productos.`, 'ok');
      }

      setInvoiceNumber('');
      setNotes('');
      setPaySource('external');
      setLines([]);
      pendingCommitsRef.current = [];
      await Promise.all([refreshCatalog(), loadHistory()]);
      goTab('history');
      notify(
        res.margin_warnings.length > 0
          ? `Compra ingresada (${formatMoney(res.purchase.total)}) con ${res.margin_warnings.length} alerta(s) de margen.`
          : `Compra registrada (${formatMoney(res.purchase.total)}). Stock incrementado${updateCost ? ' y costos actualizados' : ''}${fromRegister ? '. Salida registrada en caja' : ''}.`,
        res.margin_warnings.length > 0 ? 'warn' : 'ok',
      );
      return true;
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const openCreateSupplierModal = () => {
    setSupForm({ ...EMPTY_SUPPLIER_FORM });
    setSupplierModalOpen(true);
  };

  const openEditSupplierModal = (sup: SupplierRow) => {
    setSupForm({ ...sup });
    setSupplierModalOpen(true);
  };

  const handleSaveSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const saved = await saveSupplier(supForm);
      setSupplierModalOpen(false);
      setSupForm({ ...EMPTY_SUPPLIER_FORM });
      await refreshCatalog();
      if (!isSuppliersRoute && !supplierId) {
        setSupplierId(saved.id);
      }
      notify(`Proveedor "${saved.name}" guardado correctamente.`, 'ok');
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleSupplierActive = async (sup: SupplierRow) => {
    try {
      await saveSupplier({ ...sup, active: !sup.active });
      await refreshCatalog();
      notify(`Proveedor "${sup.name}" ${!sup.active ? 'activado' : 'desactivado'}.`, 'info');
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    }
  };

  const handleDeleteSupplier = async (sup: SupplierRow) => {
    if (
      !(await askConfirm({
        title: 'Eliminar proveedor',
        message: `¿Eliminar a «${sup.name}»? Si tiene compras o productos vinculados, se desactivará para conservar el historial.`,
        confirmLabel: 'Eliminar proveedor',
      }))
    ) {
      return;
    }
    try {
      const outcome = await deleteSupplier(sup.id);
      await refreshCatalog();
      if (viewingSupplier?.id === sup.id) setViewingSupplier(null);
      notify(
        outcome === 'deleted'
          ? `Proveedor "${sup.name}" eliminado.`
          : `Proveedor "${sup.name}" desactivado por tener compras o productos asociados.`,
        'ok',
      );
    } catch (err) {
      notify(toErrorMessage(err), 'danger');
    }
  };

  const handleExportPurchasePdf = (p: PurchaseRow) => {
    const supName = p.supplier_id ? (supplierMap.get(p.supplier_id)?.name ?? 'Proveedor') : 'Compra directa';
    const items = itemsByPurchaseId.get(p.id) ?? [];
    exportToPdf({
      filename: `compra-${p.invoice_number || p.id.slice(0, 6)}`,
      title: `Comprobante de Recepción de Compra ${p.invoice_number ? `#${p.invoice_number}` : ''}`,
      subtitle: `Proveedor: ${supName} · Fecha factura: ${p.invoice_date}`,
      columns: [
        { header: 'Producto', value: (r) => productMap.get(r.product_id)?.name ?? r.product_id },
        { header: 'Presentación', value: (r) => `${r.unit_name} (x${r.factor})` },
        { header: 'Cant.', value: (r) => formatQty(r.quantity) },
        { header: 'Stock +Base', value: (r) => `+${formatQty(r.base_quantity)}` },
        { header: 'Costo Unit.', value: (r) => formatMoney(r.unit_cost) },
        { header: 'Total', value: (r) => formatMoney(r.total) },
      ],
      rows: items,
      footerNote: `Subtotal: ${formatMoney(p.subtotal)} | IVA: ${formatMoney(p.tax_total)} | TOTAL COMPRA: ${formatMoney(p.total)}`,
    });
  };

  /* ---------------- Exportar (lo filtrado en pantalla) ---------------- */
  const purchaseSupplierName = (p: PurchaseRow) => (p.supplier_id ? (supplierMap.get(p.supplier_id)?.name ?? 'Proveedor') : 'Compra directa');
  const purchaseExportCols: ExportColumn<PurchaseRow>[] = [
    { header: 'Fecha factura', value: (r) => r.invoice_date },
    { header: 'N° factura', value: (r) => r.invoice_number ?? '' },
    { header: 'Proveedor', value: (r) => purchaseSupplierName(r) },
    { header: 'Artículos', value: (r) => (itemsByPurchaseId.get(r.id) ?? []).length },
    { header: 'Subtotal (C$)', value: (r) => amount2(r.subtotal) },
    { header: 'IVA (C$)', value: (r) => amount2(r.tax_total) },
    { header: 'Total (C$)', value: (r) => amount2(r.total) },
    { header: 'Método de costo', value: (r) => (r.cost_method === 'average' ? 'Promedio' : 'Último') },
    { header: 'Registrada', value: (r) => localDateTime(r.created_at) },
    { header: 'Notas', value: (r) => r.notes ?? '' },
  ];
  const exportPurchasesDetail = () => {
    type DetailRow = { purchase: PurchaseRow; item: PurchaseItemRow };
    const rows: DetailRow[] = filteredPurchases.flatMap((purchase) =>
      (itemsByPurchaseId.get(purchase.id) ?? []).map((item) => ({ purchase, item })),
    );
    exportToXlsx(`compras_detalle_${exportStamp()}`, 'Detalle compras', [
      { header: 'Fecha factura', value: (r) => r.purchase.invoice_date },
      { header: 'N° factura', value: (r) => r.purchase.invoice_number ?? '' },
      { header: 'Proveedor', value: (r) => purchaseSupplierName(r.purchase) },
      { header: 'SKU', value: (r) => productMap.get(r.item.product_id)?.sku ?? '' },
      { header: 'Código de barras', value: (r) => productMap.get(r.item.product_id)?.barcode ?? '' },
      { header: 'Producto', value: (r) => productMap.get(r.item.product_id)?.name ?? '' },
      { header: 'Presentación', value: (r) => r.item.unit_name },
      { header: 'Cantidad', value: (r) => r.item.quantity },
      { header: 'Factor', value: (r) => r.item.factor },
      { header: 'Unidades base', value: (r) => r.item.base_quantity },
      { header: 'Costo unitario (C$)', value: (r) => amount2(r.item.unit_cost) },
      { header: 'Total (C$)', value: (r) => amount2(r.item.total) },
    ] as ExportColumn<DetailRow>[], rows);
  };
  const exportPurchasesPdf = () =>
    exportToPdf({
      filename: `compras_${exportStamp()}`,
      title: 'Historial de Compras',
      subtitle: `${filteredPurchases.length} compra(s)${dateFrom || dateTo ? ` · del ${dateFrom || 'inicio'} al ${dateTo || 'hoy'}` : ''}`,
      columns: purchaseExportCols.filter((c) => !['Registrada', 'Notas', 'Método de costo'].includes(c.header)),
      rows: filteredPurchases,
      bottomTotals: [
        { label: 'IVA', value: formatMoney(filteredPurchases.reduce((a, p) => a + p.tax_total, 0)) },
        { label: 'TOTAL COMPRADO', value: formatMoney(filteredPurchases.reduce((a, p) => a + p.total, 0)), bold: true },
      ],
    });
  const supplierExportCols: ExportColumn<SupplierRow>[] = [
    { header: 'Proveedor', value: (r) => r.name },
    { header: 'RUC', value: (r) => r.tax_id ?? '' },
    { header: 'Contacto', value: (r) => r.contact_name ?? '' },
    { header: 'Teléfono', value: (r) => r.phone ?? '' },
    { header: 'Correo', value: (r) => r.email ?? '' },
    { header: 'Dirección', value: (r) => r.address ?? '' },
    { header: 'Estado', value: (r) => (r.active ? 'Activo' : 'Inactivo') },
  ];

  // =========================================================================
  // VISTA DEDICADA: DIRECTORIO DE PROVEEDORES (/suppliers)
  // =========================================================================
  if (isSuppliersRoute) {
    const activeSuppliersCount = catalog.suppliers.filter((s) => s.active).length;
    const totalPurchasesWithSupplier = purchases.filter((p) => p.supplier_id !== null).length;
    const totalPurchasedFromSuppliers = purchases
      .filter((p) => p.supplier_id !== null)
      .reduce((acc, p) => acc + p.total, 0);

    return (
      <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Directorio de Proveedores</h1>
            <p className="mt-0.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
              Administración completa de empresas distribuidoras, RUC, contactos comerciales, dirección e historial de abastecimiento
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn text-sm" onClick={() => navigate('/purchases')}>
              <Truck size={16} /> Ir a Compras
            </button>
            <button type="button" className="btn btn-charge px-4 py-2 text-sm font-bold" onClick={openCreateSupplierModal}>
              <Plus size={17} strokeWidth={2.5} /> Nuevo Proveedor
            </button>
          </div>
        </div>

        {/* KPIs de Proveedores */}
        <div className="grid gap-3.5 sm:grid-cols-3">
          <BentoCard hero className="flex flex-col justify-between p-4">
            <div className="flex items-center justify-between text-sm">
              <span className="font-semibold" style={{ color: 'var(--hero-muted)' }}>
                Proveedores registrados
              </span>
              <Building2 size={16} style={{ color: 'var(--hero-muted)' }} />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight">
              <AnimatedCounter value={catalog.suppliers.length} format="integer" />
            </div>
            <div className="mt-2 text-xs font-medium" style={{ color: 'var(--hero-muted)' }}>
              {activeSuppliersCount} activo(s) para órdenes de compra
            </div>
          </BentoCard>

          <BentoCard className="flex flex-col justify-between p-4">
            <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
              <span>Facturas de proveedores</span>
              <FileText size={16} />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight">
              <AnimatedCounter value={totalPurchasesWithSupplier} format="integer" />
            </div>
            <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
              Recepciones vinculadas en Kardex
            </div>
          </BentoCard>

          <BentoCard className="flex flex-col justify-between p-4">
            <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
              <span>Volumen abastecido</span>
              <Truck size={16} />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight">
              <AnimatedCounter value={totalPurchasedFromSuppliers} format="currency" />
            </div>
            <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
              Total histórico facturado por proveedores
            </div>
          </BentoCard>
        </div>

        {/* Barra de búsqueda y filtro de estado */}
        <BentoCard className="p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative min-w-[260px] flex-1 max-w-md">
              <Search
                size={16}
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
                style={{ color: 'var(--ink-subtle)' }}
              />
              <input
                className="field-input pl-9 text-sm"
                placeholder="Buscar por nombre/empresa, RUC, teléfono, contacto o dirección..."
                value={supplierQuery}
                onChange={(e) => setSupplierQuery(e.target.value)}
              />
            </div>

            <PillTabs
              layoutId="suppliers-status-tabs"
              size="sm"
              value={supplierStatus}
              onChange={setSupplierStatus}
              options={[
                { value: 'all', label: 'Todos', count: catalog.suppliers.length },
                { value: 'active', label: 'Activos', count: activeSuppliersCount },
                { value: 'inactive', label: 'Inactivos', count: catalog.suppliers.length - activeSuppliersCount },
              ]}
            />
            <ExportMenu
              disabled={filteredSuppliers.length === 0}
              options={[
                {
                  label: 'Excel',
                  kind: 'xlsx',
                  onClick: () => exportToXlsx(`proveedores_${exportStamp()}`, 'Proveedores', supplierExportCols, filteredSuppliers),
                },
                {
                  label: 'PDF',
                  kind: 'pdf',
                  onClick: () =>
                    exportToPdf({
                      filename: `proveedores_${exportStamp()}`,
                      title: 'Directorio de Proveedores',
                      subtitle: `${filteredSuppliers.length} proveedor(es)`,
                      columns: supplierExportCols,
                      rows: filteredSuppliers,
                    }),
                },
              ]}
            />
          </div>
        </BentoCard>

        <div className="grid gap-4 lg:grid-cols-12">
          <BentoCard largeRadius className="overflow-hidden lg:col-span-12">
            {filteredSuppliers.length === 0 ? (
              <div className="space-y-3 p-8 text-center">
                <p className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                  No se encontraron proveedores con ese criterio.
                </p>
                <button type="button" className="btn btn-primary text-sm" onClick={openCreateSupplierModal}>
                  <Plus size={16} /> Registrar Proveedor
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Empresa / Proveedor</th>
                      <th>RUC</th>
                      <th>Teléfono</th>
                      <th>Contacto</th>
                      <th>Dirección</th>
                      <th>Estado</th>
                      <th className="text-right">Compras</th>
                      <th className="text-right">Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredSuppliers.map((s) => {
                      const stats = supplierPurchaseStats.get(s.id);
                      return (
                        <tr
                          key={s.id}
                          style={{
                            backgroundColor: viewingSupplier?.id === s.id ? 'var(--surface-muted)' : undefined,
                          }}
                        >
                          <td>
                            <button
                              type="button"
                              onClick={() => setViewingSupplier(s)}
                              className="cursor-pointer border-0 bg-transparent p-0 text-left font-bold hover:underline"
                              style={{ color: 'var(--ink)' }}
                            >
                              {s.name}
                            </button>
                            {s.email && (
                              <div className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                                {s.email}
                              </div>
                            )}
                          </td>
                          <td className="font-semibold tabular-nums">{s.tax_id ?? '-'}</td>
                          <td className="tabular-nums">{s.phone ?? '-'}</td>
                          <td className="font-medium">{s.contact_name ?? '-'}</td>
                          <td className="max-w-[200px] truncate text-xs font-medium" title={s.address ?? ''}>
                            {s.address ?? '-'}
                          </td>
                          <td>
                            <span
                              className="inline-flex rounded-full border px-2.5 py-0.5 text-xs font-bold"
                              style={{
                                backgroundColor: s.active ? 'var(--ok-bg)' : 'var(--surface-muted)',
                                borderColor: s.active ? 'var(--ok-border)' : 'var(--border-strong)',
                                color: s.active ? 'var(--ok-ink)' : 'var(--ink-muted)',
                              }}
                            >
                              {s.active ? 'Activo' : 'Inactivo'}
                            </span>
                          </td>
                          <td className="text-right tabular-nums">
                            <div className="font-bold">{formatMoney(stats?.total ?? 0)}</div>
                            <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                              {stats?.count ?? 0} factura(s)
                            </div>
                          </td>
                          <td className="text-right">
                            <ActionsMenu
                              items={[
                                { label: 'Ver', icon: <Eye size={15} />, onClick: () => setViewingSupplier(s) },
                                { label: 'Editar', icon: <Edit3 size={15} />, onClick: () => openEditSupplierModal(s) },
                                { label: 'Nueva compra', icon: <ShoppingBag size={15} />, onClick: () => startPurchaseForSupplier(s), hidden: !s.active },
                                {
                                  label: s.active ? 'Desactivar' : 'Activar',
                                  icon: <Power size={15} />,
                                  onClick: () => void handleToggleSupplierActive(s),
                                },
                                { label: 'Eliminar', icon: <Trash2 size={15} />, onClick: () => void handleDeleteSupplier(s), danger: true },
                              ]}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </BentoCard>

        </div>

        {renderSupplierDetailModal()}
        {renderSupplierModal()}
      </BentoGrid>
    );
  }

  // =========================================================================
  // MODAL GRANDE: FICHA COMPLETA DEL PROVEEDOR
  // =========================================================================
  function renderSupplierDetailModal() {
    const sup = viewingSupplier;
    if (!sup) return null;
    const supPurchases = purchases.filter((p) => p.supplier_id === sup.id);
    const stats = supplierPurchaseStats.get(sup.id);
    return (
      <LargeModal
        open
        onClose={() => setViewingSupplier(null)}
        title={sup.name}
        subtitle={`RUC: ${sup.tax_id ?? 'No registrado'} · ${sup.active ? 'Activo' : 'Inactivo'}`}
        actions={
          <>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setViewingSupplier(null);
                openEditSupplierModal(sup);
              }}
            >
              <Edit3 size={16} /> Editar
            </button>
            {sup.active && (
              <button type="button" className="btn btn-primary" onClick={() => startPurchaseForSupplier(sup)}>
                <ShoppingBag size={16} /> Nueva compra
              </button>
            )}
            <button type="button" className="btn" onClick={() => void handleToggleSupplierActive(sup)}>
              <Power size={16} /> {sup.active ? 'Desactivar' : 'Activar'}
            </button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <InfoCell label="Contacto">{sup.contact_name ?? 'Sin especificar'}</InfoCell>
          <InfoCell label="Teléfono">{sup.phone ?? 'Sin especificar'}</InfoCell>
          <InfoCell label="Correo">{sup.email ?? 'Sin especificar'}</InfoCell>
          <InfoCell label="Dirección">{sup.address ?? 'Sin especificar'}</InfoCell>
          <InfoCell label="Facturas de compra">{stats?.count ?? 0}</InfoCell>
          <InfoCell label="Total comprado">{formatMoney(stats?.total ?? 0)}</InfoCell>
          <InfoCell label="Última compra">{stats?.lastDate ?? '—'}</InfoCell>
        </div>

        <div>
          <h3 className="form-section-title mb-2">Historial de compras ({supPurchases.length})</h3>
          {supPurchases.length === 0 ? (
            <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
              Aún no se registran facturas de compra para este proveedor.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
              <table className="data-table w-full text-sm">
                <thead>
                  <tr className="text-left">
                    <th>N° factura</th>
                    <th>Fecha</th>
                    <th className="text-right">Artículos</th>
                    <th className="text-right">Total</th>
                    <th className="text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {supPurchases.map((p) => (
                    <tr key={p.id}>
                      <td className="font-bold">{p.invoice_number || 'Sin N° factura'}</td>
                      <td className="tabular-nums">{p.invoice_date}</td>
                      <td className="text-right tabular-nums">{(itemsByPurchaseId.get(p.id) ?? []).length}</td>
                      <td className="text-right font-bold tabular-nums">{formatMoney(p.total)}</td>
                      <td className="text-right">
                        <button
                          type="button"
                          className="btn min-h-0 px-2.5 py-1.5 text-xs"
                          onClick={() => {
                            setViewingSupplier(null);
                            setViewingPurchase(p);
                          }}
                        >
                          <Eye size={14} /> Ver
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </LargeModal>
    );
  }

  // =========================================================================
  // MODAL REUTILIZABLE DE PROVEEDOR
  // =========================================================================
  function renderSupplierModal() {
    if (!supplierModalOpen) return null;
    return (
      <div
        className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
        aria-label="Formulario de proveedor"
      >
        <form onSubmit={handleSaveSupplier} className="modal-panel w-full max-w-lg space-y-4 p-5">
          <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--divider)' }}>
            <h2 className="text-lg font-bold">{supForm.id ? 'Editar Proveedor' : 'Registrar Nuevo Proveedor'}</h2>
            <button type="button" className="btn min-h-0 p-2" onClick={() => setSupplierModalOpen(false)} aria-label="Cerrar">
              <X size={16} />
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-bold">Nombre / Empresa *</label>
              <input
                required
                className="field-input text-sm"
                placeholder="Ej. Distribuidora Ferretera Nacional S.A."
                value={supForm.name}
                onChange={(e) => setSupForm({ ...supForm, name: e.target.value })}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold">RUC / Identificación fiscal</label>
              <input
                className="field-input text-sm"
                placeholder="Ej. J0310000123456"
                value={supForm.tax_id ?? ''}
                onChange={(e) => setSupForm({ ...supForm, tax_id: e.target.value })}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold">Teléfono</label>
              <input
                className="field-input text-sm"
                placeholder="Ej. 2255-8800"
                value={supForm.phone ?? ''}
                inputMode="numeric"
                maxLength={8}
                pattern="\d{8}"
                title="Número de teléfono de 8 dígitos"
                onChange={(e) => setSupForm({ ...supForm, phone: e.target.value.replace(/\D/g, '').slice(0, 8) })}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold">Ejecutivo / Contacto</label>
              <input
                className="field-input text-sm"
                placeholder="Nombre del asesor comercial"
                value={supForm.contact_name ?? ''}
                onChange={(e) => setSupForm({ ...supForm, contact_name: e.target.value })}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold">Correo electrónico</label>
              <input
                type="email"
                className="field-input text-sm"
                placeholder="ventas@proveedor.com"
                value={supForm.email ?? ''}
                onChange={(e) => setSupForm({ ...supForm, email: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-bold">Dirección</label>
              <input
                className="field-input text-sm"
                placeholder="Dirección física o bodega del proveedor"
                value={supForm.address ?? ''}
                onChange={(e) => setSupForm({ ...supForm, address: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={supForm.active ?? true}
                  onChange={(e) => setSupForm({ ...supForm, active: e.target.checked })}
                />
                Proveedor activo para compras y reposición
              </label>
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t pt-3" style={{ borderColor: 'var(--divider)' }}>
            <button type="button" className="btn text-sm" onClick={() => setSupplierModalOpen(false)}>
              Cancelar
            </button>
            <button type="submit" disabled={busy} className="btn btn-primary text-sm">
              {busy ? 'Guardando...' : 'Guardar Proveedor'}
            </button>
          </div>
        </form>
      </div>
    );
  }

  // =========================================================================
  // VISTA PRINCIPAL: MÓDULO DE COMPRAS (/purchases)
  // =========================================================================
  return (
    <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Módulo de Compras</h1>
          <p className="mt-0.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
            Recepción de facturas de proveedor, incremento automático de stock en Kardex y actualización de costos unitarios
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <PillTabs
            layoutId="purchases-module-tabs"
            value={tab}
            onChange={goTab}
            options={[
              { value: 'history', label: 'Historial de Compras', icon: <FileText size={14} />, count: purchases.length },
              { value: 'new', label: 'Registrar Compra', icon: <Truck size={14} /> },
            ]}
          />
          <button type="button" className="btn text-sm" onClick={() => navigate('/suppliers')}>
            <Building2 size={16} /> Proveedores ({catalog.suppliers.length})
          </button>
          {tab !== 'new' && (
            <button type="button" className="btn btn-charge text-sm font-bold" onClick={() => goTab('new')}>
              <Plus size={17} strokeWidth={2.5} /> Nueva Compra
            </button>
          )}
        </div>
      </div>

      {/* KPIs de Compras */}
      <div className="grid gap-3.5 sm:grid-cols-3">
        <BentoCard hero className="flex flex-col justify-between p-4">
          <div className="flex items-center justify-between text-sm">
            <span className="font-semibold" style={{ color: 'var(--hero-muted)' }}>
              Inversión en compras (vista)
            </span>
            <Truck size={16} style={{ color: 'var(--hero-muted)' }} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={purchaseStats.investedTotal} format="currency" />
          </div>
          <div className="mt-2 text-xs font-medium tabular-nums" style={{ color: 'var(--hero-muted)' }}>
            IVA soportado: {formatMoney(purchaseStats.taxSum)}
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4" onClick={() => goTab('history')}>
          <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            <span>Facturas de compra registradas</span>
            <FileText size={16} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={filteredPurchases.length} format="integer" />
          </div>
          <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
            {purchaseStats.latestDate ? `Última recepción: ${purchaseStats.latestDate}` : 'Sin recepciones previas'}
          </div>
        </BentoCard>

        <BentoCard className="flex flex-col justify-between p-4" onClick={() => navigate('/suppliers')}>
          <div className="flex items-center justify-between text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
            <span>Proveedores activos</span>
            <Building2 size={16} />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight">
            <AnimatedCounter value={catalog.suppliers.filter((s) => s.active).length} format="integer" />
          </div>
          <div className="mt-2 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
            Administrar directorio de proveedores →
          </div>
        </BentoCard>
      </div>

      {/* Alertas de reducción de margen bajo el mínimo esperado (RF-27) */}
      {marginWarnings.length > 0 && (
        <div
          className="space-y-2 rounded-2xl border p-4 text-sm"
          style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-ink)' }}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 font-bold">
              <AlertTriangle size={16} /> El nuevo costo redujo el margen comercial por debajo del mínimo configurado:
            </div>
            <button type="button" className="text-xs font-bold underline" onClick={() => setMarginWarnings([])}>
              Ocultar aviso
            </button>
          </div>
          <div className="space-y-1.5 text-xs">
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
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3" style={{ borderColor: 'var(--divider)' }}>
              <div>
                <h2 className="text-lg font-bold">Registrar Nueva Compra</h2>
                <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                  Al guardar, las existencias se incrementan automáticamente en el inventario y Kardex
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn btn-primary min-h-0 px-3 py-1.5 text-xs" onClick={() => setImportOpen(true)}>
                  <FileSpreadsheet size={14} /> Importar factura (CSV/Excel)
                </button>
                <button type="button" className="btn min-h-0 px-3 py-1.5 text-xs" onClick={openCreateSupplierModal}>
                  <Plus size={14} /> Nuevo Proveedor
                </button>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="lg:col-span-2">
                <label className="mb-1 block text-xs font-bold">Proveedor</label>
                <SearchableSelect className="field-input text-sm" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                  <option value="">Compra directa / sin proveedor asignado</option>
                  {catalog.suppliers
                    .filter((s) => s.active || s.id === supplierId)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} {s.tax_id ? `(${s.tax_id})` : ''}
                      </option>
                    ))}
                </SearchableSelect>
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold">N° Factura / Referencia</label>
                <input
                  className="field-input text-sm"
                  placeholder="Ej. FAC-00482"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold">Fecha de compra</label>
                <input
                  type="date"
                  required
                  className="field-input text-sm tabular-nums"
                  value={invoiceDate}
                  onChange={(e) => setInvoiceDate(e.target.value)}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold">Actualización de costo</label>
                <select
                  className="field-input text-sm"
                  value={updateCost ? costMethod : 'none'}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === 'none') {
                      setUpdateCost(false);
                    } else {
                      setUpdateCost(true);
                      setCostMethod(val as 'average' | 'last');
                    }
                  }}
                >
                  <option value="average">Costo promedio ponderado</option>
                  <option value="last">Último costo de compra</option>
                  <option value="none">Mantener costo actual</option>
                </select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-12">
              <div className="sm:col-span-5">
                <label className="mb-1 block text-xs font-bold">Buscador rápido de productos para agregar</label>
                <AutocompleteSearch
                  inputClassName="text-sm"
                  placeholder="Escriba nombre, SKU o escanee código de barras..."
                  value={productSearchQ}
                  onChange={setProductSearchQ}
                  suggestions={productSearchHits.map((h) => productSuggestion(h.product))}
                  onSelect={(sug) => handleQuickAddProductToPurchase(sug.key)}
                  onKeyDown={handleProductSearchKeyDown}
                />
              </div>

              <div className="sm:col-span-3">
                <label className="mb-1 block text-xs font-bold">Origen del pago</label>
                <select
                  className="field-input text-sm font-semibold"
                  value={paySource}
                  onChange={(e) => setPaySource(e.target.value as 'external' | 'register')}
                >
                  <option value="external">Fuera de caja (otros fondos)</option>
                  <option value="register" disabled={!hasOpenSession}>
                    Efectivo de caja{hasOpenSession ? '' : ' (caja cerrada)'}
                  </option>
                </select>
                <p className="mt-1 text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                  {paySource === 'register'
                    ? 'Se registra una salida de efectivo en la caja abierta.'
                    : 'No afecta el efectivo de caja; sí cuenta en el Dashboard.'}
                </p>
              </div>

              <div className="sm:col-span-4">
                <label className="mb-1 block text-xs font-bold">Notas / Observaciones de recepción</label>
                <input
                  className="field-input text-sm"
                  placeholder="Ej. Pedido quincenal recibido conforme"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
              <table className="data-table">
                <thead>
                  <tr className="text-left">
                    <th>Producto</th>
                    <th>Código de barras</th>
                    <th>Unidad de compra</th>
                    <th className="text-right">Cantidad</th>
                    <th className="text-right">Costo (sin IVA)</th>
                    <th className="text-right">Costo con IVA</th>
                    <th className="text-right">Precio de venta</th>
                    <th className="text-right">Subtotal</th>
                    <th className="text-right">Incremento stock</th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, idx) => {
                    const prod = catalog.products.find((p) => p.id === line.product_id);
                    const prodBrand = prod?.brand_id ? catalog.brands.find((b) => b.id === prod.brand_id)?.name ?? '' : '';
                    const baseUnit = catalog.units.find((u) => u.id === prod?.base_unit_id);
                    const baseQty = round3((line.quantity || 0) * (line.factor || 1));
                    const baseCost = line.factor > 0 ? (line.unit_cost || 0) / line.factor : 0;
                    const lineTotal = round2((line.quantity || 0) * (line.unit_cost || 0));

                    return (
                      <tr key={line.id}>
                        <td className="align-top">
                          <div className="min-w-[240px] text-sm font-bold leading-snug">
                            {prod ? prod.name : line.pending_name ?? 'Producto no encontrado'}
                            {prodBrand && (
                              <span className="ml-1 font-semibold" style={{ color: 'var(--brand-blue, var(--ink-muted))' }}>
                                · {prodBrand}
                              </span>
                            )}
                          </div>
                          {!prod && line.pending_name && (
                            <div className="text-xs font-bold" style={{ color: 'var(--warn-ink)' }}>
                              Producto nuevo · se crea al registrar la compra
                            </div>
                          )}
                          {prod && (prod.sku || prod.barcode) && (
                            <div className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                              {[prod.sku && `SKU ${prod.sku}`, prod.barcode && `Cód. barras ${prod.barcode}`].filter(Boolean).join(' · ')}
                            </div>
                          )}
                          {prod && (
                            <div className="mt-1 text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                              Stock actual: {formatQty(prod.stock)} {baseUnit?.abbreviation ?? 'und'}
                            </div>
                          )}
                        </td>

                        <td className="align-top" data-scan-isolated="true">
                          <input
                            className="field-input w-40 font-mono text-sm font-semibold"
                            placeholder={prod?.sku ? `SKU ${prod.sku}` : 'Escanee o escriba'}
                            aria-label={`Código de barras de ${prod?.name ?? 'la fila'}`}
                            title="Haga clic aquí y escanee: la lectura queda solo en este campo"
                            data-barcode-passthrough="true"
                            data-scan-isolated="true"
                            autoComplete="off"
                            value={line.barcode}
                            onChange={(e) => {
                              const value = e.target.value;
                              setLines((prev) => prev.map((l) => (l.id === line.id ? { ...l, barcode: value } : l)));
                            }}
                            onKeyDown={(e) => {
                              // El Enter automático del escáner no envía el formulario ni dispara búsquedas
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                e.stopPropagation();
                              }
                            }}
                          />
                        </td>

                        <td className="align-top">
                          <span className="min-w-[110px] text-sm font-semibold">
                            {prod || line.pending_name ? (line.factor === 1 ? line.unit_name : `${line.unit_name} (x${formatQty(line.factor)})`) : '—'}
                          </span>
                        </td>

                        <td className="text-right align-top">
                          <input
                            type="number"
                            min={qtyAllowsDecimal(line.product_id) ? 0.001 : 1}
                            step={qtyAllowsDecimal(line.product_id) ? '0.001' : '1'}
                            className="field-input ml-auto w-24 text-right text-sm font-semibold tabular-nums"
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
                            min={0}
                            step="0.01"
                            className="field-input ml-auto w-28 text-right text-sm font-semibold tabular-nums"
                            aria-label="Costo del producto sin IVA"
                            value={line.unit_cost}
                            onChange={(e) => {
                              const copy = [...lines];
                              copy[idx] = { ...line, unit_cost: Number(e.target.value) };
                              setLines(copy);
                            }}
                          />
                        </td>

                        <td className="text-right align-top">
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            className="field-input ml-auto w-28 text-right text-sm tabular-nums"
                            aria-label="Costo con IVA"
                            title={`Calculado automáticamente con IVA ${purchaseTaxRate}%`}
                            value={round2((line.unit_cost || 0) * (1 + purchaseTaxRate / 100))}
                            onChange={(e) => {
                              const copy = [...lines];
                              copy[idx] = {
                                ...line,
                                unit_cost: Math.round((Number(e.target.value) / (1 + purchaseTaxRate / 100)) * 10000) / 10000,
                              };
                              setLines(copy);
                            }}
                          />
                        </td>

                        <td className="text-right align-top font-semibold tabular-nums">
                          {prod ? formatMoney(salePriceFor(prod.id, line.unit_name, line.factor, prod.price)) : '—'}
                        </td>

                        <td className="text-right align-top font-bold tabular-nums">{formatMoney(lineTotal)}</td>

                        <td className="text-right align-top tabular-nums">
                          <div className="font-bold" style={{ color: 'var(--ok-ink)' }}>
                            +{formatQty(baseQty)} {baseUnit?.abbreviation ?? 'und'}
                          </div>
                          <div className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                            {updateCost ? `Base: ${formatMoney(baseCost)}` : 'Costo sin cambio'}
                          </div>
                        </td>

                        <td className="align-top">
                          <button
                            type="button"
                            className="btn btn-danger min-h-0 px-2 py-1.5"
                            onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                            aria-label="Eliminar renglón"
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {lines.length === 0 && (
                    <tr>
                      <td colSpan={10} className="py-8 text-center text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                        Agregue productos con el buscador rápido o con «Importar factura (CSV/Excel)».
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn btn-danger text-sm" onClick={handleCancelPurchase} disabled={busy}>
                  <X size={15} /> Cancelar compra
                </button>
                <button type="button" className="btn text-sm" onClick={handleClearPurchase} disabled={busy}>
                  <Trash2 size={15} /> Limpiar
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-sm">
                <div className="text-right text-sm font-semibold tabular-nums leading-tight">
                  <div>
                    Subtotal (sin IVA): <b>{formatMoney(subtotal)}</b>
                  </div>
                  <div title={`IVA ${purchaseTaxRate}% calculado siempre sobre el subtotal`}>
                    IVA {purchaseTaxRate}%: <b>{formatMoney(effectiveTax)}</b>
                  </div>
                </div>
                <div
                  className="rounded-xl border px-4 py-2 text-base font-bold tabular-nums"
                  style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--surface-muted)' }}
                >
                  Total: {formatMoney(grandTotal)}
                </div>
                <button type="submit" disabled={busy} className="btn btn-charge text-sm font-bold">
                  <CheckCircle2 size={16} />
                  {busy ? 'Guardando compra...' : 'Guardar Compra e Incrementar Stock'}
                </button>
              </div>
            </div>
          </form>
        </BentoCard>
      )}

      {tab === 'history' && (
        <>
          {/* Barra de búsqueda y filtros de Historial de Compras */}
          <BentoCard className="space-y-3 p-4">
            <div className="grid gap-3 md:grid-cols-12">
              <div className="md:col-span-4">
                <label className="mb-1 block text-xs font-bold">Buscar compra</label>
                <AutocompleteSearch
                  inputClassName="text-sm"
                  placeholder="N° factura, proveedor, producto o nota..."
                  value={purchaseQuery}
                  onChange={setPurchaseQuery}
                  suggestions={
                    purchaseQuery.trim()
                      ? filteredPurchases.slice(0, 8).map((pu) => ({
                          key: pu.id,
                          label: `Factura ${pu.invoice_number || '(sin número)'} · ${
                            pu.supplier_id ? (supplierMap.get(pu.supplier_id)?.name ?? 'Proveedor') : 'Compra directa'
                          }`,
                          sublabel: `${pu.invoice_date} · ${(itemsByPurchaseId.get(pu.id) ?? [])
                            .map((it) => productMap.get(it.product_id)?.name ?? '')
                            .filter(Boolean)
                            .join(', ')}`,
                          meta: formatMoney(pu.total),
                          icon: <FileText size={15} />,
                        }))
                      : []
                  }
                  onSelect={(sug) => {
                    const pu = purchases.find((x) => x.id === sug.key);
                    if (pu) setViewingPurchase(pu);
                  }}
                />
              </div>

              <div className="md:col-span-3">
                <label className="mb-1 block text-xs font-bold">Proveedor</label>
                <SearchableSelect
                  className="field-input text-sm"
                  value={filterSupplierId}
                  onChange={(e) => setFilterSupplierId(e.target.value)}
                >
                  <option value="all">Todos los proveedores</option>
                  <option value="direct">Compra directa (sin proveedor)</option>
                  {catalog.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </SearchableSelect>
              </div>

              <div className="md:col-span-2">
                <label className="mb-1 block text-xs font-bold">Fecha desde</label>
                <input
                  type="date"
                  className="field-input text-sm tabular-nums"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                />
              </div>

              <div className="md:col-span-2">
                <label className="mb-1 block text-xs font-bold">Fecha hasta</label>
                <input
                  type="date"
                  className="field-input text-sm tabular-nums"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                />
              </div>

              <div className="md:col-span-1 flex items-end">
                <select
                  className="field-input text-xs"
                  value={methodFilter}
                  onChange={(e) => setMethodFilter(e.target.value as 'all' | 'average' | 'last')}
                  title="Método de costo"
                >
                  <option value="all">Costo: Todos</option>
                  <option value="average">Promedio</option>
                  <option value="last">Último</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <ExportMenu
                disabled={filteredPurchases.length === 0}
                options={[
                  {
                    label: 'Excel (una fila por compra)',
                    kind: 'xlsx',
                    onClick: () => exportToXlsx(`compras_${exportStamp()}`, 'Compras', purchaseExportCols, filteredPurchases),
                  },
                  { label: 'Excel detalle por artículo', kind: 'xlsx', onClick: exportPurchasesDetail },
                  { label: 'PDF resumen', kind: 'pdf', onClick: exportPurchasesPdf },
                ]}
              />
            {(purchaseQuery || filterSupplierId !== 'all' || dateFrom || dateTo || methodFilter !== 'all') && (
              <div className="flex justify-end">
                <button
                  type="button"
                  className="btn min-h-0 px-3 py-1 text-xs"
                  onClick={() => {
                    setPurchaseQuery('');
                    setFilterSupplierId('all');
                    setDateFrom('');
                    setDateTo('');
                    setMethodFilter('all');
                  }}
                >
                  <X size={13} /> Limpiar filtros
                </button>
              </div>
            )}
            </div>
          </BentoCard>

          <BentoCard largeRadius className="overflow-hidden">
            {loading ? (
              <div className="p-8 text-center text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                Cargando historial de compras...
              </div>
            ) : filteredPurchases.length === 0 ? (
              <div className="space-y-3 p-8 text-center">
                <p className="text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                  No hay compras que coincidan con la búsqueda o filtros seleccionados.
                </p>
                <button type="button" className="btn btn-charge text-sm font-bold" onClick={() => goTab('new')}>
                  <Plus size={16} /> Registrar Primera Compra
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Fecha</th>
                      <th>N° Factura / Ref.</th>
                      <th>Proveedor</th>
                      <th>Productos</th>
                      <th>Método costo</th>
                      <th className="text-right">Subtotal</th>
                      <th className="text-right">IVA</th>
                      <th className="text-right">Total</th>
                      <th className="text-right">Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPurchases.map((p) => {
                      const pItems = itemsByPurchaseId.get(p.id) ?? [];
                      return (
                        <tr key={p.id}>
                          <td className="tabular-nums">{p.invoice_date}</td>
                          <td>
                            <button
                              type="button"
                              onClick={() => setViewingPurchase(p)}
                              className="cursor-pointer border-0 bg-transparent p-0 font-bold hover:underline"
                              style={{ color: 'var(--ink)' }}
                            >
                              {p.invoice_number || 'Sin número'}
                            </button>
                          </td>
                          <td className="font-semibold">
                            {p.supplier_id ? (supplierMap.get(p.supplier_id)?.name ?? 'Proveedor') : 'Compra directa'}
                          </td>
                          <td className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                            {pItems.length > 0 ? `${pItems.length} renglón(es)` : 'Ver detalle'}
                          </td>
                          <td>
                            <span className="status-pill">
                              {p.cost_method === 'average' ? 'Promedio ponderado' : 'Último costo'}
                            </span>
                          </td>
                          <td className="text-right tabular-nums">{formatMoney(p.subtotal)}</td>
                          <td className="text-right tabular-nums">{formatMoney(p.tax_total)}</td>
                          <td className="text-right font-bold tabular-nums">{formatMoney(p.total)}</td>
                          <td className="text-right">
                            <ActionsMenu
                              items={[
                                { label: 'Ver detalle', icon: <Eye size={15} />, onClick: () => setViewingPurchase(p) },
                                { label: 'Exportar PDF', icon: <Download size={15} />, onClick: () => handleExportPurchasePdf(p) },
                                {
                                  label: 'Editar compra',
                                  icon: <Edit3 size={15} />,
                                  onClick: () => setEditingPurchase(p),
                                  hidden: !isAdmin,
                                  disabled: p.id.startsWith('offline-'),
                                  title: p.id.startsWith('offline-') ? 'Pendiente de sincronizar' : undefined,
                                },
                                {
                                  label: 'Eliminar compra',
                                  icon: <Trash2 size={15} />,
                                  onClick: () => setDeletingPurchase(p),
                                  danger: true,
                                  hidden: !isAdmin,
                                  disabled: p.id.startsWith('offline-'),
                                  title: p.id.startsWith('offline-') ? 'Pendiente de sincronizar' : undefined,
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
            )}
          </BentoCard>
        </>
      )}

      {/* Modal detalle de una compra */}
      {viewingPurchase && (
        <div
          className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Detalle de factura de compra"
        >
          <div className="modal-panel flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden">
            <div className="flex items-center justify-between border-b px-5 py-4" style={{ borderColor: 'var(--divider)' }}>
              <div>
                <h2 className="text-lg font-bold">
                  Compra {viewingPurchase.invoice_number ? `#${viewingPurchase.invoice_number}` : '(Sin número)'}
                </h2>
                <p className="text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                  Proveedor:{' '}
                  {viewingPurchase.supplier_id
                    ? (supplierMap.get(viewingPurchase.supplier_id)?.name ?? 'Proveedor')
                    : 'Compra directa'}{' '}
                  · Fecha: {viewingPurchase.invoice_date}
                </p>
              </div>
              <button type="button" className="btn min-h-0 p-2" onClick={() => setViewingPurchase(null)} aria-label="Cerrar">
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-5 text-sm">
              <div className="text-xs font-semibold">
                Origen del pago: {viewingPurchase.paid_from_register ? 'Efectivo de caja' : 'Fuera de caja'}
              </div>
              {viewingPurchase.notes && (
                <div
                  className="rounded-xl border px-3.5 py-2.5 text-xs font-medium"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-muted)' }}
                >
                  <strong>Notas:</strong> {viewingPurchase.notes}
                </div>
              )}

              <div className="overflow-hidden rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Producto</th>
                      <th>Unidad compra</th>
                      <th className="text-right">Cant.</th>
                      <th className="text-right">Ingreso stock</th>
                      <th className="text-right">Costo Unit.</th>
                      <th className="text-right">Costo base (Ant → Nuevo)</th>
                      <th className="text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(itemsByPurchaseId.get(viewingPurchase.id) ?? []).length === 0 ? (
                      <tr>
                        <td colSpan={7} className="text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
                          Registro histórico resumido sin desglose de renglones.
                        </td>
                      </tr>
                    ) : (
                      (itemsByPurchaseId.get(viewingPurchase.id) ?? []).map((it) => {
                        const prod = productMap.get(it.product_id);
                        return (
                          <tr key={it.id}>
                            <td className="font-semibold">{prod?.name ?? it.product_id}</td>
                            <td>
                              {it.unit_name} {it.factor !== 1 ? `(×${it.factor})` : ''}
                            </td>
                            <td className="text-right tabular-nums">{formatQty(it.quantity)}</td>
                            <td className="text-right font-bold tabular-nums" style={{ color: 'var(--ok-ink)' }}>
                              +{formatQty(it.base_quantity)}
                            </td>
                            <td className="text-right tabular-nums">{formatMoney(it.unit_cost)}</td>
                            <td className="text-right text-xs tabular-nums">
                              {formatMoney(it.previous_cost)} → <strong>{formatMoney(it.new_cost)}</strong>
                            </td>
                            <td className="text-right font-bold tabular-nums">{formatMoney(it.total)}</td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-4 text-sm" style={{ borderColor: 'var(--divider)' }}>
              <div className="space-x-4 tabular-nums">
                <span>Subtotal: {formatMoney(viewingPurchase.subtotal)}</span>
                <span>IVA: {formatMoney(viewingPurchase.tax_total)}</span>
                <strong className="text-base">Total: {formatMoney(viewingPurchase.total)}</strong>
              </div>
              <div className="flex gap-2">
                <button type="button" className="btn text-xs" onClick={() => handleExportPurchasePdf(viewingPurchase)}>
                  <Download size={14} /> Exportar PDF
                </button>
                <button type="button" className="btn btn-primary text-xs" onClick={() => setViewingPurchase(null)}>
                  Cerrar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {renderSupplierModal()}

      <PurchaseEditModal
        purchase={editingPurchase}
        items={editingPurchase ? (itemsByPurchaseId.get(editingPurchase.id) ?? []) : []}
        products={catalog.products}
        suppliers={catalog.suppliers}
        taxRate={purchaseTaxRate}
        openSessionId={hasOpenSession ? (activeSession?.id ?? null) : null}
        onClose={() => setEditingPurchase(null)}
        onSaved={(msg) => {
          setEditingPurchase(null);
          notify(msg, 'ok');
          void loadHistory();
          void refreshCatalog();
        }}
      />

      <PurchaseDeleteModal
        purchase={deletingPurchase}
        items={deletingPurchase ? (itemsByPurchaseId.get(deletingPurchase.id) ?? []) : []}
        products={catalog.products}
        onClose={() => setDeletingPurchase(null)}
        onDeleted={(msg, impacts) => {
          if (viewingPurchase?.id === deletingPurchase?.id) setViewingPurchase(null);
          setDeletingPurchase(null);
          notify(msg, impacts.some((i) => i.clamped) ? 'warn' : 'ok');
          void loadHistory();
          void refreshCatalog();
        }}
      />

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

      <PurchaseImportModal
        open={importOpen}
        initialSupplierId={supplierId}
        initialInvoiceNumber={invoiceNumber}
        initialInvoiceDate={invoiceDate}
        purchaseTaxRate={purchaseTaxRate}
        onClose={() => setImportOpen(false)}
        onImported={(r) => void handleImportedLines(r)}
      />
    </BentoGrid>
  );
}
