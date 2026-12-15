import { buildRegistry } from '@skelly/engine/content';
import { resolveGraphics } from '@skelly/engine/look';
import { configFromUrl } from '@skelly/engine/session';
import { GraphicsControls } from '@skelly/presentation/internal/presentation/graphicsControls.ts';
import { writeGraphicsSettings } from '@skelly/presentation/internal/presentation/graphicsSettings.ts';
import { createEngine } from '@skelly/presentation/play';
import { Mood } from '@skelly/presentation/render';
import { PerspectiveCamera, Scene, type WebGLRenderer } from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import baseDayCycle from '../../mods/skelly.day-cycle/dayCycle.json' with { type: 'json' };
import baseWeathering from '../../mods/skelly.weathering/weathering.json' with { type: 'json' };
import productWeathering from '../mods/skelly.deadvox.weathering/deadvox-weathering.json' with { type: 'json' };
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { fixtureIds } from './fixtures/capabilityIds.ts';
import { fixtureReentry } from './fixtures/debugStarts.ts';
import { SUN_SHADOW_FIXTURE } from './lookFixture.ts';

const owner = vi.hoisted(() => ({ setup: undefined as unknown }));
vi.mock('@skelly/engine/internal/game/worldSetup.ts', () => ({ createWorldSetup: () => owner.setup }));
afterEach(() => vi.unstubAllGlobals());

const scale = { label: 'Fixture scale', min: 0.2, max: 1, default: 0.7, step: 0.1 };
const toggle = { label: 'Fixture toggle', options: [false, true], default: true };
const tuning = {
  opticLens: { rimSoftness: 0.04, reticleAntiAliasWidth: 0.5 },
  renderScale: {
    ...scale,
    adaptive: {
      enabled: true,
      targetRealMs: 10,
      min: scale.min,
      max: scale.max,
      step: 0.1,
      hysteresisRealMs: 1,
      sampleWindow: 4,
    },
  },
  bloomScale: scale,
  drugVignette: scale,
  smallSunMap: toggle,
  fastCamo: toggle,
  coarseWeathering: toggle,
  cachedSurfaceNoise: toggle,
  vehicleFinishes: toggle,
  msaaSamples: { label: 'Fixture smoothing', default: 0, choices: [{ value: 0, label: 'Fixture off' }] },
};

it('benchmark engines use mod defaults despite saved graphics preferences', () => {
  const result = buildRegistry([
    { source: 'base/dayCycle.json', data: baseDayCycle },
    { source: 'base/weathering.json', data: baseWeathering },
    { source: 'base/deadvox-weathering.json', data: productWeathering },
    {
      source: 'fixture',
      data: {
        starts: [
          {
            id: 'fixture_graphics_start',
            reentry: fixtureReentry(),
            site: 'city',
            kit: [],
            wounds: [],
            skills: {},
            recipes: [],
          },
        ],
        graphics: [
          {
            id: fixtureIds.graphics,
            capability: 'graphics',
            nearPlaneMetres: 0.01,
            playerViewFovDegrees: 70,
            cameraWallPadMetres: 0,
            viewRadiusM: 96,
            readyRadiusM: 16,
            streamHysteresisM: 16,
            fogFarPlaneScale: 1.5,
            fogCurveExponent: 1,
            itemPictureCacheCapacity: 2,
            itemPicture: { framing: 1.1 },
            modelLoadConcurrency: 2,
            modelFetchRetry: { retries: 1, backoffRealSeconds: 1 },
            unbuiltSkyCap: 0.5,
            vehicleReflection: {
              cubeSize: 16,
              skyDrift: 0.1,
              zenithHeight: 0.5,
              groundEdge: 0.1,
              strength: 1,
              horizonGain: 2,
              coatGrazing: 0.25,
            },
            sunShadow: SUN_SHADOW_FIXTURE,
            perfRecording: { frameCap: 4 },
            debugCameraUrl: {
              settleRealSeconds: 1,
              positionWriteThresholdMetres: 5,
              rotationWriteThresholdDegrees: 45,
            },
            skyJobsInFlight: 2,
            skyPreloadRings: 1,
            columnsPerFrame: 2,
            gpuLoadingRealSecondsPerFrame: 0.008,
            loadingRealSecondsPerWorkUnit: 0.5,
            terrainWorkers: { count: 1, lookaheadColumns: 1, maxOutstandingColumns: 1 },
            furnitureSectorChunks: 1,
            itemViewer: {
              framing: 1,
              startYawDegrees: 0,
              startPitchDegrees: 0,
              pitchLimitDegrees: 80,
              degreesPerPixel: 1,
              turnStepDegrees: 45,
              zoomPerWheelPixel: 0.01,
              zoomMin: 0.5,
              zoomMax: 2,
            },
            siteMark: { color: '#ffffff', edgeBlocks: 0.1 },
            placementGhost: { validTint: '#00ff00', refusedTint: '#ff0000', opacity: 0.4 },
            mobActors: { maxCorpses: 9 },
            gore: { dropletCap: 11, splatCap: 13, dropletSpawnsPerFrame: 5, dripSourceCap: 2 },
            ...tuning,
          },
        ],
      },
    },
  ]);
  const content = { ...result, defaultStart: 'fixture_graphics_start' };
  const { registry } = content;
  owner.setup = { registry, skyFields: { fields: [] } };
  let saved = '';
  const storage = {
    getItem: vi.fn(() => saved),
    setItem: (_key: string, value: string) => {
      saved = value;
    },
  };
  writeGraphicsSettings(tuning, { renderScale: scale.min, fastCamo: false }, storage);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
    },
  );
  const config = configFromUrl(new URLSearchParams(), { debug: true }, content, ragdollSweepViewer);
  const view = { clientWidth: 1, clientHeight: 1 } as HTMLElement;
  const player = createEngine(config, view, undefined, { render: false });
  expect(player.graphics.values.fastCamo).toBe(false);
  const graphics = content.registry.graphics.get(fixtureIds.graphics)!;
  expect(player.camera.near).toBe(graphics.nearPlaneMetres);
  expect(player.camera.fov).toBe(graphics.playerViewFovDegrees);
  storage.getItem.mockClear();
  const benchmark = createEngine(config, view, undefined, { render: false, graphicsSource: 'mod' });
  expect(benchmark.graphics.values).toEqual(resolveGraphics(tuning));
  expect(storage.getItem).not.toHaveBeenCalled();
});

it('post benchmark scale stays at the content default under GPU overload, including after graphics reapplication', () => {
  const mood = new Mood(
    { domElement: new EventTarget() } as unknown as WebGLRenderer,
    new Scene(),
    new PerspectiveCamera(),
    tuning,
  );
  mood.setPost(true);
  const controls = new GraphicsControls(
    tuning,
    {
      mood,
      meshes: { setFastCamo: vi.fn(), setCoarseWeathering: vi.fn(), setCachedSurfaceNoise: vi.fn() },
    },
    { source: 'mod', storage: { getItem: () => null, setItem: vi.fn() } },
  );
  const overload = () => {
    for (let sample = 0; sample < tuning.renderScale.adaptive.sampleWindow; sample++) {
      mood.recordGpuTime(tuning.renderScale.adaptive.targetRealMs * 2, mood.renderScale);
    }
  };
  overload();
  expect(mood.renderScale).toBe(tuning.renderScale.default);
  controls.set('bloomScale', tuning.bloomScale.min);
  overload();
  expect(mood.renderScale).toBe(tuning.renderScale.default);
});
