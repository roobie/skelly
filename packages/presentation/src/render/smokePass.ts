import type { GraphicsTuningDef } from '@skelly/engine/content';
import type { World } from '@skelly/engine/world';
import {
  AlwaysDepth,
  Box3,
  type Camera,
  Data3DTexture,
  DataTexture,
  DepthTexture,
  Frustum,
  HalfFloatType,
  HemisphereLight,
  LinearFilter,
  type Material,
  Matrix4,
  type Mesh,
  NoBlending,
  RedFormat,
  RepeatWrapping,
  type Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  type WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { GpuFrameTime } from './gpuFrameTime.ts';
import { materialPatch } from './materialPatches.ts';
import { SmokeBillboards } from './smokeBillboards.ts';
import { patchSmoke, SMOKE_GLSL, smokeUniforms } from './smokeField.ts';
import { generateSmokeFrames } from './smokeFrames.ts';

// Hardware interpolation keeps the rolling detail independent of smoke cell boundaries.
const smokeDetail = (): Data3DTexture => {
  const side = 32;
  const data = new Uint8Array(side ** 3);
  let seed = 73;
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    data[i] = seed >>> 24;
  }
  const texture = new Data3DTexture(data, side, side, side);
  texture.format = RedFormat;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.wrapR = RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
};

const blendedSmoke = materialPatch({
  applies: (material) => material.transparent,
  key: () => 'blended-smoke',
  compile: (shader) => patchSmoke(shader),
});

const VERTEX = `varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const RECONSTRUCT = `
uniform sampler2D uDepth;
uniform mat4 uProjectionInverse;
uniform mat4 uWorld;
uniform vec3 uViewer;
varying vec2 vUv;
vec3 smokeSurface(vec2 uv) {
  vec4 view = uProjectionInverse * vec4(uv * 2.0 - 1.0, texture2D(uDepth, uv).r * 2.0 - 1.0, 1.0);
  return (uWorld * vec4(view.xyz / view.w, 1.0)).xyz;
}`;

interface SmokeFrameSample {
  readonly frame: number;
  readonly path: GraphicsTuningDef['smoke']['defaultPath'];
  readonly resolution: number | null;
  readonly renderScale: number;
  readonly width: number;
  readonly height: number;
  readonly frameRealMs: number | null;
  cpuRealMs: number;
  gpuRealMs?: number;
  readonly gpuQueryAvailable: boolean;
  readonly phase: string;
  readonly enabled: boolean;
  eyeHeightOpticalDepth: number | undefined;
  cameraMetres?: readonly number[];
  readonly sightCells: number;
  readonly sightQueries: number;
  readonly bricks: number;
  readonly uploadBytes: number;
  readonly packingBytes: number;
  readonly sprites: number;
  readonly spriteBufferBytes: number;
  readonly spritesRequested: number;
  readonly spritesRefused: number;
  readonly spriteUploadBytes: number;
}

/** Splits only the world scene: item pictures, hands and reflection bakes never inherit its medium. */
export class SmokePass {
  resolution: number;
  private recording = false;
  phase = 'manual';
  enabled = true;
  eyeHeightOpticalDepth: number | undefined;
  private field: World['smoke'] | undefined;
  private blockSize = 1;
  private currentFrame: SmokeFrameSample | undefined;
  private readonly stepRows: { phase: string; sample: Parameters<NonNullable<World['smoke']['onStep']>>[0] }[] = [];
  private sightCells = 0;
  private sightQueries = 0;
  private upload = { bricks: 0, uploadBytes: 0, packingBytes: 0 };

  recordUpload(sample: typeof this.upload): void {
    if (this.recording) {
      this.upload = sample;
    }
  }

  private connectField(): void {
    if (!this.field) {
      return;
    }
    this.field.readRealMs = this.recording ? () => performance.now() : undefined;
    this.field.onStep = this.recording
      ? (sample) => {
          if (this.stepRows.length >= this.tuning.timingSamples) {
            this.stepRows.shift();
          }
          this.stepRows.push({ phase: this.phase, sample });
        }
      : undefined;
    this.field.onSight = this.recording
      ? (cells) => {
          this.sightCells += cells;
          this.sightQueries += 1;
        }
      : undefined;
  }
  private readonly renderer: WebGLRenderer;
  private readonly frameRows: (SmokeFrameSample | undefined)[];
  private readonly cursors = [0, 0];
  private frame = 0;
  private previousStartRealMs: number | undefined;
  private previousPath: GraphicsTuningDef['smoke']['defaultPath'] | undefined;
  private previousResolution: number | null = null;
  private gpuFrame: SmokeFrameSample | undefined;
  private readonly drawingSize = new Vector2();
  private readonly bounds = new Box3();
  private readonly frustum = new Frustum();
  private readonly projection = new Matrix4();

  get debug(): boolean {
    return this.recording;
  }
  set debug(value: boolean) {
    this.recording = value;
    this.connectField();
    this.previousStartRealMs = undefined;
    this.gpu?.dispose();
    this.gpu = undefined;
  }
  private readonly tuning: GraphicsTuningDef['smoke'];
  private readonly opaque = new WebGLRenderTarget(1, 1, {
    type: HalfFloatType,
    depthTexture: new DepthTexture(1, 1),
  });
  private readonly transmission = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  private readonly uniforms = {
    uDepth: { value: this.opaque.depthTexture },
    uProjectionInverse: { value: new Matrix4() },
    uWorld: { value: new Matrix4() },
    uViewer: { value: new Vector3() },
  };
  private readonly detail = { value: smokeDetail() };
  private readonly drift = { value: 0 };
  private readonly skylight = { value: new Vector3() };
  private readonly march = new ShaderMaterial({
    uniforms: { ...this.uniforms, ...smokeUniforms, uDetail: this.detail, uDrift: this.drift },
    vertexShader: VERTEX,
    fragmentShader: `${RECONSTRUCT}
