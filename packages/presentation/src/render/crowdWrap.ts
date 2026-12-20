import {
  type CrowdFit,
  type WearProfile,
  type WearReference,
  WRAP_NODES,
  WRAP_SECTORS,
  wearReference,
} from '@skelly/engine/pose';
import {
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
export const dollReference = (models: DollModels, fit: CrowdFit) => {
  if (!references.has(fit) && (fit.wrap?.doll ?? []).every(({ model }) => models.has(model))) {
    references.set(fit, wearReference(fit, dollTriangles(models, fit)));
  }
  return references.get(fit);
};

// A profile row: the reference box and scale, then per node its centre and carrier, its x and y axes, its sector
// radii and the doll's.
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
    put(1, [fit.wrap!.clearance / scale, 1 / scale, 0, 0]);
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

type Triangle = readonly [number, number, number];
// Enough halvings for a face spanning the whole chain; an edge through the axis never settles otherwise.
const MAX_SPLITS = 6;

/** Splits a triangle's marked edges at their shared midpoints, keeping its winding. */
const split = ([a, b, c]: Triangle, marked: readonly boolean[], mid: (i: number, j: number) => number): Triangle[] => {
  const count = marked.filter(Boolean).length;
  if (count === 0) {
    return [[a, b, c]];
  }
  if (count === 3) {
    const [ab, bc, ca] = [mid(a, b), mid(b, c), mid(c, a)];
    return [
      [a, ab, ca],
      [ab, b, bc],
      [ca, bc, c],
      [ab, bc, ca],
    ];
  }
  // Turn the corners so (p, q) is marked and, when two are, (r, p) is the one left whole.
  const corners = [a, b, c];
  const start = count === 1 ? marked.indexOf(true) : (marked.indexOf(false) + 1) % 3;
  const [p, q, r] = [corners[start]!, corners[(start + 1) % 3]!, corners[(start + 2) % 3]!];
  const pq = mid(p, q);
  if (count === 1) {
    return [
      [p, pq, r],
      [pq, q, r],
    ];
  }
  const qr = mid(q, r);
  return [
    [pq, q, qr],
    [p, pq, qr],
    [p, qr, r],
  ];
};

/**
 * Splits the faces a wrap bends until no edge spans more than one profile node along the chain or one sector
 * around it, so the garment follows the profile at its own resolution and no finer. Whether an edge splits
 * depends on the edge alone, so faces sharing it stay joined.
 */
export const tessellate = (geometry: BufferGeometry, { local, fit }: Pick<WrappedPart, 'local' | 'fit'>) => {
  const position = geometry.getAttribute('position');
  const index = geometry.index ?? { count: position.count, getX: (i: number) => i };
  const attributes = Object.entries(geometry.attributes) as [string, Attribute][];
  const values = attributes.map(([, attribute]) =>
    Array.from({ length: attribute.count * attribute.itemSize }, (_, k) =>
      attribute.getComponent(Math.floor(k / attribute.itemSize), k % attribute.itemSize),
    ),
  );
  const q = Array.from({ length: position.count }, (_, i) =>
    new Vector3().fromBufferAttribute(position, i).applyMatrix4(local),
  );
  const along = fit.size[1] / (WRAP_NODES - 1);
  const around = (Math.PI * (fit.size[0] + fit.size[2])) / 2 / WRAP_SECTORS;
  const long = (i: number, j: number) => {
    const [a, b] = [q[i]!, q[j]!];
    const turn = Math.abs(((Math.atan2(a.z, a.x) - Math.atan2(b.z, b.x) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
    const reach = Math.max(Math.hypot(a.x, a.z), Math.hypot(b.x, b.z));
    return Math.abs(a.y - b.y) > along || turn * reach > around;
  };
  const midpoints = new Map<string, number>();
  const mid = (i: number, j: number) => {
    const key = i < j ? `${i},${j}` : `${j},${i}`;
    if (!midpoints.has(key)) {
      midpoints.set(key, q.length);
      q.push(q[i]!.clone().lerp(q[j]!, 0.5));
      attributes.forEach(([, { itemSize }], n) => {
        const v = values[n]!;
        for (let c = 0; c < itemSize; c++) {
          v.push((v[i * itemSize + c]! + v[j * itemSize + c]!) / 2);
        }
      });
    }
    return midpoints.get(key)!;
  };
  const groups = geometry.groups.length > 0 ? geometry.groups : [{ start: 0, count: index.count, materialIndex: 0 }];
  const result = new BufferGeometry();
  const out: number[] = [];
  for (const group of groups) {
    let faces: Triangle[] = [];
    for (let k = group.start; k + 2 < group.start + group.count; k += 3) {
      faces.push([index.getX(k), index.getX(k + 1), index.getX(k + 2)]);
    }
    for (let pass = 0; pass < MAX_SPLITS; pass++) {
      const next = faces.flatMap((f) => split(f, [long(f[0], f[1]), long(f[1], f[2]), long(f[2], f[0])], mid));
      if (next.length === faces.length) {
        break;
      }
      faces = next;
    }
    const start = out.length;
    out.push(...faces.flat());
    if (geometry.groups.length > 0) {
      result.addGroup(start, out.length - start, group.materialIndex);
    }
  }
  attributes.forEach(([name, { itemSize }], n) => {
    result.setAttribute(name, new Float32BufferAttribute(values[n]!, itemSize));
  });
  result.setIndex(out);
  return result;
};
