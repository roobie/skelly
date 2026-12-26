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
import { Matrix4, Mesh, SkinnedMesh, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { landedModels } from './landedModels.ts';
import { carriedAbout } from './parkedPoseSupport.ts';
import { createRuntime, registry, scale } from './snapshotTestSupport.ts';
import { vehicleTrackRegistry } from './vehicleTestSupport.ts';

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

it('draws a build once, when its last model arrives, and keeps that drawing until a change to it is whole', async () => {
  const { inventory, vehicles, ids } = parked(registry, [largestBlueprint()]);
  const [id] = ids as [number];
  const whole = vehicles.get(id)!;
  const modelOf = (part: string) => registry.items.get(part)?.model;
  // A fitting whose model no other shares, taken off first so it can be fitted once the build is drawn.
  const late = whole.fittings.findLast(
    ({ item }) =>
      modelOf(item.type) &&
      whole.fittings.filter((each) => modelOf(each.item.type) === modelOf(item.type)).length === 1,
  )!;
  const lateModel = modelOf(late.item.type)!;
  const own = [...new Set(partModels(registry, vehicles))];
  vehicles.replace(registry, id, { ...whole, fittings: whole.fittings.filter((each) => each !== late) });
  const first = own.filter((model) => model !== lateModel);
  const library = landedModels(registry, own);
  try {
    const rendered = new VehicleMeshes(registry, library.models, scale.blockSize);
    for (const model of first) {
      rendered.sync(inventory, 0);
      expect(rendered.groupFor(id), 'models still to arrive').toBeUndefined();
      // biome-ignore lint/performance/noAwaitInLoops: each model arrives between two syncs.
      await library.land(model);
    }
    rendered.sync(inventory, 0);
    const drawn = rendered.groupFor(id)!;
    expect(drawn.children.length).toBeGreaterThan(0);

    vehicles.replace(registry, id, whole);
    rendered.sync(inventory, 1);
    expect(rendered.groupFor(id), 'the fitted part is still to arrive').toBe(drawn);
    expect(rendered.group.children).toContain(drawn);

    await library.land(lateModel);
    rendered.sync(inventory, 2);
    expect(rendered.groupFor(id)!.children.length).toBe(drawn.children.length + 1);
    rendered.dispose();
  } finally {
    library.restore();
  }
});

it('draws a build without a model that failed to load', async () => {
  const { inventory, vehicles, ids } = parked(registry, [largestBlueprint()]);
  const [id] = ids as [number];
  const [lost, ...rest] = [...new Set(partModels(registry, vehicles))];
  const library = landedModels(registry, [lost!, ...rest]);
  try {
    const rendered = new VehicleMeshes(registry, library.models, scale.blockSize);
    rendered.sync(inventory, 0);
    await Promise.all(rest.map((model) => library.land(model)));
    rendered.sync(inventory, 1);
    expect(rendered.groupFor(id), 'one model still to arrive').toBeUndefined();

    library.fail(lost!);
    rendered.sync(inventory, 2);
    expect(rendered.groupFor(id)!.children.length).toBeGreaterThan(0);
    expect(library.reports).toHaveLength(1);
    rendered.dispose();
  } finally {
    library.restore();
  }
});

it.each(['sat in', 'driven by a mover'] as const)(
  'draws a build %s at once from the models that are in, and once more when the rest are',
  async (use) => {
    const { inventory, vehicles, ids } = parked(registry, [largestBlueprint()]);
    const [id] = ids as [number];
    const own = [...new Set(partModels(registry, vehicles))];
    const [held, alsoHeld, ...first] = own;
    const library = landedModels(registry, own);
    try {
      const rendered = new VehicleMeshes(registry, library.models, scale.blockSize);
      const sync = () => rendered.sync(inventory, 0, use === 'sat in' ? id : undefined);
      if (use === 'driven by a mover') {
        rendered.carry(id, { body: new Matrix4(), parts: new Map() });
      }
      sync();
      await Promise.all(first.map((model) => library.land(model)));
      sync();
      const partial = rendered.groupFor(id)!;
      expect(partial.children.length).toBeGreaterThan(0);

      await library.land(held!);
      sync();
      expect(rendered.groupFor(id), 'one model still to arrive').toBe(partial);

      await library.land(alsoHeld!);
      sync();
      expect(rendered.groupFor(id)!.children.length).toBeGreaterThan(partial.children.length);
      rendered.dispose();
    } finally {
      library.restore();
    }
  },
);

it('draws a build in use whole in the end, though the drawing with its last model first failed', async () => {
  const { inventory, vehicles, ids } = parked(registry, [largestBlueprint()]);
  const [id] = ids as [number];
  const [late, ...first] = [...new Set(partModels(registry, vehicles))];
  const library = landedModels(registry, [late!, ...first]);
  try {
    const rendered = new VehicleMeshes(registry, library.models, scale.blockSize);
    await Promise.all(first.map((model) => library.land(model)));
    rendered.sync(inventory, 0, id);
    const partial = rendered.groupFor(id)!;
    await library.land(late!);
    vi.spyOn(library.models, 'part').mockImplementationOnce(() => {
      throw new Error('no copy');
    });

    expect(() => rendered.sync(inventory, 0, id)).toThrow('no copy');
    expect(rendered.groupFor(id), 'the failed drawing').toBe(partial);
    rendered.sync(inventory, 0, id);

    expect(rendered.groupFor(id)!.children.length).toBeGreaterThan(partial.children.length);
    rendered.dispose();
  } finally {
    library.restore();
  }
});

it('draws a build in use from its first rigid part, not from a skinned model no part is drawn with', async () => {
  const { inventory, vehicles, ids } = parked(registry, [largestBlueprint()]);
  const [id] = ids as [number];
  const [skin, rigid, ...late] = [...new Set(partModels(registry, vehicles))];
  expect(late.length).toBeGreaterThan(0);
  const library = landedModels(registry, [skin!, rigid!, ...late]);
  try {
    const rendered = new VehicleMeshes(registry, library.models, scale.blockSize);
    await library.land(skin!, ({ scene }) => scene.add(new SkinnedMesh()));
    expect(library.models.has(skin!)).toBe(true);
    rendered.sync(inventory, 0, id);

    await library.land(rigid!);
    rendered.sync(inventory, 0, id);

    expect(rendered.groupFor(id)!.children.length).toBeGreaterThan(0);
    rendered.dispose();
  } finally {
    library.restore();
  }
});

it('draws a build whose model was still loading when the page was hidden and play went on', async () => {
  const { inventory, vehicles, ids } = parked(registry, [largestBlueprint()]);
  const [id] = ids as [number];
  const [late, ...rest] = [...new Set(partModels(registry, vehicles))];
  const library = landedModels(registry, [late!, ...rest]);
  try {
    const rendered = new VehicleMeshes(registry, library.models, scale.blockSize);
    rendered.sync(inventory, 0);
    await Promise.all(rest.map((model) => library.land(model)));
    rendered.sync(inventory, 1);
    // What the view does on `pagehide`, after which the same view may play on.
    library.models.dispose();
    rendered.dispose();

    rendered.sync(inventory, 2);
    await library.land(late!);
    rendered.sync(inventory, 3);

    expect(rendered.groupFor(id)!.children.length).toBeGreaterThan(0);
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
  // The vehicle track's parked builds, which its start draws while the model library loads.
  const trackBuilds = [
    'hatchback_ballast_front',
    'classic_4x4',
    'hatchback_ballast_aft',
    'military_cargo_truck',
    'cv9040',
    'light_tactical_vehicle',
  ];

  it('times one parked build drawn whole, and a frame of parked builds that stand unchanged', async () => {
    const content = vehicleTrackRegistry();
    const all = parked(content, trackBuilds);
    const library = landedModels(content, partModels(content, all.vehicles));
    try {
      await Promise.all(partModels(content, all.vehicles).map((id) => library.land(id)));
      const rebuildMs = Object.fromEntries(
        trackBuilds.map((blueprint) => {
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
      const fleet = parked(content, Array.from({ length: 5 }, () => trackBuilds).flat());
      const rendered = new VehicleMeshes(content, library.models, scale.blockSize);
      // A sync starts only a few first drawings, so draw the whole fleet before timing its standing frames.
      for (const _ of fleet.ids) {
        rendered.sync(fleet.inventory, 0);
      }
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
