// Builds the renderer and scene shared by play and benchmark modes. World and
// content setup lives in worldSetup.ts. The voxel grid and physics are in blocks; the scene is in
// metres, so chunk meshes are scaled by the block size. The game's world and the
// benchmark's are the site their start row names.

import { requireDayCycle } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/inventory';
import { resolveGraphics } from '@skelly/engine/look';
import type { GameConfig } from '@skelly/engine/session';
import { skyAt } from '@skelly/engine/sky';
import { CHUNK, createWorldSetup, type StreamerStats, type WorldSetup } from '@skelly/engine/world';
import { DirectionalLight, Fog, Group, HemisphereLight, PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import { ChunkMeshes } from '../render/chunks.ts';
import { fabricGrain } from '../render/fabricGrain.ts';
import { itemLightSlots } from '../render/lightPool.ts';
import { MaterialPatches } from '../render/materialPatches.ts';
import { Mood } from '../render/mood.ts';
import { partWear } from '../render/partWear.ts';
import { OPTIC_BODY_LAYER, PLAYER_FIGURE_LAYER } from '../render/shadowFlags.ts';
import { Shadows } from '../render/shadows.ts';
import { applySky, type SkyTargets } from '../render/sky.ts';
import { Skylight } from '../render/skylight.ts';
import { GradientSkyReflection } from '../render/skyReflection.ts';
import { freezeMatrices } from '../render/staticMatrices.ts';
import { VehicleFinishes } from '../render/vehicleFinishes.ts';
import { browserMesherSource } from '../worker/mesherPort.ts';
import { browserTerrainWorkerSource } from '../worker/terrainPort.ts';
import { GraphicsControls } from './graphicsControls.ts';
import { readGraphicsSettings } from './graphicsSettings.ts';

export interface Engine extends WorldSetup {
  /** Patches for the main scene's materials, installed in one walk before each draw. */
  materialPatches: MaterialPatches;
  skylight?: Skylight;
  vehicleFinishes?: VehicleFinishes;
  renderer?: WebGLRenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  meshes: ChunkMeshes;
  graphics: GraphicsControls;
  /** The scene's lights and fog, for time of day. Starts in daylight, which the benchmark keeps. */
  sky: SkyTargets;
  /** Bloom, grade, film and height fog. Everything starts off; play turns it on (benchmarks never do). */
  mood?: Mood;
  /** Sun and flashlight shadows. Everything starts off; play turns it on (benchmarks never do). */
  shadows?: Shadows;
}

export interface RenderedEngine extends Engine {
  renderer: WebGLRenderer;
  mood: Mood;
  shadows: Shadows;
}

export interface EngineOptions {
  /** Skip all WebGL initialization while retaining simulation, collision and CPU mesh streaming. */
  render?: boolean;
  graphicsSource?: 'player' | 'mod';
}

const SHADER_DEFINE = /#define (SHADER_TYPE|SHADER_NAME)[ \t]+(.*)/g;

function describeShaderFailure(
  gl: WebGLRenderingContext,
  program: WebGLProgram,
  vertex: WebGLShader,
  fragment: WebGLShader,
): string {
  const identity = [...(gl.getShaderSource(fragment) ?? '').matchAll(SHADER_DEFINE)].map(([, , value]) =>
    value!.trim(),
  );
  return [
    `Shader program failed: ${identity.filter(Boolean).join(' ') || 'unnamed'}`,
    `fragment texture units on this device: ${gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)}`,
    `program log: ${gl.getProgramInfoLog(program) ?? ''}`,
    `vertex log: ${gl.getShaderInfoLog(vertex) ?? ''}`,
    `fragment log: ${gl.getShaderInfoLog(fragment) ?? ''}`,
  ].join('\n');
}

export function createEngine(
  config: GameConfig,
  view: HTMLElement,
  stats?: StreamerStats,
  options?: EngineOptions & { render?: true },
): RenderedEngine;
export function createEngine(
  config: GameConfig,
  view: HTMLElement,
  stats: StreamerStats | undefined,
  options: EngineOptions,
): Engine;
export function createEngine(
  config: GameConfig,
  view: HTMLElement,
  stats?: StreamerStats,
  { render = true, graphicsSource = 'player' }: EngineOptions = {},
): Engine {
  const { scale, radiusM } = config;
  const mark = (phase: string): string | undefined => {
    if (!config.debug) {
      return undefined;
    }
    const name = `deadvox load: engine ${phase}`;
    performance.mark(name);
    return name;
  };
  const measure = (phase: string, start: string | undefined): void => {
    const end = start ? mark(`${phase} end`) : undefined;
    if (start && end) {
      performance.measure(`deadvox load: engine ${phase}`, start, end);
    }
  };
  const graphicsTuning = claimed(config.content.registry.graphics, 'graphics');
  if (!graphicsTuning) {
    throw new Error('Missing core graphics policy');
  }
  const { msaaSamples } = resolveGraphics(
    graphicsTuning,
    graphicsSource === 'player' ? readGraphicsSettings(graphicsTuning) : {},
  );
  const rendererStart = mark('renderer start');
  const renderer = render ? new WebGLRenderer() : undefined;
  measure('renderer', rendererStart);
  renderer?.setPixelRatio(Math.min(globalThis.devicePixelRatio, 2));
  if (renderer) {
    renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
      // The thrown message reaches the player; a report needs which program it was and what the device allows.
      // biome-ignore lint/suspicious/noConsole: the failure report is the console's to hold.
      console.error(describeShaderFailure(gl, program, vertex, fragment));
      throw new Error(`Shader program failed: ${gl.getProgramInfoLog(program) ?? ''}`);
    };
    renderer.localClippingEnabled = true;
    view.appendChild(renderer.domElement);
  }

  const scene = new Scene();
  // Short-relief optics belong to this scene too, not only to the optical adapter's closer camera.
  const camera = new PerspectiveCamera(graphicsTuning.playerViewFovDegrees, 1, graphicsTuning.nearPlaneMetres, radiusM);
  camera.rotation.order = 'YXZ';
  camera.layers.enable(PLAYER_FIGURE_LAYER);
  camera.layers.enable(OPTIC_BODY_LAYER);
  const sky: SkyTargets = {
    scene,
    light: new DirectionalLight(),
    ambient: new HemisphereLight(),
    camera,
    radiusM,
    farPlaneScale: config.fogFarPlaneScale,
    fogCurveExponent: config.fogCurveExponent,
  };
  // The sun sits in a rig so shadows can move its box with the player without touching the light's
  // direction (its position within the rig, which the hands' light copies, stays a unit vector).
  const sunRig = new Group();
  sunRig.add(sky.light, sky.light.target);
  scene.add(sky.ambient, sunRig);
  // The sun rig moves with the player; the ambient light and the chunk batch never move.
  freezeMatrices(sky.ambient);
  applySky(sky, skyAt(12, requireDayCycle(config.content.registry)));

  const meshes = new ChunkMeshes(scale.blockSize, config.content.registry);
  meshes.setWeathering(config.weathering, config.weatheringSplit);
  const worldSetupStart = mark('world setup start');
  const worldSetup = createWorldSetup(config, meshes, browserMesherSource(), {
    stats,
    terrainWorkers: browserTerrainWorkerSource,
    debug: config.debug,
  });
  measure('world setup', worldSetupStart);
  scene.add(meshes.batch);
  freezeMatrices(meshes.batch);
  // Chunk meshes are culled against their tight boxes, after three.js has updated the camera.
  const { skyFields } = worldSetup;
  const materialPatches = new MaterialPatches();
  materialPatches.add(fabricGrain);
  materialPatches.add(partWear);
  materialPatches.watch(scene);
  const skylight =
    skyFields.fields.length > 0
      ? new Skylight(
          skyFields,
          {
            itemLights: itemLightSlots(claimed(config.content.registry.senses, 'player')!.light),
            blockSize: scale.blockSize,
            viewRadiusM: radiusM,
            unbuiltCap: graphicsTuning.unbuiltSkyCap,
            skyJobsInFlight: graphicsTuning.skyJobsInFlight,
            buildRadiusM: (config.radiusChunks + graphicsTuning.skyPreloadRings) * CHUNK * scale.blockSize,
          },
          { submit: (input, receive) => worldSetup.streamer.requestSky(input, receive), patches: materialPatches },
        )
      : undefined;
  if (skylight) {
    worldSetup.streamer.onTerrainReady = (x, z) => skylight.prepare([x, 0, z]);
    worldSetup.streamer.onBeforeReveal = (cx, cz) => skyFields.finishColumn(cx, cz);
  }
  scene.onBeforeRender = (_renderer, _scene, cam) => {
    skylight?.update([
      camera.position.x / scale.blockSize,
      camera.position.y / scale.blockSize,
      camera.position.z / scale.blockSize,
    ]);
    materialPatches.refresh();
    meshes.cull(cam, scene.fog instanceof Fog ? scene.fog.far : undefined);
  };

  const renderFeaturesStart = mark('render features start');
  const drawing: Pick<Engine, 'mood' | 'shadows' | 'vehicleFinishes'> = renderer
    ? {
        mood: new Mood(renderer, scene, camera, graphicsTuning),
        shadows: new Shadows(
          renderer,
          scene,
          { light: sky.light, rig: sunRig, redraw: graphicsTuning.sunShadow.redraw },
          meshes,
        ),
        vehicleFinishes: new VehicleFinishes(
          new GradientSkyReflection(renderer, graphicsTuning.vehicleReflection),
          graphicsTuning.vehicleReflection.coatGrazing,
          materialPatches,
        ),
      }
    : {};
  measure('render features', renderFeaturesStart);
  drawing.mood?.setMsaaSamples(msaaSamples);
  const graphics = new GraphicsControls(graphicsTuning, { meshes, ...drawing }, { source: graphicsSource });

  const resize = () => {
    renderer?.setSize(view.clientWidth, view.clientHeight);
    drawing.mood?.setSize(view.clientWidth, view.clientHeight);
    camera.aspect = view.clientWidth / Math.max(view.clientHeight, 1);
    camera.updateProjectionMatrix();
  };
  resize();
  new ResizeObserver(resize).observe(view);

  return {
    ...worldSetup,
    materialPatches,
    ...(skylight ? { skylight } : {}),
    ...(renderer ? { renderer } : {}),
    scene,
    camera,
    meshes,
    graphics,
    sky,
    ...drawing,
  };
}
