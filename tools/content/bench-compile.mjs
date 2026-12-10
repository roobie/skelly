// Compares compiling every TypeScript content twin with compiling their Jsonnet siblings (#2536).
// Usage, from the repository root: node tools/content/bench-compile.mjs [runs]
//
// Strategies, each timed as a whole cold run over the same sources:
// - go-jsonnet, one process per source, as many at once as cores: how the Jsonnet compile schedules evaluation.
// - go-jsonnet, one process importing every source: Jsonnet's own in-process import cache, the control for whether
//   sharing parsed JSON needs TypeScript at all.
// - Node, `tools/content/compile.mjs` in one process, and over worker threads.
// Formatting and writing outputs are left out of every strategy; the compile does them alike for either language.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

const RUNS = Number(process.argv[2] ?? 5);
const CORES = availableParallelism();
const { version } = JSON.parse(readFileSync('tools/jsonnet/runtime.json', 'utf8'));
const JSONNET = resolve('tools/jsonnet/bin', version, 'jsonnet');

const listing = JSON.parse(execFileSync(process.execPath, ['tools/content/compile.mjs', '--json'], { maxBuffer: 1 << 28 }));
if (listing.rows.some((row) => !row.equal)) throw new Error('a twin differs from its Jsonnet output; fix that first');
const sources = listing.rows.map((row) => row.source.replace(/\.content\.ts$/, '.jsonnet'));

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const timed = async (run) => {
  const times = [];
  for (let attempt = 0; attempt < RUNS; attempt++) {
    const t0 = performance.now();
    await run();
    times.push(performance.now() - t0);
  }
  return median(times);
};
const quiet = (command, args) =>
  new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'inherit'] });
    child.on('exit', (code) => (code === 0 ? done() : fail(new Error(`${command} exited ${code}`))));
  });

// Every source on its own, one after another: what each costs alone.
const alone = [];
for (const source of sources) alone.push([source, await timed(() => quiet(JSONNET, ['-J', '.', source]))]);

const perProcess = await timed(async () => {
  const queue = [...sources];
  await Promise.all(Array.from({ length: Math.min(CORES, queue.length) }, async () => {
    while (queue.length > 0) await quiet(JSONNET, ['-J', '.', queue.shift()]);
  }));
});

const scratch = mkdtempSync(join(tmpdir(), 'content-bench-'));
const combined = join(scratch, 'all.jsonnet');
writeFileSync(combined, `{\n${sources.map((source, index) => `  s${index}: import ${JSON.stringify(source)},`).join('\n')}\n}\n`);
const oneJsonnet = await timed(() => quiet(JSONNET, ['-J', '.', combined]));
rmSync(scratch, { recursive: true });

const node = {};
for (const workers of [0, 2, CORES]) {
  node[workers] = await timed(() => quiet(process.execPath, ['tools/content/compile.mjs', ...(workers ? ['--workers', String(workers)] : [])]));
}

const sum = alone.reduce((total, [, ms]) => total + ms, 0);
console.log(`${sources.length} sources, ${CORES} cores, median of ${RUNS} cold runs\n`);
console.log('go-jsonnet, each source alone:');
for (const [source, ms] of alone) console.log(`  ${ms.toFixed(0).padStart(6)} ms  ${source}`);
console.log(`  ${sum.toFixed(0).padStart(6)} ms  sum\n`);
const line = (name, ms) => console.log(`${name.padEnd(46)} ${ms.toFixed(0).padStart(6)} ms`);
line(`go-jsonnet, a process per source, ${CORES} at once`, perProcess);
line('go-jsonnet, one process importing every source', oneJsonnet);
line('node + TS, one process', node[0]);
line('node + TS, 2 worker threads', node[2]);
line(`node + TS, ${CORES} worker threads`, node[CORES]);
