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

  it('packs transformed endpoints, radius and owner into stable per-light vec4 buffers', () => {
    const shadows = new CapsuleShadows(2, 1, { mobsPerLight: 1, capsulesPerMob: 2, emitterRadiusMetres: 0.1 });
    shadows.fixtures = true;
    const material = new MeshLambertMaterial();
    shadows.patch.install(material);
    const shader = { ...ShaderLib.lambert, uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0];
    material.onBeforeCompile(shader, {} as WebGLRenderer);
    const starts = shader.uniforms.uCapsuleStart!.value as Float32Array;
    const ends = shader.uniforms.uCapsuleEnd!.value as Float32Array;
    const body: CapsuleBody = {
      ...bodyAt(1),
      capsules: [
        { start: new Vector3(1, 2, 3), end: new Vector3(4, 5, 6), radius: 0.2 },
        { start: new Vector3(-1, -2, -3), end: new Vector3(-4, -5, -6), radius: 0.4 },
      ],
    };
    const lights = [new PointLight(), new PointLight()];
    const view = new Matrix4().makeRotationY(0.7).setPosition(3, -2, 1);
    shadows.update(lights, [body], view);
    expect(starts).toBeInstanceOf(Float32Array);
    expect(ends).toBeInstanceOf(Float32Array);
    for (let slot = 0; slot < lights.length; slot++) {
      for (const [index, capsule] of body.capsules.entries()) {
        const offset = (slot * body.capsules.length + index) * 4;
        expect(Array.from(starts.slice(offset, offset + 4))).toEqual(
          [...capsule.start.clone().applyMatrix4(view).toArray(), capsule.radius].map(Math.fround),
        );
        expect(Array.from(ends.slice(offset, offset + 4))).toEqual(
          [...capsule.end.clone().applyMatrix4(view).toArray(), body.owner].map(Math.fround),
        );
      }
    }
    shadows.update(lights, [], view);
    expect(shader.uniforms.uCapsuleStart!.value).toBe(starts);
    expect(shader.uniforms.uCapsuleEnd!.value).toBe(ends);
    expect(Array.from(shadows.counts.value)).toEqual([0, 0]);
    material.dispose();
  });

  it('updates fixture and live-body counts without recompiling the capsule program', () => {
    const shadows = new CapsuleShadows(2, 1, { mobsPerLight: 1, capsulesPerMob: 1, emitterRadiusMetres: 0.1 });
    const material = new MeshLambertMaterial();
    shadows.patch.install(material);
    const compile = () => {
      const shader = {
        vertexShader: ShaderLib.lambert.vertexShader,
        fragmentShader: ShaderLib.lambert.fragmentShader,
        uniforms: {},
      };
      material.onBeforeCompile(shader as Parameters<typeof material.onBeforeCompile>[0], {} as WebGLRenderer);
      return shader;
    };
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
    expect(compile().fragmentShader).toContain('capsuleShadow');
  });
});
