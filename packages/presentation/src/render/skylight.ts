import {
  containsSky,
  type Sky,
  type SkyChannel,
  type SkyField,
  type SkyFields,
  type SkyResult,
  type SkySubmit,
  sampleSky,
  skyIndex,
  skyRoofAt,
} from '@skelly/engine/sky';
import { CHUNK, type Vec3 } from '@skelly/engine/world';
import {
  Data3DTexture,
  DataTexture,
  FloatType,
  LinearFilter,
  type Material,
  NearestFilter,
  RedFormat,
  RGBAFormat,
  RGFormat,
  UnsignedByteType,
  Vector2,
} from 'three';
import { assertDataTextureSize, dataTextureWidth } from './dataTextureSize.ts';
import { FADE_SHARPNESS, HALF_BRIGHTNESS } from './flashlight.ts';
import { type MaterialPatches, materialPatch, replaceHook } from './materialPatches.ts';
import { litLights, POINT_SLOT, withPointSlotTerm } from './pointLightLoop.ts';
import { SKY_ANCHOR_ATTRIBUTE, SKY_RECEIVER_STEP } from './skyAnchor.ts';

const SPOT_LIGHT_INFO_CALL = /getSpotLightInfo\([^;]+\);/;
const DIRECTIONAL_LIGHT_INFO_CALL = /getDirectionalLightInfo\([^;]+\);/;
const RESIDENT_FIELDS = 4;
const PREFETCH_M = 16;
interface SkyRuntime {
  submit: SkySubmit;
  clock?: () => number;
  /** Where the skylight registers its patch; the owner applies the set to scenes. */
  patches: MaterialPatches;
}
const vectors = () => new Float32Array(RESIDENT_FIELDS * 3);
/** Red holds `SkyVolume`, "light"; green holds its "unfurnished" twin, interleaved per voxel. */
const volumeTexture = (channels: Uint8Array, [x, y, z]: Vec3): Data3DTexture => {
  const texture = new Data3DTexture(channels, x, z, y);
  texture.format = RGFormat;
  texture.type = UnsignedByteType;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
};
const floatTexture = (data: Float32Array, width: number, height: number, rgba = false): DataTexture => {
  const texture = new DataTexture(data, width, height, rgba ? RGBAFormat : RedFormat, FloatType);
  texture.minFilter = NearestFilter;
  texture.magFilter = NearestFilter;
  texture.needsUpdate = true;
  return texture;
};
/** Float texels per region record: its lower corner and known flag, its upper corner and slot, its height tile. */
const REGION_TEXELS = 3;
/**
 * One table for every lookup by region, so the three cost one sampler: the region records, which change with results
 * and residency, then one texel per grid cell holding its candidate list's start and count, then the candidate region
 * references four to a texel. Texels are addressed in a line and wrap at the texture's width.
 */
