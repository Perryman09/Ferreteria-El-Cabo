/**
 * Temas del sistema (colores + tipografía). Se guardan en este equipo (localStorage).
 * «Claro» y «Oscuro» usan los colores de index.css; los demás fijan todas las variables
 * de color en <html>, así cada tema es completo y no mezcla colores de otro.
 */

export type ThemeMode = 'light' | 'dark';

export interface ThemeColors {
  bg: string;
  surface: string;
  surfaceMuted: string;
  surfaceHover: string;
  ink: string;
  inkMuted: string;
  inkSubtle: string;
  border: string;
  borderStrong: string;
  accent: string;
  accentHover: string;
  accentInk: string;
  /** Color para texto resaltado sobre la superficie (si el acento es muy claro, uno oscuro). */
  accentText: string;
  charge: string;
  chargeHover: string;
  chargeInk: string;
  focusBorder: string;
  focusRing: string;
  heroFrom: string;
  heroTo: string;
  heroInk: string;
  heroMuted: string;
  chartRevenue: string;
  chartProfit: string;
}

export interface AppTheme {
  id: string;
  label: string;
  description: string;
  mode: ThemeMode;
  font: FontId;
  /** null = usa los colores de index.css (Claro / Oscuro). */
  colors: ThemeColors | null;
  /** Colores para la vista previa de la tarjeta. */
  preview: {
    bg: string;
    surface: string;
    ink: string;
    accent: string;
    accentInk: string;
    charge: string;
    /** Barra lateral con color propio (p. ej. negra en Moderno El Cabo). */
    sidebar?: string;
  };
}

export type FontId = 'inter' | 'manrope' | 'ibm-plex' | 'nunito' | 'poppins' | 'roboto' | 'sf' | 'system';

export interface AppFont {
  id: FontId;
  label: string;
  stack: string;
  /** Familia de Google Fonts a cargar (null = fuente del sistema o ya cargada). */
  google: string | null;
}

const FALLBACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

export const APP_FONTS: AppFont[] = [
  { id: 'inter', label: 'Inter', stack: `"Inter", ${FALLBACK}`, google: null },
  { id: 'manrope', label: 'Manrope', stack: `"Manrope", ${FALLBACK}`, google: 'Manrope:wght@400;500;600;700;800' },
  { id: 'ibm-plex', label: 'IBM Plex Sans', stack: `"IBM Plex Sans", ${FALLBACK}`, google: 'IBM+Plex+Sans:wght@400;500;600;700' },
  { id: 'nunito', label: 'Nunito Sans', stack: `"Nunito Sans", ${FALLBACK}`, google: 'Nunito+Sans:wght@400;500;600;700;800' },
  { id: 'poppins', label: 'Poppins', stack: `"Poppins", ${FALLBACK}`, google: 'Poppins:wght@400;500;600;700;800' },
  { id: 'roboto', label: 'Roboto (Android)', stack: `"Roboto", ${FALLBACK}`, google: 'Roboto:wght@400;500;600;700' },
  // En Apple usa San Francisco; en Windows cae en Inter, que se le parece mucho
  { id: 'sf', label: 'San Francisco (iOS)', stack: `-apple-system, "SF Pro Text", "SF Pro Display", "Inter", "Segoe UI", sans-serif`, google: null },
  { id: 'system', label: 'Sistema (Segoe UI)', stack: `"Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`, google: null },
];

