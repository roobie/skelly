import {
  type CrowdFit,
  measureWearReference,
  type Stepped,
  steppedOnce,
  type WearProfile,
  type WearReference,
  WRAP_NODES,
  WRAP_SECTORS,
  wrapRays,
} from '@skelly/engine/pose';
import {
  Box3,
  type BufferAttribute,
  BufferGeometry,
  DataTexture,
  Float32BufferAttribute,
  FloatType,
  type InterleavedBufferAttribute,
  Mesh,
  RGBAFormat,
  Vector3,
} from 'three';
import type { WrappedPart } from './crowdWearFit.ts';
import type { ModelLibrary } from './models.ts';

type DollModels = Pick<ModelLibrary, 'has' | 'part'>;

/** The naked doll's faces a wrapped fit's garments were modelled over, as triangles in the fit box's own frame. */
export const dollTriangles = (models: DollModels, fit: CrowdFit) => {
  const triangles: number[] = [];
  const corner = new Vector3();
  for (const { model, part, at } of fit.wrap?.doll ?? []) {
    const scene = models.part(model);
    scene?.updateMatrixWorld(true);
    scene?.traverse((node) => {
      if (node.userData.part !== part) {
        return;
      }
      node.traverse((mesh) => {
        if (!(mesh instanceof Mesh)) {
          return;
        }
        const { index } = mesh.geometry;
        const position = mesh.geometry.getAttribute('position');
        for (let i = 0; i < (index ?? position).count; i++) {
          corner.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
          triangles.push(corner.x + at[0], corner.y + at[1], corner.z + at[2]);
        }
      });
    });
  }
  return triangles;
};

const references = new WeakMap<CrowdFit, WearReference | undefined>();
/**
 * The doll's skin under a wrapped fit, measured once per fit from the doll's own models; undefined while one still
 * loads, or when the doll gives no skin to measure.
 */
export const dollReference = function* (models: DollModels, fit: CrowdFit): Stepped<WearReference | undefined> {
  if (!(fit.wrap?.doll ?? []).every(({ model }) => models.has(model))) {
    return;
  }
  return yield* steppedOnce(references, fit, () => measureWearReference(fit, dollTriangles(models, fit)));
};

// A profile row: the reference box, then the clearance and scale, then per node its centre and carrier, its x and y axes,
// its sector radii and the doll's.
const NODE_TEXELS = 3 + (2 * WRAP_SECTORS) / 4;
const PROFILE_TEXELS = 2 + WRAP_NODES * NODE_TEXELS;

/**
 * Places a crowd garment vertex: `wearSolve` fills `wearPosition` and `wearNormal` once per vertex.
 * A negative pose bone names the wrapped part's profile row; see `@skelly/engine/pose`, `wrapPoint`,
 * which this repeats. Needs `wearFit`, `crowdSlot` and `crowdBoneMatrix` declared before it.
 */
