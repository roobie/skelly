// The mood pass: bloom, colour grade, vignette and film grain on top of the scene, plus the
// height-fog mist. The scene and hands always share the linear target; `post` switches only
// optional effects, not the output path. Night vision and optics remain independent of that switch.
//
// Pipeline, all in an MSAA half-float linear target until the last step:
//   RenderPass (scene) -> hands -> bloom -> output (tone mapping + sRGB + grade/film) -> screen
// Tone mapping happens exactly once, in OutputPass, which reads the renderer's `toneMapping`
// and `toneMappingExposure` (what the debug look controls set). three.js skips its own
// per-material tone mapping while rendering to a target, so nothing is applied twice. The
// grade runs after its transfer function, in display space, within the same fullscreen draw.
// Bloom therefore works in pre-exposure linear light: its threshold is the tone mapper's clip / exposure
// (core/mood.ts), set each frame, so it follows what OutputPass will push towards white.

import type { GraphicsTuningDef, NightVision } from '@skelly/engine/content';
import {
  assertGraphicsValue,
  BLOOM_RADIUS,
  bloomClipFor,
  bloomThreshold,
  clampBloomClip,
  clampGrade,
  drugVignetteShown,
  GRAIN,
  type GraphicsOptions,
  gradeParams,
  type MoodState,
  targetColorScale,
  VIGNETTE,
} from '@skelly/engine/look';
import type { OpticLensFrame } from '@skelly/engine/pose';
import type { Sky } from '@skelly/engine/sky';
import {
  type Camera,
  Color,
  HalfFloatType,
  type Material,
  Mesh,
  NoToneMapping,
  type Object3D,
  type PerspectiveCamera,
  PlaneGeometry,
  Scene,
  SRGBColorSpace,
  Vector2,
  type WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import type { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import type { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { AdaptiveScale } from './adaptiveScale.ts';
import { autoToneUniforms, installAutoToneMapping, setAutoToneWeight } from './autoTone.ts';
import { DrawPass } from './drawPass.ts';
import { GpuFrameTime } from './gpuFrameTime.ts';
import { heightFogUniforms } from './heightFog.ts';
import { toneKeyOf } from './look.ts';
import { createMoodOutputPass, setNightFlareUniforms } from './moodOutput.ts';
import { type NightVisionFlare, NO_FLARE } from './nightVisionFlare.ts';
import { OpticLensRenderer, opticLensPass, setOpticLensUniforms } from './opticLens.ts';
import {
  type OpticApertureUniforms,
  type OpticReticleUniforms,
  opticApertureUniforms,
  opticReticleUniforms,
  setOpticApertureUniforms,
  setOpticReticleUniforms,
} from './opticSight.ts';
import { skyDomeUniforms } from './skyDome.ts';

/** What the optic and output passes draw the lens and its reticle with. */
export interface OpticPassReadout {
  /** Whether the lens shows the zoom image rather than the source frame. */
  readonly zoomActive: boolean;
  /** Whether the lens samples the zoom image the optic renderer drew. */
  readonly showsZoomImage: boolean;
  readonly housingActive: boolean;
  readonly zoomLayerMask: number;
  readonly reticleCenter: readonly [number, number];
  /** The marks the output pass draws; none without an optic sight picture. */
  readonly reticleMarks: number;
}

/** One GPU timing, which resolves frames after the draw `drawId` it measured and at the render scale that draw used. */
export interface GpuTimeResult {
  readonly drawId: number;
  readonly gpuRealMs: number;
  readonly scale: number;
}

/** What a GPU query remembers of its draw: the render scale alone, or with the draw's id when a listener wants it. */
type GpuQueryOrigin = number | Omit<GpuTimeResult, 'gpuRealMs'>;

/** What the output pass draws film grain with. */
export interface FilmGrainReadout {
  readonly strength: number;
  readonly seed: number;
}

export class Mood {
  private readonly renderer: WebGLRenderer;
  private readonly scene: Scene;
  private readonly camera: PerspectiveCamera;
  private state: MoodState = { post: false, bloom: false, film: false, grade: 0, bloomClip: null };
  private width = 1;
  private height = 1;
  private renderScaleValue: number;
  private readonly adaptiveScale: AdaptiveScale;
  private gpuProbe: GpuFrameTime<GpuQueryOrigin> | undefined;
  private drawsStarted = 0;
  gpuProbeEnabled = false;
  /** Hears each GPU timing as it resolves; a draw whose timing never resolves is never reported. */
  onGpuResult: ((result: GpuTimeResult) => void) | undefined;
  gpuFrameRealMs: number | undefined;
  externalGpuTiming = false;
  private contextLost = false;
  private bloomScaleValue: number;
  private readonly graphicsTuning: GraphicsOptions & Pick<GraphicsTuningDef, 'opticLens'>;
  private msaaSamples: number;
  /** Seeds the film grain and steps once per post-chain draw; a capture that draws one view twice restores it between draws so both carry the same grain. */
  grainFrame = 0;
  private skyBloom = 0;
  private skyMist = 0;
  private painDesaturation = 0;
  private drugVignette = 0;
  private drugVignetteScaleValue: number;
  private nightVision: NightVision | undefined;
  private nightVisionFlare: NightVisionFlare = NO_FLARE;
  private crackOn = false;
  private readonly crackColor = new Color();
  private composer: EffectComposer | undefined;
  private readonly drawPass = new DrawPass();
  private opticLens = new OpticLensRenderer();
  private opticPass: ShaderPass | undefined;
  private opticAperture: OpticApertureUniforms | undefined;
  private opticReticle: OpticReticleUniforms | undefined;
  private readonly outputSize = new Vector2();
  private bloomPass: UnrealBloomPass | undefined;
  private outputPass: OutputPass | undefined;

  constructor(
    renderer: WebGLRenderer,
    scene: Scene,
    camera: PerspectiveCamera,
    graphicsTuning: GraphicsOptions & Pick<GraphicsTuningDef, 'opticLens'>,
  ) {
    this.graphicsTuning = graphicsTuning;
    this.msaaSamples = graphicsTuning.msaaSamples.default;
    this.adaptiveScale = new AdaptiveScale(graphicsTuning.renderScale);
    this.renderScaleValue = this.adaptiveScale.scale;
    this.bloomScaleValue = graphicsTuning.bloomScale.default;
    this.drugVignetteScaleValue = graphicsTuning.drugVignette.default;
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    renderer.domElement.addEventListener('webglcontextlost', () => {
      this.contextLost = true;
      this.releaseComposer();
    });
    renderer.domElement.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
    });
    installAutoToneMapping();
  }

  get post(): boolean {
    return this.state.post;
  }

  /** What undoes OutputPass's exposure on the sky's colours in the chain; no tone mapper applies none. */
  private chainColorScale(): number {
    return this.renderer.toneMapping === NoToneMapping ? 1 : targetColorScale(this.renderer.toneMappingExposure);
  }

  get bloom(): boolean {
    return this.state.bloom;
  }

  get film(): boolean {
    return this.state.film;
  }

  get grade(): number {
    return this.state.grade;
  }

  /** The bloom clip override; null while it follows the active tone mapper. */
  get bloomClip(): number | null {
    return this.state.bloomClip;
  }

  /** Whether the bloom pass draws, for browser stages that check a bloom view ran it. */
  get bloomDrawing(): boolean {
    return this.bloomPass?.enabled === true;
  }

  /** Undefined before the post chain exists; for browser stages that record the grain a frame drew. */
  get filmGrain(): FilmGrainReadout | undefined {
    const uniforms = this.outputPass?.uniforms;
    return uniforms && { strength: uniforms.uGrain!.value, seed: uniforms.uSeed!.value };
  }

  /** Undefined before the post chain exists; for browser stages that check the lens image. */
  get opticReadout(): OpticPassReadout | undefined {
    const uniforms = this.opticPass?.uniforms;
    const reticle = this.opticReticle;
    return (
      uniforms &&
      reticle && {
        zoomActive: uniforms.uZoomActive!.value === 1,
        showsZoomImage: uniforms.uZoomTexture!.value === this.opticLens.texture,
        housingActive: this.opticLens.housingActive,
        zoomLayerMask: this.opticLens.zoomLayerMask,
        reticleCenter: reticle.uReticleCenter.value.toArray(),
        reticleMarks: reticle.uReticleCount.value,
      }
    );
  }

  /** Whether `camera` draws the optic's zoom image, for browser stages that tell its draws from the world's. */
  isOpticZoomCamera(camera: Camera): boolean {
    return this.opticLens.isZoomCamera(camera);
  }

  /** Takes a whole state, as read from the defaults or the URL. */
  restore(state: MoodState): void {
    this.state = {
      ...state,
      grade: clampGrade(state.grade),
      bloomClip: state.bloomClip === null ? null : clampBloomClip(state.bloomClip),
    };
    this.sync();
  }

  /** The clip bloom uses now: the override, or the active tone mapper's derived value. */
  effectiveBloomClip(): number {
    const tone = toneKeyOf(this.renderer.toneMapping);
    return this.state.bloomClip ?? bloomClipFor(tone, autoToneUniforms.autoToneWeight.value);
  }

  setBloomClip(clip: number | null): void {
    this.restore({ ...this.state, bloomClip: clip });
  }

  setPost(on: boolean): void {
    this.restore({ ...this.state, post: on });
  }

  setBloom(on: boolean): void {
    this.restore({ ...this.state, bloom: on });
  }

  setFilm(on: boolean): void {
    this.restore({ ...this.state, film: on });
  }

  setGrade(strength: number): void {
    this.restore({ ...this.state, grade: strength });
  }

  /**
   * Takes the sky's bloom strength and mist (the sky as weather has shaped it, core/weather.ts);
   * cheap enough to call every frame.
   */
  setSky(sky: Sky, skyVisibility = 1): void {
    // sRGB in, working (linear) colour out: the mist is mixed in while the scene is still linear.
    setAutoToneWeight(sky.tone);
    const [r, g, b] = sky.heightFogColor;
    heightFogUniforms.uHeightFogColor.value.setRGB(r, g, b, SRGBColorSpace).multiplyScalar(skyVisibility);
    if (sky.bloom !== this.skyBloom || sky.heightFog !== this.skyMist) {
      this.skyBloom = sky.bloom;
      this.skyMist = sky.heightFog;
      this.sync();
    }
  }

  /**
   * Drains colour for the pain cue (`src/presentation/painCue.ts`), 0 to 1 on top of the grade; cheap enough to call
   * every frame. It shows only with post on, as the grade does.
   */
  setPainDesaturation(amount: number): void {
    const clamped = Math.min(1, Math.max(0, amount));
    if (clamped !== this.painDesaturation) {
      this.painDesaturation = clamped;
      this.sync();
    }
  }

  /**
   * Blurs and darkens the edges for a drug in effect (`packages/engine/src/core/pain.ts`, `drugVignette`), 0 to 1 before the
   * player's setting; cheap enough to call every frame. It shows only with post on, but not only with film.
   */
  setDrugVignette(strength: number): void {
    if (strength !== this.drugVignette) {
      this.drugVignette = strength;
      this.sync();
    }
  }

  /**
   * The view through worn night-vision goggles that are on and charged, or none; cheap enough to call every frame.
   * Independent of the optional effects switched by `post`.
   */
  setNightVision(view: NightVision | undefined): void {
    if (view !== this.nightVision) {
      this.nightVision = view;
      this.sync();
    }
  }

  /**
   * Bright light flaring through the night-vision view (`src/render/nightVisionFlare.ts`, `nightVisionFlare`);
   * cheap enough to call every frame. It shows only while a night-vision view is set.
   */
  setNightVisionFlare(flare: NightVisionFlare): void {
    this.nightVisionFlare = flare;
    if (this.outputPass) {
      setNightFlareUniforms(this.outputPass, this.nightVision, flare);
    }
  }

  get drugVignetteScale(): number {
    return this.drugVignetteScaleValue;
  }

  setDrugVignetteScale(value: number): void {
    assertGraphicsValue(this.graphicsTuning, 'drugVignette', value);
    this.drugVignetteScaleValue = value;
    this.sync();
  }

  get renderScale(): number {
    return this.renderScaleValue;
  }

  /**
   * Pixels of the scene target the chain draws into; undefined until the first post draw builds it. The composer
   * keeps fractional sizes (size times pixel ratio times scale), and WebGL allocates their whole pixels, at least one.
   */
  get sceneTargetSize(): { readonly width: number; readonly height: number } | undefined {
    const target = this.composer?.readBuffer;
    return target && { width: Math.max(1, Math.trunc(target.width)), height: Math.max(1, Math.trunc(target.height)) };
  }

  /** Whether the adaptive scale is steering the render scale, rather than a player's fixed choice. */
  get adaptiveActive(): boolean {
    return this.adaptiveScale.active;
  }

  /** Draws begun so far, so an observer can name a draw whose GPU timing resolves later. */
  get drawCount(): number {
    return this.drawsStarted;
  }

  setRenderScale(value: number, explicit = true): void {
    assertGraphicsValue(this.graphicsTuning, 'renderScale', value);
    this.adaptiveScale.setChoice(value, explicit);
    this.applyRenderScale(this.adaptiveScale.scale);
  }

  /** A plain scale unless someone listens, so unrecorded rendering builds no origin or result. */
  private readonly scaleOrigin = (): GpuQueryOrigin => this.renderScale;

  private readonly drawOrigin = (): GpuQueryOrigin => ({ drawId: this.drawsStarted, scale: this.renderScale });

  private readonly consumeGpuResult = (gpuRealMs: number, origin: GpuQueryOrigin): void => {
    if (typeof origin === 'number') {
      this.recordGpuTime(gpuRealMs, origin);
      return;
    }
    this.recordGpuTime(gpuRealMs, origin.scale);
    this.onGpuResult?.({ drawId: origin.drawId, gpuRealMs, scale: origin.scale });
  };

  recordGpuTime(gpuRealMs: number, measuredScale: number): void {
    this.gpuFrameRealMs = gpuRealMs;
    this.applyRenderScale(this.adaptiveScale.sample(gpuRealMs, measuredScale));
  }

  private applyRenderScale(value: number): void {
    if (value !== this.renderScaleValue) {
      this.renderScaleValue = value;
      this.composer?.setPixelRatio(this.renderer.getPixelRatio() * value);
    }
  }

  get bloomScale(): number {
    return this.bloomScaleValue;
  }

  setBloomScale(value: number): void {
    assertGraphicsValue(this.graphicsTuning, 'bloomScale', value);
    this.bloomScaleValue = value;
    this.composer?.setSize(this.width, this.height);
  }

  /** Follows the renderer's size, in CSS pixels. */
  setSize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.composer?.setSize(width, height);
  }

  /** Draws the scene and then the held items into the same target before output. */
  render(drawHands: () => void, opticFrame?: OpticLensFrame): void {
    if (this.contextLost) {
      return;
    }
    // Crack check: only the clear colour changes (the fog on geometry keeps the sky colour), so
    // magenta shows exactly where no geometry covered the sample. The chain scales it like the sky.
    const { background } = this.scene;
    if (this.crackOn) {
      this.crackColor.setRGB(1, 0, 1);
      this.crackColor.multiplyScalar(this.chainColorScale());
      this.scene.background = this.crackColor;
    }
    this.drawsStarted += 1;
    let endQuery: (() => void) | undefined;
    if (
      (this.adaptiveScale.active || this.gpuProbeEnabled) &&
      !this.externalGpuTiming &&
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible'
    ) {
      this.gpuProbe ??= new GpuFrameTime(this.renderer.getContext() as WebGL2RenderingContext);
      endQuery = this.gpuProbe.begin(this.onGpuResult ? this.drawOrigin : this.scaleOrigin, this.consumeGpuResult);
    }
    try {
      this.draw(drawHands, opticFrame);
    } finally {
      endQuery?.();
      this.scene.background = background;
    }
  }

  /** Debug crack check (see `render`). */
  get crackCheck(): boolean {
    return this.crackOn;
  }

  setCrackCheck(on: boolean): void {
    this.crackOn = on;
  }

  private draw(drawHands: () => void, opticFrame?: OpticLensFrame): void {
    const composer = this.ensureComposer();
    this.drawPass.draw = drawHands;
    this.updateOpticPass(opticFrame);
    // A new seed each frame animates the grain; any irrational-ish step will do.
    this.grainFrame = (this.grainFrame + 1) % 4096;
    this.outputPass!.uniforms.uSeed!.value = (this.grainFrame * 97.31) % 1000;
    // Bloom sees the linear frame before OutputPass applies exposure, so its threshold follows the
    // exposure and the tone mapper (the debug controls change both at any time) to keep selecting
    // what will be near white.
    const exposure = this.renderer.toneMappingExposure;
    this.bloomPass!.threshold = bloomThreshold(exposure, this.effectiveBloomClip());
    // The clear colour, the distance fog and the mist all land in the linear target and then get
    // the exposure from OutputPass's tone mapper, which would push a bright sky past the bloom
    // threshold. Scaled by 1 / exposure for this frame,
    // they come out as the sky's own colour. Without a tone mapper nothing applies exposure, so
    // nothing is undone. All three, and the sky dome standing in for the background, scale alike, so
    // geometry still fades into the sky exactly at the far plane on the horizon, where the dome is the
    // fog colour. The originals are put back afterwards (scene.background is the fog's own Color, see
    // applySky), so the next frame sees the unscaled sky.
    const scale = this.chainColorScale();
    const fogColor = this.scene.fog?.color;
    const mist = heightFogUniforms.uHeightFogColor.value;
    const savedFog = fogColor?.clone();
    const savedMist = mist.clone();
    fogColor?.multiplyScalar(scale);
    mist.multiplyScalar(scale);
    skyDomeUniforms.uSkyColorScale.value = scale;
    try {
      if (opticFrame) {
        this.opticLens.prepare(this.renderer, this.scene, this.camera, opticFrame);
        this.opticAperture!.uHousingActive.value = this.opticLens.housingActive ? 1 : 0;
      }
      composer.render(0);
    } finally {
      if (fogColor && savedFog) {
        fogColor.copy(savedFog);
      }
      mist.copy(savedMist);
      skyDomeUniforms.uSkyColorScale.value = 1;
    }
  }

  private updateOpticPass(frame: OpticLensFrame | undefined): void {
    const opticPass = this.opticPass!;
    opticPass.enabled = frame !== undefined;
    if (frame) {
      opticPass.uniforms.uZoomTexture!.value = this.opticLens.texture;
      setOpticLensUniforms(opticPass, frame);
      setOpticApertureUniforms(this.opticAperture!, frame, this.opticLens.housingTexture);
      // The output pass draws the reticle into the canvas, whatever the scene's render scale.
      this.renderer.getDrawingBufferSize(this.outputSize);
    }
    setOpticReticleUniforms(this.opticReticle!, frame, this.outputSize);
  }

  /**
   * Starts compiling the shaders the first frames would otherwise stall on: the passes' own, and
   * every material already in `scenes` (each with its own lights, fog and camera), for the linear
   * target only. The output pass alone compiles for the screen's colour space and tone mapping. With
   * KHR_parallel_shader_compile the driver builds them off the main thread. Resolves when they are
   * ready to draw.
   */
  warmUp(scenes: readonly { scene: Scene; camera: Camera }[]): Promise<unknown> {
    const { renderer } = this;
    const compiling: Promise<unknown>[] = [];
    const compile = (into: WebGLRenderTarget | null, root: Object3D, view: Camera): void => {
      const previous = renderer.getRenderTarget();
      renderer.setRenderTarget(into);
      try {
        compiling.push(renderer.compileAsync(root, view));
      } finally {
        renderer.setRenderTarget(previous);
      }
    };
    const composer = this.ensureComposer();
    const target = composer.readBuffer;
    for (const { scene, camera } of scenes) {
      compile(target, scene, camera);
    }
    // The bloom materials draw from a quad of their own; a stand-in scene makes three.js build them.
    const quad = new PlaneGeometry(2, 2);
    quad.deleteAttribute('normal');
    const stand = (materials: readonly Material[]): Scene => {
      const holder = new Scene();
      for (const material of materials) {
        holder.add(new Mesh(quad, material));
      }
      return holder;
    };
    const bloom = this.bloomPass!;
    compile(
      target,
      stand([
        bloom.materialHighPassFilter,
        ...bloom.separableBlurMaterials,
        bloom.compositeMaterial,
        bloom.blendMaterial,
      ]),
      this.camera,
    );
    // Let OutputPass choose its own defines, but compile its quad instead of drawing it.
    const outputRenderer = Object.create(renderer) as WebGLRenderer;
    outputRenderer.render = (root: Object3D, view: Camera) => {
      compile(renderer.getRenderTarget(), root, view);
    };
    const previous = renderer.getRenderTarget();
    const output = this.outputPass!;
    const { renderToScreen } = output;
    output.renderToScreen = true;
    try {
      output.render(outputRenderer, target, target, 0, false);
    } finally {
      output.renderToScreen = renderToScreen;
      renderer.setRenderTarget(previous);
    }
    return Promise.all(compiling).finally(() => quad.dispose());
  }

  /**
   * The effects `post` switches, all off without it; goggles and optics must not enable effects
   * the look turned off.
   */
  private postEffects() {
    if (!this.state.post) {
      return { bloom: false, film: false, grade: 0, painDesaturation: 0, drugVignette: 0, mist: 0 };
    }
    const { bloom, film, grade } = this.state;
    const drugVignette = drugVignetteShown(this.drugVignette, this.drugVignetteScaleValue);
    return { bloom, film, grade, painDesaturation: this.painDesaturation, drugVignette, mist: this.skyMist };
  }

  /** The values the passes and shaders read, from the state and the sky. */
  private sync(): void {
    const { bloom, film, grade, painDesaturation, drugVignette, mist } = this.postEffects();
    heightFogUniforms.uHeightFog.value.x = mist;
    if (!this.composer) {
      return;
    }
    const bloomPass = this.bloomPass!;
    bloomPass.enabled = bloom && this.skyBloom > 0;
    bloomPass.strength = this.skyBloom;
    const params = gradeParams(grade);
    const u = this.outputPass!.uniforms;
    u.uGradeEnabled!.value = grade > 0 || film || painDesaturation > 0 ? 1 : 0;
    u.uSaturation!.value = params.saturation * (1 - painDesaturation);
    u.uContrast!.value = params.contrast;
    u.uShadowTint!.value.set(params.shadowTint);
    u.uHighlightTint!.value.set(params.highlightTint);
    u.uVignette!.value = film ? VIGNETTE : 0;
    u.uGrain!.value = film ? GRAIN : 0;
    u.uDrugVignette!.value = drugVignette;
    const night = this.nightVision;
    // The tint is applied after the transfer function, so it goes in as display (sRGB) values.
    const tint = night ? new Color(night.tint).getRGB({ r: 0, g: 0, b: 0 }, SRGBColorSpace) : { r: 0, g: 0, b: 0 };
    u.uNightVision!.value = night ? 1 : 0;
    u.uNightGain!.value = night?.gain ?? 1;
    const nightTint = u.uNightTint!.value as Float32Array;
    nightTint[0] = tint.r;
    nightTint[1] = tint.g;
    nightTint[2] = tint.b;
    u.uNightGrain!.value = night?.grain ?? 0;
    const edge = u.uNightEdge!.value as Float32Array;
    edge[0] = night?.edge.darkening ?? 0;
    edge[1] = night?.edge.inner ?? 0;
    edge[2] = night?.edge.outer ?? 1;
    setNightFlareUniforms(this.outputPass!, night, this.nightVisionFlare);
  }

  private releaseComposer(): void {
    // Context loss already frees GPU storage; disposing stale handles only produces invalid deletes.
    this.gpuProbe = undefined;
    this.opticLens = new OpticLensRenderer();
    this.composer = undefined;
    this.bloomPass = undefined;
    this.outputPass = undefined;
    this.opticPass = undefined;
    this.opticAperture = undefined;
    this.opticReticle = undefined;
  }

  /** Chooses the scene target's samples; only before the chain is built, since a target's samples are fixed at creation. */
  setMsaaSamples(samples: number): void {
    if (this.composer) {
      throw new Error('The scene target is already built');
    }
    this.msaaSamples = samples;
  }

  /** Built on first use, after the caller has supplied size and sample count. */
  private ensureComposer(): EffectComposer {
    if (this.composer) {
      return this.composer;
    }
    const ratio = this.renderer.getPixelRatio();
    const target = new WebGLRenderTarget(this.width * ratio, this.height * ratio, {
      type: HalfFloatType,
      samples: this.msaaSamples,
      // No pass samples resolved depth; resolving it adds a depth blit per pass.
      resolveDepthBuffer: false,
    });
    const composer = new EffectComposer(this.renderer, target);
    composer.addPass(new RenderPass(this.scene, this.camera));
    composer.addPass(this.drawPass);
    this.opticAperture = opticApertureUniforms(this.graphicsTuning.opticLens);
    this.opticReticle = opticReticleUniforms(this.graphicsTuning.opticLens);
    this.opticPass = opticLensPass(this.opticAperture);
    this.opticPass.enabled = false;
    composer.addPass(this.opticPass);
    // UnrealBloomPass runs its blur chain from half of this resolution down.
    this.bloomPass = new UnrealBloomPass(
      new Vector2(this.width, this.height),
      0,
      BLOOM_RADIUS,
      bloomThreshold(this.renderer.toneMappingExposure, this.effectiveBloomClip()),
    );
    const resizeBloom = this.bloomPass.setSize.bind(this.bloomPass);
    this.bloomPass.setSize = (width, height) =>
      resizeBloom(Math.max(1, width * this.bloomScaleValue), Math.max(1, height * this.bloomScaleValue));
    composer.addPass(this.bloomPass);
    const output = createMoodOutputPass(this.opticAperture, this.opticReticle);
    // The `auto` tone mapping's weight (render/autoTone.ts); the same object every frame, so it needs no copying.
    output.uniforms.autoToneWeight = autoToneUniforms.autoToneWeight;
    composer.addPass(output);
    this.outputPass = output;
    // Keep the canvas and DOM at display resolution; only the post chain's input targets scale.
    composer.setPixelRatio(ratio * this.renderScaleValue);
    // The constructor treats a given target's size as CSS pixels' worth, so size everything here.
    composer.setSize(this.width, this.height);
    this.composer = composer;
    this.sync();
    return composer;
  }
}
