// biome-ignore-all lint/suspicious/noMisplacedAssertion: standalone Node browser contract
// biome-ignore-all lint/performance/noAwaitInLoops: one page and cursor; declared wheel trials cannot overlap
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { launchChromium } from './chromium.mjs';
import { craftCatalogueFlow } from './craft-catalogue-flow.mjs';
import { gameUrl, inlineStartMod } from './gameUrl.mjs';
import { holdAction, pressAction, tapAction } from './input-actions.mjs';
import { dispatchMenuPointerMove } from './menu-pointer.mjs';
import { browserStageUrl } from './stage-mode.mjs';
import { createStageServer, listeningPort } from './stageServer.mjs';
import { vehicleLockerFlow, vehicleLockerStart } from './vehicle-locker-flow.mjs';
import { waitForWorldLoaded } from './world-loading.mjs';

/** @import { Locator, Page, ViewportSize } from 'playwright' */

const stageStarted = performance.now();
let phaseStarted = stageStarted;
/** @param {string} name */
const logPhase = (name) => {
  const now = performance.now();
  process.stdout.write(
    `inventory-scroll: ${name} ${(now - phaseStarted).toFixed(0)}ms; total ${(now - stageStarted).toFixed(0)}ms\n`,
  );
  phaseStarted = now;
};
/**
 * Runs a page's navigation and readiness, ending at once with its first page error: a module that throws never becomes
 * ready, and the step's bound is too short to outlast a wait's own timeout and still print the error. The error is
 * listened for across the whole run, so one raised during navigation also reaches the caller and its teardown.
 * @param {Page} page
 * @param {() => Promise<unknown>} run
 */
const untilPageError = async (page, run) => {
  /** @type {PromiseWithResolvers<never>} */
  const failure = Promise.withResolvers();
  const fail = (/** @type {Error} */ error) => failure.reject(error);
  page.on('pageerror', fail);
  try {
    await Promise.race([failure.promise, run()]);
  } finally {
    page.off('pageerror', fail);
  }
};
const root = fileURLToPath(new URL('../..', import.meta.url));
const houseStart = {
  density: null,
  id: 'inventory_scroll_house_start',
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
  site: 'testHouse',
  skills: {},
  startTimeGameTimeOfDay: '10:00',
  storeys: 1,
  wounds: [],
};
const itemStatePixelsModule = '/test/browser/item-state-pixels.ts';
// argv[4], when given, is a PNG path for a debugging screenshot of the around pane; CI never passes it.
const [, , engine, scenarioFlow] = process.argv;
assert.equal(engine, 'chromium', 'inventory browser contracts run in Chromium');
assert.ok(['ui', 'handling', 'crafting', 'locker'].includes(scenarioFlow ?? ''), 'choose a Chromium flow');
/** @type {[number, number]} */
const RACK_GRID = [5, 6];
const {
  inventory: [baseInventoryRow],
} = JSON.parse(readFileSync(resolve(root, '../mods/skelly.inventory/inventory.json'), 'utf8'));
// The fixture's material takes its blow sound from the shipped materials, with that sound's shipped definition, so a
// newly required material or sound field is met by the content rather than by this file.
/** @param {string} file */
const baseContent = (file) => JSON.parse(readFileSync(resolve(root, '../mods/skelly.natural-world', file), 'utf8'));
const { blowSounds } = baseContent('furniture-materials.json').furnitureMaterials[0];
const blowSoundDefinitions =
  blowSounds &&
  Object.values(blowSounds).map((sound) =>
    baseContent('sounds-furniture.json').sounds.find((/** @type {{ id: string }} */ { id }) => id === sound),
  );
