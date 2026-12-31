/**
 * Richieste a Yahoo (grafici e ricerca) dalle funzioni Edge di Vercel.
 * I server Node di Vercel (AWS) ricevono "Too Many Requests" su ogni richiesta;
 * le funzioni Edge escono da una rete diversa.
 */

const HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
  Accept: 'application/json,text/plain,*/*',
  'Accept-Language': 'it-IT,it;q=0.9,en;q=0.8',
};

export class YahooError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'YahooError';
  }
}

/** Attesa massima per un singolo tentativo */
const TIMEOUT_MS = 5000;
/** Tempo totale di una richiesta: Vercel interrompe le funzioni Edge che non rispondono entro 25 s */
const BUDGET_MS = 20_000;
/** Per quanto tempo un host che non ha risposto viene provato per ultimo */
const AVOID_MS = 60_000;

/** Scadenza da condividere tra tutte le chiamate a Yahoo della stessa richiesta. */
export const requestDeadline = () => Date.now() + BUDGET_MS;

const avoidUntil = new Map<string, number>();

/** Scarica un JSON provando entrambi gli host, anche se il primo non risponde o non è raggiungibile. */
async function fetchJson(path: string, deadline: number, { stopOn404 = false } = {}): Promise<unknown> {
  const now = Date.now();
  const avoided = (host: string) => Number((avoidUntil.get(host) ?? 0) > now);
  let lastError: YahooError | null = null;
  for (const host of [...HOSTS].sort((a, b) => avoided(a) - avoided(b))) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    let response: Response;
    let text: string;
    try {
      response = await fetch(`https://${host}${path}`, { headers: HEADERS, cache: 'no-store', signal: AbortSignal.timeout(Math.min(TIMEOUT_MS, remaining)) });
      text = await response.text();
    } catch (error) {
      avoidUntil.set(host, Date.now() + AVOID_MS);
      lastError = new YahooError(`${host}: ${error instanceof Error ? error.message : String(error)}`, 0);
      continue;
    }
    if (response.ok) {
      try {
        return JSON.parse(text);
      } catch {
        lastError = new YahooError(`${host}: risposta non valida`, 0);
        continue;
      }
    }
    lastError = new YahooError(`${host} ${response.status}: ${text.slice(0, 120).trim()}`, response.status);
    // Simbolo inesistente: inutile provare l'altro host
    if (stopOn404 && response.status === 404) break;
  }
  throw lastError ?? new YahooError('Nessuna risposta da Yahoo', 0);
}

/** Scarica il JSON del grafico di un simbolo. */
export const fetchChart = (symbol: string, params: Record<string, string>, deadline = requestDeadline()) =>
  fetchJson(`/v8/finance/chart/${encodeURIComponent(symbol)}?${new URLSearchParams(params)}`, deadline, { stopOn404: true });

/** Ricerca di titoli per nome, ticker o ISIN. */
export const fetchSearch = (query: string, deadline = requestDeadline()) =>
  fetchJson(`/v1/finance/search?${new URLSearchParams({ q: query, quotesCount: '12', newsCount: '0', listsCount: '0', enableFuzzyQuery: 'false' })}`, deadline);

/** Esegue `fn` sugli elementi con al massimo `limit` operazioni contemporanee. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]);
      }
    }),
  );
  return results;
}

export const parseSymbols = (value: string | null, max: number) =>
  Array.from(new Set((value ?? '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean))).slice(0, max);
