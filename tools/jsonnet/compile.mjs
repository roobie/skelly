import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import stripJsonComments from 'strip-json-comments';
import {
  evaluateJsonnetFile,
  importCandidates,
  JSONNET_VERSION,
  jsonnetDependencies,
  REPOSITORY_ROOT,
  runProcess,
} from './index.mjs';

const BIOME_EXECUTABLE = resolve(REPOSITORY_ROOT, 'node_modules/@biomejs/biome/bin/biome');
const OUTPUT_MANIFEST = resolve(REPOSITORY_ROOT, 'tools/jsonnet/outputs.json');
const CACHE_DIRECTORY = resolve(REPOSITORY_ROOT, 'node_modules/.cache/skelly-jsonnet');
const BIOME_CONFIG = resolve(REPOSITORY_ROOT, 'biome.jsonc');
const PROCESSED_PATHS = /Files processed:\s*([\s\S]*?)(?:VERBOSE|$)/;
const PROCESSED_PATH = /^\s*- (.+)$/;
const BATCH_DIAGNOSTICS = /Found [1-9]\d* (?:warning|error)|diagnostics exceeds the limit/i;
const FORMAT_DIAGNOSTIC_HEADER = /\n[^\n]+ format ━/;
// Files outside a source's import closure that still shape its output: this compile pipeline, the pinned compiler,
// and the formatter's version and its only configuration (see `formatArguments`).
const PIPELINE_FILES = [
  'tools/jsonnet/compile.mjs',
  'tools/jsonnet/index.mjs',
  'tools/jsonnet/runtime.json',
  'node_modules/@biomejs/biome/package.json',
  'biome.jsonc',
];
// Asset submodule Jsonnet imports by the submodule's own root. Content reaches such imports only in branches it never
// evaluates, so the compile does not need them, but the static closure listing fails on them unless it can open them.
const DEPENDENCY_FALLBACK_PATHS = ['packages/skelly-assets'];
/** Repository-relative directories whose Jsonnet sources the compile writes outputs for. */
export const SOURCE_ROOTS = [
  'packages/deadvox/maps',
  'packages/deadvox/mods',
  'packages/mods',
  'packages/deadvox/src/config',
  'packages/deadvox/src/feasibility',
  'packages/deadvox/test/fixtures/mods',
  'packages/deadvox/test/fixtures/content',
  'packages/deadvox/test/fixtures/packs',
  'site',
];
/** Repository-relative home of the shared libraries content imports, which has no outputs of its own. */
export const LIBRARY_ROOT = 'tools/jsonnet/lib';

/** @typedef {{ source: string, output: string }} SourceFile */
/** @typedef {{ target: string, reused: boolean }} OutputResult */
/** @typedef {ReturnType<typeof createCacheContext>} CacheContext */
/**
 * One output's last compile. `closure` is the source and its import closure, repository-relative, as the compiler
 * listed it; `absent` the paths, missing then, where a new file could change what an import in it resolves to, or
 * null when those are unknown.
 * @typedef {{ key: string, output: string, closure: string[], absent: string[] | null }} CacheEntry
 */
/** @typedef {{ key: string, closure: string[], absent: string[] | null }} CacheKey */

/**
 * @param {string} directory
 * @returns {string[]}
 */
function jsonnetFiles(directory) {
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        return jsonnetFiles(path);
      }
      if (entry.isFile() && entry.name.endsWith('.jsonnet')) {
        return [path];
      }
      return [];
    })
    .sort();
}

/** @param {string} source */
function outputPath(source) {
  const targetBase = source.slice(0, -'.jsonnet'.length);
  return targetBase.endsWith('.tmj') ? targetBase : `${targetBase}.json`;
}

/**
 * @param {string[]} sources
 * @returns {{ files: SourceFile[] }}
 */
function createManifest(sources) {
  return {
    files: sources.map((source) => ({
      source: relative(REPOSITORY_ROOT, source),
      output: relative(REPOSITORY_ROOT, outputPath(source)),
    })),
  };
}

