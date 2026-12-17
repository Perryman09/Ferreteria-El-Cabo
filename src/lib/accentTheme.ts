/** Paletas de color primario/acento del sistema (persistidas en localStorage). */
export const ACCENT_STORAGE_KEY = 'ferreteria-accent';

export const ACCENT_PALETTES = [
  { id: 'grafito', label: 'Grafito', swatch: '#0f172a' },
  { id: 'azul', label: 'Azul', swatch: '#2563eb' },
  { id: 'verde', label: 'Verde', swatch: '#059669' },
  { id: 'turquesa', label: 'Turquesa', swatch: '#0d9488' },
  { id: 'naranja', label: 'Naranja', swatch: '#ea580c' },
  { id: 'rojo', label: 'Rojo', swatch: '#dc2626' },
  { id: 'morado', label: 'Morado', swatch: '#7c3aed' },
] as const;

export type AccentId = (typeof ACCENT_PALETTES)[number]['id'];

export function getStoredAccent(): AccentId {
  const raw = localStorage.getItem(ACCENT_STORAGE_KEY);
  return ACCENT_PALETTES.some((p) => p.id === raw) ? (raw as AccentId) : 'grafito';
}

export function applyAccent(accent: AccentId): void {
  const root = document.documentElement;
  if (accent === 'grafito') root.removeAttribute('data-accent');
  else root.setAttribute('data-accent', accent);
  localStorage.setItem(ACCENT_STORAGE_KEY, accent);
}
