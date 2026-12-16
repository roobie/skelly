import { createHash } from 'node:crypto';
import { basename } from 'node:path';

/** @typedef {ReturnType<typeof import('./trace-profile.mjs').reportTrace>} Report */
/** @typedef {{ label: string; ms: number | null }} Cost */

/** The file that maps each written script's name back to its URL, so no script may take the name. */
export const SOURCES_MANIFEST = 'urls.json';
const HASH_CHARS = 8;

/** @param {number | null | undefined} value */
const fixed = (value) => (typeof value === 'number' ? value.toFixed(1) : '-').padStart(7);

/**
 * Both columns cover every label either report has. A cost a report marks unknown shows as unavailable, never as
 * zero, so a missing method cannot read as a regression from zero.
 * @param {readonly Cost[]} now
 * @param {readonly Cost[] | undefined} before
 */
function compared(now, before) {
  const labels = [...new Set([...now, ...(before ?? [])].map(({ label }) => label))];
  return labels.map((label) => {
    const old = before ? ` ${fixed(before.find((row) => row.label === label)?.ms)}` : '';
    return `${fixed(now.find((row) => row.label === label)?.ms)}${old}  ${label}`;
  });
}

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
export function reportLines(now, before) {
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

/**
 * What a report cannot say about its rows, for the reader of this report and of its baseline.
 * @param {Report} now
 * @param {Report | undefined} before
 */
export function warnings(now, before) {
  const reports = [{ report: now, whose: 'traced' }, ...(before ? [{ report: before, whose: 'baseline' }] : [])];
  return reports.flatMap(({ report, whose }) => [
    ...(report.unknownRows?.length > 0
      ? [`The ${whose} build has no method for: ${report.unknownRows.join(', ')}. Their times are unknown, not zero.`]
      : []),
    ...(report.rowsChecked
      ? []
      : [`The ${whose} trace carries no scripts, so its rows are not checked against the build.`]),
  ]);
}

/**
 * A file per script, named for the last segment of its URL, since the name comes from the trace and only that
 * segment may reach the file system. Scripts sharing a segment, and one named like the manifest, get a name made
 * unique by a hash of their URL, lengthened until no assigned name has it.
 * @param {ReadonlyMap<string, string>} sources by URL
 * @returns {Map<string, string>} file name by URL
 */
export function sourceFileNames(sources) {
  const named = [...sources.keys()].sort().map((url) => ({ url, base: basename(url) || 'script' }));
  const taken = new Set([SOURCES_MANIFEST]);
  /** @type {Map<string, string>} */
  const files = new Map();
  for (const { url, base } of named) {
    if (!taken.has(base) && named.filter((other) => other.base === base).length === 1) {
      files.set(url, base);
      taken.add(base);
    }
  }
  for (const { url, base } of named) {
    const digest = createHash('sha256').update(url).digest('hex');
    // Longer prefixes of the digest, then the whole digest with a counter, which cannot run out.
    for (let attempt = 0; !files.has(url); attempt += 1) {
      const spare = attempt - (digest.length - HASH_CHARS);
      const file = spare <= 0 ? `${digest.slice(0, HASH_CHARS + attempt)}-${base}` : `${digest}-${spare}-${base}`;
      if (!taken.has(file)) {
        files.set(url, file);
        taken.add(file);
      }
    }
  }
  return new Map(named.map(({ url }) => [url, files.get(url) ?? '']));
}
