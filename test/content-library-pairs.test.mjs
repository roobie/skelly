// A shared content library that Jsonnet sources still import keeps a TypeScript copy while content migrates (see
// `docs/decisions/0011-typescript-content.md`, "Migration"). Each pair must give equal values for every call below,
// so a change to one copy fails here until the other matches. A Jsonnet copy no Jsonnet source imports fails here too,
// since it should then be deleted and its pair dropped from `PAIRS`.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { test } from 'node:test';
import catalogue from '../packages/skelly-assets/models/guns/tables/catalogue.json' with { type: 'json' };
import { documentText } from '../tools/content/canonical.mjs';
import { reentry } from '../tools/content/lib/reentry.ts';
import { ids as severedIds } from '../tools/content/lib/severed-parts.ts';
import {
  common,
  day,
  dependencies,
  fixture,
  fixtureBase,
  fromLayouts,
  look,
  notSiteDefault,
  testStartsFromLayouts,
  withoutInheritedBeans,
} from '../tools/content/lib/start-kit.ts';
import { compileJsonnetFile, LIBRARY_ROOT, REPOSITORY_ROOT, SOURCE_ROOTS } from '../tools/jsonnet/index.mjs';

/**
 * @typedef {{
 *   jsonnet: string,
 *   typescript: () => Promise<object>,
 *   cases: unknown[][],
 *   jsonnetCall: (args: string[], values: any[]) => string,
 *   typescriptCall: (library: any, args: any[]) => unknown,
 * }} Pair
 * `cases` are argument lists. `jsonnetCall` writes a call of the Jsonnet library, bound to `lib`, on the arguments
 * named in `args`, whose values are `values`; `typescriptCall` makes the same call of the TypeScript module.
 */

const BASE = { style: 'work_site_block', lootContext: { usage: ['Industrial'], tier: 'Tier2', lowerTiers: true } };
const BAYS = [
  ['window_n', [1, 2, 0], 'n'],
  ['window_e', [9, 2, 3], 'e'],
];

// Two packs' releases, with credits in more than one hand, a sound with variants, a model sidecar and a file no
// content names, so `consumed` filters, credits and orders.
const RELEASE = {
  packs: {
    'skelly.guns': {
      files: [
        'assets/models/rifle.glb',
        'assets/models/rifle.model.json',
        'assets/models/spare.glb',
        'sounds/shot/1.ogg',
        'sounds/shot/2.ogg',
      ],
    },
    'skelly.other': { files: ['assets/models/other.glb'] },
  },
  models: [
    { pack: 'skelly.guns', path: 'assets/models/rifle.glb', credits: { author: 'Zoë', licence: 'CC0-1.0' } },
    { pack: 'skelly.guns', path: 'assets/models/spare.glb', credits: { author: 'Ann', licence: 'CC0-1.0' } },
    { pack: 'skelly.other', path: 'assets/models/other.glb', credits: { author: 'Ann', licence: 'CC0-1.0' } },
  ],
  sounds: [
    {
      pack: 'skelly.guns',
      credits: { author: 'Ann', licence: 'CC-BY-4.0' },
      variants: [{ path: 'sounds/shot/2.ogg' }, { path: 'sounds/shot/1.ogg' }],
    },
  ],
};
const CONSUMERS = [
  { models: [{ id: 'rifle', mesh: 'assets/models/rifle.glb' }] },
  { sounds: { shot: { takes: ['sounds/shot/2.ogg', 'sounds/shot/1.ogg'] } }, count: 2 },
];

const CUSTOM_KIT_ROW = {
  id: 'scenario_start',
  site: 'scenarioSite',
  skills: { mechanics: 1 },
  defaultForSite: true,
  kit: [
    { id: 'beans', item: 'canned_beans', destination: { kind: 'worn' } },
    { id: 'compass', item: 'compass', destination: { kind: 'worn' } },
  ],
};
const LAYOUTS = [{ id: 'TestHouse' }, { id: 'TutorialSite', startTimeGameTimeOfDay: '17:00' }, { id: 'ÉCOLE' }];

