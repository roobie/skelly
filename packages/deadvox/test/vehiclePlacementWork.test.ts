import type { Registry } from '@skelly/engine/content';
import type { ReplayActionPayload } from '@skelly/engine/input';
import { actionText } from '@skelly/engine/internal/core/actionText.ts';
import {
  boxRelation,
  boxSource,
  boxWithin,
  type ConvexPiece,
  convexPiece,
  piecesOverlap,
  type TurnedBox,
  transformSource,
} from '@skelly/engine/internal/core/convexQuery.ts';
import type { Vec3 } from '@skelly/engine/internal/core/coords.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { savedItemTree } from '@skelly/engine/internal/core/itemTree.ts';
import { bodyOverlapsBlock, bodyOverlapsPieces } from '@skelly/engine/internal/core/physics.ts';
import { simSeconds, simToGameSeconds } from '@skelly/engine/internal/core/time.ts';
import { legalAddonPlacements } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { VehicleObstacles } from '@skelly/engine/internal/core/vehicleObstacles.ts';
import { IDENTITY_POSE } from '@skelly/engine/internal/core/vehiclePose.ts';
import {
  vehiclePartCellsAt,
  vehiclePartHullsAt,
  vehiclePartSweep,
  vehiclePartSwing,
} from '@skelly/engine/internal/core/vehicleProjection.ts';
import { applyReplayActionPayload, isReplayActionPayload } from '@skelly/engine/internal/game/replayCommands.ts';
import { judgeVehiclePart } from '@skelly/engine/internal/game/vehiclePartAction.ts';
import type { Item } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import {
  assembledBuild,
  copyVehicleWorkPlacement,
  VehicleOccupancy,
  VehicleParts,
  type VehicleWorkPlacement,
  type VehicleWorkTarget,
} from '@skelly/engine/vehicles';
import { CHUNK } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { sizedPlacement } from './cargoFitSupport.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { fixtureIds } from './fixtures/capabilityIds.ts';
import {
  blockId,
  capture,
  contentLookup,
  createRuntime,
  encodeFixture,
  fixtureActorColumn,
  formatVersion,
  scale,
} from './snapshotTestSupport.ts';
import { near } from './stowedKitSupport.ts';
import { hullRegistry } from './vehicleHullSupport.ts';

const duration = 2;
/** The game time of work that takes `seconds` to play. */
const workTime = (seconds: number) => simToGameSeconds(BASE_CLOCK, simSeconds(seconds));
const service = {
  mount: 'fixture_mount',
  timeGameMinutes: workTime(duration),
  qualities: {},
};
const placement: VehicleWorkPlacement = { at: [0.25, 0.5, 0.75], supportedBy: ['support'], mirror: true };
const siteKey = 'fixture_site';
const fixtureRegistry = (): Registry => {
  const base = baseRegistry();
  const items = new Map(base.items);
  const wheel = items.get('wheel_205_55r16')!;
  items.set(wheel.id, { ...wheel, vehicle: { ...wheel.vehicle!, mount: service.mount } });
  const battery = items.get('car_battery')!;
  // The support provides the part's site, so the site keeps its name while the part is out.
  items.set(battery.id, {
    ...battery,
    vehicle: { ...battery.vehicle!, mount: service.mount, sites: { [siteKey]: 'Fixture site' } },
  });
  const vehicleBlueprints = new Map(base.vehicleBlueprints);
  for (const id of ['hatchback', 'pickup']) {
    vehicleBlueprints.set(id, {
      id,
      name: 'Fixture vehicle',
      fittings: [
        { id: 'support', part: 'car_battery', at: [0, 1, 0], supportedBy: [], service },
        {
          id: 'part',
          part: wheel.id,
          ...copyVehicleWorkPlacement(placement),
          service,
          site: { provider: battery.id, key: siteKey },
        },
      ],
    });
  }
  return { ...base, items, vehicleBlueprints };
};

/** The command the inspection list sends to fit the item at a vehicle site, or to remove the part there. */
const servicePayload = (
  work: 'install' | 'remove',
  vehicleId: number,
  site: VehicleWorkTarget,
  itemUid: number,
): Extract<ReplayActionPayload, { kind: 'craft.service-part' }> => ({
  kind: 'craft.service-part',
  target: { kind: 'vehicle', vehicleId, site },
  ...(work === 'install' ? { operation: 'fit', itemUid } : { operation: 'remove' }),
});

/** The refusal the inspection list shows for that command. */
const refusalFor = (runtime: ReturnType<typeof createRuntime>, payload: ReplayActionPayload) => {
  if (payload.kind !== 'craft.service-part') {
    throw new Error('Not a service command');
  }
  return runtime.session.crafting.previewPartService(payload)?.refusal;
};

const command = (runtime: ReturnType<typeof createRuntime>, payload: ReplayActionPayload) => {
  if (!isReplayActionPayload(payload)) {
    throw new Error('Malformed fixture command');
  }
  const unexpected = (): never => {
    throw new Error('Unexpected non-vehicle command');
  };
  return applyReplayActionPayload(payload, {
    inventory: runtime.inventory,
    queue: runtime.handling,
    quickbar: runtime.quickbar,
    operateVehiclePart: runtime.session.operateVehiclePart,
    enterSeat: runtime.session.seat.enter,
    moveSeat: runtime.session.seat.move,
    seatDoorway: () => undefined,
    craftTakeApartCell: unexpected,
    cutCell: unexpected,
    search: unexpected,
    work: unexpected,
    loadConsumable: unexpected,
    unloadConsumable: unexpected,
    toHands: unexpected,
    pickup: unexpected,
    interact: unexpected,
    lift: unexpected,
    useFurniture: unexpected,
    slide: unexpected,
    place: unexpected,
    turn: unexpected,
    tip: unexpected,
    clearDownedBody: unexpected,
    craftStart: unexpected,
    craftRepairEntity: unexpected,
    craftRepairCell: unexpected,
    craftTakeApartEntity: unexpected,
    craftServicePart: (request) => runtime.session.crafting.servicePart(request),
    craftContinue: unexpected,
    craftStop: unexpected,
    wait: unexpected,
    setWakeGameHour: unexpected,
    cancelItemThrow: unexpected,
    throwItem: unexpected,
    cancelCast: unexpected,
    commitCast: unexpected,
  });
};

/** A runtime with the player standing on a floor, and where a vehicle beside them is parked. */
const standing = (registry: Registry) => {
  const spawn: [number, number, number] = [
    fixtureActorColumn[0] * CHUNK + 8.5,
    (scale.maxCy - 1) * CHUNK + 1.0001,
    fixtureActorColumn[1] * CHUNK + 8.5,
  ];
  const runtime = createRuntime(undefined, false, undefined, { registry, spawn });
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      runtime.world.setBlock(
        Math.floor(spawn[0]) + dx,
        Math.floor(spawn[1]) - 1,
        Math.floor(spawn[2]) + dz,
        blockId('planks'),
      );
    }
  }
  // A part job wants empty hands apart from the spare. Their load goes aside, to leave the feet clear for parts.
  const { inventory } = runtime;
  const [x, y, z] = inventory.dropFeet()!;
  for (const held of [inventory.hands.left, inventory.hands.right]) {
    if (held && !inventory.move(held, { kind: 'pile', pos: [x, y, z - 2] }).ok) {
      throw new Error('Fixture hand did not empty');
    }
  }
  const spec = { origin: [spawn[0] + 1, spawn[1], spawn[2]] as [number, number, number], facing: 'n' as const };
  return { runtime, spawn, spec };
};

