import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const TOOLS_DIR = fileURLToPath(new URL('./', import.meta.url));
/** @type {{ version: string, release: string }} */
const RUNTIME_PIN = JSON.parse(readFileSync(resolve(TOOLS_DIR, 'runtime.json'), 'utf8'));
export const JSONNET_VERSION = RUNTIME_PIN.version;
const EXECUTABLE_SUFFIX = process.platform === 'win32' ? '.exe' : '';
const SETUP_SCRIPT = resolve(TOOLS_DIR, 'setup.mjs');
const MISSING_BINARY = 'jsonnet binary missing: run npm run setup';
const COMPILE_SCRIPT = resolve(TOOLS_DIR, 'compile.mjs');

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

/**
 * One output of a compile: `reused` when its cache entry still held, `written` when the compile changed its bytes.
 * `inputs` are the repository-relative files that shape it, its import closure and the paths where a new file would
 * change an import, or null when the compiler could not list them.
 * @typedef {{ target: string, reused: boolean, written: boolean, inputs: string[] | null }} ContentOutput
 */
/**
 * A compile's outputs and the orphaned outputs it removed. `settled` is false when the source set changed while it ran,
 * so it left orphans and the source manifest for another run.
 * @typedef {{ outputs: ContentOutput[], removed: string[], settled: boolean }} ContentCompileReport
 */
/** @typedef {{ inputs: string[], unknown: number }} RecordedContentInputs */

/** @param {'jrsonnet' | 'jrsonnet-deps'} name */
function pinnedExecutable(name) {
  const executable = resolve(TOOLS_DIR, 'bin', RUNTIME_PIN.release, `${name}${EXECUTABLE_SUFFIX}`);
  if (!existsSync(executable)) {
    try {
      execFileSync(process.execPath, [SETUP_SCRIPT], { cwd: REPOSITORY_ROOT, stdio: 'inherit' });
    } catch (error) {
      throw new Error(MISSING_BINARY, { cause: error });
    }
  }
  if (!existsSync(executable)) {
    throw new Error(MISSING_BINARY);
  }
  return executable;
}

/**
 * @param {unknown} error
 * @param {string} repositoryRoot
 * @param {string} absoluteSource
 */
function compileFailure(error, repositoryRoot, absoluteSource) {
  if (error instanceof Error && error.message === MISSING_BINARY) {
    return error;
  }
  const detail = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : String(error);
  return new Error(`Jsonnet compilation failed for ${relative(repositoryRoot, absoluteSource)}: ${detail}`, {
    cause: error,
  });
}

/**
 * @param {string} sourcePath
 * @param {string} [repositoryRoot]
 * @returns {string}
 */
export function compileJsonnetFile(sourcePath, repositoryRoot = REPOSITORY_ROOT) {
  const absoluteSource = resolve(repositoryRoot, sourcePath);
  try {
    return execFileSync(pinnedExecutable('jrsonnet'), ['-J', repositoryRoot, absoluteSource], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    throw compileFailure(error, repositoryRoot, absoluteSource);
  }
}

/**
 * Runs `executable` without blocking, so a caller can keep several compiler processes busy at once.
 * @param {string} executable
 * @param {string[]} args
 * @param {{ cwd?: string, input?: string, includeStderr?: boolean }} [options]
 * @returns {Promise<string>}
 */
export function runProcess(executable, args, { cwd = process.cwd(), input = '', includeStderr = false } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(executable, args, { cwd, stdio: 'pipe' });
    /** @type {Buffer[]} */
    const stdout = [];
    /** @type {Buffer[]} */
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      const output = Buffer.concat(stdout).toString('utf8');
      const errorOutput = Buffer.concat(stderr).toString('utf8');
      if (code === 0) {
        resolvePromise(includeStderr ? `${output}${errorOutput}` : output);
        return;
      }
      reject(
        Object.assign(new Error(`${executable} exited with ${code}`), {
          stderr: errorOutput,
        }),
      );
    });
    // A child that exits before reading all its input breaks the pipe; its exit code reports the failure.
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

/**
 * @param {string} sourcePath
 * @param {string} [repositoryRoot]
 * @returns {Promise<string>}
 */
