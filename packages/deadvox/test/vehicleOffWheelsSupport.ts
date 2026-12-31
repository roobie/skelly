/**
 * A car's wheels taken off and put back by the player's own jobs, in the driven game on its own physics
 * (`packages/deadvox/docs/vehicles.md`, "A car without wheels").
 */

import type { Registry } from '@skelly/engine/content';
import { refusalText } from '@skelly/engine/internal/core/coreText.ts';
import { applyPose, invertPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import { buildFramePose, parkedBoxes, projectBuild } from '@skelly/engine/internal/core/vehicleProjection.ts';
import type { Item } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { copyVehicleWorkPlacement } from '@skelly/engine/vehicles';
import type { Vec3 } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { Ray, World } from '../src/core/rapier.ts';
import { patchOf } from '../src/vehicleMotion/terrainSurfaces.ts';
import { ownDoorway } from './seatDoorwaySupport.ts';
import { encodeFixture, formatVersion, scale } from './snapshotTestSupport.ts';
import { type DriveGame, driveGame, type Floor, ORIGIN, registry } from './vehicleDriveReplaySupport.ts';
import { colliderDescsOf } from './vehicleTestSupport.ts';

const s = scale.blockSize;

/** Ground that eases its steps into slopes. */
const soil = registry.blocks.findIndex(({ rampLength, solid }) => solid && rampLength !== undefined);

/** A block up in every `RUN` cells: a little over ten degrees. */
const RUN = 5;

const risen = (cells: number): number => Math.min(50, Math.max(0, 10 + Math.floor(cells / RUN)));

/** A slope lying across a car, which its tyres' side grip holds it on. */
export const SLOPE: Floor = { block: soil, top: (_x, z) => risen(ORIGIN[2] - z) };

/** A slope running along a car, which only its brakes hold it on. */
export const SLOPE_ALONG: Floor = { block: soil, top: (x) => risen(ORIGIN[0] - x) };

export const FLAT: Floor = { block: soil, top: () => 0 };

/** The cell a player stands in behind a parked `blueprint`, where a drive forward leaves their things clear of it. */
export const beside = (content: Registry, blueprint: string, origin: Vec3, floor: Floor): Vec3 => {
  const position = origin.map((value) => value * s) as Vec3;
  const boxes = parkedBoxes(content, { blueprint, position, facing: 'n' });
  const x = Math.floor(Math.min(...boxes.map(({ min }) => min[0])) / s) - 2;
  const [, , z] = origin;
  return [x + 0.5, floor.top(x, z) + 1.001, z + 0.5];
};

export const carGame = (
  blueprint: string,
  floor: Floor = FLAT,
  /** A save to go on from, the share of charge in each named battery, full where unnamed, and fittings left out. */
  {
    restore,
    charge,
    absent,
  }: {
    readonly restore?: Readonly<SaveSnapshot>;
    readonly charge?: Readonly<Record<string, number>>;
    readonly absent?: readonly string[];
  } = {},
  content: Registry = registry,
) => {
  // Above the slope under the whole car, so it comes down onto it as the physics wakes it.
  const origin: Vec3 = floor.top(ORIGIN[0], ORIGIN[2]) > 0 ? [ORIGIN[0], 13, ORIGIN[2]] : ORIGIN;
  const spawn = beside(content, blueprint, origin, floor);
  const game = driveGame({
    blueprint,
    floor,
    origin,
    spawn,
    content,
    ...(charge && { charge }),
    ...(absent && { absent }),
    ...(restore && { restore }),
  });
  const { inventory } = game;
  const feet = () => ({ kind: 'pile' as const, pos: inventory.dropFeet()! });
  for (const held of [inventory.hands.left, inventory.hands.right]) {
    if (held && !inventory.move(held, feet()).ok) {
      throw new Error('Fixture hand did not empty');
    }
  }
  /** Lays the tools `away` cells to the side of the feet. */
  const layTools = (away = 0): void => {
    const [x, y, z] = inventory.dropFeet()!;
    for (const type of ['scissor_jack', 'wrench']) {
      if (!inventory.add(inventory.create(type), { kind: 'pile', pos: [x, y, z + away] })) {
        throw new Error(`Fixture ${type} did not fit`);
      }
    }
  };
  if (!restore) {
    layTools();
  }
  /** A new part in hand, where a pile at the feet may hold no more. */
  const inHand = (type: string): Item => {
    const item = inventory.create(type);
    if (!inventory.add(item, { kind: 'hand', side: 'right' })) {
      throw new Error(`Fixture ${type} did not fit the hand`);
    }
    return item;
  };
  return { ...game, layTools, inHand };
};

export type CarGame = ReturnType<typeof carGame>;

/** `snapshot` as a written and read save gives it back. */
export const loaded = async (snapshot: SaveSnapshot): Promise<SaveSnapshot> =>
  (
    await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    })
  ).snapshot as SaveSnapshot;