const fixture = (registry = fixtureRegistry()) => {
  const { runtime, spawn, spec } = standing(registry);
  const { inventory } = runtime;
  const hatchback = inventory.registerVehicle({ ...spec, blueprint: 'hatchback', placementKey: 'fixture.hatchback' });
  const pickup = inventory.registerVehicle(
    // Far enough that the player does not stand where its wheel goes.
    { ...spec, origin: [spawn[0] - 3, spawn[1], spawn[2]], blueprint: 'pickup', placementKey: 'fixture.pickup' },
    ['part'],
  );
  const part = inventory.vehicles.get(hatchback)!.fittings.find(({ id }) => id === 'part')!.item;
  const payload = (
    work: 'install' | 'remove',
    vehicleId: number,
    chosen: VehicleWorkPlacement & { cargo?: [number, number, number] } = placement,
    itemUid = part.uid,
  ) => {
    const size = chosen.cargo ? { cargo: chosen.cargo } : {};
    return servicePayload(work, vehicleId, { id: 'part', ...copyVehicleWorkPlacement(chosen), ...size }, itemUid);
  };
  return { runtime, registry, inventory, hatchback, pickup, part, payload };
};

describe('placement-carrying vehicle commands', () => {
  it('keeps one owner through a player-installed chain of parts and refuses removing its occupied support', () => {
    const registry = fixtureRegistry();
    const cell = registry.inventory.get(fixtureIds.player)!.cellMetres;
    const items = new Map(registry.items);
    // A part that goes on another of its kind, which no content part does.
    const shipped = items.get('mounting_plate')!;
    const plate = { ...shipped, id: 'fixture_riser' };
    items.set(plate.id, {
      ...plate,
      vehicle: {
        ...plate.vehicle!,
        addon: { requires: 'load_floor' },
        service: {
          mount: plate.vehicle!.mount!,
          timeGameMinutes: workTime(duration),
          qualities: {},
        },
      },
    });
    const models = new Map(registry.models);
    const model = models.get(plate.model!)!;
    const collision = Object.values(model.parts!).flatMap((body) => body.collision!);
    const span = (axis: 0 | 2) =>
      Math.max(...collision.map(({ max }) => max[axis])) - Math.min(...collision.map(({ min }) => min[axis]));
    const width = Math.ceil(span(0) / cell + 2) * cell;
    const depth = Math.ceil(span(2) / cell + 2) * cell;
    models.set('fixture_floor', {
      ...model,
      id: 'fixture_floor',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [width / 2, cell / 2, depth / 2],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [width, cell, depth] }],
        },
      },
    });
    items.set('fixture_floor', {
      ...plate,
      id: 'fixture_floor',
      model: 'fixture_floor',
      vehicle: { ...plate.vehicle!, addon: undefined, service: undefined },
    });
    // The pickup keeps the default fixture: absent its part it still has its support, as a build with parts must.
    const vehicleBlueprints = new Map(registry.vehicleBlueprints).set('hatchback', {
      id: 'hatchback',
      name: 'Fixture plate host',
      fittings: [{ id: 'part', part: 'fixture_floor', at: [0, 0, 0], supportedBy: [] }],
    });
    const { runtime, inventory, hatchback } = fixture({ ...registry, items, models, vehicleBlueprints });
    const plates = [inventory.create(plate.id), inventory.create(plate.id)];
    const pos = runtime.player.body.pos.map(Math.floor) as [number, number, number];
    for (const item of plates) {
      expect(inventory.add(item, { kind: 'pile', pos })).toBe(true);
    }
    const singleOwners = () => {
      const state = capture(runtime);
      const owned = [...savedItemTree(state.character.inventory, state.world.vehicles)];
      for (const item of plates) {
        expect(owned.filter(({ item: saved }) => saved.uid === item.uid)).toHaveLength(1);
      }
    };
    const targetFor = (item: Item, support: string, id: string): VehicleWorkTarget => {
      const listed = legalAddonPlacements(inventory.registry, item, inventory.vehicles.get(hatchback)!);
      const target = listed.find((entry) => entry.support === support)?.cells[0];
      expect(target).toBeDefined();
      return { id, ...target! };
    };
    const payload = (kind: 'install' | 'remove', item: Item, target: VehicleWorkTarget) =>
      servicePayload(kind, hatchback, target, item.uid);
    const work = (kind: 'install' | 'remove', item: Item, target: VehicleWorkTarget) => {
      expect(command(runtime, payload(kind, item, target))).toBeUndefined();
      singleOwners();
      runtime.sim.scheduler.advance(duration + 1);
      singleOwners();
      expect(inventory.locate(item)?.kind).toBe(kind === 'install' ? 'vehicle' : 'pile');
    };
    singleOwners();
    const [lower, upper] = plates as [Item, Item];
    const lowerTarget = targetFor(lower, 'part', 'lower');
    work('install', lower, lowerTarget);
    const upperTarget = targetFor(upper, 'lower', 'upper');
    work('install', upper, upperTarget);
    expect(command(runtime, payload('remove', lower, lowerTarget))).toBe(
      coreMessage(inventory.registry, 'partSupportsOthers'),
    );
    expect(runtime.sim.actions.snapshotState().job).toBeNull();
    singleOwners();
    work('remove', upper, upperTarget);
    work('remove', lower, lowerTarget);
    expect(inventory.vehicles.get(hatchback)!.fittings.map(({ id }) => id)).toEqual(['part']);
  });
  it('moves a factory cargo item to another legal cell through work with exactly one owner and removes it again', () => {
    const registry = fixtureRegistry();
    const cell = registry.inventory.get(fixtureIds.player)!.cellMetres;
    const items = new Map(registry.items);
    const models = new Map(registry.models);
    const floor = items.get('car_battery')!;
    const floorModel = models.get(floor.model!)!;
    models.set('fixture_floor', {
      ...floorModel,
      id: 'fixture_floor',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [0, 0, 0],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [4 * cell, cell, 3 * cell] }],
        },
      },
    });
    items.set('fixture_floor', {
      ...floor,
      id: 'fixture_floor',
      model: 'fixture_floor',
      vehicle: { ...floor.vehicle!, capabilities: ['structure', 'load_floor'] },
    });
    items.set('fixture_structure', {
      ...items.get('fixture_floor')!,
      id: 'fixture_structure',
      vehicle: { ...floor.vehicle!, capabilities: ['structure'] },
    });
    items.set('fixture_load', { ...floor, id: 'fixture_load', size: [1, 1], vehicle: undefined });
    const cargo = items.get('cargo_space')!;
    items.set(cargo.id, {
      ...cargo,
      vehicle: {
        ...cargo.vehicle!,
        mount: service.mount,
        service: { ...service, qualities: {} },
        addon: { requires: 'load_floor', openClearanceCells: 3 },
      },
    });
    const original: VehicleWorkPlacement = { at: [cell / 2, cell, cell / 2], supportedBy: ['support'] };
    const vehicleBlueprints = new Map(registry.vehicleBlueprints);
    for (const id of ['hatchback', 'pickup']) {
      vehicleBlueprints.set(id, {
        id,
        name: 'Fixture cargo vehicle',
        fittings: [
          { id: 'support', part: 'fixture_floor', at: [0, 0, 0], supportedBy: [] },
          { id: 'structure', part: 'fixture_structure', at: [-4 * cell, 0, 0], supportedBy: [] },
          { id: 'part', part: cargo.id, cargo: [1, 1, 1], ...original },
        ],
      });
    }
    const { runtime, inventory, hatchback, part, payload } = fixture({ ...registry, items, models, vehicleBlueprints });
    const outputOwner = () => {
      const state = capture(runtime);
      expect(
        [...savedItemTree(state.character.inventory, state.world.vehicles)].filter(({ item }) => item.uid === part.uid),
      ).toHaveLength(1);
    };
    const work = (kind: 'install' | 'remove', target: VehicleWorkPlacement) => {
      expect(command(runtime, payload(kind, hatchback, target))).toBeUndefined();
      runtime.sim.scheduler.advance(duration + 1);
      outputOwner();
    };
    // Off the vehicle only a loaded one keeps its size, so it has one to be fitted again by.
    expect(inventory.add(inventory.create('fixture_load', 1), { kind: 'pocket', owner: part, pocket: 0 })).toBe(true);
    work('remove', original);
    expect(inventory.locate(part)?.kind).toBe('pile');
    const listed = legalAddonPlacements(inventory.registry, part, inventory.vehicles.get(hatchback)!);
    const spot = listed.flatMap(({ cells }) => cells).find(({ at }) => at[0] !== original.at[0])!;
    expect(spot).toBeDefined();
    const chosen = sizedPlacement(inventory, hatchback, { support: 'support', at: spot.at }, part.cargo!);
    type Reason = 'gone' | 'partDoesNotFit' | 'partNeedsSupport';
    // The command finds a filled site gone before the transfer can judge the part for it.
    const refusals: [VehicleWorkTarget, command: Reason, transfer: Reason][] = [
      [{ ...chosen, id: 'support' }, 'gone', 'partDoesNotFit'],
      [{ ...chosen, id: 'part', supportedBy: ['structure'] }, 'partNeedsSupport', 'partNeedsSupport'],
      [{ ...chosen, id: 'part', supportedBy: ['part'] }, 'partNeedsSupport', 'partNeedsSupport'],
    ];
    for (const [target, reason, transferReason] of refusals) {
      const refusal = coreMessage(inventory.registry, reason);
      const sent = servicePayload('install', hatchback, target, part.uid);
      expect(refusalFor(runtime, sent)).toBe(refusal);
      expect(command(runtime, sent)).toBe(refusal);
      expect(
        inventory.vehicleTransfer({
          kind: 'install',
          vehicleId: hatchback,
          fittingId: target.id,
          itemUid: part.uid,
          placement: target,
        }),
      ).toBe(coreMessage(inventory.registry, transferReason));
      expect(runtime.sim.actions.snapshotState().job).toBeNull();
      expect(inventory.locate(part)?.kind).toBe('pile');
    }
    work('install', chosen);
    expect(inventory.locate(part)).toMatchObject({ kind: 'vehicle', vehicleId: hatchback });
    const pile = inventory.pileAt(runtime.player.body.pos.map(Math.floor) as [number, number, number]);
    expect(pile?.items.some(({ item }) => item.uid === part.uid) ?? false).toBe(false);
    const fitted = inventory.vehicles.get(hatchback)!.fittings.find(({ item }) => item.uid === part.uid)!;
    expect(copyVehicleWorkPlacement(fitted)).toEqual(spot);
    work('remove', spot);
    expect(inventory.locate(part)?.kind).toBe('pile');
    expect(inventory.vehicles.get(hatchback)!.fittings.some(({ item }) => item.uid === part.uid)).toBe(false);
    // It keeps its footprint; in the open its height is as much as the fixture's space asks to be clear.
    expect(part.cargo).toEqual([1, 3, 1]);
  });
  it('moves one service UID hatchback to inventory to pickup with exactly one owner, retaining placement through save', async () => {
    const { runtime, registry, inventory, hatchback, pickup, part, payload } = fixture();
    const owner = (expected: 'vehicle' | 'pile' | 'work', vehicleId?: number) => {
      const state = capture(runtime);
      // Read from the live builds, since an untouched one is saved without its parts.
      const matches = [...savedItemTree(state.character.inventory, inventory.vehicles.snapshotState())].filter(
        ({ item }) => item.uid === part.uid,
      );
      expect(matches).toHaveLength(1);
      expect(inventory.locate(part)).toMatchObject({
        kind: expected,
        ...(vehicleId === undefined ? {} : { vehicleId }),
      });
    };
    owner('vehicle', hatchback);
    expect(command(runtime, payload('remove', hatchback))).toBeUndefined();
    owner('vehicle', hatchback);
    runtime.sim.scheduler.advance(duration + 1);
    owner('pile');
    expect(command(runtime, payload('install', pickup))).toBeUndefined();
    owner('work');
    runtime.sim.scheduler.advance(0.5);
    const saved = await decodeSave(await encodeFixture(capture(runtime)), { version: formatVersion, contentLookup });
    const resumed = createRuntime(saved.snapshot, false, undefined, { registry });
    expect(resumed.sim.actions.job).toMatchObject({ jobType: 'craft' });
    expect(resumed.inventory.vehicles.get(pickup)!.work).toBeDefined();
    runtime.sim.scheduler.advance(duration + 1);
    resumed.sim.scheduler.advance(duration + 1);
    owner('vehicle', pickup);
    const fitted = inventory.vehicles.get(pickup)!.fittings.find(({ item }) => item.uid === part.uid)!;
    expect(copyVehicleWorkPlacement(fitted)).toEqual(placement);
    expect(resumed.inventory.vehicles.snapshotState()).toEqual(inventory.vehicles.snapshotState());
    const completed = await decodeSave(await encodeFixture(capture(runtime)), {
      version: formatVersion,
      contentLookup,
    });
    expect(completed.snapshot.world.vehicles).toEqual(capture(runtime).world.vehicles);
  });

  it('uses authored site requirements instead of the part requirements', () => {
    const registry = fixtureRegistry();
    const items = new Map(registry.items);
    const wheel = items.get('wheel_205_55r16')!;
    items.set(wheel.id, {
      ...wheel,
      vehicle: {
        ...wheel.vehicle!,
        service: {
          mount: service.mount,
          timeGameMinutes: workTime(duration * 3),
          qualities: { wrenching: 5 },
        },
      },
    });
    const { runtime, inventory, hatchback, part, payload } = fixture({ ...registry, items });
    expect(inventory.vehicleService(hatchback, 'part', part.uid)).toEqual({
      mount: service.mount,
      timeGameMinutes: service.timeGameMinutes,
      qualities: service.qualities,
    });
    expect(command(runtime, payload('remove', hatchback))).toBeUndefined();
    runtime.sim.scheduler.advance(duration + 1);
    expect(inventory.locate(part)?.kind).toBe('pile');
  });

  it('refuses changed cells, wrong mounts and unapproved supports identically in commands and inspection admission', () => {
    const { runtime, inventory, hatchback, pickup, part, payload } = fixture();
    expect(command(runtime, payload('remove', hatchback))).toBeUndefined();
    runtime.sim.scheduler.advance(duration + 1);
    const before = inventory.vehicles.snapshotState();
    const invalid: VehicleWorkPlacement[] = [
      { ...placement, at: [placement.at[0] + 1, placement.at[1], placement.at[2]] },
      { ...placement, supportedBy: [] },
      { ...placement, mirror: undefined },
    ];
    for (const chosen of invalid) {
      const refusal = refusalFor(runtime, payload('install', pickup, chosen));
      expect(refusal).toBe(coreMessage(inventory.registry, 'partDoesNotFit'));
      expect(command(runtime, payload('install', pickup, chosen))).toBe(refusal);
      expect(
        inventory.vehicleTransfer({
          kind: 'install',
          vehicleId: pickup,
          fittingId: 'part',
          itemUid: part.uid,
          placement: chosen,
        }),
      ).toBe(refusal);
    }
    const wrong = inventory.create('rag');
    expect(
      inventory.add(wrong, { kind: 'pile', pos: runtime.player.body.pos.map(Math.floor) as [number, number, number] }),
    ).toBe(true);
    const wrongCommand = payload('install', pickup, placement, wrong.uid);
    expect(command(runtime, wrongCommand)).toBe(refusalFor(runtime, wrongCommand));
    expect(command(runtime, wrongCommand)).toBe(coreMessage(inventory.registry, 'partDoesNotFit'));
    expect(runtime.sim.actions.snapshotState().job).toBeNull();
    expect(inventory.vehicles.snapshotState()).toEqual(before);
    expect(inventory.locate(part)?.kind).toBe('pile');
  });

  it('refuses a free placement without part requirements and removing a supporting part before work starts', () => {
    const { runtime, inventory, hatchback, part } = fixture();
    const fitted = inventory.vehicles.get(hatchback)!.fittings.find(({ id }) => id === 'support')!;
    expect(
      command(
        runtime,
        servicePayload('remove', hatchback, { id: fitted.id, ...copyVehicleWorkPlacement(fitted) }, fitted.item.uid),
      ),
    ).toBe(coreMessage(inventory.registry, 'partSupportsOthers'));
    expect(runtime.sim.actions.snapshotState().job).toBeNull();
    const loose = inventory.create(part.type);
    expect(inventory.add(loose, { kind: 'pile', pos: inventory.dropFeet()! })).toBe(true);
    expect(inventory.vehiclePlacementService(hatchback, { id: 'free', ...placement }, loose.uid)).toBeUndefined();
    expect(
      command(runtime, servicePayload('install', hatchback, { id: 'free', ...placement }, loose.uid)),
    ).toBeDefined();
    expect(runtime.sim.actions.snapshotState().job).toBeNull();
  });

  it('rejects malformed placement payloads before dispatch', () => {
    const site = { id: 'fixture', ...placement };
    const payload = servicePayload('install', 1, site, 2);
    expect(isReplayActionPayload(payload)).toBe(true);
    for (const invalid of [
      { at: [1, 2] },
      { at: [0, Number.NaN, 0] },
      { supportedBy: ['a', 'a'] },
      { supportedBy: [1] },
      { supportedBy: ['not an id!'] },
      { mirror: false },
      { mirror: undefined },
      { at: undefined },
      { id: '' },
      { id: 'not an id!' },
      { extra: 1 },
    ]) {
      const target = { kind: 'vehicle', vehicleId: 1, site: { ...site, ...invalid } };
      expect(isReplayActionPayload({ ...payload, target })).toBe(false);
    }
  });
});

