// Shadows from the sun, flashlight and item lamps, on three.js's own shadow maps.
//
// The sun's map is one orthographic camera that follows the player and covers `distance` metres
// each way (CSM would need its own material patch, which fights the chunk material's, so cascades
// are not used). Its centre snaps to the map's texel grid in light space so shadow edges don't
// shimmer as the player walks. Only the shadow casters inside that box are drawn into it.
//
// Culling chunks to the camera would drop the ones behind you that shade what is in front. So this
// takes over `renderer.shadowMap.render`: it picks the casters itself (chunks.ts
// `selectShadowCasters`, and the crowd figures through mobActors.ts `selectShadowCasters`, whose
// bone-placed instances no frustum can cull) and draws one map per light through it; the chunk batch
// draws each pass's own set (chunkBatch.ts), so the main pass keeps the camera's chunks. A light's `castShadow` stays true while its setting is on, so the hour
// doesn't change shader programs. The sun's shadow is full whenever its light shines, the moon's
// light at night included (core/sky.ts `sunShadowStrength` says why); with the light out it sets
// `shadow.intensity` to 0 and stops redrawing its map (but a casting light with no map yet always gets
// one allocated by three's pass, `needsMap`). The flashlight's beams likewise keep `castShadow` with
// the setting whether on or off (flashlight.ts, `shadowsAllowed`), and a beam's map is drawn only
// while it is bright enough to show (`beamMapDue`); otherwise its `shadow.intensity` is 0, so the
// map it stopped refreshing shades nothing.
//
// The sun's map needs both chunk face orientations. Front faces stop PCF taps reaching behind a
// joined solid at interior corners (#562). Back faces still block a buried room when the solid's
// sun-facing entry surface lies outside the bounded map. `sunShadowBias` offsets lookups past the
// PCF disk so a lit face never compares against its own depth. The flashlight keeps the back faces: its light
// sits with the viewer, so a face it can't reach is one the viewer can't see, and its perspective
// texels grow with distance past what a fixed normal offset could clear.
//
// The held scene (hands.ts) shares the sun map drawn by the world pass; drawing maps again for it would add
// another per-frame shadow pass. Its item point-light copies also share the world's maps. The player's world
// figure is on its own layer (shadowFlags.ts): held-source passes exclude their holder, dropped lamps include them.

import { SHADOW_DISTANCE_RANGE, type ShadowState, type SunShadowTuning } from '@skelly/engine/look';
import type { Vec3 } from '@skelly/engine/world';
import {
  BackSide,
  type Box3,
  type Camera,
  CubeDepthTexture,
  DepthFormat,
  type DirectionalLight,
  DoubleSide,
  type Frustum,
  GreaterEqualCompare,
  LessEqualCompare,
  type Light,
  LinearFilter,
  type Material,
  Mesh,
  type Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  type PointLight,
  type Scene,
  type Side,
  type SpotLight,
  UnsignedIntType,
  Vector3,
  WebGLCubeRenderTarget,
  type WebGLRenderer,
} from 'three';
import type { ChunkMeshes } from './chunks.ts';
import { FlatShadowCasters } from './flatShadowCasters.ts';
import { ItemShadowCache } from './itemShadowCache.ts';
import { SUN_CASTER_CLASSES, type SunCasterClass, shadowCasterClass } from './shadowCasterClasses.ts';
import { OPTIC_BODY_LAYER, PLAYER_FIGURE_LAYER, PLAYER_SELF_MASK_LAYER, SHADOW_CROWD_LAYER } from './shadowFlags.ts';
import { ShadowFrameAccumulator, type ShadowFrameTimes } from './shadowFrameTimes.ts';

/** Side of the sun's shadow map in texels: 2048² is 16 MB of depth, which Iris Xe copes with. */
export const SUN_MAP_SIZE = 2048;
/** The sun's box reaches this many shadow distances towards the sun (tall things off to its side still cast) and away from it. */
const BOX_TOWARDS_SUN = 2;
const BOX_AWAY_FROM_SUN = 1.5;
// Wider PCF footprint hides texel crawl as the sun rotates without changing sampling cost.
const SUN_SHADOW_RADIUS = 4;

