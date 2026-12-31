import { sizedAs } from '@skelly/engine/internal/core/cargoSpace.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { playerTuning } from '@skelly/engine/internal/core/playerTuning.ts';
import { cargoAccess, stanceChests } from '@skelly/engine/internal/core/reach.ts';
import { legalAddonPlacements } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { IDENTITY_POSE } from '@skelly/engine/internal/core/vehiclePose.ts';
import type { Item } from '@skelly/engine/inventory';
import { reachTuning } from '@skelly/engine/sim';
import { copyVehicleWorkPlacement } from '@skelly/engine/vehicles';
import type { Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { fitCargo, sizedPlacement } from './cargoFitSupport.ts';
import { blockId, createRuntime, registry, scale } from './snapshotTestSupport.ts';

const s = scale.blockSize;
const limit = reachTuning(registry).reachMetres;
/** Metres between the chest and the edge of the floor aimed at: well inside reach, with room for the body. */
const GAP = limit / 4;
const shutAway = coreMessage(registry, 'shutAway');
const tooFar = coreMessage(registry, 'tooFar');
/** Metres out from a cargo room's side, inside the thickness of the wall there. */
const WITHIN_WALL = 0.02;
/** How far the laid ground runs from a parked build, in blocks. */
const PAVED_BLOCKS = 16;

/** A build parked at the player's feet, with empty hands to work it. */
const park = (blueprint: string, absent: readonly string[] = []) => {
  const runtime = createRuntime();
  const { inventory } = runtime;
  for (const held of [inventory.hands.left, inventory.hands.right]) {
    if (held && !inventory.move(held, { kind: 'pile', pos: inventory.dropFeet()! }).ok) {
      throw new Error('The hands would not empty');
    }
  }
  const origin = [...runtime.player.body.pos] as Vec3;
  const id = inventory.registerVehicle({ blueprint, placementKey: 'cargo-reach', origin, facing: 'n' }, [...absent]);
  const ground = origin[1] * s;
  const parts = () => runtime.session.vehicleParts.partsOf(id);
  const partOf = (fittingId: string) => parts().find((part) => part.fittingId === fittingId)!;
  /** Stands the player with their feet at a point in world metres, on the ground unless a height is given. */
  const stand = (x: number, z: number, y = ground): void => {
    runtime.player.body.pos = [x / s, y / s, z / s];
  };
  const listed = (): string[] => runtime.session.reach().vehicleContainers.map(({ fittingId }) => fittingId);
  const fittingItem = (fittingId: string): Item =>
    inventory.vehicles.get(id)!.fittings.find((fitting) => fitting.id === fittingId)!.item;
  /** Lays ground around the build, for work that sets a part down. */
  const pave = (): void => {
    for (let dx = -PAVED_BLOCKS; dx <= PAVED_BLOCKS; dx++) {
      for (let dz = -PAVED_BLOCKS; dz <= PAVED_BLOCKS; dz++) {
        const [x, y, z] = [origin[0] + dx, origin[1] - 1, origin[2] + dz].map(Math.floor) as Vec3;
        runtime.world.setBlock(x, y, z, blockId('planks'));
      }
    }
  };
  return { runtime, inventory, id, ground, parts, partOf, stand, listed, fittingItem, pave };
};

// The military builds are parked without their factory spaces, so a test's own space takes the floor it names.

/** The box van and its factory cargo space, with stands behind the open end and beside a wall. */
const boxVan = () => {
  const van = park('box_van');
  const room = van.partOf('box_cargo').reserved!;
  const middle = [0, 2].map((axis) => (room.min[axis]! + room.max[axis]!) / 2) as [number, number];
  return {
    ...van,
    room,
    behind: () => van.stand(room.min[0] - GAP, middle[1]),
    beside: () => van.stand(middle[0], room.max[2] + GAP),
  };
};

/** Puts a container holding one thing into the cargo space, and returns both. */
const load = (van: ReturnType<typeof park>, fittingId: string): { bag: Item; nested: Item } => {
  const { inventory } = van;
  const bag = inventory.create('ammo_can', 1);
  const nested = inventory.create('rag', 1);
  const packed =
    inventory.add(nested, { kind: 'pocket', owner: bag, pocket: 0 }) &&
    inventory.add(bag, { kind: 'pocket', owner: van.fittingItem(fittingId), pocket: 0 });
  if (!packed) {
    throw new Error('The load would not pack');
  }
  return { bag, nested };
};

describe('reaching a cargo space', () => {
  it('refuses it through a closed side and allows it through the open end, as far off', () => {
    const van = boxVan();
    van.behind();
    expect(van.listed()).toContain('box_cargo');
    van.beside();
    expect(van.listed()).not.toContain('box_cargo');
    expect(van.inventory.canReachVehicle(van.id), 'the build itself is still in reach').toBe(true);
  });

  it('answers the same to the snapshot and a direct move, for nested things too', () => {
    const van = boxVan();
    van.behind();
    const { bag, nested } = load(van, 'box_cargo');
    const taken = (item: Item) => van.inventory.plan(item, { kind: 'hand', side: 'right' });
    const entries = () => van.runtime.session.reach().entries.map((entry) => entry.item);

    van.behind();
    expect(entries()).toEqual(expect.arrayContaining([bag, nested]));
    expect(taken(bag).ok).toBe(true);
    expect(taken(nested).ok).toBe(true);

    van.beside();
    expect(entries()).not.toContain(bag);
    expect(entries()).not.toContain(nested);
    expect(taken(bag)).toMatchObject({ ok: false, reason: shutAway });
    expect(taken(nested)).toMatchObject({ ok: false, reason: shutAway });
    expect(van.inventory.unreachedReason(van.inventory.locate(nested)!)).toBe(shutAway);

    van.stand(van.room.min[0] - limit * 2, 0);
    expect(taken(bag)).toMatchObject({ ok: false, reason: tooFar });
  });

  it('asks the same of work that removes a fitted space', () => {
    const van = boxVan();
    van.pave();
    const fitting = van.inventory.vehicles.get(van.id)!.fittings.find(({ id }) => id === 'box_cargo')!;
    const refusal = () =>
      van.runtime.session.crafting.previewPartService({
        target: { kind: 'vehicle', vehicleId: van.id, site: { id: fitting.id, ...copyVehicleWorkPlacement(fitting) } },
        operation: 'remove',
      })!.refusal;
    van.behind();
    // Taking a cargo space off needs no tool, so nothing stands against the job here.
    expect(refusal()).toBeUndefined();
    van.beside();
    expect(refusal()).toBe(shutAway);
  });

  it('keeps the walls up for a stopped vehicle still waiting for a body to clear', () => {
    const van = boxVan();
    const { inventory } = van;
    van.behind();
    const stored = inventory.create('jerry_can', 1);
    const held = inventory.create('jerry_can', 1);
    held.liquidContents = { kind: 'empty' };
    expect(inventory.add(stored, { kind: 'pocket', owner: van.fittingItem('box_cargo'), pocket: 0 })).toBe(true);
    expect(inventory.add(held, { kind: 'hand', side: 'left' })).toBe(true);
    inventory.vehicles.carry(van.id, { pose: IDENTITY_POSE, moving: false });
    expect(inventory.vehicles.stands(van.id), 'still waiting to come to stand').toBe(false);
    expect(inventory.planLiquidTransfer(stored.uid, held.uid)).toMatchObject({ ok: true });

    van.beside();
    expect(van.listed()).not.toContain('box_cargo');
    expect(inventory.plan(stored, { kind: 'hand', side: 'right' })).toMatchObject({ ok: false, reason: shutAway });
    expect(inventory.planLiquidTransfer(stored.uid, held.uid)).toEqual({ ok: false, reason: 'unreachable' });
  });

  it('is not seen through a wall that holds the eyes', () => {
    const van = boxVan();
    const { player } = van.runtime.session.reach();
    const eyes = player.chestHeightMetres / playerTuning(registry).chestEyeFraction;
    // Stood with the body into the side, as a vehicle come to rest on a player leaves them.
    van.stand((van.room.min[0] + van.room.max[0]) / 2, van.room.max[2] + WITHIN_WALL);
    const [x, , z] = van.runtime.player.body.pos;
    const eye = [x * s, van.ground + eyes, z * s];
    const holds = ({ min, max }: { min: Readonly<Vec3>; max: Readonly<Vec3> }) =>
      eye.every((value, axis) => value > min[axis]! && value < max[axis]!);
    expect(
      van.parts().some(({ boxes }) => boxes.some(holds)),
      'a part holds the eyes',
    ).toBe(true);

    expect(van.listed()).not.toContain('box_cargo');
    expect(van.inventory.cargoReach(van.id, ['box_floor'])).toBe('shut');
  });

  it('says a paused job on a space is shut away behind a tailgate shut since, and takes it up again', () => {
    const truck = park('military_cargo_truck', ['bed_cargo']);
    const { inventory, id, runtime } = truck;
    truck.pave();
    fitCargo(inventory, id, [6, 4, 6]);
    const fitting = inventory.vehicles.get(id)!.fittings.find((owned) => owned.id === 'fixture_cargo')!;
    const gate = (open: boolean) => inventory.vehicles.setOpen(registry, id, 'tailgate', open);
    gate(true);
    const [floor] = truck.partOf('bed_floor').boxes;
    const rear = Math.min(...truck.parts().flatMap(({ boxes }) => boxes.map(({ min }) => min[0])));
    truck.stand(rear - GAP, (floor!.min[2] + floor!.max[2]) / 2);
    const { crafting } = runtime.session;
    const refused = crafting.servicePart({
      target: { kind: 'vehicle', vehicleId: id, site: { id: fitting.id, ...copyVehicleWorkPlacement(fitting) } },
      operation: 'remove',
    });
    expect(refused).toBeUndefined();
    const work = inventory.vehicles.get(id)!.work!;
    runtime.sim.actions.stop();

    gate(false);
    expect(crafting.act(work.uid, 'continue')).toBe(shutAway);
    gate(true);
    expect(crafting.act(work.uid, 'continue')).toBeUndefined();
    runtime.sim.scheduler.advance(work.work!.duration / runtime.sim.clock.ratio + 1);
    expect(truck.listed()).not.toContain('fixture_cargo');
    expect(inventory.vehicles.get(id)!.work).toBeUndefined();
  });

  it('asks the floor before a space is fitted to it', () => {
    const van = park('box_van', ['box_cargo']);
    const { inventory, id } = van;
    const spare = inventory.create('cargo_space', 1);
    const cells = [6, 4, 6] as const;
    const floor = van.partOf('box_floor').boxes;
    const [region] = legalAddonPlacements(registry, sizedAs(spare, [...cells]), inventory.vehicles.get(id)!);
    const placement = sizedPlacement(inventory, id, { support: region!.support, at: region!.cells[0]!.at }, cells);
    expect(inventory.add(spare, { kind: 'hand', side: 'right' })).toBe(true);
    const refusal = () =>
      van.runtime.session.crafting.previewPartService({
        target: { kind: 'vehicle', vehicleId: id, site: { id: 'fitted_cargo', ...placement } },
        operation: 'fit',
        itemUid: spare.uid,
      })!.refusal;
    const back = Math.min(...floor.map(({ min }) => min[0]));
    const side = Math.max(...floor.map(({ max }) => max[2]));

    van.stand(back - GAP, 0);
    expect(refusal()).toBeUndefined();
    van.stand(back + limit, side + GAP);
    expect(refusal()).toBe(shutAway);
  });

  it('looks over a lowered tailgate into a bed above the chest, and not past a shut one or a side', () => {
    const truck = park('military_cargo_truck', ['bed_cargo']);
    fitCargo(truck.inventory, truck.id, [6, 4, 6]);
    const [floor] = truck.partOf('bed_floor').boxes;
    const middle = (floor!.min[2] + floor!.max[2]) / 2;
    const gate = (open: boolean) => truck.inventory.vehicles.setOpen(registry, truck.id, 'tailgate', open);
    gate(true);
    const rear = Math.min(...truck.parts().flatMap(({ boxes }) => boxes.map(({ min }) => min[0])));
    const halfBody = truck.runtime.player.body.halfWidth * s;
    /** From touching whatever of the truck reaches furthest back, to half a metre off it. */
    const behind = [0, 0.1, 0.2, 0.3, 0.4, 0.5].map((off) => rear - halfBody - off);
    const listedFrom = (x: number): string[] => {
      truck.stand(x, middle);
      return truck.listed();
    };
    expect(floor!.max[1] - truck.ground).toBeGreaterThan(truck.runtime.session.reach().player.chestHeightMetres);

    for (const x of behind) {
      expect(listedFrom(x)).toContain('fixture_cargo');
    }
    // Crouched, the eyes are below the floor, which then hides what lies on it.
    const { player } = truck.runtime.session.reach();
    const crouched = { ...player, chestHeightMetres: stanceChests(registry).crouching };
    expect(cargoAccess(crouched, truck.id, ['bed_floor'])).not.toBe('reached');

    gate(false);
    for (const x of behind) {
      expect(listedFrom(x)).not.toContain('fixture_cargo');
    }
    truck.stand(floor!.min[0] + GAP, floor!.max[2] + GAP);
    expect(truck.inventory.cargoReach(truck.id, ['bed_floor'])).toBe('shut');
  });

  it('reaches over a shut tailgate too low to hide the floor from the eyes', () => {
    const truck = park('light_tactical_vehicle', ['bed_cargo']);
    fitCargo(truck.inventory, truck.id, [6, 4, 6]);
    const gate = truck.partOf('tailgate').boxes;
    truck.stand(Math.min(...gate.map(({ min }) => min[0])) - GAP, 0);
    const eye = truck.runtime.session.reach().player.chestHeightMetres / playerTuning(registry).chestEyeFraction;
    expect(Math.max(...gate.map(({ max }) => max[1])) - truck.ground).toBeLessThan(eye);
    expect(truck.listed()).toContain('fixture_cargo');
  });

  it('reaches every space on a floor from its open end, one past the reach limit too, but not through a side', () => {
    const van = park('box_van', ['box_cargo']);
    fitCargo(van.inventory, van.id, [4, 4, 4], { fittingId: 'near' });
    fitCargo(van.inventory, van.id, [4, 4, 4], { fittingId: 'far', last: true });
    const [floor] = van.partOf('box_floor').boxes;
    const far = van.partOf('far').reserved!;
    const middle = (floor!.min[2] + floor!.max[2]) / 2;

    van.stand(floor!.min[0] - GAP, middle);
    expect(far.min[0] - van.runtime.player.body.pos[0] * s).toBeGreaterThan(limit);
    expect(van.listed()).toEqual(expect.arrayContaining(['near', 'far']));

    van.stand((far.min[0] + far.max[0]) / 2, floor!.max[2] + GAP);
    expect(van.listed()).not.toContain('far');
  });

  it('is reached by a player standing on its floor', () => {
    const truck = park('pickup');
    const floor = truck.partOf('bed_floor').boxes;
    const top = Math.max(...floor.map(({ max }) => max[1]));
    const room = truck.partOf('bed_cargo').reserved!;
    truck.stand((room.min[0] + room.max[0]) / 2, (room.min[2] + room.max[2]) / 2, top);
    expect(truck.listed()).toContain('bed_cargo');
  });

  it('is not reached through another vehicle standing in the way', () => {
    const van = boxVan();
    van.stand(van.room.min[0] - GAP * 3, 0);
    expect(van.listed()).toContain('box_cargo');
    // Parked across the open end, short of the player, running into the van so no gap is left.
    const blocker = van.inventory.registerVehicle({
      // Taller than the eyes, which would look over a car.
      blueprint: 'box_van',
      placementKey: 'cargo-blocker',
      origin: [(van.room.min[0] - GAP * 0.8) / s, van.ground / s, 0],
      facing: 'e',
    });
    const chest = van.runtime.player.body.pos[0] * s;
    expect(
      van.runtime.session.vehicleParts.boxesOf(blocker).every(({ min }) => min[0] > chest),
      'the blocker stands wholly beyond the player',
    ).toBe(true);
    expect(van.listed()).not.toContain('box_cargo');
  });

  it('leaves a hold that is no cargo space reached as before, beside a shut one', () => {
    const truck = park('military_cargo_truck', ['bed_cargo']);
    fitCargo(truck.inventory, truck.id, [6, 4, 6]);
    const floor = truck.partOf('bed_floor').boxes;
    truck.stand(Math.max(...floor.map(({ max }) => max[0])), Math.max(...floor.map(({ max }) => max[2])) + GAP);
    expect(truck.listed()).toContain('spare_wheel');
    expect(truck.listed()).not.toContain('fixture_cargo');
  });
});
