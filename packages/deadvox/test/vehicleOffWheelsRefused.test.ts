/**
 * When a job on a car may not start, end or go on, and where it lays things
 * (`packages/deadvox/docs/vehicles.md`, "A car without wheels").
 */

import { actionText } from '@skelly/engine/input';
import { compareCodeUnits } from '@skelly/engine/internal/core/codeUnitOrder.ts';
import { coreMessage, refusalText } from '@skelly/engine/internal/core/coreText.ts';
import { dropSpots } from '@skelly/engine/internal/core/inventory.ts';
import { bodyOverlapsPieces } from '@skelly/engine/internal/core/physics.ts';
import { VehicleOccupancy } from '@skelly/engine/internal/core/vehicleOccupancy.ts';
import { blockingBoxes, cellsOfBox, projectBuild } from '@skelly/engine/internal/core/vehicleProjection.ts';
import type { Item } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import type { Vec3 } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { beforeAll, describe, expect, it } from 'vitest';
import { capture, createRuntime, encodeFixture, formatVersion, scale } from './snapshotTestSupport.ts';
import { registry } from './vehicleDriveReplaySupport.ts';
import {
  begin,
  belly,
  climb,
  FLOOR_ROW,
  fitted,
  jobOf,
  LAST,
  lyingStage,
  oneWheelLeft,
  parkedHatchback,
  placeFloor,
  put,
  type Stage,
  shoulderTools,
  terrainDestruction,
  under,
  work,
} from './vehicleLyingSupport.ts';
import { type CarGame, corners, KEPT, leftAs, planFor, takeOff } from './vehicleOffWheelsSupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';

beforeAll(async () => void (await loadSolver()));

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

const { inTheWay } = actionText(registry).vehicleParts;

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

const cellsTaken = ({ inventory, id }: Stage) =>
  VehicleOccupancy.of(inventory.registry, inventory.vehicles, scale.blockSize).cellsOf(id);

const pileHolding = ({ inventory }: Stage, thing: Item) =>
  [...inventory.piles.values()].find(({ items }) => items.some(({ item }) => item === thing))?.pos;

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
