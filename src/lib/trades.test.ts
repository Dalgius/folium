import { describe, expect, it } from 'vitest';
import type { Asset, Transaction } from '@/types';
import { accountLedger, buildHistory, latestBalance, netWorthChange } from './portfolio';
import { buildMovements, monthlyCashFlow, movementsToCsv } from './movements';
import {
  changedAssets, detachTrades, lastAccountId, linkedCash, moveTradeDates, previewCash, removeSecurity, removeTrade, resolveCash, saveTrade,
} from './trades';

const account = (id = 'cc', extra: Partial<Asset> = {}): Asset => ({
  id, name: `Conto ${id}`, type: 'Conto Bancario', currency: 'EUR', initialValue: 0, currentValue: 0,
  balanceHistory: [{ date: '2026-01-01', value: 5000 }], ...extra,
});
const etf: Asset = { id: 'etf', name: 'VWCE', type: 'ETF', ticker: 'VWCE.MI', currency: 'EUR', initialValue: 0, currentValue: 0, transactions: [] };
const buy: Transaction = { id: 't1', type: 'buy', date: '2026-03-10', quantity: 10, price: 131, fees: 5 };
const get = (list: Asset[], id: string) => list.find(a => a.id === id)!;
const base = [etf, account(), account('altro')];
const linked = () => saveTrade(base, 'etf', buy, { accountId: 'cc', amount: 1315 });

describe('operazione con conto collegato', () => {
  it("l'acquisto scala il conto e la vendita lo riaccredita, commissioni comprese", () => {
    const list = linked();
    expect(latestBalance(get(list, 'cc'))).toBe(3685);
    expect(get(list, 'etf').transactions).toEqual([{ ...buy, accountId: 'cc' }]);
    expect(linkedCash(list, 'etf', 't1')).toMatchObject({ account: { id: 'cc' }, movement: { amount: -1315, date: '2026-03-10', kind: 'trade' } });

    const sold = saveTrade(list, 'etf', { id: 't2', type: 'sell', date: '2026-04-01', quantity: 5, price: 140, fees: 5 }, { accountId: 'cc', amount: 695 });
    expect(latestBalance(get(sold, 'cc'))).toBe(4380);
    // Cambiano solo il titolo e il conto usato
    expect(changedAssets(list, sold).map(a => a.id).sort()).toEqual(['cc', 'etf']);
  });

  it("senza conto registra solo l'operazione", () => {
    const list = saveTrade(base, 'etf', buy, null);
    expect(changedAssets(base, list).map(a => a.id)).toEqual(['etf']);
    expect(get(list, 'etf').transactions![0].accountId).toBeUndefined();
  });

  it('il patrimonio non cambia con un acquisto al prezzo di mercato e non risulta risparmio', () => {
    const list = saveTrade(base, 'etf', { ...buy, fees: undefined }, { accountId: 'cc', amount: 1310 });
    const points = buildHistory({ assets: list, prices: { 'VWCE.MI': [{ date: '2026-03-01', close: 131 }] }, fxHistory: {}, fxNow: { EUR: 1 }, start: '2026-03-09', end: '2026-03-12' });
    expect(netWorthChange(points, '2026-03-09')).toMatchObject({ change: 0, market: 0, other: 0 });
  });

  it('la modifica aggiorna lo stesso movimento; cambiando conto lo sposta; togliendo il conto lo elimina', () => {
    const list = linked();
    const before = linkedCash(list, 'etf', 't1')!.movement;
    const edited = saveTrade(list, 'etf', { ...buy, date: '2026-03-12', quantity: 20 }, { accountId: 'cc', amount: 2625 });
    expect(get(edited, 'cc').cashMovements).toHaveLength(1);
    expect(linkedCash(edited, 'etf', 't1')!.movement).toMatchObject({ id: before.id, createdAt: before.createdAt, amount: -2625, date: '2026-03-12' });

    const moved = saveTrade(edited, 'etf', buy, { accountId: 'altro', amount: 1315 });
    expect(latestBalance(get(moved, 'cc'))).toBe(5000);
    expect(latestBalance(get(moved, 'altro'))).toBe(3685);

    const unlinked = saveTrade(moved, 'etf', buy, null);
    expect(latestBalance(get(unlinked, 'altro'))).toBe(5000);
    expect(linkedCash(unlinked, 'etf', 't1')).toBeNull();
  });

  it("eliminando l'operazione o il titolo il saldo torna quello di prima", () => {
    const removed = removeTrade(linked(), 'etf', 't1');
    expect(get(removed, 'etf').transactions).toEqual([]);
    expect(latestBalance(get(removed, 'cc'))).toBe(5000);
    const gone = removeSecurity(linked(), 'etf');
    expect(gone.map(a => a.id)).toEqual(['cc', 'altro']);
    expect(latestBalance(get(gone, 'cc'))).toBe(5000);
  });

  it('«Correggi date» sposta anche il movimento', () => {
    const list = moveTradeDates(linked(), [{ assetId: 'etf', txId: 't1', date: '2026-02-01' }]);
    expect(get(list, 'etf').transactions![0].date).toBe('2026-02-01');
    expect(linkedCash(list, 'etf', 't1')!.movement.date).toBe('2026-02-01');
  });

  it('reimportando la posizione il movimento resta sul conto, senza collegamento', () => {
    const list = detachTrades(linked(), 'etf');
    expect(latestBalance(get(list, 'cc'))).toBe(3685);
    expect(get(list, 'cc').cashMovements![0]).toMatchObject({ kind: 'trade', amount: -1315 });
    expect(get(list, 'cc').cashMovements![0].trade).toBeUndefined();
  });

  it('non tocca i movimenti inseriti a mano né quelli di altre operazioni', () => {
    const manual = { id: 'm', date: '2026-02-02', amount: -10, createdAt: '2026-02-02T10:00:00.000Z' };
    const list = saveTrade([etf, account('cc', { cashMovements: [manual] })], 'etf', buy, { accountId: 'cc', amount: 1315 });
    const two = saveTrade(list, 'etf', { ...buy, id: 't9' }, { accountId: 'cc', amount: 1315 });
    const after = removeTrade(two, 'etf', 't1');
    expect(get(after, 'cc').cashMovements!.map(m => m.trade?.txId ?? m.id)).toEqual(['m', 't9']);
  });

  it("propone l'ultimo conto usato per il titolo, se esiste ancora", () => {
    const list = saveTrade(linked(), 'etf', { ...buy, id: 't2', date: '2026-05-01' }, { accountId: 'altro', amount: 1315 });
    expect(lastAccountId(list, get(list, 'etf'))).toBe('altro');
    const without = list.filter(a => a.id !== 'altro');
    expect(lastAccountId(without, get(without, 'etf'))).toBe('cc');
    expect(lastAccountId(base, etf)).toBeNull();
  });
});

