// Failure-only page transport log; the reason is in `docs/browser-ci.md`, "Failure-only stage evidence".
/**
 * @import { CDPSession, Page } from 'playwright'
 */
/**
 * @typedef {Record<string, string | boolean | undefined>} Detail
 * @typedef {{ at: number, page: string, event: string, [detail: string]: unknown }} Entry
 * @typedef {object} PageTransportLog
 * @property {(label: string, page: Page, cdp?: CDPSession) => Promise<void>} watchPage `cdp`, a session on `page`,
 * adds what only the protocol reports: why a navigation started and whether a failed load was cancelled.
 * @property {() => string} format
 */

const MAX_ENTRIES = 512;

/** @returns {PageTransportLog} */
export const createPageTransportLog = () => {
  /** @type {Entry[]} */
  const entries = [];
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
    page.on('websocket', (socket) => {
      const url = socket.url();
      record(label, 'websocket-open', { url });
      socket.on('socketerror', (error) => record(label, 'websocket-error', { url, failure: error }));
      socket.on('close', () => record(label, 'websocket-close', { url }));
    });
    if (!cdp) {
      return;
    }
    /** @type {Map<string, string>} */
    const urls = new Map();
    cdp.on('Page.frameRequestedNavigation', ({ frameId, reason, disposition, url }) =>
      record(label, 'navigation-requested', { frameId, reason, disposition, url }),
    );
    cdp.on('Page.frameStartedNavigating', ({ frameId, navigationType, url }) =>
      record(label, 'navigation-started', { frameId, navigationType, url }),
    );
    cdp.on('Network.requestWillBeSent', ({ requestId, request }) => urls.set(requestId, request.url));
    cdp.on('Network.loadingFinished', ({ requestId }) => urls.delete(requestId));
    cdp.on('Network.loadingFailed', ({ requestId, type, errorText, canceled, blockedReason }) => {
      record(label, 'loading-failed', { url: urls.get(requestId), type, errorText, canceled, blockedReason });
      urls.delete(requestId);
    });
    await Promise.all([cdp.send('Page.enable'), cdp.send('Network.enable')]);
  };

  const format = () =>
    entries
      .map((entry) => `PAGE_TRANSPORT ${JSON.stringify({ ...entry, at: new Date(entry.at).toISOString() })}\n`)
      .join('');

  return { watchPage, format };
};
