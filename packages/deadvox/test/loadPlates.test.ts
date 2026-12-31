// Load plates on the shipped crane truck: the places its factory left empty, worked by the player's own commands.

import { buildRegistry, type ContentSource } from '@skelly/engine/content';
import { actionText } from '@skelly/engine/internal/core/actionText.ts';
import { sizedAs } from '@skelly/engine/internal/core/cargoSpace.ts';
import type { Vec3 } from '@skelly/engine/internal/core/coords.ts';
import { legalAddonPlacements } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { vehiclePartCellsAt } from '@skelly/engine/internal/core/vehicleProjection.ts';
import type { Item } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import { coreMessage } from '@skelly/engine/text';
import { copyVehicleWorkPlacement, missingForDrive, type VehicleWorkPlacement } from '@skelly/engine/vehicles';
import { CHUNK } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseSources } from '../src/product/content.ts';
import { sizedPlacement } from './cargoFitSupport.ts';
import { vehicleContent } from './fixtures/vehicleContent.ts';
import {
  blockId,
  capture,
  contentLookup,
  createRuntime,
  encodeFixture,
  fixtureActorColumn,
  formatVersion,
  type Runtime,
  scale,
} from './snapshotTestSupport.ts';
import { listedVehicle } from './vehicleSitesSupport.ts';

/** Long enough for any part job here to finish. */
const WORKED = 120;
const PLACE = 'load_plate_near_rear';
const EMPTY_SUPPORTS = /\.emptySites\W+\d+\W+supportedBy/;
const FACTORY_SUPPORTS = /\.fittings\W+\d+\W+supportedBy/;
const spawn: [number, number, number] = [
  fixtureActorColumn[0] * CHUNK + 8.5,
  (scale.maxCy - 1) * CHUNK + 1.0001,
  fixtureActorColumn[1] * CHUNK + 8.5,
];

/** The crane truck parked beside the player, who stands on a floor with empty hands and a wrench in the pack on their back. */
const stage = () => {
  const runtime = createRuntime(undefined, false, undefined, { spawn });
  for (let dx = -10; dx <= 10; dx++) {
    for (let dz = -12; dz <= 12; dz++) {
      runtime.world.setBlock(
        Math.floor(spawn[0]) + dx,
        Math.floor(spawn[1]) - 1,
        Math.floor(spawn[2]) + dz,
        blockId('planks'),
      );
    }
  }
  const { inventory } = runtime;
  const feet = inventory.dropFeet()!;
  const pack = inventory.hands.right!;
  if (!inventory.move(pack, { kind: 'worn' }).ok) {
    throw new Error('Fixture pack did not go on');
  }
  if (!inventory.move(inventory.hands.left!, { kind: 'pile', pos: [feet[0], feet[1], feet[2] - 3] }).ok) {
    throw new Error('Fixture hand did not empty');
  }
  // Carried, so the work is in reach wherever the player goes.
  if (!inventory.add(inventory.create('wrench'), { kind: 'pocket', owner: pack, pocket: 0 })) {
    throw new Error('Fixture wrench did not fit');
  }
  const id = inventory.registerVehicle({
    blueprint: 'hoist',
    placementKey: 'fixture.plates',
    // Where the floor of the near rear plate is in the player's sight, over the deck's edge.
    origin: [spawn[0] + 5.5, spawn[1], spawn[2] + 2],
    facing: 'n',
  });
  return { runtime, inventory, id, feet };
};

const atFeet = (runtime: Runtime, type: string): Item => {
  const item = runtime.inventory.create(type);
  const [x, y, z] = runtime.inventory.dropFeet()!;
  if (![0, -1, -2].some((dz) => runtime.inventory.add(item, { kind: 'pile', pos: [x, y, z + dz] }))) {
    throw new Error(`Fixture ${type} did not fit`);
  }
  return item;
};
const vehicleOf = (runtime: Runtime, id: number) => runtime.inventory.vehicles.get(id)!;
const fitted = (runtime: Runtime, id: number, fittingId: string) =>
  vehicleOf(runtime, id).fittings.find((fitting) => fitting.id === fittingId);
const placeOf = (runtime: Runtime, id: number) => vehicleOf(runtime, id).sites.find((site) => site.id === PLACE)!;

/**
 * Where the player stands about the place: `home`; `onPlace`, on the deck in the plate's room; and `onStack`, on
 * planks stacked at the truck's end, from which a thing can be put down on the deck at `over`.
 */
