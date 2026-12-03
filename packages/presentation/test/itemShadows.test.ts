import {
  BoxGeometry,
  DirectionalLight,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  type Light,
  Line,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PointLight,
  Points,
  Scene,
  SkinnedMesh,
  type WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { describe, expect, it, vi } from 'vitest';
import { ChunkBatch } from '../src/render/chunkBatch.ts';
import type { ChunkMeshes } from '../src/render/chunks.ts';
import { SUN_CASTER_CLASSES, setShadowCasterClass } from '../src/render/shadowCasterClasses.ts';
import { Shadows, type SunShadowDraw } from '../src/render/shadows.ts';

function fixture() {
  const scene = new Scene();
  const camera = new PerspectiveCamera();
  const source = new PointLight(0xff_ff_ff, 1, 10);
  source.userData.carried = false;
  const rig = new Group();
  const sun = new DirectionalLight();
  const batch = new ChunkBatch(new MeshBasicMaterial(), 1);
  const drawn: { light: Light; casters: readonly unknown[]; visited: readonly unknown[] }[] = [];
  const contents = new Map<NonNullable<DirectionalLight['shadow']['map']>, readonly unknown[]>();
  const disposed = new Set<NonNullable<DirectionalLight['shadow']['map']>>();
  let failedLight: Light | undefined;
  const renderer = {
    getContext: () => ({ getExtension: () => null }),
    shadowMap: {
      render(lights: Light[], root: Scene) {
        for (const light of lights) {
          const { shadow } = light as PointLight;
          if (!(shadow.autoUpdate || shadow.needsUpdate)) {
            continue;
          }
          if (light === failedLight) {
            throw new Error('draw failed');
          }
          const visited: unknown[] = [];
          root.traverse((object) => {
            if (object !== root) {
              visited.push(object);
            }
          });
          drawn.push({ light, casters: [...root.children], visited });
          if (!shadow.map) {
            const map = new WebGLRenderTarget(1, 1);
            map.addEventListener('dispose', () => disposed.add(map));
            shadow.map = map;
          }
          contents.set(shadow.map, [...root.children]);
          shadow.needsUpdate = false;
        }
      },
    },
  } as unknown as WebGLRenderer;
  let terrain: object[] = [];
  const chunks = { batch, selectShadowCasters: () => 0, shadowInputs: () => terrain } as unknown as ChunkMeshes;
  const redraw = { positionTexels: 0.5, directionChordSquared: 1e-8, idleFrames: 2, meshFrames: 2 };
  const shadows = new Shadows(renderer, scene, { light: sun, rig, redraw }, chunks);
  shadows.attachItems([source], () => [], { faceSize: 16, bias: 0, normalBiasMetres: 0, radius: 1, nearMetres: 0.1 });
  scene.add(source, batch);
  const frame = () => {
    scene.updateMatrixWorld(true);
    renderer.shadowMap.render([], scene, camera);
    return [...shadows.itemStats.redraws];
  };
  const blocker = () => {
    const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
    mesh.castShadow = true;
    scene.add(mesh);
    return mesh;
  };
  return {
    scene,
    shadows,
    source,
    sun,
    camera,
    failDrawFor: (light: Light) => {
      failedLight = light;
    },
    refreshSun: () => {
      shadows.setSun(true);
      shadows.update(1, camera.position);
    },
    drawn,
    contents,
    disposed,
    frame,
    blocker,
    replaceTerrain: () => {
      terrain = [{}];
    },
  };
}

describe('item shadow maps', () => {
  it('uses independent scratch maps for every debug class and leaves the real sun map unchanged', () => {
    const f = fixture();
    const figure = f.blocker();
    const held = f.blocker();
    figure.add(held);
    setShadowCasterClass(figure, 'figures');
    setShadowCasterClass(held, 'heldModels');
    const reported: SunShadowDraw[] = [];
    f.shadows.observer = { measureScratch: true, decided: vi.fn(), drew: (draw) => reported.push(draw) };
    f.refreshSun();
    f.frame();
    const real = f.drawn.find(({ light }) => light === f.sun)!;
    const scratch = f.drawn.filter(({ light }) => light !== f.sun && light !== f.source);
    expect(scratch.length).toBeGreaterThan(0);
    expect(f.contents.get(f.sun.shadow.map!)).toEqual(real.casters);
    expect(f.disposed.has(f.sun.shadow.map!)).toBe(false);
    expect(new Set(scratch.flatMap(({ casters }) => casters))).toEqual(new Set(real.casters));
    for (const pass of scratch) {
      const map = (pass.light as DirectionalLight).shadow.map!;
      expect(map).not.toBe(f.sun.shadow.map);
      expect(f.disposed.has(map)).toBe(true);
    }
    const classes = Object.keys(SUN_CASTER_CLASSES);
    expect(scratch[1 + classes.indexOf('figures')]!.casters).toEqual([figure]);
    expect(scratch[1 + classes.indexOf('heldModels')]!.casters).toEqual([held]);
    const timings = reported.find(({ kind }) => kind === 'refresh')!.scratchCpuRealMs!;
    expect(Object.keys(timings).sort()).toEqual(Object.keys(SUN_CASTER_CLASSES).sort());
    expect(Object.values(timings).every((time) => Number.isFinite(time) && time >= 0)).toBe(true);
    const unobserved = fixture();
    const clone = vi.spyOn(unobserved.sun, 'clone');
    unobserved.refreshSun();
    unobserved.frame();
    expect(clone).not.toHaveBeenCalled();
    expect(unobserved.drawn.some(({ light }) => light === unobserved.sun)).toBe(true);
    expect(unobserved.drawn.every(({ light }) => light === unobserved.sun || light === unobserved.source)).toBe(true);
  });

  it('shares one scan with the sun and walks every visible caster without walking noncasters', () => {
    const f = fixture();
    const parent = new Group();
    const noncaster = new Group();
    let scans = 0;
    Object.defineProperty(noncaster, 'castShadow', {
      get: () => {
        scans += 1;
        return false;
      },
    });
    const outer = f.blocker();
    const inner = f.blocker();
    outer.add(noncaster, inner);
    parent.add(outer);
    f.scene.add(parent);
    const hidden = new Group();
    hidden.visible = false;
    const hiddenCaster = f.blocker();
    hidden.add(hiddenCaster);
    f.scene.add(hidden);
    const originals = [...outer.children];
    const primitives = [new Line(), new Points()];
    for (const primitive of primitives) {
      primitive.castShadow = true;
      f.scene.add(primitive);
    }
    f.refreshSun();
    f.frame();
    expect(scans).toBe(1);
    for (const light of [f.sun, f.source]) {
      const pass = f.drawn.find((draw) => draw.light === light);
      expect(pass).toBeDefined();
      expect(pass!.casters).toContain(outer);
      expect(pass!.casters).toContain(inner);
      expect(pass!.casters).not.toContain(hiddenCaster);
      for (const primitive of primitives) {
        expect(pass!.casters.includes(primitive)).toBe(light === f.sun);
      }
      expect(pass!.visited).toEqual(pass!.casters);
      expect(pass!.visited.every((object) => (object as Mesh).castShadow)).toBe(true);
    }
    expect(outer.children).toEqual(originals);
    expect(inner.parent).toBe(outer);
    expect(noncaster.parent).toBe(outer);
  });

  it('restores caster children, camera layers and material sides when either flat pass throws', () => {
    for (const kind of ['sun', 'lamp']) {
      const f = fixture();
      const caster = f.blocker();
      const child = new Group();
      caster.add(child);
      const original = caster.children;
      const side = caster.material.shadowSide;
      const layers = f.camera.layers.mask;
      if (kind === 'sun') {
        f.refreshSun();
      }
      f.failDrawFor(kind === 'sun' ? f.sun : f.source);
      expect(() => f.frame()).toThrow('draw failed');
      expect(caster.children).toBe(original);
      expect(child.parent).toBe(caster);
      expect(caster.material.shadowSide).toBe(side);
      expect(f.camera.layers.mask).toBe(layers);
    }
  });

  it('reuses unchanged dropped maps even if a model clone or an empty instance upload changes', () => {
    const f = fixture();
    const mesh = f.blocker();
    expect(f.frame()).toEqual([1]);
    expect(f.frame()).toEqual([0]);
    const clone = mesh.clone();
    f.scene.remove(mesh);
    f.scene.add(clone);
    expect(f.frame()).toEqual([0]);
    const empty = new InstancedMesh(mesh.geometry, mesh.material, 1);
    empty.castShadow = true;
    empty.count = 0;
    f.scene.add(empty);
    empty.instanceMatrix.needsUpdate = true;
    expect(f.frame()).toEqual([0]);
    const remote = f.blocker();
    remote.position.x = 100;
    expect(f.frame()).toEqual([0]);
    remote.position.x += 1;
    expect(f.frame()).toEqual([0]);
    f.source.position.x += 1;
    expect(f.frame()).toEqual([1]);
    f.replaceTerrain();
    expect(f.frame()).toEqual([1]);
  });

  it('reuses a stationary carried source but redraws its moving emitter and changing blockers', () => {
    const f = fixture();
    f.source.userData.carried = true;
    const door = f.blocker();
    expect(f.frame()).toEqual([1]);
    expect(f.frame()).toEqual([0]);
    f.source.position.x += 1;
    expect(f.frame()).toEqual([1]);
    expect(f.frame()).toEqual([0]);
    door.rotation.y = Math.PI / 2;
    expect(f.frame()).toEqual([1]);
    door.customDistanceMaterial = new MeshBasicMaterial();
    expect(f.frame()).toEqual([1]);
    expect(f.frame()).toEqual([1]);
  });

  it('refreshes on the same frame a door closes or a blocker is added or removed', () => {
    const f = fixture();
    const door = f.blocker();
    door.rotation.y = Math.PI / 2;
    f.frame();
    expect(f.frame()).toEqual([0]);
    door.rotation.y = 0;
    expect(f.frame()).toEqual([1]);
    expect(f.frame()).toEqual([0]);
    const added = f.blocker();
    expect(f.frame()).toEqual([1]);
    f.scene.remove(added);
    expect(f.frame()).toEqual([1]);
  });

  it('scans no casters for a dark lamp, and still redraws a world change made while it was dark', () => {
    const f = fixture();
    const mesh = f.blocker();
    expect(f.frame()).toEqual([1]);
    f.source.intensity = 0;
    // A scan would see the caster that joins in the dark and report the set rebuilt.
    f.blocker().position.x = 50;
    expect(f.frame()).toEqual([0]);
    expect(f.shadows.itemStats.rebuilt).toBe(false);
    mesh.position.x += 1;
    f.source.intensity = 1;
    expect(f.frame()).toEqual([1]);
    expect(f.shadows.itemStats.rebuilt).toBe(true);
    expect(f.frame()).toEqual([0]);
  });

  it('redraws when an instanced blocker uploads new placements, and only then', () => {
    const f = fixture();
    const mesh = f.blocker();
    const instanced = new InstancedMesh(mesh.geometry, mesh.material, 2);
    instanced.castShadow = true;
    f.scene.add(instanced);
    expect([f.frame(), f.frame()]).toEqual([[1], [0]]);
    instanced.setMatrixAt(1, new Matrix4().makeTranslation(1, 0, 0));
    instanced.instanceMatrix.needsUpdate = true;
    expect([f.frame(), f.frame()]).toEqual([[1], [0]]);
  });

  it('reaches a blocker whose own geometry is edited into reach, plain and instanced', () => {
    const f = fixture();
    const plain = f.blocker();
    plain.geometry = new BoxGeometry().translate(100, 0, 0);
    plain.geometry.computeBoundingSphere();
    const instanced = new InstancedMesh(new BoxGeometry().translate(100, 0, 0), new MeshBasicMaterial(), 1);
    instanced.castShadow = true;
    f.scene.add(instanced);
    f.frame();
    expect(f.drawn.at(-1)!.casters).not.toContain(plain);
    expect(f.drawn.at(-1)!.casters).not.toContain(instanced);
    // Same geometry objects: translate edits their positions and recomputes their bounds in place.
    plain.geometry.translate(-100, 0, 0);
    instanced.geometry.translate(-100, 0, 0);
    expect(f.frame()).toEqual([1]);
    expect(f.drawn.at(-1)!.casters).toContain(plain);
    expect(f.drawn.at(-1)!.casters).toContain(instanced);
  });

  it('notices instance placements replaced by an attribute at the same version', () => {
    const f = fixture();
    const instanced = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), 1);
    instanced.castShadow = true;
    f.scene.add(instanced);
    expect([f.frame(), f.frame()]).toEqual([[1], [0]]);
    const placedAt = (x: number) => {
      const placements = new InstancedBufferAttribute(new Float32Array(16), 16);
      new Matrix4().makeTranslation(x, 0, 0).toArray(placements.array);
      expect(placements.version).toBe(instanced.instanceMatrix.version);
      return placements;
    };
    instanced.instanceMatrix = placedAt(1);
    expect(f.frame()).toEqual([1]);
    expect(f.drawn.at(-1)!.casters).toContain(instanced);
    instanced.instanceMatrix = placedAt(100);
    expect(f.frame()).toEqual([1]);
    expect(f.drawn.at(-1)!.casters).not.toContain(instanced);
  });

  it('keeps its caster set across frames and rebuilds it only when a caster joins, leaves or stops casting', () => {
    const f = fixture();
    const rebuilt = () => {
      f.frame();
      return f.shadows.itemStats.rebuilt;
    };
    const door = f.blocker();
    expect([rebuilt(), rebuilt()]).toEqual([true, false]);
    door.rotation.y = Math.PI / 2;
    f.scene.add(new Mesh(new BoxGeometry(), new MeshBasicMaterial()), new Group());
    expect(rebuilt()).toBe(false);
    const added = f.blocker();
    expect([rebuilt(), rebuilt()]).toEqual([true, false]);
    f.scene.remove(added);
    expect([rebuilt(), rebuilt()]).toEqual([true, false]);
    door.castShadow = false;
    expect([rebuilt(), rebuilt()]).toEqual([true, false]);
  });

  it('walks only in-range casters on cube faces while retaining unbounded shader casters', () => {
    const f = fixture();
    const local = f.blocker();
    const remote = Array.from({ length: 12 }, () => f.blocker());
    remote.forEach((mesh, index) => {
      mesh.position.set(100 + index, 0, 0);
    });
    const unbounded = remote[0]!;
    unbounded.frustumCulled = false;
    const skinned = new SkinnedMesh(new BoxGeometry(), new MeshBasicMaterial());
    skinned.castShadow = true;
    skinned.position.x = 100;
    f.scene.add(skinned);
    const edge = remote[1]!;
    edge.position.x = f.source.distance;
    f.frame();
    const { casters } = f.drawn.at(-1)!;
    expect(casters).toContain(local);
    expect(casters).toContain(unbounded);
    expect(casters).toContain(skinned);
    expect(casters).toContain(edge);
    expect(remote.slice(2).filter((mesh) => casters.includes(mesh))).toHaveLength(0);
    remote[2]!.position.x = 1;
    expect(f.frame()).toEqual([1]);
    expect(f.drawn.at(-1)!.casters).toContain(remote[2]);
  });

  it('flattens only visible casters and restores their original child ownership after drawing', () => {
    const f = fixture();
    const parent = f.blocker();
    const child = f.blocker();
    parent.add(child);
    const hidden = new Group();
    hidden.visible = false;
    hidden.add(f.blocker());
    f.scene.add(hidden, new Group());
    f.frame();
    expect(f.drawn.at(-1)?.casters).toContain(parent);
    expect(f.drawn.at(-1)?.casters).toContain(child);
    expect(f.drawn.at(-1)?.casters.every((caster) => caster instanceof Mesh)).toBe(true);
    expect(parent.children).toEqual([child]);
    expect(child.parent).toBe(parent);
    expect(f.drawn.at(-1)?.casters).not.toContain(hidden.children[0]);
  });
});