export const APP_THEMES: AppTheme[] = [
  {
    id: 'claro',
    label: 'Claro',
    description: 'El tema de siempre: fondo claro y botones grafito.',
    mode: 'light',
    font: 'inter',
    colors: null,
    preview: { bg: '#f8fafc', surface: '#ffffff', ink: '#0b1120', accent: '#0f172a', accentInk: '#ffffff', charge: '#059669' },
  },
  {
    id: 'oscuro',
    label: 'Oscuro',
    description: 'Fondo oscuro para descansar la vista.',
    mode: 'dark',
    font: 'inter',
    colors: null,
    preview: { bg: '#09090b', surface: '#121215', ink: '#ffffff', accent: '#fafafa', accentInk: '#09090b', charge: '#10b981' },
  },
  {
    id: 'moderno',
    label: 'Moderno El Cabo',
    description: 'Los colores de la ferretería: barra negra, amarillo del logo y franja de precaución.',
    mode: 'light',
    font: 'manrope',
    colors: {
      bg: '#f5f5f2',
      surface: '#ffffff',
      surfaceMuted: '#efefea',
      surfaceHover: '#e4e4dc',
      ink: '#111111',
      inkMuted: '#3a3a36',
      inkSubtle: '#55554f',
      border: '#e3e3dc',
      borderStrong: '#c9c9bf',
      accent: '#f0c000',
      accentHover: '#d9ad00',
      accentInk: '#111111',
      accentText: '#111111',
      charge: '#111111',
      chargeHover: '#2b2b2b',
      chargeInk: '#f0c000',
      focusBorder: '#111111',
      focusRing: 'rgba(240, 192, 0, 0.4)',
      heroFrom: '#111111',
      heroTo: '#262626',
      heroInk: '#ffffff',
      heroMuted: '#f0c000',
      chartRevenue: '#111111',
      chartProfit: '#d9ad00',
    },
    preview: {
      bg: '#f5f5f2',
      surface: '#ffffff',
      ink: '#111111',
      accent: '#f0c000',
      accentInk: '#111111',
      charge: '#111111',
      sidebar: '#111111',
    },
  },
  {
    id: 'oceano',
    label: 'Océano',
    description: 'Azules frescos y letra IBM Plex Sans.',
    mode: 'light',
    font: 'ibm-plex',
    colors: {
      bg: '#f0f6fb',
      surface: '#ffffff',
      surfaceMuted: '#e6f0f8',
      surfaceHover: '#d6e6f3',
      ink: '#0a1a2b',
      inkMuted: '#2d4558',
      inkSubtle: '#41596c',
      border: '#d3e2ee',
      borderStrong: '#b3cbdd',
      accent: '#0b5ea8',
      accentHover: '#084a86',
      accentInk: '#ffffff',
      accentText: '#0b5ea8',
      charge: '#0a7a56',
      chargeHover: '#086445',
      chargeInk: '#ffffff',
      focusBorder: '#0b5ea8',
      focusRing: 'rgba(11, 94, 168, 0.2)',
      heroFrom: '#0b3a63',
      heroTo: '#0b5ea8',
      heroInk: '#f4f9fd',
      heroMuted: '#c4dbee',
      chartRevenue: '#0b5ea8',
      chartProfit: '#0a7a56',
    },
    preview: { bg: '#f0f6fb', surface: '#ffffff', ink: '#0a1a2b', accent: '#0b5ea8', accentInk: '#ffffff', charge: '#0a7a56' },
  },
  {
    id: 'bosque',
    label: 'Bosque',
    description: 'Verdes naturales y letra Nunito Sans.',
    mode: 'light',
    font: 'nunito',
    colors: {
      bg: '#f3f7f2',
      surface: '#ffffff',
      surfaceMuted: '#e8f0e6',
      surfaceHover: '#d9e6d6',
      ink: '#10200f',
      inkMuted: '#34502f',
      inkSubtle: '#46603f',
      border: '#d6e3d2',
      borderStrong: '#b9cfb3',
      accent: '#1f6b34',
      accentHover: '#17552a',
      accentInk: '#ffffff',
      accentText: '#1f6b34',
      charge: '#b45309',
      chargeHover: '#92400e',
      chargeInk: '#ffffff',
      focusBorder: '#1f6b34',
      focusRing: 'rgba(31, 107, 52, 0.2)',
      heroFrom: '#12361b',
      heroTo: '#1f6b34',
      heroInk: '#f3faf1',
      heroMuted: '#cfe5cc',
      chartRevenue: '#1f6b34',
      chartProfit: '#b45309',
    },
    preview: { bg: '#f3f7f2', surface: '#ffffff', ink: '#10200f', accent: '#1f6b34', accentInk: '#ffffff', charge: '#b45309' },
  },
  {
    id: 'atardecer',
    label: 'Atardecer',
    description: 'Tonos cálidos terracota y letra Poppins.',
    mode: 'light',
    font: 'poppins',
    colors: {
      bg: '#fdf6f0',
      surface: '#fffefd',
      surfaceMuted: '#f8ebe0',
      surfaceHover: '#f1dccb',
      ink: '#2a1408',
      inkMuted: '#5a3a28',
      inkSubtle: '#6b4733',
      border: '#f0dccb',
      borderStrong: '#e0c3a9',
      accent: '#b93c0a',
      accentHover: '#9a3412',
      accentInk: '#ffffff',
      accentText: '#b93c0a',
      charge: '#15803d',
      chargeHover: '#166534',
      chargeInk: '#ffffff',
      focusBorder: '#b93c0a',
      focusRing: 'rgba(185, 60, 10, 0.2)',
      heroFrom: '#4a1d0a',
      heroTo: '#9a3412',
      heroInk: '#fff7f0',
      heroMuted: '#f3cdb3',
      chartRevenue: '#b93c0a',
      chartProfit: '#15803d',
    },
    preview: { bg: '#fdf6f0', surface: '#fffefd', ink: '#2a1408', accent: '#b93c0a', accentInk: '#ffffff', charge: '#15803d' },
  },
  {
    id: 'lavanda',
    label: 'Lavanda',
    description: 'Violeta suave y elegante con letra Inter.',
    mode: 'light',
    font: 'inter',
    colors: {
      bg: '#f6f4fc',
      surface: '#ffffff',
      surfaceMuted: '#ede9f8',
      surfaceHover: '#e0d9f3',
      ink: '#1b1233',
      inkMuted: '#453a63',
      inkSubtle: '#594e78',
      border: '#e3ddf3',
      borderStrong: '#cbc1e6',
      accent: '#6d28d9',
      accentHover: '#5b21b6',
      accentInk: '#ffffff',
      accentText: '#6d28d9',
      charge: '#0f766e',
      chargeHover: '#115e59',
      chargeInk: '#ffffff',
      focusBorder: '#6d28d9',
      focusRing: 'rgba(109, 40, 217, 0.2)',
      heroFrom: '#2e1065',
      heroTo: '#5b21b6',
      heroInk: '#f7f3ff',
      heroMuted: '#d6cbf5',
      chartRevenue: '#6d28d9',
      chartProfit: '#0f766e',
    },
    preview: { bg: '#f6f4fc', surface: '#ffffff', ink: '#1b1233', accent: '#6d28d9', accentInk: '#ffffff', charge: '#0f766e' },
  },
  {
    id: 'rosa',
    label: 'Rosa',
    description: 'Rosado elegante y femenino con letra Nunito Sans.',
    mode: 'light',
    font: 'nunito',
    colors: {
      bg: '#fdf4f8',
      surface: '#ffffff',
      surfaceMuted: '#fbe8f1',
      surfaceHover: '#f6d6e6',
      ink: '#2b0d1c',
      inkMuted: '#5c2e45',
      inkSubtle: '#6e3d55',
      border: '#f5d9e7',
      borderStrong: '#e9bcd2',
      accent: '#c2185b',
      accentHover: '#a31550',
      accentInk: '#ffffff',
      accentText: '#c2185b',
      charge: '#9d174d',
      chargeHover: '#831843',
      chargeInk: '#ffffff',
      focusBorder: '#c2185b',
      focusRing: 'rgba(194, 24, 91, 0.2)',
      heroFrom: '#831843',
      heroTo: '#b0155a',
      heroInk: '#fff5f9',
      heroMuted: '#fde0ee',
      chartRevenue: '#c2185b',
      chartProfit: '#0f766e',
    },
    preview: { bg: '#fdf4f8', surface: '#ffffff', ink: '#2b0d1c', accent: '#c2185b', accentInk: '#ffffff', charge: '#9d174d' },
  },
  {
    id: 'ios',
    label: 'iOS',
    description: 'Los colores de iPhone: gris claro, blanco y azul.',
    mode: 'light',
    font: 'sf',
    colors: {
      bg: '#f2f2f7',
      surface: '#ffffff',
      surfaceMuted: '#ececf1',
      surfaceHover: '#e2e2e8',
      ink: '#000000',
      inkMuted: '#3c3c43',
      inkSubtle: '#55555c',
      border: '#e5e5ea',
      borderStrong: '#c7c7cc',
      accent: '#0a64d6',
      accentHover: '#0855b8',
      accentInk: '#ffffff',
      accentText: '#0a64d6',
      charge: '#1e7a35',
      chargeHover: '#18672c',
      chargeInk: '#ffffff',
      focusBorder: '#0a64d6',
      focusRing: 'rgba(10, 100, 214, 0.22)',
      heroFrom: '#1c1c1e',
      heroTo: '#2c2c2e',
      heroInk: '#ffffff',
      heroMuted: '#c7c7cc',
      chartRevenue: '#0a64d6',
      chartProfit: '#1e7a35',
    },
    preview: { bg: '#f2f2f7', surface: '#ffffff', ink: '#000000', accent: '#0a64d6', accentInk: '#ffffff', charge: '#1e7a35' },
  },
  {
    id: 'android',
    label: 'Android',
    description: 'Material You: lila suave y letra Roboto.',
    mode: 'light',
    font: 'roboto',
    colors: {
      bg: '#fef7ff',
      surface: '#ffffff',
      surfaceMuted: '#f3edf7',
      surfaceHover: '#e8def8',
      ink: '#1d1b20',
      inkMuted: '#49454f',
      inkSubtle: '#58535f',
      border: '#e7e0ec',
      borderStrong: '#cac4d0',
      accent: '#6750a4',
      accentHover: '#563f91',
      accentInk: '#ffffff',
      accentText: '#6750a4',
      charge: '#386a20',
      chargeHover: '#2b5216',
      chargeInk: '#ffffff',
      focusBorder: '#6750a4',
      focusRing: 'rgba(103, 80, 164, 0.22)',
      heroFrom: '#21005d',
      heroTo: '#4f378b',
      heroInk: '#ffffff',
      heroMuted: '#e8def8',
      chartRevenue: '#6750a4',
      chartProfit: '#386a20',
    },
    preview: { bg: '#fef7ff', surface: '#ffffff', ink: '#1d1b20', accent: '#6750a4', accentInk: '#ffffff', charge: '#386a20' },
  },
  {
    id: 'medianoche',
    label: 'Medianoche',
    description: 'Oscuro azul noche con letra IBM Plex Sans.',
    mode: 'dark',
    font: 'ibm-plex',
    colors: {
      bg: '#0a1020',
      surface: '#111a30',
      surfaceMuted: '#16213b',
      surfaceHover: '#1e2b4a',
      ink: '#f1f5ff',
      inkMuted: '#c3cde6',
      inkSubtle: '#9eabca',
      border: '#1f2c4a',
      borderStrong: '#30416a',
      accent: '#6aa6ff',
      accentHover: '#8bbaff',
      accentInk: '#0a1020',
      accentText: '#8bbaff',
      charge: '#34d399',
      chargeHover: '#10b981',
      chargeInk: '#04140d',
      focusBorder: '#8bbaff',
      focusRing: 'rgba(106, 166, 255, 0.25)',
      heroFrom: '#16264a',
      heroTo: '#0e1830',
      heroInk: '#f1f5ff',
      heroMuted: '#a9b6d4',
      chartRevenue: '#6aa6ff',
      chartProfit: '#34d399',
    },
    preview: { bg: '#0a1020', surface: '#111a30', ink: '#f1f5ff', accent: '#6aa6ff', accentInk: '#0a1020', charge: '#34d399' },
  },
];

