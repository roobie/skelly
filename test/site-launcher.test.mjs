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
import {
  defaultTime,
  fieldEnabled,
  hashText,
  linkDefaults,
  loadBundledMods,
  makeDeadvox,
  packGroup,
  SCENARIO_PACKS,
  siteOffered,
  tickMod,
  updateLink,
  WEATHERING_STRENGTH_MAX,
} from '../site/deadvoxLink.js';
import { loadPlaytestText } from '../site/playtestCatalog.js';
import { applyPlaytestLanguage } from '../site/playtestLanguage.js';

/** @typedef {{ id: string }} IdRow */
/** @typedef {import('../site/deadvoxLink.js').LinkState} LinkState */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BASE = 'https://example.test/site/';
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
// The three launcher pages: the player launcher, the debug launcher and the benchmarks page.
const PAGES = ['site/launcher.js', 'site/debugLauncher.js', 'site/benchmarks.js'];
const page = read('site/launcher.js');
const round1Page = read('packages/deadvox/playtests/round1/round1.js');
const round2Page = read('packages/deadvox/playtests/round2/round2.js');
const GAME_WEATHERING_MAX_PATTERN = /export const WEATHERING_STRENGTH_MAX = (\d+);/;
const PLAY_LINK_PATTERN = /<a[^>]*class="playtest-action"[^>]*>/;
const TUTORIAL_LINK_PATTERN = /<a[^>]*class="tutorial-action"[^>]*>/;
const BEGINNER_LINK_PATTERN = /<a[^>]*class="beginner-action"[^>]*>/;
const MISSING_CREDITS = /credits\.html/;
const CREDITS_LINK_PATTERN = /<a[^>]*class="credits-link"[^>]*>/g;
const ROUND1_STATIC_URL = playtestRound(1).url;
const ROUND1_LANGUAGE_PATTERN = /lang=\$\{language\}/;
const UMBRELLA_PLAYTEST_MARKUP_PATTERN = /playtestBrief|playtest-title|\bid=["']deadvox-playtest["']/;
const ENGLISH_DOCUMENT_LANGUAGE_PATTERN = /<html lang="en">/;
const HREF_PATTERN = /\bhref="([^"]+)"/;
const HREF_ALL_PATTERN = /\bhref="([^"]+)"/g;
const URL_PARAM_PATTERN = /data-url-param="([^"]+)"/g;
const FOLDER_MODS_PATTERN = /folderMods/;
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
// Every JSON content file of every deadvox mod.
const modContent = () =>
  readdirSync(join(ROOT, DEADVOX_MODS)).flatMap((mod) =>
    readdirSync(join(ROOT, DEADVOX_MODS, mod))
      .filter((name) => name.endsWith('.json'))
      .map((name) => JSON.parse(read(`${DEADVOX_MODS}/${mod}/${name}`))),
  );
// The game plays a practice run from a start whose site carries practice; see
// `packages/engine/src/game/startSelection.ts`, `isPracticeStart`.
const practiceSites = () =>
  modContent()
    .flatMap((content) => content.layouts ?? [])
    .filter((layout) => layout.practice)
    .map((layout) => layout.id);
// A committed scenario the game picks through `mods` is an opt-in pack whose default start is an authored start row;
// its site, or undefined when the pack is not one.
/** @param {string} id */
const scenarioSite = (id) => {
  const { optIn, defaultStart } = JSON.parse(read(`${DEADVOX_MODS}/${id}/pack/manifest.json`));
  const row = modContent()
    .flatMap((content) => content.starts ?? [])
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
/** The opt-in packs the game build lists as `folderMods`; see `packages/engine/src/core/bundledModCatalogue.ts`. */
const optInPackIds = () =>
  readdirSync(join(ROOT, DEADVOX_MODS)).filter((id) => {
    const manifest = join(ROOT, DEADVOX_MODS, id, 'pack/manifest.json');
    return existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).optIn === true;
  });
/**
 * The start rows a pack's own content files declare.
 * @param {string} id
 */