/** @param {{ files: SourceFile[] }} manifest */
function manifestText(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** @param {string} expectedText */
function checkManifest(expectedText) {
  if (!existsSync(OUTPUT_MANIFEST) || readFileSync(OUTPUT_MANIFEST, 'utf8') !== expectedText) {
    throw new Error('Jsonnet source/output manifest is stale; run npm run content:compile');
  }
}

/** @type {string | undefined} */
let formatDirectory;

/**
 * An empty working directory for the formatter. Run from the checkout, Biome would also apply nested configuration
 * and ignore files it discovers beside the output, which no cache key names and which a new file can change.
 */
function formatWorkingDirectory() {
  if (formatDirectory === undefined) {
    const directory = mkdtempSync(join(tmpdir(), 'skelly-jsonnet-format-'));
    formatDirectory = directory;
    process.once('exit', () => rmSync(directory, { recursive: true, force: true }));
  }
  return formatDirectory;
}

/**
 * The path the formatter sees for an output: Tiled maps are JSON under another extension.
 * @param {string} output
 */
function formatPath(output) {
  return output.endsWith('.tmj') ? `${output}.json` : output;
}

/**
 * Formats with the root configuration alone: an explicit config path, no VCS ignore lookup, and an empty working
 * directory, so only `PIPELINE_FILES` shape the result. The repository-relative path keeps path overrides matching.
 * @param {string[]} inputs either one `--stdin-file-path=` or files to rewrite in place
 */
function formatArguments(inputs) {
  return [BIOME_EXECUTABLE, 'format', '--vcs-enabled=false', `--config-path=${BIOME_CONFIG}`, ...inputs];
}

/** @param {string} target */
function stdinFormatArguments(target) {
  return formatArguments([`--stdin-file-path=${formatPath(relative(REPOSITORY_ROOT, target))}`]);
}

/**
 * @param {string} source
 * @param {string} target
 */
export function formatJson(source, target) {
  return execFileSync(process.execPath, stdinFormatArguments(target), {
    cwd: formatWorkingDirectory(),
    encoding: 'utf8',
    input: source,
    maxBuffer: Number.POSITIVE_INFINITY,
  });
}

function formatterMaxFileSize() {
  const config = /** @type {{ files?: { maxSize?: unknown } }} */ (
    JSON.parse(stripJsonComments(readFileSync(BIOME_CONFIG, 'utf8')))
  );
  const { files } = config;
  if (typeof files?.maxSize !== 'number') {
    throw new Error('Biome formatter configuration has no numeric files.maxSize');
  }
  return files.maxSize;
}

/** @param {string} report */
function processedPaths(report) {
  const section = PROCESSED_PATHS.exec(report)?.[1] ?? '';
  return new Set(
    section.split('\n').flatMap((line) => {
      const match = PROCESSED_PATH.exec(line);
      return match ? [match[1]] : [];
    }),
  );
}

/**
 * @param {string[]} paths
 * @param {string} report
 */
export function checkedBatchPaths(paths, report) {
  if (BATCH_DIAGNOSTICS.test(report) || FORMAT_DIAGNOSTIC_HEADER.test(report)) {
    throw new Error('Biome emitted diagnostics while formatting a Jsonnet output batch');
  }
  const processed = processedPaths(report);
  const missing = paths.filter((path) => !processed.has(path));
  if (missing.length > 0) {
    throw new Error(`Biome did not process ${missing.join(', ')}`);
  }
  return processed;
}

/**
 * Formats every document with one formatter process per core rather than one per document, whose start costs more
 * than its formatting. Each batch formats copies at their repository-relative paths inside the empty working directory.
 * @template {{ output: string, text: string }} T `output` repository-relative
 * @param {T[]} documents
 * @returns {Promise<(T & { formatted: string })[]>}
 */
async function formatDocuments(documents) {
  if (documents.length === 0) {
    return [];
  }
  const maxSize = formatterMaxFileSize();
  const oversized = documents.filter(({ text }) => Buffer.byteLength(text) >= maxSize);
  const batched = documents.filter(({ text }) => Buffer.byteLength(text) < maxSize);
  const size = Math.ceil(batched.length / availableParallelism());
  const batches =
    batched.length === 0
      ? []
      : Array.from({ length: Math.ceil(batched.length / size) }, (_, index) =>
          batched.slice(index * size, (index + 1) * size),
        );
  const formatted = await forEachInParallel(batches, async (batch) => {
    const directory = mkdtempSync(join(formatWorkingDirectory(), 'batch-'));
    try {
      for (const { output, text } of batch) {
        const path = join(directory, formatPath(output));
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
      }
      const paths = batch.map(({ output }) => formatPath(output));
      const report = await runProcess(
        process.execPath,
        formatArguments(['--write', '--verbose', '--colors=off', '--max-diagnostics=none', '--', ...paths]),
        { cwd: directory, includeStderr: true },
      );
      checkedBatchPaths(paths, report);
      return batch.map((document) => ({
        ...document,
        formatted: readFileSync(join(directory, formatPath(document.output)), 'utf8'),
      }));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
  const result = new Map(formatted.flat().map((document) => [document.output, document]));
  for (const document of oversized) {
    result.set(document.output, {
      ...document,
      formatted: formatJson(document.text, resolve(REPOSITORY_ROOT, document.output)),
    });
  }
  return documents.map((document) => {
    const formattedDocument = result.get(document.output);
    if (formattedDocument === undefined) {
      throw new Error(`Formatter produced no result for ${document.output}`);
    }
    return formattedDocument;
  });
}

/** @param {string | Buffer} bytes */
function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * @param {string} target
 * @param {string} text
 */
function writeAtomically(target, text) {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, text, { flag: 'wx' });
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/**
 * Runs `task` over `items` with at most one compiler pipeline per core, then reports every failure in source order.
 * @template T, R
 * @param {T[]} items
 * @param {(item: T) => Promise<R>} task
 * @returns {Promise<R[]>}
 */
async function forEachInParallel(items, task) {
  /** @type {R[]} */
  const results = new Array(items.length);
  /** @type {unknown[]} */
  const failures = new Array(items.length);
  // Every worker draws from this one iterator, so each item is taken exactly once.
  const queue = items.entries();
  async function worker() {
    for (const [index, item] of queue) {
      try {
        // biome-ignore lint/performance/noAwaitInLoops: each worker runs one compiler pipeline at a time.
        results[index] = await task(item);
      } catch (error) {
        failures[index] = error;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(availableParallelism(), items.length) }, worker));
  const errors = failures.filter(Boolean);
  if (errors.length > 0) {
    throw new Error(errors.map((error) => (error instanceof Error ? error.message : String(error))).join('\n'), {
      cause: errors[0],
    });
  }
  return results;
}

/**
 * @param {string} repositoryRoot
 * @param {string} cacheDirectory
 */
function createCacheContext(repositoryRoot, cacheDirectory) {
  /** @type {Map<string, string>} */
  const fileHashes = new Map();
  /** @param {string} path */
  const hashFile = (path) => {
    const known = fileHashes.get(path);
    if (known !== undefined) {
      return known;
    }
    const hash = sha256(readFileSync(path));
    fileHashes.set(path, hash);
    return hash;
  };
  const pipeline = sha256(
    JSON.stringify([JSONNET_VERSION, PIPELINE_FILES.map((path) => [path, hashFile(resolve(REPOSITORY_ROOT, path))])]),
  );
  // biome-ignore lint/style/noProcessEnv: an inherited search path ranks below every fallback path, so the listing could resolve an import differently.
  const enabled = !process.env.JSONNET_PATH;
  const fallbackPaths = DEPENDENCY_FALLBACK_PATHS.map((path) => resolve(repositoryRoot, path)).filter(existsSync);
  mkdirSync(cacheDirectory, { recursive: true });
  return { repositoryRoot, cacheDirectory, hashFile, pipeline, fallbackPaths, enabled };
}

/**
 * The pipeline, the source and output paths, and the path and bytes of every file in the closure. Throws when one of
 * them cannot be read.
 * @param {SourceFile} file
 * @param {string[]} closure
 * @param {CacheContext} context
 */
function closureKey({ source, output }, closure, context) {
  const { repositoryRoot, hashFile, pipeline } = context;
  const hashes = closure.map((path) => [path, hashFile(resolve(repositoryRoot, path))]);
  return sha256(JSON.stringify([pipeline, source, output, hashes]));
}

/**
 * The source's import closure as the pinned compiler lists it, and the missing paths where a new file could change
 * it. Null when the compiler cannot list it.
 * @param {string} source
 * @param {CacheContext} context
 * @returns {Promise<{ closure: string[], absent: string[] | null } | null>}
 */
async function listClosure(source, context) {
  const { repositoryRoot, fallbackPaths } = context;
  const dependencies = await jsonnetDependencies(source, repositoryRoot, fallbackPaths);
  if (dependencies === null) {
    return null;
  }
  const files = [resolve(repositoryRoot, source), ...dependencies];
  const searchPaths = [...fallbackPaths, repositoryRoot];
  /** @type {Set<string>} */
  const absent = new Set();
  for (const path of files) {
    const candidates = importCandidates(path, readFileSync(path, 'utf8'), searchPaths);
    if (candidates === null) {
      return { closure: files.map((file) => relative(repositoryRoot, file)), absent: null };
    }
    for (const candidate of candidates) {
      if (!existsSync(candidate)) {
        absent.add(relative(repositoryRoot, candidate));
      }
    }
  }
  return { closure: files.map((file) => relative(repositoryRoot, file)), absent: [...absent].sort() };
}

/**
 * The cache key of one output, with the closure it covers. The last listed closure still holds when none of its
 * files changed and no file appeared where one of its imports could resolve instead, so the compiler lists it again
 * only otherwise. Null when the closure is unknown, so the source is always compiled.
 * @param {SourceFile} file
 * @param {CacheEntry | null} entry
 * @param {CacheContext} context
 * @returns {Promise<CacheKey | null>}
 */
async function cacheKey(file, entry, context) {
  if (!context.enabled) {
    return null;
  }
  try {
    if (entry?.absent?.every((path) => !existsSync(resolve(context.repositoryRoot, path)))) {
      const key = closureKey(file, entry.closure, context);
      if (key === entry.key) {
        return { key, closure: entry.closure, absent: entry.absent };
      }
    }
  } catch {
    // A file of the last closure is gone, so the compiler lists the closure again.
  }
  const listed = await listClosure(file.source, context);
  if (listed === null) {
    return null;
  }
  try {
    return { key: closureKey(file, listed.closure, context), ...listed };
  } catch {
    return null;
  }
}

/**
 * @param {string} output
 * @param {CacheContext} context
 */
function cacheEntryPath(output, context) {
  return join(context.cacheDirectory, `${sha256(output)}.json`);
}

/**
 * @param {unknown} value
 * @returns {value is string[]}
 */
const isStrings = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');

/**
 * @param {unknown} value
 * @returns {value is CacheEntry}
 */
function isCacheEntry(value) {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { key, output, closure, absent } = /** @type {Record<string, unknown>} */ (value);
  return (
    typeof key === 'string' &&
    typeof output === 'string' &&
    isStrings(closure) &&
    (absent === null || isStrings(absent))
  );
}

/**
 * The entry, or null when there is none or it is unreadable, so the output compiles as if never cached.
 * @param {string} entryPath
 * @returns {CacheEntry | null}
 */
function readCacheEntry(entryPath) {
  try {
    const entry = /** @type {unknown} */ (JSON.parse(readFileSync(entryPath, 'utf8')));
    return isCacheEntry(entry) ? entry : null;
  } catch {
    return null;
  }
}

/**
 * @param {CacheEntry | null} entry
 * @param {string} key
 * @param {string} target
 */
function cachedOutputIsCurrent(entry, key, target) {
  if (!(entry?.key === key && existsSync(target))) {
    return false;
  }
  try {
    return entry.output === sha256(readFileSync(target));
  } catch {
    return false;
  }
}

/**
 * Writes each output whose cache key or on-disk bytes differ from its last compile and leaves the rest untouched.
 * The key is computed before compiling, so a file edited during the compile only makes the next run recompile.
 * @param {SourceFile[]} files
 * @param {{ repositoryRoot?: string, cacheDirectory?: string }} [options]
 * @returns {Promise<OutputResult[]>}
 */
export async function compileOutputs(
  files,
  { repositoryRoot = REPOSITORY_ROOT, cacheDirectory = CACHE_DIRECTORY } = {},
) {
  const context = createCacheContext(repositoryRoot, cacheDirectory);
  const planned = await forEachInParallel(files, async (file) => {
    const target = resolve(repositoryRoot, file.output);
    const entryPath = cacheEntryPath(file.output, context);
    const entry = readCacheEntry(entryPath);
    const key = await cacheKey(file, entry, context);
    if (key !== null && cachedOutputIsCurrent(entry, key.key, target)) {
      return { target, reused: true };
    }
    const text = await evaluateJsonnetFile(file.source, repositoryRoot);
    return { target, reused: false, compile: { output: file.output, text, entryPath, key } };
  });
  const pending = planned.flatMap(({ compile }) => (compile ? [compile] : []));
  for (const { output, formatted, entryPath, key } of await formatDocuments(pending)) {
    writeAtomically(resolve(repositoryRoot, output), formatted);
    if (key !== null) {
      /** @type {CacheEntry} */
      const written = { ...key, output: sha256(formatted) };
      writeAtomically(entryPath, JSON.stringify(written));
    }
  }
  return planned.map(({ target, reused }) => ({ target, reused }));
}

/**
 * @param {SourceFile[]} files
 * @returns {Promise<OutputResult[]>}
 */
async function checkOutputs(files) {
  const evaluated = await forEachInParallel(files, async (file) => ({
    ...file,
    text: await evaluateJsonnetFile(file.source, REPOSITORY_ROOT),
  }));
  const results = (await formatDocuments(evaluated)).map(({ source, output, formatted }) => {
    const target = resolve(REPOSITORY_ROOT, output);
    return { source, target, current: existsSync(target) && readFileSync(target, 'utf8') === formatted };
  });
  const stale = results.filter(({ current }) => !current);
  if (stale.length > 0) {
    throw new Error(
      stale.map(({ source }) => `Generated output is stale for ${source}; run npm run content:compile`).join('\n'),
    );
  }
  return results.map(({ target }) => ({ target, reused: false }));
}

/** @param {SourceFile[]} currentFiles */
function removeOrphanedOutputs(currentFiles) {
  if (!existsSync(OUTPUT_MANIFEST)) {
    return;
  }
  const previous = /** @type {{ files?: SourceFile[] }} */ (JSON.parse(readFileSync(OUTPUT_MANIFEST, 'utf8')));
  const currentOutputs = new Set(currentFiles.map(({ output }) => output));
  for (const { output } of previous.files ?? []) {
    if (!currentOutputs.has(output)) {
      const orphan = resolve(REPOSITORY_ROOT, output);
      if (existsSync(orphan)) {
        unlinkSync(orphan);
      }
    }
  }
}

/**
 * @param {SourceFile[]} files
 * @param {string[]} within
 */
export function selectWithin(files, within) {
  const inside = files.filter(({ source }) => within.some((directory) => source.startsWith(`${directory}/`)));
  if (inside.length === 0) {
    throw new Error(`No Jsonnet sources under ${within.join(', ')}`);
  }
  return inside;
}

/**
 * The check never reads the cache: it recompiles every source, so CI compares outputs against a cold compile.
 * @param {{ check?: boolean, within?: string[] }} [options]
 */
export async function compileJsonnetSources({ check = false, within } = {}) {
  const sources = SOURCE_ROOTS.flatMap((root) => jsonnetFiles(resolve(REPOSITORY_ROOT, root))).sort();
  const manifest = createManifest(sources);
  if (within) {
    if (check) {
      throw new Error('A partial Jsonnet compile cannot be checked; the manifest covers the full source set');
    }
    return compileOutputs(selectWithin(manifest.files, within));
  }
  if (check) {
    checkManifest(manifestText(manifest));
    return checkOutputs(manifest.files);
  }
  const outputs = await compileOutputs(manifest.files);
  removeOrphanedOutputs(manifest.files);
  writeAtomically(OUTPUT_MANIFEST, manifestText(manifest));
  return outputs;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    const check = process.argv.slice(2).includes('--check');
    const outputs = await compileJsonnetSources({ check });
    const reused = outputs.filter((output) => output.reused).length;
    process.stdout.write(
      check
        ? `Checked ${outputs.length} Jsonnet source(s).\n`
        : `Compiled ${outputs.length} Jsonnet source(s), ${reused} unchanged since the last compile.\n`,
    );
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
