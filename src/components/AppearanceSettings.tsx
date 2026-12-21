import { useEffect, useState } from 'react';
import { Check, LayoutGrid, Moon, Palette, RotateCcw, Sun, Type } from 'lucide-react';
import { BentoCard } from '@/components/dashboard/BentoCard';
import {
  APP_FONTS,
  APP_THEMES,
  applyAppTheme,
  getStoredFontChoice,
  getStoredThemeId,
  getStoredUiStyle,
  getTheme,
  loadAllFonts,
  resolveFontId,
  UI_STYLES,
  type AppTheme,
  type FontChoice,
  type UiStyle,
} from '@/lib/appTheme';

/** Miniatura de la forma de los controles en cada estilo de interfaz. */
function UiPreview({ ui }: { ui: UiStyle }) {
  const r = ui === 'ios' ? { card: 14, btn: 10, input: 8, seg: 7 } : ui === 'android' ? { card: 10, btn: 999, input: 4, seg: 999 } : { card: 12, btn: 8, input: 8, seg: 8 };
  return (
    <div className="space-y-2 rounded-xl p-2.5" style={{ backgroundColor: 'var(--surface-muted)' }} aria-hidden="true">
      <div
        className="space-y-2 p-2.5"
        style={{
          backgroundColor: 'var(--surface)',
          borderRadius: r.card,
          border: ui === 'standard' ? '1px solid var(--border)' : '1px solid transparent',
          boxShadow: ui === 'android' ? '0 1px 2px rgba(0,0,0,.18), 0 1px 3px 1px rgba(0,0,0,.09)' : ui === 'ios' ? '0 4px 14px -6px rgba(0,0,0,.12)' : 'var(--shadow-sm)',
        }}
      >
        <div
          className="flex gap-1 p-0.5 text-[10px] font-semibold"
          style={{
            borderRadius: r.seg,
            backgroundColor: ui === 'android' ? 'transparent' : 'var(--surface-muted)',
            border: ui === 'android' ? '1px solid var(--border-strong)' : '1px solid transparent',
          }}
        >
          <span
            className="flex-1 py-0.5 text-center"
            style={{
              borderRadius: r.seg,
              backgroundColor: ui === 'android' ? 'color-mix(in srgb, var(--accent) 16%, var(--surface))' : 'var(--surface)',
              color: 'var(--ink)',
            }}
          >
            Hoy
          </span>
          <span className="flex-1 py-0.5 text-center" style={{ color: 'var(--ink-muted)' }}>
            Mes
          </span>
        </div>
        <div
          className="h-6"
          style={{
            borderRadius: r.input,
            backgroundColor: ui === 'ios' ? 'var(--surface-muted)' : 'var(--surface)',
            border: ui === 'ios' ? '1px solid transparent' : `1px solid ${ui === 'android' ? 'var(--ink-subtle)' : 'var(--border-strong)'}`,
          }}
        />
        <span
          className="inline-block px-3 py-1 text-[10px] font-bold"
          style={{ borderRadius: r.btn, backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' }}
        >
          Guardar
        </span>
      </div>
    </div>
  );
}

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
        <div className="flex w-10 flex-col gap-1.5 rounded-lg p-1.5" style={{ backgroundColor: p.sidebar ?? p.surface }}>
          <span className="h-2 rounded" style={{ backgroundColor: p.accent }} />
          <span className="h-2 rounded opacity-30" style={{ backgroundColor: p.sidebar ? '#ffffff' : p.ink }} />
          <span className="h-2 rounded opacity-30" style={{ backgroundColor: p.sidebar ? '#ffffff' : p.ink }} />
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
  const [uiStyle, setUiStyle] = useState<UiStyle>(getStoredUiStyle);

  useEffect(() => loadAllFonts(), []);

  const current = getTheme(themeId);
  const fontStackOf = (t: AppTheme) => {
    const id = resolveFontId(t, fontChoice, uiStyle);
    return (APP_FONTS.find((f) => f.id === id) ?? APP_FONTS[0]).stack;
  };

  const chooseTheme = (id: string) => {
    applyAppTheme(id, fontChoice, uiStyle);
    setThemeId(id);
  };

  const chooseFont = (choice: FontChoice) => {
    applyAppTheme(themeId, choice, uiStyle);
    setFontChoice(choice);
  };

  const chooseUi = (ui: UiStyle) => {
    applyAppTheme(themeId, fontChoice, ui);
    setUiStyle(ui);
  };

  const reset = () => {
    applyAppTheme('claro', 'theme', 'standard');
    setThemeId('claro');
    setFontChoice('theme');
    setUiStyle('standard');
  };

  // Letra automática: la del estilo de interfaz (iOS / Android) o, si no, la del tema
  const autoFontId = resolveFontId(current, 'theme', uiStyle);
  const themeFontLabel = APP_FONTS.find((f) => f.id === autoFontId)?.label ?? 'Inter';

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
            <LayoutGrid size={18} /> Estilo de interfaz
          </h2>
          <p className="mt-0.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
            Cambia la forma de botones, campos, pestañas y tarjetas. Combina con cualquier tema de colores.
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {UI_STYLES.map((u) => {
            const selected = u.id === uiStyle;
            return (
              <button
                key={u.id}
                type="button"
                aria-pressed={selected}
                onClick={() => chooseUi(u.id)}
                className="flex flex-col gap-2.5 rounded-2xl border p-3 text-left"
                style={{
                  backgroundColor: selected ? 'var(--surface-muted)' : 'var(--surface)',
                  borderColor: selected ? 'var(--focus-border)' : 'var(--border)',
                  boxShadow: selected ? '0 0 0 2px var(--focus-border)' : undefined,
                }}
              >
                <UiPreview ui={u.id} />
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="block text-base font-bold" style={{ color: 'var(--ink)' }}>
                      {u.label}
                    </span>
                    <span className="mt-0.5 block text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                      {u.description}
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
        <p className="text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
          Consejo: para que se vea igual que un iPhone o un Android, combine el estilo con el tema de colores del mismo nombre.
        </p>
      </BentoCard>

      <BentoCard largeRadius className="space-y-4 p-5">
        <div>
          <h2 className="inline-flex items-center gap-2 text-lg font-bold">
            <Type size={18} /> Tipografía
          </h2>
          <p className="mt-0.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
            Por defecto se usa la letra del estilo de interfaz o del tema. Puede elegir otra sin cambiar los colores.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {[{ id: 'theme' as const, label: `La del tema (${themeFontLabel})` }, ...APP_FONTS].map((f) => {
            const selected = f.id === fontChoice;
            const stack =
              f.id === 'theme'
                ? (APP_FONTS.find((x) => x.id === autoFontId) ?? APP_FONTS[0]).stack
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
