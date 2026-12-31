import { z } from 'zod';
import { isValid, parseISO } from 'date-fns';
import type { Asset } from '@/types';
import { isMarketAsset } from '@/lib/asset-types';
import { sortBalances, sortCashMovements, sortTransactions } from '@/lib/portfolio';

/** Aumenta solo se il formato cambia in modo che le versioni precedenti non lo sappiano leggere. */
const VERSION = 1;

/** Scritture accettate da Firestore in una sola operazione atomica. */
export const MAX_WRITES = 500;

export interface Backup {
  /** Assente se il file non lo indica */
  exportedAt?: string;
  assets: Asset[];
}

export function createBackup(assets: Asset[], now = new Date()): string {
  const data = assets.map(({ userId: _userId, ...asset }) => asset);
  return JSON.stringify({ app: 'folium', version: VERSION, exportedAt: now.toISOString(), assets: data }, null, 2);
}

// ---------------------------------------------------------------------------
// Lettura e controllo del file
// ---------------------------------------------------------------------------

// JSON scrive null al posto dei numeri non validi: per i campi facoltativi vale come assente
const optional = <T extends z.ZodTypeAny>(schema: T) => z.preprocess(v => v ?? undefined, schema.optional()) as z.ZodType<z.infer<T> | undefined>;
const number = z.number().finite();
const text = z.string();
const id = z.string().min(1);
const date = z.string().refine(v => /^\d{4}-\d{2}-\d{2}/.test(v) && isValid(parseISO(v)), 'data non valida');

const transactionSchema = z.object({
  id,
  type: z.enum(['buy', 'sell']),
  date,
  quantity: number.min(0),
  price: number.min(0),
  fees: optional(number),
  fxRate: optional(number.positive()),
  accountId: optional(text),
});

const balanceSchema = z.object({ date, value: number, at: optional(date) });

const movementSchema = z.object({
  id,
  date,
  amount: number,
  description: optional(text),
  createdAt: text,
  kind: optional(z.enum(['adjustment', 'trade'])),
  trade: optional(z.object({ assetId: id, txId: id })),
});

const assetSchema = z.object({
  id,
  name: z.string().min(1),
  type: z.enum(['Azione', 'ETF', 'Fondo', 'Crypto', 'Conto Bancario', 'Conto Deposito', 'Altro']),
  currency: z.string().regex(/^[A-Za-z]{3}$/),
  institution: optional(text),
  notes: optional(text),
  assetClass: optional(z.enum(['azionario', 'obbligazionario', 'liquidita', 'materie-prime', 'immobiliare', 'altro', 'crypto'])),
  ticker: optional(text),
  transactions: optional(z.array(transactionSchema)),
  lastPrice: optional(number),
  dailyChange: optional(number),
  dailyChangePercent: optional(number),
  lastUpdated: optional(date),
  marketTime: optional(date),
  balanceHistory: optional(z.array(balanceSchema)),
  cashMovements: optional(z.array(movementSchema)),
  interestRate: optional(number),
  taxRate: optional(number),
  startDate: optional(date),
  maturityDate: optional(date),
  quantity: optional(number),
  purchasePrice: optional(number),
  purchaseDate: optional(date),
  initialValue: z.preprocess(v => v ?? 0, number),
  currentValue: z.preprocess(v => v ?? 0, number),
});

const FIELD_LABEL: Record<string, string> = {
  transactions: 'operazione', balanceHistory: 'saldo', cashMovements: 'movimento',
};

export type ParseResult = { ok: true; backup: Backup } | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Legge un file di backup. Basta un dato non valido per rifiutarlo tutto: un ripristino parziale falserebbe i saldi. */
export function parseBackup(content: string): ParseResult {
  const fail = (error: string): ParseResult => ({ ok: false, error });
  let raw: unknown;
  try {
    raw = JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch {
    return fail('Il file è danneggiato o non è in formato JSON.');
  }
  if (!isObject(raw) || !Array.isArray(raw.assets)) return fail('Il file non è un backup di Folium.');
  if (typeof raw.version === 'number' && raw.version > VERSION) {
    return fail('Il backup è stato creato con una versione più recente di Folium: ricarica la pagina e riprova.');
  }
  if (raw.assets.length === 0) return fail('Il backup è vuoto: non contiene nessun asset.');

  const assets: Asset[] = [];
  const ids = new Set<string>();
  for (const [i, item] of raw.assets.entries()) {
    const name = isObject(item) && typeof item.name === 'string' && item.name ? `«${item.name}»` : `L'asset n. ${i + 1}`;
    const result = assetSchema.safeParse(item);
    if (!result.success) {
      const [field, index, sub] = result.error.issues[0].path;
      const where = typeof index === 'number' ? `${FIELD_LABEL[field as string] ?? field} n. ${index + 1}${sub ? `, campo «${sub}»` : ''}` : `campo «${field ?? '?'}»`;
      return fail(`${name} contiene un valore non valido (${where}).`);
    }
    if (ids.has(result.data.id)) return fail(`${name} compare due volte nel file.`);
    ids.add(result.data.id);
    assets.push(compact(result.data as Asset));
  }
  const exportedAt = date.safeParse(raw.exportedAt);
  return { ok: true, backup: { exportedAt: exportedAt.success ? exportedAt.data : undefined, assets } };
}

/** Toglie i campi undefined, anche negli elementi annidati. */
function compact<T>(value: T): T {
  if (Array.isArray(value)) return value.map(compact) as T;
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, compact(v)])) as T;
}

