import { type WearProfile, WRAP_NODES, WRAP_SECTORS } from '@skelly/engine/pose';
import {
  type BufferAttribute,
  BufferGeometry,
  DataTexture,
  Float32BufferAttribute,
  FloatType,
  type InterleavedBufferAttribute,
  RGBAFormat,
  Vector3,
} from 'three';
import type { WrappedPart } from './crowdWearFit.ts';

// A profile row: the reference box and scale, then per node its centre and carrier, its x and y axes and
// its sector radii.
const NODE_TEXELS = 3 + WRAP_SECTORS / 4;
const PROFILE_TEXELS = 2 + WRAP_NODES * NODE_TEXELS;
/** Wrapped garments bend between profile nodes, so their authored faces are split finer than the node spacing. */
export const WRAP_EDGE_METRES = 0.03;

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
  float reference = 1.0 / max(abs(cos(theta)) / (box.x * 0.5), abs(sin(theta)) / (box.z * 0.5));
  float g = mod(theta * ${(WRAP_SECTORS / (2 * Math.PI)).toFixed(8)}, ${WRAP_SECTORS}.0);
  int j = int(g) % ${WRAP_SECTORS};
  int j1 = (j + 1) % ${WRAP_SECTORS};
  float v = fract(g);
  float surface = mix(
    mix(wearRadius(row, a, j), wearRadius(row, a, j1), v),
    mix(wearRadius(row, b, j), wearRadius(row, b, j1), v),
    w
  ) + scaled.x;
  float radius = rho >= reference ? surface + (rho - reference) * scaled.y : rho * surface / reference;
  vec3 rest = centre + radius * (cos(theta) * x + sin(theta) * z);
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

  acquire({ profile, fit }: WrappedPart, scale: number): number {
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
    put(1, [fit.wrap!.clearance / scale, 1 / scale, 0, 0]);
    profile.nodes.forEach(({ centre, frame, bone, radii }, k) => {
      const at = 2 + k * NODE_TEXELS;
      put(at, [...centre, bone]);
      put(at + 1, frame.slice(0, 3));
      put(at + 2, frame.slice(3, 6));
      put(at + 3, radii);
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

/** The barycentric grid of `n` steps a side, each sub-triangle keeping the source's winding. */
const grid = (n: number): [number, number][] => {
  const corners: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n - i; j++) {
      corners.push([i / n, j / n], [(i + 1) / n, j / n], [i / n, (j + 1) / n]);
      if (i + j < n - 1) {
        corners.push([(i + 1) / n, j / n], [(i + 1) / n, (j + 1) / n], [i / n, (j + 1) / n]);
      }
    }
  }
  return corners;
};

/** Splits every triangle into a grid whose edges stay under `edge`, so a wrap can bend the authored faces. */
export const tessellate = (geometry: BufferGeometry, edge: number): BufferGeometry => {
  const source = geometry.index ? geometry.toNonIndexed() : geometry;
  const attributes = Object.entries(source.attributes) as [string, Attribute][];
  const out = attributes.map(() => [] as number[]);
  const position = source.getAttribute('position');
  const a = new Vector3();
  const b = new Vector3();
  const side = (i: number, j: number) =>
    a.fromBufferAttribute(position, i).distanceTo(b.fromBufferAttribute(position, j));
  const emit = (tri: number, [u, v]: [number, number]) => {
    attributes.forEach(([, attribute], index) => {
      for (let c = 0; c < attribute.itemSize; c++) {
        const at = (i: number) => attribute.getComponent(tri + i, c);
        out[index]!.push(at(0) * (1 - u - v) + at(1) * u + at(2) * v);
      }
    });
  };
  const groups = source.groups.length > 0 ? source.groups : [{ start: 0, count: position.count, materialIndex: 0 }];
  const result = new BufferGeometry();
  let count = 0;
  for (const group of groups) {
    const start = count;
    for (let tri = group.start; tri + 2 < group.start + group.count; tri += 3) {
      const longest = Math.max(side(tri, tri + 1), side(tri + 1, tri + 2), side(tri + 2, tri));
      const corners = grid(Math.max(1, Math.ceil(longest / edge)));
      for (const corner of corners) {
        emit(tri, corner);
      }
      count += corners.length;
    }
    if (source.groups.length > 0) {
      result.addGroup(start, count - start, group.materialIndex);
    }
  }
  attributes.forEach(([name, attribute], index) => {
    result.setAttribute(name, new Float32BufferAttribute(out[index]!, attribute.itemSize));
  });
  return result;
};
