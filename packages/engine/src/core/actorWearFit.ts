import { type Mat3, mulMV, normalize, transpose, type Vec3 } from './boneMath.ts';
import type { Registry } from './content.ts';
import type { Item } from './items.ts';
import { boneVoxelCentres } from './massProperties.ts';
import type { ActorBody } from './schema/actors.ts';
import type { CrowdFit } from './schema/wearSlots.ts';
import { wornFigureEntries, wornFigureFit } from './wornFigure.ts';

type FitBody = Pick<ActorBody, 'bones' | 'bodyPlan' | 'voxelSize' | 'scale'>;
interface Attachment {
  readonly bone: number;
  readonly basis: Mat3;
  readonly centre: Vec3;
  readonly size: Vec3;
}
const frames = new WeakMap<FitBody, Map<CrowdFit, Attachment | undefined>>();
const difference = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

// The rig faces +Z, with anatomical left along +X. Keep that lateral reference even on
// nearly round limbs; only a sideways bone needs the forward reference instead.
const axes = (direction: Vec3, axis: CrowdFit['axis']): Mat3 => {
  if (axis === 'sole') {
    const z = normalize([direction[0], 0, direction[2]]);
    return [z[2], 0, -z[0], 0, 1, 0, ...z];
  }
  const y = normalize(axis === 'down' ? difference([0, 0, 0], direction) : direction);
  const x = normalize(cross(y, Math.abs(y[0]) > 0.99 ? [0, 0, 1] : cross([1, 0, 0], y)));
  return [...x, ...y, ...cross(x, y)];
};

const chainOf = (body: FitBody, fit: CrowdFit) => {
  const names = fit.byPlan?.[body.bodyPlan] ?? fit.bones;
  const indices = names.map((name) => body.bones.findIndex((b) => b.id === name));
  const carrier = fit.carrier?.[body.bodyPlan];
  const bone = body.bones.findIndex((b) => b.id === (carrier ?? names.at(-1)));
  return bone < 0 || indices.includes(-1) ? undefined : { indices, bone, carried: carrier !== undefined };
};

const measure = (body: FitBody, fit: CrowdFit): Attachment | undefined => {
  const chain = chainOf(body, fit);
  if (!chain) {
    return;
  }
  const { indices, bone } = chain;
  const direction = difference(body.bones[indices.at(-1)!]!.tail, body.bones[indices[0]!]!.head);
  if (Math.hypot(direction[0], fit.axis === 'sole' ? 0 : direction[1], direction[2]) < 1e-8) {
    return;
  }
  const project = axes(direction, fit.axis);
  const points = boneVoxelCentres(body, indices);
  if (points.length === 0) {
    return;
  }
  const low = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const high = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (const point of points) {
    const p = mulMV(project, point);
    for (let i = 0; i < 3; i++) {
      low[i] = Math.min(low[i]!, p[i]!);
      high[i] = Math.max(high[i]!, p[i]!);
    }
  }
  const basis = transpose(project);
  const centre = mulMV(basis, low.map((v, i) => (v + high[i]!) / 2) as [number, number, number]);
  // Project the whole voxel, not just its centre. Both ends contribute a half cube.
  const size = low.map((v, i) => {
    const j = i * 3;
    return (
      high[i]! - v + body.voxelSize * (Math.abs(project[j]!) + Math.abs(project[j + 1]!) + Math.abs(project[j + 2]!))
    );
  }) as [number, number, number];
  return { bone, basis, centre, size };
};

export const actorWearFrame = (body: FitBody, fit: CrowdFit): Attachment | undefined => {
  let cache = frames.get(body);
  if (!cache) {
    cache = new Map();
    frames.set(body, cache);
  }
  if (!cache.has(fit)) {
    cache.set(fit, measure(body, fit));
  }
  return cache.get(fit);
};

/** Nodes along the chain and sectors around it. The crowd vertex shader reads this layout. */
export const WRAP_NODES = 12;
export const WRAP_SECTORS = 16;

