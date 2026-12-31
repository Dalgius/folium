import { describe, expect, it } from 'vitest';
import { parseAmount, parseDecimal, thousandsHint, requiredNumber } from './forms';

describe('parseAmount', () => {
  it('negli importi il punto separa le migliaia', () => {
    expect(parseAmount('1.800')).toBe(1800);
    expect(parseAmount('12.500')).toBe(12500);
    expect(parseAmount('1.234.567')).toBe(1234567);
    expect(parseAmount('1.800,50')).toBe(1800.5);
    expect(parseAmount('60,50')).toBe(60.5);
    expect(parseAmount('60.5')).toBe(60.5);
    expect(parseAmount('-1.200')).toBe(-1200);
  });

  it('parseDecimal resta invariato per prezzi e quantità', () => {
    expect(parseDecimal('6.237')).toBe(6.237);
  });

  it('accetta gli importi da un milione in su con i punti delle migliaia', () => {
    expect(parseDecimal('1.250.000')).toBe(1250000);
    expect(parseDecimal('-1.250.000')).toBe(-1250000);
    expect(requiredNumber({ min: 0 }).safeParse('1.250.000').success).toBe(true);
    expect(requiredNumber().safeParse('1.25.000').success).toBe(false);
  });
});

describe('thousandsHint', () => {
  it('avvisa quando il punto può essere stato scritto per le migliaia', () => {
    expect(thousandsHint('1.000')).toBe('Vale 1. Per le migliaia scrivi 1000.');
    expect(thousandsHint(' 12.500 ')).toBe('Vale 12,5. Per le migliaia scrivi 12500.');
  });
  it('tace se il numero non è ambiguo', () => {
    for (const v of ['1000', '1,000', '0.125', '1.25', '1.2345', '1.250.000', '1.234,5', '', undefined]) expect(thousandsHint(v)).toBeUndefined();
  });
});
