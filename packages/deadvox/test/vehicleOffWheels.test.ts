/**
 * A car without wheels lies on its belly, through the player's own jobs on the game's own physics
 * (`packages/deadvox/docs/vehicles.md`, "A car without wheels").
 */

import process from 'node:process';
import { actionText } from '@skelly/engine/input';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import type { Item } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import { CHUNK } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { beforeAll, describe, expect, it } from 'vitest';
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

const BLUEPRINTS = ['saloon', 'hatchback', 'classic_4x4', 'military_cargo_truck'];

const wheelsOf = (game: CarGame) => new Set(wheelSites(game).map(({ id }) => id));

/** Takes the wheels of a car off and puts them on, wakes it and drives it, measuring at each stand. */
const cycle = (blueprint: string, start: 'flat' | 'slope' | 'leaning') => {
  const floor = start === 'slope' ? SLOPE : FLAT;
  const game = carGame(blueprint, floor);
  const ground = surfaceOf(floor);
  const ids = wheelSites(game).map(({ id }) => id);
  const figures: Record<string, number> = {};
  if (start !== 'flat') {
    // Let down onto the ground by the physics, as a player leaves it; a leaning car has its rear wheels off.
    let wheels = new Map();
    if (start === 'leaning') {
      // The rear pair, so a front-driven car can still drive on the two it has left.
      wheels = takeOff(
        game,
        ids.filter((id) => id.startsWith('rear')),
      );
    }
    sit(game);
    game.press('drive.brake');
    game.frames(120);
    game.release('drive.brake');
    if (start === 'leaning') {
      startEngine(game);
      figures.droveLeaning = driveFor(game, { metres: 3, seconds: 20 }).distance;
      stop(game);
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
    const rest = ids.filter((id) => !wheels.has(id));
    for (const [id, item] of takeOff(game, rest)) {
      wheels.set(id, item);
    }
    return finish({ game, ground, figures, ids }, wheels);
  }
  return finish({ game, ground, figures, ids }, takeOff(game, ids));
};

interface Stood {
  readonly game: CarGame;
  readonly ground: (x: number, z: number) => number;
  readonly figures: Record<string, number>;
  readonly ids: readonly string[];
}

/** From a car with its wheels off: measures it, puts them on, wakes it and drives it. */
const finish = ({ game, ground, figures, ids }: Stood, wheels: ReturnType<typeof takeOff>) => {
  const wheelIds = wheelsOf(game);
  figures.wheelsLeft = game.inventory.vehicles.get(game.id)!.fittings.filter(({ id }) => wheelIds.has(id)).length;
  figures.bellyGap = gap(corners(game), ground);
  figures.bellyLean = lean(game, ground);
  putOn(game, ids, wheels);
  figures.tyreGap = gap(
    corners(game, (id) => wheelIds.has(id)),
    ground,
  );
  const before = corners(game).map(([x, y, z]) => y - ground(x, z));
  sit(game);
  startEngine(game);
  let rise = 0;
  for (let step = 0; step < 40; step++) {
    game.frames(6);
    corners(game).forEach(([x, y, z], at) => {
      rise = Math.max(rise, y - ground(x, z) - before[at]!);
    });
  }
  figures.wokeRise = rise;
  const driven = driveFor(game, { metres: DRIVE, seconds: 60 });
  figures.drove = driven.distance;
  stop(game);
  figures.parked = Number(carried(game)?.moving !== true);
  return figures;
};

/** The bounds the figures miss, by name. */
const misses = (figures: Record<string, number>): string[] =>
  Object.entries({
    'every wheel off': figures.wheelsLeft === 0,
    'belly on the ground': Math.abs(figures.bellyGap!) <= TOUCHING,
    'lying along the ground': figures.bellyLean! <= LEVEL,
    'no tyre in the ground': figures.tyreGap! >= -TOUCHING,
    'no jump on waking': figures.wokeRise! <= JUMP,
    'drives away': figures.drove! >= DRIVE,
    parks: figures.parked === 1,
  }).flatMap(([name, met]) => (met ? [] : [name]));

describe('taking a car off its wheels and putting it back', () => {
  it('lays it on its belly, raises it, and it wakes still and drives', () => {
    expect(misses(cycle('hatchback', 'flat'))).toEqual([]);
  });
});

const spawn: [number, number, number] = [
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
  const runtime = createRuntime(undefined, false, undefined, { spawn });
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

/** The cells over and under the middle of the car. */
const places = ({ inventory, id }: Stage) => {
  const points = corners({ inventory, id } as CarGame);
  const range = (axis: number) => points.map((point) => point[axis]!);
  const middleOf = (axis: number) => (Math.min(...range(axis)) + Math.max(...range(axis))) / 2;
  const [x, z] = [Math.floor(middleOf(0) / scale.blockSize), Math.floor(middleOf(2) / scale.blockSize)];
  const roof = Math.max(...range(1));
  return {
    // Where a thing dropped by somebody standing on the roof lies.
    on: [x, Math.floor(roof / scale.blockSize), z] as [number, number, number],
    under: [x, FLOOR_ROW + 1, z] as [number, number, number],
    /** Under the car's near side, in reach of somebody beside it. */
    underSide: [Math.floor(spawn[0]), FLOOR_ROW + 1, Math.floor(Math.min(...range(2)) / scale.blockSize)] as [
      number,
      number,
      number,
    ],
    // Into the near side, at the end the tools lie by.
    against: [spawn[0] - 1, FLOOR_ROW + 1.001, Math.min(...range(2)) / scale.blockSize + 0.3] as [
      number,
      number,
      number,
    ],
  };
};

/** What a refusal must leave as it was: where the car is, what it has fitted and what lies about. */
const state = ({ inventory, id }: Stage) =>
  JSON.stringify([
    inventory.vehicles.carried(id),
    inventory.vehicles.get(id)!.fittings.map(({ item }) => item.uid),
    [...inventory.piles.values()],
  ]);

const begin = (stage: Stage, fittingId = LAST, spare?: Item) =>
  stage.runtime.sim.actions.beginCraft(planFor(stage, fittingId, spare));
/** Runs a share of the job's remaining time; the whole of it ends the job. */
const work = ({ runtime, inventory, id }: Stage, share: number) => {
  const { duration, elapsed } = inventory.vehicles.get(id)!.work!.work!;
  runtime.sim.scheduler.advance(((duration - elapsed) * share) / runtime.sim.clock.ratio + (share === 1 ? 1 : 0));
};
const belly = ({ inventory, id }: Stage) =>
  Math.min(...corners({ inventory, id } as CarGame).map(([, y]) => y)) - floorTop;

const put = ({ inventory }: Stage, pos: [number, number, number]) => {
  const thing = inventory.create('wrench');
  if (!inventory.add(thing, { kind: 'pile', pos })) {
    throw new Error('Fixture thing did not fit');
  }
  return thing;
};

const BLOCKERS: readonly [string, string, (stage: Stage) => void][] = [
  [
    'something lies on it',
    coreMessage(registry, 'carClearFirst'),
    (stage) => {
      put(stage, places(stage).on);
    },
  ],
  [
    'something lies under it',
    coreMessage(registry, 'carClearFirst'),
    (stage) => {
      put(stage, places(stage).under);
    },
  ],
  [
    'somebody stands against it',
    inTheWay.player,
    (stage) => {
      stage.runtime.session.body.pos = places(stage).against;
    },
  ],
  [
    'something solid stands in the space it comes down through',
    inTheWay.other,
    (stage) => {
      const [x, y, z] = places(stage).under;
      stage.runtime.world.setBlock(x, y, z, blockId('planks'));
      stage.runtime.world.setBlock(x, y + 1, z, blockId('planks'));
    },
  ],
  [
    'its ground is gone',
    coreMessage(registry, 'carGroundWontHold'),
    (stage) => {
      const [x, , z] = places(stage).under;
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

  it.each(BLOCKERS)('is refused at the end when %s by then, and nothing changes', (_name, reason, block) => {
    const stage = oneWheelLeft();
    expect(begin(stage)).toBeUndefined();
    work(stage, 0.5);
    block(stage);
    const before = state(stage);
    work(stage, 1);
    expect(stage.runtime.sim.compression.interruption).toBe(reason);
    expect(state(stage)).toBe(before);
    expect(stage.inventory.vehicles.get(stage.id)!.work).toBeDefined();
  });

  it('pauses at the end with its wheel on when something came to lie under it, and comes down once that is gone', () => {
    const stage = oneWheelLeft();
    const { inventory, id, runtime } = stage;
    expect(begin(stage)).toBeUndefined();
    work(stage, 0.5);
    const thing = put(stage, places(stage).underSide);
    const before = state(stage);
    work(stage, 1);
    expect(state(stage)).toBe(before);
    expect(runtime.sim.actions.job?.stopped ?? true).toBe(true);

    // Out from under the car, and not onto the feet, where the wheel is to land.
    const [x, y, z] = inventory.dropFeet()!;
    expect(inventory.move(thing, { kind: 'pile', pos: [x - 1, y, z] }).ok).toBe(true);
    const job = inventory.vehicles.get(id)!.work!;
    expect(runtime.session.crafting.act(job.uid, 'continue')).toBeUndefined();
    work(stage, 1);
    expect(inventory.vehicles.get(id)!.work).toBeUndefined();
    expect(belly(stage)).toBeCloseTo(0, 3);
  });

  it('takes no wheel, and does not rise, while something lies on it', () => {
    const stage = oneWheelLeft();
    const { inventory, id } = stage;
    const wheel = inventory.vehicles.get(id)!.fittings.find((fitting) => fitting.id === LAST)!.item;
    expect(begin(stage)).toBeUndefined();
    work(stage, 1);
    put(stage, places(stage).on);
    const before = state(stage);
    expect(begin(stage, LAST, wheel)).toBe(coreMessage(registry, 'carClearFirst'));
    expect(state(stage)).toBe(before);
  });

  it('lays the wheel it came off where it can be picked up', () => {
    const stage = oneWheelLeft();
    const { inventory, id } = stage;
    const wheel = inventory.vehicles.get(id)!.fittings.find((fitting) => fitting.id === LAST)!.item;
    expect(begin(stage)).toBeUndefined();
    work(stage, 1);
    expect(inventory.move(wheel, { kind: 'hand', side: 'right' }).ok).toBe(true);
  });
});

describe('a save of a car coming off its wheels', () => {
  const load = async (stage: Stage): Promise<Stage> => {
    const { snapshot } = await decodeSave(await encodeFixture(capture(stage.runtime)), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    const runtime = createRuntime(snapshot, false, undefined, {});
    placeFloor(runtime);
    return { runtime, inventory: runtime.inventory, id: stage.id };
  };

  it('goes on from a paused job to the same place as an unbroken one, and from the car lying', async () => {
    const whole = oneWheelLeft();
    expect(begin(whole)).toBeUndefined();
    work(whole, 0.5);
    whole.runtime.sim.actions.stop();
    const paused = await load(whole);

    for (const stage of [whole, paused]) {
      const job = stage.inventory.vehicles.get(stage.id)!.work!;
      expect(stage.runtime.session.crafting.act(job.uid, 'continue')).toBeUndefined();
      work(stage, 1);
    }
    expect(belly(whole)).toBeCloseTo(0, 3);
    expect(paused.inventory.vehicles.carried(paused.id)).toEqual(whole.inventory.vehicles.carried(whole.id));

    const lying = await load(whole);
    expect(lying.inventory.vehicles.carried(lying.id)).toEqual(whole.inventory.vehicles.carried(whole.id));
  });
});

sweepGroup('every car off its wheels and back, on the flat, on a slope and left leaning', () => {
  it.each(
    BLUEPRINTS.flatMap((blueprint) => (['flat', 'slope', 'leaning'] as const).map((start) => [blueprint, start])),
  )('holds for %s from %s', (blueprint, start) => {
    const figures = cycle(blueprint as string, start as 'flat' | 'slope' | 'leaning');
    process.stdout.write(`figures ${blueprint} ${start} ${JSON.stringify(figures)}\n`);
    expect(misses(figures)).toEqual([]);
  });
});
