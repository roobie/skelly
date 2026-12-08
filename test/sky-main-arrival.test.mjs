import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { it } from 'node:test';
import {
  adaptMainArmParts,
  adaptMainExertion,
  adaptMainHeldThumbMount,
  adaptMainStartState,
  adaptMainThumbMount,
  authoredGroundOwners,
  baseOnlyWorkspacePlugin,
  mainArrivalGit,
  mainOverlayPath,
  mainOverlaySources,
  mainSourceOverlays,
  overlayBoundaryGaps,
  removedExports,
  removedModuleExports,
  servedModuleGaps,
  workspaceDirectory,
} from '../packages/deadvox/test/browser/sky-main-arrival.mjs';
import { compareCodeUnits } from '../packages/engine/src/core/codeUnitOrder.ts';

/** @typedef {import('../packages/deadvox/test/browser/sky-main-arrival.mjs').Git} Git */

const { createServer } = createRequire(new URL('../packages/deadvox/package.json', import.meta.url))('vite');

const SOURCE_PACKAGES = ['deadvox', 'engine', 'presentation'];
const SCRIPT_FILE = /\.(?:ts|mjs|js)$/;
const RELATIVE_IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g;

/**
 * Every package source module that imports one of `owners`, type-only imports included, as overlay keys.
 * @param {readonly string[]} owners
 */
const importersOf = (owners) => {
  const importers = new Set();
  for (const pkg of SOURCE_PACKAGES) {
    const src = resolve(import.meta.dirname, '../packages', pkg, 'src');
    for (const entry of readdirSync(src, { recursive: true, withFileTypes: true })) {
      if (!(entry.isFile() && SCRIPT_FILE.test(entry.name))) {
        continue;
      }
      const file = join(entry.parentPath, entry.name);
      const key = `${pkg}:${relative(src, file)}`;
      for (const [, specifier] of readFileSync(file, 'utf8').matchAll(RELATIVE_IMPORT)) {
        if (owners.includes(`${pkg}:${relative(src, resolve(dirname(file), /** @type {string} */ (specifier)))}`)) {
          importers.add(key);
        }
      }
    }
  }
  return importers;
};

// A branch that changes the authored ground data's shape breaks the reference if any module building, reading or
// handing on that data runs at the other revision, so the overlay takes the data's owners and all their importers.
it('main startup overlays every module that imports the authored ground data owners', () => {
  const importers = importersOf(authoredGroundOwners);
  assert.ok(importers.has('engine:core/authoredSite.ts'), 'the derivation finds the site that builds its ground');
  for (const key of [...authoredGroundOwners, ...importers]) {
    assert.ok(mainSourceOverlays.includes(key), `${key} must share main's authored ground data`);
  }
});

it('main startup keeps terrain construction on one revision while retaining unrelated branch core owners', () => {
  const terrainBoundary = new Set([
    ...authoredGroundOwners,
    ...importersOf(authoredGroundOwners),
    'engine:core/citySite.ts',
    'engine:core/forest.ts',
    'engine:core/canonicalTerrain.ts',
    'engine:game/weatheringTestSite.ts',
    'engine:core/rampGround.ts',
  ]);
  for (const key of [
    'engine:game/worldSetup.ts',
    'engine:game/streamer.ts',
    'engine:game/terrainJobs.ts',
    'engine:game/terrainProtocol.ts',
    ...terrainBoundary,
  ]) {
    assert.ok(mainSourceOverlays.includes(key), `${key} must share main's terrain construction contract`);
  }
  for (const key of mainSourceOverlays) {
    const separator = key.indexOf(':');
    assert.ok(separator > 0 && !key.slice(separator + 1).startsWith('/'), `${key} is not a package-qualified src path`);
    assert.ok(
      !key.slice(separator + 1).startsWith('core/') || terrainBoundary.has(key),
      `${key} takes an unrelated branch core owner`,
    );
  }
});

