// A part job held by a vehicle, begun through the craft action as a building piece's is. The cases hand the plan to the
// action owner, which is where `craft.service-part` ends, and drive the rest through what a player and a save do.
import type { Registry } from '@skelly/engine/content';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { dropSpots } from '@skelly/engine/internal/core/inventory.ts';
import { simSeconds, simToGameSeconds } from '@skelly/engine/internal/core/time.ts';
import { boundsOf, boxCorners, IDENTITY_POSE } from '@skelly/engine/internal/core/vehiclePose.ts';
import { projectBuild } from '@skelly/engine/internal/core/vehicleProjection.ts';
import type { Item } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import { reachTuning } from '@skelly/engine/sim';
import { copyVehicleWorkPlacement } from '@skelly/engine/vehicles';
import { CHUNK } from '@skelly/engine/world';
import { vehicleOffers } from '@skelly/presentation/internal/ui/vehicleActions.ts';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { fitCargo } from './cargoFitSupport.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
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
import { terrainDestruction } from './vehicleLyingSupport.ts';
import { listedVehicle } from './vehicleSitesSupport.ts';

const mount = 'held_mount';
const jobSeconds = 2;
const worked = [
  'front_wheel_near',
  'rear_wheel_near',
  'front_door_near',
  'front_door_far',
  'front_seat_near',
  'front_seat_far',
  'box',
];
/** The one site whose work asks for a tool. */
const tooled = 'rear_wheel_near';
/** A part with a space to load, which no factory build has as a part of its own. */
const boxType = 'held_box';
/** Takes one cell of a pile. */
const fillerType = 'held_filler';

const fixtureRegistry = (): Registry => {
  const base = baseRegistry();
  const items = new Map(base.items);
  const donor = items.get('battery_tray')!;
  const grid = [...base.items.values()].flatMap(({ container }) => container?.pockets ?? []);
  const pocket = grid.find(({ layout }) => layout === 'grid')!;
  const filler = { id: fillerType, name: 'Filler', category: 'misc' as const, weight: 1, workInProgress: false };
  items.set(fillerType, { ...filler, size: [1, 1] });
  items.set(boxType, { ...donor, id: boxType, container: { pockets: [{ ...pocket, grid: [8, 8] }] } });
  const serviced = (part: string, qualities: Record<string, number> = {}) => {
    const def = items.get(part)!;
    const at = def.vehicle!.mount ?? mount;
    items.set(part, { ...def, vehicle: { ...def.vehicle!, mount: at } });
    return { mount: at, timeGameMinutes: simToGameSeconds(BASE_CLOCK, simSeconds(jobSeconds)), qualities };
  };
  const vehicleBlueprints = new Map(base.vehicleBlueprints);
  const hatchback = vehicleBlueprints.get('hatchback')!;
  const tray = hatchback.fittings.find(({ id }) => id === 'battery_tray')!;
  const box = { id: 'box', part: boxType, at: tray.at, supportedBy: ['shell'] };
  /** A serviceable site resting on a part is one its support provides, so the support names it. */
  const workable = (fitting: (typeof hatchback.fittings)[number]) => {
    if (!worked.includes(fitting.id)) {
      return fitting;
    }
    const provider = hatchback.fittings.find(({ id }) => id === fitting.supportedBy[0])!.part;
    const def = items.get(provider)!;
    if (!fitting.site) {
      items.set(provider, {
        ...def,
        vehicle: { ...def.vehicle!, sites: { ...def.vehicle!.sites, [fitting.id]: 'Fixture site' } },
      });
    }
    const service = serviced(fitting.part, fitting.id === tooled ? { wrenching: 1 } : {});
    return { ...fitting, service, site: fitting.site ?? { provider, key: fitting.id } };
  };
  vehicleBlueprints.set('hatchback', { ...hatchback, fittings: [...hatchback.fittings, box].map(workable) });
  vehicleBlueprints.set('held_lone', {
    id: 'held_lone',
    name: 'Fixture vehicle',
    fittings: [{ id: 'box', part: boxType, at: [0, 0, 0], supportedBy: [], service: serviced(boxType) }],
  });
  vehicleBlueprints.set('held_pair', {
    id: 'held_pair',
    name: 'Fixture vehicle',
    fittings: ['box', 'other'].map((id, index) => ({
      id,
      part: boxType,
      at: [index, 0, 0] as [number, number, number],
      supportedBy: [],
      service: serviced(boxType),
    })),
  });
  /** The factory's holder of several slots, with what it comes stowed. */
  const rack = [...base.vehicleBlueprints.values()]
    .flatMap(({ fittings }) => fittings)
    .find(({ stowed }) => stowed && Object.keys(stowed).length > 1)!;
  vehicleBlueprints.set('held_rack', {
    id: 'held_rack',
    name: 'Fixture vehicle',
    fittings: [
      {
        id: 'rack',
        part: rack.part,
        at: [0, 0, 0],
        supportedBy: [],
        stowed: rack.stowed!,
        service: serviced(rack.part),
      },
    ],
  });
  return { ...base, items, vehicleBlueprints };
};

const registry = fixtureRegistry();
const inWork = coreMessage(registry, 'inWork');
const outOfReach = coreMessage(registry, 'outOfReach');

const spawn: [number, number, number] = [
  fixtureActorColumn[0] * CHUNK + 8.5,
  (scale.maxCy - 1) * CHUNK + 1.0001,
  fixtureActorColumn[1] * CHUNK + 8.5,
];