/** Colores de estados y sombras según el modo (los mismos de index.css). */
const MODE_VARS: Record<ThemeMode, Record<string, string>> = {
  light: {
    '--danger-bg': '#fef2f2',
    '--danger-ink': '#b91c1c',
    '--danger-border': '#fecaca',
    '--warn-bg': '#fffbeb',
    '--warn-ink': '#b45309',
    '--warn-border': '#fde68a',
    '--ok-bg': '#ecfdf5',
    '--ok-ink': '#047857',
    '--ok-border': '#a7f3d0',
    '--chart-cost': '#94a3b8',
    '--hero-border': 'rgba(255, 255, 255, 0.1)',
  },
  dark: {
    '--danger-bg': 'rgba(244, 63, 94, 0.12)',
    '--danger-ink': '#fda4af',
    '--danger-border': 'rgba(244, 63, 94, 0.28)',
    '--warn-bg': 'rgba(245, 158, 11, 0.12)',
    '--warn-ink': '#fcd34d',
    '--warn-border': 'rgba(245, 158, 11, 0.28)',
    '--ok-bg': 'rgba(16, 185, 129, 0.12)',
    '--ok-ink': '#6ee7b7',
    '--ok-border': 'rgba(16, 185, 129, 0.28)',
    '--chart-cost': '#52607d',
    '--hero-border': 'rgba(255, 255, 255, 0.12)',
  },
};