export async function evaluateJsonnetFile(sourcePath, repositoryRoot = REPOSITORY_ROOT) {
  const absoluteSource = resolve(repositoryRoot, sourcePath);
  try {
    return await runProcess(pinnedExecutable('jrsonnet'), ['-J', repositoryRoot, absoluteSource], {
      cwd: repositoryRoot,
    });
  } catch (error) {
    throw compileFailure(error, repositoryRoot, absoluteSource);
  }
}

/**
 * Every file the source imports, directly or transitively, by `import`, `importstr` or `importbin`, as absolute
 * paths resolved with the compile's search path. `fallbackPaths` are searched only after it, so they add files for
 * imports the compile cannot open without changing any import it resolves. Null when the closure cannot be resolved.
 * @param {string} sourcePath
 * @param {string} [repositoryRoot]
 * @param {string[]} [fallbackPaths]
 * @returns {Promise<string[] | null>}
 */
export async function jsonnetDependencies(sourcePath, repositoryRoot = REPOSITORY_ROOT, fallbackPaths = []) {
  const absoluteSource = resolve(repositoryRoot, sourcePath);
  const executable = pinnedExecutable('jrsonnet-deps');
  // The right-most search path wins, so the compile's own path goes last.
  const searchPaths = [...fallbackPaths, repositoryRoot].flatMap((path) => ['-J', path]);
  try {
    const listing = await runProcess(executable, [...searchPaths, '--', absoluteSource], { cwd: repositoryRoot });
    return listing.split('\n').filter((line) => line.length > 0);
  } catch {
    return null;
  }
}

const IMPORT_KEYWORD = /\bimport(?:str|bin)?\b\s*/g;
const PLAIN_LITERAL = /^(['"])([^'"\\\n]*)\1/;
// An import takes a string literal, and only a string or a comment can open with these; any other next character
// makes the word prose, as in a comment.
const UNREAD_IMPORT_START = /^['"@|/#]/;

/**
 * Every path an import in `text`, the file at `importer`, could resolve to: beside the importer, then under each
 * search path. The compiler alone decides which one an import takes; this only names where a new file could change
 * that. Null when an import is written in a form this does not read, so its paths are unknown.
 * @param {string} importer
 * @param {string} text
 * @param {string[]} searchPaths
 * @returns {string[] | null}
 */
export function importCandidates(importer, text, searchPaths) {
  /** @type {string[]} */
  const candidates = [];
  for (const match of text.matchAll(IMPORT_KEYWORD)) {
    const rest = text.slice(match.index + match[0].length);
    const literal = PLAIN_LITERAL.exec(rest);
    if (literal) {
      const path = /** @type {string} */ (literal[2]);
      candidates.push(
        ...(isAbsolute(path) ? [path] : [dirname(importer), ...searchPaths].map((base) => resolve(base, path))),
      );
    } else if (UNREAD_IMPORT_START.test(rest)) {
      return null;
    }
  }
  return candidates;
}

/**
 * Runs the content compile script with `flag` in its own process, so a long compile never stalls the caller's event
 * loop and every run loads the script as it is on disk, and parses its JSON report.
 * @param {'--report' | '--recorded-inputs'} flag
 * @returns {Promise<unknown>}
 */
async function contentCompileReport(flag) {
  try {
    return JSON.parse(await runProcess(process.execPath, [COMPILE_SCRIPT, flag], { cwd: REPOSITORY_ROOT }));
  } catch (error) {
    const detail = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : '';
    throw detail ? new Error(detail, { cause: error }) : error;
  }
}

/**
 * Compiles every content source, as `npm run content:compile` does, and reports each output with its inputs and the
 * outputs it removed.
 * @returns {Promise<ContentCompileReport>}
 */
export const compileContent = async () => /** @type {ContentCompileReport} */ (await contentCompileReport('--report'));

/**
 * The inputs the last compiles recorded for the current outputs, read without compiling.
 * @returns {Promise<RecordedContentInputs>}
 */
export const recordedContentInputs = async () =>
  /** @type {RecordedContentInputs} */ (await contentCompileReport('--recorded-inputs'));
