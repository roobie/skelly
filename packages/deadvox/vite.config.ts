import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { launcherModCatalogue } from '@skelly/engine/modCatalogue';
import { buildRevisionFromGit } from '@skelly/engine/packs';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { configDefaults, defineConfig } from 'vitest/config';
import { TEST_POOL } from '../../testPool.ts';
import { pagesAnalyticsPlugin } from '../../tools/pages-analytics/index.ts';
import { PRODUCT_ENTRY_PACK, selectAvailableProductPacks } from './src/product/packSelection.ts';
import { bundleStampPlugin, UNSTAMPED_BUNDLE_DEFINES } from './tools/bundleStampPlugin.ts';
import { contentRecompilePlugin, isPackManifest } from './tools/contentRecompilePlugin.ts';
import { declaredAssetGlobsPlugin } from './tools/declaredAssetGlobsPlugin.ts';
import { packageStylesheetsPlugin } from './tools/packageStylesheetsPlugin.ts';
import { bundledPackDefines, PACK_ROOT_BASE, readAvailablePacks } from './tools/readBundledPacks.ts';
import {
  fingerprintAfterHotChange,
  fingerprintSimulationSources,
  SIMULATION_ENTRIES,
  SIMULATION_EXCLUSIONS,
} from './tools/simulationFingerprint.ts';

const packageRoot = fileURLToPath(new URL('.', import.meta.url));
const availablePacks = readAvailablePacks(packageRoot);
const packs = selectAvailableProductPacks(availablePacks);
const packRoots = availablePacks.map(({ source }) => `${resolve(packageRoot, PACK_ROOT_BASE, source)}${sep}`);
/** Loading this config reads every file of every pack, for the pack defines and the save identity they carry. */
const readAtLoad = (target: string) => isPackManifest(target) || packRoots.some((root) => target.startsWith(root));
const packDefines = await bundledPackDefines(packs, PRODUCT_ENTRY_PACK);
const filesUnder = (directory: string, prefix: string): { name: string; path: string }[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relative = `${prefix}${entry.name}`;
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      return filesUnder(path, `${relative}/`);
    }
    if (entry.isFile()) {
      return [{ name: relative, path }];
    }
    return [];
  });
let buildRevision: string;
try {
  buildRevision = buildRevisionFromGit((args) =>
    execFileSync('git', [...args], {
      cwd: fileURLToPath(new URL('.', import.meta.url)),
      encoding: 'utf8',
    }),
  );
} catch {
  buildRevision = 'development';
}

