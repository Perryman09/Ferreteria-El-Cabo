import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';
import { useFloatingPanel } from './useFloatingPanel';

export interface ActionItem {
  label: string;
  icon?: ReactNode;
  onClick: () => void;
  /** Acción destructiva (texto en rojo). */
  danger?: boolean;
  disabled?: boolean;
  /** Oculta la opción (p. ej. por permisos). */
  hidden?: boolean;
  title?: string;
}

/** Botón desplegable «Acciones ▾» para la columna de acciones de las tablas. */
export function ActionsMenu({ items, label = 'Acciones', size = 'sm' }: { items: ActionItem[]; label?: string; size?: 'sm' | 'md' }) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const visible = items.filter((i) => !i.hidden);
  const pos = useFloatingPanel(btnRef, open, { minWidth: 190, preferredHeight: 320, align: 'right' });

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  if (visible.length === 0) return null;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`btn ${size === 'sm' ? 'text-xs' : 'text-sm'} whitespace-nowrap`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {label} <ChevronDown size={14} />
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={panelRef}
            role="menu"
            className="fixed z-[1000] overflow-y-auto rounded-lg border p-1 shadow-lg"
            style={{
              top: pos.top,
              left: pos.left,
              minWidth: pos.width,
              maxHeight: pos.maxHeight,
              transform: pos.above ? 'translateY(-100%)' : undefined,
              backgroundColor: 'var(--surface)',
              borderColor: 'var(--border)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {visible.map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                title={item.title}
                className="actions-menu-item flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-45"
                style={{ color: item.danger ? 'var(--danger-ink)' : 'var(--ink)' }}
                onClick={() => {
                  setOpen(false);
                  item.onClick();
                }}
              >
                <span className="flex w-4 shrink-0 justify-center">{item.icon}</span>
                {item.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