const vehicleOf = (game: Pick<DriveGame, 'inventory' | 'id'>) => game.inventory.vehicles.get(game.id)!;

/** Where the build's tracks and wheels go, tracks first: a track comes off before the wheels it wraps. */
export const wheelSites = (game: DriveGame) => {
  const rolling = vehicleOf(game).sites.flatMap((site) => {
    const capability = site.service && game.inventory.registry.vehicleMounts.get(site.service.mount)?.capability;
    return capability === 'wheel' || capability === 'track' ? [{ site, wheel: capability === 'wheel' }] : [];
  });
  return rolling.sort((a, b) => Number(a.wheel) - Number(b.wheel)).map(({ site }) => site);
};

/** The plan for moving the part at `fittingId`: a removal, or the fit of `spare`. */
export const planFor = (game: Pick<DriveGame, 'inventory' | 'id'>, fittingId: string, spare?: Item) => {
  const vehicle = vehicleOf(game);
  const place = vehicle.sites.find(({ id }) => id === fittingId)!;
  const part = spare ?? vehicle.fittings.find(({ id }) => id === fittingId)!.item;
  return {
    kind: 'partService' as const,
    site: {
      kind: 'vehicle' as const,
      vehicleId: game.id,
      target: { id: fittingId, ...copyVehicleWorkPlacement(place) },
    },
    operation: spare ? ('fit' as const) : ('remove' as const),
    part: part.type,
    ...(spare && { spare }),
    timeGameMinutes: place.service!.timeGameMinutes,
  };
};

/** Frames of a tenth of a second until `done`. */
export const run = (game: DriveGame, done: () => boolean, limit = 3000): void => {
  for (let count = 0; !done(); count++) {
    if (count >= limit) {
      const { interruption } = game.session.sim.compression;
      throw new Error(
        `Not reached: ${game.session.crafting.previewVehicleWork(game.id)?.refusal ?? interruption ?? game.notices.at(-1)}`,
      );
    }
    game.frame(0.1);
  }
};

/**
 * Runs the begun job out. A long one outlasts the player's needs, and the game's warning holds it until Continue,
 * so that is pressed as long as the job got on since the last press.
 */
const workOut = (game: DriveGame): void => {
  let answeredAt = -1;
  run(
    game,
    () => {
      const work = vehicleOf(game).work?.work;
      const { interruption } = game.session.sim.compression;
      if (work && interruption !== undefined) {
        if (work.elapsed <= answeredAt) {
          throw new Error(`The job does not go on: ${interruption}`);
        }
        answeredAt = work.elapsed;
        game.tap('compression.continue');
      }
      return work === undefined;
    },
    // A track takes far more of the clock than a wheel.
    40_000,
  );
};

