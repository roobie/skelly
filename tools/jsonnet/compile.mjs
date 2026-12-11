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
  statSync,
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
  SOURCE_ROOTS,
} from './index.mjs';

const BIOME_EXECUTABLE = resolve(REPOSITORY_ROOT, 'node_modules/@biomejs/biome/bin/biome');
const TYPESCRIPT_EVALUATOR = resolve(REPOSITORY_ROOT, 'tools/content/evaluate.mjs');
/** The suffix of a TypeScript content module, whose output is the same path with `.json` in its place. */
const TYPESCRIPT_SUFFIX = '.content.ts';
const OUTPUT_MANIFEST = resolve(REPOSITORY_ROOT, 'tools/jsonnet/outputs.json');
const CACHE_DIRECTORY = resolve(REPOSITORY_ROOT, 'node_modules/.cache/skelly-jsonnet');
/** Outputs a failed compile wrote, kept for the next compile that succeeds to report. See `compileOutputs`. */
const UNREPORTED_WRITES = 'unreported-writes.json';
const BIOME_CONFIG = resolve(REPOSITORY_ROOT, 'biome.jsonc');
const PROCESSED_PATHS = /Files processed:\s*([\s\S]*?)(?:VERBOSE|$)/;
const PROCESSED_PATH = /^\s*- (.+)$/;
const BATCH_DIAGNOSTICS = /Found [1-9]\d* (?:warning|error)|diagnostics exceeds the limit/i;
const FORMAT_DIAGNOSTIC_HEADER = /\n[^\n]+ format ━/;
// Files outside a source's import closure that still shape its output: this compile pipeline, the pinned compiler,
// the TypeScript evaluator, and the formatter's version and its only configuration (see `formatArguments`). The Node
// version, which runs the evaluator, joins them in `createCacheContext`.
const PIPELINE_FILES = [
  'tools/jsonnet/compile.mjs',
  'tools/jsonnet/index.mjs',
  'tools/jsonnet/runtime.json',
  'tools/content/evaluate.mjs',
  'tools/content/canonical.mjs',
  'node_modules/@biomejs/biome/package.json',
  'biome.jsonc',
];
// Asset submodule Jsonnet imports by the submodule's own root. Content reaches such imports only in branches it never
// evaluates, so the compile does not need them, but the static closure listing fails on them unless it can open them.
const DEPENDENCY_FALLBACK_PATHS = ['packages/skelly-assets'];

/** @typedef {{ source: string, output: string }} SourceFile */
/** @typedef {import('./index.mjs').ContentOutput} OutputResult */
/** @typedef {ReturnType<typeof createCacheContext>} CacheContext */
/**
 * One output's last compile. `closure` is the source and its import closure, repository-relative, as the compiler
 * listed it; `absent` the paths, missing then, where a new file could change what an import in it resolves to, or
 * null when those are unknown.
 * @typedef {{ key: string, output: string, closure: string[], absent: string[] | null }} CacheEntry
 */
/** @typedef {{ key: string, closure: string[], absent: string[] | null }} CacheKey */

/**
 * The Jsonnet sources and TypeScript content modules under `directory`.
 * @param {string} directory
 * @returns {string[]}
 */
function contentSources(directory) {
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        return contentSources(path);
      }
      if (entry.isFile() && (entry.name.endsWith('.jsonnet') || entry.name.endsWith(TYPESCRIPT_SUFFIX))) {
        return [path];
      }
      return [];
    })
    .sort();
}

/** @param {string} source */
const isTypeScript = (source) => source.endsWith(TYPESCRIPT_SUFFIX);

/** @param {string} source */
function outputPath(source) {
  if (isTypeScript(source)) {
    return `${source.slice(0, -TYPESCRIPT_SUFFIX.length)}.json`;
  }
  const targetBase = source.slice(0, -'.jsonnet'.length);
  return targetBase.endsWith('.tmj') ? targetBase : `${targetBase}.json`;
}

/**
 * @param {string[]} sources
 * @returns {{ files: SourceFile[] }}
 */
