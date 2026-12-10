// Evaluates TypeScript content modules in this one process and prints, as JSON, each one's output document and the
// import closure Node resolved for it. The content compile runs it as a child, so every compile starts with an empty
// module cache and the hook below sees every import. See `tools/jsonnet/compile.mjs`, `evaluateTypeScriptSources`.
// Usage: node tools/content/evaluate.mjs <repository root> <source>...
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
// Code a content module may run: content modules and libraries beside them in the mod roots, and the shared libraries.
// Anything else a module imports at run time would make its output depend on code the content rules do not cover.
// A type-only import is erased before Node resolves it, so it never reaches the hook.
const RUNNABLE_ROOTS = ['packages/deadvox/mods', 'packages/mods', 'tools/content/lib'].map(
  (path) => `${resolve(repositoryRoot, path)}${sep}`,
);
const CONTENT_SUFFIX = '.content.ts';

/** @param {string} path */
function runnable(path) {
  if (path.endsWith('.json')) {
    return true;
  }
  return path.endsWith('.ts') && (path.endsWith(CONTENT_SUFFIX) || RUNNABLE_ROOTS.some((r) => path.startsWith(r)));
}

/** @type {Map<string, Set<string>>} */
const edges = new Map();
/** @type {string[]} */
const refused = [];
registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    if (context.parentURL?.startsWith('file:')) {
      const importer = fileURLToPath(context.parentURL);
      const imported = resolved.url.startsWith('file:') ? fileURLToPath(resolved.url) : resolved.url;
      if (!runnable(imported)) {
        refused.push(`${relative(repositoryRoot, importer)} imports ${specifier}`);
      }
      const targets = edges.get(importer) ?? new Set();
      targets.add(imported);
      edges.set(importer, targets);
    }
    return resolved;
  },
});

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
