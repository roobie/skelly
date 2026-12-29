/**
 * A car without wheels lies on its belly, through the player's own jobs on the game's own physics
 * (`packages/deadvox/docs/vehicles.md`, "A car without wheels").
 */

import process from 'node:process';
import type { Registry } from '@skelly/engine/content';
import { actionText } from '@skelly/engine/input';
import { compareCodeUnits } from '@skelly/engine/internal/core/codeUnitOrder.ts';
import { coreMessage, refusalText } from '@skelly/engine/internal/core/coreText.ts';
import { dropSpots } from '@skelly/engine/internal/core/inventory.ts';
import { dropTarget } from '@skelly/engine/internal/core/options.ts';
import { bodyOverlapsPieces } from '@skelly/engine/internal/core/physics.ts';
import { VehicleOccupancy } from '@skelly/engine/internal/core/vehicleOccupancy.ts';
import { applyPose, invertPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import {
  blockingBoxes,
  buildFramePose,
  cellsOfBox,
  projectBuild,
} from '@skelly/engine/internal/core/vehicleProjection.ts';
import type { Item } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import { vehicleSiteName } from '@skelly/engine/vehicles';
import type { Vec3 } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { beforeAll, describe, expect, it } from 'vitest';
import { capture, createRuntime, encodeFixture, formatVersion, scale } from './snapshotTestSupport.ts';
import { sweepGroup } from './sweeps.ts';
import { registry } from './vehicleDriveReplaySupport.ts';
import { fleet } from './vehicleFleetSupport.ts';
import {
  boundsOf,
  FLOOR_ROW,
  floorTop,
  jobOf,
  LAST,
  oneWheelLeft,
  onRoof,
  parkedHatchback,
  placeFloor,
  type Stage,
  terrainDestruction,
} from './vehicleLyingSupport.ts';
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
  loaded,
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

/** A car, a van-sized one, a 4×4 and a truck for the harder ground; the flat is the whole fleet's. */
const BLUEPRINTS = ['saloon', 'hatchback', 'classic_4x4', 'military_cargo_truck'];
type Start = 'flat' | 'slope' | 'leaning';
const builds = fleet();
const trackRaised = (content: Registry): Registry => ({
  ...content,
  vehiclePartKinds: new Map(
    [...content.vehiclePartKinds].map(([id, row]) => [
      id,
      id === 'track' ? { ...row, handKilograms: Number.MAX_SAFE_INTEGER } : row,
    ]),
  ),
});
/** The two wheels a car can still drive on, one at each end. */
const KEPT = ['front_wheel_near', 'rear_wheel_far'];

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

interface Stood {
  readonly game: CarGame;
  readonly ground: (x: number, z: number) => number;
  readonly figures: Record<string, number>;
  readonly ids: readonly string[];
  readonly wheels: ReturnType<typeof takeOff>;
  /** The places whose wheel lies where the car was before it was driven away. */
  readonly leftBehind?: ReadonlySet<string>;
}

/** A car as `start` leaves it, with the wheels already off that it took to get there. */
const leftAs = (blueprint: string, start: Start, content: Registry = registry): Stood => {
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

/** Takes the rest of the wheels off. */
const stripped = (blueprint: string, start: Start, content: Registry = registry): Stood => {
  const stood = leftAs(blueprint, start, content);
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
  const at = (x: number, z: number): Vec3 => [x, game.session.body.pos[1], z];
  const inside = (x: number, z: number) => bodyOverlapsPieces({ ...body, pos: at(x, z) }, pieces, scale.blockSize);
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
      if (inside(x, z)) {
        continue;
      }
      // As close as they can stand without being in it.
      body.pos = at(x, z);
      const refusal = sim.actions.craft!.admit(plan);
      if (refusal !== undefined) {
        return refusalText(refusal);
      }
    }
  }
  return 'No such place';
};

/** From a car with its wheels off: measures it, puts them on, wakes it and drives it. */
const finish = ({ game, ground, figures, ids, wheels, leftBehind }: Stood) => {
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
  const driven = driveFor(game, { metres: DRIVE, seconds: 60 });
  figures.drove = driven.distance;
  stop(game);
  figures.parked = Number(carried(game)?.moving !== true);
  return figures;
};

