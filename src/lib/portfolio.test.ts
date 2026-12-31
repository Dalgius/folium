import { format, subDays } from 'date-fns';
import { describe, expect, it } from 'vitest';
import type { Asset } from '@/types';
import {
  accountBalanceAt,
  accountLedger,
  adjustmentFor,
  allocationBy,
  balanceAt,
  coveringSnapshot,
  latestBalance,
  sortBalances,
  buildHistory,
  buildHoldings,
  buildIntradayHistory,
  computePosition,
  dayChangeLabel,
  depositInterest,
  invalidSellIds,
  isStale,
  netWorthChange,
  oversoldBy,
  periodReturn,
  summarize,
  todayKey,
  upsertBalance,
} from './portfolio';

const etf = (overrides: Partial<Asset> = {}): Asset => ({
  id: 'etf',
  name: 'Vanguard FTSE All-World',
  type: 'ETF',
  ticker: 'VWCE.DE',
  currency: 'EUR',
  initialValue: 0,
  currentValue: 0,
  transactions: [
    { id: '1', type: 'buy', date: '2024-01-10', quantity: 10, price: 100 },
    { id: '2', type: 'buy', date: '2024-02-10', quantity: 10, price: 120, fees: 2 },
  ],
  lastPrice: 130,
  dailyChange: 1,
  dailyChangePercent: 1 / 129,
  ...overrides,
});

describe('computePosition', () => {
  it('calcola quantità e prezzo medio con le commissioni', () => {
    const p = computePosition(etf().transactions);
    expect(p.quantity).toBe(20);
    expect(p.costBasis).toBe(2202);
    expect(p.avgPrice).toBeCloseTo(110.1);
    expect(p.netInvested).toBe(2202);
    expect(p.firstDate).toBe('2024-01-10');
  });

  it('applica il costo medio alle vendite e registra il realizzato', () => {
    const p = computePosition([
      { id: '1', type: 'buy', date: '2024-01-01', quantity: 10, price: 100 },
      { id: '2', type: 'sell', date: '2024-03-01', quantity: 4, price: 150 },
    ]);
    expect(p.quantity).toBe(6);
    expect(p.costBasis).toBe(600);
    expect(p.realized).toBe(200);
    expect(p.netInvested).toBe(400);
  });

  it('ordina le operazioni per data e rispetta il limite temporale', () => {
    const p = computePosition(
      [
        { id: '2', type: 'buy', date: '2024-05-01', quantity: 5, price: 10 },
        { id: '1', type: 'buy', date: '2024-01-01', quantity: 5, price: 20 },
      ],
      '2024-02-01',
    );
    expect(p.quantity).toBe(5);
    expect(p.avgPrice).toBe(20);
  });

  it('azzera la posizione dopo una vendita totale', () => {
    const p = computePosition([
      { id: '1', type: 'buy', date: '2024-01-01', quantity: 3, price: 10 },
      { id: '2', type: 'sell', date: '2024-02-01', quantity: 3, price: 12 },
    ]);
    expect(p.quantity).toBe(0);
    expect(p.costBasis).toBe(0);
    expect(p.realized).toBe(6);
  });
});

describe('invalidSellIds', () => {
  it('segnala le vendite che superano le quote possedute in quel momento', () => {
    const txs = [
      { id: 'b1', type: 'buy' as const, date: '2024-03-01', quantity: 10, price: 100 },
      { id: 's1', type: 'sell' as const, date: '2024-02-01', quantity: 5, price: 110 },
      { id: 's2', type: 'sell' as const, date: '2024-04-01', quantity: 10, price: 120 },
    ];
    expect(invalidSellIds(txs)).toEqual(['s1']);
    expect(invalidSellIds([txs[0], { ...txs[1], date: '2024-03-15' }])).toEqual([]);
    expect(invalidSellIds([txs[0], { ...txs[2], quantity: 11 }])).toEqual(['s2']);
  });
});