function regionIndex(fields: readonly SkyField[]) {
  const x0 = fields.length > 0 ? Math.floor(Math.min(...fields.map((field) => field.bounds.min[0])) / CHUNK) : 0;
  const z0 = fields.length > 0 ? Math.floor(Math.min(...fields.map((field) => field.bounds.min[2])) / CHUNK) : 0;
  const width = fields.length > 0 ? Math.ceil(Math.max(...fields.map((field) => field.bounds.max[0])) / CHUNK) - x0 : 1;
  const height =
    fields.length > 0 ? Math.ceil(Math.max(...fields.map((field) => field.bounds.max[2])) / CHUNK) - z0 : 1;
  const cells: number[][] = Array.from({ length: width * height }, () => []);
  fields.forEach((field, index) => {
    for (let z = Math.floor(field.bounds.min[2] / CHUNK); z < Math.ceil(field.bounds.max[2] / CHUNK); z++) {
      for (let x = Math.floor(field.bounds.min[0] / CHUNK); x < Math.ceil(field.bounds.max[0] / CHUNK); x++) {
        cells[x - x0 + width * (z - z0)]!.push(index);
      }
    }
  });
  const gridStart = Math.max(1, fields.length) * REGION_TEXELS;
  const referenceStart = gridStart + cells.length;
  const references = cells.reduce((sum, cell) => sum + cell.length, 0);
  const texels = referenceStart + Math.max(1, Math.ceil(references / 4));
  const tableWidth = dataTextureWidth(texels);
  const rows = Math.ceil(texels / tableWidth);
  assertDataTextureSize('Skylight region table', tableWidth, rows);
  const table = new Float32Array(tableWidth * rows * 4);
  let reference = 0;
  cells.forEach((cell, index) => {
    const at = (gridStart + index) * 4;
    table[at] = reference;
    table[at + 1] = cell.length;
    table.set(cell, referenceStart * 4 + reference);
    reference += cell.length;
  });
  return {
    table: { value: floatTexture(table, tableWidth, rows, true) },
    sections: { value: new Vector2(gridStart, referenceStart) },
    origin: { value: new Vector2(x0, z0) },
    size: { value: new Vector2(width, height) },
    maximum: Math.max(1, ...cells.map((cell) => cell.length)),
  };
}
/**
 * An upload view over the shared sky field cache: it asks the cache to build fields near the camera off
 * the main thread and draws the results the cache holds. Where no covering field has a result yet, it dims
 * diffuse sky to a cap and, beyond the near shadow map, drops direct sun (`packages/deadvox/DESIGN.md`,
 * "Light"); a field being rebuilt keeps its last complete result until the new one lands.
 */
export class Skylight {
  private readonly texture = { value: volumeTexture(new Uint8Array([255, 255]), [1, 1, 1]) };
  private readonly sky: SkyFields;
  private readonly fields: readonly SkyField[];
  /** The result each field's uploads were made from. */
  private readonly shown: (SkyResult | undefined)[];
  private readonly heightOffsets: number[];
  private active: number[] = [];
  private readonly enabled = { value: 0 };
  private readonly daylight = { value: 0 };
  private readonly minimum = { value: vectors() };
  private readonly extent = { value: vectors() };
  private readonly atlasScale = { value: vectors() };
  private readonly atlasOffset = { value: new Float32Array(RESIDENT_FIELDS) };
  private readonly heights: { value: DataTexture };
  private readonly heightSize: { value: Vector2 };
  private readonly jobs: SkyRuntime;
  private readonly index: ReturnType<typeof regionIndex>;
  private readonly clock: () => number;
  private readonly receiverPatch = materialPatch({
    compile: (shader) => this.compile(shader),
    key: () =>
      `receiver-daylight-far-sun-skylight:unfurnished-fade:fixture-fade-${this.itemLights}:${this.blockSize}:${this.unbuiltCap}:${this.index.maximum}`,
  });
  private recordedTerrain = false;

  /** Replays request only fields whose recorded terrain is all present. */
  setRecordedTerrain(): void {
    this.recordedTerrain = true;
  }

  private inFlight = 0;
  private metadataDirty = true;
  private atlasDirty = false;
  readonly stats = { requested: 0, completed: 0, accepted: 0, discarded: 0, volumes: 0, roofFree: 0 };
  onShader: ((uniforms: Parameters<Material['onBeforeCompile']>[0]['uniforms'], realMs: number) => void) | undefined;
  onService: ((ms: number) => void) | undefined;
  onJob: ((workerMs: number, latencyMs: number) => void) | undefined;

