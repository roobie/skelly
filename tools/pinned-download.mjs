// Downloads pinned by SHA-256: setup fetches third-party and release bytes that every clone and CI must agree on.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';

const MAX_ATTEMPTS = 5;
const BASE_DELAY_MS = 2000;
const MAX_RETRY_AFTER_MS = 30_000;
// Under undici's own 300 s, so one stalled attempt cannot eat a setup step's whole budget.
const ATTEMPT_TIMEOUT_MS = 60_000;
// 408 and 429 are the only client errors a later attempt can cure.
const RETRYABLE_CLIENT_STATUSES = new Set([408, 429]);

/** @typedef {(url: string, init: { signal: AbortSignal }) => Promise<Response>} Fetcher */

/**
 * @param {Buffer} bytes
 * @param {string} expectedHash
 * @param {string} label
 */
export function verifySha256(bytes, expectedHash, label) {
  const actualHash = createHash('sha256').update(bytes).digest('hex');
  if (actualHash !== expectedHash) {
    throw new Error(`${label} SHA-256 mismatch: expected ${expectedHash}, received ${actualHash}`);
  }
}

/**
 * @param {Response} response
 * @returns {number | undefined} the server's requested wait in ms, when it sent a usable `Retry-After` in seconds
 */
function retryAfterMs(response) {
  const header = response.headers?.get('retry-after');
  const seconds = header ? Number(header) : Number.NaN;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

/**
 * @typedef {{ bytes: Buffer, failure?: undefined }
 *   | { bytes?: undefined, failure: string, retryable: boolean, serverWaitMs?: number | undefined, error?: unknown }} Attempt
 */

/**
 * One fetch and body read. A thrown error (network failure, stalled body, abort on timeout) is always transient.
 * @param {string} url
 * @param {Fetcher} fetchImpl
 * @param {number} timeoutMs
 * @returns {Promise<Attempt>}
 */
async function attemptOnce(url, fetchImpl, timeoutMs) {
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (response.ok) {
      return { bytes: Buffer.from(await response.arrayBuffer()) };
    }
    const retryable = response.status >= 500 || RETRYABLE_CLIENT_STATUSES.has(response.status);
    if (retryable) {
      await response.body?.cancel();
    }
    return {
      failure: `${response.status} ${response.statusText}`.trim(),
      retryable,
      serverWaitMs: retryAfterMs(response),
    };
  } catch (error) {
    return { failure: error instanceof Error ? error.message : String(error), retryable: true, error };
  }
}

/**
 * The bytes at `url`. Network errors, HTTP 5xx, 408 and 429 are retried with jittered exponential backoff, because one
 * transient hosting failure would otherwise fail a whole CI job; any other status fails at once. A digest mismatch is
 * verified once by each caller after this returns, which is why corruption is never retried. Each attempt, body read
 * included, is aborted after `attemptTimeoutMs` and counts as transient. `fetchImpl`, `sleep`, `random` and the
 * timeout are injectable so tests need neither network nor wall-clock time. `Retry-After` is read in seconds only,
 * the form GitHub sends.
 * @param {string} url
 * @param {string} label
 * @param {{
 *   fetchImpl?: Fetcher,
 *   sleep?: (ms: number) => Promise<unknown>,
 *   random?: () => number,
 *   attemptTimeoutMs?: number,
 * }} [options]
 * @returns {Promise<Buffer>}
 */
export async function download(
  url,
  label,
  { fetchImpl = fetch, sleep = delay, random = Math.random, attemptTimeoutMs = ATTEMPT_TIMEOUT_MS } = {},
) {
  const { host } = new URL(url);
  /** @type {Extract<Attempt, { bytes?: undefined }>} */
  let failed = { failure: 'no attempt made', retryable: false };
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: a retry waits for the attempt before it.
    const result = await attemptOnce(url, fetchImpl, attemptTimeoutMs);
    if (result.bytes) {
      return result.bytes;
    }
    failed = result;
    if (!result.retryable || attempt === MAX_ATTEMPTS) {
      break;
    }
    const backoffMs = BASE_DELAY_MS * 2 ** (attempt - 1) * (1 + random() / 2);
    const waitMs = Math.min(result.serverWaitMs ?? backoffMs, MAX_RETRY_AFTER_MS);
    process.stderr.write(
      `${label} download from ${host} failed (${result.failure}), attempt ${attempt} of ${MAX_ATTEMPTS}; retrying in ${Math.round(waitMs)} ms\n`,
    );
    await sleep(waitMs);
  }
  throw new Error(
    `${label} download failed: ${url} (${failed.failure})`,
    failed.error ? { cause: failed.error } : undefined,
  );
}

/** Unpacks a verified `.tar.gz` (only `members`, when given) into a new temporary directory the caller removes.
 * @param {Buffer} archive
 * @param {string[]} [members]
 */
export function extractTarGz(archive, members = []) {
  const directory = mkdtempSync(join(tmpdir(), 'skelly-pinned-'));
  const archivePath = join(directory, 'archive.tar.gz');
  const unpacked = join(directory, 'unpacked');
  writeFileSync(archivePath, archive);
  mkdirSync(unpacked);
  try {
    execFileSync('tar', ['-xzf', archivePath, '-C', unpacked, ...members], { stdio: 'inherit' });
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  rmSync(archivePath);
  return { directory, unpacked };
}
