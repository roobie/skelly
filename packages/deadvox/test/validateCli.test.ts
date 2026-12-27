import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { CONTENT_CAPABILITIES } from '@skelly/engine/internal/core/capabilities.ts';
import { describe, expect, it } from 'vitest';
import { validate as runValidation } from '../src/cli/validate.ts';
import { FIXTURE_MATERIAL, fixtureBreach, fixtureMaterialContent } from './economyFixtures.ts';
import { fixtureReentry } from './fixtures/debugStarts.ts';

const COMBINATION_CAP =
  /FAIL {2}test\/fixtures\/content\/recipe-too-many-combinations\.json recipes\[0\]\.components: (\d+) component combinations exceeds maximum (\d+)/;
const PROV_CONSTRUCTIVE_RECIPE = /fixture\.prov\/prov\.json recipes\[0\]: Start "start_prov_c5":.*fixture_prov_crepair/;
const PROV_SKILL_TRUNCATION = /fixture\.prov\/starts\.json starts\[1\]\.skills\.crafting: Start "start_prov_s5":/;
const PROV_ORPHAN_ITEM = /fixture\.prov\/prov\.json items\[7\]: Catalogue:.*fixture_prov_orphan/;

const validateAt = (root: string, ...files: string[]) => {
  const output: string[] = [];
  const status = runValidation(files, (line) => output.push(line), root);
  return { status, stdout: output.join('\n') };
};

