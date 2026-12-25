// biome-ignore-all lint/suspicious/noMisplacedAssertion: browser contract helpers assert the observed game state
// biome-ignore-all lint/performance/noAwaitInLoops: the ready wait counts consecutive frames, one after another
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { aimVehiclePart, parkCursorOn } from './craft-catalogue-flow.mjs';
import { inlineStartMod } from './gameUrl.mjs';
import { holdAction, pressAction, tapAction } from './input-actions.mjs';

/** @import { Locator, Page } from 'playwright' */

/** The fire engine locker whose shutter the flow raises, and an item its load-out stows. */
const locker = { shutter: 'locker_shutter_mid_near', stowed: 'crowbar' };

/** The car the flow drives: its driver's seat, the door beside it, and how far it is driven, in metres. */
const car = { seat: 'front_seat_near', beside: 'front_seat_far', door: 'front_door_near', metres: 3 };

/** A second hatchback, its tank empty, whose starter is only ever refused. */
const emptyCar = 'fixture.vehicle-locker.empty-car';
const drivenCar = 'fixture.vehicle-locker.car';

const ground = 20;

/**
 * A quiet flat site with a fire engine and two hatchbacks on it, and the player standing between the engine's near mid
 * locker and the driven car's door, so neither looting nor getting in needs a walk or world work first. The empty car
 * is a step aside.
 */
export const vehicleLockerStart = {
  ...inlineStartMod('fixture.vehicle-locker', {
    allSkills: 10,
    debugOnly: true,
    density: null,
    id: 'vehicle_locker_start',
    kit: [],
    recipes: [],
    seed: 1,
    site: 'vehicleLocker',
    skills: {},
    startTimeGameTimeOfDay: '12:00',
    wounds: [],
  }),
  layouts: [
    {
      id: 'vehicleLocker',
      demo: true,
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      bounds: { x0: -32, z0: -32, x1: 32, z1: 32 },
      ground,
      terrain: [],
      buildings: [],
      woodlands: [],
      tracks: [],
      // Faces the engine's near side, beside the mid locker.
      player: { position: [0, ground + 0.5, -3], bearing: 0 },
      actors: [],
      vehicles: [
        {
          blueprint: 'fire_engine',
          placementKey: 'fixture.vehicle-locker.fire-engine',
          // Its wheels stand on the ground, as the player does.
          position: [0, ground + 0.5, 0],
          facing: 's',
        },
        // Behind the player, its driver's door towards them and clear of its swing; its nose has open ground ahead.
        {
          blueprint: 'hatchback',
          placementKey: drivenCar,
          position: [0, ground + 0.5, -5.25],
          facing: 'n',
          // biome-ignore lint/style/useNamingConvention: a fitting id of the vehicle's blueprint.
          liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 20_000_000 } },
        },
        // Beside the player, its driver's door towards them.
        { blueprint: 'hatchback', placementKey: emptyCar, position: [-3.1, ground + 0.5, -3.65], facing: 'e' },
      ],
    },
  ],
};

/**
 * Presses an inventory item as a player would. Under pointer lock a mouse move would carry the drawn cursor off the
 * item, so the press happens where the cursor is parked; without the lock it is an ordinary click.
 * @param {Page} page
 * @param {Locator} locator
 */
const pressItem = async (page, locator) => {
  const hidden = await page.locator('#game-cursor').evaluate((/** @type {HTMLElement} */ cursor) => cursor.hidden);
  if (hidden) {
    await locator.click();
    return;
  }
  await parkCursorOn(page, locator);
  await page.mouse.down();
  await page.mouse.up();
};

/**
 * Enters play from the page's menu and waits until it is ready and stays so, since the boot's ready transition closes
 * any open screen.
 * @param {Page} page
 */