/** Feet positions on a tenth-block grid within a block of `centre`, level with it. */
const spotsAround = ([x, y, z]: Vec3): Vec3[] =>
  Array.from({ length: 21 }, (_, dx) =>
    Array.from({ length: 21 }, (__, dz): Vec3 => [x + (dx - 10) / 10, y, z + (dz - 10) / 10]),
  ).flat();

/**
 * The shipped cars parked round the player, with a wrench and a jack at their feet and every wheel service cut to the
 * fixture's duration, since the content's own time is not under test.
 */
const carPark = ({ withJack = true } = {}) => {
  const shipped = baseRegistry();
  const vehicleBlueprints = new Map(
    [...shipped.vehicleBlueprints].map(([id, blueprint]) => [
      id,
      {
        ...blueprint,
        fittings: blueprint.fittings.map((fitting) =>
          fitting.service
            ? { ...fitting, service: { ...fitting.service, timeGameMinutes: workTime(duration) } }
            : fitting,
        ),
      },
    ]),
  );
  const { runtime, spawn, spec } = standing({ ...shipped, vehicleBlueprints });
  const { inventory } = runtime;
  const feet = { kind: 'pile' as const, pos: spawn.map(Math.floor) as [number, number, number] };
  inventory.add(inventory.create('wrench'), feet);
  if (withJack) {
    inventory.add(inventory.create('scissor_jack'), feet);
  }
  // Side by side with the player between them, so neither build stands on the player or the tools.
  const park = (blueprint: string, dz: number, absent: readonly string[] = [], placementKey = `fixture.${blueprint}`) =>
    inventory.registerVehicle(
      { ...spec, origin: [spawn[0], spawn[1], spawn[2] + dz], blueprint, placementKey },
      absent,
    );
  const fitted = (vehicleId: number, fittingId: string) =>
    inventory.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === fittingId)!;
  /** One wheel service by command, at the placement its site holds while filled, worked through to its end. */
  const work = (
    kind: 'install' | 'remove',
    vehicleId: number,
    fittingId: string,
    { uid }: Item,
  ): ReturnType<typeof command> => {
    const site = inventory.vehicles.get(vehicleId)!.sites.find(({ id }) => id === fittingId)!;
    const target = { id: fittingId, ...copyVehicleWorkPlacement(site) };
    const refusal = command(runtime, servicePayload(kind, vehicleId, target, uid));
    runtime.sim.scheduler.advance(duration + 1);
    return refusal;
  };
  // A wheel fills much of a pile, so each one taken off is laid aside before the next lands at the feet.
  let aside = 0;
  const takeOff = (vehicleId: number, fittingId: string): Item => {
    const { item } = fitted(vehicleId, fittingId);
    const refusal = work('remove', vehicleId, fittingId, item);
    // Checked before the move aside, which would otherwise lift a wheel that never came off.
    if (refusal !== undefined || inventory.locate(item)?.kind !== 'pile') {
      throw new Error(`${fittingId} did not come off: ${String(refusal)}`);
    }
    aside += 1;
    inventory.move(item, { kind: 'pile', pos: [feet.pos[0] + aside, feet.pos[1], feet.pos[2]] });
    return item;
  };
  return { runtime, inventory, feet, park, fitted, work, takeOff };
};

