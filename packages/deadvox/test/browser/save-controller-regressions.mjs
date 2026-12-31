// biome-ignore-all lint/correctness/noNodejsModules: standalone browser regression contract
// biome-ignore-all lint/performance/noAwaitInLoops: frame thresholds are deliberately exercised in order
// biome-ignore-all lint/suspicious/noMisplacedAssertion: standalone Node test contract
// biome-ignore-all lint/style/noProcessEnv: browser executable and runtime are configured by the test runner
// biome-ignore-all lint/correctness/noUndeclaredVariables: page.evaluate callbacks run in the browser context

import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { resolve as resolvePath } from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { linkDefaults, makeDeadvox } from '../../../../site/deadvoxLink.js';
import { readHash, writeHash } from '../../src/hashState.ts';
import { launchChromium } from './chromium.mjs';
import { observeFailures } from './failure-diagnostics.mjs';
import { inlineStartMod } from './gameUrl.mjs';
import { holdAction, pressAction, tapAction } from './input-actions.mjs';
import { auditModelLoads } from './model-load-audit.mjs';
import { reopenDeath, saveControllerServer } from './save-controller-fixture.mjs';
import { saveControllerGroups } from './save-controller-groups.mjs';
import { browserStageUrl } from './stage-mode.mjs';
import { waitForWorldLoaded } from './world-loading.mjs';
import { installWorldMeshControl } from './world-mesh-fixture.mjs';

/**
 * @import { TestFn } from 'node:test'
 * @import { Page } from 'playwright'
 * @import { HashState } from '../../src/hashState.ts'
 */

/** @typedef {(typeof saveControllerGroups)[number]} SaveControllerGroup */
/** @typedef {import('@skelly/presentation/internal/presentation/guidedSteps.ts').GuidanceObservation} GuidanceObservation */

/** @type {ReadonlySet<string>} */
const knownGroups = new Set(saveControllerGroups);
const cliArgs = process.argv.slice(2);
const [selectedGroup] = cliArgs;
assert(
  cliArgs.length === 1 && selectedGroup !== undefined && knownGroups.has(selectedGroup),
  `usage: save-controller-regressions.mjs <${saveControllerGroups.join('|')}>`,
);

/** @param {string} fragment */
const hashOf = (fragment) => {
  const read = readHash(fragment);
  if ('refused' in read) {
    throw new Error(`The stage address hash is refused: ${read.refused}`);
  }
  return read.hash;
};

const root = resolvePath(fileURLToPath(new URL('../..', import.meta.url)));
const { decodeSave } = await import('@skelly/engine/save');
const { metricsStorageKey } = await import(
  pathToFileURL(`${root}/../presentation/src/presentation/playtestTools.ts`).href
);
/** @param {string} name */
const traceOf = (name) => resolvePath(root, `test-results/save-controller-regressions/${name}-trace.zip`);
const { server, address } = await saveControllerServer();
const browser = await launchChromium('save-controller-regressions', { headless: true });
const url = browserStageUrl('save-controller-regressions', address);
// weatheringTest has no scenario or layout row, so its run has no attempt policy.
const WEATHERING_TEST_START = inlineStartMod('fixture.save-controller-regressions.rowless', {
  allSkills: 10,
  debugOnly: true,
  density: null,
  id: 'save_controller_regressions_rowless_start',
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
  site: 'weatheringTest',
  skills: {},
  startTimeGameTimeOfDay: '12:00',
  storeys: 1,
  wounds: [],
});
const QUOTA_ERROR = /quota regression/i;
const CURRENT_EXPORT = /^skelly-current-.*\.bin$/;
const REPLAY_REJECTED = /^Replay rejected:/;
const LOADING_WORKER_FAILURE = /Controlled loading worker failure/;
const REFUSED_SAVE_FIXTURE = /refused save fixture/i;