/** How far the laid floor runs from the spawn, in blocks: past where anyone at the vehicle drops things. */
const FLOOR_BLOCKS = 9;

const placeFloor = (runtime: Runtime) => {
  for (let dx = -FLOOR_BLOCKS; dx <= FLOOR_BLOCKS; dx++) {
    for (let dz = -FLOOR_BLOCKS; dz <= FLOOR_BLOCKS; dz++) {
      runtime.world.setBlock(
        Math.floor(spawn[0]) + dx,
        Math.floor(spawn[1]) - 1,
        Math.floor(spawn[2]) + dz,
        blockId('planks'),
      );
    }
  }
};

/** A vehicle parked beside the player, clear of the feet so things can land there, and the player's hands empty. */
const stage = ({ blueprint = 'hatchback', absent = [] as string[], asInPlay = false } = {}) => {
  const runtime = createRuntime(undefined, false, undefined, {
    registry,
    spawn,
    // A removal's part is laid by the world's own transfer, not put at the feet.
    ...(asInPlay && { terrainDestruction }),
  });
  placeFloor(runtime);
  const { inventory } = runtime;
  for (const held of [inventory.hands.left, inventory.hands.right]) {
    if (held && !inventory.move(held, { kind: 'pile', pos: inventory.dropFeet()! }).ok) {
      throw new Error('Fixture hand did not empty');
    }
  }
  const id = inventory.registerVehicle(
    { blueprint, placementKey: 'fixture.held', origin: [spawn[0] + 1, spawn[1], spawn[2] + 3], facing: 'n' },
    absent,
  );
  return { runtime, id };
};

const feetPile = ({ inventory }: Runtime) => ({ kind: 'pile' as const, pos: inventory.dropFeet()! });
const made = (runtime: Runtime, type: string, at: Parameters<Runtime['inventory']['add']>[1] = feetPile(runtime)) => {
  const item = runtime.inventory.create(type);
  if (!runtime.inventory.add(item, at)) {
    throw new Error(`Fixture ${type} did not fit`);
  }
  return item;
};

const vehicleOf = (runtime: Runtime, id: number) => runtime.inventory.vehicles.get(id)!;
const fitted = (runtime: Runtime, id: number, fittingId: string) =>
  vehicleOf(runtime, id).fittings.find((fitting) => fitting.id === fittingId)?.item;
const jobOn = (runtime: Runtime, id: number) => vehicleOf(runtime, id).work;
const whereIs = (runtime: Runtime, item: Item) => runtime.inventory.locate(runtime.inventory.itemByUid(item.uid)!);

/** The plan for moving the part at `fittingId`: a removal, or the fit of `spare`. */
const planFor = (runtime: Runtime, id: number, fittingId: string, spare?: Item) => {
  const vehicle = vehicleOf(runtime, id);
  const place = vehicle.sites.find((site) => site.id === fittingId)!;
  const part = spare ?? fitted(runtime, id, fittingId)!;
  return {
    kind: 'partService' as const,
    site: {
      kind: 'vehicle' as const,
      vehicleId: id,
      target: { id: fittingId, ...copyVehicleWorkPlacement(place) },
    },
    operation: spare ? ('fit' as const) : ('remove' as const),
    part: part.type,
    ...(spare && { spare }),
    timeGameMinutes: place.service!.timeGameMinutes,
  };
};
const start = (runtime: Runtime, id: number, fittingId: string, spare?: Item) =>
  runtime.sim.actions.beginCraft(planFor(runtime, id, fittingId, spare));
const started = (runtime: Runtime, id: number, fittingId: string, spare?: Item): Item => {
  const refusal = start(runtime, id, fittingId, spare);
  if (refusal !== undefined) {
    throw new Error(`Fixture job did not start: ${JSON.stringify(refusal)}`);
  }
  return jobOn(runtime, id)!;
};

const offersAt = (runtime: Runtime, id: number, fittingId: string, slot?: string) =>
  vehicleOffers(runtime.inventory, runtime.session.seat, {
    kind: 'vehicle',
    vehicleId: id,
    fittingId,
    ...(slot !== undefined && { slot }),
    distanceBlocks: 1,
  });

/** Runs a share of a job's remaining time; the whole of it finishes the job. */
const runFor = (runtime: Runtime, work: Item, share: number) => {
  const { duration, elapsed } = work.work!;
  runtime.sim.scheduler.advance(((duration - elapsed) * share) / runtime.sim.clock.ratio + (share === 1 ? 1 : 0));
};
const resume = (runtime: Runtime, work: Item) => runtime.session.crafting.act(work.uid, 'continue');
const cancel = (runtime: Runtime, work: Item) => runtime.session.crafting.act(work.uid, 'apart');
const stopped = (runtime: Runtime) => runtime.sim.actions.job?.stopped ?? true;

const decode = async (snapshot: ReturnType<typeof capture>) =>
  await decodeSave(await encodeFixture(snapshot), {
    version: formatVersion,
    contentLookup: (...query) => contentLookup(registry, ...query),
  });
const load = async (
  snapshot: ReturnType<typeof capture>,
  onDetonation?: NonNullable<Parameters<typeof createRuntime>[3]>['onDetonation'],
) => {
  const runtime = createRuntime((await decode(snapshot)).snapshot, false, undefined, { registry, onDetonation });
  placeFloor(runtime);
  return runtime;
};

