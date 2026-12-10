// Prints a TypeScript content source's default export as JSON with keys sorted, as Jsonnet prints its output.
// Usage: node tools/content/eval.mjs <path.ts>
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const sorted = (value) =>
  Array.isArray(value) ? value.map(sorted)
  : value !== null && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]))
    : value;

const { default: content } = await import(pathToFileURL(resolve(process.argv[2])).href);
process.stdout.write(JSON.stringify(sorted(content), null, 2) + '\n');