export const sunShadowTexelSize = (distance: number, mapSize = SUN_MAP_SIZE): number => (2 * distance) / mapSize;

export interface ShadowBias {
  /** Added to the depth, as a fraction of the box's depth span; negative pulls the occluder away from the receiver. */
  bias: number;
  normalBias: number;
}

/**
 * Biases for the sun's map at `distance` metres: a texel of depth, and along the surface normal the PCF
 * disk's reach, its radius plus the texel the hardware compare blends in. The map holds the faces that face
 * the sun (see the header), so a lit face is in it; a shorter offset lets the disk's sunward taps find that
 * face in front of the lookup and speckle it. Both scale with the texel size, so they stay a similar share of
 * a 0.5 m block at any distance.
 */
export const sunShadowBias = (distance: number, mapSize = SUN_MAP_SIZE): ShadowBias => {
  const texel = sunShadowTexelSize(distance, mapSize);
  const span = (BOX_TOWARDS_SUN + BOX_AWAY_FROM_SUN) * distance;
  return { bias: -texel / span, normalBias: (SUN_SHADOW_RADIUS + 1) * texel };
};

const right = new Vector3();
const up = new Vector3();

/**
 * `center` moved to the nearest point on the grid of `texel`-sized cells in the plane the sun's camera
 * looks across (`toSun` is the unit vector towards the sun). The camera looks along −`toSun` with +y
 * up, as three.js's `lookAt` builds it. Distance along the light is left alone. Writes to and returns `out`.
 */
export const snapToTexels = (center: Vector3, toSun: Vector3, texel: number, out = new Vector3()): Vector3 => {
  right.set(0, 1, 0).cross(toSun).normalize();
  up.copy(toSun).cross(right);
  const x = center.dot(right);
  const y = center.dot(up);
  return out
    .copy(center)
    .addScaledVector(right, Math.round(x / texel) * texel - x)
    .addScaledVector(up, Math.round(y / texel) * texel - y);
};

/** Whether the sun's map must be drawn this frame: what it shows changed, or the idle refresh has come round. */
export const sunMapDue = (changed: boolean, framesSinceDraw: number, idleFrames: number): boolean =>
  changed || framesSinceDraw >= idleFrames;

const deltaAtLeast = (deltaSquared: number, thresholdSquared: number): SunShadowDelta => ({
  deltaSquared,
  thresholdSquared,
  changed: deltaSquared >= thresholdSquared,
});

const deltaAbove = (deltaSquared: number, thresholdSquared: number): SunShadowDelta => ({
  deltaSquared,
  thresholdSquared,
  changed: deltaSquared > thresholdSquared,
});

/** What one `Shadows.update` read: every condition judged on its own, not only the first that held. */
export interface SunShadowDecision {
  readonly enabled: boolean;
  readonly strength: number;
  readonly due: boolean;
  readonly mapMissing: boolean;
  readonly stale: boolean;
  readonly mesh: {
    readonly version: number;
    readonly drawnVersion: number;
    readonly changed: boolean;
    readonly framesWaiting: number;
    readonly frames: number;
    readonly due: boolean;
  };
  readonly idle: { readonly framesSinceDraw: number; readonly frames: number; readonly due: boolean };
  readonly center: Readonly<Vec3>;
  readonly toSun: Readonly<Vec3>;
  /** Absent with the sun's shadows off or its light out, when the map's box is not placed. */
  readonly box?: {
    readonly snapped: Readonly<Vec3>;
    readonly position: SunShadowDelta;
    readonly direction: SunShadowDelta;
  };
}

export interface SunShadowDelta {
  readonly deltaSquared: number;
  readonly thresholdSquared: number;
  readonly changed: boolean;
}

export interface SunShadowDraw {
  /** An allocation gives a light without a map an empty one; a refresh draws its casters. */
  readonly kind: 'allocation' | 'refresh';
  readonly mapMissing: boolean;
  /** Full shadow renderer call, including culling and submission; present only with a debug observer. */
  readonly cpuRealMs: number;
  /** Independent diagnostic redraws, not additive shares of the real draw's cost. */
  readonly scratchCpuRealMs?: Readonly<Partial<Record<SunCasterClass, number>>>;
}