/** The same car after a save and a load, with what came off it. */
const reloaded = async (stood: Stood, blueprint: string): Promise<Stood> => {
  const game = carGame(blueprint, FLAT, { restore: await loaded(stood.game.capture()) });
  const piled = new Map(
    [...game.inventory.piles.values()].flatMap(({ items }) => items.map(({ item }) => [item.uid, item])),
  );
  const wheels = new Map([...stood.wheels].map(([id, item]) => [id, piled.get(item.uid)!]));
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

  it('lies on its belly short of a strut and an axle, stays so through a save and goes together again', async () => {
    const stood = leftAs('saloon', 'flat');
    const wheels = takeOff(stood.game, stood.ids);
    const parts = [
      'front_wheel_brake_disc_near',
      'front_wheel_caliper_near',
      'front_strut_near',
      'rear_wheel_brake_disc_near',
      'rear_wheel_brake_disc_far',
      'rear_wheel_caliper_near',
      'rear_wheel_caliper_far',
      'rear_axle',
    ];
    const taken = takeOff(stood.game, parts);
    const later = await reloaded({ ...stood, wheels: new Map([...wheels, ...taken]) }, 'saloon');
    later.game.until(() => later.game.inventory.vehicles.stands(later.game.id), 1200);
    expect(Math.abs(gap(corners(later.game), later.ground))).toBeLessThanOrEqual(TOUCHING);
    expect(lean(later.game, later.ground)).toBeLessThanOrEqual(LEVEL);
    putOn(later.game, parts.toReversed(), later.wheels);
    expect(misses(finish(later))).toEqual([]);
  });

  it('takes every wheel of a build whose axles repeat, each from its own named place, and puts them back', () => {
    const stood = stripped('apc', 'flat');
    const names = wheelSites(stood.game).map(({ site }) => vehicleSiteName(registry, site!));
    expect(new Set(names).size).toBe(names.length);
    expect(misses(finish(stood))).toEqual([]);
  });
});

const { inTheWay } = actionText(registry).vehicleParts;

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
  stage.runtime.session.body.pos = onRoof(stage);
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
    // What is in hand and worn, with all it holds, as the tools on a back.
    inventory.carried(),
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

/** Fills every place in reach where the player would lay a thing, until not so much as a wrench more goes in. */
const fillReach = ({ inventory }: Stage, except?: Readonly<Vec3>) => {
  for (const spot of dropSpots(inventory.dropFeet()!)) {
    const pos = spot.join() === except?.join() ? undefined : inventory.landing(spot);
    for (const type of ['scissor_jack', 'wrench']) {
      while (pos && inventory.add(inventory.create(type), { kind: 'pile', pos })) {
        // Fills the pile.
      }
    }
  }
};

const BLOCKERS: readonly [string, string, (stage: Stage) => void][] = [
  [
    'something lies under it with nowhere in reach to lay it',
    coreMessage(registry, 'noGroundRoom'),
    (stage) => {
      put(stage, under(stage));
      fillReach(stage);
    },
  ],
  ['there is no room in reach for its wheel', coreMessage(registry, 'noGroundRoom'), (stage) => fillReach(stage)],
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
});

/**
 * Those of `things` that are not laid beside the car: gone, changed, in more than one place, where the car is or out
 * of reach. `things` holds each as it was before the car moved.
 */
const notBeside = (stage: Stage, things: readonly { item: Item; was: string }[]) => {
  const [x, , z] = boundsOf(stage);
  const reach = dropSpots(stage.inventory.dropFeet()!);
  return things.filter(({ item, was }) => {
    const piles = [...stage.inventory.piles.values()].filter(({ items }) =>
      items.some((placed) => placed.item === item || placed.item.uid === item.uid),
    );
    const [pile] = piles;
    if (piles.length !== 1 || !pile || JSON.stringify(item) !== was) {
      return true;
    }
    const [across, , along] = pile.pos.map((value) => (value + 0.5) * scale.blockSize) as Vec3;
    const inCar = across > x.min && across < x.max && along > z.min && along < z.max;
    return inCar || !reach.some((spot) => spot[0] === pile.pos[0] && spot[2] === pile.pos[2]);
  });
};
const asItIs = (item: Item) => ({ item, was: JSON.stringify(item) });