const ownStartRows = (id) =>
  JSON.parse(read(`${DEADVOX_MODS}/${id}/pack/manifest.json`))
    .files.filter((/** @type {{ kind: string }} */ { kind }) => kind === 'content')
    .reduce(
      (/** @type {number} */ count, /** @type {{ path: string }} */ { path }) =>
        count + (JSON.parse(read(`${DEADVOX_MODS}/${id}/${path}`)).starts?.length ?? 0),
      0,
    );
/**
 * A link state from the defaults with `choice` applied.
 * @param {Partial<LinkState>} choice
 * @returns {LinkState}
 */
const linkOf = (choice) => ({ ...linkDefaults(), ...choice });
/** @param {Partial<LinkState>} choice */
const urlOf = (choice) => makeDeadvox(linkOf(choice), BASE);

const intentionallyUnofferedDeadvoxParams = {
  ragdollSweep: 'A seeded debug-only corpse sample, not a launcher gameplay option.',
  crowdWear: 'A debug-only drawing comparison for the outfit fit review, not a launcher gameplay option.',
  decals: 'A presentation comparison switch for authored-decal review, not a launcher gameplay option.',
  ramps: 'A comparison switch that turns slopes on or off to read their triangle cost, not a launcher gameplay option.',
  rampCost:
    'A one-off measurement for the slopes default-on decision, opened from its own link on the world benchmark workload, not a launcher gameplay option.',
  skyRoute:
    'A bounded hardware diagnostic owns its complete launch preset; it is not an independent launcher tuning option.',
  'save-backend': 'A storage-backend override used by save-storage browser contracts.',
  save: 'A debug-run opt-in to saving, meaningful only with debug; not a launcher gameplay option.',
  post: 'A debug-panel look switch that also selects the full-post bench workload; the launcher writes it only with render scales, not as an option of its own.',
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

// The URL parameters the launcher pages' controls set, together.
const paramsOffered = () =>
  [...new Set(PAGES.flatMap((source) => firstGroups(read(source), URL_PARAM_PATTERN)))].sort();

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
  it('offers every supported deadvox URL parameter on one of the launcher pages, except documented omissions', () => {
    const reads = paramsReadBy(DEADVOX_READERS);
    const supported = [...new Set([...reads.query, ...reads.hash])].sort(compareCodeUnits);
    const omitted = new Set(Object.keys(intentionallyUnofferedDeadvoxParams));
    for (const name of omitted) {
      assert.ok(supported.includes(name), `${name} has a documented omission reason`);
    }
    assert.deepEqual(coverageFailures('deadvox parameter', supported, paramsOffered(), omitted), []);
  });

  it('composes each play and bench parameter in the home the game reads it from, in the game hash form', () => {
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
    const debugPlay = { ...debugFields, ...start };
    const homes = { query: new Set(), hash: new Set() };
    for (const choice of [
      debugPlay,
      { site: 'city' },
      { site: 'forest' },
      { bench: '1', seed: '7', plan: '1:64,0.5:96', worldIndex: '1', quick: true, renderScales: '1,0.5' },
      { bench: 'shamblers', seed: '7', n: '10,25', shamblerIndex: '1' },
    ]) {
      const url = urlOf(choice);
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
    assert.deepEqual(linkStart(urlOf(debugPlay)), start, 'the debug play link starts at its site and time');
  });

  it('starts a world bench plan entry at its first render scale in the run index', () => {
    const hash = readHash(urlOf({ bench: '1', plan: '1:64,0.5:96', worldIndex: '1', renderScales: '1,0.75,0.5' }).hash);
    assert.ok('hash' in hash);
    assert.equal(hash.hash.i, 3);
    const unscaled = readHash(urlOf({ bench: '1', plan: '1:64,0.5:96', worldIndex: '1' }).hash);
    assert.ok('hash' in unscaled);
    assert.equal(unscaled.hash.i, 1);
  });

  it('carries every bench run setting it is given in the link hash', () => {
    /** @type {Record<string, [Partial<LinkState>, string[]]>} */
    const links = {
      world: [
        { bench: '1', seed: '7', plan: '1:64,0.5:96', worldIndex: '1', quick: true, renderScales: '1,0.5' },
        ['seed', 'post', 'plan', 'i', 'quick', 'shamblers', 'renderScale'],
      ],
      worldPlain: [{ bench: '1', seed: '7' }, ['seed', 'shamblers']],
      shambler: [{ bench: 'shamblers', seed: '7', n: '10,25', shamblerIndex: '1' }, ['seed', 'i', 'shamblers']],
    };
    for (const [name, [bench, fields]] of Object.entries(links)) {
      const parsed = readHash(urlOf(bench).hash);
      assert.ok('hash' in parsed, `the game reads the ${name} bench hash`);
      assert.deepEqual(
        Object.keys(parsed.hash).sort(),
        [...fields].sort(),
        `the ${name} bench link carries its fields`,
      );
    }
  });

  it('writes a hash string as the game writes it, so it reads back through the address bar', () => {
    for (const focus of ['a b,c', 'a"b', 'a\\b', 'a\nb', '100%', '%41']) {
      const written = hashText({ focus });
      assert.equal(written, writeHash({ focus }), `the launcher writes ${JSON.stringify(focus)} as the game does`);
      const url = new URL('https://example.test/');
      url.hash = written;
      assert.deepEqual(readHash(url.hash), { hash: { focus } }, `${JSON.stringify(focus)} reads back`);
    }
  });

  it('carries weathering overrides only in debug play and matches the game strength ceiling', () => {
    for (const key of /** @type {const} */ (['weathering', 'weatheringVariation', 'weatheringSplit'])) {
      assert.equal(fieldEnabled(key, linkOf({ debug: true })), true, `debug play carries ${key}`);
      assert.equal(fieldEnabled(key, linkOf({})), false, `plain play leaves ${key} out`);
      assert.equal(fieldEnabled(key, linkOf({ bench: '1', debug: true })), false, `a bench leaves ${key} out`);
    }
    const gameMax = read('packages/engine/src/core/weather.ts').match(GAME_WEATHERING_MAX_PATTERN);
    assert.ok(gameMax, 'game weathering ceiling is declared');
    assert.equal(WEATHERING_STRENGTH_MAX, Number(gameMax[1]));
  });

  it('drops a site the new mode does not offer', () => {
    const d = linkOf({ debug: true, site: 'testHouse' });
    assert.equal(siteOffered(d, 'testHouse'), true, 'debug play offers the debug sites');
    updateLink(d, 'debug', false);
    assert.equal(d.site, '', 'turning development tools off clears a debug site');

    for (const bench of ['1', 'shamblers', 'report']) {
      const scenario = linkOf({ site: 'tutorial' });
      updateLink(scenario, 'bench', bench);
      assert.equal(scenario.site, '', `bench ${bench} clears a scenario start it does not offer`);
    }
    const city = linkOf({ bench: '1', site: 'city' });
    updateLink(city, 'bench', '1');
    assert.equal(city.site, 'city', 'a bench that offers the city keeps it');
  });

  it('moves an untouched start time to the new site default and keeps a picked one', () => {
    const untouched = linkOf({ debug: true });
    updateLink(untouched, 'site', 'weatheringTest');
    assert.equal(untouched.time, defaultTime(untouched), 'an untouched time follows the site');
    const picked = linkOf({ debug: true, time: '03:00' });
    updateLink(picked, 'site', 'weatheringTest');
    assert.equal(picked.time, '03:00', 'a picked time stays');
  });

  it('starts each link at the chosen site and time through one launcher start row', () => {
    /** @type {Partial<LinkState>[]} */
    const choices = [
      { site: '', time: '01:00' },
      { site: 'city', time: '19:30' },
      { site: 'forest', time: '08:00' },
      { site: 'testHouse', time: '05:30', debug: true },
      { site: 'weatheringTest', time: '12:00', debug: true },
      { bench: '1', site: '', time: '12:00' },
      { bench: '1', site: 'city', time: '23:30' },
      { bench: '1', site: 'forest', time: '06:15' },
      { bench: 'shamblers', site: '', time: '21:15' },
    ];
    for (const choice of choices) {
      const url = urlOf(choice);
      assert.equal(readPageUrl(url.search, url.hash).refused, undefined, `the game reads every parameter of ${url}`);
      const start = linkStart(url);
      assert.ok(start, `${url} carries a start mod`);
      assert.equal(start.time, choice.time, `${url} starts at the chosen time`);
      if (choice.site !== '') {
        assert.equal(start.site, choice.site, `${url} starts at the chosen site`);
      }
    }
    const shambler = linkStart(urlOf({ bench: 'shamblers', site: 'city', time: '21:15' }));
    assert.ok(shambler, 'the shambler benchmark link carries a start mod');
    assert.equal(shambler.site, 'forest', 'the shambler benchmark runs in the forest whatever site was chosen');
  });

  it('grants every ordinary workshop recipe in launcher-generated starts and omits retired sawn_plank', () => {
    const baseMods = readdirSync(join(ROOT, 'packages/mods'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) =>
        readdirSync(join(ROOT, 'packages/mods', entry.name))
          .filter((name) => name.endsWith('.json'))
          .map((name) => JSON.parse(read(`packages/mods/${entry.name}/${name}`))),
      );
    const workstations = new Set(
      baseMods
        .flatMap((content) => content.furniture ?? [])
        .filter((piece) => piece.workstation !== undefined)
        .map((piece) => piece.id),
    );
    const workstationRecipes = new Set(
      baseMods
        .flatMap((content) => content.recipes ?? [])
        .filter((recipe) => recipe.result?.entity !== undefined && workstations.has(recipe.result.entity))
        .map((recipe) => recipe.id),
    );
    const ordinaryStart = JSON.parse(read(`${DEADVOX_MODS}/skelly.deadvox.scenario.playtest/starts.json`)).starts.find(
      (/** @type {{ defaultForSite?: boolean }} */ row) => row.defaultForSite === true,
    );
    const ordinaryWorkshopRecipes = ordinaryStart.recipes.filter((/** @type {string} */ id) =>
      workstationRecipes.has(id),
    );
    assert.ok(ordinaryWorkshopRecipes.length > 0, 'ordinary starts grant at least one workstation recipe');

    for (const choice of [{ site: 'city' }, { site: 'forest' }, { site: '', time: '08:00' }]) {
      const startModText = urlOf(choice).searchParams.get('start-mod');
      assert.ok(startModText, `choice ${JSON.stringify(choice)} serializes an inline launcher start`);
      const [launcherStart] = JSON.parse(startModText).starts;
      assert.equal(launcherStart.recipes.includes('sawn_plank'), false, 'launcher starts omit retired sawn_plank');
      for (const recipeId of ordinaryWorkshopRecipes) {
        assert.ok(
          launcherStart.recipes.includes(recipeId),
          `launcher start for ${JSON.stringify(choice)} grants ordinary workshop recipe ${recipeId}`,
        );
      }
    }
  });

  it('runs each benchmark on its own workload when no site or time is chosen', () => {
    /** @type {[Partial<LinkState>, string, string][]} */
    const workloads = [
      [{ bench: '1' }, 'testHouse', '12:00'],
      [{ bench: '1', plan: '1:64,0.5:96' }, 'forest', '12:00'],
      [{ bench: 'shamblers' }, 'forest', '23:30'],
    ];
    for (const [choice, site, time] of workloads) {
      const d = linkOf(choice);
      const url = makeDeadvox({ ...d, time: defaultTime(d) }, BASE);
      assert.equal(readPageUrl(url.search, url.hash).refused, undefined, `the game reads every parameter of ${url}`);
      assert.deepEqual(linkStart(url), { site, time }, `${url} keeps its workload`);
    }
  });

  it('leaves the product default start at its own time to the game', () => {
    const d = linkOf({});
    assert.equal(makeDeadvox({ ...d, time: defaultTime(d) }, BASE).search, '', 'the player launcher default is bare');
  });

  it('plays Practice and Holdout through their scenario packs at their own time', () => {
    const practice = practiceSites();
    for (const site of ['tutorial', 'holdout']) {
      const d = linkOf({ site, time: '01:00' });
      assert.equal(fieldEnabled('time', d), false, `${site} offers no start time`);
      const url = makeDeadvox(d, BASE);
      assert.equal(readPageUrl(url.search, url.hash).refused, undefined, `the game reads the ${site} link`);
      assert.equal(linkStart(url), undefined, `${site} keeps its own start`);
      assert.ok(modsScenarioSite(url), `${site} picks an opt-in pack naming an authored start`);
      assert.equal(practice.includes(modsScenarioSite(url)), site === 'tutorial', `only ${site} plays as practice`);
    }
    for (const bench of ['1', 'shamblers', 'report']) {
      for (const site of Object.keys(SCENARIO_PACKS)) {
        const url = urlOf({ site, bench });
        assert.equal(siteOffered(linkOf({ bench }), site), false, `bench ${bench} hides ${site}`);
        assert.equal(
          practice.includes(linkStart(url)?.site ?? modsScenarioSite(url)),
          false,
          `bench ${bench} does not compose a practice URL`,
        );
      }
    }
  });

  it('opens a start pack as the start mod, with the ticked mods, instead of the chosen site and time', () => {
    const fixture = optInPackIds().find((id) => ownStartRows(id) === 1);
    assert.ok(fixture, 'the repository has an opt-in pack with one start row');
    const d = linkOf({ site: 'city', time: '01:00', mods: ['skelly.deadvox.beginner', fixture], fixture });
    assert.equal(fieldEnabled('site', d), false, 'a start pack turns the site off');
    assert.equal(fieldEnabled('time', d), false, 'a start pack turns the start time off');
    const url = makeDeadvox(d, BASE);
    assert.equal(readPageUrl(url.search, url.hash).refused, undefined, `the game reads every parameter of ${url}`);
    assert.equal(url.searchParams.get('start-mod'), fixture, 'the start pack is the start mod');
    assert.equal(url.searchParams.get('mods'), 'skelly.deadvox.beginner', 'the other ticked mods join it, once each');
  });

  it('carries a showroom focus at the test house site or a start pack, whose own site the game resolves', () => {
    const fixture = optInPackIds().find((id) => ownStartRows(id) === 1 && packGroup(id) !== 'Test house');
    assert.ok(fixture, 'the repository has a start pack outside the test-house group');
    const focus = { debug: true, focus: 'grinding_wheel' };
    const carried = (/** @type {Partial<LinkState>} */ choice) =>
      'focus' in /** @type {{ hash: object }} */ (readHash(urlOf({ ...focus, ...choice }).hash)).hash;
    assert.equal(carried({ site: 'testHouse' }), true, 'the test house site carries the focus');
    assert.equal(carried({ site: 'city' }), false, 'another site leaves it out');
    assert.equal(carried({ site: 'city', fixture }), true, 'a start pack carries it whatever its id says');
  });

  it('writes the chosen view radius, the default included, whatever the content fallback is', () => {
    for (const radius of [linkDefaults().radius, '32', '256']) {
      const { hash } = /** @type {{ hash: { radius?: number } }} */ (readHash(urlOf({ radius }).hash));
      assert.equal(hash.radius, Number(radius), `${radius} m reaches the game`);
    }
  });

  it('links exactly the ticked bundled mods and omits mods when none is ticked', () => {
    const d = linkOf({});
    /** @type {string[]} */
    const ids = JSON.parse(read('packages/deadvox/src/config/bundled-mods.json')).mods.map(
      (/** @type {IdRow} */ mod) => mod.id,
    );
    assert.equal(makeDeadvox(d, BASE).searchParams.has('mods'), false, 'no ticked mod, no mods parameter');
    for (const id of ids) {
      tickMod(d, id, true);
    }
    assert.equal(makeDeadvox(d, BASE).searchParams.get('mods'), ids.join(','), 'every ticked id is linked');
    const [first] = ids;
    assert.ok(first, 'the bundled catalogue lists a mod');
    tickMod(d, first, false);
    assert.equal(
      makeDeadvox(d, BASE).searchParams.get('mods') ?? '',
      ids.slice(1).join(','),
      'unticking removes only that id',
    );
  });

  it('admits a bundled mod catalogue only when the game schema does, and hides the controls otherwise', async () => {
    /** @param {string} id */
    const row = (id) => ({ id, label: `Label ${id}`, detail: `Detail ${id}` });
    /** @type {Record<string, { mods: unknown; folderMods?: unknown; startMods?: unknown }>} */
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
      startIds: { mods: [row('a')], folderMods: ['b', 'c'], startMods: ['c'] },
      startIdNotFolder: { mods: [row('a')], folderMods: ['b'], startMods: ['a'] },
      startIdsNotAList: { mods: [row('a')], folderMods: ['b'], startMods: 'b' },
    };
    const none = { mods: [], folderMods: [], startMods: [] };
    await Promise.all(
      Object.entries(catalogues).map(async ([name, catalogue]) => {
        const gameAdmits = bundledModCatalogueIssues(catalogue).length === 0;
        const shown = await loadBundledMods(async () => ({ ok: true, json: async () => catalogue }), new URL(BASE));
        const { mods, folderMods = [], startMods = [] } = catalogue;
        assert.deepEqual(
          shown,
          gameAdmits ? { mods, folderMods, startMods } : none,
          `${name}: launcher agrees with the game`,
        );
      }),
    );
    assert.equal(bundledModCatalogueIssues(catalogues.valid).length, 0, 'the valid fixture passes the schema');
    assert.notEqual(bundledModCatalogueIssues(catalogues.duplicateIds).length, 0, 'duplicate ids fail the schema');
    const failed = await loadBundledMods(
      async () => ({ ok: false, json: async () => catalogues.valid }),
      new URL(BASE),
    );
    assert.deepEqual(failed, none, 'a failed fetch hides the controls');
  });
});