describe('importo sul conto', () => {
  const fx = { EUR: 1, USD: 0.9 };
  it('nella stessa valuta segue il totale', () => {
    expect(resolveCash({ account: account(), currency: 'EUR', total: 1315.004, fx, typed: '7' })).toEqual({ sameCurrency: true, suggested: 1315, amount: 1315 });
  });
  it('in valute diverse propone il cambio attuale e accetta quello reale', () => {
    expect(resolveCash({ account: account(), currency: 'USD', total: 1000, fx, typed: null })).toEqual({ sameCurrency: false, suggested: 900, amount: 900 });
    expect(resolveCash({ account: account(), currency: 'USD', total: 1000, fx, typed: '1.912,30' }).amount).toBe(1912.3);
    expect(resolveCash({ account: account(), currency: 'CHF', total: 1000, fx, typed: null }).amount).toBeNull();
    expect(resolveCash({ account: account(), currency: 'USD', total: 1000, fx, typed: '' }).amount).toBeNull();
  });
});

describe('previewCash', () => {
  it('mostra il saldo dopo, senza contare due volte il movimento in modifica', () => {
    expect(previewCash(account(), { assetId: 'etf', tx: buy, amount: 1315 })).toEqual({ balance: 3685, covered: null });
    expect(previewCash(get(linked(), 'cc'), { assetId: 'etf', tx: buy, amount: 136 }).balance).toBe(4864);
  });
  it('segnala le date già comprese in un saldo registrato', () => {
    expect(previewCash(account(), { assetId: 'etf', tx: { ...buy, date: '2025-12-01' }, amount: 1315 })).toEqual({ balance: 5000, covered: '2026-01-01' });
  });
});

describe('elenco dei movimenti', () => {
  it("mostra una sola riga, con il conto, fuori da entrate e uscite", () => {
    const rows = buildMovements(linked());
    expect(rows.filter(m => m.date === '2026-03-10')).toHaveLength(1);
    expect(rows.find(m => m.kind === 'buy')).toMatchObject({ accountName: 'Conto cc' });
    expect(monthlyCashFlow(rows, { EUR: 1 }).size).toBe(0);
    expect(movementsToCsv(rows).split('\n').find(l => l.includes('Acquisto'))).toMatch(/;Conto cc$/);
  });

  it('il movimento scollegato resta visibile come regolamento titoli', () => {
    const list = detachTrades(linked(), 'etf').map(a => (a.id === 'etf' ? { ...a, transactions: [] } : a));
    const row = buildMovements(list).find(m => m.date === '2026-03-10');
    expect(row).toMatchObject({ kind: 'settlement', amount: -1315 });
    expect(monthlyCashFlow([row!], { EUR: 1 }).size).toBe(0);
  });

  it('nel libro del conto la riga rimanda all\'operazione', () => {
    expect(accountLedger(get(linked(), 'cc')).at(-1)).toMatchObject({ balance: 3685, trade: { assetId: 'etf', txId: 't1' } });
  });
});
