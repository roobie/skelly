import {
  type CapsuleBody,
  CapsuleShadows,
  capsuleVisibility,
  NearestCapsuleBodies,
} from '@skelly/presentation/internal/render/capsuleShadows.ts';
import { Matrix4, MeshLambertMaterial, PointLight, ShaderLib, Vector3, type WebGLRenderer } from 'three';
import { describe, expect, it } from 'vitest';

const bodyAt = (x: number): CapsuleBody => ({
  active: true,
  owner: x + 1,
  position: new Vector3(x, 0, 0),
  capsules: [],
});

const compileLambert = (material: MeshLambertMaterial) => {
  const shader = {
    vertexShader: ShaderLib.lambert.vertexShader,
    fragmentShader: ShaderLib.lambert.fragmentShader,
    uniforms: {},
  };
  material.onBeforeCompile(shader as Parameters<typeof material.onBeforeCompile>[0], {} as WebGLRenderer);
  return shader;
};

describe('capsule point-light shadows', () => {
  it('blocks between the receiver and lamp, not beside, beyond or behind either endpoint', () => {
    const point = new Vector3();
    const light = new Vector3(0, 0, 10);
    const capsule = { start: new Vector3(0, -1, 5), end: new Vector3(0, 1, 5), radius: 0.4 };
    expect(capsuleVisibility(point, light, capsule, 0.1)).toBe(0);
    for (const [x, z] of [
      [3, 5],
      [0, 12],
      [0, -2],
    ]) {
      capsule.start.set(x!, -1, z!);
      capsule.end.set(x!, 1, z!);
      expect(capsuleVisibility(point, light, capsule, 0.1)).toBe(1);
    }
  });

  it('selects the nearest reachable live bodies rather than the first bodies in the source', () => {
    const light = new PointLight();
    light.distance = 10;
    const bodies = [bodyAt(7), bodyAt(3), bodyAt(1), bodyAt(20)];
    const nearest = new NearestCapsuleBodies(2);
    nearest.update(bodies, light);
    expect(nearest.selected).toEqual([bodies[2], bodies[1]]);
    bodies[2]!.active = false;
    nearest.update(bodies, light);
    expect(nearest.selected).toEqual([bodies[1], bodies[0]]);
  });

  it('updates fixture and live-body counts without recompiling the capsule program', () => {
    const shadows = new CapsuleShadows(2, 1, { mobsPerLight: 1, capsulesPerMob: 1, emitterRadiusMetres: 0.1 });
    const material = new MeshLambertMaterial();
    shadows.patch.install(material);
    const key = material.customProgramCacheKey();
    const body: CapsuleBody = {
      ...bodyAt(1),
      capsules: [{ start: new Vector3(0, 0, 1), end: new Vector3(0, 1, 1), radius: 0.1 }],
    };
    const light = new PointLight(0xff_ff_ff, 1, 5);
    const { version } = material;
    shadows.update([light, light], [body], new Matrix4());
    expect(Array.from(shadows.counts.value)).toEqual([1, 0]);
    shadows.fixtures = true;
    shadows.update([light, light], [body], new Matrix4());
    expect(Array.from(shadows.counts.value)).toEqual([1, 1]);
    body.active = false;
    shadows.update([light, light], [body], new Matrix4());
    expect(Array.from(shadows.counts.value)).toEqual([0, 0]);
    expect(material.customProgramCacheKey()).toBe(key);
    expect(material.version).toBe(version);
    expect(compileLambert(material).fragmentShader).toContain('capsuleShadow');
  });

  it('keeps each lit program’s uniform storage the same size whatever the capsule capacity', () => {
    const uniformArrays = (capsulesPerMob: number) => {
      const shadows = new CapsuleShadows(4, 2, { mobsPerLight: 2, capsulesPerMob, emitterRadiusMetres: 0.1 });
      const material = new MeshLambertMaterial();
      shadows.patch.install(material);
      const { fragmentShader } = compileLambert(material);
      expect(fragmentShader).toContain('capsuleShadow');
      return [...fragmentShader.matchAll(/uniform\s+[\w\s]+?\s+(\w+)\s*\[([^\]]+)\]/g)].map(([, name, size]) => ({
        name,
        size,
      }));
    };
    const single = uniformArrays(1);
    expect(single).not.toHaveLength(0);
    expect(uniformArrays(8)).toEqual(single);
  });
});
