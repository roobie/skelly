// biome-ignore-all lint/correctness/noNodejsModules: assertions belong to the standalone browser flow
// biome-ignore-all lint/suspicious/noMisplacedAssertion: assertions belong to the standalone browser flow
import assert from 'node:assert/strict';
import process from 'node:process';
import { chooseHeldAction } from './action-menu.mjs';
import { holdAction, pressAction, tapAction } from './input-actions.mjs';
import { lookTo } from './lookInput.mjs';
import { pressWithDrawnCursor } from './menu-pointer.mjs';
import {
  enterLoadedWorld,
  loadStartScreen,
  openStagePage,
  playTestUrl,
  restartInputRecording,
} from './primaryActionPage.mjs';
import { waitForSimulation } from './simulation-wait.mjs';

/**
 * @import { Browser, Page } from 'playwright'
 * @import { Vec3 } from '@skelly/engine/world'
 * @import { BrowserStageMode } from './stage-mode.mjs'
 */

/**
 * Solve against the posed eye, not a head-height approximation: a mounted item is a small interaction target.
 * @param {Page} page
 * @param {Vec3} point
 */
const aimAtPoint = async (page, point) => {
  const look = await page.evaluate(async (target) => {
    const moduleUrl = '/@stage/@skelly/engine/internal/core/playerLookPose.ts';
    const { playerEyePosition } = /** @type {typeof import('@skelly/engine/internal/core/playerLookPose.ts')} */ (
      await import(moduleUrl)
    );
    const r = globalThis.primaryActionTest;
    const figure = [...r.inventory.registry.figures.values()].find((entry) => entry.capability === 'player');
    if (!figure) {
      throw new Error('The playing character has no figure');
    }
    let { yaw, pitch } = r.input.controls;
    for (let step = 0; step < 24; step++) {
      const eye = playerEyePosition({
        feet: r.session.playerFigureFeet,
        blockSize: r.scale.blockSize,
        yaw,
        pitch,
        stance: r.session.stance,
        figure,
        models: r.inventory.registry.models,
      });
      const dx = target[0] - eye[0];
      const dy = target[1] - eye[1];
      const dz = target[2] - eye[2];
      yaw = Math.atan2(-dx, -dz);
      pitch = Math.atan2(dy, Math.hypot(dx, dz));
    }
    return { yaw, pitch };
  }, point);
  await lookTo(page, look);
};

/**
 * Extends the interaction flow with real held-menu placement, destination refusal, ordinary recovery and a fuse lit
 * by pulling the pin where the charge sits.
 * @param {Browser} browser
 * @param {number} port
 * @param {BrowserStageMode | undefined} renderOverride
 */
