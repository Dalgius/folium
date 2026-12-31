import { describe, expect, it } from 'vitest';
import type { Asset } from '@/types';
import { buildMovements, monthlyCashFlow, movementsToCsv, type Movement } from './movements';

const assets: Asset[] = [
  {
    id: 'etf',
    name: 'Vanguard FTSE All-World',
    type: 'ETF',
    currency: 'EUR',
    initialValue: 0,
    currentValue: 0,
    transactions: [
      { id: 'b', type: 'buy', date: '2024-01-10', quantity: 10, price: 100, fees: 2 },
      { id: 's', type: 'sell', date: '2024-06-10T12:00:00.000Z', quantity: 4, price: 120, fees: 1 },
    ],
  },
  {
    id: 'cc',
    name: 'Conto "principale"',
    type: 'Conto Bancario',
    currency: 'EUR',
    initialValue: 0,
    currentValue: 0,
    balanceHistory: [
      { date: '2024-03-01', value: 1500 },
      { date: '2024-01-01', value: 1000 },
    ],
    cashMovements: [
      { id: 'm1', date: '2024-03-05', amount: -42.5, description: 'Bolletta; luce', createdAt: '2024-03-05T10:00:00.000Z' },
      { id: 'm2', date: '2024-03-27', amount: 1800, description: 'Stipendio', createdAt: '2024-03-27T10:00:00.000Z' },
    ],
  },
];

describe('buildMovements', () => {
  it('unisce operazioni e saldi, dal più recente, con importi e variazioni', () => {
    const list = buildMovements(assets);
    expect(list.map(m => `${m.date} ${m.kind}`)).toEqual([
      '2024-06-10 sell',
      '2024-03-27 income',
      '2024-03-05 expense',
      '2024-03-01 balance',
      '2024-01-10 buy',
      '2024-01-01 opening',
    ]);
    expect(list[0].amount).toBe(479);
    expect(list[2]).toMatchObject({ amount: -42.5, description: 'Bolletta; luce' });
    expect(list[3].change).toBe(500);
    expect(list[4].amount).toBe(1002);
    expect(list[5].change).toBeUndefined();
  });
});

describe('movementsToCsv', () => {
  it('usa ";" e la virgola decimale, con i testi tra virgolette se serve', () => {
    const csv = movementsToCsv(buildMovements(assets)).split('\n');
    expect(csv[0]).toBe('Data;Asset;Tipo;Movimento;Descrizione;Quantità;Prezzo;Commissioni;Importo;Variazione;Valuta;Conto');
    expect(csv[1]).toBe('2024-06-10;Vanguard FTSE All-World;ETF;Vendita;;4;120;1;479;;EUR;');
    expect(csv[3]).toBe('2024-03-05;"Conto ""principale""";Conto Bancario;Uscita;"Bolletta; luce";;;;-42,5;;EUR;');
    expect(csv[4]).toBe('2024-03-01;"Conto ""principale""";Conto Bancario;Saldo;;;;;1500;500;EUR;');
  });
});

describe('monthlyCashFlow', () => {
  const flow = (date: string, amount: number, currency = 'EUR', kind?: Movement['kind']): Movement => ({
    id: `${date}${amount}${currency}`, assetId: 'a', assetName: 'Conto', assetType: 'Conto Bancario', currency, date,
    kind: kind ?? (amount >= 0 ? 'income' : 'expense'), amount,
  });

  it('converte in euro le entrate e le uscite in valuta', () => {
    const months = monthlyCashFlow([flow('2026-11-28', 1000, 'USD'), flow('2026-11-10', 2100), flow('2026-11-05', -50), flow('2026-10-01', -10)], { EUR: 1, USD: 0.9 });
    expect(months.get('2026-11')).toEqual({ income: 3000, expense: -50, converted: true, missingFx: [] });
    expect(months.get('2026-10')).toEqual({ income: 0, expense: -10, converted: false, missingFx: [] });
  });

  it('esclude e segnala le valute senza cambio e ignora saldi e allineamenti', () => {
    const months = monthlyCashFlow([flow('2026-11-28', 1000, 'CHF'), flow('2026-11-27', 500, 'EUR', 'adjustment'), flow('2026-11-10', 100)], { EUR: 1 });
    expect(months.get('2026-11')).toEqual({ income: 100, expense: 0, converted: false, missingFx: ['CHF'] });
  });
});