it('main overlays keep play, view and their presentation constructor contracts on the same revision', () => {
  assert.ok(mainSourceOverlays.includes('deadvox:debug/build.ts'));
  assert.ok(mainSourceOverlays.includes('presentation:presentation/play.ts'));
  assert.ok(mainSourceOverlays.includes('engine:game/session.ts'));
  assert.ok(mainSourceOverlays.includes('presentation:render/playView.ts'));
  assert.ok(mainSourceOverlays.includes('presentation:render/lightPool.ts'));
  assert.ok(mainSourceOverlays.includes('presentation:render/fixtureReach.ts'));
  assert.ok(mainSourceOverlays.includes('presentation:render/playerFigure.ts'));
  assert.ok(mainSourceOverlays.includes('presentation:render/hands.ts'));
  assert.ok(mainSourceOverlays.includes('presentation:render/heldPresentation.ts'));
  assert.ok(mainSourceOverlays.includes('presentation:render/heldDisplay.ts'));
  assert.ok(mainSourceOverlays.includes('presentation:render/acidEffects.ts'));
  assert.ok(mainSourceOverlays.includes('presentation:render/gore.ts'));
  assert.ok(mainSourceOverlays.includes('presentation:render/mobActors.ts'));
  assert.ok(mainSourceOverlays.includes('presentation:render/heightFog.ts'));
  assert.ok(mainSourceOverlays.includes('presentation:render/sky.ts'));
  assert.ok(mainSourceOverlays.includes('deadvox:bench/post.ts'));
  assert.ok(mainSourceOverlays.includes('presentation:presentation/damageFeedback.ts'));
  assert.ok(mainSourceOverlays.includes('presentation:presentation/painCue.ts'));
});

it('main play overlays keep the entire UI boundary on the base even when export names survive signature changes', () => {
  const basePaths = new Map([
    [
      'presentation',
      new Set(['ui.ts', 'ui/options.ts', 'ui/nested/readout.ts', 'ui/style.css', 'presentation/play.ts']),
    ],
    ['engine', new Set(['core/rules.ts', 'game/unrelated.ts'])],
  ]);
  const sources = mainOverlaySources(basePaths);
  assert.ok(sources.includes('presentation:ui.ts'));
  assert.ok(sources.includes('presentation:ui/options.ts'));
  assert.ok(sources.includes('presentation:ui/nested/readout.ts'));
  assert.ok(!sources.includes('engine:core/rules.ts'));
  assert.ok(!sources.includes('engine:game/unrelated.ts'));
  assert.ok(!sources.includes('presentation:ui/style.css'));
});

it('main figure arm reads follow the branch segments listing parts, and a base that already lists them is untouched', () => {
  const single = `{ name: 'elbow', parts: [armRig.fore.part], pivot: armRig.fore.pivot },
{ name: 'wrist', parts: [armRig.hand.part, armRig.fingers.part, armRig.thumb.part], pivot: armRig.hand.pivot }`;
  assert.equal(
    adaptMainArmParts(single),
    `{ name: 'elbow', parts: armRig.fore.parts, pivot: armRig.fore.pivot },
{ name: 'wrist', parts: [...armRig.hand.parts, ...armRig.fingers.parts, ...armRig.thumb.parts], pivot: armRig.hand.pivot }`,
  );
  const listed = adaptMainArmParts(single);
  assert.equal(adaptMainArmParts(listed), listed);
});

it('main figure loads every model a part draws with and mounts the arm segments modelled apart before hanging them', () => {
  const base = `export const figureModelIds = (figure: FigureDef): string[] => [
  figure.body.model,
  ...FIGURE_LIMBS.map((limb) => figure.limbs[limb].model),
];
    for (const part of this.layout.parts) {
      if (this.drawn.has(part) || !this.models.has(part.model)) {
        continue;
      }
      const scene = this.models.part(part.model)!;
      const chain = this.pivotedParts[pivotedKind(part.name)];`;
  const adapted = adaptMainThumbMount(base);
  assert.ok(
    adapted.startsWith(
      "import { figurePartModels as mainFigurePartModels, mountedArmSegments as mainMountedArmSegments } from '@skelly/engine/content';",
    ),
  );
  assert.ok(adapted.includes('flatMap((part) => mainFigurePartModels(figure, part))'));
  assert.ok(!adapted.includes('!this.models.has(part.model)'));
  assert.ok(adapted.includes('mainFigurePartModels(this.figure, part.name).every((id) => this.models.has(id))'));
  const mount = adapted.indexOf(
    'mainMountArmSegments(\n          { definition: this.modelDefs.get(part.model)!, scene }',
  );
  assert.ok(
    mount !== -1 && mount < adapted.indexOf('const chain = this.pivotedParts'),
    'the mounted thumb is in the arm before its pivots look for its parts',
  );
  assert.ok(adapted.includes('ARM_SIDE[part.name]!,'), 'the left arm mirrors its mounted thumb onto its own palm');
});

