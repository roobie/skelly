// biome-ignore-all lint/suspicious/noMisplacedAssertion: standalone Node browser contract
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { launchChromium } from './chromium.mjs';
import { createStageServer, listeningPort } from './stageServer.mjs';
import { exitOnTimeout, withEngine } from './vehicle-feasibility-browser.mjs';
import { CONTACT_GROUP_PREFIX, defaultGroups, FEASIBILITY_ENGINES } from './vehicle-feasibility-groups.mjs';

exitOnTimeout();

/**
 * @import { Browser } from 'playwright'
 * @import * as ContactModels from '../../src/debug/driveSpike/contactModels.ts'
 * @import * as Runner from '../../src/feasibility/runner.ts'
 * @import * as Trace from '../../src/feasibility/trace.ts'
 * @import * as Fingerprint from '../../tools/simulationFingerprint.ts'
 */

const { firefox, webkit } = await import('playwright');

/** A group's name is the first word of its step; the rest are the engines the step is limited to. */
const groupNames = [...new Set(defaultGroups.map((step) => step.slice(0, `${step} `.indexOf(' '))))];
const groups = [...groupNames, 'local-rapier'];
const args = process.argv.slice(2);
const group = args[0] !== undefined && groups.includes(args[0]) ? args.shift() : undefined;
assert(
  args.every((engine) => engine === 'node' || FEASIBILITY_ENGINES.includes(engine)),
  `usage: vehicle-feasibility.mjs [${groups.join('|')}] [node|chromium|firefox|webkit ...]`,
);
const selected = args;
const selectedGroups = group === undefined ? groupNames : [group];