try {
  /** @type {Set<string>} */
  const seenGroups = new Set();
  /** @type {Set<string>} */
  const seenTitles = new Set();
  /**
   * @param {SaveControllerGroup} group
   * @param {string} title
   * @param {TestFn} callback
   */
  const grouped = async (group, title, callback) => {
    assert(knownGroups.has(group), `unknown save-controller group: ${group}`);
    assert(!seenTitles.has(title), `duplicate save-controller test title: ${title}`);
    seenTitles.add(title);
    seenGroups.add(group);
    if (group === selectedGroup) {
      await test(title, callback);
    }
  };

  await grouped('reentry', 'dead-world Continue preserves death metrics and checkpoints its successor', async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      page.on('dialog', (dialog) => dialog.accept());
      await page.goto(url);
      await page.waitForFunction(() => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false');
      await page.click('#go');
      await page.waitForFunction(() => Boolean(globalThis.skellyPlayTest));
      await waitForWorldLoaded(page);
      const first = await page.evaluate(() => ({
        startId: skellyPlayTest.engine.config.startId,
        world: skellyPlayTest.captureSnapshot().world.id,
        character: skellyPlayTest.captureSnapshot().character.id,
        generation: skellySaveTest.saveState().savedGeneration,
      }));
      await page.evaluate(() => skellyPlayTest.session.sim.hurt(9999, 'Saved death reentry fixture'));
      await page.locator('#death').waitFor({ state: 'visible' });
      await page.waitForFunction((generation) => {
        const { writing, queued, savedGeneration } = skellySaveTest.saveState();
        return savedGeneration > generation && !(writing || queued);
      }, first.generation);
      assert.equal(await page.evaluate(() => skellySaveTest.saveState().failure), '');
      const deathMetrics = await page.evaluate(() => {
        const { recording } = skellyPlayTest;
        if (!recording) {
          throw new Error('The saved death fixture must record attempt metrics');
        }
        return recording.metrics.toJSON().deaths;
      });
      assert.ok(deathMetrics.length > 0, 'the fixture recorded a death before testing reopen');
      await page.reload();
      await page.waitForFunction(() => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false');
      await page.click('#continue');
      await page.locator('#death').waitFor({ state: 'visible' });
      assert.equal(
        await page.evaluate(() => skellyPlayTest.input.locked),
        false,
        'the dead character is never controlled',
      );
      assert.equal(await page.evaluate(() => skellyPlayTest.captureSnapshot().character.id), first.character);
      assert.deepEqual(
        await page.evaluate(() => skellyPlayTest.recording?.metrics.toJSON().deaths),
        deathMetrics,
        'reopening a death checkpoint does not record another death',
      );
      const continuedStart = await page.evaluate(() => skellyPlayTest.engine.config.startId);
      await page.locator('#death button').press('Enter');
      await page.waitForFunction(() => !skellyPlayTest.session.sim.dead);
      await page.waitForFunction(() => {
        const { writing, queued } = skellySaveTest.saveState();
        return !(writing || queued);
      });
      const successor = await page.evaluate(() => ({
        world: skellyPlayTest.captureSnapshot().world.id,
        character: skellyPlayTest.captureSnapshot().character.id,
      }));
      assert.equal(successor.world, first.world);
      assert.notEqual(successor.character, first.character);
      assert.equal(await page.evaluate(() => skellySaveTest.saveState().failure), '');
      const saved = await page.evaluate(async () => {
        const { storage, namespace, identity } = skellySaveTest;
        const record = await storage.load(namespace);
        const version = await identity();
        if (!(record && version)) {
          throw new Error('The living successor checkpoint or its identity is missing');
        }
        return { payload: Array.from(record.payload), version: version.components, generation: record.generation };
      });
      const decoded = await decodeSave(Uint8Array.from(saved.payload), {
        version: saved.version,
        contentLookup: () => true,
      });
      const granted = await page.evaluate(() =>
        Object.values(skellyPlayTest.session.inventory.hands).some((item) => item?.type === 'can_opener'),
      );
      assert.deepEqual(
        { continuedStart, savedStart: decoded.worldOptions.startId, granted },
        { continuedStart: first.startId, savedStart: first.startId, granted: true },
        'Continue retains the selected start for reentry and the successor checkpoint',
      );
      assert.equal(decoded.snapshot.character.id, successor.character);
      assert.equal(decoded.snapshot.character.simulation.dead, undefined, 'the successor saved while alive');
      // Inspecting the committed successor avoids a playable reload just to kill the same character again.
      await page.evaluate(() => skellyPlayTest.session.sim.hurt(9999, 'Successor death checkpoint fixture'));
      await page.locator('#death').waitFor({ state: 'visible' });
      await page.waitForFunction((generation) => {
        const { writing, queued, savedGeneration } = skellySaveTest.saveState();
        return savedGeneration > generation && !(writing || queued);
      }, saved.generation);
      assert.equal(await page.evaluate(() => skellySaveTest.saveState().failure), '');
      await page.reload();
      await page.waitForFunction(() => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false');
      await reopenDeath(page, successor);
    } finally {
      await context.close();
    }
  });
  await grouped(
    'practice',
    'practice launch, lifecycle and death leave the normal save untouched and Back returns to start',
    async () => {
      const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
      const modelAudit = await auditModelLoads(context);
      try {
        const page = await context.newPage();
        await page.goto(url);
        await page.waitForFunction(() => globalThis.skellySaveTest?.saveState().ready);
        await page.waitForFunction(() => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false');
        await page.click('#go');
        await page.waitForFunction(() => globalThis.skellyPlayTest !== undefined);
        const generationBefore = await page.evaluate(() => skellySaveTest.saveState().savedGeneration);
        await page.evaluate(() => skellySaveTest.triggerPeriodicCheckpoint());
        await page.waitForFunction((generation) => {
          const { failure, savedGeneration, writing, queued } = skellySaveTest.saveState();
          return Boolean(failure) || (savedGeneration > generation && !(writing || queued));
        }, generationBefore);
        const saved = await page.evaluate(async () => {
          const { controller, storage, namespace, saveState } = skellySaveTest;
          // A periodic capture may start between the wait and the halt, so the baseline is read once it settles.
          controller.halt();
          while (saveState().writing) {
            await new Promise((resolve) => setTimeout(resolve, 5));
          }
          const { failure } = saveState();
          if (failure) {
            throw new Error(`The practice baseline did not save: ${failure}`);
          }
          const record = await storage.load(namespace);
          if (!record) {
            throw new Error('The saved practice baseline did not load');
          }
          return { namespace, generation: record.generation, payload: Array.from(record.payload) };
        });
        // Practice is the launcher's link: the packs it names, in place of the page's own start.
        const link = makeDeadvox({ ...linkDefaults(), site: 'tutorial' }, url);
        const practiceMods = link.searchParams.get('mods');
        assert.ok(practiceMods, 'the launcher starts practice from a pack');
        const practiceUrl = new URL(url);
        practiceUrl.searchParams.delete('start-mod');
        practiceUrl.searchParams.set('mods', practiceMods);
        await page.goto(practiceUrl.href);
        await page.waitForFunction(() => globalThis.skellyPlayTest?.engine.site?.guidance !== undefined);
        assert.equal(
          await page.evaluate(() => globalThis.skellyPlayTest.engine.site?.practiceExitMark),
          'fixture_guide_exit',
          'the live guide uses the independently named content mark',
        );
        assert.equal(
          new URL(page.url()).searchParams.get('save-test'),
          '1',
          'the practice page asks for the save handle, so its absence below is evidence',
        );
        assert.equal(
          await page.evaluate(() => globalThis.skellySaveTest === undefined),
          true,
          'practice never creates a persistence owner',
        );
        await page.locator('#go').waitFor({ state: 'visible' });
        assert.equal(
          await page.locator('[data-tutorial-stage]').getAttribute('data-tutorial-stage'),
          'fixture_arrival',
          'the live guide renders its authored stage identity rather than a built-in stage',
        );
        const binding = await page.evaluate(async () => {
          const { inputBindings } = await import('/src/product/input.ts');
          const id = 'movement.forward';
          const original = inputBindings.chords(id);
          const cap = document.querySelector(`[data-tutorial-action="${id}"] kbd`);
          if (!cap || cap.textContent !== inputBindings.label(id)) {
            throw new Error('Practice hint must show the live binding');
          }
          const previous = cap.textContent;
          const replacement = ['KeyY', 'KeyU', 'KeyI', 'KeyO'].find(
            (code) => inputBindings.rebind(id, [{ code }]) === undefined && inputBindings.label(id) !== previous,
          );
          if (!replacement) {
            throw new Error('Fixture needs an available alternate binding');
          }
          return { id, original, previous };
        });
        await page.waitForFunction(async ({ id, previous }) => {
          const { inputBindings } = await import('/src/product/input.ts');
          const cap = document.querySelector(`[data-tutorial-action="${id}"] kbd`);
          return cap?.textContent === inputBindings.label(id) && cap.textContent !== previous;
        }, binding);
        const topics = await page.evaluate(() => skellyPlayTest.engine.site?.guidance?.steps[0]?.topics);
        const [controlsPage] = await Promise.all([
          page.waitForEvent('popup'),
          page.getByRole('link', { name: 'Practice controls', exact: true }).press('Enter'),
        ]);
        await controlsPage.locator('[data-input-action]').first().waitFor();
        const listed = await controlsPage
          .locator('[data-input-action]')
          .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-input-action')));
        assert.ok(topics?.length, 'the live guide has a first step with topics');
        assert.equal(
          await controlsPage.locator('#controls-search').evaluate((search) => search === document.activeElement),
          true,
          'arriving on a topic puts focus on the search',
        );
        assert.deepEqual(
          listed.toSorted(),
          topics.toSorted(),
          'practice opens the controls page on the step’s own actions',
        );
        await controlsPage.close();
        await page.evaluate(async ({ id, original }) => {
          const { inputBindings } = await import('/src/product/input.ts');
          if (inputBindings.rebind(id, original) !== undefined) {
            throw new Error('Binding restoration failed');
          }
        }, binding);
        const canHints = await page.evaluate(async () => {
          const { GuidedSteps: Tutorial } = await import(
            '/@stage/@skelly/presentation/internal/presentation/guidedSteps.ts'
          );
          const { mountGuidance: mountTutorial } = await import(
            '/@stage/@skelly/presentation/internal/ui/guidedSteps.ts'
          );
          const { Inventory } = await import('/@stage/@skelly/engine/internal/core/inventory.ts');
          const { HandlingQueue } = await import('/@stage/@skelly/engine/internal/core/handling.ts');
          const { Unpacking } = await import('/@stage/@skelly/engine/internal/game/unpacking.ts');
          const { dominantSide } = await import('/@stage/@skelly/engine/internal/core/character.ts');
          const { inputBindings } = await import('/src/product/input.ts');
          // Own fixture inventory: no injected progress or inventory changes in the playing session.
          const inventory = new Inventory(skellyPlayTest.engine.registry);
          const bag = inventory.create('hiking_backpack');
          const can = inventory.create('canned_beans');
          const opener = inventory.create('can_opener');
          const side = dominantSide(inventory.character);
          if (
            !(
              inventory.add(bag, { kind: 'worn' }) &&
              inventory.add(opener, { kind: 'hand', side: side === 'right' ? 'left' : 'right' }) &&
              inventory.add(can, { kind: 'hand', side })
            )
          ) {
            throw new Error('Can fixture must fit');
          }
          const definition = skellyPlayTest.engine.site?.guidance;
          if (!definition) {
            throw new Error('The live site has no guidance');
          }
          const lootTutorial = new Tutorial([0, 0, 0], 0, { x0: 20, x1: 21, z0: 20, z1: 21 }, definition);
          lootTutorial.observe({
            position: [8, 0, 0],
            yaw: 1,
            crouching: false,
            doorOpen: true,
            searched: false,
            looted: false,
            wielded: false,
            lightOn: false,
            litType: undefined,
            paused: false,
          });
          const tutorial = new Tutorial([0, 0, 0], 0, { x0: 20, x1: 21, z0: 20, z1: 21 }, definition);
          tutorial.observe({
            position: [8, 0, 0],
            yaw: 1,
            crouching: false,
            doorOpen: true,
            searched: true,
            looted: true,
            wielded: true,
            lightOn: false,
            litType: undefined,
            paused: false,
          });
          const queue = new HandlingQueue(inventory);
          const unpacking = new Unpacking(inventory, queue, () => [0, 0, 0], {
            opened: (type) => tutorial.opened(type),
          });
          skellyPlayTest.interceptFrames(() => true);
          try {
            const draw = mountTutorial(tutorial, () => undefined, inputBindings);
            const actions = () =>
              [...document.querySelectorAll('#tutorial-objective [data-tutorial-action]')].flatMap(
                (node) => node.getAttribute('data-tutorial-action') ?? [],
              );
            mountTutorial(
              lootTutorial,
              () => undefined,
              inputBindings,
            )({
              inventory,
              inventoryOpen: true,
              lightOn: false,
            });
            const loot = actions();
            const lootCaps = Object.fromEntries(
              [...document.querySelectorAll('#tutorial-objective [data-tutorial-action]')].map((node) => [
                node.getAttribute('data-tutorial-action'),
                node.querySelector('kbd')?.textContent,
              ]),
            );
            draw({ inventory, inventoryOpen: false, lightOn: false });
            const sealed = actions();
            if (unpacking.activate(can) !== undefined || queue.tick(queue.remaining).failed.length > 0) {
              throw new Error('Ordinary can activation must complete');
            }
            draw({ inventory, inventoryOpen: true, lightOn: false });
            const opened = actions();
            if (inventory.hands[side] !== can || !inventory.registry.items.get(can.type)?.serving) {
              throw new Error('Opening must retain the food vessel in hand');
            }
            draw({ inventory, inventoryOpen: false, lightOn: false });
            return {
              loot,
              lootCaps,
              labels: Object.fromEntries(loot.map((id) => [id, inputBindings.label(id)])),
              sealed,
              opened,
              eating: actions(),
              awaitingConsumption: tutorial.step.complete.all.some((id) =>
                tutorial.definition.rules.some((rule) => rule.id === id && rule.when.kind === 'consumed'),
              ),
            };
          } finally {
            skellyPlayTest.interceptFrames((now, frame) => frame(now));
          }
        });
        assert(canHints.loot.length > 0, 'open inventory offers loot actions');
        assert(
          canHints.loot.every((id) => canHints.lootCaps[id] === canHints.labels[id]),
          'open inventory loot actions use their live registry labels',
        );
        assert(canHints.sealed.includes('hand.use-off'), 'the held opener points to its hand activation');
        assert(canHints.opened.includes('inventory.activate'), 'open inventory offers held-item activation');
        assert(canHints.eating.includes('hand.use-dominant'), 'held food points back to hand activation');
        assert.equal(canHints.awaitingConsumption, true, 'opening and wielding alone are not consumption');
        const weaponsHints = await page.evaluate(async () => {
          const { GuidedSteps: Tutorial } = await import(
            '/@stage/@skelly/presentation/internal/presentation/guidedSteps.ts'
          );
          const { mountGuidance: mountTutorial } = await import(
            '/@stage/@skelly/presentation/internal/ui/guidedSteps.ts'
          );
          const { Inventory } = await import('/@stage/@skelly/engine/internal/core/inventory.ts');
          const { HandlingQueue } = await import('/@stage/@skelly/engine/internal/core/handling.ts');
          const { FirearmMechanics } = await import('/@stage/@skelly/engine/internal/game/firearmHandling.ts');
          const { InventoryScreen } = await import('/@stage/@skelly/presentation/internal/ui/inventoryScreen.ts');
          const { bindReach, standingChestMetres } = await import('/@stage/@skelly/engine/internal/core/reach.ts');
          const { Unpacking } = await import('/@stage/@skelly/engine/internal/game/unpacking.ts');
          const { inputBindings } = await import('/src/product/input.ts');
          const inventory = new Inventory(skellyPlayTest.engine.registry);
          const queue = new HandlingQueue(inventory);
          const definition = inventory.registry.layouts.get('tutorial')?.guidance;
          if (!definition) {
            throw new Error('The tutorial layout has no guidance');
          }
          const tutorial = new Tutorial([0, 0, 0], 0, { x0: 7, x1: 9, z0: 0, z1: 2 }, definition);
          tutorial.opened('canned_beans');
          tutorial.consumed('beans');
          tutorial.consumed('water_bottle');
          /** @type {GuidanceObservation} */
          const state = {
            position: [8, 0, 1],
            yaw: 1,
            crouching: true,
            doorOpen: true,
            searched: true,
            looted: true,
            wielded: true,
            lightOn: true,
            litType: undefined,
            paused: false,
          };
          tutorial.observe(state);
          tutorial.observe({ ...state, lightOn: false, paused: true });
          const presentation = { inventory, inventoryOpen: true, lightOn: false };
          const id = 'firearm.reload';
          const original = inputBindings.chords(id);
          const handlingChoiceButton = () => {
            const handlingChoice = definition.choices.find(
              (choice) =>
                tutorial.canChoose(choice.id) && definition.steps.some((step) => step.enabled.none.includes(choice.id)),
            );
            const choiceButton =
              handlingChoice && document.querySelector(`[data-tutorial-choice="${handlingChoice.id}"]`);
            if (!(choiceButton instanceof HTMLElement)) {
              throw new Error('The guide offers no handling choice');
            }
            return choiceButton;
          };
          skellyPlayTest.interceptFrames(() => true);
          try {
            const draw = mountTutorial(tutorial, () => undefined, inputBindings);
            draw(presentation);
            handlingChoiceButton().click();
            const branched = tutorial.step.complete.handling !== undefined;
            const bag = inventory.create('hiking_backpack');
            const box = inventory.create('cartridge_box_357_h_magnum');
            if (!(inventory.add(bag, { kind: 'worn' }) && inventory.add(box, { kind: 'hand', side: 'right' }))) {
              throw new Error('Weapons fixture must fit');
            }
            const unpack = new Unpacking(inventory, queue, () => [0, 1, 0], {
              unpacked: (type) => tutorial.weapons.unpackedAmmo(type),
            });
            if (unpack.activate(box) !== undefined || queue.tick(queue.remaining).failed.length > 0) {
              throw new Error('Ammunition unpack must complete');
            }
            const gun = inventory.create('revolver_357');
            if (!inventory.add(gun, { kind: 'hand', side: 'right' })) {
              throw new Error('Gun must fit');
            }
            tutorial.weapons.wielded(gun, inventory.registry);
            draw(presentation);
            const inspect = Boolean(document.querySelector('[data-tutorial-action="ui.inventory-toggle"]'));
            const firearms = new FirearmMechanics(inventory, queue, {
              blockSize: 0.5,
              pose: () => undefined,
              onEjection: () => undefined,
            });
            const openedDetails = (() => {
              const details = firearms.describe(gun);
              const inventoryRoot = document.createElement('div');
              document.body.append(inventoryRoot);
              const screen = new InventoryScreen(inventoryRoot, inventory, () => queue, {
                bindings: inputBindings,
                feet: () => [0, 1, 0],
                reach: bindReach({
                  inventory,
                  position: [0, 1, 0],
                  blockSize: 0.5,
                  chestHeightMetres: standingChestMetres(inventory.registry),
                  clock: skellyPlayTest.session.reach().player.clock,
                }),
                nearby: () => [],
                containers: () => [],
                distance: () => 0,
                entityDistance: () => 0,
                vehicleDistance: () => 0,
                dispatch: () => undefined,
                searching: () => false,
                notice: () => undefined,
                describe: (item) => {
                  tutorial.weapons.inspected(item, inventory.registry);
                  return firearms.describe(item);
                },
                workOptions: () => [],
                character: () => skellyPlayTest.session.character,
                body: () => skellyPlayTest.session.sim.body,
                needs: () => '',
              });
              let presented = false;
              try {
                screen.open();
                const gunRow = inventoryRoot.querySelector(`[data-uid="${gun.uid}"]`);
                if (!gunRow) {
                  throw new Error('The inventory screen does not list the gun');
                }
                gunRow.dispatchEvent(
                  new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }),
                );
                globalThis.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerType: 'mouse' }));
                const pane = inventoryRoot.querySelector('[data-pane="details"]');
                if (!(pane instanceof HTMLElement)) {
                  throw new Error('The inventory screen has no details pane');
                }
                presented =
                  pane.dataset.selectedUid === String(gun.uid) &&
                  details.length > 0 &&
                  details.every((line) => pane.textContent.includes(line));
              } finally {
                screen.close();
                inventoryRoot.remove();
              }
              return presented;
            })();
            presentation.inventoryOpen = false;
            draw(presentation);
            const before = document.querySelector(`[data-tutorial-action="${id}"] kbd`)?.textContent;
            const replacement = ['KeyY', 'KeyU', 'KeyO'].find(
              (code) => inputBindings.rebind(id, [{ code }]) === undefined && inputBindings.label(id) !== before,
            );
            if (!replacement) {
              throw new Error('Reload fixture needs an alternate binding');
            }
            draw(presentation);
            const rebound = document.querySelector(`[data-tutorial-action="${id}"] kbd`)?.textContent;
            return {
              branched,
              inspect,
              details: openedDetails,
              rebound: rebound === inputBindings.label(id) && rebound !== before,
            };
          } finally {
            inputBindings.rebind(id, original);
            skellyPlayTest.interceptFrames((now, frame) => frame(now));
          }
        });
        assert(
          Object.values(weaponsHints).every(Boolean),
          'optional weapons branch retains completion, ammunition details and live reload keycaps',
        );
        await page.click('#go');
        await page.waitForFunction(() => globalThis.skellyPlayTest?.session.sim.paused === false);
        await page.evaluate(async () => {
          const { GuidedSteps: Tutorial } = await import(
            '/@stage/@skelly/presentation/internal/presentation/guidedSteps.ts'
          );
          const { mountGuidance: mountTutorial } = await import(
            '/@stage/@skelly/presentation/internal/ui/guidedSteps.ts'
          );
          const { engine, session } = skellyPlayTest;
          // A separate observer starts at this lesson; the playing session still owns movement and stance.
          const { stageMarkArea } = await import('/@stage/@skelly/engine/internal/core/stageMarks.ts');
          const marks = engine.site?.playtestMarks;
          const exitMark = engine.site?.practiceExitMark;
          const guidance = engine.site?.guidance;
          if (!(marks && exitMark && guidance)) {
            throw new Error('The live site lacks its playtest marks, practice exit or guidance');
          }
          const exit = stageMarkArea(marks.beats, exitMark);
          const tutorial = new Tutorial([0, 0, 0], 0, exit, guidance);
          tutorial.opened('canned_beans');
          tutorial.consumed('beans');
          tutorial.consumed('water_bottle');
          /** @type {GuidanceObservation} */
          const prerequisites = {
            position: [8, 0, 0],
            yaw: 1,
            crouching: false,
            doorOpen: true,
            searched: true,
            looted: true,
            wielded: true,
            lightOn: true,
            litType: undefined,
            paused: false,
          };
          tutorial.observe(prerequisites);
          tutorial.observe({ ...prerequisites, lightOn: false });
          const { inputBindings } = await import('/src/product/input.ts');
          const draw = mountTutorial(tutorial, () => undefined, inputBindings);
          const observe = () => {
            tutorial.observe({
              ...prerequisites,
              position: session.body.pos,
              crouching: session.stance === 'crouching',
              lightOn: false,
            });
            draw({ inventory: session.inventory, inventoryOpen: false, lightOn: false });
            return tutorial.stage;
          };
          skellyPlayTest.interceptFrames(() => true);
          const { definition } = tutorial;
          /** @param {(typeof definition.rules)[number]['when']['kind']} kind */
          const stageFor = (kind) => {
            const stage = definition.steps.find((step) =>
              step.complete.all.some((id) =>
                definition.rules.some((rule) => rule.id === id && rule.when.kind === kind),
              ),
            );
            if (!stage) {
              throw new Error(`The guide has no ${kind} lesson`);
            }
            return stage.id;
          };
          const exitStage = stageFor('area');
          const pauseStage = stageFor('pause');
          globalThis.tutorialExitFixture = { tutorial, exit, observe, exitStage, pauseStage };
          if (observe() !== exitStage) {
            throw new Error('Exit fixture must begin with an unfinished escape lesson');
          }
        });
        const releaseForward = await holdAction(page, 'movement.forward');
        try {
          await page.evaluate(() => {
            const { session, input, engine } = skellyPlayTest;
            const { exit, observe } = tutorialExitFixture;
            const x = (exit.x0 + exit.x1) / 2;
            const z = (exit.z0 + exit.z1) / 2;
            /** @type {[number, number][]} */
            const targets = [
              [x, session.body.pos[2]],
              [x, z],
            ];
            for (const [targetX, targetZ] of targets) {
              let reached = false;
              for (let tick = 0; tick < 3600; tick++) {
                const dx = targetX - session.body.pos[0];
                const dz = targetZ - session.body.pos[2];
                if (Math.hypot(dx, dz) < 0.5) {
                  reached = true;
                  break;
                }
                input.controls.yaw = Math.atan2(-dx, -dz);
                engine.streamer.update(session.body.pos[0], session.body.pos[2]);
                session.frame(1 / 60);
                observe();
              }
              if (!reached) {
                throw new Error('Ordinary forward input must reach the exit via the west side of the station');
              }
            }
          });
        } finally {
          await releaseForward();
        }
        assert.equal(
          await page.evaluate(() => tutorialExitFixture.observe() === tutorialExitFixture.exitStage),
          true,
          'reaching the named destination without crouching is not enough',
        );
        await tapAction(page, 'player.crouch-toggle');
        assert.equal(
          await page.evaluate(async () => {
            const { PHYSICS_RATE } = await import('/@stage/@skelly/engine/session');
            const { session } = skellyPlayTest;
            session.frame(1 / PHYSICS_RATE);
            let stage = tutorialExitFixture.observe();
            const budget = Math.ceil((session.stanceTransition?.durationSimSeconds ?? 0) * PHYSICS_RATE) + 1;
            for (let tick = 0; tick < budget && session.stanceTransition; tick++) {
              session.frame(1 / PHYSICS_RATE);
              stage = tutorialExitFixture.observe();
            }
            skellyPlayTest.interceptFrames((now, frame) => frame(now));
            return stage === tutorialExitFixture.pauseStage;
          }),
          true,
          'ordinary crouch input at the named destination completes the exit lesson',
        );
        await page.evaluate(() => {
          document.dispatchEvent(new Event('visibilitychange'));
          globalThis.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
          const { session } = skellyPlayTest;
          session.sim.body.damageHealth(session.sim.body.health);
        });
        await page.waitForFunction(() => document.getElementById('death')?.hidden === false);
        const after = await page.evaluate(async (namespace) => {
          const { SaveStorage } = await import('/@stage/@skelly/presentation/internal/presentation/saveStorage.ts');
          const storage = new SaveStorage({ backend: 'indexeddb' });
          try {
            const record = await storage.load(namespace);
            if (!record) {
              throw new Error('The normal save vanished after practice');
            }
            return { namespace, generation: record.generation, payload: Array.from(record.payload) };
          } finally {
            storage.close();
          }
        }, saved.namespace);
        assert.deepEqual(after, saved, 'no checkpoint or death marker replaces the normal generation');
        assert.equal(
          await page.evaluate(
            (namespace) => Object.keys(localStorage).some((key) => key.startsWith(`skelly.dead-world:${namespace}:`)),
            saved.namespace,
          ),
          false,
        );
        // Native pointer activation of the death button is quarantined in #705; its root cause is unresolved.
        const practiceHref = page.url();
        await Promise.all([page.waitForEvent('load'), page.locator('#death button').press('Enter')]);
        await page.waitForFunction(() => globalThis.skellyPlayTest?.engine.site?.guidance !== undefined);
        assert.equal(page.url(), practiceHref, 'death in practice restarts practice on its own page');
        await page.click('#go');
        await page.locator('#overlay').waitFor({ state: 'hidden' });
        const confirmation = page.waitForEvent('dialog').then(async (dialog) => {
          assert.equal(dialog.type(), 'beforeunload');
          await dialog.accept();
        });
        await Promise.all([page.goBack(), confirmation]);
        await page.waitForFunction(
          () => globalThis.skellySaveTest?.saveState().ready && document.getElementById('startup-screen')?.hidden,
        );
        assert.equal(await page.locator('#continue').isEnabled(), true);
        assert.equal(
          await page.locator('#title-prompt').isHidden(),
          true,
          'saved-world choice hides the centre prompt',
        );
      } finally {
        await modelAudit.close();
      }
    },
  );

  await grouped(
    'recovery',
    'rejected pending replay reveals its error instead of leaving the loading screen up',
    async () => {
      const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
      try {
        await context.addInitScript(() => {
          sessionStorage.setItem('skelly.pending-replay', btoa('not a replay'));
        });
        const page = await context.newPage();
        await page.goto(url);
        await page.waitForFunction(() => document.querySelector('#errors')?.textContent.startsWith('Replay rejected:'));
        assert.equal(await page.locator('#startup-screen').isVisible(), false);
        assert.equal(await page.locator('#errors').isVisible(), true);
        assert.match((await page.locator('#errors').textContent()) ?? '', REPLAY_REJECTED);
      } finally {
        await context.close();
      }
    },
  );

  await grouped(
    'recovery',
    'persistence button alone requests once and updates status after an unavailable startup query',
    async () => {
      const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
      try {
        await context.addInitScript(() => {
          globalThis.persistenceRequests = 0;
          Object.defineProperties(navigator.storage, {
            persisted: { configurable: true, value: () => Promise.reject(new Error('query unavailable')) },
            persist: {
              configurable: true,
              value: () => {
                globalThis.persistenceRequests += 1;
                return Promise.resolve(true);
              },
            },
          });
        });
        const page = await context.newPage();
        await page.goto(url);
        await page.waitForFunction(() => globalThis.skellySaveTest?.saveState().ready, undefined, { timeout: 30_000 });
        await page.click('[data-menu-open="storage"]');
        const button = page.locator('#save-persist');
        assert.equal(await button.isVisible(), true, 'request remains reachable when state is unknown and API exists');
        const state = page.locator('#save-storage-state');
        const warning = page.locator('#save-eviction-warning');
        assert.notEqual(await state.getAttribute('data-persistent'), 'true');
        assert.equal(await warning.getAttribute('hidden'), null, 'the eviction warning is up until a grant');
        assert.equal(await page.evaluate(() => globalThis.persistenceRequests), 0);
        await button.focus();
        const detail = button.locator('[role="tooltip"]');
        assert.equal(await detail.isVisible(), true, 'focus exposes the persistence rule on its action');
        await button.click();
        await page.waitForFunction(
          () => document.querySelector('#save-storage-state')?.getAttribute('data-persistent') === 'true',
        );
        assert.notEqual(await warning.getAttribute('hidden'), null, 'a grant takes the warning down');
        assert.equal(
          await page.evaluate(() => globalThis.persistenceRequests),
          1,
          'one player click makes one native API call',
        );
        assert.equal(await button.isVisible(), false, 'granted status removes the request button');
        assert.equal(await detail.isVisible(), false, 'the persistence rule leaves with its action');
        assert.equal(
          await button.evaluate((action) => {
            action.blur();
            action.focus();
            return document.activeElement === action;
          }),
          false,
          'the hidden persistence action cannot retain keyboard focus',
        );
        assert.equal(await page.evaluate(() => globalThis.skellySaveTest.controller.storageStatus?.persistent), true);
        assert.equal(
          await page.evaluate(async () => (await globalThis.skellySaveTest.storage.status()).persistent),
          true,
        );
      } finally {
        await context.close();
      }
    },
  );

  await grouped('recovery', 'startup covers persistence action until save discovery finishes', async () => {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    try {
      await context.addInitScript(() => {
        globalThis.persistenceRequests = 0;
        globalThis.persistenceQueries = 0;
        Object.defineProperties(navigator.storage, {
          persisted: {
            configurable: true,
            value: () => {
              globalThis.persistenceQueries += 1;
              return Promise.reject(new Error('query unavailable'));
            },
          },
          persist: {
            configurable: true,
            value: () => {
              globalThis.persistenceRequests += 1;
              return Promise.resolve(true);
            },
          },
        });
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        let holdFirstDigest = true;
        crypto.subtle.digest = (...args) => {
          if (!holdFirstDigest) {
            return digest(...args);
          }
          holdFirstDigest = false;
          return new Promise((resolve, reject) => {
            globalThis.releasePersistenceIdentity = () => digest(...args).then(resolve, reject);
          });
        };
      });
      const page = await context.newPage();
      await page.goto(url);
      await page.waitForFunction(() => typeof globalThis.releasePersistenceIdentity === 'function');
      await page.waitForFunction(() => {
        const status = document.querySelector('#startup-screen #save-status');
        return Boolean(
          status?.textContent.trim() &&
            globalThis.skellySaveTest?.controller &&
            !globalThis.skellySaveTest.saveState().ready,
        );
      });
      assert.equal(await page.locator('#startup-screen').isVisible(), true, 'startup remains visible during discovery');
      assert.equal(
        await page.locator('#startup-screen #save-status').isVisible(),
        true,
        'discovery status is visible under the bar',
      );
      // The action sits on the storage page, so during discovery the way there is what must be out of reach.
      const storageLink = page.locator('[data-menu-open="storage"]');
      const button = page.locator('#save-persist');
      assert.equal(await button.isEnabled(), true);
      assert.equal(
        await page.evaluate(() => {
          const link = document.querySelector('[data-menu-open="storage"]');
          if (!link) {
            throw new Error('The storage link is absent');
          }
          const rect = link.getBoundingClientRect();
          return (
            document
              .elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
              ?.closest('#startup-screen') !== null
          );
        }),
        true,
        'startup screen covers the way to the action until discovery finishes',
      );
      assert.equal(
        await storageLink.evaluate((action) => {
          action.focus();
          return document.activeElement === action;
        }),
        false,
        'keyboard focus cannot reach the way to the action during discovery',
      );
      assert.equal(await page.evaluate(() => globalThis.persistenceQueries), 0, 'advisory status has not started');
      assert.equal(await page.evaluate(() => globalThis.persistenceRequests), 0);
      await page.evaluate(() => globalThis.releasePersistenceIdentity());
      await page.waitForFunction(
        () => globalThis.skellySaveTest?.saveState().ready && document.getElementById('startup-screen')?.hidden,
        undefined,
        { timeout: 30_000 },
      );
      assert.equal(await page.locator('#save-status').isVisible(), true, 'final discovery status is on the title card');
      assert.equal(await page.evaluate(() => globalThis.persistenceQueries), 1);
      await storageLink.click();
      assert.equal(await button.isVisible(), true, 'action is available after discovery finishes');
      await button.click();
      await page.waitForFunction(
        () => document.querySelector('#save-storage-state')?.getAttribute('data-persistent') === 'true',
      );
      assert.equal(await page.evaluate(() => globalThis.persistenceRequests), 1);
      assert.equal(await button.isVisible(), false, 'explicit grant removes the request action');
      assert.equal(await page.evaluate(() => globalThis.skellySaveTest.controller.storageStatus?.persistent), true);
      assert.equal(
        await page.evaluate(async () => (await globalThis.skellySaveTest.storage.status()).persistent),
        true,
      );
    } finally {
      await context.close();
    }
  });

  await grouped(
    'recovery',
    'title, loading mask, periodic checkpoint, and visible save-failure recovery',
    async (t) => {
      const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
      t.after(() => context.close());
      await observeFailures(context, browser, undefined, {
        tracePath: traceOf('loading'),
      });
      await context.addInitScript(installWorldMeshControl);
      const page = await context.newPage();
      /** @type {string[]} */
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await page.goto(url);
      await page.waitForFunction(() => globalThis.skellySaveTest?.saveState().ready, undefined, { timeout: 30_000 });
      await page.waitForFunction(() => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false');
      const pageAddress = new URL(page.url());
      const radiusLinks = (
        await page
          .locator('[data-view-distance]')
          .evaluateAll((links) =>
            links.map((link) =>
              link instanceof HTMLAnchorElement
                ? { radius: link.dataset.viewDistance, href: link.href }
                : { radius: undefined, href: undefined },
            ),
          )
      ).map(({ radius, href }) => {
        const expected = new URL(pageAddress);
        expected.hash = writeHash({ ...hashOf(pageAddress.hash), radius: Number(radius) });
        return href === expected.href;
      });
      assert(radiusLinks.length > 0, 'view-distance links are present');
      assert(radiusLinks.every(Boolean), 'each view-distance link preserves the current URL parameters');
      assert.equal(
        await page.locator('#startup-screen').isVisible(),
        false,
        'loading ends when the title screen is ready',
      );
      assert.equal(
        await page.locator('#overlay').evaluate((overlay) => overlay.classList.contains('startup-ready')),
        true,
      );
      assert.equal(
        await page
          .locator('#go')
          .evaluate(
            (go) =>
              [...go.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()).length,
          ),
        1,
        'the start hint has one text node',
      );
      const card = page.locator('#overlay .card');
      await page.setViewportSize({ width: 800, height: 200 });
      await page.waitForFunction(() => document.getElementById('card-scroll-down')?.hidden === false);
      await card.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
        element.dispatchEvent(new Event('scroll'));
      });
      await page.waitForFunction(
        () =>
          document.getElementById('card-scroll-up')?.hidden === false &&
          document.getElementById('card-scroll-down')?.hidden === true,
      );
      await card.evaluate((element) => {
        element.scrollTop = 0;
        element.dispatchEvent(new Event('scroll'));
      });
      await page.setViewportSize({ width: 800, height: 600 });
      const before = await page.evaluate(() => ({
        sessionBound: skellySaveTest.saveState().sessionBound,
        entered: skellySaveTest.controller.isEntered,
      }));
      assert.deepEqual(before, { sessionBound: false, entered: false });
      await pressAction(page, 'ui.inventory-toggle');
      await pressAction(page, 'movement.forward');
      await page.keyboard.press('F10');
      const after = await page.evaluate(() => ({
        sessionBound: skellySaveTest.saveState().sessionBound,
        entered: skellySaveTest.controller.isEntered,
        overlayHidden: document.getElementById('overlay')?.hidden,
      }));
      assert.equal(after.entered, false);
      assert.equal(after.sessionBound, false, 'title keys cannot construct a session');
      assert.equal(after.overlayHidden, false);

      await page.evaluate(() => {
        globalThis.holdWorldMeshes = true;
      });
      await page.click('#go');
      await page.waitForFunction(() => globalThis.skellyPlayTest !== undefined);
      assert.equal(
        await page.locator('#world-loading').isVisible(),
        true,
        'start click covers the view before meshes complete',
      );
      await page.waitForFunction(
        () => document.pointerLockElement !== null && document.getElementById('overlay')?.hidden === true,
      );
      const masked = await page.evaluate(async () => {
        const { realTimestamp } = await import('/@stage/@skelly/engine/sim');
        const { session, worldLoading, frame, engine } = globalThis.skellyPlayTest;
        const { time } = session.sim;
        const position = [...session.body.pos];
        const now = performance.now();
        for (let step = 1; step <= 3; step++) {
          frame(realTimestamp(now + step * 100));
        }
        return {
          ready: worldLoading.ready,
          paused: session.sim.paused,
          timeUnchanged: session.sim.time === time,
          positionUnchanged: session.body.pos.every((value, axis) => value === position[axis]),
          pending: engine.streamer.unmeshedColumns(
            session.body.pos[0],
            session.body.pos[2],
            engine.config.radiusChunks,
          ),
        };
      });
      assert.equal(masked.ready, false);
      assert(masked.pending > 0, 'the controlled mesh owner has actual unfinished work');
      assert.equal(masked.paused, true);
      assert.equal(masked.timeUnchanged, true, 'simulation does not advance behind the mask');
      assert.equal(masked.positionUnchanged, true);
      await page.evaluate(() => globalThis.releaseWorldMeshes());
      await waitForWorldLoaded(page);
      await page.setViewportSize({ width: 800, height: 200 });
      await page.evaluate(async () => {
        const filler = document.createElement('div');
        filler.id = 'scroll-cue-filler';
        filler.style.minHeight = '1000px';
        const overlayCard = document.querySelector('#overlay .card');
        if (!overlayCard) {
          throw new Error('The overlay has no card to fill');
        }
        overlayCard.append(filler);
        await Promise.resolve();
      });
      await page.waitForFunction(
        () => document.getElementById('overlay')?.hidden && document.getElementById('card-scroll-down')?.hidden,
      );
      await pressAction(page, 'ui.main-menu-toggle');
      await page.waitForFunction(() => document.getElementById('card-scroll-down')?.hidden === false);
      await pressAction(page, 'ui.main-menu-toggle');
      await page.waitForFunction(() => document.getElementById('overlay')?.hidden);
      await page.evaluate(() => {
        const filler = document.getElementById('scroll-cue-filler');
        if (!filler) {
          throw new Error('The scroll cue filler is gone');
        }
        filler.remove();
      });
      await page.setViewportSize({ width: 800, height: 600 });
      assert.equal(
        await page.locator('#world-loading').isVisible(),
        false,
        'the combined readiness signal clears the mask',
      );
      const canAdvance = await page.evaluate(async () => {
        const { realTimestamp } = await import('/@stage/@skelly/engine/sim');
        const { session, frame } = globalThis.skellyPlayTest;
        const { time } = session.sim;
        frame(realTimestamp(performance.now() + 100));
        return session.sim.time > time;
      });
      assert.equal(canAdvance, true, 'the same frame driver advances simulation after the mask clears');
      const schedule = await page.evaluate(async () => {
        const { controller, saveState } = skellySaveTest;
        // The interval play bound from content; the schedule below is expressed in it.
        const { checkpointIntervalSimSeconds: interval, worldOptions } = saveState();
        if (!(interval !== undefined && interval > 0)) {
          throw new Error(`play bound no positive checkpoint interval: ${interval}`);
        }
        if (!worldOptions) {
          throw new Error('play bound no world options');
        }
        const snapshot = globalThis.skellyPlayTest.captureSnapshot;
        let time = 0;
        let writes = 0;
        /** @type {number[]} */
        const measuredDurations = [];
        controller.storage.save = () => {
          writes += 1;
          return Promise.resolve({ generation: writes, slot: 'a', backend: 'indexeddb' });
        };
        const bindAtCurrentTime = () =>
          controller.bindSession(snapshot, () => time, worldOptions, {
            checkpointSimSeconds: interval,
            recordSnapshotDuration: (durationMs) => measuredDurations.push(durationMs),
          });
        bindAtCurrentTime();
        const samples = [];
        for (time of [0.999 * interval, interval, 2 * interval]) {
          controller.afterFrame();
          await new Promise((resolve) => setTimeout(resolve, 0));
          samples.push(writes);
        }
        time = interval;
        bindAtCurrentTime();
        for (time of [1.5 * interval, 2 * interval]) {
          controller.afterFrame();
          await new Promise((resolve) => setTimeout(resolve, 0));
          samples.push(writes);
        }
        time = 0;
        bindAtCurrentTime();
        time = 1.5 * interval; // the debug clock moved past the first scheduled checkpoint
        controller.rearmAutosaveAfterTimeSeek();
        const afterSeek = [];
        for (time of [1.5 * interval, 1.9 * interval, 2 * interval, 2.1 * interval]) {
          controller.afterFrame();
          await new Promise((resolve) => setTimeout(resolve, 0));
          afterSeek.push(writes);
        }
        return { samples, afterSeek, measuredDurations };
      });
      assert.deepEqual(schedule.samples, [0, 1, 2, 2, 3]);
      assert.deepEqual(schedule.afterSeek, [3, 3, 4, 4]);
      assert.equal(schedule.measuredDurations.length, 4);
      assert.ok(schedule.measuredDurations.every((duration) => Number.isFinite(duration) && duration >= 0));

      await page.evaluate(() => {
        const { controller } = skellySaveTest;
        controller.storage.save = () => Promise.reject(new DOMException('quota regression', 'QuotaExceededError'));
        controller.beforeSleep();
      });
      // The rejection settles within a few event-loop turns; a missing recovery UI fails here, not later.
      await page.waitForFunction(() => document.querySelector('#save-recovery')?.checkVisibility(), undefined, {
        timeout: 1000,
      });
      const failure = await page.evaluate(() => {
        const message = document.getElementById('save-recovery-message');
        const recovery = document.getElementById('save-recovery');
        const retry = document.getElementById('save-retry');
        const exportCurrent = document.getElementById('save-export-current');
        if (!(message && recovery && retry && exportCurrent)) {
          throw new Error('The save recovery panel is incomplete');
        }
        return {
          text: message.textContent,
          visible: recovery.checkVisibility(),
          retryHidden: retry.hidden,
          exportHidden: exportCurrent.hidden,
        };
      });
      assert.match(failure.text, QUOTA_ERROR);
      assert.equal(failure.visible, true);
      assert.equal(failure.retryHidden, false);
      assert.equal(failure.exportHidden, false);

      await page.keyboard.press('Escape');
      await page.evaluate(() => document.exitPointerLock());
      await page.waitForFunction(() => !document.pointerLockElement);
      const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save-export-current')]);
      assert.match(download.suggestedFilename(), CURRENT_EXPORT);
      assert.ok((await stat(await download.path())).size > 0);

      // Testers hand back metrics and a replay from the F9 card; this page runs without debug.
      await page.click('[data-menu-open="feedback"]');
      assert.equal(
        await page.locator('#playtest-export').isVisible(),
        true,
        'the F9 card offers the hand-back exports',
      );
      /** @param {string} button */
      const handBack = async (button) => {
        const [saved] = await Promise.all([page.waitForEvent('download'), page.click(button)]).catch(async (error) => {
          throw new Error(`${button}: ${await page.textContent('#playtest-export-status')}`, { cause: error });
        });
        const bytes = await readFile(await saved.path());
        assert.ok(bytes.length > 0, `${button} saves a non-empty file`);
        return bytes.toString('base64');
      };
      const files = {
        metrics: await handBack('#playtest-metrics-export'),
        replay: await handBack('#playtest-replay-export'),
      };
      await page.click('[data-menu-back]');
      const pageModules = {
        tools: '/@stage/@skelly/presentation/internal/presentation/playtestTools.ts',
        replays: '/@stage/@skelly/engine/input',
      };
      const kinds = await page.evaluate(
        async ({ metrics, replay, modules }) => {
          /** @param {string} base64 */
          const bytes = (base64) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
          const { loadMetrics } = await import(modules.tools);
          const { decodeInputReplay } = await import(modules.replays);
          const { config, attemptPolicy } = globalThis.skellyPlayTest.engine;
          if (!attemptPolicy) {
            throw new Error('The recorded run has no attempt policy');
          }
          const metricsText = new TextDecoder().decode(bytes(metrics));
          return {
            metrics: loadMetrics(config.seed, { getItem: () => metricsText }, attemptPolicy.limits) !== undefined,
            replay: await decodeInputReplay(bytes(replay), { contentLookup: () => true }).then(
              () => true,
              /** @param {unknown} error */
              (error) => String(error),
            ),
          };
        },
        { ...files, modules: pageModules },
      );
      assert.deepEqual(kinds, { metrics: true, replay: true }, 'each export reads back as its own kind of file');

      await page.evaluate(async () => {
        const { SaveStorageError } = await import('/@stage/@skelly/engine/save');
        const { controller } = skellySaveTest;
        controller.storage.save = () =>
          Promise.reject(new SaveStorageError('request-timeout', 'pre-commit request deadline'));
        controller.beforeSleep();
      });
      await page.waitForFunction(() => skellySaveTest.saveState().failure?.includes('pre-commit request deadline'));
      assert.equal(await page.locator('#save-retry').isVisible(), true, 'a pre-commit deadline still offers Retry');
      assert.equal(
        await page.locator('#save-reload').isVisible(),
        false,
        'a pre-commit deadline does not fence the session',
      );
      await page.evaluate(() => {
        skellySaveTest.controller.storage.save = async () => ({ generation: 99, slot: 'a', backend: 'indexeddb' });
      });
      await page.click('#save-retry');
      await page.waitForFunction(() => {
        const save = skellySaveTest.saveState();
        return !save.failure && save.savedGeneration === 99;
      });

      const stale = await page.evaluate(async () => {
        const { SaveStorageError } = await import('/@stage/@skelly/engine/save');
        const { controller, saveState } = skellySaveTest;
        let attempts = 0;
        let captures = 0;
        const snapshot = globalThis.skellyPlayTest.captureSnapshot;
        const { worldOptions } = saveState();
        if (!worldOptions) {
          throw new Error('play bound no world options');
        }
        controller.bindSession(
          () => {
            captures += 1;
            return snapshot();
          },
          () => 0,
          worldOptions,
          { checkpointSimSeconds: 1 },
        );
        controller.storage.save = () => {
          attempts += 1;
          return Promise.reject(new SaveStorageError('stale', 'fixture stale base'));
        };
        controller.beforeSleep();
        await Promise.resolve();
        const refusal = { ...saveState(), canSave: controller.canSaveCurrentGame };
        controller.beforeSleep();
        document.getElementById('save-retry')?.click();
        await Promise.resolve();
        return { attempts, captures, refusal, after: { ...saveState(), canSave: controller.canSaveCurrentGame } };
      });
      assert.equal(stale.attempts, 1, 'a stale refusal prevents later storage writes');
      assert.equal(stale.captures, 1, 'later save triggers do not capture another snapshot');
      assert.ok(stale.refusal.failure, 'the stale refusal is visible to the player');
      assert.equal(stale.refusal.canSave, false);
      assert.equal(stale.after.canSave, false);
      assert.equal(await page.locator('#save-reload').isVisible(), true, 'a stale session offers Reload');
      assert.equal(await page.locator('#save-retry').isVisible(), false, 'Retry cannot clear a stale fence');
      const [staleExport] = await Promise.all([page.waitForEvent('download'), page.click('#save-export-current')]);
      assert.match(staleExport.suggestedFilename(), CURRENT_EXPORT);
      assert.ok((await stat(await staleExport.path())).size > 0, 'the fenced session still exports its live snapshot');
      assert.deepEqual(pageErrors, []);

      const faultPage = await context.newPage();
      await faultPage.goto(url);
      await faultPage.waitForFunction(() => globalThis.skellySaveTest?.saveState().ready);
      await faultPage.evaluate(() => {
        globalThis.holdWorldMeshes = true;
      });
      await faultPage.click('#go');
      await faultPage.waitForFunction(() => Boolean(globalThis.skellyPlayTest));
      await faultPage.evaluate(() => globalThis.failWorldMesh());
      await faultPage.waitForFunction(() => globalThis.skellyPlayTest.worldLoading.state === 'failed');
      assert.equal(
        await faultPage.locator('#world-loading').isVisible(),
        true,
        'failed loading never exposes the scene',
      );
      assert.equal(
        await faultPage.locator('#world-loading-reload').isVisible(),
        true,
        'failed loading offers recovery',
      );
      assert.match((await faultPage.locator('#world-loading-message').textContent()) ?? '', LOADING_WORKER_FAILURE);
    },
  );

  // The rowless run boots in a context of its own: beside another live world, a slow runner stalls its loading.
  await grouped(
    'debug',
    'a run without a layout row allocates no attempt recorder and never touches metrics storage',
    async (t) => {
      const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
      t.after(() => context.close());
      await observeFailures(context, browser, undefined, { tracePath: traceOf('rowless') });
      const rowless = await context.newPage();
      /** @type {string[]} */
      const pageErrors = [];
      rowless.on('pageerror', (error) => pageErrors.push(error.message));
      const rowlessUrl = new URL(url);
      rowlessUrl.searchParams.set('start-mod', JSON.stringify(WEATHERING_TEST_START));
      const rowlessHash = { ...hashOf(rowlessUrl.hash), debug: true };
      rowlessUrl.hash = writeHash(rowlessHash);
      await rowless.addInitScript((key) => {
        globalThis.metricsStorageCalls = [];
        for (const method of /** @type {const} */ (['getItem', 'setItem'])) {
          const original = Storage.prototype[method];
          Object.defineProperty(Storage.prototype, method, {
            /**
             * @this {Storage}
             * @param {string[]} args
             */
            value(...args) {
              if (args[0] === key) {
                globalThis.metricsStorageCalls.push(method);
                throw new Error('rowless run accessed attempt metrics storage');
              }
              return Reflect.apply(original, this, args);
            },
          });
        }
      }, metricsStorageKey(rowlessHash.seed));
      await rowless.goto(rowlessUrl.href);
      await rowless.waitForFunction(() => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false');
      await rowless.click('#go');
      await rowless.waitForFunction(() => Boolean(globalThis.skellyPlayTest));
      await waitForWorldLoaded(rowless);
      const unrecorded = await rowless.evaluate(async () => {
        const { realTimestamp } = await import('/@stage/@skelly/engine/sim');
        const witness = globalThis.skellyPlayTest;
        witness.interceptFrames(() => true);
        witness.frame(realTimestamp(performance.now() + 10_000));
        const measurement = witness.measureSnapshot();
        return {
          policy: witness.engine.attemptPolicy,
          recorderAbsent: witness.recording === undefined,
          storageCalls: globalThis.metricsStorageCalls,
          diagnosticWorked: measurement.batchCount > 0 && measurement.netStateUnchanged,
        };
      });
      assert.equal(unrecorded.policy, undefined);
      assert.equal(unrecorded.recorderAbsent, true, 'a rowless run allocates no attempt recorder');
      assert.deepEqual(unrecorded.storageCalls, [], 'neither startup nor periodic frames access metrics storage');
      assert.equal(unrecorded.diagnosticWorked, true, 'snapshot diagnostics remain available without a recorder');
      assert.equal(await rowless.locator('#playtest-metrics-export').isDisabled(), true);
      assert.equal(await rowless.locator('#playtest-replay-export').isEnabled(), true);
      assert.deepEqual(pageErrors, []);
    },
  );

  await grouped(
    'recovery',
    'retry saves the latest capture rather than restoring an older failed snapshot',
    async () => {
      const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
      const page = await context.newPage();
      /** @type {string[]} */
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await page.goto(url);
      await page.waitForFunction(() => globalThis.skellySaveTest?.saveState().ready, undefined, { timeout: 30_000 });
      await page.waitForFunction(() => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false');
      await page.click('#go');
      await page.waitForFunction(() => globalThis.skellyPlayTest !== undefined);

      const race = await page.evaluate(async () => {
        const { controller, storage, saveState } = skellySaveTest;
        const realSave = Object.getPrototypeOf(storage).save.bind(storage);
        const { worldOptions, checkpointIntervalSimSeconds } = saveState();
        if (!(worldOptions && checkpointIntervalSimSeconds)) {
          throw new Error('The started game has no world options or checkpoint schedule');
        }
        const sourceSnapshot = globalThis.skellyPlayTest.captureSnapshot;
        let health = 90;
        let time = 0;
        let calls = 0;
        /** @type {PromiseWithResolvers<void>} */
        const { promise: secondWrite, resolve: releaseSecond } = Promise.withResolvers();
        const latestSnapshot = () => {
          const snapshot = structuredClone(sourceSnapshot());
          snapshot.character.simulation.body.health = health;
          return snapshot;
        };
        controller.bindSession(latestSnapshot, () => time, worldOptions, {
          checkpointSimSeconds: checkpointIntervalSimSeconds,
        });
        storage.save = async (saveNamespace, encode, options) => {
          calls += 1;
          const call = calls;
          if (call === 1) {
            throw new DOMException('retry race quota', 'QuotaExceededError');
          }
          if (call === 2) {
            await secondWrite;
          }
          return realSave(saveNamespace, encode, options);
        };

        controller.beforeSleep();
        for (let attempt = 0; saveState().writing && attempt < 200; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        if (saveState().writing) {
          throw new Error('The refused save did not settle');
        }
        health = 60;
        time = 1;
        controller.beforeSleep();
        for (let attempt = 0; calls < 2 && attempt < 200; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        if (calls < 2) {
          throw new Error('The retry save did not begin');
        }
        health = 30;
        time = 2;
        controller.beforeSleep();
        const { queued } = saveState();
        if (!queued) {
          throw new Error('The latest capture was not queued behind the retry');
        }
        const queuedBeforeRetry = queued.snapshot.character.simulation.body.health;
        globalThis.skellyRetryRace = { releaseSecond };
        return { queuedBeforeRetry };
      });

      await page.keyboard.press('Escape');
      await page.evaluate(() => document.exitPointerLock());
      await page.waitForFunction(() => !document.pointerLockElement);
      await page.click('#save-retry');
      const retryState = await page.evaluate(() => {
        const { failure, queued } = skellySaveTest.saveState();
        if (!queued) {
          throw new Error('The retry dropped the queued capture');
        }
        return { failure, queuedHealth: queued.snapshot.character.simulation.body.health };
      });
      assert.equal(retryState.failure, '');
      assert.equal(retryState.queuedHealth, 30);
      await page.evaluate(() => {
        const retryRace = globalThis.skellyRetryRace;
        if (!retryRace) {
          throw new Error('The retry race lost its release handle');
        }
        retryRace.releaseSecond();
        globalThis.skellyRetryRace = undefined;
      });
      await page.waitForFunction(
        () => {
          const { writing, queued } = skellySaveTest.saveState();
          return !(writing || queued);
        },
        undefined,
        { timeout: 30_000 },
      );
      const saved = await page.evaluate(async () => {
        const { storage, namespace, identity } = skellySaveTest;
        const loaded = await storage.load(namespace);
        const identityValue = await identity();
        if (!(loaded && identityValue)) {
          throw new Error('The retried save or its identity is missing');
        }
        return {
          payload: Array.from(loaded.payload),
          identity: identityValue.components,
        };
      });
      const decoded = await decodeSave(Uint8Array.from(saved.payload), {
        version: saved.identity,
        contentLookup: () => true,
      });
      assert.equal(race.queuedBeforeRetry, 30);
      assert.equal(decoded.snapshot.character.simulation.body.health, 30);
      assert.deepEqual(pageErrors, []);
      await context.close();
    },
  );

  await grouped('debug', 'a debug run neither writes nor loads a save unless save is also set', async () => {
    /** @param {HashState} extra */
    const withHash = (extra) => {
      const target = new URL(url);
      target.hash = writeHash({ ...hashOf(target.hash), ...extra });
      return target.href;
    };
    /** @param {Page} page */
    const enterAndCheckpoint = async (page) => {
      await page.waitForFunction(() => globalThis.skellySaveTest?.saveState().ready, undefined, { timeout: 30_000 });
      await page.waitForFunction(() => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false');
      await page.click('#go');
      await page.waitForFunction(() => globalThis.skellyPlayTest !== undefined);
      return page.evaluate(async () => {
        const { controller, storage, saveState } = skellySaveTest;
        const busy = () => {
          const { writing, queued } = saveState();
          return writing || queued !== undefined;
        };
        controller.beforeSleep();
        for (let attempt = 0; busy() && attempt < 400; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        if (busy()) {
          throw new Error('The checkpoint did not settle');
        }
        const canSave = controller.canSaveCurrentGame;
        const generation = saveState().savedGeneration;
        controller.halt();
        return {
          namespaces: await storage.listNamespaces(),
          canSave,
          ...(canSave ? { generation } : {}),
        };
      });
    };
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    await context.addInitScript(() => {
      globalThis.saveControllerFrames = 0;
      const countFrame = () => {
        globalThis.saveControllerFrames += 1;
        requestAnimationFrame(countFrame);
      };
      requestAnimationFrame(countFrame);
    });
    try {
      /** @type {string[]} */
      const pageErrors = [];
      const debugPage = await context.newPage();
      debugPage.on('pageerror', (error) => pageErrors.push(error.message));
      await debugPage.goto(withHash({ debug: true }));
      await debugPage.waitForFunction(() => globalThis.skellySaveTest?.saveState().ready, undefined, {
        timeout: 30_000,
      });
      // With no save, the new character choice and its start button still lead the card, above the controls link.
      const order = await debugPage.evaluate(() => {
        /** @param {string} id */
        const box = (id) => {
          const element = document.getElementById(id);
          if (!element) {
            throw new Error(`The title card has no #${id}`);
          }
          return element.getBoundingClientRect();
        };
        const link = box('open-controls');
        return ['new-character-options', 'go'].map((id) => {
          const rect = box(id);
          return { id, shown: rect.height > 0, beforeLink: rect.bottom <= link.top };
        });
      });
      assert.deepEqual(order, [
        { id: 'new-character-options', shown: true, beforeLink: true },
        { id: 'go', shown: true, beforeLink: true },
      ]);
      assert.equal(await debugPage.locator('#title-prompt').isVisible(), true, 'fresh title has a centre start prompt');
      const unsaved = await enterAndCheckpoint(debugPage);
      assert.deepEqual(unsaved, { namespaces: [], canSave: false });
      await debugPage.close();

      const savingPage = await context.newPage();
      savingPage.on('pageerror', (error) => pageErrors.push(error.message));
      await savingPage.goto(withHash({ debug: true, save: true }));
      const saved = await enterAndCheckpoint(savingPage);
      assert.equal(saved.canSave, true);
      assert.equal(saved.namespaces.length, 1);
      await savingPage.close();

      const refusedPage = await context.newPage();
      await refusedPage.addInitScript(
        ({ namespace, generation }) => {
          sessionStorage.setItem(`skelly.restore-refusal:${namespace}:${generation}`, 'Refused save fixture');
        },
        { namespace: saved.namespaces[0], generation: saved.generation },
      );
      await refusedPage.goto(withHash({ debug: true, save: true }));
      await refusedPage.waitForFunction(() => globalThis.skellySaveTest?.saveState().ready, undefined, {
        timeout: 30_000,
      });
      const refusalHint = refusedPage.locator('#save-refusal-hint');
      assert.equal(await refusalHint.isVisible(), true, 'a refused save leaves a visible centre hint');
      assert.match(
        (await refusalHint.textContent()) ?? '',
        REFUSED_SAVE_FIXTURE,
        'the centre hint repeats the refusal',
      );
      assert.equal(
        await refusalHint.evaluate((hint) => {
          const overlay = document.querySelector('#overlay');
          if (!overlay) {
            throw new Error('The refused-save title has no overlay');
          }
          return Number(getComputedStyle(hint).zIndex) > Number(getComputedStyle(overlay).zIndex);
        }),
        true,
        'the centre hint paints above the refused-save overlay',
      );
      for (const [width, height, scale, shown] of /** @type {const} */ ([
        [1280, 720, 1, true],
        [960, 540, 1, true],
        [960, 540, 1.6, false],
        [480, 300, 1, false],
      ])) {
        await refusedPage.setViewportSize({ width, height });
        const hint = await refusalHint.locator('p').evaluate((text, uiScale) => {
          document.documentElement.style.setProperty('--ui-scale', String(uiScale));
          const bounds = text.getBoundingClientRect();
          const card = document.querySelector('#overlay .card')?.getBoundingClientRect();
          return { shown: bounds.width > 0, clear: card !== undefined && bounds.right <= card.left };
        }, scale);
        const at = `${width}x${height}, text at ${scale}`;
        assert.equal(hint.shown, shown, `the hint shows only where it has room (${at})`);
        assert.equal(hint.clear, true, `the hint leaves the recovery choices clear (${at})`);
      }
      await refusedPage.close();

      const reloaded = await context.newPage();
      reloaded.on('pageerror', (error) => pageErrors.push(error.message));
      await reloaded.goto(withHash({ debug: true }));
      await reloaded.waitForFunction(() => globalThis.skellySaveTest?.saveState().ready, undefined, {
        timeout: 30_000,
      });
      assert.equal(await reloaded.evaluate(() => skellySaveTest.controller.restored === undefined), true);
      assert.equal(await reloaded.locator('#continue').isHidden(), true);
      const statusInCard = await reloaded.evaluate(() => {
        const card = document.querySelector('#overlay .card');
        const choices = document.getElementById('title-choice');
        const status = document.getElementById('save-status');
        const storage = document.querySelector('[data-menu-open="storage"]');
        if (!(card && choices && status && storage instanceof HTMLElement)) {
          throw new Error('The title card is incomplete');
        }
        // Stands in for a world list longer than the card.
        choices.style.minHeight = '200vh';
        const inCard = () => {
          const [text, view] = [status.getBoundingClientRect(), card.getBoundingClientRect()];
          return text.height > 0 && text.top >= view.top && text.bottom <= view.bottom;
        };
        card.scrollTop = 0;
        const before = inCard();
        storage.click();
        // This page shows the status too, and focusing it again would not scroll.
        status.focus();
        document.getElementById('overlay')?.dispatchEvent(new Event('menu-problem'));
        const after = inCard();
        choices.style.minHeight = '';
        return { before, after };
      });
      assert.deepEqual(
        statusInCard,
        { before: false, after: true },
        'a problem that closes a page is on screen under a long list',
      );
      const disabled = await reloaded.evaluate(async () => {
        const { storage, saveState } = skellySaveTest;
        const status = document.getElementById('save-status');
        const persist = document.getElementById('save-persist');
        if (!(status && persist)) {
          throw new Error('The title has no save status or persist control');
        }
        const before = status.textContent;
        // A run with saving off shows its debug-run reason as the save status.
        const { savingEnabled, statusText } = saveState();
        const showsDebugMessage = !savingEnabled && Boolean(statusText) && before.includes(statusText);
        let storageTouched = false;
        const tripwire = () => {
          storageTouched = true;
          return Promise.reject(new Error('A run with saving off touched save storage'));
        };
        storage.requestPersistence = tripwire;
        storage.status = tripwire;
        const { hidden } = persist;
        const inputFrame = globalThis.saveControllerFrames;
        persist.click();
        while (globalThis.saveControllerFrames <= inputFrame) {
          await new Promise(requestAnimationFrame);
        }
        return {
          showsDebugMessage,
          unchanged: status.textContent === before,
          hidden,
          storageTouched,
        };
      });
      assert.deepEqual(disabled, { showsDebugMessage: true, unchanged: true, hidden: true, storageTouched: false });
      assert.deepEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  for (const group of saveControllerGroups) {
    assert(seenGroups.has(group), `save-controller group has no registered cases: ${group}`);
  }
} finally {
  await browser.close();
  await server.close();
}