/** Debug listener to the sun map's redraw decisions and draws. */
export interface SunShadowObserver {
  /** Opt-in: scratch redraws add cost to every debug frame with a sun refresh. */
  readonly measureScratch?: boolean;
  decided: (decision: SunShadowDecision) => void;
  drew: (draw: SunShadowDraw) => void;
}

/** Candela below which a beam is too faint (off, or full daylight) to be worth a shadow map; about 1.4% of the night intensity. */
const MIN_BEAM_SHADOW_INTENSITY = 0.07;

/** Whether a casting beam's map is drawn this frame: it is on and bright enough to show. */
export const beamMapDue = (intensity: number): boolean => intensity > MIN_BEAM_SHADOW_INTENSITY;

/** Casters for a light with a frustum: the boxes that meet it. */
export const inFrustum =
  (frustum: Frustum) =>
  (box: Box3): boolean =>
    frustum.intersectsBox(box);

/** Casters for a light with a range: the boxes within `radius` metres of it. */
export const withinRange =
  (at: Vector3, radius: number) =>
  (box: Box3): boolean =>
    box.distanceToPoint(at) <= radius;

/** Caster filter that picks nothing. */
const noBoxes = (): boolean => false;

/**
 * Whether `light` casts but has no shadow map yet. three.js allocates the map (a depth texture with a compare
 * function, which `sampler2DShadow` needs) only inside its own `shadowMap.render`, so every such light must go
 * through it before the main pass, whether or not we want its map redrawn this frame.
 */
export const needsMap = (light: { castShadow: boolean; shadow: { map: unknown } }): boolean =>
  light.castShadow && light.shadow.map === null;

type DrawMaps = (lights: Light[], scene: Scene, camera: Camera) => void;

/** A renderer whose instanced casters must be picked per light, as ChunkMeshes picks its boxes: the
 * crowd figures (render/mobActors.ts), whose bone-placed instances no frustum can cull. One slot per
 * light that casts within a renderer frame (the sun plus every torch), because three uploads a
 * geometry's attributes only once per renderer frame — passes sharing one selection would all draw
 * whichever rows reached the GPU first. */
export interface CrowdCasters {
  reserveShadowSlots: (slots: number) => void;
  shadowInputs: (casts: (box: Box3) => boolean, excludeLiveMobs?: boolean) => readonly unknown[];
  selectShadowCasters: (slot: number, casts: (box: Box3) => boolean, excludeLiveMobs?: boolean) => void;
}

export class Shadows {
  private readonly scene: Scene;
  private readonly renderer: WebGLRenderer;
  private readonly light: DirectionalLight;
  /** Holds the sun and its target, so moving it moves the shadow box without changing the light's direction. */
  private readonly rig: Object3D;
  private readonly meshes: ChunkMeshes;
  private readonly redraw: SunShadowTuning['redraw'];
  observer?: SunShadowObserver;
  private crowds: readonly CrowdCasters[] = [];
  private state: ShadowState = { sun: false, torch: false, distance: SHADOW_DISTANCE_RANGE.min };
  private torches: readonly SpotLight[] = [];
  private items: readonly PointLight[] = [];
  private itemBodies: () => readonly ({ visible: boolean } | undefined)[] = () => [];
  private itemVisible: () => readonly boolean[] = () => [];
  private itemWasVisible: boolean[] = [];
  private readonly itemView = new PerspectiveCamera();
  private readonly flatCasters: FlatShadowCasters;
  private readonly itemCache = new ItemShadowCache((mesh) => this.flatCasters.index.sphereOf(mesh));
  /** The last frame's item-lamp pass, for the debug readout: which slots redrew, whether the caster set changed,
   * and at what CPU cost. */
  readonly itemStats = { cpuRealMs: 0, faces: 0, active: 0, culled: 0, rebuilt: false, redraws: [] as number[] };
  private readonly frameSums = new ShadowFrameAccumulator();
  /** Whether each draw's shadow passes are timed, which costs two clock reads a frame; the play recorder turns it on. */
  measurePassCosts = false;
  /** What the flashlight's pass looks through: layer 0 plus the shadow crowd, so the player's figure
   * (layer 1) is left out while the selected crowd figures still cast. */
  private readonly torchView = new PerspectiveCamera();
  private strength = 0;
  private sunDue = false;
  private stale = true;
  private sinceDraw = 0;
  private meshFramesWaiting = 0;
  private readonly drawnAt = new Vector3();
  private readonly drawnToSun = new Vector3();
  private drawnVersion = -1;
  private readonly toSun = new Vector3();
  private readonly snapped = new Vector3();
  private sunCasters = 0;
  private torchCasters = 0;
  private smallSunMapValue = false;

