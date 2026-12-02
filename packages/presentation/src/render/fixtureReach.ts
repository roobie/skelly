import type { LampReach, LampReachCache, LampReachTuning, PoweredLight } from '@skelly/engine/world';
import { Data3DTexture, NearestFilter, RedFormat, ShaderChunk, UnsignedByteType } from 'three';
import { type MaterialPatches, materialPatch, replaceHook } from './materialPatches.ts';
import { SKY_RECEIVER_STEP } from './skyAnchor.ts';

/** A play view's reach, patched into the materials; none where the session has no reach cache. */
export function installFixtureReach(
  patches: MaterialPatches,
  cache: LampReachCache | undefined,
  {
    slots,
    itemSlots,
    blockSize,
    tuning,
  }: { slots: number; itemSlots: number; blockSize: number; tuning: LampReachTuning },
): FixtureReach | undefined {
  if (!cache) {
    return undefined;
  }
  const reach = new FixtureReach(cache, slots, itemSlots, blockSize, tuning);
  patches.add(reach.patch);
  return reach;
}

const LIGHTS_FRAGMENT_BEGIN = '#include <lights_fragment_begin>';
const POINT_LIGHT_INFO_CALL = /getPointLightInfo\([^;]+\);/;

/**
 * Drops each point light where the rules' wall check says a wall stops it
 * (`packages/engine/src/core/lampReach.ts`, `LampReachCache`), so the picture and the rules share one truth for light
 * (`packages/deadvox/DESIGN.md`, "Light"). It uploads one reach grid per occupied point-light slot, and its patch
 * multiplies a slot's direct light by the grid's cell at the receiver; outside a lamp's grid the light is untouched.
 */
export class FixtureReach {
  readonly patch = materialPatch({
    compile: (shader) => this.compile(shader),
    key: () => `fixture-reach:${this.itemSlots}:${this.slots}:${this.edge}:${this.blockSize}:${this.cellMetres}`,
  });
  private readonly texture: Data3DTexture;
  private readonly data: Uint8Array;
  /** Per point-light slot: the grid's lowest corner in metres, and its layer in the texture. */
  private readonly boxes: { value: Float32Array };
  /** Per point-light slot: cells along each axis of the grid, 0 where it has none. */
  private readonly sizes: { value: Float32Array };
  private readonly grid: { value: Data3DTexture };
  /** Texture layer groups: each lamp keeps its layer while it holds a slot, so a lamp's upload is not redone. */
  private readonly layers: { lamp: string; reach: LampReach | undefined }[];
  /** Cells along every axis of the texture: the largest grid content allows. */
  private readonly edge: number;
  private readonly cellMetres: number;

  private readonly cache: LampReachCache;
  private readonly slots: number;
  /** Item lamp slots, which come before the fixtures in shader order and are walled by their own shadows. */
  private readonly itemSlots: number;
  private readonly blockSize: number;

  // biome-ignore lint/complexity/useMaxParams: The pool's slot partition rides with the grid's own sizes.
  constructor(cache: LampReachCache, slots: number, itemSlots: number, blockSize: number, tuning: LampReachTuning) {
    this.cache = cache;
    this.slots = slots;
    this.itemSlots = itemSlots;
    this.blockSize = blockSize;
    this.cellMetres = tuning.cellBlocks * blockSize;
    this.edge = 2 * Math.ceil(tuning.rangeMetres / this.cellMetres) + 1;
    this.data = new Uint8Array(this.edge * this.edge * this.edge * slots).fill(255);
    this.texture = new Data3DTexture(this.data, this.edge, this.edge, this.edge * slots);
    this.texture.format = RedFormat;
    this.texture.type = UnsignedByteType;
    this.texture.minFilter = NearestFilter;
    this.texture.magFilter = NearestFilter;
    this.texture.unpackAlignment = 1;
    this.texture.needsUpdate = true;
    this.grid = { value: this.texture };
    this.boxes = { value: new Float32Array(slots * 4) };
    this.sizes = { value: new Float32Array(slots) };
    this.layers = Array.from({ length: slots }, () => ({ lamp: '', reach: undefined }));
  }

