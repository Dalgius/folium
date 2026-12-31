'use client';

import { useEffect, useMemo, useState } from 'react';
import { format, parseISO, subDays } from 'date-fns';
import type { Asset } from '@/types';
import { getFxHistory } from '@/lib/market';
import { BASE_CURRENCY, todayKey, type FxRates, type PricePoint } from '@/lib/portfolio';
import { buildTradeRates, rateOn, ratesNeeded } from '@/lib/trade-rates';

/** Qualche giorno in più, per avere un cambio anche se il primo giorno era festivo */
const startFor = (day: string) => format(subDays(parseISO(day), 10), 'yyyy-MM-dd');

/**
 * Cambi delle operazioni sui titoli in valuta. Lo storico si scarica una volta sola;
 * se manca qualche valuta si riprova a ogni aggiornamento dei prezzi (`lastRefresh`).
 */
export function useTradeRates(assets: Asset[], fx: FxRates, lastRefresh: Date | null) {
  const needed = useMemo(() => ratesNeeded(assets), [assets]);
  const key = needed ? `${needed.from}|${needed.currencies.join(',')}` : '';
  const [data, setData] = useState<{ key: string; history: Record<string, PricePoint[]> }>({ key: '', history: {} });

  useEffect(() => {
    if (!needed || (data.key === key && needed.currencies.every(c => data.history[c]?.length))) return;
    let cancelled = false;
    getFxHistory(needed.currencies, startFor(needed.from)).then(history => {
      if (cancelled) return;
      // Una valuta che non ha risposto tiene lo storico già scaricato
      const received = Object.entries(history).filter(([, series]) => series.length);
      setData(current => ({ key, history: { ...current.history, ...Object.fromEntries(received) } }));
    });
    return () => {
      cancelled = true;
    };
    // `key` riassume valute e prima data; `data` non deve far ripartire subito una richiesta fallita
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, lastRefresh]);

  const tradeRates = useMemo(() => buildTradeRates(assets, data.history, fx), [assets, data.history, fx]);
  return { tradeRates, ready: data.key === key };
}

/** Cambio di un giorno (EUR per unità di `currency`), per i moduli; null finché non è noto. */
export function useRateOn(currency: string, date: string, fx: FxRates, enabled = true): number | null {
  const [found, setFound] = useState<{ key: string; rate: number | null } | null>(null);
  const today = todayKey();
  const key = `${currency}|${date}`;
  const active = enabled && currency !== BASE_CURRENCY && date >= '1990-01-01' && date < today;

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    // Mentre si digita la data cambia più volte: si aspetta che sia ferma
    const timer = setTimeout(async () => {
      const history = await getFxHistory([currency], startFor(date));
      if (!cancelled) setFound({ key, rate: rateOn(history[currency], date) });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, currency, date, key]);

  if (currency === BASE_CURRENCY) return 1;
  if (date === today) return fx[currency] ?? null;
  return active && found?.key === key ? found.rate : null;
}
