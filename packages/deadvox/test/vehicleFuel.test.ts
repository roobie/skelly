/**
 * An engine burns its own car's fuel, and starts on its battery: the recorder's game, driven by the player's own keys on
 * the game's own physics (`packages/deadvox/docs/vehicles.md`, "An engine burns its car's fuel"; "A car starts on its
 * battery").
 */

import type { ItemDef } from '@skelly/engine/content';
import { actionText } from '@skelly/engine/input';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { batteryCapacityMicrojoules, batteryEnergy } from '@skelly/engine/internal/core/consumable.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { parkedVehicleIssues } from '@skelly/engine/internal/core/parkedVehicles.ts';
import { batteriesOf, chargeBatteries, startMicrojoules } from '@skelly/engine/internal/core/vehicleBattery.ts';
import { engineOf, fuelHeld, fuelLevel, fuelTanksOf, tanksFor } from '@skelly/engine/internal/core/vehicleFuel.ts';
import { VehicleMotion } from '@skelly/engine/internal/game/vehicleMotion.ts';
import { decodeSave } from '@skelly/engine/save';
import { PHYSICS_RATE } from '@skelly/engine/session';
import { offSide } from '@skelly/engine/sim';
import { countText, fillText } from '@skelly/engine/text';
import {
  type CarModel,
  carModelOf,
  copyVehicleWorkPlacement,
  IDLE_INPUT,
  vehicleFillers,
  vehiclePartPoses,
  vehicleSiteName,
} from '@skelly/engine/vehicles';
import type { Vec3 } from '@skelly/engine/world';
import { VehicleMeshes } from '@skelly/presentation/internal/render/vehicles.ts';
import { contentLookup } from '@skelly/presentation/ui';
import { readDrawnCar } from '@skelly/presentation/vehicles';
import { Group, Matrix4, Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { parkedVehicleSources } from './fixtures/parkedVehicles.ts';
import { parkVehicles } from './parkVehicles.ts';
import { ownDoorway } from './seatDoorwaySupport.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';
import { capFaceOf } from './vehicleCapSupport.ts';
import {
  type DriveGame,
  driveGame,
  exportWindow,
  ORIGIN,
  registry,
  SMALLEST_DRIVABLE,
  scale,
} from './vehicleDriveReplaySupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';
import { listedVehicle } from './vehicleSitesSupport.ts';
import { drivesWheels } from './vehicleTestSupport.ts';

beforeAll(async () => void (await loadSolver()));

const vehicleOf = (game: DriveGame) => game.inventory.vehicles.get(game.id)!;
const engine = (game: DriveGame) => engineOf(registry, vehicleOf(game))!;
const inTanks = (game: DriveGame): number => {
  const { fuel } = engine(game);
  return fuelHeld(tanksFor(registry, vehicleOf(game), fuel), fuel);
};
const driven = (game: DriveGame) => game.inventory.vehicles.driven(game.id);
const running = (game: DriveGame): boolean => driven(game)?.powertrain?.running === true;
/** The fuel the car still has for its engine: what the tanks hold, less what is owed them. */
const left = (game: DriveGame): number => inTanks(game) - (driven(game)?.fuelRemainder ?? 0);
const speed = (game: DriveGame): number => {
  const { x, z } = game.session.drive.view(game.id)!.velocity;
  return Math.hypot(x, z);
};

/** What the wheel says once a frame is drawn. */
const promptOf = (game: DriveGame) => {
  game.driver.advance();
  return game.driver.prompt;
};

const sit = (game: DriveGame): void => {
  if (game.session.seat.sit(game.id) !== 'seated') {
    throw new Error('The fixture could not seat the driver');
  }
  game.frames(2);
};

const holdStarter = (game: DriveGame, frames = 120): void => {
  game.press('drive.starter');
  game.frames(frames);
  game.release('drive.starter');
  game.frames(2);
};

const pullAway = (game: DriveGame, frames: number): void => {
  game.tap('drive.gear.1');
  game.press('drive.throttle');
  game.frames(frames);
};

const stopCar = (game: DriveGame): void => {
  game.release('drive.throttle');
  game.press('drive.brake');
  game.until(() => speed(game) < 0.05, 1200);
  game.release('drive.brake');
  game.tap('drive.gear-neutral');
  game.frames(600);
};

/** Gets out through the driver's own door, as a player does. */
const getOut = (game: DriveGame): void => {
  const doorway = ownDoorway(game.session);
  if (game.session.seat.door(doorway) !== 'operating') {
    throw new Error('The fixture door did not open');
  }
  // The door swings open over its own simulated time.
  game.frames(180);
  const outcome = game.session.seat.leave(doorway);
  if (outcome !== 'left') {
    throw new Error(`The fixture driver did not get out: ${JSON.stringify(outcome)}`);
  }
};

/** How far out of the cap's face a player stands to pour. */
const CAP_STAND_METRES = 0.6;

/** A full can in hand, beside the car's filler cap, with the engine as it is. */
const walkToCap = (game: DriveGame) => {
  const { inventory, session } = game;
  const { fuel } = engine(game);
  const canType = [...registry.items.values()].find(({ vehicle, vessel }) => {
    const contents = vessel?.initialContents;
    return !vehicle && vessel?.pour && contents?.kind === 'filled' && contents.liquid === fuel;
  })!.id;
  for (const item of Object.values(inventory.hands)) {
    if (item) {
      inventory.move(item, { kind: 'pile', pos: session.reach().feet });
    }
  }
  const can = inventory.create(canType);
  const side = offSide(session.character);
  if (!inventory.add(can, { kind: 'hand', side })) {
    throw new Error('The fixture could not take the can');
  }
  const [filler] = vehicleFillers(registry, vehicleOf(game), session.vehicleParts.partsOf(game.id));
  const { face, out } = capFaceOf(session, registry, game.id, filler!.tankId!);
  // On the ground beside the cap, the whole body clear of the car.
  const { pos, halfWidth, height } = session.body;
  pos[0] = (face[0] + out[0] * CAP_STAND_METRES) / scale.blockSize;
  pos[2] = (face[2] + out[2] * CAP_STAND_METRES) / scale.blockSize;
  const stood: Vec3 = [...pos];
  for (let x = Math.floor(pos[0] - halfWidth); x < pos[0] + halfWidth; x++) {
    for (let z = Math.floor(pos[2] - halfWidth); z < pos[2] + halfWidth; z++) {
      for (let y = Math.floor(pos[1]); y < pos[1] + height; y++) {
        if (session.physicalSolid(x, y, z)) {
          throw new Error('The fixture would stand the player inside something');
        }
      }
    }
  }
  game.frames(30);
  if (Math.hypot(pos[0] - stood[0], pos[2] - stood[2]) > 0.01) {
    throw new Error('Something pushed the player off the place the fixture gave them');
  }
  /** Holds the hand's use at the cap, as a pour at a filler is held, until it has done what it can. */
  const pour = (): void => {
    // The hold alone: the fixture's router has no press gestures, so the pour is asked of the session.
    game.controls.holdOffUse();
    const refusal = session.pours.pressFiller(side, {
      kind: 'vehicle',
      vehicleId: game.id,
      fittingId: filler!.fittingId,
      port: filler!.port,
    });
    if (refusal !== undefined) {
      throw new Error(`The fixture could not pour: ${refusal}`);
    }
    game.frames(2);
    game.until(() => !session.queue.busy, 3600);
    game.controls.releaseOffUse();
  };
  const held = (): number => (can.liquidContents?.kind === 'filled' ? can.liquidContents.volumeMicrolitres : 0);
  return { pour, held };
};

const reload = async (game: DriveGame) => {
  const bytes = await encodeFixture(game.capture());
  const { snapshot } = await decodeSave(bytes, {
    version: formatVersion,
    contentLookup: (...query) => contentLookup(registry, ...query),
  });
  return driveGame({ restore: snapshot });
};

/** What two games must agree on about a car's fuel and engine. */
const carState = (game: DriveGame) => ({ tanks: inTanks(game), driven: driven(game) });

describe('what a fuel gauge reads', () => {
  it('reads the share of its tanks that is full, and nothing where there is no tank', () => {
    const filled = fuelTanksOf(registry, vehicleOf(driveGame({ litres: 10 })));
    const empty = fuelTanksOf(registry, vehicleOf(driveGame({ litres: 0 })));
    const tanks = [...filled, ...empty];
    const capacity = tanks.reduce(
      (sum, { item }) => sum + registry.items.get(item.type)!.vessel!.capacityMicrolitres,
      0,
    );

    expect(fuelLevel(registry, tanks)).toBeCloseTo(10_000_000 / capacity);
    expect(fuelLevel(registry, empty)).toBe(0);
    expect(fuelLevel(registry, [])).toBe(0);
  });
});

const carOf = (game: DriveGame) => readDrawnCar(registry, vehicleOf(game), scale.blockSize);
const fuelNeedleOf = (car: ReturnType<typeof carOf>): string =>
  car.cab.gauges.find(({ indicates }) => indicates.quantity === 'fuel_level')!.fittingId;

/** A standing 4×4 drawn with a stand-in for each part, and where the drawing has its fuel needle. */
const drawnNeedle = (game: DriveGame) => {
  const rendered = new VehicleMeshes(
    registry,
    {
      has: () => true,
      part: (name: string) => Object.assign(new Group(), { name }),
      partLook: () => undefined,
    } as never,
    scale.blockSize,
  );
  const car = carOf(game);
  const needle = fuelNeedleOf(car);
  const { item } = vehicleOf(game).fittings.find(({ id }) => id === needle)!;
  const { model } = registry.items.get(item.type)!;
  /** The needle's posing group, round the holder round its model. */
  const posing = () => rendered.groupFor(game.id)!.getObjectByName(model!)!.parent!.parent!;
  const draw = (): Matrix4 => {
    rendered.sync(game.inventory, game.session.sim.time);
    return posing().matrix.clone();
  };
  return { rendered, car, draw, posing };
};

/** Matches the elements of a matrix that stands a part as `pose` does. */
const samePoseAs = (pose: Matrix4) => pose.elements.map((value) => expect.closeTo(value, 9));

/** A mover's carry that leaves the car where it is parked, showing its tanks. */
const carryInPlace = (car: ReturnType<typeof carOf>) =>
  car.carryAt(
    { position: new Vector3(), rotation: new Quaternion() },
    { wheels: [], steer: 0, input: IDLE_INPUT, clutchEngagement: 1, speed: 0 },
  );

describe('a standing car’s fuel needle', () => {
  it('follows a pour into its tank, in the same drawing, to where a mover’s carry has it', () => {
    const game = driveGame({ blueprint: 'classic_4x4', litres: 0 });
    const { rendered, car, draw, posing } = drawnNeedle(game);
    onTestFinished(() => rendered.dispose());
    const empty = draw();
    const drawing = rendered.groupFor(game.id);

    walkToCap(game).pour();
    const filled = draw();

    expect(filled.equals(empty), 'the needle has turned').toBe(false);
    expect(rendered.groupFor(game.id)).toBe(drawing);

    rendered.carry(game.id, carryInPlace(car));
    expect(posing().matrix.elements).toEqual(samePoseAs(filled));
    rendered.carry(game.id, undefined);
    expect(posing().matrix.elements).toEqual(samePoseAs(filled));
    rendered.carry(game.id, undefined);
    expect(posing().matrix.elements, 'released while it already stands').toEqual(samePoseAs(filled));
  });

  it('goes with the part it rests on as that part swings, still showing the tank', () => {
    const game = driveGame({ blueprint: 'classic_4x4', litres: 10 });
    const { vehicles } = game.inventory;
    const stock = vehicleOf(game);
    const panel = stock.fittings.find(({ item }) => registry.items.get(item.type)?.vehicle?.opening)!.id;
    const needle = fuelNeedleOf(carOf(game));
    vehicles.replace(registry, game.id, {
      ...stock,
      fittings: stock.fittings.map((fitting) =>
        fitting.id === needle ? { ...fitting, supportedBy: [panel] } : fitting,
      ),
    });
    const { rendered, car, draw, posing } = drawnNeedle(game);
    onTestFinished(() => rendered.dispose());
    const shut = draw();

    // Begun long enough ago to have ended.
    vehicles.swingOpen(registry, game.id, { fittingId: panel, open: true }, game.session.sim.time - 100);
    const open = draw();

    const poses = vehiclePartPoses(registry, vehicleOf(game), scale.blockSize, new Map());
    const {
      rotation: [a, b, c, d, e, f, g, h, i],
      translation: [x, y, z],
    } = poses.get(panel)!;
    const swung = new Matrix4().set(a, b, c, x, d, e, f, y, g, h, i, z, 0, 0, 0, 1);
    expect(open.equals(shut), 'the panel has taken the needle along').toBe(false);
    expect(open.elements).toEqual(samePoseAs(swung.multiply(shut)));
    rendered.carry(game.id, carryInPlace(car));
    expect(posing().matrix.elements).toEqual(samePoseAs(open));
  });

  it('follows what an engine left running burns, which changes neither the build nor the inventory', () => {
    const game = driveGame({ blueprint: 'classic_4x4', litres: 10 });
    sit(game);
    holdStarter(game);
    getOut(game);
    const { rendered, draw } = drawnNeedle(game);
    onTestFinished(() => rendered.dispose());
    const before = draw();
    const { version } = game.inventory;
    const build = vehicleOf(game);

    game.frames(600);

    expect(running(game)).toBe(true);
    expect([game.inventory.version, vehicleOf(game)]).toEqual([version, build]);
    expect(draw().equals(before), 'the needle has turned').toBe(false);
  });
});

describe('a running engine burns its car’s fuel', () => {
  it('keeps start plus poured minus burnt in the tank, to the microlitre, with a pour into the running engine', () => {
    const drive = (pour: boolean) => {
      const game = driveGame({ litres: 10 });
      sit(game);
      const start = inTanks(game);
      holdStarter(game);
      pullAway(game, 240);
      stopCar(game);
      getOut(game);
      const cap = walkToCap(game);
      const canBefore = cap.held();
      expect(running(game)).toBe(true);
      // The same simulated time passes with and without the pour, so the engine's burn is the same.
      const until = game.session.sim.time + 30;
      if (pour) {
        cap.pour();
      }
      game.until(() => game.session.sim.time >= until - 1e-9, 3600);
      sit(game);
      pullAway(game, 240);
      return { start, end: inTanks(game), poured: canBefore - cap.held(), remainder: driven(game)!.fuelRemainder };
    };
    const dry = drive(false);
    const poured = drive(true);
    expect(poured.poured).toBeGreaterThan(0);
    const burnt = dry.start - dry.end;
    expect(burnt).toBeGreaterThan(0);
    expect(poured.end).toBe(poured.start + poured.poured - burnt);
    expect(poured.remainder).toBe(dry.remainder);
  });

  it('goes on the same after a save and a load in the middle of a drive', async () => {
    const game = driveGame({ litres: 10 });
    sit(game);
    holdStarter(game);
    pullAway(game, 200);
    game.release('drive.throttle');
    game.frames(2);
    expect(driven(game)!.fuelRemainder).toBeGreaterThan(0);
    const resumed = await reload(game);
    expect(carState(resumed)).toEqual(carState(game));
    for (const each of [game, resumed]) {
      each.press('drive.throttle');
      each.frames(300);
    }
    expect(speed(game)).toBeGreaterThan(1);
    expect(carState(resumed)).toEqual(carState(game));
  });
});

/** The build's fittings whose part passes the test. */
const fittingsOf = (test: (part: NonNullable<ItemDef['vehicle']>) => boolean): string[] => {
  const ids = registry.vehicleBlueprints
    .get(SMALLEST_DRIVABLE)!
    .fittings.filter(({ part }) => test(registry.items.get(part)!.vehicle!))
    .map(({ id }) => id);
  if (ids.length === 0) {
    throw new Error('The fixture build has no such part to leave out');
  }
  return ids;
};

/** The build's fittings whose part has one of the capabilities. */
const fittingsWith = (...capabilities: string[]): string[] =>
  fittingsOf((part) => part.capabilities.some((each) => capabilities.includes(each)));

/** The fittings and all that rests on them, as a build can leave none behind. */
const withAllThatRests = (ids: readonly string[]): string[] => {
  const all = [...ids];
  const { fittings } = registry.vehicleBlueprints.get(SMALLEST_DRIVABLE)!;
  for (const id of all) {
    all.push(...fittings.filter((each) => each.supportedBy.includes(id) && !all.includes(each.id)).map((f) => f.id));
  }
  return all;
};

/** A place of the fixture build as "Work on" names it: by its site, or else by its part. */
const placeName = (id: string): string => {
  const { site, part } = registry.vehicleBlueprints.get(SMALLEST_DRIVABLE)!.fittings.find((each) => each.id === id)!;
  return site ? vehicleSiteName(registry, site) : registry.items.get(part)!.name;
};
const vehicleText = claimed(registry.ui, 'interface')!.screenText.vehicle;
/** The line naming what a build lacks to drive, of places listed in turn. */
const noDrive = (...places: string[]): string =>
  fillText(vehicleText.noDrive, {
    parts: places.reduce((list, part) => fillText(vehicleText.partList, { list, part })),
  });
const either = (...places: string[]): string =>
  places.reduce((list, part) => fillText(vehicleText.partChoice, { list, part }));

/** The places the fixture build drives by: the struts that carry its drive, and the wheels on them. */
const driveStruts = registry.vehicleBlueprints
  .get(SMALLEST_DRIVABLE)!
  .fittings.filter(({ part, drive }) => drive !== undefined && registry.items.get(part)!.vehicle!.finalDrive)
  .map(({ id }) => id);
const drivenWheels = registry.vehicleBlueprints
  .get(SMALLEST_DRIVABLE)!
  .fittings.filter(
    ({ part, supportedBy }) =>
      registry.items.get(part)!.vehicle!.capabilities.includes('wheel') &&
      supportedBy.some((support) => driveStruts.includes(support)),
  )
  .map(({ id }) => id);

/** A build without its gearbox, whose engine so turns no wheel. */
const gearbox = withAllThatRests(fittingsOf((part) => part.gearbox !== undefined));

/** Takes the fittings off, and all that rests on them, as part work does. */
const takeOff = (game: DriveGame, ids: readonly string[]): void => {
  const parts = vehicleOf(game).fittings.filter(({ id }) => ids.includes(id));
  for (const held of parts) {
    parts.push(
      ...vehicleOf(game).fittings.filter((each) => each.supportedBy.includes(held.id) && !parts.includes(each)),
    );
  }
  // What rests on a part was found after it, so the last found comes off first.
  for (const [index, { id }] of parts.toReversed().entries()) {
    const fitting = vehicleOf(game).fittings.find((each) => each.id === id)!;
    const refusal = game.inventory.vehicleTransfer({
      vehicleId: game.id,
      fittingId: id,
      itemUid: fitting.item.uid,
      placement: copyVehicleWorkPlacement(fitting),
      kind: 'remove',
      // Each to a pile of its own, as a pile has no room for all of them.
      output: { kind: 'pile', pos: [index, ORIGIN[1], 0] },
    });
    if (refusal !== undefined) {
      throw new Error(`The fixture could not take ${id} off: ${refusal}`);
    }
  }
};

describe('parts taken off a car whose engine runs', () => {
  const runningUnattended = (): DriveGame => {
    // A build whose wheels, battery, and the struts that carry its drive, are all worked off by hand.
    const game = driveGame({ blueprint: 'hatchback' });
    sit(game);
    holdStarter(game);
    stopCar(game);
    getOut(game);
    return game;
  };
  const fitted = registry.vehicleBlueprints.get('hatchback')!.fittings;
  const having = (test: (fitting: (typeof fitted)[number]) => boolean) => fitted.filter(test).map(({ id }) => id);
  const wheels = having(({ part }) => registry.items.get(part)!.vehicle!.capabilities.includes('wheel'));
  const batteries = having(({ part }) => registry.items.get(part)!.vehicle!.capabilities.includes('battery'));
  const modelOf = (game: DriveGame): CarModel => carModelOf(registry, vehicleOf(game));

  it.each([
    {
      lost: 'every wheel',
      ids: wheels,
      gone: (game: DriveGame) => modelOf(game).wheels.length === 0,
      reason: 'engineOff',
      lines: [noDrive(either(...drivenWheels.map(placeName)))],
      needed: [],
      options: drivenWheels,
      refit: drivenWheels.slice(0, 1),
    },
    {
      lost: 'every link from its gearbox to a wheel',
      ids: driveStruts,
      gone: (game: DriveGame) => !drivesWheels(modelOf(game)),
      reason: 'engineOff',
      lines: [noDrive(placeName(driveStruts[0]!), placeName(drivenWheels[0]!))],
      needed: [driveStruts[0]!, drivenWheels[0]!],
      options: [],
      refit: [driveStruts[0]!, drivenWheels[0]!],
    },
    {
      lost: 'its battery',
      ids: batteries,
      gone: (game: DriveGame) => batteriesOf(registry, vehicleOf(game)).length === 0,
      reason: 'noBattery',
      lines: [],
      needed: [],
      options: [],
      refit: [],
    },
  ])('leave the starter able to switch it off, on a car that lost $lost', (each) => {
    const { ids, gone, reason, lines, needed, options, refit } = each;
    const game = runningUnattended();
    const whole = [...vehicleOf(game).fittings];
    takeOff(game, ids);
    expect(gone(game)).toBe(true);
    sit(game);
    expect(running(game)).toBe(true);
    // A running engine is never refused: the key only switches it off.
    expect(promptOf(game)).toBeUndefined();
    const listed = listedVehicle(game.inventory, game.id);
    // What a strut takes off with it may brake a wheel, which a line of its own says.
    const brakeLine = fillText(vehicleText.noBrakes, { parts: '' });
    const drivelines = (status: readonly string[]) => status.filter((line) => !line.startsWith(brakeLine));
    expect(drivelines(listed.status)).toEqual(lines);
    const markedAs = (label: string) =>
      listed.sites
        .filter(({ fault }) => fault?.label === label)
        .map(({ id }) => id)
        .sort();
    expect(markedAs(vehicleText.missingForDrive)).toEqual([...needed].sort());
    expect(markedAs(vehicleText.driveOption)).toEqual([...options].sort());
    holdStarter(game);
    expect(running(game)).toBe(false);
    expect(game.notices).toEqual([]);
    expect(promptOf(game)).toBe(reason);
    // With its engine off, the car comes to rest.
    game.until(() => !(game.inventory.vehicles.carried(game.id)?.moving ?? false), 600);
    const after = left(game);
    game.frames(120);
    expect(left(game)).toBe(after);
    // Fitted back, the places no longer keep it from driving.
    for (const id of refit) {
      const fitting = whole.find((part) => part.id === id)!;
      expect(
        game.inventory.vehicleTransfer({
          vehicleId: game.id,
          fittingId: id,
          itemUid: fitting.item.uid,
          placement: copyVehicleWorkPlacement(fitting),
          kind: 'install',
        }),
      ).toBeUndefined();
    }
    if (refit.length > 0) {
      expect(drivelines(listedVehicle(game.inventory, game.id).status)).toEqual([]);
    }
  });

  it('leave a handbrake let go under the starter to free the car, its engine running on until the starter stops it', () => {
    const game = runningUnattended();
    takeOff(game, driveStruts);
    sit(game);
    game.tap('drive.handbrake');
    game.frames(2);
    expect(driven(game)!.handbrake).toBe(true);
    game.press('drive.starter');
    game.frames(2);
    expect(game.inventory.vehicles.carried(game.id)?.moving ?? false).toBe(false);
    game.tap('drive.handbrake');
    game.frames(2);
    expect(game.inventory.vehicles.carried(game.id)?.moving).toBe(true);
    expect(running(game)).toBe(true);
    game.frames(120);
    expect(running(game)).toBe(false);
  });

  it('take its running with them when one is the engine, so the engine fitted next stands stopped', () => {
    const game = runningUnattended();
    game.until(() => (driven(game)?.fuelRemainder ?? 0) > 0, 60);
    expect(running(game)).toBe(true);
    // No shipped engine is worked off by hand, so the build is given another one directly.
    const build = vehicleOf(game);
    game.inventory.vehicles.replace(registry, game.id, {
      ...build,
      fittings: build.fittings.map((each) =>
        registry.items.get(each.item.type)!.vehicle!.engine
          ? { ...each, item: game.inventory.create(each.item.type) }
          : each,
      ),
    });
    expect(running(game)).toBe(false);
    expect(driven(game)?.fuelRemainder).toBeUndefined();
    const after = left(game);
    game.frames(600);
    expect(left(game)).toBe(after);
  });
});

/** Long enough that rounding each step would be out by far more than the microlitre asked. */
const IDLE_SECONDS = 46;

describe('an idling engine', () => {
  const expected = (game: DriveGame) => (engine(game).idleLitresPerSimHour * IDLE_SECONDS * 1_000_000) / 3600;
  const idleFor = (game: DriveGame, seconds: number): void => {
    for (let second = 0; second < seconds; second++) {
      game.session.frame(1);
    }
  };
  const threeTimesAsFast = {
    ...registry,
    dayCycle: { ...registry.dayCycle!, clockRatio: registry.dayCycle!.clockRatio * 3 },
  };

  it.each([
    { car: 'awake, the brake held', content: registry, awake: true, loadHalfWay: false },
    { car: 'asleep', content: registry, awake: false, loadHalfWay: false },
    { car: 'asleep, loaded half way', content: registry, awake: false, loadHalfWay: true },
    { car: 'asleep, days three times as fast', content: threeTimesAsFast, awake: false, loadHalfWay: false },
  ])('burns its idle rate by the simulation’s clock: $car', async ({ content, awake, loadHalfWay }) => {
    const game = driveGame({ content });
    sit(game);
    holdStarter(game);
    if (awake) {
      game.press('drive.brake');
    }
    game.frames(600);
    expect(game.inventory.vehicles.carried(game.id)?.moving === true).toBe(awake);
    const [before, began] = [left(game), game.session.sim.time];
    idleFor(game, IDLE_SECONDS / 2);
    const after = loadHalfWay ? await reload(game) : game;
    idleFor(after, IDLE_SECONDS / 2);
    expect(after.session.sim.time - began).toBeCloseTo(IDLE_SECONDS, 1);
    expect(running(after)).toBe(true);
    expect(Math.abs(before - left(after) - expected(game))).toBeLessThanOrEqual(1);
  });

  it('shows on Work on what its tank holds as it goes down, and redraws for it', () => {
    // Next to no charging, so the battery's row holds still and the redraw asked for is the tank's alone.
    const game = driveGame({ content: ownBattery({ chargingWatts: 1e-6 }), litres: 10 });
    sit(game);
    holdStarter(game);
    // The car settles on its wheels, which the vehicles' revision follows.
    game.frames(600);
    const [tank] = tanksFor(registry, vehicleOf(game), engine(game).fuel);
    const read = () => {
      const listed = listedVehicle(game.inventory, game.id);
      return {
        revisions: [game.inventory.version, game.inventory.vehicles.revision],
        row: listed.sites.find(({ id }) => id === tank!.id)?.holds,
        battery: listed.sites.find(({ id }) => id === batteryId)?.holds,
        drawState: listed.drawState,
        held: inTanks(game),
      };
    };
    const before = read();
    idleFor(game, IDLE_SECONDS);
    const after = read();
    expect(before.row).toBeDefined();
    expect(after.row).toBeDefined();
    expect(before.battery).toBeDefined();
    expect(after.battery).toBe(before.battery);
    expect(after.held).toBeLessThan(before.held);
    expect(after.row).not.toBe(before.row);
    // The screen redraws when this state changes, and no revision moves for a burn alone.
    expect(after.revisions).toEqual(before.revisions);
    expect(after.drawState).not.toEqual(before.drawState);
  });

  it('burns its idle rate with its driver out of the car and asleep in compressed time', () => {
    const game = driveGame();
    sit(game);
    holdStarter(game);
    game.frames(600);
    getOut(game);
    expect(running(game)).toBe(true);
    const { sim } = game.session;
    const [before, began] = [left(game), sim.time];
    const wakeAtGameTimestamp = sim.calendar + IDLE_SECONDS * sim.clock.ratio;
    expect(sim.actions.startRest('sleep', -10, 1, { wakeAtGameTimestamp })).toBeUndefined();
    let fastest = 1;
    game.until(() => {
      fastest = Math.max(fastest, sim.compression.c);
      return sim.time >= began + IDLE_SECONDS / 2;
    }, IDLE_SECONDS * 60);
    expect(sim.actions.asleep).toBe(true);
    expect(fastest).toBeGreaterThan(1);
    expect(game.session.seat.occupied).toBeUndefined();
    expect(running(game)).toBe(true);
    const idled = (engine(game).idleLitresPerSimHour * (sim.time - began) * 1_000_000) / 3600;
    expect(Math.abs(before - left(game) - idled)).toBeLessThanOrEqual(1);
  });
});

describe('an engine that turns no wheel', () => {
  const startFrames = 600;

  it('goes on after a save and a load as one never saved', async () => {
    const game = driveGame({ absent: gearbox, litres: 10 });
    sit(game);
    holdStarter(game);
    game.tap('drive.gear.2');
    game.press('drive.throttle');
    game.frames(200);
    game.release('drive.throttle');
    game.frames(2);
    expect(driven(game)!.fuelRemainder).toBeGreaterThan(0);
    const resumed = await reload(game);
    expect(carState(resumed)).toEqual(carState(game));
    for (const each of [game, resumed]) {
      each.press('drive.throttle');
      each.frames(300);
    }
    expect(running(game)).toBe(true);
    expect(carState(resumed)).toEqual(carState(game));
  });

  it('idles on, its battery taken out, after a save and a load', async () => {
    const game = driveGame({ absent: gearbox });
    sit(game);
    holdStarter(game);
    getOut(game);
    takeOff(game, fittingsWith('battery'));
    const resumed = await reload(game);
    const before = left(resumed);
    resumed.frames(600);
    expect(running(resumed)).toBe(true);
    expect(left(resumed)).toBeLessThan(before);
  });

  it('starts again after running dry under a held key, once the key is let go and the tank filled', () => {
    const game = driveGame({ absent: gearbox, litres: 0.004 });
    sit(game);
    game.press('drive.starter');
    game.until(() => running(game), startFrames);
    game.press('drive.throttle');
    game.until(() => !running(game), 3600);
    game.release('drive.throttle');
    game.frames(startFrames);
    expect(running(game)).toBe(false);
    game.release('drive.starter');
    getOut(game);
    walkToCap(game).pour();
    sit(game);
    holdStarter(game);
    expect(running(game)).toBe(true);
  });
});

describe('an engine out of fuel', () => {
  it('stops and coasts, says so once, and stays stopped after a refill until the starter is held', () => {
    const game = driveGame({ litres: 0.008 });
    sit(game);
    holdStarter(game);
    pullAway(game, 1);
    game.until(() => !running(game), 3600);
    const dryAt = speed(game);
    expect(dryAt).toBeGreaterThan(1);
    expect(inTanks(game)).toBe(0);
    game.frames(30);
    // Coasting: still rolling, and nothing drives it on though the throttle stays held.
    expect(speed(game)).toBeGreaterThan(0);
    expect(speed(game)).toBeLessThan(dryAt);
    expect(game.notices).toEqual([coreMessage(registry, 'outOfFuel')]);
    stopCar(game);
    expect(promptOf(game)).toBe('outOfFuel');

    getOut(game);
    walkToCap(game).pour();
    expect(inTanks(game)).toBeGreaterThan(0);
    sit(game);
    game.frames(120);
    expect(running(game)).toBe(false);
    expect(promptOf(game)).toBe('engineOff');
    holdStarter(game);
    expect(running(game)).toBe(true);
    expect(game.notices).toHaveLength(1);
  });
});

describe('a starter the car refuses', () => {
  it('says why once for each press, at the wheel and in the prompt, and leaves the engine stopped', () => {
    const game = driveGame({ litres: 0 });
    sit(game);
    expect(promptOf(game)).toBe('outOfFuel');
    holdStarter(game);
    expect(game.notices).toEqual([coreMessage(registry, 'outOfFuel')]);
    expect(running(game)).toBe(false);
    holdStarter(game);
    expect(game.notices).toHaveLength(2);
  });

  const wheels = fittingsWith('wheel', 'track');
  const engines = withAllThatRests(fittingsOf((part) => part.engine !== undefined));
  const gearboxes = withAllThatRests(fittingsOf((part) => part.gearbox !== undefined));
  const tanks = fittingsWith('fuel');
  const batteries = fittingsWith('battery');
  const flat = Object.fromEntries(batteries.map((id) => [id, 0]));

  const gearboxName = placeName(gearboxes[0]!);
  // The shafts rest on the box, so a build without it lacks them, and one of them is on the way to a wheel.
  const boxAndShaft = [gearboxName, placeName('half_shaft_near')];

  it.each([
    { car: 'whole, with fuel', absent: [], litres: undefined, reason: undefined },
    {
      car: 'no wheels, engine or fuel',
      absent: [...wheels, ...engines],
      litres: 0,
      reason: 'noEngine',
      drive: noDrive(...boxAndShaft, placeName(drivenWheels[0]!)),
    },
    { car: 'no engine or fuel', absent: engines, litres: 0, reason: 'noEngine', drive: noDrive(...boxAndShaft) },
    {
      car: 'no gearbox or battery',
      absent: [...gearboxes, ...batteries],
      litres: 0,
      reason: 'noBattery',
      drive: noDrive(...boxAndShaft),
    },
    { car: 'no battery or tank', absent: [...batteries, ...tanks], litres: 0, reason: 'noBattery' },
    { car: 'a flat battery and no tank', absent: tanks, charge: flat, litres: 0, reason: 'flatBattery' },
    { car: 'no tank', absent: tanks, litres: 0, reason: 'noFuelTank' },
    { car: 'no fuel', absent: [], litres: 0, reason: 'outOfFuel' },
  ] as const)(
    'gives the wheel, the press and Work on one answer for the first thing missing: $car',
    ({ absent, litres, reason, ...car }) => {
      const charge = 'charge' in car ? car.charge : undefined;
      const game = driveGame({ absent, ...(charge && { charge }), ...(litres === undefined ? {} : { litres }) });
      sit(game);
      const words = reason && coreMessage(registry, reason);
      expect(promptOf(game)).toBe(reason ?? 'engineOff');
      const lines = [words, 'drive' in car ? car.drive : undefined].filter((line) => line !== undefined);
      expect(listedVehicle(game.inventory, game.id).status).toEqual(lines);
      holdStarter(game);
      expect(game.notices).toEqual(words === undefined ? [] : [words]);
      expect(running(game)).toBe(reason === undefined);
    },
  );

  it('is offered no starter at the wheel while time runs compressed', () => {
    const game = driveGame();
    sit(game);
    expect(promptOf(game)).toBe('engineOff');
    expect(game.command({ kind: 'action.wait' })).toBeUndefined();
    game.frames(30);
    const { compression } = game.session.sim;
    expect(compression.active).toBe(true);
    expect(compression.c).toBeGreaterThan(1);
    expect(promptOf(game)).toBeUndefined();
  });

  it('is offered no starter in a replay while a press would be refused, as a stopped wait ramps down', async () => {
    const live = driveGame();
    live.startRecording();
    expect(live.command({ kind: 'action.wait' })).toBeUndefined();
    live.frames(120);
    live.tap('handling.stop');
    live.frames(120);
    const recorded = await exportWindow(live.recording.recorder!, live.capture());

    const replayed = driveGame({ replay: recorded });
    let rampingDown = 0;
    // Only the prompt is asked: an admitted press would snap the clock and end the ramp-down under test.
    replayed.until(() => {
      const { active, c } = replayed.session.sim.compression;
      if (!active && c > 1) {
        rampingDown += 1;
        expect(promptOf(replayed)).toBeUndefined();
      }
      return replayed.player!.finished;
    }, 2000);
    expect(rampingDown).toBeGreaterThan(0);
    // The end state is fingerprinted off the frame loop.
    await expect.poll(() => replayed.stepper.replayVerification).toBe('matched');
    expect(promptOf(replayed)).toBe('engineOff');
  });

  it('keeps one refusal for one press across a save and a load with the key down', async () => {
    const game = driveGame({ litres: 0 });
    sit(game);
    game.press('drive.starter');
    game.frames(10);
    expect(game.notices).toHaveLength(1);
    const resumed = await reload(game);
    resumed.press('drive.starter');
    resumed.frames(10);
    expect(resumed.notices).toHaveLength(0);
  });
});

/** The charge each fitted battery holds, in build order. */
const charges = (game: DriveGame): number[] =>
  batteriesOf(registry, vehicleOf(game)).map(({ item }) => batteryEnergy(registry, item));
const [batteryId] = fittingsWith('battery');
const parts = registry.vehicleBlueprints.get(SMALLEST_DRIVABLE)!.fittings;
const partOf = (test: (fitting: (typeof parts)[number]) => boolean): string => parts.find(test)!.part;
const CAPACITY = batteryCapacityMicrojoules(
  registry,
  partOf(({ id }) => id === batteryId),
)!;
const START = startMicrojoules(
  registry.items.get(partOf(({ part }) => registry.items.get(part)!.vehicle!.engine !== undefined))!.vehicle!.engine!,
);
/** The share of a battery's capacity that leaves it `microjoules`, which a factory build rounds down to them. */
const share = (microjoules: number): number => (microjoules + 0.5) / CAPACITY;

/** Holds the starter until the engine catches, and lets it go on that step. */
const startEngine = (game: DriveGame): void => {
  game.press('drive.starter');
  game.until(() => running(game), 600);
  game.release('drive.starter');
};

/** Content whose engines differ by `change`. */
const withEngines = (change: Partial<NonNullable<NonNullable<ItemDef['vehicle']>['engine']>>) => ({
  ...registry,
  items: new Map(
    [...registry.items].map(([id, item]) => {
      const car = item.vehicle;
      return [id, car?.engine ? { ...item, vehicle: { ...car, engine: { ...car.engine, ...change } } } : item];
    }),
  ),
});

/** A battery of the fixture's own: a whole percent of it is a whole number of microjoules. */
const OWN_CAPACITY = 1_000_000_000_000;
const ownShare = (microjoules: number): number => (microjoules + 0.5) / OWN_CAPACITY;
/** Content with that battery and an engine whose start costs less than a percent of it, the engine else as `change`. */
const ownBattery = (change: Parameters<typeof withEngines>[0] = {}) => {
  const content = withEngines({ startWattHours: 1, ...change });
  const type = partOf(({ id }) => id === batteryId);
  const item = content.items.get(type)!;
  return {
    ...content,
    items: new Map(content.items).set(type, {
      ...item,
      consumable: { ...item.consumable!, capacity: 1, rechargeable: { microjoulesPerCharge: OWN_CAPACITY } },
    }),
  };
};

/** A car with a second battery, which no shipped build has. */
const twoBatteries = (() => {
  const blueprint = registry.vehicleBlueprints.get(SMALLEST_DRIVABLE)!;
  const first = blueprint.fittings.find(({ id }) => id === batteryId)!;
  const tray = registry.items.get(first.site!.provider)!;
  const sites = { ...tray.vehicle!.sites, second: 'Fixture second battery' };
  return {
    ...registry,
    items: new Map(registry.items).set(tray.id, { ...tray, vehicle: { ...tray.vehicle!, sites } }),
    vehicleBlueprints: new Map(registry.vehicleBlueprints).set(SMALLEST_DRIVABLE, {
      ...blueprint,
      fittings: [...blueprint.fittings, { ...first, id: 'second_battery', site: { ...first.site!, key: 'second' } }],
    }),
  };
})();

describe('a car starts on its battery', () => {
  it('refuses a wreck state where the hand keeps a second battery on, which would start it', () => {
    const others = fittingsWith('wheel', 'power', 'transmission');
    const paths = (removed: string[], kept: string[]) =>
      parkedVehicleIssues(twoBatteries, [
        {
          blueprint: SMALLEST_DRIVABLE,
          placementKey: 'probe',
          state: [...registry.vehicleStates.keys()][0]!,
          removed,
          wear: Object.fromEntries([...others, ...kept].map((id) => [id, 0.5])),
        },
      ]).map(([, path]) => path);
    // With both off by hand the placement has taken what a wreck must lack, and keeping the rest is its own affair.
    expect(paths([batteryId!, 'second_battery'], [])).toEqual([]);
    expect(paths([batteryId!], ['second_battery'])).toContain('.state');
  });

  it.each([
    { held: 'one microjoule short of a start', charge: START - 1, starts: false },
    { held: 'exactly a start', charge: START, starts: true },
  ])('takes a whole start or refuses it, with $held', ({ charge, starts }) => {
    const game = driveGame({ charge: { [batteryId!]: share(charge) } });
    sit(game);
    expect(charges(game)).toEqual([charge]);
    expect(promptOf(game)).toBe(starts ? 'engineOff' : 'flatBattery');
    if (starts) {
      startEngine(game);
    } else {
      holdStarter(game);
    }
    expect(running(game)).toBe(starts);
    expect(charges(game)).toEqual([starts ? 0 : charge]);
    game.frames(60);
    expect(running(game)).toBe(starts);
  });

  it('stands a parked car with the charge its placement gives it', () => {
    const { inventory } = driveGame();
    parkVehicles(
      inventory,
      [
        {
          blueprint: SMALLEST_DRIVABLE,
          placementKey: 'parked',
          position: [20, 1, 20],
          facing: 'n',
          charge: { [batteryId!]: 0 },
        },
      ],
      scale.blockSize,
    );
    const vehicle = inventory.vehicles.get(inventory.vehicles.idForPlacementKey('parked')!)!;
    expect(batteriesOf(registry, vehicle).map(({ item }) => batteryEnergy(registry, item))).toEqual([0]);
  });

  it.each([
    { car: 'a whole car', absent: [] as string[] },
    { car: 'a car without wheels', absent: withAllThatRests(fittingsWith('wheel')) },
  ])(
    'pays one start once, as the engine catches, across a save and a load while cranking: $car',
    async ({ absent }) => {
      const game = driveGame({ absent, charge: { [batteryId!]: 0.5 } });
      sit(game);
      const before = charges(game)[0]!;
      // Let go before it catches: nothing is paid.
      holdStarter(game, 10);
      expect([running(game), charges(game)[0]]).toEqual([false, before]);
      game.press('drive.starter');
      game.frames(10);
      const held = driven(game)!.powertrain!.starterHeld;
      expect(held).toBeGreaterThan(0);
      const resumed = await reload(game);
      expect([running(resumed), charges(resumed)[0]]).toEqual([false, before]);
      expect(driven(resumed)!.powertrain!.starterHeld).toBe(held);
      // The key stays down in one, and goes down again in the other: both catch on the same step and pay alike.
      resumed.press('drive.starter');
      const framesToCatch = (on: DriveGame): number => {
        let frames = 0;
        while (!running(on) && frames < 600) {
          on.frame();
          frames += 1;
        }
        return frames;
      };
      expect(framesToCatch(resumed)).toBe(framesToCatch(game));
      expect([running(game), running(resumed)]).toEqual([true, true]);
      expect([charges(game), charges(resumed)]).toEqual([[before - START], [before - START]]);
    },
  );

  it('pays one start once, and catches as soon, when its body wakes while cranking', () => {
    const crank = (wake: boolean) => {
      const game = driveGame({ absent: gearbox, charge: { [batteryId!]: 0.5 } });
      sit(game);
      game.tap('drive.handbrake');
      game.frames(2);
      const woke = vi.spyOn(game.port, 'activate');
      const [before, pressed] = [charges(game)[0]!, game.session.sim.time];
      game.press('drive.starter');
      game.frames(10);
      if (wake) {
        game.tap('drive.handbrake');
      }
      game.until(() => running(game), 600);
      const seconds = game.session.sim.time - pressed;
      game.frames(2);
      expect(woke).toHaveBeenCalledTimes(wake ? 1 : 0);
      return { seconds, paid: before - charges(game)[0]! };
    };
    const [still, woken] = [crank(false), crank(true)];
    expect(woken.seconds).toBeCloseTo(still.seconds, 6);
    // Charging has begun by the time the charge is read, so what went is just under the start.
    expect(woken.paid).toBe(still.paid);
    expect(woken.paid).toBeGreaterThan(START / 2);
  });

  it.each([
    { batteries: 'a fitted battery it just fills', absent: [] as string[], room: 100 },
    { batteries: 'no battery fitted', absent: [batteryId!], room: 0 },
  ])('owes nothing below a microjoule once nothing has room: $batteries', ({ absent, room }) => {
    const game = driveGame({ absent, charge: room > 0 ? { [batteryId!]: share(CAPACITY - room) } : {} });
    // One step that gives the room in whole microjoules and half of one over.
    const step = { engine: { ...engine(game), chargingWatts: (room + 0.5) / 1_000_000 }, stepSimSeconds: 1 };
    expect(chargeBatteries(registry, vehicleOf(game), { ...step, remainder: 0 })).toBe(0);
    expect(charges(game)).toEqual(absent.length > 0 ? [] : [CAPACITY]);
  });

  it('refuses an engine whose start cost rounds to no microjoules', () => {
    const issues = (startWattHours: number) =>
      buildFixtureRegistry(
        parkedVehicleSources().map((source) => {
          const data = source.data as { items?: ItemDef[] };
          const items = data.items?.map((item) =>
            item.vehicle?.engine
              ? { ...item, vehicle: { ...item.vehicle, engine: { ...item.vehicle.engine, startWattHours } } }
              : item,
          );
          return items ? { ...source, data: { ...data, items } } : source;
        }),
      ).issues;
    const microjoule = 1 / 3_600_000_000;
    expect(issues(microjoule)).toEqual([]);
    expect(issues(0.6 * microjoule)).toEqual([]);
    expect(issues(0.4 * microjoule).map(({ path }) => path)).toContainEqual(expect.stringContaining('startWattHours'));
  });

  it('shows on Work on every whole percent a battery holds as that percent', () => {
    const percents = Array.from({ length: 100 }, (_, index) => index + 1);
    const content = ownBattery();
    const game = driveGame({ content });
    parkVehicles(
      game.inventory,
      percents.map((percent) => ({
        blueprint: SMALLEST_DRIVABLE,
        placementKey: `holds ${percent}`,
        position: [20 + 10 * percent, 1, 20],
        facing: 'n' as const,
        charge: { [batteryId!]: percent === 100 ? 1 : ownShare((OWN_CAPACITY * percent) / 100) },
      })),
      scale.blockSize,
    );
    const { fillDetail } = actionText(content).survival;
    const wrong = percents.flatMap((percent) => {
      const id = game.inventory.vehicles.idForPlacementKey(`holds ${percent}`)!;
      const [energy] = batteriesOf(content, game.inventory.vehicles.get(id)!).map(({ item }) =>
        batteryEnergy(content, item),
      );
      expect(energy).toBe((OWN_CAPACITY * percent) / 100);
      const row = listedVehicle(game.inventory, id).sites.find((site) => site.id === batteryId)!.holds;
      return row === fillText(fillDetail, { percent: countText(percent) }) ? [] : [[percent, row]];
    });
    expect(wrong).toEqual([]);
  });

  it('pays across two batteries and charges them back in build order, never past full', () => {
    const first = START * 0.75;
    const game = driveGame({ content: twoBatteries, charge: { [batteryId!]: share(first) } });
    sit(game);
    startEngine(game);
    expect(charges(game)).toEqual([0, CAPACITY - (START - first)]);
    game.frames(60);
    const [a, b] = charges(game);
    expect(a).toBeGreaterThan(0);
    expect(b).toBe(CAPACITY - (START - first));
    // The first full at the start and the second with room: the first fills, the second takes exactly what is left
    // over, and both stop at full.
    // biome-ignore lint/style/useNamingConvention: a fitting id, which content spells in snake case
    const topped = driveGame({ content: twoBatteries, charge: { second_battery: share(CAPACITY - START) } });
    sit(topped);
    startEngine(topped);
    expect(charges(topped)).toEqual([CAPACITY - START, CAPACITY - START]);
    const steps = vi.spyOn(VehicleMotion.prototype, 'tick');
    onTestFinished(() => steps.mockRestore());
    const given = () => (engine(topped).chargingWatts * steps.mock.calls.length * 1_000_000) / PHYSICS_RATE;
    const idleUntil = (microjoules: number): void => {
      while (given() < microjoules) {
        topped.session.frame(1);
      }
    };
    idleUntil(1.5 * START);
    const [full, rest] = charges(topped);
    expect(full).toBe(CAPACITY);
    expect(rest).toBeLessThan(CAPACITY);
    const excess = rest! + (driven(topped)!.chargeRemainder ?? 0) - (CAPACITY - START);
    expect(Math.abs(excess - (given() - START))).toBeLessThanOrEqual(1);
    idleUntil(3 * START);
    expect(charges(topped)).toEqual([CAPACITY, CAPACITY]);
    expect(driven(topped)!.chargeRemainder).toBeUndefined();
  });

  it('gives a battery what its engine says for each simulation second, awake, asleep and across a load', async () => {
    // Long enough for a stretch of each, and for a remainder dropped each step to show.
    const span = 2 * IDLE_SECONDS;
    const game = driveGame({ charge: { [batteryId!]: 0.5 } });
    sit(game);
    startEngine(game);
    const [caught, at] = [charges(game)[0]!, game.session.sim.time];
    // Time is counted in the steps the motion's owner takes, which alone charge, from the one that caught.
    const steps = vi.spyOn(VehicleMotion.prototype, 'tick');
    onTestFinished(() => steps.mockRestore());
    const run = (on: DriveGame, until: number): void => {
      while (on.session.sim.time < at + until - 2) {
        on.session.frame(1);
      }
    };
    game.press('drive.brake');
    run(game, span / 3);
    game.release('drive.brake');
    game.frames(600);
    getOut(game);
    const { sim } = game.session;
    const wakeAtGameTimestamp = sim.calendar + span * sim.clock.ratio;
    expect(sim.actions.startRest('sleep', -10, 1, { wakeAtGameTimestamp })).toBeUndefined();
    game.until(() => sim.time >= at + span / 2, span * 60);
    expect(sim.actions.asleep).toBe(true);
    const resumed = await reload(game);
    run(resumed, span);
    resumed.until(() => steps.mock.calls.length >= span * PHYSICS_RATE, 600);
    const seconds = steps.mock.calls.length / PHYSICS_RATE;
    const given = charges(resumed)[0]! + (driven(resumed)!.chargeRemainder ?? 0) - caught;
    expect(Math.abs(given - engine(resumed).chargingWatts * seconds * 1_000_000)).toBeLessThanOrEqual(1);
    expect(charges(resumed)[0]).toBeLessThan(CAPACITY);
  });

  it('shows on Work on a charge that agrees with the wheel, and redraws as it goes up', () => {
    const row = (charge: number) => {
      const game = driveGame({ charge: { [batteryId!]: share(charge) } });
      return listedVehicle(game.inventory, game.id).sites.find(({ id }) => id === batteryId)!.holds;
    };
    expect(row(START - 1)).toBe(row(0));
    expect(row(START)).not.toBe(row(0));

    // An engine that idles on next to nothing, so the tank's row holds still and the redraw asked for is the battery's
    // alone, and that charges a tenth of a percent a second. Half full, the battery is read well inside a percent.
    const content = ownBattery({ idleLitresPerSimHour: 1e-6, chargingWatts: 1000 });
    const game = driveGame({ content, charge: { [batteryId!]: ownShare(0.505 * OWN_CAPACITY) } });
    sit(game);
    startEngine(game);
    // The car settles on its wheels, which the vehicles' revision follows.
    game.frames(600);
    const [tank] = tanksFor(content, vehicleOf(game), engine(game).fuel);
    const read = () => {
      const listed = listedVehicle(game.inventory, game.id);
      return {
        revisions: [game.inventory.version, game.inventory.vehicles.revision],
        tank: listed.sites.find(({ id }) => id === tank!.id)!.holds,
        row: listed.sites.find(({ id }) => id === batteryId)!.holds,
        drawState: listed.drawState,
      };
    };
    const before = read();
    // The charge goes up within the percent shown: nothing to redraw.
    const held = charges(game)[0]!;
    game.session.frame(1);
    expect(charges(game)[0]).toBeGreaterThan(held);
    expect(read()).toEqual(before);
    // Two percent more.
    for (let second = 0; second < 20; second++) {
      game.session.frame(1);
    }
    const after = read();
    expect(after.row).not.toBe(before.row);
    expect(after.tank).toBe(before.tank);
    // The screen redraws when this state changes, and no revision moves for a charge alone.
    expect(after.revisions).toEqual(before.revisions);
    expect(after.drawState).not.toEqual(before.drawState);
  });
});