describe('a fit held by its vehicle', () => {
  it('takes the spare into the job at Start and fits that very spare at the end', () => {
    const { runtime, id } = stage({ absent: ['front_wheel_near'] });
    const spare = made(runtime, 'wheel_205_55r16');
    const work = started(runtime, id, 'front_wheel_near', spare);
    expect(work.work!.components, 'the job holds the spare').toEqual([spare]);
    expect(whereIs(runtime, spare)?.kind).toBe('work');
    expect(fitted(runtime, id, 'front_wheel_near'), 'nothing is fitted before the end').toBeUndefined();

    runFor(runtime, work, 1);
    expect(fitted(runtime, id, 'front_wheel_near')).toBe(spare);
    expect(jobOn(runtime, id), 'the job ends with the fit').toBeUndefined();
    expect(runtime.inventory.itemByUid(work.uid)).toBeUndefined();
  });

  it('may take a spare in hand, and otherwise refuses full hands', () => {
    const { runtime, id } = stage({ absent: ['front_wheel_near'] });
    const spare = made(runtime, 'wheel_205_55r16', { kind: 'hand', side: 'left' });
    const lying = made(runtime, 'wheel_205_55r16');
    expect(start(runtime, id, 'front_wheel_near', lying), 'the hands hold another part').toBeDefined();
    expect(jobOn(runtime, id)).toBeUndefined();

    started(runtime, id, 'front_wheel_near', spare);
    expect(runtime.inventory.hands.left).toBeUndefined();
  });

  it('lands the spare at the feet on cancel', () => {
    const { runtime, id } = stage({ absent: ['front_wheel_near'] });
    const spare = made(runtime, 'wheel_205_55r16');
    const work = started(runtime, id, 'front_wheel_near', spare);
    runFor(runtime, work, 0.5);
    runtime.sim.actions.stop();

    expect(cancel(runtime, work)).toBeUndefined();
    expect(jobOn(runtime, id)).toBeUndefined();
    expect(whereIs(runtime, spare)).toMatchObject({ kind: 'pile', pile: { pos: runtime.inventory.dropFeet() } });
    expect(fitted(runtime, id, 'front_wheel_near')).toBeUndefined();
  });
});

describe('a removal held by its vehicle', () => {
  it('leaves the part fitted until the end, then lands it and ends the job', () => {
    const { runtime, id } = stage();
    const part = fitted(runtime, id, 'front_wheel_near')!;
    const work = started(runtime, id, 'front_wheel_near');
    runFor(runtime, work, 0.5);
    expect(fitted(runtime, id, 'front_wheel_near')).toBe(part);

    runFor(runtime, work, 1);
    expect(fitted(runtime, id, 'front_wheel_near')).toBeUndefined();
    expect(whereIs(runtime, part)?.kind).toBe('pile');
    expect(jobOn(runtime, id)).toBeUndefined();
  });

  it('changes nothing on cancel', () => {
    const { runtime, id } = stage();
    const part = fitted(runtime, id, 'front_wheel_near')!;
    const work = started(runtime, id, 'front_wheel_near');
    runFor(runtime, work, 0.5);
    runtime.sim.actions.stop();

    expect(cancel(runtime, work)).toBeUndefined();
    expect(jobOn(runtime, id)).toBeUndefined();
    expect(fitted(runtime, id, 'front_wheel_near')).toBe(part);
  });
});

it('takes no second part job, at any site', () => {
  const { runtime, id } = stage();
  const work = started(runtime, id, 'front_wheel_near');
  runtime.sim.actions.stop();

  expect(start(runtime, id, 'box')).toBeDefined();
  expect(jobOn(runtime, id)).toBe(work);
});

it("refuses a Start for the row's reason while a running job would refuse it too", () => {
  const { runtime, id } = stage();
  started(runtime, id, 'front_wheel_near');
  const request = {
    target: { kind: 'vehicle' as const, vehicleId: id, site: planFor(runtime, id, 'box').site.target },
    operation: 'remove' as const,
  };
  const row = runtime.session.crafting.previewPartService(request)!.refusal;

  expect(row).toBeDefined();
  expect(runtime.session.crafting.servicePart(request)).toEqual(row);
});

it('keeps a paused job, its progress and its spare while another starts elsewhere', () => {
  const { runtime, id } = stage({ absent: ['front_wheel_near'] });
  const spare = made(runtime, 'wheel_205_55r16');
  const work = started(runtime, id, 'front_wheel_near', spare);
  runFor(runtime, work, 0.5);
  runtime.sim.actions.stop();
  const { elapsed } = work.work!;

  runtime.inventory.canReachVehicle = () => true;
  const other = runtime.inventory.registerVehicle({
    blueprint: 'held_lone',
    placementKey: 'fixture.other',
    origin: [spawn[0] - 2, spawn[1], spawn[2]],
    facing: 'n',
  });
  started(runtime, other, 'box');
  runtime.sim.actions.stop();

  expect(jobOn(runtime, id)).toBe(work);
  expect(work.work!.elapsed).toBe(elapsed);
  expect(work.work!.components).toEqual([spare]);
  expect(resume(runtime, work)).toBeUndefined();
  runFor(runtime, work, 1);
  expect(fitted(runtime, id, 'front_wheel_near')).toBe(spare);
});

