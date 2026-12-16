import type { CSSProperties, ReactNode } from 'react';
import { motion } from 'motion/react';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';

export const bentoContainerVariants = {
  hidden: { opacity: 0 },
  show: {
    opacity: 1,
    transition: {
      staggerChildren: 0.04,
      delayChildren: 0.02,
    },
  },
};

export const bentoItemVariants = {
  hidden: {
    opacity: 0,
    filter: 'blur(8px)',
    y: 12,
  },
  show: {
    opacity: 1,
    filter: 'blur(0px)',
    y: 0,
    transition: {
      duration: 0.42,
      ease: [0.16, 1, 0.3, 1] as [number, number, number, number],
    },
  },
};

export function BentoGrid({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <motion.div
      variants={bentoContainerVariants}
      initial="hidden"
      animate="show"
      className={className}
    >
      {children}
    </motion.div>
  );
}

export function DeltaBadge({
  deltaPct,
  invert = false,
  label,
}: {
  deltaPct: number | null;
  invert?: boolean;
  label?: string;
}) {
  if (deltaPct === null || !Number.isFinite(deltaPct)) {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums"
        style={{ backgroundColor: 'var(--surface-muted)', color: 'var(--ink-muted)' }}
      >
        <Minus size={11} />
        <span>Sin base previa</span>
      </span>
    );
  }

  const rounded = Math.round(deltaPct * 10) / 10;
  const isPositive = rounded > 0;
  const isZero = Math.abs(rounded) < 0.05;
  const isGood = invert ? !isPositive : isPositive;

  if (isZero) {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums"
        style={{ backgroundColor: 'var(--surface-muted)', color: 'var(--ink-muted)' }}
      >
        <Minus size={11} />
        <span>0.0%{label ? ` ${label}` : ''}</span>
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center gap-0.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold tabular-nums"
      style={{
        backgroundColor: isGood ? 'var(--ok-bg)' : 'var(--danger-bg)',
        borderColor: isGood ? 'var(--ok-border)' : 'var(--danger-border)',
        color: isGood ? 'var(--ok-ink)' : 'var(--danger-ink)',
      }}
    >
      {isPositive ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
      <span>
        {isPositive ? '+' : ''}
        {rounded.toFixed(1)}%{label ? ` ${label}` : ''}
      </span>
    </span>
  );
}

interface BentoCardProps {
  children: ReactNode;
  className?: string;
  largeRadius?: boolean;
  hero?: boolean;
  onClick?: () => void;
  style?: CSSProperties;
}

export function BentoCard({
  children,
  className = '',
  largeRadius = false,
  hero = false,
  onClick,
  style,
}: BentoCardProps) {
  const baseClass = hero ? 'bento-hero' : largeRadius ? 'bento-card-lg' : 'bento-card';
  return (
    <motion.div
      variants={bentoItemVariants}
      whileHover={onClick ? { y: -2 } : undefined}
      onClick={onClick}
      style={style}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
      className={`${baseClass} ${
        onClick ? 'cursor-pointer transition-colors hover:border-[var(--border-strong)]' : ''
      } ${className}`}
    >
      {children}
    </motion.div>
  );
}
