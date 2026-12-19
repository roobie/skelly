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
 *
 * A stall seen only on hardware we cannot reach must explain itself from one run, so an answered probe may start a
 * diagnosis that captures evidence. That diagnosis has its own deadline, and its failure or lateness is only noted:
 * the stall stays the error, and evidence recorded before a later step failed or ran late is still reported.
 * @template Stall
 * @param {object} wait
 * @param {() => Promise<unknown>} wait.frames Settles when enough frames were recorded.
 * @param {(error: unknown) => boolean} wait.isWaitTimeout True only for the browser driver's own wait timeout.
 * @param {() => Promise<Stall>} wait.probe Asks the page what it is doing.
 * @param {Promise<never>} wait.pageFailed Rejects with the first page error.
 * @param {number} wait.probeDeadlineMs
 * @param {(stall: Stall, record: (evidence: string) => void) => Promise<void> | undefined} [wait.diagnose] Captures
 *   evidence of an answered stall, recording each piece as it completes, or returns nothing when the stall needs none.
 * @param {number} [wait.diagnoseDeadlineMs]
 * @param {(stall: Stall | 'unanswered', cause: unknown, diagnosis: string[]) => Error} wait.report
 */
export async function waitForFrames({
  frames,
  isWaitTimeout,
  probe,
  pageFailed,
  probeDeadlineMs,
  diagnose,
  diagnoseDeadlineMs = 0,
  report,
}) {
  // The class of an error is judged only on the frames wait's own rejection: a page failure can arrive as the same
  // class, since the driver rebuilds page errors named TimeoutError as its own.
  const waited = Promise.resolve()
    .then(frames)
    .then(
      () => ({ timedOut: false, timeout: undefined }),
      (rejection) => {
        if (!isWaitTimeout(rejection)) {
          throw rejection;
        }
        return { timedOut: true, timeout: rejection };
      },
    );
  const { timedOut, timeout: error } = await Promise.race([waited, pageFailed]);
  if (!timedOut) {
    return;
  }
  const stall = /** @type {Stall | 'unanswered'} */ (
    await withDeadline(probe(), pageFailed, probeDeadlineMs, 'unanswered')
  );
  /** @type {string[]} */
  const evidence = [];
  const diagnosing = stall === 'unanswered' ? undefined : diagnose?.(stall, (found) => evidence.push(found));
  const ending =
    diagnosing &&
    (await withDeadline(
      diagnosing.then(
        () => undefined,
        (failure) => `diagnosis failed: ${failure instanceof Error ? failure.message : failure}`,
      ),
      pageFailed,
      diagnoseDeadlineMs,
      `diagnosis did not finish within ${diagnoseDeadlineMs} ms`,
    ));
  throw report(stall, error, ending ? [...evidence, ending] : [...evidence]);
}

/**
 * Runs every cleanup step, then fails as the run did. A run's own error carries its evidence, such as a stall
 * report naming its profile, so a cleanup failure joins it rather than replacing it; after a successful run, a
 * cleanup failure is the run's failure.
 * @param {{ error: unknown } | undefined} failed The run's own failure, if it failed.
 * @param {(() => Promise<unknown>)[]} cleanups
 */
export async function cleanUpAfter(failed, cleanups) {
  /** @type {unknown[]} */
  const failures = [];
  for (const cleanup of cleanups) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: a step may need the previous one done, as a trace before its page.
      await cleanup();
    } catch (failure) {
      failures.push(failure);
    }
  }
  if (failed && failures.length > 0) {
    const { error } = failed;
    throw new AggregateError(
      [error, ...failures],
      `${error instanceof Error ? error.message : String(error)} (cleanup also failed)`,
      { cause: error },
    );
  }
  if (failed) {
    throw failed.error;
  }
  if (failures.length > 0) {
    throw failures.length === 1 ? failures[0] : new AggregateError(failures, 'Cleanup failed');
  }
}

/**
 * Runs work, then its cleanup steps, failing as `cleanUpAfter` does.
 * @template Value
 * @param {() => Promise<Value>} work
 * @param {(() => Promise<unknown>)[]} cleanups
 * @returns {Promise<Value>}
 */
export async function withCleanup(work, cleanups) {
  /** @type {Value | undefined} */
  let value;
  /** @type {{ error: unknown } | undefined} */
  let failed;
  try {
    value = await work();
  } catch (error) {
    failed = { error };
  }
  await cleanUpAfter(failed, cleanups);
  return /** @type {Value} */ (value);
}

/**
 * @template Value, Late
 * @param {Promise<Value>} work
 * @param {Promise<never>} pageFailed
 * @param {number} deadlineMs
 * @param {Late} late
 * @returns {Promise<Value | Late>}
 */
async function withDeadline(work, pageFailed, deadlineMs, late) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  try {
    return await Promise.race([
      work,
      pageFailed,
      /** @type {Promise<Late>} */ (
        new Promise((done) => {
          timer = setTimeout(() => done(late), deadlineMs);
        })
      ),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
