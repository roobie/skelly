import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { it } from 'node:test';
import {
  arrivalHooks,
  assertServedFromBase,
  hookTransform,
  mainArrivalGit,
  workspaceDirectory,
} from '../packages/deadvox/test/browser/sky-main-arrival.mjs';

/** @typedef {import('../packages/deadvox/test/browser/sky-main-arrival.mjs').Git} Git */

const ANCHOR_COUNT = /occurs 0 times|occurs 2 times/;
const RECORDS_ARRIVAL = /globalThis\.mainArrival\./;

it('each arrival hook records its time just before its anchor, and refuses a base without exactly one anchor', () => {
  assert.ok(Object.keys(arrivalHooks).length > 0, 'the reference hooks its timing points');
  for (const hook of Object.values(arrivalHooks)) {
    const transform = hookTransform(hook);
    assert.equal(transform(`head\n${hook.anchor}\ntail`), `head\n${hook.insert}${hook.anchor}\ntail`);
    assert.match(hook.insert, RECORDS_ARRIVAL);
    assert.throws(() => transform('head\ntail'), ANCHOR_COUNT);
    assert.throws(() => transform(`${hook.anchor}\n${hook.anchor}`), ANCHOR_COUNT);
  }
});

const NOTHING_SERVED = /served no module/;
const OUTSIDE_BASE = /outside the base tree/;

it('the reference accepts only modules of the base tree, its dependencies and virtual ids, and refuses an empty run', () => {
  const trees = { base: '/scratch/main-reference-x', branch: '/work/skelly' };
  const passes = [
    '/scratch/main-reference-x/packages/engine/src/game/streamer.ts',
    '/scratch/main-reference-x/packages/presentation/src/worker/mesh.worker.ts?worker_file&type=module',
    '/scratch/main-reference-x/node_modules/three/build/three.module.js',
    '/scratch/main-reference-x/packages/deadvox/node_modules/.vite/deps/three.js?v=1',
    '\0virtual:skelly-mods',
    'virtual:pack-defines',
  ];
  assert.doesNotThrow(() => assertServedFromBase(trees, new Set(passes)));
  for (const stray of [
    '/work/skelly/packages/engine/src/game/streamer.ts',
    '/work/skelly/node_modules/three/build/three.module.js',
    '/scratch/main-reference-xy/packages/engine/src/core/site.ts',
    '\0/work/skelly/packages/engine/src/core/site.ts',
    '\0wrapped:/work/skelly/packages/engine/src/core/site.ts',
  ]) {
    assert.throws(() => assertServedFromBase(trees, new Set([...passes, stray])), OUTSIDE_BASE, stray);
  }
  assert.throws(() => assertServedFromBase(trees, new Set()), NOTHING_SERVED);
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
