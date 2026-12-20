import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { seedPinnedDownloads } from '../../../../tools/pinned-download-cache.mjs';
import { gameUrl, inlineStartMod } from './gameUrl.mjs';
import { listeningPort, withChosenPort } from './stageServer.mjs';

/** @typedef {(args: readonly string[]) => string} Git */
/** @typedef {{ name: string; directory: string }} WorkspacePackage */
/** @typedef {(source: string) => string} SourceTransform */
/** @typedef {{ anchor: string; insert: string }} ArrivalHook */
/**
 * Main's startup mesh arrival, which the arrival hooks record.
 * @typedef {{ firstMeshRealMs: number | null; engineReadyRealMs?: number; key?: string; workerComputeRealMs?: number }} MainArrival
 */
/**
 * The root program checks this module without the stage page globals, so page callbacks name the one they read.
 * @typedef {typeof globalThis & { mainArrival: MainArrival }} ArrivalPage
 */
/**
 * `sourceTransforms` maps a repository-relative path in the base tree to the fixture rewrite of its source.
 * @typedef {{
 *   launchBrowser: () => Promise<import('playwright').Browser>;
 *   root: string;
 *   artifacts: string;
 *   sourceTransforms: Readonly<Record<string, SourceTransform>>;
 *   viewport: import('playwright').ViewportSize;
 *   eventPath: string | undefined;
 * }} MainFirstMeshOptions
 */

const BRANCH_REF_PREFIX = /^refs\/heads\//;
const NULL_PREFIX = /^\0/;
const stairsStart = {
  density: null,
  id: 'sky_main_arrival_stairs_start',
  kit: [
    { condition: 0.7, count: 1, destination: { kind: 'worn' }, id: 'jeans', item: 'jeans' },
    { condition: 0.8, count: 1, destination: { kind: 'worn' }, id: 'sneakers', item: 'sneakers' },
    { condition: 0.8, count: 1, destination: { kind: 'worn' }, id: 'hoodie', item: 'hoodie' },
    { destination: { kind: 'pocket', parent: 'hoodie', pocket: 0 }, id: 'beans', item: 'canned_beans' },
    { destination: { kind: 'pocket', parent: 'hoodie', pocket: 0 }, id: 'matches', item: 'matches' },
    { count: 2, destination: { kind: 'pocket', parent: 'jeans', pocket: 2 }, id: 'bandages', item: 'bandage' },
  ],
  recipes: [
    'torch',
    'candle',
    'repair_kit',
    'repair_crowbar',
    'sawn_plank',
    'door_bar',
    'make_rope',
    'grind_kitchen_knife',
    'hone_kitchen_knife',
    'grind_kabar',
    'hone_kabar',
    'grind_machete',
    'hone_machete',
  ],
  seed: 1,
  site: 'stair_demo',
  skills: {},
  startTimeGameTimeOfDay: '12:00',
  storeys: 1,
  wounds: [],
};

/**
 * The timing hooks the reference adds to the base tree, keyed by repository-relative path. Each inserts its line
 * before an anchor that must occur exactly once, so a base that moved the code fails the run instead of measuring
 * nothing.
 * @type {Readonly<Record<string, ArrivalHook>>}
 */
export const arrivalHooks = {
  'packages/presentation/src/presentation/engine.ts': {
    anchor: '  return {\n    ...worldSetup,',
    insert: '  globalThis.mainArrival.engineReadyRealMs=performance.now();\n',
  },
  'packages/engine/src/game/streamer.ts': {
    anchor: '    this.firstMeshDelivered ||= msg.mesh.indices.length > 0;',
    insert: `if(msg.mesh.indices.length>0 && globalThis.mainArrival.firstMeshRealMs===null) {
  globalThis.mainArrival.firstMeshRealMs=performance.now();
  globalThis.mainArrival.key=msg.key;
  globalThis.mainArrival.workerComputeRealMs=msg.ms;
}
`,
  },
};

/**
 * The source rewrite of one arrival hook.
 * @param {ArrivalHook} hook
 * @returns {SourceTransform}
 */