  private readonly itemLights: number;
  private readonly blockSize: number;
  private readonly viewRadiusM: number;
  private readonly buildRadiusM: number;
  private readonly unbuiltCap: number;
  private readonly maxJobs: number;
  constructor(
    sky: SkyFields,
    {
      blockSize,
      viewRadiusM,
      unbuiltCap,
      skyJobsInFlight,
      buildRadiusM,
      itemLights,
    }: {
      /** Item lamp slots, which come before the fixtures in shader order and take no sky fade. */
      itemLights: number;
      blockSize: number;
      viewRadiusM: number;
      unbuiltCap: number;
      skyJobsInFlight: number;
      buildRadiusM: number;
    },
    runtime: SkyRuntime,
  ) {
    this.sky = sky;
    this.fields = sky.fields;
    this.shown = this.fields.map(() => undefined);
    this.itemLights = itemLights;
    this.blockSize = blockSize;
    this.viewRadiusM = viewRadiusM;
    this.buildRadiusM = buildRadiusM;
    this.unbuiltCap = unbuiltCap;
    this.maxJobs = skyJobsInFlight;
    this.jobs = runtime;
    this.clock = runtime.clock ?? (() => performance.now());
    runtime.patches.add(this.receiverPatch);
    let heightOffset = 0;
    this.heightOffsets = this.fields.map(({ dependency }) => {
      const offset = heightOffset;
      heightOffset += dependency.max[2] - dependency.min[2];
      return offset;
    });
    this.index = regionIndex(this.fields);
    const width = Math.max(1, ...this.fields.map((field) => field.dependency.max[0] - field.dependency.min[0]));
    const height = Math.max(1, heightOffset);
    this.heights = { value: floatTexture(new Float32Array(width * height).fill(sky.range.top + 1), width, height) };
    this.heightSize = { value: new Vector2(width, height) };
    this.refreshMetadata();
  }

  private nearby(position: Vec3): number[] {
    return this.fields
      .map((field, index) => ({
        index,
        distance: position.reduce(
          (sum, value, axis) =>
            sum + Math.max(field.bounds.min[axis]! - value, 0, value - field.bounds.max[axis]!) ** 2,
          0,
        ),
      }))
      .filter((entry) => entry.distance <= (this.viewRadiusM / this.blockSize) ** 2)
      .sort((a, b) => a.distance - b.distance || a.index - b.index)
      .map((entry) => entry.index);
  }
  /** Takes up every field whose latest complete result changed since its last upload. */
  private publish(): void {
    this.fields.forEach(({ dependency }, index) => {
      const result = this.sky.latest(index);
      if (result === this.shown[index]) {
        return;
      }
      this.shown[index] = result;
      if (!result) {
        return;
      }
      const { width } = this.heights.value.image;
      const data = this.heights.value.image.data!;
      const rowWidth = dependency.max[0] - dependency.min[0];
      for (let z = 0; z < dependency.max[2] - dependency.min[2]; z++) {
        data.set(result.heights.subarray(z * rowWidth, (z + 1) * rowWidth), (this.heightOffsets[index]! + z) * width);
      }
      this.heights.value.needsUpdate = true;
      this.metadataDirty = true;
      this.atlasDirty ||= this.active.includes(index);
    });
  }
  private demanded(position: Vec3): number[] {
    const range = PREFETCH_M / this.blockSize;
    return this.nearby(position).filter(
      (index) =>
        position.every(
          (value, axis) =>
            value >= this.fields[index]!.bounds.min[axis]! - range &&
            value < this.fields[index]!.bounds.max[axis]! + range,
        ) &&
        (!this.recordedTerrain || this.sky.loaded(index)),
    );
  }

  private residentCandidates(nearby: number[]): number[] {
    return nearby.filter((index) => this.shown[index]?.volume).slice(0, RESIDENT_FIELDS);
  }

  /** Whether the field's current result is complete and is what the view draws. */
  private drawnCurrent(index: number): boolean {
    const result = this.sky.current(index);
    return Boolean(result?.complete) && result === this.shown[index];
  }