/** Runs the job through; throws with the refusal where it may not start or end. */
export const job = (game: DriveGame, fittingId: string, spare?: Item): void => {
  // A car just moved stands again on the next step.
  run(game, () => game.inventory.vehicles.stands(game.id));
  const refusal = game.session.sim.actions.beginCraft(planFor(game, fittingId, spare));
  if (refusal !== undefined) {
    throw new Error(refusalText(refusal));
  }
  workOut(game);
};

/** A build with more of these than the ground in reach holds: the player carries each off as it comes. */
const carriedOff = (sites: readonly string[]): boolean => sites.length > 8;

/** Where the player stood as each stored part was put down. */
const storedFrom = new WeakMap<Item, Vec3>();

const hold = ({ inventory }: DriveGame, item: Item): void => {
  if (!inventory.move(item, { kind: 'hand', side: 'right' }).ok) {
    throw new Error(`Fixture ${item.type} could not be picked up`);
  }
};

/** Carries `item` off to the car's far side, out of the way of the jobs, and walks back. */
const store = (game: DriveGame, item: Item): void => {
  const { inventory, session } = game;
  const home: Vec3 = [...session.body.pos];
  hold(game, item);
  for (let away = 8; away < 60; away++) {
    session.body.pos = [home[0] - away, home[1], home[2]];
    const pos = inventory.dropFeet();
    if (pos && inventory.move(item, { kind: 'pile', pos }).ok) {
      storedFrom.set(item, session.body.pos);
      session.body.pos = home;
      return;
    }
  }
  throw new Error(`Fixture found nowhere to store ${item.type}`);
};

/** Walks to where `item` was stored and brings it back in hand. */
const fetch = (game: DriveGame, item: Item): void => {
  const { session } = game;
  const home: Vec3 = [...session.body.pos];
  session.body.pos = storedFrom.get(item)!;
  hold(game, item);
  session.body.pos = home;
};

/** Takes every wheel of `sites` off; returns what came off each. */
export const takeOff = (game: DriveGame, sites: readonly string[]): Map<string, Item> =>
  new Map(
    sites.map((id) => {
      const { item } = vehicleOf(game).fittings.find((fitting) => fitting.id === id)!;
      job(game, id);
      if (carriedOff(sites)) {
        store(game, item);
      }
      return [id, item] as const;
    }),
  );

/** Fits what came off. A wheel of `leftBehind`, where the car was driven away from it, may be replaced by a new one. */
export const putOn = (
  game: CarGame,
  sites: readonly string[],
  wheels: ReadonlyMap<string, Item>,
  leftBehind: ReadonlySet<string> = new Set(),
): void => {
  for (const id of sites) {
    const taken = wheels.get(id)!;
    run(game, () => game.inventory.vehicles.stands(game.id));
    if (carriedOff(sites)) {
      fetch(game, taken);
    }
    const outOfReach = leftBehind.has(id) && game.session.sim.actions.craft!.admit(planFor(game, id, taken));
    job(game, id, outOfReach ? game.inHand(taken.type) : taken);
  }
};

/** The ground's surface as the physics has it, read by rays from above. */
export const surfaceOf = (floor: Floor) => {
  const world = new World({ x: 0, y: 0, z: 0 });
  const source = {
    blockSize: s,
    minBlockY: 0,
    blocks: registry.blocks,
    blockAt: (x: number, y: number, z: number) => (y <= floor.top(x, z) ? floor.block : 0),
    watch: () => () => undefined,
  };
  for (const desc of colliderDescsOf([patchOf(source, { min: [-16, 0, -80], max: [32, 40, 40] })])) {
    world.createCollider(desc);
  }
  world.step();
  return (x: number, z: number) =>
    40 - world.castRay(new Ray({ x, y: 40, z }, { x: 0, y: -1, z: 0 }), 80, true)!.timeOfImpact;
};

const unit = ([x, y, z]: Vec3): Vec3 => {
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
};