  /** `sun` is the scene's directional light and the group holding it and its target (engine.ts). */
  constructor(
    renderer: WebGLRenderer,
    scene: Scene,
    sun: { light: DirectionalLight; rig: Object3D; redraw: SunShadowTuning['redraw'] },
    meshes: ChunkMeshes,
  ) {
    const { light, rig, redraw } = sun;
    this.scene = scene;
    this.renderer = renderer;
    this.light = light;
    this.rig = rig;
    this.redraw = redraw;
    this.meshes = meshes;
    this.flatCasters = new FlatShadowCasters(scene);
    this.itemView.layers.enable(SHADOW_CROWD_LAYER);
    this.itemView.layers.enable(OPTIC_BODY_LAYER);
    // Enabled for good: programs only contain shadow code while a light casts, and toggling this at
    // runtime would not rebuild them. With nothing casting (the benchmark) it changes nothing.
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    light.shadow.mapSize.set(SUN_MAP_SIZE, SUN_MAP_SIZE);
    light.shadow.radius = SUN_SHADOW_RADIUS;
    this.configureSun();
    const { shadowMap } = renderer;
    const draw: DrawMaps = shadowMap.render.bind(shadowMap);
    shadowMap.render = (_lights, drawnScene, camera) => this.drawMaps(draw, drawnScene, camera, this.observer);
    this.torchView.layers.enable(SHADOW_CROWD_LAYER);
  }

  /** The shadow passes' cost since the last `update`, which every frame makes before it draws. */
  get shadowFrame(): ShadowFrameTimes {
    return this.frameSums.times;
  }

  get sunOn(): boolean {
    return this.state.sun;
  }

  get torchOn(): boolean {
    return this.state.torch;
  }

  get smallSunMap(): boolean {
    return this.smallSunMapValue;
  }

  setSmallSunMap(on: boolean): void {
    if (on === this.smallSunMapValue) {
      return;
    }
    this.smallSunMapValue = on;
    const size = on ? SUN_MAP_SIZE / 2 : SUN_MAP_SIZE;
    this.light.shadow.map?.dispose();
    this.light.shadow.map = null;
    this.light.shadow.mapSize.set(size, size);
    this.configureSun();
  }

  get distance(): number {
    return this.state.distance;
  }

  get settings(): ShadowState {
    return { ...this.state };
  }

  /** How strong the sun's shadows were last frame, in [0, 1] (0 with its light out). */
  get sunStrength(): number {
    return this.strength;
  }

  /** Chunk meshes that cast into the sun's and the flashlight's map in the last pass drawn. */
  get casters(): { sun: number; torch: number } {
    return { sun: this.sunCasters, torch: this.torchCasters };
  }

  attachTorches(lights: readonly SpotLight[]): void {
    this.torches = lights;
    this.reserveCrowdSlots();
  }

