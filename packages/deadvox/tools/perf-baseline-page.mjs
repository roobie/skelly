/**
 * The page events the watch listens to; a Playwright page satisfies it.
 * @typedef {object} ErrorSource
 * @property {{
 *   (event: 'console', listener: (message: { type(): string; text(): string }) => void): unknown;
 *   (event: 'pageerror', listener: (error: Error) => void): unknown;
 * }} on
 */

/**
 * Console errors include shader failures that do not raise pageerror.
 * @param {ErrorSource} page
 * @param {(error: Error) => void} onError
 */
export function watchPageErrors(page, onError) {
  page.on('console', (message) => {
    if (message.type() === 'error') {
      onError(new Error(message.text()));
    }
  });
  page.on('pageerror', onError);
}

/**
 * Waits for frames, and when only that wait times out, asks the page why. A stalled renderer never answers, so the
 * probe has a deadline of its own here in Node; a page failure stays authoritative throughout.
 * @template Stall
 * @param {object} wait
 * @param {() => Promise<unknown>} wait.frames Settles when enough frames were recorded.
 * @param {(error: unknown) => boolean} wait.isWaitTimeout True only for the browser driver's own wait timeout.
 * @param {() => Promise<Stall>} wait.probe Asks the page what it is doing.
 * @param {Promise<never>} wait.pageFailed Rejects with the first page error.
 * @param {number} wait.probeDeadlineMs
 * @param {(stall: Stall | 'unanswered', cause: unknown) => Error} wait.report
 */
export async function waitForFrames({ frames, isWaitTimeout, probe, pageFailed, probeDeadlineMs, report }) {
  try {
    await Promise.race([frames(), pageFailed]);
  } catch (error) {
    if (!isWaitTimeout(error)) {
      throw error;
    }
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    try {
      const stall = await Promise.race([
        probe(),
        pageFailed,
        new Promise((done) => {
          timer = setTimeout(() => done('unanswered'), probeDeadlineMs);
        }),
      ]);
      throw report(/** @type {Stall | 'unanswered'} */ (stall), error);
    } finally {
      clearTimeout(timer);
    }
  }
}