it('refuses to remove a part the others rest on', () => {
  const { runtime, id } = stage();

  // Its mirror rests on it.
  expect(start(runtime, id, 'front_door_near')).toBe(coreMessage(registry, 'partSupportsOthers'));
  expect(jobOn(runtime, id)).toBeUndefined();
});

it('finishes a held fit with its own spare and no other', () => {
  const { runtime, id } = stage({ absent: ['front_wheel_near'] });
  const spare = made(runtime, 'wheel_205_55r16');
  const work = started(runtime, id, 'front_wheel_near', spare);
  runtime.sim.actions.stop();
  const other = made(runtime, 'wheel_205_55r16');
  const { id: fittingId, ...placement } = planFor(runtime, id, 'front_wheel_near', spare).site.target;

  const move = { kind: 'install' as const, vehicleId: id, fittingId, placement, workUid: work.uid };
  expect(runtime.inventory.vehicleTransfer({ ...move, itemUid: other.uid })).toBe(coreMessage(registry, 'gone'));
  expect(fitted(runtime, id, 'front_wheel_near')).toBeUndefined();
  expect(jobOn(runtime, id)).toBe(work);
});

it("asks for the site's tool at Start, and pauses when it is gone", () => {
  const { runtime, id } = stage();
  expect(start(runtime, id, tooled)).toBeDefined();
  const wrench = made(runtime, 'wrench');
  const work = started(runtime, id, tooled);
  runFor(runtime, work, 0.5);
  expect(runtime.inventory.consume(wrench)).toBe(true);
  runFor(runtime, work, 1);

  expect(stopped(runtime)).toBe(true);
  expect(jobOn(runtime, id)).toBe(work);
  expect(resume(runtime, work)).toBeDefined();
  made(runtime, 'wrench');
  expect(resume(runtime, work)).toBeUndefined();
});

it('neither continues nor cancels a job from out of reach', () => {
  const { runtime, id } = stage({ absent: ['front_wheel_near'] });
  const spare = made(runtime, 'wheel_205_55r16');
  const work = started(runtime, id, 'front_wheel_near', spare);
  runtime.sim.actions.stop();
  runtime.inventory.canReachVehicle = () => false;

  expect(resume(runtime, work)).toBe(outOfReach);
  expect(cancel(runtime, work)).toBe(outOfReach);
  expect(jobOn(runtime, id)).toBe(work);
  expect(work.work!.components).toEqual([spare]);
});

/** Ways the work stops being possible while it runs, each with its undoing. */
const interruptions: [string, (runtime: Runtime, id: number) => () => void][] = [
  [
    'the vehicle moves',
    (runtime, id) => {
      runtime.inventory.vehicles.carry(id, { pose: IDENTITY_POSE, moving: true });
      return () => {
        runtime.inventory.vehicles.carry(id, undefined);
        runtime.sim.scheduler.advance(runtime.sim.scheduler.stepOf('vehicle-standing', 1));
      };
    },
  ],
  [
    'the vehicle is out of reach',
    (runtime) => {
      const { canReachVehicle } = runtime.inventory;
      runtime.inventory.canReachVehicle = () => false;
      return () => {
        runtime.inventory.canReachVehicle = canReachVehicle;
      };
    },
  ],
  [
    'a hand fills',
    (runtime) => {
      const held = made(runtime, 'rag', { kind: 'hand', side: 'left' });
      return () => {
        runtime.inventory.consume(held);
      };
    },
  ],
];

it.each(interruptions)('pauses when %s, and refuses Continue until that is undone', (_, interrupt) => {
  const { runtime, id } = stage();
  const part = fitted(runtime, id, 'front_wheel_near')!;
  const work = started(runtime, id, 'front_wheel_near');
  runFor(runtime, work, 0.5);
  const undo = interrupt(runtime, id);
  runFor(runtime, work, 1);

  expect(stopped(runtime)).toBe(true);
  expect(work.work!.elapsed).toBeLessThan(work.work!.duration);
  expect(jobOn(runtime, id)).toBe(work);
  expect(fitted(runtime, id, 'front_wheel_near')).toBe(part);
  expect(resume(runtime, work)).toBeDefined();

  undo();
  expect(resume(runtime, work)).toBeUndefined();
  runFor(runtime, work, 1);
  expect(jobOn(runtime, id)).toBeUndefined();
});

it.each([
  { build: 'a part of many', blueprint: 'hatchback' },
  { build: 'the last part', blueprint: 'held_lone' },
])('changes nothing while the removal of $build has nowhere to land, and finishes on Continue', ({ blueprint }) => {
  const { runtime, id } = stage({ blueprint });
  const { inventory } = runtime;
  const part = fitted(runtime, id, 'box')!;
  const work = started(runtime, id, 'box');
  const fillers = dropSpots(inventory.dropFeet()!).flatMap((spot) => {
    const at = inventory.landing(spot);
    const added: Item[] = [];
    for (let fill = inventory.create(fillerType); at && inventory.add(fill, { kind: 'pile', pos: at }); ) {
      added.push(fill);
      fill = inventory.create(fillerType);
    }
    return added;
  });
  runFor(runtime, work, 1);

  expect(stopped(runtime)).toBe(true);
  expect(jobOn(runtime, id), 'the job stays on its vehicle').toBe(work);
  expect(work.work!.elapsed, 'with all its work done').toBe(work.work!.duration);
  expect(fitted(runtime, id, 'box')).toBe(part);

  for (const filler of fillers) {
    expect(inventory.consume(filler)).toBe(true);
  }
  expect(resume(runtime, work)).toBeUndefined();
  runFor(runtime, work, 1);
  expect(whereIs(runtime, part)?.kind).toBe('pile');
  expect(inventory.itemByUid(work.uid)).toBeUndefined();
  expect(inventory.vehicles.get(id)?.work).toBeUndefined();
  expect(Boolean(inventory.vehicles.get(id)), 'a build with no part left ends with its job').toBe(
    blueprint === 'hatchback',
  );
});