function createManifest(sources) {
  const files = sources.map((source) => ({
    source: relative(REPOSITORY_ROOT, source),
    output: relative(REPOSITORY_ROOT, outputPath(source)),
  }));
  /** @type {Map<string, string>} */
  const writers = new Map();
  for (const { source, output } of files) {
    const other = writers.get(output);
    if (other !== undefined) {
      throw new Error(`${output} has two sources, ${other} and ${source}; an output has one writer`);
    }
    writers.set(output, source);
  }
  return { files };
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

/** @param {string} repositoryRoot */
const dependencyFallbackPaths = (repositoryRoot) =>
  DEPENDENCY_FALLBACK_PATHS.map((path) => resolve(repositoryRoot, path)).filter(existsSync);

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
    JSON.stringify([
      JSONNET_VERSION,
      process.version,
      PIPELINE_FILES.map((path) => [path, hashFile(resolve(REPOSITORY_ROOT, path))]),
    ]),
  );
  // biome-ignore lint/style/noProcessEnv: an inherited search path ranks below every fallback path, so the listing could resolve an import differently.
  const enabled = !process.env.JSONNET_PATH;
  const fallbackPaths = dependencyFallbackPaths(repositoryRoot);
  mkdirSync(cacheDirectory, { recursive: true });
  /** Drops the remembered hashes, after this compile rewrote files they may belong to. */
  const forgetHashes = () => fileHashes.clear();
  return { repositoryRoot, cacheDirectory, hashFile, forgetHashes, pipeline, fallbackPaths, enabled };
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
 * Evaluates TypeScript content modules in one child process, so modules several of them import load once, and every
 * compile starts with an empty module cache. Each result carries the import closure Node resolved for it.
 * @param {string[]} sources repository-relative
 * @param {string} repositoryRoot
 * @returns {Promise<{ source: string, text: string, closure: string[] }[]>}
 */
async function evaluateTypeScriptSources(sources, repositoryRoot) {
  if (sources.length === 0) {
    return [];
  }
  /** @type {string} */
  let report;
  try {
    report = await runProcess(process.execPath, [TYPESCRIPT_EVALUATOR, repositoryRoot, ...sources], {
      cwd: repositoryRoot,
    });
  } catch (error) {
    const detail = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : String(error);
    throw new Error(`TypeScript content evaluation failed: ${detail}`, { cause: error });
  }
  /** @type {({ source: string, text: string, closure: string[] } | { source: string, error: string })[]} */
  const results = JSON.parse(report);
  const failures = results.flatMap((result) =>
    'error' in result ? [`TypeScript content failed for ${result.source}: ${result.error}`] : [],
  );
  if (failures.length > 0) {
    throw new Error(failures.join('\n'));
  }
  return /** @type {{ source: string, text: string, closure: string[] }[]} */ (results);
}

/**
 * The cache key of a TypeScript output evaluated at `started`, or null when a file of its closure changed since, so
 * the bytes the key names may not be the ones the module read.
 * @param {SourceFile} file
 * @param {string[]} closure
 * @param {number} started
 * @param {CacheContext} context
 * @returns {CacheKey | null}
 */
function evaluatedKey(file, closure, started, context) {
  if (!context.enabled) {
    return null;
  }
  try {
    if (closure.some((path) => statSync(resolve(context.repositoryRoot, path)).mtimeMs >= started)) {
      return null;
    }
    // The evaluator admits only relative imports, which name their file by exact path, so no new file can change what
    // an import resolves to.
    return { key: closureKey(file, closure, context), closure, absent: [] };
  } catch {
    return null;
  }
}

/**
 * Whether a TypeScript output's last compile still holds: Node lists a closure only by evaluating, so the last one
 * stands while none of its files changed.
 * @param {SourceFile} file
 * @param {CacheEntry | null} entry
 * @param {string} target
 * @param {CacheContext} context
 */
function typeScriptOutputIsCurrent(file, entry, target, context) {
  if (!(context.enabled && entry)) {
    return false;
  }
  try {
    return cachedOutputIsCurrent(entry, closureKey(file, entry.closure, context), target);
  } catch {
    // A file of the last closure is gone.
    return false;
  }
}

/**
 * Formats compiled documents, writes each whose bytes changed, and records its cache entry.
 * @param {{ output: string, text: string, entryPath: string, key: CacheKey | null }[]} pending
 * @param {string} repositoryRoot
 * @param {Set<string>} rewritten collects the absolute paths written
 */
async function publishOutputs(pending, repositoryRoot, rewritten) {
  for (const { output, formatted, entryPath, key } of await formatDocuments(pending)) {
    const target = resolve(repositoryRoot, output);
    // Equal bytes are left alone, so a file watcher sees only outputs whose content changed.
    if (!(existsSync(target) && readFileSync(target, 'utf8') === formatted)) {
      writeAtomically(target, formatted);
      rewritten.add(target);
    }
    if (key !== null) {
      /** @type {CacheEntry} */
      const entry = { ...key, output: sha256(formatted) };
      writeAtomically(entryPath, JSON.stringify(entry));
    }
  }
}