export const hookTransform =
  ({ anchor, insert }) =>
  (source) => {
    const parts = source.split(anchor);
    if (parts.length !== 2) {
      throw new Error(`Arrival hook anchor occurs ${parts.length - 1} times, not once: ${JSON.stringify(anchor)}`);
    }
    return parts.join(`${insert}${anchor}`);
  };

/** @param {string} id */
const withoutQuery = (id) => /** @type {string} */ (id.split('?')[0]);

/**
 * Refuses a reference that served no module, or one from outside the base tree. A module id names a file by its
 * absolute path, which must lie in the base tree, its own dependencies included; any other id is a virtual module,
 * which must not wrap a path in the branch's checkout.
 * @param {{ base: string; branch: string }} trees
 * @param {ReadonlySet<string>} served
 */
export function assertServedFromBase({ base, branch }, served) {
  if (served.size === 0) {
    throw new Error('The main reference served no module, so nothing shows it ran the base tree');
  }
  const stray = [...served].filter((id) => {
    const path = withoutQuery(id.replace(NULL_PREFIX, ''));
    return isAbsolute(path) ? !path.startsWith(`${base}/`) : id.includes(`${branch}/`);
  });
  if (stray.length > 0) {
    throw new Error(`The main reference served modules from outside the base tree: ${stray.join(', ')}`);
  }
}

/**
 * Workspace packages that `revision`'s root workspace list names, with their repository directories.
 * @param {Git} git
 * @param {string} revision
 * @returns {WorkspacePackage[]}
 */
function workspacePackages(git, revision) {
  /** @param {string} path */
  const show = (path) => JSON.parse(git(['show', `${revision}:${path}`]));
  /** @type {{ workspaces: string[] }} */
  const { workspaces } = show('package.json');
  const manifests = workspaces.map((workspace) => `${workspace}/package.json`);
  const present = new Set(git(['ls-tree', '--name-only', revision, '--', ...manifests]).split('\n'));
  return manifests
    .filter((path) => present.has(path))
    .map((path) => ({ name: show(path).name, directory: path.slice(0, -'/package.json'.length) }));
}

/**
 * Repository directory where `revision`'s root workspace list places the package named `name`.
 * @param {Git} git
 * @param {string} revision
 * @param {string} name
 */
export function workspaceDirectory(git, revision, name) {
  const found = workspacePackages(git, revision).find((workspace) => workspace.name === name);
  if (found === undefined) {
    throw new Error(`No workspace package named ${name} at ${revision}`);
  }
  return found.directory;
}

/** The caller's environment without Git's repository-local bindings, which hooks export to their children. */
const unboundEnvironment = () => {
  // biome-ignore lint/style/noProcessEnv: preserve caller settings except Git's repository-local bindings.
  const env = { ...process.env };
  const localVariables = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' })
    .trim()
    .split('\n');
  for (const name of localVariables) {
    delete env[name];
  }
  return env;
};

/**
 * @param {string} root
 * @returns {Git}
 */
