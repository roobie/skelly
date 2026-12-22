// A stage's failure evidence must never replace the failure it reports; see `docs/browser-ci.md`,
// "Failure-only stage evidence".
import fs from 'node:fs';
import { inspect } from 'node:util';

const PIPE_WAIT_MS = 10;
// Per call, so a reader that has stopped for good delays a failing stage by seconds at most.
const MAX_PIPE_WAITS = 500;

/**
 * Writes `text` to stderr's file descriptor without throwing. The stream is bypassed: a stage may have replaced
 * `process.stderr.write`, and a broken pipe surfaces on the stream as a later `error` event that would end the process
 * before the stage's own failure is reported. A synchronous write fails only here. The descriptor may be a pipe that
 * refuses a write while it is full, so that one failure is waited out, up to a bound; any other drops the rest.
 * @param {string} text
 */
export const writeEvidence = (text) => {
  try {
    const bytes = Buffer.from(text);
    let waits = 0;
    let written = 0;
    while (written < bytes.length) {
      try {
        const step = fs.writeSync(2, bytes, written);
        if (step <= 0) {
          break;
        }
        written += step;
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EAGAIN' || waits >= MAX_PIPE_WAITS) {
          break;
        }
        waits += 1;
        // The reader is another process, so blocking this one lets it drain the pipe.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, PIPE_WAIT_MS);
      }
    }
  } catch {
    // Nowhere is left to write; the stage's own failure still propagates.
  }
};

/**
 * A description of a thrown value that never throws itself.
 * @param {unknown} error
 */
export const describeError = (error) => {
  try {
    return inspect(error, { depth: 5 });
  } catch {
    return 'an error that cannot be described';
  }
};

/**
 * Runs each evidence producer on its own, so one that throws cannot keep the others from writing theirs.
 * @param {[name: string, produce: () => void][]} producers
 */
export const collectEvidence = (producers) => {
  for (const [name, produce] of producers) {
    try {
      produce();
    } catch (error) {
      writeEvidence(`STAGE_EVIDENCE_FAILURE ${name}: ${describeError(error)}\n`);
    }
  }
};
