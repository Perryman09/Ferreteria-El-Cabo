import { expect, test } from 'vitest';
import { APP_THEMES, contrastRatio } from './appTheme';

// Cada tema con colores propios debe leerse bien (WCAG AA: 4.5 para texto normal).
const themes = APP_THEMES.filter((t) => t.colors);

test.each(themes.map((t) => [t.label, t] as const))('contraste del tema %s', (_label, t) => {
  const c = t.colors!;
  const pairs: [string, string, string, number][] = [
    ['texto / fondo', c.ink, c.bg, 7],
    ['texto / tarjeta', c.ink, c.surface, 7],
    ['texto / tarjeta gris', c.ink, c.surfaceMuted, 7],
    ['texto secundario / tarjeta', c.inkMuted, c.surface, 4.5],
    ['texto secundario / tarjeta gris', c.inkMuted, c.surfaceMuted, 4.5],
    ['texto tenue / tarjeta', c.inkSubtle, c.surface, 4.5],
    ['botón principal', c.accentInk, c.accent, 4.5],
    ['botón principal (hover)', c.accentInk, c.accentHover, 4.5],
    ['texto resaltado / tarjeta', c.accentText, c.surface, 4.5],
    ['botón cobrar', c.chargeInk, c.charge, 4.5],
    ['botón cobrar (hover)', c.chargeInk, c.chargeHover, 4.5],
    ['banner (inicio)', c.heroInk, c.heroFrom, 4.5],
    ['banner (final)', c.heroInk, c.heroTo, 4.5],
    ['banner secundario (inicio)', c.heroMuted, c.heroFrom, 4.5],
    ['banner secundario (final)', c.heroMuted, c.heroTo, 4.5],
    ['borde de foco / tarjeta', c.focusBorder, c.surface, 3],
  ];
  for (const [name, fg, bg, min] of pairs) {
    expect(contrastRatio(fg, bg), `${t.label}: ${name}`).toBeGreaterThanOrEqual(min);
  }
});

test('ids únicos', () => {
  expect(new Set(APP_THEMES.map((t) => t.id)).size).toBe(APP_THEMES.length);
});
