import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from 'react';

export interface FloatingPosition {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  /** true cuando el panel se abre hacia arriba por falta de espacio abajo. */
  above: boolean;
}

/**
 * Calcula la posición (fixed) de un panel desplegable anclado a un elemento, para poder
 * renderizarlo en un portal y que no lo recorten tablas con scroll ni modales.
 */
export function useFloatingPanel(
  anchorRef: RefObject<HTMLElement | null>,
  open: boolean,
  options: { minWidth?: number; preferredHeight?: number; align?: 'left' | 'right' } = {},
): FloatingPosition | null {
  const { minWidth = 0, preferredHeight = 320, align = 'left' } = options;
  const [pos, setPos] = useState<FloatingPosition | null>(null);

  const compute = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const width = Math.max(rect.width, minWidth);
    const spaceBelow = vh - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const above = spaceBelow < Math.min(preferredHeight, 200) && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(preferredHeight, above ? spaceAbove : spaceBelow));
    let left = align === 'right' ? rect.right - width : rect.left;
    left = Math.min(Math.max(8, left), Math.max(8, vw - width - 8));
    const top = above ? rect.top - 4 : rect.bottom + 4;
    setPos({ top, left, width, maxHeight, above });
  }, [anchorRef, minWidth, preferredHeight, align]);

  useLayoutEffect(() => {
    if (open) compute();
    else setPos(null);
  }, [open, compute]);

  useEffect(() => {
    if (!open) return;
    const onChange = () => compute();
    window.addEventListener('resize', onChange);
    window.addEventListener('scroll', onChange, true);
    return () => {
      window.removeEventListener('resize', onChange);
      window.removeEventListener('scroll', onChange, true);
    };
  }, [open, compute]);

  return pos;
}

/** Normaliza texto para búsqueda: minúsculas y sin acentos. */
export function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim();
}

/** true si todas las palabras de la consulta aparecen en el texto. */
export function matchesQuery(text: string, query: string): boolean {
  const q = normalizeText(query);
  if (!q) return true;
  const t = normalizeText(text);
  return q.split(/\s+/).every((word) => t.includes(word));
}
