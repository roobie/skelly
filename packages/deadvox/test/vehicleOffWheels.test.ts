/**
 * A car without wheels lies on its belly, through the player's own jobs on the game's own physics
 * (`packages/deadvox/docs/vehicles.md`, "A car without wheels").
 */

import process from 'node:process';
import { actionText } from '@skelly/engine/input';
import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { coreMessage, refusalText } from '@skelly/engine/internal/core/coreText.ts';
import { dropTarget } from '@skelly/engine/internal/core/options.ts';
import { bodyOverlapsPieces } from '@skelly/engine/internal/core/physics.ts';
import { applyPose, invertPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import { buildFramePose, projectBuild } from '@skelly/engine/internal/core/vehicleProjection.ts';
import type { Item } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { CHUNK, type Vec3 } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { beforeAll, describe, expect, it } from 'vitest';
import { fixtureTerrain } from './fixtures/terrain.ts';
import {
  blockId,
  capture,
  createRuntime,
  encodeFixture,
  fixtureActorColumn,
  formatVersion,
  type Runtime,
  scale,
} from './snapshotTestSupport.ts';
import { sweepGroup } from './sweeps.ts';
import { registry } from './vehicleDriveReplaySupport.ts';
import {
  type CarGame,
  carGame,
  carried,
  corners,
  driveFor,
  FLAT,
  gap,
  getOut,
  lean,
  middle,
  planFor,
  putOn,
  SLOPE,
  sit,
  startEngine,
  stop,
  surfaceOf,
  takeOff,
  wheelSites,
} from './vehicleOffWheelsSupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';

beforeAll(async () => void (await loadSolver()));

/** The bounds the rule is held to, in metres and degrees. */
const TOUCHING = 0.02;
const LEVEL = 1;
const JUMP = 0.1;
const DRIVE = 20;
/** A car left on two wheels leans at least this much, and drives at least this far, or the case tests nothing. */
const LEANT = 1;
const LIMPED = 3;

const BLUEPRINTS = ['saloon', 'hatchback', 'classic_4x4', 'military_cargo_truck'];
/** The two wheels a car can still drive on, one at each end. */
const KEPT = ['front_wheel_near', 'rear_wheel_far'];

const loaded = async (snapshot: SaveSnapshot): Promise<SaveSnapshot> =>
  (
    await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    })
  ).snapshot as SaveSnapshot;

/** The wheels still on the car, by what the fitted parts can do. */
const wheelsOn = ({ inventory, id }: CarGame) =>
  inventory.vehicles.get(id)!.fittings.filter(
    // The spare on a rack is a wheel no car stands on.
    (fitting) =>
      fitting.id !== 'spare_wheel' &&
      registry.items.get(fitting.item.type)?.vehicle?.capabilities?.includes('wheel') === true,
  ).length;

interface Stood {
  readonly game: CarGame;
  readonly ground: (x: number, z: number) => number;
  readonly figures: Record<string, number>;
  readonly ids: readonly string[];
  readonly wheels: ReturnType<typeof takeOff>;
}

/** A car as `start` leaves it, with the wheels already off that it took to get there. */
const leftAs = (blueprint: string, start: 'flat' | 'slope' | 'leaning'): Stood => {
  const floor = start === 'slope' ? SLOPE : FLAT;
  const game = carGame(blueprint, floor);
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
  return { game, ground, figures, ids, wheels };
};

/** Takes the rest of the wheels off. */
const stripped = (blueprint: string, start: 'flat' | 'slope' | 'leaning'): Stood => {
  const stood = leftAs(blueprint, start);
  const rest = stood.ids.filter((id) => !stood.wheels.has(id));
  return { ...stood, wheels: new Map([...stood.wheels, ...takeOff(stood.game, rest)]) };
};

/**
 * Stands an actor against a side of the car, clear of it, where the job `plan` would bring the car into them. The
 * refusal it gets there, or undefined where no such place is.
 */