function themeVars(t: AppTheme): Record<string, string> {
  const c = t.colors;
  if (!c) return {};
  return {
    ...MODE_VARS[t.mode],
    '--bg': c.bg,
    '--surface': c.surface,
    '--surface-muted': c.surfaceMuted,
    '--surface-hover': c.surfaceHover,
    '--ink': c.ink,
    '--ink-muted': c.inkMuted,
    '--ink-subtle': c.inkSubtle,
    '--border': c.border,
    '--border-strong': c.borderStrong,
    '--divider': c.border,
    '--accent': c.accent,
    '--accent-hover': c.accentHover,
    '--accent-ink': c.accentInk,
    '--accent-text': c.accentText,
    '--charge': c.charge,
    '--charge-hover': c.chargeHover,
    '--charge-ink': c.chargeInk,
    '--focus-border': c.focusBorder,
    '--focus-ring': c.focusRing,
    '--hero-bg': `linear-gradient(135deg, ${c.heroFrom} 0%, ${c.heroTo} 100%)`,
    '--hero-ink': c.heroInk,
    '--hero-muted': c.heroMuted,
    '--chart-grid': c.border,
    '--chart-revenue': c.chartRevenue,
    '--chart-profit': c.chartProfit,
  };
}

/** Todas las variables que algún tema puede fijar (para limpiarlas al volver a Claro/Oscuro). */
const ALL_VARS = [...new Set(APP_THEMES.flatMap((t) => Object.keys(themeVars(t))))];