export function mainArrivalGit(root) {
  // Hooks bind Git to their caller; the reference checkout must remain the command owner.
  const env = unboundEnvironment();
  const repository = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', env }).trim();
  return (args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8', env }).trim();
}

/**
 * The revision the reference measures: the pull request's base, the pushed branch, or `origin/main` locally.
 * @param {Git} git
 * @param {string | undefined} eventPath
 */
async function baseRevision(git, eventPath) {
  const event = eventPath ? JSON.parse(await readFile(eventPath, 'utf8')) : null;
  const ref = event?.pull_request?.base?.sha ?? event?.ref?.replace(BRANCH_REF_PREFIX, '') ?? 'origin/main';
  if (eventPath && ref === 'origin/main') {
    throw new Error('GitHub event has neither a pull-request base nor a branch ref');
  }
  if (!eventPath) {
    return git(['rev-parse', ref]);
  }
  git(['fetch', '--no-tags', '--depth=1', 'origin', ref]);
  return git(['rev-parse', 'FETCH_HEAD']);
}

/**
 * Installs the base checkout at `tree` the way a fresh clone of it installs. The submodules come first, since the
 * cached downloads seeded into them need their checkout.
 * @param {string} branch
 * @param {string} tree
 */
function setUpBase(branch, tree) {
  const env = unboundEnvironment();
  /**
   * Setup output goes to stderr, so the stage's standard output carries only its evidence line.
   * @param {string} command
   * @param {string[]} args
   */
  const run = (command, args) => execFileSync(command, args, { cwd: tree, env, stdio: ['ignore', 2, 2] });
  run('git', ['submodule', 'update', '--init', '--recursive']);
  seedPinnedDownloads(branch, tree);
  run('npm', ['run', 'setup']);
}

/**
 * Measures the base revision's startup mesh delivery. The base runs whole, from its own checkout with its own
 * dependencies, content and Vite config; the branch adds only the arrival hooks and the fixture rewrites. The browser
 * starts once the base is set up, so it does not idle through the setup.
 * @param {MainFirstMeshOptions} options
 */
export async function measureMainFirstMesh({ launchBrowser, root, artifacts, sourceTransforms, viewport, eventPath }) {
  const git = mainArrivalGit(root);
  const base = await baseRevision(git, eventPath);
  const branch = git(['rev-parse', '--show-toplevel']);
  const { name } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  // Vite names modules by their real paths, so the tree's path is resolved before ids are compared with it.
  const tree = await realpath(await mkdtemp(join(tmpdir(), 'main-reference-')));
  let registered = false;
  let failed = true;
  try {
    if (tree.startsWith(`${branch}/`)) {
      throw new Error(`The base tree must lie outside the branch checkout, so its modules tell apart: ${tree}`);
    }
    git(['worktree', 'add', '--detach', tree, base]);
    registered = true;
    setUpBase(branch, tree);
    const deadvox = resolve(tree, workspaceDirectory(git, base, name));
    /** @type {typeof import('vite')} */
    const vite = await import(pathToFileURL(createRequire(resolve(deadvox, 'package.json')).resolve('vite')).href);
    const browser = await launchBrowser();
    try {
      const evidence = await measureBase(browser, vite, {
        base,
        tree,
        branch,
        deadvox,
        artifacts,
        sourceTransforms,
        viewport,
      });
      failed = false;
      return evidence;
    } finally {
      await browser.close();
    }
  } finally {
    try {
      // Removes only this tree and its administrative files, never another worktree's.
      if (registered) {
        git(['worktree', 'remove', '--force', tree]);
      }
      await rm(tree, { recursive: true, force: true });
    } catch (cleanup) {
      // A cleanup error must not replace the failure the run raised.
      if (!failed) {
        // biome-ignore lint/correctness/noUnsafeFinally: a successful run reports its own cleanup failure.
        throw cleanup;
      }
      process.stderr.write(`Main reference base tree cleanup failed: ${String(cleanup)}\n`);
    }
  }
}

/**
 * @param {import('playwright').Browser} browser
 * @param {typeof import('vite')} vite
 * @param {{
 *   base: string;
 *   tree: string;
 *   branch: string;
 *   deadvox: string;
 *   artifacts: string;
 *   sourceTransforms: Readonly<Record<string, SourceTransform>>;
 *   viewport: import('playwright').ViewportSize;
 * }} run
 */
async function measureBase(browser, vite, { base, tree, branch, deadvox, artifacts, sourceTransforms, viewport }) {
  /** @type {Map<string, SourceTransform>} */
  const transforms = new Map(Object.entries(arrivalHooks).map(([path, hook]) => [path, hookTransform(hook)]));
  for (const [path, transform] of Object.entries(sourceTransforms)) {
    if (transforms.has(path)) {
      throw new Error(`Two rewrites claim ${path}`);
    }
    transforms.set(path, transform);
  }
  /** @type {Set<string>} */
  const served = new Set();
  /** @type {Set<string>} */
  const applied = new Set();
  // No config file is named, so Vite loads the base's own from its root. The base's Vite serves it, but its port is
  // chosen as the branch's stage servers choose theirs.
  const server = await vite.createServer(
    await withChosenPort({
      root: deadvox,
      logLevel: 'error',
      server: { host: '127.0.0.1', port: 0 },
      plugins: [
        {
          name: 'main-first-mesh-harness',
          enforce: 'pre',
          transform(code, id) {
            served.add(id);
            const path = withoutQuery(id);
            const transform = path.startsWith(`${tree}/`) ? transforms.get(path.slice(tree.length + 1)) : undefined;
            if (transform === undefined) {
              return null;
            }
            applied.add(path.slice(tree.length + 1));
            return transform(code);
          },
        },
      ],
    }),
  );
  // The server closes on every path, a failure to open the page included.
  try {
    const page = await browser.newPage({ viewport });
    /** @type {string[]} */
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.stack ?? String(error)));
    page.on('console', (message) => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    try {
      await page.addInitScript(() => {
        /** @type {ArrivalPage} */ (globalThis).mainArrival = { firstMeshRealMs: null };
      });
      await server.listen();
      await page.goto(
        gameUrl(`http://127.0.0.1:${listeningPort(server)}`, {
          startMod: inlineStartMod('fixture.sky-main-arrival.stairs', stairsStart),
          hash: { debug: true, seed: 1, radius: 32 },
        }),
      );
      await page.waitForFunction(
        () => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false',
        undefined,
        { timeout: 60_000 },
      );
      await page.locator('#go').click();
      await page.waitForFunction(
        () => /** @type {ArrivalPage} */ (globalThis).mainArrival.firstMeshRealMs !== null,
        {},
        { timeout: 60_000 },
      );
      const unapplied = [...transforms.keys()].filter((path) => !applied.has(path));
      if (unapplied.length > 0) {
        throw new Error(`The base tree never served the rewritten sources: ${unapplied.join(', ')}`);
      }
      assertServedFromBase({ base: tree, branch }, served);
      if (errors.length > 0) {
        throw new Error(`Main reference browser errors: ${errors.join('\n')}`);
      }
      const evidence = await page.evaluate(() => {
        const arrival = /** @type {ArrivalPage} */ (globalThis).mainArrival;
        const { firstMeshRealMs, engineReadyRealMs } = arrival;
        return {
          ...arrival,
          timeOriginRealMs: performance.timeOrigin,
          // Null where a time is missing, as the evidence's JSON writes the NaN that arithmetic would give.
          engineToFirstMeshRealMs:
            firstMeshRealMs === null || engineReadyRealMs === undefined ? null : firstMeshRealMs - engineReadyRealMs,
        };
      });
      Object.assign(evidence, {
        base,
        rewrittenSources: [...applied],
        servedModules: served.size,
        errors,
        browser: browser.version(),
        viewport: page.viewportSize(),
        attribution:
          "Main's whole tree, its code, content, dependencies and Vite config, with only the arrival hooks and the stairs fixture added, in the same browser; startup mesh delivery, not first rendered pixels.",
      });
      await writeFile(resolve(artifacts, 'main-first-mesh.json'), JSON.stringify(evidence, null, 2));
      process.stdout.write(`MAIN_FIRST_MESH_EVIDENCE ${JSON.stringify(evidence)}\n`);
      return evidence;
    } catch (error) {
      const state = await page
        .evaluate(() => ({
          arrival: /** @type {ArrivalPage} */ (globalThis).mainArrival,
          goDisabled: document.querySelector('#go')?.getAttribute('aria-disabled'),
          errorReport: document.querySelector('[data-error-text]')?.textContent,
          worldLoadingState: document.querySelector('#world-loading')?.getAttribute('data-state'),
          worldLoadingMessage: document.querySelector('#world-loading-message')?.textContent,
          saveStatus: document.querySelector('#save-status')?.textContent,
          startupErrors: document.querySelector('#errors')?.textContent,
        }))
        .catch(() => null);
      const failure = { error: String(error), base, rewrittenSources: [...applied], errors, state };
      await writeFile(resolve(artifacts, 'main-first-mesh-failure.json'), JSON.stringify(failure, null, 2));
      process.stdout.write(`MAIN_FIRST_MESH_FAILURE ${JSON.stringify(failure)}\n`);
      throw error;
    } finally {
      await page.close();
    }
  } finally {
    await server.close();
  }
}
