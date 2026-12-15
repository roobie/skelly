import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { reportLines, SOURCES_MANIFEST, sourceFileNames, warnings } from './trace-output.mjs';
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

/**
 * @param {string} directory
 * @param {ReadonlyMap<string, string>} sources
 */
async function writeSources(directory, sources) {
  await mkdir(directory, { recursive: true });
  const files = sourceFileNames(sources);
  await Promise.all([...sources].map(([url, text]) => writeFile(join(directory, files.get(url) ?? ''), text)));
  const urls = Object.fromEntries([...files].map(([url, file]) => [file, url]));
  await writeFile(join(directory, SOURCES_MANIFEST), `${JSON.stringify(urls, null, 2)}\n`);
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
console.log(reportLines(report, baseline).join('\n'));
if (values.json !== undefined) {
  await writeFile(values.json, `${JSON.stringify(report, null, 2)}\n`);
}
if (values.sources !== undefined) {
  await writeSources(values.sources, embeddedSources(events));
}
for (const warning of warnings(report, baseline)) {
  console.error(`\n${warning}`);
}
if (report.unknownRows.length > 0) {
  process.exitCode = 1;
}
