import { useMemo, useState } from 'react';
import { Edit3, Plus, Save, Search, Trash2, Upload, X } from 'lucide-react';
import { BentoCard, BentoGrid } from '@/components/dashboard/BentoCard';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { useApp } from '@/context/AppContext';
import { deleteTaxon, saveTaxon, type TaxonKind } from '@/services/posBackend';
import { ActionsMenu } from '@/components/ui/ActionsMenu';
import { TaxonImportModal } from '@/components/TaxonImportModal';
import { ExportMenu, exportStamp } from '@/components/ui/ExportMenu';
import { exportToCsv, exportToPdf, exportToXlsx, type ExportColumn } from '@/lib/exportUtils';

interface CatalogTaxonPageProps {
  kind: TaxonKind;
}

interface FormState {
  id?: string;
  name: string;
  description: string;
  active: boolean;
  abbreviation: string;
  allowsDecimal: boolean;
}

const EMPTY_FORM: FormState = { name: '', description: '', active: true, abbreviation: '', allowsDecimal: false };

const LABELS: Record<TaxonKind, { title: string; singular: string; plural: string; subtitle: string; gender: 'f' | 'm' }> = {
  brand: {
    title: 'Marca',
    singular: 'marca',
    plural: 'marcas',
    subtitle: 'Registre y gestione las marcas de los productos de la ferretería.',
    gender: 'f',
  },
  category: {
    title: 'Categoría',
    singular: 'categoría',
    plural: 'categorías',
    subtitle: 'Cree, edite y organice las categorías del catálogo de productos.',
    gender: 'f',
  },
  unit: {
    title: 'Unidades',
    singular: 'unidad',
    plural: 'unidades',
    subtitle: 'Unidades de medida del inventario: nombre, abreviatura y si admiten decimales.',
    gender: 'f',
  },
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function CatalogTaxonPage({ kind }: CatalogTaxonPageProps) {
  const { ctx, catalog, hasPermission, refreshCatalog, notify } = useApp();
  const labels = LABELS[kind];

  const [query, setQuery] = useState('');
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const canEdit = hasPermission('catalog.edit');

  const usageCount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of catalog.products) {
      const key = kind === 'brand' ? p.brand_id : kind === 'category' ? p.category_id : p.base_unit_id;
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [catalog.products, kind]);

  const rows = useMemo(() => {
    const source =
      kind === 'brand'
        ? catalog.brands.map((b) => ({
            id: b.id,
            name: b.name,
            description: b.description,
            active: b.active !== false,
            abbreviation: '',
            allowsDecimal: false,
          }))
        : kind === 'category'
          ? catalog.categories.map((c) => ({
              id: c.id,
              name: c.name,
              description: c.description,
              active: c.active !== false,
              abbreviation: '',
              allowsDecimal: false,
            }))
          : catalog.units.map((u) => ({
              id: u.id,
              name: u.name,
              description: null as string | null,
              active: true,
              abbreviation: u.abbreviation,
              allowsDecimal: u.allows_decimal,
            }));
    const q = query.trim().toLowerCase();
    return source
      .filter((r) => !q || `${r.name} ${r.description ?? ''} ${r.abbreviation}`.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }, [catalog, kind, query]);

  if (!ctx) return null;

  /* ---- Exportar (lo filtrado), con las mismas columnas de la plantilla de importación ---- */
  type Row = (typeof rows)[number];
  type ExportRow = Row & { subcategory: string };
  const exportRows: ExportRow[] =
    kind === 'category'
      ? rows.flatMap((r) => {
          const subs = catalog.subcategories.filter((sc) => sc.category_id === r.id).sort((a, b) => a.name.localeCompare(b.name, 'es'));
          return subs.length ? subs.map((sc) => ({ ...r, subcategory: sc.name })) : [{ ...r, subcategory: '' }];
        })
      : rows.map((r) => ({ ...r, subcategory: '' }));
  const yesNo = (b: boolean) => (b ? 'Sí' : 'No');
  const importCols: ExportColumn<ExportRow>[] =
    kind === 'unit'
      ? [
          { header: 'nombre', value: (r) => r.name },
          { header: 'abreviatura', value: (r) => r.abbreviation },
          { header: 'admite_decimales', value: (r) => yesNo(r.allowsDecimal) },
        ]
      : [
          { header: 'nombre', value: (r) => r.name },
          ...(kind === 'category' ? [{ header: 'subcategoria', value: (r: ExportRow) => r.subcategory }] : []),
          { header: 'descripcion', value: (r) => r.description ?? '' },
          { header: 'activo', value: (r) => yesNo(r.active) },
        ];
  const pdfCols: ExportColumn<ExportRow>[] = [
    { header: labels.title === 'Unidades' ? 'Unidad' : labels.title, value: (r) => r.name },
    ...(kind === 'unit'
      ? [
          { header: 'Abreviatura', value: (r: ExportRow) => r.abbreviation },
          { header: 'Admite decimales', value: (r: ExportRow) => yesNo(r.allowsDecimal) },
        ]
      : [
          ...(kind === 'category' ? [{ header: 'Subcategoría', value: (r: ExportRow) => r.subcategory || '-' }] : []),
          { header: 'Descripción', value: (r: ExportRow) => r.description || '-' },
          { header: 'Estado', value: (r: ExportRow) => (r.active ? 'Activa' : 'Inactiva') },
        ]),
    { header: 'Productos', value: (r) => usageCount.get(r.id) ?? 0 },
  ];
  const fileBase = `${labels.plural}_${exportStamp()}`;

  const openNew = () => {
    setError(null);
    setForm({ ...EMPTY_FORM });
  };

  const openEdit = (r: (typeof rows)[number]) => {
    setError(null);
    setForm({
      id: r.id,
      name: r.name,
      description: r.description ?? '',
      active: r.active,
      abbreviation: r.abbreviation,
      allowsDecimal: r.allowsDecimal,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    setError(null);
    try {
      await saveTaxon(kind, {
        id: form.id,
        name: form.name,
        description: form.description,
        active: form.active,
        abbreviation: form.abbreviation,
        allows_decimal: form.allowsDecimal,
      });
      await refreshCatalog();
      notify(`${cap(labels.singular)} "${form.name.trim()}" guardada.`, 'ok');
      setForm(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await deleteTaxon(kind, toDelete.id);
      await refreshCatalog();
      notify(`${cap(labels.singular)} "${toDelete.name}" eliminada.`, 'ok');
      setToDelete(null);
    } catch (err) {
      notify(err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err), 'danger');
      setToDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <BentoGrid className="mx-auto max-w-[1440px] space-y-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{labels.title}</h1>
          <p className="mt-0.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
            {labels.subtitle}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canEdit && (
            <button type="button" className="btn text-base font-semibold" onClick={() => setImportOpen(true)}>
              <Upload size={18} /> Importar
            </button>
          )}
            <ExportMenu
              disabled={rows.length === 0}
              options={[
                { label: 'Excel (compatible con Importar)', kind: 'xlsx', onClick: () => exportToXlsx(fileBase, labels.title, importCols, exportRows) },
                {
                  label: 'PDF',
                  kind: 'pdf',
                  onClick: () =>
                    exportToPdf({
                      filename: fileBase,
                      title: kind === 'unit' ? 'Unidades de medida' : kind === 'brand' ? 'Marcas' : 'Categorías',
                      subtitle: `${rows.length} registro(s)`,
                      columns: pdfCols,
                      rows: exportRows,
                    }),
                },
                { label: 'CSV', kind: 'csv', onClick: () => exportToCsv(fileBase, importCols, exportRows) },
              ]}
            />
          {canEdit && (
            <button type="button" className="btn btn-primary text-base" onClick={openNew}>
              <Plus size={18} /> Nueva {labels.singular}
            </button>
          )}
        </div>
      </div>

      {form && canEdit && (
        <BentoCard largeRadius className="p-5">
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold">
                {form.id ? `Editar ${labels.singular}` : `Nueva ${labels.singular}`}
              </h2>
              <button type="button" className="btn" onClick={() => setForm(null)} aria-label="Cerrar formulario">
                <X size={16} />
              </button>
            </div>

            {error && (
              <div
                className="rounded border px-3 py-2 text-sm font-semibold"
                style={{ backgroundColor: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger-ink)' }}
                role="alert"
              >
                {error}
              </div>
            )}

            <div className="grid gap-3 md:grid-cols-3">
              <div>
                <label className="mb-1 block text-sm font-semibold">Nombre *</label>
                <input
                  required
                  autoFocus
                  className="field-input"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </div>

              {kind === 'unit' ? (
                <>
                  <div>
                    <label className="mb-1 block text-sm font-semibold">Abreviatura * (ej. und, kg, lb, mts)</label>
                    <input
                      required
                      className="field-input"
                      value={form.abbreviation}
                      onChange={(e) => setForm({ ...form, abbreviation: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-semibold">¿Admite decimales?</label>
                    <label className="flex h-10 cursor-pointer items-center gap-3 text-base font-semibold">
                      <input
                        type="checkbox"
                        role="switch"
                        className="h-5 w-5"
                        checked={form.allowsDecimal}
                        onChange={(e) => setForm({ ...form, allowsDecimal: e.target.checked })}
                      />
                      {form.allowsDecimal ? 'Sí admite decimales' : 'No (solo enteros)'}
                    </label>
                  </div>
                </>
              ) : (
                <>
                  <div className="md:col-span-1">
                    <label className="mb-1 block text-sm font-semibold">Descripción / detalle</label>
                    <input
                      className="field-input"
                      value={form.description}
                      onChange={(e) => setForm({ ...form, description: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-semibold">Estado</label>
                    <label className="flex h-10 cursor-pointer items-center gap-3 text-base font-semibold">
                      <input
                        type="checkbox"
                        role="switch"
                        className="h-5 w-5"
                        checked={form.active}
                        onChange={(e) => setForm({ ...form, active: e.target.checked })}
                      />
                      {form.active ? 'Activa' : 'Inactiva'}
                    </label>
                  </div>
                </>
              )}
            </div>

            <div className="flex justify-end gap-2">
              <button type="button" className="btn" onClick={() => setForm(null)}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                <Save size={16} /> {saving ? 'Guardando...' : 'Guardar'}
              </button>
            </div>
          </form>
        </BentoCard>
      )}

      <BentoCard className="p-3.5">
        <div className="relative max-w-md">
          <Search
            size={16}
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
            style={{ color: 'var(--ink-subtle)' }}
          />
          <input
            className="field-input pl-9"
            placeholder={`Buscar ${labels.singular}...`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </BentoCard>

      <BentoCard largeRadius className="overflow-hidden">
        {rows.length === 0 ? (
          <p className="p-8 text-center text-base font-semibold" style={{ color: 'var(--ink-muted)' }}>
            {catalog.brands.length + catalog.categories.length + catalog.units.length === 0 || !query
              ? `Aún no hay ${labels.plural} registradas.`
              : `Ninguna ${labels.singular} coincide con la búsqueda.`}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr className="text-left">
                  <th>Nombre</th>
                  {kind === 'unit' ? (
                    <>
                      <th>Abreviatura</th>
                      <th>Admite decimales</th>
                    </>
                  ) : (
                    <>
                      <th>Descripción</th>
                      <th>Estado</th>
                    </>
                  )}
                  <th className="text-right">Productos</th>
                  {canEdit && <th className="text-right">Acciones</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="text-base font-bold">{r.name}</td>
                    {kind === 'unit' ? (
                      <>
                        <td className="font-mono text-base font-semibold">{r.abbreviation}</td>
                        <td>
                          <span className="status-pill font-semibold">{r.allowsDecimal ? 'Sí' : 'No'}</span>
                        </td>
                      </>
                    ) : (
                      <>
                        <td style={{ color: 'var(--ink-muted)' }}>{r.description || '—'}</td>
                        <td>
                          <span
                            className="inline-flex rounded-full border px-2.5 py-0.5 text-xs font-bold"
                            style={{
                              backgroundColor: r.active ? 'var(--ok-bg)' : 'var(--surface-muted)',
                              borderColor: r.active ? 'var(--ok-border)' : 'var(--border)',
                              color: r.active ? 'var(--ok-ink)' : 'var(--ink-muted)',
                            }}
                          >
                            {r.active ? 'Activa' : 'Inactiva'}
                          </span>
                        </td>
                      </>
                    )}
                    <td className="text-right font-semibold tabular-nums">{usageCount.get(r.id) ?? 0}</td>
                    {canEdit && (
                      <td className="text-right">
                        <ActionsMenu
                          items={[
                            { label: 'Editar', icon: <Edit3 size={15} />, onClick: () => openEdit(r) },
                            {
                              label: 'Eliminar',
                              icon: <Trash2 size={15} />,
                              onClick: () => setToDelete({ id: r.id, name: r.name }),
                              danger: true,
                            },
                          ]}
                        />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </BentoCard>

      <TaxonImportModal
        open={importOpen && canEdit}
        kind={kind}
        catalog={catalog}
        onClose={() => setImportOpen(false)}
        onCatalogRefresh={refreshCatalog}
        onFinished={(summary, hadErrors) => notify(summary, hadErrors ? 'warn' : 'ok')}
      />

      <ConfirmDialog
        open={Boolean(toDelete)}
        title={`Eliminar ${labels.singular}`}
        message={
          <>
            ¿Seguro que desea eliminar <strong>{toDelete?.name}</strong>? Esta acción no se puede deshacer.
          </>
        }
        busy={deleting}
        onCancel={() => setToDelete(null)}
        onConfirm={() => void handleDelete()}
      />
    </BentoGrid>
  );
}