const bootFromMenu = async (page) => {
  await page.waitForFunction(() => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false');
  await page.locator('#go').click();
  await page.waitForFunction(() => {
    const overlay = document.querySelector('#overlay');
    const loading = document.querySelector('#world-loading');
    return (
      globalThis.skellyPlayTest &&
      overlay instanceof HTMLElement &&
      overlay.hidden &&
      loading instanceof HTMLElement &&
      loading.hidden &&
      loading.dataset.state === 'ready'
    );
  });
  await page.evaluate(async () => {
    for (;;) {
      const flips = globalThis.foregripFitTest.readyFlips;
      let held = 0;
      while (held < 30) {
        await new Promise(requestAnimationFrame);
        held = globalThis.skellyPlayTest.worldLoading.ready ? held + 1 : 0;
      }
      if (globalThis.foregripFitTest.readyFlips === flips) {
        return;
      }
    }
  });
};

/**
 * Boots the start at `url` and waits until play is ready and stays so, since the boot's ready transition closes any
 * open screen.
 * @param {Page} page
 * @param {string} url
 */
const bootToPlay = async (page, url) => {
  await page.goto(url);
  await bootFromMenu(page);
};

/**
 * A tap of the use key on the aimed shutter raises it in the sim and redraws its vehicle.
 * @param {Page} page
 * @param {string} fittingId
 */
const raiseShutter = async (page, fittingId) => {
  const { vehicleId } = await aimVehiclePart(page, { fittingId });
  const before = await page.evaluate(
    (id) => ({
      drawn: globalThis.skellyPlayTest.view.vehicles.groupFor(id)?.uuid,
      notice: globalThis.skellyPlayTest.notice,
    }),
    vehicleId,
  );
  await tapAction(page, 'world.interact');
  // A refusal ends the wait as a raise does, so a refused tap fails here with its own words.
  const settled = await page.waitForFunction(
    ({ id, part, notice }) => {
      const { session, notice: now } = globalThis.skellyPlayTest;
      const state = {
        open: session.inventory.vehicles.get(id)?.fittings.find((fitting) => fitting.id === part)?.open === true,
        refused: now === notice ? null : now,
      };
      return (state.open || state.refused !== null) && state;
    },
    { id: vehicleId, part: fittingId, notice: before.notice },
  );
  assert.deepEqual(await settled.jsonValue(), { open: true, refused: null }, 'the shutter rises in the sim');
  await page.waitForFunction(({ id, drawn }) => globalThis.skellyPlayTest.view.vehicles.groupFor(id)?.uuid !== drawn, {
    id: vehicleId,
    drawn: before.drawn,
  });
  return vehicleId;
};

/**
 * Holds the key of `action` until the page's `reached` holds of `argument`.
 * @template T
 * @param {Page} page
 * @param {string} action
 * @param {(argument: T) => unknown} reached
 * @param {T} argument
 */
const holdUntil = async (page, action, reached, argument) => {
  const release = await holdAction(page, action);
  try {
    await page.waitForFunction(/** @type {any} */ (reached), argument);
  } finally {
    await release();
  }
};

/**
 * Taps the use key on the driver's door and waits for it to have swung to `open`.
 * @param {Page} page
 * @param {number} vehicleId
 * @param {boolean} open
 */
const useDoor = async (page, vehicleId, open) => {
  // The play notice outlives its line on screen, so only a new one is the door's refusal.
  const earlier = await page.evaluate(() => globalThis.skellyPlayTest.notice);
  await tapAction(page, 'world.interact');
  await page.waitForFunction(
    ({ id, door, want, stale }) => {
      const { session, notice } = globalThis.skellyPlayTest;
      const { vehicles } = session.inventory;
      const is = vehicles.get(id)?.fittings.find((fitting) => fitting.id === door)?.open === true;
      if (!is && want && notice && notice !== stale) {
        throw new Error(`the door did not open: ${notice}`);
      }
      return is === want && !vehicles.swingingAt(id, door, session.sim.time);
    },
    { id: vehicleId, door: car.door, want: open, stale: earlier },
  );
};

/**
 * Turns the seated player's look by mouse moves until the use key's target is the seat in `fittingId`, or without one
 * a doorway of the seat the player is in.
 * @param {Page} page
 * @param {string} [fittingId]
 */
const aimFromSeat = (page, fittingId) =>
  page.evaluate((wanted) => {
    const turn = (/** @type {number} */ movementX, /** @type {number} */ movementY) =>
      document.dispatchEvent(new MouseEvent('mousemove', { movementX, movementY }));
    // Up to the top of the look, then down row by row, each row round a full circle.
    turn(0, -10_000);
    for (let row = 0; row < 60; row++) {
      for (let step = 0; step < 160; step++) {
        const target = globalThis.skellyPlayTest.interactionTargetAt();
        if (wanted ? target?.kind === 'vehicle' && target.fittingId === wanted : target?.kind === 'doorway') {
          return;
        }
        turn(25, 0);
      }
      turn(0, 25);
    }
    throw new Error(`No look from the seat finds ${wanted}`);
  }, fittingId);

/**
 * From the wheel: a tap on the seat beside does nothing, a hold moves there, and a hold on the driver's seat comes back.
 * @param {Page} page
 * @param {number} vehicleId
 */
const moveAcrossAndBack = async (page, vehicleId) => {
  const inSeat = (/** @type {string} */ seat) => globalThis.skellyPlayTest.session.seat.occupied?.fittingId === seat;
  await aimFromSeat(page, car.beside);
  await tapAction(page, 'world.interact');
  // Frames enough for a command the tap had sent to start the door swinging.
  const door = await page.evaluate(
    async ({ id, part }) => {
      for (let frame = 0; frame < 5; frame++) {
        await new Promise(requestAnimationFrame);
      }
      const { session } = globalThis.skellyPlayTest;
      const { vehicles } = session.inventory;
      return {
        open: vehicles.get(id)?.fittings.find((fitting) => fitting.id === part)?.open === true,
        swinging: vehicles.swingingAt(id, part, session.sim.time),
        jobs: session.queue.jobs.length,
      };
    },
    { id: vehicleId, part: car.door },
  );
  assert.deepEqual(door, { open: true, swinging: false, jobs: 0 }, 'a tap on another seat leaves the door alone');
  assert.ok(await page.evaluate(inSeat, car.seat), 'a tap on another seat moves nobody');
  await holdUntil(page, 'world.interact', inSeat, car.beside);
  await aimFromSeat(page, car.seat);
  await holdUntil(page, 'world.interact', inSeat, car.seat);
  assert.equal((await carAsIs(page, vehicleId)).seated, true);
  // A move leaves the look straight ahead, on nothing the key acts on.
  await page.waitForFunction(() => globalThis.skellyPlayTest.interactionTargetAt() === undefined);
};

/**
 * Where build `id` stands, in metres, and whether its engine turns and the player sits in it.
 * @param {Page} page
 * @param {number} vehicleId
 */
const carAsIs = (page, vehicleId) =>
  page.evaluate((id) => {
    const { session } = globalThis.skellyPlayTest;
    const view = session.drive.view(id);
    return {
      at: view && [view.pose.position.x, view.pose.position.y, view.pose.position.z],
      running: view?.reading?.stopped === false,
      seated: session.seat.occupied !== undefined,
    };
  }, vehicleId);

/**
 * Walks the player in a straight line until level with `to`, in blocks across the ground.
 * @param {Page} page
 * @param {[number, number]} to
 */
const walkTo = async (page, to) => {
  const along = await page.evaluate(([x, z]) => {
    const { session, input } = globalThis.skellyPlayTest;
    const [fromX, , fromZ] = session.body.pos;
    input.controls.yaw = Math.atan2(fromX - x, fromZ - z);
    const length = Math.hypot(x - fromX, z - fromZ);
    return /** @type {[number, number]} */ ([(x - fromX) / length, (z - fromZ) / length]);
  }, to);
  await holdUntil(
    page,
    'movement.forward',
    (/** @type {{ to: [number, number]; along: [number, number] }} */ { to: [x, z], along: [dx, dz] }) => {
      const [atX, , atZ] = globalThis.skellyPlayTest.session.body.pos;
      return (x - atX) * dx + (z - atZ) * dz <= 0;
    },
    { to, along },
  );
};

/**
 * The build the fixture placed as `placementKey`.
 * @param {Page} page
 * @param {string} placementKey
 */
const buildOf = async (page, placementKey) => {
  const id = await page.evaluate(
    (key) => globalThis.skellyPlayTest.session.inventory.vehicles.idForPlacementKey(key),
    placementKey,
  );
  assert.ok(id !== undefined, `the fixture has ${placementKey}`);
  return id;
};

/**
 * From the wheel of the car with no fuel, looking at its doorway: the refused starter's reason shows once, and the
 * doorway's key stays offered beside it.
 * @param {Page} page
 */
const refusedAtTheDoorway = async (page) => {
  const id = await buildOf(page, emptyCar);
  const stood = await page.evaluate(() => {
    const [x, , z] = globalThis.skellyPlayTest.session.body.pos;
    return /** @type {[number, number]} */ ([x, z]);
  });
  // Its seat is out of reach from here, so a step towards it.
  await walkTo(page, [stood[0] - 1.8, stood[1]]);
  await aimVehiclePart(page, { fittingId: car.door, vehicleId: id });
  await useDoor(page, id, true);
  await aimVehiclePart(page, { fittingId: car.seat, vehicleId: id });
  const inIt = (/** @type {number} */ vehicleId) =>
    globalThis.skellyPlayTest.session.seat.occupied?.vehicleId === vehicleId;
  await holdUntil(page, 'world.interact', inIt, id);
  await aimFromSeat(page);
  const prompt = page.locator('#prompt');
  await page.waitForFunction(() => document.querySelector('#prompt')?.textContent?.trim());
  const offered = (await prompt.textContent()) ?? '';
  const earlier = await page.evaluate(() => globalThis.skellyPlayTest.notice);
  await holdUntil(
    page,
    'drive.starter',
    (/** @type {string | null} */ was) => {
      const { notice } = globalThis.skellyPlayTest;
      return notice && notice !== was && document.querySelector('#prompt')?.textContent?.includes(notice);
    },
    earlier,
  );
  const reason = await page.evaluate(() => globalThis.skellyPlayTest.notice ?? '');
  const shown = (await prompt.textContent()) ?? '';
  assert.equal(shown.split(reason).length - 1, 1, `the refusal shows once: ${shown}`);
  // What the doorway offered before the press, which was no copy of the reason, is offered still.
  assert.ok(!offered.includes(reason) && shown.includes(offered.trim()), `the doorway's key stays offered: ${shown}`);
  await holdUntil(
    page,
    'world.interact',
    () => globalThis.skellyPlayTest.session.seat.occupied === undefined,
    undefined,
  );
  await walkTo(page, stood);
};

/**
 * Gets into the hatchback by its door, starts it, drives it a few metres, stops it and gets out, all by the player's
 * keys, leaving the engine running.
 * @param {Page} page
 * @returns {Promise<number>} the build driven
 */
const driveCar = async (page) => {
  const vehicleId = await buildOf(page, drivenCar);
  await aimVehiclePart(page, { fittingId: car.door, vehicleId });
  await useDoor(page, vehicleId, true);
  await aimVehiclePart(page, { fittingId: car.seat, vehicleId });
  // Getting in is the seat's one held action, so the hold takes it without a menu to pick from.
  await holdUntil(
    page,
    'world.interact',
    (/** @type {number} */ id) => globalThis.skellyPlayTest.session.seat.occupied?.vehicleId === id,
    vehicleId,
  );
  await moveAcrossAndBack(page, vehicleId);
  await aimFromSeat(page);
  await useDoor(page, vehicleId, false);

  const from = (await carAsIs(page, vehicleId)).at;
  assert.ok(from, 'the car the player sits in is read');
  await holdUntil(
    page,
    'drive.starter',
    (/** @type {number} */ id) => globalThis.skellyPlayTest.session.drive.view(id)?.reading?.stopped === false,
    vehicleId,
  );
  await pressAction(page, 'drive.gear.1');
  await holdUntil(
    page,
    'drive.throttle',
    ({ id, x, metres }) => (globalThis.skellyPlayTest.session.drive.view(id)?.pose.position.x ?? x) - x > metres,
    { id: vehicleId, x: from[0] ?? 0, metres: car.metres },
  );
  await pressAction(page, 'drive.handbrake');
  await holdUntil(
    page,
    'drive.brake',
    (/** @type {number} */ id) => {
      const { x = 1, z = 1 } = globalThis.skellyPlayTest.session.drive.view(id)?.velocity ?? {};
      return Math.hypot(x, z) < 0.1;
    },
    vehicleId,
  );
  // A car comes to rest only once nothing asks it to move, so the brake is off again.
  await page.waitForFunction(
    (id) => !globalThis.skellyPlayTest.session.inventory.vehicles.carried(id)?.moving,
    vehicleId,
  );

  await aimFromSeat(page);
  await useDoor(page, vehicleId, true);
  // The open door may have left the look, so it is found again before the hold.
  await aimFromSeat(page);
  await holdUntil(
    page,
    'world.interact',
    () => globalThis.skellyPlayTest.session.seat.occupied === undefined,
    undefined,
  );
  return vehicleId;
};

/**
 * The car driven and left is, after a save and a load, where it was left, its engine running and nobody in it.
 * @param {{ page: Page; reached: (step: string) => void }} options
 */
const driveAndLoad = async ({ page, reached }) => {
  await pressAction(page, 'ui.inventory-toggle');
  await page.evaluate(() => globalThis.skellyPlayTest.input.lock());
  // Only now: that car takes the player out of the locker's reach.
  await refusedAtTheDoorway(page);
  reached('refused at the doorway');
  const vehicleId = await driveCar(page);
  const left = await carAsIs(page, vehicleId);
  assert.deepEqual({ running: left.running, seated: left.seated }, { running: true, seated: false });
  reached('driven and left');

  const saved = await page.evaluate(() => globalThis.skellySaveTest.saveState().savedGeneration ?? 0);
  await page.evaluate(() => globalThis.skellySaveTest.triggerPeriodicCheckpoint());
  await page.waitForFunction(
    (generation) => (globalThis.skellySaveTest.saveState().savedGeneration ?? 0) > generation,
    saved,
  );
  await page.reload();
  await page.locator('#continue').click();
  await bootFromMenu(page);
  const loaded = await carAsIs(page, vehicleId);
  assert.deepEqual({ running: loaded.running, seated: loaded.seated }, { running: true, seated: false });
  for (const [axis, at] of (left.at ?? []).entries()) {
    assert.ok(Math.abs((loaded.at?.[axis] ?? Number.NaN) - at) < 0.05, 'the car is found where it was left');
  }
  reached('found after a load');
};

/**
 * A raised shutter opens the locker behind it as a container in "Around you", and its stowed item goes to the hands.
 * With `output`, shots show the raised shutter, the listed locker and the take.
 * @param {{ page: Page; url: string; output: string | undefined }} options
 */
export const vehicleLockerFlow = async ({ page, url, output }) => {
  // Every wait follows a world boot or a frame, whose duration scales with machine load, so a hung wait ends at the
  // CI step's timeout instead of a Playwright timer.
  page.setDefaultTimeout(0);
  if (output) {
    mkdirSync(output, { recursive: true });
  }
  const began = performance.now();
  /** @param {string} step */
  const reached = (step) =>
    process.stdout.write(`vehicle locker: ${step} at ${Math.round(performance.now() - began)} ms\n`);
  await bootToPlay(page, url);
  reached('in play');
  await page.evaluate(() => globalThis.skellyPlayTest.input.lock());
  const vehicleId = await raiseShutter(page, locker.shutter);
  reached('shutter raised');
  if (output) {
    await page.screenshot({ path: join(output, 'vehicle-locker-shutter.png') });
  }
  const { container, item } = await page.evaluate(
    ({ id, shutter, stowed }) => {
      const fitting = globalThis.skellyPlayTest.session.inventory.vehicles
        .get(id)
        ?.fittings.find((candidate) => candidate.behind === shutter);
      const held = fitting?.item.pockets?.flat().find((placed) => placed.item.type === stowed);
      return { container: fitting?.item.uid, item: held?.item.uid };
    },
    { id: vehicleId, ...locker },
  );
  assert.ok(container !== undefined && item !== undefined, `the shutter closes away a locker with a ${locker.stowed}`);
  await pressAction(page, 'ui.inventory-toggle');
  await pressAction(page, 'ui.inventory-tab-items');
  const listed = page.locator(`#inventory [data-pane="around"] [data-put-container="item:${container}"]`);
  await listed.waitFor();
  reached('locker listed');
  if (output) {
    await listed.screenshot({ path: join(output, 'vehicle-locker-around.png') });
  }
  await pressItem(page, listed.locator(`[data-uid="${item}"]`));
  await page.waitForFunction((uid) => document.querySelector(`#inventory [data-uid="${uid}"].selected`), item);
  await tapAction(page, 'inventory.hands');
  const moved = await page.waitForFunction(
    ({ uid, from }) => {
      const { inventory } = globalThis.skellyPlayTest.session;
      const held = inventory.itemByUid(uid);
      const at = held && inventory.locate(held);
      return (
        at &&
        !(at.kind === 'pocket' && at.owner.uid === from) && {
          inHand: Object.values(inventory.hands).some((hand) => hand?.uid === uid),
        }
      );
    },
    { uid: item, from: container },
  );
  assert.deepEqual(await moved.jsonValue(), { inHand: true }, `the ${locker.stowed} leaves the locker for the hands`);
  if (output) {
    await page.locator('#inventory').screenshot({ path: join(output, 'vehicle-locker-taken.png') });
  }
  reached(`the ${locker.stowed} in hand`);
  await driveAndLoad({ page, reached });
};
