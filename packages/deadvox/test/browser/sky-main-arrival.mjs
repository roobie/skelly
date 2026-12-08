import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, posix, relative as relativePath, resolve } from 'node:path';
import process from 'node:process';
import { gameUrl, inlineStartMod } from './gameUrl.mjs';
import { createStageServer, listeningPort } from './stageServer.mjs';

/** @typedef {(args: readonly string[]) => string} Git */
/** @typedef {{ name: string; directory: string }} WorkspacePackage */
/** @typedef {{ importer: string; module: string; names: string[] }} OverlayGap */
/** @typedef {string | { 'skelly-test': string }} PackageExport */
/** @typedef {ReadonlyMap<string, Record<string, PackageExport>>} PackageExports */
/** @typedef {ReturnType<typeof removedModuleExports>} ModuleExports */
/**
 * Main's startup mesh arrival, which the main overlay records.
 * @typedef {{ firstMeshRealMs: number | null; engineReadyRealMs?: number; key?: string; workerComputeRealMs?: number }} MainArrival
 */
/**
 * The root program checks this module without the stage page globals, so page callbacks name the one they read.
 * @typedef {typeof globalThis & { mainArrival: MainArrival }} ArrivalPage
 */
/**
 * @typedef {{
 *   root: string;
 *   artifacts: string;
 *   fixtureTransform: (code: string, id: string) => string | null | undefined;
 *   viewport: import('playwright').ViewportSize;
 *   eventPath: string | undefined;
 * }} MainFirstMeshOptions
 */

const BRANCH_REF_PREFIX = /^refs\/heads\//;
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

// Overlay keys are `<workspace package name>:<path under its src>`: a package name stays stable while a
// revision moves the package directory, and each revision's tree is read where that revision puts it.
// The reference run measures the base's startup, so each base startup file must link against the base modules it
// imports; a branch that removes an export the base imports would otherwise break the reference. The mesher
// protocol stays unlisted: its module is type-only, so nothing links it at runtime.
/** The modules that define and build the authored ground data, whose every importer shares their revision. */
export const authoredGroundOwners = ['engine:core/authoredTerrainEvaluator.ts', 'engine:core/siteGround.ts'];

export const mainSourceOverlays = [
  'deadvox:main.ts',
  // The route helper starts a page load through the presentation UI, so keep its UI contract with main's revision.
  'deadvox:product/page.ts',
  'deadvox:bench/run.ts',
  'deadvox:bench/post.ts',
  // The debug entry calls its camera URL writer, whose call contract is not covered by export shims.
  'deadvox:debug/index.ts',
  'deadvox:debug/camUrl.ts',
  'deadvox:debug/build.ts',
  'engine:game/melee.ts',
  'engine:game/bundledContent.ts',
  'engine:game/browserMods.ts',
  'engine:game/config.ts',
  'engine:session.ts',
  'engine:game/worldSetup.ts',
  // The world entry re-exports world setup's names, so the two keep one revision.
  'engine:world.ts',
  'engine:game/streamer.ts',
  // Queue retirement and worker replies must match the streamer's revision, not merely its exports.
  'engine:game/terrainJobs.ts',
  'engine:game/terrainProtocol.ts',
  // Removed object members and changed constructor arguments cannot be repaired by export shims. The authored ground
  // data is one shape built, read and handed on across modules, so its owners and every module importing them overlay
  // together; `test/sky-main-arrival.test.mjs` derives that closure from the imports and holds this list to it.
  ...authoredGroundOwners,
  'engine:core/authoredSite.ts',
  'engine:core/baselineCover.ts',
  'engine:core/composeLayout.ts',
  'engine:core/showroom.ts',
  'engine:core/terrainEvaluator.ts',
  'engine:core/terrainPlan.ts',
  'engine:core/citySite.ts',
  'engine:core/forest.ts',
  'engine:core/canonicalTerrain.ts',
  'engine:game/weatheringTestSite.ts',
  // Play reads the session's members, and the session builds the ramp ground and reads its members; the three pair.
  'engine:game/session.ts',
  'engine:core/rampGround.ts',
  'presentation:presentation/engine.ts',
  'presentation:render/distanceFog.ts',
  'presentation:presentation/graphicsControls.ts',
  'presentation:presentation/play.ts',
  'presentation:presentation/controls.ts',
  'presentation:presentation/inputBindings.ts',
  'presentation:presentation/damageFeedback.ts',
  'presentation:presentation/painCue.ts',
  'presentation:presentation/worldLoading.ts',
  'presentation:render/playView.ts',
  // The view consumes the pool's slot members and passes them to reach; keep that slot contract together.
  'presentation:render/lightPool.ts',
  'presentation:render/fixtureReach.ts',
  // The engine adds the chunk meshes' scene object and play reads its drawn chunks, so the chunk owner stays with
  // them. The engine also constructs the shadows, which read the tuning it passes.
  'presentation:render/chunks.ts',
  'presentation:render/shadows.ts',
  // Keep the view and figure together: their constructor and per-frame pose contracts change together. The
  // view builds the held items, whose arms hang from the figure's shoulders and whose displays sit on its
  // palm, so hands and held display stay on the figure's revision too.
  'presentation:render/playerFigure.ts',
  'presentation:render/hands.ts',
  'presentation:render/heldPresentation.ts',
  'presentation:render/heldDisplay.ts',
  // The view builds the corpses, which draw on the figure's models, and the carried piece, whose constructor says how
  // it learns that a piece's models have arrived; all keep the view's revision.
  'presentation:render/corpseFigures.ts',
  'presentation:render/carriedPiece.ts',
  // The view constructs the flashlight, and the flashlight installs the near-field falloff; the three change together.
  'presentation:render/flashlight.ts',
  'presentation:render/lightFalloff.ts',
  'presentation:render/acidEffects.ts',
  'presentation:render/gore.ts',
  'presentation:render/mobActors.ts',
  // The renderer hands its ragdolls the figure body it draws, so the two change their spawn contract together.
  'presentation:render/ragdoll.ts',
  // The engine builds the sky's targets and the sky installs the fog that the height fog patches; the three change together.
  'presentation:render/heightFog.ts',
  'presentation:render/sky.ts',
  'presentation:render/skylight.ts',
  'presentation:render/mood.ts',
  // The view builds the sky environment and calls its members, so a member the branch drops breaks base play.
  'presentation:render/skyEnvironment.ts',
  'presentation:worker/mesh.worker.ts',
];

