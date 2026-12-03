import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readHash, writeHash } from '../packages/deadvox/src/hashState.ts';
import { readPageUrl } from '../packages/deadvox/src/pageUrl.ts';
import {
  gitEnvironment,
  playHref,
  playtestRound,
  publishPlaytest,
} from '../packages/deadvox/tools/publish-playtest.mjs';
import { bundledModCatalogueIssues } from '../packages/engine/src/modCatalogue.ts';
import { loadPlaytestText } from '../site/playtestCatalog.js';
import { applyPlaytestLanguage } from '../site/playtestLanguage.js';

/** @typedef {{ id: string }} IdRow */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
// This check runs without an install, so it cannot load the engine's entries; this mirrors
// `packages/engine/src/core/codeUnitOrder.ts`, `compareCodeUnits`.
/**
 * @param {string} left
 * @param {string} right
 */
const compareCodeUnits = (left, right) => {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
};
/** @param {string} path */
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
/**
 * @param {readonly string[]} languages
 * @param {string} search
 */
const selectLanguage = (languages, search) => applyPlaytestLanguage(languages, search);
const page = read('site/launcher.js');
const round1Page = read('packages/deadvox/playtests/round1/round1.js');
const round2Page = read('packages/deadvox/playtests/round2/round2.js');
const GAME_WEATHERING_MAX_PATTERN = /export const WEATHERING_STRENGTH_MAX = (\d+);/;
const LAUNCHER_WEATHERING_MAX_PATTERN = /const WEATHERING_STRENGTH_MAX = (\d+);/;
const PLAY_LINK_PATTERN = /<a[^>]*class="playtest-action"[^>]*>/;
const TUTORIAL_LINK_PATTERN = /<a[^>]*class="tutorial-action"[^>]*>/;
const BEGINNER_LINK_PATTERN = /<a[^>]*class="beginner-action"[^>]*>/;
const ROUND1_STATIC_URL = playtestRound(1).url;
const ROUND1_LANGUAGE_PATTERN = /lang=\$\{language\}/;
const UMBRELLA_PLAYTEST_MARKUP_PATTERN = /playtestBrief|playtest-title|\bid=["']deadvox-playtest["']/;
const LINKS_CARD_PATTERN = /<section class="card" aria-labelledby="links-title">([\s\S]*?)<\/section>/;
const ENGLISH_DOCUMENT_LANGUAGE_PATTERN = /<html lang="en">/;
const DEADVOX_FORM_PATTERN = /<form\b[^>]*id="deadvox-form"[^>]*>([\s\S]*?)<\/form>/;
const HREF_PATTERN = /\bhref="([^"]+)"/;
const LAYOUT_FILE_PATTERN = /^layouts.*\.json$/;
const DEADVOX_MODS = 'packages/deadvox/mods';
const RESOURCE_URL_PATTERNS = [
  /\b(?:href|src)\s*=\s*["']([^"']+)["']/g,
  /url\(\s*["']?([^"')\s]+)["']?\s*\)/g,
  /\bfrom\s+["']([^"']+)["']/g,
  /\bnew URL\(\s*["']([^"']+)["']/g,
  /<meta\b[^>]*(?:property="og:(?:url|image)"|name="twitter:image")[^>]*content="([^"]+)"/g,
];
const ROUND1_FALLBACK_PLAY_URL_PATTERN = /playtest-action|tutorial-action|\{\{PLAY_URL\}\}/;
const TEXT_ASSET_PATTERN = /\.(?:html|css|js)$/;
const ROBOTS_DISALLOW_PATTERN = /Disallow: \/\s*$/;
const HASH_KEY_TABLE_PATTERN = /const HASH_KEYS = \{([\s\S]*?)\n\}/;
const HASH_KEY_PATTERN = /^\s+(\w+): '/gm;
const HASH_READ_PATTERN = /\bhash\??\.(\w+)/g;
const DEVELOPER_STATE_PATTERN = /export type DeveloperState = [^{]*\{([\s\S]*?)\n\};/;
const DEVELOPER_STATE_KEY_PATTERN = /^\s+readonly (\w+)\?:/gm;
/**
 * Capture group 1 of every match of a global `pattern`; each pattern here fills it in every match.
 * @param {string} text
 * @param {RegExp} pattern
 */
const firstGroups = (text, pattern) => [...text.matchAll(pattern)].map((match) => /** @type {string} */ (match[1]));
/** @param {string} source */
const resourceUrlsIn = (source) => RESOURCE_URL_PATTERNS.flatMap((pattern) => firstGroups(source, pattern));
/**
 * @param {string} directory
 * @returns {string[]}
 */
const filesUnder = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });

const authoredLayoutIds = () =>
  readdirSync(join(ROOT, DEADVOX_MODS)).flatMap((mod) =>
    readdirSync(join(ROOT, DEADVOX_MODS, mod))
      .filter((name) => LAYOUT_FILE_PATTERN.test(name))
      .flatMap((name) =>
        JSON.parse(read(`${DEADVOX_MODS}/${mod}/${name}`)).layouts.map((/** @type {IdRow} */ layout) => layout.id),
      ),
  );
/** @param {string} name */
const modJson = (name) =>
  readdirSync(join(ROOT, DEADVOX_MODS)).flatMap((mod) =>
    existsSync(join(ROOT, DEADVOX_MODS, mod, name)) ? [JSON.parse(read(`${DEADVOX_MODS}/${mod}/${name}`))] : [],
  );
