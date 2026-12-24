import process from 'node:process';
import type { Registry } from '@skelly/engine/content';
import type { SkyBounds } from '@skelly/engine/sky';
import { projectVehicleParts, type VehicleInstances, VehicleOccupancy } from '@skelly/engine/vehicles';
import type { Vec3 } from '@skelly/engine/world';
import {
  addSkyCellAnchors,
  type OwnGeometry,
  SKY_ANCHOR_ATTRIBUTE,
} from '@skelly/presentation/internal/render/skyAnchor.ts';
import { VehicleMeshes } from '@skelly/presentation/internal/render/vehicles.ts';
import { Matrix4, Mesh, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { driveSpikeRegistry } from './driveSpikeSupport.ts';
import { landedModels } from './landedModels.ts';
import { carriedAbout } from './parkedPoseSupport.ts';
import { createRuntime, registry, scale } from './snapshotTestSupport.ts';

// biome-ignore lint/style/noProcessEnv: the costs are timed only under the bench script.
const benchmarking = process.env.SKELLY_BENCH === '1';
const BENCH_RUNS = 5;
const SYNC_FRAMES = 100;

/** `blueprints` parked side by side on one runtime, by id. */
const parked = (content: Registry, blueprints: readonly string[]) => {
  const { inventory } = createRuntime(undefined, false, undefined, { registry: content });
  const ids = blueprints.map((blueprint, index) =>
    inventory.registerVehicle({
      placementKey: `rebuild.${index}`,
      blueprint,
      origin: [index * 16, 11, 0],
      facing: 'n',
    }),
  );
  return { inventory, vehicles: inventory.vehicles, ids };
};

/** Every model the builds in `vehicles` draw. */
const partModels = (content: Registry, vehicles: VehicleInstances): string[] =>
  [...vehicles.records].flatMap(([, vehicle]) =>
    vehicle.fittings.flatMap(({ item }) => content.items.get(item.type)?.model ?? []),
  );

const median = (values: number[]): number => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

/** The shipped build with the most fittings, where a box the anchor pass skips is likeliest to show. */
const largestBlueprint = (): string =>
  [...registry.vehicleBlueprints.values()].reduce((most, next) =>
    next.fittings.length > most.fittings.length ? next : most,
  ).id;

it('redraws a parked build when one of its own part models loads, and not when any other model does', async () => {
  const { inventory, vehicles, ids } = parked(registry, [largestBlueprint()]);
  const [id] = ids as [number];
  const own = partModels(registry, vehicles);
  const other = [...registry.vehicleBlueprints.values()]
    .flatMap(({ fittings }) => fittings.map(({ part }) => registry.items.get(part)?.model))
    .find((model) => model !== undefined && !own.includes(model))!;
  const library = landedModels(registry, [own[0]!, other]);
  try {
    const rendered = new VehicleMeshes(registry, library.models, scale.blockSize);
    rendered.sync(inventory, 0);
    const before = rendered.groupFor(id);
    await library.land(other);
    rendered.sync(inventory, 0);

    expect(rendered.groupFor(id), 'an unrelated model loaded').toBe(before);

    await library.land(own[0]!);
    rendered.sync(inventory, 0);

    expect(rendered.groupFor(id), 'its own part model loaded').not.toBe(before);
    rendered.dispose();
  } finally {
    library.restore();
  }
});

it('neither projects nor redraws a parked build that stands unchanged, and redraws it once its record changes', () => {
  const { inventory, vehicles, ids } = parked(registry, [largestBlueprint()]);
  const [id] = ids as [number];
  const rendered = new VehicleMeshes(
    registry,
    { version: 0, has: () => true, part: () => undefined } as never,
    scale.blockSize,
  );
  rendered.sync(inventory, 0);
  const before = rendered.groupFor(id);
  // A projected build is signed through `JSON.stringify` to compare it with its drawing; one that stands is not.
  const signed = vi.spyOn(JSON, 'stringify');
  try {
    rendered.sync(inventory, 1);

    expect(signed, 'an unchanged build').not.toHaveBeenCalled();
    expect(rendered.groupFor(id)).toBe(before);

    // Moved whole, the build keeps every part and item; only its record tells it apart.
    const build = vehicles.get(id)!;
    const [x, y, z] = build.origin;
    vehicles.replace(registry, id, { ...build, origin: [x + 1, y, z] });
    signed.mockClear();
    rendered.sync(inventory, 2);

    expect(signed, 'a changed build').toHaveBeenCalled();
    expect(rendered.groupFor(id)).not.toBe(before);
  } finally {
    signed.mockRestore();
    rendered.dispose();
  }
});

it('bounds points of a build where it is drawn, which a carry moves off where the simulation has it', () => {
  const { inventory, vehicles, ids } = parked(registry, [largestBlueprint()]);
  const [id] = ids as [number];
  const rendered = new VehicleMeshes(
    registry,
    { version: 0, has: () => true, part: () => undefined } as never,
    scale.blockSize,
  );
  rendered.sync(inventory, 0);
  const points: Vec3[] = [[0, 0, 0]];
  const bounds = () => rendered.drawnBounds(id, vehicles.get(id)!, points)!.min;
  const stood = bounds();
  const by = [3, 1, -2] as const;

  rendered.carry(id, { body: new Matrix4().makeTranslation(...by), parts: new Map() });

  expect(bounds()).toEqual(stood.map((value, axis) => expect.closeTo(value + by[axis]!)));
  rendered.dispose();
});

it('draws a build that nothing drives where the simulation has it, as a load leaves it', () => {
  const { inventory, vehicles, ids } = parked(registry, [largestBlueprint()]);
  const [id] = ids as [number];
  const rendered = new VehicleMeshes(
    registry,
    { version: 0, has: () => true, part: () => undefined } as never,
    scale.blockSize,
  );
  const drawnAt = () => {
    rendered.sync(inventory, 0);
    return rendered.groupFor(id)!.matrix.elements;
  };
  const still = [...drawnAt()];

  vehicles.carry(id, { pose: carriedAbout([0, 0, 0], { yaw: 0.7, by: [3, 1, 2] }), moving: false });
  const moved = new Matrix4().fromArray([...drawnAt()]);
  const { rotation, translation } = vehicles.carried(id)!.pose;
  expect(new Vector3(1, 0, 0).applyMatrix4(moved).toArray()).toEqual([
    rotation[0] + translation[0],
    rotation[3] + translation[1],
    rotation[6] + translation[2],
  ]);
  vehicles.carry(id, undefined);
  expect([...drawnAt()], 'put back').toEqual(still);
  rendered.dispose();
});

/** How far along the ray it enters `box` ahead of it, as the anchor pass first measured it, or infinity. */
const entryInto = ({ min, max }: SkyBounds, origin: Vector3, direction: Vector3): number => {
  let near = Number.NEGATIVE_INFINITY;
  let far = Number.POSITIVE_INFINITY;
  for (let axis = 0; axis < 3 && near <= far; axis++) {
    const [start, step] = [origin.getComponent(axis), direction.getComponent(axis)];
    if (step === 0) {
      far = start < min[axis]! || start > max[axis]! ? Number.NEGATIVE_INFINITY : far;
      continue;
    }
    const [a, b] = [(min[axis]! - start) / step, (max[axis]! - start) / step];
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near > 1e-4 && near <= far ? near : Number.POSITIVE_INFINITY;
};

/** Own geometry read as the anchor pass first read it: every box tested on every ray. */
const everyBox = (boxes: readonly SkyBounds[]): Pick<OwnGeometry, 'firstEntry'> => ({
  firstEntry: (origin, direction) =>
    Math.min(Number.POSITIVE_INFINITY, ...boxes.map((box) => entryInto(box, origin, direction))),
});

it("anchors a real build's surfaces exactly as testing every own box on every ray does", async () => {
  const { inventory, vehicles, ids } = parked(registry, [largestBlueprint()]);
  const [id] = ids as [number];
  const library = landedModels(registry, partModels(registry, vehicles));
  try {
    await Promise.all(partModels(registry, vehicles).map((model) => library.land(model)));
    const rendered = new VehicleMeshes(registry, library.models, scale.blockSize);
    rendered.sync(inventory, 0);
    // As the renderer anchors a build: against its own light-blocking cells and boxes.
    const light = VehicleOccupancy.of(registry, vehicles, scale.blockSize, 'light');
    const blocked = (x: number, y: number, z: number) => light.isSolidFor(id, x, y, z);
    const own = projectVehicleParts(registry, id, vehicles.get(id)!, scale.blockSize)
      .filter((part) => light.shareOf(part) > 0)
      .flatMap(({ boxes }) => boxes)
      .map(({ min, max }) => ({
        min: min.map((value) => value / scale.blockSize) as Vec3,
        max: max.map((value) => value / scale.blockSize) as Vec3,
      }));
    const group = rendered.groupFor(id)!;
    group.updateWorldMatrix(true, true);
    const meshes: Mesh[] = [];
    group.traverse((object) => {
      if (object instanceof Mesh) {
        meshes.push(object);
      }
    });
    const anchorsAgainst = (boxes: readonly SkyBounds[]) =>
      meshes.flatMap((mesh) => {
        const geometry = mesh.geometry.clone();
        addSkyCellAnchors(geometry, {
          toWorld: mesh.matrixWorld,
          blocked,
          own: everyBox(boxes),
          blockSize: scale.blockSize,
        });
        return [...geometry.getAttribute(SKY_ANCHOR_ATTRIBUTE).array];
      });
    const drawn = meshes.flatMap((mesh) => [...mesh.geometry.getAttribute(SKY_ANCHOR_ATTRIBUTE).array]);

    expect(drawn.length).toBeGreaterThan(0);
    expect(anchorsAgainst([]), 'own geometry stops some search on this build').not.toEqual(drawn);
    expect(drawn).toEqual(anchorsAgainst(own));
    rendered.dispose();
  } finally {
    library.restore();
  }
});

describe.runIf(benchmarking)('vehicle render cost benchmark', () => {
  // The drive spike's parked builds, which its start draws while the model library loads.
  const spike = [
    'hatchback_ballast_front',
    'classic_4x4',
    'hatchback_ballast_aft',
    'military_cargo_truck',
    'cv9040',
    'light_tactical_vehicle',
  ];

  it('times one parked build drawn whole, and a frame of parked builds that stand unchanged', async () => {
    const content = driveSpikeRegistry();
    const all = parked(content, spike);
    const library = landedModels(content, partModels(content, all.vehicles));
    try {
      await Promise.all(partModels(content, all.vehicles).map((id) => library.land(id)));
      const rebuildMs = Object.fromEntries(
        spike.map((blueprint) => {
          const { inventory } = parked(content, [blueprint]);
          const timings = Array.from({ length: BENCH_RUNS }, () => {
            const rendered = new VehicleMeshes(content, library.models, scale.blockSize);
            const start = performance.now();
            rendered.sync(inventory, 0);
            const elapsed = performance.now() - start;
            rendered.dispose();
            return elapsed;
          });
          return [blueprint, median(timings)];
        }),
      );
      const fleet = parked(content, Array.from({ length: 5 }, () => spike).flat());
      const rendered = new VehicleMeshes(content, library.models, scale.blockSize);
      rendered.sync(fleet.inventory, 0);
      const start = performance.now();
      for (let frame = 1; frame <= SYNC_FRAMES; frame++) {
        rendered.sync(fleet.inventory, frame / 60);
      }
      const syncMsPerFrame = (performance.now() - start) / SYNC_FRAMES;
      rendered.dispose();
      process.stdout.write(
        `VEHICLE_RENDER_COST ${JSON.stringify({ rebuildMs, parked: fleet.ids.length, syncMsPerFrame })}\n`,
      );
      expect(library.reports).toEqual([]);
    } finally {
      library.restore();
    }
  });
});
