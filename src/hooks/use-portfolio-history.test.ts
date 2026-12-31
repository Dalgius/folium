import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Asset } from '@/types';
import { buildHistory, netWorthChange } from '@/lib/portfolio';
import { missingHistory, periodStart } from './use-portfolio-history';

const account: Asset = {
  id: 'cc', name: 'Conto', type: 'Conto Bancario', currency: 'EUR', initialValue: 0, currentValue: 0,
  balanceHistory: [{ date: '2025-06-01', value: 1000 }],
  cashMovements: [{ id: 'm', date: '2027-01-01', amount: 500, createdAt: '2027-01-01T09:00:00.000Z' }],
};

describe('periodStart', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('YTD parte dalla chiusura del 31 dicembre: il 1° gennaio ha già una variazione', () => {
    vi.setSystemTime(new Date('2027-01-01T12:00:00'));
    const start = periodStart('YTD', [account]);
    expect(start).toBe('2026-12-31');
    const points = buildHistory({ assets: [account], prices: {}, fxHistory: {}, fxNow: { EUR: 1 }, start });
    expect(points).toHaveLength(2);
    expect(netWorthChange(points, '2026-12-31')).toMatchObject({ change: 500, since: '2026-12-31' });
  });

  it('non parte prima della prima attività', () => {
    vi.setSystemTime(new Date('2025-08-01T12:00:00'));
    expect(periodStart('YTD', [account])).toBe('2025-06-01');
  });
});

describe('missingHistory', () => {
  const security = (ticker: string, quantity: number): Asset => ({
    id: ticker, name: ticker, type: 'ETF', currency: 'EUR', ticker, initialValue: 0, currentValue: 0,
    transactions: [{ id: '1', type: 'buy', date: '2026-01-01', quantity: 10, price: 5 }, ...(quantity < 10 ? [{ id: '2', type: 'sell' as const, date: '2026-02-01', quantity: 10 - quantity, price: 6 }] : [])],
  });

  it('elenca i titoli in portafoglio senza prezzi storici', () => {
    const assets = [security('OK.MI', 10), security('KO.MI', 10), security('VENDUTO.MI', 0), account];
    expect(missingHistory(assets, { 'OK.MI': [{ date: '2026-01-02', close: 5 }], 'KO.MI': [] })).toEqual(['KO.MI']);
  });
});