// The game plays a practice run from a start whose site carries practice; see
// `packages/engine/src/game/startSelection.ts`, `isPracticeStart`.
const practiceSites = () =>
  readdirSync(join(ROOT, DEADVOX_MODS)).flatMap((mod) =>
    readdirSync(join(ROOT, DEADVOX_MODS, mod))
      .filter((name) => name.endsWith('.json'))
      .flatMap((name) => JSON.parse(read(`${DEADVOX_MODS}/${mod}/${name}`)).layouts ?? [])
      .filter((layout) => layout.practice)
      .map((layout) => layout.id),
  );
// A committed scenario the game picks through `mods` is an opt-in pack whose default start is an authored start row;
// its site, or undefined when the pack is not one.
/** @param {string} id */
const scenarioSite = (id) => {
  const { optIn, defaultStart } = JSON.parse(read(`${DEADVOX_MODS}/${id}/pack/manifest.json`));
  const row = modJson('starts.json')
    .flatMap(({ starts }) => starts)
    .find((start) => start.id === defaultStart);
  return optIn === true ? row?.site : undefined;
};
// The site and time of the one start row a link's inline start mod supplies, or undefined when it has none. It
// throws, failing the calling test, unless the mod has exactly one row and that row is no second default for its site.
/** @param {URL} url */
const linkStart = (url) => {
  const text = url.searchParams.get('start-mod');
  if (text === null) {
    return;
  }
  const { starts } = JSON.parse(text);
  if (starts.length !== 1 || 'defaultForSite' in starts[0]) {
    throw new Error(`a launcher start mod needs exactly one non-default start row: ${text}`);
  }
  return { site: starts[0].site, time: starts[0].startTimeGameTimeOfDay };
};
// The site of the scenario a link picks through `mods`: its last id, whose default start the game runs.
/** @param {URL} url */
const modsScenarioSite = (url) => {
  const id = url.searchParams.get('mods')?.split(',').at(-1);
  return id && existsSync(join(ROOT, DEADVOX_MODS, id, 'pack/manifest.json')) ? scenarioSite(id) : undefined;
};
/** @returns {string[]} */
const gauntletScenarioIds = () =>
  JSON.parse(read('packages/deadvox/mods/skelly.deadvox.scenario.gauntlet.city/scenarios.json')).scenarios.map(
    (/** @type {IdRow} */ scenario) => scenario.id,
  );

const intentionallyUnofferedDeadvoxParams = {
  ragdollSweep: 'A seeded debug-only corpse sample, not a launcher gameplay option.',
  decals: 'A presentation comparison switch for authored-decal review, not a launcher gameplay option.',
  ramps: 'A comparison switch that turns slopes on or off to read their triangle cost, not a launcher gameplay option.',
  rampCost:
    'A one-off measurement for the slopes default-on decision, opened from its own link on the world benchmark workload, not a launcher gameplay option.',
  skyRoute:
    'A bounded hardware diagnostic owns its complete launch preset; it is not an independent launcher tuning option.',
  'save-backend': 'A storage-backend override used by save-storage browser contracts.',
  save: 'A debug-run opt-in to saving, meaningful only with debug; not a launcher gameplay option.',
  post: 'A debug-panel look switch that also selects the full-post bench workload, not a launcher option.',
  'save-test': 'A browser-contract-only gate for deterministic autosave testing.',
  'play-test': 'A browser-contract-only gate that exposes the started play to browser stages.',
  wobbleNoiseScale: 'A debug-only multiplier for content-authored Brownian aim drift.',
  voicePitch: 'A debug-only voice pitch override for listening checks, not a launcher gameplay option.',
  voicePitchLarge: 'A debug-only voice pitch override for listening checks, not a launcher gameplay option.',
  weatheringTint: 'A debug-panel weathering look slider, not a launch-time site option.',
  weatheringTintColor: 'A debug-panel weathering colour picker, not a launch-time site option.',
  weatheringStreaks: 'A debug-panel weathering look slider, not a launch-time site option.',
  weatheringStreakLength: 'A debug-panel weathering look slider, not a launch-time site option.',
  weatheringStreakColor: 'A debug-panel weathering colour picker, not a launch-time site option.',
  weatheringMoss: 'A debug-panel weathering look slider, not a launch-time site option.',
  weatheringMossColor: 'A debug-panel weathering colour picker, not a launch-time site option.',
  weatheringScale: 'A debug-panel weathering look slider, not a launch-time site option.',
  weatheringMossThreshold: 'A debug-panel weathering look slider, not a launch-time site option.',
  weatheringMossBias: 'A debug-panel weathering look slider, not a launch-time site option.',
  weatheringMixCeiling: 'A debug-panel weathering look slider, not a launch-time site option.',
  weatheringBlend: 'A debug-panel weathering look slider, not a launch-time site option.',
};

// Every key the game page's hash accepts, from the hash reader's own table.
const hashKeys = () => {
  const table = read('packages/deadvox/src/hashState.ts').match(HASH_KEY_TABLE_PATTERN)?.[1];
  if (!table) {
    throw new Error('the hash key table is declared');
  }
  return new Set(firstGroups(table, HASH_KEY_PATTERN));
};

/**
 * The game page reads this query parameter rather than refusing the link.
 * @param {string} name
 */
const gameReadsQuery = (name) => readPageUrl(`?${new URLSearchParams({ [name]: '1' })}`, '').refused !== name;

/**
 * The parameters the readers take from a query the game page reads, and the hash keys they read, each sorted. A
 * shared reader may also serve another page's query.
 * @param {readonly string[]} sources
 */