describe('death', () => {
  it('cancels the job being done, and the spare is at the body once, in the save too', async () => {
    const { runtime, id } = stage({ absent: ['front_wheel_near'] });
    const spare = made(runtime, 'wheel_205_55r16');
    const work = started(runtime, id, 'front_wheel_near', spare);
    runFor(runtime, work, 0.5);
    const feet = runtime.inventory.dropFeet();
    runtime.sim.hurt(runtime.sim.body.health, 'fixture');

    const loaded = await load(capture(runtime));
    for (const at of [runtime, loaded]) {
      expect(jobOn(at, id)).toBeUndefined();
      expect(whereIs(at, spare)).toMatchObject({ kind: 'pile', pile: { pos: feet } });
      expect(fitted(at, id, 'front_wheel_near')).toBeUndefined();
    }
  });

  it('leaves a job paused earlier and left for another on its vehicle', () => {
    const { runtime, id } = stage({ absent: ['front_wheel_near'] });
    const spare = made(runtime, 'wheel_205_55r16');
    const work = started(runtime, id, 'front_wheel_near', spare);
    runtime.sim.actions.stop();
    runtime.inventory.canReachVehicle = () => true;
    const other = runtime.inventory.registerVehicle({
      blueprint: 'held_lone',
      placementKey: 'fixture.other',
      origin: [spawn[0] - 2, spawn[1], spawn[2]],
      facing: 'n',
    });
    started(runtime, other, 'box');
    runtime.sim.hurt(runtime.sim.body.health, 'fixture');

    expect(jobOn(runtime, other)).toBeUndefined();
    expect(jobOn(runtime, id)).toBe(work);
    expect(work.work!.components).toEqual([spare]);
  });
});

