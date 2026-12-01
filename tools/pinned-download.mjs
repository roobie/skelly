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
// 408 and 429 are the only client errors a later attempt can cure.
const RETRYABLE_CLIENT_STATUSES = new Set([408, 429]);

/** @typedef {(url: string) => Promise<Response>} Fetcher */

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
 * The bytes at `url`. Network errors, HTTP 5xx, 408 and 429 are retried with jittered exponential backoff, because one
 * transient hosting failure would otherwise fail a whole CI job; any other status fails at once. A digest mismatch is
 * checked by the caller after this returns, so corruption is never retried. `fetchImpl`, `sleep` and `random` are
 * injectable so tests need neither network nor wall-clock time.
 * @param {string} url
 * @param {string} label
 * @param {{ fetchImpl?: Fetcher, sleep?: (ms: number) => Promise<unknown>, random?: () => number }} [options]
 * @returns {Promise<Buffer>}
 */
export async function download(url, label, { fetchImpl = fetch, sleep = delay, random = Math.random } = {}) {
  const { host } = new URL(url);
  let lastFailure = 'no attempt made';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    let retryable = true;
    let serverWaitMs;
    let status = 'network error';
    try {
      // biome-ignore lint/performance/noAwaitInLoops: a retry waits for the attempt before it.
      const response = await fetchImpl(url);
      if (response.ok) {
        return Buffer.from(await response.arrayBuffer());
      }
      status = String(response.status);
      lastFailure = `${response.status} ${response.statusText}`.trim();
      retryable = response.status >= 500 || RETRYABLE_CLIENT_STATUSES.has(response.status);
      serverWaitMs = retryAfterMs(response);
    } catch (error) {
      lastFailure = error instanceof Error ? error.message : String(error);
    }
    if (!retryable || attempt === MAX_ATTEMPTS) {
      break;
    }
    const backoffMs = BASE_DELAY_MS * 2 ** (attempt - 1) * (1 + random() / 2);
    const waitMs = Math.min(serverWaitMs ?? backoffMs, MAX_RETRY_AFTER_MS);
    process.stderr.write(
      `${label} download from ${host} failed (${status}: ${lastFailure}), attempt ${attempt} of ${MAX_ATTEMPTS}; retrying in ${Math.round(waitMs)} ms\n`,
    );
    await sleep(waitMs);
  }
  throw new Error(`${label} download failed: ${url} (${lastFailure})`);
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
