import assert from 'node:assert/strict';
import fs, {
  closeSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import stripJsonComments from 'strip-json-comments';
import {
  checkedBatchPaths,
  compileJsonnetSources,
  compileOutputs,
  formatJson,
  removeOrphanedOutputs,
  selectWithin,
} from './compile.mjs';
import { compileJsonnetFile, REPOSITORY_ROOT } from './index.mjs';

const NO_SOURCES = /No content sources/;
const OUTSIDE_CONTENT = /may import only content modules, content libraries and JSON/;
const OUTSIDE_READ = /content reads no (?:randomness|clock|locale)/;
const IMPORTS_TYPESCRIPT_OUTPUT = /a TypeScript source's output/;
const UNKNOWN_COMPILE_ORDER = /its compile order is unknown/;
const MID_EDIT = /mid-edit/;
const CANNOT_CHECK = /cannot be checked/;
const BATCH_DIAGNOSTICS = /Biome emitted diagnostics/;
const IGNORED_BATCH_PATH = /Biome did not process packages\/deadvox\/dist\/ignored.json/;

test('a partial compile selects only sources inside its directories and refuses an empty selection', () => {
  const files = [
    { source: 'alpha/one.jsonnet', output: 'alpha/one.json' },
    { source: 'alpha/deep/two.jsonnet', output: 'alpha/deep/two.json' },
    { source: 'alphabet/three.jsonnet', output: 'alphabet/three.json' },
    { source: 'beta/four.jsonnet', output: 'beta/four.json' },
  ];
  assert.deepEqual(
    selectWithin(files, ['alpha', 'beta']).map(({ source }) => source),
    ['alpha/one.jsonnet', 'alpha/deep/two.jsonnet', 'beta/four.jsonnet'],
  );
  assert.throws(() => selectWithin(files, ['gamma']), NO_SOURCES);
});

test('a partial compile cannot be checked against the full-set manifest', async () => {
  await assert.rejects(compileJsonnetSources({ within: ['alpha'], check: true }), CANNOT_CHECK);
});

test('formatter preserves a generated document larger than the subprocess default output buffer', () => {
  const document = { rows: Array.from({ length: 16_384 }, () => 'fixture'.repeat(16)) };
  const source = JSON.stringify(document);
  const formatted = formatJson(source, 'packages/deadvox/mods/fixture.pack/fixture.json');
  assert.deepEqual(JSON.parse(formatted), document);
});

function biomeMaxSize() {
  const config = JSON.parse(stripJsonComments(readFileSync(join(REPOSITORY_ROOT, 'biome.jsonc'), 'utf8')));
  return config.files?.maxSize;
}

test('a lone exact-limit output uses the stdin formatter', async () => {
  const root = mkdtempSync(join(tmpdir(), 'jsonnet-exact-limit-format-test-'));
  try {
    const file = { source: 'content/exact.jsonnet', output: 'content/exact.json' };
    const maxSize = biomeMaxSize();
    assert.equal(typeof maxSize, 'number');
    mkdirSync(join(root, 'content'), { recursive: true });
    writeFileSync(join(root, file.source), "{ large: '' }\n");
    const overhead = Buffer.byteLength(compileJsonnetFile(join(root, file.source), root));
    writeFileSync(join(root, file.source), `{ large: std.repeat('x', ${maxSize - overhead}) }\n`);

    assert.equal(Buffer.byteLength(compileJsonnetFile(join(root, file.source), root)), maxSize);
    await compileOutputs([file], { repositoryRoot: root, cacheDirectory: join(root, 'cache') });
    assert.ok(
      readFileSync(join(root, file.output), 'utf8') ===
        formatJson(compileJsonnetFile(join(root, file.source), root), file.output),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an exact-limit output in a mixed formatter batch uses the stdin formatter', async () => {
  const root = mkdtempSync(join(tmpdir(), 'jsonnet-oversized-format-test-'));
  try {
    const files = Array.from({ length: availableParallelism() + 1 }, (_, index) => ({
      source: `content/${index}.jsonnet`,
      output: `content/${index}.json`,
    }));
    const [large, ...small] = files;
    assert.ok(large);
    const maxSize = biomeMaxSize();
    assert.equal(typeof maxSize, 'number');
    mkdirSync(join(root, 'content'), { recursive: true });
    writeFileSync(join(root, large.source), "{ large: '' }\n");
    const overhead = Buffer.byteLength(compileJsonnetFile(join(root, large.source), root));
    writeFileSync(join(root, large.source), `{ large: std.repeat('x', ${maxSize - overhead}) }\n`);
    for (const file of small) {
      writeFileSync(join(root, file.source), '{ small: true }\n');
    }

    assert.equal(Buffer.byteLength(compileJsonnetFile(join(root, large.source), root)), maxSize);
    await compileOutputs(files, { repositoryRoot: root, cacheDirectory: join(root, 'cache') });

    assert.ok(
      readFileSync(join(root, large.output), 'utf8') ===
        formatJson(compileJsonnetFile(join(root, large.source), root), large.output),
    );
    assert.ok(
      (await compileOutputs(files, { repositoryRoot: root, cacheDirectory: join(root, 'cache') })).every(
        ({ reused }) => reused,
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an unrecognised formatter diagnostic rejects a batch', () => {
  assert.throws(
    () => checkedBatchPaths(['content/example.json'], 'Files processed:\n  - content/example.json\nFound 1 warning.'),
    BATCH_DIAGNOSTICS,
  );
});

test('an output ignored by Biome fails a mixed formatter batch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'jsonnet-ignored-format-test-'));
  try {
    const files = Array.from({ length: availableParallelism() + 1 }, (_, index) => ({
      source: `content/${index}.jsonnet`,
      output: index === 0 ? 'packages/deadvox/dist/ignored.json' : `content/${index}.json`,
    }));
    mkdirSync(join(root, 'content'), { recursive: true });
    mkdirSync(join(root, 'packages/deadvox/dist'), { recursive: true });
    for (const file of files) {
      writeFileSync(join(root, file.source), '{ ignored: true }\n');
    }

    await assert.rejects(
      compileOutputs(files, { repositoryRoot: root, cacheDirectory: join(root, 'cache') }),
      IGNORED_BATCH_PATH,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const OTHER = { source: 'content/other.jsonnet', output: 'content/other.json' };
const FILES = [{ source: 'content/main.jsonnet', output: 'content/main.json' }, OTHER];

/** @typedef {import('./compile.mjs').OutputResult} OutputResult */
/** @typedef {{ source: string, output: string }} SourceFile */
/**
 * @typedef {{
 *   root: string,
 *   compile: (extra?: SourceFile[]) => Promise<OutputResult[]>,
 *   read: (output: string) => unknown,
 * }} Fixture
 * `extra` sources compile after the fixture's own.
 */

/**
 * A throwaway repository root: `main` reaches `deep.libsonnet` only through `shared.libsonnet`; `other` does not.
 * @param {(fixture: Fixture) => Promise<void>} body
 */
function withFixture(body) {
  const root = mkdtempSync(join(tmpdir(), 'jsonnet-cache-test-'));
  const cacheDirectory = join(root, 'cache');
  mkdirSync(join(root, 'content/lib'), { recursive: true });
  writeFileSync(join(root, 'content/lib/deep.libsonnet'), '{ value: 1 }\n');
  writeFileSync(join(root, 'content/lib/shared.libsonnet'), "{ deep: import 'deep.libsonnet' }\n");
  writeFileSync(join(root, 'content/main.jsonnet'), "{ value: (import 'lib/shared.libsonnet').deep.value }\n");
  writeFileSync(join(root, 'content/other.jsonnet'), '{ other: true }\n');
  const compile = () => compileOutputs(FILES, { repositoryRoot: root, cacheDirectory });
  /** @param {string} output */
  const read = (output) => /** @type {unknown} */ (JSON.parse(readFileSync(join(root, output), 'utf8')));
  return Promise.resolve(body({ root, compile, read })).finally(() => rmSync(root, { recursive: true, force: true }));
}

/** @param {OutputResult[]} results */
const reusedFlags = (results) => results.map(({ reused }) => reused);

test('an importing compiler sees complete JSON while a generated output is being written', async ({ mock }) =>
  withFixture(async ({ root, compile, read }) => {
    await compile();
    const target = join(root, 'content/other.json');
    const reader = join(root, 'content/reader.jsonnet');
    writeFileSync(reader, "import 'other.json'\n");
    const evaluateReader = () => JSON.parse(compileJsonnetFile(reader, root));
    assert.deepEqual(evaluateReader(), { other: true });
    writeFileSync(join(root, OTHER.source), '{ other: false }\n');

    /** @type {unknown[]} */
    const observations = [];
    const originalWrite = fs.writeFileSync;
    /** @type {typeof fs.writeFileSync} */
    const interceptedWrite = (path, data, options) => {
      if (typeof path !== 'string' || !path.startsWith(target)) {
        return originalWrite(path, data, options);
      }
      // Force the importing process into the interval after open truncates the write destination, before any bytes.
      const descriptor = openSync(path, 'w');
      try {
        try {
          observations.push(evaluateReader());
        } catch (error) {
          observations.push(error);
        }
        return originalWrite(descriptor, data, options);
      } finally {
        closeSync(descriptor);
      }
    };
    mock.method(fs, 'writeFileSync', interceptedWrite);
    syncBuiltinESMExports();
    try {
      await compileOutputs([OTHER], { repositoryRoot: root, cacheDirectory: join(root, 'cache') });
    } finally {
      mock.restoreAll();
      syncBuiltinESMExports();
    }
    assert.deepEqual(observations, [{ other: true }]);
    assert.deepEqual(evaluateReader(), { other: false });
    assert.deepEqual(read(OTHER.output), { other: false });
  }));

test('a second compile with unchanged inputs reuses every output', () =>
  withFixture(async ({ compile, read }) => {
    assert.deepEqual(reusedFlags(await compile()), [false, false]);
    assert.deepEqual(reusedFlags(await compile()), [true, true]);
    assert.deepEqual(read('content/main.json'), { value: 1 });
  }));

test('a compile reports the transitive imports of every output as its inputs, fresh or reused', () =>
  withFixture(async ({ compile }) => {
    /** @param {OutputResult[]} results */
    const mainInputs = (results) => results.find(({ target }) => target.endsWith('content/main.json'))?.inputs;
    const fresh = await compile();
    const reused = await compile();
    for (const results of [fresh, reused]) {
      assert.ok(
        ['content/main.jsonnet', 'content/lib/shared.libsonnet', 'content/lib/deep.libsonnet'].every((path) =>
          mainInputs(results)?.includes(path),
        ),
      );
    }
  }));

test('a recompile that yields the same bytes leaves the output unwritten and says so', () =>
  withFixture(async ({ root, compile }) => {
    await compile();
    const target = join(root, 'content/main.json');
    const before = statSync(target).mtimeMs;
    writeFileSync(
      join(root, 'content/main.jsonnet'),
      "// Reworded.\n{ value: (import 'lib/shared.libsonnet').deep.value }\n",
    );
    const main = (await compile()).find((result) => result.target === target);
    assert.deepEqual({ reused: main?.reused, written: main?.written }, { reused: false, written: false });
    assert.equal(statSync(target).mtimeMs, before);
    writeFileSync(join(root, 'content/lib/deep.libsonnet'), '{ value: 2 }\n');
    assert.equal((await compile()).find((result) => result.target === target)?.written, true);
  }));

test('orphan removal deletes only outputs it wrote whose sources are gone, never a checkout landing first', () =>
  withFixture(async ({ root, compile }) => {
    await compile();
    const options = { repositoryRoot: root, cacheDirectory: join(root, 'cache') };
    // A checkout writes a new pack's output before its source, and the compile ran in between.
    const landing = { source: 'content/landing.jsonnet', output: 'content/landing.json' };
    writeFileSync(join(root, landing.output), '{ "landing": true }\n');
    const [main] = FILES;
    assert.ok(main, 'the fixture has a main source');
    // `other` dropped out of the source list, but its source is back by the time orphans are removed.
    assert.deepEqual(removeOrphanedOutputs([...FILES, landing], [main], options), []);
    rmSync(join(root, OTHER.source));
    assert.deepEqual(removeOrphanedOutputs([...FILES, landing], [main], options), [join(root, OTHER.output)]);
    assert.equal(readFileSync(join(root, landing.output), 'utf8'), '{ "landing": true }\n');
  }));

test('editing a transitively imported libsonnet recompiles only the outputs that import it', () =>
  withFixture(async ({ root, compile, read }) => {
    await compile();
    writeFileSync(join(root, 'content/lib/deep.libsonnet'), '{ value: 2 }\n');
    assert.deepEqual(reusedFlags(await compile()), [false, true]);
    assert.deepEqual(read('content/main.json'), { value: 2 });
  }));

test('a new file that an import now resolves to recompiles the outputs that import it', () =>
  withFixture(async ({ root, compile, read }) => {
    // Resolved under the search path, so a file beside the importer at the same relative path takes precedence.
    writeFileSync(join(root, 'content/main.jsonnet'), "{ value: (import 'content/lib/deep.libsonnet').value }\n");
    await compile();
    mkdirSync(join(root, 'content/content/lib'), { recursive: true });
    writeFileSync(join(root, 'content/content/lib/deep.libsonnet'), '{ value: 3 }\n');
    assert.deepEqual(reusedFlags(await compile()), [false, true]);
    assert.deepEqual(read('content/main.json'), { value: 3 });
  }));

const COPIED_FILES = [
  'tools/jsonnet/compile.mjs',
  'tools/jsonnet/index.mjs',
  'tools/jsonnet/runtime.json',
  'biome.jsonc',
  '.gitignore',
];
const LINKED_PATHS = ['node_modules', 'tools/jsonnet/bin', 'tools/lint', 'tools/content'];

test('a formatter config added beside a cached output leaves it equal to a cold compile', async () => {
  // The compiler modules run from a throwaway checkout, because the formatter resolves paths against the checkout
  // that holds them; a fixture outside it could not show what the formatter would discover there.
  const root = mkdtempSync(join(tmpdir(), 'jsonnet-format-test-'));
  try {
    mkdirSync(join(root, 'tools/jsonnet'), { recursive: true });
    mkdirSync(join(root, 'content'));
    // An empty marker, never a repository: the formatter's VCS integration needs a root, and no git command runs.
    mkdirSync(join(root, '.git'));
    for (const path of COPIED_FILES) {
      copyFileSync(join(REPOSITORY_ROOT, path), join(root, path));
    }
    for (const path of LINKED_PATHS) {
      symlinkSync(join(REPOSITORY_ROOT, path), join(root, path));
    }
    const compiler = await import(pathToFileURL(join(root, 'tools/jsonnet/compile.mjs')).href);
    const { evaluateJsonnetFile } = await import(pathToFileURL(join(root, 'tools/jsonnet/index.mjs')).href);
    const file = { source: 'content/main.jsonnet', output: 'content/main.json' };
    writeFileSync(join(root, file.source), '{ rows: [std.repeat("row", 8) for _ in std.range(1, 20)] }\n');
    const compile = () =>
      compiler.compileOutputs([file], { repositoryRoot: root, cacheDirectory: join(root, 'cache') });
    await compile();
    writeFileSync(join(root, 'content/biome.json'), '{ "root": false, "formatter": { "indentWidth": 7 } }\n');
    await compile();
    const target = join(root, file.output);
    const cold = compiler.formatJson(await evaluateJsonnetFile(file.source, root), target);
    assert.equal(readFileSync(target, 'utf8'), cold);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an output changed on disk since its compile is rewritten even when its inputs are unchanged', () =>
  withFixture(async ({ root, compile, read }) => {
    await compile();
    writeFileSync(join(root, 'content/main.json'), '{ "value": 99 }\n');
    assert.deepEqual(reusedFlags(await compile()), [false, true]);
    assert.deepEqual(read('content/main.json'), { value: 1 });
  }));

const MODULE = { source: 'packages/mods/fixture/main.content.ts', output: 'packages/mods/fixture/main.json' };

/**
 * A throwaway repository root holding one TypeScript content module, which reaches `deep.json` only through `lib.ts`,
 * beside the Jsonnet fixture's `other`.
 * @param {(fixture: Fixture) => Promise<void>} body
 */
function withModuleFixture(body) {
  const root = mkdtempSync(join(tmpdir(), 'content-module-test-'));
  const cacheDirectory = join(root, 'cache');
  const directory = join(root, 'packages/mods/fixture');
  mkdirSync(directory, { recursive: true });
  mkdirSync(join(root, 'content'));
  writeFileSync(join(root, OTHER.source), '{ other: true }\n');
  writeFileSync(join(directory, 'deep.json'), '{ "value": 1 }\n');
  writeFileSync(
    join(directory, 'lib.ts'),
    "import deep from './deep.json' with { type: 'json' };\nexport const value: number = deep.value;\n",
  );
  writeFileSync(
    join(directory, 'main.content.ts'),
    "import { value } from './lib.ts';\nexport default { z: value, a: { b: 1, a: [] } };\n",
  );
  /** @param {SourceFile[]} [extra] */
  const compile = (extra = []) => compileOutputs([MODULE, OTHER, ...extra], { repositoryRoot: root, cacheDirectory });
  /** @param {string} output */
  const read = (output) => /** @type {unknown} */ (JSON.parse(readFileSync(join(root, output), 'utf8')));
  return Promise.resolve(body({ root, compile, read })).finally(() => rmSync(root, { recursive: true, force: true }));
}

test('a TypeScript module prints its keys sorted, as Jsonnet does, so its bytes do not depend on authoring order', () =>
  withModuleFixture(async ({ root, compile }) => {
    // JavaScript enumerates integer-like keys first and in numeric order, and compares strings by UTF-16 code unit;
    // Jsonnet puts "10" before "2", and U+E000 before U+1F600.
    writeFileSync(
      join(root, MODULE.source),
      "export default { '\\u{1F600}': 1, '\\u{E000}': 1, z: 1, '2': 1, '10': 1, a: { b: 1, a: [] } };\n",
    );
    await compile();
    const text = readFileSync(join(root, MODULE.output), 'utf8');
    const keys = ['"10"', '"2"', '"a"', '"a": []', '"b": 1', '"z"', '"\u{E000}"', '"\u{1F600}"'];
    const order = keys.map((key) => text.indexOf(key));
    assert.ok(!order.includes(-1));
    assert.deepEqual(
      order,
      order.toSorted((a, b) => a - b),
    );
  }));

test('a TypeScript output is reused until a file in its import closure changes', () =>
  withModuleFixture(async ({ root, compile, read }) => {
    assert.deepEqual(reusedFlags(await compile()), [false, false]);
    assert.deepEqual(reusedFlags(await compile()), [true, true]);
    writeFileSync(join(root, 'packages/mods/fixture/deep.json'), '{ "value": 2 }\n');
    const results = await compile();
    assert.deepEqual(reusedFlags(results), [false, true]);
    assert.deepEqual(read(MODULE.output), { a: { a: [], b: 1 }, z: 2 });
    assert.ok(results[0]?.inputs?.includes('packages/mods/fixture/deep.json'));
  }));

test('a TypeScript module that runs code from outside content fails the compile', () =>
  withModuleFixture(async ({ root, compile }) => {
    mkdirSync(join(root, 'tools'));
    writeFileSync(join(root, 'tools/clock.ts'), 'export const now = (): number => 1;\n');
    writeFileSync(
      join(root, MODULE.source),
      "import { now } from '../../../tools/clock.ts';\nexport default { at: now() };\n",
    );
    await assert.rejects(compile(), OUTSIDE_CONTENT);
  }));

test('a TypeScript module whose import resolution its cache key cannot hold fails the compile', async () => {
  const sources = [
    // Package metadata, which is not in the closure, picks the file.
    "import { value } from '#lib';\nexport default { value };\n",
    // A file that does not exist yet leaves nothing in the closure to change when it appears.
    "const value = await import('./later.json', { with: { type: 'json' } }).catch(() => 1);\nexport default { value };\n",
  ];
  for (const source of sources) {
    // biome-ignore lint/performance/noAwaitInLoops: each case gets its own throwaway root.
    await withModuleFixture(async ({ root, compile }) => {
      writeFileSync(join(root, 'package.json'), '{ "imports": { "#lib": "./packages/mods/fixture/lib.ts" } }\n');
      writeFileSync(join(root, MODULE.source), source);
      await assert.rejects(compile(), OUTSIDE_CONTENT);
    });
  }
});

test('a TypeScript module that reads JSON which gains a TypeScript source fails the compile, cached or not', () =>
  withModuleFixture(async ({ root, compile }) => {
    // Every module evaluates before any TypeScript output is written, so it would read the last compile's bytes.
    const second = { source: 'packages/mods/fixture/second.content.ts', output: 'packages/mods/fixture/second.json' };
    writeFileSync(join(root, second.output), '{ "value": 1 }\n');
    writeFileSync(
      join(root, MODULE.source),
      "import second from './second.json' with { type: 'json' };\nexport default { second };\n",
    );
    await compile();
    writeFileSync(join(root, second.source), 'export default { value: 2 };\n');
    await assert.rejects(compile([second]), OUTSIDE_CONTENT);
  }));

test('a TypeScript output follows a Jsonnet output it imports that the same compile rewrote', () =>
  withModuleFixture(async ({ root, compile, read }) => {
    // A second Jsonnet importer has the compile hash the output before rewriting it.
    const importer = { source: 'content/importer.jsonnet', output: 'content/importer.json' };
    writeFileSync(join(root, importer.source), "import 'other.json'\n");
    // As a tracked output is, so the compiler can list the importer's closure before `other` compiles.
    writeFileSync(join(root, OTHER.output), '{ "other": true }\n');
    writeFileSync(
      join(root, MODULE.source),
      "import other from '../../../content/other.json' with { type: 'json' };\nexport default other;\n",
    );
    // The first compile can leave the module uncached (see `tools/jsonnet/compile.mjs`, `evaluatedKey`), the second not.
    await compile([importer]);
    await compile([importer]);
    assert.equal((await compile([importer]))[0]?.reused, true);
    writeFileSync(join(root, OTHER.source), '{ other: 2 }\n');
    await compile([importer]);
    assert.deepEqual(read(MODULE.output), { other: 2 });
  }));

test('an output a failed compile wrote is reported as written by the next compile that succeeds', () =>
  withModuleFixture(async ({ root, compile }) => {
    await compile();
    const module = readFileSync(join(root, MODULE.source), 'utf8');
    writeFileSync(join(root, OTHER.source), '{ other: 2 }\n');
    writeFileSync(join(root, MODULE.source), "throw new Error('mid-edit');\n");
    await assert.rejects(compile(), MID_EDIT);
    writeFileSync(join(root, MODULE.source), module);
    const [, recovered] = await compile();
    assert.equal(recovered?.written, true);
    const [, settled] = await compile();
    assert.equal(settled?.written, false);
  }));

test('a TypeScript module that reads the clock, randomness or locale fails the compile even past the lint', async () => {
  const reads = [
    'const draw = Math.random;\nexport default { value: draw() };\n',
    'export default { at: new Date().getTime() };\n',
    "export default { at: new Intl.DateTimeFormat('en-GB').format() };\n",
  ];
  for (const read of reads) {
    // biome-ignore lint/performance/noAwaitInLoops: each case gets its own throwaway root.
    await withModuleFixture(async ({ root, compile }) => {
      writeFileSync(join(root, MODULE.source), read);
      await assert.rejects(compile(), OUTSIDE_READ);
    });
  }
});

test('a Jsonnet source that may import a TypeScript output fails the compile with the cache disabled', async () => {
  /** @type {[string, RegExp][]} */
  const cases = [
    [`import '../${MODULE.output}'\n`, IMPORTS_TYPESCRIPT_OUTPUT],
    // The compiler cannot list a closure with a missing import, though the lazy branch never evaluates it.
    [`if true then import '../${MODULE.output}' else import 'missing.libsonnet'\n`, UNKNOWN_COMPILE_ORDER],
  ];
  // biome-ignore lint/style/noProcessEnv: an inherited Jsonnet search path is what disables the cache.
  const environment = process.env;
  const inherited = environment.JSONNET_PATH;
  for (const [source, refusal] of cases) {
    // biome-ignore lint/performance/noAwaitInLoops: each case gets its own throwaway root.
    await withModuleFixture(async ({ root, compile }) => {
      await compile();
      writeFileSync(join(root, OTHER.source), source);
      environment.JSONNET_PATH = root;
      try {
        await assert.rejects(compile(), refusal);
      } finally {
        if (inherited === undefined) {
          Reflect.deleteProperty(environment, 'JSONNET_PATH');
        } else {
          environment.JSONNET_PATH = inherited;
        }
      }
    });
  }
});
