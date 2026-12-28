import process from 'node:process';
import { isDeepStrictEqual } from 'node:util';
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
import { type BufferAttribute, Matrix4, Mesh, SkinnedMesh, Vector3 } from 'three';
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

describe('a drawn build whose parts swing', () => {
  /** A sim second by which every swing begun at 0 has ended. */
  const Settled = 100;

  /** The parked build drawn, with every model in; `budget` is the runs of relighting one sync may spend. */
  const drawn = async (reveal?: { revealVersion: number; isRevealed: () => boolean }) => {
    const { inventory, vehicles, ids } = parked(registry, [largestBlueprint()]);
    const [id] = ids as [number];
    const library = landedModels(registry, partModels(registry, vehicles));
    await Promise.all(partModels(registry, vehicles).map((model) => library.land(model)));
    const share = { budget: Number.POSITIVE_INFINITY, spentAsked: 0 };
    const rendered = new VehicleMeshes(registry, library.models, scale.blockSize, {
      reveal,
      slice: () => {
        let left = share.budget;
        return () => {
          share.spentAsked += 1;
          left -= 1;
          return left <= 0;
        };
      },
    });
    const sync = () => rendered.sync(inventory, Settled);
    sync();
    const openables = vehicles
      .get(id)!
      .fittings.filter(({ item }) => registry.items.get(item.type)?.vehicle?.opening)
      .map((fitting) => fitting.id);
    return {
      inventory,
      vehicles,
      id,
      rendered,
      share,
      sync,
      openables,
      /** One sync asks for the change, and the next relights it within the budget. */
      settle: () => {
        sync();
        sync();
      },
      work: (fittingId: string, open: boolean) => vehicles.swingOpen(registry, id, { fittingId, open }, 0),
      /** What a renderer that never drew the build before draws. */
      fresh: () => {
        const other = new VehicleMeshes(registry, library.models, scale.blockSize);
        other.sync(inventory, Settled);
        const picture = pictureOf(other, id);
        other.dispose();
        return picture;
      },
      done: () => {
        rendered.dispose();
        library.restore();
      },
    };
  };

  const meshesOf = (rendered: VehicleMeshes, id: number): Mesh[] => {
    const meshes: Mesh[] = [];
    const group = rendered.groupFor(id)!;
    group.updateWorldMatrix(true, true);
    group.traverse((object) => {
      if (object instanceof Mesh) {
        meshes.push(object);
      }
    });
    return meshes;
  };
  const anchorsOf = (mesh: Mesh) => mesh.geometry.getAttribute(SKY_ANCHOR_ATTRIBUTE) as BufferAttribute;
  const pictureOf = (rendered: VehicleMeshes, id: number) =>
    meshesOf(rendered, id).map((mesh) => ({
      anchors: Float32Array.from(anchorsOf(mesh).array),
      at: [...mesh.matrixWorld.elements],
    }));
  const anchorArrays = (picture: ReturnType<typeof pictureOf>) => picture.map(({ anchors }) => anchors);
  const resources = (rendered: VehicleMeshes, id: number) =>
    meshesOf(rendered, id).flatMap((mesh) => [mesh, mesh.geometry, anchorsOf(mesh), mesh.material]);

  it('keeps its drawing and ends lit and posed as a fresh drawing of what it now is', async () => {
    const build = await drawn();
    try {
      const { rendered, id, openables } = build;
      const group = rendered.groupFor(id);
      const held = resources(rendered, id);
      let stillReceiversChanged = 0;
      expect(openables.length).toBeGreaterThan(0);
      for (const fittingId of openables) {
        for (const open of [true, false]) {
          const before = pictureOf(rendered, id);
          build.work(fittingId, open);
          build.settle();
          const now = pictureOf(rendered, id);

          expect(now, `${fittingId} ${open}`).toEqual(build.fresh());
          stillReceiversChanged += now.filter(
            ({ anchors, at }, index) =>
              isDeepStrictEqual(at, before[index]!.at) && !isDeepStrictEqual(anchors, before[index]!.anchors),
          ).length;
        }
      }
      expect(stillReceiversChanged, 'no surface that stayed put was relit').toBeGreaterThan(0);
      expect(rendered.groupFor(id)).toBe(group);
      for (const [index, resource] of resources(rendered, id).entries()) {
        expect(resource).toBe(held[index]);
      }
    } finally {
      build.done();
    }
  });

  it('publishes anchors whole and only for the newest pose when the parts move again before it has', async () => {
    const build = await drawn();
    try {
      const { rendered, id, openables, share, sync } = build;
      const [first, second] = openables as [string, string];
      const shut = anchorArrays(pictureOf(rendered, id));
      const unpublished = () => expect(anchorArrays(pictureOf(rendered, id))).toEqual(shut);
      /** Runs some of the pending work, but not so much that it finishes. */
      const partly = () => {
        share.budget = 2;
        const asked = share.spentAsked;
        sync();
        sync();
        expect(share.spentAsked, 'no work was done').toBeGreaterThan(asked);
        unpublished();
      };

      build.work(first, true);
      partly();
      build.work(second, true);
      partly();
      build.work(first, false);
      sync();
      const target = anchorArrays(build.fresh());
      expect(target).not.toEqual(shut);
      for (let syncs = 0; isDeepStrictEqual(anchorArrays(pictureOf(rendered, id)), shut); syncs++) {
        expect(syncs, 'never published').toBeLessThan(10_000);
        sync();
      }
      expect(anchorArrays(pictureOf(rendered, id))).toEqual(target);
    } finally {
      build.done();
    }
  });

  it('is relit from the cells it had when the part moved, and drawn carried once', async () => {
    const build = await drawn();
    try {
      const { rendered, vehicles, id, openables, share, sync } = build;
      share.budget = 1;
      build.work(openables[0]!, true);
      sync();
      sync();
      const parkedPicture = build.fresh();
      const pose = carriedAbout([0, 0, 0], { yaw: 0.7, by: [3, 1, 2] });
      vehicles.carry(id, { pose, moving: false });
      share.budget = Number.POSITIVE_INFINITY;
      sync();

      expect(anchorArrays(pictureOf(rendered, id))).toEqual(anchorArrays(parkedPicture));
      const { rotation: r, translation: t } = pose;
      const carried = new Matrix4().set(
        r[0],
        r[1],
        r[2],
        t[0],
        r[3],
        r[4],
        r[5],
        t[1],
        r[6],
        r[7],
        r[8],
        t[2],
        0,
        0,
        0,
        1,
      );
      for (const [index, { at }] of pictureOf(rendered, id).entries()) {
        const expected = carried.clone().multiply(new Matrix4().fromArray(parkedPicture[index]!.at));
        for (const [element, value] of at.entries()) {
          expect(value).toBeCloseTo(expected.elements[element]!);
        }
      }
    } finally {
      build.done();
    }
  });

  it('drops the pending anchors with a drawing it replaces', async () => {
    const build = await drawn();
    try {
      const { rendered, vehicles, id, openables, share, sync } = build;
      const geometries = meshesOf(rendered, id).map((mesh) => mesh.geometry);
      const attributes = meshesOf(rendered, id).map(anchorsOf);
      let disposed = 0;
      for (const geometry of geometries) {
        geometry.addEventListener('dispose', () => {
          disposed += 1;
        });
      }
      share.budget = 1;
      build.work(openables[0]!, true);
      sync();
      sync();
      const whole = vehicles.get(id)!;
      const removed = whole.fittings.findLast(({ item }) => registry.items.get(item.type)?.vehicle?.opening)!;
      vehicles.replace(registry, id, { ...whole, fittings: whole.fittings.filter((each) => each !== removed) });
      share.budget = Number.POSITIVE_INFINITY;
      build.settle();
      build.settle();

      expect(disposed).toBe(geometries.length);
      expect(attributes.map(({ version }) => version)).toEqual(attributes.map(() => 0));
      expect(pictureOf(rendered, id)).toEqual(build.fresh());
    } finally {
      build.done();
    }
  });

  it('waits while hidden, and stands the parts where they are saved once shown', async () => {
    const view = { revealVersion: 0, shown: true, isRevealed: () => view.shown };
    const build = await drawn(view);
    try {
      const { rendered, id, openables, share, sync } = build;
      const shut = anchorArrays(pictureOf(rendered, id));
      const group = rendered.groupFor(id);
      share.budget = 1;
      build.work(openables[0]!, true);
      sync();
      sync();
      const standing = pictureOf(rendered, id).map(({ at }) => at);
      view.shown = false;
      share.budget = Number.POSITIVE_INFINITY;
      build.work(openables[1]!, true);
      build.settle();
      expect(anchorArrays(pictureOf(rendered, id)), 'relit while hidden').toEqual(shut);

      // That swing ended unseen, so only the change of pose is left to stand the part by.
      view.shown = true;
      sync();
      const saved = build.fresh().map(({ at }) => at);
      expect(saved, 'the second part moved').not.toEqual(standing);
      expect(rendered.groupFor(id)).toBe(group);
      expect(pictureOf(rendered, id).map(({ at }) => at)).toEqual(saved);
      sync();
      expect(pictureOf(rendered, id)).toEqual(build.fresh());
    } finally {
      build.done();
    }
  });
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
