import type { Asset, AssetType } from '@/types';
import { isMarketAsset } from '@/lib/asset-types';
import { BASE_CURRENCY, dayKey, fxRate, sortBalances, type FxRates } from '@/lib/portfolio';

export type MovementKind = 'buy' | 'sell' | 'balance' | 'opening' | 'income' | 'expense' | 'adjustment' | 'settlement';

/** Un evento nella storia del patrimonio: un'operazione su un titolo o un saldo registrato. */
export interface Movement {
  id: string;
  assetId: string;
  assetName: string;
  assetType: AssetType;
  currency: string;
  /** yyyy-MM-dd */
  date: string;
  kind: MovementKind;
  quantity?: number;
  price?: number;
  fees?: number;
  /** Controvalore dell'operazione (acquisti con commissioni, vendite al netto) o saldo registrato */
  amount: number;
  /** Differenza rispetto al saldo precedente (solo saldi) */
  change?: number;
  /** Descrizione delle entrate e uscite dei conti */
  description?: string;
  /** Conto su cui è stata regolata l'operazione */
  accountName?: string;
}

export const isTrade = (m: Movement) => m.kind === 'buy' || m.kind === 'sell';
export const isCashFlow = (m: Movement) => m.kind === 'income' || m.kind === 'expense' || m.kind === 'adjustment' || m.kind === 'settlement';

/**
 * Tutti i movimenti, dal più recente. Un'operazione regolata su un conto è una riga sola:
 * il movimento del conto non si ripete, ma ne resta indicato il nome.
 */
export function buildMovements(assets: Asset[]): Movement[] {
  const list: Movement[] = [];
  const trades = new Set(assets.flatMap(a => (a.transactions ?? []).map(t => `${a.id}:${t.id}`)));
  const accounts = new Map<string, string>();
  for (const a of assets) {
    for (const m of a.cashMovements ?? []) if (m.trade) accounts.set(`${m.trade.assetId}:${m.trade.txId}`, a.name);
  }
  for (const asset of assets) {
    const base = { assetId: asset.id, assetName: asset.name, assetType: asset.type, currency: asset.currency };
    if (isMarketAsset(asset.type)) {
      for (const tx of asset.transactions ?? []) {
        const fees = tx.fees ?? 0;
        const gross = tx.quantity * tx.price;
        list.push({
          ...base,
          id: `${asset.id}:${tx.id}`,
          date: dayKey(tx.date) ?? tx.date,
          kind: tx.type,
          quantity: tx.quantity,
          price: tx.price,
          fees: tx.fees,
          amount: tx.type === 'buy' ? gross + fees : gross - fees,
          accountName: accounts.get(`${asset.id}:${tx.id}`),
        });
      }
    } else {
      sortBalances(asset.balanceHistory).forEach((snapshot, i, history) => {
        list.push({
          ...base,
          id: `${asset.id}:${snapshot.date}`,
          date: dayKey(snapshot.date) ?? snapshot.date,
          kind: i === 0 ? 'opening' : 'balance',
          amount: snapshot.value,
          change: i === 0 ? undefined : snapshot.value - history[i - 1].value,
        });
      });
      for (const m of asset.cashMovements ?? []) {
        if (m.trade && trades.has(`${m.trade.assetId}:${m.trade.txId}`)) continue;
        list.push({
          ...base,
          id: `${asset.id}:${m.id}`,
          date: dayKey(m.date) ?? m.date,
          kind: m.kind === 'adjustment' ? 'adjustment' : m.kind === 'trade' ? 'settlement' : m.amount >= 0 ? 'income' : 'expense',
          amount: m.amount,
          description: m.description,
        });
      }
    }
  }
  return list.sort((a, b) => b.date.localeCompare(a.date) || a.assetName.localeCompare(b.assetName, 'it'));
}

export interface MonthlyCashFlow {
  /** Totali in EUR, ai cambi correnti */
  income: number;
  expense: number;
  /** Almeno un importo è stato convertito da un'altra valuta */
  converted: boolean;
  /** Valute senza cambio, escluse dai totali */
  missingFx: string[];
}

/** Entrate e uscite per mese (yyyy-MM). Saldi, allineamenti e operazioni su titoli non contano. */
export function monthlyCashFlow(movements: Movement[], fx: FxRates): Map<string, MonthlyCashFlow> {
  const months = new Map<string, MonthlyCashFlow>();
  for (const m of movements) {
    if (m.kind !== 'income' && m.kind !== 'expense') continue;
    const key = m.date.slice(0, 7);
    const month = months.get(key) ?? { income: 0, expense: 0, converted: false, missingFx: [] };
    months.set(key, month);
    const rate = fxRate(fx, m.currency);
    if (rate === null) {
      if (!month.missingFx.includes(m.currency)) month.missingFx.push(m.currency);
      continue;
    }
    if (m.currency !== BASE_CURRENCY) month.converted = true;
    month[m.kind] += m.amount * rate;
  }
  return months;
}

export const MOVEMENT_LABEL: Record<MovementKind, string> = {
  buy: 'Acquisto',
  sell: 'Vendita',
  balance: 'Saldo',
  opening: 'Saldo iniziale',
  income: 'Entrata',
  expense: 'Uscita',
  adjustment: 'Allineamento',
  settlement: 'Regolamento titoli',
};

const csvNumber = (n: number | undefined) => (n === undefined ? '' : String(Math.round(n * 1e6) / 1e6).replace('.', ','));
const csvText = (s: string) => (/[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** CSV con separatore ";" e virgola decimale, come lo apre Excel in italiano. */
export function movementsToCsv(movements: Movement[]): string {
  const header = ['Data', 'Asset', 'Tipo', 'Movimento', 'Descrizione', 'Quantità', 'Prezzo', 'Commissioni', 'Importo', 'Variazione', 'Valuta', 'Conto'];
  const rows = movements.map(m => [
    m.date,
    csvText(m.assetName),
    m.assetType,
    MOVEMENT_LABEL[m.kind],
    csvText(m.description ?? ''),
    csvNumber(m.quantity),
    csvNumber(m.price),
    csvNumber(m.fees),
    csvNumber(m.amount),
    csvNumber(m.change),
    m.currency,
    csvText(m.accountName ?? ''),
  ].join(';'));
  return [header.join(';'), ...rows].join('\n');
}
