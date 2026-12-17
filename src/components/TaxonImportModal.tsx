import { useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, Upload, X } from 'lucide-react';
import * as XLSX from 'xlsx';
import { createQuickTaxon, saveTaxon, type TaxonKind } from '@/services/posBackend';
import type { CatalogBundle } from '@/types/domain';

interface TaxonImportModalProps {
  open: boolean;
  kind: TaxonKind;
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

const MAX_ROWS = 2000;

/** Columnas de cada plantilla, alineadas a las tablas brands / categories (+subcategories) / units. */
const COLUMNS: Record<TaxonKind, ColumnSpec[]> = {
  brand: [
    { key: 'nombre', required: true, description: 'Nombre de la Marca. No debe repetirse.', example: 'Truper', aliases: ['marca', 'name'] },
    { key: 'descripcion', required: false, description: 'Descripción o detalle de la marca.', example: 'Herramientas manuales', aliases: ['detalle', 'description'] },
    { key: 'activo', required: false, description: 'Sí / No. Vacío = Sí (activa).', example: 'Sí', aliases: ['activa', 'estado', 'active'] },
  ],
  category: [
    { key: 'nombre', required: true, description: 'Nombre de la Categoría. Si ya existe, solo se agregan sus subcategorías nuevas.', example: 'Fontanería y PVC', aliases: ['categoria', 'name'] },
    { key: 'subcategoria', required: false, description: 'Subcategoría dentro de la Categoría (una por fila; repita la Categoría en varias filas para cargar varias).', example: 'Tubos', aliases: ['sub_categoria', 'subcategory'] },
    { key: 'descripcion', required: false, description: 'Descripción o detalle de la Categoría.', example: 'Tuberías, codos y accesorios', aliases: ['detalle', 'description'] },
    { key: 'activo', required: false, description: 'Sí / No. Vacío = Sí (activa).', example: 'Sí', aliases: ['activa', 'estado', 'active'] },
  ],
  unit: [
    { key: 'nombre', required: true, description: 'Nombre de la Unidad. No debe repetirse.', example: 'Metro', aliases: ['unidad', 'name'] },
    { key: 'abreviatura', required: true, description: 'Abreviatura que se muestra en ventas y facturas (und, m, lb, gal...).', example: 'm', aliases: ['abrev', 'abbreviation', 'simbolo'] },
    { key: 'admite_decimales', required: false, description: 'Sí / No. Indica si se puede vender en fracciones (2.5 m). Vacío = No.', example: 'Sí', aliases: ['decimales', 'permite_decimales', 'allows_decimal'] },
  ],
};

const LABELS: Record<TaxonKind, { title: string; plural: string; file: string }> = {
  brand: { title: 'Importar Marcas', plural: 'marca(s)', file: 'plantilla-importar-marcas.csv' },
  category: { title: 'Importar Categorías', plural: 'categoría(s)', file: 'plantilla-importar-categorias.csv' },
  unit: { title: 'Importar Unidades', plural: 'unidad(es)', file: 'plantilla-importar-unidades.csv' },
};

type RowStatus = 'new' | 'exists' | 'sub_only' | 'duplicate' | 'error';

interface PreviewRow {
  rowNo: number;
  name: string;
  description: string;
  active: boolean;
  abbreviation: string;
  allowsDecimal: boolean;
  subcategory: string;
  status: RowStatus;
  message: string;
}

function normHeader(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** Comparación sin mayúsculas, acentos ni espacios extra. */
function norm(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Sí/No flexible; devuelve null si no se reconoce. */
function parseYesNo(value: string, fallback: boolean): boolean | null {
  const v = norm(value);
  if (!v) return fallback;
  if (['si', 's', 'yes', 'y', 'true', '1', 'x', 'activo', 'activa'].includes(v)) return true;
  if (['no', 'n', 'false', '0', 'inactivo', 'inactiva'].includes(v)) return false;
  return null;
}

const STATUS_STYLE: Record<RowStatus, { label: string; bg: string; border: string; ink: string }> = {
  new: { label: 'Nueva', bg: 'var(--ok-bg)', border: 'var(--ok-border)', ink: 'var(--ok-ink)' },
  sub_only: { label: 'Agrega subcategoría', bg: 'var(--ok-bg)', border: 'var(--ok-border)', ink: 'var(--ok-ink)' },
  exists: { label: 'Ya existe (se omite)', bg: 'var(--surface-muted)', border: 'var(--border)', ink: 'var(--ink-muted)' },
  duplicate: { label: 'Repetida en archivo', bg: 'var(--warn-bg)', border: 'var(--warn-border)', ink: 'var(--warn-ink)' },
  error: { label: 'Error', bg: 'var(--danger-bg)', border: 'var(--danger-border)', ink: 'var(--danger-ink)' },
};

export function TaxonImportModal({ open, kind, catalog, onClose, onCatalogRefresh, onFinished }: TaxonImportModalProps) {
  const columns = COLUMNS[kind];
  const labels = LABELS[kind];
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<PreviewRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [fatal, setFatal] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFile(null);
    setRows(null);
    setBusy(false);
    setProgress('');
    setErrors([]);
    setFatal(null);
  }, [open, kind]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onClose]);

