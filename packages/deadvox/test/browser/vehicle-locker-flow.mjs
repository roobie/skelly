// biome-ignore-all lint/suspicious/noMisplacedAssertion: browser contract helpers assert the observed game state
// biome-ignore-all lint/performance/noAwaitInLoops: the ready wait counts consecutive frames, one after another
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { aimVehiclePart, drawnAtRest, drawnPlace, drawnToMove, parkCursorOn } from './craft-catalogue-flow.mjs';
import { inlineStartMod } from './gameUrl.mjs';
import { holdAction, pressAction, tapAction } from './input-actions.mjs';
import { bareSurface, dispatchMenuPointerClick, dispatchMenuPointerMove } from './menu-pointer.mjs';

/** @import { Locator, Page } from 'playwright' */

/** The fire engine locker whose shutter the flow raises, and an item its load-out stows. */
const locker = { shutter: 'locker_shutter_mid_near', stowed: 'crowbar' };

/** The car the flow drives: its driver's seat, the door beside it, and how far it is driven, in metres. */
const car = { seat: 'front_seat_near', beside: 'front_seat_far', door: 'front_door_near', metres: 3 };

const ground = 20;

/** The parked truck's placement key. */
const cargoTruck = 'fixture.vehicle-cargo.truck';

/**
 * The same flat site with a cargo truck alone and the player at its tail, its bed's cargo space in reach. A second
 * start, since the truck fits no further into the locker's.
 */
export const vehicleCargoStart = {
  ...inlineStartMod('fixture.vehicle-cargo', {
    allSkills: 10,
    debugOnly: true,
    density: null,
    id: 'vehicle_cargo_start',
    kit: [{ id: 'light', item: 'flashlight', destination: { kind: 'hand', role: 'dominant' } }],
    recipes: [],
    seed: 1,
    site: 'vehicleCargo',
    skills: {},
    startTimeGameTimeOfDay: '12:00',
    wounds: [],
  }),
  layouts: [
    {
      id: 'vehicleCargo',
      demo: true,
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      bounds: { x0: -32, z0: -32, x1: 32, z1: 32 },
      ground,
      terrain: [],
      buildings: [],
      woodlands: [],
      tracks: [],
      player: { position: [-5.4, ground + 0.5, 0], bearing: 90 },
      actors: [],
      // A lowered tailgate, or the bed's floor is hidden and the space is out of reach.
      vehicles: [
        {
          blueprint: 'military_cargo_truck',
          placementKey: cargoTruck,
          position: [0, ground + 0.5, 0],
          facing: 'n',
          open: ['tailgate'],
        },
      ],
    },
  ],
};

const [cargoLayout] = vehicleCargoStart.layouts;

/** The same truck with its bed's factory space off, so the floor is free, and a set of tie-downs in hand. */
export const vehicleMarkStart = {
  ...inlineStartMod('fixture.vehicle-mark', {
    allSkills: 10,
    debugOnly: true,
    density: null,
    id: 'vehicle_mark_start',
    kit: [{ id: 'ties', item: 'cargo_space', destination: { kind: 'hand', role: 'dominant' } }],
    recipes: [],
    seed: 1,
    site: 'vehicleMark',
    skills: {},
    startTimeGameTimeOfDay: '12:00',
    wounds: [],
  }),
  layouts: [
    {
      ...cargoLayout,
      id: 'vehicleMark',
      vehicles: cargoLayout?.vehicles.map((vehicle) => ({ ...vehicle, removed: ['bed_cargo'] })),
    },
  ],
};

/**
 * A quiet flat site with a fire engine and a hatchback on it, and the player standing between the engine's near mid
 * locker and the hatchback's driver's door, so neither looting nor getting in needs a walk or world work first.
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
          placementKey: 'fixture.vehicle-locker.car',
          position: [0, ground + 0.5, -5.25],
          facing: 'n',
          // biome-ignore lint/style/useNamingConvention: a fitting id of the vehicle's blueprint.
          liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 20_000_000 } },
        },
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
 * A tap of the use key on the aimed shutter raises it in the sim, and the drawn shutter swings to where it rests.
 * @param {Page} page
 * @param {string} fittingId
 */
