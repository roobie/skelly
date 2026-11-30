import type { World } from '@skelly/engine/world';
import {
  DataTexture,
  FloatType,
  IntType,
  RedFormat,
  RGBAIntegerFormat,
  Vector3,
  type WebGLProgramParametersWithUniforms,
} from 'three';

const BRICK = 8;
const BRICK_SAMPLES = BRICK * BRICK * BRICK;
const INDEX_WIDTH = 256;
const hash = (x: number, y: number, z: number): number =>
  (Math.imul(x, 73_856_093) ^ Math.imul(y, 19_349_663) ^ Math.imul(z, 83_492_791)) >>> 0;

const emptyIndex = () => {
  const texture = new DataTexture(new Int32Array(4), 1, 1, RGBAIntegerFormat, IntType);
  texture.needsUpdate = true;
  return texture;
};
const emptyDensity = () => {
  const texture = new DataTexture(new Float32Array(1), 1, 1, RedFormat, FloatType);
  texture.needsUpdate = true;
  return texture;
};

export const smokeUniforms = {
  uSmokeIndex: { value: emptyIndex() },
  uSmokeDensity: { value: emptyDensity() },
  uSmokeMask: { value: 0 },
  uSmokeActive: { value: 0 },
  uSmokeMarchEnabled: { value: 0 },
  uSmokeBlockSize: { value: 1 },
  uSmokeMin: { value: new Vector3() },
  uSmokeMax: { value: new Vector3() },
};

/** GPU cache only: neither texture upload nor view residency changes authoritative smoke. */
export class SmokeField {
  private field: World['smoke'] | undefined;
  private version = -1;
  private index = emptyIndex();
  private density = emptyDensity();
  private readonly maxTextureSize: number;
  uploads = 0;
  onUpload: ((sample: { bricks: number; uploadBytes: number; packingBytes: number }) => void) | undefined;

  constructor(maxTextureSize: number) {
    this.maxTextureSize = maxTextureSize;
  }

