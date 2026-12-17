import { FileDown, FileSpreadsheet, FileText } from 'lucide-react';
import { ActionsMenu, type ActionItem } from './ActionsMenu';

/** Fecha de hoy aaaa-mm-dd (hora local) para el nombre de los archivos exportados. */
export function exportStamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Monto con 2 decimales como número (Excel lo trata como valor numérico). */
export const amount2 = (n: number | null | undefined): number => Math.round((Number(n) || 0) * 100) / 100;

/** Fecha y hora local (es-NI). */
export const localDateTime = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleString('es-NI', { dateStyle: 'short', timeStyle: 'short' }) : '';

export interface ExportOption {
  label: string;
  kind: 'xlsx' | 'pdf' | 'csv';
  onClick: () => void;
  hidden?: boolean;
}

const ICON = {
  xlsx: <FileSpreadsheet size={15} />,
  pdf: <FileText size={15} />,
  csv: <FileDown size={15} />,
};

/** Menú desplegable «Exportar ▾» con los formatos disponibles del módulo. */
export function ExportMenu({ options, disabled = false }: { options: ExportOption[]; disabled?: boolean }) {
  const items: ActionItem[] = options.map((o) => ({
    label: o.label,
    icon: ICON[o.kind],
    onClick: o.onClick,
    hidden: o.hidden,
    disabled,
    title: disabled ? 'No hay datos para exportar con los filtros actuales' : undefined,
  }));
  return <ActionsMenu items={items} label="Exportar" size="md" />;
}