describe('site launcher pages', () => {
  it('links the debug launcher and the benchmarks page from the player launcher', () => {
    const hrefs = firstGroups(page, HREF_ALL_PATTERN);
    for (const target of ['debug.html', 'benchmarks.html']) {
      assert.ok(hrefs.includes(target), `the launcher links ${target}`);
      assert.ok(existsSync(join(ROOT, 'site', target)), `${target} exists`);
    }
  });

  it('keeps the player launcher to play choices: no development tools, benches, actor models or folder packs', () => {
    const offered = firstGroups(page, URL_PARAM_PATTERN);
    for (const param of ['debug', 'bench', 'actors', 'at', 'focus']) {
      assert.equal(offered.includes(param), false, `the player launcher does not set ${param}`);
    }
    assert.doesNotMatch(page, FOLDER_MODS_PATTERN, 'the player launcher lists only the curated player mods');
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

  it('links the Round 1 and Round 2 playtests from the launcher without their briefs', () => {
    assert.doesNotMatch(page, UMBRELLA_PLAYTEST_MARKUP_PATTERN);
    assert.ok(page.includes('href="deadvox/playtest/round1/"'));
    assert.ok(page.includes(`href="${playtestRound(2).url}"`));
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

  /**
   * What each credits link of a round's landing script opens in the assembled output.
   * @param {number} round
   * @param {string} output
   * @param {string} script
   */
  const linkedCredits = (round, output, script) =>
    (script.match(CREDITS_LINK_PATTERN) ?? []).map((link) => {
      const url = new URL(link.match(HREF_PATTERN)?.[1] ?? '', playtestRound(round).url);
      return readFileSync(join(output, url.pathname), 'utf8');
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
          "mkdirSync('dist'); for (const page of ['index.html', 'credits.html']) copyFileSync(page, 'dist/' + page);",
        ].join('\n'),
      );
      const frozenGame = '<main>Frozen fixture game</main>';
      const frozenCredits = '<main>Frozen fixture credits</main>';
      writeFileSync(join(root, 'packages/deadvox/index.html'), frozenGame);
      writeFileSync(join(root, 'packages/deadvox/credits.html'), frozenCredits);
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
      // A round has no launcher: each landing page links the credits itself, with and without its text catalogue.
      const both = [frozenCredits, frozenCredits];
      assert.deepEqual(linkedCredits(1, output, script), both);
      assert.deepEqual(linkedCredits(2, round2.output, round2Script), both);

      // A game from before the credits page would leave those links dead.
      git('rm', '-q', 'packages/deadvox/credits.html');
      writeFileSync(
        join(root, 'packages/deadvox/build.mjs'),
        "import { mkdirSync, copyFileSync } from 'node:fs'; mkdirSync('dist'); copyFileSync('index.html', 'dist/index.html');",
      );
      git('add', '.');
      git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.com',
        'commit',
        '--no-gpg-sign',
        '-qm',
        'no credits',
      );
      const withoutCredits = git('rev-parse', 'HEAD').toString().trim();
      assert.throws(() => publishPlaytest({ round: 1, gameSha: withoutCredits, dryRun: true, root }), MISSING_CREDITS);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