uniform highp sampler3D uDetail;
uniform float uDrift;
float billow(vec3 p) {
  p.y -= uDrift;
  vec3 q = p / 32.0;
  float curl = texture(uDetail, q * 0.5 + vec3(0.0, uDrift / 64.0, 0.0)).r - 0.5;
  q += vec3(curl, 0.0, -curl) / 24.0;
  vec3 eddy = vec3(uDrift / 64.0, -uDrift / 32.0, 0.0);
  float n = texture(uDetail, q).r * 0.60 + texture(uDetail, q * 2.0 + eddy).r * 0.26 + texture(uDetail, q * 4.0 - eddy).r * 0.14;
  return 0.08 + 1.84 * smoothstep(0.27, 0.73, n);
}
#define SMOKE_DETAIL
${SMOKE_GLSL}
void main() {
  vec3 surface = smokeSurface(vUv);
  gl_FragColor = vec4(smokeTransmission(uViewer, surface), length(surface - uViewer), 0.0, 1.0);
}`,
    depthTest: false,
    depthWrite: false,
    blending: NoBlending,
    toneMapped: false,
  });
  private readonly composite = new ShaderMaterial({
    uniforms: {
      ...this.uniforms,
      uColor: { value: this.opaque.texture },
      uSkylight: this.skylight,
      uTransmission: { value: this.transmission.texture },
      uLowSize: { value: new Vector2() },
    },
    vertexShader: VERTEX,
    fragmentShader: `${RECONSTRUCT}