  sync(field: World['smoke'], blockSize: number): boolean {
    if (this.field === field && this.version === field.version) {
      return false;
    }
    const bricks = new Map<string, { cell: [number, number, number]; data: Float32Array }>();
    const min = new Vector3(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
    const max = new Vector3(Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY);
    for (const column of field.densityColumns()) {
      this.packColumn({ bricks, column, min, max });
    }
    this.upload(bricks, blockSize, min, max);
    this.field = field;
    this.version = field.version;
    return true;
  }

  private packColumn({
    bricks,
    column,
    min,
    max,
  }: {
    bricks: Map<string, { cell: [number, number, number]; data: Float32Array }>;
    column: { x: number; z: number; baseY: number; first: number; last: number; density: Readonly<ArrayLike<number>> };
    min: Vector3;
    max: Vector3;
  }): void {
    const bx = Math.floor(column.x / BRICK);
    const bz = Math.floor(column.z / BRICK);
    const low = column.baseY + column.first;
    const high = column.baseY + column.last;
    for (let by = Math.floor(low / BRICK); by <= Math.floor(high / BRICK); by++) {
      let entry: { cell: [number, number, number]; data: Float32Array } | undefined;
      for (let y = Math.max(low, by * BRICK); y <= Math.min(high, (by + 1) * BRICK - 1); y++) {
        const density = column.density[y - column.baseY]!;
        if (density <= 0) {
          continue;
        }
        if (!entry) {
          const key = `${bx},${by},${bz}`;
          entry = bricks.get(key);
          if (!entry) {
            entry = { cell: [bx, by, bz], data: new Float32Array(BRICK_SAMPLES) };
            bricks.set(key, entry);
          }
        }
        entry.data[column.x - bx * BRICK + BRICK * (column.z - bz * BRICK + BRICK * (y - by * BRICK))] = density;
        min.set(Math.min(min.x, column.x), Math.min(min.y, y), Math.min(min.z, column.z));
        max.set(Math.max(max.x, column.x + 1), Math.max(max.y, y + 1), Math.max(max.z, column.z + 1));
      }
    }
  }

  private upload(
    bricks: Map<string, { cell: [number, number, number]; data: Float32Array }>,
    blockSize: number,
    min: Vector3,
    max: Vector3,
  ): void {
    let slots = INDEX_WIDTH;
    while (slots < bricks.size * 2) {
      slots *= 2;
    }
    if (bricks.size > this.maxTextureSize || slots / INDEX_WIDTH > this.maxTextureSize) {
      throw new Error('Smoke field exceeds GPU texture limits');
    }
    const indices = new Int32Array(slots * 4);
    const densities = new Float32Array(Math.max(1, bricks.size) * BRICK_SAMPLES);
    let row = 0;
    for (const { cell, data } of bricks.values()) {
      let slot = hash(...cell) & (slots - 1);
      while (indices[slot * 4 + 3] !== 0) {
        slot = (slot + 1) & (slots - 1);
      }
      indices.set([...cell, row + 1], slot * 4);
      densities.set(data, row * BRICK_SAMPLES);
      row += 1;
    }
    if (this.index.image.width !== INDEX_WIDTH || this.index.image.height !== slots / INDEX_WIDTH) {
      this.index.dispose();
      this.index = new DataTexture(indices, INDEX_WIDTH, slots / INDEX_WIDTH, RGBAIntegerFormat, IntType);
    } else {
      this.index.image.data = indices;
    }
    if (this.density.image.width !== BRICK_SAMPLES || this.density.image.height !== Math.max(1, bricks.size)) {
      this.density.dispose();
      this.density = new DataTexture(densities, BRICK_SAMPLES, Math.max(1, bricks.size), RedFormat, FloatType);
    } else {
      this.density.image.data = densities;
    }
    this.index.needsUpdate = true;
    this.density.needsUpdate = true;
    smokeUniforms.uSmokeIndex.value = this.index;
    smokeUniforms.uSmokeDensity.value = this.density;
    smokeUniforms.uSmokeMask.value = slots - 1;
    smokeUniforms.uSmokeBlockSize.value = blockSize;
    smokeUniforms.uSmokeActive.value = bricks.size > 0 ? 1 : 0;
    smokeUniforms.uSmokeMin.value.copy(min);
    smokeUniforms.uSmokeMax.value.copy(max);
    this.uploads += 1;
    if (this.onUpload) {
      const uploadBytes = indices.byteLength + densities.byteLength;
      this.onUpload({ bricks: bricks.size, uploadBytes, packingBytes: uploadBytes + bricks.size * BRICK_SAMPLES * 4 });
    }
  }

  dispose(): void {
    if (smokeUniforms.uSmokeDensity.value === this.density) {
      smokeUniforms.uSmokeActive.value = 0;
    }
    this.index.dispose();
    this.density.dispose();
  }
}

// Empty bricks can be skipped without changing the integral or introducing a second particle-density field.
export const SMOKE_GLSL = /* glsl */ `
uniform highp isampler2D uSmokeIndex;
uniform sampler2D uSmokeDensity;
uniform int uSmokeMask;
uniform int uSmokeActive;
uniform int uSmokeMarchEnabled;
uniform float uSmokeBlockSize;
uniform vec3 uSmokeMin;
uniform vec3 uSmokeMax;
int smokeBrick(ivec3 b) {
  uint h = (uint(b.x) * 73856093u) ^ (uint(b.y) * 19349663u) ^ (uint(b.z) * 83492791u);
  uint slot = h & uint(uSmokeMask);
  while (true) {
    ivec4 entry = texelFetch(uSmokeIndex, ivec2(int(slot & ${INDEX_WIDTH - 1}u), int(slot >> 8u)), 0);
    if (entry.w == 0) return -1;
    if (all(equal(entry.xyz, b))) return entry.w - 1;
    slot = (slot + 1u) & uint(uSmokeMask);
  }
}
float smokeTransmission(vec3 viewer, vec3 target) {
  if (uSmokeMarchEnabled == 0 || uSmokeActive == 0) return 1.0;
  vec3 origin = viewer / uSmokeBlockSize;
  vec3 delta = target / uSmokeBlockSize - origin;
  float distanceBlocks = length(delta);
  if (distanceBlocks == 0.0) return 1.0;
  vec3 direction = delta / distanceBlocks;
  vec3 inverse = 1.0 / mix(direction, vec3(1e-20), lessThan(abs(direction), vec3(1e-20)));
  vec3 a = (uSmokeMin - origin) * inverse;
  vec3 b = (uSmokeMax - origin) * inverse;
  vec3 nearEdge = min(a, b);
  vec3 farEdge = max(a, b);
  float at = max(0.0, max(nearEdge.x, max(nearEdge.y, nearEdge.z)));
  float end = min(distanceBlocks, min(farEdge.x, min(farEdge.y, farEdge.z)));
  float depth = 0.0;
  while (at < end) {
    ivec3 cell = ivec3(floor(origin + direction * (at + 0.0001)));
    ivec3 brick = ivec3(floor(vec3(cell) / ${BRICK}.0));
    int row = smokeBrick(brick);
    float stride = row < 0 ? ${BRICK}.0 : 1.0;
    vec3 lattice = floor(vec3(cell) / stride);
    vec3 edge = (lattice + step(vec3(0.0), direction)) * stride;
    vec3 exits = (edge - origin) * inverse;
    float nextAt = min(end, max(at + 0.0001, min(exits.x, min(exits.y, exits.z))));
    if (row >= 0) {
      ivec3 local = cell - brick * ${BRICK};
      float density = texelFetch(uSmokeDensity, ivec2(local.x + ${BRICK} * (local.z + ${BRICK} * local.y), row), 0).r;
      depth += density * (nextAt - at) * uSmokeBlockSize;
    }
    at = nextAt;
  }
  return exp(-depth);
}
`;

/** Viewer-path extinction also runs in optic cameras and while the viewer is inside the field. */
export const patchSmoke = (shader: WebGLProgramParametersWithUniforms): void => {
  // Opaque item flames also draw late in the unfogged held scene, outside the world's depth pass.
  if ((shader.opaque && shader.fog) || shader.fragmentShader.includes('float smokeTransmission(')) {
    return;
  }
  Object.assign(shader.uniforms, smokeUniforms);
  shader.vertexShader = shader.vertexShader
    .replace('#include <fog_pars_vertex>', '#include <fog_pars_vertex>\ncentroid varying vec3 vSmokeView;')
    .replace('#include <fog_vertex>', '#include <fog_vertex>\nvSmokeView = mvPosition.xyz;');
  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <fog_pars_fragment>',
      `#include <fog_pars_fragment>\ncentroid varying vec3 vSmokeView;\n${SMOKE_GLSL}`,
    )
    .replace(
      '#include <fog_fragment>',
      `#include <fog_fragment>
      vec3 smokeTarget = cameraPosition + vec3(
        dot(viewMatrix[0].xyz, vSmokeView),
        dot(viewMatrix[1].xyz, vSmokeView),
        dot(viewMatrix[2].xyz, vSmokeView));
      gl_FragColor.rgb *= smokeTransmission(cameraPosition, smokeTarget);`,
    );
};
