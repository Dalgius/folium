import { describe, expect, it } from 'vitest';
import { parseAmount, parseDecimal, requiredNumber } from './forms';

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
