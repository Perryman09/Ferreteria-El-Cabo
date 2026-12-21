import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Search, X } from 'lucide-react';
import { useFloatingPanel } from './useFloatingPanel';

export interface AutocompleteSuggestion {
  key: string;
  label: string;
  sublabel?: string;
  /** Texto a la derecha (precio, total, etc.). */
  meta?: string;
  icon?: ReactNode;
}

interface AutocompleteSearchProps {
  value: string;
  onChange: (value: string) => void;
  /** Sugerencias ya filtradas para el texto actual (máx. recomendado 8). */
  suggestions: AutocompleteSuggestion[];
  onSelect: (suggestion: AutocompleteSuggestion) => void;
  placeholder?: string;
  className?: string;
  inputClassName?: string;
  style?: CSSProperties;
  'aria-label'?: string;
  /** Mínimo de caracteres para mostrar sugerencias. */
  minChars?: number;
  autoFocus?: boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}

/** Buscador con sugerencias en tiempo real (↑ ↓ Enter Esc). */
export function AutocompleteSearch({
  value,
  onChange,
  suggestions,
  onSelect,
  placeholder,
  className = '',
  inputClassName = '',
  style,
  'aria-label': ariaLabel,
  minChars = 1,
  autoFocus,
  onKeyDown,
}: AutocompleteSearchProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const open = focused && !dismissed && value.trim().length >= minChars && suggestions.length > 0;
  const pos = useFloatingPanel(wrapRef, open, { minWidth: 280, preferredHeight: 360 });

  useEffect(() => {
    setActive(0);
    setDismissed(false);
  }, [value]);

  const choose = (s: AutocompleteSuggestion) => {
    setDismissed(true);
    onSelect(s);
  };

  return (
    <div ref={wrapRef} className={`relative ${className}`} style={style}>
      <Search
        size={16}
        className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
        style={{ color: 'var(--ink-muted)' }}
        aria-hidden="true"
      />
      <input
        type="search"
        autoComplete="off"
        autoFocus={autoFocus}
        aria-label={ariaLabel ?? placeholder}
        aria-expanded={open}
        role="combobox"
        className={`field-input w-full pl-9 ${value ? 'pr-8' : ''} ${inputClassName}`}
        placeholder={placeholder}
        value={value}
        onFocus={() => setFocused(true)}
        onClick={() => setDismissed(false)}
        onBlur={() => setTimeout(() => setFocused(false), 120)}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (open) {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => (a + 1) % suggestions.length);
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => (a - 1 + suggestions.length) % suggestions.length);
              return;
            }
            if (e.key === 'Enter' && suggestions[active]) {
              e.preventDefault();
              choose(suggestions[active]);
              return;
            }
            if (e.key === 'Escape') {
              e.stopPropagation();
              setDismissed(true);
              return;
            }
          }
          onKeyDown?.(e);
        }}
      />
      {value && (
        <button
          type="button"
          className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5"
          style={{ color: 'var(--ink-muted)' }}
          aria-label="Limpiar búsqueda"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onChange('')}
        >
          <X size={15} />
        </button>
      )}
      {open &&
        pos &&
        createPortal(
          <div
            ref={panelRef}
            role="listbox"
            className="fixed z-[1000] overflow-y-auto rounded-lg border p-1 shadow-lg"
            style={{
              top: pos.top,
              left: pos.left,
              width: pos.width,
              maxHeight: pos.maxHeight,
              transform: pos.above ? 'translateY(-100%)' : undefined,
              backgroundColor: 'var(--surface)',
              borderColor: 'var(--border)',
            }}
          >
            {suggestions.map((s, idx) => (
              <div
                key={s.key}
                role="option"
                aria-selected={idx === active}
                className="flex cursor-pointer items-center gap-2.5 rounded-md px-3 py-2"
                style={{ backgroundColor: idx === active ? 'var(--surface-muted)' : undefined }}
                onMouseEnter={() => setActive(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(s);
                }}
              >
                {s.icon && <span className="shrink-0" style={{ color: 'var(--ink-muted)' }}>{s.icon}</span>}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold">{s.label}</div>
                  {s.sublabel && (
                    <div className="truncate text-xs font-medium" style={{ color: 'var(--ink-muted)' }}>
                      {s.sublabel}
                    </div>
                  )}
                </div>
                {s.meta && <div className="shrink-0 text-sm font-bold tabular-nums">{s.meta}</div>}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}