describe('the part under work', () => {
  /** A box with a part job paused on it: under removal, or held as a fit's spare. */
  const boxUnderWork = (operation: 'fit' | 'remove') => {
    const { runtime, id } = stage(operation === 'fit' ? { absent: ['box'] } : {});
    const { inventory } = runtime;
    const box = operation === 'fit' ? made(runtime, boxType) : fitted(runtime, id, 'box')!;
    const inside = (type: string) => {
      const item = runtime.inventory.create(type);
      if (!runtime.inventory.add(item, { kind: 'pocket', owner: box, pocket: 0 })) {
        throw new Error(`Fixture ${type} did not go in the box`);
      }
      return item;
    };
    const vessel = [...registry.items.values()].find(
      (def) => def.vessel?.pour && def.vessel.initialContents?.kind === 'filled',
    )!;
    const contents = { full: inside(vessel.id), light: inside('flashlight'), rag: inside('rag') };
    const empty = made(runtime, vessel.id);
    empty.liquidContents = { kind: 'empty' };
    if (!inventory.planLiquidTransfer(contents.full.uid, empty.uid).ok) {
      throw new Error('Fixture vessel does not pour before the job');
    }
    started(runtime, id, 'box', operation === 'fit' ? box : undefined);
    runtime.sim.actions.stop();
    return { runtime, id, box, empty, ...contents };
  };
  const pocketOf = (owner: Item) => ({ kind: 'pocket' as const, owner, pocket: 0 });

  it.each(['fit', 'remove'] as const)('closes the inside of a part held for a %s to every command', (operation) => {
    const { runtime, box, empty, full, light, rag } = boxUnderWork(operation);
    const { inventory } = runtime;
    const inside = () => box.pockets![0]!.map(({ item }) => item);
    const before = inside();
    const loose = made(runtime, 'rag');
    const hand = made(runtime, 'rag', { kind: 'hand', side: 'left' });

    expect(inventory.move(rag, feetPile(runtime)), 'move out').toEqual({ ok: false, reason: inWork });
    expect(inventory.move(loose, pocketOf(box)), 'stow in').toEqual({ ok: false, reason: inWork });
    expect(inventory.move(hand, pocketOf(box)), 'stow from a hand').toEqual({ ok: false, reason: inWork });
    expect(inventory.move(rag, { kind: 'hand', side: 'left' }), 'swap').toEqual({ ok: false, reason: inWork });
    expect(inventory.planLiquidTransfer(full.uid, empty.uid).ok, 'pour out').toBe(false);
    expect(inventory.planLiquidTransfer(empty.uid, full.uid).ok, 'pour in').toBe(false);
    expect(inventory.consume(rag), 'consume').toBe(false);
    const battery = light.slots!.consumable;
    expect(
      runtime.session.survival.unloadConsumableTo(light.uid, inventory.targetState(feetPile(runtime))),
      'take the battery out',
    ).toBeDefined();
    expect(inventory.planAdd(inventory.create('rag'), pocketOf(box)), 'add').toEqual({ ok: false, reason: inWork });
    expect(inside()).toEqual(before);
    expect(light.slots?.consumable).toBe(battery);
    expect(inventory.hands.left).toBe(hand);
  });

  it('lets no battery be taken out into it', () => {
    const { runtime, box } = boxUnderWork('remove');
    const light = made(runtime, 'flashlight');
    const battery = light.slots!.consumable!;

    const target = { kind: 'pocket' as const, ownerUid: box.uid, pocket: 0 };
    expect(runtime.session.survival.unloadConsumableTo(light.uid, target)).toBe(inWork);
    expect(light.slots?.consumable).toBe(battery);
  });

  it.each([
    { where: 'a box held for a fit', operation: 'fit' },
    { where: 'a box under removal', operation: 'remove' },
    { where: 'a fitted box no job holds', operation: undefined },
  ] as const)('sets off a charge lit in $where on time and at the vehicle, through a save', async ({ operation }) => {
    const { runtime, id } = stage(operation === 'fit' ? { absent: ['box'] } : {});
    const box = operation === 'fit' ? made(runtime, boxType) : fitted(runtime, id, 'box')!;
    const charge = made(runtime, 'frag_grenade', pocketOf(box));
    const rag = made(runtime, 'rag', pocketOf(box));
    if (operation) {
      started(runtime, id, 'box', operation === 'fit' ? box : undefined);
      runtime.sim.actions.stop();
    }
    const { min, max } = boundsOf(
      projectBuild(registry, runtime.inventory.vehicles, scale.blockSize, id).flatMap(({ boxes }) =>
        boxes.flatMap(boxCorners),
      ),
    );
    const fuse = registry.items.get('frag_grenade')!.explosive!.fuseSimSeconds;
    runtime.session.fuses.pullInPlace(charge);
    runtime.sim.scheduler.advance(fuse / 2);

    const blasts: (readonly number[])[] = [];
    const loaded = await load(capture(runtime), (at) => blasts.push(at));
    loaded.sim.scheduler.advance(fuse / 4);
    expect(loaded.inventory.itemByUid(charge.uid), 'still burning').toBeDefined();
    loaded.sim.scheduler.advance(fuse / 2);

    expect(loaded.inventory.itemByUid(charge.uid)).toBeUndefined();
    expect(loaded.inventory.itemByUid(rag.uid), 'only the charge is used up').toBeDefined();
    expect(Boolean(jobOn(loaded, id))).toBe(operation !== undefined);
    expect(blasts).toHaveLength(1);
    for (const [axis, value] of blasts[0]!.entries()) {
      expect(value, `axis ${axis}`).toBeGreaterThanOrEqual(min[axis]!);
      expect(value, `axis ${axis}`).toBeLessThanOrEqual(max[axis]!);
    }
  });

  it('keeps a door under removal shut while another opens', () => {
    // A door comes off only once its mirror is gone.
    const { runtime, id } = stage({ absent: ['door_mirror_near'] });
    started(runtime, id, 'front_door_near');
    runtime.sim.actions.stop();

    expect(runtime.session.operateVehiclePart(id, 'front_door_near')).toBe(inWork);
    expect(runtime.session.operateVehiclePart(id, 'front_door_far')).toBeUndefined();
  });

  it('offers no working of a door under removal, only of another', () => {
    const { runtime, id } = stage({ absent: ['door_mirror_near'] });
    started(runtime, id, 'front_door_near');
    runtime.sim.actions.stop();

    expect(offersAt(runtime, id, 'front_door_near')).toMatchObject({ verbs: undefined, kit: undefined });
    expect(offersAt(runtime, id, 'front_door_far').verbs).toBeDefined();
  });

  it('offers nothing of a holder of several slots under removal', () => {
    const { runtime, id } = stage({ blueprint: 'held_rack' });
    // The holder is modelled where its own vehicle carries it, so the player stands there.
    const { min, max } = runtime.session.vehicleParts.partsOf(id).find((part) => part.fittingId === 'rack')!.boxes[0]!;
    runtime.player.body.pos = [(min[0] + max[0]) / 2 / scale.blockSize, spawn[1], max[2] / scale.blockSize + 1];
    const holder = fitted(runtime, id, 'rack')!;
    const slots = registry.items.get(holder.type)!.container!.pockets;
    const slot = slots[holder.pockets!.findIndex((pocket) => pocket.length > 0)]!.slot!;
    expect(offersAt(runtime, id, 'rack', slot).kit).toBeDefined();

    started(runtime, id, 'rack');
    runtime.sim.actions.stop();
    expect(offersAt(runtime, id, 'rack', slot).kit).toBeUndefined();
  });

  it.each(['front_seat_near', 'front_seat_far'])('lets nobody into %s under removal, and into the other', (seat) => {
    const { runtime, id } = stage();
    const other = seat === 'front_seat_near' ? 'front_seat_far' : 'front_seat_near';
    const free = stage();
    started(runtime, id, seat);
    runtime.sim.actions.stop();
    expect(offersAt(runtime, id, seat).admission).toBeUndefined();
    expect(offersAt(runtime, id, other).admission, 'as with no job').toEqual(
      offersAt(free.runtime, free.id, other).admission,
    );
    expect(runtime.session.seat.enter(id, seat)).toBe(inWork);
    expect(runtime.session.seat.enter(id, other), 'as with no job').toBe(
      free.runtime.session.seat.enter(free.id, other),
    );
  });

  it('lets nobody sit or move into a seat under removal from inside', () => {
    const probe = stage();
    expect(probe.runtime.session.seat.sit(probe.id)).toBe('seated');
    const driver = probe.runtime.session.seat.occupied!.fittingId;
    const passenger = driver === 'front_seat_near' ? 'front_seat_far' : 'front_seat_near';

    const beside = stage();
    started(beside.runtime, beside.id, passenger);
    beside.runtime.sim.actions.stop();
    expect(beside.runtime.session.seat.sit(beside.id)).toBe('seated');
    expect(beside.runtime.session.seat.move(beside.id, driver, passenger)).toBe(inWork);

    const taken = stage();
    started(taken.runtime, taken.id, driver);
    taken.runtime.sim.actions.stop();
    expect(taken.runtime.session.seat.sit(taken.id)).toBe('inWork');
  });
});

