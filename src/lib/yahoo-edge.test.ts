import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const hostOf = (call: unknown[]) => new URL(String(call[0])).host.slice(0, 6);

describe('richieste a Yahoo', () => {
  const fetchMock = vi.fn();
  let edge: typeof import('./yahoo-edge');

  beforeEach(async () => {
    vi.resetModules();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    edge = await import('./yahoo-edge');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('prova il secondo host se il primo non è raggiungibile', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(ok({ a: 1 }));
    expect(await edge.fetchChart('ISP.MI', {})).toEqual({ a: 1 });
    expect(fetchMock.mock.calls.map(hostOf)).toEqual(['query1', 'query2']);
  });

  it('prova il secondo host se il primo risponde con una pagina che non è JSON', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>', { status: 200 })).mockResolvedValueOnce(ok({ quotes: [] }));
    expect(await edge.fetchSearch('eni')).toEqual({ quotes: [] });
  });

  it('non insiste sui simboli inesistenti', async () => {
    fetchMock.mockResolvedValue(new Response('no', { status: 404 }));
    await expect(edge.fetchChart('XXX', {})).rejects.toMatchObject({ name: 'YahooError', status: 404 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('se nessun host risponde dà un errore temporaneo, non un 404', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    await expect(edge.fetchChart('ISP.MI', {})).rejects.toMatchObject({ name: 'YahooError', status: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('ogni tentativo ha un tempo massimo', async () => {
    fetchMock.mockResolvedValue(ok({}));
    await edge.fetchChart('ISP.MI', {});
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('scaduto il tempo della richiesta non fa altri tentativi', async () => {
    await expect(edge.fetchChart('ISP.MI', {}, Date.now() - 1)).rejects.toMatchObject({ name: 'YahooError', status: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("dopo un host irraggiungibile parte dall'altro", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed')).mockImplementation(async () => ok({}));
    await edge.fetchChart('A', {});
    await edge.fetchChart('B', {});
    expect(fetchMock.mock.calls.map(hostOf)).toEqual(['query1', 'query2', 'query2']);
  });
});
