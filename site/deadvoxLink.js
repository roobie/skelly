// The game links the three launcher pages build. It imports nothing, so the site check loads it without an install.

// The static launcher cannot import packages/engine/src/core/weather.ts; keep its control range in sync with WEATHERING_STRENGTH_MAX.
export const WEATHERING_STRENGTH_MAX = 8;

/** @typedef {{ startTimeGameTimeOfDay: string; placement?: object; debugOnly?: true; allSkills?: number }} SiteStart */
/** @typedef {Record<string, string | number | boolean | number[]>} DeveloperHash */
/** @typedef {{ id: string, label: string, detail: string }} BundledMod */
/** @typedef {{ mods: BundledMod[], folderMods: string[], startMods: string[] }} ModCatalogue */
/** @typedef {ReturnType<typeof linkDefaults>} LinkState */
/**
 * The link state keys whose values are of type V.
 * @template V
 * @typedef {{ [K in keyof LinkState]: LinkState[K] extends V ? K : never }[keyof LinkState]} LinkKeyOf
 */

/** Every setting a link can carry, at the value that leaves it out of the link. */
export const linkDefaults = () => ({
  bench: '',
  seed: '1',
  time: '10:00',
  radius: '96',
  site: '',
  actors: '',
  /** @type {string[]} */
  mods: [],
  // One opt-in start pack, typically a look fixture, whose one start row replaces the chosen site and time.
  fixture: '',
  debug: false,
  at: '',
  focus: '',
  wobbleFlat: '',
  weathering: '',
  weatheringVariation: '',
  weatheringSplit: '',
  plan: '0.5:64,0.5:96,0.5:128',
  worldIndex: '0',
  renderScales: '',
  shamblers: '60',
  quick: false,
  n: '10,25,50,100',
  shamblerIndex: '0',
});

// The site of the product default start, which a link without a start runs.
const DEFAULT_SITE = 'gauntlet';
// Starts that play a committed scenario pack at the pack's own time.
/** @internal @type {Partial<Record<string, string>>} */
export const SCENARIO_PACKS = {
  tutorial: 'skelly.deadvox.scenario.tutorial.play',
  holdout: 'skelly.deadvox.scenario.holdout.play',
};
// The launcher owns the start rows its links carry. Each site's row is its committed default start, which all
// share this kit.
const START_KIT = {
  kit: [
    { id: 'jeans', item: 'jeans', count: 1, condition: 0.7, destination: { kind: 'worn' } },
    { id: 'sneakers', item: 'sneakers', count: 1, condition: 0.8, destination: { kind: 'worn' } },
    { id: 'hoodie', item: 'hoodie', count: 1, condition: 0.8, destination: { kind: 'worn' } },
    { id: 'beans', item: 'canned_beans', destination: { kind: 'pocket', parent: 'hoodie', pocket: 0 } },
    { id: 'matches', item: 'matches', destination: { kind: 'pocket', parent: 'hoodie', pocket: 0 } },
    { id: 'bandages', item: 'bandage', count: 2, destination: { kind: 'pocket', parent: 'jeans', pocket: 2 } },
  ],
  wounds: [],
  skills: {},
  recipes: [
    'torch',
    'candle',
    'repair_kit',
    'repair_crowbar',
    'door_bar',
    'build_sawhorse',
    'build_workbench',
    'make_rope',
    'grind_kitchen_knife',
    'hone_kitchen_knife',
    'grind_kabar',
    'hone_kabar',
    'grind_machete',
    'hone_machete',
  ],
};
/** @type {Partial<Record<string, SiteStart>> & Record<typeof DEFAULT_SITE, SiteStart>} */
const SITE_STARTS = {
  gauntlet: {
    startTimeGameTimeOfDay: '10:00',
    placement: {
      template: 'gauntlet_start',
      cell: [0, 0],
      spawn: [22, 41, 4],
      minimumOpenDescents: 2,
      descents: [
        { kind: 'ladder', ladder: [39, 1, 10], lower: [41, 1, 11], upper: [36, 41, 11] },
        { kind: 'stairs', hatch: [10, 40, 5], lower: [14, 1, 1], upper: [18, 41, 6] },
        { kind: 'drop', edge: [5, 41, 8], landing: [5, 3, 8], lower: [5, 1, 14], upper: [6, 41, 8] },
      ],
      fixedLoot: [{ at: [35, 17, 6], items: [{ item: 'revolver_357', condition: 0.7, key: true }] }],
    },
  },
  city: { startTimeGameTimeOfDay: '10:00' },
  forest: { startTimeGameTimeOfDay: '10:00' },
  testHouse: { startTimeGameTimeOfDay: '10:00' },
  weatheringTest: { startTimeGameTimeOfDay: '12:00', debugOnly: true, allSkills: 10 },
};

