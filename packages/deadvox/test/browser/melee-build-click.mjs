// biome-ignore-all lint/correctness/noNodejsModules: standalone browser contract starts Vite and Chrome
// biome-ignore-all lint/performance/noAwaitInLoops: post modes are tested sequentially against one running page
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Node's test runner owns these assertions
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchChromium } from './chromium.mjs';
import { gameUrl, minimumViewRadiusM } from './gameUrl.mjs';
import { pressAction, tapAction } from './input-actions.mjs';
import { dispatchMenuPointerClick, dispatchMenuPointerMove } from './menu-pointer.mjs';
import { waitForSimulation } from './simulation-wait.mjs';
import { browserStageUrl } from './stage-mode.mjs';
import { createStageServer, listeningPort } from './stageServer.mjs';

const projectRoot = fileURLToPath(new URL('../..', import.meta.url));
const groups = ['window', 'native-inputs', 'debug-overlays', 'build-strike'];
const [, , group] = process.argv;
assert(group !== undefined && groups.includes(group), `usage: melee-build-click.mjs <${groups.join('|')}>`);
const vite = await createStageServer({
  root: projectRoot,
  configFile: fileURLToPath(new URL('../../vite.config.ts', import.meta.url)),
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0 },
});
// The step's bound covers every phase; the log's timestamps on these lines show which one spends it.
/** @param {string} name */
const phase = (name) => process.stdout.write(`MELEE_BUILD_CLICK_PHASE ${name}\n`);
let browser;
try {
  phase('server');
  await vite.listen();
  const port = listeningPort(vite);
  phase('browser-launch');
  browser = await launchChromium('melee-build-click', { headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // Each selector loads its own world, so each CI step has a separate startup budget.
  phase('menu');
  await page.goto(
    browserStageUrl(
      'melee-build-click',
      gameUrl(`http://127.0.0.1:${port}`, {
        startMod: 'skelly.deadvox.scenario.test-house.window-look',
        harness: { 'play-test': 1 },
        hash: {
          debug: true,
          seed: 73,
          radius: minimumViewRadiusM,
          actorposetrace: group === 'native-inputs' || group === 'debug-overlays',
        },
      }),
    ),
    {
      waitUntil: 'domcontentloaded',
    },
  );
  await page.waitForFunction(() => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false');
  phase('enter');
  await page.locator('#go').click();
  await page.waitForFunction(() => Boolean(globalThis.skellyPlayTest));
  phase('play-handle');
  await page.evaluate(() => {
    const runtime = globalThis.skellyPlayTest;
    const { debugTools } = runtime;
    if (!debugTools) {
      throw new Error('The melee stage needs a debug run');
    }
    globalThis.d7Observed = {
      starts: [],
      initialAim: { yaw: runtime.input.controls.yaw, pitch: runtime.input.controls.pitch },
    };
    const begin = runtime.session.playerCombat.beginMeleeSwing.bind(runtime.session.playerCombat);
    runtime.session.playerCombat.beginMeleeSwing = (start) => {
      const result = begin(start);
      globalThis.d7Observed.starts.push({
        result,
        build: debugTools.buildOn,
        armed: start.profile !== 'fists',
      });
      return result;
    };
  });

  await page.waitForFunction(
    () => globalThis.skellyPlayTest.input.locked && !globalThis.skellyPlayTest.input.menuPointer,
  );
  phase('pointer-locked');
  const checkNativeInputs = async () => {
    phase('build-click');
    if (group === 'native-inputs') {
      await page.evaluate(() => {
        globalThis.d7Observed.starts = [];
        globalThis.d7Observed.buildStaminaBefore = globalThis.skellyPlayTest.session.sim.needs.stamina;
      });
      await pressAction(page, 'debug.build-toggle');
      assert.equal(await page.evaluate(() => globalThis.skellyPlayTest.debugTools?.buildOn), true);
      const buildInputFrame = await page.evaluate(() => globalThis.skellyPlayTest.session.sim.time);
      await page.mouse.click(640, 360);
      await page.waitForFunction((before) => globalThis.skellyPlayTest.session.sim.time > before, buildInputFrame);
      const build = await page.evaluate(() => ({
        locked: globalThis.skellyPlayTest.input.locked,
        menu: globalThis.skellyPlayTest.input.menuPointer,
        build: globalThis.skellyPlayTest.debugTools?.buildOn,
        starts: globalThis.d7Observed.starts,
        staminaBefore: globalThis.d7Observed.buildStaminaBefore,
        staminaAfter: globalThis.skellyPlayTest.session.sim.needs.stamina,
      }));
      await test('A native build-mode click is editor-only: no melee action and no stamina cost', () => {
        assert.equal(build.locked, true);
        assert.equal(build.menu, false);
        assert.equal(build.build, true);
        assert.deepEqual(build.starts, []);
        assert.ok(build.staminaBefore !== undefined, 'stamina was read before the click');
        assert.ok(
          build.staminaAfter >= build.staminaBefore,
          'editor input cannot spend stamina while recovery continues',
        );
      });
    }
  };
  const checkBuildStrike = async () => {
    const downwardFrame = await page.evaluate(() => {
      // Break adjacent flooring, not our footing.
      Object.assign(globalThis.skellyPlayTest.input.controls, globalThis.d7Observed.initialAim);
      globalThis.skellyPlayTest.input.controls.yaw += Math.PI / 2;
      globalThis.skellyPlayTest.input.controls.pitch = -Math.PI / 3;
      return globalThis.skellyPlayTest.session.sim.time;
    });
    await waitForSimulation(
      page,
      (before) => {
        const { sim } = globalThis.skellyPlayTest.session;
        return { time: sim.time, paused: sim.paused, reached: sim.time > before };
      },
      downwardFrame,
      {
        seconds: 1,
        label: 'the build-strike look applies',
        record: (line) => process.stdout.write(`MELEE_BUILD_CLICK ${line}\n`),
      },
    );
    await pressAction(page, 'debug.build-damage');
    await waitForSimulation(
      page,
      () => {
        const { session, engine } = globalThis.skellyPlayTest;
        const { entries } = engine.simulationWorld.blockDamage.snapshotState();
        return { time: session.sim.time, paused: session.sim.paused, reached: entries.length > 0, entries };
      },
      undefined,
      {
        seconds: 1,
        label: 'the build strike stores damage',
        record: (line) => process.stdout.write(`MELEE_BUILD_CLICK ${line}\n`),
      },
    );
    const damaged = await page.evaluate(async (numberTextModule) => {
      const { simulationWorld: world, registry } = globalThis.skellyPlayTest.engine;
      const [entry] = world.blockDamage.snapshotState().entries;
      if (!entry) {
        throw new Error('The build strike stored no block damage');
      }
      const blockId = world.getBlock(...entry.cell);
      if (typeof blockId !== 'number') {
        throw new Error('The damaged cell is not loaded');
      }
      const block = registry.blocks[blockId];
      if (!block) {
        throw new Error('The damaged cell holds no registered block');
      }
      const material = registry.blockMaterials.get(block.material);
      if (!material) {
        throw new Error(`Block material ${block.material} is not registered`);
      }
      const { decimalText } = await import(numberTextModule);
      globalThis.d7ToolDamage = { ...entry, text: decimalText(entry.damage) };
      return { damage: entry.damage, durability: material.durability, solid: block.solid };
    }, '/@stage/@skelly/engine/internal/core/numberText.ts');
    await waitForSimulation(
      page,
      () => {
        const { session } = globalThis.skellyPlayTest;
        return {
          time: session.sim.time,
          paused: session.sim.paused,
          reached: Boolean(document.querySelector('#hud')?.textContent.includes(globalThis.d7ToolDamage.text)),
        };
      },
      undefined,
      {
        seconds: 1,
        label: 'the build strike damage reaches the HUD',
        record: (line) => process.stdout.write(`MELEE_BUILD_CLICK ${line}\n`),
      },
    );
    await pressAction(page, 'debug.build-destroy');
    await waitForSimulation(
      page,
      () => {
        const { session, engine } = globalThis.skellyPlayTest;
        return {
          time: session.sim.time,
          paused: session.sim.paused,
          reached: engine.simulationWorld.getBlock(...globalThis.d7ToolDamage.cell) === 0,
        };
      },
      undefined,
      {
        seconds: 1,
        label: 'the build strike removes the terrain',
        record: (line) => process.stdout.write(`MELEE_BUILD_CLICK ${line}\n`),
      },
    );
    const tool = await page.evaluate(() => ({
      remainingDamage: globalThis.skellyPlayTest.engine.simulationWorld.blockDamage.get(globalThis.d7ToolDamage.cell),
      starts: globalThis.d7Observed.starts,
    }));
    await test('Gated build strike keys show stored partial damage and remove terrain without a melee swing', () => {
      assert.equal(damaged.solid, true);
      assert.ok(damaged.damage > 0 && damaged.damage < damaged.durability);
      assert.equal(tool.remainingDamage, undefined);
      assert.deepEqual(tool.starts, []);
    });
  };
  const assignFirstInventoryItemToQuickbarSlot = async () => {
    await pressAction(page, 'ui.inventory-toggle');
    const item = page.locator('#inventory .inv-item').first();
    await item.scrollIntoViewIfNeeded();
    const bounds = await item.boundingBox();
    assert.ok(bounds, 'inventory has an item to assign');
    const cursor = await page.evaluate(() => {
      const { input } = globalThis.skellyPlayTest;
      return { x: input.cursorX, y: input.cursorY };
    });
    await page.evaluate(dispatchMenuPointerMove, {
      canvasSelector: '#view',
      movementX: bounds.x + bounds.width / 2 - cursor.x,
      movementY: bounds.y + bounds.height / 2 - cursor.y,
    });
    await page.evaluate(dispatchMenuPointerClick, { canvasSelector: '#view' });
    await page.waitForFunction(() => globalThis.skellyPlayTest.screen.selected !== undefined);
    await pressAction(page, 'quickbar.assign.1');
    await page.waitForFunction(() => globalThis.skellyPlayTest.session.quickbar.slots[0] !== null);
    await pressAction(page, 'ui.inventory-toggle');
    await page.locator('#inventory').waitFor({ state: 'hidden' });
    const assignedFrame = await page.evaluate(() => globalThis.skellyPlayTest.session.sim.time);
    await page.waitForFunction((before) => globalThis.skellyPlayTest.session.sim.time > before, assignedFrame);
    await page.waitForFunction(() => Boolean(document.querySelector('#quickbar .qb-slot:not(.qb-empty)')));
  };
  const checkCombatInputs = async () => {
    phase('combat-click');
    await pressAction(page, 'debug.build-toggle');
    assert.equal(await page.evaluate(() => globalThis.skellyPlayTest.debugTools?.buildOn), false);
    await page.evaluate(() => {
      globalThis.d7Observed.starts = [];
      globalThis.d7Observed.combatStaminaBefore = globalThis.skellyPlayTest.session.sim.needs.stamina;
    });
    await page.mouse.down({ button: 'right' });
    await page.waitForFunction(() => globalThis.skellyPlayTest.input.controls.rightMouseActionHeld);
    await page.mouse.click(640, 360);
    await page.waitForFunction(() => globalThis.d7Observed.starts.length > 0);
    await page.mouse.up({ button: 'right' });
    const combat = await page.evaluate(() => ({
      starts: globalThis.d7Observed.starts,
      staminaBefore: globalThis.d7Observed.combatStaminaBefore,
      staminaAfter: globalThis.skellyPlayTest.session.sim.needs.stamina,
    }));
    await test('A native combat click with a melee weapon starts one attack and spends stamina (positive control)', () => {
      assert.equal(combat.starts.length, 1);
      const [start] = combat.starts;
      assert.ok(start);
      assert.equal(start.result, true);
      assert.equal(start.build, false);
      assert.equal(start.armed, true);
      assert.ok(combat.staminaBefore !== undefined, 'stamina was read before the click');
      assert.ok(combat.staminaAfter < combat.staminaBefore);
    });

    phase('combat-recovery');
    await page.waitForFunction(() => !globalThis.skellyPlayTest.session.playerCombat.activeMeleeAction, null, {
      timeout: 10_000,
    });
    phase('menu-click');
    await page.evaluate(() => {
      globalThis.d7Observed.starts = [];
    });
    await pressAction(page, 'ui.inventory-toggle');
    assert.equal(
      await page.evaluate(() => {
        const inventory = document.querySelector('#inventory');
        if (!(inventory instanceof HTMLElement)) {
          throw new Error('No #inventory panel is on the page');
        }
        return globalThis.skellyPlayTest.input.menuPointer && !inventory.hidden;
      }),
      true,
    );
    const menuInputFrame = await page.evaluate(() => globalThis.skellyPlayTest.session.sim.time);
    await page.mouse.click(640, 360);
    await pressAction(page, 'ui.inventory-toggle');
    await page.waitForFunction((before) => globalThis.skellyPlayTest.session.sim.time > before, menuInputFrame);
    const menu = await page.evaluate(() => ({
      locked: globalThis.skellyPlayTest.input.locked,
      menu: globalThis.skellyPlayTest.input.menuPointer,
      starts: globalThis.d7Observed.starts,
    }));
    await test('A canvas click consumed by the inventory cannot become an attack after Tab closes it', () => {
      assert.equal(menu.locked, true);
      assert.equal(menu.menu, false);
      assert.deepEqual(menu.starts, []);
    });

    await assignFirstInventoryItemToQuickbarSlot();
  };
  if (group === 'window') {
    // Window actions run in their own CI step, so their world load has a separate budget.
    phase('window-prompt');
    await page.evaluate(() => {
      const { session, input } = globalThis.skellyPlayTest;
      Object.assign(input.controls, globalThis.d7Observed.initialAim);
      const intact = [...session.entities.all].find((entity) => entity.window?.pane === 'intact');
      if (!intact?.window?.latched) {
        throw new Error('Window fixture needs a reachable latched pane');
      }
      globalThis.windowReview = {
        readyAt: session.sim.time,
        initialZ: session.body.pos[2],
        standingHeight: session.body.height,
        yaw: globalThis.skellyPlayTest.input.controls.yaw,
        uid: intact.uid,
        floorBefore: [...session.inventory.piles.values()]
          .flatMap((pile) => pile.items)
          .filter(({ item }) => session.inventory.registry.items.get(item.type)?.groundHazard)
          .reduce((total, { item }) => total + item.count, 0),
      };
    });
    await page.waitForFunction(() => globalThis.skellyPlayTest.session.sim.time > globalThis.windowReview.readyAt);
    await page.waitForFunction(() => document.querySelector('#prompt .condition-mark'));
    phase('window-unlatch');
    await tapAction(page, 'world.interact');
    await page.waitForFunction(() => {
      const pane = globalThis.skellyPlayTest.session.entities.byUid(globalThis.windowReview.uid)?.window;
      return pane !== undefined && !pane.latched;
    });
    await tapAction(page, 'world.interact');
    await page.waitForFunction(
      () => globalThis.skellyPlayTest.session.entities.byUid(globalThis.windowReview.uid)?.window?.open === true,
    );
    for (const direction of ['forward', 'back']) {
      phase(`window-passage-${direction}`);
      await waitForSimulation(
        page,
        (way) => {
          const { session } = globalThis.skellyPlayTest;
          const entity = session.entities.byUid(globalThis.windowReview.uid);
          if (!entity) {
            throw new Error('The window fixture entity is gone');
          }
          return {
            time: session.sim.time,
            paused: session.sim.paused,
            reached:
              way === 'forward'
                ? session.body.pos[2] < entity.pos[2] - session.body.halfWidth
                : session.body.pos[2] >= globalThis.windowReview.initialZ,
            height: session.body.height,
            position: [...session.body.pos],
          };
        },
        direction,
        {
          seconds: 10,
          label: `standing window passage ${direction}`,
          record: (line) => process.stdout.write(`${line}\n`),
          hold: `movement.${direction}`,
        },
      );
    }
    assert.equal(
      await page.evaluate(() => globalThis.skellyPlayTest.session.body.height),
      await page.evaluate(() => globalThis.windowReview.standingHeight),
    );
    phase('window-close');
    const aimedAt = await page.evaluate(() => {
      const { session, input, engine } = globalThis.skellyPlayTest;
      const { camera } = engine;
      const entity = session.entities.byUid(globalThis.windowReview.uid);
      if (!entity) {
        throw new Error('The window fixture entity is gone');
      }
      const spec = session.entities.defOf(entity).window;
      if (!spec) {
        throw new Error('The window fixture entity has no window spec');
      }
      const { blockSize } = engine.config.scale;
      const x = (entity.pos[0] + spec.frameWidthBlocks / 2) * blockSize;
      const z = (entity.pos[2] + entity.size[2] / 2) * blockSize;
      input.controls.yaw = Math.atan2(camera.position.x - x, camera.position.z - z);
      return session.sim.time;
    });
    await page.waitForFunction((before) => globalThis.skellyPlayTest.session.sim.time > before, aimedAt);
    await tapAction(page, 'world.interact');
    await page.waitForFunction(
      () => globalThis.skellyPlayTest.session.entities.byUid(globalThis.windowReview.uid)?.window?.open === false,
    );
    phase('window-break');
    const paneAimedAt = await page.evaluate(() => {
      globalThis.skellyPlayTest.input.controls.yaw = globalThis.windowReview.yaw;
      return globalThis.skellyPlayTest.session.sim.time;
    });
    await page.waitForFunction((before) => globalThis.skellyPlayTest.session.sim.time > before, paneAimedAt);
    // Dispatch to the canvas so absolute pointer coordinates cannot move the pane out of aim.
    await page.evaluate(() => {
      const target = document.querySelector('#view');
      if (!target) {
        throw new Error('No #view canvas is on the page');
      }
      target.dispatchEvent(new MouseEvent('mousedown', { button: 2, buttons: 2, bubbles: true }));
    });
    await page.waitForFunction(() => globalThis.skellyPlayTest.input.controls.rightMouseActionHeld);
    await page.evaluate(() => {
      const target = document.querySelector('#view');
      if (!target) {
        throw new Error('No #view canvas is on the page');
      }
      target.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 3, bubbles: true }));
      target.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 2, bubbles: true }));
    });
    await page.waitForFunction(() => Boolean(globalThis.skellyPlayTest.session.playerCombat.activeMeleeAction));
    await page.evaluate(() => {
      const target = document.querySelector('#view');
      if (!target) {
        throw new Error('No #view canvas is on the page');
      }
      target.dispatchEvent(new MouseEvent('mouseup', { button: 2, buttons: 0, bubbles: true }));
    });
    await page.waitForFunction(() => !globalThis.skellyPlayTest.session.playerCombat.activeMeleeAction);
    const windowBreak = await page.evaluate(() => {
      const { session } = globalThis.skellyPlayTest;
      const state = session.entities.byUid(globalThis.windowReview.uid)?.window;
      if (!state) {
        throw new Error('The window fixture entity is gone');
      }
      return {
        state,
        floorBefore: globalThis.windowReview.floorBefore,
        floorAfter: [...session.inventory.piles.values()]
          .flatMap((pile) => pile.items)
          .filter(({ item }) => session.inventory.registry.items.get(item.type)?.groundHazard)
          .reduce((total, { item }) => total + item.count, 0),
      };
    });
    await test('Window interaction events unlatch, open and close; melee breaks only the pane and drops floor glass', () => {
      assert.equal(windowBreak.state.pane, 'missing');
      assert.equal(windowBreak.state.open, false);
      assert.equal(windowBreak.state.frameRemnants, true);
      assert.ok(windowBreak.floorAfter > windowBreak.floorBefore);
    });
  }
  if (group === 'native-inputs') {
    await checkNativeInputs();
    await checkCombatInputs();
    phase('actor-pose-export');
    await page.evaluate(() => {
      globalThis.skellyPlayTest.debugTools?.handleAction('debug.spawn-actors');
    });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const exportButton = page.locator('.debug-actor-pose-trace button', { hasText: 'Export' });
    assert.equal(await exportButton.isEnabled(), true, await page.locator('.debug-actor-pose-trace').innerText());
    await exportButton.focus();
    assert.equal(await exportButton.evaluate((button) => document.activeElement === button), true);
    const downloading = page.waitForEvent('download');
    await page.keyboard.press('Enter');
    const download = await downloading;
    const downloadedPath = await download.path();
    assert.ok(downloadedPath);
    /** @type {ReturnType<import('../../src/debug/actorPoseTrace.ts').ActorPoseTraceRecorder['export']>} */
    const poseTrace = JSON.parse(await readFile(downloadedPath, 'utf8'));
    await test('Actor pose trace exports nearby rendered poses through its focused Export button', () => {
      assert.ok(poseTrace.build.length > 0);
      assert.ok(poseTrace.rows.length > 0);
      const samples = poseTrace.rows.flatMap((row) => row.actors);
      assert.ok(samples.length > 0, 'the owner-spawned actors were drawn and sampled');
      assert.ok(samples.every((sample) => sample.rootTransform.length === 12));
      assert.ok(
        samples.some(
          (sample) => sample.idleBlendSpeed !== null && sample.idleBlendSpeed > 0 && sample.idleBlendWeight !== null,
        ),
      );
    });
  }
  if (group === 'debug-overlays') {
    await assignFirstInventoryItemToQuickbarSlot();
    phase('debug-overlays');
    await page.evaluate(() => {
      globalThis.skellyPlayTest.debugTools?.handleAction('debug.spawn-actors');
    });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.mouse.click(640, 360);
    /** @param {boolean} checked */
    const toggleQuickbarHudOption = async (checked) => {
      const quickbarOption = page.locator('#hud-options [data-hud-option="quickbar"] input');
      await quickbarOption.scrollIntoViewIfNeeded();
      const optionBounds = await quickbarOption.boundingBox();
      assert.ok(optionBounds, 'quickbar HUD option has a box');
      await page.waitForFunction(() => {
        const { input } = globalThis.skellyPlayTest;
        return input.locked && input.menuPointer;
      });
      const cursor = await page.evaluate(() => {
        const { input } = globalThis.skellyPlayTest;
        return { x: input.cursorX, y: input.cursorY };
      });
      await page.evaluate(dispatchMenuPointerMove, {
        canvasSelector: '#view',
        movementX: optionBounds.x + optionBounds.width / 2 - cursor.x,
        movementY: optionBounds.y + optionBounds.height / 2 - cursor.y,
      });
      await page.waitForFunction((box) => {
        const { input } = globalThis.skellyPlayTest;
        return (
          input.cursorX >= box.x &&
          input.cursorX <= box.x + box.width &&
          input.cursorY >= box.y &&
          input.cursorY <= box.y + box.height
        );
      }, optionBounds);
      await page.evaluate(dispatchMenuPointerClick, { canvasSelector: '#view' });
      try {
        await page.waitForFunction((expected) => {
          const option = document.querySelector('#hud-options [data-hud-option="quickbar"] input');
          return option instanceof HTMLInputElement && option.checked === expected;
        }, checked);
      } catch (error) {
        const observed = await page.evaluate(() => {
          const option = document.querySelector('#hud-options [data-hud-option="quickbar"] input');
          const box = option?.getBoundingClientRect();
          const { input } = globalThis.skellyPlayTest;
          return {
            checked: option instanceof HTMLInputElement ? option.checked : null,
            cursor: { x: input.cursorX, y: input.cursorY },
            box: box && { x: box.x, y: box.y, width: box.width, height: box.height },
          };
        });
        throw new Error(`Quickbar HUD option did not read ${checked}: ${JSON.stringify(observed)}`, { cause: error });
      }
    };
    for (const viewport of [
      { width: 1280, height: 720 },
      { width: 1920, height: 1080 },
    ]) {
      await page.setViewportSize(viewport);
      await page.evaluate(() => {
        globalThis.skellyPlayTest.debugTools?.handleAction('debug.panel-toggle');
      });
      await page.locator('.debug-panel').waitFor();
      const openLayout = await page.evaluate(() => {
        /** @param {string} selector */
        const box = (selector) => {
          const element = document.querySelector(selector);
          if (!element) {
            throw new Error(`Missing ${selector}`);
          }
          const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
          return { left, right, top, bottom, width, height };
        };
        const panel = box('.debug-panel');
        const quickbar = box('#quickbar');
        const filledSlot = document.querySelector('#quickbar .qb-slot:not(.qb-empty)');
        if (!filledSlot) {
          throw new Error('No filled quickbar slot');
        }
        const filledText = [...filledSlot.querySelectorAll('.qb-name, .qb-where')];
        if (filledText.length !== 2) {
          throw new Error('Filled quickbar slot lacks name or location');
        }
        const overlays = ['#debug-axis-gizmo', '#debug-mouse-readout', '.debug-actor-pose-trace'].map(box);
        const button = document.querySelector('.debug-actor-pose-trace-button');
        if (!button) {
          throw new Error('Missing pose trace button');
        }
        const buttonBox = button.getBoundingClientRect();
        const atButton = document.elementFromPoint(
          buttonBox.left + buttonBox.width / 2,
          buttonBox.top + buttonBox.height / 2,
        );
        return {
          panel,
          quickbar,
          quickbarContentFits:
            quickbar.height >= filledSlot.scrollHeight &&
            filledText.every((element) => element.scrollHeight <= element.clientHeight),
          overlays,
          buttonHit: atButton === button || button.contains(atButton),
        };
      });
      await test(`Debug overlays clear the panel at ${viewport.width}×${viewport.height}`, () => {
        assert.equal(openLayout.quickbarContentFits, true, 'filled quickbar content fits its box');
        for (const overlay of openLayout.overlays) {
          assert.ok(overlay.width > 0 && overlay.height > 0, 'overlay has a box');
          assert.ok(
            overlay.left >= 0 &&
              overlay.right <= viewport.width &&
              overlay.top >= 0 &&
              overlay.bottom <= viewport.height,
            'overlay is on screen',
          );
          assert.ok(
            overlay.right <= openLayout.panel.left ||
              overlay.left >= openLayout.panel.right ||
              overlay.bottom <= openLayout.panel.top ||
              overlay.top >= openLayout.panel.bottom,
            'overlay does not meet the panel',
          );
          assert.ok(
            overlay.right <= openLayout.quickbar.left ||
              overlay.left >= openLayout.quickbar.right ||
              overlay.bottom <= openLayout.quickbar.top ||
              overlay.top >= openLayout.quickbar.bottom,
            'overlay does not meet the quickbar',
          );
        }
        for (const [index, overlay] of openLayout.overlays.entries()) {
          for (const other of openLayout.overlays.slice(index + 1)) {
            assert.ok(
              overlay.right <= other.left ||
                overlay.left >= other.right ||
                overlay.bottom <= other.top ||
                overlay.top >= other.bottom,
              'overlays do not meet each other',
            );
          }
        }
        assert.equal(openLayout.buttonHit, true, 'pose trace button receives pointer hits');
      });
      await page.evaluate(() => {
        globalThis.skellyPlayTest.debugTools?.handleAction('debug.panel-toggle');
      });
      await page.locator('.debug-panel').waitFor({ state: 'hidden' });
      const closedLayout = await page.evaluate(() => {
        /** @param {string} selector */
        const box = (selector) => {
          const element = document.querySelector(selector);
          if (!element) {
            throw new Error(`Missing ${selector}`);
          }
          const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
          return { left, right, top, bottom, width, height };
        };
        const filledSlot = document.querySelector('#quickbar .qb-slot:not(.qb-empty)');
        if (!filledSlot) {
          throw new Error('No filled quickbar slot');
        }
        const filledText = [...filledSlot.querySelectorAll('.qb-name, .qb-where')];
        if (filledText.length !== 2) {
          throw new Error('Filled quickbar slot lacks name or location');
        }
        const overlays = ['#debug-axis-gizmo', '#debug-mouse-readout', '.debug-actor-pose-trace'].map(box);
        const button = document.querySelector('.debug-actor-pose-trace-button');
        if (!button) {
          throw new Error('Missing pose trace button');
        }
        const buttonBox = button.getBoundingClientRect();
        const atButton = document.elementFromPoint(
          buttonBox.left + buttonBox.width / 2,
          buttonBox.top + buttonBox.height / 2,
        );
        const marker = box('.debug-marker');
        const markerCentre = document.elementFromPoint(marker.left + marker.width / 2, marker.top + marker.height / 2);
        return {
          overlays,
          quickbar: box('#quickbar'),
          quickbarContentFits:
            box('#quickbar').height >= filledSlot.scrollHeight &&
            filledText.every((element) => element.scrollHeight <= element.clientHeight),
          marker,
          buttonHit: atButton === button || button.contains(atButton),
          markerHit: markerCentre?.matches('.debug-marker') ?? false,
        };
      });
      await test(`Debug overlays stack clear of the quickbar with the panel closed at ${viewport.width}×${viewport.height}`, () => {
        assert.equal(closedLayout.quickbarContentFits, true, 'filled quickbar content fits its box');
        for (const [index, overlay] of closedLayout.overlays.entries()) {
          assert.ok(overlay.width > 0 && overlay.height > 0, 'overlay has a box');
          assert.ok(
            overlay.right <= closedLayout.quickbar.left ||
              overlay.left >= closedLayout.quickbar.right ||
              overlay.bottom <= closedLayout.quickbar.top ||
              overlay.top >= closedLayout.quickbar.bottom,
            'overlay does not meet the quickbar',
          );
          assert.ok(
            overlay.right <= closedLayout.marker.left ||
              overlay.left >= closedLayout.marker.right ||
              overlay.bottom <= closedLayout.marker.top ||
              overlay.top >= closedLayout.marker.bottom,
            'overlay does not meet the debug marker',
          );
          for (const other of closedLayout.overlays.slice(index + 1)) {
            assert.ok(
              overlay.right <= other.left ||
                overlay.left >= other.right ||
                overlay.bottom <= other.top ||
                overlay.top >= other.bottom,
              'overlays do not meet each other',
            );
          }
        }
        assert.equal(closedLayout.buttonHit, true, 'pose trace button receives pointer hits');
        assert.equal(closedLayout.markerHit, true, 'debug marker receives pointer hits');
      });
    }
    await pressAction(page, 'ui.main-menu-toggle');
    await toggleQuickbarHudOption(false);
    await page.waitForFunction(() => {
      const quickbar = document.querySelector('#quickbar');
      return quickbar instanceof HTMLElement && quickbar.hidden;
    });
    await pressAction(page, 'ui.main-menu-toggle');
    await pressAction(page, 'ui.inventory-toggle');
    const spareItem = page.locator('#inventory .inv-item').nth(1);
    await spareItem.scrollIntoViewIfNeeded();
    const spareBounds = await spareItem.boundingBox();
    assert.ok(spareBounds, 'inventory has an unbound item to drop');
    const spareCursor = await page.evaluate(() => {
      const { input } = globalThis.skellyPlayTest;
      return { x: input.cursorX, y: input.cursorY };
    });
    await page.evaluate(dispatchMenuPointerMove, {
      canvasSelector: '#view',
      movementX: spareBounds.x + spareBounds.width / 2 - spareCursor.x,
      movementY: spareBounds.y + spareBounds.height / 2 - spareCursor.y,
    });
    await page.evaluate(dispatchMenuPointerClick, { canvasSelector: '#view' });
    const inventoryVersion = await page.evaluate(() => globalThis.skellyPlayTest.session.inventory.version);
    await pressAction(page, 'inventory.drop');
    await page.waitForFunction(
      (before) => globalThis.skellyPlayTest.session.inventory.version > before,
      inventoryVersion,
    );
    await pressAction(page, 'ui.inventory-toggle');
    await page.locator('#inventory').waitFor({ state: 'hidden' });
    const hiddenQuickbarLayout = await page.evaluate(() => {
      const overlays = ['#debug-axis-gizmo', '#debug-mouse-readout', '.debug-actor-pose-trace'].map((selector) => {
        const element = document.querySelector(selector);
        if (!element) {
          throw new Error(`Missing ${selector}`);
        }
        return element.getBoundingClientRect();
      });
      return { width: window.innerWidth, height: window.innerHeight, overlays };
    });
    await test('Debug overlays stay on screen while a changed inventory redraws a hidden quickbar', () => {
      for (const overlay of hiddenQuickbarLayout.overlays) {
        assert.ok(
          overlay.width > 0 &&
            overlay.height > 0 &&
            overlay.left >= 0 &&
            overlay.right <= hiddenQuickbarLayout.width &&
            overlay.top >= 0 &&
            overlay.bottom <= hiddenQuickbarLayout.height,
          'overlay is on screen',
        );
      }
    });
    await pressAction(page, 'ui.main-menu-toggle');
    await toggleQuickbarHudOption(true);
    await pressAction(page, 'ui.main-menu-toggle');
    await page.waitForFunction(() => {
      const quickbar = document.querySelector('#quickbar');
      return quickbar instanceof HTMLElement && !quickbar.hidden;
    });
    const shownQuickbarLayout = await page.evaluate(() => {
      const quickbar = document.querySelector('#quickbar');
      if (!quickbar) {
        throw new Error('Missing quickbar');
      }
      const quickbarBox = quickbar.getBoundingClientRect();
      const overlays = ['#debug-axis-gizmo', '#debug-mouse-readout', '.debug-actor-pose-trace'].map((selector) => {
        const element = document.querySelector(selector);
        if (!element) {
          throw new Error(`Missing ${selector}`);
        }
        return element.getBoundingClientRect();
      });
      return { width: window.innerWidth, height: window.innerHeight, quickbar: quickbarBox, overlays };
    });
    await test('Debug overlays clear a shown quickbar without another inventory change', () => {
      for (const overlay of shownQuickbarLayout.overlays) {
        assert.ok(
          overlay.width > 0 &&
            overlay.height > 0 &&
            overlay.left >= 0 &&
            overlay.right <= shownQuickbarLayout.width &&
            overlay.top >= 0 &&
            overlay.bottom <= shownQuickbarLayout.height,
          'overlay is on screen',
        );
        assert.ok(
          overlay.right <= shownQuickbarLayout.quickbar.left ||
            overlay.left >= shownQuickbarLayout.quickbar.right ||
            overlay.bottom <= shownQuickbarLayout.quickbar.top ||
            overlay.top >= shownQuickbarLayout.quickbar.bottom,
          'overlay does not meet the quickbar',
        );
      }
    });
    await pressAction(page, 'ui.main-menu-toggle');
    await page.locator('#overlay').waitFor();
    const pausedButtonHit = await page.evaluate(() => {
      const button = document.querySelector('.debug-actor-pose-trace-button');
      if (!button) {
        throw new Error('Missing pose trace button');
      }
      const box = button.getBoundingClientRect();
      const atButton = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return atButton === button || button.contains(atButton);
    });
    await test('Pose trace buttons receive pointer hits over the pause menu', () => {
      assert.equal(pausedButtonHit, true);
    });
  } else if (group === 'build-strike') {
    await pressAction(page, 'debug.build-toggle');
    assert.equal(await page.evaluate(() => globalThis.skellyPlayTest.debugTools?.buildOn), true);
    await checkBuildStrike();
  }
  phase('teardown');
  await test('Native observation run produces no application errors', () => assert.deepEqual(errors, []));
} catch (error) {
  // A wait that times out between tests throws from the top level, which node:test reports as activity after the
  // tests ended and names no step. Report it as a failing test, with the wait's own stack.
  await test('The stage reaches its checks without a wait timing out', () => {
    throw error;
  });
} finally {
  await browser?.close();
  await vite.close();
}