  loadingReadiness(position: Vec3) {
    const fields = this.demanded(position);
    const selected = this.residentCandidates(this.nearby(position));
    return {
      ready:
        fields.every((index) => this.drawnCurrent(index)) &&
        selected.every((index) => this.active.includes(index)) &&
        !this.atlasDirty &&
        !this.metadataDirty,
      completedFields: fields.filter((index) => this.drawnCurrent(index)).length,
      workUnits: fields.reduce(
        (sum, index) =>
          sum +
          this.fields[index]!.dependency.min.reduce(
            (cells, min, axis) => cells * Math.ceil((this.fields[index]!.dependency.max[axis]! - min) / CHUNK),
            1,
          ),
        0,
      ),
    };
  }

  /** Loaded fields across the preloaded disc, closest to the reveal edge first. */
  prepare(position: Vec3): void {
    const revealRadius = this.viewRadiusM / this.blockSize;
    const candidates = this.fields
      .map(({ bounds }, index) => ({
        index,
        distance: [0, 2].reduce(
          (sum, axis) =>
            sum + Math.max(bounds.min[axis]! - position[axis]!, 0, position[axis]! - bounds.max[axis]!) ** 2,
          0,
        ),
      }))
      .filter(({ distance }) => distance <= (this.buildRadiusM / this.blockSize) ** 2)
      .sort(
        (a, b) =>
          Math.abs(Math.sqrt(a.distance) - revealRadius) - Math.abs(Math.sqrt(b.distance) - revealRadius) ||
          a.index - b.index,
      );
    for (const { index } of candidates) {
      if (this.inFlight >= this.maxJobs) {
        break;
      }
      if (this.sky.current(index) || this.sky.submitted(index) || !this.sky.loaded(index)) {
        continue;
      }
      if (!this.request(index)) {
        break;
      }
    }
  }