/** @type {Record<string, { jsonnet: (args: string[]) => string, typescript: (values: any[]) => unknown }>} */
const START_KIT_CASES = {
  dependencies: {
    jsonnet: ([, packs]) => `lib.dependencies(${packs})`,
    typescript: ([, packs]) => dependencies(packs),
  },
  day: {
    jsonnet: () => 'lib.day',
    typescript: () => day,
  },
  common: {
    jsonnet: () => 'lib.common',
    typescript: () => common,
  },
  fixtureBase: {
    jsonnet: () => 'lib.fixture',
    typescript: () => fixtureBase,
  },
  withoutInheritedBeans: {
    jsonnet: ([, row]) => `${row} + lib.withoutInheritedBeans`,
    typescript: ([, row]) => withoutInheritedBeans(row),
  },
  fixture: {
    jsonnet: ([, overrides]) => `lib.fixture + ${overrides}`,
    typescript: ([, overrides]) => fixture(overrides),
  },
  fixtureNotSiteDefault: {
    jsonnet: ([, overrides]) => `lib.fixture + lib.notSiteDefault + ${overrides}`,
    typescript: ([, overrides]) => notSiteDefault(fixture(overrides)),
  },
  look: {
    jsonnet: ([, row]) => `${row} + lib.look`,
    typescript: ([, row]) => look(row),
  },
  lookNotSiteDefault: {
    jsonnet: ([, row, overrides]) => `${row} + lib.look + lib.notSiteDefault + ${overrides}`,
    typescript: ([, row, overrides]) => notSiteDefault(look(/** @type {typeof CUSTOM_KIT_ROW} */ (row), overrides)),
  },
  fromLayouts: {
    jsonnet: ([, layouts]) => `lib.fromLayouts(${layouts})`,
    typescript: ([, layouts]) => fromLayouts(layouts),
  },
  testStartsFromLayouts: {
    jsonnet: ([, layouts]) => `lib.testStartsFromLayouts(${layouts})`,
    typescript: ([, layouts]) => testStartsFromLayouts(layouts),
  },
};

const PAINT = {
  shell: '#657063',
  frame: '#454f45',
  door: '#768170',
  metal: '#a1aaa0',
  shadow: '#252e29',
  wear: '#929b86',
  badge: '#b9bba7',
};
const SUPPLY = { ...PAINT, upper: '#7f9c9e' };
const SHELF = { id: 'shelf', size: [2, 3, 1], shape: [], appearance: { surface: 'painted-metal' } };
const LADDER = { id: 'ladder', size: [1, 4, 1], climbable: {} };
const HAMMER = {
  quality: 'hammering',
  level: 3,
  timeSimSeconds: 4,
  fastestTimeSimSeconds: 2.5,
  strikeSound: 'lock_hammer',
};
const SITE = {
  id: 'yard',
  size: [4, 2, 3],
  lootContext: BASE.lootContext,
  layers: [
    ['#..c', 's..g', 'f..l'],
    ['#...', '....', '....'],
  ],
  palette: {
    '#': 'brick',
    '.': 'air',
    c: { furniture: 'chair' },
    s: { spawn: 'walker' },
    g: { ground: true },
    f: { furniture: 'desk' },
    l: { groundLoot: 'junk' },
  },
};
const ITEMS = { items: [{ id: 'apple' }, { id: 'sample', workInProgress: true }] };
const cataloguePart = catalogue.parts.find((entry) => 'params' in entry);
const [severedId] = severedIds;
if (cataloguePart === undefined || severedId === undefined) {
  throw new Error('the economy pair needs a loose part and a severed part from the release');
}

/**
 * For functions with identical calling conventions, a case names the function followed by its arguments.
 * @param {string} name
 * @param {Pair['typescript']} typescript
 * @param {[string, ...unknown[]][]} cases
 * @returns {Pair}
 */
const calls = (name, typescript, cases) => ({
  jsonnet: `tools/jsonnet/lib/${name}.libsonnet`,
  typescript,
  cases,
  jsonnetCall: ([, ...args], [method]) => `lib.${method}(${args.join(', ')})`,
  typescriptCall: (library, [method, ...args]) => library[method](...args),
});