/** The largest component difference, relative to the size of the whole value. */
const relativeError = (actual: readonly number[], expected: readonly number[]) =>
  Math.max(...expected.map((value, i) => Math.abs(actual[i]! - value))) / Math.hypot(...expected);

describe('swapping wheels between shipped cars', () => {
  it('refuses to take off or fit a wheel without a jack in reach, though the wrench is there', () => {
    const { inventory, feet, park, fitted, work } = carPark({ withJack: false });
    const saloon = park('saloon', -4, ['front_wheel_far']);
    const noJack = coreMessage(inventory.registry, 'toolNotInReach', { quality: 'jacking' });
    const { item } = fitted(saloon, 'front_wheel_near');
    const loose = inventory.create('wheel_205_55r16');
    expect(inventory.add(loose, { kind: 'pile', pos: [feet.pos[0] + 1, feet.pos[1], feet.pos[2]] })).toBe(true);

    expect(work('remove', saloon, 'front_wheel_near', item)).toBe(noJack);
    expect(inventory.locate(item)?.kind).toBe('vehicle');
    expect(work('install', saloon, 'front_wheel_far', loose)).toBe(noJack);
    expect(inventory.locate(loose)?.kind).toBe('pile');

    expect(inventory.add(inventory.create('scissor_jack'), feet)).toBe(true);
    expect(work('install', saloon, 'front_wheel_far', loose)).toBeUndefined();
  });

  it('moves a wheel onto another car with its hub, under one owner, leaving that car the physics it had', () => {
    const { runtime, inventory, park, fitted, work, takeOff } = carPark();
    // The same physics can only be asked of a donor that rolls on the same wheel, so a second saloon gives it.
    const donor = park('saloon', 4, [], 'fixture.donor');
    const saloon = park('saloon', -4);
    const before = assembledBuild(runtime.inventory.registry, inventory.vehicles.get(saloon)!);

    takeOff(saloon, 'front_wheel_near');
    const wheel = takeOff(donor, 'front_wheel_near');
    expect(work('install', saloon, 'front_wheel_near', wheel)).toBeUndefined();

    expect(fitted(saloon, 'front_wheel_near').item.uid).toBe(wheel.uid);
    const state = capture(runtime);
    const owners = [...savedItemTree(state.character.inventory, state.world.vehicles)].filter(
      ({ item }) => item.uid === wheel.uid,
    );
    expect(owners).toHaveLength(1);
    expect(inventory.locate(wheel)).toMatchObject({ kind: 'vehicle', vehicleId: saloon });

    const after = assembledBuild(runtime.inventory.registry, inventory.vehicles.get(saloon)!);
    // 1e-9 allows for the order of a sum and nothing else.
    expect(relativeError([after.massKg], [before.massKg])).toBeLessThanOrEqual(1e-9);
    expect(relativeError(after.centreOfMass, before.centreOfMass)).toBeLessThanOrEqual(1e-9);
    expect(relativeError(after.inertiaDiagonal, before.inertiaDiagonal)).toBeLessThanOrEqual(1e-9);
    expect(after.fittings).toHaveLength(before.fittings.length);
    for (const old of before.fittings) {
      const now = after.fittings.find(({ id }) => id === old.id)!;
      expect(now.part).toBe(old.part);
      expect(relativeError([now.massKg], [old.massKg])).toBeLessThanOrEqual(1e-9);
      expect(relativeError(now.centreOfMass, old.centreOfMass)).toBeLessThanOrEqual(1e-9);
    }
  });

  it('completes a car parked with a wheel gone with a wheel from another car', () => {
    const { inventory, park, fitted, work, takeOff } = carPark();
    const donor = park('hatchback', 4);
    const saloon = park('saloon', -4, ['front_wheel_far']);

    const wheel = takeOff(donor, 'front_wheel_near');
    expect(work('install', saloon, 'front_wheel_far', wheel)).toBeUndefined();

    expect(fitted(saloon, 'front_wheel_far').item.uid).toBe(wheel.uid);
    expect(inventory.locate(wheel)).toMatchObject({ kind: 'vehicle', vehicleId: saloon });
  });

  it('refuses a wheel of another hub by both mounts, and fits that car its own spare from the hand', () => {
    const { inventory, park, fitted, work, takeOff } = carPark();
    const fieldCar = park('classic_4x4', 4);
    const saloon = park('saloon', -4);
    const own = takeOff(saloon, 'front_wheel_near');
    const foreign = takeOff(fieldCar, 'front_wheel_near');

    const mount = (mountId: string) => inventory.registry.vehicleMounts.get(mountId)!.name;
    expect(work('install', saloon, 'front_wheel_near', foreign)).toBe(
      coreMessage(inventory.registry, 'wrongMount', { part: mount('hub_5x165'), place: mount('hub_5x112') }),
    );
    // A taken place is refused as taken, whatever goes at it.
    const taken = inventory.vehicles.get(saloon)!.sites.find(({ id }) => id === 'front_wheel_far')!;
    expect(inventory.vehiclePlacementRefusal(saloon, taken, foreign.uid)).toBe(
      coreMessage(inventory.registry, 'partDoesNotFit'),
    );
    expect(inventory.locate(foreign)?.kind).toBe('pile');
    expect(work('install', saloon, 'front_wheel_near', own)).toBeUndefined();

    const spare = fitted(fieldCar, 'spare_wheel').item.pockets!.flat()[0]!.item;
    expect(inventory.move(spare, { kind: 'hand', side: 'left' }).ok).toBe(true);
    expect(work('install', fieldCar, 'front_wheel_near', spare)).toBeUndefined();
    expect(fitted(fieldCar, 'front_wheel_near').item.uid).toBe(spare.uid);
  });
});

