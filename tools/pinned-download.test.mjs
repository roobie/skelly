import assert from 'node:assert/strict';
import test from 'node:test';
import { download } from './pinned-download.mjs';

const STATUS_504 = /fixture download failed: .*\(504 status 504\)/;
const STATUS_404 = /404/;
const URL = 'https://example.invalid/archive.tar.gz';

/** @param {number} status @param {Record<string, string>} [headers] */
const failure = (status, headers = {}) => new Response('', { status, statusText: `status ${status}`, headers });
const success = () => new Response('payload');

/**
 * A fetcher that answers each call with the next outcome (a Response, or an Error to throw) and counts calls.
 * @param {(Response | Error)[]} outcomes
 */
function scripted(...outcomes) {
  const calls = { count: 0 };
  const fetchImpl = () => {
    const outcome = /** @type {Response | Error} */ (outcomes[Math.min(calls.count, outcomes.length - 1)]);
    calls.count += 1;
    if (outcome instanceof Error) {
      return Promise.reject(outcome);
    }
    return Promise.resolve(outcome);
  };
  return { calls, fetchImpl };
}

/** @param {(Response | Error)[]} outcomes */
function harness(...outcomes) {
  /** @type {number[]} */
  const waits = [];
  const { calls, fetchImpl } = scripted(...outcomes);
  const options = { fetchImpl, sleep: (/** @type {number} */ ms) => Promise.resolve(waits.push(ms)), random: () => 0 };
  return { calls, waits, options };
}

test('a 502 is retried until the host recovers', async () => {
  const { calls, waits, options } = harness(failure(502), success());
  const bytes = await download(URL, 'fixture', options);
  assert.equal(bytes.toString(), 'payload');
  assert.equal(calls.count, 2);
  assert.equal(waits.length, 1);
});

test('a network error is retried like a server error', async () => {
  const { calls, options } = harness(new TypeError('fetch failed'), success());
  await download(URL, 'fixture', options);
  assert.equal(calls.count, 2);
});

test('a persistent 5xx gives up with the last status, backing off between attempts', async () => {
  const { calls, waits, options } = harness(failure(503), failure(503), failure(503), failure(503), failure(504));
  await assert.rejects(download(URL, 'fixture', options), STATUS_504);
  assert.equal(calls.count, 5);
  assert.deepEqual(
    waits,
    [...waits].sort((a, b) => a - b),
  );
  assert.equal(new Set(waits).size, waits.length);
});

test('a 404 fails at once without a retry', async () => {
  const { calls, waits, options } = harness(failure(404), success());
  await assert.rejects(download(URL, 'fixture', options), STATUS_404);
  assert.equal(calls.count, 1);
  assert.equal(waits.length, 0);
});

test('a 429 waits for Retry-After, bounded', async () => {
  const { waits, options } = harness(
    failure(429, { 'retry-after': '3' }),
    failure(429, { 'retry-after': '86400' }),
    success(),
  );
  await download(URL, 'fixture', options);
  assert.equal(waits[0], 3000);
  assert.ok((waits[1] ?? Number.POSITIVE_INFINITY) <= 30_000);
});

test('a body stream that errors mid-read is retried', async () => {
  const broken = new Response(
    new ReadableStream({
      pull(controller) {
        controller.error(new TypeError('terminated'));
      },
    }),
  );
  const { calls, options } = harness(broken, success());
  await download(URL, 'fixture', options);
  assert.equal(calls.count, 2);
});

test('a final network error is kept as the cause', async () => {
  const reset = new TypeError('fetch failed');
  const { options } = harness(reset);
  await assert.rejects(download(URL, 'fixture', options), (error) => error instanceof Error && error.cause === reset);
});

test('each attempt carries an abort signal so a stall cannot outlast its timeout', async () => {
  /** @type {AbortSignal | undefined} */
  let signal;
  await download(URL, 'fixture', {
    fetchImpl: (_url, init) => {
      ({ signal } = init);
      return Promise.resolve(success());
    },
  });
  assert.ok(signal instanceof AbortSignal);
});
