// A stage's failure evidence must never replace the failure it reports; see `docs/browser-ci.md`,
// "Failure-only stage evidence".
import fs from 'node:fs';
import process from 'node:process';
import { inspect } from 'node:util';

/**
 * Writes `text` to stderr without throwing. A stage may have replaced `process.stderr.write`, and the stream can fail,
 * so a failed write falls back to the file descriptor, and a failure there is dropped.
 * @param {string} text
 */
export const writeEvidence = (text) => {
  try {
    process.stderr.write(text);
  } catch {
    try {
      fs.writeSync(2, text);
    } catch {
      // Nowhere is left to write; the stage's own failure still propagates.
    }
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