// UI callees can keep their exports while changing arguments; export shims cannot pair those contracts.
// Keep the whole presentation UI boundary with base play/main, including UI-to-UI calls; unrelated core stays branch.
// `basePaths` maps each workspace package name to its base tree of src-relative paths.
/** @param {ReadonlyMap<string, ReadonlySet<string>>} basePaths */
export const mainOverlaySources = (basePaths) => [
  ...mainSourceOverlays,
  ...[...(basePaths.get('presentation') ?? [])]
    .filter((path) => (path === 'ui.ts' || path.startsWith('ui/')) && SCRIPT_MODULE.test(path))
    .map((path) => `presentation:${path}`),
];

const VALUE_DECLARATION =
  /^export\s+(?:declare\s+)?(?:async\s+)?(?:const|let|var|function\*?|(?:abstract\s+)?class|enum)\s+([\w$]+)/gm;
const EXPORT_LIST = /^export\s*\{([^}]*)\}/gm;
const ALIAS = /\s+as\s+/;
const SCRIPT_MODULE = /\.(?:ts|js|mjs)$/;

/**
 * Runtime names a module exports; type-only exports are erased, so a main importer never links them.
 * @param {string} source
 * @returns {Set<string>}
 */
export function valueExports(source) {
  const names = new Set([...source.matchAll(VALUE_DECLARATION)].map(([, name]) => /** @type {string} */ (name)));
  for (const [, list] of source.matchAll(EXPORT_LIST)) {
    for (const item of /** @type {string} */ (list).split(',').map((entry) => entry.trim())) {
      if (item && !item.startsWith('type ')) {
        names.add(/** @type {string} */ (item.split(ALIAS).at(-1)));
      }
    }
  }
  return names;
}

/**
 * Runtime exports of the base module that the branch module no longer provides.
 * @param {string} baseSource
 * @param {string} branchSource
 */
export const removedExports = (baseSource, branchSource) => {
  const branch = valueExports(branchSource);
  return [...valueExports(baseSource)].filter((name) => !branch.has(name));
};

const IMPORT_CLAUSE =
  /^import\s+(?!type\s)((?:[\w$]+|\*\s+as\s+[\w$]+)?\s*,?\s*(?:\{[^}]*\})?)\s*from\s+['"]([^'"]+)['"]/gm;
const NAMED_IMPORTS = /\{([^}]*)\}/;
const RE_EXPORT_CLAUSE = /^export\s+\{([^}]*)\}\s+from\s+['"]([^'"]+)['"]/gm;

/**
 * Runtime names `source` imports and named re-exports, keyed by the specifier as written; type-only names are erased.
 * @param {string} source
 */
export function valueImports(source) {
  /** @type {Map<string, Set<string>>} */
  const imports = new Map();
  /**
   * @param {string} specifier
   * @param {string} list
   */
  const addNames = (specifier, list) => {
    const names = imports.get(specifier) ?? new Set();
    for (const item of list.split(',').map((entry) => entry.trim())) {
      if (item && !item.startsWith('type ')) {
        names.add(/** @type {string} */ (item.split(ALIAS)[0]));
      }
    }
    imports.set(specifier, names);
  };
  for (const [, clause, specifier] of source.matchAll(IMPORT_CLAUSE)) {
    addNames(/** @type {string} */ (specifier), NAMED_IMPORTS.exec(/** @type {string} */ (clause))?.[1] ?? '');
  }
  for (const [, list, specifier] of source.matchAll(RE_EXPORT_CLAUSE)) {
    addNames(/** @type {string} */ (specifier), /** @type {string} */ (list));
  }
  return imports;
}

