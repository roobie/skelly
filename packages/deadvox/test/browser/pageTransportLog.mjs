// Failure-only page transport log; the reason is in `docs/browser-ci.md`, "Failure-only stage evidence".
/**
 * @import { BrowserContext, CDPSession, Page } from 'playwright'
 */
/**
 * @typedef {Record<string, string | number | boolean | undefined>} Detail
 * @typedef {{ at: number, page: string, event: string, [detail: string]: unknown }} Entry
 * @typedef {object} PageTransportLog
 * @property {(label: string, page: Page, cdp: CDPSession) => Promise<void>} watchPage `cdp`, a session on `page`,
 * adds what only the protocol reports: why a navigation started, whether a socket's handshake was answered and
 * whether a failed load was cancelled.
 * @property {(prefix: string, context: BrowserContext) => void} watchOpenedPages Watches each page later opened in
 * `context`, such as a popup, under a numbered label. The watch starts with the context's `page` event, so a page the
 * stage navigates itself is awaited through `whenWatched` before its first navigation.
 * @property {(page: Page) => Promise<void>} whenWatched Settles once a page opened in a context given to
 * `watchOpenedPages` is watched, starting the watch if the context's `page` event has not yet done so.
 * @property {() => string} format
 */

const MAX_ENTRIES = 512;
// A request whose end event never comes, as across a navigation, would otherwise stay forever; the oldest goes first.
const MAX_PENDING_URLS = 1024;
const MAX_BURST_URLS = 3;

/** @returns {PageTransportLog} */
export const createPageTransportLog = () => {
  /** @type {Entry[]} */
  const entries = [];
  let evictedUrls = 0;
  /** @param {Entry} entry */
  const keep = (entry) => {
    entries.push(entry);
    if (entries.length > MAX_ENTRIES) {
      entries.shift();
    }
  };
  /**
   * @param {string} page
   * @param {string} event
   * @param {Detail} [detail]
   */
  const record = (page, event, detail = {}) => keep({ at: Date.now(), page, event, ...detail });
  /** @type {(Entry & { count: number, urls: string[] }) | undefined} */
  let burst;
  // A reload or navigation cancels every load under way, hundreds at once, which as one entry each would push out the
  // events that led to it.
  /**
   * @param {string} page
   * @param {string | undefined} url
   */
  const recordCancelledLoad = (page, url) => {
    if (burst === undefined || burst !== entries.at(-1) || burst.page !== page) {
      burst = { at: Date.now(), page, event: 'loads-cancelled', count: 0, urls: [] };
      keep(burst);
    }
    burst.count += 1;
    if (url !== undefined && burst.urls.length < MAX_BURST_URLS) {
      burst.urls.push(url);
    }
  };

  /** @type {PageTransportLog['watchPage']} */
  const watchPage = async (label, page, cdp) => {
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        record(label, 'navigated', { url: frame.url() });
      }
    });
    page.on('domcontentloaded', () => record(label, 'domcontentloaded'));
    page.on('load', () => record(label, 'load'));
    // Only Playwright reports the loads of the page's workers, which the protocol session below does not see. The
    // cancelled ones are left to that session's counted entry.
    page.on('requestfailed', (request) => {
      const failure = request.failure()?.errorText;
      if (failure !== 'net::ERR_ABORTED') {
        record(label, 'request-failed', { url: request.url(), type: request.resourceType(), failure });
      }
    });
    // Playwright reports a socket when its handshake is sent, before the server answers; the protocol's handshake
    // response below is what shows it opened.
    page.on('websocket', (socket) => {
      const url = socket.url();
      record(label, 'websocket-attempt', { url });
      socket.on('socketerror', (error) => record(label, 'websocket-error', { url, failure: error }));
      socket.on('close', () => record(label, 'websocket-close', { url }));
    });
    /** @type {Map<string, string>} */
    const urls = new Map();
    /**
     * @param {string} requestId
     * @param {string} url
     */
    const remember = (requestId, url) => {
      urls.set(requestId, url);
      if (urls.size > MAX_PENDING_URLS) {
        const [oldest] = urls.keys();
        if (oldest !== undefined) {
          urls.delete(oldest);
          evictedUrls += 1;
        }
      }
    };
    /** @param {string} requestId */
    const forget = (requestId) => {
      const url = urls.get(requestId);
      urls.delete(requestId);
      return url;
    };
    cdp.on('Page.frameRequestedNavigation', ({ frameId, reason, disposition, url }) =>
      record(label, 'navigation-requested', { frameId, reason, disposition, url }),
    );
    cdp.on('Page.frameStartedNavigating', ({ frameId, navigationType, url }) =>
      record(label, 'navigation-started', { frameId, navigationType, url }),
    );
    cdp.on('Network.requestWillBeSent', ({ requestId, request }) => remember(requestId, request.url));
    cdp.on('Network.loadingFinished', ({ requestId }) => forget(requestId));
    cdp.on('Network.loadingFailed', ({ requestId, type, errorText, canceled, blockedReason }) => {
      const url = forget(requestId);
      if (canceled) {
        recordCancelledLoad(label, url);
      } else {
        record(label, 'loading-failed', { url, type, errorText, blockedReason });
      }
    });
    cdp.on('Network.webSocketCreated', ({ requestId, url }) => remember(requestId, url));
    cdp.on('Network.webSocketHandshakeResponseReceived', ({ requestId, response }) =>
      record(label, 'websocket-open', { url: urls.get(requestId), status: response.status }),
    );
    cdp.on('Network.webSocketClosed', ({ requestId }) => forget(requestId));
    await Promise.all([cdp.send('Page.enable'), cdp.send('Network.enable')]);
  };

  /** @type {WeakMap<BrowserContext, { prefix: string, opened: number }>} */
  const watchedContexts = new WeakMap();
  /** @type {WeakMap<Page, Promise<void>>} */
  const openedWatches = new WeakMap();

  /** @type {PageTransportLog['whenWatched']} */
  const whenWatched = (page) => {
    const started = openedWatches.get(page);
    if (started !== undefined) {
      return started;
    }
    const context = page.context();
    const counter = watchedContexts.get(context);
    if (counter === undefined) {
      throw new Error('whenWatched needs a page of a context given to watchOpenedPages');
    }
    counter.opened += 1;
    const label = `${counter.prefix} ${counter.opened}`;
    // A page can close before its session opens; that is evidence too, never a failure of the stage.
    const watching = context
      .newCDPSession(page)
      .then((cdp) => watchPage(label, page, cdp))
      .catch((error) => record(label, 'watch-failed', { failure: String(error) }));
    openedWatches.set(page, watching);
    return watching;
  };

  /** @type {PageTransportLog['watchOpenedPages']} */
  const watchOpenedPages = (prefix, context) => {
    watchedContexts.set(context, { prefix, opened: 0 });
    context.on('page', (page) => {
      void whenWatched(page);
    });
  };

  const format = () =>
    [
      ...entries.map(
        (entry) => `PAGE_TRANSPORT ${JSON.stringify({ ...entry, at: new Date(entry.at).toISOString() })}\n`,
      ),
      ...(evictedUrls > 0
        ? [`PAGE_TRANSPORT_EVICTED ${evictedUrls} pending request URLs dropped, oldest first, before any end event\n`]
        : []),
    ].join('');

  return { watchPage, watchOpenedPages, whenWatched, format };
};