describe('oversoldBy', () => {
  const buy = { id: 'b', type: 'buy' as const, date: '2026-03-01', quantity: 10, price: 1 };
  const sell = { id: 's', type: 'sell' as const, date: '2026-04-01', quantity: 8, price: 1 };

  it('segnala una vendita datata prima di avere abbastanza quote', () => {
    expect(oversoldBy([buy], { ...sell, date: '2026-02-01' })).toEqual({ id: 's', date: '2026-02-01', available: 0 });
    expect(oversoldBy([buy], { ...sell, quantity: 11 })).toEqual({ id: 's', date: '2026-04-01', available: 10 });
    expect(oversoldBy([buy], sell)).toBeNull();
  });

  it('segnala le modifiche che scoprono una vendita successiva', () => {
    expect(oversoldBy([buy, sell], { ...buy, date: '2026-05-01' })).toMatchObject({ id: 's', available: 0 });
    expect(oversoldBy([buy, sell], { ...buy, quantity: 5 })).toMatchObject({ id: 's', available: 5 });
    expect(oversoldBy([buy, sell], { ...buy, quantity: 8 })).toBeNull();
    // Una vendita inserita prima toglie quote a quella già registrata
    expect(oversoldBy([buy, sell], { ...sell, id: 's0', date: '2026-03-15', quantity: 5 })).toMatchObject({ id: 's', available: 5 });
  });

  it('non blocca la correzione di altre operazioni se la vendita era già scoperta', () => {
    const old = { ...sell, id: 'old', date: '2026-01-01' };
    expect(oversoldBy([buy, old], { ...buy, price: 2 })).toBeNull();
    expect(oversoldBy([buy, old], { ...old, price: 2 })).toMatchObject({ id: 'old' });
  });
});

describe('saldi', () => {
  const history = [
    { date: '2024-01-01', value: 1000 },
    { date: '2024-03-01', value: 1500 },
  ];

  it('restituisce il saldo valido in una data', () => {
    expect(balanceAt(history, '2023-12-01')).toBe(1000);
    expect(balanceAt(history, '2024-02-15')).toBe(1000);
    expect(balanceAt(history, '2024-03-01')).toBe(1500);
  });

  it('sostituisce il saldo dello stesso giorno', () => {
    const next = upsertBalance(history, { date: '2024-03-01', value: 1600 });
    expect(next).toHaveLength(2);
    expect(next[1].value).toBe(1600);
  });
});

describe('depositInterest', () => {
  it('stima gli interessi netti maturati e a scadenza', () => {
    const deposit: Asset = {
      id: 'dep',
      name: 'Deposito 12 mesi',
      type: 'Conto Deposito',
      currency: 'EUR',
      initialValue: 10000,
      currentValue: 10000,
      balanceHistory: [{ date: '2024-01-01', value: 10000 }],
      interestRate: 4,
      startDate: '2024-01-01',
      maturityDate: '2025-01-01',
    };
    const result = depositInterest(deposit, new Date(2024, 6, 1))!;
    expect(result.accruedGross).toBeCloseTo(10000 * 0.04 * (182 / 365));
    expect(result.accruedNet).toBeCloseTo(result.accruedGross * 0.74);
    expect(result.atMaturityNet).toBeCloseTo(10000 * 0.04 * (366 / 365) * 0.74);
    expect(result.matured).toBe(false);
  });
});

