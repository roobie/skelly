// Prototype of a single-process compile for TypeScript content twins (#2536).
// Usage, from the repository root: node tools/content/compile.mjs [--workers N] [--json]
//
// Every `<name>.content.ts` under the content source roots is evaluated in one process, so JSON modules several
// sources import, the built asset manifest above all, are parsed once and shared through the module cache. With
// `--workers N` the sources are shared out over N worker threads instead, each with its own module cache.
// Each output is checked against the tracked output of its Jsonnet sibling, `<name>.jsonnet`; nothing is written.
// A resolve hook records which file imported which, so each source's import closure, the inputs a compile cache
// would key on, comes from the same resolution the evaluation used.
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { REPOSITORY_ROOT, SOURCE_ROOTS } from '../jsonnet/index.mjs';
import { byCodePoint, sortKeys } from './canonical.mjs';

const TWIN_SUFFIX = '.content.ts';

/** @typedef {Map<string, Set<string>>} Edges */
/** @typedef {{ source: string; text: string; evaluateMs: number; serializeMs: number }} Result */

// Records every file-to-file import edge this thread resolves. A module resolves each of its imports once, when it
// is first linked, so the edges recorded across all evaluations form the whole graph even when modules are shared.
function recordImports() {
  /** @type {Edges} */
  const edges = new Map();
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      if (context.parentURL?.startsWith('file:') && resolved.url.startsWith('file:')) {
        addEdges(edges, fileURLToPath(context.parentURL), [fileURLToPath(resolved.url)]);
      }
      return resolved;
    },
  });
  return edges;
}

/** @param {Edges} edges @param {string} file */
function closureOf(edges, file) {
  const seen = new Set([file]);
  const pending = [file];
  while (pending.length > 0) {
    for (const next of edges.get(/** @type {string} */ (pending.pop())) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        pending.push(next);
      }
    }
  }
  return [...seen].map((path) => relative(REPOSITORY_ROOT, path)).sort(byCodePoint);
}

/** @param {Edges} edges @param {string} from @param {Iterable<string>} to */
function addEdges(edges, from, to) {
  const targets = edges.get(from) ?? new Set();
  edges.set(from, targets);
  for (const file of to) {
    targets.add(file);
  }
}

/** @param {string} source @returns {Promise<Result>} */
async function evaluate(source) {
  const t0 = performance.now();
  const { default: content } = await import(pathToFileURL(resolve(REPOSITORY_ROOT, source)).href);
  const t1 = performance.now();
  const text = JSON.stringify(sortKeys(content));
  const t2 = performance.now();
  return { source, text, evaluateMs: t1 - t0, serializeMs: t2 - t1 };
}

if (isMainThread) {
  const started = performance.now();
  const flags = process.argv.slice(2);
  const workerFlag = flags.indexOf('--workers');
  const workers = workerFlag === -1 ? 0 : Number(flags[workerFlag + 1]);
  const asJson = flags.includes('--json');

  const twins = SOURCE_ROOTS.flatMap((root) => findTwins(resolve(REPOSITORY_ROOT, root))).sort(byCodePoint);
  const outputs = new Map(
    JSON.parse(readFileSync(resolve(REPOSITORY_ROOT, 'tools/jsonnet/outputs.json'), 'utf8')).files.map(
      (/** @type {{ source: string; output: string }} */ file) => [file.source, file.output],
    ),
  );

  const evaluationStarted = performance.now();
  const { results, edges } = workers === 0 ? await inProcess(twins) : await inWorkers(twins, workers);
  const evaluationMs = performance.now() - evaluationStarted;

  let failed = false;
  const rows = results
    .sort((a, b) => byCodePoint(a.source, b.source))
    .map((result) => {
      const jsonnet = `${result.source.slice(0, -TWIN_SUFFIX.length)}.jsonnet`;
      const output = outputs.get(jsonnet);
      const expected =
        output && JSON.stringify(sortKeys(JSON.parse(readFileSync(resolve(REPOSITORY_ROOT, output), 'utf8'))));
      const equal = expected === result.text;
      if (!equal) {
        failed = true;
      }
      return {
        ...result,
        text: undefined,
        equal,
        closure: closureOf(edges, resolve(REPOSITORY_ROOT, result.source)).length,
      };
    });
  const report = {
    workers,
    sources: rows.length,
    evaluationMs,
    totalMs: performance.now() - started,
    sinceProcessStartMs: performance.now(),
    maxRssMB: process.resourceUsage().maxRSS / 1024,
    rows,
  };
  if (asJson) {
    console.log(JSON.stringify(report));
  } else {
    for (const row of rows) {
      console.log(
        `${row.equal ? 'ok  ' : 'DIFF'} ${row.evaluateMs.toFixed(1).padStart(8)} ms eval ${row.serializeMs.toFixed(1).padStart(6)} ms json ` +
          `${String(row.closure).padStart(4)} inputs  ${row.source}`,
      );
    }
    console.log(
      `${rows.length} sources, ${workers || 'no'} workers: evaluation ${evaluationMs.toFixed(0)} ms, ` +
        `whole run ${report.sinceProcessStartMs.toFixed(0)} ms since process start, peak RSS ${report.maxRssMB.toFixed(0)} MB`,
    );
  }
  process.exitCode = failed ? 1 : 0;
} else {
  const port = /** @type {import('node:worker_threads').MessagePort} */ (parentPort);
  const edges = recordImports();
  port.on('message', async (source) => {
    if (source === null) {
      port.postMessage({ edges: [...edges].map(([from, to]) => [from, [...to]]) });
      return;
    }
    port.postMessage({ result: await evaluate(source) });
  });
}

/** @param {string} directory @returns {string[]} */
function findTwins(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
      return [];
    }
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      return findTwins(path);
    }
    return entry.name.endsWith(TWIN_SUFFIX) ? [relative(REPOSITORY_ROOT, path)] : [];
  });
}

/** @param {string[]} twins */
async function inProcess(twins) {
  const edges = recordImports();
  /** @type {Result[]} */
  const results = [];
  for (const source of twins) {
    results.push(await evaluate(source));
  }
  return { results, edges };
}

// A queue shared by the workers: each takes the next source when it finishes one, so a slow source does not hold
// back sources assigned behind it.
/** @param {string[]} twins @param {number} count */
async function inWorkers(twins, count) {
  const queue = [...twins];
  /** @type {Result[]} */
  const results = [];
  /** @type {Edges} */
  const edges = new Map();
  const workers = Array.from({ length: Math.min(count, twins.length) }, () => drain(queue, results, edges));
  await Promise.all(workers);
  return { results, edges };
}

// One worker evaluates sources from the queue until it is empty, then hands back the import edges it recorded.
/** @param {string[]} queue @param {Result[]} results @param {Edges} edges @returns {Promise<void>} */
function drain(queue, results, edges) {
  return new Promise((done, fail) => {
    const worker = new Worker(fileURLToPath(import.meta.url));
    const next = () => worker.postMessage(queue.length > 0 ? queue.shift() : null);
    worker.on('message', (message) => {
      if (message.result) {
        results.push(message.result);
        next();
        return;
      }
      for (const [from, to] of message.edges) {
        addEdges(edges, from, to);
      }
      worker.terminate().then(() => done());
    });
    worker.on('error', fail);
    next();
  });
}
