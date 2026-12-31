'use client';

import { usePrivacy } from '@/hooks/use-privacy';
import { cn, formatCurrency, formatPrice } from '@/lib/utils';

interface MoneyProps {
  value: number;
  currency?: string;
  signed?: boolean;
  compact?: boolean;
  /** Prezzo unitario: mostra i decimali oltre i centesimi quando servono */
  price?: boolean;
  className?: string;
}

/** Importo formattato che rispetta la modalità privacy. */
export function Money({ value, currency = 'EUR', signed, compact, price, className }: MoneyProps) {
  const { hidden } = usePrivacy();
  return (
    <span className={cn('tabular whitespace-nowrap', className)}>
      {hidden ? '•••••' : price ? formatPrice(value, currency) : formatCurrency(value, currency, { signed, compact })}
    </span>
  );
}