const beside = (game: CarGame, plan: ReturnType<typeof planFor>) => {
  const { actors, sim } = game.session;
  const actor = actors.add(game.inventory.registry.actors.get('shambler')!, [0, 200, 0]);
  const { body } = actors.store.get(actor)!;
  const points = corners(game);
  const [xs, zs] = [0, 2].map((axis) => points.map((point) => point[axis]! / scale.blockSize));
  const pieces = projectBuild(game.inventory.registry, game.inventory.vehicles, scale.blockSize, game.id).flatMap(
    ({ hulls }) => hulls,
  );
  const inside = (x: number, z: number) => {
    body.pos = [x, game.session.body.pos[1], z];
    return bodyOverlapsPieces(body, pieces, scale.blockSize);
  };
  const sides = [
    [Math.min(...zs!) - 1, 0.02],
    [Math.max(...zs!) + 1, -0.02],
  ] as const;
  for (let x = Math.min(...xs!); x <= Math.max(...xs!); x += 0.5) {
    for (const [from, inward] of sides) {
      let z = from;
      for (let steps = 0; steps < 100 && !inside(x, z + inward); steps++) {
        z += inward;
      }
      // As close as they can stand without being in it.
      const refusal = inside(x, z) ? undefined : sim.actions.craft!.admit(plan);
      if (refusal !== undefined) {
        return refusalText(refusal);
      }
    }
  }
  return 'No such place';
};

/** From a car with its wheels off: measures it, puts them on, wakes it and drives it. */
const finish = ({ game, ground, figures, ids, wheels }: Stood) => {
  const wheelIds = new Set(wheelSites(game).map(({ id }) => id));
  figures.wheelsLeft = wheelsOn(game);
  figures.bellyGap = gap(corners(game), ground);
  figures.bellyLean = lean(game, ground);
  putOn(game, ids, wheels);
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
  const driven = driveFor(game, { metres: DRIVE, seconds: 60 });
  figures.drove = driven.distance;
  stop(game);
  figures.parked = Number(carried(game)?.moving !== true);
  return figures;
};

/** The same car after a save and a load, with what came off it. */
const reloaded = async (stood: Stood, blueprint: string): Promise<Stood> => {
  const game = carGame(blueprint, FLAT, await loaded(stood.game.capture()));
  const piled = new Map(
    [...game.inventory.piles.values()].flatMap(({ items }) => items.map(({ item }) => [item.uid, item])),
  );
  // A wheel left out of reach behind a drive has no pile here: `putOn` takes a new one of its kind.
  const wheels = new Map([...stood.wheels].map(([id, item]) => [id, piled.get(item.uid) ?? item]));
  return { ...stood, game, wheels };
};

/** The bounds the figures miss, by name. */
const misses = (figures: Record<string, number>): string[] =>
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

describe('taking a car off its wheels and putting it back', () => {
  it('lays it on its belly, and once loaded from a save raises it, wakes it still and drives', async () => {
    const stood = await reloaded(stripped('hatchback', 'flat'), 'hatchback');
    expect(misses(finish(stood))).toEqual([]);
  });
});

const spawn: Vec3 = [
  fixtureActorColumn[0] * CHUNK + 8.5,
  (scale.maxCy - 1) * CHUNK + 1.0001,
  fixtureActorColumn[1] * CHUNK + 8.5,
];
/** The row of cells the floor fills, and the height of its surface in metres. */
const FLOOR_ROW = Math.floor(spawn[1]) - 1;
const floorTop = (FLOOR_ROW + 1) * scale.blockSize;
const LAST = 'rear_wheel_near';
const { inTheWay } = actionText(registry).vehicleParts;

const placeFloor = (runtime: Runtime) => {
  for (let dx = -8; dx <= 14; dx++) {
    for (let dz = -8; dz <= 12; dz++) {
      runtime.world.setBlock(Math.floor(spawn[0]) + dx, FLOOR_ROW, Math.floor(spawn[2]) + dz, blockId('planks'));
    }
  }
};

/** A hatchback on its last wheel beside the player, with the tools at the feet and empty hands. */
const oneWheelLeft = () => {
  const runtime = createRuntime(undefined, false, undefined, {
    spawn,
    // As in play: what rested on the cells a car leaves is judged.
    terrainDestruction: (world) => ({
      terrain: new CanonicalTerrain(world, fixtureTerrain({ scale })),
      source: { furnitureIn: () => [], lootPointsIn: () => [], supplySourcesIn: () => [], actorsIn: () => [] },
    }),
  });
  placeFloor(runtime);
  const { inventory } = runtime;
  const feet = () => ({ kind: 'pile' as const, pos: inventory.dropFeet()! });
  for (const held of [inventory.hands.left, inventory.hands.right]) {
    if (held && !inventory.move(held, feet()).ok) {
      throw new Error('Fixture hand did not empty');
    }
  }
  // Beside the feet, which stay free for the wheel.
  const [x, y, z] = inventory.dropFeet()!;
  for (const tool of ['scissor_jack', 'wrench']) {
    if (!inventory.add(inventory.create(tool), { kind: 'pile', pos: [x - 1, y, z] })) {
      throw new Error(`Fixture ${tool} did not fit`);
    }
  }
  const id = inventory.registerVehicle(
    { blueprint: 'hatchback', placementKey: 'off.wheels', origin: [spawn[0] + 1, spawn[1], spawn[2] + 3], facing: 'n' },
    ['front_wheel_near', 'front_wheel_far', 'rear_wheel_far'],
  );
  return { runtime, inventory, id };
};
type Stage = ReturnType<typeof oneWheelLeft>;