const HELD_RIG_UNMATCHED = /no longer reads/;

it('main held arms rig the arm model with the models mounted on it, once they load', () => {
  const base = `    const scene = definition && this.models?.has(definition.id) ? this.models.part(definition.id) : undefined;
    if (definition && scene) {
      registerBaseParts(this.baseParts, part, scene);
      const rig = buildArmRig({ definition, scene }, this.figure.armRig, side, this.figure.armRig.handPoses[pose]);
      arm.add(rig.shoulder, rig.elbow, rig.hand);`;
  const adapted = adaptMainHeldThumbMount(base);
  assert.ok(
    adapted.startsWith("import { mountedArmSegments as mainMountedArmSegments } from '@skelly/engine/content';"),
  );
  assert.ok(!adapted.includes('buildArmRig({ definition, scene },'));
  assert.ok(adapted.includes('{ definition, scene, segments: new Map(mainSegments) }'));
  assert.ok(
    adapted.includes('mainSegments.length === mainMountedArmSegments(this.figure.armRig).length'),
    'the arm waits for every mounted model rather than rigging without the thumb',
  );
  assert.throws(() => adaptMainHeldThumbMount('const rig = buildArmRig(model, rig, side, pose);'), HELD_RIG_UNMATCHED);
});

it('a base whose held arms already rig the mounted models passes through unchanged', () => {
  const base = `  for (const [segment, id] of mountedArmSegments(figure.armRig)) {
      const rig = buildArmRig({ definition, scene, segments }, this.figure.armRig, side, pose);`;
  assert.equal(adaptMainHeldThumbMount(base), base);
});

it('main HUD and heartbeat read the body resource percentage rather than the removed need', () => {
  const base = `const status = { needs: sim.needs, pain };
audio.updateHeartbeat(sim.needs.stamina);`;
  const adapted = adaptMainExertion(base);
  assert.equal(
    adapted,
    `const status = { needs: { ...sim.needs, stamina: sim.body.exertion.share * 100 }, pain };
audio.updateHeartbeat(sim.body.exertion.share * 100);`,
  );
  assert.equal(adaptMainExertion(adapted), adapted);
});

it('main play hands the authored start to session construction instead of granting resources twice', () => {
  const base = `  const session = createSession({
    registry,
    actorFigureFiles,
    scenario: engine.scenario,
  });
  if (!options.restore) {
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
  }`;
  const adapted = adaptMainStartState(base);
  assert.ok(adapted.includes('startState: {'));
  assert.ok(adapted.includes('def: requireStart(config.content, config.startId, config.debug)'));
  assert.ok(adapted.includes('debugStartKit: config.debug'));
  assert.ok(adapted.includes('loseSupport: (cell) => engine.simulationWorld.support.lost(registry, cell, s)'));
  assert.ok(adapted.includes('...(options.restore\n      ? {}'));
  assert.ok(!adapted.includes('applyStartState('));
  assert.equal(adaptMainStartState(adapted), adapted);
});

it('main imports of an export the branch removed are found, and type-only or kept exports are not', () => {
  const base = `export const kept = 1;
export const dropped = () => 2;
export async function droppedFn() {}
export interface DroppedType {}
export type DroppedAlias = number;
const local = 3;
export { local as renamed, type DroppedType as Listed };`;
  const branch = `export const kept = 1;
const dropped = () => 2;`;
  assert.deepEqual(removedExports(base, branch).sort(compareCodeUnits), ['dropped', 'droppedFn', 'renamed']);
  assert.deepEqual(removedExports(branch, base), []);
});