const paramsReadBy = (sources) => {
  /** @type {Set<string>} */
  const query = new Set();
  /** @type {Set<string>} */
  const hash = new Set();
  for (const source of sources) {
    const text = read(source);
    for (const name of firstGroups(
      text,
      /(?:\b(?:params|query|initialQuery)|new URLSearchParams\([^)]*\))\.(?:get|has)\(\s*['"]([^'"]+)['"]\s*\)/g,
    )) {
      query.add(name);
    }
    for (const key of firstGroups(text, HASH_READ_PATTERN)) {
      hash.add(key);
    }
    // The developer state the engine takes from the hash, whether it is read by name or destructured.
    const developerState = text.match(DEVELOPER_STATE_PATTERN)?.[1] ?? '';
    for (const key of firstGroups(developerState, DEVELOPER_STATE_KEY_PATTERN)) {
      hash.add(key);
    }
    if (source.endsWith('core/weatheringUrl.ts')) {
      for (const key of firstGroups(text, /^\s*\['(weathering[^']*)',\s*'[^']+'\],?$/gm)) {
        hash.add(key);
      }
    }
  }
  const keys = hashKeys();
  return {
    query: [...query].filter(gameReadsQuery).sort(compareCodeUnits),
    hash: [...hash].filter((key) => keys.has(key)).sort(compareCodeUnits),
  };
};

const DEADVOX_READERS = [
  'packages/deadvox/src/main.ts',
  'packages/engine/src/game/bundledMods.ts',
  'packages/engine/src/game/config.ts',
  'packages/engine/src/game/ragdollConfig.ts',
  'packages/engine/src/core/weatheringUrl.ts',
  'packages/deadvox/src/bench/run.ts',
  'packages/deadvox/src/bench/shamblers.ts',
];

