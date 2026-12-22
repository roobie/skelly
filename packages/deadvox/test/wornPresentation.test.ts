import { actorFigure, buildRegistry, type FigureDef, type ItemDef } from '@skelly/engine/content';
import { coverVoxels, fittedSoleLift } from '@skelly/engine/internal/core/actorWearFit.ts';
import { Inventory, toggleLight } from '@skelly/engine/inventory';
import {
  type CrowdFit,
  measureWearProfile,
  measureWearReference,
  readyMeleePose,
  runStepped,
  wornFigureFit,
  wrapPoint,
} from '@skelly/engine/pose';
import { makeScale, type Vec3 } from '@skelly/engine/world';
import { cachedWearFit, type FitBody, type WrappedPart } from '@skelly/presentation/internal/render/crowdWearFit.ts';
import { CrowdWorn } from '@skelly/presentation/internal/render/crowdWorn.ts';
import { dollReference, dollTriangles, tessellate } from '@skelly/presentation/internal/render/crowdWrap.ts';
import { Flashlight } from '@skelly/presentation/internal/render/flashlight.ts';
import { HeldPresentation } from '@skelly/presentation/internal/render/heldPresentation.ts';
import type { ItemLook } from '@skelly/presentation/internal/render/itemLook.ts';
import { FIGURE_PIVOT, type PlayerFigurePose } from '@skelly/presentation/internal/render/playerFigure.ts';
import { PLAYER_SELF_MASK_LAYER } from '@skelly/presentation/internal/render/shadowFlags.ts';
import { wornEntries, wornModelIds, wornPart } from '@skelly/presentation/internal/render/wornModels.ts';
import { HeldItems, type ModelLibrary, PlayerMeshes } from '@skelly/presentation/render';
import {
  BackSide,
  Box3,
  BoxGeometry,
  BufferGeometry,
  DataTexture,
  Float32BufferAttribute,
  FrontSide,
  Group,
  InstancedBufferGeometry,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  PerspectiveCamera,
  Quaternion,
  Scene,
  Vector3,
} from 'three';
import { describe, expect, it, vi } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { loadFigureModels } from './figureModels.ts';
import { createPlayerBody } from './playerFixture.ts';
import { wearSlotsLookRegistry } from './wearSlotsLookFixture.ts';

const base = baseRegistry();
const figure = base.figures.get('player')!;
const bodyRegions = base.models.get(figure.body.model)!.pieces!;
const bodyModels = await loadFigureModels(base);
const segment = {
  model: 'fixture_worn',
  frame: 'shin',
  pivot: [0.03, -0.07, 0.02] as Vec3,
  at: [0.01, 0.04, -0.03] as Vec3,
  turn: [20, 35, -10] as Vec3,
};
const fixtureFigure: FigureDef = {
  ...figure,
  attachmentFrames: {
    ...figure.attachmentFrames,
    shin: {
      part: 'leftLeg',
      pivot: figure.legRig.shin.pivot,
      at: [0.02, -0.05, 0.01],
      turn: [5, 15, 0],
      insideView: false,
    },
  },
};
const fixtureItem: ItemDef = {
  ...base.items.get('baseball_cap')!,
  id: 'fixture_garment',
  wearable: { slot: 'torso', encumbrance: 0 },
  figureModels: [segment, { ...segment, frame: 'head' }],
};
const carriedItem: ItemDef = {
  id: 'fixture_carry',
  name: 'Fixture carry',
  category: 'tool',
  weight: 1,
  size: [1, 1],
  workInProgress: false,
  figureModels: [segment],
};
/** A worn item on the head frame whose figure model shares its id. */
const headWorn = (id: string, slot: 'head' | 'eyes'): ItemDef => ({
  ...carriedItem,
  id,
  name: id,
  category: 'clothing',
  wearable: { slot, encumbrance: 0 },
  figureModels: [{ ...segment, model: id, frame: 'head' }],
});
const headItem = headWorn('fixture_head', 'head');
const otherHeadItem = headWorn('fixture_other_head', 'head');
const eyesItem = headWorn('fixture_eyes', 'eyes');
const registry = {
  ...base,
  items: new Map([
    ...base.items,
    ...[fixtureItem, carriedItem, headItem, otherHeadItem, eyesItem].map((item) => [item.id, item] as const),
  ]),
};
const pose = (inventory?: Inventory): PlayerFigurePose => ({
  body: createPlayerBody(makeScale(0.5), 2, 0, 3),
  yaw: 0.6,
  stepOffset: 0,
  gaitPhase: 0.8,
  moving: false,
  stance: 'standing',
  dt: 1,
  thirdPerson: true,
  ...(inventory ? { inventory } : {}),
});
/** The model a crowd garment's entry draws over a fixture under-layer. */
const overModel = 'fixture_worn_over';
const library = () => {
  const available = new Set([segment.model, overModel, headItem.id, otherHeadItem.id, eyesItem.id]);
  const models = {
    ...bodyModels,
    has: (id: string) => bodyModels.has(id) || available.has(id),
    version: 1,
    part: (id: string) => {
      if (bodyModels.has(id)) {
        return bodyModels.part(id);
      }
      if (!available.has(id)) {
        return;
      }
      const model = new Group();
      model.name = 'fixture-item-model';
      if (id === segment.model || id === overModel) {
        const surface = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
        surface.name = 'fixture-garment-surface';
        model.add(surface);
      }
      return model;
    },
    partLook: (look: ItemLook) => models.part(look.model),
  };
  return { available, models: models as unknown as ModelLibrary };
};

// A trunk curling forward through 90 degrees, as a capsule of voxels around its chain.
const hunchedTrunk = () => {
  const voxelSize = 0.04;
  const joints = [
    [0, 0, 0],
    [0, 0.3, 0],
    [0, 0.5, 0.2],
    [0, 0.52, 0.45],
  ].map((joint) => new Vector3(...joint));
  const ids = ['pelvis', 'spine', 'chest'];
  const reachOf = (p: Vector3, i: number) => {
    const d = joints[i + 1]!.clone().sub(joints[i]!);
    const l = Math.min(Math.max(p.clone().sub(joints[i]!).dot(d) / d.lengthSq(), 0), 1);
    return p.distanceTo(joints[i]!.clone().addScaledVector(d, l));
  };
  const voxels: Vec3[][] = [[], [], []];
  for (let x = -0.2; x <= 0.2; x += voxelSize) {
    for (let y = -0.2; y <= 0.75; y += voxelSize) {
      for (let z = -0.2; z <= 0.7; z += voxelSize) {
        const p = new Vector3(x, y, z);
        const reaches = ids.map((_, i) => reachOf(p, i));
        const bone = reaches.indexOf(Math.min(...reaches));
        if (reaches[bone]! <= 0.12) {
          voxels[bone]!.push([x, y, z]);
        }
      }
    }
  }
  const body: FitBody = {
    bodyPlan: 'fixture',
    scale: 1,
    voxelSize,
    bones: ids.map((id, i) => ({
      id,
      parent: i === 0 ? null : ids[i - 1]!,
      head: joints[i]!.toArray(),
      tail: joints[i + 1]!.toArray(),
      voxels: voxels[i]!,
      hull: [voxels[i]![0]!],
    })),
  };
  const cubes = voxels.flat().map((v) => new Vector3(...v));
  const outside = (d: number) => Math.max(Math.abs(d) - voxelSize / 2, 0);
  const gap = (p: Vector3) =>
    Math.min(...cubes.map((c) => p.clone().sub(c)).map((d) => Math.hypot(outside(d.x), outside(d.y), outside(d.z))));
  return { body, ids, gap };
};