// Which sites a mode offers: the scenario packs play only, and the debug sites only with development tools.
/**
 * @param {LinkState} d
 * @param {string} site
 */
export const siteOffered = (d, site) => {
  if (SCENARIO_PACKS[site] !== undefined) {
    return d.bench === '';
  }
  if (site === 'testHouse' || site === 'weatheringTest') {
    return d.bench === '' && d.debug;
  }
  return site === '' || site === 'city' || site === 'forest';
};

// Which settings a link carries in its state's mode; a page disables the others.
/** @type {Record<string, (d: LinkState) => boolean>} */
const FIELD_RULES = {
  seed: (d) => d.bench !== 'report',
  // A scenario pack or a fixture keeps its own start time.
  time: (d) => d.bench !== 'report' && SCENARIO_PACKS[d.site] === undefined && d.fixture === '',
  site: (d) => d.bench !== 'report' && d.bench !== 'shamblers' && d.fixture === '',
  radius: (d) => d.bench === '',
  actors: (d) => d.bench === '',
  mods: (d) => d.bench === '',
  fixture: (d) => d.bench === '',
  debug: (d) => d.bench === '',
  at: (d) => d.bench === '' && d.debug,
  // Focus picks a showroom prop. Of the sites, only the test house has a showroom; a start pack's own site is in its
  // content, so the game resolves focus there.
  focus: (d) => d.bench === '' && d.debug && (d.fixture !== '' || d.site === 'testHouse'),
  wobbleFlat: (d) => d.bench === '' && d.debug,
  weathering: (d) => d.bench === '' && d.debug,
  weatheringVariation: (d) => d.bench === '' && d.debug,
  weatheringSplit: (d) => d.bench === '' && d.debug,
  plan: (d) => d.bench === '1',
  worldIndex: (d) => d.bench === '1',
  renderScales: (d) => d.bench === '1',
  shamblers: (d) => d.bench === '1',
  quick: (d) => d.bench === '1',
  n: (d) => d.bench === 'shamblers',
  shamblerIndex: (d) => d.bench === 'shamblers',
};
/**
 * @param {keyof LinkState} key
 * @param {LinkState} d
 */
export const fieldEnabled = (key, d) => FIELD_RULES[key]?.(d) ?? true;

// The game's `start-mod`: a mod whose one start row begins the run at `site` and `time`.
/**
 * @param {string} site
 * @param {string} time
 */
const launcherStartMod = (site, time) => ({
  id: 'site.launcher.start',
  version: '1',
  tier: 'scenario',
  product: false,
  dependencies: [],
  overrides: [],
  starts: [
    {
      id: `launcher_${site.toLowerCase()}`,
      site,
      seed: 1,
      storeys: 1,
      density: null,
      ...START_KIT,
      ...SITE_STARTS[site],
      startTimeGameTimeOfDay: time,
    },
  ],
});
/** @param {string} v */
const parsePlan = (v) => {
  const rows = v.split(',').map((x) => x.split(':'));
  return rows.length > 0 &&
    rows.every(
      (r) => r.length === 2 && [0.25, 0.5, 1].includes(Number(r[0])) && Number(r[1]) >= 16 && Number(r[1]) <= 512,
    )
    ? rows
    : undefined;
};
const RENDER_SCALES_PATTERN = /^(0?\.\d+|1)(,(0?\.\d+|1))*$/;
/**
 * The scene render scales of a comma-separated list (none for an empty one), or undefined for text the game would refuse as malformed.
 * The range the content allows is the game's to check.
 * @param {string} v
 */
const parseScales = (v) => {
  if (v === '') {
    return [];
  }
  if (!RENDER_SCALES_PATTERN.test(v)) {
    return;
  }
  const a = v.split(',').map(Number);
  return new Set(a).size === a.length ? a : undefined;
};
const SHAMBLER_COUNTS_PATTERN = /^\d+(,\d+)*$/;
/** @param {string} v */
const parseCounts = (v) => {
  if (!SHAMBLER_COUNTS_PATTERN.test(v)) {
    return;
  }
  const a = v.split(',').map(Number);
  return a.every((n) => Number.isSafeInteger(n) && n > 0 && n <= 500) && new Set(a).size === a.length ? a : undefined;
};
// Each benchmark keeps its own workload, so its results stay comparable whatever the product's default start becomes:
// the shambler benchmark always runs in the forest at night, and the world benchmark without a chosen site runs the
// test house at noon, or the forest for a plan that mixes block sizes.
/** @param {LinkState} d */
const startSite = (d) => {
  if (d.bench === 'shamblers') {
    return 'forest';
  }
  if (d.site !== '' && siteOffered(d, d.site)) {
    return d.site;
  }
  if (d.bench === '1') {
    return parsePlan(d.plan)?.some(([blockSize]) => Number(blockSize) !== 0.5) ? 'forest' : 'testHouse';
  }
  return DEFAULT_SITE;
};
/**
 * The start time a link has when nobody picked one: the chosen site's own, or the benchmark's.
 * @internal
 * @param {LinkState} d
 */