export const WRAP_VERTEX_DECLARATIONS = /* glsl */ `
uniform highp sampler2D wearProfileTexture;
vec3 wearPosition;
vec3 wearNormal;
bool wearSolved = false;
vec4 wearTexel(int row, int i) { return texelFetch(wearProfileTexture, ivec2(i, row), 0); }
float wearRadius(int row, int node, int sector) { return wearTexel(row, node + 3 + sector / 4)[sector % 4]; }
float wearSkin(int row, int node, int sector) { return wearRadius(row, node + ${WRAP_SECTORS / 4}, sector); }
mat4 wearCarrier(float a, float b, float w) {
  mat4 m0 = crowdBoneMatrix(crowdSlot, a);
  mat4 m1 = crowdBoneMatrix(crowdSlot, b);
  // A severed carrier is all zeros; the surviving side of the joint keeps the garment.
  if (dot(m0[0].xyz, m0[0].xyz) == 0.0) return m1;
  if (dot(m1[0].xyz, m1[0].xyz) == 0.0) return m0;
  return m0 * (1.0 - w) + m1 * w;
}
void wearSolve() {
  if (wearSolved) return;
  wearSolved = true;
  mat3 placement = mat3(wearFit);
  vec3 q = placement * position + wearFit[3].xyz;
  vec3 n = transpose(inverse(placement)) * normal * wearFit[2].w;
  if (wearFit[1].w >= 0.0) {
    mat4 bone = crowdBoneMatrix(crowdSlot, wearFit[1].w);
    wearPosition = (bone * vec4(q, 1.0)).xyz;
    wearNormal = mat3(bone) * n;
    return;
  }
  int row = int(-wearFit[1].w) - 1;
  vec4 box = wearTexel(row, 0);
  vec2 scaled = wearTexel(row, 1).xy;
  float t = q.y / box.y + 0.5;
  float along = clamp(t, 0.0, 1.0);
  float f = along * float(${WRAP_NODES - 1});
  int k = min(int(f), ${WRAP_NODES - 2});
  float w = f - float(k);
  int a = 2 + k * ${NODE_TEXELS};
  int b = a + ${NODE_TEXELS};
  vec4 c0 = wearTexel(row, a);
  vec4 c1 = wearTexel(row, b);
  vec3 x = normalize(mix(wearTexel(row, a + 1).xyz, wearTexel(row, b + 1).xyz, w));
  vec3 y = normalize(mix(wearTexel(row, a + 2).xyz, wearTexel(row, b + 2).xyz, w));
  vec3 z = normalize(cross(x, y));
  vec3 centre = mix(c0.xyz, c1.xyz, w) + y * (t - along) * box.w;
  float rho = length(q.xz);
  float theta = rho > 1e-6 ? atan(q.z, q.x) : 0.0;
  float g = mod(theta * ${(WRAP_SECTORS / (2 * Math.PI)).toFixed(8)}, ${WRAP_SECTORS}.0);
  int j = int(g) % ${WRAP_SECTORS};
  int j1 = (j + 1) % ${WRAP_SECTORS};
  float v = fract(g);
  float skin = mix(
    mix(wearSkin(row, a, j), wearSkin(row, a, j1), v),
    mix(wearSkin(row, b, j), wearSkin(row, b, j1), v),
    w
  );
  float surface = mix(
    mix(wearRadius(row, a, j), wearRadius(row, a, j1), v),
    mix(wearRadius(row, b, j), wearRadius(row, b, j1), v),
    w
  ) + scaled.x;
  float radius = rho >= skin ? surface + (rho - skin) * scaled.y : rho * surface / skin;
  vec3 rest = centre + radius * (cos(theta) * x + sin(theta) * z);
  // A normal scales against each stretch of the wrap: out from the chain, around it and along it.
  vec2 across = vec2(cos(theta), sin(theta));
  float outward = rho >= skin ? scaled.y : surface / skin;
  float sideways = rho > 1e-6 ? radius / rho : outward;
  float radial = dot(n.xz, across) / outward;
  float tangential = dot(n.xz, vec2(-across.y, across.x)) / sideways;
  n = vec3(across.x * radial - across.y * tangential, n.y * box.y / box.w, across.y * radial + across.x * tangential);
  mat4 bone = wearCarrier(c0.w, c1.w, w);
  wearPosition = (bone * vec4(rest, 1.0)).xyz;
  wearNormal = mat3(bone) * mat3(x, y, z) * n;
}
`;

const profileTexture = (rows: number, from?: DataTexture) => {
  const data = new Float32Array(PROFILE_TEXELS * rows * 4);
  if (from) {
    data.set(from.image.data as Float32Array);
  }
  const texture = new DataTexture(data, PROFILE_TEXELS, rows, RGBAFormat, FloatType);
  texture.needsUpdate = true;
  return texture;
};