  attachItems(
    lights: readonly PointLight[],
    bodies: () => readonly ({ visible: boolean } | undefined)[],
    tuning: { faceSize: number; bias: number; normalBiasMetres: number; radius: number; nearMetres: number },
    visible: () => readonly boolean[] = () => [],
  ): void {
    this.items = lights;
    this.itemBodies = bodies;
    this.itemVisible = visible;
    this.itemWasVisible = lights.map(() => false);
    for (const light of lights) {
      light.castShadow = true;
      light.shadow.mapSize.set(tuning.faceSize, tuning.faceSize);
      light.shadow.bias = tuning.bias;
      light.shadow.normalBias = tuning.normalBiasMetres;
      light.shadow.radius = tuning.radius;
      light.shadow.camera.near = tuning.nearMetres;
      if (!light.shadow.map) {
        // An inactive casting slot still binds samplerCubeShadow. Allocate the right texture, without a draw;
        // its contents remain unused until the first visible pass refreshes all faces.
        const map = new WebGLCubeRenderTarget(tuning.faceSize);
        const depth = new CubeDepthTexture(tuning.faceSize, UnsignedIntType);
        depth.format = DepthFormat;
        depth.compareFunction = this.renderer.capabilities?.reversedDepthBuffer
          ? GreaterEqualCompare
          : LessEqualCompare;
        depth.minFilter = LinearFilter;
        depth.magFilter = LinearFilter;
        // Three uses CubeDepthTexture here; its render-target declaration still accepts only 2D depth images.
        map.depthTexture = depth as unknown as NonNullable<typeof map.depthTexture>;
        light.shadow.map = map;
        this.renderer.initRenderTarget?.(map);
      }
    }
    this.reserveCrowdSlots();
  }

  /** Adds a crowd whose figures the passes pick per light (see CrowdCasters); call before the first render. */
  attachCrowd(crowd: CrowdCasters): void {
    this.crowds = [...this.crowds, crowd];
    this.reserveCrowdSlots();
  }

  /** Every caster selection needs its own upload slot for the renderer frame. */
  private reserveCrowdSlots(): void {
    for (const crowd of this.crowds) {
      crowd.reserveShadowSlots(1 + this.torches.length + this.items.length);
    }
  }

  /** Takes a whole state, as read from the defaults or the URL. Turning a light's shadows on or off rebuilds the programs once. */
  restore(state: ShadowState): void {
    this.state = { ...state };
    this.configureSun();
  }

  setSun(on: boolean): void {
    this.restore({ ...this.state, sun: on });
  }

  setTorch(on: boolean): void {
    this.restore({ ...this.state, torch: on });
  }

  setDistance(metres: number): void {
    this.restore({ ...this.state, distance: metres });
  }

  /**
   * Sets the sun's shadows to `strength` (core/sky.ts `sunShadowStrength`), puts its box on the player
   * and decides whether the map is redrawn this frame. Call after `applySky` and before rendering.
   * Mesh arrivals share a bounded window so consecutive chunks from one break can draw together.
   * Other triggers can refresh the map earlier, including the idle refresh for moving figures.
   */
  update(strength: number, center: Vector3): void {
    const { light, rig, meshes } = this;
    this.frameSums.reset();
    this.strength = strength;
    light.shadow.intensity = strength;
    if (!(this.state.sun && strength > 0)) {
      this.sunDue = false;
      this.reportDecision(center);
      this.stale = true;
      return;
    }
    this.toSun.copy(light.position).normalize();
    const texel = sunShadowTexelSize(this.state.distance, light.shadow.mapSize.x);
    snapToTexels(center, this.toSun, texel, this.snapped);
    rig.position.copy(this.snapped);
    rig.updateMatrixWorld(true);
    // The grid turns with the sun, so a still box drifts by a sliver each frame of a turn too small to count;
    // the box only moves what the map holds once it steps a texel across the light.
    const position = deltaAtLeast(
      this.snapped.distanceToSquared(this.drawnAt),
      (texel * this.redraw.positionTexels) ** 2,
    );
    const direction = deltaAbove(this.toSun.distanceToSquared(this.drawnToSun), this.redraw.directionChordSquared);
    this.meshFramesWaiting = meshes.version === this.drawnVersion ? 0 : this.meshFramesWaiting + 1;
    const changed =
      this.stale || position.changed || direction.changed || this.meshFramesWaiting >= this.redraw.meshFrames;
    this.sinceDraw += 1;
    this.sunDue = sunMapDue(changed, this.sinceDraw, this.redraw.idleFrames);
    this.reportDecision(center, { position, direction });
  }