const deckSpots = (runtime: Runtime, id: number) => {
  const { inventory, player } = runtime;
  const home: Vec3 = [...player.body.pos];
  // A plate fitted and taken off again shows which blocks the place lies in.
  const plate = atFeet(runtime, 'mounting_plate');
  worked(runtime, id, PLACE, { placement: placeOf(runtime, id), fit: plate });
  const cells = vehiclePartCellsAt(inventory.registry, inventory.vehicles, scale.blockSize, {
    vehicleId: id,
    fittingId: PLACE,
    clock: 0,
  });
  worked(runtime, id, PLACE, { placement: placeOf(runtime, id) });
  const [x, y, z] = cells.toSorted((a, b) => a[0] - b[0] || b[2] - a[2])[0]!;
  runtime.world.setBlock(x - 1, y - 1, z, blockId('planks'));
  runtime.world.setBlock(x - 1, y, z, blockId('planks'));
  const middle = (axis: 0 | 2) => cells.reduce((sum, cell) => sum + cell[axis] + 0.5, 0) / cells.length;
  return {
    onStack: [x - 0.5, y + 1.0001, z + 0.5] as Vec3,
    underfoot: [x - 1, y + 1, z] as Vec3,
    /** The plate used to look, lying at `home`'s feet. */
    plate,
    home,
    onPlace: [middle(0), spawn[1] + placeOf(runtime, id).at[1] / scale.blockSize, middle(2)] as Vec3,
    over: [x, y + 1, z] as Vec3,
  };
};

/** The part job's command; answers its refusal. */
const service = (
  runtime: Runtime,
  id: number,
  siteId: string,
  { placement, fit }: { placement: VehicleWorkPlacement & { cargo?: [number, number, number] }; fit?: Item },
) => {
  const { cargo } = placement;
  const target = {
    kind: 'vehicle' as const,
    vehicleId: id,
    site: { id: siteId, ...copyVehicleWorkPlacement(placement), ...(cargo ? { cargo } : {}) },
  };
  return runtime.session.crafting.servicePart(
    fit ? { target, operation: 'fit', itemUid: fit.uid } : { target, operation: 'remove' },
  );
};
const worked = (...args: Parameters<typeof service>): void => {
  const refusal = service(...args);
  if (refusal !== undefined) {
    throw new Error(`${args[2]} was refused: ${refusal}`);
  }
  args[0].sim.scheduler.advance(WORKED);
};