describe('vehicle part opening command', () => {
  it('opens a shut part and shuts it again once its handling is done, and refuses a part out of reach', () => {
    const registry = baseRegistry();
    const { runtime, spec } = standing(registry);
    const { inventory } = runtime;
    const vehicleId = inventory.registerVehicle({ ...spec, blueprint: 'hatchback', placementKey: 'fixture.hatchback' });
    const { fittingId, handlingSimSeconds } = inventory.vehicles
      .get(vehicleId)!
      .fittings.map(({ id, item }) => ({ fittingId: id, ...registry.items.get(item.type)!.vehicle!.opening }))
      .find((fitting) => fitting.handlingSimSeconds !== undefined)!;
    const payload: ReplayActionPayload = { kind: 'vehicle.part', vehicleId, fittingId };
    const isOpen = () => inventory.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === fittingId)!.open === true;
    expect(isReplayActionPayload(payload)).toBe(true);

    for (const opened of [true, false]) {
      expect(command(runtime, payload)).toBeUndefined();
      runtime.sim.scheduler.advance(handlingSimSeconds! / 2);
      expect(isOpen()).toBe(!opened);
      runtime.sim.scheduler.advance(handlingSimSeconds!);
      expect(isOpen()).toBe(opened);
    }

    const far = standing(registry);
    const distant = far.runtime.inventory.registerVehicle({
      ...far.spec,
      origin: [far.spec.origin[0] + CHUNK, far.spec.origin[1], far.spec.origin[2]],
      blueprint: 'hatchback',
      placementKey: 'fixture.distant',
    });
    expect(command(far.runtime, { ...payload, vehicleId: distant })).toBe(coreMessage(registry, 'tooFar'));
    for (const invalid of [{ fittingId: '' }, { vehicleId: 0 }, { extra: true }]) {
      expect(isReplayActionPayload({ ...payload, ...invalid })).toBe(false);
    }
  });

  /**
   * A parked hatchback beside the player, one of its doors, and that door's command run to its end: what the command
   * refused at once, and what its handling refused when done.
   */
  const door = () => {
    const registry = baseRegistry();
    const { runtime, spec } = standing(registry);
    const { inventory } = runtime;
    // Without the parcel shelf, which lies under the tailgate, the tailgate has cells to itself in each pose.
    const vehicleId = inventory.registerVehicle(
      { ...spec, blueprint: 'hatchback', placementKey: 'fixture.hatchback' },
      ['parcel_shelf'],
    );
    const fittingId = inventory.vehicles
      .get(vehicleId)!
      .fittings.find(
        ({ item }) => registry.items.get(item.type)!.vehicle!.opening?.handlingSimSeconds !== undefined,
      )!.id;
    const cellsAt = (clock: number) =>
      vehiclePartCellsAt(registry, inventory.vehicles, scale.blockSize, { vehicleId, fittingId, clock });
    const isOpen = () => inventory.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === fittingId)!.open === true;
    const operate = () => ({
      refused: command(runtime, { kind: 'vehicle.part', vehicleId, fittingId }),
      failed: runtime.handling.tick(runtime.handling.remaining).failed.map(({ reason }) => reason),
    });
    const { inTheWay } = actionText(registry).vehicleParts;
    return { registry, runtime, vehicleId, fittingId, cellsAt, isOpen, operate, inTheWay };
  };

  it('refuses to open a part whose swing meets a block it stands clear of both shut and open', () => {
    const { runtime, cellsAt, isOpen, operate, inTheWay } = door();
    const key = (cell: readonly number[]) => cell.join(',');
    const atRest = new Set([...cellsAt(0), ...cellsAt(1)].map(key));
    // Where the part stands halfway, not where the sweep under test says it passes.
    const midSwing = cellsAt(0.5).find(
      (cell) =>
        !(atRest.has(key(cell)) || bodyOverlapsBlock(runtime.player.body, cell)) &&
        runtime.world.getBlock(...cell) === 0,
    );
    expect(midSwing, 'a cell only the swing passes through').toBeDefined();

    runtime.world.setBlock(...midSwing!, blockId('planks'));
    expect(operate()).toEqual({ refused: undefined, failed: [inTheWay.other] });
    expect(isOpen()).toBe(false);

    runtime.world.setBlock(...midSwing!, 0);
    expect(operate()).toEqual({ refused: undefined, failed: [] });
    expect(isOpen()).toBe(true);
  });

  it('refuses to open a part whose swing passes through something between two looks a cell of travel apart', () => {
    const { registry, runtime, vehicleId, fittingId } = door();
    const { inventory, player } = runtime;
    const hullsAt = (clock: number) =>
      vehiclePartHullsAt(registry, inventory.vehicles, scale.blockSize, { vehicleId, fittingId, clock });
    // The vertex that travels furthest from shut to open, and how far it goes along its arc.
    const poses = Array.from({ length: 21 }, (_, at) => hullsAt(at / 20));
    const paths = poses[0]!.flatMap(({ vertices }, index) =>
      vertices.map((_, corner) => {
        const points = poses.map((hulls) => hulls[index]!.vertices[corner]!);
        const length = points
          .slice(1)
          .reduce((sum, point, at) => sum + Math.hypot(...point.map((v, axis) => v - points[at]![axis]!)), 0);
        return { piece: index, vertex: corner, travel: length };
      }),
    );
    const { piece, vertex, travel } = paths.toSorted((a, b) => b.travel - a.travel)[0]!;
    const looks = Math.ceil(travel / scale.blockSize);
    const between = (Math.floor(looks / 2) + 0.5) / looks;
    const [x, y, z] = hullsAt(between)[piece]!.vertices[vertex]!;
    const pin = convexPiece(
      boxSource({ min: [x - 0.005, y - 0.005, z - 0.005], max: [x + 0.005, y + 0.005, z + 0.005] }),
    );
    for (const clock of [0, between - 0.5 / looks, between + 0.5 / looks, 1]) {
      expect(
        hullsAt(clock).some((hull) => piecesOverlap(hull, pin)),
        `the pose at ${clock} misses it`,
      ).toBe(false);
    }
    const opens = (inTheWay: readonly ConvexPiece[]): boolean =>
      judgeVehiclePart(
        {
          inventory,
          blockSize: scale.blockSize,
          solid: () => false,
          slope: () => undefined,
          standingPieces: () => inTheWay,
          seatClosures: () => undefined,
          player: () => player.body,
          others: () => [],
        },
        vehicleId,
        fittingId,
      ).ok;
    expect(opens([]), 'with nothing in the way').toBe(true);
    expect(opens([pin])).toBe(false);
    runtime.inventory.vehicles.setOpen(registry, vehicleId, fittingId, true);
    expect(opens([]), 'shutting with nothing in the way').toBe(true);
    expect(opens([pin]), 'shutting through what stands between the two').toBe(false);
  });

  it('refuses to open a part into a building door left open across its way, which fills no cell', () => {
    // A door on an upright hinge, whose arc bulges past both where it starts and where it stops.
    const registry = baseRegistry();
    const { runtime, spec } = standing(registry);
    const { inventory } = runtime;
    const { entities, vehicles } = inventory;
    const vehicleId = inventory.registerVehicle({ ...spec, blueprint: 'saloon', placementKey: 'fixture.saloon' });
    const fittingId = 'front_door_near';
    const hullsAt = (clock: number) =>
      vehiclePartHullsAt(registry, vehicles, scale.blockSize, { vehicleId, fittingId, clock });
    const [ends, middle] = [[...hullsAt(0), ...hullsAt(1)], hullsAt(0.5)];
    const leaves = new VehicleObstacles({ registry, entities, vehicles, blockSize: scale.blockSize });
    const around = {
      min: middle[0]!.bounds.min.map((value) => value - 4) as Vec3,
      max: middle[0]!.bounds.max.map((value) => value + 4) as Vec3,
    };
    const cell = middle[0]!.bounds.min.map((value) => Math.floor(value / scale.blockSize));
    const offsets = [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5];
    const spots = offsets.flatMap((dx) =>
      offsets.flatMap((dz) =>
        (['n', 'e', 's', 'w'] as const).map((facing) => ({
          pos: [cell[0]! + dx, cell[1]!, cell[2]! + dz] as Vec3,
          facing,
        })),
      ),
    );
    // A leaf that stands in the way halfway and clear of the part both shut and open.
    const stands = spots.some(({ pos, facing }) => {
      const piece = entities.add({ type: 'wood_door', pos, size: [2, 4, 1], facing });
      if (!piece) {
        return false;
      }
      entities.setOpen(piece, true);
      const leaf = leaves.swungNear(around);
      const across =
        leaf.some((panel) => middle.some((hull) => piecesOverlap(hull, panel))) &&
        !leaf.some((panel) => ends.some((hull) => piecesOverlap(hull, panel, 0.05)));
      if (!across) {
        entities.remove(piece);
      }
      return across;
    });
    expect(stands, 'a door whose leaf alone crosses the swing').toBe(true);
    command(runtime, { kind: 'vehicle.part', vehicleId, fittingId });
    expect(runtime.handling.tick(runtime.handling.remaining).failed.map(({ reason }) => reason)).toEqual([
      actionText(registry).vehicleParts.inTheWay.other,
    ]);
    expect(vehicles.get(vehicleId)!.fittings.find(({ id }) => id === fittingId)!.open).not.toBe(true);
  });

  /**
   * A car door standing open with a wall flat against one of its broad faces, pressed `pressed` metres into it as the
   * solver leaves what rests on something. `outer` is the face that leads as the door opens.
   */
  const againstWall = (side: 'outer' | 'inner') => {
    const registry = baseRegistry();
    const { runtime, spec } = standing(registry);
    const { inventory, player } = runtime;
    const vehicleId = inventory.registerVehicle({ ...spec, blueprint: 'saloon', placementKey: 'fixture.saloon' });
    const fittingId = 'front_door_near';
    const at = (clock: number) =>
      vehiclePartHullsAt(registry, inventory.vehicles, scale.blockSize, { vehicleId, fittingId, clock });
    const open = at(1);
    const middleOf = (pieces: readonly ConvexPiece[]): Vec3 => {
      const vertices = pieces.flatMap((piece) => piece.vertices);
      return [0, 1, 2].map((axis) => vertices.reduce((sum, v) => sum + v[axis]!, 0) / vertices.length) as Vec3;
    };
    // The way its middle is going as it comes to its stop, which is square to its broad faces.
    const [from, to] = [middleOf(at(0.98)), middleOf(open)];
    const opened: Vec3 = [to[0] - from[0], 0, to[2] - from[2]];
    // The level face of the open part that looks furthest that way, or furthest back.
    const sign = side === 'outer' ? 1 : -1;
    const facing = (plane: ConvexPiece['planes'][number]) =>
      sign * (plane.normal[0] * opened[0] + plane.normal[2] * opened[2]);
    const [{ normal }] = open
      .flatMap((piece) => piece.planes)
      .filter((plane) => Math.abs(plane.normal[1]) < 1e-9)
      .toSorted((a, b) => facing(b) - facing(a)) as [ConvexPiece['planes'][number]];
    const along = (v: Vec3) => v[0] * normal[0] + v[2] * normal[2];
    const pressed = 5e-4;
    const face = Math.max(...open.flatMap((piece) => piece.vertices.map(along))) - pressed;
    const [half, deep] = [3, 0.25];
    const offset = face + deep - along(to);
    const centre: Vec3 = [to[0] + normal[0] * offset, to[1], to[2] + normal[2] * offset];
    const turn = (x: number, z: number): Vec3 => [
      centre[0] + normal[0] * x - normal[2] * z,
      0,
      centre[2] + normal[2] * x + normal[0] * z,
    ];
    const box = boxSource({ min: [-deep, -half, -half], max: [deep, half, half] });
    const wall = convexPiece(
      transformSource(box, ([x, y, z]) => {
        const [wx, , wz] = turn(x, z);
        return [wx, centre[1] + y, wz];
      }),
    );
    inventory.vehicles.setOpen(registry, vehicleId, fittingId, true);
    const judge = () =>
      judgeVehiclePart(
        {
          inventory,
          blockSize: scale.blockSize,
          solid: () => false,
          slope: () => undefined,
          standingPieces: () => [wall],
          seatClosures: () => undefined,
          player: () => player.body,
          others: () => [],
        },
        vehicleId,
        fittingId,
      );
    return { wall, open, judge };
  };

  it('shuts a part that rests against a wall, drawing it off', () => {
    const { wall, open, judge } = againstWall('outer');
    expect(
      open.some((piece) => piecesOverlap(piece, wall)),
      'the open part presses into the wall',
    ).toBe(true);
    expect(judge().ok).toBe(true);
  });

  it('refuses to shut a part further into a wall it rests against', () => {
    const { wall, open, judge } = againstWall('inner');
    expect(
      open.some((piece) => piecesOverlap(piece, wall)),
      'the open part presses into the wall',
    ).toBe(true);
    expect(judge()).toMatchObject({ ok: false, struck: true });
  });

  it('refuses to shut a part a ramp stands in the way of', () => {
    const { registry, runtime, vehicleId, fittingId } = door();
    const { inventory, player } = runtime;
    const [there] = vehiclePartHullsAt(registry, inventory.vehicles, scale.blockSize, {
      vehicleId,
      fittingId,
      clock: 0.5,
    });
    const cell = there!.bounds.min.map((value, axis) =>
      Math.floor((value + there!.bounds.max[axis]!) / 2 / scale.blockSize),
    );
    inventory.vehicles.setOpen(registry, vehicleId, fittingId, true);
    const judge = (ramped: boolean) =>
      judgeVehiclePart(
        {
          inventory,
          blockSize: scale.blockSize,
          solid: () => false,
          slope: (x, y, z) =>
            ramped && x === cell[0] && y === cell[1] && z === cell[2]
              ? { x, y: y - 1, z, rises: [1, 1, 1, 1], diagonal: 0, raised: blockId('planks') }
              : undefined,
          standingPieces: () => [],
          seatClosures: () => undefined,
          player: () => player.body,
          others: () => [],
        },
        vehicleId,
        fittingId,
      ).ok;
    expect(judge(false), 'with no ramp').toBe(true);
    expect(judge(true)).toBe(false);
  });

  it('shuts a parked part past a body between its open and shut places, which refuses it opening or under way', () => {
    // A door on an upright hinge, whose arc bulges past both where it starts and where it stops.
    const registry = baseRegistry();
    const { runtime, spec } = standing(registry);
    const { inventory, player } = runtime;
    const { vehicles } = inventory;
    const vehicleId = inventory.registerVehicle({ ...spec, blueprint: 'saloon', placementKey: 'fixture.saloon' });
    const fittingId = 'front_door_near';
    const hullsAt = (clock: number) =>
      vehiclePartHullsAt(registry, vehicles, scale.blockSize, { vehicleId, fittingId, clock });
    const [ends, between] = [[...hullsAt(0), ...hullsAt(1)], hullsAt(0.5)];
    // Narrow, so it fits where the shut and the open part leave room and the way between does not.
    const standingAt = (pos: Vec3) => ({ ...player.body, pos, halfWidth: 0.05 });
    const spot = vehiclePartCellsAt(registry, vehicles, scale.blockSize, { vehicleId, fittingId, clock: 0.5 })
      .flatMap(([x, y, z]) => spotsAround([x + 0.5, y, z + 0.5]))
      .find(
        (pos) =>
          bodyOverlapsPieces(standingAt(pos), between, scale.blockSize) &&
          !bodyOverlapsPieces(standingAt(pos), ends, scale.blockSize),
      );
    expect(spot, 'a spot only the way between meets').toBeDefined();
    // Worked from a seat, as only that works a car under way.
    const doorway = { vehicleId, seat: 'front_seat_near', owner: fittingId, opening: 'doorway' };
    const judge = () =>
      judgeVehiclePart(
        {
          inventory,
          blockSize: scale.blockSize,
          solid: () => false,
          slope: () => undefined,
          standingPieces: () => [],
          seatClosures: () => [fittingId],
          player: () => undefined,
          others: () => [standingAt(spot!)],
        },
        vehicleId,
        fittingId,
        doorway,
      );
    const struck = { ok: false, reason: actionText(registry).vehicleParts.inTheWay.other, struck: true };

    expect(judge(), 'opening, parked').toEqual(struck);
    vehicles.setOpen(registry, vehicleId, fittingId, true);
    expect(judge().ok, 'shutting, parked').toBe(true);
    vehicles.carry(vehicleId, {
      pose: { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0] },
      moving: true,
    });
    expect(judge(), 'shutting, under way').toEqual(struck);
  });

  it('refuses to shut a door on a post hooked behind its mirror, which it could draw off without one', () => {
    const registry = baseRegistry();
    const { runtime, spec } = standing(registry);
    const { inventory, player } = runtime;
    const fittingId = 'front_door_near';
    const parked = (placementKey: string, absent: readonly string[]) => {
      const vehicleId = inventory.registerVehicle({ ...spec, blueprint: 'saloon', placementKey }, absent);
      const at = (clock: number) =>
        vehiclePartHullsAt(registry, inventory.vehicles, scale.blockSize, { vehicleId, fittingId, clock });
      const [open, nearlyOpen] = [at(1), at(0.98)];
      inventory.vehicles.setOpen(registry, vehicleId, fittingId, true);
      return { vehicleId, open, nearlyOpen };
    };
    const [whole, bare] = [parked('fixture.whole', []), parked('fixture.bare', ['door_mirror_near'])];
    const shapes = new Set(bare.open.map(({ vertices }) => JSON.stringify(vertices)));
    const mirror = whole.open.filter(({ vertices }) => !shapes.has(JSON.stringify(vertices)));
    expect(mirror.length, 'the door carries its mirror').toBeGreaterThan(0);

    // The frame of the open door's outer face: out from it, up, and along it.
    const middleOf = (vertices: readonly Readonly<Vec3>[]): Vec3 =>
      [0, 1, 2].map((axis) => vertices.reduce((sum, v) => sum + v[axis]!, 0) / vertices.length) as Vec3;
    const [from, to] = [bare.nearlyOpen, bare.open].map((pieces) => middleOf(pieces.flatMap((p) => p.vertices))) as [
      Vec3,
      Vec3,
    ];
    const leads = (way: Readonly<Vec3>) => way[0] * (to[0] - from[0]) + way[2] * (to[2] - from[2]);
    const [{ normal }] = bare.open
      .flatMap((piece) => piece.planes)
      .filter((plane) => Math.abs(plane.normal[1]) < 1e-9)
      .toSorted((a, b) => leads(b.normal) - leads(a.normal)) as [ConvexPiece['planes'][number]];
    const out = (v: Readonly<Vec3>) => v[0] * normal[0] + v[2] * normal[2];
    const along = (v: Readonly<Vec3>) => v[2] * normal[0] - v[0] * normal[2];
    const reach = (piece: ConvexPiece) => Math.max(...piece.vertices.map(out));
    const [head] = mirror.toSorted((a, b) => reach(b) - reach(a)) as [ConvexPiece];
    const between = (values: readonly number[]) => (Math.min(...values) + Math.max(...values)) / 2;
    const t = between(head.vertices.map(along));
    const y = between(head.vertices.map((v) => v[1])) - 0.02;
    /** A small post from `depth` metres out, level with the mirror's head. */
    const post = (depth: number) =>
      convexPiece(
        transformSource(
          boxSource({ min: [depth, y - 0.01, t - 0.01], max: [depth + 0.01, y + 0.01, t + 0.01] }),
          ([o, h, a]) => [o * normal[0] - a * normal[2], h, o * normal[2] + a * normal[0]],
        ),
      );
    // Slid in from under the mirror's head until the door itself meets it, and left resting there.
    const headIn = Math.min(...head.vertices.map(out));
    const inner = Array.from({ length: 400 }, (_, step) => headIn - step * 5e-4).find((at) =>
      bare.open.some((piece) => piecesOverlap(piece, post(at))),
    );
    expect(inner, 'the post reaches the door').toBeDefined();
    const pin = post(inner!);
    expect(
      mirror.some((piece) => piecesOverlap(piece, pin)),
      'the mirror starts clear of it',
    ).toBe(false);
    const shuts = (vehicleId: number) =>
      judgeVehiclePart(
        {
          inventory,
          blockSize: scale.blockSize,
          solid: () => false,
          slope: () => undefined,
          standingPieces: () => [pin],
          seatClosures: () => undefined,
          player: () => player.body,
          others: () => [],
        },
        vehicleId,
        fittingId,
      ).ok;

    expect(shuts(bare.vehicleId), 'without the mirror').toBe(true);
    expect(shuts(whole.vehicleId)).toBe(false);
  });

  it('refuses to shut a part whose stowed kit alone would pass through what stands there', () => {
    const registry = hullRegistry();
    const { runtime, spec } = standing(registry);
    const { inventory, player } = runtime;
    const { vehicles } = inventory;
    const fittingId = near.id;
    const vehicleId = inventory.registerVehicle({ ...spec, blueprint: 'fixture_kit', placementKey: 'fixture.kit' });
    inventory.canReachVehicle = () => true;
    const hullsAt = (clock: number) =>
      vehiclePartHullsAt(registry, vehicles, scale.blockSize, { vehicleId, fittingId, clock });
    const halfway = hullsAt(0.5);
    const [kit] = vehicles.get(vehicleId)!.fittings.find(({ id }) => id === fittingId)!.item.pockets![0]!;
    const takeKit = () => expect(inventory.move(kit!.item, { kind: 'pile', pos: inventory.dropFeet()! }).ok).toBe(true);
    vehicles.setOpen(registry, vehicleId, fittingId, true);
    const shuts = (standingPieces: readonly ConvexPiece[]) =>
      judgeVehiclePart(
        {
          inventory,
          blockSize: scale.blockSize,
          solid: () => false,
          slope: () => undefined,
          standingPieces: () => standingPieces,
          seatClosures: () => undefined,
          player: () => player.body,
          others: () => [],
        },
        vehicleId,
        fittingId,
      ).ok;
    // Small posts spread through each piece the part has halfway, some of which only the kit meets.
    const posts = halfway.flatMap(({ bounds }) =>
      [0.05, 0.5, 0.95].flatMap((u) =>
        [0.05, 0.5, 0.95].flatMap((v) =>
          [0.05, 0.5, 0.95].map((w) => {
            const [x, y, z] = [u, v, w].map(
              (share, axis) => bounds.min[axis]! + (bounds.max[axis]! - bounds.min[axis]!) * share,
            ) as Vec3;
            return convexPiece(boxSource({ min: [x - 0.01, y - 0.01, z - 0.01], max: [x + 0.01, y + 0.01, z + 0.01] }));
          }),
        ),
      ),
    );
    const refused = posts.filter((post) => !shuts([post]));
    expect(shuts([]), 'with nothing in the way').toBe(true);

    takeKit();
    expect(
      refused.some((post) => shuts([post])),
      'a post the part passes once its kit is out',
    ).toBe(true);
  });

  it('refuses to shut a part on the player standing where it shuts', () => {
    const { registry, runtime, vehicleId, fittingId, cellsAt, isOpen, operate, inTheWay } = door();
    runtime.inventory.vehicles.setOpen(registry, vehicleId, fittingId, true);
    const occupancy = VehicleOccupancy.of(registry, runtime.inventory.vehicles, scale.blockSize);
    const doorway = cellsAt(0).find((cell) => !occupancy.isSolid(...cell) && runtime.world.getBlock(...cell) === 0);
    expect(doorway, 'a cell the shut door takes that the open door leaves free').toBeDefined();
    const [x, y, z] = doorway!;
    runtime.player.body.pos = [x + 0.5, y, z + 0.5];

    expect(operate()).toEqual({ refused: undefined, failed: [inTheWay.player] });
    expect(isOpen()).toBe(true);
  });

  it('shuts a part on a player who stands in its cells but clear of its pieces', () => {
    const { registry, runtime, vehicleId, fittingId, cellsAt, isOpen, operate } = door();
    const { vehicles } = runtime.inventory;
    vehicles.setOpen(registry, vehicleId, fittingId, true);
    const shut = vehiclePartHullsAt(registry, vehicles, scale.blockSize, { vehicleId, fittingId, clock: 0 });
    const build = VehicleParts.of(registry, vehicles, scale.blockSize).hullsOf(vehicleId);
    const cells = cellsAt(0);
    const { body } = runtime.player;
    const beside = cells
      .flatMap(([x, y, z]) => spotsAround([x + 0.5, y, z + 0.5]))
      .find((pos) => {
        body.pos = pos;
        return (
          !(bodyOverlapsPieces(body, shut, scale.blockSize) || bodyOverlapsPieces(body, build, scale.blockSize)) &&
          cells.some((cell) => bodyOverlapsBlock(body, cell))
        );
      });
    expect(beside, "a spot in the shut part's cells that its pieces leave clear").toBeDefined();
    body.pos = beside!;

    expect(operate()).toEqual({ refused: undefined, failed: [] });
    expect(isOpen()).toBe(false);
  });

  it('opens a part whose swept cells hold a block its pieces never reach', () => {
    const { registry, runtime, vehicleId, fittingId, isOpen, operate } = door();
    const { vehicles } = runtime.inventory;
    const sweep = vehiclePartSweep(registry, vehicles, scale.blockSize, { vehicleId, fittingId });
    const build = VehicleParts.of(registry, vehicles, scale.blockSize).hullsOf(vehicleId);
    const cube = ([x, y, z]: Vec3): TurnedBox => {
      const half = scale.blockSize / 2;
      return {
        centre: [(x + 0.5) * scale.blockSize, (y + 0.5) * scale.blockSize, (z + 0.5) * scale.blockSize],
        half: [half, half, half],
        yaw: 0,
      };
    };
    const touched = (cell: Vec3) =>
      sweep.meets((piece, margin) => boxWithin(cube(cell), piece, margin)) ||
      build.some((piece) => boxRelation(cube(cell), piece) !== 'separate');
    const spared = vehiclePartSwing(registry, vehicles, scale.blockSize, { vehicleId, fittingId }).find(
      (cell) =>
        !(touched(cell) || bodyOverlapsBlock(runtime.player.body, cell)) && runtime.world.getBlock(...cell) === 0,
    );
    expect(spared, 'a swept cell no piece of the swing or the build reaches').toBeDefined();

    runtime.world.setBlock(...spared!, blockId('planks'));
    expect(operate()).toEqual({ refused: undefined, failed: [] });
    expect(isOpen()).toBe(true);
  });
});

