import { buildRegistry } from '@skelly/engine/content';
import { Inventory } from '@skelly/engine/inventory';
import {
  Box3,
  BoxGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  type OrthographicCamera,
  ShaderLib,
  UniformsUtils,
  Vector3,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { expect, it, vi } from 'vitest';
import { fittedPictureExtent, ItemPictures, pictureSurfaceSize, referencePainter } from '../src/render/itemPictures.ts';
import { ModelLibrary } from '../src/render.ts';

const fixture = () => {
  const { registry, issues } = buildRegistry([
    {
      source: 'picture-fixture',
      data: {
        models: ['pictured', 'other', 'third'].map((id) => ({ id, file: `assets/models/${id}.glb` })),
        items: ['pictured', 'other', 'third', 'text_only'].map((id) => ({
          id,
          name: id,
          category: 'misc',
          workInProgress: false,
          weight: 1,
          size: [1, 1],
          ...(id === 'text_only' ? {} : { model: id }),
        })),
      },
    },
  ]);
  if (issues.length > 0) {
    throw new Error(JSON.stringify(issues));
  }
  return { registry, inv: new Inventory(registry) };
};

it.each([
  ['square', { w: 1, h: 1 }],
  ['upright tall', { w: 1, h: 4 }],
  ['rotated tall', { w: 4, h: 1 }],
])('preserves the %s grid footprint aspect in its picture surface', (_name, footprint) => {
  const surface = pictureSurfaceSize(footprint);
  expect(surface.width / surface.height).toBe(footprint.w / footprint.h);
});

it('fits projected bounds to the framing margin on their binding axis', () => {
  const framing = 1.1;
  const aspect = 1 / 4;
  const extent = fittedPictureExtent(2, 1, aspect, framing);
  const coverage = Math.max(2 / (extent * aspect), 1 / extent);
  expect(coverage).toBeCloseTo(1 / framing);
});

it('does not cache missing pictures while models load, and reuses completed stills', () => {
  const { registry, inv } = fixture();
  const loaded = new Set<string>();
  const models = { has: (id: string) => loaded.has(id), groundLook: vi.fn(() => new Group()) };
  const paint = vi.fn(() => 'still');
  const pictures = new ItemPictures(registry, models, 2, { painter: { paint, view: vi.fn(), dispose: vi.fn() } });
  expect(pictures.picture(inv.create('text_only'))).toBeUndefined();
  const item = inv.create('pictured');
  expect(pictures.picture(item)).toBeUndefined();
  expect(paint).not.toHaveBeenCalled();
  const waiting = pictures.version;
  loaded.add('other');
  expect(pictures.version, 'a model no picture waits for loaded').toBe(waiting);
  loaded.add('pictured');
  expect(pictures.version, 'the awaited model loaded').toBeGreaterThan(waiting);
  expect(pictures.picture(item)).toBe('still');
  expect(pictures.picture(inv.create('pictured'))).toBe('still');
  expect(paint).toHaveBeenCalledTimes(1);
});

it('caches each item picture by its grid footprint', () => {
  const { registry, inv } = fixture();
  const paint = vi.fn((_model: unknown, _pose: unknown, _width: number, _height: number) => 'still');
  const pictures = new ItemPictures(registry, { has: () => true, groundLook: () => new Group() }, 3, {
    painter: { paint, view: vi.fn(), dispose: vi.fn() },
  });
  const item = inv.create('pictured');
  const upright = pictureSurfaceSize({ w: 1, h: 4 });
  const rotated = pictureSurfaceSize({ w: 4, h: 1 });
  pictures.picture(item, { w: 1, h: 4 });
  pictures.picture(item, { w: 4, h: 1 });
  pictures.picture(item, { w: 1, h: 4 });
  expect(upright).not.toEqual(rotated);
  expect(paint).toHaveBeenCalledTimes(2);
  expect(paint.mock.calls.map(([, , width, height]) => [width, height])).toEqual([
    [upright.width, upright.height],
    [rotated.width, rotated.height],
  ]);
});

it('evicts the least recently used still and regenerates it on demand within capacity', () => {
  const { registry, inv } = fixture();
  const models = { has: () => true, groundLook: () => new Group() };
  const paint = vi.fn(() => `still-${paint.mock.calls.length}`);
  const pictures = new ItemPictures(registry, models, 2, { painter: { paint, view: vi.fn(), dispose: vi.fn() } });
  const [a, b, c] = ['pictured', 'other', 'third'].map((id) => inv.create(id));
  const first = pictures.picture(a!);
  pictures.picture(b!);
  expect(pictures.picture(a!)).toBe(first);
  pictures.picture(c!);
  expect(pictures.picture(a!)).toBe(first);
  expect(paint).toHaveBeenCalledTimes(3);
  expect(pictures.picture(b!)).toBe('still-4');
  expect(pictures.picture(a!)).toBe(first);
  expect(pictures.picture(c!)).toBe('still-5');
});

it('clears pictures and disposes its painter exactly once without restarting it', () => {
  const { registry, inv } = fixture();
  const painter = { paint: vi.fn(() => 'still'), view: vi.fn(), dispose: vi.fn() };
  const pictures = new ItemPictures(registry, { has: () => true, groundLook: () => new Group() }, 1, {
    painter,
  });
  const item = inv.create('pictured');
  expect(pictures.picture(item)).toBe('still');
  pictures.dispose();
  pictures.dispose();
  expect(painter.dispose).toHaveBeenCalledTimes(1);
  expect(pictures.picture(item)).toBeUndefined();
  expect(painter.paint).toHaveBeenCalledTimes(1);
});

it('lazily owns and releases the renderer and context without disposing shared model resources', () => {
  const geometry = new BoxGeometry();
  const material = new MeshBasicMaterial();
  const model = new Mesh(geometry, material);
  const geometryDispose = vi.spyOn(geometry, 'dispose');
  const materialDispose = vi.spyOn(material, 'dispose');
  const renderer = {
    setSize: vi.fn(),
    setClearColor: vi.fn(),
    render: vi.fn(),
    domElement: { toDataURL: () => 'still' } as HTMLCanvasElement,
    dispose: vi.fn(),
    forceContextLoss: vi.fn(),
  };
  const create = vi.fn(() => renderer);
  const unused = referencePainter(create);
  unused.dispose();
  expect(create).not.toHaveBeenCalled();
  const painter = referencePainter(create);
  expect(painter.paint(model, { yaw: 0, pitch: 0, framing: 1 }, 128, 128)).toBe('still');
  expect(painter.paint(model, { yaw: 0, pitch: 0, framing: 1 }, 128, 128)).toBe('still');
  painter.dispose();
  painter.dispose();
  expect(create).toHaveBeenCalledTimes(1);
  expect(renderer.dispose).toHaveBeenCalledTimes(1);
  expect(renderer.forceContextLoss).toHaveBeenCalledTimes(1);
  expect(geometryDispose).not.toHaveBeenCalled();
  expect(materialDispose).not.toHaveBeenCalled();
  expect(() => painter.paint(model, { yaw: 0, pitch: 0, framing: 1 }, 128, 128)).toThrow('disposed');
  geometry.dispose();
  material.dispose();
});

const warmable = ({ parallel = true, lost = false } = {}) => {
  const program = { linked: false, isReady: () => program.linked, getUniforms: vi.fn() };
  const gpu = { busy: true };
  const context = {
    SIGNALED: 1,
    isContextLost: () => lost,
    fenceSync: () => ({}),
    flush: vi.fn(),
    getSyncParameter: () => (gpu.busy ? 0 : 1),
  };
  const renderer = {
    setSize: vi.fn(),
    setClearColor: vi.fn(),
    render: vi.fn(),
    compile: vi.fn(),
    extensions: { has: () => parallel },
    getContext: () => context,
    info: { programs: [program] },
    domElement: {} as HTMLCanvasElement,
    dispose: vi.fn(),
    forceContextLoss: vi.fn(),
  };
  const painter = referencePainter(() => renderer as never);
  const standIn = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
  return { program, gpu, renderer, painter, warmUp: painter.warmUp!([standIn]) };
};

it('asks a warm-up about its programs once the GPU has caught up, and draws once they have linked', () => {
  const { program, gpu, renderer, warmUp } = warmable();
  const frames = () => {
    for (let frame = 0; frame < 4; frame++) {
      expect(warmUp.step()).toBe(false);
    }
  };
  program.linked = true;
  frames();
  expect(renderer.compile).toHaveBeenCalled();
  expect(program.getUniforms, 'a link check would wait for the GPU').not.toHaveBeenCalled();

  program.linked = false;
  gpu.busy = false;
  frames();
  expect(renderer.render).not.toHaveBeenCalled();

  program.linked = true;
  expect(warmUp.step()).toBe(true);
  expect(renderer.render).toHaveBeenCalledOnce();
});

it.each([
  ['without parallel compilation', { parallel: false }, false],
  ['on a lost context', { lost: true }, false],
  ['once its painter is disposed', {}, true],
])('gives a warm-up up %s rather than hold loading', (_why, options, dispose) => {
  const { renderer, painter, warmUp } = warmable(options);
  if (dispose) {
    painter.dispose();
  }
  // The first step may only make the renderer.
  warmUp.step();

  expect(warmUp.step()).toBe(true);
  expect(renderer.compile).not.toHaveBeenCalled();
  expect(renderer.render).not.toHaveBeenCalled();
});

it('draws a cloth part with the fabric grain the world draws on it', () => {
  const cloth = new MeshPhysicalMaterial({ sheen: 1 });
  cloth.userData.fabric = { kind: 'woven', grain: 0.002, relief: 0.5, noise: 0.1, crease: 0.2, fold: 0.07 };
  const model = new Mesh(new BoxGeometry(), cloth);
  let drawn: string | undefined;
  const renderer = {
    setSize: vi.fn(),
    setClearColor: vi.fn(),
    // The program compiles when the model draws, so the hook is read as three reads it then.
    render: vi.fn(() => {
      const shader = {
        uniforms: UniformsUtils.clone(ShaderLib.physical.uniforms),
        vertexShader: ShaderLib.physical.vertexShader,
        fragmentShader: ShaderLib.physical.fragmentShader,
      };
      cloth.onBeforeCompile(shader as never, {} as never);
      drawn = shader.fragmentShader;
    }),
    domElement: { toDataURL: () => 'still' } as HTMLCanvasElement,
    dispose: vi.fn(),
    forceContextLoss: vi.fn(),
  };
  referencePainter(() => renderer).paint(model, { yaw: 0, pitch: 0, framing: 1 }, 128, 128);
  expect(drawn).toContain('uniform int fabricKind;');
});

it('keeps viewer framing stable while the model turns', () => {
  const model = new Mesh(new BoxGeometry(2, 1, 0.5), new MeshBasicMaterial());
  const cameras: OrthographicCamera[] = [];
  const renderer = {
    setSize: vi.fn(),
    setClearColor: vi.fn(),
    render: vi.fn((_scene: unknown, camera: OrthographicCamera) => cameras.push(camera.clone())),
    domElement: {} as HTMLCanvasElement,
    dispose: vi.fn(),
    forceContextLoss: vi.fn(),
  };
  const painter = referencePainter(() => renderer);
  painter.view(model, { yaw: 0, pitch: 0, framing: 1.1 }, 400, 200);
  painter.view(model, { yaw: Math.PI / 2, pitch: 0, framing: 1.1 }, 400, 200);
  expect(cameras).toHaveLength(2);
  expect(cameras[0]!.top).toBe(cameras[1]!.top);
  expect(cameras[0]!.right).toBe(cameras[1]!.right);
});

it.each([
  ['tall', 100, 400],
  ['square', 200, 200],
  ['wide', 400, 100],
])('keeps the whole model inside a %s view surface', (_shape, width, height) => {
  const model = new Mesh(new BoxGeometry(2, 1, 0.5), new MeshBasicMaterial());
  let camera: OrthographicCamera | undefined;
  const renderer = {
    setSize: vi.fn(),
    setClearColor: vi.fn(),
    render: vi.fn((_scene: unknown, captured: OrthographicCamera) => {
      camera = captured;
    }),
    domElement: {} as HTMLCanvasElement,
    dispose: vi.fn(),
    forceContextLoss: vi.fn(),
  };
  referencePainter(() => renderer).view(model, { yaw: 0.8, pitch: 0.45, framing: 1.1 }, width, height);
  expect(camera).toBeDefined();
  camera!.updateMatrixWorld();
  const box = new Box3().setFromObject(model);
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) {
        const ndc = new Vector3(x, y, z).project(camera!);
        expect(Math.abs(ndc.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(ndc.y)).toBeLessThanOrEqual(1);
      }
    }
  }
});

it('reports a declared model load failure rather than treating it as absent authored art', () => {
  const { registry, inv } = fixture();
  const load = vi.spyOn(GLTFLoader.prototype, 'load').mockImplementation((_url, _ready, _progress, failed) => {
    failed!(new Error('fixture load failure'));
  });
  try {
    const report = vi.fn();
    const models = new ModelLibrary(
      registry,
      report,
      { 'assets/models/pictured.glb': '/fixture.glb' },
      {
        modelLoadConcurrency: 1,
        modelFetchRetry: { retries: 0, backoffRealSeconds: 0 },
      },
    );
    expect(new ItemPictures(registry, models, 2).picture(inv.create('pictured'))).toBeUndefined();
    expect(report).toHaveBeenCalledWith(expect.stringContaining('fixture load failure'));
  } finally {
    load.mockRestore();
  }
});