// Barycentric weights over a face: its corners and the middles of its edges, enough on faces cut as fine as a wrap's.
const STEPS = 2;
const facePoints = Array.from({ length: STEPS + 1 }, (_a, a) =>
  Array.from({ length: STEPS + 1 - a }, (_b, b) => [a / STEPS, b / STEPS, (STEPS - a - b) / STEPS]),
).flat();

/** How deep a point stands inside the voxel cubes of the bones a fit wraps, or 0 outside them all. */
const depthInBody = (body: FitBody, fit: CrowdFit) => {
  const size = body.voxelSize;
  const wrapped = new Set(fit.byPlan?.[body.bodyPlan] ?? fit.bones);
  const cubes = new Map<string, Vec3[]>();
  const cell = (x: number, y: number, z: number) => [x, y, z].map((n) => Math.floor(n / size)).join();
  for (const [x, y, z] of body.bones.filter(({ id }) => wrapped.has(id)).flatMap(({ voxels }) => voxels ?? [])) {
    const at = cell(x, y, z);
    cubes.set(at, [...(cubes.get(at) ?? []), [x, y, z]]);
  }
  const near = [-1, 0, 1].flatMap((x) => [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((z) => [x, y, z] as const)));
  return (p: Vector3) =>
    near
      .flatMap(([x, y, z]) => cubes.get(cell(p.x + x * size, p.y + y * size, p.z + z * size)) ?? [])
      .reduce(
        (deep, [x, y, z]) =>
          Math.max(deep, size / 2 - Math.max(Math.abs(p.x - x), Math.abs(p.y - y), Math.abs(p.z - z))),
        0,
      );
};

/**
 * How deep each point of a wrapped mesh's outer cloth stands inside the voxels it wraps: cloth is measured against the
 * body itself, not the profile it was wrapped on. A face past the chain's ends or through the doll's skin is not outer
 * cloth. Voxels of other bones do not count, since a resting arm lies through a jacket's side.
 */
const outerSinks = (geometry: BufferGeometry, wrap: WrappedPart, body: FitBody) => {
  const place = (q: Vector3) => wrapPoint(wrap, wrap.fit, body.scale, q.toArray());
  const depth = depthInBody(body, wrap.fit);
  const split = runStepped(tessellate(geometry, wrap));
  const position = split.getAttribute('position');
  const index = split.index!;
  const source = Array.from({ length: position.count }, (_, i) =>
    new Vector3().fromBufferAttribute(position, i).applyMatrix4(wrap.local),
  );
  const placed = source.map((q) => new Vector3(...place(q).position));
  const sinks: number[] = [];
  for (let f = 0; f < index.count; f += 3) {
    const corners = [0, 1, 2].map((k) => index.getX(f + k));
    const blend = (of: readonly Vector3[], at: readonly number[]) =>
      corners.reduce((sum, i, k) => sum.addScaledVector(of[i]!, at[k]!), new Vector3());
    const points = facePoints.map((at) => ({ q: blend(source, at), flat: blend(placed, at) }));
    if (points.every(({ q }) => Math.abs(q.y) <= wrap.fit.size[1] / 2 && place(q).relief >= 0)) {
      sinks.push(...points.map(({ flat }) => depth(flat)));
    }
  }
  return sinks;
};