const raiseShutter = async (page, fittingId) => {
  const { vehicleId } = await aimVehiclePart(page, { fittingId });
  const place = await drawnPlace(page, vehicleId, fittingId);
  const noticeBefore = await page.evaluate(() => globalThis.skellyPlayTest.notice);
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
    { id: vehicleId, part: fittingId, notice: noticeBefore },
  );
  assert.deepEqual(await settled.jsonValue(), { open: true, refused: null }, 'the shutter rises in the sim');
  await drawnToMove(page, vehicleId, fittingId, place);
  await drawnAtRest(page, vehicleId, fittingId);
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
 * Waits for the driver's door to have swung to `open`.
 * @param {Page} page
 * @param {number} vehicleId
 * @param {boolean} open
 */
const doorAtRest = (page, vehicleId, open) =>
  page.waitForFunction(
    ({ id, door, want }) => {
      const { session, notice } = globalThis.skellyPlayTest;
      const { vehicles } = session.inventory;
      const is = vehicles.get(id)?.fittings.find((fitting) => fitting.id === door)?.open === true;
      if (!is && want && notice) {
        throw new Error(`the door did not open: ${notice}`);
      }
      return is === want && !vehicles.swingingAt(id, door, session.sim.time);
    },
    { id: vehicleId, door: car.door, want: open },
  );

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
 * The prompt under the crosshair comes to name `count` presses.
 * @param {Page} page
 * @param {number} count
 */
const promptNames = (page, count) =>
  page.waitForFunction((keys) => document.querySelectorAll('#prompt .keycap').length === keys, count);

/**
 * Where the car, the camera and the drawn car are along the way it drives, in metres and all of one frame, with the
 * drawing's identity. Undefined for none drawn.
 * @param {Page} page
 * @param {number} vehicleId
 */
const alongTheWay = (page, vehicleId) =>
  page.evaluate((id) => {
    const { session, engine, view } = globalThis.skellyPlayTest;
    const group = view.vehicles.groupFor(id);
    const vehicle = session.inventory.vehicles.get(id);
    // The build's own origin as drawn, which stays put against the car however it turns a little.
    const origin = group && vehicle ? view.vehicles.drawnBounds(id, vehicle, [[0, 0, 0]]) : undefined;
    return {
      car: session.drive.view(id)?.pose.position.x ?? Number.NaN,
      camera: engine.camera.position.x,
      drawn: origin?.min[0] ?? Number.NaN,
      group: group?.uuid,
    };
  }, vehicleId);

/**
 * How far, in metres, the camera and the drawing may differ from the car in how far they went: both are drawn between
 * two physics steps, while the car is read at the later one.
 */
const BETWEEN_STEPS = 0.5;

/**
 * Lets the car go on, then asks that the camera and the drawing went with it.
 * @param {Page} page
 * @param {number} vehicleId
 */
const followsOn = async (page, vehicleId) => {
  const from = await alongTheWay(page, vehicleId);
  await page.waitForFunction(
    ({ id, x }) => (globalThis.skellyPlayTest.session.drive.view(id)?.pose.position.x ?? x) - x > 3,
    { id: vehicleId, x: from.car },
  );
  const to = await alongTheWay(page, vehicleId);
  assert.equal(to.group, from.group, 'the same drawing is followed');
  for (const follower of /** @type {const} */ (['camera', 'drawn'])) {
    const apart = Math.abs(to[follower] - from[follower] - (to.car - from.car));
    assert.ok(apart < BETWEEN_STEPS, `the ${follower} went on with the car, ${apart} m apart`);
  }
};

/**
 * Holds the use key on the doorway aimed at until the refusal a car under way gives, or fails once the simulation has
 * run on without it, since a look that has left the door would otherwise wait for good.
 * @param {Page} page
 */
const holdRefusedOnTheMove = async (page) => {
  const { aimed, expected, notice, time } = await page.evaluate(() => {
    const { session, interactionTargetAt, notice: now } = globalThis.skellyPlayTest;
    const ui = [...session.inventory.registry.ui.values()].find((row) => row.capability === 'interface');
    return {
      aimed: interactionTargetAt()?.kind,
      expected: ui?.actionText?.vehicleParts.stillMoving,
      notice: now,
      time: session.sim.time,
    };
  });
  assert.equal(aimed, 'doorway', 'the hold starts on the doorway');
  assert.ok(expected && notice !== expected, 'the refusal is still to come');
  await holdUntil(
    page,
    'world.interact',
    (/** @type {{ expected: string; until: number }} */ { expected: refusal, until }) => {
      const { session, notice: now } = globalThis.skellyPlayTest;
      if (now !== refusal && session.sim.time > until) {
        throw new Error(`the car under way gave no refusal: ${now}`);
      }
      return now === refusal;
    },
    { expected, until: time + 5 },
  );
};