  private reportDecision(center: Vector3, deltas?: { position: SunShadowDelta; direction: SunShadowDelta }): void {
    if (!this.observer) {
      return;
    }
    const { light, meshes, redraw, sinceDraw } = this;
    this.observer.decided({
      enabled: this.state.sun,
      strength: this.strength,
      due: this.sunDue,
      mapMissing: light.shadow.map === null,
      stale: this.stale,
      mesh: {
        version: meshes.version,
        drawnVersion: this.drawnVersion,
        changed: meshes.version !== this.drawnVersion,
        framesWaiting: this.meshFramesWaiting,
        frames: redraw.meshFrames,
        due: this.meshFramesWaiting >= redraw.meshFrames,
      },
      idle: {
        framesSinceDraw: sinceDraw,
        frames: redraw.idleFrames,
        due: sunMapDue(false, sinceDraw, redraw.idleFrames),
      },
      center: center.toArray(),
      toSun: light.position.clone().normalize().toArray(),
      ...(deltas ? { box: { snapped: this.snapped.toArray(), ...deltas } } : {}),
    });
  }

  warmUp(
    mood: { warmUp: (scenes: readonly { scene: Scene; camera: Camera }[]) => Promise<unknown> },
    targets: readonly { scene: Scene; camera: Camera }[],
  ): Promise<unknown> {
    // Compile for the casting state the beams will draw in, which may precede the flashlight's first update.
    for (const torch of this.torches) {
      torch.castShadow = this.state.torch;
    }
    return mood.warmUp(targets);
  }

  warmUpCasters(compile: (scene: Scene, camera: Camera, point: boolean) => Promise<unknown>): Promise<unknown> {
    const compiling: Promise<unknown>[] = [];
    this.drawMaps(
      (lights, scene, camera) => {
        compiling.push(
          compile(
            scene,
            camera,
            lights.some((light) => 'isPointLight' in light),
          ),
        );
      },
      this.scene,
      this.torchView,
    );
    this.stale = true;
    this.sunDue = true;
    return Promise.all(compiling);
  }

  /** Sets the sun's box, biases and cast flag from the state, and marks its map stale. */
  private configureSun(): void {
    const { light } = this;
    const { distance, sun } = this.state;
    const { camera } = light.shadow;
    camera.left = -distance;
    camera.right = distance;
    camera.top = distance;
    camera.bottom = -distance;
    // Negative near: the camera sits a metre from the box's centre, with the box reaching behind it towards the sun.
    camera.near = -BOX_TOWARDS_SUN * distance;
    camera.far = BOX_AWAY_FROM_SUN * distance;
    camera.updateProjectionMatrix();
    Object.assign(light.shadow, sunShadowBias(distance, light.shadow.mapSize.x));
    light.castShadow = sun;
    this.stale = true;
  }

  /** Picks one light's casters into `slot`'s selection: the chunk boxes and every attached crowd's
   * figures. Returns the chunk count. */
  private selectCasters(slot: number, casts: (box: Box3) => boolean, side: Side, excludeLiveMobs = false): number {
    const chunks = this.meshes.selectShadowCasters(casts, side);
    for (const crowd of this.crowds) {
      crowd.selectShadowCasters(slot, casts, excludeLiveMobs);
    }
    return chunks;
  }

  /** `observer` hears the sun's draws; a compile-only `draw` passes none. */
  private drawMaps(draw: DrawMaps, scene: Scene, camera: Camera, observer?: SunShadowObserver): void {
    // The held scene samples the world's existing sun map; its render must not draw shadow maps again.
    if (scene !== this.scene) {
      return;
    }
    if (!this.measurePassCosts) {
      this.drawSceneMaps(draw, scene, camera, observer);
      return;
    }
    const started = performance.now();
    try {
      this.drawSceneMaps(draw, scene, camera, observer);
    } finally {
      this.frameSums.addMaps(performance.now() - started);
    }
  }

