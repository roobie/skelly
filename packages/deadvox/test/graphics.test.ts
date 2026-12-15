import { buildRegistry, requiredContentIssues } from '@skelly/engine/content';
import { validateContent } from '@skelly/engine/internal/core/content.ts';
import {
  drugVignetteShown,
  GRAPHICS_KEYS,
  type GraphicsKey,
  type GraphicsOptions,
  resolveGraphics,
  setGraphicsSetting,
  validGraphicsSettings,
} from '@skelly/engine/look';
import { GraphicsControls } from '@skelly/presentation/internal/presentation/graphicsControls.ts';
import {
  readGraphicsSettings,
  writeGraphicsSettings,
} from '@skelly/presentation/internal/presentation/graphicsSettings.ts';
import { Gore } from '@skelly/presentation/internal/render/gore.ts';
import { Mood } from '@skelly/presentation/render';
import { PerspectiveCamera, Scene, type WebGLRenderer } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { fixtureIds } from './fixtures/capabilityIds.ts';
import { SUN_SHADOW_FIXTURE } from './lookFixture.ts';
import { WORLD_GRAVITY } from './playerFixture.ts';

const scale = (label: string) => ({ label, min: 0.2, max: 0.9, default: 0.6, step: 0.1 });
const toggle = (label: string) => ({ label, default: true, options: [false, true] });
const fixtureGraphics = {
  nearPlaneMetres: 0.01,
  playerViewFovDegrees: 75,
  cameraWallPadMetres: 0,
  opticLens: { rimSoftness: 0.04, reticleAntiAliasWidth: 0.5 },
};
const tuning: GraphicsOptions = {
  renderScale: {
    ...scale('Fixture scene'),
    adaptive: { enabled: true, targetRealMs: 10, min: 0.2, max: 0.9, step: 0.1, hysteresisRealMs: 1, sampleWindow: 4 },
  },
  bloomScale: scale('Fixture bloom'),
  drugVignette: { label: 'Fixture drug vignette', min: 0, max: 1, default: 1, step: 0.1 },
  smallSunMap: toggle('Fixture shadow'),
  fastCamo: toggle('Fixture camo'),
  coarseWeathering: toggle('Fixture weather'),
  cachedSurfaceNoise: toggle('Fixture noise'),
  vehicleFinishes: toggle('Fixture finishes'),
  msaaSamples: {
    label: 'Fixture smoothing',
    default: 4,
    choices: [
      { value: 0, label: 'Fixture off' },
      { value: 4, label: 'Fixture four' },
    ],
  },
};
const source = (options: GraphicsOptions) => ({
  source: 'fixture-graphics.json',
  data: {
    graphics: [
      {
        id: fixtureIds.graphics,
        capability: 'graphics',
        ...fixtureGraphics,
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
        debugCameraUrl: { settleRealSeconds: 1, positionWriteThresholdMetres: 5, rotationWriteThresholdDegrees: 45 },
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
        ...options,
      },
    ],
  },
});

it.each(['dropletCap', 'splatCap', 'dropletSpawnsPerFrame'] as const)(
  'renders validated zero %s without allocating that effect',
  (capacity) => {
    const candidate = source(tuning);
    candidate.data.graphics[0]!.gore[capacity] = 0;
    expect(validateContent(candidate)).toEqual([]);
    const row = buildRegistry([candidate]).registry.graphics.get(fixtureIds.graphics)!;
    const gore = new Gore(1, WORLD_GRAVITY, row.gore);
    try {
      gore.spray({ point: [0.5, 0.05, 0.5], direction: [0, -1, 0], impulse: 4 }, 100);
      if (capacity === 'splatCap') {
        expect(gore.activeDroplets).toBeGreaterThan(0);
      } else {
        expect(gore.activeDroplets).toBe(0);
      }
      gore.update(1, () => true);
      gore.landed([0.5, 0, 0.5]);
      if (capacity === 'splatCap') {
        expect(gore.activeSplats).toBe(0);
      } else {
        expect(gore.activeSplats).toBeGreaterThan(0);
      }
    } finally {
      gore.dispose();
    }
  },
);

it('validates graphics ranges, defaults and allowed toggle choices before admitting a file', () => {
  expect(validateContent(source(tuning))).toEqual([]);
  const invalid: GraphicsOptions[] = [
    { ...tuning, renderScale: { ...tuning.renderScale, min: 0.8, max: 0.3 } },
    { ...tuning, bloomScale: { ...tuning.bloomScale, default: 1 } },
    { ...tuning, bloomScale: { ...tuning.bloomScale, min: 0 } },
    { ...tuning, bloomScale: { ...tuning.bloomScale, step: 0.3 } },
    { ...tuning, bloomScale: { ...tuning.bloomScale, step: 0 } },
    { ...tuning, renderScale: { ...tuning.renderScale, step: 0.3 } },
    {
      ...tuning,
      renderScale: {
        ...tuning.renderScale,
        adaptive: { ...tuning.renderScale.adaptive, min: tuning.renderScale.min / 2 },
      },
    },
    {
      ...tuning,
      renderScale: { ...tuning.renderScale, adaptive: { ...tuning.renderScale.adaptive, sampleWindow: 0 } },
    },
    {
      ...tuning,
      renderScale: {
        ...tuning.renderScale,
        adaptive: { ...tuning.renderScale.adaptive, hysteresisRealMs: tuning.renderScale.adaptive.targetRealMs },
      },
    },
    { ...tuning, smallSunMap: { ...tuning.smallSunMap, options: [] } },
    { ...tuning, fastCamo: { ...tuning.fastCamo, options: [false] } },
    { ...tuning, coarseWeathering: { ...tuning.coarseWeathering, options: [true, true] } },
  ];
  for (const candidate of invalid) {
    expect(validateContent(source(candidate)).length).toBeGreaterThan(0);
    expect(buildRegistry([source(candidate)]).registry.graphics.size).toBe(0);
  }
});

