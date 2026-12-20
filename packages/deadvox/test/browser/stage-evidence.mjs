// A stage's failure evidence must never replace the failure it reports; see `docs/browser-ci.md`,
// "Failure-only stage evidence".
import fs from 'node:fs';
import { inspect } from 'node:util';

/**
 * Writes `text` to stderr's file descriptor without throwing. The stream is bypassed: a stage may have replaced
 * `process.stderr.write`, and a broken pipe surfaces on the stream as a later `error` event that would end the process
 * before the stage's own failure is reported. A synchronous write fails only here, where the failure is dropped.
 * @param {string} text
 */
export const writeEvidence = (text) => {
  try {
    const bytes = Buffer.from(text);
    for (let written = 0, step = 1; written < bytes.length && step > 0; written += step) {
      step = fs.writeSync(2, bytes, written);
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