export const defaultTime = (d) => {
  if (d.bench === 'shamblers') {
    return '23:30';
  }
  if (d.bench === '1') {
    return '12:00';
  }
  return (SITE_STARTS[startSite(d)] ?? SITE_STARTS[DEFAULT_SITE]).startTimeGameTimeOfDay;
};
/**
 * @param {URLSearchParams} p
 * @param {string} k
 * @param {string} v
 * @param {string} d
 */
const setDefault = (p, k, v, d) => {
  if (v !== d) {
    p.set(k, v);
  }
};
// A start pack is the link's `start-mod` by its id. A committed scenario at its own time goes through `mods`, whose
// last id's default start the game runs. Any other site or time is a launcher start row.
/**
 * @param {URLSearchParams} p
 * @param {LinkState} d
 */
const setStart = (p, d) => {
  // The start mod loads its own pack, so `mods` does not name it again.
  const mods = d.mods.filter((id) => id !== d.fixture);
  const site = startSite(d);
  const scenario = SCENARIO_PACKS[site];
  if (d.bench === '' && d.fixture !== '') {
    p.set('start-mod', d.fixture);
  } else if (scenario !== undefined) {
    mods.push(scenario);
  } else if (site !== DEFAULT_SITE || d.time !== SITE_STARTS[site].startTimeGameTimeOfDay) {
    p.set('start-mod', JSON.stringify(launcherStartMod(site, d.time)));
  }
  if (d.bench === '') {
    setDefault(p, 'mods', mods.join(','), '');
  }
};
// Developer state goes in the game's hash. The static launcher cannot import the game's writer, so this writes
// the same form: see `packages/deadvox/src/hashState.ts`, `writeHash`. Callers add keys in `HASH_KEYS` order.
const BARE_HASH_TEXT = /^[A-Za-z0-9_.+#-]+$/;
/** @param {string | number | boolean} value */
const hashScalar = (value) =>
  typeof value !== 'string' || BARE_HASH_TEXT.test(value) ? String(value) : JSON.stringify(value);
/**
 * @internal
 * @param {DeveloperHash} hash
 */
export const hashText = (hash) => {
  const entries = Object.entries(hash).map(
    ([key, value]) => `${key}:${Array.isArray(value) ? `[${value.map(hashScalar).join(',')}]` : hashScalar(value)}`,
  );
  return entries.length === 0 ? '' : `{${entries.join(',')}}`.replaceAll('%', '%25');
};
/**
 * @param {DeveloperHash} hash
 * @param {string} key
 * @param {string} text
 */
const setHashNumber = (hash, key, text) => {
  if (text.trim() !== '') {
    hash[key] = Number(text);
  }
};
/** @param {string} text */
const atNumbers = (text) =>
  text.trim() === '' ? [] : text.split(',').map((part) => (part.trim() === '' ? Number.NaN : Number(part)));
/**
 * @param {DeveloperHash} hash
 * @param {LinkState} d
 */
const addDebugParams = (hash, d) => {
  const at = atNumbers(d.at);
  if (at.length > 0) {
    hash.at = at;
  }
  if (fieldEnabled('focus', d) && d.focus.trim() !== '') {
    hash.focus = d.focus.trim();
  }
  setHashNumber(hash, 'weathering', d.weathering);
  setHashNumber(hash, 'weatheringVariation', d.weatheringVariation);
  setHashNumber(hash, 'weatheringSplit', d.weatheringSplit);
  setHashNumber(hash, 'wobbleFlat', d.wobbleFlat);
};
/** @param {LinkState} d */
const playHash = (d) => {
  /** @type {DeveloperHash} */
  const hash = d.debug ? { debug: true } : {};
  if (d.seed !== '1') {
    hash.seed = Number(d.seed);
  }
  // The chosen radius is always written, since the game's own fallback comes from content and may differ.
  hash.radius = Number(d.radius);
  if (d.actors !== '') {
    hash.actors = d.actors;
  }
  if (d.debug) {
    addDebugParams(hash, d);
  }
  return hash;
};
// The world benchmark's settings, in the order the game writes its hash.
/**
 * @param {DeveloperHash} hash
 * @param {LinkState} d
 */
const addWorldBenchParams = (hash, d) => {
  // The scene render scale exists only in the post-processing chain, so a link that sets it asks for the chain.
  const scales = d.renderScales === '' ? [] : d.renderScales.split(',').map(Number);
  if (scales.length > 0) {
    hash.post = true;
  }
  if (d.plan !== '0.5:64,0.5:96,0.5:128') {
    hash.plan = d.plan.replaceAll(':', ',').split(',').map(Number);
  }
  if (d.worldIndex !== '0') {
    // The game runs each plan entry once per scale before it reads the run index, so an entry starts at its first scale.
    hash.i = Number(d.worldIndex) * Math.max(1, scales.length);
  }
  if (d.quick) {
    hash.quick = true;
  }
  hash.shamblers = [Number(d.shamblers)];
  if (scales.length > 0) {
    hash.renderScale = scales;
  }
};
// A bench run's settings, in the hash like the game's developer state.
/** @param {LinkState} d */
const benchHash = (d) => {
  /** @type {DeveloperHash} */
  const hash = d.seed === '1' ? {} : { seed: Number(d.seed) };
  if (d.bench === '1') {
    addWorldBenchParams(hash, d);
  }
  if (d.bench === 'shamblers') {
    if (d.shamblerIndex !== '0') {
      hash.i = Number(d.shamblerIndex);
    }
    if (d.n !== '10,25,50,100') {
      hash.shamblers = d.n.split(',').map(Number);
    }
  }
  return hash;
};
/**
 * The game link for a link state, relative to the page at `base`.
 * @param {LinkState} d
 * @param {string | URL} base
 */
export const makeDeadvox = (d, base) => {
  const u = new URL('deadvox/', base);
  const p = u.searchParams;
  const m = d.bench;
  if (m) {
    p.set('bench', m);
  }
  if (m === 'report') {
    return u;
  }
  setStart(p, d);
  u.hash = hashText(m === '' ? playHash(d) : benchHash(d));
  return u;
};
/**
 * @param {string} value
 * @param {number} min
 * @param {number} max
 */
const inRange = (value, min, max, integer = true) => {
  const number = Number(value);
  return (
    value !== '' && Number.isFinite(number) && number >= min && number <= max && (!integer || Number.isInteger(number))
  );
};
/**
 * @param {string} value
 * @param {number} min
 * @param {number} max
 */
const validOptionalRange = (value, min, max) => value === '' || inRange(value, min, max, false);
/** @param {string} text */
const validAt = (text) => {
  const at = atNumbers(text);
  return (at.length === 0 || at.length === 2 || at.length === 3) && at.every(Number.isFinite);
};
export const SEED_MIN = -2_147_483_648;
export const SEED_MAX = 2_147_483_647;
/** Whether the world benchmark's settings, when its state carries them, hold values the game reads. */
/** @param {LinkState} d */
const validWorldBench = (d) => {
  const plan = parsePlan(d.plan);
  /** @param {keyof LinkState} key */
  const on = (key) => fieldEnabled(key, d);
  return (
    (!on('plan') || Boolean(plan)) &&
    (!on('worldIndex') || inRange(d.worldIndex, 0, (plan?.length ?? 1) - 1)) &&
    (!on('renderScales') || Boolean(parseScales(d.renderScales))) &&
    (!on('shamblers') || inRange(d.shamblers, 0, 500))
  );
};
/** Whether every setting the state's mode carries holds a value the game reads. */
/** @param {LinkState} d */
export const validLink = (d) => {
  const counts = parseCounts(d.n);
  /** @param {keyof LinkState} key */
  const on = (key) => fieldEnabled(key, d);
  return (
    (!on('at') || validAt(d.at)) &&
    (!on('seed') || inRange(d.seed, SEED_MIN, SEED_MAX)) &&
    (!on('time') || d.time !== '') &&
    (!on('radius') || inRange(d.radius, 32, 256)) &&
    (!on('weathering') || validOptionalRange(d.weathering, 0, WEATHERING_STRENGTH_MAX)) &&
    (!on('weatheringVariation') || validOptionalRange(d.weatheringVariation, 0, 1)) &&
    (!on('weatheringSplit') || validOptionalRange(d.weatheringSplit, -256, 256)) &&
    validWorldBench(d) &&
    (!on('n') || Boolean(counts)) &&
    (!on('shamblerIndex') || inRange(d.shamblerIndex, 0, (counts?.length ?? 1) - 1))
  );
};
/**
 * Sets one link setting from a control, then drops a site the new state does not offer and moves an untouched
 * start time to the new default.
 * @param {LinkState} d
 * @param {string} key
 * @param {string | boolean} value
 */
export const updateLink = (d, key, value) => {
  const untouchedTime = d.time === defaultTime(d);
  if (typeof value === 'boolean') {
    d[/** @type {LinkKeyOf<boolean>} */ (key)] = value;
  } else {
    d[/** @type {LinkKeyOf<string>} */ (key)] = value;
  }
  if (!siteOffered(d, d.site)) {
    d.site = '';
  }
  if (untouchedTime && key !== 'time') {
    d.time = defaultTime(d);
  }
};
/**
 * Ticks or unticks one mod, keeping the order they were ticked in.
 * @param {LinkState} d
 * @param {string} id
 * @param {boolean} checked
 */
export const tickMod = (d, id, checked) => {
  d.mods = checked ? [...d.mods.filter((mod) => mod !== id), id] : d.mods.filter((mod) => mod !== id);
};

/** @typedef {{ id: string, name: string, group: string }} Pack */
// The debug launcher's pack groups, in list order, each with the id segment that places a pack in it.
/** @type {[string, string][]} */
export const PACK_GROUPS = [
  ['Test house', 'test-house'],
  ['Buildings', 'buildings'],
  ['Holdout', 'holdout'],
  ['Gauntlet', 'gauntlet'],
  ['Magic', 'with-magic'],
  ['Scenario starts', ''],
  ['World', ''],
];
const SCENARIO_PREFIX = 'skelly.deadvox.scenario.';
const PACK_PREFIX = /^skelly\.(?:deadvox\.)?/;
const LOOK_SUFFIX = / look$/;
// A pack's group comes from its id until pack manifests carry names and audiences (#2540).
/**
 * @internal
 * @param {string} id
 */
export const packGroup = (id) => {
  if (!id.startsWith(SCENARIO_PREFIX)) {
    return id.replace(PACK_PREFIX, '').split('.').includes('magic') ? 'Magic' : 'World';
  }
  const [area] = id.slice(SCENARIO_PREFIX.length).split('.');
  return PACK_GROUPS.find(([, segment]) => segment !== '' && segment === area)?.[0] ?? 'Scenario starts';
};
/** @param {string} id */
const packName = (id) => {
  const segments = id.replace(PACK_PREFIX, '').replace('scenario.', '').split('.');
  const area = PACK_GROUPS.find(([group]) => group === packGroup(id))?.[1];
  const named = segments.length > 1 && segments[0] === area ? segments.slice(1) : segments;
  const words = named.join(' ').replaceAll('-', ' ').replace(LOOK_SUFFIX, '');
  return words.charAt(0).toUpperCase() + words.slice(1);
};
/** @param {string} id */
export const pack = (id) => ({ id, name: packName(id), group: packGroup(id) });

// The list is deadvox content published beside the game; without it the controls are simply absent.
// A static page cannot import the game's schema check, so this admits the list whole or not at all.
/**
 * @param {(url: URL) => Promise<{ ok: boolean, json: () => Promise<unknown> }>} fetcher
 * @param {URL} url
 * @returns {Promise<ModCatalogue>}
 */
export const loadBundledMods = async (fetcher, url) => {
  const none = { mods: [], folderMods: [], startMods: [] };
  try {
    const response = await fetcher(url);
    const catalogue = /** @type {{ mods?: unknown; folderMods?: unknown; startMods?: unknown } | null} */ (
      await response.json()
    );
    const mods = catalogue?.mods;
    const folderMods = catalogue?.folderMods ?? [];
    const startMods = catalogue?.startMods ?? [];
    /**
     * @param {unknown} value
     * @returns {value is string}
     */
    const text = (value) => typeof value === 'string' && value.trim() !== '';
    /**
     * @param {unknown} mod
     * @returns {mod is BundledMod}
     */
    const isMod = (mod) =>
      typeof mod === 'object' &&
      mod !== null &&
      'id' in mod &&
      text(mod.id) &&
      'label' in mod &&
      text(mod.label) &&
      'detail' in mod &&
      text(mod.detail);
    if (
      !(
        response.ok &&
        Array.isArray(mods) &&
        mods.every(isMod) &&
        Array.isArray(folderMods) &&
        folderMods.every(text) &&
        Array.isArray(startMods) &&
        startMods.every((id) => folderMods.includes(id))
      )
    ) {
      return none;
    }
    const ids = [...mods.map((mod) => mod.id), ...folderMods];
    return new Set(ids).size === ids.length ? { mods, folderMods, startMods } : none;
  } catch {
    return none;
  }
};
