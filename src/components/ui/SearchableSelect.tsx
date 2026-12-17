import {
  Children,
  Fragment,
  isValidElement,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Search, X } from 'lucide-react';
import { matchesQuery, useFloatingPanel } from './useFloatingPanel';

export interface SearchableOption {
  value: string;
  label: string;
  disabled?: boolean;
  group?: string;
}

/** Evento mínimo compatible con los manejadores de <select>: e.target.value */
export interface SelectLikeChange {
  target: { value: string };
  currentTarget: { value: string };
}

interface SearchableSelectProps {
  value: string | number | null | undefined;
  onChange?: (e: SelectLikeChange) => void;
  /** Alternativa directa a onChange. */
  onValueChange?: (value: string) => void;
  /** Opciones explícitas; si no se pasan, se leen de los <option>/<optgroup> hijos. */
  options?: SearchableOption[];
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  disabled?: boolean;
  required?: boolean;
  placeholder?: string;
  id?: string;
  name?: string;
  title?: string;
  autoFocus?: boolean;
  'aria-label'?: string;
  /** Muestra un botón para limpiar la selección (vuelve a ''). */
  clearable?: boolean;
}

function nodeText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return nodeText(node.props.children);
  return '';
}

function collectOptions(children: ReactNode, group?: string, out: SearchableOption[] = []): SearchableOption[] {
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    const props = child.props as {
      value?: string | number;
      children?: ReactNode;
      disabled?: boolean;
      label?: string;
      hidden?: boolean;
    };
    if (child.type === Fragment) {
      collectOptions(props.children, group, out);
    } else if (child.type === 'optgroup') {
      collectOptions(props.children, props.label, out);
    } else if (child.type === 'option') {
      if (props.hidden) return;
      const label = nodeText(props.children).replace(/\s+/g, ' ').trim();
      out.push({
        value: props.value !== undefined ? String(props.value) : label,
        label,
        disabled: props.disabled,
        group,
      });
    }
  });
  return out;
}

/**
 * Selector con búsqueda: reemplazo directo de <select>. Permite escribir para filtrar las
 * opciones en tiempo real y navegar con el teclado (↑ ↓ Enter Esc).
 */