/**
 * Checks branch imports and named re-exports for runtime names missing from an overlaid base module.
 * @param {ReadonlyMap<string, string>} baseSources
 * @param {ReadonlyMap<string, string>} branchSources
 * @param {PackageExports} packageExports
 */
export function overlayBoundaryGaps(baseSources, branchSources, packageExports = new Map()) {
  /** @type {OverlayGap[]} */
  const gaps = [];
  for (const [importer, source] of branchSources) {
    if (baseSources.has(importer)) {
      continue;
    }
    for (const [specifier, names] of valueImports(source)) {
      const module = overlayImportModule(importer, specifier, packageExports);
      const base = module === undefined ? undefined : baseSources.get(module);
      if (base === undefined || module === undefined) {
        continue;
      }
      const exported = valueExports(base);
      const missing = [...names].filter((name) => !exported.has(name));
      if (missing.length > 0) {
        gaps.push({ importer, module, names: missing });
      }
    }
  }
  return gaps;
}

/**
 * @param {string} importer
 * @param {string} specifier
 * @param {PackageExports} packageExports
 */
function overlayImportModule(importer, specifier, packageExports) {
  if (specifier.startsWith('.')) {
    const separator = importer.indexOf(':');
    const prefix = separator < 0 ? '' : importer.slice(0, separator + 1);
    return prefix + posix.join(posix.dirname(importer.slice(separator + 1)), specifier);
  }
  if (!specifier.startsWith('@skelly/')) {
    return;
  }
  const [name, ...parts] = specifier.slice('@skelly/'.length).split('/');
  const exports = packageExports.get(/** @type {string} */ (name));
  const subpath = parts.length === 0 ? '.' : `./${parts.join('/')}`;
  let target = exports?.[subpath];
  let matched = '';
  if (target === undefined) {
    for (const [key, value] of Object.entries(exports ?? {})) {
      const star = key.indexOf('*');
      if (star < 0 || !subpath.startsWith(key.slice(0, star)) || !subpath.endsWith(key.slice(star + 1))) {
        continue;
      }
      matched = subpath.slice(star, subpath.length - key.length + star + 1);
      target = value;
      break;
    }
  }
  const path = typeof target === 'string' ? target : target?.['skelly-test'];
  return path?.startsWith('./src/') ? `${name}:${path.slice('./src/'.length).replaceAll('*', matched)}` : undefined;
}

const EXPORT_SHIM = '\0main-export-shim:';
const BASE_COPY = '?main-base';
/** @param {string} id */
const withoutQuery = (id) => /** @type {string} */ (id.split('?')[0]);
/**
 * @param {string} key
 * @returns {[string, string]}
 */
const overlayKeyParts = (key) => {
  const separator = key.indexOf(':');
  return [key.slice(0, separator), key.slice(separator + 1)];
};

/**
 * Overlay key of a served module id, `null` outside every workspace package's src. `packageSources` maps each
 * workspace package name to its src directory; a trailing separator in a directory is normalized away.
 * @param {ReadonlyMap<string, string>} packageSources
 * @param {string} id
 */
export function mainOverlayPath(packageSources, id) {
  const path = withoutQuery(id);
  for (const [name, directory] of packageSources) {
    const source = resolve(directory);
    if (path.startsWith(`${source}/`)) {
      return `${name}:${path.slice(source.length + 1)}`;
    }
  }
  return null;
}

/**
 * Workspace packages that `revision`'s root workspace list names, with their repository directories.
 * @param {Git} git
 * @param {string} revision
 * @returns {WorkspacePackage[]}
 */
