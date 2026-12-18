import { defaultUnit as pickDefaultUnit } from '@/lib/defaultUnit';
import { useEffect, useState } from 'react';
import { Download, FileSpreadsheet, Upload, X } from 'lucide-react';
import * as XLSX from 'xlsx';
import { sheetRowsKeepingCodes } from '@/lib/sheetRows';
import { createQuickTaxon, saveProductComplete } from '@/services/posBackend';
import type { CatalogBundle } from '@/types/domain';

interface ProductImportModalProps {
  open: boolean;
  branchId: string;
  defaultTaxRate: number;
  catalog: CatalogBundle;
  onClose: () => void;
  onCatalogRefresh: () => Promise<void>;
  onFinished: (summary: string, hadErrors: boolean) => void;
}

interface ColumnSpec {
  key: string;
  required: boolean;
  description: string;
  example: string;
  aliases: string[];
}

// Plantilla alineada al formulario de Producto (sin IVA en ventas); precio_2 y precio_3 son opcionales
const COLUMNS: ColumnSpec[] = [
  { key: 'nombre', required: true, description: 'Nombre comercial del producto.', example: 'Cinta teflón 1/2"', aliases: ['producto', 'name'] },
  {
    key: 'precio_venta',
    required: true,
    description: 'Precio de venta (número, ej. 15.50). 0 = sin precio (no se podrá vender hasta asignarlo).',
    example: '15',
    aliases: ['precio1', 'precio_1', 'precio', 'precio_de_venta'],
  },
  { key: 'precio_2', required: false, description: 'Precio de venta 2 (opcional). Vacío = sin precio 2.', example: '14', aliases: ['precio2', 'precio_venta_2'] },
  { key: 'precio_3', required: false, description: 'Precio de venta 3 (opcional). Vacío = sin precio 3.', example: '13.5', aliases: ['precio3', 'precio_venta_3'] },
  {
    key: 'costo',
    required: false,
    description: 'Precio de compra SIN IVA por unidad (número). El sistema le suma el IVA de compra. Vacío = 0.',
    example: '8.5',
    aliases: ['costo_base', 'precio_compra', 'precio_de_compra', 'costo_sin_iva'],
  },
  { key: 'codigo_barras', required: false, description: 'Código de barras (EAN/UPC). No debe repetirse.', example: '7501206612345', aliases: ['codigo', 'barcode'] },
  { key: 'sku', required: false, description: 'Código interno (SKU). Vacío = se genera automático (ej. FON-0001).', example: 'TEF-12', aliases: [] },
  { key: 'categoria', required: false, description: 'Nombre de la Categoría. Si no existe se crea automáticamente.', example: 'Fontanería y PVC', aliases: [] },
  { key: 'marca', required: false, description: 'Nombre de la Marca. Si no existe se crea automáticamente.', example: 'Truper', aliases: [] },
  {
    key: 'unidad',
    required: false,
    description: 'Nombre o abreviatura de una Unidad ya registrada (und, lb, kg, mts...). Vacío = Unidad (und).',
    example: 'und',
    aliases: ['unidad_medida'],
  },
  { key: 'stock_inicial', required: false, description: 'Existencia inicial (se registra en Kardex). Vacío = 0.', example: '60', aliases: ['stock', 'existencia'] },
  { key: 'stock_minimo', required: false, description: 'Existencia mínima para alertas de reorden. Vacío = 0.', example: '20', aliases: ['minimo'] },
  { key: 'descripcion', required: false, description: 'Descripción o detalle del producto.', example: 'Rollo 12 m alta densidad', aliases: [] },
];

/** Prefijo de 3 letras sin tildes a partir del nombre de la categoría (GEN si no hay). */
function skuPrefixFrom(text: string | undefined): string {
  const clean = (text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z]/g, '')
    .toUpperCase();
  return clean.slice(0, 3) || 'GEN';
}

const MAX_ROWS = 2000;