  private drawSceneMaps(draw: DrawMaps, scene: Scene, camera: Camera, observer?: SunShadowObserver): void {
    const { light, torches, meshes, flatCasters } = this;
    if (
      this.sunDue ||
      needsMap(light) ||
      this.items.some((item, index) => item.intensity > 0 && this.itemVisible()[index] !== false)
    ) {
      flatCasters.scan();
    }
    const sunDraw = (kind: SunShadowDraw['kind']): void => {
      const mapMissing = light.shadow.map === null;
      const { mask } = camera.layers;
      camera.layers.enable(PLAYER_FIGURE_LAYER);
      camera.layers.enable(PLAYER_SELF_MASK_LAYER);
      camera.layers.enable(OPTIC_BODY_LAYER);
      camera.layers.enable(SHADOW_CROWD_LAYER);
      try {
        let cpuRealMs = 0;
        flatCasters.withScene(kind === 'refresh' ? flatCasters.casters : [], (casterScene) => {
          const started = observer ? performance.now() : undefined;
          draw([light], casterScene, camera);
          if (observer) {
            cpuRealMs = performance.now() - started!;
          }
        });
        if (observer) {
          observer.drew({
            kind,
            mapMissing,
            cpuRealMs,
            ...(kind === 'refresh' && observer.measureScratch
              ? { scratchCpuRealMs: this.drawSunScratch(draw, camera) }
              : {}),
          });
        }
      } finally {
        camera.layers.mask = mask;
      }
    };
    if (!this.sunDue && needsMap(light)) {
      // A casting light whose map three.js hasn't allocated yet (its light out, or sun shadows just switched on):
      // its programs would bind three's placeholder, which GL rejects against a sampler2DShadow in the
      // `sampler2DShadow[]` uniform path (WebGLUniforms.js setValueT1Array). Let three's own pass allocate and
      // clear it, with no casters, so it reads as fully lit; `stale` stays set so the first real draw follows.
      this.sunCasters = this.selectCasters(0, noBoxes, DoubleSide);
      sunDraw('allocation');
    }
    if (this.sunDue) {
      light.shadow.updateMatrices(light);
      this.sunCasters = this.selectCasters(0, inFrustum(light.shadow.getFrustum()), DoubleSide);
      sunDraw('refresh');
      this.drawnAt.copy(this.snapped);
      this.drawnToSun.copy(this.toSun);
      this.drawnVersion = meshes.version;
      this.meshFramesWaiting = 0;
      this.stale = false;
      this.sinceDraw = 0;
      this.sunDue = false;
    }
    this.torchCasters = 0;
    for (const [index, torch] of torches.entries()) {
      const slot = index + 1; // slot 0 is the sun's
      const due = torch.castShadow && beamMapDue(torch.intensity);
      // A faint beam still lights receivers, which sample its map; a map it no longer refreshes would cast
      // stale shadows, so it shades nothing until it is redrawn. three.js reads this after this pass.
      torch.shadow.intensity = due ? 1 : 0;
      if (due) {
        this.torchCasters += this.selectCasters(slot, withinRange(torch.position, torch.distance), BackSide);
        draw([torch], scene, this.torchView);
      } else if (needsMap(torch)) {
        // An off beam still casts, so its programs sample a map; allocate it empty, as for the sun above.
        this.selectCasters(slot, noBoxes, BackSide);
        draw([torch], scene, this.torchView);
      }
    }
    this.drawItems(draw);
    if (this.measurePassCosts && this.items.length > 0) {
      this.frameSums.addItems(this.itemStats);
    }
  }

