import { useEffect, useRef, useState } from 'react';
import { animate } from 'motion/react';

type CounterFormat = 'currency' | 'integer' | 'decimal' | 'percent';

interface AnimatedCounterProps {
  value: number;
  format?: CounterFormat;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  className?: string;
}

const moneyFormatter = new Intl.NumberFormat('es-NI', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const intFormatter = new Intl.NumberFormat('es-NI', {
  maximumFractionDigits: 0,
});

function formatValue(val: number, format: CounterFormat, decimals?: number): string {
  const safe = Number.isFinite(val) ? val : 0;
  if (format === 'currency') return `C$ ${moneyFormatter.format(safe)}`;
  if (format === 'integer') return intFormatter.format(Math.round(safe));
  if (format === 'percent') return `${safe.toFixed(decimals ?? 1)}%`;
  const decFmt = new Intl.NumberFormat('es-NI', {
    minimumFractionDigits: decimals ?? 1,
    maximumFractionDigits: decimals ?? 2,
  });
  return decFmt.format(safe);
}

export function AnimatedCounter({
  value,
  format = 'integer',
  decimals,
  prefix = '',
  suffix = '',
  className = '',
}: AnimatedCounterProps) {
  const safeTarget = Number.isFinite(value) ? value : 0;
  const prevRef = useRef<number>(safeTarget);
  const [display, setDisplay] = useState<string>(() => formatValue(safeTarget, format, decimals));

  useEffect(() => {
    const from = prevRef.current;
    prevRef.current = safeTarget;
    if (Math.abs(from - safeTarget) < 0.001) {
      setDisplay(formatValue(safeTarget, format, decimals));
      return;
    }

    const controls = animate(from, safeTarget, {
      duration: 0.52,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (latest) => {
        setDisplay(formatValue(latest, format, decimals));
      },
      onComplete: () => {
        setDisplay(formatValue(safeTarget, format, decimals));
      },
    });

    return () => controls.stop();
  }, [safeTarget, format, decimals]);

  return (
    <span className={`whitespace-nowrap tabular-nums ${className}`}>
      {prefix}
      {display}
      {suffix}
    </span>
  );
}