const boundsOf = ({ inventory, id }: Stage) => {
  const points = corners({ inventory, id } as CarGame);
  return [0, 1, 2].map((axis) => {
    const along = points.map((point) => point[axis]!);
    return { min: Math.min(...along), max: Math.max(...along) };
  }) as [{ min: number; max: number }, { min: number; max: number }, { min: number; max: number }];
};
/** The cell under the middle of the car. */
const under = (stage: Stage): Vec3 => {
  const [x, , z] = boundsOf(stage);
  return [
    Math.floor((x.min + x.max) / 2 / scale.blockSize),
    FLOOR_ROW + 1,
    Math.floor((z.min + z.max) / 2 / scale.blockSize),
  ];
};
/** Stands the player on the middle of the roof. */
const climb = (stage: Stage) => {
  const [x, , z] = boundsOf(stage);
  const [middleX, middleZ] = [(x.min + x.max) / 2, (z.min + z.max) / 2];
  const reach = stage.runtime.session.body.halfWidth * scale.blockSize;
  const roof = corners({ inventory: stage.inventory, id: stage.id } as CarGame)
    .filter(([across, , along]) => Math.abs(across - middleX) < reach && Math.abs(along - middleZ) < reach)
    .reduce((top, [, up]) => Math.max(top, up), 0);
  stage.runtime.session.body.pos = [
    middleX / scale.blockSize,
    roof / scale.blockSize + 0.001,
    middleZ / scale.blockSize,
  ];
};

/** The tools go on the player's back, where they are in reach wherever the player is. */
const shoulderTools = ({ inventory }: Stage) => {
  const pack = inventory.create('school_backpack');
  if (!inventory.add(pack, { kind: 'worn' })) {
    throw new Error('Fixture pack was not worn');
  }
  for (const type of ['scissor_jack', 'wrench']) {
    const tool = [...inventory.piles.values()].flatMap(({ items }) => items).find(({ item }) => item.type === type)!;
    if (!inventory.move(tool.item, { kind: 'pocket', owner: pack, pocket: 0 }).ok) {
      throw new Error(`Fixture ${type} did not fit the pack`);
    }
  }
};

const put = ({ inventory }: Stage, pos: Vec3) => {
  const thing = inventory.create('wrench');
  if (!inventory.add(thing, { kind: 'pile', pos })) {
    throw new Error('Fixture thing did not fit');
  }
  return thing;
};

/** The player climbs onto the car, lets a thing drop as the game's own menu does, and climbs off. */
const dropFromRoof = (stage: Stage) => {
  const { runtime, inventory } = stage;
  const from = [...runtime.session.body.pos] as Vec3;
  const thing = inventory.create('wrench');
  if (!inventory.add(thing, { kind: 'hand', side: 'right' })) {
    throw new Error('Fixture thing did not fit the hand');
  }
  climb(stage);
  const { target } = dropTarget(inventory, thing, inventory.dropFeet()!);
  const dropped = inventory.move(thing, target).ok;
  const pile = [...inventory.piles.values()].find(({ items }) => items.some(({ item }) => item === thing));
  // It lies up on the car, not on the floor beside it.
  if (!(dropped && pile && pile.pos[1] > FLOOR_ROW + 1)) {
    throw new Error('Fixture thing did not land on the roof');
  }
  runtime.session.body.pos = from;
  return thing;
};

const begin = (stage: Stage, fittingId = LAST, spare?: Item) =>
  stage.runtime.sim.actions.beginCraft(planFor(stage, fittingId, spare));