  private request(index: number): boolean {
    const start = this.clock();
    const sent = this.sky.request(index, this.jobs.submit, ({ accepted, result, workerRealMs }) => {
      this.inFlight -= 1;
      this.stats.completed += 1;
      if (!accepted) {
        this.stats.discarded += 1;
      } else if (result.complete) {
        this.stats.accepted += 1;
        this.stats[result.volume ? 'volumes' : 'roofFree'] += 1;
      }
      this.onJob?.(workerRealMs, this.clock() - start);
    });
    if (sent) {
      this.inFlight += 1;
      this.stats.requested += 1;
    }
    return sent;
  }
  update(position: Vec3): void {
    const start = this.clock();
    this.publish();
    const nearby = this.nearby(position);
    const resident = this.residentCandidates(nearby).sort((a, b) => a - b);
    if (resident.length !== this.active.length || resident.some((index, slot) => index !== this.active[slot])) {
      this.active = resident;
      this.atlasDirty = true;
      this.metadataDirty = true;
    }
    if (this.atlasDirty) {
      this.upload();
      this.atlasDirty = false;
    }
    if (this.metadataDirty) {
      this.refreshMetadata();
    }
    this.prepare(position);
    this.onService?.(this.clock() - start);
  }
  private refreshMetadata(): void {
    const data = this.index.table.value.image.data!;
    this.fields.forEach((field, index) => {
      const start = index * REGION_TEXELS * 4;
      data.set(
        field.bounds.min.map((value) => value * this.blockSize),
        start,
      );
      data[start + 3] = Number(Boolean(this.shown[index]));
      data.set(
        field.bounds.max.map((value) => value * this.blockSize),
        start + 4,
      );
      data[start + 7] = this.active.indexOf(index);
      data[start + 8] = this.heightOffsets[index]!;
      data[start + 9] = field.dependency.min[0];
      data[start + 10] = field.dependency.min[2];
    });
    this.index.table.value.needsUpdate = true;
    this.metadataDirty = false;
  }
  private upload(): void {
    const volumes = this.active.map((index) => this.shown[index]!.volume!);
    const size: Vec3 = [
      Math.max(1, ...volumes.map((volume) => volume.size[0])),
      Math.max(
        1,
        volumes.reduce((sum, volume) => sum + volume.size[1], 0),
      ),
      Math.max(1, ...volumes.map((volume) => volume.size[2])),
    ];
    const channels = new Uint8Array(size[0] * size[1] * size[2] * 2).fill(255);
    let offset = 0;
    volumes.forEach((volume, slot) => {
      for (let y = 0; y < volume.size[1]; y++) {
        for (let z = 0; z < volume.size[2]; z++) {
          const source = skyIndex(volume.size, 0, y, z);
          const target = skyIndex(size, 0, offset + y, z) * 2;
          for (let x = 0; x < volume.size[0]; x++) {
            channels[target + x * 2] = volume.light[source + x]!;
            channels[target + x * 2 + 1] = volume.unfurnished[source + x]!;
          }
        }
      }
      for (let axis = 0; axis < 3; axis++) {
        this.minimum.value[slot * 3 + axis] = volume.min[axis]! * this.blockSize;
        this.extent.value[slot * 3 + axis] = volume.size[axis]! * this.blockSize;
      }
      this.atlasScale.value[slot * 3] = volume.size[0] / size[0];
      this.atlasScale.value[slot * 3 + 1] = volume.size[2] / size[2];
      this.atlasScale.value[slot * 3 + 2] = volume.size[1] / size[1];
      this.atlasOffset.value[slot] = offset / size[1];
      offset += volume.size[1];
    });
    this.enabled.value = this.active.length;
    this.texture.value.dispose();
    this.texture.value = volumeTexture(channels, size);
  }
  setDaylight(sky: Pick<Sky, 'lightIntensity' | 'ambientIntensity'>): void {
    this.daylight.value = sky.lightIntensity + sky.ambientIntensity;
  }
  /** Sky visibility the view draws at a point in metres: no build, so it never stalls a frame. */
  at(position: Vec3, channel: SkyChannel = 'light'): number {
    const point = position.map((value) => value / this.blockSize) as Vec3;
    const covering = this.fields
      .map((field, index) => ({ field, index, result: this.shown[index] }))
      .filter(({ field }) => containsSky(field.bounds, point));
    if (covering.length === 0) {
      return 1;
    }
    const known = covering.filter(({ result }) => result);
    for (const { index, result } of known) {
      if (this.active.includes(index) && result!.volume && containsSky(result!.volume, point)) {
        return sampleSky(result!.volume, point, channel);
      }
    }
    if (known.length === 0) {
      return this.unbuiltCap;
    }
    return Number(known.some(({ field, result }) => Math.floor(point[1]) > skyRoofAt(field, result!, point)));
  }
  inspect() {
    return this.fields.map((field, index) => {
      const volume = this.shown[index]?.volume;
      return {
        bounds: { min: [...field.bounds.min] as Vec3, max: [...field.bounds.max] as Vec3 },
        complete: this.shown[index] !== undefined,
        current: this.drawnCurrent(index),
        resident: this.active.includes(index),
        volume: volume
          ? {
              sample: (point: Vec3) => sampleSky(volume, point),
            }
          : undefined,
      };
    });
  }
  dispose(): void {
    this.texture.value.dispose();
    this.heights.value.dispose();
    this.index.table.value.dispose();
  }
  private compile(shader: Parameters<Material['onBeforeCompile']>[0]): void {
    if (!shader.fragmentShader.includes('#include <lights_fragment_end>')) {
      return;
    }
    const shaderStartedRealMs = this.onShader ? this.clock() : undefined;
    shader.uniforms.uSkyDaylight = this.daylight;
    shader.uniforms.uSkyVolume = this.texture;
    shader.uniforms.uSkyMinimum = this.minimum;
    shader.uniforms.uSkyExtent = this.extent;
    shader.uniforms.uSkyEnabled = this.enabled;
    shader.uniforms.uSkyAtlasScale = this.atlasScale;
    shader.uniforms.uSkyAtlasOffset = this.atlasOffset;
    shader.uniforms.uSkyTable = this.index.table;
    shader.uniforms.uSkySections = this.index.sections;
    shader.uniforms.uSkyHeights = this.heights;
    shader.uniforms.uSkyHeightSize = this.heightSize;
    shader.uniforms.uSkyGridOrigin = this.index.origin;
    shader.uniforms.uSkyGridSize = this.index.size;
    shader.vertexShader = replaceHook(
      shader.vertexShader,
      '#include <common>',
      `#include <common>
varying vec3 vSkyWorld;
varying vec3 vSkyNormal;
#ifdef SKY_ANCHOR
attribute vec3 ${SKY_ANCHOR_ATTRIBUTE};
#endif`,
    );
    shader.vertexShader = replaceHook(
      shader.vertexShader,
      '#include <worldpos_vertex>',
      `#include <worldpos_vertex>
vec4 skyPosition = vec4(transformed, 1.0);
#ifdef SKY_ANCHOR
skyPosition = vec4(${SKY_ANCHOR_ATTRIBUTE}, 1.0);
#endif
vec3 skyNormal = objectNormal;
#ifdef USE_BATCHING
skyPosition = batchingMatrix * skyPosition;
skyNormal = mat3(batchingMatrix) * skyNormal;
#endif
#ifdef USE_INSTANCING
skyPosition = instanceMatrix * skyPosition;
skyNormal = mat3(instanceMatrix) * skyNormal;
#endif
vSkyWorld = (modelMatrix * skyPosition).xyz;
vSkyNormal = normalize(mat3(modelMatrix) * skyNormal);`,
    );
    shader.fragmentShader = replaceHook(
      shader.fragmentShader,
      '#include <common>',
      `#include <common>
uniform float uSkyDaylight;
uniform highp sampler3D uSkyVolume;
uniform highp sampler2D uSkyTable;
uniform vec2 uSkySections;
uniform sampler2D uSkyHeights;
uniform vec2 uSkyHeightSize;
uniform vec2 uSkyGridOrigin;
uniform vec2 uSkyGridSize;
uniform vec3 uSkyMinimum[${RESIDENT_FIELDS}];
uniform vec3 uSkyExtent[${RESIDENT_FIELDS}];
uniform vec3 uSkyAtlasScale[${RESIDENT_FIELDS}];
uniform float uSkyAtlasOffset[${RESIDENT_FIELDS}];
uniform float uSkyEnabled;
varying vec3 vSkyWorld;
varying vec3 vSkyNormal;
vec4 skyTexel(int address) {
  int width = textureSize(uSkyTable, 0).x;
  return texelFetch(uSkyTable, ivec2(address % width, address / width), 0);
}
vec2 skyVisibility(out bool unbuilt) {
  unbuilt = false;
  vec3 point = vSkyWorld + normalize(vSkyNormal) * float(${this.blockSize * SKY_RECEIVER_STEP});
  vec2 gridCell = floor(point.xz / float(${this.blockSize * CHUNK})) - uSkyGridOrigin;
  if (any(lessThan(gridCell, vec2(0.0))) || any(greaterThanEqual(gridCell, uSkyGridSize))) return vec2(1.0);
  vec2 candidates = skyTexel(int(uSkySections.x) + int(gridCell.x) + int(uSkyGridSize.x) * int(gridCell.y)).xy;
  bool covered = false;
  bool known = false;
  float fallback = 0.0;
  for (int local = 0; local < ${this.index.maximum}; local++) {
    if (float(local) >= candidates.y) break;
    int reference = int(candidates.x) + local;
    int record = int(skyTexel(int(uSkySections.y) + reference / 4)[reference % 4]) * ${REGION_TEXELS};
    vec4 lower = skyTexel(record);
    vec4 upper = skyTexel(record + 1);
    if (any(lessThan(point, lower.xyz)) || any(greaterThanEqual(point, upper.xyz))) continue;
    covered = true;
    if (lower.w < 0.5) continue;
    known = true;
    vec4 heightTile = skyTexel(record + 2);
    vec2 column = floor(point.xz / float(${this.blockSize})) - heightTile.yz;
    float roof = texture2D(uSkyHeights, (column + vec2(0.5, heightTile.x + 0.5)) / uSkyHeightSize).r;
    if (floor(point.y / float(${this.blockSize})) > roof) fallback = 1.0;
    for (int i = 0; i < ${RESIDENT_FIELDS}; i++) {
      if (float(i) >= uSkyEnabled) break;
      if (abs(upper.w - float(i)) > 0.1) continue;
      vec3 sampleCell = (point - uSkyMinimum[i]) / uSkyExtent[i];
      if (any(lessThan(sampleCell, vec3(0.0))) || any(greaterThanEqual(sampleCell, vec3(1.0)))) continue;
      vec3 halfCell = vec3(${this.blockSize * 0.5}) / uSkyExtent[i];
      vec3 atlas = clamp(sampleCell, halfCell, vec3(1.0) - halfCell).xzy * uSkyAtlasScale[i];
      atlas.z += uSkyAtlasOffset[i];
      return texture(uSkyVolume, atlas).rg;
    }
  }
  unbuilt = covered && !known;
  return vec2(covered ? (known ? fallback : float(${this.unbuiltCap})) : 1.0);
}`,
    );
    shader.fragmentShader = replaceHook(
      shader.fragmentShader,
      '#include <lights_fragment_begin>',
      `bool receiverSkyUnbuilt;
vec2 receiverSky = skyVisibility(receiverSkyUnbuilt);
float receiverSkyVisibility = receiverSky.x;
float receiverSkyFade = receiverSky.y;
${this.dimmedLights()}`,
    );
    shader.fragmentShader = replaceHook(
      shader.fragmentShader,
      '#include <lights_fragment_end>',
      `irradiance *= receiverSkyVisibility;
#if defined( RE_IndirectSpecular )
radiance *= receiverSkyVisibility;
clearcoatRadiance *= receiverSkyVisibility;
#endif
#include <lights_fragment_end>`,
    );
    if (shaderStartedRealMs !== undefined) {
      this.onShader?.(shader.uniforms, this.clock() - shaderStartedRealMs);
    }
  }

