// biome-ignore-all lint/suspicious/noMisplacedAssertion: fixture draw callbacks assert transient state only while a test invokes the renderer
import { Smoke } from '@skelly/engine/internal/core/smoke.ts';
import {
  Color,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  type WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import graphics from '../../mods/skelly.graphics/graphics.json' with { type: 'json' };
import fire from '../../mods/skelly.natural-world/block-materials.json' with { type: 'json' };
import { SmokeField, smokeUniforms } from '../src/render/smokeField.ts';
import { SmokePass } from '../src/render/smokePass.ts';

const smokeTuning = {
  ...graphics.graphics[0]!.smoke,
  defaultPath: 'march' as const,
  frames: { ...graphics.graphics[0]!.smoke.frames, frameCount: 3, frameSize: 8 },
};
const fixture = (active = true) => {
  const field = new SmokeField(2048);
  onTestFinished(() => field.dispose());
  const smoke = new Smoke();
  if (active) {
    smoke.restoreState(
      {
        noiseSeed: 1,
        transportPhase: 0,
        remainderGameSeconds: 0,
        pending: [],
        entries: [{ cell: [0, 0, -2], density: 1 }],
      },
      fire.fireTuning[0]!.smoke,
    );
  }
  field.sync(smoke, 1);
  const scene = new Scene();
  scene.background = new Color('blue');
  const opaque = new MeshBasicMaterial();
  const blended = new MeshBasicMaterial({ transparent: true, depthWrite: false });
  scene.add(new Mesh(new PlaneGeometry(), opaque), new Mesh(new PlaneGeometry(), blended));
  const target = new WebGLRenderTarget(20, 12);
  let current = target;
  const order: string[] = [];
  const shadow = vi.fn(() => {
    expect(opaque.visible && blended.visible).toBe(true);
    order.push('shadows');
  });
  const renderer = {
    autoClear: false,
    capabilities: { maxTextureSize: 2048 },
    info: { autoReset: true, reset: vi.fn() },
    getContext: () => ({ getExtension: () => null }),
    getDrawingBufferSize: (size: { set: (x: number, y: number) => unknown }) => size.set(20, 12),
    shadowMap: { render: shadow },
    getRenderTarget: () => current,
    setRenderTarget: (next: WebGLRenderTarget) => {
      current = next;
    },
    render: vi.fn((object: unknown, _camera?: unknown) => {
      if (object === scene) {
        const billboards = scene.getObjectByName('smoke-billboards') as Mesh;
        if (billboards.visible) {
          expect((billboards.geometry as { instanceCount?: number }).instanceCount).toBeGreaterThan(0);
          expect(Array.from(billboards.geometry.getAttribute('smokeSize').array).some((size) => size > 0)).toBe(true);
        }
        renderer.shadowMap.render();
        order.push(opaque.visible ? 'opaque' : 'blended');
        if (!opaque.visible) {
          expect(blended.visible).toBe(true);
          expect(current).toBe(target);
          expect(scene.background).toBeNull();
          expect(renderer.autoClear).toBe(false);
        }
      } else {
        order.push(current === target ? 'composite' : 'march');
      }
    }),
  };
  const draw = renderer.render;
  const pass = new SmokePass(renderer as unknown as WebGLRenderer, scene, {
    ...smokeTuning,
    resolution: 0.5,
    timingSamples: 4,
  });
  return { scene, opaque, blended, target, renderer, pass, order, shadow, draw, smoke, current: () => current };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('smoke screen pass', () => {
  it('composites opaque depth before blended surfaces and preserves all shadow casters', () => {
    const f = fixture();
    const now = vi.spyOn(performance, 'now');
    f.renderer.render(f.scene, new PerspectiveCamera());
    expect(f.order.filter((event) => event !== 'shadows')).toEqual(['opaque', 'march', 'composite', 'blended']);
    expect(f.shadow).toHaveBeenCalledTimes(1);
    expect(f.current()).toBe(f.target);
    expect(f.scene.background).toBeInstanceOf(Color);
    expect(f.opaque.visible && f.blended.visible).toBe(true);
    expect(f.renderer.autoClear).toBe(false);
    expect(f.pass.timings()).toEqual({ frames: [], steps: [] });
    expect(now).not.toHaveBeenCalled();
    f.pass.dispose();
  });

  it('selects exactly one drawing path and gates the material march without recompiling', () => {
    const f = fixture();
    f.pass.setPath('billboards');
    f.pass.sync(f.smoke, 1, 0);
    expect(smokeUniforms.uSmokeMarchEnabled.value).toBe(0);
    expect(f.scene.getObjectByName('smoke-billboards')?.visible).toBe(true);
    f.renderer.render(f.scene, new PerspectiveCamera());
    expect(f.order).toEqual(['shadows', 'opaque']);
    f.order.length = 0;
    f.pass.setPath('march');
    expect(smokeUniforms.uSmokeMarchEnabled.value).toBe(1);
    expect(f.scene.getObjectByName('smoke-billboards')?.visible).toBe(false);
    f.renderer.render(f.scene, new PerspectiveCamera());
    expect(f.order.filter((event) => event !== 'shadows')).toEqual(['opaque', 'march', 'composite', 'blended']);
    f.pass.dispose();
  });

  it('skips the whole pass outside the view and resumes it when the camera turns back', () => {
    const f = fixture();
    const camera = new PerspectiveCamera();
    camera.rotation.y = Math.PI;
    f.renderer.render(f.scene, camera);
    expect(f.order).toEqual(['shadows', 'opaque']);
    camera.rotation.y = 0;
    f.renderer.render(f.scene, camera);
    expect(f.order).toContain('march');
    f.pass.dispose();
  });

  it('leaves a smoke-free world on its original draw path', () => {
    const f = fixture(false);
    f.renderer.render(f.scene, new PerspectiveCamera());
    expect(f.order).toEqual(['shadows', 'opaque']);
    f.pass.dispose();
  });

  it('keeps bounded samples for both walks and omits transition intervals rather than mislabelling them', () => {
    const f = fixture();
    let realMs = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => realMs);
    f.pass.debug = true;
    for (const path of ['march', 'billboards'] as const) {
      f.pass.setPath(path);
      for (let i = 0; i < 6; i++) {
        realMs += 16;
        const finish = f.pass.beginFrame(1);
        realMs += 2;
        finish?.();
      }
    }
    const rows = f.pass.timings().frames;
    for (const path of ['march', 'billboards'] as const) {
      const samples = rows.filter((row) => row.path === path);
      expect(samples).toHaveLength(4);
      expect(samples.every((row) => row.frameRealMs === 18 && row.cpuRealMs === 2 && row.gpuRealMs === undefined)).toBe(
        true,
      );
      expect(
        samples.every((row) =>
          path === 'billboards' ? row.resolution === null : row.resolution === f.pass.resolution,
        ),
      ).toBe(true);
    }
    const preserved = f.pass.timings();
    expect(rows.every((row) => row.gpuQueryAvailable === false)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('gpuRealMs');
    f.pass.setPath('march');
    realMs += 100;
    f.pass.beginFrame(1)?.();
    expect(f.pass.timings().frames.at(-1)?.frameRealMs).toBeNull();
    f.pass.clearTimings();
    expect(f.pass.timings().frames).toEqual([]);
    expect(preserved.frames.length).toBeGreaterThan(0);
    f.pass.dispose();
  });

  it('does not run the world pass on secondary scenes using the same renderer', () => {
    const f = fixture();
    const secondary = new Scene();
    const camera = new PerspectiveCamera();
    f.renderer.render(secondary, camera);
    expect(f.draw).toHaveBeenCalledExactlyOnceWith(secondary, camera);
    expect(f.renderer.info.reset).not.toHaveBeenCalled();
    f.pass.dispose();
  });

  it('restores the renderer and materials when an opaque draw throws', () => {
    const f = fixture();
    // The captured original draw is the mock; replace its implementation rather than the installed wrapper.
    const original = f.renderer.render;
    f.pass.dispose();
    const failing = vi.fn(() => {
      throw new Error('draw failed');
    });
    f.renderer.render = failing;
    const pass = new SmokePass(f.renderer as unknown as WebGLRenderer, f.scene, {
      ...smokeTuning,
      resolution: 0.25,
      timingSamples: 4,
    });
    expect(() => f.renderer.render(f.scene, new PerspectiveCamera())).toThrow('draw failed');
    expect(f.current()).toBe(f.target);
    expect(f.scene.background).toBeInstanceOf(Color);
    expect(f.opaque.visible && f.blended.visible).toBe(true);
    expect(f.renderer.shadowMap.render).toBe(f.shadow);
    expect(f.renderer.autoClear).toBe(false);
    pass.dispose();
    expect(f.renderer.render).toBe(failing);
    expect(f.renderer.render).not.toBe(original);
  });
});