const jobOf = ({ inventory, id }: Stage) => inventory.vehicles.get(id)!.work!;
/** Runs a share of the job's remaining time; the whole of it ends the job. */
const work = (stage: Stage, share: number) => {
  const { duration, elapsed } = jobOf(stage).work!;
  stage.runtime.sim.scheduler.advance(
    ((duration - elapsed) * share) / stage.runtime.sim.clock.ratio + (share === 1 ? 1 : 0),
  );
};
const belly = ({ inventory, id }: Stage) =>
  Math.min(...corners({ inventory, id } as CarGame).map(([, y]) => y)) - floorTop;

/** What a refusal must leave as it was: the car, its parts, what lies about, the hands and what the job holds. */
const state = ({ inventory, id }: Stage) => {
  const vehicle = inventory.vehicles.get(id)!;
  return JSON.stringify([
    inventory.vehicles.carried(id),
    vehicle.fittings.map(({ item }) => item.uid),
    [...inventory.piles.values()],
    [inventory.hands.left?.uid, inventory.hands.right?.uid],
    vehicle.work && { uid: vehicle.work.uid, work: { ...vehicle.work.work, elapsed: undefined, stopped: undefined } },
  ]);
};

/** A hatchback lying on its belly, with the wheel that came off it. */
const lyingStage = () => {
  const stage = oneWheelLeft();
  const wheel = stage.inventory.vehicles.get(stage.id)!.fittings.find((fitting) => fitting.id === LAST)!.item;
  const refusal = begin(stage);
  if (refusal !== undefined) {
    throw new Error(`Fixture wheel stayed on: ${refusalText(refusal)}`);
  }
  work(stage, 1);
  return { stage, wheel };
};

const BLOCKERS: readonly [string, string, (stage: Stage) => void][] = [
  ['a thing was dropped on it from the roof', coreMessage(registry, 'carClearFirst'), (stage) => dropFromRoof(stage)],
  [
    'a thing has come down on it from above',
    coreMessage(registry, 'carClearFirst'),
    (stage) => {
      const [x, , z] = under(stage);
      // Where the game lays what falls there: on the first free cell above the car.
      put(stage, stage.inventory.landing([x, FLOOR_ROW + 8, z])!);
    },
  ],
  ['something lies under it', coreMessage(registry, 'carClearFirst'), (stage) => put(stage, under(stage))],
  [
    'the player stands on it',
    inTheWay.player,
    (stage) => {
      shoulderTools(stage);
      climb(stage);
    },
  ],
  [
    'its ground has been dug away',
    coreMessage(registry, 'carGroundWontHold'),
    (stage) => {
      const [x, , z] = under(stage);
      for (let dx = -6; dx <= 6; dx++) {
        for (let dz = 1; dz <= 8; dz++) {
          stage.runtime.world.setBlock(x + dx, FLOOR_ROW, z + dz, 0);
        }
      }
    },
  ],
];

describe('a car that may not come down', () => {
  it.each(BLOCKERS)('is refused at the start when %s, and nothing changes', (_name, reason, block) => {
    const stage = oneWheelLeft();
    block(stage);
    const before = state(stage);
    expect(begin(stage)).toBe(reason);
    expect(state(stage)).toBe(before);
  });

  it.each(BLOCKERS)('is refused at the end when %s by then, keeping the job', (_name, reason, block) => {
    const stage = oneWheelLeft();
    expect(begin(stage)).toBeUndefined();
    work(stage, 0.5);
    block(stage);
    const before = state(stage);
    work(stage, 1);
    expect(stage.runtime.sim.compression.interruption).toBe(reason);
    expect(state(stage)).toBe(before);
    const { elapsed, duration } = jobOf(stage).work!;
    expect(elapsed).toBe(duration);
  });

  it('does not turn a side down onto somebody standing beside it', () => {
    const { game } = leftAs('hatchback', 'leaning');
    takeOff(game, [KEPT[0]!]);
    const last = planFor(game, KEPT[1]!);
    expect(game.session.sim.actions.craft!.admit(last)).toBeUndefined();
    expect(beside(game, last)).toBe(inTheWay.other);
  });

  it('is not raised at the end of a fit with a thing on it, and keeps the spare in the job', () => {
    const { stage, wheel } = lyingStage();
    expect(begin(stage, LAST, wheel)).toBeUndefined();
    work(stage, 0.5);
    dropFromRoof(stage);
    const before = state(stage);
    work(stage, 1);
    expect(stage.runtime.sim.compression.interruption).toBe(coreMessage(registry, 'carClearFirst'));
    expect(state(stage)).toBe(before);
    expect(jobOf(stage).work!.elapsed).toBe(jobOf(stage).work!.duration);
    expect(belly(stage)).toBeCloseTo(0, 3);
  });
});