interface WrapNode {
  readonly centre: Vec3;
  /** Rows x, y, z, as the box fit's basis: y towards the box's +y end. */
  readonly frame: Mat3;
  readonly bone: number;
  /** The body's rest-space radius in each sector, from +x towards +z. */
  readonly radii: readonly number[];
}

/** A body's surface around one fit's bone chain, from the box's -y end to its +y end. */
export interface WearProfile {
  readonly nodes: readonly WrapNode[];
  /** The rest length the box's height maps onto. */
  readonly length: number;
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const times = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const row = (m: Mat3, i: number): Vec3 => [m[i * 3]!, m[i * 3 + 1]!, m[i * 3 + 2]!];

const polyline = (joints: readonly Vec3[]) => {
  const segments = joints
    .slice(1)
    .map((end, i) => ({ start: joints[i]!, d: difference(end, joints[i]!) }))
    .filter(({ d }) => dot(d, d) > 1e-16);
  const starts: number[] = [];
  let total = 0;
  for (const { d } of segments) {
    starts.push(total);
    total += Math.sqrt(dot(d, d));
  }
  const last = segments.length - 1;
  // The end segments extend past the chain, so voxels beyond its joints keep their distance.
  const along = (v: Vec3) => {
    let best = Number.POSITIVE_INFINITY;
    let s = 0;
    segments.forEach(({ start, d }, i) => {
      const reach = dot(d, d);
      let l = dot(difference(v, start), d) / reach;
      l = Math.min(i < last ? 1 : l, Math.max(i > 0 ? 0 : l, l));
      const gap = difference(v, add(start, times(d, l)));
      if (dot(gap, gap) < best) {
        best = dot(gap, gap);
        s = starts[i]! + l * Math.sqrt(reach);
      }
    });
    return s;
  };
  const at = (s: number): Vec3 => {
    let i = 0;
    while (i < last && starts[i + 1]! <= s) {
      i += 1;
    }
    const { start, d } = segments[i]!;
    return add(start, times(d, (s - starts[i]!) / Math.sqrt(dot(d, d))));
  };
  return segments.length === 0 ? undefined : { along, at };
};

const fillCircular = (values: number[]) => {
  const known = values.flatMap((v, i) => (v > 0 ? [i] : []));
  if (known.length === 0) {
    return;
  }
  const n = values.length;
  values.forEach((v, i) => {
    if (v > 0) {
      return;
    }
    const before = known.findLast((k) => k < i) ?? known.at(-1)! - n;
    const after = known.find((k) => k > i) ?? known[0]! + n;
    const w = (i - before) / (after - before);
    values[i] = values[(before + n) % n]! * (1 - w) + values[after % n]! * w;
  });
};

// Each voxel raises the sector directions nearest its cube; `coverVoxels` then lifts the blend between them.
const sectorRadii = (near: readonly { v: Vec3 }[], centre: Vec3, frame: Mat3, half: number) => {
  const sector = (2 * Math.PI) / WRAP_SECTORS;
  const x = row(frame, 0);
  const z = row(frame, 2);
  const radii = new Array<number>(WRAP_SECTORS).fill(0);
  for (const { v } of near) {
    const p = difference(v, centre);
    const r = Math.hypot(dot(p, x), dot(p, z));
    const angle = Math.atan2(dot(p, z), dot(p, x));
    const span = sector / 2 + (r > half ? Math.asin(half / r) : Math.PI);
    // The cube's own reach along its radial direction: a corner stands out further than a face.
    const out = add(times(x, Math.cos(angle)), times(z, Math.sin(angle)));
    const extent = r + half * (Math.abs(out[0]) + Math.abs(out[1]) + Math.abs(out[2]));
    radii.forEach((radius, j) => {
      const off = Math.abs(((angle - j * sector + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
      radii[j] = off <= span ? Math.max(radius, extent) : radius;
    });
  }
  fillCircular(radii);
  return radii;
};

const mix = (a: Vec3, b: Vec3, w: number): Vec3 => add(times(a, 1 - w), times(b, w));

/** The wrap's cross-section `w` of the way from one node to the next. */
const sectionBetween = (n0: WrapNode, n1: WrapNode, w: number) => {
  const x = normalize(mix(row(n0.frame, 0), row(n1.frame, 0), w));
  const y = normalize(mix(row(n0.frame, 1), row(n1.frame, 1), w));
  return { centre: mix(n0.centre, n1.centre, w), x, y, z: normalize(cross(x, y)) };
};

/** The sector direction at or before `theta`, and how far on it lies towards the next. */
const sectorAt = (theta: number) => {
  const g = ((theta / (2 * Math.PI)) * WRAP_SECTORS + WRAP_SECTORS) % WRAP_SECTORS;
  return { j: Math.floor(g) % WRAP_SECTORS, v: g - Math.floor(g) };
};

// Finds the sections that hold a point, or the end section it lies past, where the wrap runs straight on. The point's
// height over the section between two nodes is a quadratic in `w`; its fixed terms are worked out once per pair.
const sectionFinder = (nodes: readonly WrapNode[]) => {
  const spans = nodes.slice(1).map((n1, k) => {
    const { centre, frame } = nodes[k]!;
    const y = row(frame, 1);
    const run = difference(n1.centre, centre);
    const turn = difference(row(n1.frame, 1), y);
    return { centre, y, turn, a: -dot(run, turn), climb: dot(run, y) };
  });
  return (p: Vec3) => {
    const held: { k: number; w: number }[] = [];
    let below = false;
    spans.forEach(({ centre, y, turn, a, climb }, k) => {
      const from = difference(p, centre);
      const c = dot(from, y);
      const b = dot(from, turn) - climb;
      const root = Math.sqrt(b * b - 4 * a * c);
      const q = -(b + (b < 0 ? -root : root)) / 2;
      for (const w of [q / a, c / q]) {
        if (w >= 0 && w <= 1) {
          held.push({ k, w });
        }
      }
      below ||= k === 0 && c < 0;
    });
    return held.length > 0 ? held : [below ? { k: 0, w: 0 } : { k: spans.length - 1, w: 1 }];
  };
};

// A cube's corners, and the middles of its edges and faces: a cube can be wider than a sector on a thin limb.
const cubePoints = [-1, 0, 1].flatMap((x) =>
  [-1, 0, 1].flatMap((y) => [-1, 0, 1].flatMap((z): Vec3[] => (x || y || z ? [[x, y, z]] : []))),
);
const faceSteps = cubePoints.filter((p) => dot(p, p) === 1);

/**
 * Raises the radii until the blend covers every voxel cube. A cube standing between two sector directions, or between
 * two nodes, raises one of them and leaves the blend towards its lower neighbour under its corner; this lifts the
 * surrounding radii by the least that covers it, so cloth does not balloon off the body.
 */
const coverVoxels = (nodes: readonly WrapNode[], voxels: readonly Vec3[], half: number): WrapNode[] => {
  const rings = nodes.map(({ radii }) => [...radii]);
  const sectionsThrough = sectionFinder(nodes);
  const cell = (p: Vec3) => p.map((n) => Math.round(n / half)).join();
  const filled = new Set(voxels.map(cell));
  const buried = (voxel: Vec3) => faceSteps.every((step) => filled.has(cell(add(voxel, times(step, 2 * half)))));
  for (const voxel of voxels.filter((v) => !buried(v))) {
    for (const at of cubePoints) {
      const p = add(voxel, times(at, half));
      for (const { k, w } of sectionsThrough(p)) {
        const { centre, x, z } = sectionBetween(nodes[k]!, nodes[k + 1]!, w);
        const d = difference(p, centre);
        const { j, v } = sectorAt(Math.atan2(dot(d, z), dot(d, x)));
        const corners = [
          { ring: rings[k]!, i: j, share: (1 - w) * (1 - v) },
          { ring: rings[k]!, i: (j + 1) % WRAP_SECTORS, share: (1 - w) * v },
          { ring: rings[k + 1]!, i: j, share: w * (1 - v) },
          { ring: rings[k + 1]!, i: (j + 1) % WRAP_SECTORS, share: w * v },
        ];
        const blend = corners.reduce((sum, { ring, i, share }) => sum + ring[i]! * share, 0);
        const short = Math.hypot(dot(d, x), dot(d, z)) - blend;
        if (short > 0) {
          const spread = corners.reduce((sum, { share }) => sum + share * share, 0);
          for (const { ring, i, share } of corners) {
            ring[i] = ring[i]! + (short * share) / spread;
          }
        }
      }
    }
  }
  return nodes.map((node, k) => ({ ...node, radii: rings[k]! }));
};

const nearest = (known: readonly number[], k: number) =>
  known.reduce((p, q) => (Math.abs(q - k) < Math.abs(p - k) ? q : p));

const measureProfile = (body: FitBody, fit: CrowdFit): WearProfile | undefined => {
  const chain = chainOf(body, fit);
  if (!chain) {
    return;
  }
  const bones = chain.indices.map((i) => body.bones[i]!);
  const line = polyline([bones[0]!.head, ...bones.map((b) => b.tail)]);
  const voxels = chain.indices.flatMap((i) => (body.bones[i]!.voxels ?? []).map((v) => ({ v, bone: i })));
  if (!line || voxels.length === 0) {
    return;
  }
  const half = body.voxelSize / 2;
  const placed = voxels.map((voxel) => ({ ...voxel, s: line.along(voxel.v) }));
  const lo = Math.min(...placed.map(({ s }) => s)) - half;
  const length = Math.max(...placed.map(({ s }) => s)) + half - lo;
  const step = length / (WRAP_NODES - 1);
  const raw = Array.from({ length: WRAP_NODES }, (_, k) => {
    const s = lo + k * step;
    const frame = axes(normalize(difference(line.at(s + step), line.at(s - step))), fit.axis);
    // A voxel counts at every node whose interpolation reaches it, so no blend between nodes undercuts it.
    const near = placed.filter((voxel) => Math.abs(voxel.s - s) <= step + half);
    return { s, frame, near, origin: line.at(s) };
  });
  // Centre each cross-section on its own extent, smoothed so a lumpy slice does not kink the garment.
  const offsets = raw.map(({ frame, near, origin }) => {
    if (near.length === 0) {
      return origin;
    }
    const x = row(frame, 0);
    const z = row(frame, 2);
    const a = near.map(({ v }) => dot(difference(v, origin), x));
    const b = near.map(({ v }) => dot(difference(v, origin), z));
    const mid = (values: number[]) => (Math.min(...values) + Math.max(...values)) / 2;
    return add(origin, add(times(x, mid(a)), times(z, mid(b))));
  });
  const centres = offsets.map((c, k) =>
    times(add(add(offsets[Math.max(k - 1, 0)]!, offsets[Math.min(k + 1, WRAP_NODES - 1)]!), times(c, 2)), 0.25),
  );
  const nodes = raw.map(({ s, frame, near }, k) => {
    const radii = sectorRadii(near, centres[k]!, frame, half);
    const votes = new Map<number, number>();
    for (const { bone, s: at } of near) {
      if (Math.abs(at - s) <= step / 2) {
        votes.set(bone, (votes.get(bone) ?? 0) + 1);
      }
    }
    const voted = [...votes].sort((p, q) => q[1] - p[1])[0]?.[0];
    return { centre: centres[k]!, frame, radii, bone: chain.carried ? chain.bone : voted };
  });
  // Rare gaps along the chain borrow the nearest measured node.
  const measured = nodes.flatMap((n, k) => (n.radii[0]! > 0 && n.bone !== undefined ? [k] : []));
  if (measured.length === 0) {
    return;
  }
  const filled = nodes.map((node, k) => {
    const from = nodes[nearest(measured, k)]!;
    return {
      ...node,
      radii: node.radii[0]! > 0 ? node.radii : from.radii,
      bone: node.bone ?? from.bone!,
    };
  });
  const covered = coverVoxels(
    filled,
    voxels.map(({ v }) => v),
    half,
  );
  // Nodes run from the box's -y end: a hanging chain's box points back up it.
  return { nodes: fit.axis === 'down' ? covered.reverse() : covered, length };
};

const profiles = new WeakMap<FitBody, Map<CrowdFit, WearProfile | undefined>>();
export const actorWearProfile = (body: FitBody, fit: CrowdFit): WearProfile | undefined => {
  let cache = profiles.get(body);
  if (!cache) {
    cache = new Map();
    profiles.set(body, cache);
  }
  if (!cache.has(fit)) {
    cache.set(fit, fit.wrap ? measureProfile(body, fit) : undefined);
  }
  return cache.get(fit);
};

/** The naked doll's radius around the fit box's own axis, per node and sector as a `WearProfile` lays them out. */
export type WearReference = readonly (readonly number[])[];

// How far along `d` a ray from the origin meets the triangle `a`, `b`, `c`, or 0 when it misses.
const rayHit = ([a, b, c]: readonly [Vec3, Vec3, Vec3], d: Vec3) => {
  const e1 = difference(b, a);
  const e2 = difference(c, a);
  const p = cross(d, e2);
  const det = dot(e1, p);
  if (Math.abs(det) < 1e-12) {
    return 0;
  }
  const from = times(a, -1);
  const u = dot(from, p) / det;
  const qv = cross(from, e1);
  const v = dot(d, qv) / det;
  return u < 0 || v < 0 || u + v > 1 ? 0 : Math.max(dot(e2, qv) / det, 0);
};

/**
 * Measures the doll's skin that a garment was modelled over, given as triangles in the fit box's own frame: each
 * node's sectors keep the furthest face a ray from the box's axis meets.
 */
export const wearReference = (fit: CrowdFit, triangles: ArrayLike<number>): WearReference | undefined => {
  const [, sy] = fit.size;
  // The end nodes sit on the box's faces, where a ray would only graze the doll's end caps.
  const inset = sy / 1000;
  const sector = (2 * Math.PI) / WRAP_SECTORS;
  const rings = Array.from({ length: WRAP_NODES }, (_node, k) => {
    const y = Math.min(Math.max((k / (WRAP_NODES - 1) - 0.5) * sy, inset - sy / 2), sy / 2 - inset);
    const corner = (i: number): Vec3 => [triangles[i]!, triangles[i + 1]! - y, triangles[i + 2]!];
    const faces = Array.from(
      { length: Math.floor(triangles.length / 9) },
      (_face, f) => [0, 3, 6].map((n) => corner(f * 9 + n)) as [Vec3, Vec3, Vec3],
    );
    const radii = Array.from({ length: WRAP_SECTORS }, (_sector, j) => {
      const d: Vec3 = [Math.cos(j * sector), 0, Math.sin(j * sector)];
      return Math.max(0, ...faces.map((face) => rayHit(face, d)));
    });
    fillCircular(radii);
    return radii;
  });
  const measured = rings.flatMap((radii, k) => (radii[0]! > 0 ? [k] : []));
  return measured.length === 0
    ? undefined
    : rings.map((radii, k) => (radii[0]! > 0 ? radii : rings[nearest(measured, k)]!));
};

/** A body's surface around a fit's chain, and the doll's skin the fit's garments were modelled over. */
export interface WearSurface {
  readonly profile: WearProfile;
  readonly reference: WearReference;
}

/**
 * The share of the clearance the wrap's lift may take. The rest is left for the body's blend between two nodes and
 * two sectors, which bows when its four corners stand out unevenly; a flat piece cuts under that bow, and no lift
 * follows it.
 */
const WRAP_LIFT_SHARE = 1 / 4;

/**
 * The most rays a garment is cut along, however small its clearance: this close together the lift is already under a
 * millimetre on any trunk, so more rays would only add triangles. The lift follows the rays, so chords stay clear.
 */
const MAX_WRAP_RAYS = 4 * WRAP_SECTORS;

/**
 * How many rays around the chain a wrapped garment's faces are cut along, evenly spaced: every sector ray, where the
 * body's blend kinks, and as many between as keep the wrap's lift on the fit box's reach within `WRAP_LIFT_SHARE`
 * of the clearance. The box's reach stands for every wearer, so one cut copy serves the whole crowd.
 */
export const wrapRays = (fit: CrowdFit) => {
  const [sx, , sz] = fit.size;
  const reach = Math.hypot(sx, sz) / 2;
  const half = Math.acos(reach / (reach + WRAP_LIFT_SHARE * fit.wrap!.clearance));
  return Math.min(WRAP_SECTORS * Math.ceil(Math.PI / half / WRAP_SECTORS), MAX_WRAP_RAYS);
};

/**
 * How far out the wrap stands each vertex, as a factor of its distance from the chain. A face is flat between its
 * wrapped corners, so across the angle between two rays it cuts the chord of the curve they stand on; standing the
 * corners out by the secant of half that angle keeps the chord's middle on the curve, on any wearer.
 */
export const wrapLift = (fit: CrowdFit) => 1 / Math.cos(Math.PI / wrapRays(fit));

/**
 * Where a point of the box-centred reference garment lands. The crowd vertex shader repeats this; see
 * `packages/presentation/src/render/crowdWrap.ts`, `WRAP_VERTEX_DECLARATIONS`.
 */
export const wrapPoint = ({ profile, reference }: WearSurface, fit: CrowdFit, scale: number, q: Vec3) => {
  const [, sy] = fit.size;
  const t = q[1] / sy + 0.5;
  const along = Math.min(Math.max(t, 0), 1);
  const f = along * (WRAP_NODES - 1);
  const k = Math.min(Math.floor(f), WRAP_NODES - 2);
  const w = f - k;
  const n0 = profile.nodes[k]!;
  const n1 = profile.nodes[k + 1]!;
  const { centre: middle, x, y, z } = sectionBetween(n0, n1, w);
  // Past either end the chain continues straight, at the box fit's length ratio.
  const centre = add(middle, times(y, (t - along) * profile.length));
  const theta = Math.atan2(q[2], q[0]);
  const rho = Math.hypot(q[0], q[2]);
  const { j, v } = sectorAt(theta);
  const ring = (radii: readonly number[]) => radii[j]! * (1 - v) + radii[(j + 1) % WRAP_SECTORS]! * v;
  const skin = ring(reference[k]!) * (1 - w) + ring(reference[k + 1]!) * w;
  const body = ring(n0.radii) * (1 - w) + ring(n1.radii) * w;
  const surface = body + fit.wrap!.clearance / scale;
  // Outside the doll's skin the authored relief keeps its metres; inside it, a collar or hem scales with the body.
  const radius = (rho >= skin ? surface + (rho - skin) / scale : (rho * surface) / skin) * wrapLift(fit);
  const out = add(times(x, Math.cos(theta)), times(z, Math.sin(theta)));
  return {
    position: add(centre, times(out, radius)),
    /** How far the reference point stands out of the doll's skin; negative inside it. */
    relief: rho - skin,
    /** Away from the chain, through this point. */
    out,
    // Columns x, y, z, as the box fit's `basis`, so a rigid load turns with the wrapped surface.
    basis: transpose([...x, ...y, ...z] as unknown as Mat3),
    bones: [n0.bone, n1.bone] as const,
    weight: w,
  };
};

export const fittedSoleLift = (
  body: FitBody,
  registry: Registry,
  worn: Readonly<Record<string, Item | undefined>>,
  hidden?: ReadonlySet<string>,
): number => {
  let lift = 0;
  const fit = wornFigureFit(registry, worn);
  for (const [slot, item] of Object.entries(worn)) {
    if (!item) {
      continue;
    }
    const bindings = registry.wearSlots.get(slot)?.crowdFit;
    for (const { entry } of wornFigureEntries(registry, item, fit)) {
      const sole = registry.models.get(entry.model)?.soleLift;
      const binding = bindings?.[entry.frame];
      if (sole && binding?.axis === 'sole') {
        const frame = actorWearFrame(body, binding);
        if (frame && !hidden?.has(body.bones[frame.bone]!.id)) {
          lift = Math.max(lift, (sole * body.scale * frame.size[1]) / binding.size[1]);
        }
      }
    }
  }
  return lift;
};
