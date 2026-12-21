import type { ReactNode } from 'react';
import { motion } from 'motion/react';

export interface PillTabOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
  count?: number;
}

interface PillTabsProps<T extends string> {
  layoutId: string;
  options: ReadonlyArray<PillTabOption<T>>;
  value: T;
  onChange: (next: T) => void;
  size?: 'sm' | 'md';
  className?: string;
}

export function PillTabs<T extends string>({
  layoutId,
  options,
  value,
  onChange,
  size = 'md',
  className = '',
}: PillTabsProps<T>) {
  return (
    <div
      role="tablist"
      className={`pill-tabs inline-flex flex-wrap items-center gap-1 rounded-xl border p-1 ${className}`}
      style={{
        backgroundColor: 'var(--surface-muted)',
        borderColor: 'var(--border)',
      }}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            className={`pill-tabs-item relative inline-flex cursor-pointer items-center gap-1.5 rounded-lg border-0 bg-transparent font-medium transition-colors ${
              size === 'sm' ? 'px-2.5 py-1 text-[11px]' : 'px-3 py-1.5 text-xs'
            }`}
            style={{
              color: active ? 'var(--ink)' : 'var(--ink-muted)',
              fontWeight: active ? 600 : 500,
            }}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                className="pill-tabs-indicator absolute inset-0 rounded-lg"
                style={{
                  backgroundColor: 'var(--surface)',
                  boxShadow: 'var(--shadow-sm)',
                }}
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              {opt.icon}
              <span>{opt.label}</span>
              {opt.count !== undefined && (
                <span
                  className="rounded-full px-1.5 py-0.2 text-[10px] font-semibold tabular-nums"
                  style={{
                    backgroundColor: active ? 'var(--surface-muted)' : 'var(--surface)',
                    color: active ? 'var(--ink)' : 'var(--ink-muted)',
                  }}
                >
                  {opt.count}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