/**
 * Refuses a Jsonnet source that imports a TypeScript output: the compile writes Jsonnet outputs first, so TypeScript
 * modules can import them, and such a source would read the TypeScript output of the previous compile. The closure is
 * the cache key's when it has one, else the compiler lists it, so neither a disabled cache nor `--check` skips this.
 * @param {SourceFile} file
 * @param {CacheKey | null} key
 * @param {Set<string>} typeScriptOutputs
 * @param {string} repositoryRoot
 */
async function checkCompileOrder(file, key, typeScriptOutputs, repositoryRoot) {
  if (typeScriptOutputs.size === 0) {
    return;
  }
  const closure =
    key?.closure ??
    (await jsonnetDependencies(file.source, repositoryRoot, dependencyFallbackPaths(repositoryRoot)))?.map((path) =>
      relative(repositoryRoot, path),
    );
  if (closure === undefined) {
    // A lazy branch can import a missing file the evaluation never reaches, so the source may still compile.
    throw new Error(`${file.source}: the compiler cannot list its imports, so its compile order is unknown`);
  }
  const imported = closure.find((path) => typeScriptOutputs.has(path));
  if (imported !== undefined) {
    throw new Error(`${file.source} imports ${imported}, a TypeScript source's output, which Jsonnet cannot import`);
  }
}

/** @param {string} path */
function readStrings(path) {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    return isStrings(value) ? value : [];
  } catch {
    return [];
  }
}

/**
 * Compiles each output whose cache key or on-disk bytes differ from its last compile, and writes it only when its bytes
 * changed; the rest stay untouched.
 * The Jsonnet outputs are written before the TypeScript evaluation, which can then fail. Their writes are kept in the
 * cache directory and reported by the next compile that succeeds, so a caller that acts on a rewritten output, as the
 * dev server restarts on a pack's, still sees them.
 * @param {SourceFile[]} files
 * @param {{ repositoryRoot?: string, cacheDirectory?: string }} [options]
 * @returns {Promise<OutputResult[]>}
 */
export async function compileOutputs(
  files,
  { repositoryRoot = REPOSITORY_ROOT, cacheDirectory = CACHE_DIRECTORY } = {},
) {
  const context = createCacheContext(repositoryRoot, cacheDirectory);
  const unreportedPath = join(cacheDirectory, UNREPORTED_WRITES);
  const unreported = new Set(readStrings(unreportedPath));
  /** @type {Set<string>} */
  const rewritten = new Set();
  /** @type {Map<string, OutputResult>} */
  let results;
  try {
    results = await compileBothLanguages(files, context, rewritten);
  } catch (error) {
    if (rewritten.size > 0) {
      const outputs = [...rewritten].map((target) => relative(repositoryRoot, target));
      writeAtomically(unreportedPath, JSON.stringify([...new Set([...unreported, ...outputs])]));
    }
    throw error;
  }
  rmSync(unreportedPath, { force: true });
  return files.map(({ output }) => {
    const result = /** @type {OutputResult} */ (results.get(output));
    return { ...result, written: rewritten.has(result.target) || unreported.has(output) };
  });
}

/**
 * The compile of `compileOutputs`, adding each output it writes to `rewritten`. Jsonnet outputs are written before
 * TypeScript modules evaluate, so a module that imports one reads this compile's bytes.
 * A Jsonnet key is computed before compiling, so a file edited during the compile only makes the next run recompile; a
 * TypeScript key, known only after evaluating, is dropped when its closure changed during the evaluation.
 * @param {SourceFile[]} files
 * @param {CacheContext} context
 * @param {Set<string>} rewritten
 * @returns {Promise<Map<string, OutputResult>>}
 */