/** One texture row per measured body chain, shared by every garment and wearer on it. */
export class ProfileRows {
  readonly uniform = { value: profileTexture(16) };
  private readonly rows = new Map<WearProfile, { row: number; users: number }>();
  private readonly spare: number[] = [];
  private next = 0;

  acquire({ profile, reference, fit }: WrappedPart, scale: number): number {
    const held = this.rows.get(profile);
    if (held) {
      held.users += 1;
      return held.row;
    }
    const row = this.spare.pop() ?? this.next;
    this.next = Math.max(this.next, row + 1);
    if (row >= this.uniform.value.image.height) {
      const old = this.uniform.value;
      this.uniform.value = profileTexture(old.image.height * 2, old);
      old.dispose();
    }
    const data = this.uniform.value.image.data as Float32Array;
    const put = (texel: number, values: readonly number[]) => data.set(values, (row * PROFILE_TEXELS + texel) * 4);
    put(0, [...fit.size, profile.length]);
    put(1, [fit.wrap!.clearance / scale, 1 / scale]);
    profile.nodes.forEach(({ centre, frame, bone, radii }, k) => {
      const at = 2 + k * NODE_TEXELS;
      put(at, [...centre, bone]);
      put(at + 1, frame.slice(0, 3));
      put(at + 2, frame.slice(3, 6));
      put(at + 3, radii);
      put(at + 3 + WRAP_SECTORS / 4, reference[k]!);
    });
    this.uniform.value.needsUpdate = true;
    this.rows.set(profile, { row, users: 1 });
    return row;
  }

  release(profile: WearProfile) {
    const held = this.rows.get(profile)!;
    held.users -= 1;
    if (held.users === 0) {
      this.rows.delete(profile);
      this.spare.push(held.row);
    }
  }

  dispose() {
    this.uniform.value.dispose();
  }
}

type Attribute = BufferAttribute | InterleavedBufferAttribute;

// The widest angle three directions around the chain span: the circle less its largest empty gap.
const wedge = (angles: readonly number[]) => {
  const [a, b, c] = [...angles].sort((p, r) => p - r) as [number, number, number];
  return 2 * Math.PI - Math.max(b - a, c - b, 2 * Math.PI - (c - a));
};

/** A plane a wrapped face is cut along: `normal · q = offset` in the fit box's own frame. */
interface Cut {
  readonly normal: readonly [number, number, number];
  readonly offset: number;
}

/** A point part of the way along an edge, from its first end. */
interface Stop {
  readonly s: number;
  readonly vertex: number;
}

// How many faces one step of splitting reads or makes, and how many corners, so a step stays under a millisecond.
const STEP_FACES = 32;
const STEP_CORNERS = 256;

// How many cells the longest side of a mesh's bounds is divided into to look its vertices up by place.
const GRID_CELLS = 32;

