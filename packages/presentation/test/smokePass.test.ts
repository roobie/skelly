// biome-ignore-all lint/suspicious/noMisplacedAssertion: fixture draw callbacks assert transient state only while a test invokes the renderer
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
import { afterEach, describe, expect, it, vi } from 'vitest';
import graphics from '../../mods/skelly.graphics/graphics.json' with { type: 'json' };
import { smokeUniforms } from '../src/render/smokeField.ts';
import { SmokePass } from '../src/render/smokePass.ts';

const smokeTuning = {
  ...graphics.graphics[0]!.smoke,
  defaultPath: 'march' as const,
  frames: { ...graphics.graphics[0]!.smoke.frames, frameCount: 3, frameSize: 8 },
};
const fixture = () => {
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
    shadowMap: { render: shadow },
    getRenderTarget: () => current,
    setRenderTarget: (next: WebGLRenderTarget) => {
      current = next;
    },
    render: vi.fn((object: unknown, _camera?: unknown) => {
      if (object === scene) {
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
  return { scene, opaque, blended, target, renderer, pass, order, shadow, draw, current: () => current };
};

afterEach(() => {
  smokeUniforms.uSmokeActive.value = 0;
  vi.restoreAllMocks();
});

describe('smoke screen pass', () => {
  it('composites opaque depth before blended surfaces and preserves all shadow casters', () => {
    const f = fixture();
    smokeUniforms.uSmokeActive.value = 1;
    const now = vi.spyOn(performance, 'now');
    f.renderer.render(f.scene, new PerspectiveCamera());
    expect(f.order.filter((event) => event !== 'shadows')).toEqual(['opaque', 'march', 'composite', 'blended']);
    expect(f.shadow).toHaveBeenCalledTimes(1);
    expect(f.current()).toBe(f.target);
    expect(f.scene.background).toBeInstanceOf(Color);
    expect(f.opaque.visible && f.blended.visible).toBe(true);
    expect(f.renderer.autoClear).toBe(false);
    expect(f.pass.timings()).toEqual({ cpu: [], gpu: [] });
    expect(now).not.toHaveBeenCalled();
    f.pass.dispose();
  });

  it('selects exactly one drawing path and gates the material march without recompiling', () => {
    const f = fixture();
    smokeUniforms.uSmokeActive.value = 1;
    f.pass.setPath('billboards');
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

  it('leaves a smoke-free world on its original draw path', () => {
    const f = fixture();
    f.renderer.render(f.scene, new PerspectiveCamera());
    expect(f.order).toEqual(['shadows', 'opaque']);
    f.pass.dispose();
  });

  it('does not run the world pass on secondary scenes using the same renderer', () => {
    const f = fixture();
    smokeUniforms.uSmokeActive.value = 1;
    const secondary = new Scene();
    const camera = new PerspectiveCamera();
    f.renderer.render(secondary, camera);
    expect(f.draw).toHaveBeenCalledExactlyOnceWith(secondary, camera);
    expect(f.renderer.info.reset).not.toHaveBeenCalled();
    f.pass.dispose();
  });

  it('restores the renderer and materials when an opaque draw throws', () => {
    const f = fixture();
    smokeUniforms.uSmokeActive.value = 1;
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