describe('crowd wear', () => {
  const fit: CrowdFit = { bones: ['limb'], axis: 'up', centre: [0, 0, 0], size: [1, 1, 1] };
  const figureBody = (seed: number, voxelSize: number): FitBody & { seed: number } => ({
    bodyPlan: 'fixture',
    seed,
    scale: 1,
    voxelSize,
    bones: [
      {
        id: 'limb',
        parent: null,
        head: [0, 0, 0],
        tail: [0, 1, 1],
        voxels: [
          [0, 0, 0],
          [0, 1, 1],
        ],
        hull: [[0, 0, 0]],
      },
    ],
  });

  it('fits a frame-less tilted limb tightly around projected cubes, not its world bounds', () => {
    const body = figureBody(1, 0.25);
    const entry = { ...segment, at: fit.centre, pivot: fit.centre, turn: fit.centre };
    const { matrix } = runStepped(cachedWearFit(body, fit, entry))!;
    const inverse = matrix.clone().invert();
    const box = new Box3();
    for (const centre of body.bones[0]!.voxels!) {
      for (let corner = 0; corner < 8; corner++) {
        const point = new Vector3(...centre);
        for (let axis = 0; axis < 3; axis++) {
          point.setComponent(axis, point.getComponent(axis) + ((corner & (1 << axis) ? 1 : -1) * body.voxelSize) / 2);
        }
        box.expandByPoint(point.applyMatrix4(inverse));
      }
    }
    expect(box.getCenter(new Vector3()).length()).toBeCloseTo(0);
    expect(box.getSize(new Vector3()).distanceTo(new Vector3(...fit.size))).toBeCloseTo(0);
    expect(matrix.determinant()).toBeGreaterThan(0);
    expect(new Vector3(1, 0, 0).transformDirection(matrix).x).toBeCloseTo(1);
  });

  it('lifts the pose by the sole extension of the fitted boot, including body scale', () => {
    const body = { ...figureBody(1, 0.25), scale: 1.5 };
    const sole: CrowdFit = { ...fit, axis: 'sole', size: [1, 2, 1] };
    const entry = { ...segment, at: fit.centre, pivot: fit.centre, turn: fit.centre };
    const slot = 'fixture_boot';
    const item = { ...fixtureItem, wearable: { slot, encumbrance: 0 }, figureModels: [entry] };
    const model = { ...base.models.get(figure.body.model)!, id: entry.model, soleLift: 0.1 };
    const inventory = new Inventory({
      ...registry,
      items: new Map(registry.items).set(item.id, item),
      models: new Map(registry.models).set(model.id, model),
      wearSlots: new Map(registry.wearSlots).set(slot, {
        ...registry.wearSlots.get('feet')!,
        id: slot,
        attachmentFrames: [entry.frame],
        crowdFit: { [entry.frame]: sole },
      }),
    });
    const { matrix } = runStepped(cachedWearFit(body, sole, entry))!;
    const bottom = new Vector3(0, -sole.size[1] / 2 - model.soleLift, 0).applyMatrix4(matrix).y;
    const lift = fittedSoleLift(body, inventory.registry, { [slot]: inventory.create(item.id) });
    expect(lift).toBeGreaterThan(0);
    expect(bottom * body.scale + lift).toBeCloseTo((-body.voxelSize * body.scale) / 2);
  });

  it('keeps cloth modelled over the naked doll outside a hunched body wherever the doll is narrower than its box', () => {
    const { body, gap } = hunchedTrunk();
    const trunk = base.wearSlots.get('torso')!.crowdFit!.clothing_body!;
    const reference = runStepped(dollReference(bodyModels, trunk))!;
    const surface = { profile: runStepped(measureWearProfile(body, trunk))!, reference };
    const skin = dollTriangles(bodyModels, trunk);
    const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
    const gaps: number[] = [];
    for (let i = 0; i < skin.length; i += 9) {
      a.fromArray(skin, i);
      b.fromArray(skin, i + 3);
      c.fromArray(skin, i + 6);
      const centre = a.clone().add(b).add(c).divideScalar(3);
      const normal = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
      // Cloth over the doll's sides; its end caps lie inside the cross-section the wrap scales.
      if (Math.abs(normal.y) < 0.5 && Math.abs(centre.y / trunk.size[1]) < 0.45) {
        const q = centre.toArray() as Vec3;
        gaps.push(gap(new Vector3(...wrapPoint(surface, trunk, body.scale, q).position)));
      }
    }
    expect(gaps.length).toBeGreaterThan(0);
    expect(Math.min(...gaps)).toBeGreaterThan(0);
  });

  it('wraps a box doll within clearance of a hunched body and seats a rigid load on it', () => {
    const { body, ids, gap } = hunchedTrunk();
    const { voxelSize } = body;
    const clearance = 0.01;
    const size: Vec3 = [0.3, 0.6, 0.25];
    const doll = [{ model: 'fixture_doll', part: 'box', at: [0, 0, 0] as Vec3 }];
    const trunk: CrowdFit = { bones: ids, axis: 'up', centre: [0, 0, 0], size, wrap: { clearance, doll } };
    const box = new BoxGeometry(...size).toNonIndexed().getAttribute('position').array;
    const reference = runStepped(measureWearReference(trunk, box))!;
    const surface = { profile: runStepped(measureWearProfile(body, trunk))!, reference };
    const gaps: number[] = [];
    for (let t = 0.1; t < 0.95; t += 0.1) {
      for (let k = 0; k < 24; k++) {
        const theta = (k / 24) * 2 * Math.PI;
        const reach =
          1 / Math.max(Math.abs(Math.cos(theta)) / (size[0] / 2), Math.abs(Math.sin(theta)) / (size[2] / 2));
        const q: Vec3 = [reach * Math.cos(theta), (t - 0.5) * size[1], reach * Math.sin(theta)];
        gaps.push(gap(new Vector3(...wrapPoint(surface, trunk, body.scale, q).position)));
      }
    }
    // A board on the back, reaching down over the curl; its own span sets its height, so the mount names only the face.
    const back = { ...trunk, rigidAt: [0, 0, -0.5] as Vec3 };
    const entry = { ...segment, at: [0, 0, 0] as Vec3, pivot: [0, 0, 0] as Vec3, turn: [0, 0, 0] as Vec3 };
    const [lo, hi, face, depth] = [-0.1 * size[1], 0.2 * size[1], -0.5 * size[2], 0.1];
    const board = new Box3(new Vector3(-0.1, lo, face - depth), new Vector3(0.1, hi, face));
    const load = runStepped(cachedWearFit(body, back, entry, { reference, load: board }))!.matrix;
    const outward: number[] = [];
    for (const y of [lo, (lo + hi) / 2, hi]) {
      const onBack = gap(new Vector3(0, y, face).applyMatrix4(load));
      gaps.push(onBack);
      outward.push(gap(new Vector3(0, y, face - depth).applyMatrix4(load)) - onBack);
    }
    // Outside the body, and no further from it than the clearance plus one voxel of measuring coarseness: the board's
    // lower edge lies on the back as its mount does.
    expect(Math.min(...gaps)).toBeGreaterThan(0);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(clearance + voxelSize);
    // The load turns with the curled back: its own depth stands out from the body, not into it.
    expect(Math.min(...outward)).toBeGreaterThan(depth - voxelSize);
  });

  it('cuts both sides of a hard edge alike when only one of its faces is wide around the chain', () => {
    const doll = [{ model: 'fixture_doll', part: 'box', at: [0, 0, 0] as Vec3 }];
    const at = (degrees: number, y: number) => {
      const angle = (degrees * Math.PI) / 180;
      return [0.4 * Math.cos(angle), y, 0.4 * Math.sin(angle)];
    };
    // An edge across the ray at 0 degrees, stored once per face as a hard edge is; no node plane passes the faces.
    const [a, b] = [at(-2, 0.01), at(2, 0.01)];
    const [narrow, wide] = [
      [0, 1, 0],
      [1, 0, 0],
    ];
    const geometry = new BufferGeometry();
    const corners = [a, b, at(0, 0.03), b, a, at(60, -0.03)].flat();
    geometry.setAttribute('position', new Float32BufferAttribute(corners, 3));
    const normals = [narrow, narrow, narrow, wide, wide, wide].flat();
    geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
    const wrapped = { ...fit, wrap: { clearance: 0.006, doll } };
    const cut = runStepped(tessellate(geometry, { local: new Matrix4(), fit: wrapped }));
    const position = cut.getAttribute('position');
    const normal = cut.getAttribute('normal');
    const [from, to] = [new Vector3(...a), new Vector3(...b)];
    // The points a face puts on the edge, as its own vertices with its own normal.
    const onEdge = (side: number[]) =>
      new Set(
        [...cut.index!.array]
          .filter((i) => side.every((n, k) => normal.getComponent(i, k) === n))
          .map((i) => new Vector3().fromBufferAttribute(position, i))
          .filter((p) => Math.abs(p.distanceTo(from) + p.distanceTo(to) - from.distanceTo(to)) < 1e-6)
          .map((p) => p.toArray().join()),
      );
    expect(onEdge(wide).size).toBeGreaterThan(2);
    expect(onEdge(narrow)).toEqual(onEdge(wide));
  });

  it('keeps the cuts of a wrapped face finite however small its clearance', () => {
    const doll = [{ model: 'fixture_doll', part: 'box', at: [0, 0, 0] as Vec3 }];
    const cutAt = (clearance: number) => {
      const wrapped = { ...fit, wrap: { clearance, doll } };
      return runStepped(tessellate(new BoxGeometry(), { local: new Matrix4(), fit: wrapped })).index!.count;
    };
    expect(cutAt(Number.MIN_VALUE)).toBe(cutAt(1e-9));
  });

  it('joins a face to a corner of another face that rests on its side', () => {
    const doll = [{ model: 'fixture_doll', part: 'box', at: [0, 0, 0] as Vec3 }];
    // Two small faces meet part of the way along the wide face's lower side, off every ray it is cut on.
    const [left, middle, right] = [
      [-0.3, 0.01, 0.4],
      [0.05, 0.01, 0.4],
      [0.3, 0.01, 0.4],
    ];
    const geometry = new BufferGeometry();
    const corners = [left, right, [0, 0.03, 0.4], middle, left, [-0.1, -0.01, 0.4], right, middle, [0.1, -0.01, 0.4]];
    geometry.setAttribute('position', new Float32BufferAttribute(corners.flat() as number[], 3));
    const wrapped = { ...fit, wrap: { clearance: 0.006, doll } };
    const cut = runStepped(tessellate(geometry, { local: new Matrix4(), fit: wrapped }));
    const position = cut.getAttribute('position');
    // Which way the faces run along the seam: each stretch once from above and once from below.
    const stretches = new Map<string, number>();
    const at = (k: number) => new Vector3().fromBufferAttribute(position, cut.index!.getX(k));
    for (let k = 0; k < cut.index!.count; k++) {
      const [from, to] = [at(k), at(k % 3 === 2 ? k - 2 : k + 1)];
      if (from.y === to.y && Math.abs(from.y - middle![1]!) < 1e-6) {
        const [low, high] = [from.x, to.x].sort((p, r) => p - r);
        const key = `${low},${high}`;
        stretches.set(key, (stretches.get(key) ?? 0) + Math.sign(to.x - from.x));
      }
    }
    expect(stretches.size).toBeGreaterThan(2);
    expect([...stretches.values()].every((n) => n === 0)).toBe(true);
  });

  it('measures fits on one bone chain once and still gives each a profile of its own', () => {
    const { body, ids } = hunchedTrunk();
    const wrap = { clearance: 0.01, doll: [] };
    const trunk: CrowdFit = { bones: ids, axis: 'up', centre: [0, 0, 0], size: [0.3, 0.6, 0.25], wrap };
    const [jacket, vest] = [trunk, { ...trunk, size: [0.4, 0.6, 0.3] as Vec3 }].map((worn) =>
      runStepped(measureWearProfile(body, worn)),
    );
    expect(vest!.nodes).toBe(jacket!.nodes);
    expect(vest).not.toBe(jacket);
  });

  it('covers the voxels alike whatever order the body lists them in', () => {
    const { body, ids } = hunchedTrunk();
    const wrap = { clearance: 0.01, doll: [] };
    const trunk: CrowdFit = { bones: ids, axis: 'up', centre: [0, 0, 0], size: [0.3, 0.6, 0.25], wrap };
    // Short of the measured surface all round, so the cover has to raise it.
    const short = runStepped(measureWearProfile(body, trunk))!.nodes.map((node) => ({
      ...node,
      radii: node.radii.map((r) => r * 0.9),
    }));
    const voxels = body.bones.flatMap((bone) => bone.voxels!);
    const [radii, again] = [voxels, [...voxels].reverse()].map((order) =>
      runStepped(coverVoxels(short, order, body.voxelSize / 2)).flatMap((node) => node.radii),
    );
    const before = short.flatMap((node) => node.radii);
    expect(Math.max(...radii!.map((r, i) => r - before[i]!))).toBeGreaterThan(wrap.clearance);
    // A tenth of the clearance: far less than anyone could see.
    expect(Math.max(...radii!.map((r, i) => Math.abs(r - again![i]!)))).toBeLessThan(wrap.clearance / 10);
  });

  // A brute's broad body catches both faults: cloth left uncut along the rays sinks into the body under the jacket, and
  // the voxels a profile leaves uncovered stand out through the cloth at its shoulders.
  it('keeps every flat face of outer cloth outside the voxels of the bones it wraps', async () => {
    const figures = stackActorFigureFiles(base);
    const items = ['jacket', 'jeans'];
    const inventory = new Inventory(base);
    const worn = Object.fromEntries(items.map((id) => [base.items.get(id)!.wearable!.slot, inventory.create(id)]));
    const models = await loadFigureModels(base, 'player', wornModelIds(base, worn));
    const under = wornFigureFit(base, worn);
    const { body } = actorFigure(figures, base.actors.get('brute_shambler')!, 5);
    const pieces: { piece: string; sinks: number[] }[] = [];
    for (const [slot, item] of Object.entries(worn)) {
      for (const { entry, look } of wornEntries(base, item, under)) {
        const bound = base.wearSlots.get(slot)!.crowdFit?.[entry.frame];
        const reference = bound?.wrap && runStepped(dollReference(models, bound));
        const wrap = bound && reference && runStepped(cachedWearFit(body, bound, entry, { reference }))?.wrap;
        const model = wrap && wornPart(models, look, base);
        model?.updateMatrixWorld(true);
        model?.traverseVisible((node) => {
          if (wrap && node instanceof Mesh) {
            const sinks = outerSinks(node.geometry.clone().applyMatrix4(node.matrixWorld), wrap, body);
            pieces.push({ piece: `${slot} ${entry.frame}`, sinks });
          }
        });
      }
    }
    expect(pieces.length).toBeGreaterThan(0);
    for (const { piece, sinks } of pieces) {
      expect(sinks.length, piece).toBeGreaterThan(0);
      expect(
        sinks.reduce((p, s) => Math.max(p, s)),
        piece,
      ).toBe(0);
    }
  });

  // A clock that stands still leaves every frame time for all the fitting there is. The garment's slot binds the
  // crowd fit; the torso slot keeps its under-layer fit for the garment to change its look by.
  const layer = 'fixture_layer';
  const underItem: ItemDef = {
    ...fixtureItem,
    id: 'fixture_under_layer',
    wearable: { slot: 'torso', encumbrance: 0, figureFit: 'fixture' },
    figureModels: [],
  };
  const setup = (worn = fit, figureModels: ItemDef['figureModels'] = [segment], now = () => 0) => {
    const item = { ...fixtureItem, wearable: { slot: layer, encumbrance: 0 }, figureModels };
    const { capability: _capability, ...torso } = registry.wearSlots.get('torso')!;
    const inventory = new Inventory({
      ...registry,
      items: new Map(registry.items).set(item.id, item).set(underItem.id, underItem),
      wearSlots: new Map(registry.wearSlots).set(layer, {
        ...torso,
        id: layer,
        attachmentFrames: [segment.frame],
        crowdFit: { [segment.frame]: worn },
      }),
    });
    const { available, models } = library();
    const crowd = new CrowdWorn({ inventory, models }, new DataTexture(), now);
    const equip = (row: number, body: FitBody) => crowd.sync(row, body, { [layer]: inventory.create(item.id) });
    const visible = () =>
      crowd.group.children.flatMap((child) =>
        child.visible && child instanceof Mesh && child.geometry instanceof InstancedBufferGeometry ? [child] : [],
      );
    const draws = () => {
      crowd.flush();
      return visible().map(({ geometry }) => geometry.instanceCount);
    };
    // Each drawn garment instance's crowd row, and whether it is wrapped: its pose bone names a profile row instead of a
    // bone.
    const instances = () =>
      visible().flatMap(({ geometry }) => {
        const { array } = geometry.getAttribute('wearFit');
        return Array.from({ length: geometry.instanceCount }, (_, n) => ({
          row: array[16 * n + 3]!,
          wrapped: array[16 * n + 7]! < 0,
        }));
      });
    const wrapped = () => instances().map((instance) => instance.wrapped);
    return { crowd, inventory, item, available, models, equip, draws, instances, wrapped };
  };

  it('draws one shared look for distinct owners on different seed bodies', () => {
    const { equip, draws } = setup();
    const bodies = [figureBody(1, 0.2), figureBody(2, 0.4)];
    bodies.forEach((body, index) => {
      equip(index, body);
    });
    expect(draws()).toEqual([bodies.length]);
  });

  it('releases a row’s clothing before its next occupant and resets reveal on reuse', () => {
    const { crowd, equip, draws } = setup();
    const body = figureBody(1, 0.2);
    equip(0, body);
    expect(draws()).not.toHaveLength(0);
    crowd.free(0);
    expect(draws()).toEqual([]);
    equip(0, body);
    crowd.reveal(0, false);
    expect(draws()).toEqual([]);
    crowd.free(0);
    equip(0, body);
    expect(draws()).toEqual([1]);
  });

  it('splits a wrapped look apart for each of its placements in the fit box', () => {
    const doll = [{ model: 'player_bust', part: 'torso', at: [0, -0.43, 0] as Vec3 }];
    const placements = [segment, { ...segment, at: [0.2, 0.1, 0] as Vec3 }];
    const { equip, draws } = setup({ ...fit, wrap: { clearance: 0.01, doll } }, placements);
    equip(0, figureBody(1, 0.2));
    expect(draws()).toEqual([1, 1]);
  });

  const doll = [{ model: 'player_bust', part: 'torso', at: [0, -0.43, 0] as Vec3 }];
  const wrappedFit: CrowdFit = { ...fit, wrap: { clearance: 0.01, doll } };

  // Every look at this clock takes a second, more than any frame's allowance, so a frame admits only its first step.
  const slowClock = () => {
    let clock = 0;
    return () => {
      clock += 1000;
      return clock;
    };
  };

  it('spreads the fitting of a new wearer over frames, drawing its box fit from the first until it wraps', () => {
    const { crowd, equip, draws, wrapped } = setup(wrappedFit, [segment], slowClock());
    equip(0, figureBody(1, 0.2));
    const frames: { steps: number; wrapped: boolean[] }[] = [];
    do {
      const before = crowd.completed;
      draws();
      frames.push({ steps: crowd.completed - before, wrapped: wrapped() });
    } while (frames.at(-1)!.steps > 0);
    expect(frames.length).toBeGreaterThan(2);
    expect(frames.slice(0, -1).map(({ steps }) => steps)).toEqual(frames.slice(0, -1).map(() => 1));
    expect(frames.map((frame) => frame.wrapped.length)).toEqual(frames.map(() => 1));
    expect(frames[0]!.wrapped).toEqual([false]);
    expect(frames.at(-1)!.wrapped).toEqual([true]);
  });

  it('keeps a part wrapped while its new look loads and is fitted, and draws a wearer equipped meanwhile once it loads', () => {
    const entry = { ...segment, overTorso: { fixture: overModel } };
    const { crowd, inventory, item, available, models, draws, instances } = setup(wrappedFit, [entry], slowClock());
    const body = figureBody(1, 0.2);
    const garment = inventory.create(item.id);
    // Whether each row's drawn instances are wrapped, frame by frame, until a frame finds no fitting left to do.
    const settle = () => {
      const drawn: ReturnType<typeof instances>[] = [];
      let before: number;
      do {
        before = crowd.completed;
        draws();
        drawn.push(instances());
      } while (crowd.completed > before);
      return (row: number) =>
        drawn.map((frame) => frame.flatMap((instance) => (instance.row === row ? [instance.wrapped] : [])));
    };
    crowd.sync(0, body, { [layer]: garment, torso: inventory.create(underItem.id) });
    expect(settle()(0).at(-1)).toEqual([true]);
    // The under-layer comes off, so the garment's entry draws its own model in place of the one over the layer; that
    // model is still loading. A second wearer puts on the garment meanwhile, with nothing yet to draw.
    available.delete(segment.model);
    const bare = { [layer]: garment };
    const [newcomer, newcomerWorn] = [figureBody(2, 0.2), { [layer]: inventory.create(item.id) }];
    crowd.sync(0, body, bare);
    crowd.sync(1, newcomer, newcomerWorn);
    const loading = settle();
    expect(loading(0)).toEqual(loading(0).map(() => [true]));
    expect(loading(1)).toEqual(loading(1).map(() => []));
    available.add(segment.model);
    Object.assign(models, { version: models.version + 1 });
    crowd.sync(0, body, bare);
    crowd.sync(1, newcomer, newcomerWorn);
    const changing = settle();
    expect(changing(0).length).toBeGreaterThan(2);
    expect(changing(0)).toEqual(changing(0).map(() => [true]));
    expect(changing(1).map((frame) => frame.length)).toEqual(changing(1).map(() => 1));
  });

  it('keeps a look’s split faces when its last wearer leaves', () => {
    const { crowd, equip, draws } = setup(wrappedFit);
    const faces = () => {
      equip(0, figureBody(1, 0.2));
      expect(draws()).toEqual([1]);
      return crowd.group.children.flatMap((child) => (child instanceof Mesh ? [child.geometry.index] : []))[0];
    };
    const first = faces();
    crowd.free(0);
    expect(draws()).toEqual([]);
    expect(crowd.group.children).toHaveLength(0);
    expect(faces()).toBe(first);
  });

  it('culls the far faces of a plain and a mirrored placement alike', () => {
    const sides = (worn: CrowdFit) => {
      const { crowd, equip } = setup(worn);
      equip(0, figureBody(1, 0.2));
      crowd.flush();
      return crowd.group.children.flatMap((child) =>
        child.visible && child instanceof Mesh && !child.castShadow ? [child.material.side] : [],
      );
    };
    expect(sides(fit)).toEqual([FrontSide]);
    // A mirror turns the faces' winding over, so its draw keeps the faces wound away from the camera.
    expect(sides({ ...fit, mirror: true })).toEqual([BackSide]);
    const wrap = { clearance: 0.01, doll: [{ model: 'player_bust', part: 'torso', at: [0, -0.43, 0] as Vec3 }] };
    expect(sides({ ...fit, wrap, mirror: true })).toEqual([BackSide]);
  });
});

