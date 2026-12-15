// biome-ignore-all lint/correctness/noNodejsModules: maintained standalone Vite/Chrome contract.
// biome-ignore-all lint/style/noProcessEnv: runner may supply the browser executable and artifact destination.
// biome-ignore-all lint/suspicious/noMisplacedAssertion: imperative consumer/presentation assertions.
// biome-ignore-all lint/performance/noAwaitInLoops: the consumer handles each sheet through sequential player actions.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { actionRingShown } from './action-menu.mjs';
import { launchChromium } from './chromium.mjs';
import { gameUrl, inlineStartMod, minimumViewRadiusM } from './gameUrl.mjs';
import { holdAction as holdInputAction, pressAction, tapAction } from './input-actions.mjs';
import { dispatchMenuPointerClick, dispatchMenuPointerMove } from './menu-pointer.mjs';
import { waitForSimulation } from './simulation-wait.mjs';
import { browserStageUrl } from './stage-mode.mjs';
import { createStageServer, listeningPort } from './stageServer.mjs';

/**
 * @import { Locator, ViewportSize } from 'playwright'
 * @import { Item } from '@skelly/engine/inventory'
 * @import { PlayTestHandle } from './playTestHandle.ts'
 */

const [, , mode] = process.argv;
assert.ok(mode === 'consumer' || mode === 'lifecycle', 'choose consumer or lifecycle');
const root = fileURLToPath(new URL('../..', import.meta.url));
const houseStart = {
  density: null,
  id: 'reading_house_start',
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
    'sawn_plank',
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
  startTimeGameTimeOfDay: '12:00',
  storeys: 1,
  wounds: [],
};
const forestStart = { ...houseStart, id: 'reading_forest_start', site: 'forest' };
const artifacts = resolve(process.env.READING_ARTIFACT_DIR ?? `test-results/reading-${mode}`);
await mkdir(artifacts, { recursive: true });
const vite = await createStageServer({
  root,
  configFile: resolve(root, 'vite.config.ts'),
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0 },
  plugins: [
    {
      name: 'reading-world',
      enforce: 'pre',
      transform(code, id) {
        if (!id.endsWith('/engine/src/game/worldSetup.ts')) {
          return;
        }
        const anchor = "  if (config.site === 'forest') {";
        assert.equal(code.split(anchor).length, 2);
        return `import { readingWorld } from '/test/fixtures/readingWorld.ts';\n${code.replace(anchor, `${anchor}\n    return readingWorld(registry, config.seed, config.scale);`)}`;
      },
    },
  ],
});

/**
 * Builds `readingWitness` as the page publishes play's handle, which is before play's first frame, so the read
 * count covers every read.
 */
