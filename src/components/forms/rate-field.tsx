'use client';

import type { Control, FieldValues, Path } from 'react-hook-form';
import { format, isValid, parseISO } from 'date-fns';
import { it } from 'date-fns/locale';
import { parseDecimal, toInput } from '@/lib/forms';
import { TextField } from '@/components/forms/fields';

/** Oltre questa differenza dal cambio del giorno è probabile un errore (di solito il cambio inverso) */
const SUSPICIOUS = 0.15;

/** Cambio di un'operazione in valuta, scritto come nelle note del broker: unità di valuta per 1 €. */
export function RateField<T extends FieldValues>({ control, name, value, currency, date, dayRate }: {
  control: Control<T>;
  name: Path<T>;
  value: string | undefined;
  currency: string;
  date: string;
  /** Cambio del giorno (EUR per unità di valuta), se noto */
  dayRate: number | null;
}) {
  const automatic = dayRate ? 1 / dayRate : null;
  const typed = value ? parseDecimal(value) : NaN;
  const suspicious = automatic !== null && typed > 0 && Math.abs(typed / automatic - 1) > SUSPICIOUS;
  const day = date && isValid(parseISO(date)) ? format(parseISO(date), 'd MMM yyyy', { locale: it }) : 'giorno';
  return (
    <TextField
      control={control}
      name={name}
      label={`Cambio (${currency} per 1 €)`}
      inputMode="decimal"
      suffix={currency}
      placeholder={automatic ? toInput(automatic, 4) : 'Automatico'}
      description={suspicious
        ? `Il cambio del ${day} era ${toInput(automatic, 4)}: controlla di aver scritto quanti ${currency} vale 1 €.`
        : `Facoltativo: se vuoto si usa il cambio del ${day}.`}
    />
  );
}
