import { describe, expect, it } from 'vitest';
import tailwindConfig from '../../tailwind.config';
import { formatCurrency, formatNumber, formatPrice } from './utils';

// Intl separa il simbolo con uno spazio non separabile
const plain = (s: string) => s.replace(/\u00a0/g, ' ');

describe('formati italiani', () => {
  it('mette il punto delle migliaia anche con quattro cifre', () => {
    expect(plain(formatCurrency(4311.31))).toBe('4.311,31 €');
    expect(plain(formatCurrency(-1222.9))).toBe('-1.222,90 €');
    expect(formatNumber(3000)).toBe('3.000');
  });

  it('mostra i prezzi unitari con i decimali che servono', () => {
    expect(plain(formatPrice(131))).toBe('131,00 €');
    expect(plain(formatPrice(106.7833))).toBe('106,78 €');
    expect(plain(formatPrice(5.123))).toBe('5,123 €');
    expect(plain(formatPrice(0.1247))).toBe('0,1247 €');
    expect(plain(formatPrice(0.00001234))).toBe('0,00001234 €');
    expect(plain(formatPrice(0))).toBe('0,00 €');
  });
});

it('Tailwind analizza src/lib, dove sono scritte le classi di colore di trendClass', () => {
  expect(tailwindConfig.content).toContain('./src/lib/**/*.{js,ts,jsx,tsx,mdx}');
});
