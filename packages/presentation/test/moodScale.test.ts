import type { GraphicsOptions } from '@skelly/engine/look';
import { NoToneMapping, PerspectiveCamera, Scene, Vector2, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { Mood } from '../src/render.ts';

const query = vi.hoisted(() => ({ begin: vi.fn(), end: vi.fn() }));
vi.mock('../src/render/gpuFrameTime.ts', () => {
  class GpuFrameTime {
    begin = query.begin;
  }
  return {
    // biome-ignore lint/style/useNamingConvention: match the module's class export.
    GpuFrameTime,
  };
});
afterEach(() => vi.unstubAllGlobals());

const toggle = { label: 'Fixture toggle', default: false, options: [false, true] };
const tuning: GraphicsOptions = {
  renderScale: {
    label: 'Fixture scene',
    default: 0.7,
    min: 0.2,
    max: 1,
    adaptive: { enabled: true, targetRealMs: 10, min: 0.2, max: 1, step: 0.1, hysteresisRealMs: 1, sampleWindow: 4 },
  },
  bloomScale: { label: 'Fixture bloom', default: 1, min: 0.2, max: 1 },
  drugVignette: { label: 'Fixture drug vignette', default: 1, min: 0, max: 1 },
  smallSunMap: toggle,
  fastCamo: toggle,
  coarseWeathering: toggle,
  cachedSurfaceNoise: toggle,
  vehicleFinishes: toggle,
  msaaSamples: { label: 'Fixture smoothing', default: 0, choices: [{ value: 0, label: 'Fixture off' }] },
};
const opticLens = { rimSoftness: 0.04, reticleAntiAliasWidth: 0.5 };

it('post-off scene and hands share the scaled linear target before display output, inside the GPU probe', () => {
  vi.stubGlobal('document', { visibilityState: 'visible' });
  const size = new Vector2(280, 160);
  const ratio = 1.5;
  const scene = new Scene();
  const drawing: { kind: string; target: WebGLRenderTarget | null }[] = [];
  let bound: WebGLRenderTarget | null = null;
  query.begin.mockImplementation(() => query.end);
  const renderer = {
    domElement: new EventTarget(),
    toneMapping: NoToneMapping,
    toneMappingExposure: 1,
    outputColorSpace: 'srgb',
    getContext: () => ({}),
    getSize: (target: Vector2) => target.copy(size),
    getPixelRatio: () => ratio,
    getRenderTarget: () => bound,
    setRenderTarget: (target: WebGLRenderTarget | null) => {
      bound = target;
    },
    clear: vi.fn(),
    render: (root: unknown) => {
      drawing.push({ kind: root === scene ? 'scene' : 'present', target: bound });
      expect(query.end).not.toHaveBeenCalled();
    },
  };
  const mood = new Mood(renderer as unknown as WebGLRenderer, scene, new PerspectiveCamera(), { ...tuning, opticLens });
  mood.setSize(size.x, size.y);
  const draw = () => {
    drawing.length = 0;
    query.end.mockClear();
    mood.render(() => drawing.push({ kind: 'hands', target: bound }));
    expect(drawing.map(({ kind }) => kind)).toEqual(['scene', 'hands', 'present']);
    const target = drawing[0]!.target!;
    expect(target).not.toBeNull();
    expect(drawing[1]!.target).toBe(target);
    expect(drawing[2]!.target).toBeNull();
    expect(target.width).toBeCloseTo(size.x * ratio * mood.renderScale);
    expect(target.height).toBeCloseTo(size.y * ratio * mood.renderScale);
    expect(target.texture.colorSpace).not.toBe('srgb');
    expect(query.begin).toHaveBeenCalled();
    expect(query.end).toHaveBeenCalledOnce();
  };
  expect(mood.post).toBe(false);
  draw();
  mood.setRenderScale(1);
  mood.gpuProbeEnabled = true;
  draw();
  expect(size).toEqual(new Vector2(280, 160));
  expect(mood.sceneTargetSize).toEqual({ width: 420, height: 240 });
  // 281 x 1.5 and 161 x 1.5 are half pixels: the target reports the whole pixels WebGL allocates.
  size.set(281, 161);
  mood.setSize(size.x, size.y);
  draw();
  expect(mood.sceneTargetSize).toEqual({ width: 421, height: 241 });
});
