'use client';

import { useEffect, useMemo, useState } from 'react';
import { format, parseISO, startOfYear, subDays, subMonths, subYears } from 'date-fns';
import type { Asset } from '@/types';
import { isMarketAsset } from '@/lib/asset-types';
import { buildHistory, buildIntradayHistory, computePosition, dayKey, todayKey, type FxRates, type PricePoint, type TradeRates } from '@/lib/portfolio';
import {
  getFxHistory,
  getIntradayFxHistory,
  getIntradayHistory,
  getPriceHistory,
  type IntradayInterval,
  type IntradayRange,
} from '@/lib/market';

export type Period = '1G' | '1S' | '1M' | 'YTD' | '1A' | 'MAX';

export const PERIODS: { value: Period; label: string }[] = [
  { value: '1G', label: '1G' },
  { value: '1S', label: '1S' },
  { value: '1M', label: '1M' },
  { value: 'YTD', label: 'YTD' },
  { value: '1A', label: '1A' },
  { value: 'MAX', label: 'MAX' },
];

/** Periodi brevi: dati infragiornalieri invece delle chiusure giornaliere */
const INTRADAY: Partial<Record<Period, { range: IntradayRange; interval: IntradayInterval }>> = {
  '1G': { range: '1d', interval: '5m' },
  '1S': { range: '5d', interval: '30m' },
};

export const isIntradayPeriod = (period: Period) => period in INTRADAY;

/** Prima data rilevante del portafoglio (prima operazione o primo saldo). */
export function firstActivity(assets: Asset[]): string {
  const days = assets.flatMap(a => [
    ...(a.transactions ?? []).map(t => dayKey(t.date)),
    ...(a.balanceHistory ?? []).map(b => dayKey(b.date)),
  ]).filter((d): d is string => !!d);
  return days.length ? days.sort()[0] : format(subMonths(new Date(), 1), 'yyyy-MM-dd');
}

/** Primo giorno del grafico. */
export function periodStart(period: Period, assets: Asset[]): string {
  const today = new Date();
  const first = firstActivity(assets);
  let start: Date;
  switch (period) {
    case '1G': start = subDays(today, 1); break;
    case '1S': start = subDays(today, 7); break;
    case '1M': start = subMonths(today, 1); break;
    // Il confronto è con la chiusura del 31 dicembre, così il 1° gennaio è già compreso
    case 'YTD': start = subDays(startOfYear(today), 1); break;
    case '1A': start = subYears(today, 1); break;
    case 'MAX': return first;
  }
  const key = format(start, 'yyyy-MM-dd');
  // Non partire prima della prima attività: il grafico sarebbe piatto a zero
  return key < first ? first : key;
}

/** Titoli in portafoglio senza prezzi storici: nel grafico valgono il prezzo medio di carico. */
export function missingHistory(assets: Asset[], prices: Record<string, PricePoint[]>): string[] {
  return assets
    .filter(a => isMarketAsset(a.type) && a.ticker && computePosition(a.transactions).quantity > 0)
    .map(a => a.ticker!.toUpperCase())
    .filter(ticker => !prices[ticker]?.length);
}

/**
 * Storico con il prezzo attuale come punto di oggi. La barra di oggi può venire dalla cache
 * (fino a 6 ore): viene sostituita se il prezzo salvato è di questa giornata.
 */
export function withLivePrices(history: Record<string, PricePoint[]>, assets: Asset[], today: string): Record<string, PricePoint[]> {
  const prices = { ...history };
  for (const asset of assets) {
    const ticker = asset.ticker?.toUpperCase();
    if (!ticker || !asset.lastPrice) continue;
    const series = prices[ticker] ?? [];
    const hasToday = !!series.length && series[series.length - 1].date >= today;
    if (hasToday && dayKey(asset.marketTime) !== today) continue;
    prices[ticker] = [...series.filter(p => p.date < today), { date: today, close: asset.lastPrice }];
  }
  return prices;
}

interface MarketData {
  key: string;
  prices: Record<string, PricePoint[]>;
  fxHistory: Record<string, PricePoint[]>;
}

export function usePortfolioHistory(assets: Asset[], fx: FxRates, period: Period, tradeRates?: TradeRates) {
  const start = useMemo(() => periodStart(period, assets), [period, assets]);
  const tickers = useMemo(
    () => Array.from(new Set(assets.filter(a => isMarketAsset(a.type) && a.ticker).map(a => a.ticker!.toUpperCase()))).sort(),
    [assets],
  );
  const currencies = useMemo(
    () => Array.from(new Set(assets.map(a => a.currency))).filter(c => c !== 'EUR').sort(),
    [assets],
  );
  const intraday = INTRADAY[period];
  // Si scaricano anche alcuni giorni prima dell'inizio per avere l'ultima chiusura nota
  const fetchFrom = format(subDays(parseISO(start), 10), 'yyyy-MM-dd');
  const source = intraday ? `${intraday.range}/${intraday.interval}` : fetchFrom;
  const key = `${source}|${tickers.join(',')}|${currencies.join(',')}`;

  const [data, setData] = useState<MarketData | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setError(false);
    Promise.all([
      !tickers.length
        ? Promise.resolve({})
        : intraday
          ? getIntradayHistory(tickers, intraday.range, intraday.interval)
          : getPriceHistory(tickers, fetchFrom),
      !currencies.length
        ? Promise.resolve({})
        : intraday
          ? getIntradayFxHistory(currencies, intraday.range, intraday.interval)
          : getFxHistory(currencies, fetchFrom),
    ])
      .then(([prices, fxHistory]) => {
        if (!cancelled) setData({ key, prices: prices ?? {}, fxHistory: fxHistory ?? {} });
      })
      .catch(err => {
        console.error('Storico non disponibile', err);
        if (!cancelled) {
          setError(true);
          setData({ key, prices: {}, fxHistory: {} });
        }
      });
    return () => {
      cancelled = true;
    };
    // `key` riassume tickers, valute e data di inizio
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const loading = !data || data.key !== key;

  const points = useMemo(() => {
    if (!data || assets.length === 0) return [];
    if (intraday) {
      // Su 1G il grafico parte dalla chiusura precedente e arriva al valore attuale, come le card
      return buildIntradayHistory({ assets, prices: data.prices, fxHistory: data.fxHistory, fxNow: fx, tradeRates, anchorToPreviousClose: period === '1G' });
    }
    const today = todayKey();
    const prices = withLivePrices(data.prices, assets, today);
    return buildHistory({ assets, prices, fxHistory: data.fxHistory, fxNow: fx, tradeRates, start, end: today });
  }, [data, assets, fx, tradeRates, start, intraday, period]);

  const missing = useMemo(() => (data && !loading ? missingHistory(assets, data.prices) : []), [assets, data, loading]);

  return { points, loading, error, missing };
}