export function workspacePackages(git, revision) {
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

/**
 * Runtime exports a module's base copy has and its branch copy lacks, for a module in any workspace package's
 * src: main sources also import sibling packages (deadvox imports thing-core from the skelly-assets submodule), and the base may
 * keep a package in another directory. Returns the lookup and a reader of a module's base copy.
 * @param {Git} git
 * @param {string} base
 */
export function removedModuleExports(git, base) {
  const repository = git(['rev-parse', '--show-toplevel']);
  const baseDirectories = new Map(workspacePackages(git, base).map(({ name, directory }) => [name, directory]));
  const sources = workspacePackages(git, 'HEAD').map(({ name, directory }) => ({
    prefix: `${repository}/${directory}/src/`,
    base: baseDirectories.get(name),
  }));
  /** @param {string} id */
  const basePathOf = (id) => {
    const path = withoutQuery(id);
    const owner = sources.find(({ prefix }) => path.startsWith(prefix));
    return owner?.base === undefined ? null : `${owner.base}/src/${path.slice(owner.prefix.length)}`;
  };
  /** @param {string} id */
  const baseCopy = (id) => git(['show', `${base}:${basePathOf(id)}`]);
  const baseFiles = new Set(git(['ls-tree', '-r', '--name-only', base]).split('\n'));
  /** @param {string} id */
  const deletedFrom = (id) => {
    const path = withoutQuery(id);
    const basePath = basePathOf(path);
    return basePath !== null && baseFiles.has(basePath) && !existsSync(path);
  };
  /** @type {Map<string, string[]>} */
  const removed = new Map();
  /** @param {string} id */
  const removedFrom = (id) => {
    const path = withoutQuery(id);
    let names = removed.get(path);
    if (names === undefined) {
      const basePath = SCRIPT_MODULE.test(path) ? basePathOf(path) : null;
      const both =
        basePath !== null && existsSync(path) && git(['ls-tree', '--name-only', base, '--', basePath]) === basePath;
      names = both ? removedExports(baseCopy(path), readFileSync(path, 'utf8')) : [];
      removed.set(path, names);
    }
    return names;
  };
  const shimmed = () =>
    Object.fromEntries(
      [...removed]
        .filter(([, names]) => names.length > 0)
        .map(([path, names]) => [relativePath(repository, path), names]),
    );
  return { removedFrom, baseCopy, deletedFrom, shimmed };
}

/**
 * @param {Pick<ModuleExports, 'deletedFrom' | 'baseCopy'>} modules
 * @returns {import('vite').Plugin}
 */
export function baseOnlyWorkspacePlugin({ deletedFrom, baseCopy }) {
  /** @type {string[]} */
  let extensions = [];
  return {
    name: 'main-first-mesh-deleted-workspace-files',
    enforce: 'pre',
    configResolved(config) {
      ({ extensions } = config.resolve);
    },
    async resolveId(id, importer) {
      const path = withoutQuery(id);
      const query = id.slice(path.length);
      /** @type {string | null} */
      let local = null;
      if (isAbsolute(path)) {
        local = path;
      } else if (importer && path.startsWith('.')) {
        local = resolve(dirname(withoutQuery(importer)), path);
      }
      if (local === null) {
        return null;
      }
      const candidates = [
        local,
        ...extensions.map((ext) => `${local}${ext}`),
        ...extensions.map((ext) => `${local}/index${ext}`),
      ];
      const deleted = candidates.find(deletedFrom);
      if (deleted === undefined || (await this.resolve(id, importer, { skipSelf: true }))) {
        return null;
      }
      return `${deleted}${query}`;
    },
    load(id) {
      return deletedFrom(id) ? baseCopy(id) : null;
    },
  };
}

/**
 * Each workspace package's `exports`, which resolve a branch module's package imports to overlay keys.
 * @param {ReadonlyMap<string, string>} packageSources
 * @returns {PackageExports}
 */
const packageExportsOf = (packageSources) =>
  new Map(
    [...packageSources].map(([name, directory]) => [
      name,
      JSON.parse(readFileSync(resolve(directory, '../package.json'), 'utf8')).exports ?? {},
    ]),
  );

/**
 * The error naming each served branch import a base overlay lacks; undefined when there is none.
 * @param {readonly OverlayGap[]} gaps
 */
const overlayBoundaryError = (gaps) =>
  gaps.length === 0
    ? undefined
    : new Error(
        `Branch modules import names the base overlays lack; extend mainSourceOverlays over the changed boundary: ${gaps
          .map(({ importer, module, names }) => `${importer} imports ${names.join(', ')} from ${module}`)
          .join('; ')}`,
      );

/**
 * Why a run failed: a boundary gap when there is one, since a module missing a base export fails to link and the page
 * shows only the consequence, else the error the run raised.
 * @param {readonly OverlayGap[]} gaps
 * @param {unknown} error
 */
const failureCause = (gaps, error) => overlayBoundaryError(gaps) ?? error;

/** @param {readonly OverlayGap[]} gaps */
const assertServedBoundary = (gaps) => {
  const error = overlayBoundaryError(gaps);
  if (error) {
    throw error;
  }
};

/**
 * Gaps of one served module. An overlay, a base copy and any other query's module are not branch source, so they have
 * none; a worker entry's `worker_file` id is its module's own source.
 * @param {{ overlays: ReadonlyMap<string, string>, packageExports: PackageExports }} boundary
 * @param {string | null} relative
 * @param {string} id
 * @param {string} code
 * @returns {OverlayGap[]}
 */
export const servedModuleGaps = ({ overlays, packageExports }, relative, id, code) => {
  const path = withoutQuery(id);
  const query = new URLSearchParams(id.slice(path.length + 1));
  const branchSource = path === id || (query.has('worker_file') && !id.includes(BASE_COPY));
  return relative === null || overlays.has(relative) || !branchSource || !SCRIPT_MODULE.test(path)
    ? []
    : overlayBoundaryGaps(overlays, new Map([[relative, code]]), packageExports);
};

// Base startup reads one default fogginess from the branch's day-cycle content and one fogginess from the
// branch's look controls; both became whole weather states (#1543). Content selectors and object members are
// beyond export shims, so the base callers read the branch's weather instead. Drop once the base carries it.
/** @param {string} source */
export function adaptMainWeather(source) {
  return source
    .replaceAll('{ fogginess: dayCycle.weather.defaultFogginess }', '{ ...dayCycle.weather.defaults }')
    .replace(
      'const { defaultFogginess } = requireDayCycle(hooks.engine.registry).weather;',
      'const defaultWeather = requireDayCycle(hooks.engine.registry).weather.defaults;',
    )
    .replaceAll('defaultFogginess,', 'defaultWeather,')
    .replaceAll('fogginess: look.fogginess,', 'weather: look.weatherState,')
    .replaceAll('look.fogginess', 'look.weatherState.fogginess');
}

// Base figure reads one `part` per arm segment from the branch's figure content; segments now list `parts`
// (#1676). A missing part resolves to the model root, which the pivot then adopts as its own descendant and
// the scene graph loops. Content selectors are beyond export shims. Drop once the base carries it.
/** @param {string} source */
export function adaptMainArmParts(source) {
  return source
    .replace('parts: [armRig.fore.part]', 'parts: armRig.fore.parts')
    .replace(
      'parts: [armRig.hand.part, armRig.fingers.part, armRig.thumb.part]',
      'parts: [...armRig.hand.parts, ...armRig.fingers.parts, ...armRig.thumb.parts]',
    );
}

// Base figure finds the thumb among the arm model's parts; doll rig 15 makes the thumb a model of its own that the
// figure content mounts on the arm. Which models a part draws with, and where one mounts on another, are content
// contracts beyond export shims, so the base figure loads and mounts them through the branch's helpers. Drop once
// the base carries it.
/** @param {string} source */
export const adaptMainThumbMount = (source) =>
  `import { figurePartModels as mainFigurePartModels, mountedArmSegments as mainMountedArmSegments } from '@skelly/engine/content';
import { mountArmSegments as mainMountArmSegments } from './armRig.ts';
${source}`
    .replace(
      '  figure.body.model,\n  ...FIGURE_LIMBS.map((limb) => figure.limbs[limb].model),\n',
      "  ...new Set((['body', ...FIGURE_LIMBS] as const).flatMap((part) => mainFigurePartModels(figure, part))),\n",
    )
    .replace(
      'if (this.drawn.has(part) || !this.models.has(part.model)) {',
      'if (this.drawn.has(part) || !mainFigurePartModels(this.figure, part.name).every((id) => this.models.has(id))) {',
    )
    .replace(
      '      const scene = this.models.part(part.model)!;\n',
      `      const scene = this.models.part(part.model)!;
      if (isArm(part.name)) {
        const segments = mainMountedArmSegments(this.figure.armRig).map(([segment, id]) => [
          segment,
          { definition: this.modelDefs.get(id)!, scene: this.models.part(id)! },
        ] as const);
        mainMountArmSegments(
          { definition: this.modelDefs.get(part.model)!, scene },
          this.figure.armRig,
          new Map(segments),
          ARM_SIDE[part.name]!,
        );
      }
`,
    );

const MAIN_HELD_ARM_RIG = `    if (definition && scene) {
      registerBaseParts(this.baseParts, part, scene);
      const rig = buildArmRig({ definition, scene }, this.figure.armRig, side, this.figure.armRig.handPoses[pose]);`;

// Base held presentation rigs the arm model alone; doll rig 15 draws the thumb as a model of its own that the figure
// content mounts on the arm, and the rig needs it to find the thumb's parts. Where one model mounts on another is a
// content contract beyond export shims, so the base rig is handed the mounted models through the branch's helper,
// and waits for them to load as the branch's does. Drop once the base carries it; until then a base that already
// mounts them, such as a branch stacked on this one, passes through, and any other unknown rig fails loudly.
/** @param {string} source */
export const adaptMainHeldThumbMount = (source) => {
  if (source.includes('mountedArmSegments(')) {
    return source;
  }
  if (!source.includes(MAIN_HELD_ARM_RIG)) {
    throw new Error("Main's held arm rig no longer reads as the thumb-mount adapter expects");
  }
  return `import { mountedArmSegments as mainMountedArmSegments } from '@skelly/engine/content';
${source.replace(
  MAIN_HELD_ARM_RIG,
  `    const mainSegments = mainMountedArmSegments(this.figure.armRig).flatMap(([segment, id]) => {
      const mounted = this.registry.models.get(id);
      return mounted && this.models?.has(id) ? [[segment, { definition: mounted, scene: this.models.part(id) }] as const] : [];
    });
    if (definition && scene && mainSegments.length === mainMountedArmSegments(this.figure.armRig).length) {
      registerBaseParts(this.baseParts, part, scene);
      const rig = buildArmRig(
        { definition, scene, segments: new Map(mainSegments) },
        this.figure.armRig,
        side,
        this.figure.armRig.handPoses[pose],
      );`,
)}`;
};

// Base play applies the start after construction, but the branch session must own the first resource grant.
// Pass the authored start at construction instead; applying it again would grant the body pool twice.
/** @param {string} source */
export const adaptMainStartState = (source) =>
  source
    .replace(
      `  const session = createSession({
    registry,
    actorFigureFiles,
    scenario: engine.scenario,`,
      `  const session = createSession({
    registry,
    actorFigureFiles,
    ...(options.restore
      ? {}
      : {
          startState: {
            def: requireStart(config.content, config.startId, config.debug),
            debugStartKit: config.debug,
            loseSupport: (cell) => engine.simulationWorld.support.lost(registry, cell, s),
          },
        }),
    scenario: engine.scenario,`,
    )
    .replace(
      `  if (!options.restore) {
    applyStartState(inventory, requireStart(config.content, config.startId, config.debug), {
      fresh: true,
      debugStartKit: config.debug,
      calendar: sim.calendar,
      character: session.character,
      body: sim.body,
      damageCell: (cell, damage) => session.damageTerrainCell(cell, damage),
      igniteCell: (cell, strength) => session.igniteTerrainCell(cell, strength),
      loseSupport: (cell) => engine.simulationWorld.support.lost(registry, cell, s),
    });
  }`,
      '',
    );

// Base HUD and heartbeat consume a percentage on Needs; the branch body owns that resource now.
/** @param {string} source */
export const adaptMainExertion = (source) =>
  source
    .replaceAll('needs: sim.needs,', 'needs: { ...sim.needs, stamina: sim.body.exertion.share * 100 },')
    .replaceAll('audio.updateHeartbeat(sim.needs.stamina)', 'audio.updateHeartbeat(sim.body.exertion.share * 100)');

/** @param {string} source */
const adaptMainBenchShadows = (source) =>
  `import { graphicsTuningOf as mainGraphicsTuningOf } from '@skelly/engine/look';\n${source}`
    .replace(
      'AUTO_TONE, DEFAULT_SHADOWS, type LookState, lookDefaultsOf, type MoodState',
      'AUTO_TONE, defaultShadows, graphicsTuningOf, type LookState, lookDefaultsOf, type MoodState',
    )
    .replace(
      'shadows.restore(DEFAULT_SHADOWS);',
      'shadows.restore(defaultShadows(mainGraphicsTuningOf(engine.registry).sunShadow));',
    );

/** @param {string} source */
const adaptMainDebugShadows = (source) =>
  `import { graphicsTuningOf as mainGraphicsTuningOf } from '@skelly/engine/look';\n${source}`
    .replace('DEFAULT_SHADOWS, graphicsTuningOf', 'defaultShadows, graphicsTuningOf')
    .replace(
      'shadows.restore(DEFAULT_SHADOWS);',
      'shadows.restore(defaultShadows(mainGraphicsTuningOf(hooks.engine.registry).sunShadow));',
    )
    .replace(
      'defaults: lookDefaults,',
      'defaults: lookDefaults,\n    sunShadow: mainGraphicsTuningOf(hooks.engine.registry).sunShadow,',
    )
    .replaceAll(
      'defaultWeather,',
      'defaultWeather,\n    sunShadow: mainGraphicsTuningOf(hooks.engine.registry).sunShadow,',
    );

/** @param {string} source */
const adaptMainPlayViewShadows = (source) =>
  source
    .replace('DEFAULT_SHADOWS, graphicsTuningOf', 'defaultShadows, graphicsTuningOf')
    .replace('shadows.restore(DEFAULT_SHADOWS);', 'shadows.restore(defaultShadows(graphics.sunShadow));');

/**
 * Measurement hooks and contract adapters applied to a served base startup source.
 * @type {Readonly<Record<string, (source: string) => string>>}
 */
const OVERLAY_ADAPTERS = {
  'deadvox:bench/post.ts': (source) => adaptMainBenchShadows(adaptMainWeather(source)),
  'deadvox:debug/index.ts': (source) => adaptMainDebugShadows(adaptMainWeather(source)),
  'presentation:presentation/play.ts': (source) => adaptMainExertion(adaptMainStartState(source)),
  'presentation:render/playView.ts': (source) => adaptMainPlayViewShadows(adaptMainWeather(source)),
  'presentation:render/playerFigure.ts': (source) => adaptMainThumbMount(adaptMainArmParts(source)),
  'presentation:render/heldPresentation.ts': adaptMainHeldThumbMount,
  'presentation:presentation/engine.ts': (source) =>
    source.replace(
      '  return {\n    ...worldSetup,',
      '  globalThis.mainArrival.engineReadyRealMs=performance.now();\n  return {\n    ...worldSetup,',
    ),
  'engine:game/streamer.ts': (source) =>
    source.replace(
      '    this.firstMeshDelivered ||= msg.mesh.indices.length > 0;',
      `if(msg.mesh.indices.length>0 && globalThis.mainArrival.firstMeshRealMs===null) {
  globalThis.mainArrival.firstMeshRealMs=performance.now();
  globalThis.mainArrival.key=msg.key;
  globalThis.mainArrival.workerComputeRealMs=msg.ms;
}
    this.firstMeshDelivered ||= msg.mesh.indices.length > 0;`,
    ),
};

/**
 * @param {Git} git
 * @param {string} revision
 * @param {string} source
 */
const treeSources = (git, revision, source) =>
  new Set(
    git(['ls-tree', '-r', '--name-only', revision, '--', source])
      .split('\n')
      .map((path) => path.slice(source.length + 1)),
  );

/**
 * @param {string} root
 * @returns {Git}
 */
export function mainArrivalGit(root) {
  // Hooks bind Git to their caller; the reference checkout must remain the command owner.
  // biome-ignore lint/style/noProcessEnv: preserve caller settings except Git's repository-local bindings.
  const env = { ...process.env };
  const localVariables = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' })
    .trim()
    .split('\n');
  for (const name of localVariables) {
    delete env[name];
  }
  const repository = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', env }).trim();
  return (args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8', env }).trim();
}

/**
 * @param {import('playwright').Browser} browser
 * @param {MainFirstMeshOptions} options
 */
export async function measureMainFirstMesh(browser, { root, artifacts, fixtureTransform, viewport, eventPath }) {
  const event = eventPath ? JSON.parse(await readFile(eventPath, 'utf8')) : null;
  const ref = event?.pull_request?.base?.sha ?? event?.ref?.replace(BRANCH_REF_PREFIX, '') ?? 'origin/main';
  if (eventPath && ref === 'origin/main') {
    throw new Error('GitHub event has neither a pull-request base nor a branch ref');
  }
  const git = mainArrivalGit(root);
  let base;
  if (eventPath) {
    git(['fetch', '--no-tags', '--depth=1', 'origin', ref]);
    base = git(['rev-parse', 'FETCH_HEAD']);
  } else {
    base = git(['rev-parse', ref]);
  }
  // Each revision may place a workspace package elsewhere, so each tree is read where its own revision puts it.
  const { name } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  const basePackage = workspaceDirectory(git, base, name);
  const mainHtml = git(['show', `${base}:${basePackage}/index.html`]);
  const repository = git(['rev-parse', '--show-toplevel']);
  // Overlay keys and trees use each package's unscoped name; a workspace list that distinguishes two packages
  // only by scope would make those keys ambiguous, so a shared unscoped name is refused here.
  /** @param {string} revision */
  const packagesAt = (revision) => {
    /** @type {Map<string, string>} */
    const packages = new Map();
    for (const { name: packageName, directory } of workspacePackages(git, revision)) {
      const unscoped = packageName.slice(packageName.lastIndexOf('/') + 1);
      if (packages.has(unscoped)) {
        throw new Error(`Two workspace packages at ${revision} share the unscoped name ${unscoped}`);
      }
      packages.set(unscoped, directory);
    }
    return packages;
  };
  const basePackages = packagesAt(base);
  const branchPackages = packagesAt('HEAD');
  const packageSources = new Map(
    [...branchPackages].map(([pkg, directory]) => [pkg, resolve(repository, directory, 'src')]),
  );
  /**
   * @param {string} revision
   * @param {ReadonlyMap<string, string>} packages
   */
  const treeAt = (revision, packages) =>
    new Map([...packages].map(([pkg, directory]) => [pkg, treeSources(git, revision, `${directory}/src`)]));
  const basePaths = treeAt(base, basePackages);
  /** @param {string} key */
  const showBase = (key) => {
    const [pkg, path] = overlayKeyParts(key);
    return git(['show', `${base}:${basePackages.get(pkg)}/src/${path}`]);
  };
  const sourceOverlays = mainOverlaySources(basePaths);
  for (const key of sourceOverlays) {
    const [pkg, path] = overlayKeyParts(key);
    if (!basePaths.get(pkg)?.has(path)) {
      throw new Error(
        `Main source overlay missing at ${base}: ${basePackages.get(pkg)}/src/${path}; update mainSourceOverlays`,
      );
    }
  }
  const overlays = new Map(sourceOverlays.map((key) => [key, showBase(key)]));
  const packageExports = packageExportsOf(packageSources);
  /** @type {OverlayGap[]} */
  const servedGaps = [];
  // A main source may import an export the branch removed from a module both keep. That module stays the
  // branch's owner outside the contract-coupled overlays: a shim adds only removed names from main's copy.
  const modules = removedModuleExports(git, base);
  const { removedFrom, baseCopy, deletedFrom, shimmed: shimmedExports } = modules;
  /** @param {string | undefined} path */
  const servedFromBase = (path) => {
    const relative = path === undefined ? null : mainOverlayPath(packageSources, path);
    return relative !== null && overlays.has(relative);
  };
  /** @param {string} importer */
  const mainImporter = (importer) => {
    const relative = mainOverlayPath(packageSources, importer);
    return importer.includes(BASE_COPY) || (relative !== null && overlays.has(relative)) || deletedFrom(importer);
  };
  const appliedSources = new Set();
  const server = await createStageServer({
    root,
    configFile: resolve(root, 'vite.config.ts'),
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0 },
    plugins: [
      baseOnlyWorkspacePlugin(modules),
      {
        name: 'main-first-mesh-source-overlay',
        enforce: 'pre',
        async resolveId(id, importer) {
          if (!importer || id.startsWith('\0')) {
            return null;
          }
          const local = id.startsWith('.') ? resolve(dirname(withoutQuery(importer)), id) : undefined;
          if (servedFromBase(local)) {
            return local;
          }
          if (!mainImporter(importer)) {
            return null;
          }
          // Aliased and package imports go through Vite's own resolver, so the boundary spans sibling packages.
          const path = local ?? (await this.resolve(id, importer, { skipSelf: true }))?.id;
          return path !== undefined && removedFrom(path).length > 0 ? `${EXPORT_SHIM}${path}` : null;
        },
        load(id) {
          if (id.startsWith(EXPORT_SHIM)) {
            const path = id.slice(EXPORT_SHIM.length);
            const names = removedFrom(path);
            return `export * from ${JSON.stringify(path)};\nexport { ${names.join(', ')} } from ${JSON.stringify(`${path}${BASE_COPY}`)};\n`;
          }
          const relative = mainOverlayPath(packageSources, id);
          if (id.endsWith(BASE_COPY)) {
            return baseCopy(id);
          }
          if (relative !== null && overlays.has(relative)) {
            return overlays.get(relative);
          }
          return null;
        },
        transformIndexHtml: {
          order: 'pre',
          handler() {
            appliedSources.add('index.html');
            return mainHtml;
          },
        },
        transform(code, id) {
          const relative = mainOverlayPath(packageSources, id);
          let source = (relative === null ? undefined : overlays.get(relative)) ?? code;
          if (relative !== null && overlays.has(relative)) {
            appliedSources.add(relative);
          }
          servedGaps.push(...servedModuleGaps({ overlays, packageExports }, relative, id, code));
          if (
            relative === 'engine:core/authoredSite.ts' ||
            id.endsWith('/mods/skelly.deadvox.scenario.stairs/templates-stairs.json')
          ) {
            source = fixtureTransform(source, id) ?? source;
          }
          return (relative === null ? undefined : OVERLAY_ADAPTERS[relative])?.(source) ?? source;
        },
      },
    ],
  });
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
    for (const source of [
      'index.html',
      'presentation:presentation/engine.ts',
      'presentation:render/distanceFog.ts',
      'presentation:presentation/play.ts',
      'presentation:render/playView.ts',
      'engine:game/streamer.ts',
      'presentation:render/skylight.ts',
    ]) {
      if (!appliedSources.has(source)) {
        throw new Error(`Main overlay was not applied: ${source}`);
      }
    }
    await page.waitForFunction(
      () => /** @type {ArrivalPage} */ (globalThis).mainArrival.firstMeshRealMs !== null,
      {},
      { timeout: 60_000 },
    );
    assertServedBoundary(servedGaps);
    if (errors.length > 0) {
      throw new Error(`Main source overlay browser errors: ${errors.join('\n')}`);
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
      sourceOverlays,
      appliedSources: [...appliedSources],
      shimmedExports: shimmedExports(),
      errors,
      browser: browser.version(),
      viewport: page.viewportSize(),
      attribution:
        'Main startup, lighting and worker sources with contract-coupled construction owners and unrelated branch core, the same fixture/content and browser; startup mesh delivery, not first rendered pixels or a pristine whole-build screenshot.',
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
    const cause = failureCause(servedGaps, error);
    const failure = {
      error: String(cause),
      base,
      appliedSources: [...appliedSources],
      shimmedExports: shimmedExports(),
      errors,
      state,
    };
    await writeFile(resolve(artifacts, 'main-first-mesh-failure.json'), JSON.stringify(failure, null, 2));
    process.stdout.write(`MAIN_FIRST_MESH_FAILURE ${JSON.stringify(failure)}\n`);
    throw cause;
  } finally {
    await page.close();
    await server.close();
  }
}