async function compileBothLanguages(files, context, rewritten) {
  const { repositoryRoot } = context;
  const typeScriptOutputs = new Set(files.filter(({ source }) => isTypeScript(source)).map(({ output }) => output));
  /** @type {Map<string, OutputResult>} */
  const results = new Map();
  const planned = await forEachInParallel(
    files.filter(({ source }) => !isTypeScript(source)),
    async (file) => {
      const target = resolve(repositoryRoot, file.output);
      const entryPath = cacheEntryPath(file.output, context);
      const entry = readCacheEntry(entryPath);
      const key = await cacheKey(file, entry, context);
      await checkCompileOrder(file, key, typeScriptOutputs, repositoryRoot);
      const inputs = key === null ? null : [...key.closure, ...(key.absent ?? [])];
      if (key !== null && cachedOutputIsCurrent(entry, key.key, target)) {
        return { file, target, reused: true, inputs };
      }
      const text = await evaluateJsonnetFile(file.source, repositoryRoot);
      return { file, target, reused: false, inputs, compile: { output: file.output, text, entryPath, key } };
    },
  );
  await publishOutputs(
    planned.flatMap(({ compile }) => (compile ? [compile] : [])),
    repositoryRoot,
    rewritten,
  );
  for (const { file, target, reused, inputs } of planned) {
    results.set(file.output, { target, reused, written: false, inputs });
  }
  context.forgetHashes();

  /** @type {Map<string, { file: SourceFile, entryPath: string }>} */
  const stale = new Map();
  for (const file of files.filter(({ source }) => isTypeScript(source))) {
    const target = resolve(repositoryRoot, file.output);
    const entryPath = cacheEntryPath(file.output, context);
    const entry = readCacheEntry(entryPath);
    // A file the last evaluation read as JSON may since have gained a TypeScript source, which the evaluator refuses.
    const readsTypeScriptOutput = entry?.closure.some((path) => typeScriptOutputs.has(path)) ?? false;
    if (entry !== null && !readsTypeScriptOutput && typeScriptOutputIsCurrent(file, entry, target, context)) {
      results.set(file.output, { target, reused: true, written: false, inputs: entry.closure });
    } else {
      stale.set(file.source, { file, entryPath });
    }
  }
  const started = Date.now();
  const evaluated = await evaluateTypeScriptSources([...stale.keys()], repositoryRoot);
  await publishOutputs(
    evaluated.map(({ source, text, closure }) => {
      const { file, entryPath } = /** @type {{ file: SourceFile, entryPath: string }} */ (stale.get(source));
      results.set(file.output, {
        target: resolve(repositoryRoot, file.output),
        reused: false,
        written: false,
        inputs: closure,
      });
      return { output: file.output, text, entryPath, key: evaluatedKey(file, closure, started, context) };
    }),
    repositoryRoot,
    rewritten,
  );
  return results;
}

/**
 * @param {SourceFile[]} files
 * @returns {Promise<OutputResult[]>}
 */
async function checkOutputs(files) {
  const typeScriptFiles = files.filter(({ source }) => isTypeScript(source));
  const typeScriptOutputs = new Set(typeScriptFiles.map(({ output }) => output));
  const jsonnet = await forEachInParallel(
    files.filter(({ source }) => !isTypeScript(source)),
    async (file) => {
      await checkCompileOrder(file, null, typeScriptOutputs, REPOSITORY_ROOT);
      return { ...file, text: await evaluateJsonnetFile(file.source, REPOSITORY_ROOT) };
    },
  );
  const typeScriptTexts = new Map(
    (
      await evaluateTypeScriptSources(
        typeScriptFiles.map(({ source }) => source),
        REPOSITORY_ROOT,
      )
    ).map(({ source, text }) => [source, text]),
  );
  const typeScript = typeScriptFiles.map((file) => ({
    ...file,
    text: /** @type {string} */ (typeScriptTexts.get(file.source)),
  }));
  const results = (await formatDocuments([...jsonnet, ...typeScript])).map(({ source, output, formatted }) => {
    const target = resolve(REPOSITORY_ROOT, output);
    return { source, target, current: existsSync(target) && readFileSync(target, 'utf8') === formatted };
  });
  const stale = results.filter(({ current }) => !current);
  if (stale.length > 0) {
    throw new Error(
      stale.map(({ source }) => `Generated output is stale for ${source}; run npm run content:compile`).join('\n'),
    );
  }
  return results.map(({ target }) => ({ target, reused: false, written: false, inputs: null }));
}

/**
 * Deletes the outputs of sources gone since the last compile and returns their absolute paths. An output is deleted
 * only while its source is still absent and its bytes are the ones this cache recorded writing, so a file another
 * writer put there, such as a checkout or merge landing outputs before their sources, is never taken for an orphan.
 * @param {SourceFile[]} previousFiles
 * @param {SourceFile[]} currentFiles
 * @param {{ repositoryRoot?: string, cacheDirectory?: string }} [options]
 * @returns {string[]}
 */
