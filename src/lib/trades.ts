import type { Asset, CashMovement, Transaction } from '@/types';
import { isMarketAsset } from '@/lib/asset-types';
import { coveringSnapshot, dayKey, fxRate, latestBalance, sortBalances, sortTransactions, type FxRates } from '@/lib/portfolio';
import { parseAmount } from '@/lib/forms';
import { newId } from '@/lib/utils';

/**
 * Operazioni su titoli regolate su un conto corrente.
 *
 * Il regolamento è un vero movimento del conto, legato all'operazione da `trade`:
 * saldi, grafici e backup lo leggono come ogni altro movimento. Le funzioni ricevono e
 * restituiscono l'elenco completo degli asset; quelli non toccati restano gli stessi
 * oggetti, così `changedAssets` indica cosa scrivere (in un'unica scrittura atomica).
 */

/** Conto su cui regolare l'operazione, con l'importo (senza segno) nella valuta del conto. */
export interface CashLeg {
  accountId: string;
  amount: number;
}

export interface LinkedCash {
  account: Asset;
  movement: CashMovement;
}

/** Totale con le commissioni: speso per un acquisto, incassato da una vendita. */
export const tradeTotal = ({ type, quantity, price, fees = 0 }: Pick<Transaction, 'type' | 'quantity' | 'price' | 'fees'>) =>
  type === 'buy' ? quantity * price + fees : quantity * price - fees;

const round2 = (n: number) => Math.round(n * 100) / 100;
const signed = (type: Transaction['type'], amount: number) => round2(type === 'buy' ? -amount : amount);

const isLinkedTo = (m: CashMovement, assetId: string, txId?: string) =>
  m.trade?.assetId === assetId && (txId === undefined || m.trade.txId === txId);

export const cashAccounts = (assets: Asset[]) => assets.filter(a => a.type === 'Conto Bancario');

/** Applica `fn` ai movimenti dei conti; un conto senza differenze resta lo stesso oggetto. */
function mapMovements(assets: Asset[], fn: (list: CashMovement[], account: Asset) => CashMovement[]): Asset[] {
  return assets.map(a => {
    const list = a.cashMovements ?? [];
    const next = fn(list, a);
    return next.length === list.length && next.every((m, i) => m === list[i]) ? a : { ...a, cashMovements: next };
  });
}

/** Il movimento che regola un'operazione, se c'è. */
export function linkedCash(assets: Asset[], assetId: string, txId: string): LinkedCash | null {
  for (const account of assets) {
    const movement = account.cashMovements?.find(m => isLinkedTo(m, assetId, txId));
    if (movement) return { account, movement };
  }
  return null;
}

/** Aggiunge o modifica un'operazione e allinea il movimento sul conto scelto (null: nessun conto). */
export function saveTrade(assets: Asset[], assetId: string, tx: Transaction, cash: CashLeg | null): Asset[] {
  const security = assets.find(a => a.id === assetId);
  if (!security) return assets;
  const saved: Transaction = { ...tx, accountId: cash?.accountId };
  const previous = linkedCash(assets, assetId, tx.id);

  const list = assets.map(a => {
    if (a.id !== assetId) return a;
    const transactions = a.transactions ?? [];
    return {
      ...a,
      transactions: transactions.some(t => t.id === tx.id) ? transactions.map(t => (t.id === tx.id ? saved : t)) : [...transactions, saved],
    };
  });

  return mapMovements(list, (movements, account) => {
    if (account.id !== cash?.accountId) return movements.filter(m => !isLinkedTo(m, assetId, tx.id));
    const same = previous?.account.id === account.id ? previous.movement : null;
    const movement: CashMovement = {
      id: same?.id ?? newId(),
      createdAt: same?.createdAt ?? new Date().toISOString(),
      kind: 'trade',
      trade: { assetId, txId: tx.id },
      date: dayKey(tx.date) ?? tx.date,
      amount: signed(tx.type, cash.amount),
      description: `${tx.type === 'buy' ? 'Acquisto' : 'Vendita'} ${security.name}`,
    };
    return same ? movements.map(m => (m === same ? movement : m)) : [...movements, movement];
  });
}

/** Elimina un'operazione e il suo movimento sul conto. */
export function removeTrade(assets: Asset[], assetId: string, txId: string): Asset[] {
  return mapMovements(
    assets.map(a => (a.id === assetId ? { ...a, transactions: (a.transactions ?? []).filter(t => t.id !== txId) } : a)),
    list => list.filter(m => !isLinkedTo(m, assetId, txId)),
  );
}

/** Elimina un asset e, se è un titolo, i movimenti delle sue operazioni. */
export function removeSecurity(assets: Asset[], assetId: string): Asset[] {
  return mapMovements(assets.filter(a => a.id !== assetId), list => list.filter(m => !isLinkedTo(m, assetId)));
}