const observeReading = () => {
  Object.defineProperty(globalThis, 'skellyPlayTest', {
    configurable: true,
    /** @param {PlayTestHandle} handle */
    set(handle) {
      Object.defineProperty(globalThis, 'skellyPlayTest', { configurable: true, writable: true, value: handle });
      let readCalls = 0;
      const { reading } = handle;
      const { open } = reading;
      reading.open = (...args) => {
        readCalls += 1;
        return open(...args);
      };
      let failNextFrame = false;
      let frames = 0;
      let inFrame = false;
      handle.interceptFrames((now, frame) => {
        frames += 1;
        if (failNextFrame) {
          failNextFrame = false;
          throw new Error('Browser-stage game-loop failure');
        }
        inFrame = true;
        try {
          return frame(now);
        } finally {
          inFrame = false;
        }
      });
      globalThis.readingWitness = {
        get frames() {
          return frames;
        },
        get inFrame() {
          return inFrame;
        },
        get readCalls() {
          return readCalls;
        },
        triggerGameLoopError: () => {
          failNextFrame = true;
        },
      };
    },
  });
};
let browser;
try {
  await vite.listen();
  const port = listeningPort(vite);
  browser = await launchChromium('reading', { headless: true });
  const page = await browser.newPage({
    viewport: mode === 'consumer' ? { width: 640, height: 400 } : { width: 1280, height: 800 },
  });
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const triggeredErrors = [];
  /** @type {Record<string, unknown>[]} */
  const states = [];
  page.on('pageerror', (error) => {
    if (error.message === 'Browser-stage game-loop failure') {
      triggeredErrors.push(error.message);
    } else {
      errors.push(error.message);
    }
  });
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('Browser-stage game-loop failure')) {
      errors.push(message.text());
    }
  });
  await page.addInitScript(observeReading);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(
    browserStageUrl(
      'reading',
      gameUrl(`http://127.0.0.1:${port}`, {
        startMod: inlineStartMod('fixture.reading.house', houseStart),
        harness: { 'save-test': 1, 'play-test': 1 },
        hash: { seed: 1, radius: minimumViewRadiusM, post: false, sunshadow: false, torchshadow: false },
      }),
    ),
    { waitUntil: 'domcontentloaded' },
  );
  try {
    await page.waitForFunction(
      () => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false',
      undefined,
      { timeout: 60_000 },
    );
  } catch (error) {
    const readiness = await page
      .evaluate(() => ({
        status: document.querySelector('#save-status')?.textContent,
        go: document.querySelector('#go')?.getAttribute('aria-disabled'),
        errors: document.querySelector('#errors')?.textContent,
      }))
      .catch((failure) => ({ evaluationError: String(failure) }));
    throw new Error(`Reading title did not become ready: ${JSON.stringify({ readiness, errors })}`, { cause: error });
  }
  const ordinaryControlIds = await page.evaluate(
    "Promise.all([import('/@stage/@skelly/presentation/internal/presentation/controls.ts'), import('/src/product/input.ts')]).then(([{ controlsCardRows }, { inputBindings }]) => controlsCardRows(inputBindings).map(({ id }) => id))",
  );
  const renderedControlIds = await page
    .locator('#controls dt')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-input-action')));
  assert.deepEqual(renderedControlIds, ordinaryControlIds, 'ordinary profile renders exactly ordinary-run controls');
  if (mode === 'consumer') {
    await page.locator('.input-options > summary').click();
    await page.locator('[data-binding-id="world.interact"] button').click();
    // KeyJ is the new chord being captured; world.interact still resolves to the old key until capture commits.
    await page.keyboard.press('KeyJ');
    await page.waitForFunction(
      "import('/src/product/input.ts').then(({ inputBindings }) => inputBindings.chords('world.interact')[0].code === 'KeyJ')",
    );
    await page.reload();
    await page.waitForFunction(
      () => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false',
      undefined,
      { timeout: 60_000 },
    );
    assert.equal(
      await page.evaluate(
        "import('/src/product/input.ts').then(({ inputBindings }) => inputBindings.chords('world.interact')[0].code)",
      ),
      'KeyJ',
      'settings rebind persists across reload',
    );
  }
  await page.locator('#go').click();
  await page.waitForFunction(() => globalThis.readingWitness, undefined, { timeout: 60_000 });
  await page.waitForFunction(
    () => {
      const loading = document.querySelector('#world-loading');
      return (
        loading instanceof HTMLElement &&
        loading.dataset.state === 'ready' &&
        globalThis.skellyPlayTest.input.locked &&
        !globalThis.skellyPlayTest.session.sim.paused &&
        [...globalThis.skellyPlayTest.engine.entities.all].some((entity) => entity.type === 'crate')
      );
    },
    undefined,
    { timeout: 60_000 },
  );
  /** @param {string} label */
  const record = async (label) => {
    const state = await page.evaluate(() => {
      const { session, input, screen, reading, mainMenuOpen } = globalThis.skellyPlayTest;
      const { body } = session;
      const { readCalls } = globalThis.readingWitness;
      return {
        time: session.sim.time,
        paused: session.sim.paused,
        position: [...body.pos],
        velocity: [...body.vel],
        onGround: body.onGround,
        locked: input.locked,
        menuPointer: input.menuPointer,
        mainMenuOpen,
        readingOpen: reading.isOpen,
        inventoryOpen: screen.isOpen,
        selected: screen.selected?.uid,
        jobs: session.queue.jobs.map((job) => ({ label: job.label, elapsed: job.elapsed, duration: job.duration })),
        cursor: [input.cursorX, input.cursorY],
        readCalls,
      };
    });
    states.push({ label, ...state });
    await writeFile(resolve(artifacts, 'states.json'), JSON.stringify(states, null, 2));
    return state;
  };
  /** @param {Locator} locator */
  const uiClick = async (locator) => {
    await locator.scrollIntoViewIfNeeded();
    const rect = await locator.boundingBox();
    assert.ok(rect);
    const target = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const cursor = await page.evaluate(() => {
      const { input } = globalThis.skellyPlayTest;
      return { x: input.cursorX, y: input.cursorY };
    });
    await page.evaluate(dispatchMenuPointerMove, {
      canvasSelector: '#view',
      movementX: target.x - cursor.x,
      movementY: target.y - cursor.y,
    });
    await page.evaluate(dispatchMenuPointerClick, { canvasSelector: '#view' });
  };
  /**
   * @param {string} actionId
   * @param {() => Promise<unknown>} run
   */
  const holdAction = async (actionId, run) => {
    const release = await holdInputAction(page, actionId);
    try {
      await run();
    } finally {
      await release();
    }
  };
  const stillMenuHitTests = async () => {
    const count = await page.evaluate(async () => {
      const nextFrame = () => new Promise((done) => requestAnimationFrame(done));
      // Let opening the surface and its first hover settle before counting idle frames.
      await nextFrame();
      await nextFrame();
      const { input } = globalThis.skellyPlayTest;
      const cursor = [input.cursorX, input.cursorY];
      const { elementFromPoint } = document;
      let calls = 0;
      let eventCalls = 0;
      document.elementFromPoint = function (x, y) {
        if (globalThis.readingWitness.inFrame) {
          calls += 1;
        } else {
          eventCalls += 1;
        }
        return elementFromPoint.call(this, x, y);
      };
      const start = globalThis.readingWitness.frames;
      try {
        for (let frame = 0; frame < 30; frame += 1) {
          await nextFrame();
        }
        return {
          calls,
          eventCalls,
          frames: globalThis.readingWitness.frames - start,
          cursor,
          endCursor: [input.cursorX, input.cursorY],
          locked: input.locked,
          menuPointer: input.menuPointer,
        };
      } finally {
        document.elementFromPoint = elementFromPoint;
      }
    });
    assert.ok(count.frames >= 30, 'the real play loop ran throughout the idle sample');
    assert.deepEqual(count.endCursor, count.cursor, 'the menu pointer stayed still');
    return count;
  };
  if (mode === 'lifecycle') {
    await pressAction(page, 'ui.inventory-toggle');
    await page.locator('#inventory').waitFor({ state: 'visible' });
    const inventoryHits = await stillMenuHitTests();
    process.stdout.write(`MENU_HIT_TESTS inventory ${JSON.stringify(inventoryHits)}\n`);
    assert.equal(inventoryHits.locked && inventoryHits.menuPointer, true, 'inventory uses the drawn pointer');
    assert.equal(
      inventoryHits.calls + inventoryHits.eventCalls,
      0,
      'idle inventory does not hit-test every play frame',
    );
    await pressAction(page, 'ui.inventory-toggle');
  }
  let proof;
  if (mode === 'consumer') {
    await pressAction(page, 'ui.main-menu-toggle');
    const interactionCheckbox = page.locator('#hud-options [data-hud-option="interaction"] input');
    // The prompt oracle requires player-enabled hints, not a particular HUD default.
    if (!(await interactionCheckbox.isChecked())) {
      await uiClick(interactionCheckbox);
    }
    assert.equal(await interactionCheckbox.isChecked(), true);
    const handlingCheckbox = page.locator('#hud-options [data-hud-option="handling"] input');
    if (await handlingCheckbox.isChecked()) {
      await uiClick(handlingCheckbox);
    }
    assert.equal(await handlingCheckbox.isChecked(), false);
    await pressAction(page, 'ui.main-menu-toggle');
    const otherHudOptions = async () =>
      page.locator('#hud-options input').evaluateAll((inputs) =>
        inputs
          .filter((input) => input instanceof HTMLInputElement)
          .filter((input) => input.closest('[data-hud-option]')?.getAttribute('data-hud-option') !== 'shown')
          .map((input) => input.checked),
      );
    await page.waitForFunction(() => {
      const hud = document.querySelector('#hud');
      const shown = document.querySelector('#hud-options [data-hud-option="shown"] input');
      return (
        hud !== null && (hud.textContent?.trim().length ?? 0) > 0 && shown instanceof HTMLInputElement && shown.checked
      );
    });
    const otherOptionsBeforeToggle = await otherHudOptions();
    assert.ok(otherOptionsBeforeToggle.length > 0, 'HUD options besides shown exist');
    const hideHud = await holdInputAction(page, 'hud.toggle');
    try {
      await page.waitForFunction(() => {
        const hud = document.querySelector('#hud');
        const shown = document.querySelector('#hud-options [data-hud-option="shown"] input');
        return hud?.textContent?.trim() === '' && shown instanceof HTMLInputElement && !shown.checked;
      });
    } finally {
      await hideHud();
    }
    const showHud = await holdInputAction(page, 'hud.toggle');
    try {
      await page.waitForFunction((otherOptions) => {
        const hud = document.querySelector('#hud');
        const shown = document.querySelector('#hud-options [data-hud-option="shown"] input');
        const other = [...document.querySelectorAll('#hud-options input')]
          .filter((input) => input instanceof HTMLInputElement)
          .filter((input) => input.closest('[data-hud-option]')?.getAttribute('data-hud-option') !== 'shown')
          .map((input) => input.checked);
        return (
          hud !== null &&
          (hud.textContent?.trim().length ?? 0) > 0 &&
          shown instanceof HTMLInputElement &&
          shown.checked &&
          JSON.stringify(other) === JSON.stringify(otherOptions)
        );
      }, otherOptionsBeforeToggle);
    } finally {
      await showHud();
    }
    const stanceBeforeToggle = await page.evaluate(() => globalThis.skellyPlayTest.session.stance);
    await tapAction(page, 'player.crouch-toggle');
    await page.waitForFunction(
      (stanceAtDispatch) => globalThis.skellyPlayTest.session.stance !== stanceAtDispatch,
      stanceBeforeToggle,
    );
    await tapAction(page, 'player.crouch-toggle');
    await page.waitForFunction(
      (stanceAtDispatch) => globalThis.skellyPlayTest.session.stance === stanceAtDispatch,
      stanceBeforeToggle,
    );
    /**
     * @param {string} actionId
     * @param {number} targetX
     * @param {boolean} increasing
     */
    const walk = async (actionId, targetX, increasing) => {
      await waitForSimulation(
        page,
        ({ x, up }) => {
          const { session } = globalThis.skellyPlayTest;
          const { body } = session;
          return {
            time: session.sim.time,
            paused: session.sim.paused,
            reached: up ? body.pos[0] >= x : body.pos[0] <= x,
          };
        },
        { x: targetX, up: increasing },
        { seconds: 10, label: `walk ${actionId} to ${targetX}`, record, hold: actionId },
      );
    };
    // Spawn faces the showroom's newest slot; the route runs east along the path to the house door.
    await page.evaluate(() => {
      globalThis.skellyPlayTest.input.controls.yaw = -Math.PI / 2;
    });
    const startX = await page.evaluate(() => globalThis.skellyPlayTest.session.body.pos[0]);
    await walk('movement.forward', startX + 10, true);
    /**
     * @param {string} type
     * @param {number} [targetUid]
     */
    const aim = async (type, targetUid) => {
      const target = await page.evaluate(
        ({ id, uid }) => {
          const { engine, input, eye } = globalThis.skellyPlayTest;
          const entity = [...engine.entities.all].find(
            (value) => value.type === id && (uid === undefined || value.uid === uid),
          );
          if (!entity) {
            throw new Error(`No ${id} to aim at`);
          }
          const origin = eye();
          /** @param {0 | 1 | 2} axis */
          const toCentre = (axis) => entity.pos[axis] + entity.size[axis] / 2 - origin[axis];
          const [dx, dy, dz] = [toCentre(0), toCentre(1), toCentre(2)];
          input.controls.yaw = Math.atan2(-dx, -dz);
          input.controls.pitch = Math.atan2(dy, Math.hypot(dx, dz));
          return {
            pos: entity.pos,
            size: entity.size,
            origin,
            aim: [dx, dy, dz],
            yaw: input.controls.yaw,
            pitch: input.controls.pitch,
          };
        },
        { id: type, uid: targetUid },
      );
      await record(`aim ${type}`);
      const hit = await page.evaluate(() => {
        const looked = globalThis.skellyPlayTest.interactionTargetAt();
        return looked?.kind === 'furniture' ? looked.entity.type : undefined;
      });
      assert.equal(hit, type, JSON.stringify({ target, hit }));
    };
    const chairApproachX = await page.evaluate(() => {
      const { engine } = globalThis.skellyPlayTest;
      const chair = [...engine.entities.all].find((entity) => entity.type === 'chair');
      if (!chair) {
        throw new Error('test house has no restable chair');
      }
      return chair.pos[0] - 2;
    });
    await walk('movement.forward', chairApproachX, true);
    await aim('chair');
    const chairUid = await page.evaluate(() => {
      const target = globalThis.skellyPlayTest.interactionTargetAt();
      if (target?.kind !== 'furniture') {
        throw new Error('The aimed chair is not looked at');
      }
      return target.entity.uid;
    });
    /** @param {string} label */
    const interruptRest = async (label) => {
      const from = await page.evaluate(() => globalThis.skellyPlayTest.session.sim.time);
      await page.evaluate(() => globalThis.skellyPlayTest.session.sim.hurt(1, 'rest continuation fixture'));
      await waitForSimulation(
        page,
        () => {
          const { session } = globalThis.skellyPlayTest;
          return {
            time: session.sim.time,
            paused: session.sim.paused,
            reached: session.sim.compression.interruption !== undefined,
          };
        },
        undefined,
        { seconds: 5, from, label, record },
      );
    };
    assert.ok(await page.evaluate(() => globalThis.skellyPlayTest.session.sim.needs.fatigue > 0));
    await tapAction(page, 'world.interact');
    await page.waitForFunction((uid) => {
      const { session } = globalThis.skellyPlayTest;
      return session.rest.action?.kind === 'rest' && session.rest.action.furnitureUid === uid;
    }, chairUid);
    assert.equal(await page.evaluate(() => globalThis.skellyPlayTest.session.sim.compression.active), true);
    const stanceDuringRest = await page.evaluate(() => globalThis.skellyPlayTest.session.stance);
    const crouchGuardStart = await page.evaluate(() => globalThis.skellyPlayTest.session.sim.time);
    await tapAction(page, 'player.crouch-toggle');
    await waitForSimulation(
      page,
      (until) => {
        const { session } = globalThis.skellyPlayTest;
        return { time: session.sim.time, paused: session.sim.paused, reached: session.sim.time >= until };
      },
      crouchGuardStart + 0.1,
      {
        seconds: 0.1,
        from: crouchGuardStart,
        label: 'rest keeps the crouch action locked through simulated progress',
        record,
      },
    );
    assert.equal(
      await page.evaluate(() => globalThis.skellyPlayTest.session.stance),
      stanceDuringRest,
      'long-action lock suppresses the crouch action',
    );
    await interruptRest('rest stop interruption');
    await pressAction(page, 'handling.stop');
    assert.equal(await page.evaluate(() => globalThis.skellyPlayTest.session.rest.action), undefined);
    assert.equal(await page.evaluate(() => globalThis.skellyPlayTest.session.sim.compression.interruption), undefined);
    await tapAction(page, 'world.interact');
    await page.waitForFunction((uid) => {
      const { session } = globalThis.skellyPlayTest;
      return session.rest.action?.kind === 'rest' && session.rest.action.furnitureUid === uid;
    }, chairUid);
    await interruptRest('rest continue interruption');
    await pressAction(page, 'compression.continue');
    await page.waitForFunction((uid) => {
      const { session } = globalThis.skellyPlayTest;
      return (
        session.sim.compression.active &&
        session.sim.compression.interruption === undefined &&
        session.rest.action?.furnitureUid === uid
      );
    }, chairUid);
    await pressAction(page, 'handling.stop');
    assert.equal(await page.evaluate(() => globalThis.skellyPlayTest.session.rest.action), undefined);
    assert.equal(await page.evaluate(() => globalThis.skellyPlayTest.session.sim.compression.active), false);
    const rampFrom = await page.evaluate(() => globalThis.skellyPlayTest.session.sim.time);
    await waitForSimulation(
      page,
      () => {
        const { sim } = globalThis.skellyPlayTest.session;
        return { time: sim.time, paused: sim.paused, reached: !sim.compression.locksInput };
      },
      undefined,
      { seconds: 5, from: rampFrom, label: 'rest cancellation returns input at normal speed', record },
    );
    const bedUid = await page.evaluate(() => {
      const { engine, session } = globalThis.skellyPlayTest;
      const { body } = session;
      const furniture = [...engine.entities.registry.furniture.values()].find((value) => value.rest?.sleep);
      if (!furniture) {
        throw new Error('Sleep input fixture has no sleepable furniture');
      }
      const entity = engine.entities.add({
        type: furniture.id,
        pos: [Math.floor(body.pos[0]) + 2, Math.floor(body.pos[1]), Math.floor(body.pos[2]) + 1],
        size: furniture.size,
        facing: 'n',
      });
      if (!entity) {
        throw new Error('Could not place the sleep input fixture');
      }
      return entity.uid;
    });
    await page.evaluate(async () => {
      const restUiModule = '/@stage/@skelly/presentation/internal/ui/rest.ts';
      const inputModule = '/src/product/input.ts';
      globalThis.readingWitness.restViewModel = (await import(restUiModule)).restViewModel;
      globalThis.readingWitness.keys = (await import(inputModule)).inputBindings;
    });
    const sleepRefusal = await page.evaluate((uid) => {
      const { session } = globalThis.skellyPlayTest;
      return session.rest.start('sleep', uid);
    }, bedUid);
    assert.equal(sleepRefusal, undefined);
    const progressHandle = await page.waitForFunction(() => {
      const { session } = globalThis.skellyPlayTest;
      const { restViewModel, keys } = globalThis.readingWitness;
      const text = session.inventory.registry.ui.get('core')?.screenText;
      if (!(restViewModel && keys && text)) {
        throw new Error('The rest view model, input bindings or core screen text is missing');
      }
      const gauge = document.querySelector('#rest [role="progressbar"]');
      const vm = restViewModel(session.rest.action, true, session.sim, {
        messagesVisible: true,
        restLabels: { rest: 'fixture rest', sleep: 'fixture sleep' },
        text,
        keys,
      });
      if (
        !(gauge && session.rest.action?.sleepOnset) ||
        vm.percent <= 0 ||
        vm.percent >= 100 ||
        Number(gauge.getAttribute('aria-valuenow')) !== vm.percent
      ) {
        return false;
      }
      const ring = gauge.querySelector('.activity-progress-value');
      if (!ring) {
        throw new Error('The rest progress gauge has no ring');
      }
      const rect = gauge.getBoundingClientRect();
      const style = getComputedStyle(ring);
      return {
        percent: vm.percent,
        offset: Number.parseFloat(style.strokeDashoffset),
        circumference: Number.parseFloat(style.strokeDasharray),
        visible: rect.width > 0 && rect.height > 0 && getComputedStyle(gauge).visibility === 'visible',
        stroke: style.stroke,
        strokeWidth: Number.parseFloat(style.strokeWidth),
      };
    });
    const sleepProgress = await progressHandle.jsonValue();
    await progressHandle.dispose();
    assert.ok(sleepProgress, 'the rest gauge reported its progress');
    assert.ok(sleepProgress.visible, 'sleep onset progress gauge has visible dimensions');
    assert.notEqual(sleepProgress.stroke, 'none', 'sleep onset progress ring is painted');
    assert.ok(sleepProgress.strokeWidth > 0);
    assert.ok(
      Math.abs(sleepProgress.offset / sleepProgress.circumference - (1 - sleepProgress.percent / 100)) < 0.001,
      'sleep onset ring follows simulation-owned progress',
    );
    await page.screenshot({ path: resolve(artifacts, 'sleep-onset-ring.png') });
    await page.waitForFunction((uid) => {
      const { session } = globalThis.skellyPlayTest;
      return (
        session.rest.action?.kind === 'sleep' &&
        session.rest.action.furnitureUid === uid &&
        session.rest.action.sleepOnset === undefined
      );
    }, bedUid);
    const sleeping = await page.evaluate(() => {
      const { session } = globalThis.skellyPlayTest;
      return { position: [...session.body.pos], time: session.sim.time };
    });
    await tapAction(page, 'world.interact');
    await pressAction(page, 'handling.stop');
    await holdAction('movement.forward', () =>
      waitForSimulation(
        page,
        (until) => {
          const { session } = globalThis.skellyPlayTest;
          return { time: session.sim.time, paused: session.sim.paused, reached: session.sim.time >= until };
        },
        sleeping.time + 0.5,
        { seconds: 2, from: sleeping.time, label: 'sleep ignores movement and stop keys', record },
      ),
    );
    const stillSleeping = await page.evaluate(() => {
      const { session } = globalThis.skellyPlayTest;
      return {
        position: [...session.body.pos],
        active: session.sim.compression.active,
        action: session.rest.action?.kind,
      };
    });
    assert.deepEqual(stillSleeping.position, sleeping.position);
    assert.equal(stillSleeping.active, true);
    assert.equal(stillSleeping.action, 'sleep');
    const wakeStart = await page.evaluate(() => {
      const { session } = globalThis.skellyPlayTest;
      session.sim.hurt(1, 'sleep interruption fixture');
      return session.sim.time;
    });
    await waitForSimulation(
      page,
      () => {
        const { session } = globalThis.skellyPlayTest;
        return {
          time: session.sim.time,
          paused: session.sim.paused,
          action: session.rest.action?.kind,
          active: session.sim.compression.active,
          interruption: session.sim.compression.interruption,
          locksInput: session.sim.compression.locksInput,
          reached:
            session.rest.action === undefined &&
            !session.sim.compression.active &&
            session.sim.compression.interruption === undefined &&
            !session.sim.compression.locksInput,
        };
      },
      undefined,
      { seconds: 5, from: wakeStart, label: 'an interruption wakes the player from sleep', record },
    );
    const awakened = await page.evaluate(() => {
      const { session } = globalThis.skellyPlayTest;
      return {
        action: session.rest.action,
        active: session.sim.compression.active,
        interruption: session.sim.compression.interruption,
        locksInput: session.sim.compression.locksInput,
      };
    });
    assert.equal(awakened.action, undefined);
    assert.equal(awakened.active, false);
    assert.equal(awakened.interruption, undefined);
    assert.equal(awakened.locksInput, false);
    await page.evaluate(() => {
      globalThis.skellyPlayTest.input.controls.yaw = -Math.PI / 2;
      globalThis.skellyPlayTest.input.controls.pitch = 0;
    });
    // A walk ends when the stage releases the key, a wall-clock-dependent time after its condition holds, so it
    // overshoots. Stopping abreast of the crate keeps any overshoot inside use reach.
    // Appliance look pieces also contain crates; select the note source rather than entity insertion order.
    const noteCrate = await page.evaluate(() => {
      const { engine, session } = globalThis.skellyPlayTest;
      const crate = [...engine.entities.all].find(
        (entity) =>
          entity.type === 'crate' &&
          entity.pockets?.flat().some(({ item }) => {
            const definition = session.inventory.registry.items.get(item.type);
            return definition?.readable && !definition.book;
          }),
      );
      if (!crate) {
        throw new Error('test house has no plain-readable fixture crate');
      }
      return { uid: crate.uid, x: crate.pos[0] + crate.size[0] / 2 };
    });
    await walk('movement.back', noteCrate.x, false);
    await aim('crate', noteCrate.uid);
    const searchStart = await page.evaluate(() => globalThis.skellyPlayTest.session.sim.time);
    const interactLabel = await page.evaluate(
      "import('/src/product/input.ts').then(({ inputBindings }) => inputBindings.label('world.interact'))",
    );
    await page.waitForFunction(
      (label) => document.querySelector('#prompt')?.textContent?.includes(label),
      interactLabel,
    );
    await tapAction(page, 'world.interact');
    await waitForSimulation(
      page,
      (uid) => {
        const { session } = globalThis.skellyPlayTest;
        return {
          time: session.sim.time,
          paused: session.sim.paused,
          reached: session.inventory.entities.byUid(uid)?.searched === true,
        };
      },
      noteCrate.uid,
      { seconds: 5, from: searchStart, label: 'crate search (2.25 simulated seconds)', record },
    );
    assert.equal(await page.evaluate(() => globalThis.skellyPlayTest.screen.isOpen), true);
    const noteFixture = await page.evaluate(() => {
      const { screen, session } = globalThis.skellyPlayTest;
      const item = screen.listedItems.find((value) => {
        const definition = session.inventory.registry.items.get(value.type);
        return definition?.readable && !definition.book;
      });
      const readable = item && session.inventory.registry.items.get(item.type)?.readable;
      if (!(item && readable)) {
        throw new Error('Searched crate has no plain readable item');
      }
      return { uid: item.uid, readable };
    });
    const noteRowUid = noteFixture.uid;
    const note = page.locator(`.inv-item[data-uid="${noteRowUid}"]`);
    await note.waitFor();
    const itemCount = await page.evaluate(() => globalThis.skellyPlayTest.screen.listedItems.length);
    for (let step = 0; step < itemCount; step += 1) {
      const selectedUid = await page.evaluate(() => globalThis.skellyPlayTest.screen.selected?.uid);
      if (selectedUid === noteRowUid) {
        break;
      }
      await pressAction(page, 'inventory.next');
      await page.waitForFunction(
        (previousUid) => globalThis.skellyPlayTest.screen.selected?.uid !== previousUid,
        selectedUid,
      );
    }
    assert.equal(
      await page.evaluate(() => globalThis.skellyPlayTest.screen.selected?.uid),
      noteRowUid,
      'keyboard selection reaches the note row',
    );
    await page.waitForFunction((uid) => {
      const row = [...document.querySelectorAll('.inv-item[data-uid]')].find(
        (candidate) => candidate instanceof HTMLElement && candidate.dataset.uid === String(uid),
      );
      if (!row?.getClientRects().length) {
        return false;
      }
      const rect = row.getBoundingClientRect();
      const centre = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      if (!(centre.x >= 0 && centre.x < innerWidth && centre.y >= 0 && centre.y < innerHeight)) {
        return false;
      }
      for (let parent = row.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        const clipsX = ['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowX);
        const clipsY = ['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowY);
        if (!(clipsX || clipsY)) {
          continue;
        }
        const bounds = parent.getBoundingClientRect();
        const left = bounds.left + parent.clientLeft;
        const top = bounds.top + parent.clientTop;
        const right = left + parent.clientWidth;
        const bottom = top + parent.clientHeight;
        if (
          (clipsX && !(centre.x >= left && centre.x <= right)) ||
          (clipsY && !(centre.y >= top && centre.y <= bottom))
        ) {
          return false;
        }
      }
      return document.elementFromPoint(centre.x, centre.y)?.closest('.inv-item') === row;
    }, noteRowUid);
    const noteLayout = await note.evaluate((row) => {
      const rect = row.getBoundingClientRect();
      const centre = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      const clips = [];
      for (let parent = row.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        const clipsX = ['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowX);
        const clipsY = ['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowY);
        if (!(clipsX || clipsY)) {
          continue;
        }
        const bounds = parent.getBoundingClientRect();
        const left = bounds.left + parent.clientLeft;
        const top = bounds.top + parent.clientTop;
        const right = left + parent.clientWidth;
        const bottom = top + parent.clientHeight;
        clips.push({
          className: String(parent.className),
          bounds: { left, top, right, bottom },
          scroll: {
            left: parent.scrollLeft,
            top: parent.scrollTop,
            width: parent.scrollWidth,
            height: parent.scrollHeight,
          },
          containsCentre:
            (!clipsX || (centre.x >= left && centre.x <= right)) &&
            (!clipsY || (centre.y >= top && centre.y <= bottom)),
        });
      }
      const hit = document.elementFromPoint(centre.x, centre.y);
      return {
        row: {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        },
        viewport: { width: innerWidth, height: innerHeight },
        centreInViewport: centre.x >= 0 && centre.x < innerWidth && centre.y >= 0 && centre.y < innerHeight,
        clips,
        hit: hit && { tag: hit.tagName, className: String(hit.className) },
        hitIsRow: hit?.closest('.inv-item') === row,
      };
    });
    assert.ok(
      noteLayout.centreInViewport && noteLayout.clips.every((clip) => clip.containsCentre) && noteLayout.hitIsRow,
      `note row must be visible and topmost at its centre: ${JSON.stringify(noteLayout)}`,
    );
    await uiClick(note);
    const noteSelection = await page.evaluate(() => {
      const { input, screen } = globalThis.skellyPlayTest;
      const target = document.elementFromPoint(input.cursorX, input.cursorY);
      return {
        selected: screen.selected?.uid,
        target: target && { tag: target.tagName, className: String(target.className), text: target.textContent },
      };
    });
    assert.equal(noteSelection.selected, noteRowUid, `pointer selected the note: ${JSON.stringify(noteSelection)}`);
    const handStart = await page.evaluate(() => globalThis.skellyPlayTest.session.sim.time);
    await tapAction(page, 'inventory.hands');
    await waitForSimulation(
      page,
      (uid) => {
        const { session } = globalThis.skellyPlayTest;
        return {
          time: session.sim.time,
          paused: session.sim.paused,
          reached: Object.values(session.inventory.hands).some((item) => item?.uid === uid),
        };
      },
      noteRowUid,
      { seconds: 5, from: handStart, label: 'note to hand', record },
    );
    const noteUid = noteRowUid;
    await pressAction(page, 'quickbar.assign.1');
    const assignedUid = await page.evaluate((uid) => {
      const { session } = globalThis.skellyPlayTest;
      if (session.quickbar.slots[0] !== uid) {
        session.frame(1 / 60);
      }
      return session.quickbar.slots[0];
    }, noteUid);
    assert.equal(assignedUid, noteUid, 'quickbar assignment is applied at the next player tick');
    await pressAction(page, 'ui.inventory-toggle');
    assert.equal(await page.evaluate(() => globalThis.skellyPlayTest.screen.isOpen), false);
    // Observe the real pre-open focus, never manufacture a focus for the restore assertion.
    const previousFocus = await page.evaluateHandle(() => document.activeElement);
    await holdAction('quickbar.use.1', () => page.locator('#reading').waitFor({ state: 'visible' }));
    assert.equal(await page.locator('#reading h1').innerText(), noteFixture.readable.title);
    assert.equal(await page.locator('.reading-text').textContent(), noteFixture.readable.text);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'dialog');
    const itemState = () =>
      page.evaluate((uid) => {
        const { session, input, reading } = globalThis.skellyPlayTest;
        const { readCalls } = globalThis.readingWitness;
        const item = Object.values(session.inventory.hands).find((value) => value?.uid === uid);
        if (!item) {
          throw new Error(`The note ${uid} is not in hand`);
        }
        return {
          time: session.sim.time,
          position: [...session.body.pos],
          walking: input.controls.walking,
          uid: item.uid,
          count: item.count,
          open: reading.isOpen,
          jobs: session.queue.jobs.length,
          readCalls,
        };
      }, noteUid);
    const before = await itemState();
    await tapAction(page, 'quickbar.use.1');
    await tapAction(page, 'hand.use-off');
    await uiClick(page.locator('.reading-text'));
    await pressAction(page, 'movement.walk-toggle');
    await tapAction(page, 'firearm.reload');
    await holdAction('movement.forward', () =>
      waitForSimulation(
        page,
        (until) => {
          const { session } = globalThis.skellyPlayTest;
          return { time: session.sim.time, paused: session.sim.paused, reached: session.sim.time >= until };
        },
        before.time + 0.5,
        { seconds: 2, from: before.time, label: 'live world while reading', record },
      ),
    );
    const during = await itemState();
    assert.ok(during.time >= before.time + 0.5);
    assert.deepEqual([during.position[0], during.position[2]], [before.position[0], before.position[2]]);
    for (const field of /** @type {const} */ (['walking', 'uid', 'count', 'readCalls'])) {
      assert.equal(during[field], before[field]);
    }
    assert.equal(during.jobs, 0);
    assert.equal(during.open, true);
    await page.screenshot({ path: resolve(artifacts, 'note-reading.png') });
    await pressAction(page, 'reading.close');
    assert.equal(await page.locator('#reading').isVisible(), false);
    assert.equal(await page.evaluate(() => globalThis.skellyPlayTest.screen.isOpen), false);
    assert.equal(await previousFocus.evaluate((element) => element === document.activeElement), true);
    await previousFocus.dispose();
    const readingBook = await page.evaluate(() => {
      const { session } = globalThis.skellyPlayTest;
      const bookDefinition = [...session.inventory.registry.items.entries()].find(
        ([, definition]) => definition.book && definition.readable,
      );
      if (!bookDefinition) {
        throw new Error('No readable book definition is available for the reading fixture');
      }
      const book = session.inventory.create(bookDefinition[0]);
      if (!session.inventory.add(book, { kind: 'hand', side: 'left' })) {
        throw new Error('Could not place the reading fixture in a free hand');
      }
      return { uid: book.uid, name: session.inventory.name(book) };
    });
    await pressAction(page, 'ui.inventory-toggle');
    const bookRow = page.locator(`.inv-item[data-uid="${readingBook.uid}"]`);
    await bookRow.waitFor({ state: 'visible' });
    await uiClick(bookRow);
    await pressAction(page, 'quickbar.assign.2');
    await page.waitForFunction((uid) => globalThis.skellyPlayTest.session.quickbar.slots[1] === uid, readingBook.uid);
    await pressAction(page, 'ui.inventory-toggle');
    await holdAction('quickbar.use.2', () => page.locator('#reading').waitFor({ state: 'visible' }));
    const advanceReading = async () => {
      const beforeTime = await page.evaluate(() => globalThis.skellyPlayTest.session.sim.time);
      await waitForSimulation(
        page,
        (until) => {
          const { session } = globalThis.skellyPlayTest;
          return { time: session.sim.time, paused: session.sim.paused, reached: session.sim.time >= until };
        },
        beforeTime + 0.2,
        { seconds: 3, from: beforeTime, label: 'book reading progress', record },
      );
    };
    const readProgress = () =>
      page.evaluate(() => {
        const progress = document.querySelector('.reading-progress');
        const meter = progress instanceof HTMLProgressElement ? progress : undefined;
        const { job } = globalThis.skellyPlayTest.session.sim.actions;
        return {
          value: meter?.value,
          max: meter?.max,
          elapsed: job?.jobType === 'reading' ? job.elapsed : undefined,
          duration: job?.jobType === 'reading' ? job.duration : undefined,
          stopped: job?.stopped,
        };
      });
    await page.locator('.reading-progress').waitFor({ state: 'visible' });
    const whenOpened = await readProgress();
    await advanceReading();
    const beforeClose = await readProgress();
    assert.ok(whenOpened.value !== undefined && beforeClose.value !== undefined);
    assert.ok(beforeClose.value > whenOpened.value, JSON.stringify({ whenOpened, beforeClose }));
    assert.ok(beforeClose.max !== undefined && beforeClose.max > beforeClose.value);
    assert.ok(beforeClose.elapsed !== undefined);
    assert.equal(beforeClose.max, beforeClose.duration);
    await pressAction(page, 'reading.close');
    assert.equal(await page.locator('#reading').isVisible(), false);
    const stoppedOnClose = await readProgress();
    assert.equal(stoppedOnClose.stopped, true);
    const closedElapsed = stoppedOnClose.elapsed;
    assert.ok(closedElapsed !== undefined && closedElapsed >= beforeClose.value);
    assert.equal(await page.evaluate(() => globalThis.skellyPlayTest.session.sim.compression.locksInput), false);
    try {
      await holdAction('quickbar.use.2', () => page.locator('#reading').waitFor({ state: 'visible' }));
    } catch (error) {
      const state = await page.evaluate((uid) => {
        const { session, input, screen, reading, mainMenuOpen } = globalThis.skellyPlayTest;
        const book = session.inventory.itemByUid(uid);
        return {
          bookLocation: book && session.inventory.locate(book),
          quickbar: [...session.quickbar.slots],
          job: session.sim.actions.job,
          queue: session.queue.jobs,
          readingOpen: reading.isOpen,
          mainMenuOpen,
          paused: session.sim.paused,
          locked: input.locked,
          inventoryOpen: screen.isOpen,
          notice: document.body.innerText.slice(-500),
        };
      }, readingBook.uid);
      throw new Error(`Could not reopen the same book after closing it: ${JSON.stringify(state)}`, { cause: error });
    }
    const reopened = await readProgress();
    assert.ok(reopened.elapsed !== undefined && reopened.elapsed >= closedElapsed);
    assert.ok(reopened.value !== undefined && reopened.value >= closedElapsed);
    // Face along the clear lane before walking away, not at the crate the last aim chose: the walk to the sign
    // must start on the lane.
    await page.evaluate(() => {
      globalThis.skellyPlayTest.input.controls.yaw = -Math.PI / 2;
      globalThis.skellyPlayTest.input.controls.pitch = 0;
    });
    const beforeMove = await page.evaluate(() => ({
      position: structuredClone(globalThis.skellyPlayTest.session.body.pos),
      time: globalThis.skellyPlayTest.session.sim.time,
    }));
    // The midnight check depends on where this walk ends. `walk` arms its stop in the page before the key goes
    // down, so the walk ends within a frame of the destination whatever the driver latency. Reading closes by the
    // walk and is checked after the stop.
    await walk('movement.forward', beforeMove.position[0] + 1, true);
    await page.waitForFunction(() => {
      const surface = document.querySelector('#reading');
      return surface instanceof HTMLElement && surface.hidden;
    });
    const afterMove = await page.evaluate(() => ({
      position: structuredClone(globalThis.skellyPlayTest.session.body.pos),
      stopped: globalThis.skellyPlayTest.session.sim.actions.job?.stopped,
      compression: globalThis.skellyPlayTest.session.sim.compression.active,
    }));
    assert.ok(
      Math.hypot(afterMove.position[0] - beforeMove.position[0], afterMove.position[2] - beforeMove.position[2]) > 0.01,
    );
    assert.equal(afterMove.stopped, true);
    assert.equal(afterMove.compression, false);
    // Light states are controlled through the hour, the lamp switch and the battery, never through tuning.
    // One evaluate seeks and measures, so no game frame runs between the new hour and the light read from it.
    // The measure carries what a failure needs to show where and when the light was read.
    /** @param {number} [seekSeconds] */
    const probeLight = async (seekSeconds) => {
      const { session, reading } = globalThis.skellyPlayTest;
      const { body } = session;
      const { readCalls } = globalThis.readingWitness;
      if (seekSeconds !== undefined) {
        const clockModule = '/@stage/@skelly/engine/internal/core/clock.ts';
        const { nextTimeOfDay } = await import(clockModule);
        session.sim.setDebugCalendarTime(nextTimeOfDay(session.sim.calendar, seekSeconds));
        globalThis.skellySaveTest.controller.rearmAutosaveAfterTimeSeek();
      }
      // The light is read where `readingLight` samples it, at the reader's eye; the feet only show the route.
      const eye = session.playerEye();
      return {
        refusal: session.readingLight(),
        open: reading.isOpen,
        readCalls,
        prompt: document.querySelector('#prompt')?.textContent ?? '',
        diagnostics: {
          time: session.sim.time,
          hour: (session.sim.calendar / 3600) % 24,
          eye,
          feet: [...body.pos],
          illumination: session.illuminationAt(eye),
          skyVisibility: session.skyFields.visibilityAt(eye),
          fixtureLights: session.power?.lights().length ?? 0,
        },
      };
    };
    /** @param {number} hour */
    const seekHour = (hour) => page.evaluate(probeLight, hour * 3600);
    const lightState = () => page.evaluate(probeLight, undefined);
    /** @param {number} slot */
    const refusedRead = async (slot) => {
      const unread = await lightState();
      await tapAction(page, `quickbar.use.${slot}`);
      const refused = await lightState();
      assert.equal(
        refused.readCalls,
        unread.readCalls,
        `darkness refuses quickbar ${slot}: ${JSON.stringify(refused)}`,
      );
      assert.equal(refused.open, false);
      return refused;
    };
    await holdAction('quickbar.use.1', () => page.locator('#reading').waitFor({ state: 'visible' }));
    const midnight = await seekHour(0);
    assert.ok(midnight.refusal, `the reading spot must be too dark at midnight: ${JSON.stringify(midnight)}`);
    await page.locator('#reading').waitFor({ state: 'hidden' });
    await page.waitForFunction(
      (reason) => document.querySelector('#prompt')?.textContent?.includes(reason),
      midnight.refusal,
    );
    await refusedRead(1);
    const lamps = await page.evaluate(async () => {
      const lightsModule = '/@stage/@skelly/engine/internal/core/lights.ts';
      const { chargeOf } = await import(lightsModule);
      const { session } = globalThis.skellyPlayTest;
      const { inventory } = session;
      const { registry } = inventory;
      const { left: book, right: heldNote } = inventory.hands;
      const type = [...registry.items.keys()].find((id) => {
        const def = registry.items.get(id);
        return (
          def?.light &&
          def.consumableSlot &&
          !def.light.burning &&
          chargeOf(registry, inventory.createRolled({ type: id, count: 1, condition: 1, charge: 1 })) > 0
        );
      });
      if (!type) {
        throw new Error('No battery light can be rolled with charge for the reading fixture');
      }
      // Loot rolls a light with its battery's charge, the path a player finds one by.
      const full = inventory.createRolled({ type, count: 1, condition: 1, charge: 1 });
      const feet = inventory.dropFeet();
      if (!(book && heldNote && feet)) {
        throw new Error('The book and the note are not both in hand, or the feet have no drop spot');
      }
      if (
        !(
          inventory.move(heldNote, { kind: 'pile', pos: feet }).ok &&
          inventory.move(book, { kind: 'hand', side: 'right' }).ok &&
          inventory.add(full, { kind: 'hand', side: 'left' })
        )
      ) {
        throw new Error('Could not arrange the book and lamp in hand');
      }
      return { type, full: full.uid };
    });
    // Busy hands refuse a hand use, so the switch waits for them as a player would; it lands on the next game frame.
    /**
     * @param {Item['uid']} uid
     * @param {boolean} on
     */
    const switchLamp = async (uid, on) => {
      await page.waitForFunction(() => {
        const { queue, firearms } = globalThis.skellyPlayTest.session;
        return !(queue.busy || firearms.busy);
      });
      await tapAction(page, 'hand.use-off');
      await page.waitForFunction(
        ({ lampUid, want }) => globalThis.skellyPlayTest.session.inventory.itemByUid(lampUid)?.on === want,
        { lampUid: uid, want: on },
      );
    };
    await switchLamp(lamps.full, true);
    const lit = await lightState();
    assert.equal(lit.refusal, undefined, `a carried lamp admits reading: ${JSON.stringify(lit)}`);
    await holdAction('quickbar.use.2', () => page.locator('#reading').waitFor({ state: 'visible' }));
    await pressAction(page, 'reading.close');
    await page.locator('#reading').waitFor({ state: 'hidden' });
    await switchLamp(lamps.full, false);
    await refusedRead(2);
    const lowLamp = await page.evaluate(async ({ type, full }) => {
      const lightsModule = '/@stage/@skelly/engine/internal/core/lights.ts';
      const { chargeOf } = await import(lightsModule);
      const { session } = globalThis.skellyPlayTest;
      const { inventory } = session;
      const { registry } = inventory;
      const fullLamp = inventory.itemByUid(full);
      const { job } = session.sim.actions;
      const slot = registry.items.get(type)?.consumableSlot;
      if (!(fullLamp && job?.jobType === 'reading' && slot)) {
        throw new Error('The full lamp, its battery or the reading job is missing');
      }
      // Charge for half the book's remaining time, so the battery dies mid-read.
      const remaining = job.duration - job.elapsed;
      const share = (slot.drainPerGameHour * remaining * 0.5) / chargeOf(registry, fullLamp);
      const low = inventory.createRolled({ type, count: 1, condition: 1, charge: share });
      const feet = inventory.dropFeet();
      if (
        !(
          feet &&
          inventory.move(fullLamp, { kind: 'pile', pos: feet }).ok &&
          inventory.add(low, { kind: 'hand', side: 'left' })
        )
      ) {
        throw new Error('Could not swap in the low lamp');
      }
      return {
        uid: low.uid,
        elapsed: job.elapsed,
        remaining,
        ratio: session.sim.clock.ratio,
        from: session.sim.time,
      };
    }, lamps);
    await switchLamp(lowLamp.uid, true);
    assert.equal((await lightState()).refusal, undefined);
    await holdAction('quickbar.use.2', () => page.locator('#reading').waitFor({ state: 'visible' }));
    await waitForSimulation(
      page,
      (elapsed) => {
        const { session } = globalThis.skellyPlayTest;
        const { job } = session.sim.actions;
        // The book's earlier close left its job stopped; only a stop after further reading counts.
        return {
          time: session.sim.time,
          paused: session.sim.paused,
          reached: job?.jobType === 'reading' && job.stopped === true && job.elapsed > elapsed,
        };
      },
      lowLamp.elapsed,
      {
        seconds: lowLamp.remaining / lowLamp.ratio,
        from: lowLamp.from,
        label: 'battery dies mid-read',
        record,
      },
    );
    const drained = await page.evaluate(async (uid) => {
      const lightsModule = '/@stage/@skelly/engine/internal/core/lights.ts';
      const { chargeOf } = await import(lightsModule);
      const { session, reading } = globalThis.skellyPlayTest;
      const { job } = session.sim.actions;
      const lamp = session.inventory.itemByUid(uid);
      if (!(lamp && job?.jobType === 'reading')) {
        throw new Error('The drained lamp or the reading job is missing');
      }
      return {
        elapsed: job.elapsed,
        duration: job.duration,
        charge: chargeOf(session.inventory.registry, lamp),
        on: lamp.on,
        open: reading.isOpen,
        refusal: session.readingLight(),
      };
    }, lowLamp.uid);
    assert.ok(drained.elapsed > 0 && drained.elapsed < drained.duration, JSON.stringify(drained));
    assert.equal(drained.charge, 0);
    assert.equal(drained.on, false);
    assert.ok(drained.refusal, JSON.stringify(drained));
    await page.locator('#reading').waitFor({ state: 'hidden' });
    // Back to the noon light and the hands the sign step began with.
    await seekHour(12);
    await page.evaluate(
      ({ full, low }) => {
        const { session } = globalThis.skellyPlayTest;
        const { inventory } = session;
        for (const uid of [full, low]) {
          const lamp = inventory.itemByUid(uid);
          const feet = inventory.dropFeet();
          if (!(lamp && feet && inventory.move(lamp, { kind: 'pile', pos: feet }).ok)) {
            throw new Error('Could not set a lamp down');
          }
        }
      },
      { full: lamps.full, low: lowLamp.uid },
    );
    assert.equal((await lightState()).refusal, undefined);
    const signFixture = await page.evaluate(() => {
      const { engine } = globalThis.skellyPlayTest;
      const sign = [...engine.entities.all].find(
        (entity) => engine.entities.registry.furniture.get(entity.type)?.readable,
      );
      const readable = sign && engine.entities.registry.furniture.get(sign.type)?.readable;
      if (!(sign && readable)) {
        throw new Error('Reading route has no readable furniture');
      }
      return { x: sign.pos[0] + sign.size[0] / 2, type: sign.type, readable };
    });
    await walk('movement.back', signFixture.x, false);
    await aim(signFixture.type);
    // A tap on furniture does its ordinary use, so one press reads the sign; only a hold opens the action menu.
    const readSign = async () => {
      await tapAction(page, 'world.interact');
      await page.locator('#reading').waitFor({ state: 'visible' });
      assert.equal(await actionRingShown(page), false);
    };
    await readSign();
    assert.equal(await page.locator('#reading h1').innerText(), signFixture.readable.title);
    assert.equal(await page.locator('.reading-text').textContent(), signFixture.readable.text);
    await pressAction(page, 'ui.main-menu-toggle');
    await page.waitForFunction(() => globalThis.skellyPlayTest.session.sim.paused);
    const menu = await record('pause while reading');
    assert.equal(menu.readingOpen, false);
    assert.equal(menu.paused, true);
    assert.equal(menu.inventoryOpen, false);
    assert.equal(menu.menuPointer, true);
    assert.deepEqual(menu.jobs, []);
    assert.equal(await page.locator('#reading').isVisible(), false);
    await pressAction(page, 'ui.main-menu-toggle');
    await page.waitForFunction(() => !globalThis.skellyPlayTest.session.sim.paused);
    const pageResumed = await record('resume with reading hidden');
    assert.equal(pageResumed.readingOpen, false);
    assert.equal(pageResumed.menuPointer, false);
    assert.equal(await page.locator('#reading').isVisible(), false);
    // A hidden reading surface must not capture F after resume.
    await readSign();
    assert.equal(await page.locator('#reading h1').innerText(), signFixture.readable.title);
    assert.equal(await page.locator('.reading-text').textContent(), signFixture.readable.text);
    await page.screenshot({ path: resolve(artifacts, 'sign-reading.png') });
    // An earlier periodic checkpoint may already have committed, so only a newer generation proves this one did.
    const generationBeforeTrigger = await page.evaluate(() => globalThis.skellySaveTest.saveState().savedGeneration);
    await page.evaluate(() => globalThis.skellySaveTest.triggerPeriodicCheckpoint());
    await page.waitForFunction((triggerGeneration) => {
      const { savedGeneration, failure, writing, queued } = globalThis.skellySaveTest.saveState();
      // A refused snapshot sets `failure` and never advances the generation, so end the wait with its reason.
      return Boolean(failure) || (savedGeneration > triggerGeneration && !writing && !queued);
    }, generationBeforeTrigger);
    const checkpoint = await page.evaluate(() => globalThis.skellySaveTest.saveState());
    assert.equal(checkpoint.failure, '', 'the checkpoint before the error test saved');
    assert.ok(checkpoint.savedGeneration > generationBeforeTrigger, 'the error test begins with a new committed save');
    const beforeError = await page.evaluate(() => ({
      paused: globalThis.skellyPlayTest.session.sim.paused,
      locked: globalThis.skellyPlayTest.input.locked,
    }));
    assert.deepEqual(beforeError, { paused: false, locked: true });
    await page.evaluate(() => globalThis.readingWitness.triggerGameLoopError());
    await page.locator('#error-report').waitFor({ state: 'visible' });
    await page.waitForFunction(
      () => globalThis.skellyPlayTest.session.sim.paused && !globalThis.skellyPlayTest.input.locked,
    );
    const stopped = await page.evaluate(async () => {
      const realFramesModule = '/@stage/@skelly/presentation/internal/presentation/realFrames.ts';
      const { realNow } = await import(realFramesModule);
      const { session, frame, resume } = globalThis.skellyPlayTest;
      const originalRequestPointerLock = Element.prototype.requestPointerLock;
      if (typeof originalRequestPointerLock !== 'function') {
        throw new Error('Element.requestPointerLock is unavailable');
      }
      let pointerLockRequests = 0;
      Object.defineProperty(Element.prototype, 'requestPointerLock', {
        configurable: true,
        /**
         * @this {Element}
         * @param {PointerLockOptions} [options]
         */
        value(options) {
          pointerLockRequests += 1;
          return originalRequestPointerLock.call(this, options);
        },
      });
      try {
        resume();
        const frameContinues = frame(realNow());
        return { paused: session.sim.paused, frameContinues, pointerLockRequests };
      } finally {
        Object.defineProperty(Element.prototype, 'requestPointerLock', {
          configurable: true,
          value: originalRequestPointerLock,
        });
      }
    });
    assert.equal(stopped.paused, true, 'play remains paused after a play error');
    assert.equal(stopped.pointerLockRequests, 0, 'resume does not request pointer lock after a play error');
    assert.equal(stopped.frameContinues, false, 'the frame driver stops after a play error');
    const backgroundIsInert = await page.evaluate(() => {
      const background = [...document.body.children].filter((element) => element.id !== 'error-report');
      return background.every((element) => element instanceof HTMLElement && element.inert);
    });
    assert.equal(backgroundIsInert, true, 'the error panel makes every background surface inert');
    const errorText = await page.locator('[data-error-text]').textContent();
    assert.ok(errorText?.includes('Browser-stage game-loop failure'));
    assert.equal(await page.locator('[data-error-feedback]').isVisible(), true);
    /** @param {HTMLElement | SVGElement} link */
    const linkHref = (link) => {
      if (!(link instanceof HTMLAnchorElement)) {
        throw new Error('The feedback control is not a link');
      }
      return link.href;
    };
    const feedbackLink = await page.locator('[data-error-feedback]').evaluate(linkHref);
    const menuFeedbackLink = await page.locator('#playtest-feedback').evaluate(linkHref);
    assert.equal(
      new URL(feedbackLink).origin + new URL(feedbackLink).pathname,
      new URL(menuFeedbackLink).origin + new URL(menuFeedbackLink).pathname,
    );
    assert.equal(
      new URL(feedbackLink).searchParams.get('template'),
      new URL(menuFeedbackLink).searchParams.get('template'),
    );
    await page.locator('[data-error-copy]').click();
    await page.waitForFunction(async () =>
      (await navigator.clipboard.readText()).includes('Browser-stage game-loop failure'),
    );
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(copied, errorText);
    const downloadEvent = page.waitForEvent('download');
    await page.locator('[data-error-download]').click();
    const download = await downloadEvent;
    const reportPath = await download.path();
    assert.ok(reportPath);
    const report = JSON.parse(await readFile(reportPath, 'utf8'));
    assert.equal(report.error.message, 'Browser-stage game-loop failure');
    assert.ok(report.error.stack.includes('Browser-stage game-loop failure'));
    assert.equal(report.world.seed, 1);
    assert.equal(report.world.site, 'testHouse');
    assert.equal(typeof report.world.clock, 'string');
    assert.equal(report.userAgent, await page.evaluate(() => navigator.userAgent));
    assert.equal(typeof report.buildRevision, 'string');
    assert.ok(report.buildRevision.length > 0);
    assert.equal(report.playtest.metrics.seed, 1);
    assert.ok(report.playtest.replay || report.playtest.replayUnavailable);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(() => {
      const { writing, queued } = globalThis.skellySaveTest.saveState();
      return !(writing || queued);
    });
    assert.equal(
      await page.evaluate(() => globalThis.skellySaveTest.saveState().savedGeneration),
      checkpoint.savedGeneration,
      'hiding the tab after the error leaves the last committed save unchanged',
    );
    await page.goto(
      browserStageUrl(
        'reading',
        gameUrl(`http://127.0.0.1:${port}`, {
          startMod: inlineStartMod('fixture.reading.forest', forestStart),
          harness: { 'play-test': 1 },
          hash: { seed: 1, radius: minimumViewRadiusM, post: false, sunshadow: false, torchshadow: false },
        }),
      ),
      { waitUntil: 'domcontentloaded' },
    );
    await page.waitForFunction(() => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false');
    // The forest start mod is its own save namespace, so the house save leaves nothing here to replace.
    await page.locator('#go').click();
    await page.waitForFunction(() => {
      const loading = document.querySelector('#world-loading');
      return (
        loading instanceof HTMLElement &&
        loading.dataset.state === 'ready' &&
        globalThis.skellyPlayTest?.input.locked &&
        [...globalThis.skellyPlayTest.engine.entities.all].filter((entity) => entity.type === 'crate').length === 2
      );
    });
    const mapCoverages = [];
    for (const index of [0, 1]) {
      const source = await page.evaluate((which) => {
        const crates = [...globalThis.skellyPlayTest.engine.entities.all]
          .filter((entity) => entity.type === 'crate')
          .sort((a, b) => a.pos[0] - b.pos[0]);
        const crate = crates[which];
        if (!crate) {
          throw new Error(`The forest fixture has no crate ${which}`);
        }
        return { uid: crate.uid, x: crate.pos[0] + crate.size[0] / 2 };
      }, index);
      if (index > 0) {
        await page.evaluate(() => {
          globalThis.skellyPlayTest.input.controls.yaw = -Math.PI / 2;
          globalThis.skellyPlayTest.input.controls.pitch = 0;
        });
        await walk('movement.forward', source.x, true);
      }
      await page.evaluate((uid) => {
        const { engine, input, eye } = globalThis.skellyPlayTest;
        const entity = engine.entities.byUid(uid);
        if (!entity) {
          throw new Error(`No sheet source ${uid} to aim at`);
        }
        const origin = eye();
        /** @param {0 | 1 | 2} axis */
        const toCentre = (axis) => entity.pos[axis] + entity.size[axis] / 2 - origin[axis];
        const [dx, dy, dz] = [toCentre(0), toCentre(1), toCentre(2)];
        input.controls.yaw = Math.atan2(-dx, -dz);
        input.controls.pitch = Math.atan2(dy, Math.hypot(dx, dz));
      }, source.uid);
      const aimed = await record('aim at sheet source');
      assert.equal(
        await page.evaluate(() => {
          const target = globalThis.skellyPlayTest.interactionTargetAt();
          return target?.kind === 'furniture' ? target.entity.uid : undefined;
        }),
        source.uid,
        JSON.stringify({ source, aimed }),
      );
      await tapAction(page, 'world.interact');
      const searchStarted = await page.waitForFunction((uid) => {
        const { session } = globalThis.skellyPlayTest;
        return (
          session.queue.jobs.some((job) => job.kind === 'action' && job.params.entityUid === uid) && session.sim.time
        );
      }, source.uid);
      const searchFrom = await searchStarted.jsonValue();
      await searchStarted.dispose();
      assert.ok(searchFrom !== false, 'the search reported its start time');
      await waitForSimulation(
        page,
        (uid) => {
          const { session, screen } = globalThis.skellyPlayTest;
          return {
            time: session.sim.time,
            paused: session.sim.paused,
            reached: session.inventory.entities.byUid(uid)?.searched === true && screen.isOpen,
          };
        },
        source.uid,
        { seconds: 5, from: searchFrom, label: 'search map container', record },
      );
      const sheet = await page.evaluate(() => {
        const { screen, session } = globalThis.skellyPlayTest;
        const item = screen.listedItems.find(
          (entry) =>
            session.inventory.registry.items.get(entry.type)?.paperMap &&
            session.inventory.locate(entry)?.kind === 'furniture',
        );
        if (!item?.paperMap) {
          throw new Error('Searched fixture container has no sheet');
        }
        return { uid: item.uid, coverage: `${item.paperMap.x},${item.paperMap.z}` };
      });
      await uiClick(page.locator(`.inv-item[data-uid="${sheet.uid}"]`));
      const handFrom = await page.evaluate(() => globalThis.skellyPlayTest.session.sim.time);
      await tapAction(page, 'inventory.hands');
      await waitForSimulation(
        page,
        (uid) => {
          const { session } = globalThis.skellyPlayTest;
          return {
            time: session.sim.time,
            paused: session.sim.paused,
            reached: Object.values(session.inventory.hands).some((item) => item?.uid === uid),
          };
        },
        sheet.uid,
        { seconds: 5, from: handFrom, label: 'take sheet into hands', record },
      );
      await pressAction(page, 'quickbar.assign.1');
      await page.waitForFunction((uid) => globalThis.skellyPlayTest.session.quickbar.slots[0] === uid, sheet.uid);
      await pressAction(page, 'ui.inventory-toggle');
      await holdAction('quickbar.use.1', () => page.locator('#reading').waitFor({ state: 'visible' }));
      const surface = page.locator('.reading-map');
      assert.equal(await surface.getAttribute('data-coverage'), sheet.coverage);
      mapCoverages.push(await surface.getAttribute('data-coverage'));
      const openFrom = await page.evaluate(() => globalThis.skellyPlayTest.session.sim.time);
      await waitForSimulation(
        page,
        (from) => {
          const { session, reading } = globalThis.skellyPlayTest;
          return {
            time: session.sim.time,
            paused: session.sim.paused,
            reached: reading.isOpen && session.sim.time > from + 0.2,
          };
        },
        openFrom,
        { seconds: 2, from: openFrom, label: 'simulation advances with a sheet open', record },
      );
      if (index === 0) {
        await pressAction(page, 'reading.close');
      } else {
        await uiClick(page.locator('#reading button'));
      }
      assert.equal(await page.locator('#reading').isVisible(), false);
      if (index === 0) {
        await pressAction(page, 'ui.inventory-toggle');
        await uiClick(page.locator(`.inv-item[data-uid="${sheet.uid}"]`));
        const stowFrom = await page.evaluate(() => globalThis.skellyPlayTest.session.sim.time);
        await pressAction(page, 'inventory.best-pocket');
        await waitForSimulation(
          page,
          (uid) => {
            const { session } = globalThis.skellyPlayTest;
            const stowed = session.inventory.itemByUid(uid);
            return {
              time: session.sim.time,
              paused: session.sim.paused,
              reached: stowed !== undefined && session.inventory.locate(stowed)?.kind === 'pocket',
            };
          },
          sheet.uid,
          { seconds: 5, from: stowFrom, label: 'stow first sheet', record },
        );
        await pressAction(page, 'ui.inventory-toggle');
      }
    }
    assert.notEqual(mapCoverages[0], mapCoverages[1], 'separately found sheets cover different regions');
    proof = {
      before,
      during,
      menu,
      resumed: pageResumed,
      mapCoverages,
      report: { error: report.error, world: report.world },
    };
  } else {
    // Pure view fixture: no pickup/handling/movement claimed here.
    const marker = 'END-OF-READING';
    await page.evaluate(
      (end) =>
        globalThis.skellyPlayTest.reading.open({
          kind: 'text',
          readable: {
            title: 'T'.repeat(120),
            text:
              ('long'.repeat(1000) + '\n\nPaper paragraph & literal entity &copy;.\n\n'.repeat(400)).slice(
                0,
                12_000 - end.length,
              ) + end,
          },
        }),
      marker,
    );
    /** @type {Record<string, unknown>[]} */
    const sizes = [];
    /** @param {ViewportSize} viewport */
    const checkSize = async (viewport) => {
      await page.setViewportSize(viewport);
      const layout = await page.evaluate(() => {
        const paper = document.querySelector('.reading-paper');
        const text = document.querySelector('.reading-text');
        const button = paper?.querySelector('button');
        if (!(paper && text && button)) {
          throw new Error('The reading surface lacks its paper, text or button');
        }
        const box = paper.getBoundingClientRect();
        const putAway = button.getBoundingClientRect();
        return {
          width: innerWidth,
          height: innerHeight,
          left: box.left,
          right: box.right,
          top: box.top,
          bottom: box.bottom,
          buttonBottom: putAway.bottom,
          font: Number.parseFloat(getComputedStyle(text).fontSize),
          client: text.clientHeight,
          scroll: text.scrollHeight,
          horizontal: text.scrollWidth > text.clientWidth,
          text: text.textContent,
        };
      });
      assert.ok(
        layout.left >= 0 && layout.right <= layout.width && layout.top >= 0 && layout.bottom <= layout.height,
        JSON.stringify(layout),
      );
      assert.ok(layout.buttonBottom <= layout.height);
      assert.ok(layout.font >= 18);
      assert.ok(layout.client >= 64 && layout.scroll > layout.client);
      assert.equal(layout.horizontal, false);
      assert.equal(layout.text.length, 12_000);
      assert.ok(layout.text.includes('&copy;'));
      assert.equal(await page.locator('.reading-text img').count(), 0);
      sizes.push({ ...layout, text: undefined });
      await page.screenshot({ path: resolve(artifacts, `reading-${viewport.width}x${viewport.height}.png`) });
    };
    await checkSize({ width: 360, height: 640 });
    await checkSize({ width: 800, height: 600 });
    await pressAction(page, 'reading.first');
    await pressAction(page, 'reading.page-down');
    assert.ok(await page.locator('.reading-text').evaluate((text) => text.scrollTop > 0));
    await pressAction(page, 'reading.first');
    const textBox = await page.locator('.reading-text').boundingBox();
    assert.ok(textBox, 'the reading text has a layout box');
    await page.evaluate(
      ({ x, y }) => {
        globalThis.skellyPlayTest.input.cursorX = x;
        globalThis.skellyPlayTest.input.cursorY = y;
      },
      { x: textBox.x + textBox.width / 2, y: textBox.y + textBox.height / 2 },
    );
    await page.mouse.wheel(0, 200);
    await page.waitForFunction(() => (document.querySelector('.reading-text')?.scrollTop ?? 0) > 0);
    await pressAction(page, 'reading.last');
    const endVisible = await page.locator('.reading-text').evaluate((text, end) => {
      const node = document.createTreeWalker(text, NodeFilter.SHOW_TEXT).nextNode();
      if (!(node instanceof Text)) {
        throw new Error('The reading text has no text node');
      }
      const range = document.createRange();
      range.setStart(node, node.data.length - end.length);
      range.setEnd(node, node.data.length);
      const last = range.getBoundingClientRect();
      const box = text.getBoundingClientRect();
      return last.top >= box.top && last.bottom <= box.bottom + 1;
    }, marker);
    assert.equal(endVisible, true);
    await uiClick(page.getByRole('button', { name: 'Put away reading' }));
    assert.equal(await page.locator('#reading').isVisible(), false);
    await page.evaluate(() => {
      const { session } = globalThis.skellyPlayTest;
      const map = session.inventory.createRolled({
        type: 'regional_map',
        count: 1,
        condition: 1,
        paperMap: { x: -1, z: 2 },
      });
      if (!session.inventory.add(map, { kind: 'hand', side: 'right' })) {
        throw new Error('Could not place pending map owner in hand');
      }
      /** @type {PromiseWithResolvers<void>} */
      const pending = Promise.withResolvers();
      globalThis.resolvePendingMap = pending.resolve;
      globalThis.pendingMapOwner = map.uid;
      globalThis.skellyPlayTest.reading.open(
        { kind: 'paperMap', ownerUid: map.uid, coverage: { x: -1, z: 2 }, title: 'Map A', itemType: 'regional_map' },
        pending.promise,
      );
    });
    assert.equal(await page.locator('.reading-map[data-coverage="-1,2"]').count(), 1);
    assert.equal(await page.locator('.reading-map').getAttribute('aria-busy'), 'true');
    await page.evaluate(() => globalThis.skellyPlayTest.reading.revalidate(() => false));
    assert.equal(await page.locator('#reading').isVisible(), false, 'losing the held map closes a pending surface');
    await page.evaluate(() => globalThis.resolvePendingMap());
    assert.equal(await page.locator('#reading').isVisible(), false, 'a late map completion cannot reopen its owner');
    await page.evaluate(() => {
      /** @type {PromiseWithResolvers<void>} */
      const pending = Promise.withResolvers();
      globalThis.resolveReplacedMap = pending.resolve;
      globalThis.skellyPlayTest.reading.open(
        {
          kind: 'paperMap',
          ownerUid: globalThis.pendingMapOwner,
          coverage: { x: 4, z: -3 },
          title: 'Map B',
          itemType: 'regional_map',
        },
        pending.promise,
      );
    });
    assert.equal(await page.locator('.reading-map[data-coverage="4,-3"]').count(), 1);
    await page.evaluate(() => globalThis.resolveReplacedMap());
    await page.waitForFunction(() => document.querySelector('.reading-map')?.getAttribute('aria-busy') === 'false');
    assert.equal(await page.locator('.reading-map').getAttribute('data-coverage'), '4,-3');
    await pressAction(page, 'reading.close');
    await page.evaluate(() =>
      globalThis.skellyPlayTest.reading.open({
        kind: 'text',
        readable: { title: 'Main menu close', text: 'Placeholder' },
      }),
    );
    await pressAction(page, 'ui.main-menu-toggle');
    assert.equal(await page.locator('#reading').isVisible(), false);
    assert.equal(await page.locator('#overlay').isVisible(), true);
    await pressAction(page, 'ui.main-menu-toggle');
    await page.waitForFunction(() => globalThis.skellyPlayTest.input.locked);
    await page.evaluate(() =>
      globalThis.skellyPlayTest.reading.open({
        kind: 'text',
        readable: { title: 'Pointer loss', text: 'Placeholder' },
      }),
    );
    await page.evaluate(() => document.exitPointerLock());
    await page.waitForFunction(
      () => !(globalThis.skellyPlayTest.input.locked || globalThis.skellyPlayTest.reading.isOpen),
    );
    assert.equal(await page.locator('#overlay').isVisible(), true);
    await page.locator('#go').click();
    await page.waitForFunction(() => globalThis.skellyPlayTest.input.locked);
    const generationBeforeLiveCheckpoint = await page.evaluate(
      () => globalThis.skellySaveTest.saveState().savedGeneration,
    );
    await page.evaluate(() => globalThis.skellySaveTest.triggerPeriodicCheckpoint());
    await page.waitForFunction(
      (generation) => globalThis.skellySaveTest.saveState().savedGeneration > generation,
      generationBeforeLiveCheckpoint,
    );
    const generationBeforeDeath = await page.evaluate(() => globalThis.skellySaveTest.saveState().savedGeneration);
    await page.evaluate(() => {
      /** @type {PromiseWithResolvers<void>} */
      const pending = Promise.withResolvers();
      globalThis.resolveWorldReplacedMap = pending.resolve;
      globalThis.skellyPlayTest.reading.open(
        {
          kind: 'paperMap',
          ownerUid: globalThis.pendingMapOwner,
          coverage: { x: 4, z: -3 },
          title: 'Map replaced by death',
          itemType: 'regional_map',
        },
        pending.promise,
      );
      globalThis.skellyPlayTest.session.sim.hurt(9999, 'reading browser fixture');
    });
    await page.locator('#death').waitFor({ state: 'visible' });
    await page.evaluate(() => globalThis.skellySaveTest.triggerPeriodicCheckpoint());
    await page.waitForFunction(
      (generation) => globalThis.skellySaveTest.saveState().savedGeneration > generation,
      generationBeforeDeath,
    );
    assert.equal(await page.locator('#overlay').isVisible(), false);
    assert.equal(await page.locator('#reading').isVisible(), false);
    await page.waitForFunction(() => !globalThis.skellyPlayTest.input.locked);
    const deathHits = await stillMenuHitTests();
    process.stdout.write(`MENU_HIT_TESTS death ${JSON.stringify(deathHits)}\n`);
    assert.equal(deathHits.calls + deathHits.eventCalls, 0, 'death card does not hit-test with the pointer unlocked');
    await page.evaluate(() => {
      const { requestPointerLock } = Element.prototype;
      if (typeof requestPointerLock !== 'function') {
        throw new Error('Element.requestPointerLock is unavailable');
      }
      let requests = 0;
      Object.defineProperty(Element.prototype, 'requestPointerLock', {
        configurable: true,
        /**
         * @this {Element}
         * @param {PointerLockOptions} [options]
         */
        value(options) {
          requests += 1;
          return requestPointerLock.call(this, options);
        },
      });
      Object.defineProperty(globalThis, 'deathMenuPointerLockRequests', { get: () => requests });
    });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => {
      const overlay = document.querySelector('#overlay');
      const go = document.querySelector('#go');
      return overlay instanceof HTMLElement && go instanceof HTMLElement && !overlay.hidden && go.hidden;
    });
    const deathMenuOpened = await page.evaluate(() => {
      const overlay = document.querySelector('#overlay');
      const go = document.querySelector('#go');
      if (!(overlay instanceof HTMLElement && go instanceof HTMLElement)) {
        throw new Error('The death menu lacks its overlay or go button');
      }
      return { overlayHidden: overlay.hidden, goHidden: go.hidden };
    });
    assert.deepEqual(deathMenuOpened, { overlayHidden: false, goHidden: true });
    await page.locator('#overlay').click({ position: { x: 8, y: 8 } });
    assert.equal(await page.evaluate(() => globalThis.deathMenuPointerLockRequests), 0);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => {
      const overlay = document.querySelector('#overlay');
      return overlay instanceof HTMLElement && overlay.hidden;
    });
    const newCharacter = page.locator('#death button');
    assert.equal(await page.locator('#death').isVisible(), true);
    assert.equal(await newCharacter.isVisible(), true);
    const feedbackLink = page.locator('#death a');
    assert.equal(await feedbackLink.isVisible(), true);
    const [deathFeedbackHref, menuFeedbackHref] = await Promise.all([
      feedbackLink.getAttribute('href'),
      page.locator('#playtest-feedback').getAttribute('href'),
    ]);
    assert.ok(menuFeedbackHref);
    assert.equal(deathFeedbackHref, menuFeedbackHref);
    await page.context().route('https://github.com/**', (route) => route.fulfill({ status: 200, body: '' }));
    const feedbackPopupPromise = page.waitForEvent('popup');
    await feedbackLink.click();
    const feedbackPopup = await feedbackPopupPromise;
    await feedbackPopup.waitForLoadState('domcontentloaded');
    await feedbackPopup.close();
    await page.context().unroute('https://github.com/**');
    assert.equal(await page.locator('#death').isVisible(), true);
    assert.equal(await newCharacter.isVisible(), true);
    assert.equal(await page.evaluate(() => globalThis.deathMenuPointerLockRequests), 0);

    const generationBeforeSuccessor = await page.evaluate(() => globalThis.skellySaveTest.saveState().savedGeneration);
    await newCharacter.click();
    await page.waitForFunction(() => globalThis.skellyPlayTest.session.sim.dead === undefined);
    const successor = await page.evaluate(() => {
      const snapshot = globalThis.skellyPlayTest.captureSnapshot();
      return { worldId: snapshot.world.id, characterId: snapshot.character.id };
    });
    await page.evaluate(() => globalThis.resolveWorldReplacedMap());
    assert.equal(
      await page.locator('#reading').isVisible(),
      false,
      'a map read pending at death does not open for the next character',
    );
    await page.waitForFunction((generation) => {
      const { savedGeneration, writing, queued } = globalThis.skellySaveTest.saveState();
      return savedGeneration > generation && !(writing || queued);
    }, generationBeforeSuccessor);
    assert.equal(await page.evaluate(() => globalThis.skellySaveTest.saveState().failure), '');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false');
    assert.deepEqual(
      await page.evaluate(() => {
        const snapshot = globalThis.skellySaveTest.controller.restored;
        return {
          worldId: snapshot?.world.id,
          characterId: snapshot?.character.id,
          alive: snapshot?.character.simulation.dead === undefined,
        };
      }),
      { ...successor, alive: true },
      'the title offers the saved living successor, not an unrelated world or the death checkpoint',
    );
    assert.equal(await page.locator('#continue').isVisible(), true);
    await page.locator('#go').click();
    await page.locator('#save-confirmation').waitFor({ state: 'visible' });
    await page.locator('#save-replace-confirm').click();
    await page.waitForFunction(
      () => {
        const loading = document.querySelector('#world-loading');
        return (
          loading instanceof HTMLElement &&
          loading.dataset.state === 'ready' &&
          globalThis.readingWitness &&
          globalThis.skellyPlayTest.session.sim.dead === undefined
        );
      },
      undefined,
      { timeout: 60_000 },
    );
    assert.equal(await page.locator('#save-confirmation').isVisible(), false);
    assert.notEqual(
      await page.evaluate(() => globalThis.skellyPlayTest.captureSnapshot().world.id),
      successor.worldId,
      'skipping Continue and confirming replacement launches a different world',
    );
    assert.equal(await page.locator('#reading').isVisible(), false, 'replacement does not reopen the pending map read');
    proof = { sizes, endVisible, deathMenuOpened, feedbackHref: deathFeedbackHref };
  }
  assert.deepEqual(triggeredErrors, mode === 'consumer' ? ['Browser-stage game-loop failure'] : []);
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(artifacts, 'result.json'),
    JSON.stringify({ mode, ...proof, states, errors, triggeredErrors }, null, 2),
  );
} finally {
  await browser?.close();
  await vite.close();
}
