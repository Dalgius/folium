import { describe, expect, it } from 'vitest';
import type { Asset } from '@/types';
import { createBackup, parseBackup, planRestore, type Backup } from './backup';
import { latestBalance } from './portfolio';
import { linkedCash, saveTrade } from './trades';

const conto: Asset = {
  id: 'cc', userId: 'u1', name: 'Conto', type: 'Conto Bancario', currency: 'EUR', initialValue: 5000, currentValue: 5000,
  balanceHistory: [{ date: '2026-01-01', value: 5000, at: '2026-01-01T09:00:00.000Z' }],
  cashMovements: [{ id: 'm1', date: '2026-02-01', amount: -20, description: 'Luce', createdAt: '2026-02-01T09:00:00.000Z' }],
};
const etf: Asset = {
  id: 'etf', userId: 'u1', name: 'VWCE', type: 'ETF', ticker: 'VWCE.MI', currency: 'EUR', institution: 'Directa', notes: 'PAC', assetClass: 'azionario',
  initialValue: 0, currentValue: 1310, lastPrice: 131, dailyChange: 1, dailyChangePercent: 0.01, lastUpdated: '2026-12-31T10:00:00.000Z',
  marketTime: '2026-12-31T10:00:00.000Z', quantity: 10, purchasePrice: 131, purchaseDate: '2026-03-10T00:00:00.000Z', transactions: [],
};
const deposito: Asset = {
  id: 'dep', userId: 'u1', name: 'Deposito', type: 'Conto Deposito', currency: 'EUR', initialValue: 1000, currentValue: 1000, interestRate: 3.5, taxRate: 26,
  startDate: '2026-01-01', maturityDate: '2027-01-01', balanceHistory: [{ date: '2026-01-01', value: 1000 }],
};
const list = saveTrade([etf, conto, deposito], 'etf', { id: 't1', type: 'buy', date: '2026-03-10', quantity: 10, price: 131, fees: 5 }, { accountId: 'cc', amount: 1315 });

const read = (text: string): Backup => {
  const r = parseBackup(text);
  if (!r.ok) throw new Error(r.error);
  return r.backup;
};
const error = (value: unknown) => {
  const r = parseBackup(typeof value === 'string' ? value : JSON.stringify(value));
  return r.ok ? null : r.error;
};
let n = 0;
const plan = (current: Asset[], assets: Asset[]) => planRestore(current, assets, () => `nuovo-${++n}`);
const names = (assets: Asset[]) => assets.map(a => a.name).sort();
const edit = (assets: Asset[], id: string, patch: Partial<Asset>) => assets.map(a => (a.id === id ? { ...a, ...patch } : a));

describe('file di backup', () => {
  it('conserva tutti i dati, tranne il proprietario', () => {
    const backup = read(createBackup(list, new Date('2026-12-31T11:40:00.000Z')));
    expect(backup.exportedAt).toBe('2026-12-31T11:40:00.000Z');
    expect(backup.assets).toEqual(JSON.parse(JSON.stringify(list.map(({ userId: _u, ...a }) => a))));
    expect(backup.assets.some(a => 'userId' in a)).toBe(false);
  });

  it('legge i backup scaricati prima di questa versione', () => {
    const old = { exportedAt: '2026-10-01T10:00:00.000Z', assets: [{ ...conto, notes: null }] };
    expect(read(JSON.stringify(old)).assets[0].notes).toBeUndefined();
    // Un editor di testo può aggiungere il BOM iniziale
    expect(read('\uFEFF' + JSON.stringify(old)).assets).toHaveLength(1);
  });

  it("conserva il cambio scritto a mano e lo conta come differenza", () => {
    const usa = (fxRate?: number): Asset => ({ ...etf, id: 'usa', currency: 'USD', transactions: [{ id: 't', type: 'buy', date: '2026-03-10', quantity: 1, price: 100, fxRate }] });
    const saved = read(createBackup([usa(1.085)], new Date())).assets;
    expect(saved[0].transactions![0].fxRate).toBe(1.085);
    expect(plan([usa(1.085)], saved).unchanged).toHaveLength(1);
    expect(plan([usa()], saved).update).toHaveLength(1);
    expect(error({ assets: [usa(0)] })).toContain('fxRate');
  });

  it('rifiuta i file non validi spiegando il motivo', () => {
    expect(error('{ "assets": [')).toMatch(/danneggiato|JSON/);
    expect(error({ foo: 1 })).toMatch(/non è un backup di Folium/);
    expect(error([])).toMatch(/non è un backup di Folium/);
    expect(error({ assets: [] })).toMatch(/vuoto/);
    expect(error({ version: 99, assets: [conto] })).toMatch(/più recente/);
    expect(error({ assets: [conto, { ...etf, transactions: [{ id: 'x', type: 'buy', date: '2026-02-31', quantity: 1, price: 1 }] }] })).toMatch(/VWCE/);
    expect(error({ assets: [{ ...etf, transactions: [{ id: 'x', type: 'buy', date: '2026-02-01', quantity: 'dieci', price: 1 }] }] })).toMatch(/VWCE/);
    expect(error({ assets: [{ ...conto, type: 'Casa' }] })).toMatch(/Conto/);
    expect(error({ assets: [conto, conto] })).toMatch(/due volte/);
  });
});