export function SearchableSelect({
  value,
  onChange,
  onValueChange,
  options,
  children,
  className = '',
  style,
  disabled,
  required,
  placeholder,
  id,
  name,
  title,
  autoFocus,
  'aria-label': ariaLabel,
  clearable,
}: SearchableSelectProps) {
  const listId = useId();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const allOptions = useMemo(() => options ?? collectOptions(children), [options, children]);
  const current = value === null || value === undefined ? '' : String(value);
  const selected = allOptions.find((o) => o.value === current);

  const filtered = useMemo(
    () => allOptions.filter((o) => matchesQuery(`${o.label} ${o.group ?? ''}`, query)),
    [allOptions, query],
  );

  const pos = useFloatingPanel(wrapRef, open, { minWidth: 220, preferredHeight: 300 });

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (wrapRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      setOpen(false);
      setQuery('');
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const idx = filtered.findIndex((o) => o.value === current && !o.disabled);
    setActive(idx >= 0 ? idx : Math.max(0, filtered.findIndex((o) => !o.disabled)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query]);

  useEffect(() => {
    if (!open || !panelRef.current) return;
    const el = panelRef.current.querySelector<HTMLElement>(`[data-idx="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const commit = (opt: SearchableOption) => {
    if (opt.disabled) return;
    setOpen(false);
    setQuery('');
    if (opt.value !== current) {
      onChange?.({ target: { value: opt.value }, currentTarget: { value: opt.value } });
      onValueChange?.(opt.value);
    }
    inputRef.current?.blur();
  };

  const move = (dir: 1 | -1) => {
    if (filtered.length === 0) return;
    let next = active;
    for (let i = 0; i < filtered.length; i++) {
      next = (next + dir + filtered.length) % filtered.length;
      if (!filtered[next].disabled) break;
    }
    setActive(next);
  };

  const emptyOption = allOptions.find((o) => o.value === '');
  const showClear = clearable && current !== '' && !disabled;

  let lastGroup: string | undefined;

  return (
    <div
      ref={wrapRef}
      className={`searchable-select field-input relative flex items-center gap-1.5 ${className}`}
      style={{ ...style, ...(disabled ? { opacity: 0.6, cursor: 'not-allowed' } : {}) }}
      title={title}
      onMouseDown={(e) => {
        // Los clics dentro del panel (portal) también llegan aquí por React: se ignoran para que
        // la opción elegida se muestre de inmediato y el panel no se vuelva a abrir
        if (disabled || !wrapRef.current?.contains(e.target as Node)) return;
        if (e.target !== inputRef.current) e.preventDefault();
        if (!open) setOpen(true);
        inputRef.current?.focus();
      }}
    >
      {open && <Search size={14} className="shrink-0" style={{ color: 'var(--ink-muted)' }} aria-hidden="true" />}
      <input
        ref={inputRef}
        id={id}
        name={name}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-label={ariaLabel}
        autoComplete="off"
        autoFocus={autoFocus}
        disabled={disabled}
        className="min-w-0 flex-1 truncate bg-transparent outline-none"
        style={{ font: 'inherit', color: 'inherit', cursor: disabled ? 'not-allowed' : 'text' }}
        placeholder={open ? (selected?.label || 'Escriba para buscar…') : placeholder ?? emptyOption?.label ?? 'Seleccione…'}
        value={open ? query : selected?.label ?? ''}
        onFocus={() => !disabled && setOpen(true)}
        onChange={(e) => {
          setQuery(e.target.value);
          if (!open) setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!open) setOpen(true);
            else move(1);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            move(-1);
          } else if (e.key === 'Enter') {
            if (open && filtered[active]) {
              e.preventDefault();
              commit(filtered[active]);
            }
          } else if (e.key === 'Escape') {
            if (open) {
              e.stopPropagation();
              setOpen(false);
              setQuery('');
            }
          } else if (e.key === 'Tab') {
            setOpen(false);
            setQuery('');
          }
        }}
      />
      {showClear && (
        <button
          type="button"
          className="shrink-0 rounded p-0.5"
          style={{ color: 'var(--ink-muted)' }}
          aria-label="Quitar selección"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onChange?.({ target: { value: '' }, currentTarget: { value: '' } });
            onValueChange?.('');
          }}
        >
          <X size={14} />
        </button>
      )}
      <ChevronDown size={15} className="shrink-0" style={{ color: 'var(--ink-muted)' }} aria-hidden="true" />
      {required && (
        <input
          tabIndex={-1}
          aria-hidden="true"
          required
          value={current}
          onChange={() => undefined}
          className="pointer-events-none absolute bottom-0 left-1/2 h-px w-px opacity-0"
        />
      )}
      {open &&
        pos &&
        createPortal(
          <div
            ref={panelRef}
            id={listId}
            role="listbox"
            onMouseDown={(e) => e.stopPropagation()}
            className="searchable-panel fixed z-[1000] overflow-y-auto rounded-lg border p-1 shadow-lg"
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
            {filtered.length === 0 && (
              <div className="px-3 py-2 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                Sin coincidencias
              </div>
            )}
            {filtered.map((opt, idx) => {
              const header = opt.group && opt.group !== lastGroup ? opt.group : null;
              lastGroup = opt.group;
              const isSel = opt.value === current;
              return (
                <Fragment key={`${opt.value}-${idx}`}>
                  {header && (
                    <div className="px-3 pt-2 pb-1 text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--ink-muted)' }}>
                      {header}
                    </div>
                  )}
                  <div
                    role="option"
                    aria-selected={isSel}
                    aria-disabled={opt.disabled}
                    data-idx={idx}
                    className="cursor-pointer rounded-md px-3 py-1.5 text-sm"
                    style={{
                      fontWeight: isSel ? 700 : 500,
                      opacity: opt.disabled ? 0.45 : 1,
                      backgroundColor: idx === active ? 'var(--surface-muted)' : undefined,
                    }}
                    onMouseEnter={() => setActive(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      commit(opt);
                    }}
                  >
                    {opt.label || ' '}
                  </div>
                </Fragment>
              );
            })}
          </div>,
          document.body,
        )}
    </div>
  );
}