/** Finds the vertices that lie on an edge between its ends, as where one face's corner rests on another's side. */
const edgeStops = function* (
  q: readonly Vector3[],
  vertices: Iterable<number>,
  touch: number,
): Stepped<(a: number, b: number) => Stop[]> {
  const bounds = new Box3().setFromPoints(q as Vector3[]);
  yield;
  const size = Math.max(...bounds.getSize(new Vector3()).toArray(), touch) / GRID_CELLS;
  const cell = (n: number, axis: number) => Math.floor((n - bounds.min.getComponent(axis)) / size) + 1;
  const row = GRID_CELLS + 3;
  const cells = new Map<number, number[]>();
  let placed = 0;
  for (const vertex of vertices) {
    placed += 1;
    if (placed % STEP_CORNERS === 0) {
      yield;
    }
    const { x, y, z } = q[vertex]!;
    const at = (cell(x, 0) * row + cell(y, 1)) * row + cell(z, 2);
    const held = cells.get(at);
    if (held) {
      held.push(vertex);
    } else {
      cells.set(at, [vertex]);
    }
  }
  const [low, high] = [new Vector3(), new Vector3()];
  const [along, from] = [new Vector3(), new Vector3()];
  const nearby = (a: Vector3, b: Vector3) => {
    low.copy(a).min(b).subScalar(touch);
    high.copy(a).max(b).addScalar(touch);
    const found: number[] = [];
    for (let x = cell(low.x, 0); x <= cell(high.x, 0); x++) {
      for (let y = cell(low.y, 1); y <= cell(high.y, 1); y++) {
        for (let z = cell(low.z, 2); z <= cell(high.z, 2); z++) {
          found.push(...(cells.get((x * row + y) * row + z) ?? []));
        }
      }
    }
    return found;
  };
  return (a: number, b: number): Stop[] => {
    along.subVectors(q[b]!, q[a]!);
    const length = along.length();
    const stops: Stop[] = [];
    for (const vertex of nearby(q[a]!, q[b]!)) {
      const s = from.subVectors(q[vertex]!, q[a]!).dot(along) / length;
      if (s > touch && s < length - touch && from.addScaledVector(along, -s / length).length() <= touch) {
        stops.push({ s: s / length, vertex });
      }
    }
    return stops.sort((p, r) => p.s - r.s);
  };
};

const componentsOf = function* (attribute: Attribute): Stepped<number[]> {
  const read: number[] = [];
  for (let i = 0; i < attribute.count; i++) {
    for (let k = 0; k < attribute.itemSize; k++) {
      read.push(attribute.getComponent(i, k));
    }
    if (i % STEP_CORNERS === 0) {
      yield;
    }
  }
  return read;
};

/**
 * Cuts the faces a wrap bends where they cross the profile's node planes, so each piece lies between two nodes and
 * bends with their carriers alone; and cuts a face spanning more than the angle between two of `wrapRays` around the
 * chain along the rays it crosses, so no piece sags further into the clearance than those rays allow. A shared edge
 * carries every cut any of its faces makes, and every corner of another face that rests on it, so the faces stay
 * joined however the wrap bends them.
 */
