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
  private indices = new Int32Array(INDEX_WIDTH * 4);
  private densities = new Float32Array(BRICK_SAMPLES);
  private bricks = 0;
  uploads = 0;
  onUpload: ((sample: { bricks: number; uploadBytes: number; packingBytes: number }) => void) | undefined;

  constructor(maxTextureSize: number) {
    this.maxTextureSize = maxTextureSize;
  }

  sync(field: World['smoke'], blockSize: number): boolean {
    if (this.field === field && this.version === field.version) {
      return false;
    }
    // Do not keep uploading a large fire's high-water mark after it disperses.
    if (this.densities.length > Math.max(1, this.bricks) * 4 * BRICK_SAMPLES) {
      this.densities = new Float32Array(Math.max(1, this.bricks * 2) * BRICK_SAMPLES);
    } else {
      this.densities.fill(0);
    }
    this.indices.fill(0);
    this.bricks = 0;
    const min = new Vector3(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
    const max = new Vector3(Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY);
    for (const column of field.densityColumns()) {
      this.packColumn(column);
      min.set(Math.min(min.x, column.x), Math.min(min.y, column.baseY + column.first), Math.min(min.z, column.z));
      max.set(
        Math.max(max.x, column.x + 1),
        Math.max(max.y, column.baseY + column.last + 1),
        Math.max(max.z, column.z + 1),
      );
    }
    this.upload(blockSize, min, max);
    this.field = field;
    this.version = field.version;
    return true;
  }

  // Use the GPU's own open-addressed index while packing, without a second brick map.
  private slot(x: number, y: number, z: number): number {
    const data = this.indices;
    const mask = data.length - 1;
    let at = (hash(x, y, z) * 4) & mask;
    while (data[at + 3] !== 0 && (data[at] !== x || data[at + 1] !== y || data[at + 2] !== z)) {
      at = (at + 4) & mask;
    }
    return at;
  }

  private brickRow(x: number, y: number, z: number): number {
    let at = this.slot(x, y, z);
    const found = this.indices[at + 3]!;
    if (found) {
      return found - 1;
    }
    if (this.bricks === this.maxTextureSize) {
      throw new Error('Smoke field exceeds GPU texture limits');
    }
    if (this.bricks * 8 === this.indices.length) {
      const old = this.indices;
      this.indices = new Int32Array(old.length * 2);
      for (let i = 0; i < old.length; i += 4) {
        if (old[i + 3]) {
          this.indices.set(old.subarray(i, i + 4), this.slot(old[i]!, old[i + 1]!, old[i + 2]!));
        }
      }
      at = this.slot(x, y, z);
    }
    if (this.bricks * BRICK_SAMPLES === this.densities.length) {
      const grown = new Float32Array(Math.min(this.maxTextureSize, this.bricks * 2) * BRICK_SAMPLES);
      grown.set(this.densities);
      this.densities = grown;
    }
    this.indices[at] = x;
    this.indices[at + 1] = y;
    this.indices[at + 2] = z;
    this.bricks += 1;
    this.indices[at + 3] = this.bricks;
    return this.bricks - 1;
  }

  private packColumn(column: {
    x: number;
    z: number;
    baseY: number;
    first: number;
    last: number;
    density: Readonly<ArrayLike<number>>;
  }): void {
    const bx = Math.floor(column.x / BRICK);
    const bz = Math.floor(column.z / BRICK);
    const low = column.baseY + column.first;
    const high = column.baseY + column.last;
    for (let by = Math.floor(low / BRICK); by <= Math.floor(high / BRICK); by++) {
      let row = -1;
      for (let y = Math.max(low, by * BRICK); y <= Math.min(high, (by + 1) * BRICK - 1); y++) {
        const density = column.density[y - column.baseY]!;
        if (density <= 0) {
          continue;
        }
        if (row < 0) {
          row = this.brickRow(bx, by, bz);
        }
        const local = column.x - bx * BRICK + BRICK * (column.z - bz * BRICK + BRICK * (y - by * BRICK));
        this.densities[row * BRICK_SAMPLES + local] = density;
      }
    }
  }

  private upload(blockSize: number, min: Vector3, max: Vector3): void {
    const { indices, densities, bricks } = this;
    const slots = indices.length / 4;
    const height = densities.length / BRICK_SAMPLES;
    if (this.index.image.width !== INDEX_WIDTH || this.index.image.height !== slots / INDEX_WIDTH) {
      this.index.dispose();
      this.index = new DataTexture(indices, INDEX_WIDTH, slots / INDEX_WIDTH, RGBAIntegerFormat, IntType);
    } else {
      this.index.image.data = indices;
    }
    if (this.density.image.width !== BRICK_SAMPLES || this.density.image.height !== height) {
      this.density.dispose();
      this.density = new DataTexture(densities, BRICK_SAMPLES, height, RedFormat, FloatType);
    } else {
      this.density.image.data = densities;
    }
    this.index.needsUpdate = true;
    this.density.needsUpdate = true;
    smokeUniforms.uSmokeIndex.value = this.index;
    smokeUniforms.uSmokeDensity.value = this.density;
    smokeUniforms.uSmokeMask.value = slots - 1;
    smokeUniforms.uSmokeBlockSize.value = blockSize;
    smokeUniforms.uSmokeActive.value = bricks > 0 ? 1 : 0;
    smokeUniforms.uSmokeMin.value.copy(min);
    smokeUniforms.uSmokeMax.value.copy(max);
    this.uploads += 1;
    if (this.onUpload) {
      const uploadBytes = indices.byteLength + densities.byteLength;
      this.onUpload({ bricks, uploadBytes, packingBytes: uploadBytes });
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
      #ifdef SMOKE_DETAIL
        if (density > 0.0) {
          vec3 point = origin + direction * (0.5 * (at + nextAt));
          // Blend occupied layers only: an empty or solid interval must stay clear.
          float offset = point.y - float(cell.y) - 0.5;
          int dy = offset < 0.0 ? -1 : 1;
          int layer = local.y + dy;
          int other = row;
          if (layer < 0 || layer >= ${BRICK}) {
            other = smokeBrick(brick + ivec3(0, dy, 0));
            layer -= dy * ${BRICK};
          }
          if (other >= 0) {
            int index = local.x + ${BRICK} * (local.z + ${BRICK} * layer);
            float adjacent = texelFetch(uSmokeDensity, ivec2(index, other), 0).r;
            if (adjacent > 0.0) density = mix(density, adjacent, abs(offset));
          }
          density *= billow(point * uSmokeBlockSize);
        }
      #endif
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