  /** Debug-only replicas pay three's full per-class cost without clearing the real sun map. */
  private drawSunScratch(draw: DrawMaps, camera: Camera): Partial<Record<SunCasterClass, number>> {
    const scratch = this.light.clone();
    scratch.shadow.autoUpdate = true;
    const groups = new Map<SunCasterClass, typeof this.flatCasters.casters>();
    for (const kind of Object.keys(SUN_CASTER_CLASSES) as SunCasterClass[]) {
      groups.set(kind, []);
    }
    for (const caster of this.flatCasters.casters) {
      const kind = caster === this.meshes.batch ? 'chunks' : shadowCasterClass(caster);
      groups.get(kind)!.push(caster);
    }
    const times: Partial<Record<SunCasterClass, number>> = {};
    try {
      // Keep one-time target allocation out of the first category's sample.
      this.flatCasters.withScene([], (scene) => draw([scratch], scene, camera));
      for (const [kind, casters] of groups) {
        this.flatCasters.withScene(casters, (scene) => {
          const started = performance.now();
          draw([scratch], scene, camera);
          times[kind] = performance.now() - started;
        });
      }
    } finally {
      scratch.dispose();
    }
    return times;
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: One synchronous scope restores the scene graph, source visibility and shared material sides together.
  private drawItems(draw: DrawMaps): void {
    const { meshes, torches } = this;
    if (this.items.length === 0) {
      return;
    }
    const started = performance.now();
    const stats = this.itemStats;
    stats.faces = 0;
    stats.active = 0;
    stats.culled = 0;
    stats.rebuilt = false;
    stats.redraws = this.items.map(() => 0);
    const activeSlots = this.items.map((item, index) => item.intensity > 0 && this.itemVisible()[index] !== false);
    // Hidden and dark lamps need no caster scan, which visits every object in the scene.
    let work = false;
    for (const [index, item] of this.items.entries()) {
      const active = activeSlots[index]!;
      item.shadow.intensity = active ? 1 : 0;
      stats.active += item.intensity > 0 || this.itemVisible()[index] === false ? 1 : 0;
      stats.culled += this.itemVisible()[index] === false ? 1 : 0;
      if (!active) {
        this.itemWasVisible[index] = false;
      }
      work ||= active;
    }
    if (!work) {
      stats.cpuRealMs = performance.now() - started;
      return;
    }
    const bodies = this.itemBodies();
    const { index: casterIndex } = this.flatCasters;
    stats.rebuilt = this.flatCasters.updateIndex();
    const reached = this.items.map((item, index) => (activeSlots[index] ? casterIndex.query(item) : []));
    // A remote lamp can illuminate receivers behind a thin door, unlike a viewer-mounted beam.
    // Capture entry faces for every blocker, including model materials, not only terrain.
    const sides = new Map<Material, Side | null>();
    for (const caster of reached.flat()) {
      for (const material of Array.isArray(caster.material) ? caster.material : [caster.material]) {
        if (!sides.has(material)) {
          sides.set(material, material.shadowSide);
        }
        material.shadowSide = DoubleSide;
      }
    }
    try {
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: The shared flat scope must enclose source visibility and cache decisions for every lamp.
      this.flatCasters.withScene(reached.flat(), (casterScene) => {
        for (const [index, item] of this.items.entries()) {
          const active = activeSlots[index]!;
          const cold = needsMap(item) || !this.itemWasVisible[index];
          if (!active) {
            continue;
          }
          const slot = 1 + torches.length + index;
          this.selectCasters(slot, active ? withinRange(item.position, item.distance) : noBoxes, DoubleSide, true);
          // A dropped source must shadow the player; a held source excludes its holder, as the beam does.
          this.itemView.layers.set(0);
          this.itemView.layers.enable(SHADOW_CROWD_LAYER);
          this.itemView.layers.enable(OPTIC_BODY_LAYER);
          if (!item.userData.carried) {
            this.itemView.layers.enable(PLAYER_FIGURE_LAYER);
            this.itemView.layers.enable(PLAYER_SELF_MASK_LAYER);
          }
          // The lamp's own opaque model must not enclose its emitter. Other lamps remain blockers.
          const body = bodies[index];
          const visible = body?.visible;
          if (body) {
            body.visible = false;
          }
          try {
            casterScene.children = this.flatCasters.visible(reached[index]!);
            const casts = withinRange(item.position, item.distance);
            const changed = this.itemCache.changed(
              index,
              item,
              casterScene.children.filter(
                (caster): caster is Mesh =>
                  caster instanceof Mesh &&
                  caster !== meshes.batch &&
                  caster.layers.test(this.itemView.layers) &&
                  !caster.layers.isEnabled(SHADOW_CROWD_LAYER),
              ),
              [...meshes.shadowInputs(casts), ...this.crowds.flatMap((crowd) => crowd.shadowInputs(casts, true))],
            );
            item.shadow.autoUpdate = false;
            item.shadow.needsUpdate = cold || changed;
            if (!(cold || item.shadow.autoUpdate || item.shadow.needsUpdate)) {
              continue;
            }
            draw([item], casterScene, this.itemView);
            this.itemWasVisible[index] = true;
            stats.redraws[index] = 1;
          } finally {
            if (body) {
              body.visible = visible!;
            }
          }
          stats.faces += 6;
        }
      });
    } finally {
      for (const [material, side] of sides) {
        material.shadowSide = side;
      }
      stats.cpuRealMs = performance.now() - started;
    }
  }
}