const makeMinimalPack = (...fixtureDirs: string[]): string => {
  const root = mkdtempSync(join(tmpdir(), 'deadvox-validate-'));
  try {
    const base = join(root, 'mods/fixture.pack');
    mkdirSync(join(base, 'assets'), { recursive: true });
    mkdirSync(join(base, 'pack'), { recursive: true });
    writeFileSync(
      join(base, 'pack/manifest.json'),
      JSON.stringify({
        id: 'skelly.deadvox',
        version: '1',
        tier: 'product',
        product: true,
        dependencies: [],
        overrides: [],
        files: [
          { path: 'sounds.json', kind: 'content' },
          { path: 'assets/manifest.json', kind: 'json' },
        ],
      }),
    );
    writeFileSync(join(base, 'sounds.json'), JSON.stringify({ sounds: [] }));
    writeFileSync(join(base, 'assets/manifest.json'), JSON.stringify({ sources: [] }));
    const fixtures = join(root, 'test/fixtures');
    mkdirSync(fixtures, { recursive: true });
    for (const dir of fixtureDirs) {
      symlinkSync(resolve(`test/fixtures/${dir}`), join(fixtures, dir), 'dir');
    }
    return root;
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
};

describe('validate CLI', () => {
  it('rejects a pack missing a required capability', () => {
    const root = makeMinimalPack();
    const [section, capabilities] = Object.entries(CONTENT_CAPABILITIES).find(([, entries]) =>
      Object.values(entries).some((requirement) => requirement === 'required'),
    )!;
    const [capability] = Object.entries(capabilities).find(([, requirement]) => requirement === 'required')!;
    try {
      const run = validateAt(root);
      expect(run.status).toBe(1);
      expect(run.stdout).toContain(`FAIL  core content ${section}: missing required capability "${capability}"`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects an unlisted JSON file anywhere under a bundled pack root', () => {
    const root = makeMinimalPack();
    try {
      const directory = join(root, 'mods/fixture.pack/nested');
      mkdirSync(directory);
      writeFileSync(join(directory, 'unlisted.json'), JSON.stringify({ items: [] }));
      const run = validateAt(root);
      expect(run.status).toBe(1);
      expect(run.stdout).toContain('skelly.deadvox');
      expect(run.stdout).toContain('unlisted JSON file nested/unlisted.json');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('maps a parsed content argument to the real process exit code', () => {
    const root = makeMinimalPack('content');
    try {
      const run = spawnSync(
        process.execPath,
        [resolve('src/cli/validate.ts'), 'test/fixtures/content/missing-model.json'],
        { cwd: root, encoding: 'utf8' },
      );
      expect(run.status).toBe(1);
      expect(run.stdout).toContain('FAIL  test/fixtures/content/missing-model.json items[0].model: no model "lamp"');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports an unreachable component from static reachability', () => {
    const root = makeMinimalPack('content');
    try {
      const fixture = 'test/fixtures/content/reachability-unfound.json';
      expect(validateAt(root, fixture).stdout).not.toContain('neither found nor craftable');
      writeFileSync(
        join(root, 'start.json'),
        JSON.stringify({
          starts: [
            {
              id: 'fixture_start',
              reentry: fixtureReentry(),
              site: 'city',
              kit: [],
              wounds: [],
              skills: {},
              recipes: ['torch'],
            },
          ],
        }),
      );
      const run = validateAt(root, fixture, 'start.json');
      expect(run.status).toBe(1);
      expect(run.stdout).toContain(
        'recipes[0].components[0][0].item: Start "fixture_start": item "fixture_unfound" is neither found nor craftable',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('diagnoses a stack recipe only against starts whose packs offer it', () => {
    const root = makeMinimalPack();
    try {
      const base = join(root, 'mods/fixture.pack');
      writeFileSync(
        join(base, 'starts.json'),
        JSON.stringify({
          starts: [
            {
              id: 'fixture_base_start',
              reentry: fixtureReentry(),
              site: 'city',
              kit: [],
              wounds: [],
              skills: {},
              recipes: [],
            },
          ],
        }),
      );
      writeFileSync(
        join(base, 'pack/manifest.json'),
        JSON.stringify({
          id: 'skelly.deadvox',
          version: '1',
          tier: 'product',
          product: true,
          dependencies: [],
          overrides: [],
          files: [
            { path: 'sounds.json', kind: 'content' },
            { path: 'starts.json', kind: 'content' },
            { path: 'assets/manifest.json', kind: 'json' },
          ],
        }),
      );
      const opt = join(root, 'mods/fixture.opt');
      mkdirSync(join(opt, 'pack'), { recursive: true });
      writeFileSync(
        join(opt, 'recipes.json'),
        JSON.stringify({
          items: [
            {
              category: 'material',
              id: 'fixture_opt_stock',
              name: 'Opt stock',
              size: [1, 1],
              weight: 1,
              workInProgress: false,
            },
            {
              category: 'material',
              id: 'fixture_opt_result',
              name: 'Opt result',
              size: [1, 1],
              weight: 1,
              workInProgress: false,
            },
          ],
          recipeCategories: [{ id: 'fixture_category', label: 'Fixture', order: 0 }],
          recipes: [
            {
              id: 'fixture_opt_recipe',
              category: 'fixture_category',
              tags: [],
              searchTerms: [],
              result: { item: 'fixture_opt_result', count: 1 },
              timeGameMinutes: 1,
              skills: {},
              qualities: {},
              components: [[{ item: 'fixture_opt_stock', count: 1 }]],
            },
          ],
        }),
      );
      writeFileSync(
        join(opt, 'starts.json'),
        JSON.stringify({
          starts: [
            {
              id: 'fixture_opt_start',
              reentry: fixtureReentry(),
              site: 'city',
              kit: [],
              wounds: [],
              skills: {},
              recipes: ['fixture_opt_recipe'],
            },
          ],
        }),
      );
      writeFileSync(
        join(opt, 'pack/manifest.json'),
        JSON.stringify({
          id: 'skelly.fixture-opt',
          version: '1',
          tier: 'scenario',
          product: false,
          optIn: true,
          dependencies: ['skelly.deadvox'],
          overrides: [],
          files: [
            { path: 'recipes.json', kind: 'content' },
            { path: 'starts.json', kind: 'content' },
          ],
        }),
      );
      const run = validateAt(root, '--pack', 'skelly.fixture-opt');
      expect(run.stdout).not.toContain(
        'Start "fixture_base_start": recipe "fixture_opt_recipe" has no knowledge source',
      );
      expect(run.stdout).toContain(
        'Start "fixture_opt_start": item "fixture_opt_stock" is neither found nor craftable',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("checks every opt-in in the default run, reporting only what it adds to the defaults' issues, and only the named pack's selection", () => {
    const root = makeMinimalPack();
    try {
      const opt = join(root, 'mods/fixture.opt');
      mkdirSync(join(opt, 'pack'), { recursive: true });
      writeFileSync(
        join(opt, 'starts.json'),
        JSON.stringify({
          starts: [
            { id: 'fixture_opt_start', reentry: fixtureReentry(), site: 'city', kit: [], wounds: [], skills: {} },
          ],
        }),
      );
      writeFileSync(
        join(opt, 'pack/manifest.json'),
        JSON.stringify({
          id: 'skelly.fixture-opt',
          version: '1',
          tier: 'scenario',
          product: false,
          optIn: true,
          dependencies: ['skelly.deadvox'],
          overrides: [],
          files: [{ path: 'starts.json', kind: 'content' }],
        }),
      );
      const own = 'fixture.opt/starts.json starts[0].recipes: missing';
      const defaultIssues = (stdout: string) => stdout.split('\n').filter((line) => line.includes('core content'));
      const defaults = defaultIssues(validateAt(root).stdout);
      expect(defaults.length).toBeGreaterThan(0);
      const cli = spawnSync(process.execPath, [resolve('src/cli/validate.ts')], { cwd: root, encoding: 'utf8' });
      expect(cli.status).toBe(1);
      expect(cli.stdout).toContain(own);
      expect(defaultIssues(cli.stdout)).toEqual(defaults);
      const one = validateAt(root, '--pack', 'skelly.fixture-opt');
      expect(one.status).toBe(1);
      expect(one.stdout).toContain(own);
      expect(defaultIssues(one.stdout)).toEqual([]);
      const base = spawnSync(process.execPath, [resolve('src/cli/validate.ts'), '--pack', 'skelly.deadvox'], {
        cwd: root,
        encoding: 'utf8',
      });
      expect(base.status).toBe(1);
      expect(base.stdout).not.toContain(own);
      expect(defaultIssues(base.stdout)).toEqual(defaults);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('says of each opt-in in one run what it says of it checked alone, faults in default rows included', () => {
    const root = makeMinimalPack();
    const item = (id: string, extra: object = {}) => ({
      id,
      name: id,
      category: 'material',
      size: [1, 1],
      weight: 1,
      workInProgress: false,
      ...extra,
    });
    const start = (id: string) => ({
      id,
      reentry: fixtureReentry(),
      site: 'city',
      defaultForSite: true,
      kit: [{ id: 'fixture_kit', item: 'fixture_stock', count: 5, destination: { kind: 'hand', role: 'dominant' } }],
      wounds: [],
      skills: {},
      recipes: [],
    });
    const pack = (dir: string, manifest: object, files: Record<string, object>, listed: object[] = []) => {
      mkdirSync(join(root, 'mods', dir, 'pack'), { recursive: true });
      for (const [path, data] of Object.entries(files)) {
        writeFileSync(join(root, 'mods', dir, path), JSON.stringify(data));
      }
      writeFileSync(
        join(root, 'mods', dir, 'pack/manifest.json'),
        JSON.stringify({
          version: '1',
          overrides: [],
          ...manifest,
          files: [...Object.keys(files).map((path) => ({ path, kind: 'content' })), ...listed],
        }),
      );
    };
    const optIn = (name: string, files: Record<string, object>, overrides: object[] = []) =>
      pack(
        `fixture.${name}`,
        {
          id: `skelly.fixture-${name}`,
          tier: 'scenario',
          product: false,
          optIn: true,
          dependencies: ['skelly.deadvox'],
          overrides,
        },
        files,
      );
    try {
      pack(
        'fixture.pack',
        { id: 'skelly.deadvox', tier: 'product', product: true, dependencies: [] },
        {
          'sounds.json': { sounds: [] },
          'rows.json': { items: [item('fixture_stock', { stack: 10 })], starts: [start('fixture_base_start')] },
        },
        [{ path: 'assets/manifest.json', kind: 'json' }],
      );
      const names = ['a-adds', 'b-rival', 'c-shrinks', 'd-broken', 'e-adds'];
      optIn('a-adds', { 'rows.json': { items: [item('fixture_first')] } });
      optIn('b-rival', { 'rows.json': { starts: [start('fixture_rival_start')] } });
      optIn('c-shrinks', { 'rows.json': { items: [item('fixture_stock', { stack: 2 })] } }, [
        { pack: 'skelly.deadvox', entry: 'items:fixture_stock' },
      ]);
      optIn('d-broken', { 'rows.json': { items: [{ id: 'fixture_broken' }] } });
      optIn('e-adds', { 'rows.json': { items: [item('fixture_last')] } });
      const linesFor = (...chosen: string[]) =>
        validateAt(root, ...chosen.flatMap((name) => ['--pack', `skelly.fixture-${name}`]))
          .stdout.split('\n')
          .filter((line) => !line.startsWith('Note:'));
      const alone = new Map(names.map((name) => [name, linesFor(name)]));
      const faulted = (name: string) => alone.get(name)!.filter((line) => line.startsWith('FAIL'));
      expect(faulted('b-rival').some((line) => line.includes('fixture.pack/rows.json starts[0].defaultForSite'))).toBe(
        true,
      );
      expect(faulted('c-shrinks').some((line) => line.includes('fixture.pack/rows.json starts[0].kit[0].count'))).toBe(
        true,
      );
      expect(faulted('d-broken').some((line) => line.includes('fixture.d-broken/rows.json items[0]'))).toBe(true);
      expect([...faulted('a-adds'), ...faulted('e-adds')]).toEqual([]);
      expect(linesFor(...names)).toEqual(names.flatMap((name) => alone.get(name)!));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('checks the files an opt-in declares even where the defaults could not tell which pack owns the row', () => {
    const root = makeMinimalPack();
    try {
      const opt = join(root, 'mods/fixture.opt');
      mkdirSync(join(opt, 'pack'), { recursive: true });
      // A content file named on the command line: no manifest declares it, so only the opt-in's selection owns it.
      writeFileSync(
        join(opt, 'rows.content'),
        JSON.stringify({ wieldMotions: [{ id: 'drawn', rig: 'rig.json', clips: 'clips.json' }] }),
      );
      writeFileSync(join(opt, 'rig.json'), '{}');
      writeFileSync(join(opt, 'clips.json'), '{}');
      writeFileSync(
        join(opt, 'pack/manifest.json'),
        JSON.stringify({
          id: 'skelly.fixture-opt',
          version: '1',
          tier: 'scenario',
          product: false,
          optIn: true,
          dependencies: ['skelly.deadvox'],
          overrides: [],
          files: [
            { path: 'rig.json', kind: 'json' },
            { path: 'clips.json', kind: 'json' },
          ],
        }),
      );
      const run = validateAt(root, '--pack', 'skelly.fixture-opt', 'mods/fixture.opt/rows.content');
      expect(run.status).toBe(1);
      expect(run.stdout).toContain('FAIL  mods/fixture.opt/rows.content wieldMotions[0]');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects compatible content and asset fixtures with every per-file diagnostic', () => {
    const root = makeMinimalPack('content', 'packs', 'assets');
    let stdout = '';
    try {
      const output: string[] = [];
      const status = runValidation(
        [
          'test/fixtures/content/recipe-missing-item.json',
          'test/fixtures/content/recipe-too-many-combinations.json',
          'test/fixtures/content/broken-reference.json',
          'test/fixtures/content/missing-sound-file.json',
          'test/fixtures/content/actor-with-model.json',
          'test/fixtures/content/missing-model-file.json',
          'test/fixtures/packs/stray/assets/manifest.json',
          'test/fixtures/assets/manifest.json',
        ],
        (line) => output.push(line),
        root,
      );
      expect(status).toBe(1);
      stdout = output.join('\n');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    for (const diagnostic of [
      'FAIL  test/fixtures/content/recipe-missing-item.json recipes[0].components[0][0].item: no item "golden_toilet"',
      'FAIL  test/fixtures/content/broken-reference.json loot[0].entries[1].item: no item "golden_toilet"',
      'FAIL  test/fixtures/content/missing-sound-file.json sounds[0].variants[0]: "assets/audio/missing.ogg" is not in the pack',
      'FAIL  test/fixtures/content/actor-with-model.json actors[0].name: missing',
      'FAIL  test/fixtures/content/missing-model-file.json models[0].file: "assets/models/lamp.glb" is not in the pack',
      'FAIL  test/fixtures/packs/stray/assets/manifest.json sources: "assets/models/stray.glb" is in the pack but no source lists it',
      'FAIL  test/fixtures/assets/manifest.json sources[0].author: CC-BY-4.0 needs an author',
    ]) {
      expect(stdout).toContain(diagnostic);
    }
    const cap = stdout.match(COMBINATION_CAP);
    expect(cap).not.toBeNull();
    expect(Number(cap![1])).toBeGreaterThan(Number(cap![2]));
    expect(stdout).toContain('7 file(s):');
  });

  it('accepts a model file listed by its pack manifest', () => {
    const root = makeMinimalPack('content', 'packs', 'assets');
    try {
      const run = validateAt(
        root,
        'test/fixtures/packs/lamp/lamp.json',
        'test/fixtures/packs/lamp/assets/manifest.json',
      );
      expect(run.stdout).toContain('2 file(s):');
      expect(run.stdout).toContain('1 asset sources');
      expect(run.stdout).not.toContain('FAIL  test/fixtures/packs/lamp/lamp.json');
      expect(run.stdout).not.toContain('FAIL  test/fixtures/packs/lamp/assets/manifest.json');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports a building brief issue, which the registry build leaves to validate', () => {
    const root = makeMinimalPack();
    try {
      writeFileSync(
        join(root, 'brief.json'),
        JSON.stringify({
          buildingBriefs: [
            {
              id: 'fixture_brief',
              setting: 'fixture_missing',
              tags: ['fixture'],
              eligibility: { settlementKinds: ['fixture_kind'] },
              plot: { along: 8, depth: 6 },
              styles: ['fixture_style'],
              storeys: [1, 1],
              program: { room: { purpose: 'Where the fixture stands.' } },
              references: ['A fixture reference.'],
              facade: 'A fixture facade.',
              cover: 'Fixture cover.',
            },
          ],
        }),
      );
      const run = validateAt(root, 'brief.json');
      expect(run.status).toBe(1);
      expect(run.stdout).toContain('FAIL  brief.json buildingBriefs[0].setting: no world setting "fixture_missing"');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports a firearm with no authored shot sound from the CLI', () => {
    const root = makeMinimalPack('content');
    try {
      const run = validateAt(root, 'test/fixtures/content/firearm-missing-shot-sound.json');
      expect(run.status).toBe(1);
      expect(run.stdout).toContain(
        'FAIL  test/fixtures/content/firearm-missing-shot-sound.json items[0].firearm.shotSound: missing',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps production catalogue lints active on unrelated production sites when a debug pack overrides one site', () => {
    const root = makeMinimalPack();
    const item = (id: string) => ({
      id,
      name: id,
      category: 'material',
      size: [1, 1],
      weight: 1,
      workInProgress: false,
    });
    const layout = (id: string) => ({
      id,
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      demo: false,
      bounds: { x0: 0, z0: 0, x1: 8, z1: 8 },
      ground: 0,
      terrain: [],
      buildings: [],
      player: { position: [1, 0.5, 1], bearing: 0 },
      actors: [],
      woodlands: [],
      tracks: [],
    });
    const start = (id: string, site: string, kitItem?: string) => ({
      id,
      reentry: fixtureReentry(),
      site,
      kit: kitItem ? [{ id: `k_${kitItem}`, item: kitItem, destination: { kind: 'pile', pos: [1, 0, 1] } }] : [],
      wounds: [],
      skills: {},
      recipes: [],
    });
    const pack = (dir: string, manifest: object, files: Record<string, object>, listed: object[] = []) => {
      mkdirSync(join(root, 'mods', dir, 'pack'), { recursive: true });
      for (const [path, data] of Object.entries(files)) {
        writeFileSync(join(root, 'mods', dir, path), JSON.stringify(data));
      }
      writeFileSync(
        join(root, 'mods', dir, 'pack/manifest.json'),
        JSON.stringify({
          version: '1',
          overrides: [],
          ...manifest,
          files: [...Object.keys(files).map((path) => ({ path, kind: 'content' })), ...listed],
        }),
      );
    };
    try {
      pack(
        'fixture.pack',
        { id: 'skelly.deadvox', tier: 'product', product: true, dependencies: [] },
        {
          'sounds.json': { sounds: [] },
          'world.json': {
            items: [item('fixture_clean'), item('fixture_clean_out')],
            recipeCategories: [{ id: 'fixture_cat', label: 'Fixture', order: 0 }],
            recipes: [
              {
                id: 'fixture_sink_recipe',
                category: 'fixture_cat',
                tags: [],
                searchTerms: [],
                result: { item: 'fixture_clean_out', count: 1 },
                timeGameMinutes: 1,
                skills: {},
                qualities: {},
                components: [[{ item: 'fixture_clean', count: 1 }]],
              },
            ],
            layouts: [layout('site_overridden'), layout('site_prod')],
            starts: [
              { ...start('start_overridden', 'site_overridden'), recipes: ['fixture_sink_recipe'] },
              start('start_prod', 'site_prod', 'fixture_clean'),
            ],
          },
        },
        [{ path: 'assets/manifest.json', kind: 'json' }],
      );
      pack(
        'fixture.prod-addon',
        {
          id: 'skelly.fixture-prod-addon',
          tier: 'scenario',
          product: false,
          optIn: true,
          dependencies: ['skelly.deadvox'],
        },
        {
          'addon.json': {
            items: [item('fixture_unrelated_orphan')],
            starts: [start('start_unrelated_prod', 'site_prod', 'fixture_unrelated_orphan')],
          },
        },
      );
      pack(
        'fixture.debug-override',
        {
          id: 'skelly.fixture-debug-override',
          tier: 'scenario',
          product: false,
          optIn: true,
          debugOnly: true,
          dependencies: ['skelly.deadvox', 'skelly.fixture-prod-addon'],
          overrides: [{ pack: 'skelly.deadvox', entry: 'layouts:site_overridden' }],
        },
        {
          'override.json': {
            layouts: [layout('site_overridden')],
          },
        },
      );
      const run = validateAt(root, '--pack', 'skelly.fixture-debug-override');
      expect(run.stdout).toContain('Catalogue: reachable item "fixture_unrelated_orphan" has no compatible sink');
      expect(run.stdout).not.toContain('Catalogue: reachable item "fixture_clean" has no compatible sink');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('restricts debug-override orphan suppression to demonstrated site loss, isolates baseline cache, and reports broken repairs', () => {
    const root = makeMinimalPack();
    const item = (id: string) => ({
      id,
      name: id,
      category: 'material',
      size: [1, 1],
      weight: 1,
      workInProgress: false,
    });
    const layout = (id: string) => ({
      id,
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      demo: false,
      bounds: { x0: 0, z0: 0, x1: 8, z1: 8 },
      ground: 0,
      terrain: [],
      buildings: [],
      player: { position: [1, 0.5, 1], bearing: 0 },
      actors: [],
      woodlands: [],
      tracks: [],
    });
    const start = (
      id: string,
      site: string,
      kitItems: readonly (string | { readonly item: string; readonly condition?: number })[] = [],
      recipes: readonly string[] = [],
    ) => ({
      id,
      reentry: fixtureReentry(),
      site,
      kit: kitItems.map((entry, idx) => {
        const itemId = typeof entry === 'string' ? entry : entry.item;
        const condition = typeof entry === 'string' ? undefined : entry.condition;
        return {
          id: `k_${idx}_${itemId}`,
          item: itemId,
          ...(condition === undefined ? {} : { condition }),
          destination: { kind: 'pile', pos: [1, 0, 1] },
        };
      }),
      wounds: [],
      skills: {},
      recipes: [...recipes],
    });
    const pack = (dir: string, manifest: object, files: Record<string, object>, listed: object[] = []) => {
      mkdirSync(join(root, 'mods', dir, 'pack'), { recursive: true });
      for (const [path, data] of Object.entries(files)) {
        writeFileSync(join(root, 'mods', dir, path), JSON.stringify(data));
      }
      writeFileSync(
        join(root, 'mods', dir, 'pack/manifest.json'),
        JSON.stringify({
          version: '1',
          overrides: [],
          ...manifest,
          files: [...Object.keys(files).map((path) => ({ path, kind: 'content' })), ...listed],
        }),
      );
    };
    const optInOutput = (stdout: string, optInId: string): string[] => {
      const lines = stdout.split('\n');
      const end = lines.findIndex((line) => line.startsWith(`Opt-in ${optInId}:`));
      expect(end, `expected summary line for opt-in ${optInId}`).toBeGreaterThanOrEqual(0);
      let prev = -1;
      for (let i = end - 1; i >= 0; i -= 1) {
        if (lines[i]!.startsWith('Opt-in ') || lines[i]!.startsWith('Note:')) {
          prev = i;
          break;
        }
      }
      return lines.slice(prev + 1, end);
    };
    try {
      pack(
        'fixture.pack',
        { id: 'skelly.deadvox', tier: 'product', product: true, dependencies: [] },
        {
          'sounds.json': { sounds: [] },
          'world.json': {
            items: [item('fixture_site_only_item'), item('fixture_dummy_in'), item('fixture_out')],
            recipeCategories: [{ id: 'fixture_cat', label: 'Fixture', order: 0 }],
            recipes: [
              {
                id: 'fixture_overridden_sink',
                category: 'fixture_cat',
                tags: [],
                searchTerms: [],
                result: { item: 'fixture_out', count: 1 },
                timeGameMinutes: 1,
                skills: {},
                qualities: {},
                components: [[{ item: 'fixture_site_only_item', count: 1 }]],
              },
            ],
            layouts: [layout('site_overridden'), layout('site_prod')],
            starts: [
              start('start_overridden', 'site_overridden', [], ['fixture_overridden_sink']),
              start('start_prod', 'site_prod', ['fixture_site_only_item', 'fixture_dummy_in'], []),
            ],
          },
        },
        [{ path: 'assets/manifest.json', kind: 'json' }],
      );
      // Opt-in non-debug pack outside the default selection so both debug packs share a non-debug baseline key that is
      // NOT pre-populated by checking the default selection alone.
      pack(
        'fixture.extra-prod',
        {
          id: 'skelly.fixture-extra-prod',
          tier: 'scenario',
          product: false,
          optIn: true,
          dependencies: ['skelly.deadvox'],
        },
        {
          'extra.json': {
            items: [item('fixture_extra_item')],
            recipes: [
              {
                id: 'fixture_extra_sink',
                category: 'fixture_cat',
                tags: [],
                searchTerms: [],
                result: { item: 'fixture_out', count: 1 },
                timeGameMinutes: 1,
                skills: {},
                qualities: {},
                components: [[{ item: 'fixture_extra_item', count: 1 }]],
              },
            ],
            starts: [start('start_extra', 'site_prod', ['fixture_extra_item'], ['fixture_extra_sink'])],
          },
        },
      );
      // Debug pack 1 has NO site overrides and breaks fixture_extra_sink; running it first must NOT pollute the
      // non-debug baseline for (skelly.deadvox + skelly.fixture-extra-prod).
      pack(
        'fixture.debug-no-site',
        {
          id: 'skelly.fixture-debug-no-site',
          tier: 'scenario',
          product: false,
          optIn: true,
          debugOnly: true,
          dependencies: ['skelly.deadvox', 'skelly.fixture-extra-prod'],
          overrides: [{ pack: 'skelly.fixture-extra-prod', entry: 'recipes:fixture_extra_sink' }],
        },
        {
          'break.json': {
            recipes: [
              {
                id: 'fixture_extra_sink',
                category: 'fixture_cat',
                tags: [],
                searchTerms: [],
                result: { item: 'fixture_out', count: 1 },
                timeGameMinutes: 1,
                skills: {},
                qualities: {},
                components: [[{ item: 'fixture_dummy_in', count: 1 }]],
              },
            ],
          },
        },
      );
      // Debug pack 2 overrides site_overridden AND breaks fixture_extra_sink on unrelated site_prod:
      // fixture_site_only_item lost its sink because of site_overridden (suppressed), whereas
      // fixture_extra_item was broken independently of site_overridden and MUST still be reported in its own output!
      pack(
        'fixture.debug-breaks-prod',
        {
          id: 'skelly.fixture-debug-breaks-prod',
          tier: 'scenario',
          product: false,
          optIn: true,
          debugOnly: true,
          dependencies: ['skelly.deadvox', 'skelly.fixture-extra-prod'],
          overrides: [
            { pack: 'skelly.deadvox', entry: 'layouts:site_overridden' },
            { pack: 'skelly.fixture-extra-prod', entry: 'recipes:fixture_extra_sink' },
          ],
        },
        {
          'override.json': {
            layouts: [layout('site_overridden')],
            recipes: [
              {
                id: 'fixture_extra_sink',
                category: 'fixture_cat',
                tags: [],
                searchTerms: [],
                result: { item: 'fixture_out', count: 1 },
                timeGameMinutes: 1,
                skills: {},
                qualities: {},
                components: [[{ item: 'fixture_dummy_in', count: 1 }]],
              },
            ],
          },
        },
      );
      // Opt-in pack adding a repair recipe whose target item is never reachable across production starts.
      pack(
        'fixture.broken-repair',
        {
          id: 'skelly.fixture-broken-repair',
          tier: 'scenario',
          product: false,
          optIn: true,
          dependencies: ['skelly.deadvox'],
        },
        {
          'repair.json': {
            items: [item('fixture_unfound_repair_target')],
            recipes: [
              {
                id: 'fixture_orphan_repair',
                category: 'fixture_cat',
                tags: [],
                searchTerms: [],
                kind: 'repair',
                repair: { amount: 0.2, perSkill: 0, skill: 'crafting' },
                result: { item: 'fixture_unfound_repair_target', count: 1 },
                timeGameMinutes: 5,
                skills: {},
                qualities: {},
                components: [],
              },
            ],
            starts: [start('start_repair', 'site_prod', [], ['fixture_orphan_repair'])],
          },
        },
      );
      // Shared non-core repair recipe owned by a common pack; production site A has the damaged target
      // (so the union catalogue can execute it), while production site B lacks it completely. Site B MUST fail.
      pack(
        'fixture.shared-repair-lib',
        {
          id: 'skelly.fixture-shared-repair-lib',
          tier: 'scenario',
          product: false,
          optIn: true,
          dependencies: ['skelly.deadvox'],
        },
        {
          'shared-repair.json': {
            items: [item('fixture_shared_gear')],
            recipes: [
              {
                id: 'fixture_shared_repair',
                category: 'fixture_cat',
                tags: [],
                searchTerms: [],
                kind: 'repair',
                repair: { amount: 0.2, perSkill: 0, skill: 'crafting' },
                result: { item: 'fixture_shared_gear', count: 1 },
                timeGameMinutes: 5,
                skills: {},
                qualities: {},
                components: [],
              },
            ],
          },
        },
      );
      pack(
        'fixture.shared-repair-sites',
        {
          id: 'skelly.fixture-shared-repair-sites',
          tier: 'scenario',
          product: false,
          optIn: true,
          dependencies: ['skelly.deadvox', 'skelly.fixture-shared-repair-lib'],
        },
        {
          'sites.json': {
            layouts: [layout('site_has_gear'), layout('site_missing_gear')],
            starts: [
              start(
                'start_has_gear',
                'site_has_gear',
                [{ item: 'fixture_shared_gear', condition: 0.5 }],
                ['fixture_shared_repair'],
              ),
              start('start_missing_gear', 'site_missing_gear', [], ['fixture_shared_repair']),
            ],
          },
        },
      );

      // Run both debug selections in one process and inspect each selection's own emitted lines independently.
      const multi = validateAt(
        root,
        '--pack',
        'skelly.fixture-debug-no-site',
        '--pack',
        'skelly.fixture-debug-breaks-prod',
      );
      expect(multi.status).toBe(1);
      const firstLines = optInOutput(multi.stdout, 'skelly.fixture-debug-no-site').join('\n');
      const secondLines = optInOutput(multi.stdout, 'skelly.fixture-debug-breaks-prod').join('\n');
      expect(firstLines).toContain('Catalogue: reachable item "fixture_extra_item" has no compatible sink');
      expect(secondLines).toContain('Catalogue: reachable item "fixture_extra_item" has no compatible sink');
      expect(secondLines).not.toContain('Catalogue: reachable item "fixture_site_only_item" has no compatible sink');

      const repairRun = validateAt(root, '--pack', 'skelly.fixture-broken-repair');
      expect(repairRun.status).toBe(1);
      expect(repairRun.stdout).toContain('repair recipe "fixture_orphan_repair" has no reachable repair target');

      const sharedRepairRun = validateAt(root, '--pack', 'skelly.fixture-shared-repair-sites');
      expect(sharedRepairRun.status).toBe(1);
      expect(sharedRepairRun.stdout).toContain(
        'Start "start_missing_gear": repair recipe "fixture_shared_repair" has no reachable repair target',
      );
      expect(sharedRepairRun.stdout).not.toContain('Start "start_has_gear": repair recipe "fixture_shared_repair"');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('resolves capability diagnostic provenance to authored content sections and formats fallback paths cleanly', () => {
    const root = makeMinimalPack();
    const pack = (dir: string, manifest: object, files: Record<string, object>, listed: object[] = []) => {
      mkdirSync(join(root, 'mods', dir, 'pack'), { recursive: true });
      for (const [path, data] of Object.entries(files)) {
        writeFileSync(join(root, 'mods', dir, path), JSON.stringify(data));
      }
      writeFileSync(
        join(root, 'mods', dir, 'pack/manifest.json'),
        JSON.stringify({
          version: '1',
          overrides: [],
          ...manifest,
          files: [...Object.keys(files).map((path) => ({ path, kind: 'content' })), ...listed],
        }),
      );
    };
    const cellIds = Array.from({ length: 5 }, (_, i) => `fixture_prov_c${i}`);
    const cellItems = cellIds.map((id) => ({
      id,
      name: id,
      category: 'material',
      size: [1, 1],
      weight: 1,
      workInProgress: false,
      consumable: { capacity: 100 },
    }));
    const slots = cellIds.map((item, idx) => ({
      id: `s${idx}`,
      name: `s${idx}`,
      accepts: [item],
      service: { timeGameMinutes: 1, qualities: {}, skills: {} },
    }));
    const kitFor = (c0HighCond: number, extra: object[] = []) => [
      { id: 'mat', item: 'fixture_prov_mat', destination: { kind: 'pile', pos: [1, 0, 1] } },
      { id: 'c0_lo', item: cellIds[0], destination: { kind: 'pile', pos: [1, 0, 1] }, condition: 0.5, fill: 0.1 },
      {
        id: 'c0_hi',
        item: cellIds[0],
        destination: { kind: 'pile', pos: [1, 0, 1] },
        condition: c0HighCond,
        fill: 0.9,
      },
      ...cellIds.slice(1).flatMap((item, idx) => [
        { id: `lo_${idx}`, item, destination: { kind: 'pile', pos: [1, 0, 1] }, condition: 1, fill: 0.1 },
        { id: `hi_${idx}`, item, destination: { kind: 'pile', pos: [1, 0, 1] }, condition: 0.5, fill: 0.9 },
      ]),
      ...extra,
    ];
    try {
      pack(
        'fixture.pack',
        { id: 'skelly.deadvox', tier: 'product', product: true, dependencies: [] },
        {
          'sounds.json': { sounds: [] },
          'world.json': {
            ...fixtureMaterialContent(),
            skills: [{ id: 'crafting', capability: 'crafting', name: 'Crafting', training: { craftingTierOffset: 1 } }],
            skillProgression: [
              {
                id: 'fixture_prog',
                capability: 'progression',
                practicePerLevel: 10,
                recoveryConditions: [],
              },
            ],
            powerDevices: [
              { id: 'fixture_prov_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 },
              { id: 'fixture_prov_mdev', kind: 'consumer', priority: 1, demandWatts: 100 },
            ],
            recipeCategories: [{ id: 'fixture_cat', label: 'Fixture', order: 0 }],
          },
        },
        [{ path: 'assets/manifest.json', kind: 'json' }],
      );
      pack(
        'fixture.prov',
        {
          id: 'skelly.fixture-prov',
          tier: 'scenario',
          product: false,
          optIn: true,
          dependencies: ['skelly.deadvox'],
        },
        {
          'prov.json': {
            items: [
              ...cellItems,
              {
                id: 'fixture_prov_mat',
                name: 'Prov mat',
                category: 'material',
                size: [1, 1],
                weight: 1,
                workInProgress: false,
              },
              {
                id: 'fixture_prov_out',
                name: 'Prov out',
                category: 'material',
                size: [1, 1],
                weight: 1,
                workInProgress: false,
              },
              {
                id: 'fixture_prov_orphan',
                name: 'Prov orphan',
                category: 'material',
                size: [1, 1],
                weight: 1,
                workInProgress: false,
              },
            ],
            partBlueprints: [{ id: 'fixture_prov_gen_bp', slots }],
            furniture: [
              {
                id: 'fixture_prov_gen',
                name: 'Prov gen',
                size: [1, 1, 1],
                color: '#888888',
                material: FIXTURE_MATERIAL,
                massKg: 100,
                breach: fixtureBreach(),
                takeApart: { parts: 'fixture_prov_gen_bp' },
                power: {
                  device: 'fixture_prov_gdev',
                  fuelLitres: 0,
                  enabled: true,
                  requires: slots.map((s, idx) => ({
                    slot: s.id,
                    parts: [cellIds[idx]],
                    minimum: 0.5,
                    critical: true,
                  })),
                },
              },
              {
                id: 'fixture_prov_mill',
                name: 'Prov mill',
                size: [1, 1, 1],
                color: '#888888',
                material: FIXTURE_MATERIAL,
                massKg: 100,
                breach: fixtureBreach(),
                workstation: { id: 'fixture_prov_ws', qualities: {}, workFactorBonus: 0 },
                power: { device: 'fixture_prov_mdev', fuelLitres: 0, enabled: false },
              },
            ],
            templates: [
              {
                id: 'fixture_prov_tpl',
                lootContext: { usage: ['Residential'], tier: 'Tier1' },
                size: [2, 1, 1],
                layers: [['GM']],
                palette: { G: { furniture: 'fixture_prov_gen' }, M: { furniture: 'fixture_prov_mill' } },
              },
            ],
            layouts: [
              {
                id: 'site_prov',
                lootContext: { usage: ['Residential'], tier: 'Tier1' },
                demo: false,
                bounds: { x0: 0, z0: 0, x1: 8, z1: 8 },
                ground: 0,
                terrain: [],
                buildings: [{ template: 'fixture_prov_tpl', position: [1, 0, 1], rotation: 0 }],
                player: { position: [6, 0.5, 6], bearing: 0 },
                actors: [],
                woodlands: [],
                tracks: [],
              },
            ],
            recipes: [
              {
                id: 'fixture_prov_crepair',
                category: 'fixture_cat',
                tags: [],
                searchTerms: [],
                kind: 'repair',
                repair: { amount: 0.05, perSkill: 0, skill: 'crafting' },
                result: { item: cellIds[0], count: 1 },
                timeGameMinutes: 5,
                skills: { crafting: 0 },
                qualities: {},
                workstation: 'fixture_prov_ws',
                components: [],
              },
              {
                id: 'fixture_prov_cjob1',
                category: 'fixture_cat',
                tags: [],
                searchTerms: [],
                result: { item: 'fixture_prov_out', count: 1 },
                timeGameMinutes: 1,
                skills: { crafting: 1 },
                qualities: {},
                workstation: 'fixture_prov_ws',
                components: [[{ item: 'fixture_prov_mat', count: 1 }]],
              },
            ],
          },
          'starts.json': {
            starts: [
              {
                id: 'start_prov_c5',
                reentry: fixtureReentry(),
                site: 'site_prov',
                kit: kitFor(1, [
                  { id: 'orph', item: 'fixture_prov_orphan', destination: { kind: 'pile', pos: [1, 0, 1] } },
                ]),
                wounds: [],
                skills: {},
                recipes: ['fixture_prov_crepair', 'fixture_prov_cjob1'],
              },
              {
                id: 'start_prov_s5',
                reentry: fixtureReentry(),
                site: 'site_prov',
                kit: kitFor(0.98),
                wounds: [],
                skills: {},
                recipes: ['fixture_prov_crepair', 'fixture_prov_cjob1'],
              },
            ],
          },
        },
      );
      const run = validateAt(root, '--pack', 'skelly.fixture-prov');
      expect(run.status).toBe(1);
      // Constructive truncation emits `recipe:fixture_prov_crepair` and must resolve to `prov.json recipes[0]`.
      expect(run.stdout).toMatch(PROV_CONSTRUCTIVE_RECIPE);
      expect(run.stdout).not.toContain('starts[0]recipe:');
      // Skill-search truncation emits `.skills.crafting` and must format cleanly onto the start's own origin.
      expect(run.stdout).toMatch(PROV_SKILL_TRUNCATION);
      // Orphan-source lint emits `items:fixture_prov_orphan` and must resolve to `prov.json items[6]`.
      expect(run.stdout).toMatch(PROV_ORPHAN_ITEM);
      expect(run.stdout).not.toContain('starts[0]items:');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