it('merges a graphics mod by row identity and requires graphics in a playable pack', () => {
  const override = { ...tuning, renderScale: { ...tuning.renderScale, default: 0.4 } };
  const { registry } = buildRegistry([source(tuning), { ...source(override), source: 'mod.json' }]);
  expect(registry.graphics.get(fixtureIds.graphics)?.renderScale.default).toBe(0.4);
  expect(requiredContentIssues(registry).some(({ path }) => path === 'graphics')).toBe(false);
  expect(requiredContentIssues(buildRegistry([]).registry).some(({ path }) => path === 'graphics')).toBe(true);
});

const explicitChoice = (option: GraphicsOptions[GraphicsKey]): number | boolean => {
  if ('options' in option) {
    return false;
  }
  return 'choices' in option ? option.choices[0]!.value : option.min;
};

it('resolves player over mod for every knob, including explicit false', () => {
  for (const key of GRAPHICS_KEYS) {
    const option = tuning[key];
    const playerValue = explicitChoice(option);
    expect(resolveGraphics(tuning)[key]).toBe(option.default);
    expect(resolveGraphics(tuning, { [key]: playerValue })[key]).toBe(playerValue);
  }
});

it('validated setters reject disallowed values without mutating the player choices', () => {
  const settings = setGraphicsSetting(tuning, {}, 'renderScale', tuning.renderScale.min);
  const changed = setGraphicsSetting(tuning, settings, 'fastCamo', false);
  expect(settings.fastCamo).toBeUndefined();
  expect(changed.fastCamo).toBe(false);
  expect(() => setGraphicsSetting(tuning, settings, 'renderScale', tuning.renderScale.max + 1)).toThrow(RangeError);
  const locked = { ...tuning, fastCamo: { ...tuning.fastCamo, options: [true] } };
  expect(() => setGraphicsSetting(locked, settings, 'fastCamo', false)).toThrow(RangeError);
});

it('a choice knob accepts only the content-listed values and ignores a stale stored one', () => {
  const listed = tuning.msaaSamples.choices.map((choice) => choice.value);
  const unlisted = Math.max(...listed) + 1;
  expect(setGraphicsSetting(tuning, {}, 'msaaSamples', listed[0]!).msaaSamples).toBe(listed[0]);
  expect(() => setGraphicsSetting(tuning, {}, 'msaaSamples', unlisted)).toThrow(RangeError);
  expect(validGraphicsSettings(tuning, { msaaSamples: unlisted })).toEqual({});
});

it('applies all resolved knobs on startup and player changes', () => {
  const targets = {
    mood: { setRenderScale: vi.fn(), setBloomScale: vi.fn(), setDrugVignetteScale: vi.fn() },
    shadows: { setSmallSunMap: vi.fn() },
    meshes: { setFastCamo: vi.fn(), setCoarseWeathering: vi.fn(), setCachedSurfaceNoise: vi.fn() },
    vehicleFinishes: { setEnabled: vi.fn() },
  };
  let saved = '';
  const storage = {
    getItem: () => saved || null,
    setItem: (_key: string, value: string) => {
      saved = value;
    },
  };
  writeGraphicsSettings(tuning, { renderScale: tuning.renderScale.min, fastCamo: false }, storage);
  const controls = new GraphicsControls(tuning, targets, { storage });
  expect(targets.mood.setRenderScale).toHaveBeenLastCalledWith(tuning.renderScale.min, true);
  expect(targets.mood.setBloomScale).toHaveBeenLastCalledWith(tuning.bloomScale.default);
  expect(targets.mood.setDrugVignetteScale).toHaveBeenLastCalledWith(tuning.drugVignette.default);
  expect(targets.shadows.setSmallSunMap).toHaveBeenLastCalledWith(tuning.smallSunMap.default);
  expect(targets.meshes.setFastCamo).toHaveBeenLastCalledWith(false);
  expect(targets.meshes.setCoarseWeathering).toHaveBeenLastCalledWith(tuning.coarseWeathering.default);
  expect(targets.meshes.setCachedSurfaceNoise).toHaveBeenLastCalledWith(tuning.cachedSurfaceNoise.default);
  controls.set('cachedSurfaceNoise', false);
  expect(targets.meshes.setCachedSurfaceNoise).toHaveBeenLastCalledWith(false);
  expect(targets.vehicleFinishes.setEnabled).toHaveBeenLastCalledWith(tuning.vehicleFinishes.default);
  controls.set('vehicleFinishes', !tuning.vehicleFinishes.default);
  expect(targets.vehicleFinishes.setEnabled).toHaveBeenLastCalledWith(!tuning.vehicleFinishes.default);
  controls.clear('vehicleFinishes');
  controls.clear('cachedSurfaceNoise');
  controls.clear('renderScale');
  expect(targets.mood.setRenderScale).toHaveBeenLastCalledWith(tuning.renderScale.default, false);
  expect(readGraphicsSettings(tuning, storage)).toEqual({ fastCamo: false });
  expect(() => controls.set('bloomScale', tuning.bloomScale.max + 1)).toThrow(RangeError);
  expect(readGraphicsSettings(tuning, storage)).toEqual({ fastCamo: false });
});