export function removeOrphanedOutputs(
  previousFiles,
  currentFiles,
  { repositoryRoot = REPOSITORY_ROOT, cacheDirectory = CACHE_DIRECTORY } = {},
) {
  const context = createCacheContext(repositoryRoot, cacheDirectory);
  const currentOutputs = new Set(currentFiles.map(({ output }) => output));
  /** @type {string[]} */
  const removed = [];
  for (const { source, output } of previousFiles) {
    const orphan = resolve(repositoryRoot, output);
    if (currentOutputs.has(output) || existsSync(resolve(repositoryRoot, source)) || !existsSync(orphan)) {
      continue;
    }
    const entryPath = cacheEntryPath(output, context);
    if (readCacheEntry(entryPath)?.output === sha256(readFileSync(orphan))) {
      unlinkSync(orphan);
      rmSync(entryPath, { force: true });
      removed.push(orphan);
    }
  }
  return removed;
}

/** @returns {SourceFile[]} */
function previousManifestFiles() {
  if (!existsSync(OUTPUT_MANIFEST)) {
    return [];
  }
  return /** @type {{ files?: SourceFile[] }} */ (JSON.parse(readFileSync(OUTPUT_MANIFEST, 'utf8'))).files ?? [];
}

/**
 * @param {SourceFile[]} files
 * @param {string[]} within
 */
export function selectWithin(files, within) {
  const inside = files.filter(({ source }) => within.some((directory) => source.startsWith(`${directory}/`)));
  if (inside.length === 0) {
    throw new Error(`No content sources under ${within.join(', ')}`);
  }
  return inside;
}

/** The source set and its outputs as the source roots hold them now. */
function currentManifest() {
  const sources = SOURCE_ROOTS.flatMap((root) => contentSources(resolve(REPOSITORY_ROOT, root))).sort();
  return createManifest(sources);
}

/**
 * The check never reads the cache: it recompiles every source, so CI compares outputs against a cold compile.
 * @param {{ check?: boolean, within?: string[] }} [options]
 * @returns {Promise<import('./index.mjs').ContentCompileReport>}
 */
export async function compileJsonnetSources({ check = false, within } = {}) {
  const manifest = currentManifest();
  if (within) {
    if (check) {
      throw new Error('A partial Jsonnet compile cannot be checked; the manifest covers the full source set');
    }
    return { outputs: await compileOutputs(selectWithin(manifest.files, within)), removed: [], settled: true };
  }
  if (check) {
    checkManifest(manifestText(manifest));
    return { outputs: await checkOutputs(manifest.files), removed: [], settled: true };
  }
  const outputs = await compileOutputs(manifest.files);
  // Sources that came or went during the compile, as a checkout does, leave the manifest and orphans for the next run.
  if (manifestText(currentManifest()) !== manifestText(manifest)) {
    return { outputs, removed: [], settled: false };
  }
  const removed = removeOrphanedOutputs(previousManifestFiles(), manifest.files);
  writeAtomically(OUTPUT_MANIFEST, manifestText(manifest));
  return { outputs, removed, settled: true };
}

/**
 * The inputs the cache recorded for every current output at its last compile, without compiling; `unknown` counts the
 * outputs it has no record for.
 * @returns {import('./index.mjs').RecordedContentInputs}
 */
export function recordedInputs() {
  const context = createCacheContext(REPOSITORY_ROOT, CACHE_DIRECTORY);
  /** @type {Set<string>} */
  const inputs = new Set();
  let unknown = 0;
  for (const { output } of currentManifest().files) {
    const entry = readCacheEntry(cacheEntryPath(output, context));
    if (entry === null) {
      unknown += 1;
    } else {
      for (const path of [...entry.closure, ...(entry.absent ?? [])]) {
        inputs.add(path);
      }
    }
  }
  return { inputs: [...inputs].sort(), unknown };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    const flags = new Set(process.argv.slice(2));
    if (flags.has('--recorded-inputs')) {
      process.stdout.write(`${JSON.stringify(recordedInputs())}\n`);
    } else {
      const check = flags.has('--check');
      const report = await compileJsonnetSources({ check });
      const reused = report.outputs.filter((output) => output.reused).length;
      if (flags.has('--report')) {
        process.stdout.write(`${JSON.stringify(report)}\n`);
      } else if (check) {
        process.stdout.write(`Checked ${report.outputs.length} content source(s).\n`);
      } else {
        process.stdout.write(
          `Compiled ${report.outputs.length} content source(s), ${reused} unchanged since the last compile.\n`,
        );
      }
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