describe('buildHoldings / summarize', () => {
  it('aggrega patrimonio, liquidità e plusvalenze in EUR', () => {
    const assets: Asset[] = [
      etf(),
      {
        id: 'usd',
        name: 'Apple',
        type: 'Azione',
        ticker: 'AAPL',
        currency: 'USD',
        initialValue: 0,
        currentValue: 0,
        transactions: [{ id: '1', type: 'buy', date: '2024-01-01', quantity: 10, price: 100 }],
        lastPrice: 110,
      },
      {
        id: 'cc',
        name: 'Conto corrente',
        type: 'Conto Bancario',
        currency: 'EUR',
        initialValue: 5000,
        currentValue: 5000,
      },
    ];
    const holdings = buildHoldings(assets, { USD: 0.9 });
    const summary = summarize(holdings);
    expect(summary.investments).toBeCloseTo(2600 + 990);
    expect(summary.liquidity).toBe(5000);
    expect(summary.netWorth).toBeCloseTo(8590);
    expect(summary.investedCost).toBeCloseTo(2202 + 900);
    expect(summary.dayChange).toBeCloseTo(20);
    expect(summary.allocation[0].type).toBe('Conto Bancario');
    expect(summary.classAllocation.map(c => c.assetClass)).toEqual(['liquidita', 'azionario']);
    expect(summary.classAllocation[1].value).toBeCloseTo(2600 + 990);
    expect(holdings.reduce((s, h) => s + h.weight, 0)).toBeCloseTo(1);
  });

  it('esclude dai totali gli asset senza tasso di cambio', () => {
    const summary = summarize(
      buildHoldings([{ ...etf(), currency: 'CHF' }], {}),
    );
    expect(summary.netWorth).toBe(0);
    expect(summary.missingFx).toEqual(['CHF']);
  });
});

describe('allocationBy', () => {
  it('ripartisce i soli investimenti per categoria e per classe', () => {
    const holdings = buildHoldings([
      etf(),
      etf({ id: 'bond', name: 'Vanguard Global Aggregate Bond', lastPrice: 100 }),
      { ...etf({ id: 'btc', name: 'Bitcoin', type: 'Crypto', lastPrice: 50 }) },
      { id: 'cc', name: 'Conto', type: 'Conto Bancario', currency: 'EUR', initialValue: 0, currentValue: 0, balanceHistory: [{ date: '2024-01-01', value: 10000 }] },
    ], {});
    const investments = holdings.filter(h => h.group === 'investments');

    const byType = allocationBy(investments, 'type');
    expect(byType.map(s => s.key)).toEqual(['ETF', 'Crypto']);
    expect(byType[0].value).toBeCloseTo(2600 + 2000);
    expect(byType.reduce((sum, s) => sum + s.share, 0)).toBeCloseTo(1);

    const byClass = allocationBy(investments, 'class');
    expect(byClass.map(s => s.key)).toEqual(['azionario', 'obbligazionario', 'crypto']);
    expect(byClass[0].share).toBeCloseTo(2600 / 5600);

    // Sull'intero patrimonio il conto corrente entra come liquidità
    expect(allocationBy(holdings, 'class')[0].key).toBe('liquidita');
  });
});

describe('liquidità vincolata', () => {
  const deposit = (id: string, maturityDate?: string): Asset => ({
    id,
    name: `Deposito ${id}`,
    type: 'Conto Deposito',
    currency: 'EUR',
    initialValue: 1000,
    currentValue: 1000,
    balanceHistory: [{ date: '2026-01-01', value: 1000 }],
    maturityDate,
  });

  it('separa i depositi non ancora scaduti e indica la scadenza più vicina', () => {
    const holdings = buildHoldings([deposit('a', '2027-06-30'), deposit('b', '2026-12-31'), deposit('c', '2026-03-01'), deposit('d')], {});
    const summary = summarize(holdings, '2026-10-20');
    const valueOf = (id: string) => holdings.find(h => h.asset.id === id)!.valueEur!;
    expect(summary.lockedLiquidity).toBeCloseTo(valueOf('a') + valueOf('b'));
    expect(summary.nextUnlock).toBe('2026-12-31');
    expect(summary.lastUnlock).toBe('2027-06-30');
  });

  it('senza vincoli attivi è zero', () => {
    const summary = summarize(buildHoldings([deposit('c', '2026-03-01')], {}), '2026-10-20');
    expect(summary.lockedLiquidity).toBe(0);
    expect(summary.nextUnlock).toBeNull();
  });
});