describe('a loaded cargo space', () => {
  const fittingId = 'fixture_cargo';
  /** A box van with a loaded space of the player's own, and the plans that take it off and put it back. */
  const loadedVan = () => {
    const { runtime, id } = stage({ blueprint: 'box_van', absent: ['box_cargo'], asInPlay: true });
    const { inventory } = runtime;
    const space = fitCargo(inventory, id, [2, 2, 2]);
    // The space is worked only from where its floor shows, so stand behind the van's open end, beside the space.
    const room = runtime.session.vehicleParts.partsOf(id).find((part) => part.fittingId === fittingId)!.reserved!;
    const behind = [room.min[0] - reachTuning(registry).reachMetres / 4, (room.min[2] + room.max[2]) / 2] as const;
    runtime.player.body.pos = [behind[0] / scale.blockSize, spawn[1], behind[1] / scale.blockSize];
    if (!inventory.add(inventory.create(fillerType), { kind: 'pocket', owner: space, pocket: 0 })) {
      throw new Error('Fixture load did not fit');
    }
    const at = vehicleOf(runtime, id).fittings.find((fitting) => fitting.id === fittingId)!;
    const target = { id: fittingId, ...copyVehicleWorkPlacement(at) };
    const plan = (operation: 'fit' | 'remove') => ({
      kind: 'partService' as const,
      site: {
        kind: 'vehicle' as const,
        vehicleId: id,
        // A fit says the size it marks out; a removal has none to say.
        target: operation === 'fit' ? { ...target, cargo: [...space.cargo!] as [number, number, number] } : target,
      },
      operation,
      part: space.type,
      ...(operation === 'fit' && { spare: space }),
      timeGameMinutes: inventory.vehiclePlacementService(id, target, space.uid)!.timeGameMinutes,
    });
    return { runtime, inventory, id, space, plan };
  };
  type Van = ReturnType<typeof loadedVan>;
  /** Every block of the laid floor that lies clear of all vehicles, filled until nothing more goes in. */
  const fillOpenGround = ({ inventory }: Van['runtime'], around: readonly (readonly [number, number, number])[]) => {
    for (const spot of around.filter((pos) => !inventory.underVehicle(pos))) {
      let filled = true;
      while (filled) {
        filled = inventory.add(inventory.create('wheel_205_55r16'), { kind: 'pile', pos: [...spot] });
      }
    }
  };
  const floorAround = (): [number, number, number][] => {
    const cells: [number, number, number][] = [];
    for (let dx = -FLOOR_BLOCKS; dx <= FLOOR_BLOCKS; dx++) {
      for (let dz = -FLOOR_BLOCKS; dz <= FLOOR_BLOCKS; dz++) {
        cells.push([Math.floor(spawn[0]) + dx, Math.floor(spawn[1]), Math.floor(spawn[2]) + dz]);
      }
    }
    return cells;
  };
  const pileOf = (runtime: Runtime, item: Item) => {
    const at = whereIs(runtime, item);
    if (at?.kind !== 'pile') {
      throw new Error('The space is not on the ground');
    }
    return at.pile.pos;
  };

  it('comes off clear of the finished vehicle, and is refused before any time with no such ground', () => {
    const van = loadedVan();
    const { runtime, space, plan, id } = van;
    expect(runtime.sim.actions.beginCraft(plan('remove'))).toBeUndefined();
    runFor(runtime, jobOn(runtime, id)!, 1);
    expect(runtime.inventory.underVehicle(pileOf(runtime, space))).toBe(false);

    const blocked = loadedVan();
    fillOpenGround(blocked.runtime, floorAround());
    expect(floorAround().some((pos) => blocked.inventory.underVehicle(pos))).toBe(true);
    expect(blocked.runtime.sim.actions.beginCraft(blocked.plan('remove'))).toBe(coreMessage(registry, 'noGroundRoom'));
    expect(jobOn(blocked.runtime, blocked.id)).toBeUndefined();
    expect(fitted(blocked.runtime, blocked.id, fittingId)).toBe(blocked.space);
  });

  it('stays in a cancelled fit rather than land under the vehicle', () => {
    const van = loadedVan();
    const { runtime, inventory, space, plan, id } = van;
    const fit = plan('fit');
    expect(runtime.sim.actions.beginCraft(plan('remove'))).toBeUndefined();
    runFor(runtime, jobOn(runtime, id)!, 1);
    expect(runtime.sim.actions.beginCraft(fit)).toBeUndefined();
    const work = jobOn(runtime, id)!;
    runtime.sim.actions.stop();

    // A spot the drop would take, said to be under a vehicle, with every other one full.
    const [under, ...others] = dropSpots(inventory.dropFeet()!);
    const standing = inventory.underVehicle;
    inventory.underVehicle = (pos) => standing(pos) || pos.every((value, axis) => value === under![axis]);
    fillOpenGround(runtime, others);
    expect(cancel(runtime, work)).toBe(coreMessage(registry, 'noGroundRoom'));
    expect(jobOn(runtime, id)).toBe(work);
    expect(work.work!.components).toEqual([space]);
  });
});