it('branch modules beside the overlays are refused a name the overlaid base copy lacks, until the overlay takes them too', () => {
  const base = new Map([['render/figure.ts', 'export const SHOULDER = 1;\nexport interface Pose {}\n']]);
  const branch = new Map([
    ['render/figure.ts', 'export const SHOULDER = 1;\nexport const shoulderOf = () => 1;\n'],
    [
      'render/hands.ts',
      "import {\n  SHOULDER,\n  shoulderOf as shoulder,\n} from './figure.ts';\nimport type { Pose } from './figure.ts';\n",
    ],
    [
      'game/play.ts',
      "import './style.css';\nimport { type Pose, SHOULDER } from '../render/figure.ts';\nimport { Group } from 'three';\n",
    ],
  ]);
  assert.deepEqual(overlayBoundaryGaps(base, branch), [
    { importer: 'render/hands.ts', module: 'render/figure.ts', names: ['shoulderOf'] },
  ]);
  base.set('render/hands.ts', "import { SHOULDER } from './figure.ts';\n");
  assert.deepEqual(overlayBoundaryGaps(base, branch), []);
  base.set('ui/errorReport.ts', 'export const existing = 1;\n');
  branch.set('ui.ts', "export { feedbackUrl } from './ui/errorReport.ts';\n");
  assert.deepEqual(overlayBoundaryGaps(base, branch), [
    { importer: 'ui.ts', module: 'ui/errorReport.ts', names: ['feedbackUrl'] },
  ]);
});

it('branch package aliases report runtime names missing from the overlaid export target', () => {
  const base = new Map([['engine:game/rules.ts', 'export const kept = 1;\n']]);
  for (const { specifier, exports } of [
    { specifier: '@skelly/engine/rules', exports: { './rules': './src/game/rules.ts' } },
    { specifier: '@skelly/engine/internal/game/rules.ts', exports: { './internal/*': { 'skelly-test': './src/*' } } },
  ]) {
    const branch = new Map([
      [
        'presentation:render/view.ts',
        `import { kept, added as local, type Pose } from '${specifier}';\nimport { added } from 'three';\n`,
      ],
    ]);
    const packageExports = new Map([['engine', exports]]);
    assert.deepEqual(overlayBoundaryGaps(base, branch, packageExports), [
      { importer: 'presentation:render/view.ts', module: 'engine:game/rules.ts', names: ['added'] },
    ]);
  }
});

it('a served worker entry is checked against the overlays like any branch module, a base copy is not', () => {
  const boundary = {
    overlays: new Map([['engine:session.ts', 'export const kept = 1;\n']]),
    packageExports: new Map(),
  };
  const worker = 'engine:game/terrain.worker.ts';
  const code = "import { kept, added } from '../session.ts';\n";
  const gap = [{ importer: worker, module: 'engine:session.ts', names: ['added'] }];
  const path = '/repo/packages/engine/src/game/terrain.worker.ts';

  assert.deepEqual(servedModuleGaps(boundary, worker, path, code), gap);
  assert.deepEqual(servedModuleGaps(boundary, worker, `${path}?worker_file&type=module`, code), gap);
  assert.deepEqual(servedModuleGaps(boundary, worker, `${path}?main-base`, code), []);
  assert.deepEqual(servedModuleGaps(boundary, 'engine:session.ts', '/repo/packages/engine/src/session.ts', code), []);
});

const MISSING_WORKSPACE = /No workspace package named missing/;

