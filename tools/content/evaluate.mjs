// Evaluates TypeScript content modules in this one process and prints, as JSON, each one's output document and the
// import closure Node resolved for it. The content compile runs it as a child, so every compile starts with an empty
// module cache and the hook below sees every import. See `tools/jsonnet/compile.mjs`, `evaluateTypeScriptSources`.
// Usage: node tools/content/evaluate.mjs <repository root> <source>...
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { byCodePoint, documentText } from './canonical.mjs';

const [root, ...sources] = process.argv.slice(2);
if (root === undefined) {
  throw new Error('usage: node tools/content/evaluate.mjs <repository root> <source>...');
}
const repositoryRoot = resolve(root);
const EVALUATOR = fileURLToPath(import.meta.url);
// Code a content module may run: content modules and libraries beside them in the mod roots, and the shared libraries.
// Anything else a module imports at run time would make its output depend on code the content rules do not cover.
// A type-only import is erased before Node resolves it, so it never reaches the hook.
const RUNNABLE_ROOTS = ['packages/deadvox/mods', 'packages/mods', 'tools/content/lib'].map(
  (path) => `${resolve(repositoryRoot, path)}${sep}`,
);
const CONTENT_SUFFIX = '.content.ts';
// A relative specifier names its file by path alone. A bare or `#` specifier resolves through package metadata that the
// import closure does not hold, so a change there would not reach the cache key.
const RELATIVE_SPECIFIER = /^\.\.?\//;

/**
 * Why a content module may not import `imported` by `specifier`, or null when it may.
 * @param {string} specifier
 * @param {string} imported
 */
function refusal(specifier, imported) {
  if (!RELATIVE_SPECIFIER.test(specifier)) {
    return 'is not a relative path';
  }
  if (imported.endsWith('.json')) {
    // Every TypeScript module evaluates before any TypeScript output is written, so this would read the last compile's.
    return existsSync(`${imported.slice(0, -'.json'.length)}${CONTENT_SUFFIX}`)
      ? 'is a TypeScript output; import its module instead'
      : null;
  }
  return imported.endsWith('.ts') && RUNNABLE_ROOTS.some((r) => imported.startsWith(r)) ? null : 'is not content';
}

/** @type {Map<string, Set<string>>} */
const edges = new Map();
/** @type {string[]} */
const refused = [];
registerHooks({
  resolve(specifier, context, nextResolve) {
    /** @type {ReturnType<typeof nextResolve>} */
    let resolved;
    try {
      resolved = nextResolve(specifier, context);
    } catch (error) {
      // An import that fails to resolve leaves no file in the closure, so a module that caught the failure would be
      // reused after the file appeared.
      refused.push(`${context.parentURL ?? 'the evaluator'} imports ${specifier}, which does not resolve`);
      throw error;
    }
    if (context.parentURL?.startsWith('file:')) {
      const importer = fileURLToPath(context.parentURL);
      const imported = resolved.url.startsWith('file:') ? fileURLToPath(resolved.url) : resolved.url;
      const reason = importer === EVALUATOR ? null : refusal(specifier, imported);
      if (reason !== null) {
        refused.push(`${relative(repositoryRoot, importer)} imports ${specifier}, which ${reason}`);
      }
      const targets = edges.get(importer) ?? new Set();
      targets.add(imported);
      edges.set(importer, targets);
    }
    return resolved;
  },
});

/**
 * Replaces the globals and methods that read the clock, randomness, the locale, the environment or the network with
 * ones that throw, so a read the content lint misses still fails the compile instead of giving an output a cold compile
 * might not repeat. A date built from explicit values still reads the time zone, so that is fixed to UTC.
 */
function denyOutsideReads() {
  // biome-ignore lint/style/noProcessEnv: Node reads the time zone from here, also when it changes while running.
  process.env.TZ = 'UTC';
  /** @param {string} what */
  const deny = (what) => () => {
    throw new Error(
      `content reads no ${what}; see \`docs/decisions/0011-typescript-content.md\`, "Content module rules"`,
    );
  };
  const clock = deny('clock');
  globalThis.Date = new Proxy(Date, {
    apply: clock,
    construct(target, args, newTarget) {
      if (args.length === 0) {
        clock();
      }
      return Reflect.construct(target, args, newTarget);
    },
    get(target, key, receiver) {
      return key === 'now' ? clock : Reflect.get(target, key, receiver);
    },
  });
  Math.random = deny('randomness');
  const locale = deny('locale');
  /** @type {[object, string[]][]} */
  const localeMethods = [
    [Date.prototype, ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']],
    [Number.prototype, ['toLocaleString']],
    [BigInt.prototype, ['toLocaleString']],
    [Array.prototype, ['toLocaleString']],
    [String.prototype, ['localeCompare', 'toLocaleLowerCase', 'toLocaleUpperCase']],
  ];
  for (const [prototype, names] of localeMethods) {
    for (const name of names) {
      Object.defineProperty(prototype, name, { value: locale, configurable: true, writable: true });
    }
  }
  /** @type {[string, string][]} */
  const outside = [
    ['crypto', 'randomness'],
    ['performance', 'clock'],
    ['Intl', 'locale'],
    ['process', 'environment'],
    ['fetch', 'network'],
  ];
  for (const [name, what] of outside) {
    Object.defineProperty(globalThis, name, { get: deny(what), configurable: true });
  }
}

/** @param {string} file */
function closureOf(file) {
  const seen = new Set([file]);
  const pending = [file];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    for (const target of edges.get(next) ?? []) {
      if (!seen.has(target)) {
        seen.add(target);
        pending.push(target);
      }
    }
  }
  return [...seen].map((path) => relative(repositoryRoot, path)).sort(byCodePoint);
}

denyOutsideReads();
/** @typedef {{ source: string, text: string, closure: string[] } | { source: string, error: string }} Evaluation */
/** @type {Evaluation[]} */
const results = [];
for (const source of sources) {
  const path = resolve(repositoryRoot, source);
  refused.length = 0;
  try {
    // biome-ignore lint/performance/noAwaitInLoops: sources evaluate one after another so later ones reuse the modules earlier ones loaded.
    const { default: document } = await import(pathToFileURL(path).href);
    if (refused.length > 0) {
      throw new Error(`content may import only content modules, content libraries and JSON: ${refused.join('; ')}`);
    }
    results.push({ source, text: documentText(document), closure: closureOf(path) });
  } catch (error) {
    results.push({ source, error: error instanceof Error ? (error.stack ?? error.message) : String(error) });
  }
}
process.stdout.write(JSON.stringify(results));