describe('piano di ripristino', () => {
  it('se nulla è cambiato non scrive nulla, anche con prezzi diversi', () => {
    const p = plan(edit(list, 'etf', { lastPrice: 140, currentValue: 1400, lastUpdated: '2027-01-02T10:00:00.000Z' }), list);
    expect([p.create, p.update, p.remove].map(l => l.length)).toEqual([0, 0, 0]);
    expect(names(p.unchanged)).toEqual(['Conto', 'Deposito', 'VWCE']);
    // Resta l'ultimo prezzo noto
    expect(p.assets.find(a => a.id === 'etf')!.lastPrice).toBe(140);
  });

  it('distingue ciò che torna, cambia e sparisce', () => {
    const extra: Asset = { ...conto, id: 'x', name: 'Conto prova', cashMovements: [] };
    const current = [...edit(list, 'cc', { notes: 'nota nuova' }).filter(a => a.id !== 'dep'), extra];
    const p = plan(current, list);
    expect(names(p.create)).toEqual(['Deposito']);
    expect(names(p.update)).toEqual(['Conto']);
    expect(names(p.remove)).toEqual(['Conto prova']);
    expect(names(p.unchanged)).toEqual(['VWCE']);
    expect(p.update[0]).toMatchObject({ id: 'cc' });
    expect(p.update[0].notes).toBeUndefined();
    expect(names(p.assets)).toEqual(['Conto', 'Deposito', 'VWCE']);
  });

  it('su un altro account assegna nuovi id e mantiene i collegamenti con i conti', () => {
    const p = plan([], list);
    expect(p.assets.some(a => ['cc', 'etf', 'dep'].includes(a.id))).toBe(false);
    const security = p.assets.find(a => a.name === 'VWCE')!;
    const account = p.assets.find(a => a.name === 'Conto')!;
    expect(security.transactions![0].accountId).toBe(account.id);
    expect(linkedCash(p.assets, security.id, 't1')?.account.id).toBe(account.id);
    expect(latestBalance(account)).toBe(5000 - 20 - 1315);
  });

  it('ripristinando due volte lo stesso file la seconda non cambia nulla', () => {
    const first = plan([], list).assets;
    const again = plan(first, list);
    expect([again.create, again.update, again.remove].map(l => l.length)).toEqual([0, 0, 0]);
  });

  it('non abbina a caso due conti con lo stesso nome', () => {
    const twins = [{ ...conto, id: 'a' }, { ...conto, id: 'b', notes: 'secondo' }];
    const p = plan([{ ...conto, id: 'c' }], twins);
    expect(p.assets).toHaveLength(2);
    expect(new Set(p.assets.map(a => a.id)).size).toBe(2);
  });

  it('scollega i movimenti di operazioni che nel file non ci sono, così restano modificabili', () => {
    const p = plan([], list.filter(a => a.id !== 'etf'));
    const movement = p.assets.find(a => a.name === 'Conto')!.cashMovements!.find(m => m.amount === -1315)!;
    expect(movement.kind).toBe('trade');
    expect(movement.trade).toBeUndefined();
    const orphan = plan([], list.filter(a => a.id !== 'cc')).assets.find(a => a.name === 'VWCE')!;
    expect(orphan.transactions![0].accountId).toBeUndefined();
  });
});