describe('load plates', () => {
  it('leaves an empty plate place no fault, and offers it only for a plate in reach', () => {
    const { runtime, id } = stage();
    const listed = () =>
      listedVehicle(runtime.inventory, id, { crafting: runtime.session.crafting }).sites.map((site) => site.id);

    expect(missingForDrive(runtime.inventory.registry, vehicleOf(runtime, id))).toBeUndefined();
    expect(listed()).not.toContain(PLACE);

    atFeet(runtime, 'mounting_plate');
    expect(listed()).toContain(PLACE);
  });

  it('takes a cargo space and a load, and stays on until they are off it', () => {
    const { runtime, inventory, id } = stage();
    const plate = atFeet(runtime, 'mounting_plate');
    worked(runtime, id, PLACE, { placement: placeOf(runtime, id), fit: plate });
    expect(fitted(runtime, id, PLACE)!.item.uid).toBe(plate.uid);

    // A second plate has nowhere to go on the first.
    const second = atFeet(runtime, 'mounting_plate');
    expect(legalAddonPlacements(inventory.registry, second, vehicleOf(runtime, id))).toEqual([]);

    // An empty set has no size, so the fit marks one out: as wide as a plate.
    const space = atFeet(runtime, 'cargo_space');
    const spot = legalAddonPlacements(inventory.registry, sizedAs(space, [5, 3, 5]), vehicleOf(runtime, id)).find(
      ({ support }) => support === PLACE,
    )!.cells[0]!;
    const cell = sizedPlacement(inventory, id, { support: PLACE, at: spot.at }, [5, 3, 5]);
    worked(runtime, id, 'space', { placement: cell, fit: space });
    const load = atFeet(runtime, 'rag');
    expect(inventory.move(load, { kind: 'pocket', owner: space, pocket: 0 }).ok).toBe(true);

    expect(service(runtime, id, PLACE, { placement: placeOf(runtime, id) })).toBe(
      coreMessage(inventory.registry, 'partSupportsOthers'),
    );
    expect(fitted(runtime, id, PLACE)).toBeDefined();

    expect(inventory.move(load, { kind: 'pile', pos: inventory.dropFeet()! }).ok).toBe(true);
    worked(runtime, id, 'space', { placement: copyVehicleWorkPlacement(cell) });
    // A pile holds only so much, so both loose parts go aside before the plate lands at the feet.
    const [x, y, z] = inventory.dropFeet()!;
    expect(inventory.move(space, { kind: 'pile', pos: [x, y, z - 2] }).ok).toBe(true);
    expect(inventory.move(second, { kind: 'pile', pos: [x, y, z - 3] }).ok).toBe(true);
    worked(runtime, id, PLACE, { placement: placeOf(runtime, id) });
    expect(inventory.locate(plate)?.kind).toBe('pile');
    expect(fitted(runtime, id, PLACE)).toBeUndefined();
  });

  it('saves a job under way, and then the plate it fitted', async () => {
    const { runtime, id } = stage();
    const plate = atFeet(runtime, 'mounting_plate');
    const restored = async (from: Runtime) => {
      const saved = await decodeSave(await encodeFixture(capture(from)), { version: formatVersion, contentLookup });
      return createRuntime(saved.snapshot);
    };
    expect(service(runtime, id, PLACE, { placement: placeOf(runtime, id), fit: plate })).toBeUndefined();
    runtime.sim.scheduler.advance(1);

    const resumed = await restored(runtime);
    expect(fitted(resumed, id, PLACE)).toBeUndefined();
    resumed.sim.scheduler.advance(WORKED);
    expect(fitted(resumed, id, PLACE)!.item.uid).toBe(plate.uid);

    const again = await restored(resumed);
    expect(fitted(again, id, PLACE)!.item.uid).toBe(plate.uid);
    expect(placeOf(again, id)).toEqual(placeOf(resumed, id));
  });

  it('refuses a plate where a body or a pile on the deck is already', () => {
    const { runtime, inventory, id } = stage();
    const { plate, over, onPlace, onStack, home } = deckSpots(runtime, id);
    const { inTheWay } = actionText(inventory.registry).vehicleParts;
    const attempt = () => service(runtime, id, PLACE, { placement: placeOf(runtime, id), fit: plate });

    expect(inventory.move(plate, { kind: 'hand', side: 'right' }).ok).toBe(true);
    runtime.player.body.pos = onPlace;
    expect(attempt()).toBe(inTheWay.player);

    runtime.player.body.pos = onStack;
    const rag = inventory.create('rag');
    expect(inventory.add(rag, { kind: 'hand', side: 'left' })).toBe(true);
    expect(inventory.move(rag, { kind: 'pile', pos: over }).ok).toBe(true);
    runtime.player.body.pos = home;
    expect(attempt()).toBe(inTheWay.other);
    expect(fitted(runtime, id, PLACE)).toBeUndefined();
  });

  it('offers only the spare that is itself what lies in the place, whichever spare is judged first', () => {
    // Alike spares are judged oldest first and share what was judged, so either of the two is the one on the deck.
    for (const lying of ['older', 'newer'] as const) {
      const { runtime, inventory, id } = stage();
      const { plate, over, onStack, underfoot } = deckSpots(runtime, id);
      const newer = atFeet(runtime, 'mounting_plate');
      const [onDeck, loose] = lying === 'older' ? [plate, newer] : [newer, plate];
      expect(inventory.move(onDeck, { kind: 'hand', side: 'left' }).ok).toBe(true);
      expect(inventory.move(loose, { kind: 'hand', side: 'right' }).ok).toBe(true);
      runtime.player.body.pos = onStack;
      expect(inventory.move(onDeck, { kind: 'pile', pos: over }).ok).toBe(true);
      expect(inventory.move(loose, { kind: 'pile', pos: underfoot }).ok).toBe(true);
      const target = {
        kind: 'vehicle' as const,
        vehicleId: id,
        site: { id: PLACE, ...copyVehicleWorkPlacement(placeOf(runtime, id)) },
      };
      const { fits } = runtime.session.crafting.vehicleFitOptions(target);
      const uids = runtime.session.crafting.vehicleFitSpares(target);
      const refusalOf = ({ uid }: Item) => fits[uids.indexOf(uid)]!.refusal;
      expect(uids).toEqual([plate.uid, newer.uid]);
      expect(refusalOf(onDeck)).toBeUndefined();
      expect(refusalOf(loose)).toBe(actionText(inventory.registry).vehicleParts.inTheWay.other);
    }
  });

  it('fails content validation for a place that bears on nothing, and for a support named twice', () => {
    const sources = vehicleContent(baseSources);
    interface Placed {
      at: [number, number, number];
      supportedBy: string[];
    }
    interface Blueprint {
      fittings: Placed[];
      emptySites?: Placed[];
    }
    /** The issues after `change` to the first blueprint with an empty place, and to that place. */
    const issuesAfter = (change: (place: Placed, blueprint: Blueprint) => void) =>
      buildRegistry(
        sources.map(({ source, data }): ContentSource => {
          const copy = structuredClone(data) as { vehicleBlueprints?: Blueprint[] };
          const blueprint = copy.vehicleBlueprints?.find(({ emptySites }) => emptySites !== undefined);
          if (blueprint) {
            change(blueprint.emptySites![0]!, blueprint);
          }
          return { source, data: copy };
        }),
      ).issues.map(({ path }) => path);
    const namedTwice = ({ supportedBy }: Placed) => supportedBy.push(supportedBy[0]!);

    expect(issuesAfter(() => undefined)).toEqual([]);
    const lift = (place: Placed) => {
      place.at[1] += 1;
    };
    const factorySupportNamedTwice = (_: Placed, { fittings }: Blueprint) =>
      namedTwice(fittings.find(({ supportedBy }) => supportedBy.length > 0)!);

    expect(issuesAfter(lift)).toContainEqual(expect.stringContaining('.emptySites['));
    expect(issuesAfter(namedTwice)).toContainEqual(expect.stringMatching(EMPTY_SUPPORTS));
    expect(issuesAfter(factorySupportNamedTwice)).toContainEqual(expect.stringMatching(FACTORY_SUPPORTS));
  });
});
