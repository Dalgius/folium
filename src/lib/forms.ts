import { z } from 'zod';
import { format } from 'date-fns';

/** Interpreta un numero scritto all'italiana ("1.234,56") o con il punto ("1234.56"). */
export function parseDecimal(value: string | number | undefined | null): number {
  if (typeof value === 'number') return value;
  if (!value) return NaN;
  let s = value.trim().replace(/\s|€|\$/g, '');
  // Due o più punti ("1.250.000") possono essere solo separatori delle migliaia
  if (/^-?\d{1,3}(\.\d{3}){2,}$/.test(s)) s = s.replace(/\./g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  return s === '' ? NaN : Number(s);
}

/**
 * Come parseDecimal, ma per gli importi in euro: "1.800" o "12.500" sono migliaia
 * (scrittura italiana), non decimali. Non va usata per prezzi e quantità.
 */
export function parseAmount(value: string | number | undefined | null): number {
  if (typeof value === 'string' && /^\s*-?\d{1,3}(\.\d{3})+\s*$/.test(value)) return parseDecimal(value.replace(/\./g, ''));
  return parseDecimal(value);
}

/**
 * Avviso per prezzi e quantità: "1.000" vale 1, ma spesso chi lo scrive intende mille.
 * Il numero non viene corretto da solo, perché "1.250" può essere davvero 1,25.
 */
export function thousandsHint(value: string | undefined | null): string | undefined {
  const s = value?.trim() ?? '';
  if (!/^[1-9]\d{0,2}\.\d{3}$/.test(s)) return undefined;
  return `Vale ${toInput(parseDecimal(s))}. Per le migliaia scrivi ${s.replace('.', '')}.`;
}

/** Numero come stringa nel formato italiano, per precompilare i campi. */
export function toInput(value: number | undefined | null, maxDigits = 6): string {
  if (value === undefined || value === null || Number.isNaN(value)) return '';
  return value.toLocaleString('it-IT', { maximumFractionDigits: maxDigits, useGrouping: false });
}

export const todayInput = () => format(new Date(), 'yyyy-MM-dd');

export const requiredNumber = (opts: { min?: number; positive?: boolean; max?: number } = {}) =>
  z
    .string()
    .trim()
    .min(1, 'Campo obbligatorio')
    .refine(v => !Number.isNaN(parseDecimal(v)), 'Inserisci un numero valido')
    .refine(v => !opts.positive || parseDecimal(v) > 0, 'Deve essere maggiore di zero')
    .refine(v => opts.min === undefined || parseDecimal(v) >= opts.min, `Deve essere almeno ${opts.min}`)
    .refine(v => opts.max === undefined || parseDecimal(v) <= opts.max, `Deve essere al massimo ${opts.max}`);

export const optionalNumber = (opts: { min?: number; max?: number } = {}) =>
  z
    .string()
    .trim()
    .optional()
    .refine(v => !v || !Number.isNaN(parseDecimal(v)), 'Inserisci un numero valido')
    .refine(v => !v || opts.min === undefined || parseDecimal(v) >= opts.min, `Deve essere almeno ${opts.min}`)
    .refine(v => !v || opts.max === undefined || parseDecimal(v) <= opts.max, `Deve essere al massimo ${opts.max}`);

/** Cambio facoltativo: se scritto deve essere maggiore di zero. */
export const optionalRate = () =>
  z.string().optional().refine(v => !v?.trim() || parseDecimal(v) > 0, 'Inserisci un cambio valido');

export const optionalNumberValue = (v: string | undefined) => (v ? parseDecimal(v) : undefined);

export const requiredDate = (label = 'una data') =>
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `Inserisci ${label}`);

export const notInFuture = (v: string) => v <= todayInput();