if (!blowSoundDefinitions?.every(Boolean)) {
  throw new Error('Base content lacks a blow sound');
}
// The shipped UI tuning names these cues, so the page's content needs their shipped definitions.
/** @param {string} file */
const uiContent = (file) => JSON.parse(readFileSync(resolve(root, '../mods/skelly.ui', file), 'utf8'));
const { release, engage } = uiContent('ui.json').ui[0].diffLockSounds;
const diffLockSoundDefinitions = [release, ...engage].map((sound) =>
  uiContent('ui-sounds.json').sounds.find((/** @type {{ id: string }} */ { id }) => id === sound),
);
if (!diffLockSoundDefinitions.every(Boolean)) {
  throw new Error('UI content lacks a differential lock sound');
}
const refusalSound = {
  source: 'inventory-scroll-sounds',
  data: {
    sounds: [
      ...blowSoundDefinitions,
      ...diffLockSoundDefinitions,
      {
        id: 'player_nope',
        description: 'fixture refusal',
        variants: ['assets/audio/nope.ogg'],
        gain: 0.5,
        pitchJitter: [1, 1],
        gainJitter: [1, 1],
        minIntervalSimSeconds: 0.75,
        category: 'body',
        noise: { enabled: false, radiusMetres: 1 },
      },
    ],
  },
};
// Owned overflowing containers/items: changing shipped clothes or loadouts cannot turn this into a no-op.
const content = [
  refusalSound,
  {
    source: 'inventory-scroll-fixture',
    data: {
      inventory: [{ ...baseInventoryRow, containerMaxWidthCells: 5 }],
      wearSlots: ['legs', 'torso', 'back', 'fixture_annex'].map((id, order) => ({
        id,
        label: `Fixture ${id}`,
        attachmentFrames: ['torso'],
        inventory: { visibility: 'occupied', order },
        selfView: 'frame',
      })),
      // The registry admits no damage kinds, so the material resists none.
      furnitureMaterials: [
        { id: 'scroll_material', blowSounds, resistance: {}, drops: { default: blowSounds.noDamage } },
      ],
      furniture: [
        {
          id: 'scroll_rack',
          name: 'Scroll rack',
          size: [1, 2, 1],
          color: '#494b4e',
          massKg: 1,
          material: 'scroll_material',
          breach: { minimumStrength: 1, durability: 1 },
          container: { pockets: [{ name: 'Rack', grid: RACK_GRID, handlingSimSeconds: 0.1 }] },
        },
        {
          id: 'scroll_small_container',
          name: '_',
          size: [1, 1, 1],
          color: '#494b4e',
          massKg: 1,
          material: 'scroll_material',
          breach: { minimumStrength: 1, durability: 1 },
          container: { pockets: [{ grid: [1, 1], handlingSimSeconds: 0.1 }] },
        },
      ],
      items: [
        ...['legs', 'torso', 'back', 'fixture_annex'].map((slot) => ({
          id: `scroll_${slot}`,
          name: `Scroll ${slot}`,
          category: 'clothing',
          weight: 100,
          size: [1, 1],
          wearable: { slot, encumbrance: 0, warmth: 0 },
          container: { pockets: [{ grid: [1, 12], handlingSimSeconds: 0.1 }] },
        })),
        {
          id: 'scroll_bag',
          name: 'Scroll bag',
          category: 'clothing',
          weight: 1,
          size: [1, 1],
          container: {
            pockets: [
              { name: 'Main', grid: [2, 2], handlingSimSeconds: 0.1 },
              { name: 'Lid', grid: [1, 2], handlingSimSeconds: 0.1 },
            ],
          },
        },
        { id: 'scroll_token', name: 'Scroll token', category: 'tool', weight: 1, size: [1, 1] },
        { id: 'scroll_wide_token', name: 'Scroll wide token', category: 'tool', weight: 1, size: [3, 1] },
        { id: 'rag', name: 'Rag', category: 'material', weight: 1, size: [1, 1] },
        {
          id: 'scroll_pill',
          name: 'Scroll pill',
          category: 'medical',
          weight: 1,
          size: [1, 1],
          volumeCm3: 1,
          stack: 50,
          form: 'scroll_tablet',
        },
        {
          id: 'scroll_bottle',
          name: 'Scroll bottle',
          category: 'medical',
          weight: 1,
          size: [1, 1],
          container: {
            pockets: [{ layout: 'pile', handlingSimSeconds: 0.1 }],
            holds: { forms: ['scroll_tablet'], oneKind: true },
            maxVolumeCm3: 10,
          },
        },
      ].map((item) => ({ workInProgress: false, ...item })),
      forms: [{ id: 'scroll_tablet', name: 'Scroll tablets', countLine: '{count} scroll tablets' }],
    },
  },
];
const fixture = `
import '@skelly/presentation/style.css';
import uiFile from '/@fs${resolve(root, '../mods/skelly.ui/ui.json')}';
import cursorFile from '/@fs${resolve(root, '../mods/skelly.ui/cursor.json')}';
import progressionFile from '/@fs${resolve(root, '../mods/skelly.progression/progression.json')}';
import { fixtureIds } from '/test/fixtures/capabilityIds.ts';
import { buildRegistry } from '/@stage/@skelly/engine/internal/core/content.ts';
import { Inventory } from '/@stage/@skelly/engine/internal/core/inventory.ts';
import { BODY_REGIONS, Body } from '/@stage/@skelly/engine/internal/core/body.ts';
import { HandlingQueue } from '/@stage/@skelly/engine/internal/core/handling.ts';
import { visibleGridName } from '/@stage/@skelly/engine/internal/core/inventoryGridName.ts';
import { productContent } from '/src/product/content.ts';
const BUNDLED_CONTENT = productContent.buildBundledContent();
import { requireDayCycle } from '/@stage/@skelly/engine/internal/core/content.ts';
import { bindReach, standingChestMetres } from '/@stage/@skelly/engine/internal/core/reach.ts';
import { InventoryScreen } from '/@stage/@skelly/presentation/internal/ui/inventoryScreen.ts';
import { inputBindings } from '/src/product/input.ts';
import { mountMenuPointer } from '/@stage/@skelly/presentation/internal/ui/menuPointer.ts';
import { applyUiTokens } from '/@stage/@skelly/presentation/ui';
import { productAssets } from '/src/product/assets.ts';
import { factDetail } from '/@stage/@skelly/presentation/internal/ui/factDetail.ts';
import { render } from 'lit-html';
const handlingSkills = progressionFile.skills.filter((skill) => skill.id === fixtureIds.inventoryManagement)
  .map((skill) => ({ ...skill, detail: 'Fixture handling effect.' }));
if (handlingSkills.length !== 1) throw Error('Base content lacks the inventory skill');
const { registry, issues } = buildRegistry([
  ...${JSON.stringify(content)},
  { source: 'ui.json', data: uiFile },
  { source: '../../../mods/skelly.ui/cursor.json', data: cursorFile },
  { source: 'inventory-skill-fixture', data: { skills: handlingSkills, skillProgression: progressionFile.skillProgression } },
]);
if (issues.length) throw Error('Invalid scroll fixture: ' + JSON.stringify(issues));
applyUiTokens(registry, document.documentElement, { report: (message) => { throw Error(message); }, files: productAssets.cursors });
const inventory = new Inventory(registry);
const body = new Body({
  id: 'scroll-fixture',
  infectionOnsetGameHours: 1,
  antisepticWindowGameHours: 1,
  infectionChance: 0.5,
  knockoutSimSeconds: 1,
  resources: { exertion: 'fixture_exertion' },
  exertion: { sprintPerSimSecond: 5, windedBelow: 10 },
  shockPerDamage: { blunt: 2, cut: 0, pierce: 0, acid: 0 },
  outerWearMultiplier: { blunt: 1, cut: 1, pierce: 1, acid: 1 },
  treatmentSimSeconds: 1,
  treatmentSpread: { min: 0.5, max: 1.5 },
  wakeShock: 5,
  bleeding: {
    refusal: 'Fixture bleeding',
    blockCompressionAtLossPerSimSecond: 0,
    tiers: [{
      id: 'fixture', label: 'Fixture bleeding', warn: true, bloodLossPerSimSecond: 0.01, closeSimSeconds: 600,
      treatmentEffort: 1, minDamage: 0, chance: { blunt: 0, cut: 0, pierce: 0, acid: 0 }, drip: { rate: 1, size: 1 }, pain: 0,
    }],
  },
  pain: {
    knockoutAt: 100,
    perDamage: { blunt: 1, cut: 1, pierce: 1, acid: 1 },
    regionWeight: { head: 1, torso: 1, leftArm: 1, rightArm: 1, leftLeg: 1, rightLeg: 1 },
    perRegionDamage: 0,
    infection: { early: 0, advanced: 0 },
    acuteFadePerSimSecond: 0,
    acuteFadeSharePerSimSecond: 0,
    aimSway: { perShare: 0, max: 0 },
    handlingSlowdown: { perShare: 0, max: 0 },
    tiers: [{ id: 'fixture', from: 0.5, desaturation: 0, pulseIntervalRealSeconds: 1 }],
  },
  bloodRecoveryPerSimSecond: 0.002,
  shockRecoveryPerSimSecond: 0.1,
  advancedInfectionHealthLossPerSimSecond: 0.0005,
  aimSwayPerDamage: 0.01,
  swingSlowdownPerDamage: 0.01,
  movementSlowdownPerDamage: 0.005,
  minimumMovementSpeed: 0.5,
});
body.impact(1, 'leftArm', { bleeding: 0 });
for (const slot of ['legs', 'torso', 'back', 'fixture_annex']) {
  if (!inventory.add(inventory.create('scroll_' + slot), { kind: 'worn' })) throw Error('worn fixture failed');
}
const populatePiles = () => {
  for (let i = 0; i < 12; i++) {
    if (!inventory.add(inventory.create('scroll_token'), { kind: 'pile', pos: [i % 3, 0, Math.floor(i / 3)] })) throw Error('pile fixture failed');
  }
  if (!inventory.add(inventory.create('scroll_bag'), { kind: 'pile', pos: [0, 0, 0] })) throw Error('floor container fixture failed');
  screen.update();
};
const floorWrapTargets = [
  [10, 0, 0],
  [11, 0, 0],
];
const populateFloorWrapPiles = () => {
  for (const pos of floorWrapTargets) {
    if (!inventory.add(inventory.create('scroll_wide_token'), { kind: 'pile', pos })) {
      throw Error('floor-wrap fixture failed');
    }
  }
  screen.update();
};
let needsText = 'health 100% · stamina 100%';
const dispatches = [];
let capToken;
const queue = new HandlingQueue(inventory);
const screen = new InventoryScreen(document.querySelector('#inventory'), inventory, () => queue, {
  bindings: inputBindings,
  reach: bindReach({ inventory, position: [0, 0, 0], blockSize: 0.5, chestHeightMetres: standingChestMetres(BUNDLED_CONTENT.registry), clock: { ratio: requireDayCycle(BUNDLED_CONTENT.registry).clockRatio, start: 0 } }),
  feet: () => [0, 0, 0], nearby: () => [...inventory.piles.values()], distance: () => 0,
  containers: () => [...inventory.entities.all], entityDistance: () => 0, vehicleDistance: () => 0, dispatch: (payload) => { dispatches.push(payload); }, searching: () => false,
  notice: () => {}, describe: () => Array.from({ length: 40 }, (_, i) => 'Detail line ' + i), workOptions: () => [],
  body: () => body, character: () => ({ skills: {}, practice: { [fixtureIds.inventoryManagement]: 2.5 * 0.46 } }), needs: () => needsText,
});
const rag = inventory.create('rag');
if (!inventory.add(rag, { kind: 'hand', side: 'right' })) throw Error('treatment item fixture failed');
screen.selected = rag;
screen.open();
screen.onAction('inventory.next');
screen.selected = rag;
screen.update();
const inputState = { locked: false, menuPointer: false };
const input = {
  get locked() { return inputState.locked; },
  get menuPointer() { return inputState.menuPointer; },
  setPointerModeForTest(locked) {
    inputState.locked = locked;
    inputState.menuPointer = locked;
  },
  cursorX: 0,
  cursorY: 0,
  moveMenuCursor(x, y) { this.cursorX += x; this.cursorY += y; },
};
const target = document.querySelector('#view');
const menu = mountMenuPointer({ input, canvas: target, cursor: document.querySelector('#game-cursor') });
let gameplayWheels = 0;
target.addEventListener('wheel', () => gameplayWheels++);
globalThis.scrollFixture = { input, screen, inventory, dispatches, target, menu, bodyRegions: BODY_REGIONS,
  bundledRegistry: BUNDLED_CONTENT.registry,
  containerMaxWidthCells: registry.inventory.get('player')?.containerMaxWidthCells,
  populatePiles,
  populateFloorWrapPiles,
  floorWrapTargets,
  /** Selects a held bottle of three pills and returns its name; the returned function puts it away again. */
  selectFilledHolder() {
    const bottle = inventory.create('scroll_bottle');
    if (!(inventory.add(bottle, { kind: 'hand', side: 'left' }) &&
      inventory.add(inventory.create('scroll_pill', 3), { kind: 'pocket', owner: bottle, pocket: 0 }))) {
      throw Error('filled holder fixture failed');
    }
    screen.selected = bottle;
    screen.update();
    return inventory.name(bottle);
  },
  dropFilledHolder() {
    if (!inventory.consume(inventory.hands.left)) throw Error('filled holder fixture did not leave');
    screen.selected = rag;
    screen.update();
  },
  // Base items upright and turned, plus wide-glyph names that overflow small and tall footprints whatever the base
  // names are. A name's visible start is what validate predicts its cell shows.
  gridNames: [
    ...[...BUNDLED_CONTENT.registry.items.values()].map(({ name, size }) => ({ name, size })),
    ...['WM mw WM mw WM mw WM mw WM mw WM mw', 'WmWmWmWmWmWmWmWmWmWmWmWmWmWm'].flatMap((name) =>
      [[1, 1], [2, 1], [1, 3], [2, 2]].map((size) => ({ name, size })),
    ),
  ].flatMap(({ name, size: [w, h] }) =>
    (w === h ? [[w, h]] : [[w, h], [h, w]]).map(([cw, ch]) => ({ name, w: cw, h: ch, visible: visibleGridName(name, cw, ch) })),
  ),
  get capTokenUid() { return capToken?.uid; },
  useUiTuning(tuning) {
    const ui = buildRegistry([
      ${JSON.stringify(refusalSound)},
      { source: '../../../mods/skelly.ui/cursor.json', data: cursorFile },
      { source: 'ui-tuning-fixture', data: { ui: [{ ...BUNDLED_CONTENT.registry.ui.get('core'), refusalSound: 'player_nope', ...tuning }] } },
    ]);
    if (ui.issues.length) throw Error('Invalid UI tuning fixture: ' + JSON.stringify(ui.issues));
    applyUiTokens(ui.registry, document.documentElement, { report: (message) => { throw Error(message); }, files: productAssets.cursors });
    screen.update();
  },
  addCapRack() {
    const width = registry.inventory.get('player')?.containerMaxWidthCells;
    if (width === undefined) throw Error('content width cap is missing');
    const rack = inventory.entities.add({ type: 'scroll_rack', pos: [0, 0, 0], size: [1, 2, 1], facing: 'n' });
    if (!rack) throw Error('cap-width rack fixture failed');
    inventory.entities.markSearched(rack);
    capToken = inventory.create('scroll_token');
    if (!inventory.add(capToken, { kind: 'furniture', entity: rack, pocket: 0, at: { x: width - 1, y: 0, rotated: false } })) {
      throw Error('last-column item fixture failed');
    }
    const small = inventory.entities.add({ type: 'scroll_small_container', pos: [1, 0, 0], size: [1, 1, 1], facing: 'n' });
    if (!small) throw Error('small container fixture failed');
    inventory.entities.markSearched(small);
    screen.update();
  },
  get gameplayWheels() { return gameplayWheels; },
  resetWheels() { gameplayWheels = 0; },
  redraw() {
    if (!inventory.add(inventory.create('scroll_token'), { kind: 'pile', pos: [0, 0, 0] })) throw Error('redraw fixture failed');
    screen.update();
  },
  // A card host with a scrolling column, and a fact whose label starts past the middle of its row.
  mountCardFact() {
    const overlay = document.querySelector('#overlay');
    overlay.replaceChildren();
    overlay.hidden = false;
    const shell = document.createElement('div');
    shell.className = 'card-scroll-shell';
    const card = document.createElement('div');
    card.className = 'card';
    const row = document.createElement('p');
    const spacer = document.createElement('span');
    spacer.style.display = 'inline-block';
    spacer.style.width = '60%';
    row.append(spacer);
    render(factDetail('Offset label', 'Fixture fact text. '.repeat(20)), row);
    card.append(row);
    for (let i = 0; i < 40; i++) {
      const filler = document.createElement('p');
      filler.textContent = 'Filler';
      card.append(filler);
    }
    shell.append(card);
    overlay.append(shell);
  },
  redrawAfterNeedsChange() {
    needsText = needsText === 'health 100% · stamina 100%' ? 'health 100% · stamina 99%' : 'health 100% · stamina 100%';
    screen.update();
  },
};
`;
const vite = await createStageServer({
  root,
  configFile: resolve(root, 'vite.config.ts'),
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0 },
  plugins: [
    {
      name: 'inventory-scroll-fixture',
      enforce: 'pre',
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          if (request.url === '/__scroll.html') {
            response.setHeader('Content-Type', 'text/html');
            response.end(
              '<html><body><div id="view"></div><div id="overlay" hidden></div><div id="inventory" hidden></div><div id="inventory-drag-root"></div><div id="game-cursor-root"><div id="game-cursor"></div></div><script type="module" src="/__scroll.js"></script></body></html>',
            );
          } else {
            next();
          }
        });
      },
      resolveId(id) {
        return id === '/__scroll.js' ? '\0scroll-fixture' : undefined;
      },
      load(id) {
        return id === '\0scroll-fixture' ? fixture : undefined;
      },
    },
    {
      name: 'inventory-work-fixture-pack',
      enforce: 'pre',
      transform(code, id) {
        const [path = id] = id.split('?');
        if (!path.endsWith('/engine/src/game/bundledContent.ts')) {
          return;
        }
        const marker = 'const admission = admitPacks(packs);';
        assert.ok(code.includes(marker), 'content admission marker still exists');
        // Retain live UI/material content rather than the standalone fixture's support source.
        return `import { liquidRecoveryData } from '/test/liquidRecoveryFixture.ts';
import { fixtureSources } from '/test/economyFixtures.ts';
${code.replace(
  marker,
  `const workFixture = liquidRecoveryData(60);
const fixtureFiles = fixtureSources([{ source: 'inventory-work-fixture.json', data: { items: workFixture.items, skills: workFixture.skills, liquids: workFixture.liquids } }]).slice(1);
packs.push({
  source: 'inventory-work-fixture',
  manifest: {
    id: 'fixture.inventory-work', version: '1', tier: 'theme', product: false,
    dependencies: [...packs.map(({ manifest }) => manifest.id), ...(globalThis.skellyRefuseFixture === true ? ['fixture.missing'] : [])],
    overrides: [], files: fixtureFiles.map(({ source }) => ({ path: source, kind: 'content' })),
  },
  files: fixtureFiles,
});
${marker}`,
)}`;
      },
    },
  ],
});
let browser;
try {
  await vite.listen();
  const serverPort = listeningPort(vite);
  browser = await launchChromium('inventory-scroll', {
    headless: true,
    // Exercise the double-scrollbar width budget with desktop-style scrollbars.
    ignoreDefaultArgs: ['--hide-scrollbars'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 480 } });
  /** @param {ViewportSize} viewport */
  const resizeViewport = async (viewport) => {
    const current = page.viewportSize();
    if (current?.width === viewport.width && current.height === viewport.height) {
      return;
    }
    await page.setViewportSize(viewport);
    // Waits on the size itself: a once-listener for the resize event could be spent by an earlier pending event.
    // The browser runs resize listeners, the product's fact refit among them, before the next frame's callbacks,
    // so one frame after the size lands the refit has happened.
    await page.waitForFunction(({ width, height }) => innerWidth === width && innerHeight === height, viewport);
    await page.evaluate(() => new Promise(requestAnimationFrame));
  };
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  logPhase('server and browser startup');
  if (scenarioFlow === 'ui') {
    // Its own page, because the fixture switch stays on for every navigation of the page it is added to.
    const refusal = await browser.newPage();
    /** @type {string[]} */
    const refusalErrors = [];
    refusal.on('pageerror', (error) => refusalErrors.push(error.message));
    await refusal.addInitScript(() => {
      globalThis.skellyRefuseFixture = true;
    });
    await untilPageError(refusal, async () => {
      await refusal.goto(`http://127.0.0.1:${serverPort}/?mods=1`);
      await refusal.waitForFunction(() => document.getElementById('errors')?.textContent.includes('fixture.missing'));
    });
    assert.ok(
      ((await refusal.locator('#errors').textContent()) ?? '').includes('fixture.inventory-work'),
      'refused pack is named',
    );
    assert.equal(await refusal.locator('#view canvas').count(), 0, 'refused bundled content creates no engine');
    assert.equal(await refusal.locator('#startup-screen').isVisible(), false, 'refusal retires the startup screen');
    assert.equal(await refusal.locator('#mods-screen').isVisible(), false, 'refusal retires the empty mod screen');
    assert.deepEqual(refusalErrors, [], 'refusal displays admission diagnostics without a page exception');
    await refusal.close();
    await untilPageError(page, async () => {
      await page.goto(`http://127.0.0.1:${serverPort}/__scroll.html`);
      await page.waitForFunction(() => Boolean(globalThis.scrollFixture));
    });
    assert.equal(
      await page.locator('#inventory [data-body-region]').count(),
      await page.evaluate(() => globalThis.scrollFixture.bodyRegions.length),
    );
    assert.equal(await page.locator('[data-body-region="leftArm"] button').count(), 0);
    await page.locator('#inventory .inv-tab[data-tab="items"]').click();
    const inventoryFact = page.locator('#inventory .inv-title h2 .fact-detail');
    const factCopy = inventoryFact.locator('[role="tooltip"]');
    assert.equal(await inventoryFact.count(), 1, 'inventory rule has a focusable owner');
    await page.mouse.move(0, 0);
    assert.equal(await factCopy.isVisible(), false, 'rule is absent from the resting screen');
    const restingBounds = await inventoryFact.boundingBox();
    assert.ok(restingBounds);
    await inventoryFact.focus();
    assert.equal(await factCopy.isVisible(), true, 'keyboard focus exposes the rule');
    assert.deepEqual(await inventoryFact.boundingBox(), restingBounds, 'disclosure does not move its owner');
    await page.locator('#inventory .inv-tab[data-tab="items"]').focus();
    assert.equal(await factCopy.isVisible(), false, 'rule retires after focus leaves');
    await inventoryFact.hover();
    assert.equal(await factCopy.isVisible(), true, 'hover exposes the same rule');
    await page.mouse.move(0, 0);
    await inventoryFact.evaluate((owner) => {
      const { input, menu } = globalThis.scrollFixture;
      const bounds = owner.getBoundingClientRect();
      input.setPointerModeForTest(true);
      input.cursorX = bounds.left + 2;
      input.cursorY = bounds.top + 2;
      menu.update();
    });
    assert.equal(await factCopy.isVisible(), true, 'drawn menu cursor exposes the rule while locked');
    await page.evaluate(() => {
      const { input, menu } = globalThis.scrollFixture;
      input.cursorX = 0;
      input.cursorY = 0;
      menu.update();
    });
    assert.equal(await factCopy.isVisible(), false, 'drawn cursor departure retires the rule');
    await page.evaluate(() => {
      globalThis.scrollFixture.input.setPointerModeForTest(false);
      globalThis.scrollFixture.menu.update();
    });
    // A card host's fact must show whole: its copy stays inside the card's scrollport on hover and keyboard focus.
    const SCROLLPORT_EDGE = 0.5;
    await page.evaluate(() => globalThis.scrollFixture.mountCardFact());
    const cardFact = page.locator('#overlay .card .fact-detail');
    const cardCopy = cardFact.locator('[role="tooltip"]');
    /** @param {string} message */
    const assertCopyInScrollport = async (message) => {
      const copyBox = await cardCopy.boundingBox();
      const port = await page.evaluate(() => {
        const card = document.querySelector('#overlay .card');
        if (!card) {
          throw new Error('The overlay has no card');
        }
        const left = card.getBoundingClientRect().left + card.clientLeft;
        return { left, right: left + card.clientWidth };
      });
      assert.ok(copyBox, `${message}: the copy has a box`);
      assert.ok(
        copyBox.x >= port.left - SCROLLPORT_EDGE && copyBox.x + copyBox.width <= port.right + SCROLLPORT_EDGE,
        `${message}: ${JSON.stringify({ copy: copyBox, scrollport: port })}`,
      );
    };
    await cardFact.hover();
    assert.equal(await cardCopy.isVisible(), true, 'card-host hover exposes the copy');
    await assertCopyInScrollport('card-host hover keeps the copy in the scrollport');
    await page.mouse.move(0, 0);
    // A fresh fact, never entered by pointer, so only the focus listener can place its copy.
    await page.evaluate(() => globalThis.scrollFixture.mountCardFact());
    await cardFact.focus();
    assert.equal(await cardCopy.isVisible(), true, 'card-host keyboard focus exposes the copy');
    await assertCopyInScrollport('card-host keyboard focus keeps the copy in the scrollport');
    // Resizing keeps focus on the fact, so the copy it shows is refitted to the new viewport.
    await resizeViewport({ width: 320, height: 480 });
    assert.equal(await cardFact.evaluate((owner) => owner === document.activeElement), true, 'resize keeps focus');
    assert.equal(await cardCopy.isVisible(), true, 'resize keeps the focused copy shown');
    await assertCopyInScrollport('resize with focus retained keeps the copy in the scrollport');
    await page.evaluate(() => {
      const overlay = document.querySelector('#overlay');
      if (!(overlay instanceof HTMLElement)) {
        throw new Error('The fixture page has no #overlay');
      }
      overlay.hidden = true;
    });
    await resizeViewport({ width: 800, height: 400 });
    const annex = page.locator('[data-target="worn:fixture_annex"]');
    assert.equal(await annex.locator('.inv-slot-label').textContent(), 'Fixture fixture_annex');
    await page.evaluate(() => {
      const { screen, inventory } = globalThis.scrollFixture;
      screen.selected = inventory.worn.fixture_annex;
      screen.update();
    });
    const annexHit = await annex.locator('.inv-item').evaluate((item) => {
      const box = item.getBoundingClientRect();
      const pane = item.closest('[data-pane="you"]');
      if (!pane) {
        throw new Error('The annex item is outside the "you" pane');
      }
      const port = pane.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      return {
        x,
        y,
        selected: item.classList.contains('selected'),
        inside: box.top >= port.top && box.bottom <= port.bottom,
        hit: item.contains(document.elementFromPoint(x, y)),
        scrolled: pane.scrollTop > 0,
      };
    });
    assert.ok(
      annexHit.selected && annexHit.inside && annexHit.hit && annexHit.scrolled,
      `new-slot selection scrolls into pointer reach: ${JSON.stringify(annexHit)}`,
    );
    await page.mouse.click(annexHit.x, annexHit.y);
    assert.ok(
      ((await page.locator('[data-pane="details"]').textContent()) ?? '').includes('Fixture fixture_annex'),
      'new-slot details use its authored label',
    );
    const holderName = await page.evaluate(() => globalThis.scrollFixture.selectFilledHolder());
    const holderDetails = (await page.locator('[data-pane="details"]').textContent()) ?? '';
    assert.ok(
      holderName.includes('scroll pill') &&
        holderDetails.includes(holderName) &&
        holderDetails.includes('3 scroll tablets'),
      `a filled holder's details name its contents and count them in their form: ${holderDetails}`,
    );
    await page.evaluate(() => globalThis.scrollFixture.dropFilledHolder());
    await page.locator('#inventory [data-pane="you"] .inv-item').first().click();
    // Edges on one grid line can differ by float rounding (Firefox: 1.5e-5 px), so adjacency allows half a pixel.
    const EDGE = 0.5;
    const selectedDetailLayout = await page.evaluate((edge) => {
      const body = document.querySelector('#inventory .inv-body[data-tab-panel="items"]');
      const you = body?.querySelector('[data-pane="you"]');
      const details = body?.querySelector('[data-pane="details"]');
      const around = body?.querySelector('[data-pane="around"]');
      const selected = body?.querySelector('.inv-item.selected');
      if (!(you && details && around && selected)) {
        throw new Error('Selected item details or one of the inventory columns is missing');
      }
      const youBox = you.getBoundingClientRect();
      const detailsBox = details.getBoundingClientRect();
      const aroundBox = around.getBoundingClientRect();
      return {
        between: youBox.right <= detailsBox.left + edge && detailsBox.right <= aroundBox.left + edge,
        sideBySide: Math.abs(youBox.top - detailsBox.top) <= 1 && Math.abs(detailsBox.top - aroundBox.top) <= 1,
        boxes: {
          you: { left: youBox.left, right: youBox.right },
          details: { left: detailsBox.left, right: detailsBox.right },
          around: { left: aroundBox.left, right: aroundBox.right },
        },
        detailsUid: details.getAttribute('data-selected-uid'),
        selectedUid: selected.getAttribute('data-uid'),
      };
    }, EDGE);
    assert.equal(
      selectedDetailLayout.sideBySide,
      true,
      `the 800px viewport stays above the stacked layout: ${JSON.stringify(selectedDetailLayout)}`,
    );
    assert.equal(
      selectedDetailLayout.between,
      true,
      `details sit between the two item locations: ${JSON.stringify(selectedDetailLayout)}`,
    );
    assert.equal(selectedDetailLayout.detailsUid, selectedDetailLayout.selectedUid, 'details show the selected item');
    const splitAtOpen = await page.evaluate((edge) => {
      const body = document.querySelector('#inventory .inv-body[data-tab-panel="items"]');
      const splitter = body?.querySelector('[data-inventory-splitter]');
      const you = body?.querySelector('[data-pane="you"]');
      const details = body?.querySelector('[data-pane="details"]');
      const around = body?.querySelector('[data-pane="around"]');
      if (!(body && splitter instanceof HTMLElement && you && details instanceof HTMLElement && around)) {
        throw new Error('Items pane divider or columns are missing');
      }
      const dividerBox = splitter.getBoundingClientRect();
      const youBox = you.getBoundingClientRect();
      const detailsBox = details.getBoundingClientRect();
      const availableWidth = body.clientWidth - splitter.offsetWidth - details.offsetWidth;
      const tracks = getComputedStyle(body).gridTemplateColumns.trim().split(' ').map(Number.parseFloat);
      return {
        ratio: Number(splitter.getAttribute('aria-valuenow')),
        actualRatio: (100 * youBox.width) / availableWidth,
        availableWidth,
        dividerBetweenColumns: youBox.right <= dividerBox.left + edge && dividerBox.right <= detailsBox.left + edge,
        aroundWidth: around.getBoundingClientRect().width,
        aroundColumnWidth: tracks[3],
      };
    }, EDGE);
    assert.ok(
      Math.abs(splitAtOpen.ratio - Math.round(splitAtOpen.actualRatio)) <= 1,
      `splitter state matches the CSS allocation: ${JSON.stringify(splitAtOpen)}`,
    );
    assert.equal(
      splitAtOpen.dividerBetweenColumns,
      true,
      `divider stays between columns: ${JSON.stringify(splitAtOpen)}`,
    );
    const { aroundColumnWidth } = splitAtOpen;
    assert.ok(
      aroundColumnWidth !== undefined,
      `the items body has an Around you track: ${JSON.stringify(splitAtOpen)}`,
    );
    assert.ok(
      Math.abs(splitAtOpen.aroundWidth - aroundColumnWidth) <= 1,
      `Around you fills its column: ${JSON.stringify(splitAtOpen)}`,
    );
    /** @param {number} fraction */
    const dragSplitter = async (fraction) => {
      const geometry = await page.evaluate(() => {
        const body = document.querySelector('#inventory .inv-body[data-tab-panel="items"]');
        const splitter = body?.querySelector('[data-inventory-splitter]');
        if (!(body && splitter instanceof HTMLElement)) {
          throw new Error('Items pane divider is missing');
        }
        const details = body.querySelector('[data-pane="details"]');
        if (!(details instanceof HTMLElement)) {
          throw new Error('Items details pane is missing');
        }
        const dividerBox = splitter.getBoundingClientRect();
        const availableWidth = body.clientWidth - splitter.offsetWidth - details.offsetWidth;
        return {
          divider: dividerBox.toJSON(),
          ratio: Number(splitter.getAttribute('aria-valuenow')) / 100,
          availableWidth,
        };
      });
      const y = geometry.divider.y + geometry.divider.height / 2;
      const startX = geometry.divider.x + geometry.divider.width / 2;
      await page.mouse.move(startX, y);
      await page.mouse.down();
      await page.mouse.move(startX + (fraction - geometry.ratio) * geometry.availableWidth, y);
      await page.mouse.up();
    };
    // The side panes' floors come from the CSS (their min-widths), never from literals here.
    const splitState = async () =>
      page.evaluate(() => {
        const body = document.querySelector('#inventory .inv-body[data-tab-panel="items"]');
        const splitter = body?.querySelector('[data-inventory-splitter]');
        const you = body?.querySelector('[data-pane="you"]');
        const details = body?.querySelector('[data-pane="details"]');
        const around = body?.querySelector('[data-pane="around"]');
        const inventory = document.querySelector('#inventory');
        if (
          !(body && splitter instanceof HTMLElement && you && details instanceof HTMLElement && around && inventory)
        ) {
          throw new Error('Items pane divider or columns are missing');
        }
        return {
          ratio: Number(splitter.getAttribute('aria-valuenow')),
          availableWidth: body.clientWidth - splitter.offsetWidth - details.offsetWidth,
          youMin: Number.parseFloat(getComputedStyle(you).minWidth),
          aroundMin: Number.parseFloat(getComputedStyle(around).minWidth),
          aroundWidth: around.getBoundingClientRect().width,
          youWidth: you.getBoundingClientRect().width,
          aroundRight: around.getBoundingClientRect().right,
          bodyRight: body.getBoundingClientRect().left + body.clientLeft + body.clientWidth,
          gutter: Number.parseFloat(getComputedStyle(inventory).getPropertyValue('--inv-scrollbar-width')),
        };
      });
    // Resize handlers run with the next frame, so observe two frames, not an arbitrary delay.
    const nextFrames = async () =>
      page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const emptyAround = await page.evaluate(() => {
      const around = document.querySelector('#inventory [data-pane="around"]');
      const you = document.querySelector('#inventory [data-pane="you"]');
      const grid = around?.querySelector('.inv-grid');
      if (!around) {
        throw new Error('empty vicinity pane is missing');
      }
      if (!you) {
        throw new Error('player pane is missing');
      }
      if (!grid) {
        throw new Error('empty-feet drop target is missing');
      }
      const aroundBox = around.getBoundingClientRect();
      const youBox = you.getBoundingClientRect();
      const targetBox = grid.getBoundingClientRect();
      const cell = Number.parseFloat(getComputedStyle(grid).backgroundSize);
      const hit = document.elementFromPoint(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2);
      return {
        around: { width: aroundBox.width, height: aroundBox.height, right: aroundBox.right, bottom: aroundBox.bottom },
        viewport: { width: window.innerWidth, height: window.innerHeight },
        you: { width: youBox.width, height: youBox.height },
        target: { width: targetBox.width, height: targetBox.height },
        cell,
        cap: globalThis.scrollFixture.containerMaxWidthCells,
        targetIsHit: hit?.closest('.inv-grid') === grid,
      };
    });
    assert.ok(
      emptyAround.around.right <= emptyAround.viewport.width &&
        emptyAround.around.bottom <= emptyAround.viewport.height,
      `vicinity stays inside its viewport: ${JSON.stringify(emptyAround)}`,
    );
    assert.ok(
      emptyAround.target.width < emptyAround.around.width,
      `empty vicinity content shrink-wraps inside its pane: ${JSON.stringify(emptyAround)}`,
    );
    assert.ok(
      emptyAround.target.height < emptyAround.around.height,
      `empty-feet target stays compact in the full-height Around pane: ${JSON.stringify(emptyAround)}`,
    );
    assert.ok(
      emptyAround.target.width >= 2 * emptyAround.cell && emptyAround.target.height >= 2 * emptyAround.cell,
      `feet target remains a usable two-cell hit area: ${JSON.stringify(emptyAround)}`,
    );
    assert.ok(emptyAround.targetIsHit, 'the visible empty-feet target receives a centre pointer hit');
    await dragSplitter(1);
    const vicinityAtFloor = await splitState();
    assert.ok(
      vicinityAtFloor.aroundMin > 0 && Math.abs(vicinityAtFloor.aroundWidth - vicinityAtFloor.aroundMin) <= 1,
      `the right clamp leaves the vicinity at its CSS floor: ${JSON.stringify(vicinityAtFloor)}`,
    );
    process.stdout.write(`Chromium: stable scroll gutter ${vicinityAtFloor.gutter}px\n`);
    // With overlay scrollbars both gutters are 0, and the cap-wide check below would pass vacuously.
    assert.ok(
      vicinityAtFloor.gutter > 0,
      `Chromium has classic scrollbars (launched without --hide-scrollbars), so the cap-wide rack meets the pane's scroll gutter: ${JSON.stringify(vicinityAtFloor)}`,
    );
    await page.evaluate(() => globalThis.scrollFixture.addCapRack());
    const capWideRack = await page.evaluate(() => {
      const around = document.querySelector('#inventory [data-pane="around"]');
      const rack = document.querySelector('#inventory .inv-pile[data-entity-uid]');
      const grid = rack?.querySelector('.inv-grid');
      const item = grid?.querySelector('.inv-item');
      if (!(around && rack && grid && item)) {
        throw new Error('cap-width rack fixture is missing');
      }
      const pane = around.getBoundingClientRect();
      const cell = Number.parseFloat(getComputedStyle(grid).backgroundSize);
      item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const itemBox = item.getBoundingClientRect();
      const hit = document.elementFromPoint(itemBox.x + itemBox.width / 2, itemBox.y + itemBox.height / 2);
      return {
        pane: { left: pane.left, right: pane.right, top: pane.top, bottom: pane.bottom },
        viewport: { width: window.innerWidth, height: window.innerHeight },
        sectionWidth: rack.getBoundingClientRect().width,
        gridWidth: grid.getBoundingClientRect().width,
        clientWidth: around.clientWidth,
        scrollWidth: around.scrollWidth,
        scrollLeft: around.scrollLeft,
        itemLeft: itemBox.x - grid.getBoundingClientRect().x,
        itemRect: { x: itemBox.x, y: itemBox.y, width: itemBox.width, height: itemBox.height },
        cell,
        cap: globalThis.scrollFixture.containerMaxWidthCells,
        itemHit: hit?.closest('.inv-item') === item,
      };
    });
    assert.ok(
      capWideRack.pane.left >= 0 &&
        capWideRack.pane.right <= capWideRack.viewport.width &&
        capWideRack.pane.top >= 0 &&
        capWideRack.pane.bottom <= capWideRack.viewport.height,
      `cap-wide vicinity stays inside its viewport: ${JSON.stringify(capWideRack)}`,
    );
    const { cap } = capWideRack;
    assert.ok(cap !== undefined, 'the fixture tuning caps container width');
    assert.ok(
      capWideRack.gridWidth <= cap * capWideRack.cell + 1,
      `cap-wide rack grid stays within the content cap: ${JSON.stringify(capWideRack)}`,
    );
    assert.ok(
      capWideRack.scrollWidth <= capWideRack.clientWidth,
      `cap-wide rack needs no horizontal scrolling: ${JSON.stringify(capWideRack)}`,
    );
    assert.equal(
      Math.floor(capWideRack.itemLeft / capWideRack.cell),
      cap - 1,
      'fixture item occupies the rack’s last column',
    );
    assert.equal(capWideRack.scrollLeft, 0, 'revealing the item does not scroll the pane sideways');
    assert.ok(capWideRack.itemHit, `last-column item is pointer-accessible: ${JSON.stringify(capWideRack.itemRect)}`);
    // Grid names in this browser's UI font at the base tuning, in boxes that copy the rendered rack token, so they keep
    // its classes. Each line but the last runs until the next glyph would cross the border, nothing shows
    // past the border, and the cell shows at least the start validate predicts. Scroll sizes are read along the lines
    // only: across them, Firefox counts a font's content area as overflow where it is taller than the line height, so
    // the lines' own box is compared with the item's content box instead.
    const nameFit = await page.evaluate((edge) => {
      const token = document.querySelector(`#inventory [data-uid="${globalThis.scrollFixture.capTokenUid}"]`);
      const grid = token?.closest('.inv-grid');
      if (!(token instanceof HTMLElement && grid)) {
        throw new Error('cap-rack token or its grid is missing');
      }
      const cell = Number.parseFloat(getComputedStyle(grid).backgroundSize);
      const tokenBox = token.getBoundingClientRect();
      /**
       * @param {string} name
       * @param {number} w
       * @param {number} h
       */
      const place = (name, w, h) => {
        const node = token.cloneNode(false);
        if (!(node instanceof HTMLElement)) {
          throw new Error('A cloned rack token is not an element');
        }
        node.removeAttribute('data-uid');
        node.classList.remove('selected');
        node.classList.toggle('inv-item-tall', h > w);
        node.style.width = `${w * cell - (cell - tokenBox.width)}px`;
        node.style.height = `${h * cell - (cell - tokenBox.height)}px`;
        const span = document.createElement('span');
        span.className = 'inv-item-name';
        span.textContent = name;
        node.append(span);
        grid.append(node);
        return { node, span };
      };
      /** @param {HTMLElement} node */
      const contentBox = (node) => {
        const style = getComputedStyle(node);
        /** @param {'Left' | 'Right' | 'Top' | 'Bottom'} side */
        const inset = (side) =>
          Number.parseFloat(style[/** @type {const} */ (`border${side}Width`)]) +
          Number.parseFloat(style[/** @type {const} */ (`padding${side}`)]);
        const box = node.getBoundingClientRect();
        return {
          left: box.left + inset('Left'),
          right: box.right - inset('Right'),
          top: box.top + inset('Top'),
          bottom: box.bottom - inset('Bottom'),
        };
      };
      // The centres of a name's glyphs, grouped into the rendered lines by where they sit across the lines.
      /**
       * @param {HTMLElement} span
       * @param {string} name
       * @param {boolean} tall
       */
      const renderedLines = (span, name, tall) => {
        const lineHeight = Number.parseFloat(getComputedStyle(span).lineHeight);
        const text = span.firstChild;
        if (!text) {
          throw new Error('A placed grid name has no text');
        }
        /** @type {{ across: number; glyphs: { index: number; x: number; y: number }[] }[]} */
        const lines = [];
        for (const index of name.split('').keys()) {
          if (name[index] === ' ') {
            continue;
          }
          const range = document.createRange();
          range.setStart(text, index);
          range.setEnd(text, index + 1);
          const rect = range.getBoundingClientRect();
          const glyph = { index, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
          const across = tall ? glyph.x : glyph.y;
          const line = lines.at(-1);
          if (line && Math.abs(across - line.across) < lineHeight / 2) {
            line.glyphs.push(glyph);
          } else {
            lines.push({ across, glyphs: [glyph] });
          }
        }
        return lines;
      };
      /**
       * The inline size of a run set unbroken in the name's font.
       * @param {HTMLElement} span
       * @param {string} run
       * @param {boolean} tall
       */
      const runSize = (span, run, tall) => {
        const probe = document.createElement('span');
        probe.style.cssText = 'position: absolute; white-space: pre; visibility: hidden';
        probe.textContent = run;
        span.append(probe);
        const rect = probe.getBoundingClientRect();
        probe.remove();
        return tall ? rect.height : rect.width;
      };
      /** @param {(typeof globalThis.scrollFixture.gridNames)[number]} gridName */
      const check = ({ name, w, h, visible }) => {
        const tall = h > w;
        const { node, span } = place(name, w, h);
        const inner = contentBox(node);
        const clip = span.getBoundingClientRect();
        const lines = renderedLines(span, name, tall);
        const inlineSize = tall ? inner.bottom - inner.top : inner.right - inner.left;
        /** @type {string[]} */
        const problems = [];
        // A line breaks only where its text and the next line's first glyph, set unbroken, overrun the border.
        const runs = lines.slice(1).map(({ glyphs }, at) => {
          const first = lines[at]?.glyphs[0];
          const [next] = glyphs;
          if (!(first && next)) {
            throw new Error('A rendered line has no glyphs');
          }
          return name.slice(first.index, next.index + 1);
        });
        for (const run of runs.filter((text) => runSize(span, text, tall) <= inlineSize - edge)) {
          problems.push(`breaks before filling "${run}"`);
        }
        const shown = lines
          .flatMap(({ glyphs }) => glyphs)
          .filter(({ x, y }) => x > clip.left && x < clip.right && y > clip.top && y < clip.bottom).length;
        if (shown < visible.replaceAll(' ', '').length) {
          problems.push(`shows ${shown} glyphs, validate predicts "${visible}"`);
        }
        if (tall ? span.scrollHeight > span.clientHeight : span.scrollWidth > span.clientWidth) {
          problems.push('a line overflows');
        }
        if (
          clip.left < inner.left - edge ||
          clip.right > inner.right + edge ||
          clip.top < inner.top - edge ||
          clip.bottom > inner.bottom + edge
        ) {
          problems.push('shows past the border');
        }
        node.remove();
        return {
          label: `${name} [${w}×${h}]`,
          problems,
          runs: runs.length,
          clipped: shown < name.replaceAll(' ', '').length,
        };
      };
      const results = globalThis.scrollFixture.gridNames.map(check);
      return {
        failures: results
          .filter(({ problems }) => problems.length > 0)
          .map(({ label, problems }) => `${label}: ${problems.join('; ')}`),
        filledLines: results.reduce((sum, { runs }) => sum + runs, 0),
        clippedNames: results.filter(({ clipped }) => clipped).length,
      };
    }, EDGE);
    assert.deepEqual(nameFit.failures, [], 'every grid name fills its lines to the border and stays inside it');
    assert.ok(nameFit.filledLines > 0 && nameFit.clippedNames > 0, `names wrap and clip: ${JSON.stringify(nameFit)}`);
    // At 1280px the two clamps and the midpoint are far apart, so a cap on either side shows.
    await resizeViewport({ width: 1280, height: 400 });
    await dragSplitter(0);
    const splitAtLeftClamp = await splitState();
    assert.ok(
      Math.abs(
        splitAtLeftClamp.ratio - Math.round((100 * splitAtLeftClamp.youMin) / splitAtLeftClamp.availableWidth),
      ) <= 1,
      `left drag stops at the player pane's floor: ${JSON.stringify(splitAtLeftClamp)}`,
    );
    await dragSplitter(1);
    const splitAtRightClamp = await splitState();
    assert.ok(
      Math.abs(
        splitAtRightClamp.ratio -
          Math.round(100 * (1 - splitAtRightClamp.aroundMin / splitAtRightClamp.availableWidth)),
      ) <= 1,
      `right drag stops at the vicinity's floor: ${JSON.stringify(splitAtRightClamp)}`,
    );
    // The chosen split is a preference: a narrower window clamps only what it applies, and widening restores it.
    await resizeViewport({ width: 800, height: 400 });
    await nextFrames();
    const narrowedSplit = await splitState();
    assert.ok(
      narrowedSplit.ratio < splitAtRightClamp.ratio - 1 &&
        Math.abs(
          narrowedSplit.ratio - Math.round(100 * (1 - narrowedSplit.aroundMin / narrowedSplit.availableWidth)),
        ) <= 1,
      `a narrower window applies its own clamp: ${JSON.stringify({ splitAtRightClamp, narrowedSplit })}`,
    );
    await resizeViewport({ width: 1280, height: 400 });
    await nextFrames();
    const restoredSplit = await splitState();
    assert.ok(
      Math.abs(restoredSplit.ratio - splitAtRightClamp.ratio) <= 1,
      `widening the window restores the chosen split: ${JSON.stringify({ splitAtRightClamp, restoredSplit })}`,
    );
    // A clamp can land a sub-pixel past a floor, depending on how the details width rounds. Five consecutive widths
    // cover every rounding residue of a 20% details column; past either clamp, the split must hold and fill the body.
    for (let width = 1280; width < 1285; width++) {
      await resizeViewport({ width, height: 400 });
      for (const pastClamp of [-0.2, 1.2]) {
        await dragSplitter(pastClamp);
        await nextFrames();
        const held = await splitState();
        assert.ok(
          Math.abs((100 * held.youWidth) / held.availableWidth - held.ratio) <= 1 &&
            held.aroundRight >= held.bodyRight - 1,
          `a drag past the clamp holds there and the columns fill the body: ${JSON.stringify({ width, pastClamp, held })}`,
        );
      }
    }
    await resizeViewport({ width: 1280, height: 400 });
    await dragSplitter(0.5);
    const middleSplit = await splitState();
    assert.ok(Math.abs(middleSplit.ratio - 50) <= 1, `divider returns to half: ${JSON.stringify(middleSplit)}`);
    await page.evaluate(() => globalThis.scrollFixture.populatePiles());
    const capContainerLayout = async () =>
      page.evaluate(() => {
        const rack = document.querySelector('#inventory .inv-pile[data-entity-uid]');
        const section = rack?.closest('[data-around-section="container"]');
        const grid = rack?.querySelector('.inv-grid');
        const around = document.querySelector('#inventory [data-pane="around"]');
        if (!(rack && section && grid && around)) {
          throw new Error('cap-width container layout is missing');
        }
        const sectionTop = section.getBoundingClientRect().top;
        const rowSections = [...around.querySelectorAll('[data-around-section]')].filter(
          (candidate) => Math.abs(candidate.getBoundingClientRect().top - sectionTop) < 1,
        ).length;
        const cell = Number.parseFloat(getComputedStyle(grid).backgroundSize);
        return {
          rowSections,
          aroundWidth: around.getBoundingClientRect().width,
          sections: [...around.querySelectorAll('[data-around-section]')].map((candidate) => {
            const box = candidate.getBoundingClientRect();
            return {
              label: candidate.querySelector('.inv-pile-label')?.textContent,
              x: box.x,
              y: box.y,
              width: box.width,
            };
          }),
          gridWidth: grid.getBoundingClientRect().width,
          cap: globalThis.scrollFixture.containerMaxWidthCells,
          cell,
          scrollWidth: around.scrollWidth,
          clientWidth: around.clientWidth,
        };
      });
    const balancedCapContainer = await capContainerLayout();
    const aroundLayout = async () =>
      page.evaluate(() => {
        const around = document.querySelector('#inventory [data-pane="around"]');
        const sections = [...document.querySelectorAll('#inventory [data-pane="around"] [data-around-section]')];
        const floor = document.querySelector('#inventory .inv-grid-packed');
        if (!(around && floor && sections.length > 0)) {
          throw new Error('responsive vicinity sections are missing');
        }
        const aroundBox = around.getBoundingClientRect();
        const sectionBoxes = sections.map((section) => section.getBoundingClientRect());
        const firstTop = Math.min(...sectionBoxes.map((box) => box.top));
        return {
          firstRow: sectionBoxes.filter((box) => Math.abs(box.top - firstTop) < 1).length,
          overflow: sectionBoxes.some((box) => box.left < aroundBox.left || box.right > aroundBox.right),
          floorWidth: floor.getBoundingClientRect().width,
          floorColumns: getComputedStyle(floor).gridTemplateColumns.trim().split(' ').length,
          pileState: JSON.stringify(globalThis.scrollFixture.inventory.snapshotState().piles),
        };
      });
    const balancedLayout = await aroundLayout();
    await dragSplitter(0);
    const wideLayout = await aroundLayout();
    const wideCapContainer = await capContainerLayout();
    assert.ok(
      wideCapContainer.rowSections > balancedCapContainer.rowSections,
      `widening Around you lets the capped container share a row: ${JSON.stringify({ balancedCapContainer, wideCapContainer })}`,
    );
    for (const [split, layout] of Object.entries({ balanced: balancedCapContainer, wide: wideCapContainer })) {
      assert.ok(layout.cap !== undefined, `${split} container layout reads the fixture cap`);
      assert.ok(
        layout.gridWidth <= layout.cap * layout.cell + 1,
        `${split} container grid stays within the cap: ${JSON.stringify(layout)}`,
      );
      assert.ok(
        layout.scrollWidth <= layout.clientWidth,
        `${split} shared container fits without horizontal scrolling: ${JSON.stringify(layout)}`,
      );
    }
    assert.ok(
      wideLayout.firstRow > balancedLayout.firstRow,
      `wider Around you fits another section: ${JSON.stringify({ balancedLayout, wideLayout })}`,
    );
    assert.equal(wideLayout.overflow, false, `Around-you sections stay in their column: ${JSON.stringify(wideLayout)}`);
    assert.equal(
      wideLayout.pileState,
      balancedLayout.pileState,
      'responsive floor packing leaves saved pile positions unchanged',
    );
    await resizeViewport({ width: 800, height: 540 });
    await nextFrames();
    await dragSplitter(1);
    await page.evaluate(() => globalThis.scrollFixture.populateFloorWrapPiles());
    const floorWrapLayout = await page.evaluate(() => {
      const around = document.querySelector('#inventory [data-pane="around"]');
      const grids = globalThis.scrollFixture.floorWrapTargets.map((pos) => {
        const grid = document.querySelector(`#inventory [data-target="pile:${pos.join(',')}"]`);
        if (!(grid instanceof HTMLElement)) {
          throw new Error('floor-wrap fixture grids are missing');
        }
        return grid;
      });
      if (!around) {
        throw new Error('floor-wrap fixture grids are missing');
      }
      const sections = grids.map((grid) => {
        const section = grid.closest('[data-around-section="floor"]');
        if (!section) {
          throw new Error('floor-wrap fixture sections are missing');
        }
        return section;
      });
      const cellWidths = grids.map((grid) =>
        getComputedStyle(grid).gridTemplateColumns.trim().split(' ').map(Number.parseFloat),
      );
      const [firstGrid, secondGrid] = grids.map((grid) => grid.getBoundingClientRect());
      const [firstSection, secondSection] = sections.map((section) => section.getBoundingClientRect());
      if (!(firstGrid && secondGrid && firstSection && secondSection)) {
        throw new Error('floor-wrap fixture needs two grids');
      }
      const gap = Number.parseFloat(getComputedStyle(around).gap);
      return {
        targets: grids.map((grid) => grid.dataset.target),
        cellWidths,
        cells: grids.map((grid) => Number.parseFloat(getComputedStyle(grid).backgroundSize)),
        wraps: secondSection.top >= firstSection.bottom,
        exceedsRow: firstGrid.width + gap + secondGrid.width > around.clientWidth,
      };
    });
    assert.ok(floorWrapLayout.exceedsRow, `fixture grids exceed their shared row: ${JSON.stringify(floorWrapLayout)}`);
    assert.equal(
      floorWrapLayout.wraps,
      true,
      `the second floor grid starts on a new row: ${JSON.stringify(floorWrapLayout)}`,
    );
    for (const [index, tracks] of floorWrapLayout.cellWidths.entries()) {
      const cell = floorWrapLayout.cells[index];
      assert.ok(
        cell !== undefined && tracks.every((width) => Math.abs(width - cell) <= 1),
        `floor grid cells keep their width: ${JSON.stringify(floorWrapLayout)}`,
      );
    }
    if (process.argv[4]) {
      await page.locator(`#inventory [data-target="${floorWrapLayout.targets[0]}"]`).scrollIntoViewIfNeeded();
      await page.locator('#inventory [data-pane="around"]').screenshot({ path: process.argv[4] });
    }
    await resizeViewport({ width: 960, height: 540 });
    const fittedAround = await page.locator('#inventory [data-pane="around"]').boundingBox();
    assert.ok(
      fittedAround && fittedAround.x + fittedAround.width <= 960 && fittedAround.y + fittedAround.height <= 540,
      `vicinity stays within the fitted screen: ${JSON.stringify(fittedAround)}`,
    );
    await resizeViewport({ width: 480, height: 400 });
    const narrowLayout = await page.evaluate(() => {
      const body = document.querySelector('#inventory .inv-body[data-tab-panel="items"]');
      const you = body?.querySelector('[data-pane="you"]');
      const details = body?.querySelector('[data-pane="details"]');
      const around = body?.querySelector('[data-pane="around"]');
      if (!(body && you && details && around)) {
        throw new Error('Narrow inventory columns are missing');
      }
      const youBox = you.getBoundingClientRect();
      const detailsBox = details.getBoundingClientRect();
      const aroundBox = around.getBoundingClientRect();
      const actions = [...details.querySelectorAll('.inv-option')];
      const actionsFit = actions.every((action) => {
        const bounds = action.getBoundingClientRect();
        return bounds.left >= detailsBox.left && bounds.right <= detailsBox.right;
      });
      return {
        noHorizontalOverflow: body.scrollWidth <= body.clientWidth,
        stacked: youBox.bottom <= detailsBox.top && detailsBox.bottom <= aroundBox.top,
        actionCount: actions.length,
        actionsFit,
      };
    });
    assert.equal(
      narrowLayout.noHorizontalOverflow,
      true,
      `narrow inventory does not hide columns: ${JSON.stringify(narrowLayout)}`,
    );
    assert.equal(
      narrowLayout.stacked,
      true,
      `narrow inventory stacks its scrollable columns: ${JSON.stringify(narrowLayout)}`,
    );
    assert.ok(narrowLayout.actionCount > 0, `the details panel exposes an action: ${JSON.stringify(narrowLayout)}`);
    assert.equal(
      narrowLayout.actionsFit,
      true,
      `narrow detail actions stay inside their panel: ${JSON.stringify(narrowLayout)}`,
    );
    await resizeViewport({ width: 1280, height: 480 });
    await page.evaluate(() => globalThis.scrollFixture.populatePiles());
    const failures = [];
    let activeTab;
    // The character's practice accumulates as products of tuning numbers, so the panel must round it.
    await page.locator('#inventory .inv-tab[data-tab="skills"]').click();
    activeTab = 'skills';
    const skillFact = page.locator('#inventory .inv-skill .fact-detail').first();
    await skillFact.focus();
    const skillTooltip = skillFact.locator('[role="tooltip"]');
    assert.equal(await skillTooltip.isVisible(), true, 'skill effect detail is visible on keyboard focus');
    assert.equal(await skillTooltip.textContent(), 'Fixture handling effect.');
    await skillFact.evaluate((label) => label.blur());
    const practiceLine = await page.locator('#inventory .inv-skill-practice').first().textContent();
    assert.equal(
      practiceLine?.includes((2.5 * 0.46).toFixed(1)),
      true,
      `skills panel rounds accumulated practice: ${practiceLine}`,
    );
    assert.equal(/\.\d{2,}/.test(practiceLine ?? ''), false, `skills panel hides float noise: ${practiceLine}`);
    for (const { tab, selector } of [
      { tab: 'skills', selector: '#inventory [data-pane="body"]' },
      { tab: 'items', selector: '#inventory [data-pane="you"]' },
      { tab: 'items', selector: '#inventory [data-pane="around"]' },
      { tab: 'items', selector: '#inventory .inv-details' },
    ]) {
      if (activeTab !== tab) {
        await page.locator(`#inventory .inv-tab[data-tab="${tab}"]`).click();
        activeTab = tab;
      }
      const size = await page
        .locator(selector)
        .evaluate((pane) => ({ height: pane.clientHeight, scroll: pane.scrollHeight }));
      assert.ok(
        size.height > 0 && size.scroll > size.height,
        `${selector} actually overflows: ${JSON.stringify(size)}`,
      );
      // Unlocked native wheel is the pristine positive control; locked dispatch reproduces the gap.
      for (const locked of [false, true]) {
        const box = await page.locator(selector).boundingBox();
        assert.ok(box);
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        await page.evaluate(
          (trial) => {
            const { input } = globalThis.scrollFixture;
            globalThis.scrollFixture.resetWheels();
            input.setPointerModeForTest(trial.locked);
            const pane = document.querySelector(trial.selector);
            if (!pane) {
              throw new Error(`No ${trial.selector} pane is on the page`);
            }
            pane.scrollTop = 0;
            globalThis.scrollFixture.menu.update();
          },
          { selector, locked },
        );
        if (locked) {
          const cursor = await page.evaluate(() => {
            const { input } = globalThis.scrollFixture;
            return { x: input.cursorX, y: input.cursorY };
          });
          await page.evaluate(dispatchMenuPointerMove, {
            canvasSelector: '#view',
            movementX: x - cursor.x,
            movementY: y - cursor.y,
          });
          await page.evaluate(() => globalThis.scrollFixture.menu.update());
          await page.evaluate(() =>
            globalThis.scrollFixture.target.dispatchEvent(
              new WheelEvent('wheel', {
                deltaY: 3,
                deltaMode: 1,
                bubbles: true,
                cancelable: true,
              }),
            ),
          );
        } else {
          await page.mouse.move(x, y);
          await page.mouse.wheel(0, 48);
          // Observe two frames, not an arbitrary delay, so native scrolling has been submitted.
          await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        }
        const observed = await page.locator(selector).evaluate((pane) => ({
          top: pane.scrollTop,
          pageY: window.scrollY,
          gameplayWheels: globalThis.scrollFixture.gameplayWheels,
        }));
        await page.evaluate(() => globalThis.scrollFixture.redraw());
        const afterRedraw = await page.locator(selector).evaluate((pane) => pane.scrollTop);
        const result = { engine, selector, locked, ...size, ...observed, afterRedraw };
        process.stdout.write(`${JSON.stringify(result)}\n`);
        if (
          !(observed.top > 0 && observed.pageY === 0 && observed.gameplayWheels === 0 && afterRedraw === observed.top)
        ) {
          failures.push(result);
        }
      }
    }
    const selectedPane = page.locator('#inventory [data-pane="you"]');
    const scrolledAway = await selectedPane.evaluate((pane) => {
      pane.scrollTop = pane.scrollHeight;
      const { selected } = globalThis.scrollFixture.screen;
      if (!selected) {
        throw new Error('The scroll fixture has no selected row');
      }
      const selectedUid = String(selected.uid);
      const row = [...pane.querySelectorAll('.inv-item[data-uid]')].find(
        (candidate) => candidate.getAttribute('data-uid') === selectedUid,
      );
      if (!row) {
        throw new Error('The selected row is not in the "you" pane');
      }
      const rowBox = row.getBoundingClientRect();
      const paneBox = pane.getBoundingClientRect();
      return {
        scrollTop: pane.scrollTop,
        rowOutsidePane: rowBox.bottom <= paneBox.top || rowBox.top >= paneBox.bottom,
      };
    });
    assert.ok(
      scrolledAway.scrollTop > 0 && scrolledAway.rowOutsidePane,
      `selected row scrolled away: ${JSON.stringify(scrolledAway)}`,
    );
    await page.evaluate(() => globalThis.scrollFixture.redrawAfterNeedsChange());
    const selectionAfterNeedsRedraw = await selectedPane.evaluate((pane) => pane.scrollTop);
    assert.equal(
      selectionAfterNeedsRedraw,
      scrolledAway.scrollTop,
      'needs redraw must preserve the player-scrolled pane even while a row remains selected',
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(
      failures,
      [],
      'each pane scrolls without page/input-surface wheel leakage and survives #67 redraw',
    );

    // A HUD scale other than 1 changes the root size the UI is measured in, so a drag and the drawn cursor are right
    // only if their maths use rendered sizes. The target cell is far enough from the origin that a base-size cell
    // would round to a neighbour.
    await resizeViewport({ width: 1280, height: 900 });
    await page.locator('#inventory .inv-tab[data-tab="items"]').click();
    const baseRootSize = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    await page.evaluate(() => {
      globalThis.scrollFixture.input.setPointerModeForTest(false);
      globalThis.scrollFixture.menu.update();
      globalThis.scrollFixture.useUiTuning({ spacing: 0.75, hudScale: 1.25 });
    });
    await nextFrames();
    const scaled = await page.evaluate(() => {
      const item = document.querySelector(`#inventory [data-uid="${globalThis.scrollFixture.capTokenUid}"]`);
      const grid = item?.closest('.inv-grid');
      if (!(item && grid)) {
        throw new Error('cap-rack token or its grid is missing');
      }
      grid.scrollIntoView({ block: 'center', inline: 'nearest' });
      return {
        rootSize: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
        item: item.getBoundingClientRect().toJSON(),
        grid: grid.getBoundingClientRect().toJSON(),
      };
    });
    assert.ok(
      Math.abs(scaled.rootSize - 1.25 * baseRootSize) < 0.01,
      `the fixture HUD scale scales the root size: ${JSON.stringify({ baseRootSize, scaled })}`,
    );
    const cell = scaled.grid.width / RACK_GRID[0];
    const press = { x: scaled.item.x + scaled.item.width / 2, y: scaled.item.y + scaled.item.height / 2 };
    const grab = { x: Math.min(press.x - scaled.item.x, cell / 2), y: Math.min(press.y - scaled.item.y, cell / 2) };
    const dropCell = { x: 2, y: 4 };
    const pointer = { x: scaled.grid.x + (dropCell.x + 0.5) * cell, y: scaled.grid.y + (dropCell.y + 0.5) * cell };
    assert.ok(
      await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.inv-grid') !== null, pointer),
      `the drop point is on the visible rack grid: ${JSON.stringify({ scaled, pointer })}`,
    );
    await page.mouse.move(press.x, press.y);
    await page.mouse.down();
    await page.mouse.move(pointer.x, pointer.y, { steps: 8 });
    const ghost = await page
      .locator('#inventory-drag-root .inv-ghost')
      .evaluate((node) => node.getBoundingClientRect().toJSON());
    await page.mouse.up();
    assert.ok(
      ghost && Math.abs(ghost.x - (pointer.x - grab.x)) <= 0.5 && Math.abs(ghost.y - (pointer.y - grab.y)) <= 0.5,
      `the drag ghost's origin is the pointer less the grab offset: ${JSON.stringify({ ghost, pointer, grab })}`,
    );
    const drop = await page.evaluate(() => {
      const { dispatches, capTokenUid } = globalThis.scrollFixture;
      const move = dispatches.findLast(
        (payload) => payload.kind === 'inventory.move' && payload.itemUid === capTokenUid,
      );
      if (move?.kind !== 'inventory.move') {
        return;
      }
      const { target } = move;
      const at = 'at' in target ? target.at : undefined;
      return { kind: target.kind, at: at && { x: at.x, y: at.y } };
    });
    assert.deepEqual(drop, { kind: 'furniture', at: dropCell }, 'the drop lands in the cell under the pointer');
    const cursorStart = await page.evaluate(() => {
      const { input, menu } = globalThis.scrollFixture;
      input.setPointerModeForTest(true);
      menu.update();
      return { x: input.cursorX, y: input.cursorY };
    });
    await page.evaluate(dispatchMenuPointerMove, {
      canvasSelector: '#view',
      movementX: pointer.x - cursorStart.x,
      movementY: pointer.y - cursorStart.y,
    });
    const cursor = await page.evaluate(() => {
      const { input, menu } = globalThis.scrollFixture;
      menu.update();
      const drawn = document.querySelector('#game-cursor');
      if (!(drawn instanceof HTMLElement)) {
        throw new Error('The fixture page has no #game-cursor');
      }
      const box = drawn.getBoundingClientRect();
      return {
        cursorX: input.cursorX,
        cursorY: input.cursorY,
        tip: { x: box.left + (drawn.classList.contains('hand') ? 4 : 0), y: box.top },
        visible: box.width > 0 && !drawn.hidden,
      };
    });
    assert.ok(
      Math.abs(cursor.cursorX - pointer.x) <= 0.5 && Math.abs(cursor.cursorY - pointer.y) <= 0.5,
      `the menu cursor moved to the drop point: ${JSON.stringify({ cursor, pointer })}`,
    );
    assert.ok(
      cursor.visible &&
        Math.abs(cursor.tip.x - cursor.cursorX) <= 0.5 &&
        Math.abs(cursor.tip.y - cursor.cursorY) <= 0.5,
      `the drawn cursor sits at the menu cursor position: ${JSON.stringify(cursor)}`,
    );
    logPhase('render-free scroll contracts');
  }
  if (scenarioFlow === 'handling' || scenarioFlow === 'crafting' || scenarioFlow === 'locker') {
    await resizeViewport({ width: 1280, height: 720 });
    await page.addInitScript(() => {
      /** @type {Element | null} */
      let locked = null;
      Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => locked });
      Element.prototype.requestPointerLock = function () {
        locked = this;
        document.dispatchEvent(new Event('pointerlockchange'));
        return Promise.resolve();
      };
      document.exitPointerLock = () => {
        locked = null;
        document.dispatchEvent(new Event('pointerlockchange'));
      };
    });
    // Observes from the handle's publish, before play's first frame, so the counts cover the whole boot.
    await page.addInitScript(() => {
      /** @param {typeof globalThis.skellyPlayTest} handle */
      const observe = ({ worldLoading, screen, screenHooks }) => {
        globalThis.foregripFitTest = { dispatches: [], readyFlips: 0, closes: 0 };
        const observed = globalThis.foregripFitTest;
        const check = worldLoading.check.bind(worldLoading);
        worldLoading.check = (...args) => {
          const wasReady = worldLoading.ready;
          check(...args);
          if (!wasReady && worldLoading.ready) {
            observed.readyFlips += 1;
          }
        };
        const close = screen.close.bind(screen);
        screen.close = () => {
          observed.closes += 1;
          return close();
        };
        const dispatch = screenHooks.dispatch.bind(screenHooks);
        screenHooks.dispatch = (payload) => {
          observed.dispatches.push(payload);
          return dispatch(payload);
        };
      };
      Object.defineProperty(globalThis, 'skellyPlayTest', {
        configurable: true,
        set(handle) {
          Object.defineProperty(globalThis, 'skellyPlayTest', { configurable: true, writable: true, value: handle });
          observe(handle);
        },
      });
    });
  }
  if (scenarioFlow === 'handling') {
    await page.goto(
      browserStageUrl(
        'inventory-scroll',
        gameUrl(`http://127.0.0.1:${serverPort}`, {
          startMod: inlineStartMod('fixture.inventory-scroll.house', houseStart),
          harness: { 'play-test': 1 },
          hash: { debug: true, seed: 73, radius: 32 },
        }),
        // Only the isolated item still needs WebGL, not the world or attachment handling.
        'render-free',
      ),
    );
    await page.waitForFunction(() => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false', null, {
      timeout: 30_000,
    });
    await page.locator('#go').click();
    await waitForWorldLoaded(page);
    await page.waitForFunction(
      () => {
        const overlay = document.querySelector('#overlay');
        return globalThis.skellyPlayTest && overlay instanceof HTMLElement && overlay.hidden;
      },
      null,
      { timeout: 20_000 },
    );
    logPhase('render-free live game readiness');
    /** @param {string | Locator} selector */
    const moveMenuCursorTo = async (selector) => {
      const targetLocator = typeof selector === 'string' ? page.locator(selector) : selector;
      const bounds = await targetLocator.boundingBox();
      assert.ok(bounds, `visible target: ${selector}`);
      const target = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
      await page.mouse.move(target.x, target.y);
      const current = await page.evaluate(() => ({
        x: globalThis.skellyPlayTest.input.cursorX,
        y: globalThis.skellyPlayTest.input.cursorY,
      }));
      if (Math.abs(current.x - target.x) > 1 || Math.abs(current.y - target.y) > 1) {
        await page.evaluate(dispatchMenuPointerMove, {
          canvasSelector: '#view',
          movementX: target.x - current.x,
          movementY: target.y - current.y,
          centerClient: true,
          alsoDispatchMouseMove: true,
        });
      }
      return target;
    };
    /**
     * @param {string | Locator} selector
     * @param {Parameters<Page['mouse']['click']>[2]} [options]
     */
    const clickThroughMenuCursor = async (selector, options) => {
      const target = await moveMenuCursorTo(selector);
      await page.mouse.click(target.x, target.y, options);
    };
    /** @param {string} type */
    const spawn = async (type) => {
      await pressAction(page, 'debug.spawn-menu-toggle');
      await page.locator('#spawn input').fill(type);
      await page.keyboard.press('Enter');
      await page.waitForFunction(
        () => {
          const spawnMenu = document.querySelector('#spawn');
          return spawnMenu instanceof HTMLElement && spawnMenu.hidden;
        },
        null,
        { timeout: 5000 },
      );
      await page.waitForFunction(
        (itemType) =>
          [...globalThis.skellyPlayTest.session.inventory.items()].some(({ item }) => item.type === itemType),
        type,
        { timeout: 5000 },
      );
    };
    const recoveryType = await page.evaluate(
      async (module) => (await import(module)).RESULT,
      '/test/liquidCraftFixture.ts',
    );
    await spawn(recoveryType);
    await pressAction(page, 'ui.inventory-toggle');
    const sourceUid = await page.evaluate((type) => {
      const { session } = globalThis.skellyPlayTest;
      return [...session.inventory.items()].find(({ item }) => item.type === type)?.item.uid;
    }, recoveryType);
    assert.ok(Number.isSafeInteger(sourceUid), 'the owned take-apart fixture spawned');
    await clickThroughMenuCursor(`#inventory [data-uid="${sourceUid}"]`);
    for (const operation of ['disassemble', 'continue']) {
      const workButton = page.locator(`#inventory button[data-work-operation="${operation}"]`);
      await workButton.scrollIntoViewIfNeeded();
      await clickThroughMenuCursor(workButton);
      try {
        await page.waitForFunction(() => {
          const { job } = globalThis.skellyPlayTest.session.sim.actions;
          return job?.jobType === 'craft' && !job.stopped;
        });
      } catch (error) {
        const state = await page.evaluate(() => ({
          dispatches: globalThis.foregripFitTest.dispatches,
          job: globalThis.skellyPlayTest.session.sim.actions.job,
          details: document.querySelector('#inventory .inv-details')?.textContent,
        }));
        throw new Error(`Inventory work did not start: ${JSON.stringify(state)}`, { cause: error });
      }
      const startedWork = await page.evaluate(() => {
        const { session, screen } = globalThis.skellyPlayTest;
        const { job } = session.sim.actions;
        if (job?.jobType !== 'craft') {
          throw new Error('The inventory action started no craft job');
        }
        return { inventoryOpen: screen.isOpen, stopped: job.stopped, uid: job.workUid };
      });
      assert.equal(startedWork.stopped, false, 'the inventory action started work');
      assert.equal(startedWork.inventoryOpen, false, 'starting work yields inventory to progress');
      assert.equal(await page.locator('#inventory').isVisible(), false, 'inventory no longer obscures progress');
      await page.locator('#handling [role="progressbar"]').waitFor({ state: 'visible' });
      await pressAction(page, 'handling.stop');
      await page.waitForFunction(() => globalThis.skellyPlayTest.session.sim.actions.job?.stopped);
      await pressAction(page, 'ui.inventory-toggle');
      await clickThroughMenuCursor(`#inventory [data-uid="${startedWork.uid}"]`);
    }
    const cancelWorkButton = page.locator('#inventory button[data-work-operation="apart"]');
    await cancelWorkButton.scrollIntoViewIfNeeded();
    await clickThroughMenuCursor(cancelWorkButton);
    await page.waitForFunction(() => {
      const { inventory } = globalThis.skellyPlayTest.session;
      return !(inventory.hands.right || inventory.hands.left);
    });
    await pressAction(page, 'ui.inventory-toggle');
    logPhase('take-apart and Continue yield inventory to progress');
    // Which long gun certifies the foregrip is the gun authoring's call, so the flow asks the content.
    const gunType = await page.evaluate(() => {
      const { registry } = globalThis.skellyPlayTest.session.inventory;
      /** @param {string | undefined} id */
      const gunOf = (id) => (id === undefined ? undefined : registry.models.get(id)?.gun);
      const grip = gunOf(registry.items.get('foregrip')?.model)?.attachment?.id;
      return [...registry.items.values()].find(
        (def) =>
          def.firearm &&
          def.twoHanded &&
          grip !== undefined &&
          Object.values(gunOf(def.model)?.compatibility ?? {}).some((certified) => certified.includes(grip)),
      )?.id;
    });
    assert.ok(gunType, 'some long gun certifies the foregrip');
    await spawn('foregrip');
    await spawn(gunType);
    await pressAction(page, 'ui.inventory-toggle');
    await page.waitForFunction(() => {
      const inventory = document.querySelector('#inventory');
      return !(inventory instanceof HTMLElement && inventory.hidden);
    });
    const beforeFind = await page.evaluate(() =>
      JSON.stringify(globalThis.skellyPlayTest.session.inventory.snapshotState()),
    );
    await tapAction(page, 'inventory.find');
    const findField = page.locator('#inventory [data-inventory-find]');
    await findField.fill('fixture-filter-no-match');
    await pressAction(page, 'inventory.control-next');
    assert.equal(
      await page
        .locator('#inventory [data-put-target]')
        .first()
        .evaluate((node) => document.activeElement === node),
      true,
      'bound next control leaves a text field for the next visible control',
    );
    await pressAction(page, 'inventory.control-previous');
    assert.equal(await findField.evaluate((field) => document.activeElement === field), true);
    assert.equal(await findField.inputValue(), 'fixture-filter-no-match', 'focus navigation retains the query');
    await pressAction(page, 'inventory.control-activate');
    assert.equal(await findField.evaluate((field) => document.activeElement === field), false);
    assert.equal(
      await page.evaluate(() => JSON.stringify(globalThis.skellyPlayTest.session.inventory.snapshotState())),
      beforeFind,
      'focused query activation spends nothing',
    );
    await findField.focus();
    await findField.press('Enter');
    assert.equal(await findField.evaluate((field) => document.activeElement === field), false, 'Enter leaves find');
    assert.equal(
      await page.evaluate(() => JSON.stringify(globalThis.skellyPlayTest.session.inventory.snapshotState())),
      beforeFind,
      'Enter in find does not pocket an item',
    );
    const releaseClear = await holdAction(page, 'inventory.find');
    try {
      await page.waitForFunction(() => {
        const field = document.querySelector('#inventory [data-inventory-find]');
        return field instanceof HTMLInputElement && field.value === '';
      });
      assert.equal(
        await findField.evaluate((field) => document.activeElement === field),
        false,
        'hold clears without also focusing find',
      );
    } finally {
      await releaseClear();
    }
    /** @param {string} type */
    const uidFor = async (type) => {
      const uid = await page.evaluate(
        (itemType) =>
          [...globalThis.skellyPlayTest.session.inventory.items()].find(({ item }) => item.type === itemType)?.item.uid,
        type,
      );
      assert.ok(uid !== undefined, `the fixture carries a ${type}`);
      return uid;
    };
    const gripUid = await uidFor('foregrip');
    const rifleUid = await uidFor(gunType);
    assert.ok(Number.isSafeInteger(gripUid) && Number.isSafeInteger(rifleUid));
    await clickThroughMenuCursor(`#inventory [data-uid="${gripUid}"]`);
    await pressAction(page, 'inventory.best-pocket');
    await page.waitForFunction(
      (uid) => {
        const { inventory } = globalThis.skellyPlayTest.session;
        const grip = inventory.itemByUid(uid);
        return grip !== undefined && inventory.locate(grip)?.kind === 'pocket';
      },
      gripUid,
      { timeout: 10_000 },
    );
    await clickThroughMenuCursor(`#inventory [data-uid="${rifleUid}"]`);
    await tapAction(page, 'inventory.hands');
    await page.waitForFunction(
      (uid) => Object.values(globalThis.skellyPlayTest.session.inventory.hands).some((item) => item?.uid === uid),
      rifleUid,
      { timeout: 10_000 },
    );
    await clickThroughMenuCursor(`#inventory [data-uid="${rifleUid}"]`);
    logPhase('spawn and inventory handling');
    await page.evaluate(async (uid) => {
      const { ItemPictures } = await import('/@stage/@skelly/presentation/internal/render/itemPictures.ts');
      const { ModelLibrary } = await import('/@stage/@skelly/presentation/render');
      const { itemLook } = await import('/@stage/@skelly/presentation/internal/render/itemLook.ts');
      const { productAssets } = await import('/src/product/assets.ts');
      const { session, screenHooks } = globalThis.skellyPlayTest;
      if (screenHooks.pictures) {
        throw new Error('Live handling must remain render-free');
      }
      const { registry } = session.inventory;
      const item = session.inventory.itemByUid(uid);
      const look = item && itemLook(registry, item);
      if (!look) {
        throw new Error('Pixel fixture needs a declared model');
      }
      const ids = new Set([look.model, ...look.slots.map((slot) => slot.model).filter(Boolean)]);
      const models = new ModelLibrary(
        { ...registry, models: new Map([...registry.models].filter(([id]) => ids.has(id))) },
        (message) => {
          throw new Error(message);
        },
        { packAssets: productAssets.models },
        { modelLoadConcurrency: ids.size, modelFetchRetry: { retries: 0, backoffRealSeconds: 0 } },
      );
      const pictures = new ItemPictures(registry, models, 1);
      globalThis.foregripFitTest.pictures = pictures;
      screenHooks.pictures = pictures;
    }, rifleUid);
    await page.waitForFunction((uid) => {
      globalThis.skellyPlayTest.screen.update();
      return Boolean(document.querySelector(`#inventory [data-uid="${uid}"] .inv-item-picture`));
    }, rifleUid);
    const tilePicture = page.locator(`#inventory [data-uid="${rifleUid}"] .inv-item-picture`);
    await tilePicture.waitFor({ state: 'visible' });
    const picturePixels = await tilePicture.evaluate(async (/** @type {HTMLImageElement} */ image) => {
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d');
      if (!context) {
        throw new Error('The picture probe canvas has no 2D context');
      }
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let opaque = 0;
      const colors = new Set();
      for (let i = 0; i < pixels.length; i += 4) {
        if ((pixels[i + 3] ?? 0) > 0) {
          opaque += 1;
          colors.add(`${pixels[i]},${pixels[i + 1]},${pixels[i + 2]}`);
        }
      }
      return { opaque, colors: colors.size, total: canvas.width * canvas.height };
    });
    assert.ok(
      picturePixels.opaque > 0 && picturePixels.opaque < picturePixels.total,
      'tile still contains model pixels on transparency',
    );
    assert.ok(picturePixels.colors > 1, 'reference-lit model has surface detail rather than a flat placeholder');
    logPhase('isolated item picture pixels');

    // The item viewer shares the pictures' renderer; the view press over a card opens it and nothing else changes.
    const viewState = () =>
      page.evaluate(() => {
        const { session, screen } = globalThis.skellyPlayTest;
        const { dispatches } = globalThis.foregripFitTest;
        return {
          inventory: JSON.stringify(session.inventory.snapshotState()),
          selected: screen.selected?.uid,
          jobs: session.queue.jobs.length,
          dispatches: dispatches.length,
        };
      });
    const viewerPixels = () =>
      page.locator('#inventory .inv-viewer-canvas').evaluate((/** @type {HTMLCanvasElement} */ canvas) => {
        const context = canvas.getContext('2d');
        if (!context) {
          throw new Error('The viewer canvas has no 2D context');
        }
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let opaque = 0;
        let sum = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          const [red = 0, green = 0, blue = 0, alpha = 0] = pixels.subarray(i, i + 4);
          if (alpha > 0) {
            opaque += 1;
            sum = (sum * 31 + red + green * 7 + blue * 13 + i) % 1_000_000_007;
          }
        }
        return { opaque, sum, total: canvas.width * canvas.height };
      });
    await page.evaluate(() => {
      globalThis.skellyPlayTest.screenHooks.itemView = globalThis.foregripFitTest.pictures;
    });
    const beforeView = await viewState();
    const viewButton = await page.evaluate(async () => {
      const { inputBindings } = await import('/src/product/input.ts');
      const [chord] = inputBindings.chords('inventory.view-item');
      if (!chord) {
        throw new Error('inventory.view-item has no bound chord');
      }
      const mouse = chord.code.startsWith('Mouse') && !chord.modifier;
      return mouse
        ? /** @type {const} */ (['left', 'middle', 'right'])[Number(chord.code.slice('Mouse'.length))]
        : undefined;
    });
    assert.ok(viewButton, 'the default view binding is a mouse button Playwright can press');
    // A focused covered control must not take keys while the viewer is open: the fit button dispatches on activation.
    const coveredFit = page
      .locator('#inventory .inv-details button.inv-option')
      .filter({ hasText: /Fit .*foregrip/i })
      .first();
    await coveredFit.focus();
    /** @param {Locator} locator */
    const isFocused = (locator) => locator.evaluate((element) => document.activeElement === element);
    assert.ok(await isFocused(coveredFit), 'the fit button holds focus before the viewer opens');
    await clickThroughMenuCursor(`#inventory [data-uid="${rifleUid}"]`, { button: viewButton });
    const viewerLocator = page.locator(`#inventory .inv-viewer[data-item-viewer="${rifleUid}"]`);
    await viewerLocator.waitFor({ state: 'visible' });
    assert.ok(await isFocused(viewerLocator), 'opening moves focus into the viewer');
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
    assert.equal(await viewerLocator.count(), 1, 'keys while open leave the viewer open');
    assert.equal(
      await page.evaluate(() => globalThis.foregripFitTest.dispatches.length),
      beforeView.dispatches,
      'keys while open activate no covered inventory control',
    );
    const viewerFill = await page.evaluate(() => {
      const panelNode = document.querySelector('#inventory');
      const canvasNode = document.querySelector('#inventory .inv-viewer-canvas');
      if (!(panelNode && canvasNode)) {
        throw new Error('The inventory panel or its viewer canvas is missing');
      }
      const panel = panelNode.getBoundingClientRect();
      const canvas = canvasNode.getBoundingClientRect();
      return { width: canvas.width / panel.width, height: canvas.height / panel.height };
    });
    assert.ok(
      viewerFill.width > 0.8 && viewerFill.height > 0.6,
      `the viewer fills most of the inventory panel: ${JSON.stringify(viewerFill)}`,
    );
    const opened = await viewerPixels();
    assert.ok(opened.opaque > 0 && opened.opaque < opened.total, 'the viewer draws the clicked item on transparency');
    const dragFrom = await moveMenuCursorTo('#inventory .inv-viewer-canvas');
    await page.mouse.down();
    await page.mouse.move(dragFrom.x + 80, dragFrom.y + 20, { steps: 4 });
    await page.mouse.up();
    const turned = await viewerPixels();
    assert.notEqual(turned.sum, opened.sum, 'dragging turns the model');
    await page.mouse.wheel(0, -400);
    const zoomed = await viewerPixels();
    assert.ok(zoomed.opaque > turned.opaque, 'wheeling up zooms in');
    await clickThroughMenuCursor('#inventory [data-action="viewer.close"]');
    await page.locator('#inventory .inv-viewer').waitFor({ state: 'detached' });
    assert.ok(await isFocused(coveredFit), 'closing gives focus back to the control that had it');
    assert.deepEqual(await viewState(), beforeView, 'viewing and closing leave the inventory as it was');
    logPhase('item viewer');
    await page.evaluate(async (moduleUrl) => {
      const { statePixelFixture } = await import(moduleUrl);
      globalThis.itemStatePixels = await statePixelFixture();
    }, itemStatePixelsModule);
    await page.waitForFunction(() => globalThis.itemStatePixels.ready());
    const statePixels = await page.evaluate(() => globalThis.itemStatePixels.capture());
    assert.ok(statePixels.full.blue > statePixels.lowFuel.blue, 'more fuel draws more fill through the clear shell');
    assert.ok(
      statePixels.worn.red > statePixels.full.red,
      'wear tints the metal class while keeping the fuel material',
    );
    await page.evaluate(() => globalThis.itemStatePixels.dispose());
    logPhase('item state pixels');
    await page.evaluate(() => {
      const fit = globalThis.foregripFitTest;
      const { pictures } = fit;
      const { screen, screenHooks } = globalThis.skellyPlayTest;
      if (!(pictures && screenHooks.pictures === pictures)) {
        throw new Error('The stage-installed item pictures are gone before disposal');
      }
      screenHooks.itemView = undefined;
      screenHooks.pictures = undefined;
      pictures.dispose();
      fit.pictures = undefined;
      screen.update();
    });
    const fitButtons = page.locator('#inventory .inv-details button.inv-option').filter({ hasText: /Fit .*foregrip/i });
    assert.ok((await fitButtons.count()) > 0, 'the held long gun offers the pocketed foregrip as a fit action');
    const fitButton = fitButtons.first();
    await fitButton.scrollIntoViewIfNeeded();
    const slotId = await fitButton.evaluate((button) =>
      button.closest('[data-attachment-slot]')?.getAttribute('data-attachment-slot'),
    );
    assert.ok(slotId, 'the fit control identifies its attachment slot');
    const before = await page.evaluate(() => ({
      dispatches: globalThis.foregripFitTest.dispatches.length,
      jobs: globalThis.skellyPlayTest.session.queue.jobs.length,
    }));
    assert.equal(before.jobs, 0, 'the fit begins with an idle handling queue');
    const pageErrorsBeforeFit = errors.length;
    await clickThroughMenuCursor(fitButton);
    await page.waitForFunction(
      (dispatchCount) => globalThis.foregripFitTest.dispatches.length > dispatchCount,
      before.dispatches,
      { timeout: 5000 },
    );
    const fitResult = await page.evaluate(
      ({ dispatchesBefore, rifleUid: expectedRifleUid, gripUid: expectedGripUid, slotId: expectedSlotId }) => {
        const { dispatches } = globalThis.foregripFitTest;
        const fitActions = dispatches
          .slice(dispatchesBefore)
          .filter((action) => action.kind === 'firearm.attachment.fit');
        return {
          fitActions: fitActions.map(({ kind, firearmUid, attachmentUid, slotId: actionSlot }) => ({
            kind,
            firearmUid,
            attachmentUid,
            slotId: actionSlot,
          })),
          expected: {
            kind: 'firearm.attachment.fit',
            firearmUid: expectedRifleUid,
            attachmentUid: expectedGripUid,
            slotId: expectedSlotId,
          },
        };
      },
      { dispatchesBefore: before.dispatches, rifleUid, gripUid, slotId },
    );
    assert.deepEqual(
      fitResult.fitActions,
      [fitResult.expected],
      'the production fit control dispatches once for its slot',
    );
    await page.evaluate(() => globalThis.skellyPlayTest.session.frame(0.1));
    const fitJobs = await page.evaluate(() => globalThis.skellyPlayTest.session.queue.jobs.length);
    assert.equal(fitJobs - before.jobs, 1, 'the fit dispatch creates exactly one handling job');
    const fitSettled = await page.evaluate(
      ({ rifleUid: expectedRifleUid, gripUid: expectedGripUid, slotId: expectedSlotId }) => {
        const { session } = globalThis.skellyPlayTest;
        const maxFrames = Math.ceil(session.queue.remaining / 0.1) + 2;
        let frames = 0;
        while (session.queue.jobs.length > 0 && frames < maxFrames) {
          session.frame(0.1);
          frames += 1;
        }
        const rifle = session.inventory.itemByUid(expectedRifleUid);
        const grip = session.inventory.itemByUid(expectedGripUid);
        const location = grip && session.inventory.locate(grip);
        return {
          frames,
          queueJobs: session.queue.jobs.length,
          attachedUid: rifle?.slots?.[expectedSlotId]?.uid,
          gripLocation:
            location?.kind === 'slot'
              ? { kind: location.kind, ownerUid: location.owner.uid, slot: location.slot }
              : { kind: location?.kind },
        };
      },
      { rifleUid, gripUid, slotId },
    );
    assert.equal(fitSettled.queueJobs, 0, 'simulation frames finish the fit handling job');
    assert.equal(fitSettled.attachedUid, gripUid, 'the grip is fitted in the clicked slot');
    assert.deepEqual(fitSettled.gripLocation, { kind: 'slot', ownerUid: rifleUid, slot: slotId });
    assert.deepEqual(errors.slice(pageErrorsBeforeFit), [], 'fitting does not raise a page error');

    logPhase('render-free attachment fit');
    const removeButton = page.locator(`#inventory [data-attachment-slot="${slotId}"] button.inv-option`).filter({
      hasText: /^Remove\b/,
    });
    await removeButton.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await removeButton.count(), 1, 'the fitted slot offers its production removal control');
    const beforeRemove = await page.evaluate(() => ({
      dispatches: globalThis.foregripFitTest.dispatches.length,
      jobs: globalThis.skellyPlayTest.session.queue.jobs.length,
    }));
    const pageErrorsBeforeRemove = errors.length;
    await clickThroughMenuCursor(removeButton);
    await page.waitForFunction(
      (dispatchCount) =>
        globalThis.foregripFitTest.dispatches
          .slice(dispatchCount)
          .some((action) => action.kind === 'firearm.attachment.remove'),
      beforeRemove.dispatches,
      { timeout: 5000 },
    );
    const removeResult = await page.evaluate(
      ({ dispatchesBefore }) => {
        const { dispatches } = globalThis.foregripFitTest;
        return dispatches.slice(dispatchesBefore).filter((action) => action.kind === 'firearm.attachment.remove')
          .length;
      },
      { dispatchesBefore: beforeRemove.dispatches },
    );
    assert.equal(removeResult, 1, 'the production removal control dispatches once');
    await page.evaluate(() => globalThis.skellyPlayTest.session.frame(0.1));
    const removeJobs = await page.evaluate(() => globalThis.skellyPlayTest.session.queue.jobs.length);
    assert.equal(removeJobs - beforeRemove.jobs, 1, 'the removal dispatch creates exactly one handling job');
    const removalSettled = await page.evaluate(
      ({ rifleUid: expectedRifleUid, slotId: expectedSlotId }) => {
        const { session } = globalThis.skellyPlayTest;
        const maxFrames = Math.ceil(session.queue.remaining / 0.1) + 2;
        let frames = 0;
        while (session.queue.jobs.length > 0 && frames < maxFrames) {
          session.frame(0.1);
          frames += 1;
        }
        const rifle = session.inventory.itemByUid(expectedRifleUid);
        return { frames, queueJobs: session.queue.jobs.length, attachedUid: rifle?.slots?.[expectedSlotId]?.uid };
      },
      { rifleUid, slotId },
    );
    assert.equal(removalSettled.queueJobs, 0, 'simulation frames finish the removal handling job');
    assert.equal(removalSettled.attachedUid, undefined, 'the production removal control empties the clicked slot');
    assert.deepEqual(errors.slice(pageErrorsBeforeRemove), [], 'removal does not raise a page error');
    logPhase('render-free attachment removal');

    // A battery dragged onto the battery slot on a light's card goes into that light.
    await pressAction(page, 'ui.inventory-toggle');
    await page.waitForFunction(() => {
      const inventory = document.querySelector('#inventory');
      return inventory instanceof HTMLElement && inventory.hidden;
    });
    await spawn('flashlight');
    await spawn('aa_battery');
    await pressAction(page, 'ui.inventory-toggle');
    await page.waitForFunction(() => {
      const inventory = document.querySelector('#inventory');
      return !(inventory instanceof HTMLElement && inventory.hidden);
    });
    const { lightUid, spareUid } = await page.evaluate(() => {
      const { inventory } = globalThis.skellyPlayTest.session;
      // The world has its own lights and batteries; the spawned ones are the newest.
      /** @param {string} type */
      const loose = (type) =>
        Math.max(
          ...[...inventory.items()]
            .filter(({ item }) => item.type === type && inventory.locate(item)?.kind !== 'slot')
            .map(({ item }) => item.uid),
        );
      return { lightUid: loose('flashlight'), spareUid: loose('aa_battery') };
    });
    assert.ok(Number.isSafeInteger(lightUid) && Number.isSafeInteger(spareUid), 'the light and a loose battery spawn');
    await page.locator(`#inventory [data-uid="${lightUid}"]`).scrollIntoViewIfNeeded();
    await clickThroughMenuCursor(`#inventory [data-uid="${lightUid}"]`);
    const batterySlot = page.locator(`#inventory .inv-details [data-target="consumable:${lightUid}"]`);
    await batterySlot.waitFor({ state: 'visible', timeout: 5000 });
    await batterySlot.scrollIntoViewIfNeeded();
    await page.locator(`#inventory [data-uid="${spareUid}"]`).scrollIntoViewIfNeeded();
    const pageErrorsBeforeLoad = errors.length;
    await moveMenuCursorTo(`#inventory [data-uid="${spareUid}"]`);
    await page.mouse.down();
    await moveMenuCursorTo(batterySlot);
    assert.equal(
      await batterySlot.getAttribute('data-drop-shape'),
      'will-land',
      'the card keeps the light while the battery is dragged, and its slot accepts the battery',
    );
    await page.mouse.up();
    const loaded = await page.evaluate(
      ({ light, spare }) => {
        const { session } = globalThis.skellyPlayTest;
        const { dispatches } = globalThis.foregripFitTest;
        // The command is applied on the next player tick.
        session.frame(0.1);
        const maxFrames = Math.ceil(session.queue.remaining / 0.1) + 2;
        let frames = 0;
        while (session.queue.jobs.length > 0 && frames < maxFrames) {
          session.frame(0.1);
          frames += 1;
        }
        return {
          loads: dispatches.filter((action) => action.kind === 'consumable.load').length,
          fittedUid: session.inventory.itemByUid(light)?.slots?.consumable?.uid,
          expected: spare,
        };
      },
      { light: lightUid, spare: spareUid },
    );
    assert.equal(loaded.loads, 1, 'the drop dispatches one battery load');
    assert.equal(loaded.fittedUid, loaded.expected, 'the dragged battery is in the light');
    assert.deepEqual(errors.slice(pageErrorsBeforeLoad), [], 'loading does not raise a page error');
    logPhase('battery slot drag');

    // The fitted battery is dragged back out of the same slot, as an item leaves an inventory slot.
    const pageErrorsBeforeUnload = errors.length;
    const pocket = page.locator('#inventory .inv-grid[data-target^="pocket:"]').first();
    await pocket.scrollIntoViewIfNeeded();
    await moveMenuCursorTo(`#inventory [data-target="consumable:${lightUid}"] [data-uid="${spareUid}"]`);
    await page.mouse.down();
    await moveMenuCursorTo(pocket);
    assert.equal(await pocket.getAttribute('data-drop-shape'), 'will-land', 'a pocket accepts the dragged-out battery');
    await page.mouse.up();
    const unloaded = await page.evaluate(
      ({ light, spare }) => {
        const { session } = globalThis.skellyPlayTest;
        const { dispatches } = globalThis.foregripFitTest;
        session.frame(0.1);
        const maxFrames = Math.ceil(session.queue.remaining / 0.1) + 2;
        let frames = 0;
        while (session.queue.jobs.length > 0 && frames < maxFrames) {
          session.frame(0.1);
          frames += 1;
        }
        const spareItem = session.inventory.itemByUid(spare);
        return {
          unloads: dispatches.filter((action) => action.kind === 'consumable.unload').length,
          fittedUid: session.inventory.itemByUid(light)?.slots?.consumable?.uid,
          where: spareItem && session.inventory.locate(spareItem)?.kind,
        };
      },
      { light: lightUid, spare: spareUid },
    );
    assert.equal(unloaded.unloads, 1, 'the drag out dispatches one battery unload');
    assert.equal(unloaded.fittedUid, undefined, 'the light is left empty');
    assert.equal(unloaded.where, 'pocket', 'the battery lands in the pocket it was dropped on');
    assert.deepEqual(errors.slice(pageErrorsBeforeUnload), [], 'unloading does not raise a page error');
    logPhase('battery slot drag out');

    const pourStart = await page.evaluate(() => {
      const { session, screen, screenHooks } = globalThis.skellyPlayTest;
      const { dispatches } = globalThis.foregripFitTest;
      const inv = session.inventory;
      for (const held of Object.values(inv.hands)) {
        if (held && !inv.move(held, { kind: 'pile', pos: screenHooks.feet() }).ok) {
          throw new Error('Cannot set down held fixture item');
        }
      }
      const lampDef = inv.registry.items.get('oil_lamp');
      if (!lampDef?.vessel) {
        throw new Error('Content has no oil_lamp vessel');
      }
      inv.registry.items.set('card_empty_lamp', {
        ...lampDef,
        id: 'card_empty_lamp',
        vessel: { ...lampDef.vessel, initialContents: { kind: 'empty' } },
      });
      const lamp = inv.create('card_empty_lamp');
      const bottle = inv.create('lamp_oil');
      const pos = screenHooks.feet();
      if (!(inv.add(lamp, { kind: 'pile', pos }) && inv.add(bottle, { kind: 'hand', side: 'left' }))) {
        throw new Error('Cannot admit pour fixture');
      }
      screen.selected = lamp;
      screen.update();
      const oil = bottle.liquidContents;
      if (oil?.kind !== 'filled') {
        throw new Error('The lamp oil bottle is not filled');
      }
      return {
        lamp: lamp.uid,
        bottle: bottle.uid,
        contents: oil.volumeMicrolitres,
        dispatches: dispatches.length,
      };
    });
    const reservoir = page.locator(`#inventory .inv-details [data-target="reservoir:${pourStart.lamp}"]`);
    await reservoir.scrollIntoViewIfNeeded();
    const emptyReadout = await reservoir.textContent();
    await page.locator(`#inventory [data-uid="${pourStart.bottle}"]`).scrollIntoViewIfNeeded();
    await moveMenuCursorTo(`#inventory [data-uid="${pourStart.bottle}"]`);
    await page.mouse.down();
    await moveMenuCursorTo(reservoir);
    assert.equal(
      await reservoir.getAttribute('data-drop-shape'),
      'will-land',
      'the fixed lamp reservoir accepts the held bottle',
    );
    await page.mouse.up();
    const poured = await page.evaluate(({ lamp, bottle, dispatches: pourDispatchCount }) => {
      const { session, screen } = globalThis.skellyPlayTest;
      const { dispatches } = globalThis.foregripFitTest;
      session.frame(0.1);
      for (let steps = 0; session.queue.busy && steps < 1000; steps++) {
        session.frame(0.1);
      }
      const inv = session.inventory;
      screen.update();
      const lampItem = inv.itemByUid(lamp);
      const bottleItem = inv.itemByUid(bottle);
      if (!(lampItem && bottleItem)) {
        throw new Error('The pour fixture lost its lamp or bottle');
      }
      /** @param {import('@skelly/engine/inventory').Item} item */
      const volume = (item) => {
        const contents = item.liquidContents;
        if (!contents) {
          throw new Error(`Item ${item.uid} holds no liquid contents`);
        }
        return contents.kind === 'empty' ? 0 : contents.volumeMicrolitres;
      };
      return {
        jobs: session.queue.jobs.length,
        actions: dispatches.slice(pourDispatchCount).filter(({ kind }) => kind === 'liquid.pour'),
        lampVolume: volume(lampItem),
        bottleVolume: volume(bottleItem),
        lampOwner: inv.locate(lampItem)?.kind,
        bottleOwner: inv.locate(bottleItem)?.kind,
        fitted: Object.values(lampItem.slots ?? {}).some((item) => item?.uid === bottle),
      };
    }, pourStart);
    assert.equal(poured.jobs, 0, 'progressive pour finishes');
    assert.deepEqual(poured.actions, [
      { kind: 'liquid.pour', sourceUid: pourStart.bottle, receiverUid: pourStart.lamp },
    ]);
    assert.ok(poured.lampVolume > 0, 'the reservoir gains measured fuel');
    assert.equal(poured.lampVolume + poured.bottleVolume, pourStart.contents, 'the gesture conserves fuel');
    assert.equal(poured.lampOwner, 'pile');
    assert.equal(poured.bottleOwner, 'hand');
    assert.equal(poured.fitted, false, 'the source is not fitted');
    assert.notEqual(await reservoir.textContent(), emptyReadout, 'the opened card displays its changed balance');
    logPhase('liquid reservoir drag');

    // A focused control owns Enter and Space as native activation under the locked menu pointer; with nothing
    // focused, the keys the inventory binds still reach the screen.
    const activationKinds = await page.evaluate(async () => {
      const { session, screen, screenHooks } = globalThis.skellyPlayTest;
      const inv = session.inventory;
      if (!document.querySelector('#inventory [data-put-target]')) {
        const bag = Object.values(inv.worn).find((item) => item?.pockets);
        if (!(bag && inv.move(bag, { kind: 'pile', pos: screenHooks.feet() }).ok)) {
          throw new Error('Cannot set down a container to choose as put target');
        }
        screen.update();
      }
      /** @param {string} selector */
      const shown = (selector) =>
        [...document.querySelectorAll(`#inventory ${selector}`)]
          .filter((element) => element instanceof HTMLElement)
          .find((element) => !('disabled' in element && element.disabled) && element.checkVisibility());
      const kinds = {
        button: shown('button.inv-tab[aria-selected="true"]'),
        summary: shown('summary'),
        checkbox: shown('input[type="checkbox"][data-put-target]'),
      };
      globalThis.activationProbe = { clicks: [], actions: [] };
      for (const [kind, element] of Object.entries(kinds)) {
        if (!element) {
          throw new Error(`The inventory shows no ${kind} to activate`);
        }
        element.dataset.activationProbe = kind;
        element.addEventListener('click', () => globalThis.activationProbe.clicks.push(kind));
      }
      const onAction = screen.onAction.bind(screen);
      screen.onAction = (action) => {
        globalThis.activationProbe.actions.push(action);
        return onAction(action);
      };
      const onInputCommand = screen.onInputCommand.bind(screen);
      screen.onInputCommand = (command) => {
        globalThis.activationProbe.actions.push(command.action);
        return onInputCommand(command);
      };
      const { inputBindings } = await import('/src/product/input.ts');
      /** @param {string} code */
      const boundTo = (code) =>
        inputBindings.bindings.find(
          (binding) =>
            binding.contexts.includes('inventory') &&
            !binding.gate &&
            inputBindings.chords(binding.id).some((chord) => chord.code === code && !chord.modifier),
        )?.id;
      return { kinds: Object.keys(kinds), bound: ['Enter', 'Space'].map((code) => ({ code, action: boundTo(code) })) };
    });
    const probe = () => page.evaluate(() => globalThis.activationProbe);
    for (const kind of activationKinds.kinds) {
      // A checkbox has no native Enter activation; Space toggles it.
      for (const key of kind === 'checkbox' ? ['Space'] : ['Enter', 'Space']) {
        const control = page.locator(`#inventory [data-activation-probe="${kind}"]`);
        await control.focus();
        const previous = await probe();
        await page.keyboard.press(key);
        const current = await probe();
        assert.equal(current.clicks.length, previous.clicks.length + 1, `${key} activates the focused ${kind}`);
        assert.equal(
          current.clicks.at(-1),
          kind,
          `${key} activates the focused ${kind}, not the control under the cursor`,
        );
        assert.deepEqual(current.actions, previous.actions, `${key} on a focused ${kind} reaches no inventory binding`);
      }
    }
    const boundKeys = activationKinds.bound.flatMap(({ code, action }) => (action ? [{ code, action }] : []));
    assert.ok(boundKeys.length > 0, 'the inventory binds Enter or Space, so precedence has something to prove');
    for (const { code: key, action } of boundKeys) {
      await page.evaluate(() => {
        const focused = document.activeElement;
        if (focused instanceof HTMLElement) {
          focused.blur();
        }
      });
      const previous = await probe();
      await page.keyboard.press(key);
      const current = await probe();
      assert.ok(
        current.actions.slice(previous.actions.length).includes(action),
        `${key} with nothing focused runs ${action}`,
      );
      assert.equal(current.clicks.length, previous.clicks.length, `${key} with nothing focused activates no control`);
    }
    logPhase('focused controls own Enter and Space');

    await page.evaluate(() => {
      const { screen } = globalThis.skellyPlayTest;
      screen.open();
      screen.selectTab('items');
    });
    const selectedTab = page.locator('#inventory .inv-tab[aria-selected="true"]');
    await selectedTab.focus();
    const selectedEdge = await selectedTab.evaluate((element) => getComputedStyle(element).borderColor);
    await selectedTab.evaluate((element) => element.blur());
    assert.equal(
      await selectedTab.evaluate((element) => getComputedStyle(element).borderColor),
      selectedEdge,
      'selection marker survives blur',
    );
    assert.equal(await selectedTab.getAttribute('aria-selected'), 'true', 'blur keeps the chosen tab');

    // Leave the native pointer over one tab while the drawn cursor enters another.
    const otherTab = page.locator('#inventory .inv-tab[data-tab="skills"]');
    const nativeBox = await selectedTab.boundingBox();
    assert.ok(nativeBox, 'the selected tab is laid out');
    await page.mouse.move(nativeBox.x + nativeBox.width / 2, nativeBox.y + nativeBox.height / 2);
    const otherBox = await otherTab.boundingBox();
    assert.ok(otherBox, 'the skills tab is laid out');
    const drawn = await page.evaluate(() => ({
      x: globalThis.skellyPlayTest.input.cursorX,
      y: globalThis.skellyPlayTest.input.cursorY,
    }));
    await page.evaluate(dispatchMenuPointerMove, {
      canvasSelector: '#view',
      movementX: otherBox.x + otherBox.width / 2 - drawn.x,
      movementY: otherBox.y + otherBox.height / 2 - drawn.y,
    });
    await page.waitForFunction(() =>
      document.querySelector('#inventory .inv-tab[data-tab="skills"]')?.classList.contains('game-cursor-hover'),
    );
    const hoverState = await page.evaluate(() => {
      const native = document.querySelector('#inventory .inv-tab[aria-selected="true"]');
      const drawnTab = document.querySelector('#inventory .inv-tab[data-tab="skills"]');
      if (!(native && drawnTab)) {
        throw new Error('The selected tab or the skills tab is missing');
      }
      const sample = document.createElement('span');
      document.body.append(sample);
      /** @param {string} role */
      const resolveColor = (role) => {
        sample.style.backgroundColor = `var(--control-${role})`;
        return getComputedStyle(sample).backgroundColor;
      };
      const result = {
        locked: document.body.classList.contains('menu-pointer-locked'),
        nativeHover: native.matches(':hover'),
        drawnHover: drawnTab.classList.contains('game-cursor-hover'),
        nativeFill: getComputedStyle(native).backgroundColor,
        drawnFill: getComputedStyle(drawnTab).backgroundColor,
        rest: resolveColor('surface'),
        hover: resolveColor('hover-surface'),
      };
      sample.remove();
      return result;
    });
    assert.ok(
      hoverState.locked && hoverState.nativeHover && hoverState.drawnHover,
      `both pointer paths are exercised: ${JSON.stringify(hoverState)}`,
    );
    assert.notEqual(hoverState.rest, hoverState.hover, 'the theme distinguishes hover from rest');
    assert.equal(hoverState.nativeFill, hoverState.rest, 'native hover cannot stick under the drawn cursor');
    assert.equal(hoverState.drawnFill, hoverState.hover, 'drawn cursor owns hover fill');

    await page.evaluate(() => globalThis.skellyPlayTest.screen.selectTab('crafting'));
    const refusedStart = page.locator('#crafting .craft-start[aria-disabled="true"]').first();
    await refusedStart.waitFor({ state: 'visible' });
    await refusedStart.scrollIntoViewIfNeeded();
    await refusedStart.focus();
    const focusRefusal = await refusedStart.evaluate((/** @type {HTMLButtonElement} */ element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      const paint = Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
      const clips = [];
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const css = getComputedStyle(parent);
        const bounds = parent.getBoundingClientRect();
        if (['auto', 'scroll', 'hidden', 'clip'].includes(css.overflowX)) {
          clips.push(box.left - paint >= bounds.left && box.right + paint <= bounds.right);
        }
        if (['auto', 'scroll', 'hidden', 'clip'].includes(css.overflowY)) {
          clips.push(box.top - paint >= bounds.top && box.bottom + paint <= bounds.bottom);
        }
      }
      return {
        focused: document.activeElement === element,
        disabled: element.disabled,
        border: style.borderStyle,
        outline: style.outlineStyle,
        width: Number.parseFloat(style.outlineWidth),
        independent: style.outlineColor !== style.borderColor,
        clips,
      };
    });
    assert.ok(focusRefusal.focused && !focusRefusal.disabled, 'refusal remains focusable');
    assert.equal(focusRefusal.border, 'dashed', 'refusal keeps its independent dashed edge');
    assert.ok(
      focusRefusal.outline === 'solid' && focusRefusal.width > 0 && focusRefusal.independent,
      'focus ring composes with refusal rather than replacing its edge',
    );
    assert.ok(
      focusRefusal.clips.length > 0 && focusRefusal.clips.every(Boolean),
      `pane edges do not clip focus paint: ${JSON.stringify(focusRefusal)}`,
    );
    const beforeRefusal = await page.evaluate(() => globalThis.foregripFitTest.dispatches.length);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    assert.equal(
      await page.evaluate(() => globalThis.foregripFitTest.dispatches.length),
      beforeRefusal,
      'native activation cannot start refused work',
    );
    logPhase('shared control states under locked pointer');
    process.stdout.write(
      `Chromium: live held-long-gun pocketed-foregrip fit/removal via locked menu click ${JSON.stringify({ fitSettled, removalSettled })}\n`,
    );
  }
  if (scenarioFlow === 'crafting') {
    // The crafting-look start is a second world boot, so it is its own flow and CI step, not a tail on handling.
    // CI keeps the render-free contract run; a `pixel` argv[5] boots the same flow with rendering for the look
    // screenshots, since only the item-pictures renderer draws the turnable target.
    assert.ok(process.argv[5] === undefined || process.argv[5] === 'pixel', 'choose no render override or pixel');
    const catalogueMetrics = await craftCatalogueFlow({
      page,
      resizeViewport,
      output: process.argv[4],
      depicted: process.argv[5] === 'pixel',
      url: browserStageUrl(
        'inventory-scroll',
        gameUrl(`http://127.0.0.1:${serverPort}`, {
          startMod: 'skelly.deadvox.scenario.test-house.crafting-look',
          harness: { 'play-test': 1 },
          hash: { debug: true, radius: 32 },
        }),
        process.argv[5] ?? 'render-free',
      ),
      // The placement look is its own world boot inside the same stage, so placement picking rides the crafting CI
      // step rather than adding one.
      placementUrl: browserStageUrl(
        'inventory-scroll',
        gameUrl(`http://127.0.0.1:${serverPort}`, {
          startMod: 'skelly.deadvox.scenario.test-house.placement-look',
          harness: { 'play-test': 1 },
          hash: { debug: true, radius: 32 },
        }),
        process.argv[5] ?? 'render-free',
      ),
    });
    process.stdout.write(`craft catalogue scale ${JSON.stringify(catalogueMetrics)}\n`);
    logPhase('crafting catalogue, retained review and density');
  }
  if (scenarioFlow === 'locker') {
    // A start of its own with the player at the locker, so the loot check shares no world work with another flow.
    await vehicleLockerFlow({
      page,
      output: process.argv[4],
      url: browserStageUrl(
        'inventory-scroll',
        gameUrl(`http://127.0.0.1:${serverPort}`, {
          startMod: vehicleLockerStart,
          harness: { 'play-test': 1, 'save-test': 1 },
          hash: { debug: true, radius: 32, save: true },
        }),
        'render-free',
      ),
    });
    logPhase('vehicle locker loot');
  }
  if (scenarioFlow === 'ui') {
    await page.goto(`http://127.0.0.1:${serverPort}/__scroll.html`);
    await page.waitForFunction(() => Boolean(globalThis.scrollFixture));
    logPhase('fresh page after scroll input and tuning trials');
    for (const scenario of ['spill-all', 'lost-room']) {
      await page.evaluate(async (recoveryModule) => {
        const original = document.querySelector('#inventory');
        const registry = globalThis.scrollFixture.bundledRegistry;
        if (!(original && registry.dayCycle)) {
          throw new Error('The fixture page has no #inventory or its content no day cycle');
        }
        globalThis.scrollFixture.screen.close();
        original.id = 'inventory-original';
        const { mountRecoveryProbe } = await import(recoveryModule);
        globalThis.recoveryProbe = mountRecoveryProbe(registry, {
          ratio: registry.dayCycle.clockRatio,
          start: 0,
        });
      }, '/test/browser/liquid-recovery-ui.ts');
      const recoveryRoot = page.locator('[data-recovery-probe]');
      const startButton = recoveryRoot.locator('button[data-work-operation="disassemble"]');
      assert.equal(await startButton.count(), 1, 'a spill-chosen click can start without a second approval');
      assert.equal(await recoveryRoot.locator('[data-recovery-approval]').count(), 0, 'no separate approval state');
      if (scenario === 'lost-room') {
        const receiverName = await page.evaluate(() => {
          const { inventory, receiver } = globalThis.recoveryProbe;
          return inventory.name(receiver);
        });
        await recoveryRoot.locator('.inv-recovery input[role="combobox"]').click();
        await page.getByRole('option', { name: receiverName, exact: true }).click();
      }
      const consequence = await page.evaluate((mode) => {
        const { commands, source, receiver, liquid } = globalThis.recoveryProbe;
        const recovery = commands.recovery(
          source.uid,
          mode === 'lost-room' ? { receivers: [{ liquid, uid: receiver.uid }] } : {},
        );
        if (!recovery?.spillLabel) {
          throw new Error('The recovery source offers no recovery with a spill label');
        }
        return recovery.spillLabel;
      }, scenario);
      assert.ok(
        (await startButton.textContent())?.includes(consequence),
        'the action includes its projected spill amount',
      );
      await startButton.click();
      const started = await page.evaluate((mode) => {
        const probe = globalThis.recoveryProbe;
        const { inventory, sim, receiver, donor, liquid, screen } = probe;
        const item = inventory.hands.right;
        const work = item?.work;
        if (!(item && work?.kind === 'disassembly')) {
          throw new Error('Recovery UI did not start work');
        }
        probe.startedWork = work;
        probe.workItem = item;
        const recovered = work.liquids.find((entry) => entry.liquid === liquid)?.volumeMicrolitres;
        const capacity = inventory.registry.items.get(receiver.type)?.vessel?.capacityMicrolitres;
        if (recovered === undefined || capacity === undefined) {
          throw new Error('Recovery work recovers no fixture liquid, or the receiver is no vessel');
        }
        const approval = work.spillApproval.find((entry) => entry.liquid === liquid)?.volumeMicrolitres;
        if (mode === 'lost-room' && !inventory.transferLiquid(donor.uid, receiver.uid, 100).ok) {
          throw new Error('Cannot take receiver room');
        }
        sim.scheduler.advance(Math.ceil(work.duration / sim.clock.ratio) + 1);
        screen.selected = item;
        screen.update();
        return {
          recovered,
          approval,
          retained: item.work === work,
          capacity,
        };
      }, scenario);
      if (scenario === 'spill-all') {
        assert.equal(started.approval, started.recovered, 'the spill-all click carries the complete bounded amount');
        assert.equal(started.retained, false, 'spill-all finishes');
      } else {
        assert.equal(
          started.approval,
          started.recovered - started.capacity,
          'the first click approves only its stated remainder',
        );
        assert.equal(started.retained, true, 'lost room retains finished work');
        const continueButton = recoveryRoot.locator('button[data-work-operation="continue"]');
        const continuation = await page.evaluate(() => {
          const { commands, workItem } = globalThis.recoveryProbe;
          const recovery = commands.recovery(workItem.uid);
          if (!recovery?.spillLabel) {
            throw new Error('The retained work offers no Continue with a spill label');
          }
          return recovery.spillLabel;
        });
        assert.ok(
          (await continueButton.textContent())?.includes(continuation),
          'Continue states the larger spill amount',
        );
        await page.evaluate(() => {
          const { inventory, donor, receiver } = globalThis.recoveryProbe;
          if (!inventory.transferLiquid(donor.uid, receiver.uid, 1).ok) {
            throw new Error('Cannot stage room loss after drawing Continue');
          }
        });
        await continueButton.click();
        const refused = await page.evaluate(() => {
          const { workItem, startedWork, screen } = globalThis.recoveryProbe;
          const unchanged = JSON.stringify(startedWork.spillApproval);
          screen.update();
          return { retained: workItem.work === startedWork, approval: JSON.parse(unchanged) };
        });
        assert.equal(refused.retained, true, 'a stale Continue click never silently approves additional spill');
        assert.equal(
          refused.approval[0].volumeMicrolitres,
          started.approval,
          'refused Continue does not credit a larger approval',
        );
        const refreshed = await page.evaluate(() => {
          const { commands, workItem } = globalThis.recoveryProbe;
          const recovery = commands.recovery(workItem.uid);
          if (!recovery?.spillLabel) {
            throw new Error('The refreshed work offers no Continue with a spill label');
          }
          return { ...recovery, spillLabel: recovery.spillLabel };
        });
        assert.ok(
          (await continueButton.textContent())?.includes(refreshed.spillLabel),
          'redrawn Continue states the new bounded amount',
        );
        await continueButton.click();
        const finished = await page.evaluate(() => {
          const { sim, workItem, startedWork, receiver } = globalThis.recoveryProbe;
          sim.scheduler.advance(1);
          const contents = receiver.liquidContents;
          return {
            done: workItem.work === undefined,
            approval: startedWork.spillApproval,
            volume: contents?.kind === 'filled' ? contents.volumeMicrolitres : undefined,
          };
        });
        assert.equal(finished.done, true, 'the spill-labelled Continue click finishes recovery');
        assert.deepEqual(finished.approval, refreshed.choices.spillApproval, 'only the displayed bound reaches work');
        assert.equal(finished.volume, started.capacity, 'the receiver gains only what fits');
      }
      await page.evaluate(() => {
        globalThis.recoveryProbe.screen.close();
        globalThis.recoveryProbe.root.remove();
        const original = document.querySelector('#inventory-original');
        if (!original) {
          throw new Error('The fixture page lost its original #inventory');
        }
        original.id = 'inventory';
      });
    }
    logPhase('liquid take-apart and Continue recovery');
    await page.evaluate(async (chargerModule) => {
      globalThis.scrollFixture.screen.close();
      const { mountChargerFlow } = await import(chargerModule);
      globalThis.chargerFlow = await mountChargerFlow(
        globalThis.scrollFixture.bundledRegistry,
        document.querySelector('#inventory'),
      );
    }, '/test/browser/charger-flow.ts');
    /** @param {string} kind */
    const chargerButton = (kind) => page.locator(`[data-charger-action="${kind}"]`);
    await chargerButton('inventory.move').click();
    await page.evaluate(() => globalThis.chargerFlow.advance(3));
    assert.equal(await page.evaluate(() => globalThis.chargerFlow.inspect().jobs), 0);
    await chargerButton('charger.start').click();
    const applianceSwitch = page.locator('[data-power-control] button');
    const chargerStatus = page.locator('[data-charger-status]');
    await page.evaluate(() => globalThis.chargerFlow.advance(0.5));
    await applianceSwitch.click();
    const switchedOff = await page.evaluate(() => globalThis.chargerFlow.inspect());
    assert.equal(switchedOff.enabled, false, 'the opened appliance offers its own switch');
    assert.equal(switchedOff.supply, 'off', 'switching off removes supply');
    assert.equal(switchedOff.active, true, 'switching off preserves the charging job');
    assert.equal(await chargerStatus.textContent(), switchedOff.labels.off);
    assert.ok(switchedOff.energy > 0, 'switching off settles partial charge');
    await page.evaluate(() => globalThis.chargerFlow.advance(1.5));
    const paused = await page.evaluate(() => globalThis.chargerFlow.inspect());
    assert.equal(paused.energy, switchedOff.energy);
    assert.ok(paused.active);
    await applianceSwitch.click();
    assert.equal(await chargerStatus.textContent(), paused.labels.running);
    assert.equal(
      await page.evaluate(() => globalThis.chargerFlow.inspect().enabled),
      true,
      'the switch refreshes without advancing simulation time',
    );
    const started = await page.evaluate(() => {
      const flow = globalThis.chargerFlow;
      flow.advance(0.5);
      flow.blackout(true);
      return flow.inspect();
    });
    assert.ok(started.active && started.energy > paused.energy, 'restoring supply resumes the paused job');
    const blackout = await page.evaluate(() => {
      const flow = globalThis.chargerFlow;
      flow.move(1);
      flow.advance(0.5);
      flow.move(0);
      return flow.inspect();
    });
    assert.notDeepEqual(blackout.pos, started.pos, 'charging does not take movement');
    assert.ok(
      blackout.hands.every((uid) => uid === undefined),
      'loading leaves both hands available',
    );
    assert.equal(blackout.energy, started.energy, 'blackout pauses delivered charge');
    await page.evaluate(() => globalThis.chargerFlow.reload());
    const reloaded = await page.evaluate(() => globalThis.chargerFlow.inspect());
    assert.equal(reloaded.uid, started.uid, 'reload retains the same cell');
    assert.equal(reloaded.energy, started.energy, 'reload preserves partial energy without offline progress');
    await page.evaluate(() => {
      const flow = globalThis.chargerFlow;
      flow.move(-1);
      flow.advance(0.5);
      flow.move(0);
      flow.blackout(false);
      flow.advance(20);
    });
    assert.equal(await chargerButton('charger.start').count(), 0, 'capacity completion removes running demand');
    await chargerButton('inventory.to-hands').click();
    await page.evaluate(() => globalThis.chargerFlow.advance(3));
    const collected = await page.evaluate(() => globalThis.chargerFlow.inspect());
    assert.ok(collected.hands.includes(started.uid), 'collection returns the exact charged cell');
    assert.deepEqual(collected.owned, [], 'collection empties appliance ownership');
    assert.equal(await chargerButton('inventory.to-hands').count(), 0, 'the cell cannot be collected twice');
    assert.deepEqual(collected.refusals, [], 'every offered charger operation succeeds');
    logPhase('charger leave, blackout, save/reload and collect');
  }
  process.stdout.write(`Chromium: inventory ${scenarioFlow} contracts passed\n`);
} finally {
  await browser?.close();
  await vite.close();
}