describe('isStale / dayChangeLabel', () => {
  // martedì 20 ottobre 2026, ore 10
  const tuesday = new Date(2026, 9, 20, 10);
  const monday = new Date(2026, 9, 19, 10);

  it("segnala i prezzi più vecchi dell'ultimo giorno lavorativo", () => {
    expect(isStale(etf({ lastUpdated: new Date(2026, 9, 19, 18).toISOString() }), tuesday)).toBe(false);
    expect(isStale(etf({ lastUpdated: new Date(2026, 9, 16, 18).toISOString() }), tuesday)).toBe(true);
    expect(isStale(etf({ lastUpdated: undefined }), tuesday)).toBe(true);
  });

  it('il fine settimana non conta', () => {
    // lunedì: un prezzo di venerdì è ancora valido
    expect(isStale(etf({ lastUpdated: new Date(2026, 9, 16, 18).toISOString() }), monday)).toBe(false);
    expect(isStale(etf({ lastUpdated: new Date(2026, 9, 15, 18).toISOString() }), monday)).toBe(true);
  });

  it('ignora conti e depositi', () => {
    expect(isStale({ id: 'cc', name: 'Conto', type: 'Conto Bancario', currency: 'EUR', initialValue: 0, currentValue: 0 }, tuesday)).toBe(false);
  });

  it('parla di "oggi" solo se una quotazione è di oggi', () => {
    const at = (type: Asset['type'], ...d: [number, number, number, number]) => ({ type, marketTime: new Date(...d).toISOString() });
    expect(dayChangeLabel([at('ETF', 2026, 9, 20, 9)], tuesday)).toBe('oggi');
    expect(dayChangeLabel([at('ETF', 2026, 9, 19, 17), { type: 'Azione' }], tuesday)).toBe('ultima seduta');
    // Le crypto si scambiano sempre: a borse chiuse non rendono "di oggi" la variazione dei titoli
    const saturday = new Date(2026, 9, 24, 10);
    expect(dayChangeLabel([at('ETF', 2026, 9, 23, 17), at('Crypto', 2026, 9, 24, 9)], saturday)).toBe('ultima seduta');
    expect(dayChangeLabel([at('Crypto', 2026, 9, 24, 9)], saturday)).toBe('oggi');
    expect(dayChangeLabel([], tuesday)).toBe('ultima seduta');
  });
});

describe('buildHistory / periodReturn', () => {
  it('ricostruisce il valore giornaliero e depura i versamenti', () => {
    const asset = etf({
      transactions: [
        { id: '1', type: 'buy', date: '2024-01-02', quantity: 10, price: 100 },
        { id: '2', type: 'buy', date: '2024-01-04', quantity: 10, price: 110 },
      ],
    });
    const points = buildHistory({
      assets: [asset],
      prices: {
        'VWCE.DE': [
          { date: '2024-01-02', close: 100 },
          { date: '2024-01-03', close: 105 },
          { date: '2024-01-04', close: 110 },
          { date: '2024-01-05', close: 121 },
        ],
      },
      fxHistory: {},
      fxNow: {},
      start: '2024-01-02',
      end: '2024-01-05',
    });
    expect(points.map(p => p.investments)).toEqual([1000, 1050, 2200, 2420]);
    expect(points.map(p => p.invested)).toEqual([1000, 1000, 2100, 2100]);

    const result = periodReturn(points);
    // Guadagno = 2420 - 1000 - 1100 di nuovi acquisti
    expect(result.gain).toBeCloseTo(320);
    // Capitale impegnato = 1000 iniziali + 1100 versati
    expect(result.pct).toBeCloseTo(320 / 2100);
  });

  it('riduce il numero di punti mantenendo l\'ultimo', () => {
    const points = buildHistory({
      assets: [{ id: 'c', name: 'c', type: 'Conto Bancario', currency: 'EUR', initialValue: 1, currentValue: 1 }],
      prices: {},
      fxHistory: {},
      fxNow: {},
      start: '2020-01-01',
      end: '2024-12-31',
      maxPoints: 100,
    });
    expect(points.length).toBeLessThanOrEqual(101);
    expect(points[points.length - 1].date).toBe('2024-12-31');
  });
});