export const tessellate = function* (
  geometry: BufferGeometry,
  { local, fit }: Pick<WrappedPart, 'local' | 'fit'>,
): Stepped<BufferGeometry> {
  const position = geometry.getAttribute('position');
  const index = geometry.index ?? { count: position.count, getX: (i: number) => i };
  const attributes = Object.entries(geometry.attributes) as [string, Attribute][];
  const values: number[][] = [];
  for (const [, attribute] of attributes) {
    values.push(yield* componentsOf(attribute));
  }
  const [, sy] = fit.size;
  const touch = sy * 1e-6;
  const nodes: Cut[] = Array.from({ length: WRAP_NODES }, (_, k) => ({
    normal: [0, 1, 0],
    offset: (k / (WRAP_NODES - 1) - 0.5) * sy,
  }));
  // Whole planes through the chain, each holding two opposite rays.
  const turns = wrapRays(fit);
  const span = (2 * Math.PI) / turns;
  const rays: Cut[] = Array.from({ length: turns / 2 }, (_, i) => {
    const angle = span * i;
    return { normal: [-Math.sin(angle), 0, Math.cos(angle)], offset: 0 };
  });
  const cuts = [...nodes, ...rays];
  const q: Vector3[] = [];
  // A hard edge or a texture seam gives one corner several indices, so an edge is known by where its ends stand.
  const welded: number[] = [];
  // Which side of every cut each vertex stands on, one vertex after another.
  const sides: number[] = [];
  const stand = (at: Vector3, weld: number) => {
    q.push(at);
    welded.push(weld);
    for (const { normal, offset } of cuts) {
      const d = normal[0] * at.x + normal[1] * at.y + normal[2] * at.z - offset;
      sides.push(Math.abs(d) <= touch ? 0 : Math.sign(d));
    }
  };
  const places = new Map<string, number>();
  for (let i = 0; i < position.count; i++) {
    const at = new Vector3().fromBufferAttribute(position, i).applyMatrix4(local);
    const place = `${at.x},${at.y},${at.z}`;
    const weld = places.get(place) ?? i;
    places.set(place, weld);
    stand(at, weld);
    if (i % STEP_CORNERS === 0) {
      yield;
    }
  }
  const side = (i: number, c: number) => sides[i * cuts.length + c]!;
  const crosses = (i: number, j: number, c: number) => side(i, c) * side(j, c) < 0;
  const key = (i: number, j: number) => {
    const [a, b] = [welded[i]!, welded[j]!];
    return a < b ? `${a},${b}` : `${b},${a}`;
  };
  const points = new Map<string, number>();
  // A vertex `s` of the way from `a` to `b`. Each side of a seam gets its own there, with its own normal and texture
  // coordinates.
  const between = (a: number, b: number, { s, at, weld }: { s: number; at: Vector3; weld?: number }) => {
    const made = q.length;
    stand(at, weld ?? made);
    attributes.forEach(([, { itemSize }], m) => {
      const v = values[m]!;
      for (let k = 0; k < itemSize; k++) {
        v.push(v[a * itemSize + k]! * (1 - s) + v[b * itemSize + k]! * s);
      }
    });
    return made;
  };
  // Where the edge from `i` to `j` meets cut `c`, worked from the same end for every face on it so they agree.
  const point = (i: number, j: number, c: number) => {
    const [a, b] = welded[i]! < welded[j]! ? [i, j] : [j, i];
    const name = `${a},${b},${c}`;
    const known = points.get(name);
    if (known !== undefined) {
      return known;
    }
    const { normal, offset } = cuts[c]!;
    const n = new Vector3(...normal);
    const s = (offset - n.dot(q[a]!)) / n.dot(q[b]!.clone().sub(q[a]!));
    const made = between(a, b, { s, at: q[a]!.clone().lerp(q[b]!, s) });
    points.set(name, made);
    return made;
  };
  yield;
  const stopsOn = yield* edgeStops(q, places.values(), touch);
  yield;
  const positions = values[attributes.findIndex(([name]) => name === 'position')]!;
  const rests = new Map<string, readonly Stop[]>();
  // The corner `i` and then, towards `j`, this face's own vertex at each other corner resting on the edge.
  const joined = (i: number, j: number): number[] => {
    const [a, b] = welded[i]! < welded[j]! ? [i, j] : [j, i];
    const edge = key(i, j);
    const stops = rests.get(edge) ?? stopsOn(a, b);
    rests.set(edge, stops);
    const along = stops.map(({ s, vertex }) => {
      const made = between(a, b, { s, at: q[vertex]!, weld: vertex });
      for (let k = 0; k < 3; k++) {
        positions[made * 3 + k] = positions[vertex * 3 + k]!;
      }
      return made;
    });
    return [i, ...(a === i ? along : along.reverse())];
  };
  const groups = geometry.groups.length > 0 ? geometry.groups : [{ start: 0, count: index.count, materialIndex: 0 }];
  // Each face's outline, the cuts it makes, and every cut any face of an edge makes on it.
  const faces: { outline: readonly number[]; made: readonly number[]; group: number }[] = [];
  const marked = new Map<string, Set<number>>();
  const triangles = groups.flatMap(({ start, count }, group) =>
    Array.from({ length: Math.floor(count / 3) }, (_, f) => ({ first: start + 3 * f, group })),
  );
  for (const { first, group } of triangles) {
    const corners = [0, 1, 2].map((k) => index.getX(first + k));
    const wide = wedge(corners.map((i) => Math.atan2(q[i]!.z, q[i]!.x))) > span;
    const crossed = (c: number) => corners.some((i, n) => crosses(i, corners[(n + 1) % 3]!, c));
    const made = cuts.flatMap((_, c) => ((c < nodes.length || wide) && crossed(c) ? [c] : []));
    const outline = corners.flatMap((i, n) => joined(i, corners[(n + 1) % 3]!));
    outline.forEach((i, n) => {
      const j = outline[(n + 1) % outline.length]!;
      const crossing = made.filter((c) => crosses(i, j, c));
      if (crossing.length > 0) {
        const edge = key(i, j);
        marked.set(edge, new Set([...(marked.get(edge) ?? []), ...crossing]));
      }
    });
    faces.push({ outline, made, group });
    if (faces.length % STEP_FACES === 0) {
      yield;
    }
  }
  // Splits a convex outline along cut `c`; a corner on the cut belongs to both sides.
  const split = (outline: readonly number[], c: number): number[][] => {
    const stands = outline.map((i) => side(i, c));
    if (stands.every((s) => s >= 0) || stands.every((s) => s <= 0)) {
      return [[...outline]];
    }
    const halves: [number[], number[]] = [[], []];
    outline.forEach((i, n) => {
      const j = outline[(n + 1) % outline.length]!;
      if (stands[n]! >= 0) {
        halves[0].push(i);
      }
      if (stands[n]! <= 0) {
        halves[1].push(i);
      }
      if (crosses(i, j, c)) {
        const m = point(i, j, c);
        halves[0].push(m);
        halves[1].push(m);
      }
    });
    return halves;
  };
  const [toB, toC] = [new Vector3(), new Vector3()];
  const area = (a: number, b: number, c: number) =>
    toB.subVectors(q[b]!, q[a]!).cross(toC.subVectors(q[c]!, q[a]!)).lengthSq() > touch ** 4;
  // Fans a convex outline from the corner that leaves the fewest flat triangles, keeping its winding.
  const fan = (outline: readonly number[]) => {
    if (outline.length === 3) {
      return outline;
    }
    const from = (start: number) =>
      outline.slice(2).map((_, n) => {
        const at = (k: number) => outline[(start + k) % outline.length]!;
        return [at(0), at(n + 1), at(n + 2)];
      });
    const flat = (start: number) => from(start).filter(([a, b, c]) => !area(a!, b!, c!)).length;
    const best = outline.reduce((p, _, start) => (flat(start) < flat(p) ? start : p), 0);
    return from(best).flat();
  };
  const result = new BufferGeometry();
  const out: number[] = [];
  const ends = groups.map(() => 0);
  let paused = 0;
  for (const { outline, made, group } of faces) {
    const cut = outline.flatMap((i, n) => {
      const j = outline[(n + 1) % outline.length]!;
      const along = [...(marked.get(key(i, j)) ?? [])].map((c) => point(i, j, c));
      const at = (m: number) => q[m]!.distanceToSquared(q[i]!);
      return [i, ...along.sort((a, b) => at(a) - at(b))];
    });
    const pieces = made.reduce((all, c) => all.flatMap((piece) => split(piece, c)), [cut]);
    out.push(...pieces.filter((piece) => piece.length >= 3).flatMap(fan));
    ends[group] = out.length;
    if (out.length - paused >= 3 * STEP_FACES) {
      paused = out.length;
      yield;
    }
  }
  if (geometry.groups.length > 0) {
    let start = 0;
    groups.forEach(({ materialIndex }, g) => {
      const end = Math.max(start, ends[g]!);
      result.addGroup(start, end - start, materialIndex);
      start = end;
    });
  }
  for (const [n, [name, { itemSize }]] of attributes.entries()) {
    result.setAttribute(name, new Float32BufferAttribute(values[n]!, itemSize));
    yield;
  }
  result.setIndex(out);
  yield;
  // Every new vertex stands on a side of a source face, so the source's bounds hold and are far quicker to measure.
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  result.boundingSphere = geometry.boundingSphere!.clone();
  result.boundingBox = geometry.boundingBox!.clone();
  return result;
};