/** Movimenti legati a un titolo (o a una sua operazione), per poterli ripristinare con «Annulla». */
export function linkedMovements(assets: Asset[], assetId: string, txId?: string): { accountId: string; movement: CashMovement }[] {
  return assets.flatMap(a => (a.cashMovements ?? []).filter(m => isLinkedTo(m, assetId, txId)).map(movement => ({ accountId: a.id, movement })));
}

export function restoreMovements(assets: Asset[], items: { accountId: string; movement: CashMovement }[]): Asset[] {
  return mapMovements(assets, (list, account) => [
    ...list,
    ...items.filter(i => i.accountId === account.id && !list.some(m => m.id === i.movement.id)).map(i => i.movement),
  ]);
}

/** Cambia la data di più operazioni, insieme ai movimenti collegati. */
export function moveTradeDates(assets: Asset[], changes: { assetId: string; txId: string; date: string }[]): Asset[] {
  const dates = new Map(changes.map(c => [`${c.assetId}:${c.txId}`, c.date]));
  const list = assets.map(a =>
    a.transactions?.some(t => dates.has(`${a.id}:${t.id}`))
      ? { ...a, transactions: a.transactions.map(t => (dates.has(`${a.id}:${t.id}`) ? { ...t, date: dates.get(`${a.id}:${t.id}`)! } : t)) }
      : a,
  );
  return mapMovements(list, movements => movements.map(m => {
    const date = m.trade && dates.get(`${m.trade.assetId}:${m.trade.txId}`);
    return date ? { ...m, date } : m;
  }));
}

/**
 * Le operazioni del titolo vengono sostituite (nuova importazione): i movimenti già
 * registrati restano sui conti, perché il denaro è uscito davvero, ma senza collegamento.
 */
export function detachTrades(assets: Asset[], assetId: string): Asset[] {
  return mapMovements(assets, list => list.map(m => {
    if (!isLinkedTo(m, assetId)) return m;
    const { trade: _trade, ...rest } = m;
    return rest;
  }));
}

/** Asset nuovi o modificati rispetto all'elenco di partenza. */
export function changedAssets(before: Asset[], after: Asset[]): Asset[] {
  const known = new Set(before);
  return after.filter(a => !known.has(a));
}

/** Ultimo conto usato per le operazioni del titolo, se esiste ancora. */
export function lastAccountId(assets: Asset[], security: Asset): string | null {
  if (!isMarketAsset(security.type)) return null;
  const ids = new Set(cashAccounts(assets).map(a => a.id));
  return sortTransactions(security.transactions ?? []).reverse().find(t => t.accountId && ids.has(t.accountId))?.accountId ?? null;
}

/**
 * Importo da registrare sul conto. Nella stessa valuta è il totale dell'operazione;
 * altrimenti è proposto al cambio attuale e si può sostituire con quello reale.
 */
export function resolveCash({ account, currency, total, fx, rate, typed }: {
  account: Asset;
  /** Valuta del titolo */
  currency: string;
  /** Totale dell'operazione, commissioni comprese */
  total: number;
  fx: FxRates;
  /** Cambio già applicato all'operazione in modifica (valuta del titolo → valuta del conto) */
  rate?: number;
  /** Importo scritto dall'utente; null se non è stato toccato */
  typed: string | null;
}): { sameCurrency: boolean; suggested: number | null; amount: number | null } {
  if (account.currency === currency) return { sameCurrency: true, suggested: round2(total), amount: round2(total) };
  const from = fxRate(fx, currency);
  const to = fxRate(fx, account.currency);
  const applied = rate ?? (from !== null && to ? from / to : null);
  const suggested = applied === null ? null : round2(total * applied);
  if (typed === null) return { sameCurrency: false, suggested, amount: suggested };
  const value = parseAmount(typed);
  return { sameCurrency: false, suggested, amount: value > 0 ? round2(value) : null };
}

/** Saldo del conto dopo l'operazione e, se la data è già compresa in un saldo registrato, la data di quel saldo. */
export function previewCash(account: Asset, { assetId, tx, amount }: { assetId: string; tx: Pick<Transaction, 'id' | 'type' | 'date'>; amount: number }): { balance: number; covered: string | null } {
  const previous = account.cashMovements?.find(m => isLinkedTo(m, assetId, tx.id));
  const movement: CashMovement = {
    id: previous?.id ?? 'preview',
    createdAt: previous?.createdAt ?? new Date().toISOString(),
    date: tx.date,
    amount: signed(tx.type, amount),
  };
  const movements = [...(account.cashMovements ?? []).filter(m => m !== previous), movement];
  const covering = coveringSnapshot(sortBalances(account.balanceHistory), movement);
  return { balance: round2(latestBalance({ ...account, cashMovements: movements })), covered: covering ? dayKey(covering.date) : null };
}