/** The normal of the least-squares plane through the ground under the car's wheel places. */
export const groundNormal = (game: DriveGame, ground: (x: number, z: number) => number): Vec3 => {
  const frame = buildFramePose(game.inventory.vehicles, s, game.id);
  const points = wheelSites(game).map(({ at }) => {
    const [x, , z] = applyPose(frame, at);
    return [x, ground(x, z), z] as const;
  });
  const mean = [0, 1, 2].map((axis) => points.reduce((sum, p) => sum + p[axis]!, 0) / points.length) as Vec3;
  let [xx, xz, zz, xy, zy] = [0, 0, 0, 0, 0];
  for (const [x, y, z] of points) {
    const [dx, dy, dz] = [x - mean[0], y - mean[1], z - mean[2]];
    [xx, xz, zz, xy, zy] = [xx + dx * dx, xz + dx * dz, zz + dz * dz, xy + dx * dy, zy + dz * dy];
  }
  const determinant = xx * zz - xz * xz;
  return unit([-(xy * zz - zy * xz) / determinant, 1, -(zy * xx - xy * xz) / determinant]);
};

/** Degrees between the car's own up and the ground's normal. */
export const lean = (game: DriveGame, ground: (x: number, z: number) => number): number => {
  const { rotation } = buildFramePose(game.inventory.vehicles, s, game.id);
  const up: Vec3 = [rotation[1], rotation[4], rotation[7]];
  const normal = groundNormal(game, ground);
  const cos = up[0] * normal[0] + up[1] * normal[1] + up[2] * normal[2];
  return (Math.acos(Math.min(1, cos)) * 180) / Math.PI;
};

/** Every corner of the parts `pick` names, in the world. */
export const corners = (game: DriveGame, pick: (fittingId: string) => boolean = () => true): Vec3[] =>
  projectBuild(game.inventory.registry, game.inventory.vehicles, s, game.id)
    .filter(({ fittingId }) => pick(fittingId))
    .flatMap(({ hulls }) => hulls.flatMap(({ vertices }) => [...vertices]));

/** How high the lowest corner stands above the ground; negative when it is in it. */
export const gap = (points: readonly Vec3[], ground: (x: number, z: number) => number): number =>
  Math.min(...points.map(([x, y, z]) => y - ground(x, z)));

export const carried = (game: DriveGame) => game.inventory.vehicles.carried(game.id);

export const speed = (game: DriveGame): number => {
  const view = game.session.drive.view(game.id);
  return view ? Math.hypot(view.velocity.x, view.velocity.z) : 0;
};

export const sit = (game: DriveGame): void => {
  if (game.session.seat.sit(game.id) !== 'seated') {
    throw new Error('The fixture could not seat the driver');
  }
  game.frames(2);
};

const driven = (game: DriveGame) => game.inventory.vehicles.driven(game.id);

/** `watch` is called after every step of the physics. */
export const startEngine = (game: DriveGame, watch: () => void = () => undefined): void => {
  // The key on a running engine switches it off.
  if (driven(game)?.powertrain?.running) {
    return;
  }
  const watched = (frames: number) => {
    for (let done = 0; done < frames; done++) {
      game.frame();
      watch();
    }
  };
  game.press('drive.starter');
  watched(120);
  game.release('drive.starter');
  watched(2);
};

/** Where the car is, by the middle of its corners. */
export const middle = (game: DriveGame): [number, number] => {
  const points = corners(game);
  return [
    points.reduce((sum, [x]) => sum + x, 0) / points.length,
    points.reduce((sum, [, , z]) => sum + z, 0) / points.length,
  ];
};