describe('ultimo punto dello storico', () => {
  it('usa il cambio attuale per oggi e quello storico per i giorni precedenti', () => {
    const today = todayKey();
    const yesterday = format(subDays(new Date(), 1), 'yyyy-MM-dd');
    const usd: Asset = { id: 'u', name: 'Conto USD', type: 'Conto Bancario', currency: 'USD', initialValue: 0, currentValue: 0, balanceHistory: [{ date: '2020-01-01', value: 1000 }] };
    const input = { assets: [usd], prices: {}, fxHistory: { USD: [{ date: yesterday, close: 0.8 }] }, start: yesterday };
    expect(buildHistory({ ...input, fxNow: { EUR: 1, USD: 0.9 } }).map(p => p.netWorth)).toEqual([800, 900]);
    // Senza cambio attuale resta l'ultimo noto
    expect(buildHistory({ ...input, fxNow: { EUR: 1 } }).map(p => [p.date, p.netWorth])).toEqual([[yesterday, 800], [today, 800]]);
  });
});

describe('buildIntradayHistory', () => {
  it('unisce gli orari dei titoli e riporta in avanti i prezzi', () => {
    const milano: Asset = {
      id: 'isp', name: 'Intesa', type: 'Azione', ticker: 'ISP.MI', currency: 'EUR', initialValue: 0, currentValue: 0,
      transactions: [{ id: '1', type: 'buy', date: '2024-01-01', quantity: 10, price: 5 }],
    };
    const usa: Asset = {
      id: 'aapl', name: 'Apple', type: 'Azione', ticker: 'AAPL', currency: 'USD', initialValue: 0, currentValue: 0,
      transactions: [{ id: '1', type: 'buy', date: '2024-01-01', quantity: 1, price: 100 }],
    };
    const conto: Asset = {
      id: 'cc', name: 'Conto', type: 'Conto Bancario', currency: 'EUR', initialValue: 1000, currentValue: 1000,
      balanceHistory: [{ date: '2024-01-01', value: 1000 }],
    };
    const points = buildIntradayHistory({
      assets: [milano, usa, conto],
      prices: {
        'ISP.MI': [
          { date: '2026-10-13T07:00:00.000Z', close: 6 },
          { date: '2026-10-13T15:00:00.000Z', close: 6.2 },
        ],
        // Wall Street apre dopo Milano: prima del primo prezzo vale il primo noto
        AAPL: [
          { date: '2026-10-13T13:30:00.000Z', close: 110 },
          { date: '2026-10-13T19:00:00.000Z', close: 120 },
        ],
      },
      fxHistory: { USD: [{ date: '2026-10-13T00:00:00.000Z', close: 0.9 }] },
      fxNow: { USD: 0.8 },
    });

    expect(points.map(p => p.date)).toEqual([
      '2026-10-13T07:00:00.000Z',
      '2026-10-13T13:30:00.000Z',
      '2026-10-13T15:00:00.000Z',
      '2026-10-13T19:00:00.000Z',
    ]);
    expect(points.map(p => p.investments)).toEqual([60 + 99, 60 + 99, 62 + 99, 62 + 108]);
    expect(points.every(p => p.cash === 1000)).toBe(true);
    expect(points[0].invested).toBeCloseTo(50 + 90);
    expect(points[3].netWorth).toBeCloseTo(1170);
  });

  it('senza prezzi restituisce una serie vuota', () => {
    expect(buildIntradayHistory({ assets: [], prices: {}, fxHistory: {}, fxNow: {} })).toEqual([]);
  });
});

