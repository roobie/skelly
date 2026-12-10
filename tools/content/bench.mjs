// Compares evaluating a Jsonnet content source with the pinned go-jsonnet against evaluating its TypeScript twin with
// Node.
// Usage, from the repository root: node tools/content/bench.mjs <source.jsonnet> <twin.ts> [runs]
// The outputs must be equal before any timing counts. It reports wall time and peak RSS per whole process, and the
// time to re-evaluate the twin inside one running process, which is what a long-lived compiler would pay.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { sortKeys } from './canonical.mjs';

const [source, twin, runsArgument = '10'] = process.argv.slice(2);
if (!(source && twin)) {
  throw new Error('usage: node tools/content/bench.mjs <source.jsonnet> <twin.ts> [runs]');
}
const RUNS = Number(runsArgument);
const { version } = JSON.parse(readFileSync('tools/jsonnet/runtime.json', 'utf8'));
const JSONNET = resolve('tools/jsonnet/bin', version, 'jsonnet');
const BUFFER = 1 << 28;

/** @param {number[]} values */
const stats = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (/** @type {number} */ index) => /** @type {number} */ (sorted.at(index));
  return { median: at(Math.floor(sorted.length / 2)), min: at(0), max: at(-1) };
};
/** @param {{ median: number; min: number; max: number }} stat */
const format = ({ median, min, max }) =>
  `median ${median.toFixed(1)} ms (min ${min.toFixed(1)}, max ${max.toFixed(1)})`;

// GNU time is not installed everywhere, so a Python wrapper times the child and reads its peak RSS (kB on Linux) from
// the children's rusage; the wrapper's own start-up stays outside the timing.
const MEASURE = `
import resource, subprocess, sys, time
t0 = time.perf_counter()
r = subprocess.run(sys.argv[1:], stdout=subprocess.DEVNULL)
t1 = time.perf_counter()
print((t1 - t0) * 1000, resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss, r.returncode)
`;
/** @param {string} command @param {string[]} args */
function processRuns(command, args) {
  /** @type {number[]} */
  const times = [];
  /** @type {number[]} */
  const rss = [];
  for (let run = 0; run < RUNS; run++) {
    const result = spawnSync('python3', ['-c', MEASURE, command, ...args], { encoding: 'utf8' });
    const [ms, kb, code] = result.stdout.trim().split(' ').map(Number);
    if (result.status !== 0 || code !== 0 || ms === undefined || kb === undefined) {
      throw new Error(`${command} failed: ${result.stderr}`);
    }
    times.push(ms);
    rss.push(kb / 1024);
  }
  return { time: stats(times), rssMB: stats(rss).median };
}

/** @param {string} text */
const canonical = (text) => JSON.stringify(sortKeys(JSON.parse(text)));
const expected = canonical(execFileSync(JSONNET, ['-J', '.', source], { maxBuffer: BUFFER }).toString());
const actual = canonical(
  execFileSync(process.execPath, ['tools/content/eval.mjs', twin], { maxBuffer: BUFFER }).toString(),
);
console.log(`outputs equal: ${expected === actual} (${expected.length} bytes canonical)`);
if (expected !== actual) {
  process.exit(1);
}

const results = {
  'node start-up (node -e 0)': processRuns(process.execPath, ['-e', '0']),
  'go-jsonnet, one process': processRuns(JSONNET, ['-J', '.', source]),
  'node + TS, one process': processRuns(process.execPath, ['tools/content/eval.mjs', twin]),
};
for (const [name, result] of Object.entries(results)) {
  console.log(`${name.padEnd(28)} ${format(result.time)}, peak RSS ${result.rssMB.toFixed(0)} MB`);
}

// Re-importing needs fresh module URLs. Hooks run off the main thread, so the generation travels in the importer's
// URL: each .ts module inherits its parent's query, and every module of the twin's closure evaluates again.
const inProcess = `
import { register } from 'node:module';
import { performance } from 'node:perf_hooks';
register('data:text/javascript,' + encodeURIComponent(\`
  export async function resolve(specifier, context, next) {
    const resolved = await next(specifier, context);
    const generation = context.parentURL && new URL(context.parentURL).search;
    if (generation && resolved.url.startsWith('file:') && resolved.url.endsWith('.ts')) return { ...resolved, url: resolved.url + generation };
    return resolved;
  }\`));
const url = ${JSON.stringify(pathToFileURL(resolve(twin)).href)};
const evaluate = [];
const stringify = [];
for (let generation = 0; generation < ${RUNS + 3}; generation++) {
  const t0 = performance.now();
  const module = await import(url + '?g=' + generation);
  const t1 = performance.now();
  JSON.stringify(module.default);
  const t2 = performance.now();
  if (generation >= 3) { evaluate.push(t1 - t0); stringify.push(t2 - t1); }
}
console.log(JSON.stringify({ evaluate, stringify }));
`;
const child = spawnSync(process.execPath, ['--input-type=module', '-e', inProcess], { encoding: 'utf8' });
if (child.status !== 0) {
  throw new Error(`in-process run failed: ${child.stderr}`);
}
const { evaluate, stringify } = JSON.parse(child.stdout.trim().split('\n').at(-1) ?? '');
console.log(
  `${'node + TS, warm in-process'.padEnd(28)} evaluate ${format(stats(evaluate))}; stringify ${format(stats(stringify))}`,
);
