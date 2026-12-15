import { useEffect, useRef, useState } from 'react';
import { animate } from 'motion/react';

type CounterFormat = 'currency' | 'integer' | 'decimal' | 'percent';

interface AnimatedCounterProps {
  value: number;
  format?: CounterFormat;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  splitDecimals?: boolean;
  className?: string;
}

const intFormatter = new Intl.NumberFormat('es-NI', {
  maximumFractionDigits: 0,
});

function formatPlain(val: number, format: CounterFormat, decimals?: number): string {
  const safe = Number.isFinite(val) ? val : 0;
  if (format === 'currency') {
    const fmt = new Intl.NumberFormat('es-NI', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `C$ ${fmt.format(safe)}`;
  }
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
  splitDecimals = true,
  className = '',
}: AnimatedCounterProps) {
  const safeTarget = Number.isFinite(value) ? value : 0;
  const prevRef = useRef<number>(safeTarget);
  const [current, setCurrent] = useState<number>(safeTarget);

  useEffect(() => {
    const from = prevRef.current;
    prevRef.current = safeTarget;
    if (Math.abs(from - safeTarget) < 0.001) {
      setCurrent(safeTarget);
      return;
    }

    const controls = animate(from, safeTarget, {
      duration: 0.5,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (latest) => setCurrent(latest),
      onComplete: () => setCurrent(safeTarget),
    });

    return () => controls.stop();
  }, [safeTarget]);

  if (format === 'currency' && splitDecimals) {
    const neg = current < 0 ? '-' : '';
    const abs = Math.abs(current);
    const whole = Math.floor(abs + 1e-7);
    const cents = Math.round((abs - whole) * 100);
    const wholeStr = intFormatter.format(cents === 100 ? whole + 1 : whole);
    const centsStr = String(cents === 100 ? 0 : cents).padStart(2, '0');

    return (
      <span className={`inline-flex items-baseline whitespace-nowrap tabular-nums ${className}`}>
        <span className="mr-1 text-[0.68em] font-semibold opacity-65">{neg}C$</span>
        <span>{wholeStr}</span>
        <span className="text-[0.68em] font-semibold opacity-60">.{centsStr}</span>
      </span>
    );
  }

  return (
    <span className={`whitespace-nowrap tabular-nums ${className}`}>
      {prefix}
      {formatPlain(current, format, decimals)}
      {suffix}
    </span>
  );
}