// Base-pack identity is snapshotted at config load. Simulation source identity is refreshed on source HMR.
const saveFormatPath = resolve(packageRoot, '../engine/src/core/saveFormat.ts');
const buildRevisionDefine = '__SKELLY_BUILD_REVISION__';
const moduleQueryPattern = /[?#].*$/;
const simulationHashPlaceholder = '__SKELLY_SIMULATION_HASH__';
const simulationHashPattern = /__SKELLY_SIMULATION_HASH__(?=,)/g;
const simulationHashValuePattern = /^[0-9a-f]{64}$/;

function simulationFingerprintPlugin() {
  let simulationHash = '';
  let resolveModule: ((specifier: string, importer?: string) => Promise<string | undefined>) | undefined;
  let hmrRefresh: Promise<void> = Promise.resolve();
  const computeFingerprint = () => {
    if (!resolveModule) {
      throw new Error('Vite module resolver has not been initialized');
    }
    return fingerprintSimulationSources(
      SIMULATION_ENTRIES,
      packageRoot,
      {
        resolve: resolveModule,
        readFile(path) {
          return Promise.resolve(readFileSync(path, 'utf8'));
        },
        readBinary(path) {
          return Promise.resolve(readFileSync(path));
        },
      },
      { exclude: SIMULATION_EXCLUSIONS },
    );
  };

  return {
    name: 'skelly:simulation-source-fingerprint',
    enforce: 'pre' as const,
    async configResolved(config: import('vite').ResolvedConfig) {
      // Use Vite's own resolver so aliases, extension rules, and package conditions match the build graph.
      const viteResolve = config.createResolver();
      resolveModule = async (specifier, importer) => viteResolve(specifier, importer);
      simulationHash = await computeFingerprint();
    },
    transform(code: string, id: string) {
      if (resolve(id.replace(moduleQueryPattern, '')) !== saveFormatPath) {
        return;
      }
      const occurrences = code.match(simulationHashPattern)?.length ?? 0;
      if (occurrences !== 1) {
        throw new Error(`Expected one simulation hash placeholder in ${id}; found ${occurrences}`);
      }
      return code.replace(simulationHashPattern, JSON.stringify(simulationHash));
    },
    transformIndexHtml(html: string) {
      return html.replace(
        '</head>',
        `  <meta name="skelly-simulation-source-hash" content="${simulationHash}">\n</head>`,
      );
    },
    closeBundle() {
      const outputFiles = filesUnder(resolve(packageRoot, 'dist'), '').filter(({ name }) => name.endsWith('.js'));
      for (const { path } of outputFiles) {
        const code = readFileSync(path, 'utf8');
        if (code.includes(simulationHashPlaceholder)) {
          writeFileSync(path, code.replaceAll(simulationHashPlaceholder, JSON.stringify(simulationHash)));
        }
      }
      const builtSources = filesUnder(resolve(packageRoot, 'dist'), '')
        .filter(({ name }) => name.endsWith('.html') || name.endsWith('.js'))
        .map(({ path }) => readFileSync(path, 'utf8'));
      if (
        !(
          simulationHashValuePattern.test(simulationHash) &&
          builtSources.some((source) => source.includes(simulationHash))
        )
      ) {
        throw new Error('Production bundle is missing its 64-hex simulation hash');
      }
      if (builtSources.some((source) => source.includes(simulationHashPlaceholder))) {
        throw new Error('Production bundle contains an unreplaced simulation hash placeholder');
      }
    },
    async hotUpdate(
      this: { environment: import('vite').DevEnvironment },
      { type, server }: import('vite').HotUpdateOptions,
    ): Promise<import('vite').EnvironmentModuleNode[] | undefined> {
      let changed = false;
      const refresh = hmrRefresh.then(async () => {
        const nextHash = await fingerprintAfterHotChange(type, simulationHash, computeFingerprint);
        if (nextHash === undefined) {
          return;
        }
        simulationHash = nextHash;
        changed = true;
        const { moduleGraph, hot } = this.environment;
        for (const module of moduleGraph.getModulesByFile(saveFormatPath) ?? []) {
          moduleGraph.invalidateModule(module);
        }
        hot.send({ type: 'full-reload' });
      });
      hmrRefresh = refresh.catch((error: unknown) => {
        server.config.logger.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
      });
      await refresh;
      if (changed) {
        return [];
      }
      return undefined;
    },
  };
}

// The site launcher is a static page outside this bundle, so it reads the bundled mod list as a file beside the game.
function bundledModListPlugin() {
  const catalogue = JSON.parse(readFileSync(resolve(packageRoot, 'src/config/bundled-mods.json'), 'utf8'));
  const source = `${JSON.stringify(launcherModCatalogue(catalogue, readAvailablePacks(packageRoot)), null, 2)}\n`;
  return {
    name: 'skelly:bundled-mod-list',
    generateBundle(this: { emitFile: (file: { type: 'asset'; fileName: string; source: string }) => string }) {
      this.emitFile({ type: 'asset', fileName: 'bundled-mods.json', source });
    },
  };
}

// Tests that build whole worlds, city plans or scenario walks run only under SKELLY_SWEEPS, in the manual
// slow-test workflow; `AGENTS.md`, "Tests" says why. These files are slow throughout. A file that also holds fast
// tests keeps them in the default run and gates its slow cases with test/sweeps.ts, `sweepGroup`.
const SLOW_TEST_FILES = [
  'test/chargerInstrumentsLook.test.ts',
  'test/exploredSaveBudget.test.ts',
  'test/gauntletHqThreat.test.ts',
  'test/gauntletLoot.test.ts',
  'test/gauntletRoutes.test.ts',
  'test/holdoutRoads.test.ts',
  'test/holdoutSave.test.ts',
  'test/playtestLootChart.test.ts',
  'test/scenarioCertificate.test.ts',
  'test/scenarioStart.test.ts',
  'test/testHouseCharger.test.ts',
];
// biome-ignore lint/style/noProcessEnv: the slow-test gate is env-driven; see test/sweeps.ts.
const runSweeps = process.env.SKELLY_SWEEPS === '1';
const sweepCaseFiles = (): string[] =>
  readdirSync(resolve(packageRoot, 'test'))
    .filter((name) => name.endsWith('.test.ts'))
    .map((name) => `test/${name}`)
    .filter((path) => readFileSync(resolve(packageRoot, path), 'utf8').includes("from './sweeps.ts'"));
// The default run's one cap, for cases and hooks alike, is generous and never overridden per file: Vitest checks a
// synchronous case's time only after it returns, so a tight timer catches no hang and fails bounded work on a loaded
// machine. It is not zero because it still names an async case or hook that never settles.
const HANG_CAP_MS = 60_000;
// The gated run has no per-test timer: its work is bounded, so only the workflow's job timeout caps a hang.
const testFiles = runSweeps
  ? { include: [...new Set([...SLOW_TEST_FILES, ...sweepCaseFiles()])], testTimeout: 0 }
  : {
      include: ['test/**/*.test.ts'],
      exclude: [...configDefaults.exclude, ...SLOW_TEST_FILES],
      testTimeout: HANG_CAP_MS,
      hookTimeout: HANG_CAP_MS,
    };

// Tests that use shipped content reach engine and presentation internals through the packages' test-only
// subpaths, which resolve only under this condition. Vitest sets VITEST before it loads this config; the product dev server and build never
// enable it, and browser stages add it to the servers they create. See
// `docs/decisions/0009-content-defined-products.md`, "Package boundaries".
// Vitest gives each of its environments (`__vitest__` runs global setup) its own resolve options.
const engineTestResolve = { resolve: { conditions: ['skelly-test'] } };
const engineTestEnvironments =
  // biome-ignore lint/style/noProcessEnv: Vitest's documented runner marker.
  process.env.VITEST === 'true'
    ? // biome-ignore lint/style/useNamingConvention: Vitest names its global-setup environment.
      { environments: { client: engineTestResolve, ssr: engineTestResolve, __vitest__: engineTestResolve } }
    : {};

export default defineConfig({
  ...engineTestEnvironments,
  plugins: [
    // biome-ignore lint/style/noProcessEnv: publication tooling opts into the analytics described by its consent page.
    pagesAnalyticsPlugin(process.env.PAGES_ANALYTICS === '1'),
    simulationFingerprintPlugin(),
    packageStylesheetsPlugin(),
    bundleStampPlugin(packageRoot),
    bundledModListPlugin(),
    declaredAssetGlobsPlugin(packageRoot, packs),
    // A compile started under Vitest would rewrite tracked outputs beneath the running tests.
    // biome-ignore lint/style/noProcessEnv: Vitest's documented runner marker.
    ...(process.env.VITEST === 'true' ? [] : [contentRecompilePlugin(readAtLoad)]),
    // biome-ignore lint/style/noProcessEnv: HTTPS is an opt-in local development server mode.
    ...(process.env.SKELLY_HTTPS === '1' ? [basicSsl()] : []),
  ],
  define: {
    [buildRevisionDefine]: JSON.stringify(buildRevision),
    ...packDefines,
    ...UNSTAMPED_BUNDLE_DEFINES,
  },
  base: './', // served from /skelly/deadvox/ on GitHub Pages
  server: {
    fs: {
      // The runtime and presentation packages, mods and built assets live outside this project's own root; Vite's dev server
      // otherwise refuses to serve files from outside it.
      allow: [
        fileURLToPath(new URL('.', import.meta.url)),
        fileURLToPath(new URL('../engine', import.meta.url)),
        fileURLToPath(new URL('../presentation', import.meta.url)),
        fileURLToPath(new URL('../mods', import.meta.url)),
        fileURLToPath(new URL('../skelly-assets/built', import.meta.url)),
      ],
    },
  },
  build: {
    chunkSizeWarningLimit: 1000, // three.js
    rollupOptions: { input: ['index.html', 'controls.html', 'credits.html', 'sounds.html', 'map.html'] },
  },
  worker: { format: 'es' },
  test: {
    ...TEST_POOL,
    ...testFiles,
    globalSetup: ['test/baseRegistrySetup.ts'],
  },
});
