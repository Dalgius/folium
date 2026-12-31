import { differenceInCalendarDays, parseISO } from 'date-fns';
import type { Asset, Transaction } from '@/types';
import { isMarketAsset } from '@/lib/asset-types';
import { BASE_CURRENCY, dayKey, todayKey, tradeKey, type FxRates, type PricePoint, type TradeRate, type TradeRates } from '@/lib/portfolio';
import { tradeTotal } from '@/lib/trades';

/** Oltre questi giorni senza cambi lo storico è incompleto: meglio dichiararlo che usare un cambio lontano */
const MAX_GAP_DAYS = 10;

/** Cambio (EUR per unità di valuta) valido in un giorno: l'ultimo noto, perché nei festivi il mercato è chiuso. */
export function rateOn(series: PricePoint[] | undefined, day: string): number | null {
  let found: PricePoint | undefined;
  for (const point of series ?? []) if (point.date <= day && (!found || point.date > found.date)) found = point;
  if (!found || !(found.close > 0)) return null;
  return differenceInCalendarDays(parseISO(day), parseISO(found.date)) > MAX_GAP_DAYS ? null : found.close;
}

const needsRate = (a: Asset) => isMarketAsset(a.type) && a.currency !== BASE_CURRENCY && !!a.transactions?.length;

/** Valute e prima data per cui servono i cambi storici; null se tutti i titoli sono in euro. */
export function ratesNeeded(assets: Asset[]): { currencies: string[]; from: string } | null {
  const foreign = assets.filter(needsRate);
  const days = foreign.flatMap(a => a.transactions!.map(t => dayKey(t.date))).filter((d): d is string => !!d).sort();
  return days.length ? { currencies: Array.from(new Set(foreign.map(a => a.currency))).sort(), from: days[0] } : null;
}

/**
 * Cambio di ogni operazione sui titoli in valuta, dal più attendibile: quello scritto a mano,
 * quello implicito nell'importo su un conto in euro (comprende il margine della banca),
 * quello del giorno. Se manca tutto si usa il cambio attuale, segnalato come approssimato.
 */
export function buildTradeRates(assets: Asset[], fxHistory: Record<string, PricePoint[]>, fxNow: FxRates): TradeRates {
  const settled = new Map<string, number>();
  for (const account of assets) {
    if (account.currency !== BASE_CURRENCY) continue;
    for (const m of account.cashMovements ?? []) if (m.trade) settled.set(tradeKey(m.trade.assetId, m.trade.txId), Math.abs(m.amount));
  }
  const today = todayKey();

  const resolve = (asset: Asset, tx: Transaction): TradeRate | null => {
    if (tx.fxRate && tx.fxRate > 0) return { rate: 1 / tx.fxRate, source: 'manual' };
    const amount = settled.get(tradeKey(asset.id, tx.id));
    const total = tradeTotal(tx);
    if (amount && total > 0) return { rate: amount / total, source: 'cash' };
    const now = fxNow[asset.currency];
    const day = dayKey(tx.date);
    const onDay = day === today && now ? now : day ? rateOn(fxHistory[asset.currency], day) : null;
    if (onDay) return { rate: onDay, source: 'history' };
    return now ? { rate: now, source: 'current' } : null;
  };

  const rates = new Map<string, TradeRate>();
  for (const asset of assets.filter(needsRate)) {
    for (const tx of asset.transactions!) {
      const rate = resolve(asset, tx);
      if (rate) rates.set(tradeKey(asset.id, tx.id), rate);
    }
  }
  return rates;
}
