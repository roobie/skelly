import { EventEmitter } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { BrowserContext, CDPSession, Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { createPageTransportLog } from './browser/pageTransportLog.mjs';

/** A page and its protocol session as plain emitters, so a case can send any event in any order. */
const watched = async () => {
  const page = Object.assign(new EventEmitter(), { mainFrame: () => undefined });
  const cdp = Object.assign(new EventEmitter(), { send: () => Promise.resolve() });
  const log = createPageTransportLog();
  await log.watchPage('stage', page as unknown as Page, cdp as unknown as CDPSession);
  const events = () =>
    log
      .format()
      .split('\n')
      .filter((line) => line.startsWith('PAGE_TRANSPORT '))
      .map((line) => JSON.parse(line.slice('PAGE_TRANSPORT '.length)) as { event: string; url?: string });
  return { page, cdp, log, events };
};

describe('page transport log', () => {
  // Playwright reports a socket before its handshake is answered, so only the protocol's response counts as open.
  it('records a refused socket as an attempt, never as open', async () => {
    const { page, cdp, events } = await watched();
    const url = 'ws://127.0.0.1:1/';
    cdp.emit('Network.webSocketCreated', { requestId: 'refused', url });
    page.emit('websocket', Object.assign(new EventEmitter(), { url: () => url }));
    expect(events().map(({ event }) => event)).toEqual(['websocket-attempt']);
    cdp.emit('Network.webSocketCreated', { requestId: 'answered', url });
    cdp.emit('Network.webSocketHandshakeResponseReceived', { requestId: 'answered', response: { status: 101 } });
    expect(events().at(-1)).toMatchObject({ event: 'websocket-open', url, status: 101 });
  });

  // A page the stage opens and navigates at once would lose its first navigation to a watch still starting.
  it('watches an opened page once, and settles whenWatched only once the browser acknowledges both enables', async () => {
    // Each session holds the acknowledgement of every command it is sent until the case gives it.
    const sessions: Map<string, () => void>[] = [];
    const context = Object.assign(new EventEmitter(), {
      newCDPSession: async () => {
        // A session opens a turn after it is asked for, as over the wire.
        await Promise.resolve();
        const pending = new Map<string, () => void>();
        sessions.push(pending);
        return Object.assign(new EventEmitter(), {
          send: (method: string) => new Promise<void>((acknowledge) => pending.set(method, acknowledge)),
        });
      },
    });
    const opened = () =>
      Object.assign(new EventEmitter(), { mainFrame: () => undefined, context: () => context }) as unknown as Page;
    const log = createPageTransportLog();
    log.watchOpenedPages('opened', context as unknown as BrowserContext);

    /** Settles whenWatched for a page only through both acknowledgements of its session, and in no other way. */
    const settlesOnlyOnAcknowledgement = async (watching: Promise<void>, session: number) => {
      let settled = false;
      void watching.then(() => {
        settled = true;
      });
      await nextTurn();
      const pending = sessions[session];
      expect([...(pending?.keys() ?? [])].sort()).toEqual(['Network.enable', 'Page.enable']);
      pending?.get('Page.enable')?.();
      await nextTurn();
      expect(settled).toBe(false);
      pending?.get('Network.enable')?.();
      await nextTurn();
      expect(settled).toBe(true);
    };

    // The context's event first, as Playwright sends it, then the stage's wait; and the reverse.
    const announced = opened();
    context.emit('page', announced);
    await settlesOnlyOnAcknowledgement(log.whenWatched(announced), 0);
    const awaitedFirst = opened();
    const ready = log.whenWatched(awaitedFirst);
    context.emit('page', awaitedFirst);
    await settlesOnlyOnAcknowledgement(ready, 1);
    expect(sessions).toHaveLength(2);
  });

  it('keeps a bounded number of requests whose end never comes, dropping the oldest', async () => {
    const { cdp, events, log } = await watched();
    const sent = 2000;
    for (let id = 0; id < sent; id += 1) {
      cdp.emit('Network.requestWillBeSent', { requestId: String(id), request: { url: `/${id}` } });
    }
    expect(log.format()).toContain('PAGE_TRANSPORT_EVICTED');
    cdp.emit('Network.loadingFailed', { requestId: '0', type: 'Script', errorText: 'x', canceled: false });
    cdp.emit('Network.loadingFailed', { requestId: String(sent - 1), type: 'Script', errorText: 'x', canceled: false });
    expect(events().map(({ url }) => url)).toEqual([undefined, `/${sent - 1}`]);
  });

  it('keeps what came before a flood of cancelled loads, and each load that failed otherwise', async () => {
    const { page, cdp, events } = await watched();
    page.emit('websocket', Object.assign(new EventEmitter(), { url: () => 'ws://stage/' }));
    cdp.emit('Page.frameRequestedNavigation', { reason: 'reload', url: '/' });
    const flood = 2000;
    for (let id = 0; id < flood; id += 1) {
      cdp.emit('Network.requestWillBeSent', { requestId: String(id), request: { url: `/${id}` } });
      cdp.emit('Network.loadingFailed', { requestId: String(id), type: 'Script', errorText: 'x', canceled: true });
    }
    cdp.emit('Network.requestWillBeSent', { requestId: 'broken', request: { url: '/broken' } });
    cdp.emit('Network.loadingFailed', { requestId: 'broken', type: 'Script', errorText: 'reset', canceled: false });
    // Playwright alone reports a worker's loads; its report of a cancelled load is already counted.
    const reported = (url: string, errorText: string) =>
      page.emit('requestfailed', { url: () => url, resourceType: () => 'script', failure: () => ({ errorText }) });
    reported('/worker.ts', 'net::ERR_FAILED');
    reported('/0', 'net::ERR_ABORTED');
    expect(events().map(({ event }) => event)).toEqual([
      'websocket-attempt',
      'navigation-requested',
      'loads-cancelled',
      'loading-failed',
      'request-failed',
    ]);
    expect(events().at(-1)?.url).toBe('/worker.ts');
    const burst = events()[2] as unknown as { count: number; urls: string[] };
    expect(burst.count).toBe(flood);
    expect(burst.urls[0]).toBe('/0');
    expect(burst.urls.length).toBeLessThan(flood);
  });
});