// ---------------------------------------------------------------------------
// Confronto con i dati attuali
// ---------------------------------------------------------------------------

export interface RestorePlan {
  /** Presenti solo nel backup */
  create: Asset[];
  /** Presenti in entrambi, con dati diversi (versione del backup) */
  update: Asset[];
  /** Presenti solo nei dati attuali */
  remove: Asset[];
  unchanged: Asset[];
  /** Portafoglio dopo il ripristino */
  assets: Asset[];
}

/** Prezzi e valori calcolati: cambiano da soli, quindi non contano come differenze. */
const MARKET_FIELDS = ['lastPrice', 'dailyChange', 'dailyChangePercent', 'lastUpdated', 'marketTime'] as const;
const DERIVED_FIELDS = ['userId', 'currentValue', 'initialValue', 'quantity', 'purchasePrice', 'purchaseDate'] as const;

function fingerprint(asset: Asset): string {
  const data: Record<string, unknown> = {
    ...asset,
    transactions: sortTransactions(asset.transactions ?? []),
    balanceHistory: sortBalances(asset.balanceHistory),
    cashMovements: sortCashMovements(asset.cashMovements),
  };
  for (const field of [...MARKET_FIELDS, ...DERIVED_FIELDS]) delete data[field];
  // Chiavi in ordine alfabetico: due oggetti uguali danno sempre lo stesso testo
  return JSON.stringify(compact(data), (_key, value) =>
    isObject(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);
}

const identity = (a: Asset) => (isMarketAsset(a.type) && a.ticker ? `t:${a.ticker.toUpperCase()}` : `n:${a.type}:${a.currency}:${a.name.trim().toLowerCase()}`);

/**
 * Cosa scrivere perché i dati diventino quelli del backup.
 * Un asset si riconosce dall'id oppure, se è stato ricreato o il file viene da un altro
 * account, da ticker o nome. Gli altri ricevono un id nuovo, perché quello originale
 * potrebbe appartenere a un altro utente; i collegamenti tra titoli e conti seguono gli id.
 */
export function planRestore(current: Asset[], backup: Asset[], makeId: () => string): RestorePlan {
  const byId = new Map(current.map(a => [a.id, a]));
  const matches = new Map<string, Asset>();
  for (const a of backup) if (byId.has(a.id)) matches.set(a.id, byId.get(a.id)!);
  const taken = new Set([...matches.values()].map(a => a.id));
  for (const a of backup) {
    if (matches.has(a.id)) continue;
    const same = current.find(c => !taken.has(c.id) && identity(c) === identity(a));
    if (!same) continue;
    matches.set(a.id, same);
    taken.add(same.id);
  }

  const ids = new Map(backup.map(a => [a.id, matches.get(a.id)?.id ?? makeId()]));
  const trades = new Set(backup.flatMap(a => (a.transactions ?? []).map(t => `${a.id}:${t.id}`)));
  const plan: RestorePlan = { create: [], update: [], remove: current.filter(a => !taken.has(a.id)), unchanged: [], assets: [] };

  for (const source of backup) {
    const existing = matches.get(source.id);
    const restored = compact<Asset>({
      ...source,
      id: ids.get(source.id)!,
      transactions: source.transactions?.map(t => ({ ...t, accountId: t.accountId && ids.get(t.accountId) })),
      cashMovements: source.cashMovements?.map(m => ({
        ...m,
        // Senza la sua operazione il movimento non si potrebbe più modificare: diventa autonomo
        trade: m.trade && trades.has(`${m.trade.assetId}:${m.trade.txId}`) ? { ...m.trade, assetId: ids.get(m.trade.assetId)! } : undefined,
      })),
    });
    if (existing && fingerprint(existing) === fingerprint(restored)) {
      plan.unchanged.push(existing);
      plan.assets.push(existing);
      continue;
    }
    // I prezzi attuali sono più recenti di quelli del file
    if (existing) for (const field of MARKET_FIELDS) if (existing[field] !== undefined) Object.assign(restored, { [field]: existing[field] });
    (existing ? plan.update : plan.create).push(restored);
    plan.assets.push(restored);
  }
  return plan;
}