const THEME_STORAGE = 'elcabo_palette_v1';
const FONT_STORAGE = 'elcabo_font_v1';
/** Mismo key que usa AppContext para claro/oscuro. */
const MODE_STORAGE = 'elcabo_theme_v1';
export const THEME_CHANGE_EVENT = 'elcabo-theme-change';

export type FontChoice = FontId | 'theme';

/** Estilo de interfaz: forma de botones, campos, tarjetas y pestañas. */
export type UiStyle = 'standard' | 'ios' | 'android';

export const UI_STYLES: { id: UiStyle; label: string; description: string; font: FontId | null }[] = [
  { id: 'standard', label: 'Estándar', description: 'El diseño de siempre del sistema.', font: null },
  {
    id: 'ios',
    label: 'Tipo iOS',
    description: 'Esquinas suaves, campos rellenos, pestañas segmentadas y letra tipo San Francisco.',
    font: 'sf',
  },
  {
    id: 'android',
    label: 'Tipo Android',
    description: 'Material You: botones de píldora, tarjetas con elevación y letra Roboto.',
    font: 'roboto',
  },
];

const UI_STORAGE = 'elcabo_ui_v1';

export function getStoredUiStyle(): UiStyle {
  const raw = localStorage.getItem(UI_STORAGE);
  return UI_STYLES.some((u) => u.id === raw) ? (raw as UiStyle) : 'standard';
}