describe("a vehicle's work sites over a paused job", () => {
  const listed = (runtime: Runtime, id: number) =>
    listedVehicle(runtime.inventory, id, { crafting: runtime.session.crafting }).sites;

  it.each(['fit', 'remove'])(
    'lead with the site of a held %s, offering its progress, Continue and Cancel',
    async (operation) => {
      const { runtime, id } = stage({ absent: operation === 'fit' ? ['front_wheel_near'] : [] });
      const spare = operation === 'fit' ? made(runtime, 'wheel_205_55r16') : undefined;
      const work = started(runtime, id, 'front_wheel_near', spare);
      runFor(runtime, work, 0.5);
      runtime.sim.actions.stop();

      const loaded = await load(capture(runtime));
      const [first] = listed(loaded, id);
      expect(first!.id).toBe('front_wheel_near');
      expect(first!.services[0]!.row.progress).toBeDefined();
      expect(first!.services.map(({ start: sends, row }) => ({ sends, reason: row.reason }))).toEqual(
        ['continue', 'apart'].map((op) => ({
          sends: { kind: 'inventory.work', itemUid: work.uid, operation: op },
          reason: undefined,
        })),
      );
    },
  );

  it('refuses Cancel with its reason when the held spare has nowhere to go, keeping the job', () => {
    const { runtime, id } = stage({ absent: ['front_wheel_near'] });
    const spare = made(runtime, 'wheel_205_55r16');
    const work = started(runtime, id, 'front_wheel_near', spare);
    runtime.sim.actions.stop();
    for (const spot of dropSpots(runtime.inventory.dropFeet()!)) {
      let filled = true;
      while (filled) {
        filled = runtime.inventory.add(runtime.inventory.create('wheel_205_55r16'), { kind: 'pile', pos: spot });
      }
    }

    const { start: sent } = listed(runtime, id)[0]!.services.at(-1)!;
    expect(sent).toMatchObject({ kind: 'inventory.work', operation: 'apart' });
    expect(cancel(runtime, work)).toBe(coreMessage(registry, 'noGroundRoom'));
    expect(jobOn(runtime, id)).toBe(work);
    expect(work.work!.components).toEqual([spare]);
  });
});

it('saves a paused job on its vehicle with its progress and part, and finishes it after the load', async () => {
  const { runtime, id } = stage({ absent: ['front_wheel_near'] });
  const spare = made(runtime, 'wheel_205_55r16');
  const work = started(runtime, id, 'front_wheel_near', spare);
  runFor(runtime, work, 0.5);
  runtime.sim.actions.stop();

  const loaded = await load(capture(runtime));
  const held = jobOn(loaded, id)!;
  expect(held.work!.elapsed).toBe(work.work!.elapsed);
  expect(held.work!.components.map(({ uid }) => uid)).toEqual([spare.uid]);
  expect(resume(loaded, held)).toBeUndefined();
  runFor(loaded, held, 1);
  expect(fitted(loaded, id, 'front_wheel_near')?.uid).toBe(spare.uid);
  expect(jobOn(loaded, id)).toBeUndefined();
});

const OWN_JOB = /holds only its own part job/;
const TWICE = /Duplicate item id/;
const NO_PARTS = /Invalid saved vehicle form/;

describe('a malformed save', () => {
  type Saved = ReturnType<typeof capture>;
  const savedJob = () => {
    const { runtime, id } = stage({ absent: ['front_wheel_near'] });
    const spare = made(runtime, 'wheel_205_55r16');
    started(runtime, id, 'front_wheel_near', spare);
    runtime.sim.actions.stop();
    const snapshot = structuredClone(capture(runtime));
    const { vehicle } = snapshot.world.vehicles.instances.find((entry) => entry.id === id)!;
    return { snapshot, vehicle, spare };
  };
  const breaks: [string, (saved: ReturnType<typeof savedJob>) => void, RegExp][] = [
    [
      'names a site the vehicle lacks',
      ({ vehicle }) => {
        const { site } = vehicle.work!.work! as { site: { target: { id: string } } };
        site.target.id = 'no_such_site';
      },
      OWN_JOB,
    ],
    [
      'owns the held part twice',
      ({ snapshot, vehicle }) => {
        const [component] = vehicle.work!.work!.components;
        const pile = snapshot.character.inventory.piles[0]!;
        pile.items.push({ ...pile.items[0]!, item: structuredClone(component!) });
      },
      TWICE,
    ],
    [
      'puts a job on a vehicle with no part to hold it',
      ({ vehicle }) => {
        Reflect.deleteProperty(vehicle, 'fittings');
      },
      NO_PARTS,
    ],
  ];

  it.each(breaks)('that %s is refused', async (_, spoil, message) => {
    const saved = savedJob();
    await expect(load(saved.snapshot as Saved)).resolves.toBeDefined();
    spoil(saved);
    await expect(load(saved.snapshot as Saved)).rejects.toThrow(message);
  });
});
