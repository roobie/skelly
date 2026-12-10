// Prints a TypeScript content source's default export as JSON with keys sorted, as Jsonnet prints its output.
// Usage: node tools/content/eval.mjs <path.ts>
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { sortKeys } from './canonical.mjs';

const [source] = process.argv.slice(2);
if (!source) {
  throw new Error('usage: node tools/content/eval.mjs <path.ts>');
}
const { default: content } = await import(pathToFileURL(resolve(source)).href);
process.stdout.write(`${JSON.stringify(sortKeys(content), null, 2)}\n`);