it('tells a listener each setting whose resolved value a change flipped, and none for a change that resolves the same', () => {
  const targets = {
    mood: { setRenderScale: vi.fn(), setBloomScale: vi.fn(), setDrugVignetteScale: vi.fn() },
    shadows: { setSmallSunMap: vi.fn() },
    meshes: { setFastCamo: vi.fn(), setCoarseWeathering: vi.fn(), setCachedSurfaceNoise: vi.fn() },
    vehicleFinishes: { setEnabled: vi.fn() },
  };
  const controls = new GraphicsControls(tuning, targets, {
    storage: { getItem: () => null, setItem: () => undefined },
  });
  const heard: unknown[][] = [];
  controls.onChange = (...change) => heard.push(change);
  const original = tuning.fastCamo.default;
  controls.set('fastCamo', !original);
  controls.set('fastCamo', original);
  controls.set('fastCamo', original);
  controls.clear('fastCamo');
  controls.set('fastCamo', !original);
  controls.clear('fastCamo');
  expect(heard).toEqual([
    ['fastCamo', original, !original],
    ['fastCamo', !original, original],
    ['fastCamo', original, !original],
    ['fastCamo', !original, original],
  ]);
});

it('mood scale setters enforce content bounds without the former URL trial floors', () => {
  const mood = new Mood(
    { domElement: new EventTarget() } as unknown as WebGLRenderer,
    new Scene(),
    new PerspectiveCamera(),
    { ...fixtureGraphics, ...tuning },
  );
  mood.setRenderScale(tuning.renderScale.min);
  mood.setBloomScale(tuning.bloomScale.min);
  expect(mood.renderScale).toBe(tuning.renderScale.min);
  expect(mood.bloomScale).toBe(tuning.bloomScale.min);
  expect(() => mood.setRenderScale(tuning.renderScale.min / 2)).toThrow(RangeError);
  expect(() => mood.setBloomScale(tuning.bloomScale.max + 1)).toThrow(RangeError);
  expect(mood.renderScale).toBe(tuning.renderScale.min);
  expect(mood.bloomScale).toBe(tuning.bloomScale.min);
});

it('a drug vignette setting of off shows no vignette however strong the dose', () => {
  const off = resolveGraphics(tuning, setGraphicsSetting(tuning, {}, 'drugVignette', 0)).drugVignette;
  const full = resolveGraphics(tuning).drugVignette;
  expect(drugVignetteShown(1, off)).toBe(0);
  expect(drugVignetteShown(1, full)).toBeGreaterThan(0);
});

describe('machine graphics settings persistence', () => {
  const memoryStorage = () => {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
  };

  it('round-trips only explicit validated player choices, leaving absent choices content-owned', () => {
    const storage = memoryStorage();
    const settings = setGraphicsSetting(tuning, {}, 'fastCamo', false);
    writeGraphicsSettings(tuning, settings, storage);
    expect(readGraphicsSettings(tuning, storage)).toEqual(settings);
    const mod = { ...tuning, bloomScale: { ...tuning.bloomScale, default: tuning.bloomScale.min } };
    expect(resolveGraphics(mod, readGraphicsSettings(mod, storage)).bloomScale).toBe(mod.bloomScale.default);
    const locked = { ...tuning, fastCamo: { ...tuning.fastCamo, options: [true] } };
    expect(readGraphicsSettings(locked, storage)).toEqual({});
  });

  it('treats malformed data and unavailable storage as no player override', () => {
    expect(
      validGraphicsSettings(tuning, { renderScale: Number.POSITIVE_INFINITY, fastCamo: 'false', other: true }),
    ).toEqual({});
    expect(readGraphicsSettings(tuning, { getItem: () => '{', setItem: () => undefined })).toEqual({});
    const unavailable = {
      getItem: (): string => {
        throw new Error('unavailable');
      },
      setItem: (): void => {
        throw new Error('unavailable');
      },
    };
    expect(readGraphicsSettings(tuning, unavailable)).toEqual({});
    expect(() => writeGraphicsSettings(tuning, {}, unavailable)).not.toThrow();
  });
});