describe('shared worn presentation', () => {
  it('applies every slot self-view policy after frame masking without changing the world view', () => {
    const slots = ['fixture_hidden_one', '__proto__', 'fixture_visible'];
    const wristFrame = 'fixture_wrist';
    const maskedFigure: FigureDef = {
      ...fixtureFigure,
      attachmentFrames: {
        ...fixtureFigure.attachmentFrames,
        [wristFrame]: {
          part: 'rightArm',
          pivot: figure.armRig.hand.pivot,
          at: [0, 0, 0],
          turn: [0, 0, 0],
          insideView: false,
        },
      },
    };
    const content = {
      ...registry,
      wearSlots: new Map(
        slots.map((id) => [
          id,
          {
            id,
            label: id,
            attachmentFrames: ['shin', wristFrame],
            inventory: { visibility: 'occupied' as const, order: 0 },
            selfView: id === 'fixture_visible' ? ('frame' as const) : ('hidden' as const),
          },
        ]),
      ),
      items: new Map([
        ...registry.items,
        ...slots.map((slot): [string, ItemDef] => [
          slot,
          {
            ...fixtureItem,
            id: slot,
            wearable: { slot, encumbrance: 0 },
            figureModels: [segment, { ...segment, frame: wristFrame }],
          },
        ]),
      ]),
    };
    const inventory = new Inventory(content);
    expect(inventory.add(inventory.create(carriedItem.id), { kind: 'hand', side: 'right' })).toBe(true);
    const source = { registry: content, worn: Object.fromEntries(slots.map((slot) => [slot, inventory.create(slot)])) };
    const { models } = library();
    const meshes = new PlayerMeshes(0.5, maskedFigure, content.models, models);
    const expectSelfMask = () => {
      for (const slot of slots) {
        const groups = meshes.group.getObjectsByProperty('name', `worn-${slot}`);
        expect(groups.length).toBeGreaterThan(content.items.get(slot)!.figureModels!.length);
        for (const group of groups) {
          group.traverse((object) => {
            expect(object.layers.isEnabled(PLAYER_SELF_MASK_LAYER), slot).toBe(slot !== 'fixture_visible');
          });
        }
      }
    };
    try {
      meshes.sync({ ...pose(), heldItems: inventory, wornItems: source, thirdPerson: false });
      expectSelfMask();
      meshes.syncHeldView(undefined, { firearms: [] });
      expectSelfMask();
      meshes.setLayer(0);
      meshes.sync({ ...pose(), heldItems: inventory, wornItems: source });
      for (const slot of slots) {
        const groups = meshes.group.getObjectsByProperty('name', `worn-${slot}`);
        expect(groups.length).toBeGreaterThan(0);
        for (const group of groups) {
          group.traverse((object) => expect(object.layers.isEnabled(0), slot).toBe(true));
        }
      }
    } finally {
      meshes.dispose();
    }
  });

  it.each([
    { slot: 'fixture_crown', suppliesRole: true },
    { slot: 'constructor', suppliesRole: true },
    { slot: 'head', suppliesRole: false },
  ])('resolves visor and unmodeled beam fallback by headEquipment: $slot / $suppliesRole', ({ slot, suppliesRole }) => {
    const wearable: ItemDef = {
      ...carriedItem,
      id: 'fixture_optical_equipment',
      figureModels: undefined,
      wearable: {
        slot,
        encumbrance: 0,
        ...(suppliesRole ? { viewModel: { model: segment.model, tint: 0.2, darkening: 0.6 } } : {}),
      },
      light: {
        radius: 10,
        seenFrom: 20,
        color: '#ffffff',
        intensity: 2,
        beam: { angleDegrees: 30, decay: 2, penumbra: 0.2 },
      },
    };
    const content = {
      ...registry,
      wearSlots: new Map([
        [
          slot,
          {
            id: slot,
            label: 'Fixture optical equipment',
            attachmentFrames: ['head'],
            inventory: { visibility: 'occupied' as const, order: 0 },
            selfView: 'frame' as const,
            ...(suppliesRole ? { capability: ['headEquipment' as const] } : {}),
          },
        ],
      ]),
      items: new Map([...registry.items, [wearable.id, wearable]]),
    };
    const inventory = new Inventory(content);
    const item = inventory.create(wearable.id);
    expect(inventory.add(item, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    expect(inventory.move(item, { kind: 'worn' }).ok).toBe(true);
    expect(toggleLight(content, item)).toBeUndefined();
    const { models } = library();
    const view = new HeldItems(inventory, models, fixtureFigure, { nearPlaneMetres: 0.01, playerViewFovDegrees: 75 });
    const camera = new PerspectiveCamera();
    const beam = new Flashlight(new Scene(), 1, 0.1, false);
    const held = {
      lensOf: vi.fn(() => false),
      shoulderPosition: vi.fn(),
      eyePosition: (out: Vector3) => {
        out.set(1, 2, 3);
      },
      aimDirection: (out: Vector3) => {
        out.set(0, 0, -1);
      },
    };
    try {
      view.update(camera);
      expect(Boolean(view.warmUpTarget.camera.getObjectByName('fixture-item-model'))).toBe(suppliesRole);
      beam.update({ registry: content, lit: item, held, camera, inventory });
      expect(beam.light.intensity > 0).toBe(suppliesRole);
      if (suppliesRole) {
        expect(beam.light.position.toArray()).toEqual([1, 2, 3]);
      }
      held.lensOf.mockImplementation(() => true);
      beam.update({ registry: content, lit: item, held, camera, inventory });
      expect(beam.light.intensity).toBeGreaterThan(0);
      expect(inventory.move(item, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
      view.update(camera);
      expect(view.warmUpTarget.camera.getObjectByName('fixture-item-model')).toBeUndefined();
    } finally {
      beam.dispose();
      view.dispose();
    }
  });

  it('attaches base torso clothing and the admitted unfamiliar wearable to their authored frames', async () => {
    const content = wearSlotsLookRegistry();
    const admittedFigure = content.figures.get('player')!;
    const torsoClothing = [...content.items.values()].filter(
      (item) => item.category === 'clothing' && item.wearable?.slot === 'torso',
    );
    expect(torsoClothing.length).toBeGreaterThan(0);
    const wearables = [...torsoClothing, content.items.get('fixture_survey_pack')!];
    const wornModels = wearables.map((item) => {
      expect(item.figureModels?.length).toBeGreaterThan(0);
      return item.figureModels!.map(({ model }) => model);
    });
    const libraries = await Promise.all(
      wornModels.map((models) => loadFigureModels(content, admittedFigure.id, models)),
    );
    for (const [index, definition] of wearables.entries()) {
      const inventory = new Inventory(content);
      const item = inventory.create(definition.id);
      expect(inventory.add(item, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
      expect(inventory.move(item, { kind: 'worn' }).ok).toBe(true);
      const { slot } = definition.wearable!;
      expect(inventory.worn[slot]).toBe(item);
      const meshes = new PlayerMeshes(0.5, admittedFigure, content.models, libraries[index]! as ModelLibrary);
      try {
        meshes.sync(pose(inventory));
        meshes.group.updateMatrixWorld(true);
        for (const entry of definition.figureModels!) {
          const frame = meshes.group.getObjectByName(`wear-frame-${entry.frame}`)!;
          expect(frame).toBeDefined();
          const attachment = frame.getObjectByName(`worn-${slot}`)!;
          expect(attachment).toBeDefined();
          expect(attachment.parent).toBe(frame);
          const model = attachment.children[0]!;
          expect(model).toBeDefined();
          expect(
            model.localToWorld(new Vector3(...entry.pivot)).distanceTo(frame.localToWorld(new Vector3(...entry.at))),
          ).toBeLessThan(1e-8);
        }
        expect(inventory.move(item, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
        meshes.sync(pose(inventory));
        expect(meshes.group.getObjectByName(`worn-${slot}`)).toBeUndefined();
      } finally {
        meshes.dispose();
      }
    }
  });

  it('keeps an authored item pivot on a posed attachment frame for an inventory-independent consumer', () => {
    const inventory = new Inventory(registry);
    const item = inventory.create(fixtureItem.id);
    const source = { registry, worn: { torso: item, shoulder: inventory.create(carriedItem.id) } };
    const { models } = library();
    const meshes = new PlayerMeshes(0.5, fixtureFigure, registry.models, models);
    meshes.setLayer(0);
    const positions: Vector3[] = [];
    for (const stance of ['standing', 'crouching', 'prone'] as const) {
      meshes.sync({ ...pose(), stance, moving: true, wornItems: source });
      meshes.group.updateMatrixWorld(true);
      expect(meshes.group.getObjectByName('worn-shoulder')).toBeDefined();
      expect(meshes.group.getObjectsByProperty('name', 'worn-torso')).toHaveLength(fixtureItem.figureModels!.length);
      const frame = meshes.group.getObjectByName('wear-frame-shin')!;
      const attachment = frame.getObjectByName('worn-torso')!;
      expect(frame.parent?.name).toBe(FIGURE_PIVOT.shin);
      expect(
        frame
          .getWorldPosition(new Vector3())
          .distanceTo(frame.parent!.localToWorld(new Vector3(...fixtureFigure.attachmentFrames.shin!.at))),
      ).toBeLessThan(1e-8);
      const model = attachment.children[0]!;
      const pivot = model.localToWorld(new Vector3(...segment.pivot));
      expect(pivot.distanceTo(frame.localToWorld(new Vector3(...segment.at)))).toBeLessThan(1e-8);
      const expected = frame.getWorldQuaternion(new Quaternion()).multiply(attachment.quaternion);
      expect(model.getWorldQuaternion(new Quaternion()).angleTo(expected)).toBeLessThan(1e-7);
      expect(model.layers.mask).toBe(1);
      positions.push(pivot);
    }
    expect(positions[0]!.distanceTo(positions[1]!)).toBeGreaterThan(0.01);
    expect(positions[1]!.distanceTo(positions[2]!)).toBeGreaterThan(0.01);
    const shoulder = meshes.group.getObjectByName('worn-shoulder');
    meshes.sync({ ...pose(), wornItems: { registry, worn: { shoulder: source.worn.shoulder } } });
    expect(meshes.group.getObjectsByProperty('name', 'worn-torso')).toHaveLength(0);
    expect(meshes.group.getObjectByName('worn-shoulder')).toBe(shoulder);
  });

  it('reconciles delayed model loads with equip and removal without replacing another worn item', () => {
    const inventory = new Inventory(registry);
    const { models, available } = library();
    available.clear();
    const meshes = new PlayerMeshes(0.5, figure, registry.models, models);
    const cap = inventory.create(headItem.id);
    expect(inventory.add(cap, { kind: 'worn' })).toBe(true);
    meshes.sync(pose(inventory));
    expect(meshes.group.getObjectByName('worn-head')).toBeUndefined();
    expect(inventory.move(cap, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    const lamp = inventory.create(otherHeadItem.id);
    const goggles = inventory.create(eyesItem.id);
    expect(inventory.add(lamp, { kind: 'worn' })).toBe(true);
    expect(inventory.add(goggles, { kind: 'worn' })).toBe(true);
    available.add(headItem.id);
    available.add(eyesItem.id);
    models.version += 1;
    meshes.sync(pose(inventory));
    expect(meshes.group.getObjectByName('worn-head')).toBeUndefined();
    expect(meshes.group.getObjectByName('worn-eyes')).toBeDefined();
    const beforeOtherModel = meshes.group.getObjectByName('worn-eyes');
    available.add(otherHeadItem.id);
    models.version += 1;
    meshes.sync(pose(inventory));
    const eyes = meshes.group.getObjectByName('worn-eyes')!;
    expect(eyes).toBe(beforeOtherModel);
    expect(meshes.group.getObjectByName('worn-head')).toBeDefined();
    expect(inventory.move(lamp, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    meshes.sync(pose(inventory));
    expect(meshes.group.getObjectByName('worn-head')).toBeUndefined();
    expect(meshes.group.getObjectByName('worn-eyes')).toBe(eyes);
    meshes.sync({ ...pose(inventory), thirdPerson: false });
    eyes.traverse((object) => {
      expect(object.layers.isEnabled(PLAYER_SELF_MASK_LAYER)).toBe(true);
    });
  });

  it('puts a mesh added late under the held frame or a body frame on its parent layer, not the world layer', () => {
    const { models } = library();
    const meshes = new PlayerMeshes(0.5, fixtureFigure, registry.models, models);
    meshes.sync(pose());
    const late = (parentName: string) => {
      const parent = meshes.group.getObjectByName(parentName)!;
      const group = new Group();
      const mesh = new Mesh();
      group.add(mesh);
      parent.add(group);
      return { parent, mesh };
    };
    for (const name of ['world-held-items', 'wear-frame-shin']) {
      const { parent, mesh } = late(name);
      expect(parent, name).toBeDefined();
      expect(mesh.layers.mask, name).toBe(parent.layers.mask);
      expect(mesh.layers.isEnabled(0), name).toBe(false);
    }
  });

  it('waits for the figure frame as well as the worn model', () => {
    const inventory = new Inventory(registry);
    expect(inventory.add(inventory.create(headItem.id), { kind: 'worn' })).toBe(true);
    const { models } = library();
    let ready = false;
    const delayed = { ...models, has: (id: string) => ready && bodyModels.has(id) } as ModelLibrary;
    const meshes = new PlayerMeshes(0.5, figure, registry.models, delayed);
    meshes.sync(pose(inventory));
    expect(meshes.group.getObjectByName('worn-head')).toBeUndefined();
    ready = true;
    meshes.sync(pose(inventory));
    expect(meshes.group.getObjectByName('worn-head')).toBeDefined();
  });

  it('suppresses only loaded garment coverage and restores it after the last covering item is removed', () => {
    const covering = (id: string, slot: 'legs' | 'feet'): ItemDef => ({
      ...fixtureItem,
      id,
      wearable: { slot, encumbrance: 0 },
      figureModels: [{ ...segment, covers: [figure.legRig.shin.part] }],
    });
    const trousers = covering('fixture_trousers', 'legs');
    const boots = covering('fixture_boots', 'feet');
    const coveredRegistry = {
      ...registry,
      items: new Map([...registry.items, [trousers.id, trousers], [boots.id, boots]]),
    };
    const inventory = new Inventory(coveredRegistry);
    const { models, available } = library();
    available.clear();
    const meshes = new PlayerMeshes(0.5, fixtureFigure, coveredRegistry.models, models);
    const pants = inventory.create(trousers.id);
    const shoes = inventory.create(boots.id);
    expect(inventory.add(pants, { kind: 'worn' })).toBe(true);
    meshes.sync(pose(inventory));
    const leg = meshes.group.getObjectByName('figure-leftLeg')!;
    const baseNodes: Object3D[] = [];
    leg.traverse((node) => {
      if (node.userData.part === figure.legRig.shin.part) {
        baseNodes.push(node);
      }
    });
    expect(baseNodes.length).toBeGreaterThan(0);
    expect(baseNodes.every((node) => node.visible)).toBe(true);
    available.add(segment.model);
    models.version += 1;
    meshes.sync(pose(inventory));
    expect(baseNodes.every((node) => !node.visible)).toBe(true);
    const otherLeg = meshes.group.getObjectByName('figure-rightLeg')!;
    expect(otherLeg.visible).toBe(true);
    otherLeg.traverse((node) => expect(node.visible).toBe(true));
    expect(inventory.add(shoes, { kind: 'worn' })).toBe(true);
    meshes.sync(pose(inventory));
    expect(inventory.move(pants, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    meshes.sync(pose(inventory));
    expect(baseNodes.every((node) => !node.visible)).toBe(true);
    expect(inventory.move(shoes, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    meshes.sync(pose(inventory));
    expect(baseNodes.every((node) => node.visible)).toBe(true);
  });

  it('hides only the covered region of a body part and restores it when the garment comes off', () => {
    const [covered, ...rest] = bodyRegions;
    expect(rest.length).toBeGreaterThan(0);
    const top: ItemDef = {
      ...fixtureItem,
      id: 'fixture_region_top',
      figureModels: [{ ...segment, frame: 'torso', covers: [covered!] }],
    };
    const regionRegistry = { ...registry, items: new Map([...registry.items, [top.id, top]]) };
    const inventory = new Inventory(regionRegistry);
    const { models } = library();
    const meshes = new PlayerMeshes(0.5, figure, regionRegistry.models, models);
    const regions = (name: string): Mesh[] => {
      const found: Mesh[] = [];
      meshes.group.getObjectByName('figure-body')!.traverse((node) => {
        if (node instanceof Mesh && node.geometry.userData.piece === name) {
          found.push(node);
        }
      });
      return found;
    };
    const shirt = inventory.create(top.id);
    expect(inventory.add(shirt, { kind: 'worn' })).toBe(true);
    meshes.sync(pose(inventory));
    expect(regions(covered!).length).toBeGreaterThan(0);
    expect(regions(covered!).every((mesh) => !mesh.visible)).toBe(true);
    for (const name of rest) {
      expect(regions(name).length).toBeGreaterThan(0);
      expect(regions(name).every((mesh) => mesh.visible)).toBe(true);
    }
    expect(inventory.move(shirt, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    meshes.sync(pose(inventory));
    expect(regions(covered!).every((mesh) => mesh.visible)).toBe(true);
  });

  it('keeps paired garment segments on independently swinging limbs through stance poses', () => {
    const otherFrame = 'other_shin';
    const pairedFigure: FigureDef = {
      ...fixtureFigure,
      attachmentFrames: {
        ...fixtureFigure.attachmentFrames,
        [otherFrame]: { ...fixtureFigure.attachmentFrames.shin!, part: 'rightLeg' },
      },
    };
    const item: ItemDef = {
      ...fixtureItem,
      figureModels: [segment, { ...segment, frame: 'other_shin' }],
    };
    const pairedRegistry = { ...registry, items: new Map([...registry.items, [item.id, item]]) };
    const inventory = new Inventory(pairedRegistry);
    expect(inventory.add(inventory.create(item.id), { kind: 'worn' })).toBe(true);
    const { models } = library();
    const meshes = new PlayerMeshes(0.5, pairedFigure, pairedRegistry.models, models);
    for (const stance of ['standing', 'crouching', 'prone'] as const) {
      meshes.sync({ ...pose(inventory), stance, moving: true });
      meshes.group.updateMatrixWorld(true);
      const frames = ['shin', 'other_shin'].map((name) => meshes.group.getObjectByName(`wear-frame-${name}`)!);
      const [left, right] = frames.map((frame) => frame.getWorldQuaternion(new Quaternion()));
      expect(left!.angleTo(right!)).toBeGreaterThan(0);
      for (const frame of frames) {
        const attachment = frame.getObjectByName('worn-torso')!;
        expect(attachment).toBeDefined();
        const pivot = attachment.children[0]!.localToWorld(new Vector3(...segment.pivot));
        expect(pivot.distanceTo(frame.localToWorld(new Vector3(...segment.at)))).toBeLessThan(1e-8);
      }
    }
  });

  it('keeps sleeves and gloves visible on replacement holding arms and fists in both views, then strips them', () => {
    const specs = (['left', 'right'] as const).flatMap((side) =>
      (['upper', 'fore', 'hand'] as const).map((joint) => ({
        name: `fixture_${side}_${joint}`,
        side,
        joint,
        slot: joint === 'hand' ? ('hands' as const) : ('torso' as const),
      })),
    );
    const armFigure: FigureDef = {
      ...fixtureFigure,
      attachmentFrames: {
        ...fixtureFigure.attachmentFrames,
        ...Object.fromEntries(
          specs.map(({ name, side, joint }) => [
            name,
            {
              part: side === 'left' ? 'leftArm' : 'rightArm',
              ...(joint === 'upper' ? {} : { pivot: figure.armRig[joint].pivot }),
              at: [0.02, -0.03, 0.01],
              turn: [5, 10, 15],
              insideView: false,
            },
          ]),
        ),
      },
    };
    const garments = (['torso', 'hands'] as const).map(
      (slot): ItemDef => ({
        ...fixtureItem,
        id: `fixture_${slot}`,
        wearable: { slot, encumbrance: 0 },
        figureModels: specs
          .filter((spec) => spec.slot === slot)
          .map(({ name, joint }) => ({ ...segment, frame: name, covers: figure.armRig[joint].parts })),
      }),
    );
    const armRegistry = {
      ...registry,
      items: new Map([
        ...registry.items,
        ...garments.map((def) => [def.id, def] as const),
        [carriedItem.id, { ...carriedItem, twoHanded: true }],
      ]),
    };
    const inventory = new Inventory(armRegistry);
    const worn = garments.map((def) => inventory.create(def.id));
    for (const item of worn) {
      expect(inventory.add(item, { kind: 'worn' })).toBe(true);
    }
    const held = inventory.create(carriedItem.id);
    expect(inventory.add(held, { kind: 'hand', side: 'right' })).toBe(true);
    const { models } = library();
    const world = new PlayerMeshes(0.5, armFigure, armRegistry.models, models);
    const view = new HeldItems(inventory, models, armFigure, { nearPlaneMetres: 0.01, playerViewFovDegrees: 75 });
    const build = vi.spyOn(HeldPresentation.prototype, 'addItem');
    const camera = new PerspectiveCamera();
    const update = () => {
      view.update(camera, readyMeleePose(false, armFigure.holds, 'right'), 0);
      world.sync({ ...pose(), heldItems: inventory, wornItems: inventory });
    };
    try {
      update();
      const firstOwner = build.mock.contexts[0] as HeldPresentation;
      const worldOwner = build.mock.contexts[1] as HeldPresentation;
      expect(firstOwner).toBeDefined();
      expect(worldOwner).toBeDefined();
      const expectClothed = (owner: HeldPresentation): void => {
        for (const { name, side, joint, slot } of specs) {
          const arm = owner.arms.get(side)!;
          expect(arm).toBeDefined();
          const visible = new Set<Object3D>();
          arm.traverseVisible((node) => visible.add(node));
          const frame = arm.getObjectByName(`wear-frame-${name}`);
          const surface = frame?.getObjectByName(`worn-${slot}`)?.getObjectByName('fixture-garment-surface');
          expect(surface).toBeDefined();
          expect(visible.has(surface!), `${side}/${joint} garment is drawn`).toBe(true);
          const covered: Object3D[] = [];
          arm.traverse((node) => {
            if (armFigure.armRig[joint].parts.includes(node.userData.part)) {
              covered.push(node);
            }
          });
          expect(covered.length).toBeGreaterThan(0);
          expect(covered.every((node) => !node.visible)).toBe(true);
        }
      };
      expectClothed(firstOwner);
      expectClothed(worldOwner);
      expect(inventory.move(held, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
      update();
      expectClothed(firstOwner);
      for (const item of worn) {
        expect(inventory.move(item, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
      }
      expect(inventory.move(held, { kind: 'hand', side: 'right' }).ok).toBe(true);
      update();
      for (const owner of [firstOwner, worldOwner]) {
        expect(owner.arms.size).toBeGreaterThan(0);
        for (const arm of owner.arms.values()) {
          const visible: Object3D[] = [];
          arm.traverseVisible((node) => visible.push(node));
          expect(visible.some((node) => node.name === 'fixture-garment-surface')).toBe(false);
          const { upper, fore, hand } = armFigure.armRig;
          for (const part of [...upper.parts, ...fore.parts, ...hand.parts]) {
            expect(visible.some((node) => node.userData.part === part)).toBe(true);
          }
        }
      }
    } finally {
      build.mockRestore();
      view.dispose();
      world.dispose();
    }
  });

  it('rejects missing worn models, under-layer fits, frames, covered parts and posed pivots at the content boundary', () => {
    const broken = structuredClone(fixtureFigure);
    broken.attachmentFrames.shin!.pivot = 'fixture_missing_pivot';
    const item = {
      ...fixtureItem,
      figureModels: [
        {
          ...segment,
          model: 'fixture_missing_model',
          frame: 'fixture_missing_frame',
          overTorso: { fixture: 'fixture_missing_fit_model' },
        },
        { ...segment, frame: 'head', covers: ['fixture_missing_part'] },
        { ...segment, frame: 'torso', covers: bodyRegions },
        { ...segment, frame: 'torso', covers: ['fixture_missing_region'] },
      ],
    };
    const { issues } = buildRegistry([
      {
        source: 'fixture.json',
        data: {
          figures: [broken],
          wearSlots: [...base.wearSlots.values()],
          models: [...base.models.values()],
          items: [
            item,
            {
              ...fixtureItem,
              id: 'fixture_under',
              name: 'Fixture under-layer',
              figureModels: undefined,
              wearable: { slot: 'torso', encumbrance: 0, figureFit: 'fixture_layer' },
            },
          ],
        },
      },
    ]);
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'items[0].figureModels[0].model',
          message: 'no model "fixture_missing_model"',
        }),
        expect.objectContaining({
          path: 'items[0].figureModels[0].overTorso.fixture',
          message: 'no model "fixture_missing_fit_model"',
        }),
        expect.objectContaining({
          path: 'items[0].figureModels[0].overTorso',
          message: 'no fit "fixture_layer" selected by "fixture_under"',
        }),
        expect.objectContaining({
          path: 'items[0].figureModels[0].frame',
          message: expect.stringContaining('fixture_missing_frame'),
        }),
        expect.objectContaining({
          path: 'items[0].figureModels[1].covers[0]',
          message: expect.stringContaining('fixture_missing_part'),
        }),
        expect.objectContaining({
          path: 'items[0].figureModels[3].covers[0]',
          message: expect.stringContaining('fixture_missing_region'),
        }),
        expect.objectContaining({
          path: 'figures[0].attachmentFrames.shin.pivot',
          message: expect.stringContaining('fixture_missing_pivot'),
        }),
      ]),
    );
    expect(issues.filter(({ path }) => path.startsWith('items[0].figureModels[2].covers'))).toEqual([]);
  });
});