/** Full throttle in first until `metres` are behind the car or `seconds` are up; the distance and the top speed. */
export const driveFor = (
  game: DriveGame,
  { metres, seconds }: { metres: number; seconds: number },
): { distance: number; top: number; took: number } => {
  const from = middle(game);
  const distance = () => {
    const [x, z] = middle(game);
    return Math.hypot(x - from[0], z - from[1]);
  };
  if (driven(game)?.handbrake) {
    game.tap('drive.handbrake');
  }
  game.tap('drive.gear.1');
  game.press('drive.throttle');
  let [top, frames] = [0, 0];
  while (frames < seconds * 60 && distance() < metres) {
    game.frames(6);
    frames += 6;
    top = Math.max(top, speed(game));
  }
  game.release('drive.throttle');
  return { distance: distance(), top, took: frames / 60 };
};

export const stop = (game: DriveGame): void => {
  game.press('drive.brake');
  game.until(() => speed(game) < 0.05, 2400);
  // Parked: the lever on before the pedal comes up, so a slope does not take the car.
  game.tap('drive.handbrake');
  game.release('drive.brake');
  game.tap('drive.gear-neutral');
  game.frames(600);
};

export const getOut = (game: DriveGame): void => {
  const doorway = ownDoorway(game.session);
  if (game.session.seat.door(doorway) !== 'operating') {
    throw new Error('The fixture door did not open');
  }
  game.frames(180);
  const outcome = game.session.seat.leave(doorway);
  if (outcome !== 'left') {
    throw new Error(`The fixture driver did not get out: ${JSON.stringify(outcome)}`);
  }
};

/** The bounds the rule is held to, in metres and degrees. */
export const TOUCHING = 0.02;

export const LEVEL = 1;

const JUMP = 0.1;

const DRIVE = 20;

/** A car left on two wheels leans at least this much, and drives at least this far, or the case tests nothing. */
const LEANT = 1;

const LIMPED = 3;

export type Start = 'flat' | 'slope' | 'leaning';

/** The two wheels a car can still drive on, one at each end. */
export const KEPT = ['front_wheel_near', 'rear_wheel_far'];

/** The wheels and tracks still on the car, by what the fitted parts can do. */
const wheelsOn = ({ inventory, id }: CarGame) =>
  inventory.vehicles
    .get(id)!
    .fittings.filter(
      (fitting) =>
        inventory.registry.items
          .get(fitting.item.type)
          ?.vehicle?.capabilities.some((capability) => capability === 'wheel' || capability === 'track') === true,
    ).length;

export interface Stood {
  readonly game: CarGame;
  readonly ground: (x: number, z: number) => number;
  readonly figures: Record<string, number>;
  readonly ids: readonly string[];
  readonly wheels: ReturnType<typeof takeOff>;
  /** The places whose wheel lies where the car was before it was driven away. */
  readonly leftBehind?: ReadonlySet<string>;
}

/** A car as `start` leaves it, with the wheels already off that it took to get there. */
export const leftAs = (blueprint: string, start: Start, content: Registry = registry): Stood => {
  const floor = start === 'slope' ? SLOPE : FLAT;
  const game = carGame(blueprint, floor, undefined, content);
  const ground = surfaceOf(floor);
  const ids = wheelSites(game).map(({ id }) => id);
  const figures: Record<string, number> = {};
  if (start === 'flat') {
    return { game, ground, figures, ids, wheels: new Map() };
  }
  // Let down onto the ground by the physics, as a player leaves it.
  const wheels =
    start === 'leaning'
      ? takeOff(
          game,
          ids.filter((id) => !KEPT.includes(id)),
        )
      : new Map<string, Item>();
  sit(game);
  game.press('drive.brake');
  game.frames(120);
  game.release('drive.brake');
  if (start === 'leaning') {
    if (wheelsOn(game) !== 2) {
      throw new Error(`Fixture would drive on ${wheelsOn(game)} wheels, not two`);
    }
    startEngine(game);
    figures.droveLeaning = driveFor(game, { metres: LIMPED, seconds: 20 }).distance;
    stop(game);
    // Parked for good, so it is the starter that first wakes it once its wheels are back.
    game.press('drive.starter');
    game.frames(120);
    game.release('drive.starter');
    game.frames(600);
  } else {
    game.tap('drive.handbrake');
    game.frames(600);
  }
  game.until(() => carried(game)?.moving !== true, 1200);
  getOut(game);
  game.frames(240);
  figures.startLean = lean(game, ground);
  // The tools stayed where the drive began; these are set down clear of the car, away from its middle.
  const feet = game.inventory.dropFeet()![2] * scale.blockSize;
  game.layTools(feet < middle(game)[1] ? -2 : 2);
  return { game, ground, figures, ids, wheels, ...(start === 'leaning' && { leftBehind: new Set(wheels.keys()) }) };
};