it('main reads find the package where each revision places it, after the branch moves it', () => {
  const repository = mkdtempSync(join(tmpdir(), 'main-first-mesh-'));
  // biome-ignore lint/style/noProcessEnv: a pre-push hook exports GIT_DIR and its kin, which would aim the fixture's commits at the pushing repository.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  /** @type {Git} */
  const git = (args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8', env }).trim();
  try {
    const { base, branch } = movedPackageHistory(repository, git);
    assert.equal(workspaceDirectory(git, base, 'deadvox'), 'game');
    assert.equal(workspaceDirectory(git, branch, 'deadvox'), 'packages/deadvox');
    assert.throws(() => workspaceDirectory(git, base, 'missing'), MISSING_WORKSPACE);
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
});

it('main arrival Git commands ignore inherited repository bindings at discovery and subsequent commands', () => {
  const repository = mkdtempSync(join(tmpdir(), 'main-arrival-bindings-'));
  // biome-ignore lint/style/noProcessEnv: fixture Git must never inherit a hook's repository bindings.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  /** @type {Git} */
  const git = (args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8', env }).trim();
  const foreign = join(repository, 'foreign');
  // biome-ignore lint/style/noProcessEnv: exercise the real subprocess boundary with hostile inherited bindings.
  const previous = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE };
  try {
    const { branch } = movedPackageHistory(repository, git);
    mkdirSync(foreign);
    execFileSync('git', ['init', '-q', foreign], { env });
    // biome-ignore lint/style/noProcessEnv: these bindings are the regression input, restored below.
    Object.assign(process.env, { GIT_DIR: join(foreign, '.git'), GIT_WORK_TREE: foreign });
    const actual = mainArrivalGit(join(repository, 'packages/deadvox'));
    assert.equal(actual(['rev-parse', '--show-toplevel']), repository);
    assert.equal(actual(['rev-parse', 'HEAD']), branch);
    assert.equal(workspaceDirectory(actual, 'HEAD', 'deadvox'), 'packages/deadvox');
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        // biome-ignore lint/style/noProcessEnv: restore the caller's environment exactly.
        delete process.env[key];
      } else {
        // biome-ignore lint/style/noProcessEnv: restore the caller's environment exactly.
        process.env[key] = value;
      }
    }
    rmSync(repository, { recursive: true, force: true });
  }
});

/**
 * @param {string} repository
 * @param {Git} git
 */
