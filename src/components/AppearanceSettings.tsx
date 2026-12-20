import { useEffect, useState } from 'react';
import { Check, Moon, Palette, RotateCcw, Sun, Type } from 'lucide-react';
import { BentoCard } from '@/components/dashboard/BentoCard';
import {
  APP_FONTS,
  APP_THEMES,
  applyAppTheme,
  getStoredFontChoice,
  getStoredThemeId,
  getTheme,
  loadAllFonts,
  type AppTheme,
  type FontChoice,
} from '@/lib/appTheme';

/** Miniatura del tema con sus propios colores (no los del tema activo). */
function ThemePreview({ theme, fontStack }: { theme: AppTheme; fontStack: string }) {
  const p = theme.preview;
  return (
    <div
      className="overflow-hidden rounded-xl border"
      style={{ backgroundColor: p.bg, borderColor: 'rgba(0,0,0,0.08)', fontFamily: fontStack }}
      aria-hidden="true"
    >
      <div className="flex gap-2 p-2.5">
        {/* Barra lateral */}
        <div className="flex w-10 flex-col gap-1.5 rounded-lg p-1.5" style={{ backgroundColor: p.surface }}>
          <span className="h-2 rounded" style={{ backgroundColor: p.accent }} />
          <span className="h-2 rounded opacity-30" style={{ backgroundColor: p.ink }} />
          <span className="h-2 rounded opacity-30" style={{ backgroundColor: p.ink }} />
        </div>
        {/* Contenido */}
        <div className="flex flex-1 flex-col gap-1.5 rounded-lg p-2" style={{ backgroundColor: p.surface }}>
          <span className="text-base leading-none font-bold" style={{ color: p.ink }}>
            Aa 123
          </span>
          <span className="h-1.5 w-3/4 rounded opacity-25" style={{ backgroundColor: p.ink }} />
          <div className="mt-auto flex gap-1.5">
            <span
              className="rounded-md px-2 py-0.5 text-[10px] font-bold"
              style={{ backgroundColor: p.accent, color: p.accentInk }}
            >
              Guardar
            </span>
            <span
              className="rounded-md px-2 py-0.5 text-[10px] font-bold"
              style={{ backgroundColor: p.charge, color: theme.colors?.chargeInk ?? '#ffffff' }}
            >
              Cobrar
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Configuración › Apariencia: tema de colores y tipografía (se guarda en este equipo). */
export function AppearanceSettings() {
  const [themeId, setThemeId] = useState(getStoredThemeId);
  const [fontChoice, setFontChoice] = useState<FontChoice>(getStoredFontChoice);

  useEffect(() => loadAllFonts(), []);

  const current = getTheme(themeId);
  const fontStackOf = (t: AppTheme) => {
    const id = fontChoice === 'theme' ? t.font : fontChoice;
    return (APP_FONTS.find((f) => f.id === id) ?? APP_FONTS[0]).stack;
  };

  const chooseTheme = (id: string) => {
    applyAppTheme(id, fontChoice);
    setThemeId(id);
  };

  const chooseFont = (choice: FontChoice) => {
    applyAppTheme(themeId, choice);
    setFontChoice(choice);
  };

  const reset = () => {
    applyAppTheme('claro', 'theme');
    setThemeId('claro');
    setFontChoice('theme');
  };

  const themeFontLabel = APP_FONTS.find((f) => f.id === current.font)?.label ?? 'Inter';

  return (
    <div className="space-y-4">
      <BentoCard largeRadius className="space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="inline-flex items-center gap-2 text-lg font-bold">
              <Palette size={18} /> Tema del sistema
            </h2>
            <p className="mt-0.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
              Cambia los colores y la letra de todas las pantallas. Se guarda en este equipo; cada caja puede tener el suyo.
            </p>
          </div>
          <button type="button" className="btn text-sm font-semibold" onClick={reset}>
            <RotateCcw size={15} /> Restablecer
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {APP_THEMES.map((t) => {
            const selected = t.id === themeId;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={selected}
                onClick={() => chooseTheme(t.id)}
                className="flex flex-col gap-2.5 rounded-2xl border p-3 text-left transition-colors"
                style={{
                  backgroundColor: selected ? 'var(--surface-muted)' : 'var(--surface)',
                  borderColor: selected ? 'var(--focus-border)' : 'var(--border)',
                  boxShadow: selected ? '0 0 0 2px var(--focus-border)' : undefined,
                }}
              >
                <ThemePreview theme={t} fontStack={fontStackOf(t)} />
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="flex items-center gap-1.5 text-base font-bold" style={{ color: 'var(--ink)' }}>
                      {t.mode === 'dark' ? <Moon size={14} /> : <Sun size={14} />}
                      {t.label}
                    </span>
                    <span className="mt-0.5 block text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                      {t.description}
                    </span>
                  </div>
                  {selected && (
                    <span
                      className="grid h-6 w-6 shrink-0 place-items-center rounded-full"
                      style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' }}
                    >
                      <Check size={14} strokeWidth={3} />
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </BentoCard>

      <BentoCard largeRadius className="space-y-4 p-5">
        <div>
          <h2 className="inline-flex items-center gap-2 text-lg font-bold">
            <Type size={18} /> Tipografía
          </h2>
          <p className="mt-0.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
            Por defecto se usa la letra del tema. Puede elegir otra sin cambiar los colores.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {[{ id: 'theme' as const, label: `La del tema (${themeFontLabel})` }, ...APP_FONTS].map((f) => {
            const selected = f.id === fontChoice;
            const stack =
              f.id === 'theme'
                ? (APP_FONTS.find((x) => x.id === current.font) ?? APP_FONTS[0]).stack
                : (APP_FONTS.find((x) => x.id === f.id) ?? APP_FONTS[0]).stack;
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={selected}
                onClick={() => chooseFont(f.id)}
                className="flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left"
                style={{
                  backgroundColor: selected ? 'var(--surface-muted)' : 'var(--surface)',
                  borderColor: selected ? 'var(--focus-border)' : 'var(--border)',
                  boxShadow: selected ? '0 0 0 2px var(--focus-border)' : undefined,
                }}
              >
                <span style={{ fontFamily: stack }}>
                  <span className="block text-base font-bold" style={{ color: 'var(--ink)' }}>
                    {f.label}
                  </span>
                  <span className="block text-sm font-medium tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                    Martillo 16 oz · C$ 1,250.00
                  </span>
                </span>
                {selected && <Check size={18} strokeWidth={3} style={{ color: 'var(--accent-text)' }} />}
              </button>
            );
          })}
        </div>
      </BentoCard>
    </div>
  );
}