describe('a build restored from a save', () => {
  /** Far enough that the carried build is in no cell it is placed in. */
  const carriedMetres = 1000;

  /**
   * A session resumed from a save made with the player in a cell of a build carried off and not yet standing, and a
   * second build parked clear of every body.
   */
  const resumedOverBody = async () => {
    const registry = baseRegistry();
    const { runtime, spec } = standing(registry);
    const { inventory } = runtime;
    const taken = inventory.registerVehicle({ ...spec, blueprint: 'hatchback', placementKey: 'fixture.taken' });
    const parked = inventory.registerVehicle({
      ...spec,
      origin: [spec.origin[0] + CHUNK, spec.origin[1], spec.origin[2]],
      blueprint: 'hatchback',
      placementKey: 'fixture.parked',
    });
    const [x, y, placedZ] = VehicleOccupancy.of(registry, inventory.vehicles, scale.blockSize).cellsOf(taken)[0]!;
    const z = placedZ + carriedMetres / scale.blockSize;
    // Carried onto the player, and saved before a step could judge whether it stands.
    inventory.vehicles.carry(taken, {
      pose: { ...IDENTITY_POSE, translation: [0, 0, carriedMetres] },
      moving: false,
    });
    runtime.player.body.pos = [x + 0.5, y, z + 0.5];

    const saved = await decodeSave(await encodeFixture(capture(runtime)), { version: formatVersion, contentLookup });
    const resumed = createRuntime(saved.snapshot, false, undefined, { registry });
    const { vehicles } = resumed.inventory;
    const occupancy = VehicleOccupancy.of(registry, vehicles, scale.blockSize);
    return { resumed, vehicles, parked, cell: [x, y, z] as const, blocks: () => occupancy.isSolid(x, y, z) };
  };

  it('does not stand over a body where it was left, and stands once the body has left', async () => {
    const { resumed, cell, blocks } = await resumedOverBody();
    expect(blocks(), 'around the body').toBe(false);

    resumed.player.body.pos = [cell[0] + 0.5, cell[1], cell[2] + CHUNK];
    resumed.sim.scheduler.advance(resumed.sim.scheduler.stepOf('vehicle-standing', 1));

    expect(blocks(), 'once the body has left').toBe(true);
  });

  it('blocks before the first tick where it stood when saved', async () => {
    const { vehicles, parked } = await resumedOverBody();
    expect(vehicles.stands(parked)).toBe(true);
  });
});