describe('netWorthChange', () => {
  const pt = (date: string, cash: number, investments: number, invested: number) =>
    ({ date, cash, investments, invested, netWorth: cash + investments });

  it("separa il rendimento dei mercati dai risparmi", () => {
    const points = [
      pt('2026-09-30', 10000, 5000, 4000),
      // acquisto di 1000 € pagato dal conto: il patrimonio non cambia
      pt('2026-10-05', 9000, 6000, 5000),
      // i prezzi salgono di 300 €
      pt('2026-10-15', 9000, 6300, 5000),
      // arrivano 1500 € di risparmi sul conto
      pt('2026-10-23', 10500, 6300, 5000),
    ];
    const r = netWorthChange(points, '2026-09-30')!;
    expect(r.change).toBe(1800);
    expect(r.market).toBeCloseTo(300);
    expect(r.other).toBeCloseTo(1500);
    expect(r.pct).toBeCloseTo(1800 / 15000);
    expect(r.since).toBe('2026-09-30');
  });

  it("parte dal primo punto se lo storico inizia dopo la data richiesta", () => {
    const r = netWorthChange([pt('2026-03-12', 1000, 0, 0), pt('2026-10-23', 1200, 0, 0)], '2025-12-31')!;
    expect(r.since).toBe('2026-03-12');
    expect(r.other).toBe(200);
    expect(r.market).toBe(0);
  });

  it('senza dati sufficienti restituisce null', () => {
    expect(netWorthChange([pt('2026-10-23', 1, 0, 0)], '2026-09-30')).toBeNull();
    expect(netWorthChange([pt('2026-10-22', 1, 0, 0), pt('2026-10-23', 1, 0, 0)], '2026-10-23')).toBeNull();
  });
});

describe('saldo dei conti con entrate e uscite', () => {
  const at = (s: string) => `${s}T12:00:00.000Z`;
  const conto = (cashMovements: Asset['cashMovements'], balanceHistory: Asset['balanceHistory'] = [{ date: '2026-09-30', value: 1000, at: at('2026-09-30') }]): Asset => ({
    id: 'cc', name: 'Conto', type: 'Conto Bancario', currency: 'EUR', initialValue: 0, currentValue: 0, balanceHistory, cashMovements,
  });

  it("somma i movimenti successivi all'ultimo saldo registrato", () => {
    const a = conto([
      { id: '1', date: '2026-10-02', amount: -50, createdAt: at('2026-10-02') },
      { id: '2', date: '2026-10-10', amount: 1800, createdAt: at('2026-10-10') },
    ]);
    expect(latestBalance(a)).toBe(2750);
    expect(accountBalanceAt(sortBalances(a.balanceHistory), a.cashMovements, '2026-10-05')).toBe(950);
  });

  it('non conta di nuovo i movimenti già compresi in un saldo', () => {
    const a = conto([
      { id: '1', date: '2026-09-20', amount: -50, createdAt: at('2026-10-15') },
      { id: '2', date: '2026-09-30', amount: -20, createdAt: '2026-09-30T08:00:00.000Z' },
    ]);
    expect(latestBalance(a)).toBe(1000);
    expect(coveringSnapshot(sortBalances(a.balanceHistory), a.cashMovements![0])?.date).toBe('2026-09-30');
  });

  it('nello stesso giorno conta solo ciò che è stato inserito dopo il saldo', () => {
    const after = { id: '3', date: '2026-09-30', amount: 100, createdAt: '2026-09-30T18:00:00.000Z' };
    expect(latestBalance(conto([after]))).toBe(1100);
    // Un saldo senza ora (versioni precedenti) vale come registrato a inizio giornata
    expect(latestBalance(conto([{ ...after, createdAt: '2026-09-30T08:00:00.000Z' }], [{ date: '2026-09-30', value: 1000 }]))).toBe(1100);
  });

  it('upsertBalance registra il momento del salvataggio', () => {
    const [snapshot] = upsertBalance([], { date: '2026-10-01', value: 5 });
    expect(snapshot.at).toBeTruthy();
  });
});