describe('a job on a car that was paused', () => {
  /** Stopped halfway, as the player leaves it; a job that did not start has no work to share out. */
  const paused = () => {
    const stage = oneWheelLeft();
    begin(stage);
    work(stage, 0.5);
    stage.runtime.sim.actions.stop();
    return stage;
  };
  const resume = (stage: Stage) => stage.runtime.session.crafting.act(jobOf(stage).uid, 'continue');
  /** What the screen shows, what Continue answers, and what is left of the job after it. */
  const tried = (stage: Stage) => ({
    preview: stage.runtime.session.crafting.previewVehicleWork(stage.id)?.refusal,
    answer: resume(stage),
    left: state(stage),
    elapsed: jobOf(stage).work!.elapsed,
  });
  /** As `tried` finds a job turned away for `reason`: nothing of it spent. */
  const turnedAway = (stage: Stage, reason: string) => ({
    preview: reason,
    answer: reason,
    left: state(stage),
    elapsed: jobOf(stage).work!.elapsed,
  });

  it('is not resumed while something lies under the car, and finishes once that is gone', () => {
    const stage = paused();
    const [x, , z] = under(stage);
    const thing = put(stage, [x, FLOOR_ROW + 1, Math.floor(boundsOf(stage)[2].min / scale.blockSize)]);
    const kept = turnedAway(stage, coreMessage(registry, 'carClearFirst'));
    expect(tried(stage)).toEqual(kept);

    const feet = stage.inventory.dropFeet()!;
    // Out from under the car, and not onto the feet, where the wheel is to land.
    expect(stage.inventory.move(thing, { kind: 'pile', pos: [feet[0] - 1, feet[1], feet[2]] }).ok).toBe(true);
    expect([x, z]).not.toEqual([feet[0], feet[2]]);
    expect(resume(stage)).toBeUndefined();
    work(stage, 1);
    expect(stage.inventory.vehicles.get(stage.id)!.work).toBeUndefined();
    expect(belly(stage)).toBeCloseTo(0, 3);
  });

  it('is not resumed by somebody sitting in the car, who has the tools on their back', () => {
    const stage = paused();
    shoulderTools(stage);
    expect(stage.runtime.session.seat.sit(stage.id)).toBe('seated');
    const kept = turnedAway(stage, inTheWay.player);
    expect(tried(stage)).toEqual(kept);
  });

  it('goes on after a save to the same place as one never saved', async () => {
    const whole = paused();
    const { snapshot } = await decodeSave(await encodeFixture(capture(whole.runtime)), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    const runtime = createRuntime(snapshot, false, undefined, {});
    placeFloor(runtime);
    const again = { runtime, inventory: runtime.inventory, id: whole.id };
    for (const stage of [whole, again]) {
      expect(resume(stage)).toBeUndefined();
      work(stage, 1);
    }
    expect(belly(whole)).toBeCloseTo(0, 3);
    expect(again.inventory.vehicles.carried(again.id)).toEqual(whole.inventory.vehicles.carried(whole.id));
  });
});

describe('the wheel that comes off the last hub', () => {
  it('lands where it can be picked up, the pile at the feet being full', () => {
    const stage = oneWheelLeft();
    const { inventory, id } = stage;
    const wheel = inventory.vehicles.get(id)!.fittings.find((fitting) => fitting.id === LAST)!.item;
    const feet = inventory.dropFeet()!;
    while (inventory.add(inventory.create('scissor_jack'), { kind: 'pile', pos: feet })) {
      // Fills the pile.
    }
    expect(begin(stage)).toBeUndefined();
    work(stage, 1);
    expect(inventory.vehicles.get(id)!.work).toBeUndefined();
    expect(inventory.move(wheel, { kind: 'hand', side: 'right' }).ok).toBe(true);
  });
});

sweepGroup('every car off its wheels and back, on the flat, on a slope and left leaning', () => {
  it.each(
    BLUEPRINTS.flatMap((blueprint) => (['flat', 'slope', 'leaning'] as const).map((start) => [blueprint, start])),
  )('holds for %s from %s', (blueprint, start) => {
    const figures = finish(stripped(blueprint as string, start as 'flat' | 'slope' | 'leaning'));
    process.stdout.write(`figures ${blueprint} ${start} ${JSON.stringify(figures)}\n`);
    expect(misses(figures)).toEqual([]);
  });
});