/** Letra que se usa: la elegida a mano; si no, la del estilo de interfaz; si no, la del tema. */
export function resolveFontId(theme: AppTheme, choice: FontChoice, ui: UiStyle): FontId {
  if (choice !== 'theme') return choice;
  return UI_STYLES.find((u) => u.id === ui)?.font ?? theme.font;
}

export function getTheme(id: string): AppTheme {
  return APP_THEMES.find((t) => t.id === id) ?? APP_THEMES[0];
}

export function getStoredThemeId(): string {
  const raw = localStorage.getItem(THEME_STORAGE);
  if (raw && APP_THEMES.some((t) => t.id === raw)) return raw;
  return localStorage.getItem(MODE_STORAGE) === 'dark' ? 'oscuro' : 'claro';
}

export function getStoredFontChoice(): FontChoice {
  const raw = localStorage.getItem(FONT_STORAGE);
  return raw && APP_FONTS.some((f) => f.id === raw) ? (raw as FontId) : 'theme';
}

function loadGoogleFont(font: AppFont): void {
  if (!font.google) return;
  const id = `font-${font.id}`;
  if (document.getElementById(id)) return;
  const link = document.createElement('link');
  link.id = id;
  link.rel = 'stylesheet';
  link.href = `https://fonts.googleapis.com/css2?family=${font.google}&display=swap`;
  document.head.appendChild(link);
}

/** Carga todas las letras (para las vistas previas de Configuración › Apariencia). */
export function loadAllFonts(): void {
  for (const f of APP_FONTS) loadGoogleFont(f);
}

function applyFont(theme: AppTheme, choice: FontChoice, ui: UiStyle): void {
  const fontId = resolveFontId(theme, choice, ui);
  const font = APP_FONTS.find((f) => f.id === fontId) ?? APP_FONTS[0];
  loadGoogleFont(font);
  const root = document.documentElement;
  if (font.id === 'inter') root.style.removeProperty('--font-sans');
  else root.style.setProperty('--font-sans', font.stack);
}

/** Aplica el tema y la tipografía en <html> y los guarda en este equipo. */
export function applyAppTheme(
  themeId: string,
  fontChoice: FontChoice = getStoredFontChoice(),
  ui: UiStyle = getStoredUiStyle(),
): AppTheme {
  const theme = getTheme(themeId);
  const root = document.documentElement;
  for (const v of ALL_VARS) root.style.removeProperty(v);
  for (const [k, v] of Object.entries(themeVars(theme))) root.style.setProperty(k, v);
  root.dataset.theme = theme.mode;
  root.dataset.palette = theme.id;
  if (ui === 'standard') delete root.dataset.ui;
  else root.dataset.ui = ui;
  applyFont(theme, fontChoice, ui);

  localStorage.setItem(THEME_STORAGE, theme.id);
  localStorage.setItem(FONT_STORAGE, fontChoice);
  localStorage.setItem(UI_STORAGE, ui);
  localStorage.setItem(MODE_STORAGE, theme.mode);
  window.dispatchEvent(new CustomEvent<ThemeMode>(THEME_CHANGE_EVENT, { detail: theme.mode }));
  return theme;
}

/** Al cargar la app, antes de pintar. */
export function initAppTheme(): void {
  applyAppTheme(getStoredThemeId(), getStoredFontChoice(), getStoredUiStyle());
}

/**
 * Botón claro/oscuro de la barra: si el tema elegido no es de ese modo,
 * se pasa a «Claro» u «Oscuro» (conservando la tipografía elegida).
 */
export function syncThemeToMode(mode: ThemeMode): void {
  const current = getTheme(getStoredThemeId());
  if (current.mode !== mode) applyAppTheme(mode === 'dark' ? 'oscuro' : 'claro');
}

// ─── Contraste (WCAG) para validar que los temas se lean bien ───

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const n = Number.parseInt(h.length === 3 ? h.replace(/(.)/g, '$1$1') : h, 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

export function contrastRatio(a: string, b: string): number {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}