  /** Each lamp keeps the layer it had; a new lamp takes one no current lamp holds. */
  private assignLayers(lamps: readonly (PoweredLight | undefined)[]): (number | undefined)[] {
    const keys = lamps.map((lamp) => lamp?.pos.join(','));
    const layers = keys.map((key) => (key === undefined ? undefined : this.layers.findIndex((l) => l.lamp === key)));
    const free = this.layers.map((_, index) => index).filter((index) => !layers.includes(index));
    return layers.map((layer) => (layer === undefined || layer >= 0 ? layer : free.shift()));
  }

  private upload(layer: number, reach: LampReach): void {
    const { edge } = this;
    const { size, cells } = reach;
    for (let y = 0; y < size; y++) {
      for (let z = 0; z < size; z++) {
        const source = size * (z + size * y);
        const target = edge * (z + edge * (layer * edge + y));
        for (let x = 0; x < size; x++) {
          this.data[target + x] = cells[source + x]! * 255;
        }
      }
    }
    this.texture.needsUpdate = true;
  }

  /**
   * Takes up the sources in shader-slot order (`LightPool.reachSlots`). A lamp whose grid a block edit
   * touched is rebuilt here, one per call so a burst of edits spreads over frames; until then its last grid draws.
   */
  update(fixtures: readonly (PoweredLight | undefined)[]): void {
    const layers = this.assignLayers(fixtures);
    let rebuilt = false;
    fixtures.forEach((lamp, slot) => {
      const layer = layers[slot];
      if (!lamp || layer === undefined) {
        this.sizes.value[slot] = 0;
        return;
      }
      const state = this.layers[layer]!;
      if (state.lamp !== lamp.pos.join(',')) {
        state.reach = undefined;
      }
      const stale = !this.cache.isCurrent(lamp);
      const reach = this.cache.reachOf(lamp, !rebuilt);
      rebuilt ||= stale;
      state.lamp = lamp.pos.join(',');
      if (reach && reach !== state.reach) {
        this.upload(layer, reach);
      }
      state.reach = reach;
      this.sizes.value[slot] = reach?.size ?? 0;
      if (reach) {
        for (let axis = 0; axis < 3; axis++) {
          this.boxes.value[slot * 4 + axis] = reach.origin[axis]! * this.cellMetres;
        }
        this.boxes.value[slot * 4 + 3] = layer;
      }
    });
  }

  dispose(): void {
    this.texture.dispose();
  }

  private compile(shader: { uniforms: Record<string, unknown>; fragmentShader: string }): void {
    if (!(shader.fragmentShader.includes(LIGHTS_FRAGMENT_BEGIN) || POINT_LIGHT_INFO_CALL.test(shader.fragmentShader))) {
      return;
    }
    shader.uniforms.uReachGrid = this.grid;
    shader.uniforms.uReachBox = this.boxes;
    shader.uniforms.uReachSize = this.sizes;
    const offset = `float(${this.blockSize * SKY_RECEIVER_STEP})`;
    const dropped = (chunk: string) =>
      replaceHook(
        chunk,
        POINT_LIGHT_INFO_CALL,
        `$&
        directLight.color *= fixtureReach(UNROLLED_LOOP_INDEX, transpose(mat3(viewMatrix)) * (geometryPosition + geometryNormal * ${offset}) + cameraPosition);`,
      );
    shader.fragmentShader = replaceHook(
      shader.fragmentShader,
      '#include <common>',
      `#include <common>
uniform highp sampler3D uReachGrid;
uniform vec4 uReachBox[${this.slots}];
uniform float uReachSize[${this.slots}];
float fixtureReach(int slot, vec3 point) {
  float size = uReachSize[slot];
  if (size < 0.5) return 1.0;
  vec4 box = uReachBox[slot];
  vec3 cell = floor((point - box.xyz) / float(${this.cellMetres}));
  if (any(lessThan(cell, vec3(0.0))) || any(greaterThanEqual(cell, vec3(size)))) return 1.0;
  return texelFetch(uReachGrid, ivec3(int(cell.x), int(cell.z), int(box.w) * ${this.edge} + int(cell.y)), 0).r;
}`,
    );
    shader.fragmentShader = shader.fragmentShader.includes(LIGHTS_FRAGMENT_BEGIN)
      ? replaceHook(shader.fragmentShader, LIGHTS_FRAGMENT_BEGIN, dropped(ShaderChunk.lights_fragment_begin))
      : dropped(shader.fragmentShader);
  }
}