export const verifyBreachCharge = async (browser, port, renderOverride) => {
  const { page, pageErrors } = await openStagePage(browser, { width: 1280, height: 900 });
  try {
    await loadStartScreen(
      page,
      playTestUrl({
        stage: 'primary-action',
        port,
        startMod: 'skelly.deadvox.scenario.test-house.breach-charge-look',
        hash: { debug: true, seed: 1, radius: 48 },
        renderOverride,
      }),
    );
    await enterLoadedWorld(page);
    // Mortality is not the placement contract; this goes through the player's debug action.
    await pressAction(page, 'debug.god-toggle');
    await restartInputRecording(page);
    const fixture = await page.evaluate(() => {
      const r = globalThis.primaryActionTest;
      const held = Object.values(r.inventory.hands).find(
        (item) =>
          item && r.inventory.registry.items.get(item.type)?.explosive?.blast.materialTargets === 'face-neighbours',
      );
      const crate = [...r.inventory.entities.all].find((piece) => piece.type === 'breach_charge_look_crate');
      if (!(held && crate)) {
        throw new Error('The breach-charge start must prepare a held charge and movable crate');
      }
      const spec = r.inventory.registry.items.get(held.type)?.explosive;
      if (!spec) {
        throw new Error('The held charge lacks explosive tuning');
      }
      const [x, y, z] = crate.pos;
      const [w, h, d] = crate.size;
      return {
        uid: held.uid,
        crateUid: crate.uid,
        point: [x + w / 2, y + h / 2, z + d / 2],
        fuse: spec.fuseSimSeconds,
      };
    });
    await page.evaluate((uid) => {
      globalThis.primaryActionTest.dispatchScreenCommand({ kind: 'inventory.assign', itemUid: uid, slot: 0 });
    }, fixture.uid);
    await page.waitForFunction((uid) => globalThis.primaryActionTest.quickbar.slots[0] === uid, fixture.uid);
    await pressAction(page, 'ui.inventory-toggle');
    const heldTile = `.inv-item[data-uid="${fixture.uid}"]`;
    await page.locator(heldTile).waitFor({ state: 'visible' });
    await pressWithDrawnCursor(page, heldTile);
    await page.locator(`${heldTile}.selected`).waitFor();
    await pressAction(page, 'inventory.activate');
    await page.waitForFunction((uid) => {
      const r = globalThis.primaryActionTest;
      const item = r.inventory.itemByUid(uid);
      return item && r.session.fuses.state(item) === 'pulled';
    }, fixture.uid);
    await pressAction(page, 'ui.inventory-toggle');
    const releasePin = await holdAction(page, 'quickbar.use.1');
    try {
      await page.waitForFunction((uid) => {
        const r = globalThis.primaryActionTest;
        const item = r.inventory.itemByUid(uid);
        return item && r.session.fuses.state(item) === 'in';
      }, fixture.uid);
    } finally {
      await releasePin();
    }
    await chooseHeldAction(page, 'place');
    await page.waitForFunction(() => globalThis.primaryActionTest.keyboardInput.context().context === 'picking');
    await lookTo(page, { yaw: 0, pitch: 1.2 });
    await tapAction(page, 'world.interact');
    const refused = await page.evaluate((uid) => {
      const r = globalThis.primaryActionTest;
      const item = r.inventory.itemByUid(uid);
      return {
        context: r.keyboardInput.context().context,
        location: item && r.inventory.locate(item)?.kind,
        mounts: r.inventory.mounted.filter(({ item: mounted }) => mounted.uid === uid).length,
      };
    }, fixture.uid);
    assert.equal(refused.context, 'picking', 'a bad destination keeps the admitted pick');
    assert.equal(refused.location, 'hand', 'a denied tap spends no item');
    assert.equal(refused.mounts, 0);
    await aimAtPoint(page, /** @type {Vec3} */ (fixture.point));
    await tapAction(page, 'world.interact');
    await page
      .waitForFunction(
        (uid) => globalThis.primaryActionTest.inventory.mounted.some(({ item }) => item.uid === uid),
        fixture.uid,
      )
      .catch(async (error) => {
        const state = await page.evaluate((uid) => {
          const r = globalThis.primaryActionTest;
          return {
            notice: r.getNotice(),
            context: r.keyboardInput.context().context,
            pos: r.session.body.pos,
            yaw: r.input.controls.yaw,
            pitch: r.input.controls.pitch,
            crate: r.inventory.entities.byUid(uid),
          };
        }, fixture.crateUid);
        throw new Error(`Face placement did not commit: ${JSON.stringify(state)}`, { cause: error });
      });
    const planted = await page.evaluate((uid) => {
      const r = globalThis.primaryActionTest;
      const mount = r.inventory.mounted.find(({ item }) => item.uid === uid);
      if (!mount) {
        throw new Error('The accepted placement has no owner');
      }
      return {
        anchor: mount.anchor,
        point: r.inventory.resolveFace(mount.anchor)?.point,
        state: r.session.fuses.state(mount.item),
        context: r.keyboardInput.context().context,
      };
    }, fixture.uid);
    assert.equal(planted.context, 'play', 'accepted placement ends picking');
    assert.equal(planted.state, 'in', 'placing a pinned charge is inert');
    assert.equal(planted.anchor.kind, 'piece');
    if (planted.anchor.kind !== 'piece' || !planted.point) {
      throw new Error('The crate placement did not record its supporting face');
    }
    assert.equal(planted.anchor.uid, fixture.crateUid);
    /** Aims at the placed charge until the interaction pick reaches it. */
    const aimAtPlaced = async () => {
      await aimAtPoint(page, /** @type {Vec3} */ (planted.point));
      await page.waitForFunction((uid) => {
        const target = globalThis.primaryActionTest.interactionTargetAt();
        return target?.kind === 'item' && target.item.uid === uid;
      }, fixture.uid);
    };
    await aimAtPlaced();
    // An inert placed charge's hold offers Wield beside Pull pin.
    await chooseHeldAction(page, 'wield', 'world.interact');
    await page.waitForFunction((uid) => {
      const { inventory } = globalThis.primaryActionTest;
      const item = inventory.itemByUid(uid);
      return item && inventory.locate(item)?.kind === 'hand';
    }, fixture.uid);
    await page.waitForFunction(() => !globalThis.primaryActionTest.queue.busy);
    await chooseHeldAction(page, 'place');
    await page.waitForFunction(() => globalThis.primaryActionTest.keyboardInput.context().context === 'picking');
    await aimAtPoint(page, /** @type {Vec3} */ (fixture.point));
    await tapAction(page, 'world.interact');
    await page.waitForFunction(
      (uid) => globalThis.primaryActionTest.inventory.mounted.some(({ item }) => item.uid === uid),
      fixture.uid,
    );
    // Pulling the pin where the charge sits lights its fuse there.
    await aimAtPlaced();
    await chooseHeldAction(page, 'pull-pin', 'world.interact');
    await page.waitForFunction((uid) => {
      const r = globalThis.primaryActionTest;
      const mount = r.inventory.mounted.find(({ item }) => item.uid === uid);
      return mount && r.session.fuses.state(mount.item) === 'burning';
    }, fixture.uid);
    const recorded = await page.evaluate((uid) => {
      const recorder = globalThis.primaryActionTest.inputRecorder;
      if (!recorder) {
        throw new Error('The placement flow is not recording input');
      }
      const payloads = recorder.copyInputs().actions.flatMap(({ payload }) => (payload ? [payload] : []));
      return {
        places: payloads.filter((payload) => payload.kind === 'item.place' && payload.itemUid === uid),
        pins: payloads.filter((payload) => payload.kind === 'item.pin' && payload.itemUid === uid).length,
      };
    }, fixture.uid);
    assert.equal(recorded.places.length, 2, 'only the two admitted placements record item.place');
    assert(
      recorded.places.every(
        (payload) =>
          payload.kind === 'item.place' && payload.anchor.kind === 'piece' && payload.anchor.uid === fixture.crateUid,
      ),
    );
    assert.equal(recorded.pins, 1, 'the pin pulled in place records item.pin');
    await waitForSimulation(
      page,
      ({ uid }) => {
        const r = globalThis.primaryActionTest;
        return {
          time: r.session.sim.time,
          paused: r.session.sim.paused,
          reached: r.inventory.itemByUid(uid) === undefined,
        };
      },
      fixture,
      {
        seconds: fixture.fuse + 1,
        label: 'mounted charge is consumed by its running fuse',
        record: (line) => process.stdout.write(`${line}\n`),
      },
    );
    assert.equal(
      await page.evaluate(
        (uid) => globalThis.primaryActionTest.inventory.mounted.some(({ item }) => item.uid === uid),
        fixture.uid,
      ),
      false,
    );
    assert.deepEqual(pageErrors, []);
  } finally {
    await page.close();
  }
};