describe('libro del conto corrente', () => {
  const base: Asset = {
    id: 'cc', name: 'Conto', type: 'Conto Bancario', currency: 'EUR', initialValue: 0, currentValue: 0,
    balanceHistory: [{ date: '2026-01-01', value: 0, at: '2026-10-23T09:00:00.000Z' }],
    cashMovements: [
      { id: 'a', date: '2026-01-27', amount: 1800, description: 'Stipendio', createdAt: '2026-10-23T09:01:00.000Z' },
      { id: 'b', date: '2026-02-03', amount: -60.5, description: 'Bolletta', createdAt: '2026-10-23T09:02:00.000Z' },
      { id: 'c', date: '2025-12-30', amount: -10, createdAt: '2026-10-23T09:03:00.000Z' },
    ],
  };

  it('il saldo è il saldo iniziale più la somma dei movimenti, riga per riga', () => {
    const ledger = accountLedger(base);
    expect(ledger.map(e => `${e.kind}:${e.balance}`)).toEqual(['movement:null', 'opening:0', 'movement:1800', 'movement:1739.5']);
    expect(ledger[0].excluded).toBe(true);
    expect(latestBalance(base)).toBe(1739.5);
  });

  it("l'allineamento è la differenza con il saldo della banca e porta il saldo al valore indicato", () => {
    const amount = adjustmentFor(base, '2026-02-28', 1700);
    expect(amount).toBe(-39.5);
    const aligned: Asset = { ...base, cashMovements: [...base.cashMovements!, { id: 'd', kind: 'adjustment', date: '2026-02-28', amount, createdAt: '2026-10-23T09:05:00.000Z' }] };
    expect(latestBalance(aligned)).toBe(1700);
    expect(accountLedger(aligned).at(-1)).toMatchObject({ kind: 'adjustment', balance: 1700 });
  });

  it('i vecchi saldi registrati riallineano il saldo finché non si riparte da un saldo iniziale', () => {
    const legacy: Asset = { ...base, balanceHistory: [...base.balanceHistory!, { date: '2026-03-31', value: 5000 }] };
    expect(accountLedger(legacy).at(-1)).toMatchObject({ kind: 'snapshot', amount: 5000 - 1739.5, balance: 5000 });
    expect(latestBalance(legacy)).toBe(5000);
  });
});

describe('grafico 1G ancorato alla chiusura precedente', () => {
  it('parte dalla chiusura di ieri e arriva al valore attuale, come la card "oggi"', () => {
    const now = new Date();
    const at = (h: number) => { const d = new Date(now); d.setHours(h, 0, 0, 0); return d.toISOString(); };
    const asset = etf({ lastPrice: 130, dailyChange: 2 }); // 20 quote, chiusura di ieri 128
    const points = buildIntradayHistory({
      assets: [asset],
      // l'apertura di oggi (129) è diversa dalla chiusura di ieri
      prices: { 'VWCE.DE': [{ date: at(9), close: 129 }, { date: at(12), close: 129.5 }] },
      fxHistory: {},
      fxNow: { EUR: 1 },
      anchorToPreviousClose: true,
    });
    const summary = summarize(buildHoldings([asset], { EUR: 1 }));
    const first = points[0];
    const last = points[points.length - 1];
    expect(first.investments).toBeCloseTo(20 * 128);
    expect(last.investments).toBeCloseTo(summary.investments);
    expect(last.investments - first.investments).toBeCloseTo(summary.dayChange);
    expect((last.investments - first.investments) / first.investments).toBeCloseTo(summary.dayChangePct);
  });
});
