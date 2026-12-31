import { describe, expect, it } from 'vitest';
import type { Asset, Transaction } from '@/types';
import { buildHistory, buildHoldings, periodReturn, summarize, todayKey, type PricePoint } from './portfolio';
import { buildTradeRates, rateOn, ratesNeeded } from './trade-rates';

const buy: Transaction = { id: 'b', type: 'buy', date: '2025-03-03', quantity: 10, price: 100 };
const stock = (transactions: Transaction[], extra: Partial<Asset> = {}): Asset => ({
  id: 'usa', name: 'Titolo USA', type: 'Azione', ticker: 'USA', currency: 'USD', transactions, lastPrice: 100, initialValue: 0, currentValue: 0, ...extra,
});
const account = (amount: number, currency = 'EUR'): Asset => ({
  id: 'cc', name: 'Conto', type: 'Conto Bancario', currency, initialValue: 0, currentValue: 0,
  cashMovements: [{ id: 'm', date: '2025-03-03', amount, createdAt: '2025-03-03T10:00:00.000Z', kind: 'trade', trade: { assetId: 'usa', txId: 'b' } }],
});
const USD: PricePoint[] = [{ date: '2025-02-28', close: 0.96 }, { date: '2025-03-03', close: 0.95 }, { date: '2025-06-02', close: 0.88 }];
const now = { EUR: 1, USD: 0.85 };
const holding = (assets: Asset[], history: Record<string, PricePoint[]> = { USD }) => buildHoldings(assets, now, buildTradeRates(assets, history, now))[0];

describe('rateOn', () => {
  it("usa l'ultimo cambio noto nei giorni di chiusura", () => {
    expect(rateOn(USD, '2025-03-03')).toBe(0.95);
    expect(rateOn(USD, '2025-03-02')).toBe(0.96);
  });
  it('non usa cambi successivi né troppo lontani', () => {
    expect(rateOn(USD, '2025-02-27')).toBeNull();
    expect(rateOn(USD, '2025-05-01')).toBeNull();
    expect(rateOn(undefined, '2025-03-03')).toBeNull();
  });
});

describe('ratesNeeded', () => {
  it('chiede solo le valute dei titoli, dalla prima operazione', () => {
    const eur = stock([{ ...buy, date: '2020-01-01' }], { id: 'e', currency: 'EUR' });
    expect(ratesNeeded([eur, account(0, 'CHF'), stock([buy, { ...buy, id: 'b2', date: '2024-05-06' }])])).toEqual({ currencies: ['USD'], from: '2024-05-06' });
    expect(ratesNeeded([eur])).toBeNull();
  });
});

describe('buildTradeRates', () => {
  const rate = (tx: Transaction, extra: Asset[] = [], history: Record<string, PricePoint[]> = { USD }) =>
    buildTradeRates([stock([tx]), ...extra], history, now).get(`usa:${tx.id}`);

  it('preferisce il cambio scritto a mano, poi quello del conto in euro, poi quello del giorno', () => {
    expect(rate({ ...buy, fxRate: 1.25 }, [account(-940)])).toEqual({ rate: 0.8, source: 'manual' });
    expect(rate({ ...buy, fees: 5 }, [account(-964.8)])).toEqual({ rate: 0.96, source: 'cash' });
    expect(rate(buy)).toEqual({ rate: 0.95, source: 'history' });
  });
  it('ignora i conti in altra valuta: non dicono il cambio in euro', () => {
    expect(rate(buy, [account(-1000, 'USD')])).toEqual({ rate: 0.95, source: 'history' });
  });
  it('per le operazioni di oggi usa il cambio attuale, senza segnalarlo', () => {
    expect(rate({ ...buy, date: todayKey() })).toEqual({ rate: 0.85, source: 'history' });
  });
  it('senza storico usa il cambio attuale e lo segnala', () => {
    expect(rate(buy, [], {})).toEqual({ rate: 0.85, source: 'current' });
    expect(buildTradeRates([stock([buy])], {}, { EUR: 1 }).size).toBe(0);
  });
  it('non riguarda i titoli in euro', () => {
    expect(buildTradeRates([stock([buy], { currency: 'EUR' })], { USD }, now).size).toBe(0);
  });
});

describe('plusvalenze in euro', () => {
  it('a prezzo fermo il guadagno è solo quello del cambio', () => {
    const h = holding([stock([buy])]);
    expect(h.pl).toBe(0);
    expect(h.costBasisEur).toBeCloseTo(950);
    expect(h.plEur).toBeCloseTo(-100);
    expect(h.plPctEur).toBeCloseTo(-100 / 950);
    expect(h.priceEffectEur).toBeCloseTo(0);
    expect(h.fxEffectEur).toBeCloseTo(-100);
    expect(h.fxApprox).toBe(false);
  });

  it('effetto prezzo ed effetto cambio sommano al guadagno, anche dopo una vendita parziale', () => {
    const sell: Transaction = { id: 's', type: 'sell', date: '2025-06-02', quantity: 4, price: 120, fees: 10 };
    const h = holding([stock([buy, sell], { lastPrice: 130 })]);
    // Incasso 470 USD a 0,88 meno 4 quote pagate 95 € l'una
    expect(h.realizedEur).toBeCloseTo(470 * 0.88 - 380);
    expect(h.costBasisEur).toBeCloseTo(570);
    expect(h.plEur).toBeCloseTo(780 * 0.85 - 570);
    expect(h.priceEffectEur! + h.fxEffectEur!).toBeCloseTo(h.plEur!);
  });

  it('il riepilogo coincide con la somma delle posizioni', () => {
    const assets = [stock([buy]), stock([buy], { id: 'eur', currency: 'EUR', lastPrice: 110 })];
    const holdings = buildHoldings(assets, now, buildTradeRates(assets, { USD }, now));
    const summary = summarize(holdings);
    expect(summary.investedCost).toBeCloseTo(1950);
    expect(summary.unrealizedPL).toBeCloseTo(0);
    expect(summary.unrealizedPL).toBeCloseTo(holdings.reduce((s, h) => s + h.plEur!, 0));
    expect(summary.approxFx).toEqual([]);
  });

  it('elenca i titoli convertiti al cambio attuale', () => {
    const assets = [stock([buy])];
    expect(summarize(buildHoldings(assets, now, buildTradeRates(assets, {}, now))).approxFx).toEqual(['Titolo USA']);
  });

  it('i titoli in euro non cambiano', () => {
    const h = holding([stock([buy], { currency: 'EUR', lastPrice: 110 })]);
    expect([h.plEur, h.fxEffectEur, h.plPctEur]).toEqual([h.pl, 0, h.plPct]);
  });
});

describe('storico con titoli in valuta', () => {
  const assets = [stock([buy])];
  const input = {
    assets, prices: { USA: [{ date: '2025-03-03', close: 100 }] }, fxHistory: { USD }, fxNow: now, start: '2025-03-03', end: '2025-06-02',
  };
  it('il capitale investito resta fermo e il rendimento comprende il cambio', () => {
    const points = buildHistory({ ...input, tradeRates: buildTradeRates(assets, { USD }, now) });
    expect(new Set(points.map(p => Math.round(p.invested)))).toEqual(new Set([950]));
    expect(points.at(-1)!.investments).toBeCloseTo(880);
    expect(periodReturn(points).gain).toBeCloseTo(-70);
  });
});