const root = fileURLToPath(new URL('../..', import.meta.url));
const vite = await createStageServer({
  configFile: false,
  root,
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { host: '127.0.0.1', port: 0 },
});
const artifactDirectory = new URL('../../test-results/vehicle-feasibility/', import.meta.url);
/** @param {readonly number[]} samples */
const timingSummary = (samples) => {
  const ordered = [...samples].sort((a, b) => a - b);
  /** @param {number} fraction */
  const percentile = (fraction) => ordered[Math.ceil(ordered.length * fraction) - 1];
  return { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), max: ordered.at(-1) };
};
/** @param {ReturnType<typeof Runner.runSuite>} suite */
const summarize = (suite) => ({
  tickRealMilliseconds: timingSummary(suite.regular.tickRealMilliseconds),
  admissionRealMilliseconds: suite.regular.admissionRealMilliseconds,
  restoreRealMilliseconds: suite.restored.restoreRealMilliseconds,
  compressedSimSecondsPerRealSecond: suite.compressed.simSecondsPerRealSecond,
  work: suite.regular.work,
  differences: suite.differences,
});
/** @type {Readonly<Record<string, () => Promise<Browser>>>} */
const engines = {
  chromium: () => launchChromium('vehicle-feasibility'),
  firefox: () => firefox.launch(),
  webkit: () => webkit.launch(),
};
try {
  await vite.listen();
  await mkdir(artifactDirectory, { recursive: true });
  const contactGroups = selectedGroups.filter((name) => name.startsWith(CONTACT_GROUP_PREFIX));
  if (selectedGroups.includes('driving') || contactGroups.length > 0) {
    const { runContactReplays, runDrivingProbes } = await import('./vehicle-driving.mjs');
    const { CONTACT_MODEL_NAMES } = /** @type {typeof ContactModels} */ (
      await vite.ssrLoadModule('/src/debug/driveSpike/contactModels.ts')
    );
    // A contact model without a group would never be compared across engines.
    assert.deepEqual(
      new Set(groupNames.filter((name) => name.startsWith(CONTACT_GROUP_PREFIX))),
      new Set(CONTACT_MODEL_NAMES.map((model) => `${CONTACT_GROUP_PREFIX}${model}`)),
      'a contact group for each contact model',
    );
    if (selectedGroups.includes('driving')) {
      await runDrivingProbes(vite, engines, selected);
    }
    for (const name of contactGroups) {
      const model = /** @type {ContactModels.ContactModelName} */ (name.slice(CONTACT_GROUP_PREFIX.length));
      // biome-ignore lint/performance/noAwaitInLoops: models run serially to avoid competing workloads
      await runContactReplays(vite, engines, selected, model);
    }
  }
  if (selectedGroups.includes('f64') || selectedGroups.includes('local-rapier')) {
    const { runLocal } = await import('../../tools/rapier-f64/local.mjs');
    await runLocal(vite, engines, selected, group === 'local-rapier');
  }
  if (selectedGroups.includes('moving-body')) {
    const { runSuite } = /** @type {typeof Runner} */ (await vite.ssrLoadModule('/src/feasibility/runner.ts'));
    const { firstDivergence } = /** @type {typeof Trace} */ (await vite.ssrLoadModule('/src/feasibility/trace.ts'));
    const fingerprint = /** @type {typeof Fingerprint} */ (await vite.ssrLoadModule('/tools/simulationFingerprint.ts'));
    const graph = await fingerprint.collectSimulationSourceGraph(fingerprint.FEASIBILITY_ENTRIES, root, {
      resolve: async (specifier, importer) => (await vite.pluginContainer.resolveId(specifier, importer))?.id,
      readFile: (path) => readFile(path, 'utf8'),
    });
    const build = fingerprint.fingerprintSimulationSourceMap(graph.sources);
    const wasm = await readFile(new URL('../../vendor/rapier-f64/rapier_wasm3d_bg.wasm', import.meta.url));
    const identities = {
      packageLockSha256: createHash('sha256')
        .update(await readFile(new URL('../../../../package-lock.json', import.meta.url)))
        .digest('hex'),
      sourceFingerprint: build,
      rapierWasmSha256: createHash('sha256').update(wasm).digest('hex'),
      rapierRole: 'selected f64 build; diagnostic agreement measured by runLocal',
    };
    const baseline = runSuite(build);
    await writeFile(
      new URL('node.json', artifactDirectory),
      JSON.stringify({ engine: process.version, identities, suite: baseline }),
    );
    await writeFile(
      new URL('node-summary.json', artifactDirectory),
      JSON.stringify({ engine: process.version, ...summarize(baseline) }, null, 2),
    );
    assert.deepEqual(baseline.differences, [null, null, null], 'Node schedule/restore agreement');
    const port = listeningPort(vite);
    for (const engine of (selected.length > 0 ? selected : Object.keys(engines)).filter((name) => name !== 'node')) {
      const launch = Object.hasOwn(engines, engine) ? engines[engine] : undefined;
      assert(launch, `Unknown engine: ${engine}`);
      // biome-ignore lint/performance/noAwaitInLoops: serialize engines so timing samples do not compete with each other
      await withEngine(engine, launch, async (browser) => {
        const page = await browser.newPage();
        await page.goto(`http://127.0.0.1:${port}/test/browser/vehicle-feasibility.html`);
        /** @type {ReturnType<typeof Runner.runSuite>} */
        const suite = JSON.parse(
          await page.evaluate(async (identity) => {
            const { runSuite: browserSuite } = await import('/src/feasibility/runner.ts');
            // Transport the exact traces as JSON instead of Playwright's recursive object protocol.
            return JSON.stringify(browserSuite(identity));
          }, build),
        );
        const difference = firstDivergence(baseline.regular.traces, suite.regular.traces) ?? null;
        await writeFile(
          new URL(`${engine}.json`, artifactDirectory),
          JSON.stringify({
            engine,
            version: browser.version(),
            identities,
            difference,
            suite,
          }),
        );
        await writeFile(
          new URL(`${engine}-summary.json`, artifactDirectory),
          JSON.stringify({ engine, version: browser.version(), difference, ...summarize(suite) }, null, 2),
        );
        assert.deepEqual(suite.differences, [null, null, null], `${engine} schedule/restore agreement`);
        assert.deepEqual(suite.regular.identity, baseline.regular.identity);
        assert.equal(difference, null, `${engine}: ${JSON.stringify(difference)}`);
      });
    }
  }
} finally {
  await vite.close();
}