describe('loose things on or under a car that moves', () => {
  it('are laid beside it, in reach and as they were, as it comes down with its wheel laid among them', () => {
    const stage = oneWheelLeft();
    const [x, y, z] = under(stage);
    const wheel = stage.inventory.vehicles.get(stage.id)!.fittings.find((fitting) => fitting.id === LAST)!.item;
    const things = [dropFromRoof(stage), put(stage, [x, y, z]), put(stage, [x, y, z]), put(stage, [x, y, z + 2])]
      .map((item) => {
        item.condition = 0.5;
        return item;
      })
      .map(asItIs);
    expect(begin(stage)).toBeUndefined();
    work(stage, 1);
    expect(stage.inventory.vehicles.get(stage.id)!.work).toBeUndefined();
    expect(belly(stage)).toBeCloseTo(0, 3);
    expect(notBeside(stage, [...things, asItIs(wheel)])).toEqual([]);
  });

  it('are laid beside it as it goes up onto its first wheel', () => {
    const { stage, wheel } = lyingStage();
    expect(begin(stage, LAST, wheel)).toBeUndefined();
    work(stage, 0.5);
    const things = [asItIs(dropFromRoof(stage))];
    const roof = boundsOf(stage)[1].max;
    work(stage, 1);
    expect(stage.inventory.vehicles.get(stage.id)!.work).toBeUndefined();
    expect(boundsOf(stage)[1].max).toBeGreaterThan(roof);
    expect(notBeside(stage, things)).toEqual([]);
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
    job: stage.runtime.sim.actions.job,
  });
  /** As `tried` finds a job turned away for `reason`: nothing of it spent. */
  const turnedAway = (stage: Stage, reason: string) => ({
    preview: reason,
    answer: reason,
    left: state(stage),
    elapsed: jobOf(stage).work!.elapsed,
    job: expect.objectContaining({ workUid: jobOf(stage).uid, stopped: true }),
  });

  it('is not resumed while there is nowhere in reach for what lies under the car', () => {
    const stage = paused();
    put(stage, under(stage));
    fillReach(stage);
    const kept = turnedAway(stage, coreMessage(registry, 'noGroundRoom'));
    expect(tried(stage)).toEqual(kept);
  });

  it('is not resumed by somebody sitting in the car, who has the tools on their back', () => {
    const stage = paused();
    shoulderTools(stage);
    expect(stage.runtime.session.seat.sit(stage.id)).toBe('seated');
    const kept = turnedAway(stage, inTheWay.player);
    expect(tried(stage)).toEqual(kept);
  });

  it('goes on after a save to the same place as one never saved, its things with it', async () => {
    const whole = paused();
    put(whole, under(whole));
    const { snapshot } = await decodeSave(await encodeFixture(capture(whole.runtime)), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    const runtime = createRuntime(snapshot, false, undefined, { terrainDestruction });
    placeFloor(runtime);
    const again = { runtime, inventory: runtime.inventory, id: whole.id };
    const lies = (stage: Stage) =>
      [...stage.inventory.piles.values()].sort((a, b) => compareCodeUnits(String(a.pos), String(b.pos)));
    for (const stage of [whole, again]) {
      expect(resume(stage)).toBeUndefined();
      work(stage, 1);
    }
    expect(belly(whole)).toBeCloseTo(0, 3);
    expect(again.inventory.vehicles.carried(again.id)).toEqual(whole.inventory.vehicles.carried(whole.id));
    expect(lies(again)).toEqual(lies(whole));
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

  it('is not put down a deep hole beside the full feet, out of reach', () => {
    const stage = oneWheelLeft();
    const { inventory, id } = stage;
    const wheel = fitted(stage, LAST)!;
    const feet = inventory.dropFeet()!;
    while (inventory.add(inventory.create('scissor_jack'), { kind: 'pile', pos: feet })) {
      // Fills the pile.
    }
    // The next place the game lays a thing.
    const [x, , z] = dropSpots(feet)[1]!;
    stage.runtime.world.setBlock(x, FLOOR_ROW, z, 0);
    expect(begin(stage)).toBeUndefined();
    work(stage, 1);
    expect(inventory.vehicles.get(id)!.work).toBeUndefined();
    expect(inventory.move(wheel, { kind: 'hand', side: 'right' }).ok).toBe(true);
  });
});

const cellsTaken = ({ inventory, id }: Stage) =>
  VehicleOccupancy.of(inventory.registry, inventory.vehicles, scale.blockSize).cellsOf(id);
const pileHolding = ({ inventory }: Stage, thing: Item) =>
  [...inventory.piles.values()].find(({ items }) => items.some(({ item }) => item === thing))?.pos;
const fitted = ({ inventory, id }: Stage, fittingId: string) =>
  inventory.vehicles.get(id)!.fittings.find((fitting) => fitting.id === fittingId)?.item;
const noRoom = coreMessage(registry, 'noGroundRoom');
/** The cells the last wheel fills when fitted. */
const wheelPlace = ({ inventory, id }: Stage) =>
  blockingBoxes(
    projectBuild(inventory.registry, inventory.vehicles, scale.blockSize, id).find((part) => part.fittingId === LAST)!,
  ).flatMap((box) => [...cellsOfBox(box, scale.blockSize)]);
/** Stands the player where an arm reaches into the wheel `place` of `cells`, with the tools on their back. */
const byTheWheel = (stage: Stage, cells: readonly Vec3[]) => {
  shoulderTools(stage);
  const [x, y, z] = cells.find((cell) => cell[1] === FLOOR_ROW + 1)!;
  stage.runtime.session.body.pos = [x + 1.5, y + 0.0001, z + 2.5];
  return [x, y, z] as Vec3;
};

describe('where a job on a car would lay things, asked before it starts', () => {
  it('refuses a removal that leaves the car where it is with no room in reach for the part', () => {
    const stage = parkedHatchback();
    fillReach(stage);
    const before = state(stage);
    expect(begin(stage)).toBe(noRoom);
    expect(state(stage)).toBe(before);
  });

  it('counts no room in a place that a parked neighbour stands on', () => {
    const stage = parkedHatchback();
    const { inventory } = stage;
    const feet = inventory.dropFeet()!;
    const neighbour = inventory.registerVehicle({
      blueprint: 'hatchback',
      placementKey: 'neighbour',
      origin: [feet[0] + 1.5, feet[1] + 0.0001, feet[2] - 2.5],
      facing: 'n',
    });
    const covered = dropSpots(feet).find((spot) =>
      cellsTaken({ ...stage, id: neighbour }).some((cell) => cell.join() === spot.join()),
    );
    if (!covered || inventory.pileAt(covered)) {
      throw new Error('Fixture neighbour stands on no free place in reach');
    }
    fillReach(stage, covered);
    expect(begin(stage)).toBe(noRoom);
  });

  it('counts the place the spare lies in as free, for that spare and no other', () => {
    const { stage, wheel } = lyingStage();
    const { inventory, id } = stage;
    const [x, y, z] = inventory.dropFeet()!;
    // In reach, but not a place the game lays things, so taking it up makes no room.
    const aside = inventory.create(wheel.type);
    if (!inventory.add(aside, { kind: 'pile', pos: [x, y, z - 2] })) {
      throw new Error('Fixture spare did not fit');
    }
    put(stage, under(stage));
    fillReach(stage);
    const planned = planFor(stage, LAST, wheel).site;
    const target = { kind: 'vehicle' as const, vehicleId: id, site: planned.target };
    const offered = stage.runtime.session.crafting.vehicleFitSpares(target);
    const { fits } = stage.runtime.session.crafting.vehicleFitOptions(target);
    const refusals = new Map(offered.map((uid, at) => [uid, fits[at]!.refusal]));
    expect([refusals.get(wheel.uid), refusals.get(aside.uid)]).toEqual([undefined, noRoom]);
    expect(begin(stage, LAST, wheel)).toBeUndefined();
    work(stage, 1);
    expect(fitted(stage, LAST)).toBe(wheel);
  });

  // Spares are offered oldest first, so this puts each of the two answers first in turn.
  it.each(['older', 'newer'] as const)(
    'lets no spare lend its answer to another when the %s one lies where the wheel goes',
    (inPlaceAge) => {
      const stage = parkedHatchback();
      const { inventory, id } = stage;
      const older = fitted(stage, LAST)!;
      const inTheWheelsPlace = byTheWheel(stage, wheelPlace(stage));
      expect(begin(stage)).toBeUndefined();
      work(stage, 1);
      const newer = inventory.create(older.type);
      const [inPlace, elsewhere] = inPlaceAge === 'older' ? [older, newer] : [newer, older];
      const [x, y, z] = inventory.dropFeet()!;
      // In reach, but not a place the game lays things.
      const lay = (spare: Item, pos: Vec3) =>
        spare === older ? inventory.move(spare, { kind: 'pile', pos }).ok : inventory.add(spare, { kind: 'pile', pos });
      // The older one leaves the drop spot it landed in before the newer one is put anywhere.
      const spots: [Item, Vec3][] = [
        [inPlace, inTheWheelsPlace],
        [elsewhere, [x, y, z + 2]],
      ];
      for (const [spare, pos] of inPlaceAge === 'older' ? spots : spots.toReversed()) {
        if (!lay(spare, pos)) {
          throw new Error('Fixture spare did not fit');
        }
      }
      fillReach(stage);
      const planned = planFor(stage, LAST, inPlace).site;
      const target = { kind: 'vehicle' as const, vehicleId: id, site: planned.target };
      const offered = stage.runtime.session.crafting.vehicleFitSpares(target);
      expect(offered).toEqual([older.uid, newer.uid]);
      const { fits } = stage.runtime.session.crafting.vehicleFitOptions(target);
      const refusals = new Map(offered.map((uid, at) => [uid, fits[at]!.refusal]));
      expect([refusals.get(inPlace.uid), refusals.get(elsewhere.uid)]).toEqual([undefined, noRoom]);
    },
  );

  it('fits the spare that is all that lies where the wheel goes, with no ground to lay things on', () => {
    const stage = parkedHatchback();
    const { inventory, runtime } = stage;
    const wheel = fitted(stage, LAST)!;
    const inTheWheelsPlace = byTheWheel(stage, wheelPlace(stage));
    expect(begin(stage)).toBeUndefined();
    work(stage, 1);
    expect(inventory.move(wheel, { kind: 'pile', pos: inTheWheelsPlace }).ok).toBe(true);
    // In a corner of their cell, held up by the floor diagonally across it, with every drop spot's floor dug out.
    const [x, y, z] = runtime.session.body.pos;
    runtime.session.body.pos = [Math.floor(x) + 0.9, y, Math.floor(z) + 0.9];
    for (const [across, , along] of dropSpots(inventory.dropFeet()!)) {
      runtime.world.setBlock(across, FLOOR_ROW, along, 0);
    }
    expect(begin(stage, LAST, wheel)).toBeUndefined();
    work(stage, 1);
    expect(fitted(stage, LAST)).toBe(wheel);
  });

  it('lays what lies where a new wheel goes beside a car that stays put, and nothing else', () => {
    const stage = parkedHatchback();
    const { inventory } = stage;
    const wheel = fitted(stage, LAST)!;
    const place = wheelPlace(stage);
    expect(begin(stage)).toBeUndefined();
    work(stage, 1);
    const [x, y, z] = place.find((cell) => cell[1] === FLOOR_ROW + 1)!;
    const inPlace = put(stage, [x, y, z]);
    const elsewhere = put(stage, under(stage));
    expect(begin(stage, LAST, wheel)).toBeUndefined();
    work(stage, 1);
    expect(fitted(stage, LAST)).toBe(wheel);
    expect(pileHolding(stage, elsewhere)).toEqual(under(stage));
    const at = pileHolding(stage, inPlace)!;
    expect(dropSpots(inventory.dropFeet()!).map((spot) => spot.join())).toContain(at.join());
    expect(place.map((cell) => cell.join())).not.toContain(at.join());
  });
});

/** The bounds the whole off-and-on of a build misses, printing what it measured. */
const missed = (blueprint: string, start: Start, content: Registry) => {
  const figures = finish(stripped(blueprint, start, content));
  process.stdout.write(`figures ${blueprint} ${start} ${JSON.stringify(figures)}\n`);
  return misses(figures);
};

sweepGroup('every vehicle of every pack off its wheels and back, on the flat', () => {
  // A track is too heavy by hand, so its build is taken apart as whoever had the gear would.
  it.each(builds)('holds for $blueprint', ({ blueprint, content }) => {
    expect(missed(blueprint, 'flat', trackRaised(content))).toEqual([]);
  });
});

sweepGroup('cars off their wheels and back, on a slope and left leaning', () => {
  it.each(
    BLUEPRINTS.flatMap((blueprint) => (['slope', 'leaning'] as const).map((start) => [blueprint, start] as const)),
  )('holds for %s from %s', (blueprint, start) => {
    expect(missed(blueprint, start, registry)).toEqual([]);
  });
});