/**
 * With the throttle held: a tap on the door beside the driver opens it as the car rolls on, the door is drawn open, the
 * camera and the drawn car go on with the drive, the prompt names the tap alone, and a hold is refused with the driver still in the seat.
 * @param {Page} page
 * @param {number} vehicleId
 */
const workDoorOnTheMove = async (page, vehicleId) => {
  await aimFromSeat(page);
  const shut = await drawnPlace(page, vehicleId, car.door);
  await tapAction(page, 'world.interact');
  await doorAtRest(page, vehicleId, true);
  await drawnToMove(page, vehicleId, car.door, shut);
  await drawnAtRest(page, vehicleId, car.door);
  await followsOn(page, vehicleId);

  await aimFromSeat(page);
  await promptNames(page, 1);
  await holdRefusedOnTheMove(page);
  assert.equal((await carAsIs(page, vehicleId)).seated, true, 'nobody gets out of a car under way');
};

/**
 * Gets into the hatchback by its door, starts it, drives it, opens its door on the way, stops it and gets out, all by
 * the player's keys, leaving the engine running.
 * @param {Page} page
 * @returns {Promise<number>} the build driven
 */
const driveCar = async (page) => {
  const { vehicleId } = await aimVehiclePart(page, { fittingId: car.door });
  await tapAction(page, 'world.interact');
  await doorAtRest(page, vehicleId, true);
  await aimVehiclePart(page, { fittingId: car.seat });
  // Getting in is the seat's one held action, so the hold takes it without a menu to pick from.
  await holdUntil(
    page,
    'world.interact',
    (/** @type {number} */ id) => globalThis.skellyPlayTest.session.seat.occupied?.vehicleId === id,
    vehicleId,
  );
  await moveAcrossAndBack(page, vehicleId);
  await aimFromSeat(page);
  await tapAction(page, 'world.interact');
  await doorAtRest(page, vehicleId, false);

  const from = (await carAsIs(page, vehicleId)).at;
  assert.ok(from, 'the car the player sits in is read');
  await holdUntil(
    page,
    'drive.starter',
    (/** @type {number} */ id) => globalThis.skellyPlayTest.session.drive.view(id)?.reading?.stopped === false,
    vehicleId,
  );
  await pressAction(page, 'drive.gear.1');
  const release = await holdAction(page, 'drive.throttle');
  try {
    await page.waitForFunction(
      ({ id, x, metres }) => (globalThis.skellyPlayTest.session.drive.view(id)?.pose.position.x ?? x) - x > metres,
      { id: vehicleId, x: from[0] ?? 0, metres: car.metres },
    );
    await workDoorOnTheMove(page, vehicleId);
  } finally {
    await release();
  }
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

  // The door stays as it was left, and at rest the prompt offers the way out beside it.
  await doorAtRest(page, vehicleId, true);
  await aimFromSeat(page);
  await promptNames(page, 2);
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
 * A part's marks only spread as its condition falls, and once the item painter has drawn a marked part, drawing
 * another of its kind links no further program, though each picture's model is disposed of.
 * @param {Page} page
 * @param {number} vehicleId
 */
const partWearShows = async (page, vehicleId) => {
  const measured = await page.waitForFunction(async (id) => {
    const probe = await import('/test/browser/part-wear-probe.ts');
    const { engine, session, view } = globalThis.skellyPlayTest;
    const door = session.inventory.vehicles
      .get(id)
      ?.fittings.find((fitting) => engine.registry.items.get(fitting.item.type)?.vehicle && !fitting.item.pockets);
    const modelId = door && engine.registry.items.get(door.item.type)?.model;
    if (!(door && modelId && view.models.has(modelId))) {
      return false;
    }
    // Copies no inventory holds, each a different part in a different band: a new picture every time.
    const [first, second] = probe.linksPerPicture(engine.registry, view.models, [
      { ...door.item, uid: door.item.uid + 100_000, condition: 0.45 },
      { ...door.item, uid: door.item.uid + 200_000, condition: 0.05 },
    ]);
    const shipped = engine.registry.itemWear.get('core')?.strengths ?? [];
    const strengths = shipped.toReversed();
    return { first, second, strengths, covered: probe.coveredSamples(strengths) };
  }, vehicleId);
  const { first, second, strengths, covered } = /** @type {any} */ (await measured.jsonValue());
  assert.ok(first.links > 0, 'the painter links for the first marked part');
  assert.equal(second.links, 0, 'the painter keeps the program for the next picture');
  assert.ok(second.picture && second.picture !== first.picture, 'the second picture is drawn anew');
  for (const [at, samples] of covered.entries()) {
    const next = new Set(covered[at + 1] ?? samples);
    assert.ok(
      samples.every((/** @type {number} */ sample) => next.has(sample)),
      `no covered sample is lost above strength ${strengths[at]}`,
    );
  }
  assert.equal(covered[0].length, 0, 'nothing is covered at no strength');
  const [lesser, most] = covered.slice(-2);
  assert.ok(lesser.length > 0 && most.length > lesser.length, 'the covered set grows');
  assert.ok(most.length < 64 * 64, 'paint remains at full strength');
};

/**
 * Moves the drawn cursor as a locked mouse does, so whatever follows the pointer hears of it.
 * @param {Page} page
 * @param {{ x: number; y: number }} to
 */
const moveDrawnCursor = async (page, to) => {
  const from = await page.evaluate(() => ({
    x: globalThis.skellyPlayTest.input.cursorX,
    y: globalThis.skellyPlayTest.input.cursorY,
  }));
  await page.evaluate(dispatchMenuPointerMove, {
    canvasSelector: '#view',
    movementX: to.x - from.x,
    movementY: to.y - from.y,
  });
};

/**
 * Turns the wheel with Shift held, far enough to reach the end of a grid on that side.
 * @param {Page} page
 * @param {number} direction
 */
const wheelSideways = async (page, direction) => {
  await page.keyboard.down('ShiftLeft');
  await page.mouse.wheel(0, direction * 10_000);
  await page.keyboard.up('ShiftLeft');
};

/**
 * With a locked pointer, a grid wider than its pane is crossed by Shift+wheel and by a drag held at its edge, an item
 * dropped on a column outside the first view lands there, and keyboard selection brings it back into view.
 * @param {Page} page
 * @param {Locator} listed
 * @param {{ space: number; columns: number; output: string | undefined }} grid
 */
const crossCargoGrid = async (page, listed, { space, columns, output }) => {
  const pocket = listed.locator('.inv-pocket');
  await listed.scrollIntoViewIfNeeded();
  const view = await pocket.boundingBox();
  assert.ok(view, 'the cargo space is laid out');
  const cell = await page.evaluate(() => 3 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
  const shown = Math.floor(view.width / cell);
  assert.ok(shown < columns, 'the grid is wider than its first view');
  /** @param {'start' | 'end'} side */
  const scrolledTo = (side) =>
    page.waitForFunction(
      ({ uid, end }) => {
        const node = document.querySelector(`#inventory [data-put-container="item:${uid}"] .inv-pocket`);
        return node && Math.abs(node.scrollLeft - (end ? node.scrollWidth - node.clientWidth : 0)) < 1;
      },
      { uid: space, end: side === 'end' },
    );

  const held = await page.evaluate(() => {
    const { hands } = globalThis.skellyPlayTest.session.inventory;
    return Object.values(hands).find((item) => item)?.uid;
  });
  assert.ok(held !== undefined, 'the start puts an item in a hand');
  const top = view.y + cell / 2;
  const row = page.locator(`#inventory [data-uid="${held}"]`);
  /** @param {number} column */
  const landedAt = (column) =>
    page.waitForFunction(
      ({ uid, owner, x }) => {
        const { inventory } = globalThis.skellyPlayTest.session;
        const item = inventory.itemByUid(uid);
        const at = item && inventory.locate(item);
        return at?.kind === 'pocket' && at.owner.uid === owner && at.placed.x === x;
      },
      { uid: held, owner: space, x: column },
    );
  const whollyInView = () =>
    page.waitForFunction((uid) => {
      const item = document.querySelector(`#inventory [data-uid="${uid}"]`);
      const frame = item?.closest('.inv-pocket')?.getBoundingClientRect();
      const box = item?.getBoundingClientRect();
      return frame && box && box.left >= frame.left - 1 && box.right <= frame.right + 1;
    }, held);

  // A drop on the column the pane's edge cuts, clear of the margin that scrolls.
  const cut = { x: view.x + shown * cell + 8, column: shown };
  assert.ok(view.width - shown * cell > 1, 'the pane cuts a column');
  assert.ok(cut.x < view.x + view.width - cell / 2, 'the cut column is reached without scrolling');
  await parkCursorOn(page, row);
  await page.mouse.down();
  await moveDrawnCursor(page, { x: cut.x, y: top });
  await page.mouse.up();
  await landedAt(cut.column);
  await whollyInView();

  /**
   * Holds the drag in the right half of the last column until the grid has scrolled to its far side, where a refused
   * preview must leave it at rest. Returns the column the preview starts in.
   * @param {string} shot
   */
  const restsRefused = async (shot) => {
    await moveDrawnCursor(page, { x: view.x + view.width - cell / 4, y: top });
    const own = await pocket.evaluate((/** @type {HTMLElement} */ node) => {
      const grid = /** @type {HTMLElement} */ (node.querySelector('.inv-grid'));
      return grid.offsetWidth - node.clientWidth;
    });
    await page.waitForFunction(
      ({ uid, end }) => {
        const node = document.querySelector(`#inventory [data-put-container="item:${uid}"] .inv-pocket`);
        return node && node.scrollLeft >= end - 1;
      },
      { uid: space, end: own },
    );
    const rested = await pocket.evaluate(async (/** @type {HTMLElement} */ node) => {
      const grid = /** @type {HTMLElement} */ (node.querySelector('.inv-grid'));
      const seen = [];
      for (let frame = 0; frame < 30; frame++) {
        await new Promise(requestAnimationFrame);
        seen.push(Math.round(node.scrollLeft));
      }
      /** @param {string} name */
      const cells = (name) => Number.parseFloat(grid.style.getPropertyValue(name)) / 3;
      const start = cells('--preview-left');
      return { seen, refused: grid.classList.contains('drop-no'), start, reach: start + cells('--preview-width') };
    });
    assert.ok(rested.refused && rested.reach > columns, 'a refused preview reaches past the last column');
    assert.deepEqual([...new Set(rested.seen)], [Math.round(own)], 'the grid rests at its own far side');
    if (output) {
      await page.screenshot({ path: join(output, shot) });
    }
    return rested.start;
  };

  // Held by its left edge, so that the preview starts past the last column.
  const box = await row.boundingBox();
  assert.ok(box, 'the dropped item is drawn');
  await moveDrawnCursor(page, { x: box.x + 3, y: box.y + box.height / 2 });
  await page.mouse.down();
  await moveDrawnCursor(page, { x: view.x + view.width / 2, y: top });
  assert.equal(await restsRefused('vehicle-cargo-refused-past.png'), columns, 'the preview starts past the grid');
  await page.mouse.up();
  await wheelSideways(page, -1);
  await scrolledTo('start');

  // Turned, which centres the grab, so that it starts on the last column and cannot fit there.
  await parkCursorOn(page, row);
  await page.mouse.down();
  await moveDrawnCursor(page, { x: view.x + view.width / 2, y: top });
  await tapAction(page, 'inventory.rotate');
  await restsRefused('vehicle-cargo-refused.png');
  await tapAction(page, 'inventory.rotate');
  await moveDrawnCursor(page, { x: view.x + cell / 4, y: top });
  await scrolledTo('start');
  await moveDrawnCursor(page, { x: view.x + view.width / 2, y: top });
  await wheelSideways(page, 1);
  await scrolledTo('end');
  const ghost = await page.locator('#inventory-drag-root .inv-ghost').boundingBox();
  assert.ok(ghost, 'the drag draws its item');
  const wide = Math.round(ghost.width / cell);
  await moveDrawnCursor(page, { x: view.x + view.width - wide * cell + cell / 2, y: top });
  await page.mouse.up();
  // The item lands on the last columns.
  await landedAt(columns - wide);

  await wheelSideways(page, -1);
  await scrolledTo('start');
  // The dropped item is still selected, so the selection steps away and back to it.
  /** @param {boolean} on */
  const selected = (on) =>
    page.waitForFunction(
      ({ uid, want }) => Boolean(document.querySelector(`#inventory [data-uid="${uid}"].selected`)) === want,
      { uid: held, want: on },
    );
  await selected(true);
  await tapAction(page, 'inventory.next');
  await selected(false);
  // The selection goes all the way round; the list is short, so a lost row ends the loop rather than the step.
  for (let step = 0; step < 20 && !(await page.locator(`#inventory [data-uid="${held}"].selected`).count()); step++) {
    await tapAction(page, 'inventory.next');
  }
  await selected(true);
  await whollyInView();
};

/**
 * The truck's cargo space is listed among the containers around with the grid its own instance gives it, each cell
 * the size every pocket's is, and is crossed where that is wider than the pane.
 * @param {Page} page
 * @param {string | undefined} output
 */
const cargoSpaceListed = async (page, output) => {
  const space = await page.evaluate(async (key) => {
    const probe = await import('/test/browser/cargo-grid-probe.ts');
    const { inventory } = globalThis.skellyPlayTest.session;
    return probe.fittedSpace(inventory, inventory.vehicles.idForPlacementKey(key) ?? -1);
  }, cargoTruck);
  assert.ok(space?.grid, 'the truck has a cargo space with a grid');
  const listed = page.locator(`#inventory [data-pane="around"] [data-put-container="item:${space.uid}"]`);
  await listed.waitFor();
  assert.equal(await listed.locator('.inv-grid').count(), 1, 'the cargo space shows its one pocket');
  const drawn = await listed.locator('.inv-grid').evaluate((/** @type {HTMLElement} */ grid) => {
    const cell = 3 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    const { width, height } = grid.getBoundingClientRect();
    return [Math.round(width / cell), Math.round(height / cell)];
  });
  assert.deepEqual(drawn, space.grid);
  await crossCargoGrid(page, listed, { space: space.uid, columns: space.grid[0], output });
  if (output) {
    await page.screenshot({ path: join(output, 'vehicle-cargo-space.png') });
  }
};

/**
 * The first free corner of two-by-three free cells on the shown plan.
 * @param {Page} page
 */
const freeCorner = (page) =>
  page.evaluate(() => {
    const free = new Set(
      [...document.querySelectorAll('#crafting .floor-plan-cell')]
        .filter((cell) => cell.className === 'floor-plan-cell')
        .map((cell) => cell.getAttribute('data-plan-cell')),
    );
    for (const name of free) {
      const [column = 0, row = 0] = (name ?? '').split(',').map(Number);
      if ([0, 1].every((across) => [0, 1, 2].every((along) => free.has(`${column + across},${row + along}`)))) {
        return { column, row };
      }
    }
    throw new Error('The plan has no free two by three');
  });

/**
 * A rectangle is marked out on the truck's floor from "Work on", by the keys and then by a drag of the drawn cursor,
 * and the tie-downs are fitted at the dragged size.
 * @param {Page} page
 * @param {string | undefined} output
 */
const markOutSpace = async (page, output) => {
  const { support, uid } = await page.evaluate((key) => {
    const { inventory } = globalThis.skellyPlayTest.session;
    const id = inventory.vehicles.idForPlacementKey(key) ?? -1;
    const held = Object.values(inventory.hands).find((item) => item?.type === 'cargo_space');
    const floor = inventory.vehicles
      .get(id)
      ?.fittings.find((fitting) => inventory.cargoFloorOf(id, fitting.id, 'cargo_space'));
    return { support: floor?.id ?? '', uid: held?.uid ?? -1 };
  }, cargoTruck);
  // A bumper neither opens nor shuts, so a tap on it opens "Work on" at the truck.
  await aimVehiclePart(page, { fittingId: 'rear_bumper' });
  await tapAction(page, 'world.interact');
  const floorSite = page.locator(`#crafting button[data-craft-slot="${support}"]`);
  await floorSite.focus();
  await pressAction(page, 'inventory.control-activate');
  await page.locator(`#crafting button[data-craft-slot="${support}"][aria-pressed="true"]`).waitFor();
  const corner = await freeCorner(page);
  const cell = (/** @type {number} */ across, /** @type {number} */ along) =>
    page.locator(`#crafting [data-plan-cell="${corner.column + across},${corner.row + along}"]`);
  const start = page.locator('#crafting .craft-start');
  assert.equal(await start.getAttribute('aria-disabled'), 'true', 'nothing starts before an area is marked');

  // By the keys: a corner, a step aside and the other corner.
  await cell(0, 0).focus();
  await pressAction(page, 'inventory.control-activate');
  await page.keyboard.press('ArrowRight');
  assert.ok(await cell(1, 0).evaluate((node) => node === document.activeElement), 'an arrow moves along the plan');
  await pressAction(page, 'inventory.control-activate');
  await page.locator('#crafting .craft-start[aria-disabled="false"]').waitFor();
  // The inventory's key drops the drawn area before it leaves the review.
  await pressAction(page, 'ui.inventory-toggle');
  await page.waitForFunction(() => document.querySelectorAll('#crafting [data-plan-marked]').length === 0);
  assert.ok(await start.isVisible(), 'the review stays up');

  await cell(1, 2).scrollIntoViewIfNeeded();
  const to = await cell(1, 2).boundingBox();
  assert.ok(to, 'the plan is laid out');
  // The real mouse stays on bare surface, so the press and its click land on the lock element.
  const surface = await bareSurface(page);
  await page.mouse.move(surface.x, surface.y);
  await parkCursorOn(page, cell(0, 0));
  await page.mouse.down();
  await moveDrawnCursor(page, { x: to.x + to.width / 2, y: to.y + to.height / 2 });
  // Let go over another site's button: the drag ends there, and its click presses nothing.
  const other = await page.evaluate((floor) => {
    for (const button of document.querySelectorAll('#crafting button[data-craft-slot]')) {
      const box = button.getBoundingClientRect();
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      if (button.getAttribute('data-craft-slot') !== floor && button.contains(document.elementFromPoint(at.x, at.y))) {
        return at;
      }
    }
    return null;
  }, support);
  assert.ok(other, 'another site is on screen');
  await moveDrawnCursor(page, other);
  await page.mouse.up();
  assert.equal(await floorSite.getAttribute('aria-pressed'), 'true', 'the floor stays picked');
  await page.waitForFunction(() => document.querySelectorAll('#crafting [data-plan-marked="yes"]').length === 6);
  if (output) {
    await page.screenshot({ path: join(output, 'vehicle-cargo-plan.png') });
  }
  await parkCursorOn(page, start, { drawn: true });
  await page.evaluate(dispatchMenuPointerClick, { canvasSelector: '#view' });
  const fitted = await page.waitForFunction((item) => {
    const cargo = globalThis.skellyPlayTest.session.inventory.itemByUid(item)?.cargo;
    return cargo && [cargo[0], cargo[2]];
  }, uid);
  assert.deepEqual(await fitted.jsonValue(), [2, 3], 'the tie-downs are fitted at the dragged size');
};

/**
 * A raised shutter opens the locker behind it as a container in "Around you", and its stowed item goes to the hands.
 * Then, at the truck of `cargoUrl`, a cargo space is listed with its own grid, and at that of `markUrl` one is
 * marked out on the bed's floor.
 * With `output`, shots show the raised shutter, the listed locker, the take, the cargo space and the floor's plan.
 * @param {{ page: Page; url: string; cargoUrl: string; markUrl: string; output: string | undefined }} options
 */
export const vehicleLockerFlow = async ({ page, url, cargoUrl, markUrl, output }) => {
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
  const firstVehicle = await page.evaluate(
    () => [...globalThis.skellyPlayTest.session.inventory.vehicles.records][0]?.[0] ?? -1,
  );
  await partWearShows(page, firstVehicle);
  reached('part wear measured');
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
  await bootToPlay(page, cargoUrl);
  await page.evaluate(() => globalThis.skellyPlayTest.input.lock());
  await pressAction(page, 'ui.inventory-toggle');
  await pressAction(page, 'ui.inventory-tab-items');
  await cargoSpaceListed(page, output);
  reached('cargo space listed');
  await bootToPlay(page, markUrl);
  await page.evaluate(() => globalThis.skellyPlayTest.input.lock());
  await markOutSpace(page, output);
  reached('cargo space marked out');
};
