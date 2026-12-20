import { EventEmitter } from 'node:events';
import type { CDPSession, Page } from 'playwright';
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

  it('keeps a bounded number of requests whose end never comes, dropping the oldest', async () => {
    const { cdp, events, log } = await watched();
    const sent = 2000;
    for (let id = 0; id < sent; id += 1) {
      cdp.emit('Network.requestWillBeSent', { requestId: String(id), request: { url: `/${id}` } });
    }
    expect(log.format()).toContain('PAGE_TRANSPORT_EVICTED');
    cdp.emit('Network.loadingFailed', { requestId: '0', type: 'Script', errorText: 'x', canceled: true });
    cdp.emit('Network.loadingFailed', { requestId: String(sent - 1), type: 'Script', errorText: 'x', canceled: true });
    expect(events().map(({ url }) => url)).toEqual([undefined, `/${sent - 1}`]);
  });
});
