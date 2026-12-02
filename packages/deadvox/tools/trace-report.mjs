import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { embeddedSources, parseTrace, reportTrace } from './trace-profile.mjs';

/** @typedef {ReturnType<typeof reportTrace>} Report */

const USAGE = `node packages/deadvox/tools/trace-report.mjs <trace.json[.gz]>
  --from <ms> --until <ms>   only frames in this window, from the first frame after profiler start-up
  --json <file>              save the report, to compare a later trace against
  --baseline <file>          show a saved report beside this one
  --sources <directory>      write the scripts the trace carries`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    from: { type: 'string' },
    until: { type: 'string' },
    json: { type: 'string' },
    baseline: { type: 'string' },
    sources: { type: 'string' },
  },
});

/** @param {string | undefined} text */
function milliseconds(text) {
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`Not a time in milliseconds: ${text}`);
  }
  return value;
}

/** @param {number | undefined} value */
const fixed = (value) => (value === undefined ? '-' : value.toFixed(1)).padStart(7);

/**
 * @param {string} directory
 * @param {ReadonlyMap<string, string>} sources
 */
async function writeSources(directory, sources) {
  await mkdir(directory, { recursive: true });
  await Promise.all(
    // The name comes from the trace, so only its last path segment may reach the file system.
    [...sources].map(([url, text]) => writeFile(join(directory, basename(url)), text)),
  );
}

/**
 * @param {readonly { label: string; ms: number }[]} now
 * @param {readonly { label: string; ms: number }[] | undefined} before
 */
const compared = (now, before) =>
  now.map(({ label, ms }) => {
    const old = before ? ` ${fixed(before.find((row) => row.label === label)?.ms)}` : '';
    return `${fixed(ms)}${old}  ${label}`;
  });

/** @param {Report['self']} hot */
const hotLines = (hot) =>
  hot.map(({ name, place, ms, source }) => `${fixed(ms)}  ${name || '(anonymous)'} ${place}  ${source}`);

/**
 * @param {string} label
 * @param {Report['callbackMs']} times
 */
const timesLine = (label, { mean, p50, p95, p99 }) =>
  `${label} ms: mean ${fixed(mean)} p50 ${fixed(p50)} p95 ${fixed(p95)} p99 ${fixed(p99)}`;

/**
 * @param {Report} now
 * @param {Report | undefined} before
 */
function lines(now, before) {
  const columns = before ? ', then baseline' : '';
  return [
    `${now.page}${now.lastPose ?? ''}`,
    `viewport ${JSON.stringify(now.viewport)}, DPR ${now.dpr}, ${now.sources} scripts in the trace`,
    `${now.frames} frames, ${now.framesPerSecond.toFixed(1)} fps`,
    timesLine('interval', now.intervalMs),
    timesLine('callback', now.callbackMs),
    ...now.threads.map(({ thread, share }) => `${thread} busy ${(share * 100).toFixed(0)}%`),
    `\nms per frame, inclusive, rows overlap${columns}`,
    ...compared(now.rows, before?.rows),
    `\nuniform upload by WebGL call, ms per frame${columns}`,
    ...compared(now.uniformSetters, before?.uniformSetters),
    '\nself, ms per frame',
    ...hotLines(now.self),
    '\ninclusive, ms per frame',
    ...hotLines(now.inclusive),
    '\nphases: from ms, frames, mean callback ms, keydowns, pointer moves',
    ...now.slices.map((slice) => Object.values(slice).map(fixed).join(' ')),
  ];
}

const [tracePath] = positionals;
if (tracePath === undefined || positionals.length > 1) {
  throw new Error(USAGE);
}
const events = parseTrace(await readFile(tracePath));
const report = reportTrace(events, {
  ...(values.from === undefined ? {} : { fromMs: milliseconds(values.from) }),
  ...(values.until === undefined ? {} : { untilMs: milliseconds(values.until) }),
});
/** @type {Report | undefined} */
const baseline = values.baseline === undefined ? undefined : JSON.parse(await readFile(values.baseline, 'utf8'));
console.log(lines(report, baseline).join('\n'));
if (values.json !== undefined) {
  await writeFile(values.json, `${JSON.stringify(report, null, 2)}\n`);
}
if (values.sources !== undefined) {
  await writeSources(values.sources, embeddedSources(events));
}
if (report.unknownRows.length > 0) {
  console.error(
    `\nThis build has no method for: ${report.unknownRows.join(', ')}. Their times are not zero but unknown.`,
  );
  process.exitCode = 1;
}