function normHeader(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).trim().replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
}

function norm(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
}

export function ProductImportModal({
  open,
  branchId,
  defaultTaxRate,
  catalog,
  onClose,
  onCatalogRefresh,
  onFinished,
}: ProductImportModalProps) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [fatal, setFatal] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFile(null);
    setBusy(false);
    setProgress('');
    setErrors([]);
    setFatal(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  const downloadTemplate = () => {
    const header = COLUMNS.map((c) => c.key).join(',');
    const example = COLUMNS.map((c) => `"${c.example.replace(/"/g, '""')}"`).join(',');
    const blob = new Blob(['\uFEFF' + header + '\n' + example + '\n'], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'plantilla-importar-productos.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = async () => {
    if (!file) return;
    setBusy(true);
    setFatal(null);
    setErrors([]);
    setProgress('Leyendo archivo...');
    try {
      const isCsv = file.name.toLowerCase().endsWith('.csv');
      const wb = isCsv
        ? XLSX.read(await file.text(), { type: 'string' })
        : XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      if (!sheet) throw new Error('El archivo no contiene hojas con datos.');
      const rawRows = sheetRowsKeepingCodes(sheet);
      if (rawRows.length === 0) throw new Error('El archivo no tiene filas de productos.');
      if (rawRows.length > MAX_ROWS) throw new Error(`El archivo excede el máximo de ${MAX_ROWS} filas por importación.`);

      // Mapa de encabezados del archivo -> clave canónica
      const aliasMap = new Map<string, string>();
      for (const col of COLUMNS) {
        aliasMap.set(col.key, col.key);
        for (const a of col.aliases) aliasMap.set(a, col.key);
      }
      const headers = Object.keys(rawRows[0]);
      const headerToKey = new Map<string, string>();
      for (const h of headers) {
        const key = aliasMap.get(normHeader(h));
        if (key) headerToKey.set(h, key);
      }
      const present = new Set(headerToKey.values());
      const missing = COLUMNS.filter((c) => c.required && !present.has(c.key)).map((c) => c.key);
      if (missing.length > 0) throw new Error(`Faltan columnas obligatorias: ${missing.join(', ')}.`);

      const brandIds = new Map(catalog.brands.map((b) => [norm(b.name), b.id]));
      const categoryIds = new Map(catalog.categories.map((c) => [norm(c.name), c.id]));
      const unitByKey = new Map<string, (typeof catalog.units)[number]>();
      for (const u of catalog.units) {
        unitByKey.set(norm(u.name), u);
        unitByKey.set(norm(u.abbreviation), u);
      }
      const defaultUnit = pickDefaultUnit(catalog.units);

      const usedSkus = new Set(catalog.products.map((p) => (p.sku ?? '').toUpperCase()).filter(Boolean));
      let imported = 0;
      const errs: string[] = [];

      for (let i = 0; i < rawRows.length; i += 1) {
        const rowNo = i + 2; // fila 1 = encabezados
        setProgress(`Importando fila ${i + 1} de ${rawRows.length}...`);
        const row: Record<string, unknown> = {};
        for (const [h, v] of Object.entries(rawRows[i])) {
          const key = headerToKey.get(h);
          if (key) row[key] = v;
        }
        const text = (k: string) => String(row[k] ?? '').trim();

        try {
          const name = text('nombre');
          if (!name) throw new Error('El nombre es obligatorio');
          const price1 = toNumber(row.precio_venta);
          if (price1 === null || Number.isNaN(price1) || price1 < 0) throw new Error('Precio de venta obligatorio y numérico');

          const numbers: Record<string, number> = {};
          for (const k of ['costo', 'stock_inicial', 'stock_minimo', 'precio_2', 'precio_3']) {
            const n = toNumber(row[k]);
            if (n !== null && (Number.isNaN(n) || n < 0)) throw new Error(`Valor inválido en "${k}"`);
            numbers[k] = n ?? 0;
          }

          let unit = defaultUnit;
          if (text('unidad')) {
            const found = unitByKey.get(norm(text('unidad')));
            if (!found) throw new Error(`La unidad "${text('unidad')}" no está registrada`);
            unit = found;
          }
          if (!unit) throw new Error('No hay unidades registradas');
          if (!unit.allows_decimal && !Number.isInteger(numbers.stock_inicial)) {
            throw new Error(`La unidad ${unit.abbreviation} no admite decimales en stock inicial`);
          }

          let brandId: string | null = null;
          if (text('marca')) {
            const key = norm(text('marca'));
            brandId = brandIds.get(key) ?? null;
            if (!brandId) {
              const created = await createQuickTaxon('brand', { name: text('marca') });
              brandIds.set(key, created.id);
              brandId = created.id;
            }
          }
          let categoryId: string | null = null;
          if (text('categoria')) {
            const key = norm(text('categoria'));
            categoryId = categoryIds.get(key) ?? null;
            if (!categoryId) {
              const created = await createQuickTaxon('category', { name: text('categoria') });
              categoryIds.set(key, created.id);
              categoryId = created.id;
            }
          }

          let sku = text('sku');
          if (!sku) {
            const prefix = skuPrefixFrom(text('categoria'));
            let n = [...usedSkus].filter((x) => x.startsWith(`${prefix}-`)).length + 1;
            sku = `${prefix}-${String(n).padStart(4, '0')}`;
            while (usedSkus.has(sku)) {
              n += 1;
              sku = `${prefix}-${String(n).padStart(4, '0')}`;
            }
          }
          usedSkus.add(sku.toUpperCase());

          await saveProductComplete({
            branch_id: branchId,
            sku,
            barcode: text('codigo_barras') || null,
            name,
            specs: null,
            description: text('descripcion') || null,
            brand_id: brandId,
            category_id: categoryId,
            subcategory_id: null,
            base_unit_id: unit.id,
            // Sistema anterior: si no se conocía la compra se registraba igual al precio de venta.
            // Ese costo no es real (sumado el IVA daría margen negativo): se guarda en 0.
            cost: Math.round(numbers.costo * 100) === Math.round(price1 * 100) ? 0 : numbers.costo,
            price: price1,
            price2: numbers.precio_2,
            price3: numbers.precio_3,
            is_taxable: true,
            tax_rate: defaultTaxRate,
            min_margin_pct: 20,
            initial_stock: numbers.stock_inicial,
            min_stock: numbers.stock_minimo,
            reorder_qty: 0,
            allow_fraction: unit.allows_decimal,
            price_locked: true,
            is_kit: false,
            aisle: null,
            shelf: null,
            bin: null,
            preferred_supplier_id: null,
            active: true,
            presentations: [],
            aliases: [],
            kitComponents: [],
            relations: [],
          });
          imported += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err);
          errs.push(`Fila ${rowNo}: ${msg}`);
        }
      }

      setProgress('Actualizando catálogo...');
      await onCatalogRefresh();
      setErrors(errs);
      setProgress('');
      const summary = `Importación finalizada: ${imported} producto(s) creados, ${errs.length} fila(s) con error.`;
      onFinished(summary, errs.length > 0);
      if (errs.length === 0) onClose();
    } catch (err) {
      setFatal(err instanceof Error ? err.message : String(err));
      setProgress('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="no-print modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-3"
      role="dialog"
      aria-modal="true"
      aria-label="Importar productos"
    >
      <div className="modal-panel flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b px-5 py-4" style={{ borderColor: 'var(--divider)' }}>
          <div>
            <h2 className="text-2xl font-bold">Importar Productos</h2>
            <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
              Carga masiva desde un archivo Excel (.xlsx, .xls) o CSV
            </p>
          </div>
          <button type="button" className="btn" onClick={onClose} disabled={busy} aria-label="Cerrar">
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          <div className="rounded-xl border p-4 text-sm font-medium" style={{ borderColor: 'var(--divider)', backgroundColor: 'var(--surface-muted)' }}>
            <p className="text-base font-bold">Cómo preparar el archivo</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>La <strong>primera fila</strong> debe contener los nombres de columna exactamente como se indican abajo (sin importar mayúsculas ni tildes).</li>
              <li>Se lee únicamente la <strong>primera hoja</strong> del archivo. Máximo {MAX_ROWS} filas por importación.</li>
              <li>Las columnas marcadas como <strong>Obligatoria</strong> deben existir y tener dato en cada fila.</li>
              <li>Los precios de venta son <strong>finales</strong>; use punto o coma para decimales.</li>
              <li>Si el <strong>costo es igual al precio de venta</strong> (costo desconocido en el sistema anterior), el producto se guarda con costo 0 para no generar margen negativo.</li>
              <li>Las Categorías y Marcas que no existan se crean automáticamente; las Unidades deben estar registradas previamente.</li>
              <li>Las filas con error (código de barras o SKU repetido, datos inválidos) se omiten y se listan al finalizar; el resto se importa.</li>
            </ul>
          </div>

          <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--divider)' }}>
            <table className="data-table">
              <thead>
                <tr className="text-left">
                  <th>Columna</th>
                  <th>Tipo</th>
                  <th>Descripción</th>
                  <th>Ejemplo</th>
                </tr>
              </thead>
              <tbody>
                {COLUMNS.map((c) => (
                  <tr key={c.key}>
                    <td className="font-mono font-bold">{c.key}</td>
                    <td>
                      <span
                        className="inline-flex rounded-full border px-2 py-0.5 text-xs font-bold"
                        style={{
                          backgroundColor: c.required ? 'var(--warn-bg)' : 'var(--surface-muted)',
                          borderColor: c.required ? 'var(--warn-border)' : 'var(--border)',
                          color: c.required ? 'var(--warn-ink)' : 'var(--ink)',
                        }}
                      >
                        {c.required ? 'Obligatoria' : 'Opcional'}
                      </span>
                    </td>
                    <td>{c.description}</td>
                    <td className="font-mono text-xs">{c.example}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn" onClick={downloadTemplate}>
              <Download size={16} /> Descargar plantilla CSV
            </button>
            <label className="btn cursor-pointer">
              <FileSpreadsheet size={16} /> {file ? file.name : 'Seleccionar archivo Excel / CSV'}
              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                className="hidden"
                disabled={busy}
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  setErrors([]);
                  setFatal(null);
                }}
              />
            </label>
          </div>

          {fatal && (
            <div
              className="rounded border px-3 py-2 text-sm font-semibold"
              style={{ backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}
              role="alert"
            >
              {fatal}
            </div>
          )}
          {errors.length > 0 && (
            <div className="rounded-xl border p-3" style={{ borderColor: 'var(--warn-border)', backgroundColor: 'var(--warn-bg)' }}>
              <p className="text-sm font-bold" style={{ color: 'var(--warn-ink)' }}>
                {errors.length} fila(s) no se importaron:
              </p>
              <ul className="mt-1 max-h-48 list-disc space-y-0.5 overflow-y-auto pl-5 text-sm font-medium">
                {errors.map((er) => (
                  <li key={er}>{er}</li>
                ))}
              </ul>
            </div>
          )}
          {progress && <p className="text-sm font-semibold">{progress}</p>}
        </div>

        <div className="flex items-center justify-end gap-2 border-t px-5 py-3" style={{ borderColor: 'var(--divider)' }}>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cerrar
          </button>
          <button type="button" className="btn btn-primary" disabled={!file || busy} onClick={() => void handleImport()}>
            <Upload size={16} /> {busy ? 'Importando...' : 'Procesar importación'}
          </button>
        </div>
      </div>
    </div>
  );
}
