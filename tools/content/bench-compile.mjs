// Compares compiling every TypeScript content twin with compiling their Jsonnet siblings (#2536).
// Usage, from the repository root: node tools/content/bench-compile.mjs [runs]
//
// Strategies, each timed as a whole cold run over the same sources:
// - go-jsonnet, one process per source, as many at once as cores: how the Jsonnet compile schedules evaluation.
// - go-jsonnet, one process importing every source: Jsonnet's own in-process import cache, the control for whether
//   sharing parsed JSON needs TypeScript at all.
// - Node, `tools/content/compile.mjs` in one process, and over worker threads.
// Formatting and writing outputs are left out of every strategy; the compile does them alike for either language.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';

const RUNS = Number(process.argv[2] ?? 5);
const CORES = availableParallelism();
const { version } = JSON.parse(readFileSync('tools/jsonnet/runtime.json', 'utf8'));
const JSONNET = resolve('tools/jsonnet/bin', version, 'jsonnet');

/** @type {{ rows: { source: string; equal: boolean }[] }} */
const listing = JSON.parse(
  execFileSync(process.execPath, ['tools/content/compile.mjs', '--json'], { encoding: 'utf8', maxBuffer: 1 << 28 }),
);
if (listing.rows.some((row) => !row.equal)) {
  throw new Error('a twin differs from its Jsonnet output; fix that first');
}
const TWIN_SUFFIX = /\.content\.ts$/;
const sources = listing.rows.map((row) => row.source.replace(TWIN_SUFFIX, '.jsonnet'));

/** @param {number[]} values */
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
/** @param {() => Promise<void>} run */
const timed = async (run) => {
  /** @type {number[]} */
  const times = [];
  for (let attempt = 0; attempt < RUNS; attempt++) {
    const t0 = performance.now();
    await run();
    times.push(performance.now() - t0);
  }
  return /** @type {number} */ (median(times));
};
/** @param {string} command @param {string[]} args @returns {Promise<void>} */
const quiet = (command, args) =>
  new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'inherit'] });
    child.on('exit', (code) => (code === 0 ? done() : fail(new Error(`${command} exited ${code}`))));
  });

// Every source on its own, one after another: what each costs alone.
/** @type {[string, number][]} */
const alone = [];
for (const source of sources) {
  alone.push([source, await timed(() => quiet(JSONNET, ['-J', '.', source]))]);
}

const perProcess = await timed(async () => {
  const queue = [...sources];
  await Promise.all(
    Array.from({ length: Math.min(CORES, queue.length) }, async () => {
      while (queue.length > 0) {
        await quiet(JSONNET, ['-J', '.', /** @type {string} */ (queue.shift())]);
      }
    }),
  );
});

const scratch = mkdtempSync(join(tmpdir(), 'content-bench-'));
const combined = join(scratch, 'all.jsonnet');
writeFileSync(
  combined,
  `{\n${sources.map((source, index) => `  s${index}: import ${JSON.stringify(source)},`).join('\n')}\n}\n`,
);
const oneJsonnet = await timed(() => quiet(JSONNET, ['-J', '.', combined]));
rmSync(scratch, { recursive: true });

/** @type {Map<number, number>} */
const node = new Map();
for (const workers of [0, 2, CORES]) {
  node.set(
    workers,
    await timed(() =>
      quiet(process.execPath, ['tools/content/compile.mjs', ...(workers ? ['--workers', String(workers)] : [])]),
    ),
  );
}

const sum = alone.reduce((total, [, ms]) => total + ms, 0);
console.log(`${sources.length} sources, ${CORES} cores, median of ${RUNS} cold runs\n`);
console.log('go-jsonnet, each source alone:');
for (const [source, ms] of alone) {
  console.log(`  ${ms.toFixed(0).padStart(6)} ms  ${source}`);
}
console.log(`  ${sum.toFixed(0).padStart(6)} ms  sum\n`);
/** @param {string} name @param {number | undefined} ms */
const line = (name, ms) => console.log(`${name.padEnd(46)} ${(ms ?? Number.NaN).toFixed(0).padStart(6)} ms`);
line(`go-jsonnet, a process per source, ${CORES} at once`, perProcess);
line('go-jsonnet, one process importing every source', oneJsonnet);
line('node + TS, one process', node.get(0));
line('node + TS, 2 worker threads', node.get(2));
line(`node + TS, ${CORES} worker threads`, node.get(CORES));