uniform sampler2D uColor;
uniform vec3 uSkylight;
uniform sampler2D uTransmission;
uniform vec2 uLowSize;
void main() {
  float depth = length(smokeSurface(vUv) - uViewer);
  vec2 pixel = vUv * uLowSize - 0.5;
  vec2 base = floor(pixel);
  float weight = 0.0;
  float sum = 0.0;
  float best = 1e30;
  float transmission = 1.0;
  // Smooth the low-resolution field only across samples on the same surface.
  for (int y = 0; y < 2; y++) {
    for (int x = 0; x < 2; x++) {
      vec2 uv = (base + vec2(float(x), float(y)) + 0.5) / uLowSize;
      vec2 candidate = texture2D(uTransmission, uv).rg;
      float difference = abs(candidate.g - depth);
      if (difference < best) { best = difference; transmission = candidate.r; }
      vec2 footprint = 1.0 - abs(pixel - base - vec2(float(x), float(y)));
      float w = footprint.x * footprint.y * (1.0 - smoothstep(0.01, 0.04, difference / max(depth, 1.0)));
      weight += w;
      sum += w * candidate.r;
    }
  }
  if (weight > 0.0) transmission = sum / weight;
  gl_FragColor = texture2D(uColor, vUv);
  vec3 smoke = uSkylight * (0.035 + 0.12 * transmission);
  gl_FragColor.rgb = mix(smoke, gl_FragColor.rgb, transmission);
  gl_FragDepth = texture2D(uDepth, vUv).r;
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    depthTest: true,
    depthFunc: AlwaysDepth,
    depthWrite: true,
    blending: NoBlending,
  });
  private readonly quad = new FullScreenQuad(this.march);
  private gpu: GpuFrameTime | undefined;
  private readonly restore: () => void;
  private readonly atlas: DataTexture;
  private readonly billboards: SmokeBillboards;
  private selectedPath: GraphicsTuningDef['smoke']['defaultPath'] = 'billboards';

  get sampleCapacity(): number {
    return this.tuning.timingSamples;
  }

  get path(): GraphicsTuningDef['smoke']['defaultPath'] {
    return this.selectedPath;
  }

  setPath(path: GraphicsTuningDef['smoke']['defaultPath']): void {
    this.selectedPath = path;
    smokeUniforms.uSmokeMarchEnabled.value = Number(path === 'march');
    this.billboards.mesh.visible = path === 'billboards' && this.billboards.mesh.geometry.instanceCount > 0;
  }

  sync(field: World['smoke'], blockSize: number, calendarGameSeconds: number): void {
    this.blockSize = blockSize;
    this.drift.value = (calendarGameSeconds % 256) * 0.25;
    if (this.field !== field) {
      if (this.field) {
        this.field.onStep = undefined;
        this.field.onSight = undefined;
        this.field.readRealMs = undefined;
      }
      this.field = field;
      this.connectField();
    }
    this.billboards.measuring = this.recording;
    if (!this.enabled) {
      smokeUniforms.uSmokeActive.value = 0;
      this.billboards.mesh.visible = false;
      return;
    }
    smokeUniforms.uSmokeActive.value = Number(field.active);
    if (this.path === 'billboards') {
      this.billboards.sync(field, blockSize, calendarGameSeconds);
    }
  }

  constructor(renderer: WebGLRenderer, scene: Scene, tuning: GraphicsTuningDef['smoke']) {
    this.tuning = tuning;
    this.renderer = renderer;
    this.frameRows = new Array(tuning.timingSamples * 2);
    this.resolution = tuning.resolution;
    if (
      tuning.frames.frameSize * tuning.frames.frameCount > renderer.capabilities.maxTextureSize ||
      tuning.frames.frameSize > renderer.capabilities.maxTextureSize
    ) {
      throw new Error('Smoke atlas exceeds GPU texture limits');
    }
    const frames = generateSmokeFrames(tuning.frames);
    this.atlas = new DataTexture(frames.data, frames.width, frames.height);
    this.atlas.minFilter = LinearFilter;
    this.atlas.magFilter = LinearFilter;
    this.atlas.needsUpdate = true;
    this.billboards = new SmokeBillboards(tuning, this.atlas);
    scene.add(this.billboards.mesh);
    this.setPath(tuning.defaultPath);
    const original = renderer.render;
    const draw = original.bind(renderer);
    const wrapped: WebGLRenderer['render'] = (object, camera) => {
      if (object === scene && this.recording && this.currentFrame && this.field) {
        const eye = camera.getWorldPosition(new Vector3());
        const origin: [number, number, number] = [
          eye.x / this.blockSize,
          eye.y / this.blockSize,
          eye.z / this.blockSize,
        ];
        this.currentFrame.cameraMetres = eye.toArray();
        this.currentFrame.eyeHeightOpticalDepth = this.field.opticalDepth(
          origin,
          [origin[0], origin[1], origin[2] - 6 / this.blockSize],
          1,
          this.blockSize,
        );
      }
      if (object === scene && this.path === 'billboards' && this.billboards.mesh.visible) {
        this.billboards.prepare(camera);
      }
      if (
        object === scene &&
        this.path === 'march' &&
        smokeUniforms.uSmokeActive.value !== 0 &&
        !scene.overrideMaterial &&
        this.inView(camera)
      ) {
        this.render(renderer, scene, camera, draw);
      } else {
        draw(object, camera);
      }
    };
    renderer.render = wrapped;
    this.restore = () => {
      if (renderer.render === wrapped) {
        renderer.render = original;
      }
    };
  }

  timings() {
    return {
      steps: this.stepRows.map((row) => ({ ...row, sample: { ...row.sample } })),
      frames: this.frameRows
        .filter((row): row is SmokeFrameSample => row !== undefined)
        .sort((a, b) => a.frame - b.frame)
        .map((row) => ({ ...row })),
    };
  }

  clearTimings(): void {
    this.gpu?.dispose();
    this.gpu = undefined;
    this.gpuFrame = undefined;
    this.stepRows.length = 0;
    this.sightQueries = 0;
    this.sightCells = 0;
    this.upload = { bricks: 0, uploadBytes: 0, packingBytes: 0 };
    this.frameRows.fill(undefined);
    this.cursors.fill(0);
    this.previousStartRealMs = undefined;
  }

  /** One recorder, partitioned by path so recording the second walk cannot erase the first. */
  beginFrame(renderScale: number): (() => void) | undefined {
    if (!this.recording) {
      return;
    }
    const startRealMs = performance.now();
    const resolution = this.path === 'march' ? this.resolution : null;
    this.renderer.getDrawingBufferSize(this.drawingSize);
    const row: SmokeFrameSample = {
      frame: this.frame,
      path: this.path,
      resolution,
      renderScale,
      width: this.drawingSize.x,
      height: this.drawingSize.y,
      frameRealMs:
        this.previousStartRealMs !== undefined &&
        this.previousPath === this.path &&
        this.previousResolution === resolution
          ? startRealMs - this.previousStartRealMs
          : null,
      cpuRealMs: 0,
      gpuQueryAvailable: Boolean(this.renderer.getContext().getExtension('EXT_disjoint_timer_query_webgl2')),
      phase: this.phase,
      enabled: this.enabled,
      eyeHeightOpticalDepth: this.eyeHeightOpticalDepth,
      sightCells: this.sightCells,
      sightQueries: this.sightQueries,
      ...this.upload,
      spriteBufferBytes: this.billboards.bufferBytes,
      ...(this.path === 'billboards' && this.enabled
        ? this.billboards.measurement()
        : {
            sprites: 0,
            spritesRequested: 0,
            spritesRefused: 0,
            spriteUploadBytes: 0,
          }),
    };
    this.currentFrame = row;
    this.sightCells = 0;
    this.sightQueries = 0;
    this.upload = { ...this.upload, uploadBytes: 0, packingBytes: 0 };
    this.frame += 1;
    this.previousStartRealMs = startRealMs;
    this.previousPath = this.path;
    this.previousResolution = resolution;
    const partition = this.path === 'billboards' ? 0 : 1;
    const slot = partition * this.tuning.timingSamples + this.cursors[partition]!;
    this.cursors[partition] = (this.cursors[partition]! + 1) % this.tuning.timingSamples;
    this.frameRows[slot] = row;
    this.gpu ??= new GpuFrameTime(this.renderer.getContext() as WebGL2RenderingContext);
    const endGpu = this.gpu.begin(
      () => slot,
      (gpuRealMs, completedSlot) => {
        const completed = this.frameRows[completedSlot];
        if (completed && completed === this.gpuFrame) {
          completed.gpuRealMs = gpuRealMs;
        }
      },
    );
    if (endGpu) {
      this.gpuFrame = row;
    }
    return () => {
      endGpu?.();
      row.cpuRealMs = performance.now() - startRealMs;
    };
  }

  private inView(camera: Camera): boolean {
    const scale = smokeUniforms.uSmokeBlockSize.value;
    this.bounds.min.copy(smokeUniforms.uSmokeMin.value).multiplyScalar(scale);
    this.bounds.max.copy(smokeUniforms.uSmokeMax.value).multiplyScalar(scale);
    camera.updateWorldMatrix(true, false);
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projection);
    return !this.bounds.isEmpty() && this.frustum.intersectsBox(this.bounds);
  }

  private render(renderer: WebGLRenderer, scene: Scene, camera: Camera, draw: WebGLRenderer['render']): void {
    const target = renderer.getRenderTarget();
    const size = target ? new Vector2(target.width, target.height) : renderer.getDrawingBufferSize(new Vector2());
    const samples = target?.samples ?? 0;
    if (this.opaque.samples !== samples) {
      this.opaque.dispose();
      this.opaque.samples = samples;
    }
    this.opaque.setSize(size.x, size.y);
    this.transmission.setSize(
      Math.max(1, Math.ceil(size.x * this.resolution)),
      Math.max(1, Math.ceil(size.y * this.resolution)),
    );
    this.composite.uniforms.uLowSize!.value.set(this.transmission.width, this.transmission.height);
    this.uniforms.uProjectionInverse.value.copy(camera.projectionMatrixInverse);
    this.uniforms.uWorld.value.copy(camera.matrixWorld);
    this.uniforms.uViewer.value.setFromMatrixPosition(camera.matrixWorld);
    const materials = new Map<Material, boolean>();
    this.skylight.value.setScalar(0);
    scene.traverse((object) => {
      if (object instanceof HemisphereLight && object.visible) {
        this.skylight.value.set(object.color.r, object.color.g, object.color.b).multiplyScalar(object.intensity);
      }
      if (!('material' in object)) {
        return;
      }
      const drawn = (object as Mesh).material;
      for (const material of Array.isArray(drawn) ? drawn : [drawn]) {
        materials.set(material, material.visible);
        if (material !== this.billboards.mesh.material) {
          blendedSmoke.install(material);
        }
      }
    });
    const { autoClear } = renderer;
    const { autoReset } = renderer.info;
    const { background } = scene;
    const shadowRender = renderer.shadowMap.render;
    const opaqueOnly = () => {
      for (const [material, visible] of materials) {
        material.visible = visible && !material.transparent;
      }
    };
    try {
      if (autoReset) {
        renderer.info.reset();
        renderer.info.autoReset = false;
      }
      renderer.shadowMap.render = (lights, drawnScene, drawnCamera) => {
        for (const [material, visible] of materials) {
          material.visible = visible;
        }
        try {
          shadowRender.call(renderer.shadowMap, lights, drawnScene, drawnCamera);
        } finally {
          opaqueOnly();
        }
      };
      opaqueOnly();
      renderer.setRenderTarget(this.opaque);
      renderer.autoClear = true;
      draw(scene, camera);
      renderer.setRenderTarget(this.transmission);
      this.quad.material = this.march;
      this.quad.render(renderer);
      renderer.setRenderTarget(target);
      this.quad.material = this.composite;
      this.quad.render(renderer);
      for (const [material, visible] of materials) {
        material.visible = visible && material.transparent;
      }
      renderer.shadowMap.render = () => {
        // The opaque draw already invoked the shadow owner with every caster's original visibility.
      };
      renderer.autoClear = false;
      scene.background = null;
      draw(scene, camera);
    } finally {
      for (const [material, visible] of materials) {
        material.visible = visible;
      }
      scene.background = background;
      renderer.autoClear = autoClear;
      renderer.info.autoReset = autoReset;
      renderer.shadowMap.render = shadowRender;
      renderer.setRenderTarget(target);
    }
  }

  dispose(): void {
    if (this.field) {
      this.field.onStep = undefined;
      this.field.onSight = undefined;
      this.field.readRealMs = undefined;
    }
    this.restore();
    this.billboards.dispose();
    this.atlas.dispose();
    this.detail.value.dispose();
    smokeUniforms.uSmokeMarchEnabled.value = 0;
    this.gpu?.dispose();
    this.opaque.dispose();
    this.transmission.dispose();
    this.march.dispose();
    this.composite.dispose();
    this.quad.dispose();
  }
}