  /** Three's light loop with each light's direct term dimmed by the receiver's sky visibility. */
  private dimmedLights(): string {
    let chunk = litLights();
    chunk = replaceHook(
      chunk,
      DIRECTIONAL_LIGHT_INFO_CALL,
      `$&
#if defined(USE_SHADOWMAP) && (UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS)
  vec3 nearCoord = vDirectionalShadowCoord[ i ].xyz / vDirectionalShadowCoord[ i ].w;
  bool coveredNear = all(greaterThanEqual(nearCoord.xy, vec2(0.0)))
    && all(lessThanEqual(nearCoord.xy, vec2(1.0))) && nearCoord.z <= 1.0;
  if (!coveredNear && (receiverSkyVisibility <= 0.0 || receiverSkyUnbuilt)) directLight.color *= 0.0;
#endif`,
    );
    chunk = replaceHook(
      chunk,
      SPOT_LIGHT_INFO_CALL,
      `$&
        directLight.color *= 1.0 / (1.0 + pow(uSkyDaylight * receiverSkyVisibility / float(${HALF_BRIGHTNESS}), float(${FADE_SHARPNESS})));`,
    );
    return withPointSlotTerm(
      chunk,
      `if (${POINT_SLOT} >= ${this.itemLights}) {
  directLight.color *= 1.0 / (1.0 + pow(uSkyDaylight * receiverSkyFade /float(${HALF_BRIGHTNESS}), float(${FADE_SHARPNESS})));
}`,
    );
  }
}
