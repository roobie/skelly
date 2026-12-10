// A shared content library that Jsonnet sources still import keeps a TypeScript copy while content migrates (see
// `docs/decisions/0011-typescript-content.md`, "Migration"). Each pair must give equal values for every call below,
// so a change to one copy fails here until the other matches. A Jsonnet copy no Jsonnet source imports fails here too,
// since it should then be deleted and its pair dropped from `PAIRS`.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { documentText } from '../tools/content/canonical.mjs';
import { compileJsonnetFile, LIBRARY_ROOT, REPOSITORY_ROOT, SOURCE_ROOTS } from '../tools/jsonnet/index.mjs';

/**
 * @typedef {{
 *   jsonnet: string,
 *   typescript: string,
 *   cases: unknown[][],
 *   jsonnetCall: (args: string[]) => string,
 *   typescriptCall: (library: any, args: any[]) => unknown,
 * }} Pair
 * `cases` are argument lists. `jsonnetCall` writes a call of the Jsonnet library, bound to `lib`, on the arguments
 * named in `args`; `typescriptCall` makes the same call of the TypeScript module.
 */

const BASE = { style: 'work_site_block', lootContext: { usage: ['Industrial'], tier: 'Tier2', lowerTiers: true } };
const BAYS = [
  ['window_n', [1, 2, 0], 'n'],
  ['window_e', [9, 2, 3], 'e'],
];

/** @type {Pair[]} */
const PAIRS = [
  {
    jsonnet: 'tools/jsonnet/lib/storey-loot.libsonnet',
    typescript: 'tools/content/lib/storey-loot.ts',
    cases: [
      [{ usage: ['Industrial'] }, 'Tier1'],
      [{ usage: ['Military', 'Medical'], abundance: 'scarce' }, 'Tier3'],
    ],
    jsonnetCall: ([building, tier]) => `lib.context(${building}, ${tier})`,
    typescriptCall: (library, [building, tier]) => library.context(building, tier),
  },
  {
    jsonnet: 'tools/jsonnet/lib/window-slots.libsonnet',
    typescript: 'tools/content/lib/window-slots.ts',
    cases: [
      ['site', BASE, ['n', 'e'], 'casement', BAYS],
      ['house', BASE, ['s', 'w'], 'hinged', BAYS],
    ],
    jsonnetCall: ([prefix, base, faces, kind, bays]) =>
      `local bays = lib(${prefix}, ${base}, ${faces}, ${kind}); ` +
      `{ mapPieces: bays.mapPieces, slots: [bays.slot(bay[0], bay[1], bay[2]) for bay in ${bays}] }`,
    typescriptCall: (library, [prefix, base, faces, kind, bays]) => {
      const windows = library.windowSlots(prefix, base, faces, kind);
      return {
        mapPieces: windows.mapPieces,
        slots: bays.map((/** @type {[string, number[], string]} */ [id, at, face]) => windows.slot(id, at, face)),
      };
    },
  },
];

for (const pair of PAIRS) {
  test(`${pair.typescript} gives the values ${pair.jsonnet} gives`, async () => {
    const library = await import(pathToFileURL(join(REPOSITORY_ROOT, pair.typescript)).href);
    const directory = mkdtempSync(join(tmpdir(), 'content-library-pair-'));
    try {
      for (const [index, args] of pair.cases.entries()) {
        const source = join(directory, `case-${index}.jsonnet`);
        const names = args.map((_, n) => `args[${n}]`);
        writeFileSync(
          source,
          `local lib = import '${pair.jsonnet}';\nlocal args = ${JSON.stringify(args)};\n${pair.jsonnetCall(names)}\n`,
        );
        const fromJsonnet = documentText(JSON.parse(compileJsonnetFile(source, REPOSITORY_ROOT)));
        assert.equal(documentText(pair.typescriptCall(library, args)), fromJsonnet, `case ${index}`);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

const JSONNET_SOURCE = /\.(?:jsonnet|libsonnet)$/;

test('every paired Jsonnet library still has a Jsonnet importer', () => {
  const sources = [...SOURCE_ROOTS, LIBRARY_ROOT].flatMap((root) =>
    readdirSync(join(REPOSITORY_ROOT, root), { recursive: true, encoding: 'utf8' })
      .filter((path) => JSONNET_SOURCE.test(path) && !path.split('/').includes('node_modules'))
      .map((path) => readFileSync(join(REPOSITORY_ROOT, root, path), 'utf8')),
  );
  for (const pair of PAIRS) {
    assert.ok(
      sources.some((text) => text.includes(`'${pair.jsonnet}'`)),
      `${pair.jsonnet} has no Jsonnet importer left; delete it and its pair`,
    );
  }
});
