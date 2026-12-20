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
 * `context`, such as a popup, under a numbered label.
 * @property {() => string} format
 */

const MAX_ENTRIES = 512;
// A request whose end event never comes, as across a navigation, would otherwise stay forever; the oldest goes first.
const MAX_PENDING_URLS = 1024;

/** @returns {PageTransportLog} */
export const createPageTransportLog = () => {
  /** @type {Entry[]} */
  const entries = [];
  let evictedUrls = 0;
  /**
   * @param {string} page
   * @param {string} event
   * @param {Detail} [detail]
   */
  const record = (page, event, detail = {}) => {
    entries.push({ at: Date.now(), page, event, ...detail });
    if (entries.length > MAX_ENTRIES) {
      entries.shift();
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
    page.on('requestfailed', (request) =>
      record(label, 'request-failed', {
        url: request.url(),
        type: request.resourceType(),
        failure: request.failure()?.errorText,
      }),
    );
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
    cdp.on('Network.loadingFailed', ({ requestId, type, errorText, canceled, blockedReason }) =>
      record(label, 'loading-failed', { url: forget(requestId), type, errorText, canceled, blockedReason }),
    );
    cdp.on('Network.webSocketCreated', ({ requestId, url }) => remember(requestId, url));
    cdp.on('Network.webSocketHandshakeResponseReceived', ({ requestId, response }) =>
      record(label, 'websocket-open', { url: urls.get(requestId), status: response.status }),
    );
    cdp.on('Network.webSocketClosed', ({ requestId }) => forget(requestId));
    await Promise.all([cdp.send('Page.enable'), cdp.send('Network.enable')]);
  };

  /** @type {PageTransportLog['watchOpenedPages']} */
  const watchOpenedPages = (prefix, context) => {
    let opened = 0;
    context.on('page', (page) => {
      opened += 1;
      const label = `${prefix} ${opened}`;
      // A page can close before its session opens; that is evidence too, never a failure of the stage.
      context
        .newCDPSession(page)
        .then((cdp) => watchPage(label, page, cdp))
        .catch((error) => record(label, 'watch-failed', { failure: String(error) }));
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

  return { watchPage, watchOpenedPages, format };
};
