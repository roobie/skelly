import { createAuthoredGround } from '@skelly/engine/internal/core/authoredTerrainEvaluator.ts';
import { layoutGround, layoutPieces } from '@skelly/engine/internal/core/siteGround.ts';
import { applyPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import { buildFramePose } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { seatPlaceOf, seatsByFitting } from '@skelly/engine/internal/core/vehicleSeat.ts';
import { Inventory } from '@skelly/engine/inventory';
import { selectBundledMods } from '@skelly/engine/packs';
import { driverSeatOf, starterRefusal } from '@skelly/engine/vehicles';
import { BlockEntities } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { productModIntake } from '../src/product/mods.ts';
import { parkVehicles } from './parkVehicles.ts';

/** The starts whose look is driving what it parks, or sitting at its wheel. */
const DRIVING_STARTS = [
  'vehicle-track',
  'handbrake-hill-look',
  'vehicle-yard-look',
  'truck-controls-look',
  'steering-wheel-look',
  'vehicle-drive-look',
  'engine-starts-look',
  'doors-moving-look',
  'vehicle-locks-look',
  'vehicle-condition-look',
];

const BLOCK_SIZE = 0.5;

const parkedStart = (name: string) => {
  const id = `skelly.deadvox.scenario.${name}`;
  const { content, issues } = selectBundledMods(productModIntake, [], [], {
    startMod: { form: 'id', id },
    debug: true,
  });
  const { registry } = content;
  const layout = registry.layouts.get(registry.starts.get(content.startModStart!)!.site)!;
  const inventory = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  parkVehicles(inventory, layout.vehicles!, BLOCK_SIZE);
  return { issues, registry, layout, inventory };
};

it("vehicle-condition-look starts the player nearest the worn car's driver seat", () => {
  const { registry, layout, inventory } = parkedStart('vehicle-condition-look');
  const [startX, , startZ] = layout.player.position;
  const seats = layout.vehicles!.flatMap(({ placementKey }) => {
    const vehicleId = inventory.vehicles.idForPlacementKey(placementKey)!;
    const build = inventory.vehicles.get(vehicleId)!;
    const frame = buildFramePose(inventory.vehicles, BLOCK_SIZE, vehicleId);
    return [...new Set(seatsByFitting(registry, build).values())].map((fittingId) => {
      const [x, , z] = applyPose(frame, seatPlaceOf(registry, build, fittingId)!.hips);
      return { placementKey, fittingId, away: Math.hypot(x - startX, z - startZ) };
    });
  });
  const nearest = seats.sort((a, b) => a.away - b.away)[0]!;
  // The first car of the layout is the worn one.
  const worn = layout.vehicles![0]!.placementKey;
  const driver = driverSeatOf(registry, inventory.vehicles.get(inventory.vehicles.idForPlacementKey(worn)!)!)!;
  expect(nearest).toMatchObject({ placementKey: worn, fittingId: driver.fittingId });
});

it('vehicle-condition-look gives every lane the same climb', () => {
  const { registry, layout } = parkedStart('vehicle-condition-look');
  const ground = createAuthoredGround(layoutGround(registry, 1, layout, layoutPieces(registry, 1, layout)));
  const climb = ([carX, , laneZ]: readonly [number, number, number]) => {
    const heights: number[] = [];
    for (let x = Math.floor(carX / BLOCK_SIZE); x < layout.bounds.x1 / BLOCK_SIZE; x++) {
      heights.push(ground.height(x, Math.floor(laneZ / BLOCK_SIZE), layout.ground / BLOCK_SIZE));
    }
    return heights;
  };
  const [first, ...others] = layout.vehicles!.map(({ position }) => climb(position));
  expect(Math.max(...first!)).toBeGreaterThan(first![0]!);
  for (const other of others) {
    expect.soft(other).toEqual(first);
  }
});

it.each(DRIVING_STARTS)('%s parks every vehicle ready to start', (name) => {
  const { issues, registry, layout, inventory } = parkedStart(name);
  expect(issues).toEqual([]);
  expect(layout.vehicles!.length).toBeGreaterThan(0);
  for (const { placementKey } of layout.vehicles!) {
    const build = inventory.vehicles.get(inventory.vehicles.idForPlacementKey(placementKey)!)!;
    expect.soft(starterRefusal(registry, build), placementKey).toBeUndefined();
  }
});