/** @type {Pair[]} */
const PAIRS = [
  {
    jsonnet: 'packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-perimeter.libsonnet',
    typescript: () => import('../packages/deadvox/mods/skelly.deadvox.scenario.holdout/holdout-perimeter.ts'),
    cases: [
      [
        [1, 3],
        [24, 32],
      ],
    ],
    jsonnetCall: ([at, size]) => `lib.ring('yard_', lib.chainLink, ${at}, ${size}, [
      lib.gateAt('entry', 's', 2), lib.gateAt('rear', 'n', 1, 'perimeter'), lib.doorwayAt('staff', 'e', 3)])`,
    typescriptCall: (lib, [at, size]) =>
      lib.chainLinkRing('yard_', at, size, [
        lib.gateAt('entry', 's', 2),
        lib.gateAt('rear', 'n', 1, 'perimeter'),
        lib.doorwayAt('staff', 'e', 3),
      ]),
  },
  {
    jsonnet: 'tools/jsonnet/lib/furniture-shape.libsonnet',
    typescript: () => import('../tools/content/lib/furniture-shape.ts'),
    cases: [
      [
        {
          furniture: [SHELF, { ...SHELF, solid: false }, { ...SHELF, door: {} }, { ...SHELF, solidFill: 0.3 }, LADDER],
        },
      ],
    ],
    jsonnetCall: ([doc]) => `[lib.solidFill, lib.collide(${doc}.furniture), lib.colliding(${doc})]`,
    typescriptCall: (lib, [doc]) => [lib.solidFill, lib.collide(doc.furniture), lib.colliding(doc)],
  },
  {
    jsonnet: 'tools/jsonnet/lib/furniture-breach.libsonnet',
    typescript: () => import('../tools/content/lib/furniture-breach.ts'),
    cases: [
      [SHELF, LADDER, { id: 'van', size: [2, 4, 6], vehicle: {} }],
      [
        { ...LADDER, climbable: { load: 100 } },
        { ...SHELF, container: {}, door: { openSound: 'click' }, material: 'wood' },
        {
          id: 'leaf',
          size: [2, 4, 1],
          door: {},
          breach: { minimumStrength: 1, durability: 20 },
          material: 'wood',
          massKg: 8,
          moveSounds: { lift: 'lift', drag: 'drag' },
        },
      ],
      [
        { id: 'frame', size: [6, 8, 2], shape: [{ position: [0, 0, 0], size: [1, 8, 1] }] },
        { id: 'rug', size: [4, 1, 2], solid: false, cover: true },
        { id: 'target', size: [1, 4, 5], shotTarget: true },
        { id: 'counter', size: [2, 2, 1], appearance: { kind: 'drawers', surface: 'plastic' } },
      ],
    ],
    jsonnetCall: () =>
      '[lib.light, lib.sturdy, lib.kept, lib.kindOf(args[0]), lib.materialOf(args[0]), lib.estimatedMassKg(args[0]), lib.breakable(args), lib.breaking({ furniture: args })]',
    typescriptCall: (lib, pieces) => [
      lib.light,
      lib.sturdy,
      lib.kept,
      lib.kindOf(pieces[0]),
      lib.materialOf(pieces[0]),
      lib.estimatedMassKg(pieces[0]),
      lib.breakable(pieces),
      lib.breaking({ furniture: pieces }),
    ],
  },
  calls('cabinet-shapes', () => import('../tools/content/lib/cabinet-shapes.ts'), [
    ['supply', [2, 3, 1], SUPPLY],
    ['supply', [2, 3, 1], SUPPLY, true],
    ['gun', [3, 5, 2], PAINT],
  ]),
  {
    jsonnet: 'tools/jsonnet/lib/door-detail.libsonnet',
    typescript: () => import('../tools/content/lib/door-detail.ts'),
    cases: [[3]],
    jsonnetCall: ([count]) => `[lib, lib.hatch + { fields: [1, 2], hinges: super.hinges + { count: ${count} } }]`,
    typescriptCall: (lib, [count]) => [lib, { ...lib.hatch, fields: [1, 2], hinges: { ...lib.hatch.hinges, count } }],
  },
  {
    jsonnet: 'tools/jsonnet/lib/door-forcing.libsonnet',
    typescript: () => import('../tools/content/lib/door-forcing.ts'),
    cases: [
      [{ quality: 'prying', level: 3, timeSimSeconds: 15, fastestTimeSimSeconds: 7.5 }],
      [HAMMER],
      [HAMMER, { timeSimSeconds: 12, fastestTimeSimSeconds: 7 }],
    ],
    jsonnetCall: ([base, overrides]) => `local method = lib + ${base}; method + ${overrides ?? '{}'}`,
    typescriptCall: (lib, [base, overrides]) => lib.forcing({ ...base, ...overrides }),
  },
  calls('damage-resistance', () => import('../tools/content/lib/damage-resistance.ts'), [
    ['resistance', 0.2, 0.8, 0.8, 0.15, 0.7, 0, 0.2, 0.8, 1],
    ['resistance', 0.4, 0.7, 0.6, 0.2, 0.6, 0, 0.3, 0.6, 0.1],
  ]),
  calls('item-policy', () => import('../tools/content/lib/item-policy.ts'), [
    ['itemPack', ITEMS],
    ['itemPack', { models: [] }],
  ]),
  {
    jsonnet: 'tools/jsonnet/lib/attempt-policy.libsonnet',
    typescript: () => import('../tools/content/lib/attempt-policy.ts'),
    cases: [[]],
    jsonnetCall: () => 'lib',
    typescriptCall: (lib) => lib,
  },
  calls('loot-rows', () => import('../tools/content/lib/loot-rows.ts'), [
    ['item', 'bandage', 1],
    ['item', 'water_bottle', 2, null, [0.4, 1], [0.2, 0.6]],
    ['item', 'painkillers', 2, [1, 3], null, null, true, 'loose_pills'],
    ['table', 'snacks', 2],
    ['table', 'junk', 3, 'drawer'],
    ['nothing', 4],
    ['nothing', 1, 'empty'],
  ]),
  calls('skill-curve', () => import('../tools/content/lib/skill-curve.ts'), [
    ['between', 0.1, 0.37, 4],
    ['between', 1, 0.42, 5],
  ]),
  {
    jsonnet: 'tools/jsonnet/lib/severed-parts.libsonnet',
    typescript: () => import('../tools/content/lib/severed-parts.ts'),
    cases: [['uncut']],
    jsonnetCall: ([uncut]) =>
      `[lib.parts, lib.ids, lib.models, lib.title(lib.ids[0]), lib.itemsOf(lib.parts[0].type), lib.itemsOf(${uncut})]`,
    typescriptCall: (lib, [uncut]) => [
      lib.parts,
      lib.ids,
      lib.models,
      lib.title(lib.ids[0]),
      lib.itemsOf(lib.parts[0].type),
      lib.itemsOf(uncut),
    ],
  },
  {
    jsonnet: 'tools/jsonnet/lib/cellar-plant.libsonnet',
    typescript: () => import('../tools/content/lib/cellar-plant.ts'),
    cases: [
      [
        'plant',
        { style: 'brick_townhouse', lootContext: { usage: ['Residential'], tier: 'Tier1' } },
        'cellar_plant',
        [10, 1, 6],
      ],
    ],
    jsonnetCall: ([id, base, slot, at]) =>
      `local cellar = lib(${id}, ${base}); [cellar.mapPieces, cellar.slot(${slot}, ${at})]`,
    typescriptCall: (lib, [id, base, slot, at]) => {
      const cellar = lib.cellarPlant(id, base);
      return [cellar.mapPieces, cellar.slot(slot, at)];
    },
  },
  {
    jsonnet: 'tools/jsonnet/lib/authored-site-kit.libsonnet',
    typescript: () => import('../tools/content/lib/authored-site-kit.ts'),
    cases: [
      [SITE, [0, 0, 0]],
      [SITE, [3, 0, 1], [[1, 0, 0]], 1],
    ],
    jsonnetCall: ([site, at, bays, turn]) =>
      `[lib.style, lib.piece(${site}${bays ? `, ${bays}` : ''}), lib.slot('body', ${site}, ${at}${turn ? `, ${turn}` : ''})]`,
    typescriptCall: (lib, [site, at, bays, turn]) => [
      lib.style,
      lib.piece(site, bays),
      lib.slot('body', site, at, turn),
    ],
  },
  calls('economy', () => import('../tools/content/lib/economy.ts'), [
    [
      'itemEconomy',
      [
        { id: 'gauntlet_public_memo' },
        { id: 'apple' },
        { id: 'breach_charge' },
        { id: 'morphine' },
        { id: 'riot_helmet' },
        { id: 'optic_hunting_3_9x' },
        { id: 'bear_trap' },
      ],
    ],
    [
      'itemEconomy',
      [{ id: 'engine_hoist' }, { id: 'test_part', vehicle: {} }, { id: 'test_view', opticView: 'unavailable' }],
    ],
    ['itemEconomy', [{ id: cataloguePart.id }, { id: severedId }]],
    ['itemPack', ITEMS],
    [
      'pack',
      {
        ...ITEMS,
        templates: [
          { id: 'hunter_cabin', palette: { C: { furniture: 'crate' }, '.': 'air' } },
          { id: 'dads_cabin', palette: { G: { furniture: 'shelf' } } },
          { id: 'camp_hq', palette: { R: { furniture: 'desk' } } },
        ],
      },
    ],
    ['pack', { layouts: [{ buildings: [{ template: 'shed' }, { template: 'triage_tent' }] }] }],
  ]),
  {
    jsonnet: 'packages/mods/skelly.audio.impact/landings.libsonnet',
    typescript: () => import('../packages/mods/skelly.audio.impact/landings.ts'),
    cases: [
      ['metal', 'timber', 'steel'],
      ['wood', 'unmapped', 'textile'],
      ['concrete', 'metal', 'wood'],
    ],
    jsonnetCall: ([surface, block, furniture]) =>
      `[lib.families, lib.takes, lib.on(${surface}), lib.forBlock(${block}), lib.forFurniture(${furniture})]`,
    typescriptCall: (lib, [surface, block, furniture]) => [
      lib.families,
      lib.takes,
      lib.on(surface),
      lib.forBlock(block),
      lib.forFurniture(furniture),
    ],
  },
  {
    jsonnet: 'tools/jsonnet/lib/used-models.libsonnet',
    typescript: () => import('../tools/content/lib/used-models.ts'),
    cases: [
      [
        [{ id: 'coat' }, { id: 'spare' }, { id: 'bag', file: 'bag.glb' }],
        [
          { items: [{ worn: { model: 'bag', overTorso: { jacket: 'coat' } } }], mapPieces: [{ model: 'spare' }] },
          { items: [{ model: 'bag' }] },
        ],
      ],
      [
        [{ id: 'leaf' }, { id: 'branch' }, { id: 'tree' }],
        [{ models: [{ id: 'tree', model: 'branch' }] }, { graphics: [{ chunks: { models: ['leaf', 'other'] } }] }],
      ],
    ],
    jsonnetCall: ([index, consumers]) => `lib(${index}, ${consumers})`,
    typescriptCall: (library, [index, consumers]) => library.usedModels(index, consumers),
  },
  {
    jsonnet: 'tools/jsonnet/lib/item-presentation.libsonnet',
    typescript: () => import('../tools/content/lib/item-presentation.ts'),
    cases: [
      [
        { 'assets/models/bag.glb': { materials: ['cloth-blue', 'brass'], pieces: ['body', 'clasp'] } },
        { models: [{ id: 'bag', file: 'assets/models/bag.glb', roll: 90 }], items: [{ model: 'bag' }] },
      ],
      [
        { 'assets/models/jar.glb': { materials: [null], bounds: { min: [-1, 0, -1], max: [1, 2, 1] } } },
        { models: [{ id: 'bottle', file: 'assets/models/jar.glb' }] },
        { jar: ['glass'] },
        { bottle: { kind: 'fill', piece: 'liquid', axis: 'y', bands: [{ from: 0, scale: 0.5 }] } },
      ],
    ],
    jsonnetCall: ([metadata, pack, ...options]) => `lib(${[metadata, ...options].join(', ')}).pack(${pack})`,
    typescriptCall: (library, [metadata, pack, ...options]) =>
      library.itemPresentation(metadata, ...options).pack(pack),
  },
  {
    jsonnet: 'tools/jsonnet/lib/storey-loot.libsonnet',
    typescript: () => import('../tools/content/lib/storey-loot.ts'),
    cases: [
      [{ usage: ['Industrial'] }, 'Tier1'],
      [{ usage: ['Military', 'Medical'], abundance: 'scarce' }, 'Tier3'],
    ],
    jsonnetCall: ([building, tier]) => `lib.context(${building}, ${tier})`,
    typescriptCall: (library, [building, tier]) => library.context(building, tier),
  },
  {
    jsonnet: 'tools/jsonnet/lib/window-slots.libsonnet',
    typescript: () => import('../tools/content/lib/window-slots.ts'),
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
  {
    jsonnet: 'tools/jsonnet/lib/reentry.libsonnet',
    typescript: () => import('../tools/content/lib/reentry.ts'),
    cases: [[]],
    jsonnetCall: () => 'lib',
    typescriptCall: () => reentry,
  },
  {
    jsonnet: 'tools/jsonnet/lib/start-kit.libsonnet',
    typescript: () => import('../tools/content/lib/start-kit.ts'),
    cases: [
      // One pack sorts after every owner and repeats one, so the call orders and drops duplicates.
      ['dependencies', []],
      ['dependencies', ['skelly.zz', 'skelly.melee', 'skelly.aa']],
      ['day'],
      ['common'],
      ['fixtureBase'],
      ['withoutInheritedBeans', CUSTOM_KIT_ROW],
      ['fixture', { id: 'fixture_default', site: 'siteA', startTimeGameTimeOfDay: '12:00' }],
      ['fixtureNotSiteDefault', { id: 'fixture_non_default', site: 'siteB', startTimeGameTimeOfDay: '00:00' }],
      // A single-colon `defaultForSite` on top of hidden `notSiteDefault` stays hidden in Jsonnet.
      ['fixtureNotSiteDefault', { id: 'fixture_hidden_override', site: 'siteC', defaultForSite: true }],
      // Own `kit` replaces the filtered kit without re-filtering beans, and own `skills` overrides `{}`.
      [
        'fixture',
        {
          id: 'fixture_own_kit',
          site: 'siteD',
          kit: [{ id: 'beans', item: 'canned_beans', destination: { kind: 'worn' } }],
          skills: { mechanics: 3 },
        },
      ],
      ['look', CUSTOM_KIT_ROW],
      ['lookNotSiteDefault', CUSTOM_KIT_ROW, { id: 'scenario_look', startTimeGameTimeOfDay: '00:00' }],
      ['lookNotSiteDefault', CUSTOM_KIT_ROW, { skills: { mechanics: 3 }, kit: CUSTOM_KIT_ROW.kit }],
      ['fromLayouts', LAYOUTS],
      ['testStartsFromLayouts', LAYOUTS],
    ],
    jsonnetCall: (args, [kind]) => {
      const entry = START_KIT_CASES[kind];
      if (entry === undefined) {
        throw new Error(`unknown start-kit pair case ${kind}`);
      }
      return entry.jsonnet(args);
    },
    typescriptCall: (_library, values) => {
      const entry = START_KIT_CASES[values[0]];
      if (entry === undefined) {
        throw new Error(`unknown start-kit pair case ${values[0]}`);
      }
      return entry.typescript(values);
    },
  },
  {
    jsonnet: 'tools/jsonnet/lib/built-pack.libsonnet',
    typescript: () => import('../tools/content/lib/built-pack.ts'),
    cases: [
      ['skelly.guns', CONSUMERS, RELEASE],
      ['skelly.other', CONSUMERS, RELEASE],
      ['skelly.none', CONSUMERS, RELEASE],
    ],
    jsonnetCall: ([id, consumers, release]) => `lib.consumed(${id}, ${consumers}, ${release})`,
    typescriptCall: (library, [id, consumers, release]) => library.consumed(id, consumers, release),
  },
];

for (const pair of PAIRS) {
  test(`TypeScript gives the values ${pair.jsonnet} gives`, async () => {
    const library = await pair.typescript();
    const directory = mkdtempSync(join(tmpdir(), 'content-library-pair-'));
    try {
      for (const [index, args] of pair.cases.entries()) {
        const source = join(directory, `case-${index}.jsonnet`);
        const names = args.map((_, n) => `args[${n}]`);
        writeFileSync(
          source,
          `local lib = import '${pair.jsonnet}';\nlocal args = ${JSON.stringify(args)};\n${pair.jsonnetCall(names, args)}\n`,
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
const IMPORT = /\bimport\s+'([^']+)'/g;

/**
 * The repository paths `text`, at `path`, imports: each relative to its file and from the repository root.
 * @param {string} path
 * @param {string} text
 */
const importedPaths = (path, text) =>
  [...text.matchAll(IMPORT)].flatMap(([, target = '']) => [join(dirname(path), target), normalize(target)]);

test('every paired Jsonnet library still has a Jsonnet importer', () => {
  const imported = new Set(
    [...SOURCE_ROOTS, LIBRARY_ROOT].flatMap((root) =>
      readdirSync(join(REPOSITORY_ROOT, root), { recursive: true, encoding: 'utf8' })
        .filter((path) => JSONNET_SOURCE.test(path) && !path.split('/').includes('node_modules'))
        .flatMap((path) => importedPaths(join(root, path), readFileSync(join(REPOSITORY_ROOT, root, path), 'utf8'))),
    ),
  );
  for (const pair of PAIRS) {
    assert.ok(imported.has(pair.jsonnet), `${pair.jsonnet} has no Jsonnet importer left; delete it and its pair`);
  }
});