function movedPackageHistory(repository, git) {
  /**
   * @param {string} path
   * @param {unknown} value
   */
  const write = (path, value) => {
    mkdirSync(join(repository, path, '..'), { recursive: true });
    writeFileSync(join(repository, path), JSON.stringify(value));
  };
  /** @param {string} message */
  const commit = (message) => {
    git(['add', '-A']);
    git(['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message]);
    return git(['rev-parse', 'HEAD']);
  };
  git(['init', '-q']);
  write('package.json', { workspaces: ['other', 'game'] });
  write('other/package.json', { name: 'other' });
  write('game/package.json', { name: 'deadvox' });
  const base = commit('base');
  git(['rm', '-rq', 'game']);
  write('packages/deadvox/package.json', { name: 'deadvox' });
  write('package.json', { workspaces: ['other', 'packages/deadvox'] });
  return { base, branch: commit('move') };
}

it('main imports of an export the branch removed from a sibling package are found where each revision keeps it', () => {
  const repository = mkdtempSync(join(tmpdir(), 'main-sibling-export-'));
  // biome-ignore lint/style/noProcessEnv: a pre-push hook exports GIT_DIR and its kin, which would aim the fixture's commits at the pushing repository.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  /** @type {Git} */
  const git = (args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8', env }).trim();
  /**
   * @param {string} path
   * @param {string} text
   */
  const write = (path, text) => {
    mkdirSync(join(repository, path, '..'), { recursive: true });
    writeFileSync(join(repository, path), text);
  };
  /** @param {string} message */
  const commit = (message) => {
    git(['add', '-A']);
    git(['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message]);
    return git(['rev-parse', 'HEAD']);
  };
  try {
    git(['init', '-q']);
    write('package.json', JSON.stringify({ workspaces: ['game', 'mob'] }));
    write('game/package.json', JSON.stringify({ name: 'deadvox' }));
    write('mob/package.json', JSON.stringify({ name: 'mobgen' }));
    write('mob/src/cut.ts', 'export const cut = 1;\nexport const PARTS = [];\n');
    write('mob/src/kept.ts', 'export const kept = 1;\n');
    const base = commit('base');
    git(['mv', 'mob', 'packages-mobgen']);
    write('package.json', JSON.stringify({ workspaces: ['game', 'packages-mobgen'] }));
    write('packages-mobgen/src/cut.ts', 'export const cut = 1;\n');
    commit('move and drop');
    const { removedFrom, shimmed } = removedModuleExports(git, base);
    const top = git(['rev-parse', '--show-toplevel']);
    assert.deepEqual(removedFrom(join(top, 'packages-mobgen/src/cut.ts')), ['PARTS']);
    assert.deepEqual(removedFrom(join(top, 'packages-mobgen/src/kept.ts')), []);
    assert.deepEqual(shimmed(), { 'packages-mobgen/src/cut.ts': ['PARTS'] });
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
});

it('main reference restores deleted sibling dependencies while retaining branch modules after a workspace move', async () => {
  const repository = mkdtempSync(join(tmpdir(), 'main-deleted-dependency-'));
  // biome-ignore lint/style/noProcessEnv: fixture Git must never inherit a hook's repository bindings.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  /** @type {Git} */
  const git = (args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8', env }).trim();
  /**
   * @param {string} path
   * @param {string} text
   */
  const write = (path, text) => {
    mkdirSync(join(repository, path, '..'), { recursive: true });
    writeFileSync(join(repository, path), text);
  };
  /** @param {string} message */
  const commit = (message) => {
    git(['add', '-A']);
    git(['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message]);
    return git(['rev-parse', 'HEAD']);
  };
  let server;
  try {
    git(['init', '-q']);
    write('package.json', JSON.stringify({ workspaces: ['game', 'mob'] }));
    write('game/package.json', JSON.stringify({ name: 'deadvox' }));
    write('mob/package.json', JSON.stringify({ name: 'mobgen' }));
    write(
      'mob/src/legacy.ts',
      "import data from './data.json'; import { value } from './helper'; import { kept } from './kept'; export const result = data.value + value + kept;\n",
    );
    write('mob/src/data.json', JSON.stringify({ value: 7 }));
    write('mob/src/helper/index.ts', 'export const value = 3;\n');
    write('mob/src/kept.ts', 'export const kept = 100;\n');
    const base = commit('base');
    git(['mv', 'mob', 'packages-mobgen']);
    git(['rm', '-rf', 'packages-mobgen/src/legacy.ts', 'packages-mobgen/src/data.json', 'packages-mobgen/src/helper']);
    write('package.json', JSON.stringify({ workspaces: ['game', 'packages-mobgen'] }));
    write('packages-mobgen/src/kept.ts', 'export const kept = 1;\n');
    // A deleted same-stem alternative must not displace the retained branch module.
    write('packages-mobgen/src/data.ts', 'export const value = 2;\n');
    write(
      'game/entry.ts',
      "export { result } from '../packages-mobgen/src/legacy.ts'; export { value } from '../packages-mobgen/src/data';\n",
    );
    commit('move and delete');
    server = await createServer({
      root: join(repository, 'game'),
      configFile: false,
      server: { middlewareMode: true },
      plugins: [baseOnlyWorkspacePlugin(removedModuleExports(git, base))],
    });
    const actual = await server.ssrLoadModule('/entry.ts');
    assert.equal(actual.result, 11);
    assert.equal(actual.value, 2);
  } finally {
    await server?.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

it('main overlays accept the directory URL trailing separator and worker module query', () => {
  const root = resolve('fixture-root');
  const id = `${root}/src/worker/mesh.worker.ts?worker_file&type=module`;
  for (const directory of [`${root}/src`, `${root}/src/`]) {
    assert.equal(mainOverlayPath(new Map([['presentation', directory]]), id), 'presentation:worker/mesh.worker.ts');
  }
  assert.equal(mainOverlayPath(new Map([['presentation', `${root}/src`]]), resolve('unrelated/worker.ts')), null);
});