  const toImport = useMemo(() => (rows ?? []).filter((r) => r.status === 'new' || r.status === 'sub_only'), [rows]);
  const counts = useMemo(() => {
    const c: Record<RowStatus, number> = { new: 0, sub_only: 0, exists: 0, duplicate: 0, error: 0 };
    for (const r of rows ?? []) c[r.status] += 1;
    return c;
  }, [rows]);

  if (!open) return null;

  const downloadTemplate = () => {
    const header = columns.map((c) => c.key).join(',');
    const example = columns.map((c) => `"${c.example.replace(/"/g, '""')}"`).join(',');
    const blob = new Blob(['﻿' + header + '\n' + example + '\n'], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = labels.file;
    a.click();
    URL.revokeObjectURL(url);
  };

  /** Lee el archivo y arma la vista previa con la validación por fila. */
  const analyze = async (f: File) => {
    setBusy(true);
    setFatal(null);
    setErrors([]);
    setRows(null);
    setProgress('Leyendo archivo...');
    try {
      const isCsv = f.name.toLowerCase().endsWith('.csv');
      const wb = isCsv ? XLSX.read(await f.text(), { type: 'string' }) : XLSX.read(await f.arrayBuffer(), { type: 'array' });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      if (!sheet) throw new Error('El archivo no contiene hojas con datos.');
      const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '', raw: false });
      if (rawRows.length === 0) throw new Error('El archivo no tiene filas con datos.');
      if (rawRows.length > MAX_ROWS) throw new Error(`El archivo excede el máximo de ${MAX_ROWS} filas por importación.`);

      const aliasMap = new Map<string, string>();
      for (const col of columns) {
        aliasMap.set(col.key, col.key);
        for (const a of col.aliases) aliasMap.set(a, col.key);
      }
      const headerToKey = new Map<string, string>();
      for (const h of Object.keys(rawRows[0])) {
        const key = aliasMap.get(normHeader(h));
        if (key) headerToKey.set(h, key);
      }
      const present = new Set(headerToKey.values());
      const missing = columns.filter((c) => c.required && !present.has(c.key)).map((c) => c.key);
      if (missing.length > 0) throw new Error(`Faltan columnas obligatorias: ${missing.join(', ')}.`);

      // Existentes en la BD (catálogo cargado)
      const existing =
        kind === 'brand'
          ? new Set(catalog.brands.map((b) => norm(b.name)))
          : kind === 'category'
            ? new Set(catalog.categories.map((c) => norm(c.name)))
            : new Set(catalog.units.map((u) => norm(u.name)));
      const existingAbbr = new Set(catalog.units.map((u) => norm(u.abbreviation)));
      const categoryIdByName = new Map(catalog.categories.map((c) => [norm(c.name), c.id]));
      const existingSubs = new Set(catalog.subcategories.map((s) => `${s.category_id}|${norm(s.name)}`));

      const seen = new Map<string, number>(); // clave normalizada → fila donde apareció primero
      const seenAbbr = new Map<string, number>();
      const out: PreviewRow[] = [];

      rawRows.forEach((raw, i) => {
        const rowNo = i + 2;
        const row: Record<string, string> = {};
        for (const [h, v] of Object.entries(raw)) {
          const key = headerToKey.get(h);
          if (key) row[key] = String(v ?? '').replace(/\s+/g, ' ').trim();
        }
        const name = row.nombre ?? '';
        const subcategory = row.subcategoria ?? '';
        const base: PreviewRow = {
          rowNo,
          name,
          description: row.descripcion ?? '',
          active: true,
          abbreviation: row.abreviatura ?? '',
          allowsDecimal: false,
          subcategory,
          status: 'new',
          message: '',
        };
        // Filas totalmente vacías se ignoran
        if (!Object.values(row).some(Boolean)) return;

        if (!name) {
          out.push({ ...base, status: 'error', message: 'El nombre es obligatorio' });
          return;
        }
        if (kind !== 'unit') {
          const act = parseYesNo(row.activo ?? '', true);
          if (act === null) {
            out.push({ ...base, status: 'error', message: `Valor inválido en "activo": ${row.activo} (use Sí o No)` });
            return;
          }
          base.active = act;
        } else {
          const dec = parseYesNo(row.admite_decimales ?? '', false);
          if (dec === null) {
            out.push({ ...base, status: 'error', message: `Valor inválido en "admite_decimales": ${row.admite_decimales} (use Sí o No)` });
            return;
          }
          base.allowsDecimal = dec;
          if (!base.abbreviation) {
            out.push({ ...base, status: 'error', message: 'La abreviatura es obligatoria' });
            return;
          }
        }

        const key = norm(name);
        const dupKey = kind === 'category' ? `${key}|${norm(subcategory)}` : key;
        const firstRow = seen.get(dupKey);
        if (firstRow !== undefined) {
          out.push({ ...base, status: 'duplicate', message: `Repite la fila ${firstRow}` });
          return;
        }
        seen.set(dupKey, rowNo);

        if (kind === 'unit') {
          const a = norm(base.abbreviation);
          if (!existing.has(key)) {
            if (existingAbbr.has(a)) {
              out.push({ ...base, status: 'error', message: `La abreviatura "${base.abbreviation}" ya la usa otra unidad` });
              return;
            }
            const firstAbbr = seenAbbr.get(a);
            if (firstAbbr !== undefined) {
              out.push({ ...base, status: 'duplicate', message: `Abreviatura repetida (fila ${firstAbbr})` });
              return;
            }
            seenAbbr.set(a, rowNo);
          }
        }

        if (existing.has(key)) {
          if (kind === 'category' && subcategory) {
            const catId = categoryIdByName.get(key);
            if (catId && !existingSubs.has(`${catId}|${norm(subcategory)}`)) {
              out.push({ ...base, status: 'sub_only', message: `Se agrega la subcategoría «${subcategory}» a la Categoría existente` });
              return;
            }
            out.push({ ...base, status: 'exists', message: 'La Categoría y la subcategoría ya existen' });
            return;
          }
          out.push({ ...base, status: 'exists', message: 'Ya está registrada' });
          return;
        }
        out.push(base);
      });

      if (out.length === 0) throw new Error('El archivo no tiene filas con datos.');
      setRows(out);
      setProgress('');
    } catch (err) {
      setFatal(err instanceof Error ? err.message : String(err));
      setProgress('');
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    if (toImport.length === 0) return;
    setBusy(true);
    setFatal(null);
    setErrors([]);
    const errs: string[] = [];
    let created = 0;
    let subsCreated = 0;
    const categoryIds = new Map(catalog.categories.map((c) => [norm(c.name), c.id]));
    const subKeys = new Set(catalog.subcategories.map((s) => `${s.category_id}|${norm(s.name)}`));

    for (let i = 0; i < toImport.length; i += 1) {
      const r = toImport[i];
      setProgress(`Importando ${i + 1} de ${toImport.length}...`);
      try {
        if (kind === 'category') {
          const key = norm(r.name);
          let catId = categoryIds.get(key);
          if (!catId) {
            const c = await createQuickTaxon('category', { name: r.name });
            catId = c.id;
            categoryIds.set(key, catId);
            if (r.description || !r.active) {
              await saveTaxon('category', { id: catId, name: r.name, description: r.description || null, active: r.active });
            }
            created += 1;
          }
          if (r.subcategory && !subKeys.has(`${catId}|${norm(r.subcategory)}`)) {
            await createQuickTaxon('subcategory', { name: r.subcategory, category_id: catId });
            subKeys.add(`${catId}|${norm(r.subcategory)}`);
            subsCreated += 1;
          }
        } else if (kind === 'brand') {
          await saveTaxon('brand', { name: r.name, description: r.description || null, active: r.active });
          created += 1;
        } else {
          await saveTaxon('unit', { name: r.name, abbreviation: r.abbreviation, allows_decimal: r.allowsDecimal });
          created += 1;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err);
        const code = (err as { code?: string } | null)?.code;
        errs.push(`Fila ${r.rowNo} (${r.name}): ${code === '23505' ? 'ya está registrada' : msg}`);
      }
    }

    setProgress('Actualizando catálogo...');
    try {
      await onCatalogRefresh();
    } catch {
      /* el resumen se muestra igual */
    }
    setProgress('');
    setErrors(errs);
    setBusy(false);
    const skipped = counts.exists + counts.duplicate + counts.error;
    const subsTxt = kind === 'category' && subsCreated > 0 ? `, ${subsCreated} subcategoría(s)` : '';
    const summary = `Importación finalizada: ${created} ${labels.plural} creada(s)${subsTxt}; ${skipped} fila(s) omitida(s), ${errs.length} con error al guardar.`;
    onFinished(summary, errs.length > 0);
    if (errs.length === 0) onClose();
  };