/** From a car with its wheels off: measures it, puts them on, wakes it and drives it. */
export const finish = ({ game, ground, figures, ids, wheels, leftBehind }: Stood) => {
  const wheelIds = new Set(wheelSites(game).map(({ id }) => id));
  figures.wheelsLeft = wheelsOn(game);
  figures.bellyGap = gap(corners(game), ground);
  figures.bellyLean = lean(game, ground);
  // Back in the order opposite to the one they came off in: a track goes on over its wheels.
  putOn(game, ids.toReversed(), wheels, leftBehind);
  figures.tyreGap = gap(
    corners(game, (id) => wheelIds.has(id)),
    ground,
  );
  // The parts keep their places in the car's frame, so the frame's pose carries the corners. One to each cube of 10 cm.
  const frame = () => buildFramePose(game.inventory.vehicles, scale.blockSize, game.id);
  const intoCar = invertPose(frame());
  const points = [
    ...new Map(corners(game).map((point) => [point.map((value) => value.toFixed(1)).join(), point])).values(),
  ];
  const before = points.map(([x, y, z]) => y - ground(x, z));
  const inCar = points.map((point) => applyPose(intoCar, point));
  let [rise, woke] = [0, 0];
  const watch = () => {
    woke ||= Number(carried(game)?.moving === true);
    const pose = frame();
    inCar.forEach((point, at) => {
      const [x, y, z] = applyPose(pose, point);
      rise = Math.max(rise, y - ground(x, z) - before[at]!);
    });
  };
  sit(game);
  watch();
  startEngine(game, watch);
  for (let step = 0; step < 240; step++) {
    game.frame();
    watch();
  }
  figures.wokeRise = rise;
  figures.woke = woke;
  const drive = driveFor(game, { metres: DRIVE, seconds: 60 });
  figures.drove = drive.distance;
  stop(game);
  figures.parked = Number(carried(game)?.moving !== true);
  return figures;
};

/** The same car after a save and a load, with what came off it. */
export const reloaded = async (stood: Stood, blueprint: string): Promise<Stood> => {
  const game = carGame(blueprint, FLAT, { restore: await loaded(stood.game.capture()) });
  const piled = new Map(
    [...game.inventory.piles.values()].flatMap(({ items }) => items.map(({ item }) => [item.uid, item])),
  );
  const wheels = new Map([...stood.wheels].map(([id, item]) => [id, piled.get(item.uid)!]));
  return { ...stood, game, wheels };
};

/** The bounds the figures miss, by name. */
export const misses = (figures: Record<string, number>): string[] =>
  Object.entries({
    'leans and limps before the job':
      !('droveLeaning' in figures) || (figures.startLean! > LEANT && figures.droveLeaning! >= LIMPED),
    'every wheel off': figures.wheelsLeft === 0,
    'belly on the ground': Math.abs(figures.bellyGap!) <= TOUCHING,
    'lying along the ground': figures.bellyLean! <= LEVEL,
    'no tyre in the ground': figures.tyreGap! >= -TOUCHING,
    'wakes at all': figures.woke === 1,
    'no jump on waking': figures.wokeRise! <= JUMP,
    'drives away': figures.drove! >= DRIVE,
    parks: figures.parked === 1,
  }).flatMap(([name, met]) => (met ? [] : [name]));