/** @param {string} formId */
const paramsOfferedBy = (formId) => {
  const form = page.match(new RegExp(`<form\\b[^>]*id="${formId}"[^>]*>([\\s\\S]*?)<\\/form>`))?.[1];
  if (!form) {
    throw new Error(`launcher form ${formId} is missing`);
  }
  return [...new Set(firstGroups(form, /data-url-param="([^"]+)"/g))].sort();
};

/**
 * @param {string} description
 * @param {Iterable<string>} supportedValues
 * @param {Iterable<string>} offeredValues
 * @param {ReadonlySet<string>} [intentionallyOmitted]
 */
const coverageFailures = (description, supportedValues, offeredValues, intentionallyOmitted = new Set()) => {
  const supported = new Set(supportedValues);
  const offered = new Set(offeredValues);
  return [
    ...[...offered]
      .filter((value) => !supported.has(value))
      .map((value) => `${description} offers unsupported value ${value}`),
    ...[...supported]
      .filter((value) => !(offered.has(value) || intentionallyOmitted.has(value)))
      .map((value) => `${description} does not offer supported value ${value}`),
  ];
};

// Evaluates the launcher's pure URL builders from the page source, so the tests observe the composed
// links rather than re-describing them.
/** @param {string} name */
const extractDeclaration = (name) => {
  const marker = `const ${name} = `;
  const start = page.indexOf(marker);
  if (start < 0) {
    throw new Error(`${name} is declared in the launcher`);
  }
  const statementEnd = page.indexOf(';', start);
  if (statementEnd < page.indexOf('{', start)) {
    return page.slice(start, statementEnd + 1);
  }
  let depth = 0;
  for (let i = page.indexOf('{', start); i < page.length; i += 1) {
    if (page[i] === '{') {
      depth += 1;
    } else if (page[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return page.slice(start, page.indexOf(';', i) + 1);
      }
    }
  }
  throw new Error(`could not extract ${name}`);
};

const makeDeadvoxForTest = () => {
  const source = [
    'visibility',
    'visible',
    'deadvoxControlVisibility',
    'enabled',
    'siteOffered',
    'DEFAULT_SITE',
    'TUTORIAL_MOD',
    'GAUNTLET_MOD',
    'START_KIT',
    'SITE_STARTS',
    'launcherStartMod',
    'parsePlan',
    'startSite',
    'defaultTime',
    'setStart',
    'setDefault',
    'BARE_HASH_TEXT',
    'hashScalar',
    'hashText',
    'setHashNumber',
    'atNumbers',
    'playHash',
    'benchHash',
    'addDebugParams',
    'makeDeadvox',
  ]
    .map(extractDeclaration)
    .join('\n');
  return new Function('location', `${source}\nreturn makeDeadvox;`)({ href: 'https://example.test/site/' });
};

const defaultTimeForTest = () =>
  new Function(
    `${['siteOffered', 'DEFAULT_SITE', 'SITE_STARTS', 'parsePlan', 'startSite', 'defaultTime'].map(extractDeclaration).join('\n')}\nreturn defaultTime;`,
  )();

// Evaluates the launcher's site predicate and input handler, so the tests observe the same
// clearing rule the page runs rather than re-describing it.
const siteOfferedForTest = () => new Function(`${extractDeclaration('siteOffered')}\nreturn siteOffered;`)();
/** @param {unknown} model */
const onInputForTest = (model) => {
  const source = ['siteOffered', 'onInput'].map(extractDeclaration).join('\n');
  return new Function('model', 'refresh', `${source}\nreturn onInput;`)(model, () => {
    // The page's refresh renders and recomputes the URL; this test reads the model only.
  });
};
/** @param {string} bench */
const benchChange = (bench) => ({
  currentTarget: { id: 'deadvox-form' },
  target: { dataset: { stateKey: 'bench' }, type: 'select-one', value: bench },
});

// Reads the launcher's own defaults and presets, so the tests cannot drift from a second copy.
const launcherModelForTest = () => new Function(`${extractDeclaration('model')}\nreturn model;`)();
const launcherPresetsForTest = () => new Function(`${extractDeclaration('presets')}\nreturn presets;`)();

describe('playtest language and catalog', () => {
  it('chooses Swedish when a Swedish browser tag comes before English', () => {
    assert.equal(selectLanguage(['sv-FI', 'en-US'], ''), 'sv');
  });

  it('chooses English when English comes before Swedish', () => {
    assert.equal(selectLanguage(['en-US', 'sv-SE'], ''), 'en');
  });

  it('chooses English when no Swedish browser tag is listed', () => {
    assert.equal(selectLanguage(['fi-FI', 'en-US'], ''), 'en');
  });

  it('honors either supported language override', () => {
    assert.equal(selectLanguage(['en-US', 'sv-SE'], '?lang=sv'), 'sv');
    assert.equal(selectLanguage(['sv-SE', 'en-US'], '?lang=en'), 'en');
  });

  it('keeps the umbrella document English and labels the Round 1 brief by language', () => {
    assert.match(read('site/index.html'), ENGLISH_DOCUMENT_LANGUAGE_PATTERN);
    assert.match(round1Page, ROUND1_LANGUAGE_PATTERN);
  });

  it('returns no catalog text when each fetch stage fails', async () => {
    const failingFetchers = [
      () => {
        throw new Error('network failure');
      },
      async () => ({ ok: false, json: async () => ({}) }),
      async () => ({ ok: true, json: () => Promise.reject(new Error('invalid JSON')) }),
    ];
    const results = await Promise.all(
      failingFetchers.map((fetcher) => loadPlaytestText(fetcher, new URL(ROUND1_STATIC_URL), 'en')),
    );
    assert.deepEqual(results, [null, null, null]);
  });

  it('provides the same playtest string keys in both languages', () => {
    const catalog = JSON.parse(read('site/playtest.json'));
    const englishKeys = Object.keys(catalog.en).sort();
    assert.ok(englishKeys.length > 0, 'the English playtest catalog has strings');
    assert.deepEqual(englishKeys, Object.keys(catalog.sv).sort());
    for (const roundPage of [round1Page, round2Page]) {
      for (const [, key] of roundPage.matchAll(/\btext\.(\w+)/g)) {
        assert.ok(key, 'every rendered text reference names a key');
        for (const language of ['en', 'sv']) {
          assert.ok(catalog[language][key]?.trim(), `${language} provides the rendered ${key} string`);
        }
      }
    }
  });
});

describe('site launchers track the games’ URL parameters', () => {
  it('offers every supported deadvox URL parameter except documented omissions', () => {
    const reads = paramsReadBy(DEADVOX_READERS);
    const supported = [...new Set([...reads.query, ...reads.hash])].sort(compareCodeUnits);
    const omitted = new Set(Object.keys(intentionallyUnofferedDeadvoxParams));
    for (const name of omitted) {
      assert.ok(supported.includes(name), `${name} has a documented omission reason`);
    }
    assert.deepEqual(coverageFailures('deadvox parameter', supported, paramsOfferedBy('deadvox-form'), omitted), []);
  });

  it('composes each play and bench parameter in the home the game reads it from, in the game hash form', () => {
    const makeDeadvox = makeDeadvoxForTest();
    const defaults = launcherModelForTest().deadvox;
    const reads = paramsReadBy(DEADVOX_READERS);
    const start = { site: 'testHouse', time: '08:00' };
    const debugFields = {
      debug: true,
      seed: '7',
      radius: '64',
      actors: 'boxes',
      mods: ['fixture.mod'],
      at: '1.5,-2,90',
      focus: 'fixture prop',
      wobbleFlat: '0.5',
      weathering: '1',
      weatheringVariation: '0.25',
      weatheringSplit: '-3',
    };
    const debugPlay = { ...defaults, ...debugFields, ...start };
    const worldBench = { ...defaults, bench: '1', seed: '7', plan: '1:64,0.5:96', worldIndex: '1', quick: true };
    const shamblerBench = { ...defaults, bench: 'shamblers', seed: '7', n: '10,25', shamblerIndex: '1' };
    const homes = { query: new Set(), hash: new Set() };
    for (const play of [
      debugPlay,
      { ...defaults, site: 'city' },
      { ...defaults, site: 'forest' },
      worldBench,
      shamblerBench,
    ]) {
      const url = makeDeadvox(play);
      assert.equal(readPageUrl(url.search, url.hash).refused, undefined, `the game reads every parameter of ${url}`);
      const parsed = readHash(url.hash);
      assert.ok('hash' in parsed, `the game reads the composed hash ${url.hash}`);
      assert.equal(
        decodeURIComponent(url.hash.slice(1)),
        writeHash(parsed.hash),
        'the hash is in the form the game writes back',
      );
      for (const key of url.searchParams.keys()) {
        homes.query.add(key);
      }
      for (const key of Object.keys(parsed.hash)) {
        homes.hash.add(key);
      }
    }
    assert.ok(homes.hash.size > 0, 'the composed links carry hash state');
    assert.deepEqual(
      [...homes.hash].filter((key) => !reads.hash.includes(key)),
      [],
      'hash keys are read from the hash',
    );
    for (const field of Object.keys(debugFields)) {
      assert.ok(homes.query.has(field) || homes.hash.has(field), `the debug play link carries ${field}`);
    }
    assert.deepEqual(linkStart(makeDeadvox(debugPlay)), start, 'the debug play link starts at its site and time');
  });

  it('carries every bench run setting it is given in the link hash', () => {
    const makeDeadvox = makeDeadvoxForTest();
    const defaults = launcherModelForTest().deadvox;
    const links = {
      world: [
        { ...defaults, bench: '1', seed: '7', plan: '1:64,0.5:96', worldIndex: '1', quick: true },
        ['seed', 'plan', 'i', 'quick', 'shamblers'],
      ],
      shambler: [
        { ...defaults, bench: 'shamblers', seed: '7', n: '10,25', shamblerIndex: '1' },
        ['seed', 'i', 'shamblers'],
      ],
    };
    for (const [name, [bench, fields]] of Object.entries(links)) {
      const parsed = readHash(makeDeadvox(bench).hash);
      assert.ok('hash' in parsed, `the game reads the ${name} bench hash`);
      assert.deepEqual(
        Object.keys(parsed.hash).sort(),
        [...fields].sort(),
        `the ${name} bench link carries its fields`,
      );
    }
  });

  it('writes a hash string as the game writes it, so it reads back through the address bar', () => {
    const hashText = new Function(
      `${['BARE_HASH_TEXT', 'hashScalar', 'hashText'].map(extractDeclaration).join('\n')}\nreturn hashText;`,
    )();
    for (const focus of ['a b,c', 'a"b', 'a\\b', 'a\nb', '100%', '%41']) {
      const written = hashText({ focus });
      assert.equal(written, writeHash({ focus }), `the launcher writes ${JSON.stringify(focus)} as the game does`);
      const url = new URL('https://example.test/');
      url.hash = written;
      assert.deepEqual(readHash(url.hash), { hash: { focus } }, `${JSON.stringify(focus)} reads back`);
    }
  });

  it('offers weathering overrides only in debug play and matches the game strength ceiling', () => {
    for (const [id, parameter] of [
      ['deadvox-weathering-field', 'weathering'],
      ['deadvox-weathering-variation-field', 'weatheringVariation'],
      ['deadvox-weathering-split-field', 'weatheringSplit'],
    ]) {
      assert.match(page, new RegExp(`'${id}': \\(d\\) => d\\.bench === '' && d\\.debug`));
      assert.match(page, new RegExp(`name="${parameter}" data-url-param="${parameter}"`));
    }

    const gameMax = read('packages/engine/src/core/weather.ts').match(GAME_WEATHERING_MAX_PATTERN);
    const launcherMax = page.match(LAUNCHER_WEATHERING_MAX_PATTERN);
    assert.ok(gameMax, 'game weathering ceiling is declared');
    assert.ok(launcherMax, 'static launcher weathering ceiling is declared');
    assert.equal(launcherMax[1], gameMax[1]);
  });

  it('drops a site the chosen bench mode does not offer', () => {
    const offered = siteOfferedForTest();
    const model = launcherModelForTest();
    const onInput = onInputForTest(model);
    const gauntlet = { ...model.deadvox, ...launcherPresetsForTest().gauntlet, debug: true };

    assert.equal(offered(gauntlet, 'gauntlet'), true, 'play offers the gauntlet');
    assert.equal(offered(gauntlet, 'testHouse'), true, 'debug play offers the debug sites');
    assert.equal(offered({ ...gauntlet, debug: false }, 'testHouse'), false, 'plain play hides the debug sites');

    for (const bench of ['1', 'shamblers', 'report']) {
      model.deadvox = { ...gauntlet, bench, site: 'gauntlet' };
      onInput(benchChange(bench));
      assert.equal(model.deadvox.site, '', `bench ${bench} clears a gauntlet site it does not offer`);
      assert.ok(offered(model.deadvox, model.deadvox.site), `bench ${bench} leaves an offered site`);
    }

    model.deadvox.bench = '';
    model.deadvox.site = 'testHouse';
    onInput(benchChange('1'));
    assert.equal(model.deadvox.site, '', 'a bench change clears a debug site');

    model.deadvox = { ...gauntlet, bench: '1', site: 'city' };
    onInput(benchChange('1'));
    assert.equal(model.deadvox.site, 'city', 'a bench that offers the city keeps it');
  });

  it('starts each link at the chosen site and time through one launcher start row', () => {
    const makeDeadvox = makeDeadvoxForTest();
    const defaults = launcherModelForTest().deadvox;
    const choices = [
      { bench: '', site: '', time: '01:00' },
      { bench: '', site: 'city', time: '19:30' },
      { bench: '', site: 'forest', time: '08:00' },
      { bench: '', site: 'gauntlet', time: '19:30' },
      { bench: '', site: 'testHouse', time: '05:30', debug: true },
      { bench: '', site: 'weatheringTest', time: '12:00', debug: true },
      { bench: '1', site: '', time: '12:00' },
      { bench: '1', site: 'city', time: '23:30' },
      { bench: '1', site: 'forest', time: '06:15' },
      { bench: 'shamblers', site: '', time: '21:15' },
    ];
    for (const choice of choices) {
      const url = makeDeadvox({ ...defaults, ...choice });
      assert.equal(readPageUrl(url.search, url.hash).refused, undefined, `the game reads every parameter of ${url}`);
      const start = linkStart(url);
      assert.ok(start, `${url} carries a start mod`);
      assert.equal(start.time, choice.time, `${url} starts at the chosen time`);
      if (choice.site !== '') {
        assert.equal(start.site, choice.site, `${url} starts at the chosen site`);
      }
    }
    const shambler = linkStart(makeDeadvox({ ...defaults, bench: 'shamblers', site: 'city', time: '21:15' }));
    assert.ok(shambler, 'the shambler benchmark link carries a start mod');
    assert.equal(shambler.site, 'forest', 'the shambler benchmark runs in the forest whatever site was chosen');
  });

  it('runs each benchmark on its own workload when no site or time is chosen', () => {
    const makeDeadvox = makeDeadvoxForTest();
    const defaultTime = defaultTimeForTest();
    const defaults = launcherModelForTest().deadvox;
    /** @type {[Record<string, string>, string, string][]} */
    const workloads = [
      [{ bench: '1' }, 'testHouse', '12:00'],
      [{ bench: '1', plan: '1:64,0.5:96' }, 'forest', '12:00'],
      [{ bench: 'shamblers' }, 'forest', '23:30'],
    ];
    for (const [choice, site, time] of workloads) {
      const d = { ...defaults, ...choice };
      const url = makeDeadvox({ ...d, time: defaultTime(d) });
      assert.equal(readPageUrl(url.search, url.hash).refused, undefined, `the game reads every parameter of ${url}`);
      assert.deepEqual(linkStart(url), { site, time }, `${url} keeps its workload`);
    }
  });

  it('plays the gauntlet scenario at its own time through mods, and the default site through no start at all', () => {
    const makeDeadvox = makeDeadvoxForTest();
    const defaults = launcherModelForTest().deadvox;
    const preset = launcherPresetsForTest().gauntlet;
    const gauntlet = makeDeadvox({ ...defaults, ...preset });
    assert.equal(linkStart(gauntlet), undefined, 'the gauntlet preset carries no start mod');
    assert.ok(gauntletScenarioIds().includes(modsScenarioSite(gauntlet)), 'the gauntlet preset picks a gauntlet site');
    const plain = makeDeadvox({ ...defaults, time: preset.time });
    assert.equal(plain.search, '', 'the default site at its own time leaves the start to the game');
  });

  it('links exactly the ticked bundled mods and omits mods when none is ticked', () => {
    const makeDeadvox = makeDeadvoxForTest();
    const model = launcherModelForTest();
    const onInput = onInputForTest(model);
    /** @type {string[]} */
    const ids = JSON.parse(read('packages/deadvox/src/config/bundled-mods.json')).mods.map(
      (/** @type {IdRow} */ mod) => mod.id,
    );
    /**
     * @param {string} id
     * @param {boolean} checked
     */
    const toggle = (id, checked) =>
      onInput({ currentTarget: { id: 'deadvox-form' }, target: { dataset: { modId: id }, type: 'checkbox', checked } });

    assert.equal(makeDeadvox(model.deadvox).searchParams.has('mods'), false, 'no ticked mod, no mods parameter');
    for (const id of ids) {
      toggle(id, true);
    }
    assert.equal(makeDeadvox(model.deadvox).searchParams.get('mods'), ids.join(','), 'every ticked id is linked');
    const [first] = ids;
    assert.ok(first, 'the bundled catalogue lists a mod');
    toggle(first, false);
    assert.equal(
      makeDeadvox(model.deadvox).searchParams.get('mods') ?? '',
      ids.slice(1).join(','),
      'unticking removes only that id',
    );
  });

  it('admits a bundled mod catalogue only when the game schema does, and hides the control otherwise', async () => {
    const loadBundledMods = new Function(`${extractDeclaration('loadBundledMods')}\nreturn loadBundledMods;`)();
    /** @param {string} id */
    const row = (id) => ({ id, label: `Label ${id}`, detail: `Detail ${id}` });
    /** @type {Record<string, { mods: unknown; folderMods?: unknown }>} */
    const catalogues = {
      valid: { mods: [row('a'), row('b')] },
      empty: { mods: [] },
      duplicateIds: { mods: [row('a'), row('a')] },
      objectLabel: { mods: [{ ...row('a'), label: {} }] },
      numericDetail: { mods: [{ ...row('a'), detail: 7 }] },
      missingPresentation: { mods: [{ id: 'a' }] },
      notAList: { mods: row('a') },
      folderIds: { mods: [row('a')], folderMods: ['b'] },
      folderIdClash: { mods: [row('a')], folderMods: ['a'] },
      folderIdNotText: { mods: [row('a')], folderMods: [7] },
      folderIdsNotAList: { mods: [row('a')], folderMods: 'b' },
    };
    await Promise.all(
      Object.entries(catalogues).map(async ([name, catalogue]) => {
        const gameAdmits = bundledModCatalogueIssues(catalogue).length === 0;
        const shown = await loadBundledMods(async () => ({ ok: true, json: async () => catalogue }), 'x');
        const admittedRows = () => {
          const { mods, folderMods = [] } = catalogue;
          assert.ok(Array.isArray(mods) && Array.isArray(folderMods), `${name}: the game admits only lists`);
          return [...mods, ...folderMods.map((id) => ({ id, label: id, detail: id }))];
        };
        assert.deepEqual(shown, gameAdmits ? admittedRows() : [], `${name}: launcher agrees with the game schema`);
      }),
    );
    assert.equal(bundledModCatalogueIssues(catalogues.valid).length, 0, 'the valid fixture passes the schema');
    assert.notEqual(bundledModCatalogueIssues(catalogues.duplicateIds).length, 0, 'duplicate ids fail the schema');
    const failed = await loadBundledMods(async () => ({ ok: false, json: async () => catalogues.valid }), 'x');
    assert.deepEqual(failed, [], 'a failed fetch hides the control');
  });

  // The site job runs without an install, so the build side (an opt-in pack reaching `folderMods`) is tested in
  // `packages/deadvox/test/readBundledPacks.test.ts`, where packages resolve.
  it('offers a catalogue folder mod by id and links it when picked', async () => {
    const catalogue = {
      ...JSON.parse(read('packages/deadvox/src/config/bundled-mods.json')),
      folderMods: ['fixture.debug'],
    };
    const loadBundledMods = new Function(`${extractDeclaration('loadBundledMods')}\nreturn loadBundledMods;`)();
    const shown = await loadBundledMods(async () => ({ ok: true, json: async () => catalogue }), 'x');
    assert.ok(
      shown.some((/** @type {IdRow} */ { id }) => id === 'fixture.debug'),
      'the folder mod is offered by its id',
    );

    const makeDeadvox = makeDeadvoxForTest();
    const model = launcherModelForTest();
    onInputForTest(model)({
      currentTarget: { id: 'deadvox-form' },
      target: { dataset: { modId: 'fixture.debug' }, type: 'checkbox', checked: true },
    });
    assert.equal(makeDeadvox(model.deadvox).searchParams.get('mods'), 'fixture.debug', 'picking it requests its id');
  });

  it('composes a practice tutorial URL the game accepts from the launcher', () => {
    const makeDeadvox = makeDeadvoxForTest();
    const offered = siteOfferedForTest();
    const defaults = launcherModelForTest().deadvox;
    const practice = practiceSites();
    const tutorial = makeDeadvox({ ...defaults, site: 'tutorial' });
    assert.equal(readPageUrl(tutorial.search, tutorial.hash).refused, undefined, 'the game reads the tutorial link');
    assert.equal(linkStart(tutorial), undefined, 'the tutorial keeps its own start');
    assert.ok(practice.includes(modsScenarioSite(tutorial)), 'play composes a URL the game plays as practice');
    assert.equal(offered(defaults, 'tutorial'), true, 'play offers the practice tutorial');
    for (const bench of ['1', 'shamblers', 'report']) {
      assert.equal(offered({ ...defaults, bench }, 'tutorial'), false, `bench ${bench} hides the practice tutorial`);
      const url = makeDeadvox({ ...defaults, site: 'tutorial', bench });
      assert.equal(
        practice.includes(linkStart(url)?.site ?? modsScenarioSite(url)),
        false,
        `bench ${bench} does not compose a practice URL`,
      );
    }
  });
});

describe('site launcher playtest entry', () => {
  it('plays each round from a committed scenario mod, Round 2 from the gauntlet', () => {
    for (const round of [1, 2]) {
      const { scenario } = playtestRound(round);
      assert.ok(scenarioSite(scenario), `Round ${round} picks ${scenario}, an opt-in pack naming an authored start`);
    }
    assert.ok(
      gauntletScenarioIds().includes(scenarioSite(playtestRound(2).scenario)),
      'Round 2 starts in the gauntlet',
    );
  });

  it('keeps the Round 1 and Round 2 links in a separate links card', () => {
    assert.doesNotMatch(page, UMBRELLA_PLAYTEST_MARKUP_PATTERN);
    const linksCard = page.match(LINKS_CARD_PATTERN)?.[1];
    assert.ok(linksCard, 'the umbrella launcher has a link-list card');
    assert.ok(linksCard.includes('<ul>'), 'the link card presents a list');
    assert.ok(linksCard.includes('href="deadvox/playtest/round1/"'));
    assert.ok(linksCard.includes(`href="${playtestRound(2).url}"`));
    assert.match(page, DEADVOX_FORM_PATTERN);
  });

  it('renders consent terms before play and withholds the play link on catalog failure', () => {
    const termsEnd = round1Page.indexOf('</ul>');
    const playLink = round1Page.indexOf('class="playtest-action"');
    assert.ok(termsEnd >= 0, 'the consent terms are rendered as a list');
    assert.ok(playLink > termsEnd, 'the play link follows all consent terms');

    const fallbackStart = round1Page.lastIndexOf(': html`');
    assert.ok(fallbackStart >= 0, 'the page has a catalog-failure fallback');
    const fallback = round1Page.slice(fallbackStart);
    assert.doesNotMatch(fallback, ROUND1_FALLBACK_PLAY_URL_PATTERN);
  });

  it('dry-run pairs the current landing with the frozen game and carries every referenced local file', () => {
    const root = mkdtempSync(join(tmpdir(), 'skelly-playtest-'));
    try {
      mkdirSync(join(root, 'packages/deadvox'), { recursive: true });
      cpSync(join(ROOT, 'packages/deadvox/playtests'), join(root, 'packages/deadvox/playtests'), { recursive: true });
      cpSync(join(ROOT, 'site'), join(root, 'site'), { recursive: true });
      writeFileSync(
        join(root, '.gitignore'),
        '/packages/deadvox/dist-playtest/\n/packages/deadvox/dist/\nnode_modules/\n/tools/jsonnet/bin/\n',
      );
      writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3 }));
      mkdirSync(join(root, 'node_modules/fixture-dep'), { recursive: true });
      writeFileSync(join(root, 'node_modules/fixture-dep/index.js'), '// fixture dependency');
      mkdirSync(join(root, 'tools/jsonnet/bin'), { recursive: true });
      writeFileSync(join(root, 'tools/jsonnet/runtime.json'), JSON.stringify({ version: 'fixture' }));
      writeFileSync(join(root, 'tools/jsonnet/bin/fixture'), 'compiler fixture');
      writeFileSync(
        join(root, 'packages/deadvox/package.json'),
        JSON.stringify({ type: 'module', scripts: { build: 'node build.mjs' } }),
      );
      writeFileSync(
        join(root, 'packages/deadvox/build.mjs'),
        [
          "import { mkdirSync, copyFileSync, realpathSync } from 'node:fs';",
          "import { dirname } from 'node:path';",
          "if (!realpathSync('../../node_modules/fixture-dep').startsWith(dirname(dirname(process.cwd())) + '/node_modules/')) throw new Error('Dependency escaped checkout');",
          "mkdirSync('dist'); copyFileSync('index.html', 'dist/index.html');",
        ].join('\n'),
      );
      const frozenGame = '<main>Frozen fixture game</main>';
      writeFileSync(join(root, 'packages/deadvox/index.html'), frozenGame);
      /** @param {...string} args */
      const git = (...args) => execFileSync('git', ['-C', root, ...args], { env: gitEnvironment() });
      git('init', '-q');
      git('add', '.');
      git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.com',
        'commit',
        '--no-gpg-sign',
        '-qm',
        'fixture',
      );
      const gameSha = git('rev-parse', 'HEAD').toString().trim();
      writeFileSync(join(root, 'packages/deadvox/index.html'), '<main>Unpublished fixture game</main>');
      const landingPath = join(root, 'packages/deadvox/playtests/round1/index.html');
      const landingMarker = '<meta name="fixture-landing" content="latest">';
      writeFileSync(landingPath, readFileSync(landingPath, 'utf8').replace('</head>', `${landingMarker}</head>`));
      git('add', '.');
      git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.com',
        'commit',
        '--no-gpg-sign',
        '-qm',
        'landing',
      );
      const { output, landingSha } = publishPlaytest({ round: 1, gameSha, dryRun: true, root });
      assert.notEqual(landingSha, gameSha, 'the fixture has separate landing and frozen game commits');
      const config = playtestRound(1);
      assert.equal(readFileSync(join(output, config.playPath, 'index.html'), 'utf8'), frozenGame);
      const html = readFileSync(join(output, 'index.html'), 'utf8');
      assert.ok(html.includes(landingMarker), 'the landing comes from the current commit, not the game commit');
      const script = readFileSync(join(output, 'round1.js'), 'utf8');
      const href = script.match(PLAY_LINK_PATTERN)?.[0].match(HREF_PATTERN)?.[1];
      assert.ok(href, 'the assembled page has a play link');
      assert.equal(href, playHref(config, config.scenario), 'play stays relative to the round domain');
      const tutorialHref = script.match(TUTORIAL_LINK_PATTERN)?.[0].match(HREF_PATTERN)?.[1];
      assert.ok(tutorialHref, 'the assembled page has a tutorial link');
      const tutorial = new URL(tutorialHref, config.url);
      const tutorialMods = tutorial.searchParams.get('mods');
      assert.ok(tutorialMods, 'the tutorial action picks a scenario');
      assert.ok(practiceSites().includes(scenarioSite(tutorialMods)), 'the tutorial action picks a practice scenario');
      const play = new URL(href, config.url);
      assert.equal(tutorial.pathname, play.pathname, 'practice uses the same frozen game');
      const beginnerHref = script.match(BEGINNER_LINK_PATTERN)?.[0].match(HREF_PATTERN)?.[1];
      assert.ok(beginnerHref, 'the assembled page has a beginner-mode link');
      assert.ok(script.indexOf('class="playtest-action"') < script.indexOf('class="beginner-action"'));
      const beginner = new URL(beginnerHref, config.url);
      assert.equal(
        beginner.searchParams.get('mods'),
        `${config.scenario},skelly.deadvox.beginner`,
        'beginner adds its bundled mod to the round scenario',
      );
      beginner.searchParams.set('mods', config.scenario);
      assert.equal(beginner.href, play.href, 'beginner mode uses the same frozen game URL');
      assert.ok(authoredLayoutIds().includes(scenarioSite(config.scenario)), 'play starts at an authored site');
      assert.equal(play.searchParams.has('debug'), false);
      assert.ok(html.includes(`<link rel="canonical" href="${config.url}"`));
      assert.ok(html.includes(`<meta property="og:url" content="${config.url}"`));
      let localReferences = 0;
      for (const path of filesUnder(output).filter((file) => TEXT_ASSET_PATTERN.test(file))) {
        const base = new URL(path.slice(output.length + 1), config.url);
        const source = readFileSync(path, 'utf8');
        assert.ok(!source.includes('{{'), `${path} has no unexpanded URLs`);
        for (const reference of resourceUrlsIn(source)) {
          const url = new URL(reference, base);
          if (url.origin !== new URL(config.url).origin) {
            continue;
          }
          localReferences += 1;
          const target = join(output, url.pathname, url.pathname.endsWith('/') ? 'index.html' : '');
          assert.ok(existsSync(target), `${reference} in ${path} is carried in the landing output`);
        }
      }
      assert.ok(localReferences > 0, 'the check exercised local resources');
      assert.match(readFileSync(join(output, 'robots.txt'), 'utf8'), ROBOTS_DISALLOW_PATTERN);

      const round2 = publishPlaytest({ round: 2, gameSha, dryRun: true, root });
      const round2Script = readFileSync(join(round2.output, 'round2.js'), 'utf8');
      const round2Href = round2Script.match(PLAY_LINK_PATTERN)?.[0].match(HREF_PATTERN)?.[1];
      assert.equal(round2Href, playHref(playtestRound(2), playtestRound(2).scenario));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