  return (
    <div className="no-print modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-label={labels.title}>
      <div className="modal-panel flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b px-5 py-4" style={{ borderColor: 'var(--divider)' }}>
          <div>
            <h2 className="text-2xl font-bold">{labels.title}</h2>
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
              <li>La <strong>primera fila</strong> debe contener los nombres de columna indicados abajo (sin importar mayúsculas ni tildes).</li>
              <li>Se lee únicamente la <strong>primera hoja</strong> del archivo. Máximo {MAX_ROWS} filas.</li>
              <li>Los nombres se comparan sin mayúsculas, tildes ni espacios extra: los que <strong>ya existen se omiten</strong> y los repetidos dentro del archivo se cargan una sola vez.</li>
              {kind === 'category' && <li>Para cargar varias subcategorías, repita la Categoría en varias filas con una subcategoría distinta en cada una.</li>}
              <li>Antes de guardar verá una vista previa con el resultado de cada fila.</li>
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
                {columns.map((c) => (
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
                  const f = e.target.files?.[0] ?? null;
                  setFile(f);
                  e.target.value = '';
                  if (f) void analyze(f);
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

          {rows && (
            <div className="space-y-2">
              <p className="text-base font-bold">
                Vista previa: {toImport.length} fila(s) para importar
                <span className="ml-2 text-sm font-semibold" style={{ color: 'var(--ink-muted)' }}>
                  · {counts.exists} ya existen · {counts.duplicate} repetidas · {counts.error} con error
                </span>
              </p>
              <div className="max-h-80 overflow-auto rounded-xl border" style={{ borderColor: 'var(--divider)' }}>
                <table className="data-table">
                  <thead>
                    <tr className="text-left">
                      <th>Fila</th>
                      <th>Nombre</th>
                      {kind === 'unit' ? (
                        <>
                          <th>Abreviatura</th>
                          <th>Decimales</th>
                        </>
                      ) : (
                        <>
                          {kind === 'category' && <th>Subcategoría</th>}
                          <th>Descripción</th>
                          <th>Estado</th>
                        </>
                      )}
                      <th>Resultado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const st = STATUS_STYLE[r.status];
                      return (
                        <tr key={r.rowNo}>
                          <td className="tabular-nums">{r.rowNo}</td>
                          <td className="font-bold">{r.name || '—'}</td>
                          {kind === 'unit' ? (
                            <>
                              <td className="font-mono font-semibold">{r.abbreviation || '—'}</td>
                              <td>{r.allowsDecimal ? 'Sí' : 'No'}</td>
                            </>
                          ) : (
                            <>
                              {kind === 'category' && <td>{r.subcategory || '—'}</td>}
                              <td style={{ color: 'var(--ink-muted)' }}>{r.description || '—'}</td>
                              <td>{r.active ? 'Activa' : 'Inactiva'}</td>
                            </>
                          )}
                          <td>
                            <span
                              className="inline-flex rounded-full border px-2 py-0.5 text-xs font-bold"
                              style={{ backgroundColor: st.bg, borderColor: st.border, color: st.ink }}
                            >
                              {st.label}
                            </span>
                            {r.message && r.status !== 'new' && (
                              <span className="ml-2 text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                                {r.message}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {errors.length > 0 && (
            <div className="rounded-xl border p-3" style={{ borderColor: 'var(--warn-border)', backgroundColor: 'var(--warn-bg)' }}>
              <p className="text-sm font-bold" style={{ color: 'var(--warn-ink)' }}>
                {errors.length} fila(s) no se pudieron guardar:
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
          <button type="button" className="btn btn-primary" disabled={!rows || toImport.length === 0 || busy} onClick={() => void handleImport()}>
            <Upload size={16} /> {busy ? 'Importando...' : `Importar ${toImport.length} fila(s)`}
          </button>
        </div>
      </div>
    </div>
  );
}
